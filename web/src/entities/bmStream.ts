/**
 * 业务经理页「等你表态」的**接线层**(2026-12-05 · 批 1.2 起;2026-12-06 批 4 改成单条对话)—— 纯函数,不 import React。
 *
 * 四类「等你表态」是**项目**的事实,在业务经理页两处露面:
 *
 *   1. **行动区是全局的**(`ActionRail`):`GET /api/bm/actions` 每个项目给一份事实 ⇒ 逐个项目
 *      过一遍既有的 `actionItemsOf`(`bmActionRowsOf`)—— 不在这里重写「什么算在等你」。
 *      **当前打开的这条对话所属项目的那几行排在最前、不标项目名**(读的人就在它里面);
 *      其余项目按锚定时刻排在后面、每行带项目名,点项目名去那个项目的对话。
 *   2. **塌缩事实落在这条对话自己的流里**(`bmStreamFactsOf`):只看**这条对话挂的项目**那一份
 *      (项目对话才有;没挂项目的对话与交付对话里没有项目级的事实)。事实按锚定时刻归并进流,
 *      而流是**分页**的 —— 比手上最旧那条消息还早的事实,属于还没加载的那段历史,
 *      不许堆到流的顶上(`factsInWindow`;往回翻之后它们会回到自己的位置)。
 *
 * ⚠️ **表态本身的判据一条没动**,仍在 `entities/streamCards.ts`。
 *
 * ── 2026-12-06 退场的(随「一条跨项目的流」一起)──────────────────
 * `turnsInScope`(本地那一层按项目筛 —— 现在流就是一条对话,store 里的 `turns` 已经只是它的)、
 * `streamGroupLabel`(换项目插小标题)、`chatTargetOf` / `targetSpeaks`(「这句话发给谁」——
 * 现在发给谁由打开的是哪条对话决定,界面上不再有这个选择;地址与 store 怎么对齐在
 * `app/conversationAddress.ts`)。
 */
import type { BmProjectActions } from "@shared/types/platform";
import {
  actionItemKey,
  actionItemsOf,
  streamFactsOf,
  type ActionItem,
  type StreamCardsInput,
  type StreamFact,
} from "./streamCards";

/** 行动区的一行:行动项 + 它属于哪个项目 + 它在不在「当前这条对话所属的项目」里。 */
export interface ActionRow {
  readonly projectId: string;
  readonly projectName: string;
  readonly item: ActionItem;
  /** `true` = 这一行属于当前打开的那条对话挂的项目(排最前、不标项目名)。 */
  readonly active: boolean;
  /** 去那个项目的对话要带的 id;`null` = 还查不到(对话 / 项目列表没回来)。 */
  readonly conversationId: string | null;
}

/** 行动区一行的 React key。⚠️ 带项目 id:`plan` 这种 key 每个项目都有一条。 */
export function actionRowKey(row: ActionRow): string {
  return `${row.projectId}:${actionItemKey(row.item)}`;
}

/**
 * 一个项目的那份表态输入:`GET /api/bm/actions` 的一行 → 既有判据的输入。
 *
 * ⚠️ `isMainSession` 恒为 `true`:表态是项目级状态,落在**每个项目自己的项目对话**上
 * —— 判据层那条「主对话线限定」照旧成立,只是这里的输入从来不是别的线。
 */
export function streamInputOf(
  p: BmProjectActions,
  loading: boolean,
  error: string | null,
): StreamCardsInput {
  return {
    projectId: p.projectId,
    isMainSession: true,
    detail: {
      detail: {
        awaitingAcceptance: p.awaitingAcceptance,
        recentDeliveryVerdicts: p.recentDeliveryVerdicts,
      },
      loading,
      error,
    },
    questions: {
      data: p.questions,
      closedProjectQuestions: p.closedProjectQuestions,
      answered: p.answered,
      loading,
      error,
    },
    works: { data: [...p.unconfirmedWorks, ...p.confirmedWorks], loading, error },
    unconfirmedCount: p.unconfirmedCount,
  };
}

const byAnchoredAt = (a: { item: ActionItem }, b: { item: ActionItem }): number => a.item.at - b.item.at;

/**
 * 行动区的全部行(**全局**:所有项目的「在等你」),分两段:
 * 当前这条对话所属项目的那几行在前(你正在它里面),其余项目在后;两段内部各按锚定时刻排
 * (最早等你的在最上)。`activeProjectId === null`(新对话 / 没挂项目的对话)⇒ 只有一段。
 *
 * `conversationIdOf` = 那个项目的项目对话是哪一条(点项目名去那里);查不到给 `null`,
 * 调用方退到项目页的地址 —— 一个「去那个项目」的链接永远有落点。
 */
export function bmActionRowsOf(
  list: readonly BmProjectActions[],
  o: {
    readonly activeProjectId: string | null;
    readonly conversationIdOf: (projectId: string) => string | null;
  },
  loading: boolean,
  error: string | null,
): ActionRow[] {
  const mine: ActionRow[] = [];
  const others: ActionRow[] = [];
  for (const p of list) {
    const active = o.activeProjectId !== null && p.projectId === o.activeProjectId;
    for (const item of actionItemsOf(streamInputOf(p, loading, error))) {
      (active ? mine : others).push({
        projectId: p.projectId,
        projectName: p.projectName,
        item,
        active,
        conversationId: o.conversationIdOf(p.projectId),
      });
    }
  }
  return [...mine.sort(byAnchoredAt), ...others.sort(byAnchoredAt)];
}

/**
 * 落在**一条对话**里的塌缩事实(按锚定时刻排):只取 `projectId` 那个项目的 —— 表态是项目级
 * 状态,锚在它的项目对话上。`projectId === null`(没挂项目的对话)⇒ 没有。
 *
 * 不带项目名(`scope`):这条对话的页头已经写着是哪个项目(2026-12-05 的跨项目流里每条
 * 要标项目名,因为一条事实可能落在别的项目的两句话之间;单条对话没有这个问题)。
 */
export function bmStreamFactsOf(
  list: readonly BmProjectActions[],
  projectId: string | null,
  loading: boolean,
  error: string | null,
): StreamFact[] {
  if (projectId === null) return [];
  const facts: StreamFact[] = [];
  for (const p of list) {
    if (p.projectId !== projectId) continue;
    facts.push(...streamFactsOf(streamInputOf(p, loading, error)));
  }
  return facts.sort((a, b) => a.at - b.at);
}

/**
 * 留下落在**已加载的那段历史**里的事实。
 *
 * 流是分页的:手上只有最新的几页。一条事实的锚定时刻比手上最旧那条消息还早 ⇒
 * 它属于还没加载的那段历史 —— 归并进来的话它会排到整条流的**最顶上**
 * (`mergeStream` 按时刻排),看上去像「刚刚发生」;几十条旧事实一起堆在顶上,
 * 真正的历史反而被挤到下面。
 *
 * ⚠️ **只裁早的那一头**:比手上最新那条消息还**晚**的事实(刚答复、列表先于流刷新)
 * 是最新发生的事,照常显示在最下面。
 * ⚠️ 翻到头了(`more === false`)⇒ 整段历史都在手上,一条都不裁。
 * ⚠️ 手上一条已落库的消息都没有(`oldestAt === null`)⇒ 没有可比的坐标,不出事实。
 */
export function factsInWindow(
  facts: readonly StreamFact[],
  loaded: { readonly oldestAt: number | null; readonly more: boolean },
): StreamFact[] {
  if (!loaded.more) return [...facts];
  const oldestAt = loaded.oldestAt;
  if (oldestAt === null) return [];
  return facts.filter((f) => f.at >= oldestAt);
}
