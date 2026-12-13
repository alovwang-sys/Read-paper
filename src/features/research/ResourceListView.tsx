import { Network, NotebookPen, Plus, Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { researchOutputs } from '../../domain/research-order';
import { resourceTitle, usePaneViewState, useWorkspace } from '../../services/workspace';
import { ResourceOpenMenu, startResourceDrag } from '../library/ResourceOpenMenu';
import { BoardRenameDialog } from '../board/BoardRenameDialog';
import './research.css';

const labels = { draft: '文稿', board: '白板', outputs: '研究成果' };
type OutputKind = 'draft' | 'board';

export function ResourceListView({ researchId, kind }: { researchId: string; kind: OutputKind | 'outputs' }) {
  const { data, actions, loaded, loadError } = useWorkspace();
  const [renaming, setRenaming] = useState<string>();
  const [query, setQuery] = usePaneViewState<string>('outputQuery', '');
  const [filter, setFilter] = usePaneViewState<OutputKind | 'all'>('outputFilter', 'all');
  const dragged = useRef<string | undefined>(undefined);
  useEffect(() => { setRenaming(undefined); dragged.current = undefined; }, [researchId, kind]);
  if (loadError || !data.researches[researchId]) return <div role="alert" className="empty-state">{loadError || '研究已缺失，请重新打开。'}</div>;
  if (!loaded) return <div role="status" className="empty-state">正在读取研究成果…</div>;

  const scope = { kind: 'research' as const, researchId };
  const combined = kind === 'outputs';
  const needle = query.trim().toLocaleLowerCase();
  const items = researchOutputs(data, researchId).filter(ref => combined ? filter === 'all' || ref.kind === filter : ref.kind === kind)
    .filter(ref => !combined || !needle || resourceTitle(data, ref).toLocaleLowerCase().includes(needle));
  function create(type: OutputKind) {
    const id = actions.createWritingResource(researchId, type);
    actions.openResource({ kind: type, id }, { scope, target: 'main' });
  }
  return <div className="page-content output-page">
    <div className="library-heading">
      <h1>{labels[kind]}</h1>
      <div className="button-row">
        {kind !== 'draft' && <button className={combined ? 'button' : 'primary'} onClick={() => create('board')}><Plus size={15}/>新建白板</button>}
        {kind !== 'board' && <button className="primary" onClick={() => create('draft')}><Plus size={15}/>新建文稿</button>}
      </div>
    </div>
    {combined && <div className="output-filters">
      <div className="companion-subtabs" role="group" aria-label="成果类型">
        {(['all', 'draft', 'board'] as const).map(type => <button key={type} aria-pressed={filter === type}
          onClick={() => setFilter(type)}>{type === 'all' ? '全部' : labels[type]}</button>)}
      </div>
      <label className="search-input"><Search size={15}/><input value={query} maxLength={10000} placeholder="按标题查找…" aria-label="搜索研究成果"
        onChange={event => setQuery(event.target.value)}/></label>
    </div>}
    {!!items.length && <div className="paper-list">{items.map(ref => {
      const key = ref.kind + ':' + ref.id;
      const Icon = ref.kind === 'draft' ? NotebookPen : Network;
      const title = resourceTitle(data, ref) || '未命名' + labels[ref.kind];
      return <article className="paper-row resource-list-row" key={key} draggable
        onPointerDown={() => { dragged.current = undefined; }}
        onDragStart={event => { dragged.current = key; startResourceDrag(event, ref, scope); }}>
        <button className="source-title resource-list-open" onClick={event => {
          if (event.detail && dragged.current === key) { dragged.current = undefined; return; }
          dragged.current = undefined;
          actions.openResource(ref, { scope, target: 'main' });
        }}>
          {combined && <Icon className={'output-icon ' + ref.kind} size={17}/>}
          <strong>{title}</strong>{combined && <small aria-hidden>{labels[ref.kind]}</small>}
        </button>
        <ResourceOpenMenu resource={ref} scope={scope} onRename={ref.kind === 'board' ? () => setRenaming(ref.id) : undefined}/>
      </article>;
    })}</div>}
    {renaming && data.boards[renaming]?.researchId === researchId && <BoardRenameDialog key={renaming} boardId={renaming} onClose={() => setRenaming(undefined)}/>}
    {!items.length && <div className="empty-state">
      {combined && (needle || filter !== 'all') ? <>
        没有匹配的研究成果
        <button className="text-button" onClick={() => { setQuery(''); setFilter('all'); }}>清除筛选</button>
      </> : combined ? '用文稿记录结论，或新建白板整理观点。' : `还没有${labels[kind]}，可以从空白开始。`}
    </div>}
  </div>;
}
