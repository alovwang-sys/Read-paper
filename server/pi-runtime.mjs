import { Agent } from '@earendil-works/pi-agent-core';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';

function assistantMessage(model, content = []) {
  return {
    role: 'assistant', content, api: model.api, provider: model.provider, model: model.id,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: 'pending', timestamp: Date.now(),
  };
}

function toPiMessage(message, model) {
  const content = typeof message.content === 'string' ? message.content : message.content.map((part) => {
    if (part.type === 'text') return { ...part };
    const [, mimeType, data] = /^data:([^;]+);base64,(.*)$/.exec(part.image_url.url);
    return { type: 'image', mimeType, data };
  });
  if (message.role === 'assistant') {
    return { ...assistantMessage(model, typeof content === 'string' ? [{ type: 'text', text: content }] : content), stopReason: 'stop' };
  }
  return { role: message.role, content, timestamp: Date.now() };
}

function toCompletionMessage(message) {
  if (typeof message.content === 'string') return { role: message.role, content: message.content };
  if (message.role === 'assistant') return { role: 'assistant', content: message.content.map((part) => part.text).join('') };
  return {
    role: message.role,
    content: message.content.map((part) => part.type === 'image'
      ? { type: 'image_url', image_url: { url: `data:${part.mimeType};base64,${part.data}` } }
      : { type: 'text', text: part.text }),
  };
}

// The shared transport retains strict completion/error checks; Pi owns the run and transcript.
export async function runPiCompletion({ model: modelId, messages, images, signal, streamCompletion, onDelta }) {
  signal.throwIfAborted();
  const model = {
    id: modelId, name: modelId, api: 'openai-completions', provider: 'papertrail', baseUrl: '',
    reasoning: true, input: images ? ['text', 'image'] : ['text'], contextWindow: 0, maxTokens: 8192,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  let failure;
  let acknowledgeDelta;
  const agent = new Agent({
    initialState: { model, messages: messages.map((message) => toPiMessage(message, model)), tools: [], thinkingLevel: 'low' },
    finishTurn: () => ({ action: 'end' }),
    streamFn: (_model, context, options) => {
      const stream = createAssistantMessageEventStream();
      const partial = assistantMessage(model);
      void (async () => {
        try {
          const requestSignal = AbortSignal.any([signal, options.signal]);
          requestSignal.throwIfAborted();
          const completion = streamCompletion(context.messages.map(toCompletionMessage), requestSignal);
          let started = false;
          for await (const event of completion) {
            requestSignal.throwIfAborted();
            if (!started) {
              started = true;
              stream.push({ type: 'start', partial });
              partial.content.push({ type: 'text', text: '' });
              stream.push({ type: 'text_start', contentIndex: 0, partial });
            }
            if (event.type === 'delta') {
              partial.content[0].text += event.text;
              const delivered = new Promise((resolve) => { acknowledgeDelta = resolve; });
              stream.push({ type: 'text_delta', contentIndex: 0, delta: event.text, partial });
              await delivered;
              requestSignal.throwIfAborted();
            } else if (event.type === 'done') {
              partial.stopReason = 'stop';
              stream.push({ type: 'text_end', contentIndex: 0, content: partial.content[0].text, partial });
              stream.push({ type: 'done', reason: 'stop', message: partial });
              return;
            }
          }
          throw new Error('内置助手未收到完整回答。');
        } catch (error) {
          failure ??= error;
          partial.stopReason = signal.aborted || options.signal.aborted ? 'aborted' : 'error';
          partial.errorMessage = '内置助手未完成回答。';
          stream.push({ type: 'error', reason: partial.stopReason, error: partial });
        }
      })();
      return stream;
    },
  });
  const unsubscribe = agent.subscribe(async (event) => {
    if (event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta') {
      try { await onDelta(event.assistantMessageEvent.delta); }
      catch (error) { failure ??= error; agent.abort(); throw error; }
      finally { acknowledgeDelta?.(); acknowledgeDelta = undefined; }
    }
  });
  const abort = () => agent.abort();
  signal.addEventListener('abort', abort, { once: true });
  try {
    const run = agent.continue();
    if (signal.aborted) agent.abort();
    await run;
    signal.throwIfAborted();
    if (failure) throw failure;
    const message = agent.state.messages.at(-1);
    if (message?.role !== 'assistant' || message.stopReason !== 'stop') throw new Error('内置助手未完成回答。');
    return message;
  } finally {
    signal.removeEventListener('abort', abort);
    unsubscribe();
  }
}

async function* parseSseLines(body) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let data = [];
  const flush = () => {
    if (!data.length) return null;
    const payload = data.join('\n');
    data = [];
    return payload;
  };
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).replace(/\r$/, '');
        buffer = buffer.slice(index + 1);
        if (!line) {
          const payload = flush();
          if (payload !== null) yield payload;
        } else if (line.startsWith('data:')) {
          data.push(line.slice(5).replace(/^ /, ''));
        }
      }
    }
    buffer += decoder.decode();
    if (buffer.startsWith('data:')) data.push(buffer.slice(5).replace(/^ /, ''));
    const payload = flush();
    if (payload !== null) yield payload;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function toOpenAIMessages(messages, instructions) {
  const out = instructions ? [{ role: 'system', content: instructions }] : [];
  for (const msg of messages) {
    if (msg.role === 'user') {
      if (typeof msg.content === 'string') {
        out.push({ role: 'user', content: msg.content });
      } else {
        out.push({
          role: 'user',
          content: msg.content.map((part) =>
            part.type === 'image'
              ? { type: 'image_url', image_url: { url: `data:${part.mimeType};base64,${part.data}` } }
              : { type: 'text', text: part.text },
          ),
        });
      }
    } else if (msg.role === 'assistant') {
      const textParts = Array.isArray(msg.content)
        ? msg.content.filter((part) => part.type === 'text').map((part) => part.text).join('')
        : typeof msg.content === 'string'
          ? msg.content
          : '';
      const toolCalls = Array.isArray(msg.content)
        ? msg.content
            .filter((part) => part.type === 'toolCall')
            .map((part) => ({
              id: part.id,
              type: 'function',
              function: {
                name: part.name,
                arguments: JSON.stringify(part.arguments ?? {}),
              },
            }))
        : [];
      out.push({
        role: 'assistant',
        content: textParts || (toolCalls.length ? null : ''),
        ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
      });
    } else if (msg.role === 'toolResult') {
      const text = Array.isArray(msg.content)
        ? msg.content.filter((part) => part.type === 'text').map((part) => part.text).join('\n')
        : '';
      out.push({
        role: 'tool',
        tool_call_id: msg.toolCallId,
        content: text,
      });
    }
  }
  return out;
}

