import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  ChevronDown,
  Archive,
  RotateCcw,
  Layers,
  Maximize2,
  MessageSquare,
  PanelRight,
  Plus,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import type { ReaderTarget, Research, WorkspaceViewRef } from '../domain/types';
import { getActiveConversation, resourceTitle, scopeKey, useWorkspace } from '../services/workspace';
import {
  createResearchConversation,
  discussionAnchor,
  isResearchConversation,
  researchConversationLists,
} from '../services/research-agent';
import { MarkdownContent } from '../features/ai/MarkdownContent';
import { AIPanel } from '../features/ai/AIPanel';
import { DeletedConversations } from '../features/ai/ConversationManagement';
import { ChatActions } from './ChatActions';
import { DraftRoute } from '../features/workbench/DraftRoute';
import { ResearchAgentDock, ResearchAgentHome } from '../features/workbench/ResearchAgentWorkbench';
import { CardConnections } from '../features/cards/CardConnections';
import { cardUses } from '../domain/knowledge-search';
import { EvidenceList } from '../features/evidence/EvidenceList';
import { FindEvidencePanel, TraceChain } from '../features/evidence/KnowledgePanel';

type Props = {
  open: boolean;
  mode: 'ai' | 'notes';
  notesTab: 'cards' | 'excerpts';
  research?: Research;
  activeDocumentId?: string;
  panelMin: number;
  panelMax: number;
  panelWidth: number;
  panelRef: RefObject<HTMLElement | null>;
  onResize: (width: number) => void;
  onSelectMode: (mode: 'ai' | 'notes') => void;
  onSelectNotesTab: (tab: 'cards' | 'excerpts') => void;
  onClose: () => void;
  onOpenSettings: () => void;
  onExpandChat?: () => void;
  renderResource: (ref: WorkspaceViewRef, target: ReaderTarget) => ReactNode;
};

