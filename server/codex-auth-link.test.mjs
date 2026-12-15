import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  codexAuthLinkAcceptanceFor,
  codexAuthPathsShareEntry,
  codexAuthPathsShareIdentity,
  codexHomeDir,
  copyCodexAuthSnapshot,
  inspectCodexAuthLink,
  recoverCodexAuth,
  relinkSharedCodexAuth,
} from './codex-auth-link.mjs';

const SYSTEM_CONTENT = JSON.stringify({ tokens: { access_token: 'system-token' } });
const MY_CONTENT = JSON.stringify({ tokens: { access_token: 'stale-local-token' } });

function makeFixture(t) {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-auth-link-test-'));
  const systemAuth = path.join(tmpRoot, 'system', 'auth.json');
  const myAuth = path.join(tmpRoot, 'codex-home', 'auth.json');
  fs.mkdirSync(path.dirname(systemAuth), { recursive: true });
  fs.mkdirSync(path.dirname(myAuth), { recursive: true });
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));
  return { tmpRoot, systemAuth, myAuth };
}

function sameInode(a, b) {
  const sa = fs.statSync(a, { bigint: true });
  const sb = fs.statSync(b, { bigint: true });
  return sa.dev === sb.dev && sa.ino === sb.ino;
}

test('codexHomeDir honors absolute CODEX_HOME and falls back to ~/.codex', () => {
  assert.equal(codexHomeDir({ CODEX_HOME: '/tmp/custom-codex' }, '/Users/tester'), '/tmp/custom-codex');
  assert.equal(codexHomeDir({ CODEX_HOME: 'relative/path' }, '/Users/tester'), path.join('/Users/tester', '.codex'));
  assert.equal(codexHomeDir({}, '/Users/tester'), path.join('/Users/tester', '.codex'));
});

test('relinkSharedCodexAuth atomically replaces existing file with symlink and leaves no sidecars', async (t) => {
  const { systemAuth, myAuth } = makeFixture(t);
  fs.writeFileSync(systemAuth, SYSTEM_CONTENT);
  fs.writeFileSync(myAuth, MY_CONTENT);

  const out = await relinkSharedCodexAuth(systemAuth, myAuth, 'darwin');
  assert.equal(out.kind, 'linked');
  assert.equal(out.linkType, 'symlink');
  assert.equal(fs.lstatSync(myAuth).isSymbolicLink(), true);
  assert.equal(sameInode(systemAuth, myAuth), true);
  assert.equal(fs.readFileSync(myAuth, 'utf8'), SYSTEM_CONTENT);
  assert.deepEqual(
    fs.readdirSync(path.dirname(myAuth)).filter((name) => name.includes('.linktmp')),
    [],
  );
  const diag = await inspectCodexAuthLink(systemAuth, myAuth);
  assert.equal(diag.linkType, 'symlink');
  assert.equal(diag.healthy, true);
  assert.equal(await codexAuthPathsShareIdentity(myAuth, systemAuth), true);
});

test('relinkSharedCodexAuth symlink automatically follows atomic replacement of system auth.json', async (t) => {
  const { systemAuth, myAuth } = makeFixture(t);
  fs.writeFileSync(systemAuth, SYSTEM_CONTENT);
  await relinkSharedCodexAuth(systemAuth, myAuth, 'darwin');
  const oldInode = fs.statSync(myAuth, { bigint: true }).ino;

  const refreshed = JSON.stringify({ tokens: { access_token: 'refreshed-token' } });
  const tmpFile = `${systemAuth}.new`;
  fs.writeFileSync(tmpFile, refreshed);
  fs.renameSync(tmpFile, systemAuth);

  assert.equal(fs.readFileSync(myAuth, 'utf8'), refreshed);
  assert.notEqual(fs.statSync(myAuth, { bigint: true }).ino, oldInode);
  assert.equal(await codexAuthPathsShareIdentity(myAuth, systemAuth), true);
});

test('directory alias protection prevents relink/snapshot/recover from touching native entry', async (t) => {
  const { systemAuth, myAuth } = makeFixture(t);
  fs.rmdirSync(path.dirname(myAuth));
  fs.symlinkSync(path.dirname(systemAuth), path.dirname(myAuth), 'dir');
  fs.writeFileSync(systemAuth, SYSTEM_CONTENT);
  const before = fs.statSync(systemAuth, { bigint: true });

  assert.equal(codexAuthPathsShareEntry(systemAuth, myAuth), true);
  assert.equal((await relinkSharedCodexAuth(systemAuth, myAuth, 'darwin')).kind, 'same-entry');
  assert.equal((await copyCodexAuthSnapshot(systemAuth, myAuth, 'darwin')).kind, 'copy-unsupported');
  assert.equal(await recoverCodexAuth(systemAuth, myAuth, 'darwin'), true);
  assert.equal(fs.lstatSync(systemAuth).isSymbolicLink(), false);
  assert.equal(fs.statSync(systemAuth, { bigint: true }).ino, before.ino);
});

test('codexAuthLinkAcceptanceFor distinguishes shared, windows fallback and POSIX reject', () => {
  assert.equal(codexAuthLinkAcceptanceFor('linked', true, 'darwin'), 'accept-shared');
  assert.equal(codexAuthLinkAcceptanceFor('link-unsupported', false, 'win32'), 'independent-login');
  assert.equal(codexAuthLinkAcceptanceFor('link-unsupported', false, 'darwin'), 'reject');
  assert.equal(codexAuthLinkAcceptanceFor('linked', false, 'win32'), 'reject');
});