function researchError(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}

export async function runPiResearch({
  model: modelId,
  key,
  endpoint,
  images = false,
  prompt,
  instructions,
  imageDataUrls = [],
  researchTools,
  signal,
  fetchImpl = fetch,
  maxTurns = 12,
  onDelta = () => {},
  onActivity = () => {},
}) {
  signal.throwIfAborted();
  const model = {
    id: modelId,
    name: modelId,
    api: 'openai-completions',
    provider: 'papertrail',
    baseUrl: '',
    reasoning: true,
    input: images ? ['text', 'image'] : ['text'],
    contextWindow: 0,
    maxTokens: 8192,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };

  const openAITools = (researchTools?.definitions ?? []).map((def) => ({
    type: 'function',
    function: {
      name: def.name,
      description: def.description,
      parameters: def.inputSchema,
    },
  }));

  const agentTools = (researchTools?.definitions ?? []).map((def) => ({
    name: def.name,
    label: def.name,
    description: def.description,
    parameters: def.inputSchema,
    async execute(_toolCallId, params) {
      onActivity();
      const res = await researchTools.call(def.name, params ?? {});
      const text = (res.contentItems ?? []).map((item) => item.text).join('\n');
      return {
        content: [{ type: 'text', text }],
        details: { success: Boolean(res.success) },
      };
    },
  }));

  const initialContent =
    imageDataUrls.length > 0
      ? [
          { type: 'text', text: prompt },
          ...imageDataUrls.map((url) => {
            const [, mimeType, data] = /^data:([^;]+);base64,(.*)$/.exec(url) ?? [];
            return { type: 'image', mimeType: mimeType || 'image/png', data: data || '' };
          }),
        ]
      : prompt;

  let turns = 0;
  let failure;

  const agent = new Agent({
    initialState: {
      model,
      messages: [{ role: 'user', content: initialContent, timestamp: Date.now() }],
      tools: agentTools,
      thinkingLevel: 'low',
    },
    streamFn: (_model, context, options) => {
      const stream = createAssistantMessageEventStream();
      const partial = assistantMessage(model);
      void (async () => {
        try {
          const requestSignal = AbortSignal.any([signal, options.signal]);
          requestSignal.throwIfAborted();
          if (++turns > maxTurns) {
            throw researchError(502, 'turn_limit', '研究工具调用轮次已达上限，已保留已收到的内容。');
          }
          const payload = {
            model: modelId,
            messages: toOpenAIMessages(context.messages, instructions),
            stream: true,
            max_tokens: 8192,
            ...(openAITools.length ? { tools: openAITools, tool_choice: 'auto' } : {}),
          };
          const upstream = await fetchImpl(endpoint, {
            method: 'POST',
            signal: requestSignal,
            redirect: 'error',
            headers: {
              Authorization: `Bearer ${key}`,
              'Content-Type': 'application/json',
              Accept: 'text/event-stream',
            },
            body: JSON.stringify(payload),
          });
          if (!upstream.ok) {
            await upstream.body?.cancel().catch(() => {});
            if (upstream.status === 401 || upstream.status === 403) {
              throw researchError(502, 'authentication_failed', '模型认证失败，请检查「设置 · AI」中的 API Key 与权限。');
            }
            if (upstream.status === 429) {
              throw researchError(429, 'rate_limited', '模型额度或并发受限，请稍后重试。');
            }
            throw researchError(502, 'upstream_error', `模型服务返回状态 ${upstream.status}，请稍后重试。`);
          }
          if (!upstream.body || !/^text\/event-stream(?:\s*;|$)/i.test(upstream.headers.get('content-type') || '')) {
            await upstream.body?.cancel().catch(() => {});
            throw researchError(502, 'invalid_stream', '模型未返回流式响应，请检查接口地址与模型名称。');
          }

          stream.push({ type: 'start', partial });
          let textBlockIndex = -1;
          const pendingTools = new Map();

          for await (const raw of parseSseLines(upstream.body)) {
            requestSignal.throwIfAborted();
            if (raw.trim() === '[DONE]') break;
            let chunk;
            try {
              chunk = JSON.parse(raw);
            } catch {
              throw researchError(502, 'invalid_stream', '模型响应格式异常，已保留已收到的内容。');
            }
            if (!chunk || typeof chunk !== 'object' || chunk.error) {
              throw researchError(502, 'upstream_error', '模型返回错误，请稍后重试。');
            }
            for (const choice of chunk.choices || []) {
              const delta = choice?.delta;
              if (typeof delta?.content === 'string' && delta.content) {
                onActivity();
                if (textBlockIndex < 0) {
                  textBlockIndex = partial.content.length;
                  partial.content.push({ type: 'text', text: '' });
                  stream.push({ type: 'text_start', contentIndex: textBlockIndex, partial });
                }
                partial.content[textBlockIndex].text += delta.content;
                stream.push({ type: 'text_delta', contentIndex: textBlockIndex, delta: delta.content, partial });
              }
              if (Array.isArray(delta?.tool_calls)) {
                onActivity();
                for (const tc of delta.tool_calls) {
                  const idx = Number.isInteger(tc?.index) ? tc.index : 0;
                  const entry = pendingTools.get(idx) ?? {
                    id: tc.id || `call_${turns}_${idx}`,
                    name: '',
                    argumentsText: '',
                  };
                  if (typeof tc.id === 'string' && tc.id) entry.id = tc.id;
                  if (typeof tc.function?.name === 'string' && tc.function.name) entry.name += tc.function.name;
                  if (typeof tc.function?.arguments === 'string' && tc.function.arguments) {
                    entry.argumentsText += tc.function.arguments;
                  }
                  pendingTools.set(idx, entry);
                }
              }
            }
          }

          if (textBlockIndex >= 0) {
            stream.push({
              type: 'text_end',
              contentIndex: textBlockIndex,
              content: partial.content[textBlockIndex].text,
              partial,
            });
          }

          if (pendingTools.size > 0) {
            const ordered = [...pendingTools.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
            for (const tc of ordered) {
              let parsedArgs = {};
              if (tc.argumentsText.trim()) {
                try {
                  parsedArgs = JSON.parse(tc.argumentsText);
                } catch {
                  parsedArgs = {};
                }
              }
              const blockIndex = partial.content.length;
              const toolCallBlock = {
                type: 'toolCall',
                id: tc.id,
                name: tc.name,
                arguments: parsedArgs,
              };
              partial.content.push(toolCallBlock);
              stream.push({ type: 'toolcall_start', contentIndex: blockIndex, partial });
              stream.push({ type: 'toolcall_end', contentIndex: blockIndex, toolCall: toolCallBlock, partial });
            }
            partial.stopReason = 'toolUse';
            stream.push({ type: 'done', reason: 'toolUse', message: partial });
            return;
          }

          if (textBlockIndex < 0 && !researchTools?.artifact) {
            throw researchError(502, 'empty_response', '模型没有返回可见回答，请重试。');
          }
          partial.stopReason = 'stop';
          stream.push({ type: 'done', reason: 'stop', message: partial });
        } catch (error) {
          failure ??= error;
          partial.stopReason = signal.aborted || options.signal.aborted ? 'aborted' : 'error';
          partial.errorMessage = error instanceof Error ? error.message : '内置 Pi 研究助手未完成回答。';
          stream.push({ type: 'error', reason: partial.stopReason, error: partial });
        }
      })();
      return stream;
    },
  });

  const unsubscribe = agent.subscribe(async (event) => {
    if (event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta') {
      onDelta(event.assistantMessageEvent.delta);
    }
  });
  const abort = () => agent.abort();
  signal.addEventListener('abort', abort, { once: true });

  try {
    await agent.continue();
    signal.throwIfAborted();
    if (failure) throw failure;
    return { model: modelId };
  } finally {
    signal.removeEventListener('abort', abort);
    unsubscribe();
  }
}
