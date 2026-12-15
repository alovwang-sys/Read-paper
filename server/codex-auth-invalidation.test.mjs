import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CODEX_USER_DISCONNECT_REASON,
  clearInvalidatedSystemCodexAuthMarker,
  getCodexAuthInvalidationMarkerPath,
  markerMatchesCurrentSystemCodexAuth,
  parseCodexAccountIdentity,
  readCodexLocalAuthPreview,
  readCodexLocalAuthState,
  readInvalidatedSystemCodexAuthMarker,
  restoreInvalidationStateOnStartup,
  settleInvalidationMarkerAfterLogin,
  shouldSuppressLocalCodexAuth,
  writeInvalidatedSystemCodexAuthMarker,
} from './codex-auth-invalidation.mjs';

function makeJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.sig`;
}

function makeAuthContent(email, plan = 'plus', token = 'tok-1') {
  const idToken = makeJwt({
    sub: `auth0|${email}`,
    email,
    'https://api.openai.com/auth': {
      chatgpt_account_id: 'acct-123',
      chatgpt_plan_type: plan,
    },
  });
  return JSON.stringify({
    tokens: {
      access_token: token,
      id_token: idToken,
      account_id: 'acct-123',
    },
  });
}

function makeFixture(t) {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-auth-inv-test-'));
  const codexHome = path.join(tmpRoot, 'codex-home');
  const systemAuth = path.join(tmpRoot, 'system', 'auth.json');
  const localAuth = path.join(codexHome, 'auth.json');
  fs.mkdirSync(codexHome, { recursive: true });
  fs.mkdirSync(path.dirname(systemAuth), { recursive: true });
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));
  return { codexHome, systemAuth, localAuth };
}

test('parses Codex JWT email and plan label without exposing raw tokens', async (t) => {
  const { codexHome, localAuth } = makeFixture(t);
  const raw = makeAuthContent('alice@example.edu', 'pro', 'secret-token-xyz');
  fs.writeFileSync(localAuth, raw);

  const identity = parseCodexAccountIdentity(raw);
  assert.equal(identity?.label, 'alice@example.edu');
  assert.match(identity?.principal || '', /^[a-f0-9]{64}$/);

  const state = await readCodexLocalAuthState(codexHome);
  assert.equal(state.authenticated, true);
  assert.equal(state.identity, 'alice@example.edu');
  assert.equal(state.plan, 'Pro');
  assert.equal(state.authSource, 'oauth');
  assert.equal(JSON.stringify(state).includes('secret-token-xyz'), false);
});

test('invalidation marker matches system auth fingerprint, self-heals when corrupt, and detects rewrite', (t) => {
  const { codexHome, systemAuth } = makeFixture(t);
  fs.writeFileSync(systemAuth, makeAuthContent('alice@example.edu', 'plus', 'bad-token'));

  assert.equal(writeInvalidatedSystemCodexAuthMarker(codexHome, systemAuth, 'refresh_token_reused'), true);
  const marker = readInvalidatedSystemCodexAuthMarker(codexHome);
  assert.equal(marker?.reason, 'refresh_token_reused');
  assert.equal(markerMatchesCurrentSystemCodexAuth(marker, systemAuth), true);

  // Rewriting system auth invalidates non-durable marker match.
  fs.writeFileSync(systemAuth, makeAuthContent('alice@example.edu', 'plus', 'fresh-token'));
  assert.equal(markerMatchesCurrentSystemCodexAuth(marker, systemAuth), false);

  // Corrupt marker self-heals by deleting itself.
  const markerFile = getCodexAuthInvalidationMarkerPath(codexHome);
  fs.writeFileSync(markerFile, '{broken-json');
  assert.equal(readInvalidatedSystemCodexAuthMarker(codexHome), null);
  assert.equal(fs.existsSync(markerFile), false);

  // Clear is idempotent.
  assert.equal(clearInvalidatedSystemCodexAuthMarker(codexHome), true);
  assert.equal(clearInvalidatedSystemCodexAuthMarker(codexHome), true);
});

test('durable user disconnect suppresses local auth without deleting system auth.json', async (t) => {
  const { codexHome, systemAuth, localAuth } = makeFixture(t);
  const sysContent = makeAuthContent('alice@example.edu', 'plus', 'sys-token');
  fs.writeFileSync(systemAuth, sysContent);
  fs.symlinkSync(systemAuth, localAuth);

  assert.equal(
    writeInvalidatedSystemCodexAuthMarker(
      codexHome,
      systemAuth,
      CODEX_USER_DISCONNECT_REASON,
      localAuth,
      'system-shared',
    ),
    true,
  );
  assert.equal(shouldSuppressLocalCodexAuth(codexHome, localAuth), true);
  assert.equal((await readCodexLocalAuthState(codexHome)).authenticated, false);
  // Preview still sees system account summary for one-click reconnect UI.
  const preview = await readCodexLocalAuthPreview(path.dirname(systemAuth));
  assert.equal(preview.authenticated, true);
  assert.equal(preview.identity, 'alice@example.edu');
  assert.equal(preview.plan, 'Plus');

  // Durable disconnect survives even if system auth.json is rewritten externally until explicit reconnect.
  fs.rmSync(localAuth, { force: true });
  fs.writeFileSync(systemAuth, makeAuthContent('bob@example.edu', 'team', 'bob-token'));
  const startup = restoreInvalidationStateOnStartup(codexHome, systemAuth, localAuth);
  assert.equal(startup.suppressReconcile, true);
  assert.equal(fs.existsSync(systemAuth), true);
});

test('settleInvalidationMarkerAfterLogin keeps suppression when isolated login replaces system auth', (t) => {
  const { codexHome, systemAuth, localAuth } = makeFixture(t);
  fs.writeFileSync(systemAuth, makeAuthContent('sys@example.edu', 'plus', 'sys-token'));
  writeInvalidatedSystemCodexAuthMarker(codexHome, systemAuth, CODEX_USER_DISCONNECT_REASON, undefined, 'system-shared');
  fs.writeFileSync(localAuth, makeAuthContent('isolated@example.edu', 'pro', 'isolated-token'));

  const settled = settleInvalidationMarkerAfterLogin(codexHome, systemAuth, localAuth);
  assert.equal(settled.keepSuppressed, true);
  assert.equal(shouldSuppressLocalCodexAuth(codexHome, localAuth), false);
});
