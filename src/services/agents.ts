import type { AgentAccountInfo, AgentConnection, AgentDetectedSystemAccount, AgentEvent, AIConnectionId, CodexCapabilities, Conversation, ExternalAgentProfile, ResearchDirectory, NativeSessionSummary, NativeSessionSnapshot, NativeTurnItem, NativeUserInput } from '../domain/types';
import { mapCitationNumbers } from '../domain/citations';
import { getActiveConversation, workspace, uid } from './workspace';
import { autoApplyBoard, boardSkillResult } from './board-skill';

export function connectionLabel(id?: AIConnectionId) {
  return { model: '模型直连', demo: '演示模式', codex: 'Codex', claude: 'Claude Code', opencode: 'OpenCode' }[id ?? 'model'];
}

export function conversationConnection(conversation: Conversation): AIConnectionId {
  const data = workspace.getState().data;
  return conversation.connectionId ?? (conversation.requestIds.map(id => data.requests[id]).filter(Boolean).at(-1)?.mode === 'demo'
    || data.sessions[conversation.researchId]?.panel.aiMode === 'demo' ? 'demo' : 'model');
}

export type AgentLoginMode = 'local' | 'browser' | 'device-code';
export type AgentLoginProgress = {
  connectionId: 'codex' | 'claude';
  type?: string;
  verificationUrl?: string;
  userCode?: string;
};
export type AgentLoginResult = {
  ok: boolean;
  connectionId: 'codex' | 'claude';
  agent?: AgentConnection;
  reason?: string;
  verificationUrl?: string;
  userCode?: string;
};

export const AGENTS_CHANGED_EVENT = 'papertrail:agents-changed';

export function notifyAgentsChanged() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(AGENTS_CHANGED_EVENT));
  }
}

export function agentAccountSummary(account?: AgentAccountInfo | AgentDetectedSystemAccount): string {
  if (!account) return '';
  const parts: string[] = [];
  if (account.identity) parts.push(account.identity);
  if (account.plan) parts.push(account.plan);
  else if (account.authKind === 'api-key') parts.push('API Key 认证');
  return parts.join(' · ');
}

export function agentScopeLabel(account?: AgentAccountInfo): string | undefined {
  if (!account) return undefined;
  if (account.credentialScope === 'instance-isolated') return '应用独立登录';
  if (account.credentialScope === 'external-profile') {
    return account.profileLabel ? `目录 ${account.profileLabel}` : '多目录账号';
  }
  if (account.authKind === 'subscription') return '复用本机订阅';
  if (account.authKind === 'api-key') return '本机 API Key';
  return undefined;
}

export function agentLoginErrorMessage(reason?: string): string {
  switch (reason) {
    case 'login_cancelled':
      return '已取消登录。';
    case 'timeout':
    case 'login_timeout':
      return '登录超时（超过 5 分钟），请重试。';
    case 'login_in_progress':
      return '该助手已有进行中的登录流程，请等待完成或先取消。';
    case 'codex_binary_missing':
    case 'local_unavailable':
      return '未找到可用的本机 CLI，请先安装后重新检测。';
    case 'not_a_subscription':
      return '检测到非 Claude 订阅认证，请完成 claude.ai 账号授权。';
    case 'no_oauth':
    case 'local_auth_unavailable':
      return '未检测到有效的 OAuth 订阅凭据，请重新登录。';
    default:
      return '登录未完成，请重试或检查本机网络与浏览器授权。';
  }
}

function sanitizeAgentConnection(agent: AgentConnection): AgentConnection {
  if (!agent.installation) return agent;
  try {
    const url = new URL(agent.installation.url);
    if (url.protocol === 'https:' && ['learn.chatgpt.com', 'developers.openai.com', 'code.claude.com', 'claude.com', 'opencode.ai'].includes(url.hostname) && !url.username && !url.password) {
      return agent;
    }
  } catch { /* Invalid links are omitted; installation never runs automatically. */ }
  const { installation: _untrusted, ...connection } = agent;
  return connection;
}

function isTrustedAuthUrl(raw?: string): string | undefined {
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    if (url.protocol === 'https:' && ['auth.openai.com', 'claude.ai', 'console.anthropic.com'].includes(url.hostname) && !url.username && !url.password) {
      return url.href;
    }
  } catch {
  }
  return undefined;
}

