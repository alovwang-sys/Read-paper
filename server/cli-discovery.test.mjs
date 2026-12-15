import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { augmentRuntimePath, cleanClaudeEnv, resolveCliBinary } from './cli-discovery.mjs';

test('augmentRuntimePath appends macOS Homebrew, nvm latest semver, and user CLI bins without duplicates', () => {
  const readdirImpl = () => [
    { name: 'v18.20.0', isDirectory: () => true },
    { name: 'v22.14.0', isDirectory: () => true },
    { name: 'v20.11.1', isDirectory: () => true },
  ];
  const merged = augmentRuntimePath({ PATH: '/usr/bin:/opt/homebrew/bin' }, '/Users/alice', 'darwin', { readdirImpl });
  const parts = merged.split(':');
  assert.equal(parts[0], '/usr/bin');
  assert.equal(parts[1], '/opt/homebrew/bin');
  assert.equal(parts.filter((dir) => dir === '/opt/homebrew/bin').length, 1);
  assert.ok(parts.includes('/Users/alice/.local/bin'));
  assert.ok(parts.includes('/Users/alice/.npm-global/bin'));
  assert.ok(parts.includes('/Users/alice/.volta/bin'));
  assert.ok(parts.indexOf('/Users/alice/.nvm/versions/node/v22.14.0/bin') < parts.indexOf('/Users/alice/.nvm/versions/node/v20.11.1/bin'));
});

test('augmentRuntimePath appends Windows npm, LocalAppData Programs, and scoop shims', () => {
  const merged = augmentRuntimePath(
    { PATH: 'C:\\Windows\\System32', APPDATA: 'C:\\Users\\alice\\AppData\\Roaming', LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local' },
    'C:\\Users\\alice',
    'win32',
  );
  const parts = merged.split(';');
  assert.ok(parts.includes('C:\\Users\\alice\\AppData\\Roaming\\npm'));
  assert.ok(parts.includes('C:\\Users\\alice\\AppData\\Local\\Programs\\claude'));
  assert.ok(parts.includes('C:\\Users\\alice\\scoop\\shims'));
});

test('resolveCliBinary locates executable binary in nvm or extra home bin dir', (t) => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-discovery-test-'));
  t.after(() => fs.rmSync(tmpHome, { recursive: true, force: true }));
  const binDir = path.join(tmpHome, '.local', 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  const fakeBin = path.join(binDir, 'demo-agent');
  fs.writeFileSync(fakeBin, '#!/bin/sh\necho ok\n', { mode: 0o755 });

  const found = resolveCliBinary('demo-agent', { PATH: '/nonexistent', HOME: tmpHome }, { platform: 'darwin', home: tmpHome });
  assert.equal(found, fakeBin);
  assert.equal(resolveCliBinary('/explicit/path/agent', { PATH: '' }), '/explicit/path/agent');
  assert.equal(resolveCliBinary('definitely-missing-agent-xyz', { PATH: '', HOME: tmpHome }, { platform: 'darwin', home: tmpHome }), 'definitely-missing-agent-xyz');
});

test('cleanClaudeEnv strips Anthropic API override env vars while preserving non-secret vars', () => {
  const cleaned = cleanClaudeEnv({
    PATH: '/usr/bin',
    HOME: '/Users/alice',
    ANTHROPIC_API_KEY: 'sk-ant-123',
    ANTHROPIC_AUTH_TOKEN: 'tok-123',
    ANTHROPIC_BASE_URL: 'https://proxy.example',
    ANTHROPIC_CUSTOM_HEADERS: 'X-Test: 1',
  });
  assert.deepEqual(cleaned, { PATH: '/usr/bin', HOME: '/Users/alice' });
});
