import { BookOpen, Network, NotebookPen } from 'lucide-react';
import type { Card, ResourceRef } from '../../domain/types';
import { resourceTitle, useWorkspace, validateEvidence } from '../../services/workspace';

export function CardConnections({ card, uses = [] }: { card: Card; uses?: ResourceRef[] }) {
  const { data, actions, research } = useWorkspace();
  const evidenceId = card.evidenceIds[0];
  const item = data.evidence[evidenceId];
  const doc = item && data.documents[item.documentId];
  const hasSource = !!item && !!doc;
  const showSource = () => {
    try {
      validateEvidence(data, [evidenceId]);
      const hash = card.provenance?.context.find(entry => entry.evidenceId === evidenceId)?.documentHash;
      if (hash && hash !== doc.hash) throw new Error('论文版本已改变，请先核对卡片原始来源。');
      actions.openResource({ kind: 'document', id: item.documentId }, {
        scope: data.scope, target: 'main', anchor: { evidenceId, pageIndex: item.pageIndex },
      });
    } catch (error) { actions.notice((error as Error).message); }
  };
  if (!evidenceId && !uses.length) return null;
  return <div className="card-connections">
    {hasSource ? <button className="card-source-jump" onClick={showSource} title={item.quote || doc.title}>
      <BookOpen size={13}/><span>{doc.title}</span><small>第 {item.pageIndex + 1} 页</small>
    </button> : evidenceId && <small>原文已缺失</small>}
    {!!uses.length && research && <div className="card-used-in">
      {uses.map(ref => <button key={ref.kind + ':' + ref.id} title={resourceTitle(data, ref)}
        onClick={() => actions.openResource(ref, { scope: data.scope, target: 'main' })}>
        {ref.kind === 'draft' ? <NotebookPen size={12}/> : <Network size={12}/>}<span>{resourceTitle(data, ref)}</span>
      </button>)}
    </div>}
  </div>;
}
