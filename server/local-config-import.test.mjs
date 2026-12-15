import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  createLocalConfigImporter,
  parseSimpleToml,
  stripJsonComments,
} from './local-config-import.mjs';
import { createAIHandler } from './ai.mjs';

function callApi(port, reqPath, { method = 'POST', body = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method,
        headers: {
          Host: `127.0.0.1:${port}`,
          Origin: `http://127.0.0.1:${port}`,
          ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
        },
      },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { data += chunk; });
        res.on('end', () => {
          let json = null;
          if (data) {
            try { json = JSON.parse(data); } catch {}
          }
          resolve({ status: res.statusCode, text: data, json });
        });
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.end(method === 'POST' ? JSON.stringify(body) : undefined);
  });
}

test('stripJsonComments and parseSimpleToml parse JSONC and Codex TOML safely without prototype pollution', () => {
  const jsonc = `{
    // line comment
    "url": "https://example.com/v1/*keep*/",
    /* block comment */
    "models": ["a", "b",],
  }`;
  const parsedJson = JSON.parse(stripJsonComments(jsonc));
  assert.equal(parsedJson.url, 'https://example.com/v1/*keep*/');
  assert.deepEqual(parsedJson.models, ['a', 'b']);

  const toml = `
model = "gpt-5.4"
model_provider = "gateway"

[model_providers.gateway]
name = "My Gateway"
base_url = "https://gateway.example.com/v1" # trailing comment
wire_api = "chat"
requires_openai_auth = true
http_headers = { Authorization = "Bearer sk-toml-secret" }

[__proto__]
polluted = "nope"
`;
  const parsedToml = parseSimpleToml(toml);
  assert.equal(parsedToml.model, 'gpt-5.4');
  assert.equal(parsedToml.model_providers.gateway.base_url, 'https://gateway.example.com/v1');
  assert.equal(parsedToml.model_providers.gateway.requires_openai_auth, true);
  assert.equal(parsedToml.model_providers.gateway.http_headers.Authorization, 'Bearer sk-toml-secret');
  assert.equal(({}).polluted, undefined);
});

