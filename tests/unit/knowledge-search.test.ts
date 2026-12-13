import { describe, expect, it } from 'vitest';
import { researchOutputs } from '../../src/domain/research-order';
import { createSeed } from '../../src/data/seed';
import { cardUses, searchKnowledge } from '../../src/domain/knowledge-search';
import { migrateWorkspace } from '../../src/data/migrations';

describe('研究资料与出处', () => {
  it('成果只包含本项目的文稿和白板，沿用已有排序，忽略重复和缺失记录', () => {
    const data = createSeed();
    const research = data.researches['research-a'];
    research.boardOrder = ['missing', 'board-a2', 'board-b', 'board-a2'];
    research.draftOrder = ['draft-b', 'draft-a'];
    const before = structuredClone(research);
    expect(researchOutputs(data, research.id)).toEqual([
      { kind: 'draft', id: 'draft-a' },
      { kind: 'board', id: 'board-a2' },
      { kind: 'board', id: 'board-a' },
    ]);
    expect(research).toEqual(before);
    expect(researchOutputs(data, 'missing')).toEqual([]);
  });

  it('正文和元数据可搜索，同一条资料只返回一次', () => {
    const data = createSeed();
    expect(searchKnowledge(data, '语料相关性', 'research-a', true)).toMatchObject([{ ref: { kind: 'card', id: 'card-a' } }]);
    expect(searchKnowledge(data, '来源可追踪性', 'research-a', true)[0].ref).toEqual({ kind: 'draft', id: 'draft-a' });
    expect(searchKnowledge(data, '1706.03762', 'research-a', true)[0].ref.id).toBe('paper-stub');
    expect(searchKnowledge(data, 'Adaptive Retrieval')).toHaveLength(1);
  });
  it('随手记能定位到原页，临时选区和已忽略的摘录不参与搜索', () => {
    const data = createSeed();
    const item = data.evidence['evidence-a'];
    item.note = '高相关证据';
    expect(searchKnowledge(data, '高相关证据', 'research-a', true)).toMatchObject([
      { evidenceId: item.id, pageIndex: 2, ref: { id: item.documentId }, scope: { researchId: 'research-a' } },
    ]);
    item.contextOnly = true;
    expect(searchKnowledge(data, '高相关证据')).toEqual([]);
    item.contextOnly = false;
    item.dismissed = true;
    expect(searchKnowledge(data, '高相关证据')).toEqual([]);
  });
  it('同一篇 PDF 可跨研究使用，摘录按所属研究筛选，显式切换全局才命中另一研究', () => {
    const data = createSeed();
    data.researches['research-b'].documentIds.push('paper-a');
    data.evidence['evidence-a'].researchId = 'research-a';
    expect(searchKnowledge(data, 'CORPUS IS RELEVANT', 'research-b', true)).toEqual([]);
    expect(searchKnowledge(data, 'CORPUS IS RELEVANT', 'research-b')).toMatchObject([{ scope: { researchId: 'research-a' } }]);
    expect(searchKnowledge(data, '检索增强', 'research-b', true)).toEqual([]);
  });
  it('只列出真实摆放与插入记录，同一白板的多次摆放合并，移出后另一张白板仍在', () => {
    const data = createSeed();
    data.placements.second = { ...data.placements['placement-a'], id: 'second' };
    data.placements.other = { ...data.placements.second, id: 'other', boardId: 'board-b' };
    const uses = () => cardUses(data, 'research-a').get('card-a')?.map(ref => ref.id);
    expect(uses()).toEqual(['board-a', 'board-a2']);
    delete data.placements['placement-a2'];
    expect(uses()).toEqual(['board-a']);
    expect(cardUses(data, 'research-a').get('card-unverified')).toEqual([{ kind: 'draft', id: 'draft-a' }]);
  });
  it('刷新保留空选择，拒绝损坏的资料范围', () => {
    const data = createSeed();
    const item = data.conversations['conversation-research-a'];
    item.sourceDocumentIds = [];
    expect(migrateWorkspace(data).conversations[item.id].sourceDocumentIds).toEqual([]);
    item.sourceDocumentIds = ['paper-a', 'paper-a'];
    expect(() => migrateWorkspace(data)).toThrow(/资料范围/);
  });
});
