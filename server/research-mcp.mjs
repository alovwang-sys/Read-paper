import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';

const PROTOCOL_VERSION = '2025-03-26';

function validBearer(header, expected) {
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
  const actual = Buffer.from(header.slice(7));
  const target = Buffer.from(expected);
  return actual.length === target.length && timingSafeEqual(actual, target);
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 2_000_000) throw Object.assign(new Error('MCP payload too large'), { status: 413 });
    chunks.push(chunk);
  }
  return JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks)));
}

/**
 * Ephemeral localhost-only Streamable HTTP MCP server exposing Papertrail's
 * scoped researchTools (search_sources, read_page, search_literature,
 * resolve_source, submit_result) for a single isolated research run.
 */
export async function startResearchMcpServer(researchTools, { onActivity = () => {} } = {}) {
  const token = randomBytes(24).toString('hex');
  const definitions = (researchTools?.definitions ?? []).map((def) => ({
    name: def.name,
    description: def.description,
    inputSchema: def.inputSchema,
  }));

  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.url !== '/mcp') {
      res.statusCode = 404;
      res.end();
      return;
    }
    if (!validBearer(req.headers.authorization, token)) {
      res.statusCode = 401;
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }
    if (req.method === 'DELETE') {
      res.statusCode = 204;
      res.end();
      return;
    }
    if (req.method !== 'POST') {
      res.statusCode = 405;
      res.setHeader('Allow', 'POST, DELETE');
      res.end();
      return;
    }

    let message;
    try {
      message = await readJson(req);
    } catch (error) {
      res.statusCode = error?.status || 400;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
      return;
    }

    const sendResult = (id, result) => {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
    };
    const sendError = (id, code, msg) => {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message: msg } }));
    };

    if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0') {
      sendError(null, -32600, 'Invalid Request');
      return;
    }

    const { id, method, params } = message;
    // Notifications have no id
    if (id === undefined || id === null) {
      res.statusCode = 202;
      res.end();
      return;
    }

    onActivity();
    if (method === 'initialize') {
      sendResult(id, {
        protocolVersion: typeof params?.protocolVersion === 'string' ? params.protocolVersion : PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'papertrail-research', version: '1.0.0' },
      });
      return;
    }
    if (method === 'ping') {
      sendResult(id, {});
      return;
    }
    if (method === 'tools/list') {
      sendResult(id, { tools: definitions });
      return;
    }
    if (method === 'tools/call') {
      const name = typeof params?.name === 'string' ? params.name : '';
      const args = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};
      try {
        const outcome = await researchTools.call(name, args);
        const content = (outcome.contentItems ?? []).map((item) => ({
          type: 'text',
          text: String(item.text ?? ''),
        }));
        sendResult(id, { content, isError: !outcome.success });
      } catch (err) {
        sendResult(id, {
          content: [{ type: 'text', text: JSON.stringify({ error: err instanceof Error ? err.message : '工具调用失败。' }) }],
          isError: true,
        });
      }
      return;
    }
    sendError(id, -32601, `Method not found: ${method}`);
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    token,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}
