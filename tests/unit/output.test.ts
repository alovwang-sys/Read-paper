import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSeed } from '../../src/data/seed';
import { migrateWorkspace } from '../../src/data/migrations';
import { loadWorkspace } from '../../src/data/storage';
import { cardUses, searchKnowledge } from '../../src/domain/knowledge-search';
import { draftForBoard, editBlock, outputMate, paragraphRanges, validateOutputs } from '../../src/domain/output';
import { researchOutputs } from '../../src/domain/research-order';
import { exportMarkdown } from '../../src/features/export/exportMarkdown';
import { appendParagraph, ensureOutputMate } from '../../src/services/output';
import { resourceTitle, workspace } from '../../src/services/workspace';

vi.mock('../../src/data/storage', () => ({
  saveMigrationBackup: vi.fn(), loadWorkspace: vi.fn(), saveWorkspace: vi.fn(), getAsset: vi.fn(),
}));
beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() });
  vi.mocked(loadWorkspace).mockResolvedValue(createSeed());
  await workspace.load();
});
afterEach(async () => { await vi.runOnlyPendingTimersAsync(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const state = () => workspace.getState().data;
const research = 'research-a';
const draftRef = { kind: 'draft' as const, id: 'draft-a' };
const draft = () => state().drafts[draftRef.id];
const blocks = () => draft().canvas!.blocks;
const write = (body: string) => workspace.updateData(data => { data.drafts[draftRef.id].body = body; });
const edit = (id: string, text: string) => workspace.updateData(data =>
  editBlock(data.drafts[draftRef.id], id, text), { editedOnCanvas: draftRef.id });

describe('同一份成果的正文与画布', () => {
  it('按标题与空行分段，保留代码、缩进、换行和原始引用', () => {
    const body = '第一段 [1]\r\n  续行\r\n## 小节\r\n正文\r\n \r\n~~~md\n\n## 示例 [2]\n~~~\n\n最后一段\n';
    expect(paragraphRanges(body).map(b => body.slice(b.start, b.end))).toEqual([
      '第一段 [1]\r\n  续行', '## 小节\r\n正文', '~~~md\n\n## 示例 [2]\n~~~', '最后一段',
    ]);
    write(body);
    ensureOutputMate(draftRef);
    edit(blocks()[1].id, '新正文 [2]');
    expect(draft().body).toBe(body.replace('## 小节\r\n正文', '新正文 [2]'));
    expect(draft().body.slice(blocks()[2].start, blocks()[2].end)).toContain('## 示例');
    validateOutputs(state());
  });

  it('只在输入第一个字时追加分隔符，空段落不会反复新建', () => {
    const board = ensureOutputMate(draftRef), body = draft().body;
    const id = appendParagraph(board.id);
    expect(appendParagraph(board.id)).toBe(id);
    expect(draft().body).toBe(body);
    edit(id, '追加观点');
    edit(id, '');
    edit(id, '待核查');
    expect(draft().body).toBe(body + '\n\n待核查');
    validateOutputs(state());
    write('');
    edit(appendParagraph(board.id), '从画布开始');
    expect(draft().body).toBe('从画布开始');
  });

  it('改写正文时保留未变段落的位置和连线，删除对应段落后清理连线', () => {
    write('相同\n\n相同\n\n结尾');
    ensureOutputMate(draftRef);
    const [first, second, last] = blocks();
    workspace.updateData(data => {
      const items = data.drafts[draftRef.id].canvas!.blocks;
      items[0].links = [last.id];
      items[2].x = 600;
    });
    write('开头\n\n相同\n\n相同\n\n结尾');
    expect(blocks().slice(1).map(item => item.id)).toEqual([first.id, second.id, last.id]);
    expect(blocks()[3].x).toBe(600);
    expect(blocks()[1].links).toEqual([last.id]);
    write('开头\n\n相同\n\n相同');
    expect(blocks()[1].links).toEqual([]);
    validateOutputs(state());
  });

  it('删去开头、在末尾追加内容时不把原连线转给新段落', () => {
    write('旧判断\n\n依据');
    ensureOutputMate(draftRef);
    const [first, second] = blocks();
    workspace.updateData(data => { data.drafts[draftRef.id].canvas!.blocks[1].links = [first.id]; });
    write('依据\n\n新问题');
    expect(blocks()[0]).toMatchObject({ id: second.id, links: [] });
    expect(blocks()[1].id).not.toBe(first.id);
  });

  it('旧画布首次生成正文去重、可导出和回查，编辑不会修改原卡片或同名成果', () => {
    const board = { kind: 'board' as const, id: 'board-a' };
    workspace.updateData(data => {
      data.placements.duplicate = { ...data.placements['placement-a'], id: 'duplicate' };
      data.drafts['draft-a'].title = data.boards[board.id].title;
    });
    const original = structuredClone(state());
    const ref = ensureOutputMate(board);
    const result = state().drafts[ref.id];
    expect(ref.id).not.toBe(draftRef.id);
    expect(result.cardRefs?.filter(item => item.cardId === 'card-a')).toHaveLength(1);
    expect(result.evidenceIds).toContain('evidence-a');
    expect(exportMarkdown(state(), ref.id)).toContain(state().evidence['evidence-a'].quote);
    expect(outputMate(state(), ref)).toEqual(board);
    workspace.updateData(data => editBlock(data.drafts[ref.id], result.canvas!.blocks[0].id, '修改我的判断'), { editedOnCanvas: ref.id });
    expect(ensureOutputMate(board)).toEqual(ref);
    expect(draftForBoard(state(), board.id)?.body).toContain('修改我的判断');
    expect(state().cards).toEqual(original.cards);
    expect(state().placements).toEqual(original.placements);
    expect(draft()).toEqual(original.drafts[draftRef.id]);
    expect(cardUses(state(), research).get('card-a')).toHaveLength(2);
    expect(researchOutputs(state(), research)).toHaveLength(3);
    expect(searchKnowledge(state(), result.title, research, true)).toHaveLength(2);
  });

  it('改名和项目切换后，搜索、目录和两种视图都能找到原成果', () => {
    const board = ensureOutputMate(draftRef);
    workspace.updateData(data => { data.drafts[draftRef.id].title = ''; });
    write('## 实验笔记\n\n未完成');
    expect(resourceTitle(state(), board)).toBe('实验笔记');
    expect(exportMarkdown(state(), draftRef.id)).toMatch(/^# 实验笔记\n/);
    expect(searchKnowledge(state(), '实验笔记', research, true).map(item => item.title)).toEqual(['实验笔记']);
    workspace.renameBoard(board.id, '我的笔记');
    expect(draft().title).toBe('我的笔记');
    expect(researchOutputs(state(), research)[0]).toEqual(board);
    workspace.switchResearch('research-b');
    expect(searchKnowledge(state(), '我的笔记', 'research-b', true)).toHaveLength(0);
    expect(() => workspace.openResource(board, { scope: state().scope, target: 'main' })).toThrow(/不属于当前研究/);
    workspace.switchResearch(research);
    expect(ensureOutputMate(board)).toEqual(draftRef);
    expect(draft().body).toContain('未完成');
  });

  it('拒绝跨项目、双重关联、非法段落和悬空连线，保留原数据', () => {
    ensureOutputMate(draftRef);
    for (const changes of [{ boardId: 'board-b' }, { boardId: 'missing' },
      { blocks: [{ ...blocks()[0], start: 2 }] }, { blocks: [{ ...blocks()[0], links: ['gone'] }] }]) {
      const data = structuredClone(state());
      Object.assign(data.drafts[draftRef.id].canvas!, changes);
      expect(() => migrateWorkspace(data)).toThrow(/画布/);
    }
    const data = structuredClone(state());
    data.drafts.second = { ...draft(), id: 'second' };
    expect(() => validateOutputs(data)).toThrow(/画布/);
    expect(migrateWorkspace(state()).drafts[draftRef.id]).toEqual(draft());
  });
});
