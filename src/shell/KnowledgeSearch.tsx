import { useState } from 'react';
import { BookOpen, ChevronRight, FileText, Home, Layers, Network, Quote, Search } from 'lucide-react';
import { searchKnowledge } from '../domain/knowledge-search';
import { scopeKey, useWorkspace } from '../services/workspace';
import { ResourceOpenMenu } from '../features/library/ResourceOpenMenu';

const kinds = {
  research: ['研究', Home], document: ['资料', BookOpen], card: ['卡片', Layers],
  board: ['白板', Network], draft: ['文稿', FileText], excerpt: ['摘录', Quote],
} as const;

export function KnowledgeSearch({ onOpened }: { onOpened: () => void }) {
  const { data, research, actions } = useWorkspace();
  const [query, setQuery] = useState('');
  const [onlyCurrent, setOnlyCurrent] = useState(!!research);
  const [limit, setLimit] = useState(40);
  const matches = searchKnowledge(data, query, research?.id, onlyCurrent);
  return <div className="knowledge-search" onKeyDown={event => {
    if (event.nativeEvent.isComposing || event.altKey || event.metaKey || event.ctrlKey) return;
    const rows = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('.search-result-open')];
    if (!rows.length) return;
    const index = rows.indexOf(event.target as HTMLButtonElement);
    if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
      event.preventDefault();
      rows[0].click();
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const next = index < 0 ? (event.key === 'ArrowUp' ? rows.length - 1 : 0) : (index + (event.key === 'ArrowUp' ? -1 : 1) + rows.length) % rows.length;
      rows[next].focus();
    }
  }}>
    <label className="search-input">
      <Search size={17}/>
      <input aria-label="搜索全部资料" value={query} placeholder="搜索标题、作者、摘录、随手记或正文…"
        onChange={event => { setQuery(event.target.value); setLimit(40); }}/>
    </label>
    <div className="search-scope">
      {research && <div className="companion-subtabs">
        <button aria-pressed={onlyCurrent} onClick={() => setOnlyCurrent(true)}>本研究</button>
        <button aria-pressed={!onlyCurrent} onClick={() => setOnlyCurrent(false)}>全部研究与资料库</button>
      </div>}
      <span role="status">{matches.length} 条结果</span>
    </div>
    <div className="search-results" key={query + onlyCurrent}>
      {matches.slice(0, limit).map(({ ref, scope, title, snippet, evidenceId, pageIndex }) => {
        const [label, Icon] = kinds[evidenceId ? 'excerpt' : ref.kind];
        const anchor = evidenceId ? { evidenceId, pageIndex } : undefined;
        const origin = scope.kind === 'library' ? '资料库' :
          scope.researchId === research?.id ? '当前研究' : data.researches[scope.researchId]?.title;
        return <div className="search-result-row" key={evidenceId ? 'excerpt:' + evidenceId : ref.kind + ':' + ref.id}>
          <button className="search-result-open" onClick={() => {
            if (ref.kind === 'research') actions.openResearchView(ref.id, 'home');
            else actions.openResource(ref, { scope, target: 'main', anchor });
            onOpened();
          }}>
            <Icon size={16}/><span><strong>{title || '未命名'}</strong>
              {snippet && <span className="search-snippet">{snippet}</span>}
              <small>{label}{pageIndex !== undefined && ` · PDF 第 ${pageIndex + 1} 页`} · {origin}</small>
            </span><ChevronRight size={14}/>
          </button>
          {!evidenceId && scopeKey(scope) === scopeKey(data.scope) && ref.kind !== 'research' &&
            <ResourceOpenMenu resource={ref} scope={scope} onOpened={onOpened}/>}
        </div>;
      })}
      {matches.length > limit && <button className="text-button" onClick={() => setLimit(limit + 40)}>显示更多结果</button>}
      {!matches.length && <p className="search-no-results">{onlyCurrent ? '本研究没有匹配内容，试试搜索全部研究与资料库。' : '没有匹配内容，换个关键词试试。'}</p>}
    </div>
  </div>;
}