export async function getAgents(): Promise<AgentConnection[]> {
  const response = await fetch('/api/ai/agents');
  if (!response.ok) throw new Error('无法连接本机助手服务，请启动 npm run ai 后重新检测。');
  const result = await response.json();
  if (!Array.isArray(result.agents)) throw new Error('助手服务返回了无效连接信息，请重启本地服务。');
  return result.agents.map(sanitizeAgentConnection);
}

export async function refreshAgents(): Promise<AgentConnection[]> {
  const response = await fetch('/api/ai/agents/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  if (!response.ok) throw new Error('无法刷新本机助手状态，请确认本地服务正在运行。');
  const result = await response.json();
  if (!Array.isArray(result.agents)) throw new Error('助手服务返回了无效连接信息，请重启本地服务。');
  return result.agents.map(sanitizeAgentConnection);
}

export async function loginAgent(
  connectionId: 'codex' | 'claude',
  mode: AgentLoginMode = 'browser',
  onProgress?: (event: AgentLoginProgress) => void,
): Promise<AgentLoginResult> {
  const response = await fetch('/api/ai/agents/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ connectionId, mode }),
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    throw new Error(typeof payload?.error === 'string' ? payload.error : '无法发起应用内登录，请检查本地服务。');
  }
  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('ndjson') || !response.body) {
    const result = await response.json();
    const sanitized = result.agent ? { ...result, agent: sanitizeAgentConnection(result.agent) } : result;
    if (sanitized.ok) notifyAgentsChanged();
    return sanitized;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finalResult: AgentLoginResult | undefined;
  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      let newline;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        let event: Record<string, unknown>;
        try { event = JSON.parse(line); } catch { continue; }
        const verificationUrl = isTrustedAuthUrl(typeof event.verificationUrl === 'string' ? event.verificationUrl : undefined);
        const userCode = typeof event.userCode === 'string' ? event.userCode : undefined;
        if (event.type === 'progress') {
          onProgress?.({
            connectionId,
            type: typeof event.type === 'string' ? event.type : undefined,
            ...(verificationUrl ? { verificationUrl } : {}),
            ...(userCode ? { userCode } : {}),
          });
        } else if (event.type === 'result') {
          finalResult = {
            ok: event.ok === true,
            connectionId,
            ...(event.agent ? { agent: sanitizeAgentConnection(event.agent as AgentConnection) } : {}),
            ...(typeof event.reason === 'string' ? { reason: event.reason } : {}),
            ...(verificationUrl ? { verificationUrl } : {}),
            ...(userCode ? { userCode } : {}),
          };
        }
      }
      if (done) break;
    }
  } finally {
    reader.releaseLock();
  }
  if (!finalResult) throw new Error('登录连接意外中断，请重新检测状态。');
  if (finalResult.ok) notifyAgentsChanged();
  return finalResult;
}

export async function cancelAgentLogin(connectionId: 'codex' | 'claude'): Promise<boolean> {
  const response = await fetch('/api/ai/agents/login/cancel', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ connectionId }),
  });
  if (!response.ok) return false;
  const result = await response.json().catch(() => ({ cancelled: false }));
  return result?.cancelled === true;
}

export async function disconnectAgent(connectionId: 'codex' | 'claude'): Promise<AgentConnection> {
  const response = await fetch('/api/ai/agents/disconnect', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ connectionId }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.agent) {
    throw new Error(typeof result?.error === 'string' ? result.error : '断开连接失败，请重试。');
  }
  notifyAgentsChanged();
  return sanitizeAgentConnection(result.agent as AgentConnection);
}

export async function scanAgentProfiles(connectionId: 'codex' | 'claude'): Promise<ExternalAgentProfile[]> {
  const response = await fetch('/api/ai/agents/profiles/scan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ connectionId }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !Array.isArray(result?.profiles)) {
    throw new Error(typeof result?.error === 'string' ? result.error : '扫描本机多目录账号失败，请重试。');
  }
  return result.profiles as ExternalAgentProfile[];
}

export async function attachAgentProfile(
  connectionId: 'codex' | 'claude',
  target: { receipt?: string; directory?: string },
): Promise<AgentConnection> {
  const response = await fetch('/api/ai/agents/profiles/attach', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      connectionId,
      ...(target.receipt ? { receipt: target.receipt } : {}),
      ...(target.directory ? { directory: target.directory } : {}),
    }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.agent) {
    throw new Error(typeof result?.error === 'string' ? result.error : '切换账号目录失败，请重新扫描后重试。');
  }
  notifyAgentsChanged();
  return sanitizeAgentConnection(result.agent as AgentConnection);
}