export function CompanionChatBar({
  researchId,
  onOpenSettings,
  fullscreen = false,
  onToggleFullscreen,
}: {
  researchId: string;
  onOpenSettings: () => void;
  fullscreen?: boolean;
  onToggleFullscreen?: () => void;
}) {
  const { data, actions } = useWorkspace();
  const current = getActiveConversation(data, researchId);
  const [picker, setPicker] = useState(false);
  const [archived, setArchived] = useState(false);
  const [query, setQuery] = useState('');
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setPicker(false);
    setQuery('');
    setArchived(false);
  }, [current?.id, researchId]);

  useEffect(() => {
    if (!picker) return;
    const outside = (event: PointerEvent) => {
      if ((event.target as HTMLElement).closest('.conversation-management-backdrop')) return;
      if (
        !wrap.current?.querySelector('.conversation-host-picker')?.contains(event.target as Node) &&
        !(event.target as HTMLElement).closest('[data-conversation-picker]')
      ) {
        setPicker(false);
      }
    };
    window.addEventListener('pointerdown', outside);
    return () => window.removeEventListener('pointerdown', outside);
  }, [picker]);

  function select(id: string) {
    actions.selectConversation(researchId, id, { surface: 'workbench' });
    actions.updateData((next) => {
      next.sessions[researchId].panel.aiView = 'chat';
    });
    setPicker(false);
  }

  function create() {
    createResearchConversation(researchId, current && isResearchConversation(data, current) ? current.connectionId : 'model', { navigate: false });
    actions.updateData((next) => {
      next.sessions[researchId].panel.aiView = 'chat';
    });
    setPicker(false);
  }

  const { main: conversations, discussions } = researchConversationLists(data, researchId, query);

  const canMoveDraft = current && isResearchConversation(data, current) && !discussionAnchor(current) && !current.drawingQuestion &&
    (current.input?.trim() || !!current.chatImages?.length) && (!current.carried?.length || current.origin?.kind === 'aside');
  const archives = Object.values(data.conversations)
    .filter(item => item.researchId === researchId && item.archived && !item.deletedAt)
    .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
  const matches = archives.filter(item => item.title?.toLowerCase().includes(query.trim().toLowerCase()));
  function restore(id: string) {
    try {
      actions.archiveConversation(id, false);
      select(id);
      actions.notice('已恢复对话，原来的记录和草稿都保留了。');
    } catch (problem) { actions.notice((problem as Error).message); }
  }
  return (
    <div ref={wrap} className={`companion-ai-subbar${fullscreen ? ' is-main-chat' : ''}`}
      onKeyDown={event => {
        if (event.key === 'Escape' && picker) {
          event.stopPropagation(); event.preventDefault(); setPicker(false);
          wrap.current?.querySelector<HTMLButtonElement>('[data-conversation-picker]')?.focus();
        }
      }}>
        <button
          type="button"
          className="companion-conv-picker-btn"
          data-conversation-picker
          aria-label="选择会话"
          aria-expanded={picker}
          onClick={() => { setArchived(false); setQuery(''); setPicker(!picker); }}
        >
          <MessageSquare size={14} />
          <span>{current?.title?.trim() || '新对话'}</span>
          <ChevronDown size={13} />
        </button>
        <div className="companion-ai-actions">
          {onToggleFullscreen && (
            <button
              type="button"
              className="companion-expand-btn"
              aria-label={fullscreen ? '切回右侧伴读' : '只看对话'}
              title={fullscreen ? '在右侧继续这段对话' : '只看对话'}
              onClick={onToggleFullscreen}
            >
              {fullscreen ? <PanelRight size={13} /> : <Maximize2 size={13} />}
              {fullscreen && <span>在右侧打开</span>}
            </button>
          )}
          {current && <ChatActions key={current.id} conversation={current} onOpenSettings={onOpenSettings}/>}
        </div>
        {picker && (
          <div className="conversation-host-picker" role="dialog" aria-label="选择会话">
            <label className="conversation-search">
              <Search size={14} />
              <input
                aria-label="查找会话"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                autoFocus
                placeholder="搜索历史对话…"
              />
            </label>
            {archived ? <>
              <button type="button" className="conversation-new" onClick={() => { setArchived(false); setQuery(''); }}><ArrowLeft size={14}/>返回对话</button>
              {matches.map(item => <button key={item.id} className="conversation-picker-row archive-row"
                aria-label={'恢复会话：' + item.title} onClick={() => restore(item.id)}>
                <span>{item.title}</span><RotateCcw size={13}/>恢复
              </button>)}
              {!matches.length && <p className="conversation-empty">没有匹配的归档对话</p>}
            </> : <>
            <button type="button" className="conversation-new" onClick={create}>
              <Plus size={15} />
              开始新对话
            </button>
            {canMoveDraft && <DraftRoute researchId={researchId} compact onError={message => { if (message) actions.notice(message); }}/>}
            <div>
              {conversations.map((item) => (
                <button
                  type="button"
                  key={item.id}
                  className="conversation-picker-row"
                  aria-current={item.id === current?.id ? 'true' : undefined}
                  onClick={() => select(item.id)}
                >
                  {item.title?.trim() || '新对话'}
                </button>
              ))}
              {discussions.length > 0 && <p className="conversation-picker-section">原文与卡片讨论</p>}
              {discussions.flatMap((group) =>
                group.items.map(({ conversation, label }) => (
                  <button
                    type="button"
                    key={conversation.id}
                    className="conversation-picker-row"
                    title={`${group.label} · ${label}`}
                    aria-current={conversation.id === current?.id ? 'true' : undefined}
                    onClick={() => select(conversation.id)}
                  >
                    {group.label} · {label}
                  </button>
                )),
              )}
              {!conversations.length && !discussions.length && (
                <p className="conversation-empty">{query.trim() ? '没有匹配的对话' : '还没有历史对话'}</p>
              )}
            </div>
            {(archives.length > 0 || Object.values(data.conversations).some(item => item.researchId === researchId && item.deletedAt)) &&
              <div className="conversation-picker-management">
                {!!archives.length && <button type="button" className="deleted-conversations-trigger"
                  onClick={() => { setQuery(''); setArchived(true); }}><Archive size={14}/>已归档</button>}
                {Object.values(data.conversations).some(item => item.researchId === researchId && item.deletedAt) && <DeletedConversations researchId={researchId} />}
              </div>}
            </>}
          </div>
        )}
      </div>
  );
}

