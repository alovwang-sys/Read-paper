import { useEffect, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, MessageSquare } from 'lucide-react';
import { inheritedTurns } from '../../domain/chat-branch';
import type { Conversation } from '../../domain/types';
import { branchResearchChat } from '../../services/research-agent';
import { useWorkspace } from '../../services/workspace';
import { MarkdownContent } from '../ai/MarkdownContent';

export function focusQuestion() {
  requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.research-agent-input')?.focus());
}

export function ChatOrigin({ conversation }: { conversation: Conversation }) {
  const { data, actions } = useWorkspace();
  const origin = conversation.origin;
  if (!origin) return null;
  const source = data.requests[origin.requestId];
  const parent = data.conversations[source.conversationId];
  const turns = inheritedTurns(data, conversation);
  function back() {
    if (parent.archived) actions.archiveConversation(parent.id, false);
    actions.selectConversation(conversation.researchId, parent.id);
  }
  return <div className="chat-origin">
    {!parent.deletedAt && <button onClick={back} title={parent.title}><ArrowLeft size={14}/>
      {parent.archived ? '恢复并返回原对话' : '返回原对话'}
    </button>}
    {turns.length > 0 && <details>
      <summary>已带入 {turns.length} 轮对话</summary>
      {turns.map(turn => <div key={turn.id}><strong>{turn.prompt}</strong><MarkdownContent text={turn.result?.body || turn.body}/></div>)}
    </details>}
    {!conversation.requestIds.length && origin.kind === 'fork' &&
      <p>从「{source.prompt.slice(0, 70)}」继续，后续讨论将单独保存。</p>}
  </div>;
}

// One selection listener per transcript, even for a long chat. Cross-answer selections are never attached.
export function AskSelection({ conversation, scroll }: { conversation: Conversation; scroll: RefObject<HTMLDivElement | null> }) {
  const { actions } = useWorkspace();
  const [choice, setChoice] = useState<{ id: string; text: string; left: number; top: number }>();
  useEffect(() => {
    const clear = () => setChoice(undefined);
    const read = () => {
      const selection = window.getSelection();
      if (!selection?.rangeCount || selection.isCollapsed) return clear();
      const range = selection.getRangeAt(0);
      const node = range.startContainer;
      const answer = (node instanceof Element ? node : node.parentElement)?.closest('.research-agent-assistant-message > .ai-markdown');
      if (!answer || !scroll.current?.contains(answer) || !answer.contains(range.endContainer)) return clear();
      const id = answer.closest<HTMLElement>('[data-request-id]')?.dataset.requestId;
      const request = id && actions.getState().data.requests[id];
      const text = selection.toString().trim();
      if (!id || !request || request.conversationId !== conversation.id || request.status !== 'done' ||
          !request.researchRun || request.validationError || request.superseded || !text) return clear();
      const rect = range.getBoundingClientRect();
      setChoice({ id, text, left: Math.max(8, Math.min(window.innerWidth - 120, rect.left + rect.width / 2 - 50)),
        top: rect.top > 52 ? rect.top - 42 : Math.min(innerHeight - 42, rect.bottom + 6) });
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && window.getSelection()?.toString() && scroll.current?.contains(window.getSelection()?.anchorNode ?? null)) {
        event.preventDefault(); clear(); window.getSelection()?.removeAllRanges();
      }
    };
    document.addEventListener('selectionchange', read);
    document.addEventListener('keydown', escape);
    window.addEventListener('scroll', clear, true);
    window.addEventListener('resize', clear);
    return () => {
      document.removeEventListener('selectionchange', read);
      document.removeEventListener('keydown', escape);
      window.removeEventListener('scroll', clear, true);
      window.removeEventListener('resize', clear);
    };
  }, [conversation.id, actions, scroll]);
  if (!choice) return null;
  return createPortal(<button type="button" className="chat-ask-selection" style={{ top: choice.top, left: choice.left }}
    title="只带选中文字，在旁边单独追问" onMouseDown={event => event.preventDefault()} onClick={() => {
      try {
        branchResearchChat(conversation.researchId, choice.id, choice.text);
        window.getSelection()?.removeAllRanges();
        focusQuestion();
      } catch (error) { actions.notice((error as Error).message); }
    }}><MessageSquare size={14}/>单独追问</button>, document.body);
}