export async function getCodexCapabilities(): Promise<CodexCapabilities> {
  const response = await fetch('/api/ai/agents/codex/capabilities');
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '无法读取 Codex 的模型与 Skills，请重新检测。');
  if (!Array.isArray(result.skills) || !Array.isArray(result.models) || typeof result.plan !== 'boolean') throw new Error('Codex 能力信息格式无效，请升级本机 Codex。');
  return result;
}

export function codexSupportsImages(catalog: CodexCapabilities | undefined, modelId?: string): boolean {
  const model = modelId
    ? catalog?.models.find(item => item.id === modelId)
    : catalog?.models.find(item => item.isDefault) ?? catalog?.models[0];
  return Array.isArray(model?.inputModalities) && model.inputModalities.includes('image');
}

export async function currentAssistantSupportsImages(researchId: string): Promise<boolean> {
  const conversation = getActiveConversation(workspace.getState().data, researchId);
  if (!conversation) return false;
  const connection = conversationConnection(conversation);
  if (connection === 'demo') return true;
  if (connection === 'codex') return codexSupportsImages(await getCodexCapabilities(), conversation.codex?.model);
  if (connection !== 'model') return false;
  const response = await fetch('/api/ai/config');
  if (!response.ok) return false;
  return (await response.json()).images === true;
}

function projectIdentity(researchId: string) {
  if (!workspace.getState().data.agentWorkspaceId) workspace.updateData(data => { data.agentWorkspaceId = uid('workspace'); });
  const { data } = workspace.getState();
  if (!data.researches[researchId]) throw new Error('研究不存在。');
  return { workspaceId: data.agentWorkspaceId!, researchId };
}

