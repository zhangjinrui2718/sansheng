/**
 * 交付物 · 判据层(2026-11-29,041)
 *
 * ── 一份判据,哪儿出现都调它 ────────────────────────────────────
 *
 * 「这份交付物此刻处于哪一步」「筛选之后留哪几行」「页头那句话怎么说」只有这一份答案:
 *   · 「交付物」页(`features/deliverables/DeliverableBoard.tsx`);
 *   · 工件交付序列的裁决态行(`features/artifacts/ArtifactFlow.tsx`,2026-11-21 起的
 *     `verdictLabelOf` 搬到这里 —— 同一个状态不许有两种说法)。
 *
 * ⚠️ 纯函数,不碰 React、不取数、不拼地址。状态全部来自服务端的
 * `ArtifactView.acceptance`(与收口门同一条判据),这里不做任何新的推断。
 */
import type {
  DeliverableRowView, ProjectDeliverablesView,
} from "@shared/types/platform";

/** 交付物的五步。`undelivered` = 已定稿、还没交给甲方;`superseded` = 被新版替代的旧版本。 */
export type DeliverableState =
  | "awaiting"
  | "accepted"
  | "rejected"
  | "undelivered"
  | "superseded";

export const DELIVERABLE_STATE_LABEL: Readonly<Record<DeliverableState, string>> = {
  awaiting: "待你验收",
  accepted: "已接受",
  rejected: "要改",
  undelivered: "未交付",
  superseded: "已被替代",
};

/** 状态色:与 theme.css 的状态映射同源(等验收 = 品牌色,接受 = 绿,要改 = 红,其余灰)。 */
export const DELIVERABLE_STATE_COLOR: Readonly<Record<DeliverableState, string>> = {
  awaiting: "var(--status-wait-acceptance)",
  accepted: "var(--ok)",
  rejected: "var(--danger)",
  undelivered: "var(--text-3)",
  superseded: "var(--text-3)",
};

/**
 * 这份工件处于交付的哪一步。**非交付物、以及 025 之前没声明类型的存量 ⇒ `null`**
 * (调用方照旧显示工件的定稿状态)—— 与搬过来之前的 `verdictLabelOf` 逐字相同。
 */
export function deliverableStateOf(a: {
  readonly status: string;
  readonly deliverableType: string | null;
  readonly acceptance: {
    readonly handedOver: boolean;
    readonly verdict: string | null;
  } | null;
}): DeliverableState | null {
  if (a.deliverableType === null || a.acceptance === null) return null;
  // 被替代的旧版:版本态优先于裁决态(它的裁决已被新版接管)。
  if (a.status === "superseded") return "superseded";
  if (!a.acceptance.handedOver) return "undelivered";
  if (a.acceptance.verdict === null) return "awaiting";
  if (a.acceptance.verdict === "accept") return "accepted";
  return "rejected";
}

/** 交付物的裁决态那一行:说什么、什么颜色、现在能不能表态。 */
export interface DeliverableVerdict {
  readonly state: DeliverableState;
  readonly label: string;
  readonly color: string;
  /** 此刻能不能验收:已交付、没表态、**项目没收口**(验收接口在收口项目上一律 409)。 */
  readonly open: boolean;
}

/**
 * 裁决态那一行怎么说 —— 「交付物」页与「工件」页**都调它**。
 *
 * ⚠️ 2026-12-07 评审实测:工件页此前只看 `deliverableStateOf`,没看 `acceptance.projectClosed`
 * ⇒ 在一个**已收口**的项目里,它照旧写「待你验收」并给「验收」按钮,点开是「接受 / 要改」的表单;
 * 而同一份东西在「交付物」页写的是「未验收 · 项目已收口」,服务端的计数是 0,点了必回 409 ——
 * 一个兑现不了的按钮,并且同一个状态在两页各有一句说法(`ArtifactAcceptanceView.projectClosed`
 * 的契约注释早就写明「读面必须说这一版没有被验收过,而不是给按钮」)。
 * 已收口那一档用**中性色**:它不是等你做的事,不该用「等验收」的品牌色把眼睛引过去。
 */
export function deliverableVerdictOf(a: {
  readonly status: string;
  readonly deliverableType: string | null;
  readonly acceptance: {
    readonly handedOver: boolean;
    readonly verdict: string | null;
    readonly projectClosed: boolean;
  } | null;
}): DeliverableVerdict | null {
  const state = deliverableStateOf(a);
  if (state === null) return null;
  const closed = a.acceptance?.projectClosed === true;
  if (closed && state === "awaiting") {
    return { state, label: "未验收 · 项目已收口", color: "var(--text-3)", open: false };
  }
  return {
    state,
    label: DELIVERABLE_STATE_LABEL[state],
    color: DELIVERABLE_STATE_COLOR[state],
    open: state === "awaiting" && !closed,
  };
}

