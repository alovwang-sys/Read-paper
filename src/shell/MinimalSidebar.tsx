import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  MessageSquare,
  Network,
  NotebookPen,
  PanelLeftClose,
  Plus,
  Search,
  Settings2,
} from 'lucide-react';
import type { PaperDocument, Research, ResearchViewId, ResourceRef, WorkspaceViewRef } from '../domain/types';
import { hasFullText } from '../domain/knowledge';
import { researchOutputs } from '../domain/research-order';
import { getActiveConversation, resourceTitle, useWorkspace } from '../services/workspace';
import { createResearchConversation, researchConversationLists } from '../services/research-agent';
import { openAddSource } from '../features/library/AddSourceDialog';
import { startResourceDrag } from '../features/library/ResourceOpenMenu';
import { ResearchDirectory } from '../features/research/ResearchDirectory';
import { ProjectFileStatus } from '../features/research/ProjectFileStatus';

type SubSection = 'conversations' | 'sources' | 'outputs';

function preview<T>(items: T[], limit: number, current?: T) {
  const first = items.slice(0, limit);
  if (current && !first.includes(current)) first[limit - 1] = current;
  return first;
}

function ProjectGroup({ id, name, open, toggle, onOpen, action, selected, children }: {
  id: SubSection;
  name: string;
  open: boolean;
  toggle: () => void;
  onOpen: () => void;
  action: ReactNode;
  selected: boolean;
  children: ReactNode;
}) {
  return <section className="codex-sub-section" data-section={id} aria-label={name}>
    <div className="codex-sub-label">
      <button className="codex-dir-chevron" aria-expanded={open} aria-label={`${open ? '收起' : '展开'}${name}列表`} onClick={toggle}>
        {open ? <ChevronDown size={13}/> : <ChevronRight size={13}/>}
      </button>
      <button className="project-group-name" aria-current={selected ? 'true' : undefined}
        title={id === 'conversations' ? '继续研究对话' : '打开全部' + name} onClick={onOpen}>{name}</button>
      {action}
    </div>
    {open && <div className="minimal-paper-list">{children}</div>}
  </section>;
}

function NewOutput({ onCreate }: { onCreate: (kind: 'draft' | 'board') => void }) {
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    // Closing on blur shifts the list before a pointer click can reach its row.
    function dismiss(event: MouseEvent) {
      if (!container.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener('click', dismiss, true);
    return () => document.removeEventListener('click', dismiss, true);
  }, [open]);
  function create(kind: 'draft' | 'board') {
    setOpen(false);
    onCreate(kind);
  }
  return <div ref={container} className="project-create" onKeyDown={event => {
    if (open && event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
    }
  }}>
    <button ref={trigger} className="icon-button minimal-group-action" aria-label="新建研究成果" title="新建研究成果"
      aria-expanded={open} onClick={event => { event.currentTarget.focus(); setOpen(!open); }}><Plus size={15}/></button>
    {open && <div className="output-choices" role="group" aria-label="选择成果类型">
      <button onClick={() => create('draft')}><NotebookPen size={14}/>新建文稿</button>
      <button onClick={() => create('board')}><Network size={14}/>新建白板</button>
    </div>}
  </div>;
}

type Props = {
  research?: Research;
  active: WorkspaceViewRef;
  chatFocus: boolean;
  narrow: boolean;
  saveStatus: 'dirty' | 'saving' | 'saved' | 'error';
  onCollapse: () => void;
  onSwitchResearch: (id: string) => void;
  onNewResearch: () => void;
  onOpenSearch: () => void;
  onOpenSettings: () => void;
  onNavigateView: (view: ResearchViewId, researchId?: string) => void;
  onOpenResource: (ref: ResourceRef) => void;
  onSelectConversation: (researchId: string, conversationId: string) => void;
  onStartResourceDrag: () => void;
  onOpenLibrary: () => void;
};

function statusTone(doc: PaperDocument): string {
  if (doc.readingStatus === 'reading') return 'is-reading';
  if (doc.readingStatus === 'read' || doc.readingStatus === 'skimmed') return 'is-done';
  return 'is-unread';
}

