import { useId, useRef } from 'react';
import { Archive, Ellipsis, Settings2 } from 'lucide-react';
import type { Conversation } from '../domain/types';
import { DeleteConversationButton, RenameConversationButton } from '../features/ai/ConversationManagement';
import { useWorkspace } from '../services/workspace';

/** The same actions work in the project tree and chat header. A native popover escapes the scroll container. */
export function ChatActions({ conversation, onOpenSettings }: {
  conversation: Conversation;
  onOpenSettings?: () => void;
}) {
  const { actions } = useWorkspace();
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const label = conversation.title?.trim() || '新对话';
  return <div className="chat-actions">
    <button type="button" ref={trigger} className="icon-button" popoverTarget={id}
      title="对话操作" aria-label={onOpenSettings ? '对话更多操作' : '会话操作：' + label}
      onClick={() => {
        const popup = document.getElementById(id);
        if (!popup || !trigger.current) return;
        const box = trigger.current.getBoundingClientRect();
        popup.style.left = Math.max(8, Math.min(window.innerWidth - 186, onOpenSettings ? box.right - 178 : box.left)) + 'px';
        popup.style.top = (box.bottom + 190 < window.innerHeight ? box.bottom + 4 : Math.max(8, box.top - (onOpenSettings ? 160 : 120))) + 'px';
      }}><Ellipsis size={17}/></button>
    <div popover="auto" id={id} className="chat-action-list" role="group" aria-label="管理对话"
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.preventDefault(); event.stopPropagation();
          event.currentTarget.hidePopover(); trigger.current?.focus();
        }
        if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
        event.preventDefault();
        const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
        buttons[(buttons.indexOf(document.activeElement as HTMLButtonElement) + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
      }}
      onToggle={event => {
        const popup = event.currentTarget;
        if (popup.matches(':popover-open')) popup.querySelector('button')?.focus();
      }}
      onClickCapture={event => {
        if (event.currentTarget.contains(event.target as Node) && (event.target as HTMLElement).closest('button')) {
          event.currentTarget.hidePopover();
          trigger.current?.focus();
        }
      }}>
      <RenameConversationButton conversationId={conversation.id} text/>
      <button type="button" onClick={() => {
        try {
          actions.archiveConversation(conversation.id, true);
          actions.notice('已归档。点对话标题，可在「已归档」中恢复。');
        } catch (problem) { actions.notice((problem as Error).message); }
      }}><Archive size={15}/>归档</button>
      {onOpenSettings && <button type="button" onClick={onOpenSettings}><Settings2 size={15}/>模型设置</button>}
      <DeleteConversationButton conversationId={conversation.id} text/>
    </div>
  </div>;
}
