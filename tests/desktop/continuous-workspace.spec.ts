import { expect, test, _electron, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { listPackage } from '@electron/asar';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { composer, controlledSeed, inline, installControlledServices, main, openSeedPaper, paperTitle, primaryId, readData, saved, selectPassage, selectionMenu } from '../../docs/verification/continuous-workspace/harness';

const evidence = 'test-results-desktop/workspace';
const chat = (page: Page) => page.getByRole('complementary', { name: '伴读面板' });
async function screenshot(page: Page, file: string) {
  await saved(page);
  await page.screenshot({ path: `${evidence}/${file}` });
}

const root = resolve(`out/Papertrail-${process.platform}-${process.arch}`);
const executablePath = process.env.PAPERTRAIL_EXECUTABLE || (process.platform === 'darwin'
  ? join(root, 'Papertrail.app/Contents/MacOS/Papertrail') : join(root, 'Papertrail.exe'));

test('安装包包含完整的研究服务，排除密钥、工作区配置和测试文件', () => {
  const asar = resolve(dirname(executablePath), process.platform === 'darwin' ? '../Resources/app.asar' : 'resources/app.asar');
  const entries = listPackage(asar, { isPack: false }).map(entry => entry.replaceAll('\\', '/'));
  expect(entries).toEqual(expect.arrayContaining([
    '/THIRD-PARTY-NOTICES.md',
    '/server/agent-auth.mjs',
    '/server/agent-profiles.mjs',
    '/server/local-config-import.mjs',
    '/server/cli-discovery.mjs',
    '/server/codex-auth-link.mjs',
    '/server/codex-auth-invalidation.mjs',
    '/server/claude-auth.mjs',
    '/server/subscription-plan-label.mjs',
    '/server/research-mcp.mjs',
    '/server/opencode-runtime.mjs',
    '/dist/index.html',
  ]));
  expect(entries.filter(name => /(?:^|\/)(?:\.env[^/]*|\.git|tests|docs)(?:$|\/)|\.(?:p12|pfx)$|\.(?:test|spec)\.mjs$/.test(name))).toEqual([]);
});

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'papertrail-continuous-desktop-'));
  const home = join(directory, 'isolated-home'), userData = join(directory, 'data');
  await Promise.all([mkdir(home), mkdir(userData)]);
  const env = { ...process.env, PAPERTRAIL_USER_DATA: userData, HOME: home, USERPROFILE: home,
    APPDATA: join(home, 'AppData/Roaming'), LOCALAPPDATA: join(home, 'AppData/Local'),
    CODEX_HOME: join(home, '.codex'), CLAUDE_CONFIG_DIR: join(home, '.claude'),
    XDG_CONFIG_HOME: join(home, '.config'), XDG_DATA_HOME: join(home, '.local/share'),
    XDG_CACHE_HOME: join(home, '.cache'), XDG_STATE_HOME: join(home, '.local/state'),
    OPENCODE_CONFIG_DIR: join(home, '.opencode'), OPENCODE_CONFIG: '', OPENCODE_CONFIG_CONTENT: '',
    AI_API_KEY: '', OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '' };
  let app: ElectronApplication | undefined;
  const runs: Awaited<ReturnType<typeof installControlledServices>>[] = [];
  return {
    async launch(initialize = true, seed?: ReturnType<typeof controlledSeed>) {
      app = await _electron.launch({ executablePath, env, timeout: 60_000 });
      const page = await app.firstWindow();
      const controlled = await installControlledServices(page, { initialize, seed }); runs.push(controlled);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.reload();
      await openSeedPaper(page);
      await expect(chat(page).getByRole('tab', { name: 'AI 伴读' })).toHaveAttribute('aria-selected', 'true');
      expect(page.url()).toBe('papertrail://app/');
      expect(await app.evaluate(({ app }) => app.getPath('userData'))).toBe(userData);
      expect(await app.evaluate(({ app }) => app.getVersion())).toBe(JSON.parse(await readFile('package.json', 'utf8')).version);
      expect(await page.evaluate(() => typeof Reflect.get(window, 'require'))).toBe('undefined');
      return { page, controlled };
    },
    async close() {
      if (!app) return;
      const instance = app, child = instance.process();
      const exited = instance.waitForEvent('close', { timeout: 30_000 });
      void instance.evaluate(({ app }) => app.quit()).catch(() => {});
      await exited; app = undefined;
      if (child.exitCode === null) await new Promise<void>(resolve => child.once('exit', () => resolve()));
      expect(child.exitCode).toBe(0);
    },
    async dispose() {
      await this.close();
      for (const controlled of runs) controlled.assertClean();
      await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    },
  };
}

