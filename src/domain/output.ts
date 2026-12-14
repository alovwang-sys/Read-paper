import type { Draft, OutputBlock, ResourceRef, WorkspaceData, WorkspaceViewRef } from './types';

export type OutputRef = { kind: 'draft' | 'board'; id: string };

export function outputTitle(draft: Draft) {
  return draft.title.trim() || draft.body.trim().split('\n', 1)[0].replace(/^#+\s*/, '').slice(0, 42) || '未命名成果';
}

export function draftForBoard(data: WorkspaceData, boardId: string) {
  return Object.values(data.drafts).find(draft => draft.canvas?.boardId === boardId);
}

export function outputMate(data: WorkspaceData, ref: WorkspaceViewRef): OutputRef | undefined {
  if (ref.kind === 'draft') {
    const canvas = data.drafts[ref.id]?.canvas;
    if (canvas) return { kind: 'board', id: canvas.boardId };
  }
  if (ref.kind === 'board') {
    const draft = draftForBoard(data, ref.id);
    if (draft) return { kind: 'draft', id: draft.id };
  }
}

export function outputKey(data: WorkspaceData, ref: ResourceRef) {
  if (ref.kind === 'board') {
    const draft = draftForBoard(data, ref.id);
    if (draft) return 'draft:' + draft.id;
  }
  return ref.kind + ':' + ref.id;
}

// Ranges point into the original Markdown. Separators, whitespace and citations stay in place.
export function paragraphRanges(body: string) {
  const ranges: { start: number; end: number }[] = [];
  let start = -1, end = 0, fence = '';
  function finish() {
    if (start >= 0) ranges.push({ start, end });
    start = -1;
  }
  for (const match of body.matchAll(/[^\r\n]+/g)) {
    const line = match[0];
    if (!fence && !line.trim()) continue;
    const at = match.index!;
    if (!fence && (/\n[ \t\r]*\n/.test(body.slice(end, at)) || /^ {0,3}#{1,6}\s/.test(line))) finish();
    if (start < 0) start = at;
    end = at + line.length;
    const marker = line.trimStart().match(/^(?:\x60{3,}|~{3,})/)?.[0];
    if (marker && !fence) fence = marker;
    else if (marker && marker.startsWith(fence) && line.trim() === marker) fence = '';
  }
  finish();
  return ranges;
}

export const blockWidth = 268;
export const blockHeight = 158;

export function makeBlock(index: number, offset: number): OutputBlock {
  return { id: crypto.randomUUID(), start: 0, end: 0, x: 28 + (index % 2) * (blockWidth + 28), y: offset + Math.floor(index / 2) * (blockHeight + 32) };
}

export function canvasStart(data: WorkspaceData, boardId: string) {
  const placed = Object.values(data.placements).filter(p => p.boardId === boardId);
  return placed.reduce((bottom, item) => Math.max(bottom, item.y + 290), 32);
}

/** Match unchanged paragraphs first. Insertions must not move an unrelated paragraph or transfer its links. */
export function arrangeParagraphs(body: string, offset: number, previous?: Draft): OutputBlock[] {
  const old = previous?.canvas?.blocks ?? [];
  const ranges = paragraphRanges(body);
  const byText = new Map<string, OutputBlock[]>();
  for (const block of old) {
    const text = previous!.body.slice(block.start, block.end);
    const candidates = byText.get(text) ?? [];
    candidates.push(block);
    byText.set(text, candidates);
  }
  const assigned = ranges.map(range => byText.get(body.slice(range.start, range.end))?.shift());
  const used = new Set(assigned);
  // Reuse an edited paragraph only inside the same gap between unchanged paragraphs.
  // Otherwise removing one paragraph and adding another elsewhere could move a link.
  const oldIndex = new Map(old.map((block, index) => [block, index]));
  const kept = old.filter(block => used.has(block));
  let cursor = 0, next = 0;
  for (let i = 0; i < assigned.length;) {
    const matched = assigned[i];
    if (matched) { cursor = oldIndex.get(matched)! + 1; i++; continue; }
    let end = i + 1;
    while (end < assigned.length && !assigned[end]) end++;
    const limit = end < assigned.length ? oldIndex.get(assigned[end]!)! : old.length;
    for (; i < end; i++) {
      while (cursor < limit && used.has(old[cursor])) cursor++;
      if (cursor >= limit) continue;
      const edited = old[cursor++];
      assigned[i] = edited;
      kept.push(edited);
      used.add(edited);
    }
  }
  const ids = new Set(kept.map(block => block.id));
  const occupied = new Set<number>();
  for (const block of kept) {
    const first = Math.max(0, Math.floor((block.y - offset) / (blockHeight + 32)));
    if (first > ranges.length + 1) continue;
    for (let row = Math.max(0, first - 1); row <= first + 1; row++) for (let col = 0; col < 2; col++) {
      if (Math.abs(block.x - (28 + col * (blockWidth + 28))) < blockWidth + 8 &&
          Math.abs(block.y - (offset + row * (blockHeight + 32))) < blockHeight + 8) occupied.add(row * 2 + col);
    }
  }
  return ranges.map((range, i) => {
    while (occupied.has(next)) next++;
    const block = assigned[i] ?? makeBlock(next++, offset);
    return { ...block, ...range, links: block.links?.filter(id => ids.has(id)) };
  });
}

// Keep the content in one place even during IME composition or while a paragraph is empty.
export function editBlock(draft: Draft, id: string, text: string) {
  const blocks = draft.canvas!.blocks;
  const index = blocks.findIndex(block => block.id === id);
  if (index < 0) throw new Error('段落已更新，请重新打开。');
  const block = blocks[index];
  // Creating or focusing the placeholder alone must never touch the Markdown.
  if (text && block.start === block.end && block.end === draft.body.length && index > 0) {
    const gap = draft.body.slice(blocks[index - 1].end);
    const separator = /\n[ \t\r]*\n/.test(gap) ? '' : gap.includes('\n') ? '\n' : '\n\n';
    draft.body += separator;
    block.start = block.end = draft.body.length;
  }
  const delta = text.length - (block.end - block.start);
  draft.body = draft.body.slice(0, block.start) + text + draft.body.slice(block.end);
  block.end += delta;
  for (const after of blocks.slice(index + 1)) { after.start += delta; after.end += delta; }
  draft.updatedAt = new Date().toISOString();
}

export function syncOutputs(before: WorkspaceData, data: WorkspaceData, editedOnCanvas?: string) {
  for (const draft of Object.values(data.drafts)) {
    const canvas = draft.canvas;
    if (!canvas) continue;
    const board = data.boards[canvas.boardId];
    if (!board || board.researchId !== draft.researchId) throw new Error('成果画布缺失或不属于本项目。');
    const previous = before.drafts[draft.id];
    if (before.boards[board.id] && before.boards[board.id].title !== board.title && previous?.title === draft.title)
      draft.title = board.title;
    // Store a board history entry on entering the canvas, never on every title keystroke.
    else if (previous?.canvas?.view === 'draft' && canvas.view === 'board')
      board.title = outputTitle(draft).slice(0, 10000);
    if ((!previous?.canvas || previous.body !== draft.body) && editedOnCanvas !== draft.id) {
      canvas.blocks = arrangeParagraphs(draft.body, canvasStart(data, board.id), previous);
    }
  }
}

export function validateOutputs(data: WorkspaceData) {
  const paired = new Set<string>();
  function fail(): never { throw new Error('成果与画布的关联或段落位置损坏，未覆盖现有数据。'); }
  for (const draft of Object.values(data.drafts)) {
    const canvas = draft.canvas;
    if (canvas === undefined) continue;
    if (!canvas || typeof canvas.boardId !== 'string' || !Object.hasOwn(data.boards, canvas.boardId) ||
        data.boards[canvas.boardId].researchId !== draft.researchId || paired.has(canvas.boardId) ||
        !['draft', 'board'].includes(canvas.origin) || !['draft', 'board'].includes(canvas.view) ||
        !Array.isArray(canvas.blocks)) fail();
    paired.add(canvas.boardId);
    const ids = new Set<string>();
    let end = 0;
    for (const block of canvas.blocks) {
      if (!block || typeof block.id !== 'string' || !block.id || block.id.length > 200 || ids.has(block.id) ||
          !Number.isInteger(block.start) || !Number.isInteger(block.end) || block.start < end ||
          block.end < block.start || block.end > draft.body.length || draft.body.slice(end, block.start).trim() ||
          ![block.x, block.y].every(value => Number.isFinite(value) && value >= 0)) fail();
      ids.add(block.id);
      end = block.end;
    }
    if (draft.body.slice(end).trim()) fail();
    for (const block of canvas.blocks)
      if (block.links !== undefined && (!Array.isArray(block.links) || block.links.some(id => id === block.id || !ids.has(id)))) fail();
  }
}