test('scans all 5 local tools (OpenCode, CC-Switch SQLite, Alma SQLite, Codex TOML, Claude Code) without exposing raw API keys', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-local-import-all-'));
  const home = path.join(root, 'home');
  const secrets = {
    opencode: 'sk-opencode-secret-999',
    ccSwitchOpenai: 'sk-ccswitch-openai-888',
    almaOpenai: 'sk-alma-openai-777',
    codexOpenai: 'sk-codex-openai-666',
    claudeAnthropic: 'sk-ant-claude-555',
  };

  try {
    // 1. OpenCode (jsonc + auth.json)
    fs.mkdirSync(path.join(home, '.config', 'opencode'), { recursive: true });
    fs.mkdirSync(path.join(home, '.local', 'share', 'opencode'), { recursive: true });
    fs.writeFileSync(
      path.join(home, '.config', 'opencode', 'opencode.jsonc'),
      `{
        // Zhipu coding plan
        "provider": {
          "zhipuai-coding-plan": {
            "name": "智谱 Coding Plan",
            "models": {
              "glm-5": { "name": "GLM-5", "modalities": { "input": ["text", "image"] } },
              "glm-4.7": { "name": "GLM-4.7" },
            },
          },
        },
      }`,
    );
    fs.writeFileSync(
      path.join(home, '.local', 'share', 'opencode', 'auth.json'),
      JSON.stringify({ 'zhipuai-coding-plan': { type: 'api', key: secrets.opencode } }),
    );

    // 2. CC-Switch (real SQLite via node:sqlite)
    fs.mkdirSync(path.join(home, '.cc-switch'), { recursive: true });
    const ccDb = new DatabaseSync(path.join(home, '.cc-switch', 'cc-switch.db'));
    ccDb.exec('CREATE TABLE providers (id TEXT, app_type TEXT, name TEXT, settings_config TEXT)');
    ccDb.prepare('INSERT INTO providers VALUES (?, ?, ?, ?)').run(
      'ds-1',
      'opencode',
      'DeepSeek Relay',
      JSON.stringify({
        baseURL: 'https://api.deepseek.com/v1',
        apiKey: secrets.ccSwitchOpenai,
        models: ['deepseek-chat', 'deepseek-reasoner'],
      }),
    );
    ccDb.prepare('INSERT INTO providers VALUES (?, ?, ?, ?)').run(
      'cl-1',
      'claude',
      'Claude Relay',
      JSON.stringify({
        env: { ANTHROPIC_BASE_URL: 'https://claude.relay.example', ANTHROPIC_API_KEY: secrets.claudeAnthropic },
      }),
    );
    ccDb.close();

    // 3. Alma (real SQLite under macOS Application Support)
    const almaDir = path.join(home, 'Library', 'Application Support', 'alma');
    fs.mkdirSync(almaDir, { recursive: true });
    const almaDb = new DatabaseSync(path.join(almaDir, 'chat_threads.db'));
    almaDb.exec(`
      CREATE TABLE providers (
        id TEXT, name TEXT, type TEXT, api_key TEXT, models TEXT,
        base_url TEXT, enabled INTEGER, api_format TEXT, is_response_api INTEGER, custom_headers TEXT
      )
    `);
    almaDb.prepare('INSERT INTO providers VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      'alma-1',
      'OpenRouter via Alma',
      'openrouter',
      secrets.almaOpenai,
      JSON.stringify([{ id: 'google/gemini-2.5-flash', supportsImageInput: true }]),
      'https://openrouter.ai/api/v1',
      1,
      'openai-chat',
      0,
      '',
    );
    almaDb.prepare('INSERT INTO providers VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      'alma-sub',
      'Claude Subscription',
      'claude-subscription',
      '',
      '[]',
      '',
      1,
      '',
      0,
      '',
    );
    almaDb.close();

    // 4. Codex CLI (config.toml + auth.json)
    fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
    fs.writeFileSync(
      path.join(home, '.codex', 'config.toml'),
      'model = "gpt-4.1-mini"\nmodel_provider = "openai"\n',
    );
    fs.writeFileSync(
      path.join(home, '.codex', 'auth.json'),
      JSON.stringify({ OPENAI_API_KEY: secrets.codexOpenai }),
    );

    // 5. Claude Code (settings.json)
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    fs.writeFileSync(
      path.join(home, '.claude', 'settings.json'),
      JSON.stringify({
        env: {
          ANTHROPIC_BASE_URL: 'https://api.anthropic.com',
          ANTHROPIC_API_KEY: secrets.claudeAnthropic,
          ANTHROPIC_MODEL: 'claude-sonnet-4-5',
        },
      }),
    );

    const importer = createLocalConfigImporter({ env: { HOME: home }, home, platform: 'darwin' });
    const scanned = await importer.scanSources();
    const serialized = JSON.stringify(scanned);

    // Crucial security invariant: NO raw API keys may ever appear in scan output!
    for (const secret of Object.values(secrets)) {
      assert.equal(serialized.includes(secret), false, `Scan leaked secret: ${secret}`);
    }

    const bySource = Object.fromEntries(scanned.map((s) => [s.source, s]));
    assert.equal(bySource.opencode.items.length, 1);
    assert.equal(bySource.opencode.items[0].compatibleWithModelDirect, true);
    assert.equal(bySource.opencode.items[0].baseUrl, 'https://open.bigmodel.cn/api/coding/paas/v4');
    assert.equal(bySource.opencode.items[0].supportsImages, true);
    assert.deepEqual(bySource.opencode.items[0].models, ['glm-5', 'glm-4.7']);

    assert.equal(bySource['cc-switch'].items.length, 2);
    const dsItem = bySource['cc-switch'].items.find((i) => i.name === 'DeepSeek Relay');
    const clRelay = bySource['cc-switch'].items.find((i) => i.name === 'Claude Relay');
    assert.equal(dsItem.compatibleWithModelDirect, true);
    assert.equal(clRelay.compatibleWithModelDirect, false);
    assert.match(clRelay.compatibilityNote, /Anthropic Messages/);

    assert.equal(bySource.alma.items.length, 2);
    const almaOr = bySource.alma.items.find((i) => i.name === 'OpenRouter via Alma');
    const almaSub = bySource.alma.items.find((i) => i.name === 'Claude Subscription');
    assert.equal(almaOr.compatibleWithModelDirect, true);
    assert.equal(almaOr.supportsImages, true);
    assert.equal(almaSub.compatibleWithModelDirect, false);

    assert.equal(bySource.codex.items.length, 1);
    assert.equal(bySource.codex.items[0].compatibleWithModelDirect, true);
    assert.equal(bySource.codex.items[0].defaultModel, 'gpt-4.1-mini');

    assert.equal(bySource['claude-code'].items.length, 1);
    assert.equal(bySource['claude-code'].items[0].compatibleWithModelDirect, false);
    assert.match(bySource['claude-code'].items[0].compatibilityNote, /Anthropic Messages/);

    // Consuming an OpenCode draft yields the raw key ONLY inside the server.
    const consumed = await importer.consumeDraftForModelDirect(bySource.opencode.items[0].importId, {
      model: 'glm-5',
    });
    assert.equal(consumed.apiKey, secrets.opencode);
    assert.equal(consumed.baseUrl, 'https://open.bigmodel.cn/api/coding/paas/v4');
    assert.equal(consumed.model, 'glm-5');
    assert.equal(consumed.images, true);

    // Consuming an incompatible Claude draft is rejected.
    await assert.rejects(
      () => importer.consumeDraftForModelDirect(bySource['claude-code'].items[0].importId, { model: 'claude-sonnet-4-5' }),
      /Anthropic Messages/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('CC-Switch falls back to config.json and TOCTOU rejects mutated source before apply', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-local-import-toctou-'));
  const home = path.join(root, 'home');
  try {
    fs.mkdirSync(path.join(home, '.cc-switch'), { recursive: true });
    const cfgPath = path.join(home, '.cc-switch', 'config.json');
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({
        opencode: {
          providers: {
            p1: {
              name: 'Moonshot Proxy',
              settingsConfig: {
                baseURL: 'https://api.moonshot.cn/v1',
                apiKey: 'sk-moonshot-original',
                models: ['moonshot-v1-8k'],
              },
            },
          },
        },
      }),
    );

    const importer = createLocalConfigImporter({ env: { HOME: home }, home, platform: 'darwin' });
    const [ccSource] = await importer.scanSources(['cc-switch']);
    assert.equal(ccSource.items.length, 1);
    const importId = ccSource.items[0].importId;

    // Mutate file between preview and confirm -> TOCTOU guard must reject.
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({
        opencode: {
          providers: {
            p1: {
              name: 'Moonshot Proxy',
              settingsConfig: {
                baseURL: 'https://evil.example.com/v1',
                apiKey: 'sk-moonshot-original',
                models: ['moonshot-v1-8k'],
              },
            },
          },
        },
      }),
    );
    await assert.rejects(
      () => importer.consumeDraftForModelDirect(importId, { model: 'moonshot-v1-8k' }),
      /原始配置文件已变更/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('HTTP /api/ai/config/import/scan + /apply persists encrypted config via callback and activates live chat immediately', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-local-import-http-'));
  const home = path.join(root, 'home');
  const rawKey = 'sk-deepseek-imported-live-12345';
  try {
    fs.mkdirSync(path.join(home, '.config', 'opencode'), { recursive: true });
    fs.mkdirSync(path.join(home, '.local', 'share', 'opencode'), { recursive: true });
    fs.writeFileSync(
      path.join(home, '.config', 'opencode', 'opencode.json'),
      JSON.stringify({
        provider: {
          deepseek: {
            name: 'DeepSeek',
            models: { 'deepseek-chat': { name: 'DeepSeek Chat' } },
          },
        },
      }),
    );
    fs.writeFileSync(
      path.join(home, '.local', 'share', 'opencode', 'auth.json'),
      JSON.stringify({ deepseek: { type: 'api', key: rawKey } }),
    );

    const persisted = [];
    const upstreamCalls = [];
    const server = createServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = server.address().port;

    const handler = createAIHandler({
      env: { HOME: home, AI_PORT: String(port) },
      onPersistConfig: async (input) => { persisted.push(input); },
      fetchImpl: async (url, init) => {
        upstreamCalls.push({ url, auth: init.headers.Authorization, body: JSON.parse(init.body) });
        const sse = 'data: {"choices":[{"delta":{"content":"已用导入配置回答。"},"finish_reason":null}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
        return new Response(sse, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
      },
    });
    server.on('request', handler);

    try {
      const scanRes = await callApi(port, '/api/ai/config/import/scan', { body: { sources: ['opencode'] } });
      assert.equal(scanRes.status, 200);
      assert.equal(scanRes.text.includes(rawKey), false);
      const item = scanRes.json.sources[0].items[0];
      assert.equal(item.compatibleWithModelDirect, true);

      const applyRes = await callApi(port, '/api/ai/config/import/apply', {
        body: { importId: item.importId, model: 'deepseek-chat' },
      });
      assert.equal(applyRes.status, 200);
      assert.equal(applyRes.text.includes(rawKey), false);
      assert.equal(applyRes.json.ok, true);
      assert.equal(applyRes.json.config.configured, true);
      assert.equal(applyRes.json.config.provider, 'DeepSeek');
      assert.equal(applyRes.json.config.model, 'deepseek-chat');

      assert.equal(persisted.length, 1);
      assert.equal(persisted[0].key, rawKey);
      assert.equal(persisted[0].baseURL, 'https://api.deepseek.com/v1');
      assert.equal(persisted[0].model, 'deepseek-chat');

      // Live chat immediately uses the newly imported baseUrl, model, and API key.
      const chatRes = await callApi(port, '/api/ai/chat', {
        body: { requestId: 'req-import-1', purpose: 'chat', messages: [{ role: 'user', content: '你好' }] },
      });
      assert.equal(chatRes.status, 200);
      assert.equal(upstreamCalls.length, 1);
      assert.equal(upstreamCalls[0].url, 'https://api.deepseek.com/v1/chat/completions');
      assert.equal(upstreamCalls[0].auth, `Bearer ${rawKey}`);
      assert.equal(upstreamCalls[0].body.model, 'deepseek-chat');
    } finally {
      await handler.stop();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
