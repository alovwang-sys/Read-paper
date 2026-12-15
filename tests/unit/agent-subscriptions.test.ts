import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AGENTS_CHANGED_EVENT,
  agentAccountSummary,
  agentLoginErrorMessage,
  agentScopeLabel,
  attachAgentProfile,
  cancelAgentLogin,
  disconnectAgent,
  loginAgent,
  refreshAgents,
  scanAgentProfiles,
} from '../../src/services/agents';
import { applyLocalConfigImport, scanLocalConfigImports } from '../../src/services/ai';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('agent subscription helpers and auth APIs', () => {
  it('formats account summary, credential scope labels, and login errors cleanly', () => {
    expect(agentAccountSummary({ identity: 'alice@lab.edu', plan: 'Max 20×', authKind: 'subscription' })).toBe('alice@lab.edu · Max 20×');
    expect(agentAccountSummary({ authKind: 'api-key' })).toBe('API Key 认证');
    expect(agentAccountSummary(undefined)).toBe('');

    expect(agentScopeLabel({ authKind: 'subscription', credentialScope: 'system-shared' })).toBe('复用本机订阅');
    expect(agentScopeLabel({ authKind: 'subscription', credentialScope: 'instance-isolated' })).toBe('应用独立登录');
    expect(agentScopeLabel({ authKind: 'subscription', credentialScope: 'external-profile', profileLabel: '.codex-work' })).toBe('目录 .codex-work');
    expect(agentScopeLabel({ authKind: 'subscription', credentialScope: 'external-profile' })).toBe('多目录账号');
    expect(agentScopeLabel({ authKind: 'api-key' })).toBe('本机 API Key');

    expect(agentLoginErrorMessage('login_cancelled')).toContain('取消');
    expect(agentLoginErrorMessage('login_timeout')).toContain('超时');
    expect(agentLoginErrorMessage('codex_binary_missing')).toContain('CLI');
  });

  it('streams login progress, filters untrusted auth URLs, and notifies listeners on success', async () => {
    const dispatched: string[] = [];
    vi.stubGlobal('window', {
      dispatchEvent: (event: Event) => {
        dispatched.push(event.type);
        return true;
      },
    });
    const frames = [
      { type: 'progress', connectionId: 'codex', verificationUrl: 'https://evil.example/phish', userCode: 'ABCD-1234' },
      { type: 'progress', connectionId: 'codex', verificationUrl: 'https://auth.openai.com/codex/device', userCode: 'ABCD-1234' },
      {
        type: 'result',
        ok: true,
        connectionId: 'codex',
        agent: {
          id: 'codex',
          name: 'Codex',
          state: 'ready',
          account: { identity: 'alice@lab.edu', plan: 'Plus', authKind: 'subscription', credentialScope: 'instance-isolated' },
          capabilities: { images: true, tools: true, resume: true, permissions: 'read-only' },
        },
      },
    ];
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      frames.map((frame) => JSON.stringify(frame)).join('\n') + '\n',
      { headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8' } },
    )));

    const progressEvents: Array<{ verificationUrl?: string; userCode?: string }> = [];
    const result = await loginAgent('codex', 'device-code', (event) => progressEvents.push(event));

    expect(progressEvents[0].verificationUrl).toBeUndefined();
    expect(progressEvents[0].userCode).toBe('ABCD-1234');
    expect(progressEvents[1].verificationUrl).toBe('https://auth.openai.com/codex/device');
    expect(result.ok).toBe(true);
    expect(result.agent?.account?.identity).toBe('alice@lab.edu');
    expect(dispatched).toEqual([AGENTS_CHANGED_EVENT]);
  });

  it('calls refresh, cancel, and disconnect endpoints safely', async () => {
    const calls: Array<{ url: string; method?: string; body?: unknown }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url === '/api/ai/agents/refresh') return Response.json({ agents: [] });
      if (url === '/api/ai/agents/login/cancel') return Response.json({ cancelled: true });
      if (url === '/api/ai/agents/disconnect') {
        return Response.json({
          ok: true,
          agent: {
            id: 'claude',
            name: 'Claude Code',
            state: 'needs-auth',
            disconnected: true,
            capabilities: { images: false, tools: false, resume: true, permissions: 'read-only' },
          },
        });
      }
      throw new Error(`Unexpected URL ${url}`);
    }));

    expect(await refreshAgents()).toEqual([]);
    expect(await cancelAgentLogin('codex')).toBe(true);
    const disconnected = await disconnectAgent('claude');
    expect(disconnected.disconnected).toBe(true);
    expect(calls.map((c) => c.url)).toEqual([
      '/api/ai/agents/refresh',
      '/api/ai/agents/login/cancel',
      '/api/ai/agents/disconnect',
    ]);
  });

  it('calls multi-directory profile scan/attach and local config import scan/apply endpoints', async () => {
    const dispatched: string[] = [];
    vi.stubGlobal('window', {
      dispatchEvent: (event: Event) => {
        dispatched.push(event.type);
        return true;
      },
    });
    const calls: Array<{ url: string; body?: unknown }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url === '/api/ai/agents/profiles/scan') {
        return Response.json({
          profiles: [
            {
              agentId: 'codex',
              directory: '/Users/alice/.codex-work',
              label: '.codex-work',
              identity: 'work@lab.edu',
              plan: 'Pro',
              authKind: 'subscription',
              isDefault: false,
              isActive: false,
              receipt: 'rcpt-1',
            },
          ],
        });
      }
      if (url === '/api/ai/agents/profiles/attach') {
        return Response.json({
          ok: true,
          agent: {
            id: 'codex',
            name: 'Codex',
            state: 'ready',
            account: {
              identity: 'work@lab.edu',
              plan: 'Pro',
              authKind: 'subscription',
              credentialScope: 'external-profile',
              profileLabel: '.codex-work',
            },
            capabilities: { images: true, tools: true, resume: true, permissions: 'read-only' },
          },
        });
      }
      if (url === '/api/ai/config/import/scan') {
        return Response.json({
          sources: [
            {
              source: 'opencode',
              sourceLabel: 'OpenCode',
              items: [
                {
                  importId: '00000000-0000-4000-8000-000000000001',
                  source: 'opencode',
                  sourceLabel: 'OpenCode',
                  name: '智谱 Coding Plan',
                  protocol: 'openai-chat',
                  baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4',
                  models: ['glm-5'],
                  defaultModel: 'glm-5',
                  hasCredential: true,
                  compatibleWithModelDirect: true,
                  compatibilityNote: '兼容',
                  supportsImages: true,
                },
              ],
            },
          ],
        });
      }
      if (url === '/api/ai/config/import/apply') {
        return Response.json({
          ok: true,
          config: {
            configured: true,
            model: 'glm-5',
            provider: '智谱',
            images: true,
            mode: 'live',
            limits: { maxInputChars: 120000, maxImages: 4, maxImageBytes: 8388608 },
          },
          importedFrom: { source: 'opencode', name: '智谱 Coding Plan' },
        });
      }
      throw new Error(`Unexpected URL ${url}`);
    }));

    const profiles = await scanAgentProfiles('codex');
    expect(profiles[0].label).toBe('.codex-work');
    const attached = await attachAgentProfile('codex', { receipt: 'rcpt-1' });
    expect(attached.account?.profileLabel).toBe('.codex-work');
    expect(dispatched).toEqual([AGENTS_CHANGED_EVENT]);

    const sources = await scanLocalConfigImports(['opencode']);
    expect(sources[0].items[0].name).toBe('智谱 Coding Plan');
    const applied = await applyLocalConfigImport({
      importId: '00000000-0000-4000-8000-000000000001',
      model: 'glm-5',
      images: true,
    });
    expect(applied.config.provider).toBe('智谱');
    expect(applied.config.model).toBe('glm-5');
    expect(calls.map((c) => c.url)).toEqual([
      '/api/ai/agents/profiles/scan',
      '/api/ai/agents/profiles/attach',
      '/api/ai/config/import/scan',
      '/api/ai/config/import/apply',
    ]);
  });
});