test('打包桌面：原文旁直接收到回答，同一会话换位置与草稿正常退出后恢复', async () => {
  const f = await fixture();
  try {
    let { page, controlled } = await f.launch();
    await composer(page).fill('桌面原文旁核查检索条件。');
    await chat(page).getByRole('button', { name: '开始研究', exact: true }).click();
    await expect(composer(page)).toHaveValue('');
    await expect(chat(page)).toContainText('受控研究回答 1');
    await expect(main(page).locator('.pdf-reader')).toBeVisible();
    expect(controlled.researchCalls).toHaveLength(1);
    await composer(page).fill('退出前最后一条尚未发送的桌面草稿');
    for (const button of ['只看对话', '切回右侧伴读']) {
      await page.getByRole('button', { name: button, exact: true }).click();
      await expect(page.locator('.companion-ai-wrap.is-fullscreen')).toHaveCount(button === '只看对话' ? 1 : 0);
      await expect(composer(page)).toHaveValue('退出前最后一条尚未发送的桌面草稿');
      await expect(composer(page)).toHaveCount(1);
    }
    for (const [width, height] of [[1440, 900], [1280, 800], [1024, 800]]) {
      await page.setViewportSize({ width, height });
      await expect(composer(page)).toBeInViewport({ ratio: 1 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await screenshot(page, `desktop-resource-chat-${width}.png`);
    }
    await f.close();
    ({ page } = await f.launch(false));
    await expect(composer(page)).toHaveValue('退出前最后一条尚未发送的桌面草稿');
    await expect(chat(page)).toContainText('受控研究回答 1');
    const restored = await readData(page);
    expect(restored.sessions['research-a'].activeConversationId).toBe(primaryId);
    expect(restored.sessions['research-a'].panel).toMatchObject({ open: true, mode: 'ai' });
    expect(restored.conversations[primaryId].requestIds).toHaveLength(1);
    await screenshot(page, 'desktop-restarted-conversation.png');
  } finally { await f.dispose(); }
});

test('打包桌面：真实原文字形选区翻译、摘要存卡与原位活动记录跨重启保留', async () => {
  const f = await fixture();
  try {
    let { page, controlled } = await f.launch();
    await composer(page).fill('桌面主会话私有草稿');
    await selectPassage(page);
    await selectionMenu(page).getByRole('button', { name: '翻译', exact: true }).click();
    await expect(inline(page, '翻译')).toContainText('受控翻译');
    await expect(composer(page)).toHaveValue('桌面主会话私有草稿');
    await inline(page, '翻译').getByRole('button', { name: '关闭就地问答并保留内容' }).click();
    await selectPassage(page);
    await selectionMenu(page).getByRole('button', { name: '摘要卡片', exact: true }).click();
    await expect(inline(page, '摘要卡片').getByLabel('就地卡片正文')).toHaveValue(/受控摘要/);
    await inline(page, '摘要卡片').getByLabel('就地卡片标题').fill('桌面重启保留的摘要卡片');
    await inline(page, '摘要卡片').getByRole('button', { name: '保存卡片', exact: true }).click();
    await expect(inline(page, '摘要卡片')).toContainText('已加入当前研究的卡片');
    await inline(page, '摘要卡片').getByRole('button', { name: '关闭就地问答并保留内容' }).click();
    expect(JSON.stringify(controlled.localCalls)).not.toContain('桌面主会话私有草稿');
    const before = await readData(page);
    const card = Object.values(before.cards).find(card => card.title === '桌面重启保留的摘要卡片')!;
    expect(card).toBeTruthy(); expect(card.evidenceIds.length).toBeGreaterThan(0);
    await saved(page); await screenshot(page, 'desktop-source-activity-before-restart.png');
    await f.close();
    ({ page } = await f.launch(false));
    await expect(composer(page)).toHaveValue('桌面主会话私有草稿');
    expect((await readData(page)).cards[card.id]).toEqual(card);
    await page.getByRole('button', { name: /^查看此处记录 · / }).first().click();
    const activities = page.getByLabel('此处操作记录', { exact: true });
    await expect(activities).toContainText('翻译'); await expect(activities).toContainText('摘要卡片');
    await activities.getByRole('button', { name: /摘要卡片/ }).first().click();
    await expect(inline(page, '摘要卡片')).toContainText('受控摘要');
    await screenshot(page, 'desktop-source-activity-after-restart.png');
  } finally { await f.dispose(); }
});

test('打包桌面：手动命名不被首问覆盖，取消改名与正常退出后保留会话和草稿', async () => {
  const f = await fixture();
  try {
    let { page, controlled } = await f.launch();
    const before = await readData(page), id = before.sessions['research-a'].activeConversationId!;
    const draft = '桌面改名后仍保留的未发送草稿';
    await composer(page).fill(draft);
    const more = () => chat(page).getByRole('button', { name: '对话更多操作' });
    await more().click();
    await chat(page).getByRole('button', { name: `重命名会话：${before.conversations[id].title}`, exact: true }).click();
    const rename = () => page.getByRole('dialog', { name: '重命名会话', exact: true });
    await rename().getByLabel('会话名称', { exact: true }).fill('新会话');
    await rename().getByLabel('会话名称', { exact: true }).press('Enter');
    await expect(rename()).toHaveCount(0);
    await expect(chat(page).getByRole('button', { name: '选择会话', exact: true })).toContainText('新会话');
    await expect(composer(page)).toHaveValue(draft);
    await saved(page);
    const renamed = await readData(page);
    expect(renamed.sessions['research-a'].activeConversationId).toBe(id);
    expect(renamed.conversations[id]).toEqual({ ...before.conversations[id], input: draft, title: '新会话', titleEdited: true });

    await more().click();
    await chat(page).getByRole('button', { name: '重命名会话：新会话', exact: true }).click();
    await rename().getByLabel('会话名称', { exact: true }).fill('不应保存的名称');
    await rename().getByLabel('会话名称', { exact: true }).press('Escape');
    await expect(rename()).toHaveCount(0);
    await expect(more()).toBeFocused();
    await expect(composer(page)).toHaveValue(draft);
    expect((await readData(page)).conversations[id]).toEqual(renamed.conversations[id]);

    await composer(page).fill('首次提问不应覆盖手动设置的新会话名称。');
    await chat(page).getByRole('button', { name: '开始研究', exact: true }).click();
    await expect(chat(page)).toContainText('受控研究回答 1');
    await expect(composer(page)).toHaveValue('');
    expect(controlled.researchCalls).toHaveLength(1);
    await composer(page).fill(draft);
    await saved(page);
    const answered = await readData(page);
    expect(answered.sessions['research-a'].activeConversationId).toBe(id);
    expect(answered.conversations[id]).toMatchObject({ title: '新会话', titleEdited: true, input: draft });
    expect(answered.conversations[id].requestIds).toHaveLength(1);
    await expect(main(page).locator('.pdf-reader')).toBeVisible();
    await mkdir(evidence, { recursive: true });
    await page.screenshot({ path: `${evidence}/desktop-rename-before-restart.png` });

    await f.close();
    ({ page } = await f.launch(false));
    await expect(chat(page).getByRole('button', { name: '选择会话', exact: true })).toContainText('新会话');
    await expect(chat(page)).toContainText('受控研究回答 1');
    await expect(composer(page)).toHaveValue(draft);
    await expect(main(page).locator('.pdf-reader')).toBeVisible();
    const restored = await readData(page);
    expect(restored.sessions['research-a'].activeConversationId).toBe(id);
    expect(restored.conversations[id]).toEqual(answered.conversations[id]);
    expect(restored.requests[answered.conversations[id].requestIds[0]]).toEqual(answered.requests[answered.conversations[id].requestIds[0]]);
    await page.screenshot({ path: `${evidence}/desktop-rename-after-restart.png` });
  } finally { await f.dispose(); }
});

test('打包桌面：成果列表主体、名称与关联讨论草稿在正常退出重启后保留', async () => {
  const f = await fixture(), seed = controlledSeed();
  const title = '本机试用：跨页证据与论证', discussion = '桌面白板试用讨论', draft = '重启后保留的白板讨论草稿';
  Object.assign(seed.conversations[primaryId], { anchor: { kind: 'board', id: 'board-a' }, title: discussion, titleEdited: true, input: draft });
  try {
    let { page, controlled } = await f.launch(true, seed);
    const before = await readData(page);
    await page.locator('.sidebar').getByRole('button', { name: '研究成果', exact: true }).click();
    const open = main(page).locator('.resource-list-row').getByRole('button', { name: seed.boards['board-a'].title, exact: true });
    await expect(open).toBeVisible();
    const box = (await open.boundingBox())!;
    await open.click({ position: { x: box.width - 5, y: box.height - 5 } });
    await main(page).getByRole('button', { name: `重命名成果：${seed.boards['board-a'].title}`, exact: true }).click();
    const rename = page.getByRole('dialog', { name: '重命名成果', exact: true });
    await rename.getByLabel('成果名称', { exact: true }).fill(title);
    await rename.getByLabel('成果名称', { exact: true }).press('Enter');
    await expect(rename).toHaveCount(0); await saved(page);
    await expect(main(page).getByRole('tab', { name: title, exact: true })).toBeVisible();
    await expect(page.locator('.sidebar').getByRole('button', { name: title, exact: true })).toBeVisible();
    const renamed = await readData(page);
    expect(renamed.boards['board-a']).toEqual({ ...before.boards['board-a'], title });
    expect(renamed.boards['board-b']).toEqual(before.boards['board-b']);
    expect(renamed.placements).toEqual(before.placements); expect(renamed.edges).toEqual(before.edges);
    expect(renamed.conversations).toEqual(before.conversations);
    expect(renamed.sessions['research-b']).toEqual(before.sessions['research-b']);
    expect(controlled.researchCalls).toHaveLength(0); expect(controlled.localCalls).toHaveLength(0);
    await mkdir(evidence, { recursive: true });
    await page.screenshot({ path: `${evidence}/desktop-board-before-restart.png` });

    // The shared launch helper expects the PDF to remain the active main resource.
    await main(page).getByRole('tab', { name: paperTitle, exact: true }).click(); await saved(page);
    await f.close();
    ({ page, controlled } = await f.launch(false));
    const restored = await readData(page);
    expect(restored.boards['board-a']).toEqual(renamed.boards['board-a']);
    expect(restored.conversations[primaryId].anchor).toEqual({ kind: 'board', id: 'board-a' });
    expect(restored.conversations[primaryId]).toEqual(renamed.conversations[primaryId]);
    await expect(composer(page)).toHaveValue(draft);
    await main(page).getByRole('tab', { name: title, exact: true }).click();
    await expect(main(page).getByRole('button', { name: `重命名成果：${title}`, exact: true })).toBeVisible();
    await saved(page); await page.screenshot({ path: `${evidence}/desktop-board-after-restart.png` });
    expect(controlled.researchCalls).toHaveLength(0); expect(controlled.localCalls).toHaveLength(0);
  } finally { await f.dispose(); }
});
