// Ported and adapted from makecindy/cindy (apps/desktop/src/main/subscription-accounts/existingLogins.ts &
// apps/desktop/src/main/subscription-accounts/nativeCli.ts @ f6ca9a46),
// licensed under Apache-2.0 (Copyright 2026 XD Inc.). Modified for Papertrail single-user local ESM server.

import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { opendir, realpath, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { cleanClaudeEnv, resolveCliBinary, withAugmentedPathEnv } from './cli-discovery.mjs';
import { codexHomeDir } from './codex-auth-link.mjs';
import { readCodexLocalAuthPreview } from './codex-auth-invalidation.mjs';
import {
  CLAUDE_CLI_STATUS_ARGS,
  CLAUDE_CLI_TEXT_STATUS_ARGS,
  needsClaudeTextStatusFallback,
  parseClaudeCliLoginStatus,
} from './claude-auth.mjs';

export const PROFILE_RECEIPT_TTL_MS = 10 * 60 * 1000;
const MAX_PROFILE_PROBES = 12;
const MAX_RECEIPTS = 256;
const CLAUDE_PROFILE_PROBE_TIMEOUT_MS = 6_000;

function cliPrefix(agentId) {
  return agentId === 'claude' ? '.claude' : '.codex';
}

export function profileDirectoryKey(directory, platform = process.platform) {
  const resolved = path.resolve(directory);
  return platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export async function validateExternalProfileDirectory(input, { stateDir, home, platform = process.platform } = {}) {
  if (typeof input !== 'string' || !input.trim() || input.length > 4096 || input.includes('\0') || !path.isAbsolute(input)) {
    throw new Error('请提供有效的绝对配置目录路径。');
  }
  let directory;
  try {
    directory = await realpath(input);
    const info = await stat(directory);
    if (!info.isDirectory()) throw new Error('not a dir');
  } catch {
    throw new Error('所选配置目录不存在或无法访问。');
  }
  const resolvedHome = await realpath(home || os.homedir()).catch(() => path.resolve(home || os.homedir()));
  const managedRoot = stateDir ? await realpath(stateDir).catch(() => path.resolve(stateDir)) : undefined;
  const isSameOrInside = (root, target) => {
    const rel = path.relative(
      platform === 'win32' ? root.toLowerCase() : root,
      platform === 'win32' ? target.toLowerCase() : target,
    );
    return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
  };
  if (
    (managedRoot && isSameOrInside(managedRoot, directory)) ||
    profileDirectoryKey(directory, platform) === profileDirectoryKey(resolvedHome, platform) ||
    path.dirname(directory) === directory ||
    directory.split(path.sep).some((part) => /^\.(?:claude|codex)-(?:cindy|papertrail)-/i.test(part))
  ) {
    throw new Error('不能选择系统根目录、用户主目录或应用内部托管目录作为外部账号目录。');
  }
  return directory;
}

function runQuickCli(binary, args, { env, timeoutMs = CLAUDE_PROFILE_PROBE_TIMEOUT_MS, spawnImpl = spawn }) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawnImpl(binary, args, {
        env,
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (error) {
      reject(error);
      return;
    }
    let output = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGTERM'); } catch {}
    }, timeoutMs);
    timer.unref?.();
    child.stdout?.setEncoding?.('utf8');
    child.stdout?.on?.('data', (chunk) => {
      if (output.length < 256 * 1024) output += String(chunk);
    });
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(new Error('timeout'));
        return;
      }
      resolve({ code, output });
    });
  });
}

function hasClaudeDirectoryEvidence(directory, isDefault) {
  if (isDefault) return true;
  for (const name of ['.credentials.json', 'settings.json', 'config.json', 'projects', 'statsig', '.claude.json']) {
    if (fs.existsSync(path.join(directory, name))) return true;
  }
  return false;
}