export function MinimalSidebar({
  research,
  active,
  chatFocus,
  narrow,
  saveStatus,
  onCollapse,
  onSwitchResearch,
  onNewResearch,
  onOpenSearch,
  onOpenSettings,
  onNavigateView,
  onOpenResource,
  onSelectConversation,
  onStartResourceDrag,
  onOpenLibrary,
}: Props) {
  const { data, session, actions } = useWorkspace();
  const researches = Object.values(data.researches);
  const [showAll, setShowAll] = useState<Record<string, boolean>>({});
  const [collapsedProject, setCollapsedProject] = useState<string>();
  const [collapsedSections, setCollapsedSections] = useState<Record<string, boolean>>({});

  const chats = research ? researchConversationLists(data, research.id).main : [];
  const activeChatId = research && getActiveConversation(data, research.id)?.id;
  const currentChat = chats.find(chat => chat.id === activeChatId) ?? chats[0];
  const chatVisible = !!currentChat && (chatFocus || (session.panel.open && session.panel.mode === 'ai')) && activeChatId === currentChat.id;
  const documents = research?.documentIds.map(id => data.documents[id]).filter(Boolean) ?? [];
  const outputs = research ? researchOutputs(data, research.id) : [];
  const shownChats = research && showAll[research.id] ? chats : preview(chats, 4, currentChat);
  const shownDocuments = preview(documents, 3, documents.find(doc => active.kind === 'document' && active.id === doc.id));
  const shownOutputs = preview(outputs, 3, outputs.find(ref => active.kind === ref.kind && active.id === ref.id));

  function isOpen(section: SubSection) {
    return !collapsedSections[`${research?.id}:${section}`];
  }
  function toggle(section: SubSection) {
    const key = `${research?.id}:${section}`;
    setCollapsedSections(prev => ({ ...prev, [key]: !prev[key] }));
  }
  function reveal(section: SubSection) {
    if (!isOpen(section)) toggle(section);
  }
  function createConversation() {
    if (!research) return;
    reveal('conversations');
    const id = createResearchConversation(research.id, 'model', { navigate: false });
    onSelectConversation(research.id, id);
  }
  function resourceRow(ref: { kind: 'document' | 'draft' | 'board'; id: string }) {
    const doc = ref.kind === 'document' ? data.documents[ref.id] : undefined;
    const title = resourceTitle(data, ref) || '未命名';
    const selected = !chatFocus && active.kind === ref.kind && active.id === ref.id;
    return <button key={ref.kind + ':' + ref.id} draggable
      className={`minimal-nav-item is-draggable ${selected ? 'active' : ''}`}
      aria-current={selected ? 'page' : undefined} title={title}
      onDragStart={event => { onStartResourceDrag(); startResourceDrag(event, ref, data.scope); }}
      onClick={() => onOpenResource(ref)}>
      {doc ? <span className={`minimal-status-dot ${statusTone(doc)}`} aria-hidden="true"/>
        : ref.kind === 'draft' ? <NotebookPen className="output-icon" size={14}/> : <Network className="output-icon board" size={14}/>}
      <span className="minimal-item-label">{title}</span>
      {doc && !hasFullText(doc) && <span className="minimal-item-tag">无全文</span>}
    </button>;
  }

  return (
    <div className="minimal-sidebar-inner">
      <div className="minimal-brand-row">
        <span className="minimal-brand-mark" aria-hidden="true">
          <BookOpen size={15} />
        </span>
        <strong className="minimal-brand-title">Papertrail</strong>
        <button
          type="button"
          className="icon-button minimal-collapse-btn"
          aria-label="收起左栏"
          title="收起左栏"
          onClick={onCollapse}
        >
          <PanelLeftClose size={16} />
        </button>
      </div>

      <div className="minimal-quick-row">
        <button type="button" className="minimal-search-bar" onClick={onOpenSearch} aria-label="全局搜索">
          <Search size={14} />
          <span>搜索文献与笔记…</span>
          {!narrow && <kbd>⌘K</kbd>}
        </button>
      </div>

      <nav className="minimal-nav" aria-label="研究目录">
        <section className="minimal-nav-group" aria-label="研究目录列表">
          <div className="minimal-group-header">
            <span className="minimal-group-title static">研究目录</span>
            <button
              type="button"
              className="icon-button minimal-group-action"
              aria-label="新建研究"
              title="新建研究目录"
              onClick={onNewResearch}
            >
              <Plus size={14} />
            </button>
          </div>

          {researches.length > 0 ? (
            <div className="codex-dir-list">
              {researches.map(item => {
                const isActive = research?.id === item.id;
                const expanded = isActive && collapsedProject !== item.id;
                const title = item.title.trim() || '未命名研究';
                const home = isActive && !chatFocus && active.kind === 'researchView' && active.id === 'home';
                return <div key={item.id} className={`codex-dir-node ${expanded ? 'is-expanded' : ''}`} data-research-id={item.id}>
                  <div className={`codex-dir-header ${isActive ? 'is-active' : ''}`}>
                    <button className="codex-dir-chevron" aria-expanded={expanded} aria-label={`${expanded ? '收起' : '展开'}项目：${title}`}
                      onClick={() => {
                        setCollapsedProject(expanded ? item.id : undefined);
                        if (!isActive) onSwitchResearch(item.id);
                      }}>
                      {expanded ? <ChevronDown size={14}/> : <ChevronRight size={14}/>}
                    </button>
                    <button className="codex-dir-trigger" aria-current={home ? 'page' : undefined}
                      title={`打开研究主页 · ${title}${item.directory?.path ? '\n' + item.directory.path : ''}`}
                      onClick={() => { setCollapsedProject(undefined); onNavigateView('home', item.id); }}>
                      <span className="codex-dir-folder">{expanded ? <FolderOpen size={15}/> : <Folder size={15}/>}</span>
                      <span className="minimal-item-label">{title}</span>
                    </button>
                    <ResearchDirectory researchId={item.id} settings />
                  </div>
                  {expanded && <div className="codex-dir-children">
                    <ProjectGroup name="对话" id="conversations" open={isOpen('conversations')}
                      toggle={() => toggle('conversations')} selected={chatVisible}
                      onOpen={() => {
                        reveal('conversations');
                        if (currentChat) onSelectConversation(item.id, currentChat.id);
                      }}
                      action={<button className="icon-button minimal-group-action" aria-label="新建对话" title="新建对话"
                        onClick={createConversation}><Plus size={15}/></button>}>
                      {shownChats.map(chat => {
                        const selected = chatVisible && currentChat?.id === chat.id;
                        const label = chat.title?.trim() || '新对话';
                        return <button key={chat.id} className={`minimal-nav-item ${selected ? 'active' : ''}`}
                          title={label} aria-label={`打开会话：${label}`} aria-current={selected ? 'true' : undefined}
                          onClick={() => onSelectConversation(item.id, chat.id)}>
                          <MessageSquare size={13}/><span className="minimal-item-label">{label}</span>
                        </button>;
                      })}
                      {!chats.length && <button className="minimal-more-link" onClick={createConversation}>开始第一段对话</button>}
                      {chats.length > 4 && <button className="minimal-more-link" aria-expanded={!!showAll[item.id]}
                        onClick={() => setShowAll(prev => ({ ...prev, [item.id]: !prev[item.id] }))}>
                        {showAll[item.id] ? '收起较早对话' : '查看全部对话'}
                      </button>}
                    </ProjectGroup>

                    <ProjectGroup name="资料" id="sources" open={isOpen('sources')} toggle={() => toggle('sources')}
                      selected={!chatFocus && active.kind === 'researchView' && active.id === 'sources'}
                      onOpen={() => onNavigateView('sources')}
                      action={<button className="icon-button minimal-group-action" aria-label="添加资料" title="添加资料"
                        onClick={() => { reveal('sources'); openAddSource({ scope: data.scope }); }}><Plus size={15}/></button>}>
                      {shownDocuments.map(doc => resourceRow({ kind: 'document', id: doc.id }))}
                      {!documents.length && <button className="minimal-more-link" onClick={() => openAddSource({ scope: data.scope })}>导入第一篇论文</button>}
                      {documents.length > 3 && <button className="minimal-more-link" onClick={() => onNavigateView('sources')}>查看全部资料</button>}
                    </ProjectGroup>

                    <ProjectGroup name="研究成果" id="outputs" open={isOpen('outputs')} toggle={() => toggle('outputs')}
                      selected={!chatFocus && active.kind === 'researchView' && ['outputs', 'boards', 'drafts'].includes(active.id)}
                      onOpen={() => onNavigateView('outputs')}
                      action={<NewOutput onCreate={kind => {
                        reveal('outputs');
                        onOpenResource({ kind, id: actions.createWritingResource(item.id, kind) });
                      }}/>}>
                      {shownOutputs.map(resourceRow)}
                      {!outputs.length && <button className="minimal-more-link" onClick={() => onNavigateView('outputs')}>创建文稿或白板</button>}
                      {outputs.length > 3 && <button className="minimal-more-link" onClick={() => onNavigateView('outputs')}>查看全部成果</button>}
                    </ProjectGroup>
                  </div>}
                </div>;
              })}
            </div>
          ) : (
            <button type="button" className="minimal-empty-cta" onClick={onNewResearch}>
              <Plus size={14} />
              <span>创建第一个研究目录</span>
            </button>
          )}
        </section>
      </nav>

      <div className="minimal-sidebar-footer">
        {research?.directory && (
          <ProjectFileStatus
            key={`${research.id}:${actions.getGeneration()}`}
            researchId={research.id}
            compact
          />
        )}
        <div className="minimal-footer-actions">
          <button
            type="button"
            className={`minimal-footer-btn ${data.scope.kind === 'library' ? 'active' : ''}`}
            onClick={onOpenLibrary}
          >
            <FolderOpen size={14} />
            <span>资料库</span>
          </button>
          <button type="button" className="minimal-footer-btn" onClick={onOpenSettings}>
            <Settings2 size={14} />
            <span>设置 · AI</span>
            {saveStatus !== 'saved' && (
              <span
                className={`status-dot ${saveStatus === 'error' ? 'error' : ''}`}
                title={saveStatus === 'error' ? '保存失败' : '正在保存'}
              />
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
