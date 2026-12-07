/**
 * 对话这一层的判据(领域模型重构批 4 · 2026-12-06)—— 纯函数,不 import React。
 *
 * 对话归甲方与业务经理:挂在哪个项目**可空**;项目对话每个项目恰一条;交付对话每份交付物一条;
 * 其余是没挂项目的对话(谈新项目、随口聊)。业务经理页因此是「**对话历史 + 单条对话**」,
 * 这一份回答左栏那份历史要问的四件事:
 *
 *   1. **按什么分组、组里怎么排**(`groupConversations`):按最后一条消息的时刻 —— 今天 / 7 天内 / 更早;
 *      归档的单独一组。服务端已经按「最新在前」排好,这里不另排一次(只按组切开)。
 *   2. **这一行显示成什么**(`conversationTitleOf`):标题只有一处来源 —— 服务端算好的 `title`
 *      (项目对话 = 项目名、交付对话 = 交付物标题、没挂项目的 = 第一句话的前 24 个字);前端不拼。
 *   3. **「等你 N」**(`waitingOf`):四类表态是**项目**的事实 —— 读项目列表已有的计数,按项目对上,
 *      不在这里再算一遍(同一个状态不许有两种说法)。项目列表里找不到那个项目 ⇒ `null`(读不到 ≠ 0)。
 *   4. **多久以前**(`relativeTimeOf`):给列表行用的一句话;**未来时刻(时钟漂移)说「刚刚」**,
 *      不说「-3 分钟前」。
 *
 * 另有两个「打开哪一条」的判据:`initialConversationOf`(裸地址 `#/chat` 落到哪一条)与
 * `projectConversationIdOf`(去某个项目的对话 —— 行动区里点项目名走它)。
 */
import type { ConversationSummaryView, ProjectSummary } from "@shared/types/platform";

export type ConversationGroupKey = "today" | "week" | "earlier" | "archived";

export interface ConversationGroup {
  readonly key: ConversationGroupKey;
  readonly label: string;
  readonly items: readonly ConversationSummaryView[];
}

export const CONVERSATION_GROUP_LABEL: Readonly<Record<ConversationGroupKey, string>> = {
  today: "今天",
  week: "7 天内",
  earlier: "更早",
  archived: "已归档",
};

const DAY_MS = 24 * 60 * 60 * 1000;

