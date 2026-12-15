import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { EventEmitter, once } from 'node:events';
import { PassThrough } from 'node:stream';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAgentAuthCoordinator } from './agent-auth.mjs';
import { createAgentHandler } from './agents.mjs';
import { createClaudeRuntime } from './claude-runtime.mjs';

function makeJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.sig`;
}

function makeAuthJson(email, plan, token = 'oauth-token-1') {
  return JSON.stringify({
    tokens: {
      access_token: token,
      id_token: makeJwt({
        sub: `auth0|${email}`,
        email,
        'https://api.openai.com/auth': {
          chatgpt_account_id: `acct-${email}`,
          chatgpt_plan_type: plan,
        },
      }),
      account_id: `acct-${email}`,
    },
  });
}

test('Codex auto-adopts system auth.json via symlink, disconnects non-destructively, and supports isolated device-code login', async (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'papertrail-agent-auth-'));
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));
  const sysCodexHome = path.join(tmpRoot, 'sys-codex');
  const stateDir = path.join(tmpRoot, 'state');
  fs.mkdirSync(sysCodexHome, { recursive: true });
  const sysAuthPath = path.join(sysCodexHome, 'auth.json');
  const sysContent = makeAuthJson('terminal@lab.edu', 'plus', 'sys-tok');
  fs.writeFileSync(sysAuthPath, sysContent);

  const spawned = [];
  const spawnImpl = (binary, args, options) => {
    const child = new EventEmitter();
    Object.assign(child, { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null, signalCode: null });
    child.kill = () => {
      child.exitCode = 130;
      queueMicrotask(() => child.emit('close', 130));
      return true;
    };
    spawned.push({ binary, args, options, child });
    queueMicrotask(() => {
      child.stdout.write('Visit https://auth.openai.com/codex/device and enter code ABCD-1234\n');
      const targetAuth = path.join(options.env.CODEX_HOME, 'auth.json');
      fs.writeFileSync(targetAuth, makeAuthJson('isolated@lab.edu', 'pro', 'iso-tok'));
      child.exitCode = 0;
      child.emit('close', 0);
    });
    return child;
  };

  const env = { PATH: '/usr/bin', HOME: tmpRoot, CODEX_HOME: sysCodexHome };
  const auth = createAgentAuthCoordinator({
    stateDir,
    env,
    spawnImpl,
    platform: 'darwin',
    codexExecutable: '/usr/local/bin/codex',
  });

  // 1. Auto-adopts existing terminal subscription via atomic symlink while keeping system CODEX_HOME.
  const initial = await auth.resolveCodexExecutionEnv(env);
  assert.equal(initial.allowed, true);
  assert.equal(initial.credentialScope, 'system-shared');
  assert.equal(initial.env.CODEX_HOME, sysCodexHome);
  assert.equal(initial.account?.identity, 'terminal@lab.edu');
  assert.equal(initial.account?.plan, 'Plus');
  assert.equal(fs.lstatSync(auth.managedCodexAuthPath()).isSymbolicLink(), true);

  // 2. Non-destructive disconnect fails closed without deleting ~/.codex/auth.json.
  await auth.disconnect('codex');
  assert.equal(fs.readFileSync(sysAuthPath, 'utf8'), sysContent);
  assert.equal(fs.existsSync(auth.managedCodexAuthPath()), false);
  const blocked = await auth.resolveCodexExecutionEnv(env);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.disconnected, true);
  assert.equal(blocked.detectedSystemAccount?.identity, 'terminal@lab.edu');
  assert.equal(blocked.detectedSystemAccount?.plan, 'Plus');

  // 3. One-click local reconnect restores system-shared subscription immediately.
  const reconnected = await auth.loginCodex({ mode: 'local' });
  assert.equal(reconnected.ok, true);
  assert.equal(reconnected.credentialScope, 'system-shared');
  const afterReconnect = await auth.resolveCodexExecutionEnv(env);
  assert.equal(afterReconnect.allowed, true);
  assert.equal(afterReconnect.account?.identity, 'terminal@lab.edu');

  // 4. Isolated device-code login writes into managedCodexHome without touching ~/.codex/auth.json.
  await auth.disconnect('codex');
  const progress = [];
  const isolated = await auth.loginCodex({
    mode: 'device-code',
    onProgress: (ev) => progress.push(ev),
  });
  assert.equal(isolated.ok, true);
  assert.equal(isolated.credentialScope, 'instance-isolated');
  assert.equal(isolated.account?.identity, 'isolated@lab.edu');
  assert.equal(isolated.account?.plan, 'Pro');
  assert.deepEqual(spawned[0].args, ['login', '--device-auth']);
  assert.equal(progress[0]?.verificationUrl, 'https://auth.openai.com/codex/device');
  assert.equal(progress[0]?.userCode, 'ABCD-1234');
  assert.match(fs.readFileSync(path.join(auth.managedCodexHome, 'config.toml'), 'utf8'), /cli_auth_credentials_store = "file"/);
  assert.equal(fs.readFileSync(sysAuthPath, 'utf8'), sysContent);

  const isolatedEnv = await auth.resolveCodexExecutionEnv(env);
  assert.equal(isolatedEnv.allowed, true);
  assert.equal(isolatedEnv.credentialScope, 'instance-isolated');
  assert.equal(isolatedEnv.env.CODEX_HOME, auth.managedCodexHome);
  assert.equal(isolatedEnv.account?.identity, 'isolated@lab.edu');
});

test('Agent HTTP routes support refresh, disconnect, login streaming, and cancellation', async (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'papertrail-agent-routes-'));
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));
  const stateDir = path.join(tmpRoot, 'state');

  let probeCount = 0;
  let activeLoginChild;
  const auth = createAgentAuthCoordinator({
    stateDir,
    env: { PATH: '/usr/bin', HOME: tmpRoot },
    platform: 'darwin',
    codexExecutable: '/usr/local/bin/codex',
    claudeExecutable: '/usr/local/bin/claude',
    spawnImpl: (binary, args) => {
      const child = new EventEmitter();
      Object.assign(child, { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null, signalCode: null });
      child.kill = () => {
        child.exitCode = 130;
        queueMicrotask(() => child.emit('close', 130));
        return true;
      };
      activeLoginChild = { binary, args, child };
      if (args.includes('--claudeai')) {
        queueMicrotask(() => {
          child.stdout.write('Open https://claude.ai/oauth/authorize?state=ok\n');
        });
      }
      return child;
    },
  });

  const claudeHelp = '--safe-mode --tools --strict-mcp-config --permission-prompts --include-partial-messages';
  const claudeRuntime = createClaudeRuntime({
    executable: '/usr/local/bin/claude',
    agentAuth: auth,
    spawnImpl: (_bin, args) => {
      const child = new EventEmitter();
      Object.assign(child, { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null });
      queueMicrotask(() => {
        let out = '';
        if (args[0] === '--version') out = '2.1.300';
        else if (args[0] === '--help') out = claudeHelp;
        else if (args.includes('--json')) {
          out = JSON.stringify({
            loggedIn: true,
            authMethod: 'claude.ai',
            apiProvider: 'firstParty',
            email: 'claude@lab.edu',
            subscriptionType: 'max',
            planTier: 'max_20x',
          });
        }
        child.stdout.write(out);
        child.stdout.end();
        child.stderr.end();
        child.exitCode = 0;
        child.emit('close', 0);
      });
      return child;
    },
  });

  let handler;
  const server = createServer((req, res) => {
    handler(req, res).then((handled) => {
      if (!handled) { res.statusCode = 404; res.end(); }
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  handler = createAgentHandler({
    stateDir,
    agentAuth: auth,
    ports: [port],
    runtimes: {
      codex: {
        probe: async () => {
          probeCount += 1;
          return { state: 'ready', version: `1.0.${probeCount}` };
        },
        resetConnections: async () => {},
      },
      claude: claudeRuntime,
      opencode: { probe: async () => ({ state: 'not-installed' }) },
    },
  });
  t.after(async () => {
    await handler.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  const base = `http://127.0.0.1:${port}`;
  const first = await (await fetch(`${base}/api/ai/agents`)).json();
  const claude = first.agents.find((a) => a.id === 'claude');
  assert.equal(claude.state, 'ready');
  assert.equal(claude.account?.identity, 'claude@lab.edu');
  assert.equal(claude.account?.plan, 'Max 20×');
  assert.equal(probeCount, 1);

  // Cached GET does not re-probe; POST /refresh bypasses cache.
  await fetch(`${base}/api/ai/agents`);
  assert.equal(probeCount, 1);
  const refreshed = await (await fetch(`${base}/api/ai/agents/refresh`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  })).json();
  assert.equal(probeCount, 2);
  assert.equal(refreshed.agents.find((a) => a.id === 'codex').version, '1.0.2');

  // Disconnect Claude non-destructively → fail-closed with detected system account.
  const disc = await (await fetch(`${base}/api/ai/agents/disconnect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ connectionId: 'claude' }),
  })).json();
  assert.equal(disc.ok, true);
  assert.equal(disc.agent.state, 'needs-auth');
  assert.equal(disc.agent.disconnected, true);
  assert.equal(disc.agent.detectedSystemAccount?.identity, 'claude@lab.edu');
  assert.equal(disc.agent.detectedSystemAccount?.plan, 'Max 20×');

  // Browser login streams progress and can be cancelled cleanly via /login/cancel.
  const loginPromise = fetch(`${base}/api/ai/agents/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ connectionId: 'claude', mode: 'browser' }),
  });
  while (!activeLoginChild) await new Promise((resolve) => setTimeout(resolve, 10));
  const cancelRes = await (await fetch(`${base}/api/ai/agents/login/cancel`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ connectionId: 'claude' }),
  })).json();
  assert.equal(cancelRes.cancelled, true);

  const loginFrames = (await (await loginPromise).text()).trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(loginFrames.at(-1).type, 'result');
  assert.equal(loginFrames.at(-1).ok, false);
  assert.equal(loginFrames.at(-1).reason, 'login_cancelled');

  // One-click local reconnect restores Claude ready state immediately.
  const localRes = await fetch(`${base}/api/ai/agents/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ connectionId: 'claude', mode: 'local' }),
  });
  const localFrames = (await localRes.text()).trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(localFrames.at(-1).ok, true);
  assert.equal(localFrames.at(-1).agent.state, 'ready');
  assert.equal(localFrames.at(-1).agent.account.identity, 'claude@lab.edu');
});
