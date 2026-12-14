import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createSeed } from '../../src/data/seed';
import { migrateWorkspace } from '../../src/data/migrations';
import { MinimalSidebar } from '../../src/shell/MinimalSidebar';
import { ResourceListView } from '../../src/features/research/ResourceListView';
import { ResearchView } from '../../src/features/research/ResearchView';
import { ResearchPrompts } from '../../src/features/workbench/ResearchPrompts';
import { ResearchSources } from '../../src/features/workbench/ResearchSources';
import { CardConnections } from '../../src/features/cards/CardConnections';
import { cardUses } from '../../src/domain/knowledge-search';

const researchId = 'research-a';
let data: ReturnType<typeof createSeed>;
vi.mock('../../src/services/pdf', () => ({ loadPdfDocument: vi.fn() }));
vi.mock('../../src/services/workspace', async importOriginal => {
  const original = await importOriginal<typeof import('../../src/services/workspace')>();
  return {
    ...original,
    useWorkspace: () => ({ data, loaded: true, research: data.researches[researchId], session: data.sessions[researchId], actions: original.workspace }),
    usePaneViewState: (_: string, initial: unknown) => [initial, vi.fn()],
  };
});

beforeEach(() => { data = migrateWorkspace(createSeed()); });

describe('研究工作台内容', () => {
  it('每个项目只显示三组入口，长列表中仍可见当前内容', () => {
    data.boards.extra = { ...data.boards['board-a'], id: 'extra', title: '新建的第四份成果' };
    data.conversations['conversation-research-b'].title = '另一个项目的对话';
    const noop = vi.fn();
    const nav = renderToStaticMarkup(createElement(MinimalSidebar, {
      research: data.researches[researchId], active: { kind: 'board', id: 'extra' }, saveStatus: 'saved',
      narrow: false, chatFocus: false, onCollapse: noop, onSwitchResearch: noop, onNewResearch: noop,
      onOpenSearch: noop, onOpenSettings: noop, onNavigateView: noop, onOpenResource: noop,
      onSelectConversation: noop, onStartResourceDrag: noop, onOpenLibrary: noop,
    }));
    expect(nav.match(/data-section="[^"]+"/g)).toEqual([
      'data-section="conversations"', 'data-section="sources"', 'data-section="outputs"',
    ]);
    expect(nav).toContain('新建的第四份成果');
    expect(nav).toContain('查看全部成果');
    expect(nav).toContain('打开会话：阅读对话');
    expect(nav).not.toContain('另一个项目的对话');
    expect(nav).not.toMatch(/研究总览|卡片与摘录/);
  });
  it('成果列表只有一个新建入口，不再按格式分类', () => {
    data.boards['board-b'].title = '其他项目白板';
    const render = () => renderToStaticMarkup(createElement(ResourceListView, { researchId }));
    const all = render();
    expect(all).toContain('新建成果');
    expect(all).not.toMatch(/新建白板|新建文稿|成果类型|搜索研究成果/);
    expect(all).toContain('检索增强的适用条件');
    expect(all).toContain('证据与论证');
    expect(all).not.toContain('其他项目白板');
    data.boards = {};
    data.drafts = {};
    expect(render()).toContain('新建一份成果');
  });

  it('主页展示问题、资料关系与文稿核查，无资料时引导导入', () => {
    const home = renderToStaticMarkup(createElement(ResearchView, { researchId }));
    expect(home).toContain(data.researches[researchId].question);
    expect(home).toContain('查看摘录与卡片：Adaptive');
    expect(home).toContain('找依据');
    const empty = renderToStaticMarkup(createElement(ResearchView, { researchId: 'research-b' }));
    expect(empty).toContain('添加第一篇论文');
    expect(empty).not.toContain('Adaptive');
  });
  it('助手按打开的资源给出问题，并明确显示当前选择', () => {
    const conversation = data.conversations['conversation-research-a'];
    const session = data.sessions[researchId];
    session.active = { kind: 'draft', id: 'draft-a' };
    const prompts = () => renderToStaticMarkup(createElement(ResearchPrompts, { researchId }));
    expect(prompts()).toContain('检查正文的论证');
    session.active = { kind: 'board', id: 'board-a' };
    expect(prompts()).not.toContain('检查正文的论证');
    data.drafts['draft-a'].canvas = { boardId: 'board-a', blocks: [], view: 'board', origin: 'draft' };
    expect(prompts()).toContain('检查正文的论证');
    session.active = { kind: 'document', id: 'paper-a' };
    conversation.sourceDocumentIds = ['paper-a'];
    expect(prompts()).toContain('只读这篇论文');
    expect(prompts()).not.toContain('对比论文的结论');
    const sources = () => renderToStaticMarkup(createElement(ResearchSources, { conversation }));
    expect(sources()).toContain('已选 1 份资料');
    conversation.sourceDocumentIds = [];
    expect(sources()).toContain('不附资料');
    conversation.sourceDocumentIds = ['missing'];
    expect(sources()).toContain('资料已缺失');
  });
  it('卡片可回查原文页和本研究中的两张白板', () => {
    const card = data.cards['card-a'];
    const view = renderToStaticMarkup(createElement(CardConnections, { card, uses: cardUses(data, researchId).get(card.id) }));
    expect(view).toContain('第 3 页');
    expect(view).toContain(data.boards['board-a'].title);
    expect(view).toContain(data.boards['board-a2'].title);
  });
});
