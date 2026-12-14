import { test, expect, type Page } from '@playwright/test';
import { openResearchPage, openResearchNavigation } from './knowledge-helpers';

test.use({ storageState: { cookies: [], origins: [] } });
const panel = (page: Page) => page.getByRole('complementary', { name: '伴读面板' });
const main = (page: Page) => page.getByRole('main', { name: '主工作区' });
const saved = (page: Page) => expect(page.getByTestId('save-status')).toHaveAttribute('data-status', 'saved');

test.beforeEach(async ({ page }) => {
  // Keep the seeded workspace and model checks independent of local credentials.
  await page.route('**/api/**', route =>
    route.request().url().endsWith('/research/capabilities')
      ? route.fulfill({ json: { connections: [{ id: 'model', research: true, detail: '受控连接' }] } })
      : route.fulfill({ status: 503, json: { error: '测试期间未连接外部服务' } }));
  await page.goto('/');
  await expect(main(page).getByLabel('核心研究问题')).toBeVisible();
});

async function switchResearch(page: Page, id: string) {
  const sidebar = await openResearchNavigation(page);
  const folder = sidebar.locator(`.codex-dir-node[data-research-id="${id}"]`);
  await folder.locator('.codex-dir-header > .codex-dir-chevron').click();
  await expect(folder.getByRole('button', { name: '新建对话', exact: true })).toBeVisible();
  await expect(sidebar.locator('[data-section="conversations"]')).toHaveCount(1);
}

test('对话与新建入口跟随项目展开，不跨项目显示', async ({ page }) => {
  const sidebar = await openResearchNavigation(page);
  const first = sidebar.locator('.codex-dir-node[data-research-id="research-a"]');
  const history = first.locator('[data-section="conversations"]');
  await expect(history.getByRole('button', { name: '打开会话：阅读对话' })).toBeVisible();
  await capture(page, 'project-chats');
  await expect(first.locator('.project-group-name')).toHaveText(['对话', '资料', '研究成果']);
  await first.getByRole('button', { name: '收起项目：检索增强，何时有效？' }).click();
  await expect(sidebar.getByRole('button', { name: '新建对话', exact: true })).toHaveCount(0);
  await switchResearch(page, 'research-b');
  await expect(history).toHaveCount(0);
  await switchResearch(page, 'research-a');
  await expect(history.getByRole('button', { name: '打开会话：阅读对话' })).toBeVisible();
});

test('对话管理集中到一个菜单，归档恢复后仍能在侧栏继续原草稿', async ({ page }) => {
  await openResearchPage(page, '打开会话：阅读对话');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await expect(page.locator('.companion-ai-subbar')).toHaveCount(1);
  await expect(button('删除会话：阅读对话')).toHaveCount(0);
  await page.getByLabel('研究目标').fill('保留这一问');
  await button('对话更多操作').click();
  await expect(button('归档')).toBeVisible();
  await page.screenshot({ path: 'test-results/knowledge/chat-actions.png', animations: 'disabled' });
  await page.keyboard.press('Escape');
  await expect(button('归档')).toHaveCount(0);
  await button('对话更多操作').click();
  await button('归档').click();
  await expect(button('打开会话：阅读对话')).toHaveCount(0);
  await button('选择会话').click();
  await button('已归档').click();
  await button('恢复会话：阅读对话').click();
  await saved(page);
  await page.reload();
  await expect(page.getByLabel('研究目标')).toHaveValue('保留这一问');
  await button('切回右侧伴读').click();
  await expect(panel(page).getByLabel('研究目标')).toHaveValue('保留这一问');
  await capture(page, 'chat-side');
  await saved(page);
  await page.reload();
  await expect(panel(page).getByLabel('研究目标')).toHaveValue('保留这一问');
});

