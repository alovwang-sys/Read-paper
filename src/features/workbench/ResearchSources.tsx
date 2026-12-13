import { useRef, useState } from 'react';
import { ChevronDown, Library, Search, X } from 'lucide-react';
import { hasFullText } from '../../domain/knowledge';
import { RESEARCH_SOURCE_LIMIT, researchSourceIds } from '../../domain/research-agent';
import type { Conversation } from '../../domain/types';
import { useWorkspace } from '../../services/workspace';

export function ResearchSources({ conversation }: { conversation: Conversation }) {
  const { data, session, actions } = useWorkspace();
  const research = data.researches[conversation.researchId];
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState('');
  const [pending, setPending] = useState<string[]>();
  const focus = conversation.researchFocus?.ref;
  const priority = focus?.kind === 'document' ? focus.id : undefined;
  const active = session.active.kind === 'document' && research.documentIds.includes(session.active.id) ? session.active.id : undefined;
  const included = researchSourceIds(research.documentIds, priority, conversation.sourceDocumentIds);
  const checked = researchSourceIds(research.documentIds, priority, pending);
  const valid = (id: string) => !!data.documents[id] && research.documentIds.includes(id);
  const historyCount = conversation.requestIds.filter(id => {
    const request = data.requests[id];
    return request?.researchRun && request.status === 'done' && !request.validationError && !request.superseded;
  }).length;
  const label = !included.every(valid) ? '资料已缺失，重新选择' : !included.length ? '不附资料'
    : conversation.sourceDocumentIds ? `已选 ${included.length} 份资料` : `默认 · ${included.length} 份资料`;
  const needle = query.trim().toLowerCase();

  return <div className="research-source-control">
    <button type="button" aria-label="选择对话资料" aria-haspopup="dialog" onClick={() => {
      setQuery('');
      setPending(conversation.sourceDocumentIds?.filter(valid));
      dialog.current?.showModal();
    }}><Library size={14}/>{label}<ChevronDown size={13}/></button>
    <small>{historyCount ? `含 ${historyCount} 轮历史` : '无历史消息'}</small>
    <dialog ref={dialog} className="source-range" aria-label="选择对话资料" onKeyDown={event => event.stopPropagation()}>
      <header><h2>选择对话资料</h2>
        <button className="icon-button" aria-label="取消选择" onClick={() => dialog.current?.close()}><X size={16}/></button>
      </header>
      <p>选择会保留在本会话。每份 PDF 最多取前 24 页，正文合计最多 16 万字符。调整范围不会删除前面的对话或单独附上的内容。</p>
      <div className="range-options">
        <button aria-pressed={pending === undefined} onClick={() => setPending(undefined)}>默认前 {RESEARCH_SOURCE_LIMIT} 份</button>
        {active && <button aria-pressed={pending?.length === 1 && pending[0] === active} onClick={() => setPending([active])}>仅当前论文</button>}
        <button aria-pressed={pending?.length === 0} onClick={() => setPending([])}>清空</button>
      </div>
      <label className="search-input"><Search size={15}/><input aria-label="查找对话资料" value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索标题或作者"/></label>
      <div className="range-list">
        {research.documentIds.map(id => data.documents[id]).filter(doc => doc && `${doc.title} ${doc.authors}`.toLowerCase().includes(needle)).map(doc => {
          const selected = checked.includes(doc.id);
          return <label key={doc.id}>
            <input type="checkbox" checked={selected} disabled={!selected && checked.length >= RESEARCH_SOURCE_LIMIT}
              onChange={() => setPending(selected ? checked.filter(id => id !== doc.id) : [...checked, doc.id])}/>
            <span>{doc.title}</span><small>{hasFullText(doc) ? `PDF · ${doc.pageCount} 页` : doc.abstract?.text || doc.discovery?.abstract ? '仅摘要' : '仅题录'}</small>
          </label>;
        })}
        <p className="range-empty">{needle ? '没有匹配的资料' : '本研究还没有资料'}</p>
      </div>
      <footer><small>已选 {checked.length} / {RESEARCH_SOURCE_LIMIT} 份</small>
        <button className="primary" onClick={() => {
          actions.updateData(next => {
            const owner = next.conversations[conversation.id];
            if (pending === undefined) delete owner.sourceDocumentIds;
            else owner.sourceDocumentIds = [...pending];
          });
          dialog.current?.close();
        }}>确认范围</button>
      </footer>
    </dialog>
  </div>;
}
