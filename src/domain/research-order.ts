import type { WorkspaceData } from './types';

export type ResearchResourceKind = 'board' | 'draft' | 'card';

export function researchResourceIds(data: WorkspaceData, researchId: string, kind: ResearchResourceKind): string[] {
  const research = data.researches[researchId];
  if (!research || !['board', 'draft', 'card'].includes(kind)) return [];
  if (kind === 'card') return research.cardIds.filter(id => !!data.cards[id]);
  const resources = kind === 'board' ? data.boards : data.drafts;
  const ids = Object.values(resources).filter(item => item.researchId === researchId).map(item => item.id);
  const available = new Set(ids);
  const order = kind === 'board' ? research.boardOrder : research.draftOrder;
  return [...new Set([...(order ?? []).filter(id => available.has(id)), ...ids])];
}

/** Keep the original position even when the user changes how the item is displayed. */
export function researchOutputs(data: WorkspaceData, researchId: string) {
  const pairs = new Map(Object.values(data.drafts).filter(d => d.researchId === researchId && d.canvas).map(d => [d.canvas!.boardId, d]));
  const drafts = researchResourceIds(data, researchId, 'draft').filter(id => data.drafts[id].canvas?.origin !== 'board');
  const boards = researchResourceIds(data, researchId, 'board').filter(id => pairs.get(id)?.canvas?.origin !== 'draft');
  const refs: { kind: 'draft' | 'board'; id: string }[] = [];
  for (let index = 0; index < Math.max(drafts.length, boards.length); index++) {
    const draft = data.drafts[drafts[index]], board = boards[index];
    if (draft) refs.push(draft.canvas?.view === 'board' ? { kind: 'board', id: draft.canvas.boardId } : { kind: 'draft', id: draft.id });
    const paired = pairs.get(board);
    if (board) refs.push(paired?.canvas?.view === 'draft' ? { kind: 'draft', id: paired.id } : { kind: 'board', id: board });
  }
  return refs;
}