test('仅选段时提供单独追问，另开对话保留截至所选回答的历史', async ({ page }) => {
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  let calls = 0;
  await page.route('**/api/ai/research/run', route => {
    calls++;
    const events = [{ type: 'delta', text: '先检查检索召回率。' }, { type: 'done', model: 'test', readPages: [] }];
    return route.fulfill({ contentType: 'application/x-ndjson', body: events.map(event => JSON.stringify(event)).join('\n') + '\n' });
  });
  await openResearchPage(page, '新建对话');
  await button('选择对话资料').click();
  await button('清空').click();
  await button('确认范围').click();
  const input = page.getByLabel('研究目标');
  await input.fill('先看哪个指标？');
  await input.press('Enter');
  const answer = page.locator('.research-agent-assistant-message .ai-markdown p').first();
  await expect(answer).toHaveText('先检查检索召回率。');
  await expect(button('从这里另开对话')).toBeAttached();
  await input.fill('原问题草稿');
  await expect(button('单独追问')).toHaveCount(0);
  await answer.evaluate(node => window.getSelection()?.selectAllChildren(node));
  await button('单独追问').click();
  await expect(page.getByLabel('原回答')).toBeVisible();
  await expect(page.locator('.chat-selected-quote')).toHaveText('先检查检索召回率。');
  await expect(input).toHaveValue('');
  await expect(button('选择对话资料')).toContainText('不附资料');
  await page.screenshot({ path: 'test-results/knowledge/chat-aside.png', animations: 'disabled' });
  await button('返回原对话').click();
  await expect(input).toHaveValue('原问题草稿');
  await answer.hover();
  await button('从这里另开对话').click();
  await expect(page.getByText('已带入 1 轮对话')).toBeVisible();
  await expect(input).toHaveValue('');
  expect(calls).toBe(1);
});

test('一键新建，画布编辑、连线和移动后仍是同一份正文', async ({ page }) => {
  const center = main(page);
  await openResearchPage(page, '收起研究成果列表');
  await openResearchPage(page, '新建研究成果');
  const body = center.getByLabel('结论正文');
  await expect(body).toBeFocused();
  await expect(page.getByRole('button', { name: /新建白板|新建文稿/ })).toHaveCount(0);
  await center.getByLabel('结论标题').fill('实验结论');
  await body.fill('假设\n\n初步判断');
  await capture(page, 'output-writing');
  await center.getByRole('button', { name: '切换到画布' }).click();
  await center.getByLabel('正文第 2 段').fill('修订判断');
  await center.getByRole('button', { name: '关联段落 1' }).click();
  await center.getByRole('button', { name: '关联段落 2' }).click();
  await expect(center.locator('.paragraph-links path')).toHaveCount(1);
  const drag = center.getByRole('button', { name: '移动第 1 段' });
  const pos = (await drag.boundingBox())!;
  await page.mouse.move(pos.x + 10, pos.y + 10);
  await page.mouse.down();
  await page.mouse.move(pos.x + 25, pos.y + 60, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await drag.boundingBox())!.y).toBeGreaterThan(pos.y + 25);
  await center.getByRole('button', { name: '添加正文段落' }).click();
  await expect(center.getByLabel('正文第 3 段')).toBeFocused();
  await center.getByLabel('正文第 3 段').fill('待补实验');
  await saved(page);
  await page.reload();
  await expect(center.getByLabel('正文第 3 段')).toHaveValue('待补实验');
  await expect(center.locator('.paragraph-links path')).toHaveCount(1);
  expect((await drag.boundingBox())!.y).toBeGreaterThan(pos.y + 25);
  await capture(page, 'output-canvas');
  await center.getByRole('button', { name: '切换到正文' }).click();
  await expect(body).toHaveValue('假设\n\n修订判断\n\n待补实验');
  await expect(page.getByRole('tab', { name: '实验结论', exact: true })).toHaveCount(1);
  await openResearchPage(page, '研究成果');
  await expect(center.locator('.resource-list-row')).toHaveCount(4);
  await expect(center.getByRole('group', { name: '成果类型' })).toHaveCount(0);
  await capture(page, 'outputs');
  await switchResearch(page, 'research-b');
  await expect(page.getByRole('tab', { name: '实验结论' })).toHaveCount(0);
  await switchResearch(page, 'research-a');
  await center.getByRole('button', { name: '实验结论', exact: true }).click();
  await expect(body).toHaveValue('假设\n\n修订判断\n\n待补实验');
});