/** 一天从哪里开始(本地时区):「今天」按日历天算,不按「过去 24 小时」算。 */
function startOfDay(at: number): number {
  const d = new Date(at);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** `at` 所在那一天的前一天从哪里开始(按日历退一天 —— 不用减 24 小时,夏令时切换日不是 24 小时)。 */
function startOfPreviousDay(at: number): number {
  const d = new Date(startOfDay(at));
  d.setDate(d.getDate() - 1);
  return d.getTime();
}

/** 一条对话落在哪一组(归档的最优先 —— 收起来的不混在历史里)。 */
export function conversationGroupOf(
  c: Pick<ConversationSummaryView, "archivedAt" | "lastMessageAt">,
  now: number,
): ConversationGroupKey {
  if (c.archivedAt !== null) return "archived";
  // 未来时刻按「现在」处理:两边的时钟差几分钟很常见,而「更早」是错的
  const at = Math.min(c.lastMessageAt, now);
  if (at >= startOfDay(now)) return "today";
  return now - at < 7 * DAY_MS ? "week" : "earlier";
}

/**
 * 对话历史的分组。**空组不出现**(「更早 0 条」不是信息);组序固定。
 * ⚠️ 组内顺序 = 服务端给的顺序(最新在前),这里不排 —— 两边都排,「列表怎么排」就有两个答案。
 */
export function groupConversations(
  list: readonly ConversationSummaryView[],
  now: number,
): ConversationGroup[] {
  const buckets: Record<ConversationGroupKey, ConversationSummaryView[]> = {
    today: [], week: [], earlier: [], archived: [],
  };
  for (const c of list) buckets[conversationGroupOf(c, now)].push(c);
  return (["today", "week", "earlier", "archived"] as const)
    .map((key) => ({ key, label: CONVERSATION_GROUP_LABEL[key], items: buckets[key] }))
    .filter((g) => g.items.length > 0);
}

/**
 * 左栏列表里的一个条目(2026-12-08,企业级打磨 P5):**一条对话**,或者**同一个项目的几条交付对话
 * 折成的一组**。
 *
 * 为什么折:交付对话是平台替每份交付物开的(每份一条),一个项目做了七份交付物,左栏就是七行
 * 标题相近、第二行一模一样的记录 —— 你与三生的对话历史被它自己的交付淹没。折成一组之后,
 * 那个项目在左栏只占一行(「交付 · 项目名 N」),点开才看到每一份。
 */
export type RailItem =
  | { readonly kind: "conversation"; readonly conversation: ConversationSummaryView }
  | {
      readonly kind: "deliveries";
      readonly projectId: string;
      readonly projectName: string | null;
      readonly conversations: readonly ConversationSummaryView[];
      /** 组里最新的那一条 —— 整组按它落在哪个时间组、显示多久以前。 */
      readonly lastMessageAt: number;
    };

export interface RailGroup {
  readonly key: ConversationGroupKey;
  readonly label: string;
  readonly items: readonly RailItem[];
}

/**
 * 左栏的分组:时间组与组内顺序同 `groupConversations`,只多一步 —— **没归档的组里**,同一个项目的
 * 交付对话(两条以上)折成一个 `deliveries` 条目,位置 = 其中最新那条原来的位置。
 * 只有一条的不折(为一条东西多点一下展开不划算);**归档的组不折**(那一组本来就看个数)。
 */
export function railGroupsOf(list: readonly ConversationSummaryView[], now: number): RailGroup[] {
  return groupConversations(list, now).map((g) => ({
    key: g.key,
    label: g.label,
    items: g.key === "archived" ? g.items.map((conversation) => ({ kind: "conversation" as const, conversation })) : foldDeliveries(g.items),
  }));
}

function foldDeliveries(items: readonly ConversationSummaryView[]): RailItem[] {
  const perProject = new Map<string, number>();
  for (const c of items) {
    if (c.kind === "delivery" && c.projectId !== null) perProject.set(c.projectId, (perProject.get(c.projectId) ?? 0) + 1);
  }
  const out: RailItem[] = [];
  const clusters = new Map<string, Extract<RailItem, { kind: "deliveries" }> & { conversations: ConversationSummaryView[] }>();
  for (const c of items) {
    if (c.kind !== "delivery" || c.projectId === null || (perProject.get(c.projectId) ?? 0) < 2) {
      out.push({ kind: "conversation", conversation: c });
      continue;
    }
    const first = clusters.get(c.projectId);
    if (first !== undefined) first.conversations.push(c);
    else {
      const cluster = { kind: "deliveries" as const, projectId: c.projectId, projectName: c.projectName, conversations: [c], lastMessageAt: c.lastMessageAt };
      clusters.set(c.projectId, cluster);
      out.push(cluster);
    }
  }
  return out;
}

/**
 * 这一行 / 页头显示成什么。服务端已经兜过底(见 `ConversationSummaryView.title` 的注释),
 * 这里只防「读面没算出来」那一种:`null` 不编一个名字,如实叫「对话」。
 */
export function conversationTitleOf(c: Pick<ConversationSummaryView, "title">): string {
  return c.title ?? "对话";
}

/**
 * 对话页页头的标题(纯函数)。按可靠程度排:
 *   新对话草稿(含「草稿刚落成、标题还没到」)⇒「新对话」;服务端算好的标题(`title`)
 *   ⇒ 它;知道挂的项目 ⇒ 项目名顶一下;**消息读面读过、失败了,而没有哪个读面认识这条对话**
 *   ⇒「对话读不到」;读面回来过而都没有 ⇒「对话」;
 *   什么读面都还没回来 ⇒「正在打开…」(**读不到 ≠ 没有名字**)。
 *
 * ⚠️ 标题只有服务端一个来源(`meta.title` 优先,其次是历史那一行)—— 这里不拼。
 * ⚠️ 「还没有标题」只在读面**还没失败**时才算草稿期:地址点名了一个库里没有的对话时
 * `meta === null`,`meta?.title === undefined` 同样成立 —— 2026-12-06 无头浏览器走查抓到,
 * 那一页的页头写着「新对话」,消息区却是「对话读不到:对话不存在」。
 */
export function conversationHeadingOf(input: {
  readonly draft: boolean;
  /** 服务端算好的标题;`null` = 两边都还没给、或者都如实说没有。 */
  readonly title: string | null;
  readonly projectId: string | null;
  readonly projectNameOf: (projectId: string) => string | null;
  /** 这条对话有没有任何读面回来过(历史那一行 / 消息读面)。 */
  readonly known: boolean;
  /**
   * 消息读面**读过、失败了**,而且没有任何读面认识这条对话 —— 地址点名了一个此刻读不到的
   * 对话(库里没有,或者读失败)。这时既不是「新对话」也不是「正在打开…」。
   */
  readonly unreadable: boolean;
}): string {
  if (input.draft) return "新对话";
  if (input.title !== null) return input.title;
  if (input.projectId !== null) {
    const name = input.projectNameOf(input.projectId);
    if (name !== null) return name;
  }
  if (input.unreadable) return "对话读不到";
  return input.known ? "对话" : "正在打开…";
}

/**
 * 这条对话所属的项目此刻有几件事等你(待答 + 待验收)。没挂项目 ⇒ 0;
 * 挂了而在项目列表里找不到 ⇒ `null`(**读不到**:列表还没回来,不是「没有」)。
 */
export function waitingOf(
  c: Pick<ConversationSummaryView, "projectId">,
  projects: readonly Pick<ProjectSummary, "id" | "counts">[],
): number | null {
  if (c.projectId === null) return 0;
  const p = projects.find((x) => x.id === c.projectId);
  if (p === undefined) return null;
  return (p.counts.pendingQuestions ?? 0) + (p.counts.pendingAcceptance ?? 0);
}

/** 相对时间(列表行用):刚刚 / N 分钟前 / N 小时前 / 昨天 / M月D日 / YYYY年M月D日。 */
export function relativeTimeOf(at: number, now: number): string {
  // 未来时刻说「刚刚」不说「-N」:两边的时钟差几分钟是常态(负数同样小于一分钟 ⇒ 落在第一档)
  const elapsed = now - at;
  if (elapsed < 60_000) return "刚刚";
  const min = Math.floor(elapsed / 60_000);
  if (min < 60) return `${min} 分钟前`;
  const hr = Math.floor(elapsed / 3_600_000);
  if (hr < 24 && startOfDay(at) === startOfDay(now)) return `${hr} 小时前`;
  if (startOfDay(at) === startOfPreviousDay(now)) return "昨天";
  const d = new Date(at);
  const n = new Date(now);
  const md = `${d.getMonth() + 1}月${d.getDate()}日`;
  return d.getFullYear() === n.getFullYear() ? md : `${d.getFullYear()}年${md}`;
}

/**
 * 裸地址 `#/chat` 落到哪一条:**最近的一条**(列表第一行 —— 服务端已按最新在前排);
 * 一条都没有 ⇒ 新对话。只看没归档的:收起来的对话不该因为「它最后说过话」被自动打开。
 */
export function initialConversationOf(
  list: readonly ConversationSummaryView[],
): { readonly id: string } | "new" {
  const first = list.find((c) => c.archivedAt === null);
  return first === undefined ? "new" : { id: first.id };
}

/** 某个项目的项目对话是哪一条(`GET /api/projects` 的 `conversationId` 可省,列表里一定有它)。 */
export function projectConversationIdOf(
  list: readonly ConversationSummaryView[],
  projectId: string,
): string | null {
  return list.find((c) => c.kind === "project" && c.projectId === projectId)?.id ?? null;
}

/**
 * 地址里的 `conversation=` 是什么:`<id>` = 那一条;`new` = 新对话(发了第一句才建行);
 * 没有 / 空 = 还没定(裸地址,等列表回来由 `initialConversationOf` 决定)。
 */
export type ConversationAddress =
  | { readonly kind: "id"; readonly id: string }
  | { readonly kind: "new" }
  | { readonly kind: "undecided" };

export const NEW_CONVERSATION_PARAM = "new";

export function conversationAddressOf(param: string | null): ConversationAddress {
  if (param === null || param === "") return { kind: "undecided" };
  return param === NEW_CONVERSATION_PARAM ? { kind: "new" } : { kind: "id", id: param };
}

/** 写进地址的那个值(`null` = 不写 —— 裸地址只在「还没定」时出现)。 */
export function conversationParamOf(a: ConversationAddress): string | null {
  return a.kind === "undecided" ? null : a.kind === "new" ? NEW_CONVERSATION_PARAM : a.id;
}
