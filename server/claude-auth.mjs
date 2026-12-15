// Ported and adapted from makecindy/cindy (packages/maker-core/src/agents/claude-code/cli-login-status.ts &
// apps/desktop/src/main/maker-host/claude-native-cli.ts @ f6ca9a46),
// licensed under Apache-2.0 (Copyright 2026 XD Inc.). Modified for Papertrail Node ESM runtime
// (omits node-pty setup-token and cloud proxy bridge; classifies API-key and legacy CLI statuses gracefully).

import { spawn } from 'node:child_process';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { cleanClaudeEnv } from './cli-discovery.mjs';
import { formatClaudeSubscriptionPlanLabel } from './subscription-plan-label.mjs';

export const CLAUDE_CLI_STATUS_ARGS = ['auth', 'status', '--json'];
export const CLAUDE_CLI_TEXT_STATUS_ARGS = ['auth', 'status', '--text'];
export const CLAUDE_LOGIN_CLI_ENV = 'PAPERTRAIL_CLAUDE_LOGIN_CLI';
export const CLAUDE_LOGIN_ARGS_ENV = 'PAPERTRAIL_CLAUDE_LOGIN_ARGS';
export const CLAUDE_LOGIN_CANCELLED_EXIT_CODE = 130;
const WINDOWS_LOGIN_STOP_GRACE_MS = 5_000;
const DEFAULT_LOGIN_TIMEOUT_MS = 5 * 60 * 1000;

const WINDOWS_LOGIN_SUPERVISOR = [
  "$ErrorActionPreference = 'Stop'",
  "$ProgressPreference = 'SilentlyContinue'",
  `$p = Start-Process -FilePath $env:${CLAUDE_LOGIN_CLI_ENV} -ArgumentList $env:${CLAUDE_LOGIN_ARGS_ENV} -WindowStyle Normal -PassThru`,
  '$null = $p.Handle',
  '$in = [Console]::OpenStandardInput()',
  '$buf = New-Object byte[] 1',
  '$read = $in.ReadAsync($buf, 0, 1)',
  'while (-not $p.HasExited) {',
  '  if ($read.IsCompleted) {',
  '    try { $p.Kill() } catch {}',
  '    $p.WaitForExit(5000) | Out-Null',
  `    exit ${CLAUDE_LOGIN_CANCELLED_EXIT_CODE}`,
  '  }',
  '  Start-Sleep -Milliseconds 100',
  '}',
  'exit $p.ExitCode',
].join('\n');