test('旧画布切换正文仅带入一次，原文可回查，其他成果不受影响', async ({ page }) => {
  const center = main(page);
  await openResearchPage(page, '证据与论证');
  await center.getByRole('button', { name: '切换到正文' }).click();
  const body = center.getByLabel('结论正文');
  const original = await body.inputValue();
  expect(original).toContain('[1]');
  await expect(center.getByRole('button', { name: '查看原文', exact: true })).toHaveCount(3);
  await center.getByRole('button', { name: '查看原文', exact: true }).first().click();
  await expect(panel(page).getByLabel('PDF 页码')).toHaveValue('3');
  await capture(page, 'output-citation');
  await center.getByRole('button', { name: '切换到画布' }).click();
  await expect(center.getByRole('button', { name: '查看卡片原文：相关性是检索收益的前提' })).toBeVisible();
  await center.getByRole('button', { name: '切换到正文' }).click();
  await expect(body).toHaveValue(original);
  await expect(page.getByRole('tab', { name: '证据与论证', exact: true })).toHaveCount(1);
  await openResearchPage(page, '检索增强的适用条件');
  await expect(body).toHaveValue(/^检索增强的收益依赖证据相关性/);
  await openResearchPage(page, '研究成果');
  await expect(center.locator('.resource-list-row')).toHaveCount(3);
});

async function capture(page: Page, view: string) {
  const width = page.viewportSize()!.width;
  const center = await page.locator('.main-column').boundingBox();
  const right = await panel(page).boundingBox();
  expect(center!.x + center!.width).toBeLessThanOrEqual(right!.x + 1);
  expect(right!.x + right!.width).toBeLessThanOrEqual(width + 1);
  await page.screenshot({ path: `test-results/knowledge/${view}-${width}.png`, animations: 'disabled' });
}

