/**
 * 「带上甲方在忙时排的话」的任务正文 —— 排空器的 `answer_client_message` 待办与
 * **没挂项目的对话**里宿主的续跑(领域模型重构批 3,2026-12-05)共用一份。
 *
 * ── 为什么抽出来 ────────────────────────────────────────────────
 *
 * 批 3 之前只有排空器一条路读 `queued_client_messages`(项目里的对话);
 * 批 3 起没挂项目的对话也排队,而排空器查不到它(没有项目可查)—— 宿主自己续跑。
 * 同一句排队的话,在两条路上必须以**同一份正文**到达模型:两处各写一遍,
 * 漂的那天就是「项目里带得上、没挂项目的对话里答非所问」,而两边看起来都正常。
 *
 * ⚠️ **这里搬甲方原话**(与 `renderRejectedPacket` 同一条例外):待办的判据只读账上的列
 * (§2.11.3),但任务正文必须带上他们说了什么 —— 让模型自己去 `board_*` 里找一句
 * **没有工件**的对话消息是找不到的。
 *
 * 入参都是**账行 id**(`queued_client_messages.id`):正文要两跳
 * (账行 → messageId → `session_messages`)。一跳直查消息表会把账行 id 当消息 id,
 * 每一句都「已不存在」—— 那是把接线错了说成数据没了。
 */
import type Database from "better-sqlite3";
import { getQueuedClientMessage } from "../storage/repo/queuedClientMessages.js";
import { getSessionMessage } from "../storage/repo/sessions.js";

/**
 * 每句排队的话一行,按传入顺序。账在、消息没了(级联删过的历史)⇒ 如实报,不跳过:
 * 跳过会让「有一句没带」静默,而这里列得出来说「带不上」比漏掉诚实。
 */
export function renderQueuedClientMessageLines(db: Database.Database, refs: readonly string[]): string[] {
  const lines: string[] = [];
  for (const id of refs) {
    const q = getQueuedClientMessage(db, id);
    const m = q === null ? null : getSessionMessage(db, q.messageId);
    if (q === null || m === null) {
      lines.push(`- (一条排队消息 ${id} 已不存在 —— 它落的那条消息被删过)`);
      continue;
    }
    lines.push(`- ${new Date(m.createdAt).toISOString()}:${m.content}`);
  }
  return lines;
}

/**
 * 排空器 / 宿主续跑那一轮的任务正文:这一轮存在的全部原因就是这些话。
 */
export function renderQueuedClientMessagesTask(db: Database.Database, refs: readonly string[]): string {
  const lines: string[] = [
    "# 现在轮到你了:你上一轮还在跑的时候,甲方又说了话",
    "",
    "下面这些话按先后排好 —— 它们都已经落在这条对话线上,但**你还没有看到过**:",
    "",
    ...renderQueuedClientMessageLines(db, refs),
    "",
    "它们不是提问清单,不需要逐条「作答」—— 按话里的意思接着对话:该答的答、" +
      "该做的做(要动活就 `work_create` / `ask_client`),该澄清的澄清。",
    "",
    "**不要只挑最后一句回**:排在前面的话他同样在等下文。",
  ];
  return lines.join("\n");
}

/**
 * **甲方亲自开口**的那一轮,而这条对话里还有没处置的排队话:把他刚说的这句排在
 * 最后,前面摆上之前没带上的那些 —— 一轮全部带上(「最坏情况也不丢话」的那条兜底:
 * 自动续跑可能因为刹车、预算或一次停止而没有跑)。
 *
 * 只有**没挂项目的对话**走这里:项目里的对话排队照旧由排空器那一轮带(与本项目
 * 「回合按待办跑」的分工一致),用户这一轮只说他刚说的那句。
 */
export function renderUserTurnWithQueued(
  db: Database.Database,
  refs: readonly string[],
  latest: string,
): string {
  return [
    "# 先补上:你上一轮还在跑的时候,甲方说过这些话,你还没有看到过",
    "",
    ...renderQueuedClientMessageLines(db, refs),
    "",
    "按话里的意思接着对话。下面分隔线之后是甲方**刚刚**说的最新一句 —— 请连同上面这些一起回应。",
    "",
    "---",
    "",
    latest,
  ].join("\n");
}
