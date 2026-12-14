import { NotebookPen, Plus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { researchOutputs } from '../../domain/research-order';
import { resourceTitle, useWorkspace } from '../../services/workspace';
import { ResourceOpenMenu, startResourceDrag } from '../library/ResourceOpenMenu';
import { BoardRenameDialog } from '../board/BoardRenameDialog';
import './research.css';

export function ResourceListView({ researchId }: { researchId: string }) {
  const { data, actions, loaded, loadError } = useWorkspace();
  const [renaming, setRenaming] = useState<string>();
  const dragged = useRef<string | undefined>(undefined);
  useEffect(() => { setRenaming(undefined); dragged.current = undefined; }, [researchId]);
  if (loadError || !data.researches[researchId]) return <div role="alert" className="empty-state">{loadError || '研究已缺失，请重新打开。'}</div>;
  if (!loaded) return <div role="status" className="empty-state">正在读取研究成果…</div>;

  const scope = { kind: 'research' as const, researchId };
  const items = researchOutputs(data, researchId);
  function create() {
    const id = actions.createWritingResource(researchId, 'draft');
    actions.openResource({ kind: 'draft', id }, { scope, target: 'main' });
  }
  return <div className="page-content output-page">
    <div className="library-heading">
      <h1>研究成果</h1>
      <button className="primary" onClick={create}><Plus size={15}/>新建成果</button>
    </div>
    {!!items.length && <div className="paper-list">{items.map(ref => {
      const key = ref.kind + ':' + ref.id;
      const title = resourceTitle(data, ref) || '未命名成果';
      return <article className="paper-row resource-list-row" key={key} draggable
        onPointerDown={() => { dragged.current = undefined; }}
        onDragStart={event => { dragged.current = key; startResourceDrag(event, ref, scope); }}>
        <button className="source-title resource-list-open" onClick={event => {
          if (event.detail && dragged.current === key) { dragged.current = undefined; return; }
          dragged.current = undefined;
          actions.openResource(ref, { scope, target: 'main' });
        }}>
          <NotebookPen className="output-icon" size={17}/><strong>{title}</strong>
        </button>
        <ResourceOpenMenu resource={ref} scope={scope} onRename={ref.kind === 'board' ? () => setRenaming(ref.id) : undefined}/>
      </article>;
    })}</div>}
    {renaming && data.boards[renaming]?.researchId === researchId && <BoardRenameDialog key={renaming} boardId={renaming} onClose={() => setRenaming(undefined)}/>}
    {!items.length && <div className="empty-state">新建一份成果，随时在正文和画布之间切换。</div>}
  </div>;
}
