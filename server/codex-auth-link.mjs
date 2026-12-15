// Ported and adapted from makecindy/cindy (apps/desktop/src/main/maker-host/codex-auth-link.ts,
// apps/desktop/src/main/maker-host/codex-auth-file-move.ts & apps/desktop/src/shared/codexHome.ts @ f6ca9a46),
// licensed under Apache-2.0 (Copyright 2026 XD Inc.). Modified for Papertrail single-user ESM server.

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs, { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileP = promisify(execFile);

export function codexHomeDir(env = process.env, home = env.HOME || env.USERPROFILE || os.homedir()) {
  const configured = env.CODEX_HOME;
  if (configured && path.isAbsolute(configured)) return configured;
  return path.join(home, '.codex');
}

const WINDOWS_MOVE_COMMAND = `
$ErrorActionPreference = 'Stop'
try {
  [System.IO.File]::Move($env:PAPERTRAIL_CODEX_MOVE_FROM, $env:PAPERTRAIL_CODEX_MOVE_TO)
} catch {
  [Console]::Error.WriteLine(($_.Exception.GetBaseException().HResult -band 65535))
  exit 1
}
`;

export async function moveCodexAuthFile(source, destination, execFileImpl = execFileP) {
  if (
    !path.isAbsolute(source) ||
    path.dirname(source) !== path.dirname(destination) ||
    source === destination
  ) {
    throw Object.assign(new Error('Codex auth move requires distinct sibling paths'), {
      code: 'EINVAL',
    });
  }
  const before = await fsp.lstat(source, { bigint: true });
  const destinationExists = await fsp.lstat(destination).then(
    () => true,
    (error) => {
      if (error.code === 'ENOENT') return false;
      throw Object.assign(new Error('Codex auth destination is unavailable'), { code: error.code });
    },
  );
  if (destinationExists) {
    throw Object.assign(new Error('Codex auth move failed (EEXIST)'), { code: 'EEXIST' });
  }
  const powershell = path.win32.join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  );
  for (let attempt = 0; ; attempt += 1) {
    try {
      await execFileImpl(
        powershell,
        [
          '-NoLogo',
          '-NoProfile',
          '-NonInteractive',
          '-EncodedCommand',
          Buffer.from(WINDOWS_MOVE_COMMAND, 'utf16le').toString('base64'),
        ],
        {
          windowsHide: true,
          timeout: attempt === 0 ? 15_000 : 60_000,
          maxBuffer: 4096,
          env: {
            ...process.env,
            PAPERTRAIL_CODEX_MOVE_FROM: source,
            PAPERTRAIL_CODEX_MOVE_TO: destination,
          },
        },
      );
      return;
    } catch (error) {
      const [remaining, moved] = await Promise.all([
        fsp.lstat(source, { bigint: true }).catch((err) => (err.code === 'ENOENT' ? null : undefined)),
        fsp.lstat(destination, { bigint: true }).catch((err) => (err.code === 'ENOENT' ? null : undefined)),
      ]);
      if (
        remaining === null &&
        before.ino !== 0n &&
        moved?.ino === before.ino &&
        moved?.dev === before.dev
      ) {
        return;
      }
      const timedOut = error?.killed === true && error?.signal === 'SIGTERM' && error?.code === null;
      if (
        attempt === 0 &&
        timedOut &&
        moved === null &&
        before.ino !== 0n &&
        remaining?.ino === before.ino &&
        remaining.dev === before.dev &&
        remaining.size === before.size &&
        remaining.mtimeNs === before.mtimeNs &&
        remaining.ctimeNs === before.ctimeNs
      ) {
        continue;
      }
      const windowsCode = Number(error?.stderr?.trim());
      const code = timedOut
        ? 'ETIMEDOUT'
        : ({
            2: 'ENOENT',
            3: 'ENOENT',
            5: 'EACCES',
            32: 'EBUSY',
            33: 'EBUSY',
            80: 'EEXIST',
            183: 'EEXIST',
          }[windowsCode] ?? 'EIO');
      throw Object.assign(new Error(`Codex auth move failed (${code})`), { code });
    }
  }
}

