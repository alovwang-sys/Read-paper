import { FileText, Network } from 'lucide-react';
import type { OutputRef } from '../../domain/output';
import { ensureOutputMate } from '../../services/output';
import { useWorkspace } from '../../services/workspace';
import './output.css';

export function OutputSwitch({ current }: { current: OutputRef }) {
  const { actions, pane, data } = useWorkspace();
  const writing = current.kind === 'draft';
  function toggle() {
    try {
      const ref = ensureOutputMate(current);
      actions.openResource(ref, { scope: pane?.scope ?? data.scope, target: 'main', viewId: pane?.tabId });
    } catch (error) { actions.notice((error as Error).message); }
  }
  return <button type="button" className="output-switch" onClick={toggle}
    aria-label={writing ? '切换到画布' : '切换到正文'} title={writing ? '在画布中编辑和排列段落' : '回到同一份成果的正文'}>
    {writing ? <Network size={15}/> : <FileText size={15}/>}
    {writing ? '画布' : '正文'}
  </button>;
}
