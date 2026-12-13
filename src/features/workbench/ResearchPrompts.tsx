import { ArrowUpRight, BookOpen, FileCheck2, ListTree, Scale, Sparkles } from 'lucide-react';
import { draftForBoard } from '../../domain/output';
import type { ResourceRef } from '../../domain/types';
import { getActiveConversation, resourceTitle, useWorkspace } from '../../services/workspace';
import { prepareResearchQuestion } from '../../services/research-agent';

export function ResearchPrompts({ researchId }: { researchId: string }) {
  const { data, session } = useWorkspace();
  const research = data.researches[researchId];
  const conversation = getActiveConversation(data, researchId);
  const active = session.active;
  const draft = active.kind === 'board' ? draftForBoard(data, active.id) : active.kind === 'draft' ? data.drafts[active.id] : undefined;
  const question = research.question.trim();
  const choices: { title: string; prompt: string; icon: typeof BookOpen; ref?: ResourceRef }[] = [];
  if (!conversation?.drawingQuestion && !conversation?.researchFocus) {
    if (active.kind === 'document') choices.push({
      title: '只读这篇论文', icon: BookOpen, ref: active,
      prompt: '请用简明的语言解释这篇论文解决的问题、核心方法和实验局限。列出可以回查的原文和页码。',
    });
    if (active.kind === 'card') choices.push({
      title: '核查这张卡片', icon: FileCheck2, ref: active,
      prompt: '逐条检查这张卡片的观点。区分原文直接支持的内容、推断和仍缺少的证据，并注明出处。',
    });
    if (draft?.body.trim()) choices.push({
      title: '检查正文的论证', icon: FileCheck2, ref: { kind: 'draft', id: draft.id },
      prompt: '找出正文中论据不足或结论过强的句子，列出依据和修改建议，并保留原稿。',
    });
  }
  if (conversation?.drawingQuestion) choices.push({ title: '梳理选区中的关系', icon: ListTree, prompt: '解释选区中的观点如何相互关联，标出尚未得到支持的推断。' });
  else if (conversation?.researchFocus) choices.push({ title: '检查当前内容', icon: FileCheck2, prompt: '概括当前内容，明确区分已有证据、推断和待验证的问题。' });
  if (question) choices.push({ title: '拆解研究问题', icon: ListTree, prompt: `围绕「${question}」，拆成三个可以逐一验证的子问题，说明每个问题需要什么证据。` });
  if (!conversation?.drawingQuestion && (conversation?.sourceDocumentIds ?? research.documentIds).length >= 2)
    choices.push({ title: '对比论文的结论', icon: Scale, prompt: '对比所选论文的实验条件、结论和局限。指出结论分歧可能来自哪里，并给出可核查的原文依据。' });
  if (choices.length < 2) choices.push({ title: '制定阅读计划', icon: BookOpen, prompt: '请根据我的研究目标提出阅读顺序和需要核实的问题。目标还不清楚时，先问我一个问题。' });
  return <div className="research-agent-welcome">
    <Sparkles size={21}/>
    <h2>从哪里开始？</h2>
    <p>{conversation?.researchFocus?.title || (active.kind === 'document' || draft || active.kind === 'card' ? resourceTitle(data, active) : question || research.title)}</p>
    <div className="research-agent-examples" aria-label="研究目标示例">
      {choices.map(({ title, icon: Icon, ref, prompt }) =>
        <button key={title} title={prompt} onClick={() => prepareResearchQuestion(researchId, prompt, ref)}>
          <Icon size={16}/><span>{title}</span><ArrowUpRight size={14}/>
        </button>)}
    </div>
    <small>先填入输入框，确认后再发送。</small>
  </div>;
}
