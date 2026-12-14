import { draftForBoard, outputKey, outputTitle } from './output';
import type { ResourceRef, WorkspaceData, WorkspaceScope } from './types';
import { hasFullText } from './knowledge';

export type KnowledgeMatch = {
  ref: ResourceRef;
  scope: WorkspaceScope;
  title: string;
  snippet?: string;
  evidenceId?: string;
  pageIndex?: number;
};

export function searchKnowledge(data: WorkspaceData, query: string, currentId?: string, onlyCurrent = false) {
  const current = currentId && data.researches[currentId];
  const documents = new Set(current ? current.documentIds : []);
  const cards = new Set(current ? current.cardIds : []);
  const needle = query.trim().toLocaleLowerCase();
  const results: (KnowledgeMatch & { rank: number })[] = [];
  function add(ref: ResourceRef, title: string, owner: string | undefined, fields: (string | undefined)[], evidenceId?: string) {
    if (onlyCurrent && (!currentId || owner !== currentId)) return;
    const titleMatch = !evidenceId && title.toLocaleLowerCase().includes(needle);
    const field = needle && fields.find(text => text?.toLocaleLowerCase().includes(needle));
    if (needle && !titleMatch && !field) return;
    const index = field ? field.toLocaleLowerCase().indexOf(needle) : 0;
    const start = Math.max(0, index - 24);
    const snippet = field ? (start ? '…' : '') + field.slice(start, index + needle.length + 55) : undefined;
    results.push({
      ref, title, snippet, evidenceId,
      pageIndex: evidenceId ? data.evidence[evidenceId].pageIndex : undefined,
      scope: owner ? { kind: 'research', researchId: owner } : { kind: 'library' },
      rank: (owner === currentId ? 0 : 2) + (titleMatch ? 0 : 1),
    });
  }
  for (const item of Object.values(data.researches)) {
    add({ kind: 'research', id: item.id }, item.title, item.id, [item.question]);
  }
  for (const doc of Object.values(data.documents)) {
    add({ kind: 'document', id: doc.id }, doc.title, documents.has(doc.id) ? currentId : undefined,
      [doc.authors, doc.year, doc.abstract?.text, ...Object.values(doc.identifiers ?? {})]);
  }
  for (const card of Object.values(data.cards)) {
    add({ kind: 'card', id: card.id }, card.title, cards.has(card.id) ? currentId : undefined, [card.body]);
  }
  for (const board of Object.values(data.boards)) if (!draftForBoard(data, board.id)) add({ kind: 'board', id: board.id }, board.title, board.researchId, []);
  for (const draft of Object.values(data.drafts)) add({ kind: 'draft', id: draft.id }, outputTitle(draft), draft.researchId, [draft.body]);
  if (needle) for (const item of Object.values(data.evidence)) {
    const doc = data.documents[item.documentId];
    if (item.contextOnly || item.dismissed || !hasFullText(doc) || !Number.isInteger(item.pageIndex) || item.pageIndex < 0 || item.pageIndex >= doc.pageCount) continue;
    const owner = item.researchId ?? (documents.has(doc.id) ? currentId : undefined);
    if (owner && !data.researches[owner]?.documentIds.includes(doc.id)) continue;
    add({ kind: 'document', id: doc.id }, doc.title, owner, [item.quote, item.note], item.id);
  }
  return results.sort((a, b) => a.rank - b.rank);
}

/** Distinguish where a card was used from other cards citing the same paper. */
export function cardUses(data: WorkspaceData, researchId: string) {
  const uses = new Map<string, ResourceRef[]>();
  function record(cardId: string, ref: ResourceRef) {
    const refs = uses.get(cardId);
    if (!refs) uses.set(cardId, [ref]);
    else if (!refs.some(item => outputKey(data, item) === outputKey(data, ref))) refs.push(ref);
  }
  for (const draft of Object.values(data.drafts)) {
    if (draft.researchId !== researchId) continue;
    for (const item of draft.cardRefs ?? []) record(item.cardId, { kind: 'draft', id: draft.id });
  }
  for (const placement of Object.values(data.placements)) {
    if (placement.resourceRef.kind === 'card' && data.boards[placement.boardId]?.researchId === researchId) {
      record(placement.resourceRef.id, { kind: 'board', id: placement.boardId });
    }
  }
  return uses;
}
