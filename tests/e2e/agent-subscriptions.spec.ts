import { expect, test, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import type { AgentConnection, ExternalAgentProfile, LocalConfigScanSource } from '../../src/domain/types';

const shots = 'docs/verification/agent-subscriptions';
const pageErrors = new WeakMap<Page, string[]>();

test.beforeEach(({ page }) => {
  const list: string[] = [];
  pageErrors.set(page, list);
  page.on('pageerror', (error) => list.push(error.message));
});

test.afterEach(({ page }) => {
  expect(pageErrors.get(page)).toEqual([]);
});

function initialAgents(): AgentConnection[] {
  return [
    {
      id: 'codex',
      name: 'Codex',
      state: 'ready',
      version: '0.118.0',
      canLogin: true,
      account: {
        identity: 'alice@lab.edu',
        plan: 'Plus',
        authKind: 'subscription',
        credentialScope: 'system-shared',
      },
      detail: '复用本机订阅；默认只读材料及所选技能，额外权限由你在当前对话中逐次答复。',
      installation: { url: 'https://learn.chatgpt.com/docs/cli', label: 'Codex CLI 官方安装说明' },
      capabilities: { images: true, tools: true, resume: true, permissions: 'read-only' },
    },
    {
      id: 'claude',
      name: 'Claude Code',
      state: 'ready',
      version: '2.1.300',
      canLogin: true,
      account: {
        identity: 'bob@lab.edu',
        plan: 'Max 20×',
        authKind: 'subscription',
        credentialScope: 'system-shared',
      },
      detail: '复用本机 Claude Max 20× 订阅，仅处理显式提供的文字；工具、MCP、插件、交互权限和图片均未开放。',
      installation: { url: 'https://code.claude.com/docs/en/quickstart', label: 'Claude Code CLI 官方安装说明' },
      capabilities: { images: false, tools: false, resume: true, permissions: 'read-only' },
    },
    {
      id: 'opencode',
      name: 'OpenCode',
      state: 'not-installed',
      detail: '未安装 OpenCode CLI。',
      installation: { url: 'https://opencode.ai/v2/docs/', label: 'OpenCode 2 CLI 官方安装说明' },
      capabilities: { images: false, tools: false, resume: true, permissions: 'read-only' },
    },
  ];
}

async function installMockAgentRoutes(page: Page, state: { agents: AgentConnection[]; holdDeviceLogin?: () => Promise<void>; cancelCount: number }) {
  const buildResearchCapabilities = () => {
    const codex = state.agents.find((a) => a.id === 'codex')!;
    const claude = state.agents.find((a) => a.id === 'claude')!;
    return {
      connections: [
        {
          id: 'codex',
          research: codex.state === 'ready',
          images: codex.state === 'ready',
          state: codex.state,
          account: codex.account,
          disconnected: codex.disconnected,
          detectedSystemAccount: codex.detectedSystemAccount,
          canLogin: codex.canLogin,
          detail: codex.detail || '',
        },
        {
          id: 'claude',
          research: false,
          images: false,
          state: claude.state,
          account: claude.account,
          disconnected: claude.disconnected,
          detectedSystemAccount: claude.detectedSystemAccount,
          canLogin: claude.canLogin,
          detail: claude.detail || '',
        },
        { id: 'opencode', research: false, images: false, state: 'not-installed', detail: '未安装 OpenCode CLI。' },
        { id: 'model', research: false, images: false, detail: '尚未配置 API Key。' },
        { id: 'demo', research: false, images: false, detail: '演示模式。' },
      ],
    };
  };

  await page.route('**/api/ai/config', (route) =>
    route.fulfill({ json: { configured: false, provider: 'DeepSeek', model: 'deepseek-chat', images: false } }),
  );
  await page.route('**/api/ai/agents', (route) =>
    route.fulfill({ json: { agents: state.agents } }),
  );
  await page.route('**/api/ai/agents/refresh', (route) =>
    route.fulfill({ json: { agents: state.agents } }),
  );
  await page.route('**/api/ai/research/capabilities', (route) =>
    route.fulfill({ json: buildResearchCapabilities() }),
  );
  await page.route('**/api/ai/agents/disconnect', async (route) => {
    const body = route.request().postDataJSON() as { connectionId: 'codex' | 'claude' };
    state.agents = state.agents.map((item) => {
      if (item.id !== body.connectionId) return item;
      return {
        ...item,
        state: 'needs-auth',
        disconnected: true,
        account: undefined,
        detectedSystemAccount: item.id === 'codex'
          ? { identity: 'alice@lab.edu', plan: 'Plus', authKind: 'subscription' }
          : { identity: 'bob@lab.edu', plan: 'Max 20×', authKind: 'subscription' },
        detail: `已断开本机 ${item.name} 订阅连接；可一键重新接入或登录其他账号。`,
      };
    });
    const updated = state.agents.find((item) => item.id === body.connectionId)!;
    await route.fulfill({ json: { ok: true, agent: updated } });
  });
  await page.route('**/api/ai/agents/login/cancel', async (route) => {
    state.cancelCount += 1;
    await route.fulfill({ json: { cancelled: true } });
  });
  await page.route('**/api/ai/agents/login', async (route) => {
    const body = route.request().postDataJSON() as { connectionId: 'codex' | 'claude'; mode?: string };
    if (body.mode === 'device-code' && state.holdDeviceLogin) {
      await state.holdDeviceLogin();
    }
    state.agents = state.agents.map((item) => {
      if (item.id !== body.connectionId) return item;
      if (body.mode === 'device-code') {
        return {
          ...item,
          state: 'ready',
          disconnected: false,
          detectedSystemAccount: undefined,
          account: {
            identity: 'isolated@lab.edu',
            plan: 'Pro',
            authKind: 'subscription',
            credentialScope: 'instance-isolated',
          },
          detail: '使用应用内独立登录；默认只读材料及所选技能。',
        };
      }
      return {
        ...item,
        state: 'ready',
        disconnected: false,
        detectedSystemAccount: undefined,
        account: item.id === 'codex'
          ? { identity: 'alice@lab.edu', plan: 'Plus', authKind: 'subscription', credentialScope: 'system-shared' }
          : { identity: 'bob@lab.edu', plan: 'Max 20×', authKind: 'subscription', credentialScope: 'system-shared' },
        detail: '复用本机订阅；默认只读材料及所选技能。',
      };
    });
    const updated = state.agents.find((item) => item.id === body.connectionId)!;
    const frames = body.mode === 'device-code'
      ? [
          { type: 'progress', connectionId: body.connectionId, verificationUrl: 'https://auth.openai.com/codex/device', userCode: 'ABCD-1234' },
          { type: 'result', ok: true, connectionId: body.connectionId, agent: updated, verificationUrl: 'https://auth.openai.com/codex/device', userCode: 'ABCD-1234' },
        ]
      : [{ type: 'result', ok: true, connectionId: body.connectionId, agent: updated }];
    await route.fulfill({
      status: 200,
      headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8' },
      body: frames.map((frame) => JSON.stringify(frame)).join('\n') + '\n',
    });
  });
}

test.describe('连续工作台本机 Agent 订阅管理与三尺寸布局', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('支持自动识别本机订阅、无损断开、一键接入与设备码登录，并在 1440/1280/1024 布局无溢出', async ({ page }) => {
    await mkdir(shots, { recursive: true });
    let releaseDeviceLogin: (() => void) | undefined;
    const state = {
      agents: initialAgents(),
      cancelCount: 0,
      holdDeviceLogin: () => new Promise<void>((resolve) => { releaseDeviceLogin = resolve; }),
    };
    await installMockAgentRoutes(page, state);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    // 1. Open Settings modal at 1440x900 and verify detected subscriptions.
    await page.getByRole('button', { name: '设置 · AI' }).click();
    const card = page.getByRole('region', { name: '本机 Agent 订阅连接' });
    await expect(card).toBeVisible();
    await expect(card.locator('[data-agent-id="codex"]')).toContainText('alice@lab.edu · Plus');
    await expect(card.locator('[data-agent-id="codex"]')).toContainText('复用本机订阅');
    await expect(card.locator('[data-agent-id="claude"]')).toContainText('bob@lab.edu · Max 20×');
    await expect(card.locator('[data-agent-id="opencode"]')).toContainText('未安装');
    await page.screenshot({ path: `${shots}/settings-ready-1440.png` });

    // 2. Non-destructive disconnect on Codex -> shows detected system subscription + one-click reconnect.
    await card.locator('[data-agent-id="codex"]').getByRole('button', { name: '断开连接' }).click();
    await expect(card.locator('[data-agent-id="codex"]')).toContainText('检测到本机订阅：alice@lab.edu · Plus');
    await expect(card.locator('[data-agent-id="codex"]').getByRole('button', { name: '接入本机订阅' })).toBeVisible();
    await expect(card.locator('[data-agent-id="codex"]').getByRole('button', { name: '设备码登录' })).toBeVisible();
    await page.screenshot({ path: `${shots}/settings-disconnected-1440.png` });

    // 3. One-click local reconnect restores system-shared subscription immediately.
    await card.locator('[data-agent-id="codex"]').getByRole('button', { name: '接入本机订阅' }).click();
    await expect(card.locator('[data-agent-id="codex"]')).toContainText('alice@lab.edu · Plus');
    await expect(card.locator('[data-agent-id="codex"]')).toContainText('复用本机订阅');

    // 4. Disconnect again and test device-code login progress + isolated account completion.
    await card.locator('[data-agent-id="codex"]').getByRole('button', { name: '断开连接' }).click();
    await card.locator('[data-agent-id="codex"]').getByRole('button', { name: '设备码登录' }).click();
    await expect(card.locator('[data-agent-id="codex"]')).toContainText('正在等待设备码授权完成');
    await expect(card.locator('[data-agent-id="codex"]').getByRole('button', { name: '取消登录' })).toBeVisible();
    await page.screenshot({ path: `${shots}/settings-device-code-1440.png` });
    releaseDeviceLogin?.();
    await expect(card.locator('[data-agent-id="codex"]')).toContainText('isolated@lab.edu · Pro');
    await expect(card.locator('[data-agent-id="codex"]')).toContainText('应用独立登录');

    // 5. Verify 1024px modal layout has no horizontal overflow.
    await page.setViewportSize({ width: 1024, height: 768 });
    const modal = page.getByRole('dialog', { name: '存储与设置' });
    const overflow1024 = await modal.evaluate((el) => el.scrollWidth > el.clientWidth + 2);
    expect(overflow1024).toBe(false);
    await page.screenshot({ path: `${shots}/settings-1024.png` });

    // 6. Close settings, open conversation at 1280x800, verify workbench assistant picker shows detected account.
    await page.getByRole('button', { name: '关闭弹层' }).click();
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.getByRole('button', { name: '打开会话：阅读对话' }).click();
    await page.getByRole('button', { name: '选择研究助手' }).click();
    const picker = page.getByRole('dialog', { name: '选择研究助手' });
    await expect(picker).toContainText('isolated@lab.edu · Pro');
    await expect(picker).toContainText('bob@lab.edu · Max 20×');
    await page.screenshot({ path: `${shots}/workbench-picker-1280.png` });
    const pageOverflow1280 = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
    expect(pageOverflow1280).toBe(false);
  });
});