async function probeClaudeDirectory(directory, { isDefault, env, spawnImpl = spawn, platform = process.platform, claudeExecutable }) {
  if (!hasClaudeDirectoryEvidence(directory, isDefault)) return null;
  const binary = claudeExecutable || env.CLAUDE_BIN || resolveCliBinary('claude', env, { platform });
  if (!binary) return null;
  const probeEnv = {
    ...cleanClaudeEnv(withAugmentedPathEnv(env, platform)),
    ...(isDefault && !env.CLAUDE_CONFIG_DIR ? {} : { CLAUDE_CONFIG_DIR: directory }),
  };
  let statusRes;
  try {
    statusRes = await runQuickCli(binary, CLAUDE_CLI_STATUS_ARGS, { env: probeEnv, spawnImpl });
  } catch {
    return null;
  }
  let parsed = parseClaudeCliLoginStatus(statusRes.output);
  if (!parsed?.loggedIn) return null;
  if (needsClaudeTextStatusFallback(statusRes.output, parsed)) {
    try {
      const textRes = await runQuickCli(binary, CLAUDE_CLI_TEXT_STATUS_ARGS, {
        env: probeEnv,
        timeoutMs: 3_000,
        spawnImpl,
      });
      if (textRes.output.trim()) parsed = parseClaudeCliLoginStatus(statusRes.output, textRes.output) || parsed;
    } catch {
    }
  }
  return {
    identity: parsed.email,
    plan: parsed.plan,
    authKind: parsed.authKind || 'unknown',
    accountKey: parsed.email
      ? createHash('sha256').update(JSON.stringify(['claude', parsed.email.toLowerCase(), directory])).digest('hex')
      : undefined,
  };
}

async function probeCodexDirectory(directory) {
  const preview = await readCodexLocalAuthPreview(directory);
  if (!preview?.authenticated) return null;
  return {
    identity: preview.identity,
    plan: preview.plan,
    authKind: preview.authSource === 'oauth' ? 'subscription' : preview.authSource === 'api-key' ? 'api-key' : 'unknown',
    accountKey: preview.accountKey,
  };
}

