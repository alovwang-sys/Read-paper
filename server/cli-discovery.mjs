// Adapted from makecindy/cindy (apps/desktop/src/main/agent-binaries/linux-runtime-fallback.ts &
// packages/maker-core/src/agents/claude-code/env-builder.ts @ f6ca9a46),
// licensed under Apache-2.0 (Copyright 2026 XD Inc.). Modified for Papertrail cross-platform CLI discovery.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const SENSITIVE_ANTHROPIC_ENV_KEYS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_CUSTOM_HEADERS',
  'ANTHROPIC_BASE_URL',
];

export function cleanClaudeEnv(env = process.env) {
  const sensitive = new Set(SENSITIVE_ANTHROPIC_ENV_KEYS);
  const out = {};
  for (const [key, value] of Object.entries(env)) {
    if (sensitive.has(key)) continue;
    if (typeof value === 'string') out[key] = value;
  }
  return out;
}

function parseSemverTuple(name) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(name);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareSemverDesc(left, right) {
  const a = parseSemverTuple(left);
  const b = parseSemverTuple(right);
  if (a && b) {
    for (let i = 0; i < 3; i += 1) {
      if (a[i] !== b[i]) return b[i] - a[i];
    }
  }
  if (a && !b) return -1;
  if (!a && b) return 1;
  return right.localeCompare(left);
}

function discoverNvmBinDirs(home, readdirImpl = fs.readdirSync) {
  if (!home) return [];
  const root = path.posix.join(home, '.nvm', 'versions', 'node');
  try {
    const entries = readdirImpl(root, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort(compareSemverDesc)
      .map((version) => path.posix.join(root, version, 'bin'));
  } catch {
    return [];
  }
}

export function extraCliSearchDirs(env = process.env, home = env.HOME || env.USERPROFILE || os.homedir(), platform = process.platform, options = {}) {
  const dirs = [];
  if (platform === 'win32') {
    const appData = env.APPDATA || (home ? path.win32.join(home, 'AppData', 'Roaming') : '');
    const localAppData = env.LOCALAPPDATA || (home ? path.win32.join(home, 'AppData', 'Local') : '');
    if (appData) dirs.push(path.win32.join(appData, 'npm'));
    if (localAppData) {
      dirs.push(
        path.win32.join(localAppData, 'Programs', 'claude'),
        path.win32.join(localAppData, 'Programs', 'codex'),
        path.win32.join(localAppData, 'pnpm'),
      );
    }
    if (home) {
      dirs.push(
        path.win32.join(home, '.local', 'bin'),
        path.win32.join(home, '.volta', 'bin'),
        path.win32.join(home, '.opencode', 'bin'),
        path.win32.join(home, 'scoop', 'shims'),
        path.win32.join(home, '.bun', 'bin'),
        path.win32.join(home, '.cargo', 'bin'),
      );
    }
    return dirs.filter(Boolean);
  }

  if (platform === 'darwin') {
    dirs.push('/opt/homebrew/bin', '/usr/local/bin');
  } else {
    dirs.push('/usr/local/bin', '/usr/bin');
  }
  if (home) {
    dirs.push(
      path.posix.join(home, '.local', 'bin'),
      path.posix.join(home, '.npm-global', 'bin'),
      path.posix.join(home, '.npm', 'bin'),
      path.posix.join(home, '.opencode', 'bin'),
      path.posix.join(home, '.local', 'node', 'bin'),
      path.posix.join(home, '.volta', 'bin'),
      path.posix.join(home, '.fnm', 'current', 'bin'),
      path.posix.join(home, '.asdf', 'shims'),
      path.posix.join(home, '.mise', 'shims'),
      path.posix.join(home, '.bun', 'bin'),
      path.posix.join(home, '.cargo', 'bin'),
      ...(platform === 'darwin'
        ? [path.posix.join(home, 'Library', 'pnpm')]
        : [path.posix.join(home, '.local', 'share', 'pnpm')]),
      ...discoverNvmBinDirs(home, options.readdirImpl),
    );
  }
  return dirs.filter(Boolean);
}

export function augmentRuntimePath(env = process.env, home = env.HOME || env.USERPROFILE || os.homedir(), platform = process.platform, options = {}) {
  const delimiter = platform === 'win32' ? ';' : ':';
  const rawPath = platform === 'win32' ? (env.PATH || env.Path || '') : (env.PATH || '');
  const existing = rawPath.split(delimiter).map((part) => part.trim()).filter(Boolean);
  const extra = extraCliSearchDirs(env, home, platform, options);
  const seen = new Set();
  const merged = [];
  for (const dir of [...existing, ...extra]) {
    const key = platform === 'win32' ? dir.toLowerCase() : dir;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(dir);
  }
  return merged.join(delimiter);
}

function isExecutablePosix(filePath) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function isReadableFile(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function resolveCliBinary(name, env = process.env, options = {}) {
  if (typeof name !== 'string' || !name.trim()) return name;
  const trimmed = name.trim();
  if (trimmed.includes('/') || trimmed.includes('\\')) return trimmed;
  const platform = options.platform ?? process.platform;
  const home = options.home ?? env.HOME ?? env.USERPROFILE ?? os.homedir();
  const delimiter = platform === 'win32' ? ';' : ':';
  const searchPath = options.useExactPath
    ? (platform === 'win32' ? (env.PATH || env.Path || '') : (env.PATH || ''))
    : augmentRuntimePath(env, home, platform, options);
  const dirs = searchPath.split(delimiter).filter(Boolean);

  if (platform === 'win32') {
    const hasExt = /\.[A-Za-z0-9]+$/.test(trimmed);
    const extensions = hasExt ? [''] : ['.exe', '.cmd', '.bat', '.com', ''];
    for (const dir of dirs) {
      for (const ext of extensions) {
        const candidate = path.win32.join(dir, `${trimmed}${ext}`);
        if (isReadableFile(candidate)) return candidate;
      }
    }
    return trimmed;
  }

  for (const dir of dirs) {
    const candidate = path.posix.join(dir, trimmed);
    if (isExecutablePosix(candidate)) return candidate;
  }
  return trimmed;
}

export function withAugmentedPathEnv(env = process.env, platform = process.platform, options = {}) {
  const home = options.home ?? env.HOME ?? env.USERPROFILE ?? os.homedir();
  const nextPath = augmentRuntimePath(env, home, platform, options);
  return { ...env, PATH: nextPath };
}