test.describe('工作台助手弹出层断连一键接入与草稿保护', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('在工作台助手弹出层断连状态下就地一键接入本机订阅，且完整保留未发送草稿', async ({ page }) => {
    const state = { agents: initialAgents(), cancelCount: 0 };
    state.agents[0] = {
      ...state.agents[0],
      state: 'needs-auth',
      disconnected: true,
      account: undefined,
      detectedSystemAccount: { identity: 'alice@lab.edu', plan: 'Plus', authKind: 'subscription' },
      detail: '已断开本机 Codex 订阅连接；可一键重新接入或登录其他账号。',
    };
    await installMockAgentRoutes(page, state);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    await page.getByRole('button', { name: '打开会话：阅读对话' }).click();
    const box = page.getByRole('textbox', { name: '研究目标', exact: true });
    await box.fill('请保留我未发送的问题草稿');

    await page.getByRole('button', { name: '选择研究助手' }).click();
    const picker = page.getByRole('dialog', { name: '选择研究助手' });
    await expect(picker).toContainText('bob@lab.edu · Max 20×');
    await picker.getByRole('option', { name: /Codex/ }).click();

    // Reopen picker to verify inline one-click reconnect action for disconnected Codex.
    await page.getByRole('button', { name: '选择研究助手' }).click();
    const reconnectBtn = picker.getByRole('button', { name: '一键接入' });
    await expect(reconnectBtn).toBeVisible();
    await reconnectBtn.click();

    await expect(picker).toContainText('alice@lab.edu · Plus');
    await expect(box).toHaveValue('请保留我未发送的问题草稿');
  });
});

