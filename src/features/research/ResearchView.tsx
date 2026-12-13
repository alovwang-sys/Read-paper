import { ArrowUpRight, BookOpen, ChevronRight, FileText, Layers, Network, NotebookPen, Quote, Sparkles, Target } from 'lucide-react';
import type { ResourceRef } from '../../domain/types';
import { conclusionIssues, hasFullText, researchEvidence, type ConclusionIssue } from '../../domain/knowledge';
import { resourceExists, resourceTitle, usePaneViewState, useWorkspace, validateEvidence } from '../../services/workspace';
import { prepareResearchQuestion } from '../../services/research-agent';
import { openAddSource } from '../library/AddSourceDialog';
import { ResourceOpenMenu, startResourceDrag } from '../library/ResourceOpenMenu';
import './research.css';

const icons = { document: BookOpen, card: Layers, draft: NotebookPen, board: Network, research: Target };

export function ResearchView({ researchId }: { researchId: string }) {
  const { data, actions } = useWorkspace();
  const [expanded, setExpanded] = usePaneViewState<string>('paperTrail', '');
  const research = data.researches[researchId], session = data.sessions[researchId];
  if (!research || !session) return <div className="empty-state">研究已缺失，请切换研究。</div>;
  const scope = { kind: 'research' as const, researchId };
  const issues = conclusionIssues(data, researchId);
  const drafts = Object.values(data.drafts).filter(draft => draft.researchId === researchId);
  const hasWriting = drafts.some(draft => draft.body.trim());
  const excerpts = researchEvidence(data, researchId).filter(item => !item.dismissed);
  const cards = research.cardIds.map(id => data.cards[id]).filter(Boolean);
  const documents = research.documentIds.map(id => data.documents[id]).filter(Boolean);
  const recent = (session.recentItems ?? session.openItems.slice().reverse())
    .filter(ref => ref.kind !== 'research' && resourceExists(data, ref)).slice(0, 3);
  const continuing: ResourceRef[] = recent.length ? recent : [
    ...documents.filter(doc => doc.readingStatus === 'reading').slice(0, 1).map(doc => ({ kind: 'document' as const, id: doc.id })),
    ...drafts.slice(0, 1).map(d => ({ kind: 'draft' as const, id: d.id })),
    ...Object.values(data.boards).filter(b => b.researchId === researchId).slice(0, 1).map(b => ({ kind: 'board' as const, id: b.id })),
  ];
  const activities = [
    ...cards.filter(c => c.evidenceUpdatedAt).map(c => ({ id: c.id, date: c.evidenceUpdatedAt!, text: `补依据 · ${c.title}`, ref: { kind: 'card' as const, id: c.id }, evidenceId: undefined })),
    ...excerpts.filter(e => e.createdAt).map(e => ({ id: e.id, date: e.createdAt!, text: `摘录 · ${data.documents[e.documentId]?.title}`, ref: { kind: 'document' as const, id: e.documentId }, evidenceId: e.id })),
    ...documents.filter(d => d.updatedAt).map(d => ({ id: d.id, date: d.updatedAt!, text: `${d.readingStatus === 'read' ? '读完' : d.readingStatus === 'skimmed' ? '略读过' : '收录资料'} · ${d.title}`, ref: { kind: 'document' as const, id: d.id }, evidenceId: undefined })),
  ].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 8);
  function openItem(ref: ResourceRef, evidenceId?: string, target: 'main' | 'inspector' = 'main') {
    try {
      if (evidenceId) validateEvidence(data, [evidenceId]);
      actions.openResource(ref, { scope, target, anchor: evidenceId ? { evidenceId } : undefined });
    } catch (error) {
      actions.notice((error as Error).message);
    }
  }
  function resolve(issue: ConclusionIssue) {
    const id = issue.cardId;
    if (!id || !research.cardIds.includes(id) || !data.cards[id] || issue.kind === 'missing-citation' || issue.kind === 'invalid-citation') {
      actions.openResource({ kind: 'draft', id: issue.draftId }, { scope, target: 'main',
        anchor: issue.kind === 'invalid-citation' ? { citationNumber: issue.citationNumber } : undefined });
    }
    if (!id || !research.cardIds.includes(id) || !data.cards[id]) return;
    if (issue.kind === 'no-evidence') actions.findEvidence(id);
    else actions.openResource({ kind: 'card', id }, { scope, target: 'inspector' });
  }
  const question = research.question.trim();
  return <div className="overview page-content research-overview">
    <h1>{research.title}</h1>
    <section className="research-question">
      <label><span><Target size={15}/>核心研究问题</span>
        <textarea aria-label="核心研究问题" rows={2} placeholder="用一句话写下你想弄清楚的问题…"
          value={research.question} onChange={event => actions.updateData(next => { next.researches[researchId].question = event.target.value; })}/>
      </label>
      <div className="research-question-actions">
        <button className="primary" disabled={!question} onClick={() => prepareResearchQuestion(researchId,
          `围绕「${question}」，列出三个可以验证的子问题，说明分别需要什么证据，并建议从哪里开始阅读。`)}>
          <Sparkles size={14}/>用 AI 拆解问题
        </button>
        <button className="text-button" onClick={() => actions.openResearchView(researchId, 'excerpts')}>查看摘录 <ArrowUpRight size={14}/></button>
      </div>
    </section>
    {!documents.length && <section className="research-empty">
      <BookOpen size={22}/><div><h2>添加第一篇论文</h2><p>导入 PDF，或先收下 DOI、arXiv 编号和链接。</p></div>
      <button className="button" onClick={() => openAddSource({ scope })}>添加资料</button>
    </section>}
    {!!continuing.length && <section>
      <div className="section-title"><h2>接着上次</h2></div>
      <div className="continue-list">{continuing.map(ref => {
        const Icon = icons[ref.kind];
        const detail = ref.kind === 'document' ? hasFullText(data.documents[ref.id])
          ? `PDF 第 ${(session.readers[`main:${ref.id}`]?.pageIndex ?? 0) + 1} 页` : '文献信息'
          : ref.kind === 'draft' ? '文稿' : ref.kind === 'card' ? '观点卡片' : '白板';
        return <article key={ref.kind + ref.id} draggable onDragStart={event => startResourceDrag(event, ref, scope)}>
          <button onClick={() => openItem(ref)} title={resourceTitle(data, ref)}>
            <small data-kind={ref.kind}><Icon size={15}/>{detail}</small><strong>{resourceTitle(data, ref)}</strong>
          </button>
          <ResourceOpenMenu resource={ref} scope={scope}/>
        </article>;
      })}</div>
    </section>}
    <section aria-label="结论站得住吗">
      <div className="section-title"><h2>文稿核查</h2><button className="text-button" onClick={() => actions.openResearchView(researchId, 'outputs')}>全部成果 <ChevronRight size={13}/></button></div>
      {issues.length ? <div className="conclusion-issues">{issues.map((issue, i) =>
        <article className="conclusion-issue" key={i}>
          <div><strong>{issue.message}</strong><small>来自《{data.drafts[issue.draftId]?.title}》</small></div>
          <button className="button" onClick={() => resolve(issue)}>
            {issue.kind === 'no-evidence' && issue.cardId && data.cards[issue.cardId] ? '找依据' : issue.kind === 'needs-review' ? '去核对' : issue.kind === 'missing-citation' ? '补引用' : '打开文稿'}
          </button>
        </article>)}</div> : <p className="muted">{hasWriting ? '暂未发现引用编号或关联卡片的问题。请对照原文核实结论。' : '在文稿中使用卡片后，这里会提示缺少依据或待核查的观点。'}</p>}
    </section>
    {!!documents.length && <section aria-label="论文与观点">
      <div className="section-title"><h2>论文与观点</h2>
        <button className="text-button" onClick={() => actions.openResearchView(researchId, 'sources')}>全部资料 <ChevronRight size={13}/></button>
      </div>
      <div className="paper-trails">{documents.slice(0, 6).map(doc => {
        const items = excerpts.filter(item => item.documentId === doc.id);
        const linked = cards.filter(card => card.evidenceIds.some(id => data.evidence[id]?.documentId === doc.id));
        const open = expanded === doc.id;
        return <article key={doc.id}>
          <div className="trail-row">
            <button title={doc.title} onClick={() => actions.openResource({ kind: 'document', id: doc.id }, { scope, target: 'main' })}>
              <FileText size={16}/><strong>{doc.title}</strong>
            </button>
            <button disabled={!items.length && !linked.length} aria-expanded={open} aria-label={`查看摘录与卡片：${doc.title}`} onClick={() => setExpanded(open ? '' : doc.id)}>
              {items.length} 摘录 · {linked.length} 卡片 <ChevronRight size={14}/>
            </button>
          </div>
          {open && <div className="trail-links">
            {items.map(item => <button key={item.id} onClick={() => openItem({ kind: 'document', id: doc.id }, item.id, 'inspector')}>
              <Quote size={13}/>第 {item.pageIndex + 1} 页 · <span>{item.quote || '区域摘录'}</span>
            </button>)}
            {linked.map(card => <button key={card.id} onClick={() => actions.openResource({ kind: 'card', id: card.id }, { scope, target: 'inspector' })}>
              <Layers size={13}/><span>{card.title}</span>{card.needsReview && <small>待核查</small>}
            </button>)}
          </div>}
        </article>;
      })}</div>
    </section>}
    {!!activities.length && <section><div className="section-title"><h2>最近动态</h2></div>
      <div className="recent-activity">{activities.map(activity =>
        <button className="paper-row" key={activity.id} onClick={() => openItem(activity.ref, activity.evidenceId)}>
          <span>{activity.text}</span><time className="muted" dateTime={activity.date}>{new Date(activity.date).toLocaleString('zh-CN')}</time>
        </button>)}</div>
    </section>}
  </div>;
}
