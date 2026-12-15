import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createServer, request as httpRequest } from 'node:http';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { createProfileScanner, validateExternalProfileDirectory } from './agent-profiles.mjs';
import { createAgentAuthCoordinator } from './agent-auth.mjs';
import { createClaudeRuntime } from './claude-runtime.mjs';
import { createAgentHandler } from './agents.mjs';

function makeJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.sig`;
}

function writeCodexAuth(dir, { email, plan = 'plus', sub = 'acct-1' }) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const token = makeJwt({
    sub: `user-${sub}`,
    email,
    'https://api.openai.com/auth': { chatgpt_plan_type: plan, chatgpt_account_id: sub },
    exp: Math.floor(Date.now() / 1000) + 3600,
  });
  fs.writeFileSync(
    path.join(dir, 'auth.json'),
    JSON.stringify({
      auth_mode: 'chatgpt',
      tokens: {
        id_token: token,
        access_token: token,
        refresh_token: 'refresh-token',
      },
    }),
    { mode: 0o600 },
  );
}

function makeFakeSpawn(responder) {
  return (binary, args, options) => {
    const child = new EventEmitter();
    child.pid = 42424;
    child.exitCode = null;
    child.signalCode = null;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.kill = () => {};
    queueMicrotask(() => {
      const outcome = responder(binary, args, options);
      if (outcome.stdout) child.stdout.write(outcome.stdout);
      if (outcome.stderr) child.stderr.write(outcome.stderr);
      child.stdout.end();
      child.stderr.end();
      child.exitCode = outcome.code ?? 0;
      child.emit('close', child.exitCode, null);
    });
    return child;
  };
}

function httpPost(port, reqPath, body) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method: 'POST',
        headers: {
          Host: `127.0.0.1:${port}`,
          Origin: `http://127.0.0.1:${port}`,
          'Content-Type': 'application/json',
        },
      },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { data += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(data) }));
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
}