export function quoteWindowsCommandLineArg(arg) {
  if (arg !== '' && !/[\s"]/.test(arg)) return arg;
  let quoted = '"';
  let backslashes = 0;
  for (const ch of arg) {
    if (ch === '\\') {
      backslashes += 1;
      continue;
    }
    quoted += ch === '"' ? '\\'.repeat(backslashes * 2 + 1) : '\\'.repeat(backslashes);
    quoted += ch;
    backslashes = 0;
  }
  return `${quoted}${'\\'.repeat(backslashes * 2)}"`;
}

export function buildWindowsVisibleConsoleSpawn(
  binary,
  args,
  systemRoot = process.env.SystemRoot ?? 'C:\\Windows',
) {
  return {
    file: path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    args: [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(WINDOWS_LOGIN_SUPERVISOR, 'utf16le').toString('base64'),
    ],
    env: {
      [CLAUDE_LOGIN_CLI_ENV]: binary,
      [CLAUDE_LOGIN_ARGS_ENV]: args.map(quoteWindowsCommandLineArg).join(' '),
    },
  };
}

function optionalString(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function displayName(value) {
  const name = optionalString(value);
  return name && name.length <= 128 && !/\p{Cc}/u.test(name) ? name : undefined;
}

function statusRecord(stdout) {
  if (typeof stdout !== 'string') return null;
  const cleaned = stripVTControlCharacters(stdout).trim();
  if (!cleaned) return null;
  try {
    const parsed = JSON.parse(cleaned);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        const parsed = JSON.parse(cleaned.slice(start, end + 1));
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
      } catch {
        return null;
      }
    }
    return null;
  }
}

function textDisplayName(record, stdout) {
  const fields = new Map();
  for (const line of stripVTControlCharacters(stdout).split(/\r?\n/)) {
    const match = /^\s*(Login method|Email|Organization):\s*(.*?)\s*$/.exec(line);
    if (!match) continue;
    if (fields.has(match[1])) return undefined;
    fields.set(match[1], match[2]);
  }
  const email = optionalString(record.email);
  const orgName = optionalString(record.orgName);
  const orgId = optionalString(record.orgId);
  if (!email || fields.get('Email') !== email || (!orgName && !orgId)) return undefined;
  const organization = fields.get('Organization');
  if (
    organization !== (orgName ?? orgId) &&
    !(orgName && orgId && organization === `${orgName} · ${orgId}`)
  ) {
    return undefined;
  }
  const match = /^Claude (.+) account$/.exec(fields.get('Login method') ?? '');
  return match ? displayName(match[1]) : undefined;
}

export function parseClaudeCliLoginStatus(stdout, textStdout) {
  const record = statusRecord(stdout);
  if (!record || typeof record.loggedIn !== 'boolean') return null;
  const authMethod = optionalString(record.authMethod);
  const apiProvider = optionalString(record.apiProvider);
  const apiKeySource = optionalString(record.apiKeySource);
  if (!record.loggedIn || authMethod === 'none') return { loggedIn: false };

  const email = optionalString(record.email);
  const expiry = optionalString(record.loginExpiresAt);
  const loginExpiresAt = expiry && expiry.length <= 64 && Number.isFinite(Date.parse(expiry))
    ? new Date(expiry).toISOString()
    : undefined;

  const isFirstPartySubscription =
    authMethod === 'claude.ai' &&
    apiKeySource === undefined &&
    (apiProvider === undefined || apiProvider === 'firstParty');

  if (isFirstPartySubscription) {
    const subscriptionType = optionalString(record.subscriptionType);
    const planTier = optionalString(record.planTier);
    const planDisplayName = displayName(record.planDisplayName)
      ?? (textStdout ? textDisplayName(record, textStdout) : undefined);
    const plan = formatClaudeSubscriptionPlanLabel(subscriptionType, planTier, planDisplayName) ?? undefined;
    return {
      loggedIn: true,
      authKind: 'subscription',
      authMethod,
      ...(subscriptionType ? { subscriptionType } : {}),
      ...(planTier ? { planTier } : {}),
      ...(planDisplayName ? { planDisplayName } : {}),
      ...(plan ? { plan } : {}),
      ...(email ? { email } : {}),
      ...(loginExpiresAt ? { loginExpiresAt } : {}),
    };
  }

  const isApiKey =
    apiKeySource !== undefined ||
    authMethod === 'api_key' ||
    authMethod === 'oauth_token' ||
    (apiProvider !== undefined && apiProvider !== 'firstParty');

  if (isApiKey) {
    return {
      loggedIn: true,
      authKind: 'api-key',
      notSubscription: true,
      ...(authMethod ? { authMethod } : {}),
      ...(apiKeySource ? { apiKeySource } : {}),
      ...(apiProvider ? { apiProvider } : {}),
      ...(email ? { email } : {}),
      ...(loginExpiresAt ? { loginExpiresAt } : {}),
    };
  }

  // Legacy CLI / minimal payload (e.g. `{"loggedIn":true}`) remains compatible.
  const subscriptionType = optionalString(record.subscriptionType);
  const planTier = optionalString(record.planTier);
  const planDisplayName = displayName(record.planDisplayName);
  const plan = formatClaudeSubscriptionPlanLabel(subscriptionType, planTier, planDisplayName) ?? undefined;
  return {
    loggedIn: true,
    authKind: 'unknown',
    ...(authMethod ? { authMethod } : {}),
    ...(plan ? { plan } : {}),
    ...(email ? { email } : {}),
    ...(loginExpiresAt ? { loginExpiresAt } : {}),
  };
}

export function needsClaudeTextStatusFallback(stdout, parsed) {
  if (!parsed?.loggedIn || parsed.authKind !== 'subscription' || parsed.planDisplayName || !parsed.email) {
    return false;
  }
  const record = statusRecord(stdout);
  if (!record) return false;
  return Boolean(optionalString(record.orgName) || optionalString(record.orgId));
}

function killProcessTree(child, platform = process.platform, signal = 'SIGTERM') {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (platform !== 'win32' && typeof child.pid === 'number') {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
    }
  }
  try {
    child.kill(signal);
  } catch {
  }
}