export function createProfileScanner({
  stateDir,
  env = process.env,
  spawnImpl = spawn,
  platform = process.platform,
  claudeExecutable,
} = {}) {
  const receipts = new Map();

  function pruneReceipts(now = Date.now()) {
    for (const [key, entry] of receipts) {
      if (entry.expiresAt <= now) receipts.delete(key);
    }
  }

  function issueReceipt(entry) {
    pruneReceipts();
    if (receipts.size >= MAX_RECEIPTS) {
      const oldest = receipts.keys().next().value;
      if (oldest) receipts.delete(oldest);
    }
    const receipt = randomUUID();
    receipts.set(receipt, { ...entry, expiresAt: Date.now() + PROFILE_RECEIPT_TTL_MS });
    return receipt;
  }

  function defaultProfileDir(agentId, currentEnv = env) {
    const home = currentEnv.HOME || currentEnv.USERPROFILE || os.homedir();
    if (agentId === 'codex') return codexHomeDir(currentEnv, home);
    return currentEnv.CLAUDE_CONFIG_DIR?.trim()
      ? path.resolve(currentEnv.CLAUDE_CONFIG_DIR.trim())
      : path.join(home, '.claude');
  }

  async function inspectDirectory(agentId, inputDir, { currentEnv = env, activeDir, disconnected = false } = {}) {
    if (!['codex', 'claude'].includes(agentId)) throw new Error('仅支持扫描 Codex 或 Claude Code 目录。');
    const home = currentEnv.HOME || currentEnv.USERPROFILE || os.homedir();
    const directory = await validateExternalProfileDirectory(inputDir, { stateDir, home, platform });
    const defaultDir = await realpath(defaultProfileDir(agentId, currentEnv)).catch(() => path.resolve(defaultProfileDir(agentId, currentEnv)));
    const isDefault = profileDirectoryKey(directory, platform) === profileDirectoryKey(defaultDir, platform);
    const activeResolved = activeDir
      ? await realpath(activeDir).catch(() => path.resolve(activeDir))
      : undefined;
    const isActive = !disconnected && Boolean(
      activeResolved && profileDirectoryKey(directory, platform) === profileDirectoryKey(activeResolved, platform),
    );
    const probed = agentId === 'codex'
      ? await probeCodexDirectory(directory)
      : await probeClaudeDirectory(directory, { isDefault, env: currentEnv, spawnImpl, platform, claudeExecutable });
    if (!probed) return null;

    const receipt = issueReceipt({
      agentId,
      directory,
      identity: probed.identity,
      accountKey: probed.accountKey,
      isDefault,
    });
    return {
      agentId,
      directory,
      label: path.basename(directory),
      ...(probed.identity ? { identity: probed.identity } : {}),
      ...(probed.plan ? { plan: probed.plan } : {}),
      authKind: probed.authKind,
      isDefault,
      isActive,
      receipt,
    };
  }

  async function scanProfiles(agentId, { currentEnv = env, activeDir, disconnected = false } = {}) {
    if (!['codex', 'claude'].includes(agentId)) throw new Error('仅支持扫描 Codex 或 Claude Code 目录。');
    const home = currentEnv.HOME || currentEnv.USERPROFILE || os.homedir();
    const base = await realpath(home).catch(() => path.resolve(home));
    const prefix = cliPrefix(agentId);
    const defaultDir = defaultProfileDir(agentId, currentEnv);

    const candidateDirs = [];
    const seenKeys = new Set();
    const pushCandidate = (dirPath) => {
      const key = profileDirectoryKey(dirPath, platform);
      if (seenKeys.has(key)) return;
      seenKeys.add(key);
      candidateDirs.push(dirPath);
    };

    if (fs.existsSync(defaultDir)) pushCandidate(defaultDir);
    if (activeDir && fs.existsSync(activeDir)) pushCandidate(activeDir);

    try {
      const dir = await opendir(base);
      const discovered = [];
      for await (const entry of dir) {
        if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
        const isBase = entry.name === prefix;
        const isVariant = entry.name.startsWith(`${prefix}-`) && !/-(?:cindy|papertrail)-/i.test(entry.name);
        if (!isBase && !isVariant) continue;
        discovered.push(path.join(base, entry.name));
      }
      discovered.sort((a, b) => a.localeCompare(b));
      for (const candidate of discovered) pushCandidate(candidate);
    } catch {
    }

    const profiles = [];
    const seenRealDirs = new Set();
    let probes = 0;
    for (const candidate of candidateDirs) {
      if (probes >= MAX_PROFILE_PROBES) break;
      let real;
      try {
        real = await validateExternalProfileDirectory(candidate, { stateDir, home, platform });
      } catch {
        continue;
      }
      const realKey = profileDirectoryKey(real, platform);
      if (seenRealDirs.has(realKey)) continue;
      seenRealDirs.add(realKey);
      probes += 1;
      const result = await inspectDirectory(agentId, real, { currentEnv, activeDir, disconnected }).catch(() => null);
      if (result) profiles.push(result);
    }
    return profiles;
  }

  async function verifyAttachment(agentId, { receipt, directory, currentEnv = env } = {}) {
    if (!['codex', 'claude'].includes(agentId)) throw new Error('仅支持切换 Codex 或 Claude Code 目录。');
    if (receipt) {
      pruneReceipts();
      const reviewed = receipts.get(receipt);
      if (!reviewed || reviewed.agentId !== agentId || reviewed.expiresAt <= Date.now()) {
        throw new Error('扫描结果已过期，请重新扫描账号目录。');
      }
      receipts.delete(receipt);
      const fresh = await inspectDirectory(agentId, reviewed.directory, { currentEnv });
      if (
        !fresh ||
        profileDirectoryKey(fresh.directory, platform) !== profileDirectoryKey(reviewed.directory, platform) ||
        (reviewed.identity && fresh.identity?.toLowerCase() !== reviewed.identity.toLowerCase())
      ) {
        throw new Error('该目录中的登录账号已发生变化，请重新扫描后再切换。');
      }
      return {
        directory: fresh.directory,
        isDefault: fresh.isDefault,
        label: fresh.label,
        identity: fresh.identity,
        plan: fresh.plan,
        authKind: fresh.authKind,
      };
    }

    if (directory) {
      const fresh = await inspectDirectory(agentId, directory, { currentEnv });
      if (!fresh) throw new Error('该目录中未检测到有效的登录凭据。');
      return {
        directory: fresh.directory,
        isDefault: fresh.isDefault,
        label: fresh.label,
        identity: fresh.identity,
        plan: fresh.plan,
        authKind: fresh.authKind,
      };
    }

    throw new Error('请先选择要切换的账号目录。');
  }

  return {
    scanProfiles,
    inspectDirectory,
    verifyAttachment,
  };
}
