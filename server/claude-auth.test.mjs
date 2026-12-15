import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import {
  needsClaudeTextStatusFallback,
  parseClaudeCliLoginStatus,
  quoteWindowsCommandLineArg,
  runClaudeCliLogin,
} from './claude-auth.mjs';
import { formatClaudeSubscriptionPlanLabel, formatCodexPlanLabel } from './subscription-plan-label.mjs';

test('formatClaudeSubscriptionPlanLabel and formatCodexPlanLabel normalize plan labels', () => {
  assert.equal(formatClaudeSubscriptionPlanLabel('max', 'max_20x', 'Max'), 'Max 20×');
  assert.equal(formatClaudeSubscriptionPlanLabel('max', 'max_5x', 'Max'), 'Max 5×');
  assert.equal(formatClaudeSubscriptionPlanLabel('pro'), 'Pro');
  assert.equal(formatClaudeSubscriptionPlanLabel('max', undefined, 'Claude Max Custom'), 'Claude Max Custom');
  assert.equal(formatCodexPlanLabel('plus'), 'Plus');
  assert.equal(formatCodexPlanLabel('prolite'), 'Pro Lite');
  assert.equal(formatCodexPlanLabel('team'), 'Team');
  assert.equal(formatCodexPlanLabel(''), null);
});

test('parseClaudeCliLoginStatus strips ANSI, detects claude.ai subscription, and extracts text fallback display name', () => {
  const json = '\x1b[32m' + JSON.stringify({
    loggedIn: true,
    authMethod: 'claude.ai',
    apiProvider: 'firstParty',
    email: 'researcher@lab.org',
    orgName: 'Paper Lab',
    subscriptionType: 'max',
    planTier: 'max_20x',
    loginExpiresAt: '2027-01-01T00:00:00Z',
  }) + '\x1b[0m\n';
  const parsed = parseClaudeCliLoginStatus(json);
  assert.equal(parsed?.loggedIn, true);
  assert.equal(parsed?.authKind, 'subscription');
  assert.equal(parsed?.email, 'researcher@lab.org');
  assert.equal(parsed?.plan, 'Max 20×');
  assert.equal(needsClaudeTextStatusFallback(json, parsed), true);

  const textStdout = [
    '\x1b[1mLogin method:\x1b[0m Claude Max 20x account',
    'Email: researcher@lab.org',
    'Organization: Paper Lab',
  ].join('\n');
  const enriched = parseClaudeCliLoginStatus(json, textStdout);
  assert.equal(enriched?.planDisplayName, 'Max 20x');
  assert.equal(enriched?.plan, 'Max 20x');
});

test('parseClaudeCliLoginStatus classifies API key and legacy minimal payloads without crashing', () => {
  const apiKey = parseClaudeCliLoginStatus(JSON.stringify({
    loggedIn: true,
    authMethod: 'api_key',
    apiKeySource: 'ANTHROPIC_API_KEY',
  }));
  assert.equal(apiKey?.loggedIn, true);
  assert.equal(apiKey?.authKind, 'api-key');

  const minimal = parseClaudeCliLoginStatus('{"loggedIn":true}');
  assert.equal(minimal?.loggedIn, true);
  assert.equal(minimal?.authKind, 'unknown');

  assert.deepEqual(parseClaudeCliLoginStatus('{"loggedIn":false}'), { loggedIn: false });
  assert.equal(parseClaudeCliLoginStatus('not json at all'), null);
});

test('quoteWindowsCommandLineArg escapes quotes and trailing backslashes safely', () => {
  assert.equal(quoteWindowsCommandLineArg('--claudeai'), '--claudeai');
  assert.equal(quoteWindowsCommandLineArg('C:\\Program Files\\Claude\\'), '"C:\\Program Files\\Claude\\\\"');
  assert.equal(quoteWindowsCommandLineArg('a "b" c'), '"a \\"b\\" c"');
});

test('runClaudeCliLogin strips sensitive Anthropic env vars, emits trusted URL, and supports cancellation', async () => {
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
      child.stdout.write('Open https://claude.ai/oauth/authorize?code=123 to continue\n');
    });
    return child;
  };

  const controller = new AbortController();
  const progress = [];
  const task = runClaudeCliLogin({
    binary: '/usr/local/bin/claude',
    env: { PATH: '/usr/bin', ANTHROPIC_API_KEY: 'sk-ant-should-be-stripped', HOME: '/tmp/home' },
    signal: controller.signal,
    spawnImpl,
    platform: 'darwin',
    onProgress: (ev) => {
      progress.push(ev);
      controller.abort();
    },
  });

  const outcome = await task;
  assert.equal(outcome.ok, false);
  assert.equal(outcome.reason, 'login_cancelled');
  assert.deepEqual(spawned[0].args, ['auth', 'login', '--claudeai']);
  assert.equal(spawned[0].options.env.ANTHROPIC_API_KEY, undefined);
  assert.equal(progress[0]?.verificationUrl, 'https://claude.ai/oauth/authorize?code=123');
});