async function projectRequest<T>(researchId: string, action: string, values: object = {}): Promise<T> {
  const identity = projectIdentity(researchId);
  const scope = () => {
    const data = workspace.getState().data, directory = data.researches[researchId]?.directory;
    return JSON.stringify([data.agentWorkspaceId, !!data.researches[researchId], directory?.id, directory?.projectId, directory?.path]);
  };
  const submittedScope = scope();
  const payload = JSON.stringify({ ...identity, ...values });
  const unavailable = '无法连接研究目录服务，请启动 npm run ai 后重试。';
  const response = await fetch(`/api/ai/agents/projects/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload }).catch(() => { throw new Error(unavailable); });
  const result = await response.json().catch(() => { throw new Error(unavailable); });
  if (scope() !== submittedScope) throw new Error('研究或工作区已恢复，已忽略较早的目录与会话读取，请重新刷新。');
  if (!response.ok) throw new Error(typeof result?.error === 'string' ? result.error : unavailable);
  return result as T;
}

export async function getResearchDirectory(researchId: string): Promise<ResearchDirectory | undefined> {
  const directory = await projectRequest<ResearchDirectory | null>(researchId, 'status');
  if (directory) workspace.updateData(data => {
    const research = data.researches[researchId];
    research.directory = directory;
    if (directory.name) research.title = directory.name;
  });
  return directory ?? undefined;
}
export function previewResearchDirectory(path: string, researchId?: string): Promise<{ path: string; name: string }> {
  const scope = workspace.getState().data.scope;
  const id = researchId ?? (scope.kind === 'research' ? scope.researchId : undefined);
  if (!id) return Promise.reject(new Error('请先选择研究。'));
  return projectRequest(id, 'preview', { path });
}
export function browseResearchDirectories(path?: string, researchId?: string): Promise<{ path: string; parent?: string; directories: { name: string; path: string }[] }> {
  const scope = workspace.getState().data.scope;
  const id = researchId ?? (scope.kind === 'research' ? scope.researchId : undefined);
  if (!id) return Promise.reject(new Error('请先选择研究。'));
  return projectRequest(id, 'browse', path ? { path } : {});
}
export async function bindResearchDirectory(researchId: string, path: string): Promise<ResearchDirectory> {
  const directory = await projectRequest<ResearchDirectory>(researchId, 'bind', { path });
  workspace.updateData(data => {
    const research = data.researches[researchId];
    research.directory = directory;
    if (directory.name) research.title = directory.name;
  });
  return directory;
}
export function listProjectSessions(researchId: string): Promise<{ sessions: NativeSessionSummary[]; errors: { agentId: string; error: string }[] }> {
  return projectRequest(researchId, 'list');
}
const historyReads = new Map<string, number>();
async function readLatestHistory(researchId: string, sessionRef: string, cursor?: string) {
  const key = JSON.stringify([workspace.getState().data.agentWorkspaceId, researchId, sessionRef]);
  const version = (historyReads.get(key) ?? 0) + 1;
  historyReads.set(key, version);
  const snapshot = await projectRequest<NativeSessionSnapshot>(researchId, 'read', { sessionRef, ...(cursor ? { cursor } : {}) });
  return historyReads.get(key) === version ? snapshot : undefined;
}

async function mergeNativeSession(researchId: string, snapshot: NativeSessionSnapshot): Promise<string> {
  const { data } = workspace.getState();
  const previous = Object.values(data.conversations).find(c => c.researchId === researchId && c.connectionId === snapshot.agentId && (c.nativeSessionRef === snapshot.id || !!snapshot.nativeSessionId && c.nativeSessionId === snapshot.nativeSessionId));
  if (previous?.deletedAt) throw new Error('这段会话已在本应用中删除，请先从“已删除会话”恢复。');
  const id = previous?.id ?? uid('conversation');
  const recoveredBoards: string[] = [];
  workspace.updateData(next => {
    const existing = next.conversations[id];
    const conversation = next.conversations[id] ??= { id, researchId, connectionId: snapshot.agentId, title: snapshot.title, contextIds: [], requestIds: [], input: '', historyRange: 'all', createdAt: snapshot.updatedAt || new Date().toISOString(), nativeImported: true };
    conversation.nativeSessionRef = snapshot.id;
    conversation.nativeSessionId = snapshot.nativeSessionId;
    conversation.nativeState = snapshot.state;
    conversation.nativeCanResume = snapshot.canResume;
    conversation.nativeReason = [snapshot.reason, snapshot.archiveError].filter(Boolean).join(' ') || undefined;
    conversation.nativeHistoryCursor = snapshot.nextCursor;
    if (!existing || !conversation.updatedAt || snapshot.updatedAt > conversation.updatedAt) conversation.updatedAt = snapshot.updatedAt;
    let turn: { id: string; prompt: string; body: string; createdAt: string; original?: string; events?: AgentEvent[]; turnId?: string; turnStatus?: 'inProgress' | 'completed' | 'interrupted' | 'failed'; items?: NativeTurnItem[]; supplementalInputs?: NativeUserInput[]; answerComplete?: boolean } | undefined;
    const saveTurn = () => {
        if (!turn || !turn.prompt && !turn.body) return;
        const own = turn.original && next.requests[turn.original];
        const prior = conversation.requestIds.map(id => next.requests[id]).find(r => r?.nativeImported && r.nativeMessageId === turn!.id);
        if (own && own.researchId === researchId && own.conversationId === id) {
          if (prior && prior.id !== own.id) conversation.requestIds = conversation.requestIds.filter(requestId => requestId !== prior.id);
        if (own.nativeRun?.managed && own.nativeSessionId === snapshot.nativeSessionId && turn.turnId
          && (!own.nativeTurnId || own.nativeTurnId === turn.turnId) && turn.turnStatus && turn.turnStatus !== 'inProgress') {
          if (own.status !== 'done' && turn.answerComplete !== false) {
            const rawBody = turn.items?.filter(item => item.type === 'agentMessage' && item.phase === 'final_answer').map(item => item.text || '').join('\n\n') || turn.body;
            const ids: string[] = [];
            let body = rawBody, validationError: string | undefined;
            try {
              if (own.boardContext) {
                own.boardProposal = undefined;
                if (turn.turnStatus === 'completed') {
                  if (['stopping', 'failed', 'interrupted'].includes(own.nativeRun.state)) throw new Error('本轮已停止或失败，白板方案未应用。');
                  Object.assign(own, boardSkillResult(rawBody, own.boardContext));
                  body = own.body; recoveredBoards.push(own.id);
                }
              } else body = mapCitationNumbers(rawBody, number => {
                const source = own.context[number - 1];
                const evidence = source && next.evidence[source.evidenceId], document = source && next.documents[source.documentId];
                if (!source || !evidence || document?.hash !== source.documentHash || evidence.documentId !== source.documentId || evidence.quote !== source.quote || evidence.pageIndex !== source.pageIndex || source.kind === 'region' && JSON.stringify(source.region) !== JSON.stringify(evidence.region)) throw new Error(`引用 [${number}] 的原文来源尚未核实，回答已保留。`);
                if (!ids.includes(source.evidenceId)) ids.push(source.evidenceId);
                return `[${ids.indexOf(source.evidenceId) + 1}]`;
              });
            } catch (error) { validationError = error instanceof Error ? error.message : '原文引用尚未核实。'; ids.length = 0; body = rawBody; }
            own.body = body; own.rawBody = rawBody; own.evidenceIds = ids; own.validationError = validationError;
            own.nativeTurnId = turn.turnId;
          }
          if (turn.supplementalInputs?.length) {
            own.supplementalInputs = [...new Map([...(own.supplementalInputs ?? []), ...turn.supplementalInputs].map(input => [input.id, input])).values()];
            if (turn.supplementalInputs.some(input => input.id === own.nativeRun?.pendingSteer?.id)) {
              if (conversation.input === own.nativeRun.pendingSteer?.text) conversation.input = '';
              own.nativeRun.pendingSteer = undefined;
            }
          }
          if (own.status !== 'done' && turn.answerComplete !== false) {
            own.nativeRun = { ...own.nativeRun, turnId: turn.turnId, delivery: 'accepted', transport: 'connected', state: turn.turnStatus === 'completed' ? 'completed' : turn.turnStatus === 'failed' ? 'failed' : 'interrupted', items: turn.items ?? own.nativeRun.items };
            own.status = turn.turnStatus === 'completed' ? 'done' : turn.turnStatus === 'failed' ? 'error' : 'stopped';
            own.error = own.status === 'done' ? undefined : '已从原生记录恢复这轮的结束状态，已有内容已保留。';
          }
        }
          return;
        }
      const requestId = prior?.id ?? uid('request');
      const old = next.requests[requestId];
      if (old?.status === 'generating' && !old.nativeImported) return;
      const complete = turn.answerComplete !== false && (turn.turnStatus ? turn.turnStatus === 'completed' : snapshot.state === 'idle' && !!turn.body.trim());
      const status = complete ? 'done' : turn.turnStatus === 'inProgress' ? 'generating' : turn.turnStatus === 'failed' ? 'error' : turn.turnStatus === 'interrupted' ? 'stopped' : 'interrupted';
      const error = status === 'error' ? '原生回合执行失败，已收到的内容已保留。'
        : status === 'stopped' ? '本轮已中断，已收到的内容已保留。'
        : status === 'interrupted' ? turn.answerComplete === false ? '当前只读取到这轮回答的预览，完整回答仍由原生客户端保存。' : !turn.body.trim() ? '这轮原生记录尚无可见回答，正在核对结束状态。' : '尚未确认这轮原生记录的结束状态，已收到的内容已保留。'
        : undefined;
      next.requests[requestId] = { id: requestId, researchId, conversationId: id, connectionId: snapshot.agentId, nativeSessionId: snapshot.nativeSessionId, nativeTurnId: turn.turnId, nativeImported: true, nativeMessageId: turn.id, prompt: turn.prompt, supplementalInputs: turn.supplementalInputs, body: turn.body, events: turn.events, context: [], evidenceIds: [], createdAt: turn.createdAt, status, ...(error ? { error } : {}), purpose: 'chat', mode: 'live', history: [] };
      if (!conversation.requestIds.includes(requestId)) conversation.requestIds.push(requestId);
    };
    for (const message of snapshot.messages) {
      if (message.role === 'user') {
        if (turn && message.turnId && message.turnId === turn.turnId) {
          turn.supplementalInputs = [...(turn.supplementalInputs ?? []), { id: message.clientUserMessageId || message.id, text: message.text, createdAt: message.createdAt || turn.createdAt, afterItemId: turn.items?.at(-1)?.id }];
        } else {
          saveTurn(); turn = { id: message.id, prompt: message.text, body: '', createdAt: message.createdAt || snapshot.updatedAt || new Date(0).toISOString(), original: message.requestId, turnId: message.turnId, turnStatus: message.turnStatus };
        }
      }
      else { turn ??= { id: message.id, prompt: '', body: '', createdAt: message.createdAt || snapshot.updatedAt || new Date(0).toISOString() }; turn.body += (turn.body ? '\n\n' : '') + message.text; }
      if (message.events?.length && turn) turn.events = [...(turn.events ?? []), ...message.events].slice(0, 200);
      if (turn) {
        turn.turnId ??= message.turnId; turn.turnStatus = message.turnStatus ?? turn.turnStatus;
        if (message.answerComplete === false) turn.answerComplete = false;
        else if (message.answerComplete === true && turn.answerComplete !== false) turn.answerComplete = true;
        else if (turn.answerComplete === undefined && (message.role === 'assistant' && message.contentComplete === false || message.items?.some(item => item.type === 'agentMessage' && item.contentComplete === false))) turn.answerComplete = false;
        if (message.items?.length) turn.items = [...new Map([...(turn.items ?? []), ...message.items].map(item => [item.id, item])).values()];
      }
    }
    saveTurn();
    conversation.requestIds.sort((left, right) => (next.requests[left]?.createdAt || '').localeCompare(next.requests[right]?.createdAt || ''));
    if (snapshot.truncated) conversation.nativeReason = [conversation.nativeReason, '当前仅载入部分原生历史，完整原始记录仍由原生客户端管理。'].filter(Boolean).join(' ');
  }, { nativeHistoryRef: snapshot.id });
  await Promise.all(recoveredBoards.map(autoApplyBoard));
  return id;
}
export async function openProjectSession(researchId: string, summary: NativeSessionSummary): Promise<string> {
  const snapshot = await readLatestHistory(researchId, summary.id);
  const id = snapshot ? await mergeNativeSession(researchId, snapshot) : Object.values(workspace.getState().data.conversations).find(c => c.researchId === researchId && c.nativeSessionRef === summary.id)?.id;
  if (!id) throw new Error('正在读取更新的原生记录，请稍后重试。');
  workspace.selectConversation(researchId, id);
  return id;
}
export async function refreshProjectConversation(researchId: string, conversationId: string): Promise<void> {
  const conversation = workspace.getState().data.conversations[conversationId];
  if (!conversation?.nativeSessionRef || conversation.deletedAt || conversation.researchId !== researchId || conversation.requestIds.some(id => {
    const request = workspace.getState().data.requests[id];
    return request?.status === 'generating' && !request.nativeImported && (!request.nativeRun || request.nativeRun.transport === 'connected' && request.nativeRun.state !== 'unknown');
  })) return;
  const snapshot = await readLatestHistory(researchId, conversation.nativeSessionRef);
  if (snapshot) await mergeNativeSession(researchId, snapshot);
}
export async function loadOlderProjectConversation(researchId: string, conversationId: string): Promise<void> {
  const conversation = workspace.getState().data.conversations[conversationId];
  if (!conversation?.nativeSessionRef || conversation.deletedAt || !conversation.nativeHistoryCursor || conversation.researchId !== researchId) return;
  const snapshot = await readLatestHistory(researchId, conversation.nativeSessionRef, conversation.nativeHistoryCursor);
  if (snapshot) await mergeNativeSession(researchId, snapshot);
}

export function selectAgent(researchId: string, connectionId: AIConnectionId) {
  const data = workspace.getState().data;
  if (!data.researches[researchId]) throw new Error('请先选择研究。');
  const current = getActiveConversation(data, researchId);
  if (current && conversationConnection(current) === connectionId) {
    workspace.updateData(next => { next.conversations[current.id].connectionId = connectionId; });
    return current.id;
  }
  // Keep an explicit identity before the legacy panel preference changes.
  if (current) workspace.updateData(next => { next.conversations[current.id].connectionId = conversationConnection(current); });
  const target = Object.values(workspace.getState().data.conversations)
    .filter(item => item.researchId === researchId && !item.archived && !item.deletedAt && (!item.inlineSource || item.inlineSource.promoted) && item.connectionId === connectionId)
    .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))[0];
  const id = target?.id ?? workspace.createConversation(researchId);
  workspace.updateData(next => {
    const conversation = next.conversations[id];
    conversation.connectionId = connectionId;
    if (!target) conversation.contextIds = [...(current?.contextIds ?? [])];
    next.sessions[researchId].panel.aiMode = connectionId === 'demo' ? 'demo' : 'live';
  });
  workspace.selectConversation(researchId, id);
  return id;
}