export function runClaudeCliLogin({
  binary,
  env = process.env,
  signal,
  timeoutMs = DEFAULT_LOGIN_TIMEOUT_MS,
  expectedEmail,
  spawnImpl = spawn,
  platform = process.platform,
  onProgress,
}) {
  if (!binary) return Promise.resolve({ ok: false, reason: 'local_unavailable' });
  const args = ['auth', 'login', '--claudeai', ...(expectedEmail?.trim() ? ['--email', expectedEmail.trim()] : [])];
  const loginEnv = cleanClaudeEnv(env);
  const visibleConsole = platform === 'win32' && spawnImpl === spawn;

  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ ok: false, reason: 'login_cancelled' });
      return;
    }
    let child;
    try {
      if (visibleConsole) {
        const launch = buildWindowsVisibleConsoleSpawn(binary, args);
        child = spawnImpl(launch.file, launch.args, {
          env: { ...loginEnv, ...launch.env },
          shell: false,
          stdio: ['pipe', 'ignore', 'ignore'],
          windowsHide: true,
        });
      } else {
        child = spawnImpl(binary, args, {
          env: loginEnv,
          shell: false,
          detached: platform !== 'win32',
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        });
      }
    } catch {
      resolve({ ok: false, reason: 'local_unavailable' });
      return;
    }

    let settled = false;
    let reason;
    let forceStop;
    let publishedUrl = false;
    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(forceStop);
      signal?.removeEventListener('abort', onAbort);
      resolve(outcome);
    };

    const stop = (why) => {
      if (reason) return;
      reason = why;
      if (!visibleConsole) {
        killProcessTree(child, platform, 'SIGTERM');
        forceStop = setTimeout(() => killProcessTree(child, platform, 'SIGKILL'), 1500);
        forceStop.unref?.();
        return;
      }
      try { child.stdin?.end(); } catch {}
      forceStop = setTimeout(() => killProcessTree(child, platform, 'SIGKILL'), WINDOWS_LOGIN_STOP_GRACE_MS);
      forceStop.unref?.();
    };

    const timer = setTimeout(() => stop('timeout'), timeoutMs);
    timer.unref?.();
    const onAbort = () => stop('login_cancelled');
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdin?.on?.('error', () => {});

    const inspectChunk = (chunk) => {
      if (publishedUrl || !onProgress) return;
      const text = stripVTControlCharacters(String(chunk));
      const match = text.match(/https:\/\/(?:claude\.ai|console\.anthropic\.com)\/[^\s"'<>]+/);
      if (!match) return;
      try {
        const parsed = new URL(match[0]);
        if (parsed.protocol === 'https:' && !parsed.username && !parsed.password) {
          publishedUrl = true;
          onProgress({ type: 'auth-url', verificationUrl: parsed.href });
        }
      } catch {
      }
    };

    child.stdout?.on?.('data', inspectChunk);
    child.stderr?.on?.('data', inspectChunk);

    child.once('error', () => finish({ ok: false, reason: reason || 'local_unavailable' }));
    child.once('close', (code) => {
      if (code === 0 && !signal?.aborted) {
        finish({ ok: true });
        return;
      }
      if (reason === 'login_cancelled' || signal?.aborted || code === CLAUDE_LOGIN_CANCELLED_EXIT_CODE) {
        finish({ ok: false, reason: 'login_cancelled' });
        return;
      }
      if (reason === 'timeout') {
        finish({ ok: false, reason: 'timeout' });
        return;
      }
      finish({ ok: false, reason: 'login_failed' });
    });
  });
}