test.describe('第二阶段：多目录账号切换与本机工具配置导入', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('支持扫描切换多目录账号、扫描并一键导入本机工具配置，且 1440/1024 无溢出', async ({ page }) => {
    await mkdir(shots, { recursive: true });
    let activeCodexProfile = '/Users/alice/.codex';
    let currentConfig = {
      configured: false,
      provider: 'DeepSeek',
      model: 'deepseek-chat',
      images: false,
      mode: 'demo' as 'demo' | 'live',
    };
    const state = { agents: initialAgents(), cancelCount: 0 };
    await installMockAgentRoutes(page, state);
    await page.route('**/api/ai/config', (route) => route.fulfill({ json: currentConfig }));

    await page.route('**/api/ai/agents/profiles/scan', async (route) => {
      const body = route.request().postDataJSON() as { connectionId: 'codex' | 'claude' };
      const profiles: ExternalAgentProfile[] = body.connectionId === 'codex'
        ? [
            {
              agentId: 'codex',
              directory: '/Users/alice/.codex',
              label: '.codex',
              identity: 'alice@lab.edu',
              plan: 'Plus',
              authKind: 'subscription',
              isDefault: true,
              isActive: activeCodexProfile === '/Users/alice/.codex',
              receipt: 'rcpt-codex-default',
            },
            {
              agentId: 'codex',
              directory: '/Users/alice/.codex-work',
              label: '.codex-work',
              identity: 'work@lab.edu',
              plan: 'Pro',
              authKind: 'subscription',
              isDefault: false,
              isActive: activeCodexProfile === '/Users/alice/.codex-work',
              receipt: 'rcpt-codex-work',
            },
          ]
        : [];
      await route.fulfill({ json: { profiles } });
    });

    await page.route('**/api/ai/agents/profiles/attach', async (route) => {
      const body = route.request().postDataJSON() as { connectionId: 'codex' | 'claude'; receipt?: string; directory?: string };
      if (body.connectionId === 'codex' && (body.receipt === 'rcpt-codex-work' || body.directory === '/Users/alice/.codex-work')) {
        activeCodexProfile = '/Users/alice/.codex-work';
        state.agents = state.agents.map((item) =>
          item.id === 'codex'
            ? {
                ...item,
                state: 'ready',
                disconnected: false,
                account: {
                  identity: 'work@lab.edu',
                  plan: 'Pro',
                  authKind: 'subscription',
                  credentialScope: 'external-profile',
                  profileLabel: '.codex-work',
                },
                detail: '复用目录 .codex-work 订阅；默认只读材料及所选技能。',
              }
            : item,
        );
      }
      const updated = state.agents.find((item) => item.id === body.connectionId)!;
      await route.fulfill({ json: { ok: true, agent: updated } });
    });

    const mockSources: LocalConfigScanSource[] = [
      {
        source: 'opencode',
        sourceLabel: 'OpenCode',
        items: [
          {
            importId: '11111111-1111-4111-8111-111111111111',
            source: 'opencode',
            sourceLabel: 'OpenCode',
            name: '智谱 Coding Plan',
            protocol: 'openai-chat',
            baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4',
            models: ['glm-5', 'glm-4.7'],
            defaultModel: 'glm-5',
            hasCredential: true,
            compatibleWithModelDirect: true,
            compatibilityNote: '兼容 Papertrail 模型直连，可直接导入生效。',
            supportsImages: true,
          },
        ],
      },
      { source: 'cc-switch', sourceLabel: 'CC-Switch', issue: 'missing', items: [] },
      { source: 'alma', sourceLabel: 'Alma', issue: 'missing', items: [] },
      { source: 'codex', sourceLabel: 'Codex CLI', issue: 'missing', items: [] },
      {
        source: 'claude-code',
        sourceLabel: 'Claude Code',
        items: [
          {
            importId: '22222222-2222-4222-8222-222222222222',
            source: 'claude-code',
            sourceLabel: 'Claude Code',
            name: 'Claude Code',
            protocol: 'anthropic-messages',
            baseUrl: 'https://api.anthropic.com',
            models: ['claude-sonnet-4-5'],
            defaultModel: 'claude-sonnet-4-5',
            hasCredential: true,
            compatibleWithModelDirect: false,
            compatibilityNote: '协议为 Anthropic Messages（模型直连当前仅支持 OpenAI 兼容 HTTPS 接口）。',
            supportsImages: false,
          },
        ],
      },
    ];

    await page.route('**/api/ai/config/import/scan', (route) =>
      route.fulfill({ json: { sources: mockSources } }),
    );
    await page.route('**/api/ai/config/import/apply', async (route) => {
      const body = route.request().postDataJSON() as { importId: string; model?: string; images?: boolean };
      currentConfig = {
        configured: true,
        provider: '智谱',
        model: body.model || 'glm-5',
        images: Boolean(body.images),
        mode: 'live',
      };
      await route.fulfill({
        json: {
          ok: true,
          config: currentConfig,
          importedFrom: { source: 'opencode', name: '智谱 Coding Plan' },
        },
      });
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await page.getByRole('button', { name: '设置 · AI' }).click();

    // 1. Multi-directory profile scan & switch on Codex.
    const codexRow = page.locator('[data-agent-id="codex"]');
    await codexRow.getByRole('button', { name: '多目录账号' }).click();
    const profilesBox = codexRow.getByLabel('Codex 多目录账号列表');
    await expect(profilesBox).toContainText('.codex-work');
    await expect(profilesBox).toContainText('work@lab.edu · Pro');
    await page.screenshot({ path: `${shots}/settings-profiles-1440.png` });

    await profilesBox.getByRole('button', { name: '切换使用' }).click();
    await expect(codexRow).toContainText('目录 .codex-work');
    await expect(codexRow).toContainText('work@lab.edu · Pro');

    // 2. Local config import scan & one-click apply in AISettingsForm.
    const aiCard = page.getByRole('region', { name: 'AI 模型与密钥配置' });
    await aiCard.getByRole('button', { name: '从本机工具导入' }).click();
    const importPanel = aiCard.getByLabel('从本机 AI 工具导入配置');
    await expect(importPanel).toContainText('OpenCode · 1 项可导');
    await expect(importPanel).toContainText('智谱 Coding Plan');
    await expect(importPanel).toContainText('协议为 Anthropic Messages');
    await page.screenshot({ path: `${shots}/settings-import-1440.png` });

    // Check 1024px layout overflow before applying import (while panels are open).
    await page.setViewportSize({ width: 1024, height: 768 });
    const modal = page.getByRole('dialog', { name: '存储与设置' });
    const overflow1024 = await modal.evaluate((el) => el.scrollWidth > el.clientWidth + 2);
    expect(overflow1024).toBe(false);
    await page.screenshot({ path: `${shots}/settings-phase2-1024.png` });

    // 3. Confirm import -> activates Zhipu glm-5 immediately.
    await page.setViewportSize({ width: 1440, height: 900 });
    await importPanel.locator('[data-import-source="opencode"]').getByRole('button', { name: '确认导入' }).click();
    await expect(aiCard).toContainText('当前已连接：智谱 · glm-5');
    await expect(aiCard).toContainText('已从 OpenCode（智谱 Coding Plan）导入并生效');
  });
});