export function CompanionAIConversation({
  researchId,
  onOpenSettings,
  fullscreen = false,
  onToggleFullscreen,
}: {
  researchId: string;
  onOpenSettings: () => void;
  fullscreen?: boolean;
  onToggleFullscreen?: () => void;
}) {
  const { data } = useWorkspace();
  const current = getActiveConversation(data, researchId);
  const aiView = data.sessions[researchId]?.panel.aiView;
  const researchChat = aiView !== 'draft' && aiView !== 'source' && (
    !current ||
    (isResearchConversation(data, current) &&
      ['codex', 'model', 'opencode'].includes(current.connectionId ?? 'model')));

  const parentTurn = current?.origin?.kind === 'aside' ? data.requests[current.origin.requestId] : undefined;
  return (
    <div className={`companion-ai-wrap ${fullscreen ? 'is-fullscreen' : ''}`}>
      {!fullscreen && <CompanionChatBar researchId={researchId} onOpenSettings={onOpenSettings} onToggleFullscreen={onToggleFullscreen}/>}
      {fullscreen && researchChat && parentTurn && !data.conversations[parentTurn.conversationId]?.deletedAt && <aside className="aside-original" aria-label="原回答">
        <h3>{parentTurn.prompt}</h3>
        <MarkdownContent text={parentTurn.result?.body || parentTurn.body}/>
      </aside>}
      <div className="conversation-host-body companion-ai-body">
        {researchChat ? (
          <>
            <ResearchAgentHome researchId={researchId} />
            <ResearchAgentDock researchId={researchId} compact />
          </>
        ) : (
          <AIPanel />
        )}
      </div>
    </div>
  );
}