test('scans multiple ~/.codex* directories, skips managed dirs, and validates single-use receipts with TOCTOU guard', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-profiles-codex-'));
  const home = path.join(root, 'home');
  const stateDir = path.join(root, 'state');
  fs.mkdirSync(stateDir, { recursive: true });
  try {
    writeCodexAuth(path.join(home, '.codex'), { email: 'personal@lab.edu', plan: 'plus', sub: 'p-1' });
    writeCodexAuth(path.join(home, '.codex-work'), { email: 'work@lab.edu', plan: 'pro', sub: 'w-1' });
    writeCodexAuth(path.join(home, '.codex-cindy-123'), { email: 'ignored-cindy@lab.edu', plan: 'pro', sub: 'c-1' });
    writeCodexAuth(path.join(home, '.codex-papertrail-temp'), { email: 'ignored-pt@lab.edu', plan: 'pro', sub: 'pt-1' });

    const scanner = createProfileScanner({ stateDir, env: { HOME: home } });
    const profiles = await scanner.scanProfiles('codex', {
      currentEnv: { HOME: home },
      activeDir: path.join(home, '.codex'),
    });

    assert.equal(profiles.length, 2);
    assert.deepEqual(
      profiles.map((p) => ({ label: p.label, identity: p.identity, plan: p.plan, isDefault: p.isDefault, isActive: p.isActive })),
      [
        { label: '.codex', identity: 'personal@lab.edu', plan: 'Plus', isDefault: true, isActive: true },
        { label: '.codex-work', identity: 'work@lab.edu', plan: 'Pro', isDefault: false, isActive: false },
      ],
    );

    const work = profiles[1];
    const verified = await scanner.verifyAttachment('codex', { receipt: work.receipt, currentEnv: { HOME: home } });
    assert.equal(verified.label, '.codex-work');
    assert.equal(verified.identity, 'work@lab.edu');
    assert.equal(verified.isDefault, false);

    // Single-use receipt cannot be replayed.
    await assert.rejects(
      () => scanner.verifyAttachment('codex', { receipt: work.receipt, currentEnv: { HOME: home } }),
      /扫描结果已过期/,
    );

    // TOCTOU: if account changes inside directory after scan, receipt verification rejects it.
    const freshScan = await scanner.scanProfiles('codex', { currentEnv: { HOME: home } });
    const workReceipt = freshScan.find((p) => p.label === '.codex-work').receipt;
    writeCodexAuth(path.join(home, '.codex-work'), { email: 'swapped@lab.edu', plan: 'pro', sub: 'w-2' });
    await assert.rejects(
      () => scanner.verifyAttachment('codex', { receipt: workReceipt, currentEnv: { HOME: home } }),
      /登录账号已发生变化/,
    );

    // Reject home dir, managed state dir, and relative paths.
    await assert.rejects(() => validateExternalProfileDirectory(home, { stateDir, home }), /外部账号目录/);
    await assert.rejects(() => validateExternalProfileDirectory(stateDir, { stateDir, home }), /外部账号目录/);
    await assert.rejects(() => validateExternalProfileDirectory('.codex-work', { stateDir, home }), /绝对配置目录路径/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('attaching external Codex profile routes CODEX_HOME, preserves terminal files, and fails closed if dir disappears', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-auth-codex-profile-'));
  const home = path.join(root, 'home');
  const stateDir = path.join(root, 'state');
  fs.mkdirSync(stateDir, { recursive: true });
  try {
    const defaultDir = path.join(home, '.codex');
    const workDir = path.join(home, '.codex-work');
    writeCodexAuth(defaultDir, { email: 'personal@lab.edu', plan: 'plus', sub: 'p-1' });
    writeCodexAuth(workDir, { email: 'work@lab.edu', plan: 'pro', sub: 'w-1' });
    const env = { HOME: home };

    const auth = createAgentAuthCoordinator({ stateDir, env });
    const scanned = await auth.scanProfiles('codex');
    const work = scanned.find((p) => p.label === '.codex-work');
    assert.ok(work);

    await auth.attachProfile('codex', { receipt: work.receipt });
    const resolved = await auth.resolveCodexExecutionEnv(env);
    assert.equal(resolved.allowed, true);
    assert.equal(resolved.credentialScope, 'external-profile');
    assert.equal(resolved.profileLabel, '.codex-work');
    assert.equal(fs.realpathSync(resolved.env.CODEX_HOME), fs.realpathSync(workDir));
    assert.equal(resolved.account?.identity, 'work@lab.edu');
    assert.equal(resolved.account?.profileLabel, '.codex-work');

    // Removing the external directory must fail closed rather than silently falling back to ~/.codex.
    fs.rmSync(workDir, { recursive: true, force: true });
    const missing = await auth.resolveCodexExecutionEnv(env);
    assert.equal(missing.allowed, false);
    assert.equal(missing.disconnected, true);
    assert.match(missing.detail, /\.codex-work/);

    // Original ~/.codex/auth.json remains completely untouched.
    assert.equal(fs.existsSync(path.join(defaultDir, 'auth.json')), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('scans and switches multiple ~/.claude* directories and propagates CLAUDE_CONFIG_DIR into runtime probe', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-profiles-claude-'));
  const home = path.join(root, 'home');
  const stateDir = path.join(root, 'state');
  fs.mkdirSync(stateDir, { recursive: true });
  try {
    const defaultDir = path.join(home, '.claude');
    const labDir = path.join(home, '.claude-lab');
    fs.mkdirSync(defaultDir, { recursive: true });
    fs.mkdirSync(labDir, { recursive: true });
    fs.writeFileSync(path.join(defaultDir, 'settings.json'), '{}');
    fs.writeFileSync(path.join(labDir, 'settings.json'), '{}');
    const realLabDir = fs.realpathSync(labDir);

    const seenConfigDirs = [];
    const fakeSpawn = makeFakeSpawn((_bin, args, options) => {
      if (args.includes('--version')) return { code: 0, stdout: '2.1.304 (Claude Code)\n' };
      if (args.includes('--help')) {
        return {
          code: 0,
          stdout: '--safe-mode --tools --strict-mcp-config --permission-prompts --include-partial-messages\n',
        };
      }
      const cfgDir = options?.env?.CLAUDE_CONFIG_DIR;
      seenConfigDirs.push(cfgDir || '<default>');
      if (cfgDir && fs.realpathSync(cfgDir) === realLabDir) {
        return {
          code: 0,
          stdout: JSON.stringify({
            loggedIn: true,
            email: 'lab@university.edu',
            authMethod: 'claude.ai',
            subscriptionType: 'max',
          }),
        };
      }
      return {
        code: 0,
        stdout: JSON.stringify({
          loggedIn: true,
          email: 'personal@gmail.com',
          authMethod: 'claude.ai',
          subscriptionType: 'pro',
        }),
      };
    });

    const env = { HOME: home };
    const auth = createAgentAuthCoordinator({
      stateDir,
      env,
      spawnImpl: fakeSpawn,
      claudeExecutable: '/fake/claude',
    });
    const runtime = createClaudeRuntime({
      executable: '/fake/claude',
      spawnImpl: fakeSpawn,
      env,
      agentAuth: auth,
    });

    const profiles = await auth.scanProfiles('claude');
    assert.equal(profiles.length, 2);
    const lab = profiles.find((p) => p.label === '.claude-lab');
    assert.equal(lab.identity, 'lab@university.edu');
    assert.equal(lab.plan, 'Max');
    assert.equal(lab.isActive, false);

    await auth.attachProfile('claude', { receipt: lab.receipt });
    const probed = await runtime.probe();
    assert.equal(probed.state, 'ready');
    assert.equal(probed.account?.identity, 'lab@university.edu');
    assert.equal(probed.account?.plan, 'Max');
    assert.equal(probed.account?.credentialScope, 'external-profile');
    assert.equal(probed.account?.profileLabel, '.claude-lab');
    assert.match(probed.detail, /\.claude-lab/);
    assert.ok(seenConfigDirs.some((d) => d === realLabDir));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('HTTP routes /api/ai/agents/profiles/scan and /attach switch active profile and return refreshed agent status', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-profiles-http-'));
  const home = path.join(root, 'home');
  const stateDir = path.join(root, 'state');
  fs.mkdirSync(stateDir, { recursive: true });
  try {
    writeCodexAuth(path.join(home, '.codex'), { email: 'default@lab.edu', plan: 'plus', sub: 'd-1' });
    writeCodexAuth(path.join(home, '.codex-team'), { email: 'team@lab.edu', plan: 'team', sub: 't-1' });
    const env = { HOME: home };
    const auth = createAgentAuthCoordinator({ stateDir, env });
    let resetCalled = 0;
    const fakeCodex = {
      async resetConnections() { resetCalled += 1; },
      async probe() {
        const execEnv = await auth.resolveCodexExecutionEnv(env);
        return {
          state: 'ready',
          account: execEnv.account,
          detail: execEnv.profileLabel ? `dir:${execEnv.profileLabel}` : 'default',
        };
      },
    };
    const server = createServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = server.address().port;
    const handler = createAgentHandler({
      env,
      stateDir,
      agentAuth: auth,
      runtimes: { codex: fakeCodex, claude: { probe: async () => ({ state: 'not-installed' }) }, opencode: { probe: async () => ({ state: 'not-installed' }) } },
      ports: [port],
    });
    server.on('request', handler);
    try {
      const scanRes = await httpPost(port, '/api/ai/agents/profiles/scan', { connectionId: 'codex' });
      assert.equal(scanRes.status, 200);
      assert.equal(scanRes.json.profiles.length, 2);
      const team = scanRes.json.profiles.find((p) => p.label === '.codex-team');

      const attachRes = await httpPost(port, '/api/ai/agents/profiles/attach', {
        connectionId: 'codex',
        receipt: team.receipt,
      });
      assert.equal(attachRes.status, 200);
      assert.equal(attachRes.json.ok, true);
      assert.equal(attachRes.json.agent.account.identity, 'team@lab.edu');
      assert.equal(attachRes.json.agent.account.profileLabel, '.codex-team');
      assert.equal(attachRes.json.agent.account.credentialScope, 'external-profile');
      assert.equal(resetCalled, 1);
    } finally {
      await handler.close();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
