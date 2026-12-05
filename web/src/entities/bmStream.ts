/**
 * 业务经理那条流的**判据层**(2026-12-05 · 批 1.2)—— 纯函数,不 import React。
 *
 * 那条流跨项目之后(接待 + 全部项目在一条时间线上),对话页要多回答四件事,
 * 判据都在这里;**表态本身的判据一条没动**,仍在 `entities/streamCards.ts`:
 *
 *   1. **跨项目的表态从哪来**:`GET /api/bm/actions` 每个项目给一份事实 ⇒ 逐个项目
 *      过一遍既有的 `actionItemsOf` / `streamFactsOf`,外面**加一个项目名**
 *      (`bmActionRowsOf` / `bmStreamFactsOf`)—— 不在这里重写「什么算在等你」。
 *   2. **塌缩事实落在哪**:事实按锚定时刻归并进流,而流是**分页**的 —— 比手上最旧
 *      那条消息还早的事实,属于还没加载的那段历史,不许堆到流的顶上
 *      (`factsInWindow`;往回翻之后它们会回到自己的位置)。
 *   3. **每一段消息属于哪个项目、哪条线**(`streamGroupLabel`):全部对话是一条按
 *      时间排的全局流,相邻两句可能不是同一个项目 —— 组变了就插一行小标题。
 *   4. **这句话发给谁**(`chatTargetOf`):地址点名了一个项目(`#/chat?project=X`)
 *      时,说话对象**必须**是它 —— 看着 A 的对话、把话发给 B 是最坏的一种错位。
 */
import type { BmProjectActions, ConversationKind } from "@shared/types/platform";
import {
  actionItemKey,
  actionItemsOf,
  streamFactsOf,
  type ActionItem,
  type StreamCardsInput,
  type StreamFact,
} from "./streamCards";

/** 跨项目行动区的一行:行动项 + 它属于哪个项目。 */
export interface ActionRow {
  readonly projectId: string;
  readonly projectName: string;
  readonly item: ActionItem;
}

/** 行动区一行的 React key。⚠️ 带项目 id:`plan` 这种 key 每个项目都有一条。 */
export function actionRowKey(row: ActionRow): string {
  return `${row.projectId}:${actionItemKey(row.item)}`;
}

/**
 * 一个项目的那份表态输入:`GET /api/bm/actions` 的一行 → 既有判据的输入。
 *
 * ⚠️ `isMainSession` 恒为 `true`:表态是项目级状态,落在**每个项目自己的主对话**上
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

/**
 * 页面范围内的那几轮:`filter === null` = 不筛(全部项目,含接待)。
 *
 * 已落库那一层服务端已按范围筛过(`GET /api/bm/messages?project=`);这里管的是
 * **本地那一层** —— 乐观上屏的那一句、刚收口还没被 REST 接手的轮、在飞的轮,
 * 它们不分项目地住在 store 里。
 */
export function turnsInScope<T extends { readonly projectId: string | null }>(
  turns: readonly T[],
  filter: string | null,
): readonly T[] {
  return filter === null ? turns : turns.filter((t) => t.projectId === filter);
}

/** 范围内的那几个项目:`filter === null` = 全部项目。 */
function inScope(
  list: readonly BmProjectActions[],
  filter: string | null,
): readonly BmProjectActions[] {
  return filter === null ? list : list.filter((p) => p.projectId === filter);
}

/**
 * 跨项目的行动项(按锚定时刻排:最早等你的事在最上)。
 * 只看一个项目时(`filter` 给了)只出那个项目的 —— 行动区的范围跟着那条流走。
 */
export function bmActionRowsOf(
  list: readonly BmProjectActions[],
  filter: string | null,
  loading: boolean,
  error: string | null,
): ActionRow[] {
  const rows: ActionRow[] = [];
  for (const p of inScope(list, filter)) {
    for (const item of actionItemsOf(streamInputOf(p, loading, error))) {
      rows.push({
        projectId: p.projectId,
        projectName: p.projectName,
        item,
      });
    }
  }
  return rows.sort((a, b) => a.item.at - b.item.at);
}

/**
 * 跨项目的塌缩事实(按锚定时刻排)。
 * 看全部对话时每条带项目名(`scope`):一条事实可能落在**别的项目**的两句话之间,
 * 不标出来就不知道它在说谁;只看一个项目时不用(页面头部已经写着是哪个项目)。
 */