export function CompanionPanel({
  open,
  mode,
  notesTab,
  research,
  activeDocumentId,
  panelMin,
  panelMax,
  panelWidth,
  panelRef,
  onResize,
  onSelectMode,
  onSelectNotesTab,
  onClose,
  onOpenSettings,
  onExpandChat,
  renderResource,
}: Props) {
  const { data, session, actions } = useWorkspace();
  const [scopeFilter, setScopeFilter] = useState<'document' | 'research'>('document');
  const [query, setQuery] = useState('');

  if (!open) return null;

  const currentDoc = activeDocumentId ? data.documents[activeDocumentId] : undefined;
  const filterByDoc = scopeFilter === 'document' && !!currentDoc;
  const lower = query.trim().toLocaleLowerCase();

  const showCards = mode === 'notes' && notesTab === 'cards';
  const uses = research && showCards ? cardUses(data, research.id) : undefined;
  const cardIds = showCards ? research?.cardIds ?? Object.keys(data.cards) : [];
  const filteredCards = cardIds
    .map((id) => data.cards[id])
    .filter(Boolean)
    .filter(
      (card) =>
        (!filterByDoc || card.evidenceIds.some((id) => data.evidence[id]?.documentId === activeDocumentId)) &&
        (!lower || `${card.title}\n${card.body}`.toLocaleLowerCase().includes(lower)),
    );

  const filteredEvidenceIds = mode !== 'notes' || notesTab !== 'excerpts' ? [] : Object.values(data.evidence)
    .filter(
      (item) =>
        !item.contextOnly && !item.dismissed &&
        (!research || research.documentIds.includes(item.documentId)) &&
        (!research || !item.researchId || item.researchId === research.id) &&
        (!filterByDoc || item.documentId === activeDocumentId) &&
        (!lower ||
          `${item.quote}\n${item.note ?? ''}\n${data.documents[item.documentId]?.title ?? ''}`
            .toLocaleLowerCase()
            .includes(lower)),
    )
    .map((item) => item.id);

  function clearInspectorDetail() {
    actions.updateData((next) => {
      const panel = next.sessions[scopeKey(next.scope)].panel;
      panel.history = [];
      panel.ref = undefined;
      panel.anchor = undefined;
      panel.findEvidenceFor = undefined;
      panel.citation = undefined;
    });
  }

  function createQuickCard() {
    if (!research) return;
    const id = actions.createCard([], '新观点卡片', '', research.id);
    actions.openResource({ kind: 'card', id }, { scope: data.scope, target: 'inspector' });
  }

  const showingDetail =
    mode === 'notes' &&
    Boolean(session.panel.findEvidenceFor || session.panel.citation || session.panel.ref);

  return (
    <aside className="companion-panel" aria-label="伴读面板" ref={panelRef}>
      <div
        className="resize-handle"
        role="separator"
        aria-label="调整伴读栏宽度"
        aria-orientation="vertical"
        aria-valuemin={panelMin}
        aria-valuemax={panelMax}
        aria-valuenow={panelWidth}
        title="拖动调整宽度，双击恢复默认"
        tabIndex={0}
        onDoubleClick={() => onResize(380)}
        onKeyDown={(event) => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          const currentWidth = panelRef.current?.getBoundingClientRect().width ?? panelWidth;
          onResize(
            event.key === 'Home'
              ? panelMin
              : event.key === 'End'
                ? window.innerWidth
                : currentWidth + (event.key === 'ArrowLeft' ? 10 : -10) * (event.shiftKey ? 4 : 1),
          );
        }}
        onPointerDown={(event) => {
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          if (event.buttons === 1 && event.currentTarget.hasPointerCapture(event.pointerId)) {
            onResize(window.innerWidth - event.clientX);
          }
        }}
      />

      <header className="companion-header">
        <div className="companion-mode-tabs" role="tablist" aria-label="伴读模式">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'ai'}
            onClick={() => onSelectMode('ai')}
          >
            <Sparkles size={14} />
            <span>AI 伴读</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'notes'}
            onClick={() => {
              if (showingDetail) clearInspectorDetail();
              onSelectMode('notes');
            }}
          >
            <Layers size={14} />
            <span>笔记</span>
          </button>
        </div>
        <button
          type="button"
          className="icon-button"
          aria-label="收起伴读栏"
          title="收起伴读栏 (Esc)"
          onClick={onClose}
        >
          <X size={16} />
        </button>
      </header>

      <div className={`companion-body mode-${mode}`}>
        {mode === 'ai' ? (
          research ? (
            <CompanionAIConversation
              researchId={research.id}
              onOpenSettings={onOpenSettings}
              onToggleFullscreen={onExpandChat}
            />
          ) : (
            <AIPanel />
          )
        ) : showingDetail ? (
          <div className="companion-detail-view">
            <div className="companion-detail-bar">
              <div className="button-row">
                {!session.panel.findEvidenceFor && !session.panel.citation && session.panel.history.length > 0 && (
                  <button type="button" className="icon-button" aria-label="返回上一步" title="返回上一步"
                    onClick={() => actions.back('inspector')}><ArrowLeft size={14} /></button>
                )}
                <button type="button" className="text-button" onClick={clearInspectorDetail}>返回笔记</button>
              </div>
              {session.panel.ref && !session.panel.findEvidenceFor && !session.panel.citation && (
                <button
                  type="button"
                  className="text-button"
                  onClick={() =>
                    actions.openResource(session.panel.ref!, {
                      scope: data.scope,
                      target: 'main',
                      anchor: session.panel.anchor,
                    })
                  }
                >
                  在主区打开
                </button>
              )}
            </div>
            <div className="companion-detail-content">
              {session.panel.findEvidenceFor ? (
                <FindEvidencePanel cardId={session.panel.findEvidenceFor} />
              ) : session.panel.citation ? (
                <TraceChain {...session.panel.citation} />
              ) : session.panel.ref ? (
                renderResource(session.panel.ref, 'inspector')
              ) : null}
            </div>
          </div>
        ) : (
          <div className="companion-notes-view">
            <div className="companion-notes-toolbar">
              <div className="companion-subtabs" role="tablist" aria-label="笔记分类">
                <button
                  type="button"
                  role="tab"
                  aria-selected={notesTab === 'cards'}
                  onClick={() => onSelectNotesTab('cards')}
                >
                  卡片
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={notesTab === 'excerpts'}
                  onClick={() => onSelectNotesTab('excerpts')}
                >
                  摘录
                </button>
              </div>
              {research && (
                <div className="companion-notes-actions">
                  {notesTab === 'cards' && (
                    <button type="button" className="companion-new-card-btn" onClick={createQuickCard}>
                      <Plus size={13} />新卡片
                    </button>
                  )}
                  <button type="button" className="text-button" onClick={() => {
                    actions.openResearchView(research.id, notesTab);
                    if (window.matchMedia('(max-width: 1023px)').matches) onClose();
                  }}>
                    {notesTab === 'cards' ? '全部卡片' : '全部摘录'}<ArrowUpRight size={13}/>
                  </button>
                </div>
              )}
            </div>

            <div className="companion-notes-filters">
              {currentDoc && (
                <div className="companion-scope-toggle" role="group" aria-label="筛选范围">
                  <button
                    type="button"
                    aria-pressed={filterByDoc}
                    onClick={() => setScopeFilter('document')}
                  >
                    本篇
                  </button>
                  <button
                    type="button"
                    aria-pressed={!filterByDoc}
                    onClick={() => setScopeFilter('research')}
                  >
                    全部
                  </button>
                </div>
              )}
              <label className="companion-search-input">
                <Search size={13} />
                <input
                  aria-label="搜索笔记与摘录"
                  placeholder="筛选笔记…"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </label>
            </div>

            <div className="companion-notes-scroll">
              {notesTab === 'cards' ? (
                filteredCards.length > 0 ? (
                  <div className="companion-card-list">
                    {filteredCards.map((card) => (
                      <article key={card.id} className="companion-card-item">
                      <button
                        type="button"
                        className="companion-card-edit"
                        aria-label={`编辑卡片：${card.title}`}
                        onClick={() =>
                          actions.openResource(
                            { kind: 'card', id: card.id },
                            { scope: data.scope, target: 'inspector' },
                          )
                        }
                      >
                        <strong>{card.title || '未命名卡片'}</strong>
                        <p>{card.body ? card.body.slice(0, 100) : '点击记录你的理解与观点…'}</p>
                        <small>
                          <BookOpen size={11} />
                          <span>
                            {card.evidenceIds.length > 0
                              ? `${card.evidenceIds.length} 处原文依据`
                              : '自由笔记'}
                          </span>
                          {card.needsReview && <em>待核查</em>}
                        </small>
                      </button>
                      <CardConnections card={card} uses={uses?.get(card.id)}/>
                      </article>
                    ))}
                  </div>
                ) : (
                  <div className="empty-state compact">
                    <Layers size={22} />
                    <p>{query ? '没有匹配的卡片' : '阅读时划词可一键生成带页码的观点卡片'}</p>
                  </div>
                )
              ) : (
                query && !filteredEvidenceIds.length ? <p className="search-no-results">没有匹配的摘录</p> : <EvidenceList
                  evidenceIds={filteredEvidenceIds}
                  documentId={filterByDoc ? activeDocumentId : undefined}
                  target="main"
                  heading=""
                  showNote
                />
              )}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
