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

/** Interleave the two existing orders so a short project preview can show both kinds. */
export function researchOutputs(data: WorkspaceData, researchId: string) {
  const drafts = researchResourceIds(data, researchId, 'draft');
  const boards = researchResourceIds(data, researchId, 'board');
  const refs: { kind: 'draft' | 'board'; id: string }[] = [];
  for (let index = 0; index < Math.max(drafts.length, boards.length); index++) {
    if (drafts[index]) refs.push({ kind: 'draft', id: drafts[index] });
    if (boards[index]) refs.push({ kind: 'board', id: boards[index] });
  }
  return refs;
}