export function codexAuthPathsShareEntry(left, right) {
  const a = path.resolve(left);
  const b = path.resolve(right);
  if (a === b) return true;
  if (path.basename(a) !== path.basename(b)) return false;
  try {
    const parentA = fs.statSync(path.dirname(a), { bigint: true });
    const parentB = fs.statSync(path.dirname(b), { bigint: true });
    if (parentA.ino === 0n || parentB.ino === 0n) {
      throw new Error('Cannot establish Codex auth parent directory identity');
    }
    return parentA.dev === parentB.dev && parentA.ino === parentB.ino;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

export function resolveWindowsAclPrincipal(
  env = process.env,
  fallbackUsername = os.userInfo().username,
) {
  const username = env.USERNAME?.trim() || fallbackUsername.trim();
  const domain = env.USERDOMAIN?.trim();
  if (!domain || username.includes('\\') || username.includes('@')) return username;
  return `${domain}\\${username}`;
}

export async function tightenAclWindows(file, execFileImpl = execFileP) {
  const principal = resolveWindowsAclPrincipal();
  await execFileImpl('icacls', [file, '/inheritance:r', '/grant:r', `${principal}:(F)`]);
}

function isWindowsAclDenied(error) {
  const code = error?.code;
  return code === 'EPERM' || code === 'EACCES';
}

async function healWindowsAuthAcl(file, execFileImpl = execFileP) {
  try {
    await execFileImpl('icacls', [file, '/reset']);
    return true;
  } catch {
  }
  try {
    await execFileImpl('icacls', [file, '/grant:r', `${resolveWindowsAclPrincipal()}:F`]);
    return true;
  } catch {
    return false;
  }
}

let sidecarCounter = 0;
const windowsRelinks = new Map();

export async function relinkSharedCodexAuth(
  systemAuth,
  myAuth,
  platform = process.platform,
  execFileImpl = execFileP,
  moveFileImpl = moveCodexAuthFile,
) {
  if (platform !== 'win32') {
    return relinkSharedCodexAuthUnlocked(systemAuth, myAuth, platform, execFileImpl, moveFileImpl);
  }

  const parent = path.dirname(path.resolve(myAuth));
  const realParent = await fsp.realpath(parent).catch(() => parent);
  const key = path.join(realParent, path.basename(myAuth)).toLowerCase();
  const previous = windowsRelinks.get(key) ?? Promise.resolve();
  const result = previous.then(() =>
    relinkSharedCodexAuthUnlocked(systemAuth, myAuth, platform, execFileImpl, moveFileImpl),
  );
  const settled = result.then(() => undefined, () => undefined);
  windowsRelinks.set(key, settled);
  try {
    return await result;
  } finally {
    if (windowsRelinks.get(key) === settled) windowsRelinks.delete(key);
  }
}

async function relinkSharedCodexAuthUnlocked(
  systemAuth,
  myAuth,
  platform,
  execFileImpl,
  moveFileImpl,
) {
  const sidecar = `${myAuth}.${process.pid}.${sidecarCounter++}.linktmp`;

  try {
    await fsp.stat(systemAuth);
    if (codexAuthPathsShareEntry(systemAuth, myAuth)) return { kind: 'same-entry' };
    await fsp.symlink(systemAuth, sidecar, 'file');
  } catch (error) {
    if (platform === 'win32') removeLegacyCodexAuthAlias(systemAuth, myAuth);
    return { kind: 'link-unsupported', error };
  }

  try {
    if (platform === 'win32') {
      try {
        await fsp.rm(myAuth, { force: true });
      } catch (rmError) {
        if (!isWindowsAclDenied(rmError) || !(await healWindowsAuthAcl(myAuth, execFileImpl))) {
          throw rmError;
        }
        await fsp.rm(myAuth, { force: true });
      }
    }
    if (platform === 'win32') await moveFileImpl(sidecar, myAuth, execFileImpl);
    else await fsp.rename(sidecar, myAuth);
    await fsp.rm(sidecar, { force: true }).catch(() => undefined);
    return { kind: 'linked', linkType: 'symlink' };
  } catch (error) {
    await fsp.rm(sidecar, { force: true }).catch(() => undefined);
    if (await pathEntryExists(myAuth)) {
      return { kind: 'swap-failed-intact', error };
    }
    const recovered = await recoverCodexAuth(systemAuth, myAuth, platform, execFileImpl);
    if (recovered) return { kind: 'recovered', error };
    if (await pathEntryExists(myAuth)) {
      return { kind: 'swap-failed-intact', error };
    }
    return { kind: 'lost', error };
  }
}

export async function recoverCodexAuth(
  systemAuth,
  myAuth,
  platform = process.platform,
  execFileImpl = execFileP,
) {
  void platform;
  void execFileImpl;
  try {
    await fsp.stat(systemAuth);
    if (codexAuthPathsShareEntry(systemAuth, myAuth)) return true;
  } catch {
    return false;
  }
  try {
    await fsp.symlink(systemAuth, myAuth, 'file');
    return true;
  } catch {
    return false;
  }
}

export function removeLegacyCodexAuthAlias(systemAuth, myAuth) {
  try {
    if (codexAuthPathsShareEntry(systemAuth, myAuth)) return false;
    const local = fs.lstatSync(myAuth, { bigint: true });
    const system = fs.statSync(systemAuth, { bigint: true });
    if (
      !local.isFile() ||
      local.nlink <= 1n ||
      local.ino === 0n ||
      local.ino !== system.ino ||
      local.dev !== system.dev
    ) {
      return false;
    }
    fs.unlinkSync(myAuth);
    return true;
  } catch {
    return false;
  }
}

function sameSnapshotFile(a, b) {
  return a.isFile() && b.isFile() && a.ino !== 0n && a.dev === b.dev && a.ino === b.ino
    && a.mode === b.mode && a.nlink === b.nlink && a.size === b.size
    && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

async function readMatchingSnapshot(systemAuth, myAuth) {
  let sourceHandle;
  let targetHandle;
  let sourceBytes;
  let targetBytes;
  try {
    const source = await fsp.stat(systemAuth, { bigint: true });
    const target = await fsp.lstat(myAuth, { bigint: true });
    if (!source.isFile() || !target.isFile() || target.nlink !== 1n
      || source.ino === 0n || target.ino === 0n
      || (source.dev === target.dev && source.ino === target.ino)
      || source.size !== target.size || source.size > 1_048_576n
      || (source.mode & 0o777n) !== (target.mode & 0o777n)) return null;
    sourceHandle = await fsp.open(systemAuth, 'r');
    targetHandle = await fsp.open(myAuth, 'r');
    if (!sameSnapshotFile(source, await sourceHandle.stat({ bigint: true }))
      || !sameSnapshotFile(target, await targetHandle.stat({ bigint: true }))) return null;
    const size = Number(source.size);
    sourceBytes = Buffer.alloc(size + 1);
    targetBytes = Buffer.alloc(size + 1);
    const [sourceRead, targetRead] = await Promise.allSettled([
      sourceHandle.read(sourceBytes, 0, size + 1, 0),
      targetHandle.read(targetBytes, 0, size + 1, 0),
    ]);
    if (sourceRead.status !== 'fulfilled' || targetRead.status !== 'fulfilled'
      || sourceRead.value.bytesRead !== size || targetRead.value.bytesRead !== size
      || !sourceBytes.equals(targetBytes)) return null;
    return { source, target };
  } catch {
    return null;
  } finally {
    sourceBytes?.fill(0);
    targetBytes?.fill(0);
    await Promise.all([sourceHandle?.close(), targetHandle?.close()]);
  }
}

export async function copyCodexAuthSnapshot(
  systemAuth,
  myAuth,
  platform = process.platform,
  execFileImpl = execFileP,
  assertCurrent,
  moveFileImpl = moveCodexAuthFile,
) {
  const token = `${process.pid}.${randomUUID()}`;
  const sidecar = `${myAuth}.${token}.copytmp`;
  let sourceStat;
  try {
    if (codexAuthPathsShareEntry(systemAuth, myAuth)) {
      throw new Error('Cannot snapshot a Codex credential onto its own directory entry');
    }
    if (assertCurrent) {
      assertCurrent();
      const matching = await readMatchingSnapshot(systemAuth, myAuth);
      assertCurrent();
      if (matching && sameSnapshotFile(matching.source, fs.statSync(systemAuth, { bigint: true }))
        && sameSnapshotFile(matching.target, fs.lstatSync(myAuth, { bigint: true }))) {
        return { kind: 'copied', unchanged: true };
      }
    }
    sourceStat = await fsp.stat(systemAuth, { bigint: true });
    await fsp.copyFile(systemAuth, sidecar);
    await fsp.chmod(sidecar, Number(sourceStat.mode & 0o777n)).catch(() => undefined);
    const sourceStatAfter = await fsp.stat(systemAuth, { bigint: true });
    if (
      sourceStatAfter.dev !== sourceStat.dev ||
      sourceStatAfter.ino !== sourceStat.ino ||
      sourceStatAfter.mtimeNs !== sourceStat.mtimeNs ||
      sourceStatAfter.size !== sourceStat.size
    ) {
      await fsp.rm(sidecar, { force: true }).catch(() => undefined);
      return { kind: 'source-changed' };
    }
  } catch (error) {
    await fsp.rm(sidecar, { force: true }).catch(() => undefined);
    return { kind: 'copy-unsupported', error };
  }

  try {
    await fsp
      .utimes(
        sidecar,
        codexAuthTimestampSeconds(sourceStat.atimeNs),
        codexAuthTimestampSeconds(sourceStat.mtimeNs),
      )
      .catch(() => undefined);
    assertCurrent?.();
    if (platform === 'win32') {
      try {
        await fsp.rm(myAuth, { force: true });
      } catch (error) {
        if (!isWindowsAclDenied(error) || !(await healWindowsAuthAcl(myAuth, execFileImpl))) {
          throw error;
        }
        await fsp.rm(myAuth, { force: true });
      }
      await moveFileImpl(sidecar, myAuth, execFileImpl);
    } else {
      await fsp.rename(sidecar, myAuth);
    }
    return { kind: 'copied' };
  } catch (error) {
    return {
      kind: (await pathEntryExists(myAuth)) ? 'swap-failed-intact' : 'lost',
      error,
    };
  } finally {
    await fsp.rm(sidecar, { force: true }).catch(() => undefined);
  }
}

export async function copyCodexAuthSnapshotWithRetry(
  systemAuth,
  myAuth,
  platform = process.platform,
  execFileImpl = execFileP,
  assertCurrent,
  moveFileImpl = moveCodexAuthFile,
) {
  let last = { kind: 'source-changed' };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    last = await copyCodexAuthSnapshot(systemAuth, myAuth, platform, execFileImpl, assertCurrent, moveFileImpl);
    if (last.kind !== 'source-changed') return last;
  }
  return last;
}

export function codexAuthLinkAcceptanceFor(relinkKind, sharesIdentity, platform) {
  if (sharesIdentity) return 'accept-shared';
  if (relinkKind !== 'linked') return platform === 'win32' ? 'independent-login' : 'reject';
  return 'reject';
}

export async function codexAuthPathsShareIdentity(left, right) {
  let linkedToRight = false;
  try {
    const link = await fsp.readlink(left);
    linkedToRight = path.resolve(path.dirname(left), link) === path.resolve(right);
  } catch {
  }
  if (linkedToRight) {
    try {
      await fsp.stat(right);
      return true;
    } catch {
      return false;
    }
  }
  try {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const before = await fsp.stat(right, { bigint: true });
      const leftStat = await fsp.stat(left, { bigint: true });
      const after = await fsp.stat(right, { bigint: true });
      if (before.dev !== after.dev || before.ino !== after.ino) continue;
      return (
        leftStat.ino !== 0n &&
        before.ino !== 0n &&
        leftStat.dev === before.dev &&
        leftStat.ino === before.ino
      );
    }
    return false;
  } catch {
    return false;
  }
}

function codexAuthTimestampSeconds(ns) {
  return Number(ns / 1000n) / 1e6;
}

async function pathEntryExists(file) {
  try {
    await fsp.lstat(file);
    return true;
  } catch {
    return false;
  }
}

export async function inspectCodexAuthLink(systemAuth, myAuth) {
  let system;
  try {
    system = await fsp.stat(systemAuth, { bigint: true });
  } catch {
    system = null;
  }
  const base = system
    ? {
        systemAuthMtimeMs: Number(system.mtimeMs),
        systemAuthLinkCount: Number(system.nlink),
      }
    : {};
  let local;
  try {
    local = await fsp.lstat(myAuth, { bigint: true });
  } catch {
    return { ...base, linkType: 'missing', healthy: false };
  }
  if (!system) {
    return {
      linkType: local.isSymbolicLink() ? 'dangling-symlink' : local.isFile() ? 'file' : 'unknown',
      healthy: false,
    };
  }
  let resolved;
  try {
    resolved = await fsp.stat(myAuth, { bigint: true });
  } catch {
    return { ...base, linkType: 'dangling-symlink', healthy: false };
  }
  const same =
    resolved.ino !== 0n &&
    system.ino !== 0n &&
    resolved.dev === system.dev &&
    resolved.ino === system.ino;
  const linkType = local.isSymbolicLink()
    ? 'symlink'
    : same && local.nlink > 1n
      ? 'hardlink'
      : 'file';
  return { ...base, linkType, healthy: same };
}
