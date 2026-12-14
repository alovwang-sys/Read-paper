import { useRef, useState } from 'react';
import { GripHorizontal, Link2, Unlink2 } from 'lucide-react';
import { mapCitationNumbers } from '../../domain/citations';
import { blockHeight, blockWidth, editBlock } from '../../domain/output';
import type { Draft, OutputBlock } from '../../domain/types';
import { useWorkspace } from '../../services/workspace';
import { boardConnection } from './connection-geometry';

export function OutputParagraphs({ draft, scale, onSource }: {
  draft: Draft; scale: number; onSource: (id: string) => void;
}) {
  const { actions } = useWorkspace();
  const drag = useRef<{ id: string; x: number; y: number }>(undefined);
  const [moving, setMoving] = useState<{ id: string; x: number; y: number }>();
  const [linking, setLinking] = useState<string>();
  const blocks = draft.canvas!.blocks;
  const boxes = new Map(blocks.map(b => [b.id, { ...(moving?.id === b.id ? moving : b), width: blockWidth, height: blockHeight }]));
  const origin = blocks.find(b => b.id === linking);
  function move(id: string, x: number, y: number) {
    actions.updateData(next => {
      const block = next.drafts[draft.id].canvas!.blocks.find(item => item.id === id);
      if (block) Object.assign(block, { x: Math.max(8, x), y: Math.max(8, y) });
    });
  }
  function link(target: OutputBlock) {
    if (!origin) return setLinking(target.id);
    if (origin.id !== target.id) actions.updateData(next => {
      const items = next.drafts[draft.id].canvas!.blocks;
      const a = items.find(item => item.id === origin.id), b = items.find(item => item.id === target.id);
      if (!a || !b) return;
      if (a.links?.includes(b.id)) a.links = a.links.filter(id => id !== b.id);
      else if (b.links?.includes(a.id)) b.links = b.links.filter(id => id !== a.id);
      else (a.links ??= []).push(b.id);
    });
    setLinking(undefined);
  }
  return <div className={origin ? 'paragraphs is-linking' : 'paragraphs'}
    onKeyDown={event => { if (event.key === 'Escape' && origin) { event.stopPropagation(); setLinking(undefined); } }}>
    <svg className="paragraph-links" aria-hidden="true">
      {blocks.map(b => b.links?.map(to => boxes.has(to) && <path key={b.id + ':' + to}
        d={boardConnection(boxes.get(b.id)!, boxes.get(to)!).path}/>))}
    </svg>
    {blocks.map((b, i) => {
      const pos = boxes.get(b.id)!;
      const value = draft.body.slice(b.start, b.end);
      const citations = new Set<number>();
      mapCitationNumbers(value, n => { citations.add(n); return ''; });
      const connected = origin && (origin.links?.includes(b.id) || b.links?.includes(origin.id));
      const label = origin?.id === b.id ? '取消关联操作' : connected ? '取消与此段的关联' : '关联段落';
      return <article key={b.id} data-output-block={b.id}
        className={`output-paragraph${moving?.id === b.id ? ' moving' : ''}${origin?.id === b.id ? ' linking' : ''}`}
        style={{ left: pos.x, top: pos.y, width: blockWidth, height: blockHeight }}>
        <header>
          <button type="button" className="paragraph-drag" title="拖动只改变画布位置，正文顺序不变"
            aria-label={`移动第 ${i + 1} 段`}
            onKeyDown={event => {
              const step = event.shiftKey ? 40 : 10;
              const offsets: Record<string, number[]> = { ArrowDown: [0, step], ArrowUp: [0, -step], ArrowLeft: [-step, 0], ArrowRight: [step, 0] };
              const delta = offsets[event.key];
              if (!Array.isArray(delta)) return;
              event.preventDefault();
              move(b.id, b.x + delta[0], b.y + delta[1]);
            }}
            onPointerDown={event => {
              if (event.button !== 0) return;
              drag.current = { id: b.id, x: event.clientX / scale - b.x, y: event.clientY / scale - b.y };
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={event => {
              const start = drag.current;
              if (start?.id !== b.id) return;
              setMoving({ id: b.id, x: Math.max(8, Math.round(event.clientX / scale - start.x)), y: Math.max(8, Math.round(event.clientY / scale - start.y)) });
            }}
            onPointerUp={event => {
              const start = drag.current;
              if (start?.id === b.id) {
                const x = Math.round(event.clientX / scale - start.x), y = Math.round(event.clientY / scale - start.y);
                if (x !== b.x || y !== b.y) move(b.id, x, y);
              }
              drag.current = undefined;
              setMoving(undefined);
            }}
            onPointerCancel={() => { drag.current = undefined; setMoving(undefined); }}>
            <GripHorizontal size={14}/>正文 · {i + 1}
          </button>
          {[...citations].map(n => <button key={n} className="paragraph-cite" aria-label={`查看第 ${i + 1} 段引用 [${n}]`}
            disabled={!draft.evidenceIds[n - 1]} onClick={() => onSource(draft.evidenceIds[n - 1])}>[{n}]</button>)}
          {blocks.length > 1 && <button type="button" className="paragraph-link" aria-label={label + ' ' + (i + 1)}
            title={label} aria-pressed={origin?.id === b.id} onClick={() => link(b)}>
            {connected ? <Unlink2 size={15}/> : <Link2 size={15}/>}
          </button>}
        </header>
        <textarea autoFocus={blocks.length === 1 && !draft.body} aria-label={`正文第 ${i + 1} 段`} value={value} placeholder="写下一个想法…"
          onChange={event => actions.updateData(next => editBlock(next.drafts[draft.id], b.id, event.target.value), { editedOnCanvas: draft.id })}/>
      </article>;
    })}
  </div>;
}