export function bmStreamFactsOf(
  list: readonly BmProjectActions[],
  filter: string | null,
  loading: boolean,
  error: string | null,
): StreamFact[] {
  const facts: StreamFact[] = [];
  for (const p of inScope(list, filter)) {
    for (const fact of streamFactsOf(streamInputOf(p, loading, error))) {
      facts.push(filter === null ? { ...fact, scope: p.projectName } : fact);
    }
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

/**
 * 一段消息的**小标题**:这条消息属于哪个项目、哪条线。
 *
 *   · 接待的那一段 ⇒「谈新项目」;
 *   · 项目的主对话 ⇒ 看全部时标**项目名**;只看这个项目时不标(页面头部已经写着,
 *     常态不上屏 —— 与旧页头「主对话不标线名」同一条纪律);
 *   · 别的线(交付线 / 另开的线)⇒ 看全部时「项目名 · 线名」,只看一个项目时「线名」;
 *   · 还不知道是哪条线(刚出生的会话,标签没到)⇒ 只标得出项目名,不编线名。
 */
export function streamGroupLabel(input: {
  readonly projectId: string | null;
  readonly meta: { readonly kind: ConversationKind; readonly label: string } | undefined;
  readonly projectNameOf: (projectId: string) => string | null;
  readonly filter: string | null;
}): string | null {
  if (input.projectId === null) return "谈新项目";
  const scoped = input.filter !== null;
  const name = input.projectNameOf(input.projectId);
  const meta = input.meta;
  if (meta === undefined || meta.kind === "project") {
    return scoped ? null : name ?? "项目";
  }
  return scoped ? meta.label : `${name ?? "项目"} · ${meta.label}`;
}

/** 这句话**发给谁**(对话页输入区的那一行;`hasContext` 只对前两档成立)。 */
export type ChatTarget =
  /** 首屏还没决定(项目列表还没回来)—— 那时输入区不许发 */
  | { readonly kind: "undecided" }
  /** 不指定项目(接待会话):谈一个新项目 */
  | { readonly kind: "intake" }
  | { readonly kind: "project"; readonly projectId: string; readonly projectName: string }
  /** 地址点名了一个项目,而说话对象还不是它(坐标落地之前的那一帧) */
  | { readonly kind: "switching"; readonly projectId: string }
  /** 地址点名的项目不在项目列表里(指向空气的地址) */
  | { readonly kind: "missing"; readonly projectId: string }
  /** 项目列表读不到 —— 那时判不了「在不在列表里」(读不到 ≠ 不存在) */
  | { readonly kind: "unreadable"; readonly projectId: string };

/**
 * 说话对象是谁 —— 纯函数。
 *
 * ⚠️ **地址点名了项目 ⇒ 说话对象必须是它**:只看项目 A 的对话时,输入区不许把话
 * 发给 B(或发给「不指定项目」)。所以带 `?project=` 的地址下输入区没有「发给谁」
 * 这个选择 —— 切换对象 = 换地址。
 *
 * @param filterKnown 地址点名的项目在不在列表里。`null` = **还判不了**(列表没到 /
 *   读不到)—— 列表没到不等于项目不存在,那时说「不存在」是一句假话。
 */
export function chatTargetOf(input: {
  readonly filterId: string | null;
  readonly filterKnown: boolean | null;
  readonly listUnreadable: boolean;
  readonly projectId: string | null;
  readonly intakeActive: boolean;
  readonly projectNameOf: (projectId: string) => string | null;
}): ChatTarget {
  const filterId = input.filterId;
  if (filterId !== null) {
    if (input.filterKnown === false) return { kind: "missing", projectId: filterId };
    if (input.filterKnown === null && input.listUnreadable) {
      return { kind: "unreadable", projectId: filterId };
    }
    if (!input.intakeActive && input.projectId === filterId) {
      return { kind: "project", projectId: filterId, projectName: input.projectNameOf(filterId) ?? filterId };
    }
    return { kind: "switching", projectId: filterId };
  }
  if (input.intakeActive) return { kind: "intake" };
  const pid = input.projectId;
  if (pid === null) return { kind: "undecided" };
  return { kind: "project", projectId: pid, projectName: input.projectNameOf(pid) ?? pid };
}

/** 现在能不能发(`undecided` / `switching` / `missing` / `unreadable` 四档都不许发)。 */
export function targetSpeaks(target: ChatTarget): target is Extract<ChatTarget, { kind: "intake" | "project" }> {
  return target.kind === "intake" || target.kind === "project";
}
