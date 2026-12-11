import { Component, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  ArrowLeft,
  BookOpen,
  Check,
  ChevronRight,
  FileText,
  Layers,
  Menu,
  Network,
  Plus,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import type { ReaderTarget, ResearchViewId, ResourceRef } from '../domain/types';
import {
  getActiveConversation,
  resourceExists,
  resourceTitle,
  scopeKey,
  useWorkspace,
  workspace,
} from '../services/workspace';
import { ResearchView } from '../features/research/ResearchView';
import { CreateResearchDialog } from '../features/research/CreateResearchDialog';
import { PendingResearchRecovery } from '../features/research/PendingResearchRecovery';
import { LibraryView } from '../features/library/LibraryView';
import { SourcesView } from '../features/library/SourcesView';
import { DocumentDetail } from '../features/library/DocumentDetail';
import { ResourceOpenMenu } from '../features/library/ResourceOpenMenu';
import { SourcePreview } from '../features/library/SourcePreview';
import { AddSourceDialog, openAddSource, SourceDropZone } from '../features/library/AddSourceDialog';
import { ResourceListView } from '../features/research/ResourceListView';
import { CardsView } from '../features/cards/CardsView';
import { ExcerptsView } from '../features/evidence/ExcerptsView';
import { hasFullText } from '../domain/knowledge';
import { PdfReader } from '../features/reader/PdfReader';
import { CardEditor } from '../features/cards/CardEditor';
import { BoardView } from '../features/board/BoardView';
import { WritingView } from '../features/writing/WritingView';
import { WorkspaceSplit } from './WorkspaceSplit';
import { paneGroups } from '../services/panes';
import { DesktopWindowControls } from './DesktopWindowControls';
import { researchViews } from './ResearchNavigation';
import { MinimalSidebar } from './MinimalSidebar';
import { CompanionAIConversation, CompanionPanel } from './CompanionPanel';
import { BackupControls } from '../features/settings/BackupControls';
import { AISettingsForm } from '../features/settings/AISettingsForm';
import './workbench-shell.css';
import './minimal-reader.css';

function ResourceIcon({ kind, size = 16 }: { kind: string; size?: number }) {
  const Icon =
    kind === 'document'
      ? BookOpen
      : kind === 'board' || kind === 'research'
        ? Network
        : kind === 'card'
          ? Layers
          : FileText;
  return <Icon size={size} />;
}

class ErrorBoundary extends Component<{ children: ReactNode }, { error?: string }> {
  state: { error?: string } = {};
  static getDerivedStateFromError(error: Error) {
    return { error: error.message };
  }
  render() {
    return this.state.error ? (
      <div className="empty-state" role="alert">
        <h3>此视图暂时无法打开</h3>
        <p>{this.state.error}</p>
        <button className="button" onClick={() => this.setState({ error: undefined })}>
          重试视图
        </button>
      </div>
    ) : (
      this.props.children
    );
  }
}

export function App() {
  const {
    data,
    session,
    research,
    loaded,
    loadError,
    saveStatus,
    saveError,
    notice,
    actions,
  } = useWorkspace();

  const [narrow, setNarrow] = useState(window.innerWidth <= 1024);
  const [navigationOpen, setNavigationOpen] = useState(false);
  const [chatFocus, setChatFocus] = useState(false);
  const [dialog, setDialog] = useState<'new' | 'search' | 'settings' | null>(null);
  const [search, setSearch] = useState('');
  const lastFocus = useRef<HTMLElement | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const navigationTrigger = useRef<HTMLElement | null>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const inspectorRef = useRef<HTMLElement>(null);

  useEffect(() => window.papertrailDesktop?.onOpenStorage(() => setDialog('settings')), []);

  const active = session.active;
  const sidebarWidth =
    typeof data.sidebarWidth === 'number' && Number.isFinite(data.sidebarWidth)
      ? Math.max(210, data.sidebarWidth)
      : 236;
  const panelOpen = session.panel.open && !chatFocus;
  const companionMode: 'ai' | 'notes' = session.panel.mode === 'ai' ? 'ai' : 'notes';
  const notesTab: 'cards' | 'excerpts' =
    session.panel.mode === 'excerpts' ? 'excerpts' : 'cards';
  const currentConversation = research ? getActiveConversation(data, research.id) : undefined;

  const activeTitle = chatFocus
    ? currentConversation?.title?.trim() || '研究对话'
    : active.kind === 'sourcePreview'
      ? '资料预览'
      : active.kind === 'researchView'
        ? researchViews.find((item) => item.id === active.id)?.name ?? '研究总览'
        : active.kind === 'collection'
          ? '资料库'
          : resourceTitle(data, active);

  const [columnBounds, setColumnBounds] = useState({
    left: 236,
    leftMaximum: window.innerWidth - 360,
    right: 380,
    rightMaximum: window.innerWidth - 520,
  });

  function mainMinimum() {
    return Math.min(520, window.innerWidth - (window.innerWidth > 1024 ? 210 : 0) - 320);
  }
  function sidebarMaximum() {
    return Math.max(
      210,
      window.innerWidth - mainMinimum() - (inspectorRef.current?.getBoundingClientRect().width ?? 0),
    );
  }
  function panelMinimum() {
    return 320;
  }
  function panelMaximum() {
    const left = window.innerWidth > 1024 ? (sidebarRef.current?.getBoundingClientRect().width ?? 0) : 0;
    return Math.max(
      panelMinimum(),
      window.innerWidth - (window.innerWidth >= 1024 ? left + mainMinimum() : 40),
    );
  }

  useEffect(() => {
    const element = sidebarRef.current;
    if (!element) return;
    const measure = () => {
      const next = {
        left: Math.round(element.getBoundingClientRect().width),
        leftMaximum: Math.round(sidebarMaximum()),
        right: Math.round(inspectorRef.current?.getBoundingClientRect().width ?? 0),
        rightMaximum: Math.round(panelMaximum()),
      };
      setColumnBounds((before) =>
        before.left === next.left &&
        before.leftMaximum === next.leftMaximum &&
        before.right === next.right &&
        before.rightMaximum === next.rightMaximum
          ? before
          : next,
      );
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    observer.observe(element.parentElement!);
    if (inspectorRef.current) observer.observe(inspectorRef.current);
    return () => observer.disconnect();
  }, [loaded, narrow, data.sidebarCollapsed, session.panel.open, session.panel.mode]);

  function resizeSidebar(width: number) {
    const next = Math.round(Math.max(210, Math.min(sidebarMaximum(), width)));
    if (next !== data.sidebarWidth)
      actions.updateData((state) => {
        state.sidebarWidth = next;
      });
  }

  function resizeInspector(width: number) {
    const next = Math.round(Math.max(panelMinimum(), Math.min(panelMaximum(), width)));
    if (next !== data.panelWidth)
      actions.updateData((state) => {
        state.panelWidth = next;
      });
  }

  useEffect(() => {
    void workspace.load();
  }, []);

  useEffect(() => {
    const media = window.matchMedia('(max-width: 1024px)');
    const change = () => {
      setNarrow(media.matches);
      setNavigationOpen(false);
    };
    media.addEventListener('change', change);
    return () => media.removeEventListener('change', change);
  }, []);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (document.querySelector('dialog[open]')) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        showDialog('search');
      }
      if (event.key === 'Escape') {
        if (
          event
            .composedPath()
            .some((target) => target instanceof Element && target.classList.contains('excalidraw'))
        )
          return;
        if (dialog) closeDialog();
        else if (navigationOpen) closeNavigation();
        else if (session.panel.open) actions.setPanel(session.panel.mode, false);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [dialog, navigationOpen, session.panel.mode, session.panel.open]);

  useEffect(() => {
    if (dialog) dialogRef.current?.querySelector<HTMLInputElement>('input')?.focus();
  }, [dialog]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => actions.notice(), 3500);
    return () => clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (navigationOpen) sidebarRef.current?.querySelector<HTMLElement>('button')?.focus();
  }, [navigationOpen]);

  function closeNavigation() {
    setNavigationOpen(false);
    navigationTrigger.current?.focus();
  }

  function showDialog(kind: typeof dialog) {
    lastFocus.current = document.activeElement as HTMLElement;
    setDialog(kind);
  }

  function closeDialog() {
    setDialog(null);
    lastFocus.current?.focus();
  }

  useEffect(() => {
    setChatFocus(false);
  }, [research?.id]);

  useEffect(() => {
    if (chatFocus && active.kind === 'sourcePreview') {
      setChatFocus(false);
      actions.setPanel('ai', true);
    }
  }, [active.kind, active.id, chatFocus]);

  function navigate(view: ResearchViewId) {
    setChatFocus(false);
    if (research) actions.openResearchView(research.id, view);
    if (narrow) closeNavigation();
  }

  function open(ref: ResourceRef, target: 'main' | 'inspector' = 'main') {
    if (target === 'main' && chatFocus) {
      setChatFocus(false);
      actions.setPanel('ai', true);
    }
    actions.openResource(ref, { scope: data.scope, target });
    if (narrow && target === 'main') closeNavigation();
  }

  function handleSelectConversation(researchId: string, conversationId: string) {
    if (research?.id !== researchId) actions.switchResearch(researchId);
    actions.selectConversation(researchId, conversationId, { surface: 'workbench' });
    actions.updateData((next) => {
      if (next.sessions[researchId]) next.sessions[researchId].panel.aiView = 'chat';
    });
    const readingContent =
      active.kind === 'document' ||
      active.kind === 'card' ||
      active.kind === 'draft' ||
      active.kind === 'board';
    if (readingContent && !chatFocus) {
      actions.setPanel('ai', true);
    } else {
      setChatFocus(true);
      actions.setPanel('ai', false);
    }
    if (narrow) closeNavigation();
  }

  function handleStartResourceDrag() {
    if (chatFocus) {
      setChatFocus(false);
      actions.setPanel('ai', true);
    }
  }

  function toggleCompanion(targetMode: 'ai' | 'notes') {
    if (chatFocus) {
      setChatFocus(false);
      if (targetMode === 'ai') {
        actions.setPanel('ai', true);
      } else {
        actions.setPanel(notesTab, true);
      }
      return;
    }
    if (panelOpen && companionMode === targetMode) {
      actions.setPanel(session.panel.mode, false);
      return;
    }
    if (targetMode === 'ai') {
      actions.setPanel('ai', true);
    } else {
      actions.setPanel(notesTab, true);
    }
  }

  function viewContent(
    ref: import('../domain/types').WorkspaceViewRef,
    target: ReaderTarget,
    anchor?: import('../domain/types').ResourceAnchor,
    documentInfo?: boolean,
    tab?: import('../domain/types').WorkspaceTab,
  ) {
    if (ref.kind === 'sourcePreview')
      return tab?.preview ? (
        <SourcePreview key={tab.id} {...tab.preview} scope={data.scope} />
      ) : (
        <div className="empty-state">此预览已关闭。</div>
      );
    if (ref.kind === 'collection') return <LibraryView collection={ref.id} />;
    if (ref.kind === 'researchView')
      return research ? (
        ref.id === 'home' ? (
          <ResearchView researchId={research.id} />
        ) : ref.id === 'sources' ? (
          <SourcesView researchId={research.id} />
        ) : ref.id === 'excerpts' ? (
          <ExcerptsView researchId={research.id} />
        ) : ref.id === 'cards' ? (
          <CardsView researchId={research.id} />
        ) : (
          <ResourceListView researchId={research.id} kind={ref.id === 'boards' ? 'board' : 'draft'} />
        )
      ) : (
        <div className="empty-state">请先选择研究。</div>
      );
    if (!resourceExists(data, ref))
      return (
        <div className="empty-state">
          <h3>资源已缺失</h3>
          <p>原文件或来源不在本地数据中，请重新导入或从资料库打开。</p>
        </div>
      );
    if (
      ref.kind === 'document' &&
      (!hasFullText(data.documents[ref.id]) ||
        documentInfo ||
        (target === 'main' && session.documentInfoId === ref.id))
    )
      return <DocumentDetail key={ref.id} documentId={ref.id} />;
    if (ref.kind === 'document')
      return (
        <PdfReader
          key={`${target}:${ref.id}`}
          documentId={ref.id}
          target={target}
          anchor={
            target.startsWith('view:')
              ? anchor
              : target === 'main'
                ? session.anchor
                : target === 'main-secondary'
                  ? session.mainSplit?.anchor
                  : session.panel.anchor
          }
        />
      );
    if (ref.kind === 'card') return <CardEditor cardId={ref.id} />;
    if (ref.kind === 'board') return <BoardView boardId={ref.id} />;
    if (ref.kind === 'draft') return <WritingView draftId={ref.id} />;
    return <ResearchView researchId={ref.id} />;
  }

  function resourceView(
    ref: import('../domain/types').WorkspaceViewRef,
    target: ReaderTarget,
    anchor?: import('../domain/types').ResourceAnchor,
    documentInfo?: boolean,
    tab?: import('../domain/types').WorkspaceTab,
  ) {
    return (
      <ErrorBoundary
        key={`${scopeKey(data.scope)}:${target}:${ref.kind}:${ref.id}:${documentInfo}:${actions.getGeneration()}`}
      >
        {viewContent(ref, target, anchor, documentInfo, tab)}
      </ErrorBoundary>
    );
  }

  const activeDocumentId = active.kind === 'document' ? active.id : undefined;
  const focusedPane = session.layout
    ? paneGroups(session.layout.root).find((p) => p.id === session.layout!.focusedPaneId)
    : undefined;
  const canGoBack = Boolean(focusedPane?.history?.length);
  const totalOpenTabs = session.layout
    ? paneGroups(session.layout.root).reduce((sum, pane) => sum + pane.tabs.length, 0)
    : 0;
  const canCloseCurrentView =
    !chatFocus &&
    Boolean(focusedPane?.activeTabId) &&
    ['document', 'card', 'draft', 'board', 'sourcePreview'].includes(active.kind);

  useEffect(() => {
    if (!loaded || !research || chatFocus) return;
    if (session.layout && totalOpenTabs === 0 && session.panel.open && session.panel.mode === 'ai') {
      setChatFocus(true);
      actions.setPanel('ai', false);
    }
  }, [loaded, research?.id, totalOpenTabs, session.panel.open, session.panel.mode, chatFocus]);

  function closeCurrentView() {
    if (!focusedPane?.activeTabId) return;
    const willBeEmpty = totalOpenTabs <= 1;
    actions.closePaneTab(focusedPane.id, focusedPane.activeTabId);
    if (willBeEmpty && research && session.panel.open && session.panel.mode === 'ai') {
      setChatFocus(true);
      actions.setPanel('ai', false);
    }
  }

  const allRefs: ResourceRef[] = [
    ...Object.keys(data.documents).map((id) => ({ kind: 'document' as const, id })),
    ...Object.keys(data.cards).map((id) => ({ kind: 'card' as const, id })),
    ...Object.keys(data.researches).map((id) => ({ kind: 'research' as const, id })),
    ...Object.keys(data.boards).map((id) => ({ kind: 'board' as const, id })),
    ...Object.keys(data.drafts).map((id) => ({ kind: 'draft' as const, id })),
  ];

  if (!loaded)
    return (
      <div className="loading-screen">
        <BookOpen />
        <p>正在打开 Papertrail…</p>
      </div>
    );

  if (loadError)
    return (
      <div className="loading-screen" role="alert">
        <BookOpen />
        <h2>本地资料暂时无法加载</h2>
        <p>{loadError}</p>
        <button className="button" onClick={() => void actions.load()}>
          重试加载
        </button>
      </div>
    );

  return (
    <div
      className={`app-shell minimal-reader ${data.sidebarCollapsed ? 'sidebar-collapsed' : ''} ${panelOpen ? 'panel-open' : ''} ${navigationOpen ? 'navigation-open' : ''}`}
      style={
        {
          '--panel-width': `${data.panelWidth || 380}px`,
          '--sidebar-width': `${sidebarWidth}px`,
        } as CSSProperties
      }
    >
      <PendingResearchRecovery key={workspace.getGeneration()} />
      {narrow && navigationOpen && (
        <button
          className="navigation-backdrop"
          aria-label="关闭导航抽屉"
          onClick={closeNavigation}
        />
      )}

      <aside
        className="sidebar"
        ref={sidebarRef}
        aria-label="左侧导航"
        role={narrow && navigationOpen ? 'dialog' : undefined}
        aria-modal={(narrow && navigationOpen) || undefined}
      >
        <MinimalSidebar
          research={research}
          active={active}
          chatFocus={chatFocus}
          narrow={narrow}
          saveStatus={saveStatus}
          onCollapse={() => {
            if (narrow) closeNavigation();
            else
              actions.updateData((state) => {
                state.sidebarCollapsed = true;
              });
          }}
          onSwitchResearch={(id) => {
            actions.switchResearch(id);
            if (narrow) closeNavigation();
          }}
          onNewResearch={() => showDialog('new')}
          onOpenSearch={() => showDialog('search')}
          onOpenSettings={() => showDialog('settings')}
          onNavigateView={navigate}
          onOpenResource={(ref) => open(ref, 'main')}
          onSelectConversation={handleSelectConversation}
          onStartResourceDrag={handleStartResourceDrag}
          onOpenLibrary={() => {
            setChatFocus(false);
            actions.openCollection('documents');
            if (narrow) closeNavigation();
          }}
        />
        {!narrow && !data.sidebarCollapsed && (
          <div
            className="sidebar-resize-handle"
            role="separator"
            aria-label="调整左侧宽度"
            aria-orientation="vertical"
            aria-valuemin={210}
            aria-valuemax={columnBounds.leftMaximum}
            aria-valuenow={columnBounds.left}
            title="拖动调整宽度，双击恢复默认宽度"
            tabIndex={0}
            onDoubleClick={() => resizeSidebar(236)}
            onKeyDown={(event) => {
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
              event.preventDefault();
              const width = sidebarRef.current?.getBoundingClientRect().width ?? 236;
              resizeSidebar(
                event.key === 'Home'
                  ? 210
                  : event.key === 'End'
                    ? window.innerWidth
                    : width + (event.key === 'ArrowRight' ? 10 : -10) * (event.shiftKey ? 4 : 1),
              );
            }}
            onPointerDown={(event) => {
              event.preventDefault();
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
              if (event.buttons === 1 && event.currentTarget.hasPointerCapture(event.pointerId))
                resizeSidebar(event.clientX);
            }}
          />
        )}
      </aside>

      <div className="main-column">
        <header className="workspace-header">
          <div className="breadcrumb">
            {(data.sidebarCollapsed || narrow) && (
              <button
                type="button"
                className="icon-button"
                aria-label="展开左栏"
                onClick={() => {
                  if (narrow) {
                    navigationTrigger.current = document.activeElement as HTMLElement;
                    setNavigationOpen(true);
                  } else {
                    actions.updateData((state) => {
                      state.sidebarCollapsed = false;
                    });
                  }
                }}
              >
                <Menu size={17} />
              </button>
            )}
            {(canGoBack || (chatFocus && totalOpenTabs > 0)) && (
              <button
                type="button"
                className="icon-button"
                aria-label={chatFocus ? '返回文献' : '返回上一页'}
                title={chatFocus ? '返回文献' : '返回上一页'}
                onClick={() => {
                  if (chatFocus) {
                    setChatFocus(false);
                    actions.setPanel('ai', true);
                  } else {
                    actions.back('main');
                  }
                }}
              >
                <ArrowLeft size={16} />
              </button>
            )}
            {!research && session.libraryResearchId && data.researches[session.libraryResearchId] && (
              <button
                type="button"
                className="minimal-header-subtle-btn"
                onClick={() => actions.switchResearch(session.libraryResearchId!)}
              >
                返回研究
              </button>
            )}
            <strong title={activeTitle}>{activeTitle}</strong>
            {canCloseCurrentView && (
              <button
                type="button"
                className="icon-button minimal-close-view-btn"
                aria-label="关闭当前视图"
                title="关闭当前文献/视图"
                onClick={closeCurrentView}
              >
                <X size={14} />
              </button>
            )}
          </div>

          <div className="header-actions">
            <DesktopWindowControls />
            {!chatFocus &&
              !session.sourcePreview &&
              active.kind === 'document' &&
              hasFullText(data.documents[active.id]) && (
                <button
                  type="button"
                  className="minimal-header-subtle-btn"
                  onClick={() =>
                    actions.updateData((next) => {
                      const s = next.sessions[scopeKey(next.scope)];
                      s.documentInfoId = session.documentInfoId === active.id ? undefined : active.id;
                      if (s.layout) {
                        const pane = paneGroups(s.layout.root).find(
                          (item) => item.id === s.layout!.focusedPaneId,
                        );
                        const tab = pane?.tabs.find((item) => item.id === pane.activeTabId);
                        if (tab?.ref.kind === 'document' && tab.ref.id === active.id)
                          tab.documentInfo = s.documentInfoId === active.id;
                      }
                    })
                  }
                >
                  {session.documentInfoId === active.id ? '阅读全文' : '文献信息'}
                </button>
              )}
            {research && active.kind !== 'document' && (
              <button
                type="button"
                className="minimal-header-subtle-btn"
                onClick={() => openAddSource({ scope: data.scope })}
              >
                <Plus size={14} />
                <span>添加文献</span>
              </button>
            )}
            <span
              className="save-indicator"
              data-testid="save-status"
              data-status={saveStatus}
              style={saveStatus === 'saved' ? { display: 'none' } : undefined}
            >
              {saveStatus === 'saving'
                ? '保存中…'
                : saveStatus === 'error'
                  ? '保存失败'
                  : '未保存'}
            </span>
            <div className="companion-toggle-pill" role="group" aria-label="伴读面板切换">
              <button
                type="button"
                aria-pressed={panelOpen && companionMode === 'notes'}
                onClick={() => toggleCompanion('notes')}
              >
                <Layers size={14} />
                <span>笔记</span>
              </button>
              <button
                type="button"
                aria-pressed={chatFocus || (panelOpen && companionMode === 'ai')}
                onClick={() => toggleCompanion('ai')}
              >
                <Sparkles size={14} />
                <span>AI</span>
              </button>
            </div>
          </div>
        </header>

        {saveStatus === 'error' && (
          <div className="save-error" role="alert">
            <span>{saveError}</span>
            <button className="button" onClick={() => actions.retrySave()}>
              重试保存
            </button>
          </div>
        )}

        <main aria-label="主工作区" className="main-workspace">
          {chatFocus && research ? (
            <div className="main-chat-stage">
              <CompanionAIConversation
                researchId={research.id}
                fullscreen
                onOpenSettings={() => showDialog('settings')}
                onToggleFullscreen={() => {
                  setChatFocus(false);
                  actions.setPanel('ai', true);
                }}
              />
            </div>
          ) : (
            <ErrorBoundary key={`${scopeKey(data.scope)}:${actions.getGeneration()}`}>
              <WorkspaceSplit renderResource={resourceView} />
            </ErrorBoundary>
          )}
        </main>
      </div>

      <CompanionPanel
        open={panelOpen}
        mode={companionMode}
        notesTab={notesTab}
        research={research}
        activeDocumentId={activeDocumentId}
        panelMin={panelMinimum()}
        panelMax={columnBounds.rightMaximum}
        panelWidth={columnBounds.right || data.panelWidth || 380}
        panelRef={inspectorRef}
        onResize={resizeInspector}
        onSelectMode={(mode) => {
          if (mode === 'ai') actions.setPanel('ai', true);
          else actions.setPanel(notesTab, true);
        }}
        onSelectNotesTab={(tab) => actions.setPanel(tab, true)}
        onClose={() => actions.setPanel(session.panel.mode, false)}
        onOpenSettings={() => showDialog('settings')}
        onExpandChat={() => {
          setChatFocus(true);
          actions.setPanel('ai', false);
        }}
        renderResource={(ref, target) => resourceView(ref, target)}
      />

      <AddSourceDialog />
      <SourceDropZone />

      {notice && (
        <div className="toast" role="status">
          <Check size={15} />
          {notice}
          <button
            className="icon-button"
            aria-label="关闭提示"
            onClick={() => actions.notice()}
          >
            <X size={13} />
          </button>
        </div>
      )}

      {dialog === 'new' && <CreateResearchDialog onClose={closeDialog} />}
      {dialog && dialog !== 'new' && (
        <div
          className="modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeDialog();
          }}
        >
          <div
            className="modal"
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-label={dialog === 'search' ? '全局搜索' : '存储与设置'}
          >
            <div className="modal-heading">
              <h2>{dialog === 'search' ? '搜索文献与笔记' : '设置与本地存储'}</h2>
              <button className="icon-button" aria-label="关闭弹层" onClick={closeDialog}>
                <X size={18} />
              </button>
            </div>
            {dialog === 'search' ? (
              <>
                <label className="search-input">
                  <Search size={18} />
                  <input
                    aria-label="搜索全部资料"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder="论文标题、观点卡片、研究文稿…"
                  />
                </label>
                <div className="search-results">
                  {allRefs
                    .filter((ref) =>
                      resourceTitle(data, ref).toLowerCase().includes(search.toLowerCase()),
                    )
                    .map((ref) => {
                      const owner =
                        ref.kind === 'research'
                          ? ref.id
                          : ref.kind === 'board'
                            ? data.boards[ref.id].researchId
                            : ref.kind === 'draft'
                              ? data.drafts[ref.id].researchId
                              : undefined;
                      const linked =
                        research &&
                        (ref.kind === 'document'
                          ? research.documentIds.includes(ref.id)
                          : ref.kind === 'card' && research.cardIds.includes(ref.id));
                      const targetScope = owner
                        ? { kind: 'research' as const, researchId: owner }
                        : linked
                          ? data.scope
                          : { kind: 'library' as const };
                      return (
                        <div className="search-result-row" key={`${ref.kind}:${ref.id}`}>
                          <button
                            className="search-result-open"
                            onClick={() => {
                              actions.openResource(ref, { scope: targetScope, target: 'main' });
                              closeDialog();
                            }}
                          >
                            <ResourceIcon kind={ref.kind} />
                            <span>
                              {resourceTitle(data, ref)}
                              <small>
                                {owner
                                  ? owner === research?.id
                                    ? '当前研究'
                                    : '切换研究并打开'
                                  : linked
                                    ? '当前研究'
                                    : '在资料库查看'}
                              </small>
                            </span>
                            <ChevronRight size={14} />
                          </button>
                          {scopeKey(targetScope) === scopeKey(data.scope) &&
                            ref.kind !== 'research' && (
                              <ResourceOpenMenu
                                resource={ref}
                                scope={targetScope}
                                onOpened={closeDialog}
                              />
                            )}
                        </div>
                      );
                    })}
                </div>
              </>
            ) : (
              <div className="settings-content">
                <AISettingsForm />
                <div className="settings-divider" />
                <p>
                  <span className="status-dot" /> PDF 与研究数据保存在
                  {window.papertrailDesktop ? '此应用的本地数据目录中。' : '此浏览器的本地存储中。'}
                </p>
                <BackupControls />
                <p>
                  保存状态：{saveStatus}
                  {saveError && ` · ${saveError}`}
                </p>
                <button className="button" onClick={() => actions.retrySave()}>
                  重试本地保存
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
