// Adapted from makecindy/cindy (apps/host/src/agent/codex-system-login.ts,
// apps/desktop/src/main/maker-host/codex-auth-state.ts &
// apps/desktop/src/main/maker-host/auth-adapters.ts @ f6ca9a46),
// licensed under Apache-2.0 (Copyright 2026 XD Inc.). Modified for Papertrail single-user local architecture.

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs, { existsSync, promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { resolveCliBinary, withAugmentedPathEnv } from './cli-discovery.mjs';
import {
  codexHomeDir,
  relinkSharedCodexAuth,
  tightenAclWindows,
} from './codex-auth-link.mjs';
import {
  CODEX_USER_DISCONNECT_REASON,
  clearInvalidatedSystemCodexAuthMarker,
  readCodexLocalAuthPreview,
  readCodexLocalAuthState,
  restoreInvalidationStateOnStartup,
  settleInvalidationMarkerAfterLogin,
  shouldSuppressLocalCodexAuth,
  writeInvalidatedSystemCodexAuthMarker,
} from './codex-auth-invalidation.mjs';
import { runClaudeCliLogin } from './claude-auth.mjs';
import { createProfileScanner } from './agent-profiles.mjs';

const CODEX_LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
const CLAUDE_LOGIN_TIMEOUT_MS = 5 * 60 * 1000;

export function codexLoginArgs(mode = 'browser') {
  return mode === 'device-code' ? ['login', '--device-auth'] : ['login'];
}

export function requireCodexOAuthLoginState(state) {
  if (state?.authenticated && state.authSource === 'oauth') return state;
  return {
    authenticated: false,
    errorReason: state?.errorReason ?? 'no_oauth',
  };
}

export function resolveCodexLoginExitState({ cancelled, timedOut, exitCode, stderr }) {
  if (exitCode === 0) return null;
  if (cancelled) return { authenticated: false, errorReason: 'login_cancelled' };
  if (timedOut) return { authenticated: false, errorReason: 'login_timeout' };
  return {
    authenticated: false,
    errorReason: stderr || `codex_login_exit_${String(exitCode)}`,
  };
}

export function buildCodexLoginTerminationPlan(platform = process.platform) {
  return platform === 'win32'
    ? { kind: 'windows-handle', signal: 'SIGKILL' }
    : { kind: 'posix-group', signal: 'SIGKILL' };
}

export function terminateCodexLoginProcess(proc, platform = process.platform) {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
  const plan = buildCodexLoginTerminationPlan(platform);
  if (plan.kind === 'windows-handle') {
    try { proc.kill(plan.signal); } catch {}
    return;
  }
  if (typeof proc.pid === 'number') {
    try {
      process.kill(-proc.pid, plan.signal);
      return;
    } catch {
    }
  }
  try { proc.kill(plan.signal); } catch {}
}

export function extractCodexLoginPrompt(rawText) {
  const cleaned = stripVTControlCharacters(String(rawText || ''));
  let verificationUrl;
  const urlMatch = cleaned.match(/https:\/\/auth\.openai\.com\/[^\s"'<>]+/);
  if (urlMatch) {
    try {
      const parsed = new URL(urlMatch[0]);
      if (parsed.origin === 'https://auth.openai.com' && !parsed.username && !parsed.password && !parsed.hash) {
        verificationUrl = parsed.href;
      }
    } catch {
    }
  }
  let userCode;
  const codeMatch = cleaned.match(/\b([A-Z0-9]{4}-[A-Z0-9]{4,5})\b/);
  if (codeMatch) userCode = codeMatch[1];
  return {
    ...(verificationUrl ? { verificationUrl } : {}),
    ...(userCode ? { userCode } : {}),
  };
}

function accountFromLocalState(state, credentialScope, profileLabel) {
  if (!state?.authenticated) return undefined;
  return {
    ...(state.identity ? { identity: state.identity } : {}),
    ...(state.plan ? { plan: state.plan } : {}),
    authKind: state.authSource === 'oauth' ? 'subscription' : state.authSource === 'api-key' ? 'api-key' : 'unknown',
    ...(credentialScope ? { credentialScope } : {}),
    ...(profileLabel ? { profileLabel } : {}),
    ...(typeof state.expiresAt === 'number' && Number.isFinite(state.expiresAt)
      ? { expiresAt: new Date(state.expiresAt * 1000).toISOString() }
      : {}),
  };
}

function detectedSystemFromPreview(preview) {
  if (!preview?.authenticated) return undefined;
  return {
    ...(preview.identity ? { identity: preview.identity } : {}),
    ...(preview.plan ? { plan: preview.plan } : {}),
    authKind: preview.authSource === 'oauth' ? 'subscription' : preview.authSource === 'api-key' ? 'api-key' : 'unknown',
  };
}

export function createAgentAuthCoordinator({
  stateDir,
  env = process.env,
  spawnImpl = spawn,
  platform = process.platform,
  execFileImpl,
  codexExecutable,
  claudeExecutable,
  loginTimeoutMs,
} = {}) {
  const rootDir = path.resolve(stateDir || path.join(os.tmpdir(), `read-paper-agents-${process.getuid?.() ?? 'local'}`));
  const bindingsPath = path.join(rootDir, 'agent-auth-bindings.json');
  const managedCodexHome = path.join(rootDir, 'codex-home');
  const activeLogins = new Map();
  const profileScanner = createProfileScanner({
    stateDir: rootDir,
    env,
    spawnImpl,
    platform,
    claudeExecutable,
  });

  const systemCodexHome = (currentEnv = env) =>
    codexHomeDir(currentEnv, currentEnv.HOME || currentEnv.USERPROFILE || os.homedir());
  const systemCodexAuthPath = (currentEnv = env) => path.join(systemCodexHome(currentEnv), 'auth.json');
  const managedCodexAuthPath = () => path.join(managedCodexHome, 'auth.json');

  function readBindings() {
    try {
      const parsed = JSON.parse(fs.readFileSync(bindingsPath, 'utf8'));
      if (parsed && parsed.version === 1 && typeof parsed === 'object') {
        return {
          version: 1,
          codex: parsed.codex && typeof parsed.codex === 'object' ? parsed.codex : {},
          claude: parsed.claude && typeof parsed.claude === 'object' ? parsed.claude : {},
        };
      }
    } catch {
    }
    return { version: 1, codex: {}, claude: {} };
  }

  function writeBindings(next) {
    fs.mkdirSync(rootDir, { recursive: true, mode: 0o700 });
    const temp = `${bindingsPath}.${process.pid}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temp, JSON.stringify({ version: 1, ...next }, null, 2), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(temp, bindingsPath);
    } finally {
      try { fs.unlinkSync(temp); } catch {}
    }
  }

  async function ensureManagedCodexConfig() {
    await fsp.mkdir(managedCodexHome, { recursive: true, mode: 0o700 });
    const configPath = path.join(managedCodexHome, 'config.toml');
    let existing = '';
    try { existing = await fsp.readFile(configPath, 'utf8'); } catch {}
    if (!/\bcli_auth_credentials_store\s*=/.test(existing)) {
      const next = `${existing}${existing && !existing.endsWith('\n') ? '\n' : ''}cli_auth_credentials_store = "file"\n`;
      await fsp.writeFile(configPath, next, { mode: 0o600 });
    }
  }

  async function inspectCodexAuth(currentEnv = env) {
    const bindings = readBindings();
    const sysHome = systemCodexHome(currentEnv);
    const sysAuth = systemCodexAuthPath(currentEnv);
    const localAuth = managedCodexAuthPath();
    const startup = restoreInvalidationStateOnStartup(managedCodexHome, sysAuth, localAuth);
    const systemPreview = await readCodexLocalAuthPreview(sysHome);
    const detectedSystemAccount = detectedSystemFromPreview(systemPreview);

    if (bindings.codex?.credentialScope === 'external-profile' && !bindings.codex?.disconnected) {
      const profileDir = typeof bindings.codex.profileDir === 'string' && bindings.codex.profileDir.trim()
        ? bindings.codex.profileDir.trim()
        : '';
      if (!profileDir || !existsSync(profileDir)) {
        return {
          disconnected: true,
          missingProfileDir: true,
          credentialScope: 'external-profile',
          codexHome: profileDir || sysHome,
          ...(profileDir ? { profileLabel: path.basename(profileDir) } : {}),
          ...(detectedSystemAccount ? { detectedSystemAccount } : {}),
        };
      }
      const extAuth = path.join(profileDir, 'auth.json');
      if (existsSync(extAuth)) {
        try {
          await fsp.mkdir(managedCodexHome, { recursive: true, mode: 0o700 });
          await relinkSharedCodexAuth(extAuth, localAuth, platform, execFileImpl);
        } catch {
        }
      }
      const extState = await readCodexLocalAuthState(profileDir);
      const profileLabel = path.basename(profileDir);
      return {
        disconnected: false,
        credentialScope: 'external-profile',
        codexHome: profileDir,
        profileLabel,
        ...(extState.authenticated ? { account: accountFromLocalState(extState, 'external-profile', profileLabel) } : {}),
        ...(detectedSystemAccount ? { detectedSystemAccount } : {}),
      };
    }

    if (bindings.codex?.credentialScope === 'instance-isolated' && !bindings.codex?.disconnected) {
      if (existsSync(localAuth) && !shouldSuppressLocalCodexAuth(managedCodexHome, localAuth)) {
        const localState = await readCodexLocalAuthState(managedCodexHome);
        if (localState.authenticated) {
          return {
            disconnected: false,
            credentialScope: 'instance-isolated',
            codexHome: managedCodexHome,
            account: accountFromLocalState(localState, 'instance-isolated'),
            ...(detectedSystemAccount ? { detectedSystemAccount } : {}),
          };
        }
      }
    }

    if (bindings.codex?.disconnected || startup.suppressReconcile) {
      return {
        disconnected: true,
        credentialScope: 'system-shared',
        codexHome: sysHome,
        ...(detectedSystemAccount ? { detectedSystemAccount } : {}),
        ...(startup.invalidatedReason ? { invalidatedReason: startup.invalidatedReason } : {}),
      };
    }

    if (existsSync(sysAuth)) {
      try {
        await fsp.mkdir(managedCodexHome, { recursive: true, mode: 0o700 });
        await relinkSharedCodexAuth(sysAuth, localAuth, platform, execFileImpl);
      } catch {
      }
      const sysState = await readCodexLocalAuthState(sysHome);
      return {
        disconnected: false,
        credentialScope: 'system-shared',
        codexHome: sysHome,
        ...(sysState.authenticated ? { account: accountFromLocalState(sysState, 'system-shared') } : {}),
        ...(detectedSystemAccount ? { detectedSystemAccount } : {}),
      };
    }

    return {
      disconnected: false,
      credentialScope: 'system-shared',
      codexHome: sysHome,
      ...(detectedSystemAccount ? { detectedSystemAccount } : {}),
    };
  }

  async function resolveCodexExecutionEnv(baseEnv = env) {
    const inspected = await inspectCodexAuth(baseEnv);
    if (inspected.disconnected) {
      return {
        allowed: false,
        disconnected: true,
        ...(inspected.missingProfileDir ? { missingProfileDir: true } : {}),
        ...(inspected.detectedSystemAccount ? { detectedSystemAccount: inspected.detectedSystemAccount } : {}),
        detail: inspected.missingProfileDir
          ? `已选择的 Codex 账号目录（${inspected.profileLabel || '外部目录'}）不存在或不可访问；请重新切换账号目录或重新登录。`
          : inspected.detectedSystemAccount
            ? '已断开本机 Codex 订阅连接；可一键重新接入本机订阅，或登录其他账号。'
            : '已断开 Codex 连接；请点击登录以继续使用。',
      };
    }
    const nextEnv = inspected.credentialScope === 'instance-isolated'
      ? { ...baseEnv, CODEX_HOME: managedCodexHome }
      : inspected.credentialScope === 'external-profile'
        ? { ...baseEnv, CODEX_HOME: inspected.codexHome }
        : { ...baseEnv };
    return {
      allowed: true,
      env: nextEnv,
      credentialScope: inspected.credentialScope,
      ...(inspected.profileLabel ? { profileLabel: inspected.profileLabel } : {}),
      ...(inspected.account ? { account: inspected.account } : {}),
      ...(inspected.detectedSystemAccount ? { detectedSystemAccount: inspected.detectedSystemAccount } : {}),
    };
  }

  function resolveClaudeExecutionEnv(baseEnv = env) {
    const bindings = readBindings();
    if (bindings.claude?.disconnected === true) {
      return {
        allowed: false,
        disconnected: true,
        env: { ...baseEnv },
        credentialScope: 'system-shared',
      };
    }
    const profileDir = typeof bindings.claude?.profileDir === 'string' && bindings.claude.profileDir.trim()
      ? bindings.claude.profileDir.trim()
      : undefined;
    if (profileDir) {
      if (!existsSync(profileDir)) {
        return {
          allowed: false,
          disconnected: true,
          missingProfileDir: true,
          env: { ...baseEnv },
          credentialScope: 'external-profile',
          profileDir,
          profileLabel: path.basename(profileDir),
          detail: `已选择的 Claude Code 账号目录（${path.basename(profileDir)}）不存在或不可访问；请重新切换账号目录或重新登录。`,
        };
      }
      return {
        allowed: true,
        disconnected: false,
        env: { ...baseEnv, CLAUDE_CONFIG_DIR: profileDir },
        credentialScope: 'external-profile',
        profileDir,
        profileLabel: path.basename(profileDir),
      };
    }
    return {
      allowed: true,
      disconnected: false,
      env: { ...baseEnv },
      credentialScope: 'system-shared',
    };
  }

  async function scanProfiles(agentId, currentEnv = env) {
    const bindings = readBindings();
    if (agentId === 'codex') {
      const activeDir = bindings.codex?.credentialScope === 'external-profile'
        ? bindings.codex.profileDir
        : bindings.codex?.credentialScope === 'instance-isolated'
          ? undefined
          : systemCodexHome(currentEnv);
      return profileScanner.scanProfiles('codex', {
        currentEnv,
        activeDir,
        disconnected: bindings.codex?.disconnected === true,
      });
    }
    if (agentId === 'claude') {
      const home = currentEnv.HOME || currentEnv.USERPROFILE || os.homedir();
      const defaultClaude = currentEnv.CLAUDE_CONFIG_DIR?.trim()
        ? path.resolve(currentEnv.CLAUDE_CONFIG_DIR.trim())
        : path.join(home, '.claude');
      const activeDir = bindings.claude?.profileDir || defaultClaude;
      return profileScanner.scanProfiles('claude', {
        currentEnv,
        activeDir,
        disconnected: bindings.claude?.disconnected === true,
      });
    }
    throw new Error('仅支持扫描 Codex 或 Claude Code 账号目录。');
  }

  async function attachProfile(agentId, { receipt, directory, currentEnv = env } = {}) {
    const attached = await profileScanner.verifyAttachment(agentId, { receipt, directory, currentEnv });
    const bindings = readBindings();
    if (agentId === 'codex') {
      const localAuth = managedCodexAuthPath();
      const targetAuth = path.join(attached.directory, 'auth.json');
      clearInvalidatedSystemCodexAuthMarker(managedCodexHome);
      if (existsSync(targetAuth)) {
        await fsp.mkdir(managedCodexHome, { recursive: true, mode: 0o700 });
        await relinkSharedCodexAuth(targetAuth, localAuth, platform, execFileImpl);
      }
      writeBindings({
        ...bindings,
        codex: {
          disconnected: false,
          credentialScope: attached.isDefault ? 'system-shared' : 'external-profile',
          ...(attached.isDefault ? {} : { profileDir: attached.directory }),
        },
      });
      return { ok: true, profile: attached };
    }
    if (agentId === 'claude') {
      writeBindings({
        ...bindings,
        claude: {
          disconnected: false,
          ...(attached.isDefault ? {} : { profileDir: attached.directory }),
        },
      });
      return { ok: true, profile: attached };
    }
    throw new Error('仅支持切换 Codex 或 Claude Code 账号目录。');
  }

  function isClaudeDisconnected() {
    return readBindings().claude?.disconnected === true;
  }

  function resolveBinary(agentId, currentEnv = env) {
    if (agentId === 'codex') {
      return codexExecutable || resolveCliBinary('codex', currentEnv, { platform });
    }
    if (agentId === 'claude') {
      return claudeExecutable || resolveCliBinary('claude', currentEnv, { platform });
    }
    return resolveCliBinary(agentId, currentEnv, { platform });
  }

  function cancelLogin(agentId) {
    const active = activeLogins.get(agentId);
    if (!active) return false;
    active.cancel();
    return true;
  }

  async function loginCodex({ mode = 'browser', signal, onProgress, currentEnv = env } = {}) {
    if (activeLogins.has('codex')) return { ok: false, reason: 'login_in_progress' };
    const sysHome = systemCodexHome(currentEnv);
    const sysAuth = systemCodexAuthPath(currentEnv);
    const localAuth = managedCodexAuthPath();

    if (mode === 'local') {
      const preview = await readCodexLocalAuthPreview(sysHome);
      clearInvalidatedSystemCodexAuthMarker(managedCodexHome);
      if (existsSync(sysAuth)) {
        await fsp.mkdir(managedCodexHome, { recursive: true, mode: 0o700 });
        await relinkSharedCodexAuth(sysAuth, localAuth, platform, execFileImpl);
      } else {
        await fsp.rm(localAuth, { force: true }).catch(() => {});
      }
      const bindings = readBindings();
      writeBindings({ ...bindings, codex: { disconnected: false, credentialScope: 'system-shared' } });
      return {
        ok: true,
        credentialScope: 'system-shared',
        ...(preview.authenticated ? { account: accountFromLocalState(preview, 'system-shared') } : {}),
      };
    }

    const loginMode = mode === 'device-code' ? 'device-code' : 'browser';
    const binary = resolveBinary('codex', currentEnv);
    if (!binary) return { ok: false, reason: 'codex_binary_missing' };

    let cancelled = false;
    let proc;
    const cancel = () => {
      cancelled = true;
      if (proc) terminateCodexLoginProcess(proc, platform);
    };
    activeLogins.set('codex', { cancel });
    const onAbort = () => cancel();
    signal?.addEventListener('abort', onAbort, { once: true });

    try {
      if (signal?.aborted || cancelled) return { ok: false, reason: 'login_cancelled' };
      await ensureManagedCodexConfig();
      // Remove any existing symlink/stale file in managedCodexHome so codex login writes a fresh isolated auth.json
      // without ever mutating the user's ~/.codex/auth.json.
      await fsp.rm(localAuth, { force: true }).catch(() => {});
      if (signal?.aborted || cancelled) return { ok: false, reason: 'login_cancelled' };

      const timeoutBudget = loginTimeoutMs ?? CODEX_LOGIN_TIMEOUT_MS;
      const loginEnv = {
        ...withAugmentedPathEnv(currentEnv, platform),
        CODEX_HOME: managedCodexHome,
      };
      let lastPrompt = {};
      const exitOutcome = await new Promise((resolve) => {
        let settled = false;
        let timedOut = false;
        const stderrTail = [];
        const complete = (value) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(value);
        };
        try {
          proc = spawnImpl(binary, codexLoginArgs(loginMode), {
            shell: false,
            env: loginEnv,
            stdio: ['ignore', 'pipe', 'pipe'],
            detached: platform !== 'win32',
            windowsHide: true,
          });
        } catch (error) {
          complete({ error });
          return;
        }
        const inspect = (chunk) => {
          const parsed = extractCodexLoginPrompt(chunk);
          const changed =
            (parsed.verificationUrl && parsed.verificationUrl !== lastPrompt.verificationUrl) ||
            (parsed.userCode && parsed.userCode !== lastPrompt.userCode);
          if (changed) {
            lastPrompt = { ...lastPrompt, ...parsed };
            onProgress?.({ type: lastPrompt.userCode ? 'device-code' : 'auth-url', ...lastPrompt });
          }
        };
        proc.stdout?.on?.('data', (chunk) => inspect(chunk));
        proc.stderr?.on?.('data', (chunk) => {
          const text = String(chunk).trim();
          if (text) {
            stderrTail.push(text);
            if (stderrTail.length > 5) stderrTail.shift();
          }
          inspect(chunk);
        });
        const timer = setTimeout(() => {
          timedOut = true;
          terminateCodexLoginProcess(proc, platform);
        }, timeoutBudget);
        timer.unref?.();
        proc.once('error', (error) => complete({ error }));
        proc.once('close', (code) => complete({ code, timedOut, stderr: stderrTail.join(' | ') }));
      });

      if (exitOutcome.error) {
        return {
          ok: false,
          reason: exitOutcome.error.code === 'ENOENT' ? 'codex_binary_missing' : 'login_failed',
        };
      }
      const exitState = resolveCodexLoginExitState({
        cancelled: cancelled || Boolean(signal?.aborted),
        timedOut: Boolean(exitOutcome.timedOut),
        exitCode: exitOutcome.code,
        stderr: exitOutcome.stderr || '',
      });
      if (exitState) {
        return { ok: false, reason: exitState.errorReason || 'login_failed' };
      }

      if (existsSync(localAuth)) {
        if (platform === 'win32') {
          await tightenAclWindows(localAuth, execFileImpl).catch(() => {});
        } else {
          await fsp.chmod(localAuth, 0o600).catch(() => {});
        }
      }
      const verified = requireCodexOAuthLoginState(await readCodexLocalAuthState(managedCodexHome));
      if (!verified.authenticated) {
        return {
          ok: false,
          reason: cancelled || signal?.aborted ? 'login_cancelled' : verified.errorReason || 'no_oauth',
        };
      }
      settleInvalidationMarkerAfterLogin(managedCodexHome, sysAuth, localAuth);
      const bindings = readBindings();
      writeBindings({ ...bindings, codex: { disconnected: false, credentialScope: 'instance-isolated' } });
      return {
        ok: true,
        credentialScope: 'instance-isolated',
        account: accountFromLocalState(verified, 'instance-isolated'),
        ...lastPrompt,
      };
    } finally {
      signal?.removeEventListener('abort', onAbort);
      activeLogins.delete('codex');
    }
  }

  async function loginClaude({ mode = 'browser', signal, onProgress, expectedEmail, currentEnv = env } = {}) {
    if (activeLogins.has('claude')) return { ok: false, reason: 'login_in_progress' };

    if (mode === 'local') {
      const bindings = readBindings();
      writeBindings({ ...bindings, claude: { disconnected: false } });
      return { ok: true, credentialScope: 'system-shared' };
    }

    const binary = resolveBinary('claude', currentEnv);
    if (!binary) return { ok: false, reason: 'local_unavailable' };

    const existingBindings = readBindings();
    const targetProfileDir = !existingBindings.claude?.disconnected &&
      typeof existingBindings.claude?.profileDir === 'string' &&
      existsSync(existingBindings.claude.profileDir)
      ? existingBindings.claude.profileDir
      : undefined;

    const controller = new AbortController();
    const combinedSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    activeLogins.set('claude', { cancel: () => controller.abort() });
    try {
      const result = await runClaudeCliLogin({
        binary,
        env: {
          ...withAugmentedPathEnv(currentEnv, platform),
          ...(targetProfileDir ? { CLAUDE_CONFIG_DIR: targetProfileDir } : {}),
        },
        signal: combinedSignal,
        timeoutMs: loginTimeoutMs ?? CLAUDE_LOGIN_TIMEOUT_MS,
        expectedEmail,
        spawnImpl,
        platform,
        onProgress,
      });
      if (!result.ok) return result;
      const bindings = readBindings();
      writeBindings({
        ...bindings,
        claude: {
          disconnected: false,
          ...(targetProfileDir ? { profileDir: targetProfileDir } : {}),
        },
      });
      return { ok: true, credentialScope: targetProfileDir ? 'external-profile' : 'system-shared' };
    } finally {
      activeLogins.delete('claude');
    }
  }

  async function disconnect(agentId, currentEnv = env) {
    cancelLogin(agentId);
    const bindings = readBindings();
    if (agentId === 'codex') {
      const sysAuth = systemCodexAuthPath(currentEnv);
      const localAuth = managedCodexAuthPath();
      const scope = bindings.codex?.credentialScope === 'instance-isolated'
        ? 'instance-isolated'
        : 'system-shared';
      writeInvalidatedSystemCodexAuthMarker(
        managedCodexHome,
        sysAuth,
        CODEX_USER_DISCONNECT_REASON,
        localAuth,
        scope,
      );
      await fsp.rm(localAuth, { force: true }).catch(() => {});
      writeBindings({ ...bindings, codex: { disconnected: true, credentialScope: 'system-shared' } });
      return { ok: true };
    }
    if (agentId === 'claude') {
      writeBindings({ ...bindings, claude: { disconnected: true } });
      return { ok: true };
    }
    return { ok: false, reason: 'unsupported_agent' };
  }

  function close() {
    for (const active of activeLogins.values()) active.cancel();
    activeLogins.clear();
  }

  return {
    rootDir,
    managedCodexHome,
    systemCodexHome,
    systemCodexAuthPath,
    managedCodexAuthPath,
    inspectCodexAuth,
    resolveCodexExecutionEnv,
    resolveClaudeExecutionEnv,
    isClaudeDisconnected,
    scanProfiles,
    attachProfile,
    loginCodex,
    loginClaude,
    cancelLogin,
    isLoginActive: (agentId) => activeLogins.has(agentId),
    disconnect,
    close,
  };
}
