import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  Compass,
  FileText,
  Folder,
  FolderOpen,
  Layers,
  NotebookPen,
  PanelLeftClose,
  Plus,
  Search,
  Settings2,
} from 'lucide-react';
import type { PaperDocument, Research, ResearchViewId, ResourceRef, WorkspaceViewRef } from '../domain/types';
import { hasFullText } from '../domain/knowledge';
import { researchResourceIds } from '../domain/research-order';
import { uid, useWorkspace } from '../services/workspace';
import { openAddSource } from '../features/library/AddSourceDialog';
import { ResearchDirectory } from '../features/research/ResearchDirectory';
import { ProjectFileStatus } from '../features/research/ProjectFileStatus';

type Props = {
  research?: Research;
  active: WorkspaceViewRef;
  narrow: boolean;
  saveStatus: 'dirty' | 'saving' | 'saved' | 'error';
  onCollapse: () => void;
  onSwitchResearch: (id: string) => void;
  onNewResearch: () => void;
  onOpenSearch: () => void;
  onOpenSettings: () => void;
  onNavigateView: (view: ResearchViewId) => void;
  onOpenResource: (ref: ResourceRef) => void;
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
  narrow,
  saveStatus,
  onCollapse,
  onSwitchResearch,
  onNewResearch,
  onOpenSearch,
  onOpenSettings,
  onNavigateView,
  onOpenResource,
  onOpenLibrary,
}: Props) {
  const { data, actions } = useWorkspace();
  const researches = Object.values(data.researches);

  function createDraft(researchId: string, count: number) {
    const id = uid('draft');
    actions.updateData((next) => {
      next.drafts[id] = {
        id,
        researchId,
        title: `研究文稿 ${count + 1}`,
        body: '',
        evidenceIds: [],
        cardRefs: [],
      };
    });
    onOpenResource({ kind: 'draft', id });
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
        <button type="button" className="minimal-search-bar" onClick={onOpenSearch}>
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
              {researches.map((item) => {
                const isActive = research?.id === item.id;
                const scope = { kind: 'research' as const, researchId: item.id };
                const documents = isActive
                  ? item.documentIds.map((id) => data.documents[id]).filter(Boolean)
                  : [];
                const drafts = isActive
                  ? researchResourceIds(data, item.id, 'draft')
                      .map((id) => data.drafts[id])
                      .filter(Boolean)
                  : [];

                return (
                  <div
                    key={item.id}
                    className={`codex-dir-node ${isActive ? 'is-expanded' : ''}`}
                    data-research-id={item.id}
                  >
                    <div className={`codex-dir-header ${isActive ? 'is-active' : ''}`}>
                      <button
                        type="button"
                        className="codex-dir-trigger"
                        aria-expanded={isActive}
                        title={
                          item.directory?.path
                            ? `${item.title}\n本地目录：${item.directory.path}`
                            : item.title
                        }
                        onClick={() => onSwitchResearch(item.id)}
                      >
                        <span className="codex-dir-chevron" aria-hidden="true">
                          {isActive ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                        </span>
                        <span className="codex-dir-folder" aria-hidden="true">
                          {isActive ? <FolderOpen size={15} /> : <Folder size={15} />}
                        </span>
                        <span className="minimal-item-label">{item.title || '未命名研究'}</span>
                      </button>
                      <div className="codex-dir-actions">
                        <ResearchDirectory researchId={item.id} settings />
                        {isActive && (
                          <button
                            type="button"
                            className="icon-button minimal-group-action"
                            aria-label="添加文献"
                            title="导入 PDF 或添加文献"
                            onClick={() => openAddSource({ scope })}
                          >
                            <Plus size={13} />
                          </button>
                        )}
                      </div>
                    </div>

                    {isActive && (
                      <div className="codex-dir-children">
                        {item.directory?.path && (
                          <div className="codex-dir-path" title={item.directory.path}>
                            {item.directory.path.split(/[\\/]/).filter(Boolean).slice(-2).join('/')}
                          </div>
                        )}

                        <div className="codex-sub-section">
                          <div className="codex-sub-label">
                            <button
                              type="button"
                              className={active.kind === 'researchView' && active.id === 'sources' ? 'is-active' : ''}
                              onClick={() => onNavigateView('sources')}
                            >
                              文献
                            </button>
                          </div>
                          {documents.length > 0 ? (
                            <div className="minimal-paper-list">
                              {documents.slice(0, 8).map((doc) => {
                                const isCurrent = active.kind === 'document' && active.id === doc.id;
                                return (
                                  <button
                                    type="button"
                                    key={doc.id}
                                    className={`minimal-nav-item minimal-paper-item ${isCurrent ? 'active' : ''}`}
                                    title={doc.title}
                                    onClick={() => onOpenResource({ kind: 'document', id: doc.id })}
                                  >
                                    <span className={`minimal-status-dot ${statusTone(doc)}`} aria-hidden="true" />
                                    <span className="minimal-item-label">{doc.title}</span>
                                    {!hasFullText(doc) && <span className="minimal-item-tag">摘要</span>}
                                  </button>
                                );
                              })}
                              {documents.length > 8 && (
                                <button
                                  type="button"
                                  className="minimal-more-link"
                                  onClick={() => onNavigateView('sources')}
                                >
                                  查看全部文献…
                                </button>
                              )}
                            </div>
                          ) : (
                            <button
                              type="button"
                              className="minimal-empty-cta"
                              onClick={() => openAddSource({ scope })}
                            >
                              <Plus size={13} />
                              <span>导入第一篇论文</span>
                            </button>
                          )}
                        </div>

                        <div className="codex-sub-section">
                          <button
                            type="button"
                            className={`minimal-nav-item ${active.kind === 'researchView' && (active.id === 'cards' || active.id === 'excerpts') ? 'active' : ''}`}
                            onClick={() => onNavigateView('cards')}
                          >
                            <Layers size={14} />
                            <span className="minimal-item-label">卡片与摘录</span>
                          </button>
                          <button
                            type="button"
                            className={`minimal-nav-item ${active.kind === 'researchView' && active.id === 'home' ? 'active' : ''}`}
                            onClick={() => onNavigateView('home')}
                          >
                            <Compass size={14} />
                            <span className="minimal-item-label">研究总览</span>
                          </button>
                        </div>

                        <div className="codex-sub-section">
                          <div className="codex-sub-label">
                            <button
                              type="button"
                              className={active.kind === 'researchView' && active.id === 'drafts' ? 'is-active' : ''}
                              onClick={() => onNavigateView('drafts')}
                            >
                              文稿
                            </button>
                            <button
                              type="button"
                              className="icon-button minimal-group-action"
                              aria-label="新建文稿"
                              title="新建研究文稿"
                              onClick={() => createDraft(item.id, drafts.length)}
                            >
                              <Plus size={12} />
                            </button>
                          </div>
                          {drafts.length > 0 ? (
                            <div className="minimal-paper-list">
                              {drafts.slice(0, 5).map((draft) => {
                                const isCurrent = active.kind === 'draft' && active.id === draft.id;
                                return (
                                  <button
                                    type="button"
                                    key={draft.id}
                                    className={`minimal-nav-item ${isCurrent ? 'active' : ''}`}
                                    title={draft.title}
                                    onClick={() => onOpenResource({ kind: 'draft', id: draft.id })}
                                  >
                                    <NotebookPen size={13} />
                                    <span className="minimal-item-label">{draft.title}</span>
                                  </button>
                                );
                              })}
                            </div>
                          ) : (
                            <button
                              type="button"
                              className="minimal-empty-cta"
                              onClick={() => createDraft(item.id, 0)}
                            >
                              <FileText size={13} />
                              <span>开始写研究文稿</span>
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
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
          <ProjectFileStatus key={`${research.id}:${actions.getGeneration()}`} researchId={research.id} compact />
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