for (const [width, height] of [[1440, 900], [1280, 800], [1024, 800]]) {
  test(`主页、PDF 与卡片、白板与原文、文稿与 AI 并排显示 ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await capture(page, 'overview');
    await main(page).getByRole('button', { name: /^查看摘录与卡片：Adaptive/ }).click();
    const trail = main(page).locator('.trail-links');
    await trail.getByRole('button', { name: /相关性是检索收益的前提/ }).click();
    await expect(panel(page).getByLabel('卡片标题')).toHaveValue('相关性是检索收益的前提');
    await panel(page).getByRole('button', { name: '定位原文', exact: true }).click();
    await expect(main(page).getByLabel('PDF 页码')).toHaveValue('3');
    await expect(main(page).locator('canvas').first()).toBeVisible();
    await capture(page, 'paper-card');
    await openResearchPage(page, '研究成果');
    await main(page).getByRole('button', { name: '证据与论证', exact: true }).click();
    await main(page).getByRole('button', { name: '查看卡片原文：相关性是检索收益的前提' }).click();
    await expect(panel(page).getByLabel('PDF 页码')).toHaveValue('3');
    await expect(panel(page).locator('canvas').first()).toBeVisible();
    await capture(page, 'board-source');
    await openResearchPage(page, '检索增强的适用条件');
    await panel(page).getByRole('tab', { name: 'AI 伴读' }).click();
    await panel(page).getByRole('button', { name: '检查正文的论证' }).click();
    await expect(main(page).getByLabel('结论正文')).toBeVisible();
    await expect(panel(page).getByLabel('研究目标')).toHaveValue(/论据不足/);
    await expect(panel(page).getByRole('button', { name: '开始研究' })).toBeInViewport({ ratio: 1 });
    await capture(page, 'draft-ai');
    if (width === 1024) {
      const trigger = page.getByRole('button', { name: '展开左栏' });
      await trigger.click();
      await expect(page.getByRole('dialog', { name: '左侧导航' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(trigger).toBeFocused();
    }
  });
}

test('搜索摘录回原文，按会话选择资料且不覆盖另一份草稿', async ({ page }) => {
  await main(page).getByRole('button', { name: '用 AI 拆解问题' }).click();
  const composer = panel(page).getByLabel('研究目标');
  await expect(composer).toHaveValue(/三个可以验证/);
  await composer.fill('保留这份输入');
  await page.keyboard.press('Control+k');
  const search = page.getByRole('dialog', { name: '全局搜索' });
  await search.getByLabel('搜索全部资料').fill('evidence corpus');
  await expect(search.getByText(/PDF 第 3 页/)).toBeVisible();
  await page.screenshot({ path: 'test-results/knowledge/search.png', animations: 'disabled' });
  await search.getByLabel('搜索全部资料').press('Enter');
  await expect(main(page).getByLabel('PDF 页码')).toHaveValue('3');
  await panel(page).getByRole('button', { name: '只读这篇论文' }).click();
  await expect(composer).toHaveValue(/这篇论文解决的问题/);
  const sourceButton = panel(page).getByRole('button', { name: '选择对话资料' });
  await expect(sourceButton).toContainText('已选 1 份资料');
  await sourceButton.click();
  const picker = page.getByRole('dialog', { name: '选择对话资料' });
  await picker.getByRole('checkbox', { name: /Retrieval Baselines/ }).check();
  await page.screenshot({ path: 'test-results/knowledge/sources.png', animations: 'disabled' });
  await picker.getByRole('button', { name: '确认范围' }).click();
  await expect(sourceButton).toContainText('已选 2 份资料');
  await saved(page);
  await page.reload();
  await expect(sourceButton).toContainText('已选 2 份资料');
  await switchResearch(page, 'research-b');
  await expect(main(page).getByLabel('核心研究问题')).toHaveValue(/长文本/);
  await expect(composer).toHaveCount(0);
  await switchResearch(page, 'research-a');
  await expect(sourceButton).toContainText('已选 2 份资料');
  await page.locator('.sidebar').getByRole('button', { name: '打开会话：阅读对话' }).click();
  await expect(composer).toHaveValue('保留这份输入');
});

test('多选原文后单独对比，保留原对话', async ({ page }) => {
  await panel(page).getByRole('tab', { name: '摘录', exact: true }).click();
  await panel(page).getByRole('button', { name: '全部摘录', exact: true }).click();
  const excerpts = main(page).getByRole('checkbox', { name: /^选择摘录/ });
  await excerpts.first().check();
  await excerpts.nth(1).check();
  await main(page).getByRole('button', { name: '对比摘录' }).click();
  await expect(panel(page).getByLabel('向 AI 提问')).toHaveValue(/对比这些摘录/);
  await expect(panel(page).getByText('本轮材料 · 2')).toBeVisible();
  await capture(page, 'excerpts');
  await saved(page);
  await page.reload();
  await expect(panel(page).getByLabel('向 AI 提问')).toHaveValue(/对比这些摘录/);
  await panel(page).getByText('本轮材料 · 2').click();
  await panel(page).getByRole('button', { name: '移除本轮材料 2' }).click();
  await panel(page).getByRole('button', { name: '移除本轮材料 1' }).click();
  await expect(panel(page).getByRole('button', { name: '选择对话资料' })).toContainText('不附资料');
  await expect(panel(page).getByLabel('研究目标')).toHaveValue(/对比这些摘录/);
});

test('从卡片查找去向并返回，筛选未使用的观点', async ({ page }) => {
  await panel(page).getByRole('button', { name: '全部卡片', exact: true }).click();
  const grid = main(page).locator('.research-card-grid');
  const firstCard = grid.locator('article').filter({ hasText: '相关性是检索收益的前提' });
  await expect(firstCard.getByRole('button', { name: '条件与限制', exact: true })).toBeVisible();
  await capture(page, 'cards');
  await firstCard.getByRole('button', { name: '证据与论证', exact: true }).click();
  await expect(main(page).getByRole('button', { name: '查看卡片原文：相关性是检索收益的前提' })).toBeVisible();
  await page.getByRole('button', { name: '返回上一页', exact: true }).click();
  await main(page).getByLabel('卡片筛选').selectOption('unused');
  await expect(firstCard).toHaveCount(0);
  await expect(grid.getByText('检索的边界仍需补充实验')).toHaveCount(0);
});