/** 两个视图:只看待你验收 / 全部。地址里写 `?view=awaiting|all`,默认值不写进地址。 */
export type DeliverableFilter = "awaiting" | "all";

export function isDeliverablesView(v: string | null | undefined): v is DeliverableFilter {
  return v === "awaiting" || v === "all";
}

/** 视图的名字与它那一侧的计数(页头的分段控件用)。 */
export function deliverablesFilterLabel(
  filter: DeliverableFilter,
  counts: ProjectDeliverablesView["counts"],
): string {
  return filter === "awaiting"
    ? `待你验收 ${counts.awaitingAcceptance}`
    : `全部 ${counts.total}`;
}

/**
 * 这份交付物是不是**内部记录**(042):留档给质检与作者看,**不交给甲方**。
 *
 * ⚠️ `audience` 为 `null`(没声明)⇒ **不是**内部记录 —— 没声明按交给甲方处理
 * (旧行为);判错方向要让甲方**看不见**东西,而不是凭空多出验收项。
 */
export function isInternal(row: Pick<DeliverableRowView, "artifact">): boolean {
  return row.artifact.audience === "internal";
}

/**
 * 「待你验收」那一侧留哪几行(内部记录一律不留)。**已收口的项目一行都不留** ——
 * 那时验收接口会 409,服务端的计数也是 0;清单若还列着,就又出现「徽标 0、清单不空」。
 */
export function filterDeliverables(
  items: readonly DeliverableRowView[],
  filter: DeliverableFilter,
): readonly DeliverableRowView[] {
  if (filter === "all") return items;
  return items.filter(
    (i) =>
      !isInternal(i) &&
      deliverableStateOf(i.artifact) === "awaiting" &&
      i.artifact.acceptance?.projectClosed === false,
  );
}

/**
 * 地址里没写 `?view=` 时看哪一侧:有等你验收的就先看它(那一页是为你去找它们而做的)。
 *
 * ⚠️ **入参是整个 view,不是它的 counts** —— 收 counts 的话,调用方传成 view 就会
 * 读到 `undefined > 0` = false,**静默退化成「全部」**(而页面上看起来只是「没东西可看」,
 * 不像出错)。收整个 view,传错就编译不过。
 */
export function defaultDeliverablesFilter(view: Pick<ProjectDeliverablesView, "counts">): DeliverableFilter {
  return view.counts.awaitingAcceptance > 0 ? "awaiting" : "all";
}

/** 页头那一句:只报服务端算好的数,前端不自己数。 */
export function deliverablesHeadline(counts: ProjectDeliverablesView["counts"]): string {
  const parts = [`共 ${counts.total} 份`];
  if (counts.awaitingAcceptance > 0) parts.push(`待你验收 ${counts.awaitingAcceptance}`);
  if (counts.rejected > 0) parts.push(`要改 ${counts.rejected}`);
  if (counts.notDelivered > 0) parts.push(`还没交付 ${counts.notDelivered}`);
  if (counts.internal > 0) parts.push(`内部记录 ${counts.internal}`);
  return parts.join(" · ");
}

/**
 * 「飞书那一栏」说什么 —— 四种事实,一种都不许被渲染成另一种:
 *   · 已放到飞书(带时间);
 *   · 按设置必须先放、而还没放成功(「还没放到飞书」);
 *   · 飞书此刻不通(「放不上去,恢复后自动续上」—— 不是「没发」);
 *   · 不是文档 / 没开这条要求(整栏不出现,不给一句空话)。
 */
export type DocNote =
  | { readonly kind: "published" }
  | { readonly kind: "unpublished"; readonly feishuDown: boolean }
  | null;

export function docNoteOf(
  row: Pick<DeliverableRowView, "docRequired" | "docs" | "artifact">,
  feishuState: string,
): DocNote {
  if (row.docs.length > 0) return { kind: "published" };
  // 旧版本 / 草稿不放飞书,也不提醒 —— 它们不是要交给甲方的那一份。
  if (!row.docRequired || row.artifact.status !== "accepted") return null;
  return { kind: "unpublished", feishuDown: feishuState === "unavailable" };
}

/** 「交付物」页每一行要不要给验收按钮:已交付、没表态、项目没收口。 */
export function acceptanceOpen(
  row: Pick<DeliverableRowView, "artifact">,
): boolean {
  return deliverableStateOf(row.artifact) === "awaiting" && row.artifact.acceptance?.projectClosed === false;
}
