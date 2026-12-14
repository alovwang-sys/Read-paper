import { canvasStart, draftForBoard, makeBlock, outputMate, type OutputRef } from '../domain/output';
import { compareBoardOrder } from '../domain/board-structure';
import type { WorkspaceData } from '../domain/types';
import { insertCardReference } from '../features/export/exportMarkdown';
import { resourceTitle, uid, workspace } from './workspace';

export function canvasMaterials(data: WorkspaceData, boardId: string) {
  const placements = Object.values(data.placements).filter(p => p.boardId === boardId).sort(compareBoardOrder);
  const seen = new Set<string>();
  return placements.flatMap(({ resourceRef: ref }) => {
    const key = ref.kind + ':' + ref.id;
    if (seen.has(key)) return [];
    seen.add(key);
    return [ref];
  });
}

/** Pair only on demand, never by title. Old cards and their placements remain independent sources. */
export function ensureOutputMate(ref: OutputRef): OutputRef {
  const data = workspace.getState().data;
  const linked = outputMate(data, ref);
  if (linked) return linked;
  const origin = ref.kind === 'draft' ? data.drafts[ref.id] : data.boards[ref.id];
  if (!origin) throw new Error('成果不存在，请重新打开。');
  const { researchId } = origin;
  const draftId = ref.kind === 'draft' ? ref.id : uid('draft');
  const boardId = ref.kind === 'board' ? ref.id : uid('board');
  const kind = ref.kind === 'draft' ? 'board' : 'draft';
  let skipped = 0;
  workspace.updateData(next => {
    if (ref.kind === 'draft') {
      next.boards[boardId] = { id: boardId, researchId, title: resourceTitle(next, ref).slice(0, 10000) };
    } else {
      next.drafts[draftId] = { id: draftId, researchId, title: origin.title, body: '', evidenceIds: [] };
      for (const card of canvasMaterials(next, boardId)) {
        if (card.kind !== 'card') continue;
        if (!next.researches[researchId].cardIds.includes(card.id)) { skipped++; continue; }
        try { insertCardReference(next, draftId, card.id); }
        catch { skipped++; }
      }
    }
    next.drafts[draftId].canvas = { boardId, origin: ref.kind, view: kind, blocks: [] };
  });
  if (skipped) workspace.notice(`${skipped} 张卡片需要核对来源，已留在画布中。`);
  return { kind, id: kind === 'draft' ? draftId : boardId };
}

export function appendParagraph(boardId: string) {
  const data = workspace.getState().data;
  const draftId = draftForBoard(data, boardId)?.id ?? ensureOutputMate({ kind: 'board', id: boardId }).id;
  let blockId = '';
  workspace.updateData(next => {
    const draft = next.drafts[draftId], canvas = draft.canvas!;
    canvas.view = 'board';
    const empty = canvas.blocks.find(block => block.start === block.end);
    if (empty) { blockId = empty.id; return; }
    const offset = canvasStart(next, boardId);
    let index = 0;
    let block = makeBlock(index, offset);
    while (canvas.blocks.some(other => Math.abs(other.x - block.x) < 276 && Math.abs(other.y - block.y) < 170))
      block = makeBlock(++index, offset);
    block.start = block.end = draft.body.length;
    blockId = block.id;
    canvas.blocks.push(block);
  }, { editedOnCanvas: draftId });
  return blockId;
}
