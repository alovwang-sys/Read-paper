import type { Conversation, WorkspaceData } from './types';

/** Only refer to the original answers. A branch never owns or updates the source requests. */
export function inheritedTurns(data: WorkspaceData, conversation: Conversation) {
  const origin = conversation.origin;
  if (origin?.kind !== 'fork') return [];
  return origin.historyIds.map(id => {
    const turn = data.requests[id];
    if (!turn || turn.researchId !== conversation.researchId || turn.status !== 'done' || !turn.researchRun || turn.validationError)
      throw new Error('分支历史缺失或不属于本研究。');
    return turn;
  });
}

export function completedTurns(data: WorkspaceData, conversation: Conversation, through?: string) {
  const ids = conversation.requestIds;
  const end = through ? ids.indexOf(through) + 1 : ids.length;
  return [...inheritedTurns(data, conversation), ...ids.slice(0, end).map(id => data.requests[id])
    .filter(turn => turn?.researchRun && turn.status === 'done' && !turn.validationError && !turn.superseded)];
}

export function validateConversationOrigins(data: WorkspaceData) {
  const visited = new Set<string>();
  for (const conversation of Object.values(data.conversations)) {
    const path = new Set<string>();
    let item = conversation;
    while (item.origin !== undefined && !visited.has(item.id)) {
      const origin = item.origin;
      const source = origin && data.requests[origin.requestId];
      const parent = source && data.conversations[source.conversationId];
      if (!origin || !['fork', 'aside'].includes(origin.kind) || typeof origin.requestId !== 'string' ||
          !source?.researchRun || source.status !== 'done' || source.validationError || !parent || path.has(item.id) ||
          source.researchId !== item.researchId || parent.researchId !== item.researchId || !parent.requestIds.includes(source.id))
        throw new Error('对话来源缺失、循环引用或跨研究。');
      if (origin.kind === 'fork') {
        if (!Array.isArray(origin.historyIds) || !origin.historyIds.length || origin.historyIds.length > 4096 ||
            origin.historyIds.some(id => typeof id !== 'string') || (parent.origin?.kind === 'fork' && !Array.isArray(parent.origin.historyIds)) ||
            origin.historyIds.at(-1) !== source.id || new Set(origin.historyIds).size !== origin.historyIds.length)
          throw new Error('分支历史不完整。');
        const available = [...(parent.origin?.kind === 'fork' ? parent.origin.historyIds : []),
          ...parent.requestIds.slice(0, parent.requestIds.indexOf(source.id) + 1)];
        let cursor = 0;
        for (const turn of inheritedTurns(data, item)) {
          cursor = available.indexOf(turn.id, cursor) + 1;
          if (!cursor) throw new Error('分支包含原对话范围外的消息。');
        }
      }
      path.add(item.id);
      item = parent;
    }
    for (const id of path) visited.add(id);
  }
}
