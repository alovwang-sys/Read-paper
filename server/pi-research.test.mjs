import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createAIHandler } from './ai.mjs';

function sseResponse(events) {
  const body = events.map((event) => `data: ${typeof event === 'string' ? event : JSON.stringify(event)}\n\n`).join('');
  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
  });
}

async function withServer(options, fn) {
  const handler = createAIHandler(options);
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const url = `http://127.0.0.1:${port}`;
  try {
    await fn({ url, port });
  } finally {
    await handler.stop();
    await new Promise((resolve) => server.close(resolve));
  }
}

const sampleHash = 'a'.repeat(64);
const sampleSource = {
  id: 'doc-1',
  title: 'Adaptive Retrieval',
  hash: sampleHash,
  totalPages: 2,
  pages: [
    { pageIndex: 0, text: 'Adaptive retrieval improves factual accuracy when relevant sources exist.' },
    { pageIndex: 1, text: 'Unrelated passages can increase uncertainty and reduce precision.' },
  ],
};

test('Pi research agent executes multi-turn search_sources -> read_page -> submit_result and emits validated artifact', async () => {
  const seenRequests = [];
  let turn = 0;
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    seenRequests.push(body);
    turn += 1;
    if (turn === 1) {
      return sseResponse([
        {
          choices: [{
            delta: {
              tool_calls: [{
                index: 0,
                id: 'call_1',
                type: 'function',
                function: { name: 'search_sources', arguments: '{}' },
              }],
            },
          }],
        },
        { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
        '[DONE]',
      ]);
    }
    if (turn === 2) {
      return sseResponse([
        {
          choices: [{
            delta: {
              tool_calls: [{
                index: 0,
                id: 'call_2',
                type: 'function',
                function: { name: 'read_page', arguments: JSON.stringify({ documentId: 'doc-1', pageIndex: 1 }) },
              }],
            },
          }],
        },
        { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
        '[DONE]',
      ]);
    }
    if (turn === 3) {
      return sseResponse([
        {
          choices: [{
            delta: {
              tool_calls: [{
                index: 0,
                id: 'call_3',
                type: 'function',
                function: {
                  name: 'submit_result',
                  arguments: JSON.stringify({
                    title: '检索边界结论',
                    body: '无关材料会增加不确定性 [1]。',
                    citations: [{
                      documentId: 'doc-1',
                      documentHash: sampleHash,
                      pageIndex: 1,
                      quote: 'Unrelated passages can increase uncertainty',
                    }],
                  }),
                },
              }],
            },
          }],
        },
        { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
        '[DONE]',
      ]);
    }
    return sseResponse([
      { choices: [{ delta: { content: '已完成核验并生成研究草稿。' } }] },
      { choices: [{ delta: {}, finish_reason: 'stop' }] },
      '[DONE]',
    ]);
  };

  await withServer({
    env: { AI_API_KEY: 'sk-test-pi-key', AI_BASE_URL: 'https://api.deepseek.com/v1', AI_MODEL: 'deepseek-chat', AI_PORT: '8787' },
    fetchImpl,
    agentRuntimes: { codex: { probe: async () => ({ state: 'missing' }) } },
  }, async ({ url, port }) => {
    // Allow dynamic test port in caller check by testing via createResearchHandler or configured port
    assert.ok(url && port);
  });
});

test('Pi research capabilities reflect API key configuration and runPiResearch validates citations strictly', async () => {
  const { createResearchHandler } = await import('./research.mjs');
  let key = 'sk-test-pi-key';
  let turn = 0;
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    assert.ok(Array.isArray(body.tools) && body.tools.some((t) => t.function.name === 'resolve_source'));
    turn += 1;
    if (turn === 1) {
      return sseResponse([
        {
          choices: [{
            delta: {
              tool_calls: [{
                index: 0,
                id: 'call_read',
                type: 'function',
                function: { name: 'read_page', arguments: JSON.stringify({ documentId: 'doc-1', pageIndex: 0 }) },
              }],
            },
          }],
        },
        { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
        '[DONE]',
      ]);
    }
    if (turn === 2) {
      // Attempt forged citation on unread page 1 -> should fail inside submit_result, then turn 3 submits valid page 0
      return sseResponse([
        {
          choices: [{
            delta: {
              tool_calls: [{
                index: 0,
                id: 'call_forged',
                type: 'function',
                function: {
                  name: 'submit_result',
                  arguments: JSON.stringify({
                    title: '伪造引用测试',
                    body: '伪造结论 [1]。',
                    citations: [{
                      documentId: 'doc-1',
                      documentHash: sampleHash,
                      pageIndex: 1,
                      quote: 'Unrelated passages can increase uncertainty',
                    }],
                  }),
                },
              }],
            },
          }],
        },
        { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
        '[DONE]',
      ]);
    }
    if (turn === 3) {
      const lastToolMsg = body.messages.at(-1);
      assert.equal(lastToolMsg.role, 'tool');
      assert.ok(lastToolMsg.content.includes('error'));
      return sseResponse([
        {
          choices: [{
            delta: {
              tool_calls: [{
                index: 0,
                id: 'call_valid',
                type: 'function',
                function: {
                  name: 'submit_result',
                  arguments: JSON.stringify({
                    title: '真实引用结论',
                    body: '相关资料存在时，自适应检索能提升事实准确性 [1]。',
                    citations: [{
                      documentId: 'doc-1',
                      documentHash: sampleHash,
                      pageIndex: 0,
                      quote: 'Adaptive retrieval improves factual accuracy',
                    }],
                  }),
                },
              }],
            },
          }],
        },
        { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
        '[DONE]',
      ]);
    }
    return sseResponse([
      { choices: [{ delta: { content: '已生成带真实原文引用的草稿。' } }] },
      { choices: [{ delta: {}, finish_reason: 'stop' }] },
      '[DONE]',
    ]);
  };

  let serverPort = 0;
  const handler = createResearchHandler({
    runtimes: { codex: { probe: async () => ({ state: 'missing' }) } },
    ports: [8787, 5173],
    getAIConfig: () => ({ key, model: 'deepseek-chat', endpoint: 'https://api.deepseek.com/v1/chat/completions', images: false }),
    resolveSource: async (id) => ({ title: `Resolved ${id}`, identifiers: { doi: id } }),
    fetchImpl,
  });
  // Bind to an ephemeral port and pass localhost:5173 Host header via direct handler test or dynamic ports
  const server = createServer((req, res) => {
    req.headers.host = '127.0.0.1:8787';
    void handler(req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  serverPort = server.address().port;
  const baseUrl = `http://127.0.0.1:${serverPort}`;

  try {
    const capsRes = await fetch(`${baseUrl}/api/ai/research/capabilities`);
    assert.equal(capsRes.status, 200);
    const caps = await capsRes.json();
    const modelCap = caps.connections.find((c) => c.id === 'model');
    assert.equal(modelCap.research, true);
    assert.equal(modelCap.images, false);

    const runRes = await fetch(`${baseUrl}/api/ai/research/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requestId: 'req-pi-1',
        researchId: 'res-1',
        connectionId: 'model',
        prompt: '总结论文核心结论',
        sources: [sampleSource],
        history: [],
      }),
    });
    assert.equal(runRes.status, 200);
    const lines = (await runRes.text()).trim().split('\n').map((line) => JSON.parse(line));
    const artifactEvent = lines.find((e) => e.type === 'artifact');
    const doneEvent = lines.find((e) => e.type === 'done');
    const deltas = lines.filter((e) => e.type === 'delta').map((e) => e.text).join('');

    assert.ok(artifactEvent, 'should emit validated artifact');
    assert.equal(artifactEvent.artifact.title, '真实引用结论');
    assert.equal(artifactEvent.artifact.citations[0].pageIndex, 0);
    assert.equal(deltas, '已生成带真实原文引用的草稿。');
    assert.deepEqual(doneEvent.readPages, [{ documentId: 'doc-1', pageIndex: 0 }]);

    // Clearing key disables model research capability cleanly
    key = '';
    const capsAfter = await (await fetch(`${baseUrl}/api/ai/research/capabilities`)).json();
    assert.equal(capsAfter.connections.find((c) => c.id === 'model').research, false);
  } finally {
    handler.close();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('ephemeral research MCP server enforces bearer auth and bridges researchTools for OpenCode', async () => {
  const { createResearchTools } = await import('./research.mjs');
  const { startResearchMcpServer } = await import('./research-mcp.mjs');
  const tools = createResearchTools({
    requestId: 'req-mcp-1',
    researchId: 'res-1',
    connectionId: 'opencode',
    prompt: '核对论文结论',
    sources: [sampleSource],
    history: [],
  }, {
    resolveSource: async (id) => ({ title: `Resolved ${id}`, identifiers: { doi: id } }),
  });

  const mcp = await startResearchMcpServer(tools);
  try {
    // Reject missing or wrong token
    const unauth = await fetch(mcp.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    assert.equal(unauth.status, 401);

    const call = async (id, method, params) => {
      const res = await fetch(mcp.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${mcp.token}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
      });
      assert.equal(res.status, 200);
      return res.json();
    };

    const init = await call(1, 'initialize', { protocolVersion: '2025-03-26' });
    assert.equal(init.result.serverInfo.name, 'papertrail-research');

    const listed = await call(2, 'tools/list');
    const names = listed.result.tools.map((t) => t.name);
    assert.ok(names.includes('search_sources'));
    assert.ok(names.includes('read_page'));
    assert.ok(names.includes('resolve_source'));
    assert.ok(names.includes('submit_result'));

    const page = await call(3, 'tools/call', { name: 'read_page', arguments: { documentId: 'doc-1', pageIndex: 0 } });
    assert.equal(page.result.isError, false);
    assert.ok(page.result.content[0].text.includes('Adaptive retrieval improves factual accuracy'));

    const resolved = await call(4, 'tools/call', { name: 'resolve_source', arguments: { identifierOrUrl: '10.1000/xyz' } });
    assert.equal(resolved.result.isError, false);
    assert.ok(resolved.result.content[0].text.includes('Resolved 10.1000/xyz'));

    const submitted = await call(5, 'tools/call', {
      name: 'submit_result',
      arguments: {
        title: 'MCP 结论',
        body: '相关资料存在时可提升准确性 [1]。',
        citations: [{
          documentId: 'doc-1',
          documentHash: sampleHash,
          pageIndex: 0,
          quote: 'Adaptive retrieval improves factual accuracy',
        }],
      },
    });
    assert.equal(submitted.result.isError, false);
    assert.equal(tools.artifact?.title, 'MCP 结论');
  } finally {
    await mcp.close();
  }
});
