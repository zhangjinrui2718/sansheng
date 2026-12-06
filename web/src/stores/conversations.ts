/**
 * 对话域(领域模型重构批 4 · 2026-12-06 · store 拆三域之一)
 *
 * 业务经理页 = **对话历史 + 单条对话**。对话归甲方与业务经理:挂在哪个项目**可空**;
 * 项目对话每个项目恰一条,组织主动向甲方交代的话都落在这里;交付对话每份交付物一条;
 * 其余是没挂项目的对话(谈新项目、随口聊)。三域的分工见 `stores/connection.ts` 的文件头。
 *
 * ── 相对旧 `stores/chat.ts` 换了什么(只换键和读面,判据一条条迁)──────────
 *
 *   · **「当前」只有一样:此刻打开的那条对话**(`conversationId`;`draft` = 新对话草稿)。
 *     旧 store 的 `projectId` / `intakeActive` / `sessionId` 三个「说话对象」指针全部退场 ——
 *     发给谁由打开的是哪条对话决定,界面上不再有「发给谁」这个选择。
 *   · **`turns` 只是这条对话的消息**(旧版是跨项目的一条流);换一条对话 = 清掉重取。
 *     在飞的轮(`inFlight`)仍然记着**所有**对话的 —— 一条 WS 连接上跑着全部对话的事件,
 *     切到别的对话时要能接上正在流的那一轮;渲染与状态只认其中属于当前这条的。
 *   · **收口按对话**(`agent_end` 的 `sessionId`):旧版按项目收,是因为那时「一个项目一条
 *     对话」;批 3 起没挂项目的对话各跑各的,按项目(`null`)收会让一条对话的收口把另一条
 *     正在流的轮冲掉(§2.10.3 那起跨项目截断换了件衣服)。
 *   · 左栏的历史来自 `GET /api/conversations`(标题、未读、最后一条的时刻都在那一行里),
 *     不再从消息流里反推。
 *
 * ── 一条没变的纪律:事件只是「有变更」的信号,真值回查后端 ────────────────
 *
 * WS 事件分派与断线后的对账在 `stores/events.ts`。这里只有**状态**与**动作**。
 */
import { create } from "zustand";
import {
  todoKindReachesClient,
  type BmMessageView,
  type ConversationKind,
  type ConversationSummaryView,
  type SessionMessageView,
  type TurnTrigger,
  type TurnTriggerKind,
  type TriggerTodoKind,
} from "@shared/types/platform";
import * as api from "../lib/api";
import { errorMessage, type MessageCursor } from "../lib/api";
import { turnMayReachClient } from "../lib/data";
import type { PlatformSocket, SocketStatus } from "../lib/ws";
import { useConnectionStore } from "./connection";

// 「一轮」的形状住在判据层(`entities/turn.ts`)—— 判据(`lib/data.ts` 的 `channelOf`、
// `entities/streamCards.ts`)为了一个类型去 import store,依赖方向就成了双向的。
// 这里原样 re-export:消费面的 import 路径不变。
export type { Block, Role, Turn, TurnOrigin } from "../entities/turn";
import type { Block, Role, Turn, TurnOrigin } from "../entities/turn";

export type ChatStatus = "idle" | "streaming" | "error" | "connecting";

/** 此刻打开的那条对话的坐标(从历史那一行或消息读面来)。 */
export interface ConversationMeta {
  kind: ConversationKind;
  /** `null` = 没挂项目 */
  projectId: string | null;
  archivedAt: number | null;
  /**
   * 服务端算好的标题(与历史那一行同一个判据)。`undefined` = **还没读到** ——
   * 只有「草稿刚落成、列表还没重拉」这一小段;`null` = 服务端如实说没有标题。
   */
  title?: string | null;
}

/**
 * 对话页顶部的一句解释(前端状态,不落库):立项之后「界面变了」这件事必须有解释。
 * `conversationId` 非空 = 那句话后面跟一个去那条对话的链接(在别的对话里立了项)。
 */
export interface ConversationNotice {
  text: string;
  conversationId: string | null;
}

/**
 * 这条对话消息的取数状态。
 * ⚠️ `loaded` 与 `loading` 分开:「加载中」与「还没有消息」不是同一句话。
 */
export interface StreamState {
  loading: boolean;
  /** 至少成功取回过一次 */
  loaded: boolean;
  /** 最近一次取回失败的原因;`null` = 没失败。失败时手上那一份照常显示。 */
  error: string | null;
  /** 游标的两个端点(已落库那一层的坐标,服务端时钟):`oldest` 往回翻,`newest` 增量。 */
  oldest: MessageCursor | null;
  newest: MessageCursor | null;
  /** 这个窗口之前还有没有更早的消息 */
  more: boolean;
  loadingMore: boolean;
  olderError: string | null;
}

export const INITIAL_STREAM: StreamState = {
  loading: false, loaded: false, error: null,
  oldest: null, newest: null, more: false,
  loadingMore: false, olderError: null,
};

export interface ConversationsState {
  // ── 此刻打开的那条对话 ──
  /** 打开的那条对话;`null` = 新对话草稿(或首屏还没决定,见 `draft` / `contextDecided`)。 */
  conversationId: string | null;
  /** 新对话草稿:发出第一句才建行(不留空对话)。 */
  draft: boolean;
  /**
   * 草稿的第一句已经发出去、服务端还没把新建的 id 带回来。这期间**不许再发** ——
   * 再发一句 `conversationId: null` 会被服务端当成「再新开一条」。
   */
  awaitingId: boolean;
  /**
   * 草稿落成了这条对话(服务端跟着第一句建了行、把 id 带回来了),**地址还没跟上来**
   * (`#/chat?conversation=new` 要换成 `?conversation=<id>`)。只在这一小段窗口里有值:
   * 地址跟上之后由 App 调 `acknowledgeDraftAdopted()` 清掉;换一条对话时也清。
   * ⚠️ 不能拿「store 开着一条对话」去推断它 —— 「用户从对话 X 点『新对话』」在这一瞬间
   * 长得一模一样(地址 `new` + store 还在 X),推断会把人弹回 X。
   */
  draftAdoptedId: string | null;
  /** 首屏是否已经决定过打开哪一条(列表回来之前为假 ⇒ 输入区不许发)。 */
  contextDecided: boolean;
  meta: ConversationMeta | null;
  contextNotice: ConversationNotice | null;

  // ── 对话历史(左栏)──
  conversations: ConversationSummaryView[];
  conversationsLoading: boolean;
  conversationsLoaded: boolean;
  conversationsError: string | null;
  /** 历史该重拉了(别的对话里来了消息 / 收口 / 立项 / 重连)。 */
  conversationsRevision: number;

  // ── 这条对话的消息与在飞的轮 ──
  turns: Turn[];
  stream: StreamState;
  /** 所有对话的进行中轮,键 = `messageId`(渲染与状态只认当前这条对话的)。 */
  inFlight: Record<string, Turn>;
  inFlightOrder: string[];
  /** 兼容指针(最近一次写入的进行中轮);存储是 `inFlight`。 */
  currentTurn: Turn | null;
  lastUserEchoId: string | null;
  lastUserSend: { readonly text: string; readonly optimistic: boolean } | null;
  /** 服务端说「此刻这个上下文有回合在跑」;`null` = 没有服务端信息(不是「没在跑」)。 */
  remoteRunning: { readonly client: boolean; readonly internal: boolean } | null;
  status: ChatStatus;
  /** 对话页的错误态(发送失败 / 服务端拒收 / 那一轮出错)。 */
  error: { code: string; message: string } | null;
  /** 最近一句「已排队」/「已补进当前这一轮」提示(过期点:那条对话的一次 `agent_end`)。 */
  queuedNote: { projectId: string | null; sessionId: string; messageId: string } | null;
  steeredNote: { projectId: string | null; sessionId: string; messageId: string } | null;

  /** 打开一条对话(`null` = 新对话草稿)。 */
  openConversation(id: string | null): Promise<void>;
  /** 地址已经跟上了草稿落成的那条对话(`useConversationAddress` 调)。 */
  acknowledgeDraftAdopted(): void;
  loadConversations(): Promise<void>;
  /** 取这条对话的消息:第一页 / 增量由 store 按手上有什么判;`opts.full` = 整页重取。 */
  loadConversation(opts?: { full?: boolean }): Promise<void>;
  loadOlder(): Promise<void>;
  /** 当前这条对话有未读 ⇒ 标已读(没有就不发请求)。 */
  markActiveRead(): Promise<void>;
  archiveConversation(id: string, archived: boolean): Promise<void>;
  /** 发一句话到当前这条对话。**返回它到底有没有发出去。** */
  sendMessage(text: string): boolean;
  /** 中断当前这条对话所在上下文里甲方通道正在跑的那一轮。**返回指令有没有发出去。** */
  sendInterrupt(): boolean;
  /**
   * 问一次服务端「**此刻**这个上下文有没有回合在跑」,写进 `remoteRunning`。
   * 返回值 = 此刻占着闩的那些 agent(`null` = 读不到 ⇒ 调用方不许据此清理任何东西)。
   */
  refreshRunning(): Promise<ReadonlySet<string> | null>;
  reset(): void;
}

/** 乐观轮最多等回执多久(毫秒);过时把乐观轮撤掉并如实说一句(`armReceiptTimer`)。 */
export const OPTIMISTIC_TTL_MS = 15_000;

const byStartedAt = (a: Turn, b: Turn): number =>
  a.startedAt - b.startedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** 已落库那一层 = 0,本地产生的轮 = 1(见 `Turn.localAt`)。 */
function layerOf(t: Turn): number {
  return t.localAt === undefined ? 0 : 1;
}

/**
 * 流里的次序:**已落库的那一层在前**(服务端时钟),**本地产生的轮在后**(本地时钟)。
 * 两层的时钟不是同一个,混排会把刚发出的那一句排到几分钟前的消息中间去;
 * 增量取回会按 id 把本地轮换成已落库的那一份,自动回到时间轴上正确的位置。
 */
function byStreamOrder(a: Turn, b: Turn): number {
  return layerOf(a) - layerOf(b) || byStartedAt(a, b);
}

/** 一条已落库的轮在时间轴上的坐标(`startedAt` 就是服务端的 `createdAt`)。 */
function cursorOf(t: Turn): MessageCursor {
  return { at: t.startedAt, id: t.id };
}

/** 一次取回**覆盖了什么** —— 增量取回时据此认定哪些本地轮已经被服务端那份对过账。 */
export interface StreamCoverage {
  /** 请求发出那一刻的本地时间 */
  readonly issuedAt: number;
  /** 这一页是不是「从游标起全覆盖」(增量取回才是;只取最新一页的不是) */
  readonly exhaustive: boolean;
}

/**
 * 把一批轮并进手上那一份(**纯函数,判据在这里**)—— `incoming` 按 id 覆盖
 * `held` 里同一条,其余照留。
 *
 * ⚠️ 乐观上屏的那一句**永远不丢**(`optimistic`):它的去留由回显与回执超时决定。
 *
 * 唯一的例外:增量取回时,「请求发出前就收口了」却没被交出来的本地轮 ⇒ 它不在这条对话的
 * 窗口里(纯内部的轮)⇒ 丢掉。请求在途时才收口的轮(`localAt > issuedAt`)快照里没有 ⇒ 留着。
 * 只取最新一页的(不是全覆盖)什么都不丢。
 */
export function mergeStreamTurns(
  incoming: readonly Turn[],
  held: readonly Turn[],
  coverage?: StreamCoverage,
): Turn[] {
  const incomingIds = new Set(incoming.map((t) => t.id));
  const kept = held.filter((t) => {
    if (incomingIds.has(t.id)) return false;
    if (coverage === undefined || t.localAt === undefined || t.optimistic === true) return true;
    return !(coverage.exhaustive && t.localAt <= coverage.issuedAt);
  });
  const out = [...incoming, ...kept];
  return kept.length === 0 ? out : out.sort(byStreamOrder);
}

/**
 * `TurnTriggerKind` 的 module-level 类型守卫。只验**参与判定的那一维** `kind`:
 * `todoKind` 是闭合集,在这里再抄一份就是第三处真相。
 */
function isTurnTriggerKind(value: unknown): value is TurnTriggerKind {
  return value === "user" || value === "todo";
}

/**
 * `message_start` 上的**两维一次读完**,并把「封套没到」与「封套说自己是播报」分开。
 * 写成函数是为了给**漏填**一个响亮的现场:契约上这两维必填,而 `tests/**` 不参与 typecheck,
 * 一个手搓的夹具漏填 `trigger` 时静默降级成 `unknown` 会让那一轮悄悄走回退判据。所以这里**抛**。
 */
export function originOfMessageStart(e: { source?: unknown; trigger?: unknown }): TurnOrigin {
  const source = e.source;
  if (source === "broadcast") return { source: "broadcast" };
  const trigger =
    typeof e.trigger === "object" && e.trigger !== null
      ? (e.trigger as { kind?: unknown; todoKind?: unknown })
      : undefined;
  const kind = trigger?.kind;
  if (source !== "turn" || !isTurnTriggerKind(kind)) {
    throw new Error(
      "message_start 缺 source / trigger:契约里这两维是必填(shared/types/platform.ts 的 " +
        "TurnMessageStart / BroadcastMessageStart)。夹具漏填或版本错配 —— 静默降级会让" +
        "这条线按回退判据悄悄上屏,所以这里不降级。",
    );
  }
  // `todoKind` 一路带过去:拿不到 / 不是合法取值时**不带这个键**(fail-closed,留在内部通道)。
  if (kind !== "todo" || !isSessionTodoKind(trigger?.todoKind)) {
    return { source: "turn", trigger: { kind } };
  }
  return { source: "turn", trigger: { kind, todoKind: trigger.todoKind } };
}

/** WS 封套上的 `todoKind` 形状校验(只做形状判断,不枚举取值域)。 */
function isSessionTodoKind(value: unknown): value is TriggerTodoKind {
  return typeof value === "string" && value !== "";
}

/**
 * 消息类事件上的 `sessionId`(**必填** —— 事件上的 `sessionId` 就是对话 id)。缺失时**抛**,不降级。
 * 与 `originOfMessageStart` 同一条理由,而且这里更危险:`undefined === undefined` 是真的 ——
 * 一个漏填 `sessionId` 的夹具会让「按对话收口」的判据把所有漏填的轮都当成同一条对话的,
 * 测试于是全绿而什么都没钉住(静默失败的第三类:坏掉的检查返回一个看起来正常的答案)。
 */
export function sessionOfEvent(e: { sessionId?: unknown }): string {
  if (typeof e.sessionId === "string" && e.sessionId !== "") return e.sessionId;
  throw new Error(
    "事件缺 sessionId:契约里消息类事件的 sessionId 必填(shared/types/platform.ts 的 ServerEvent)。" +
      "夹具漏填或版本错配 —— 当成「同一条对话」会让按对话收口的判据全空,所以这里不降级。",
  );
}

/**
 * 轮表的**唯一写口**:写进 / 更新一条进行中的轮,并同步 `currentTurn` 兼容指针。
 * `isNew` 由表本身推导,调用方不可能忘记追加顺序。
 * ⚠️ `inFlight` 是**所有**对话的进行中轮 —— 这里不过滤,过滤在渲染那一侧(按 `sessionId`)。
 */
export function withTurn(
  s: Pick<ConversationsState, "inFlight" | "inFlightOrder">,
  t: Turn,
): Pick<ConversationsState, "inFlight" | "inFlightOrder" | "currentTurn"> {
  const known = Object.prototype.hasOwnProperty.call(s.inFlight, t.id);
  return {
    inFlight: { ...s.inFlight, [t.id]: t },
    inFlightOrder: known ? s.inFlightOrder : [...s.inFlightOrder, t.id],
    currentTurn: t,
  };
}

/** 进行中的轮,按**开始顺序**(全部对话的;渲染层按当前这条对话筛)。 */
export function inFlightTurns(
  s: Pick<ConversationsState, "inFlight" | "inFlightOrder">,
): Turn[] {
  return s.inFlightOrder
    .map((id) => s.inFlight[id])
    .filter((t): t is Turn => t !== undefined);
}

/** 当前这条对话的在飞轮(按开始顺序)。 */
export function activeTurns(s: Pick<ConversationsState, "inFlight" | "inFlightOrder" | "conversationId">): Turn[] {
  const id = s.conversationId;
  return id === null ? [] : inFlightTurns(s).filter((t) => t.sessionId === id);
}

export const newTurn = (
  id: string,
  role: Role,
  agentId: string | null,
  projectId: string | null,
  origin: TurnOrigin,
  sessionId: string,
): Turn => ({
  id,
  projectId,
  sessionId,
  role,
  blocks: [],
  startedAt: Date.now(),
  isStreaming: false,
  agentId,
  origin,
});

/**
 * 会话消息(后端扁平形状)→ turn。`kind: "tool"` 的行没有结构化字段(一条消息只有 content),
 * 所以这里不编造工具名。`origin` 照抄 `SessionMessageView.origin`(migration 019 起落库)。
 * `projectId` 由调用方给(这条对话挂的项目),不从别处猜。
 */
export function messageToTurn(m: SessionMessageView, projectId: string | null): Turn {
  const blocks: Block[] = [];
  switch (m.kind) {
    case "thinking":
      blocks.push({ kind: "thinking", text: m.content });
      break;
    case "tool":
      blocks.push({ kind: "tool", tool: { id: m.id, name: "tool", result: m.content } });
      break;
    default:
      if (m.content.length > 0) blocks.push({ kind: "text", text: m.content });
  }
  const role: Role =
    m.kind === "user" ? "user" : m.kind === "system" ? "system" : "assistant";
  return {
    id: m.id,
    projectId,
    sessionId: m.sessionId,
    role,
    blocks,
    startedAt: m.createdAt,
    endedAt: m.createdAt,
    isStreaming: false,
    agentId: m.agentId,
    origin: m.origin,
  };
}

/**
 * **「没发出去」的那句话** —— 「还在连」与「已经断了」是两件事:前者等一下就好,
 * 后者要等重连,说成同一句就是在骗用户。
 */
function notSentMessage(status: SocketStatus, subject: string): string {
  return status === "connecting"
    ? `连接中,${subject}还没发出去 —— 等一下再发`
    : `连接已断开,${subject}没发出去 —— 重连之后请再发一次`;
}

/**
 * 某个上下文此刻占着闩的那些回合(`null` = **读不到**:运行态没装配,或请求失败)。
 * ⚠️ `runtime !== "host"` = 读不到,不是「没在跑」。
 * 挂了项目读项目的 `/live`,没挂项目读这条对话自己的 —— 与服务端忙闩同一个键。
 */
export async function liveTurnsOfContext(
  target: { readonly id: string; readonly projectId: string | null },
): Promise<ReadonlyArray<{ agentId: string; trigger: TurnTrigger }> | null> {
  if (target.projectId === null) {
    const live = (await api.getConversationLive(target.id)).live;
    return live.runtime === "host" ? live.turns : null;
  }
  const live = (await api.getProjectLive(target.projectId)).live;
  if (live.runtime !== "host") return null;
  return live.agents.flatMap((a) =>
    a.turn === null ? [] : [{ agentId: a.agentId, trigger: a.turn.trigger }],
  );
}

/** 请求序号(模块级):晚到的旧响应不许覆盖更新的那一份,也不许写进已经换掉的那条对话。 */
let convReqSeq = 0;
let listReqSeq = 0;
let olderReqSeq = 0;
let optimisticSeq = 0;

/**
 * 乐观轮的**回执超时**(模块级,键 = 乐观轮的本地 id)。到点时那条乐观轮还在(回执没来)
 * ⇒ 撤掉它并如实说一句 —— 只在**没有别的错误**占着那一格时说。
 */
const receiptTimers = new Map<string, ReturnType<typeof setTimeout>>();

export function clearReceiptTimer(localId: string): void {
  const timer = receiptTimers.get(localId);
  if (timer !== undefined) clearTimeout(timer);
  receiptTimers.delete(localId);
}

/**
 * 草稿第一句那条回执计时器的 id(模块级)。草稿没有轮可以挂 id,而回显到了
 * (`stores/events.ts` 的草稿落成)必须把它停掉 —— 否则新对话都开了,15 秒后还冒出一句
 * 「可能没发出去」。
 */
let draftReceiptId: string | null = null;

export function clearDraftReceipt(): void {
  if (draftReceiptId !== null) clearReceiptTimer(draftReceiptId);
  draftReceiptId = null;
}

function clearAllReceiptTimers(): void {
  for (const timer of receiptTimers.values()) clearTimeout(timer);
  receiptTimers.clear();
  draftReceiptId = null;
}

function armReceiptTimer(localId: string): void {
  clearReceiptTimer(localId);
  receiptTimers.set(
    localId,
    setTimeout(() => {
      receiptTimers.delete(localId);
      if (draftReceiptId === localId) draftReceiptId = null;
      useConversationsStore.setState((s) => ({
        turns: s.turns.filter((t) => t.id !== localId),
        // 草稿的第一句没等到回显 ⇒ 这条草稿重新可发(不然 `awaitingId` 会把人一直锁在这儿)
        awaitingId: false,
        error: s.error ?? {
          code: "send_unconfirmed",
          message: "没收到送达回执,这句话可能没发出去 —— 确认后可以再发。",
        },
      }));
    }, OPTIMISTIC_TTL_MS),
  );
}

/** REST 交出来的一页落在流的哪一端:第一页 / 往回翻的一页 / 增量取回的一页。 */
type StreamEdge = "first" | "older" | "newer";

/**
 * 把 REST 交出来的一页(升序)并进手上那一份之后的状态(**纯计算**,写盘由调用方做):
 * 轮按 id 归并;游标第一页两个端点都定、往回翻只挪 `oldest`、增量只挪 `newest`。
 */
function streamPageState(
  s: Pick<ConversationsState, "turns" | "stream">,
  msgs: readonly BmMessageView[],
  projectId: string | null,
  edge: StreamEdge,
  more: boolean | null,
  coverage: StreamCoverage,
): Pick<ConversationsState, "turns" | "stream"> {
  const page = msgs.map((m) => messageToTurn(m, projectId));
  const first = page[0];
  const last = page[page.length - 1];
  return {
    turns: mergeStreamTurns(page, s.turns, coverage),
    stream: {
      ...s.stream,
      loading: false,
      loaded: true,
      error: null,
      more: more ?? s.stream.more,
      ...(edge === "newer"
        ? {}
        : {
            oldest: first === undefined ? s.stream.oldest : cursorOf(first),
            loadingMore: false,
            olderError: null,
          }),
      // 往回翻的一页**不许**把 `newest` 拖回去
      newest: edge === "older" || last === undefined ? s.stream.newest : cursorOf(last),
    },
  };
}

const metaOf = (c: Pick<ConversationSummaryView, "kind" | "projectId" | "archivedAt" | "title">): ConversationMeta => ({
  kind: c.kind,
  projectId: c.projectId,
  archivedAt: c.archivedAt,
  title: c.title,
});

export const useConversationsStore = create<ConversationsState>((set, get) => ({
  conversationId: null,
  draft: false,
  awaitingId: false,
  draftAdoptedId: null,
  contextDecided: false,
  meta: null,
  contextNotice: null,

  conversations: [],
  conversationsLoading: false,
  conversationsLoaded: false,
  conversationsError: null,
  conversationsRevision: 0,

  turns: [],
  stream: INITIAL_STREAM,
  inFlight: {},
  inFlightOrder: [],
  currentTurn: null,
  lastUserEchoId: null,
  lastUserSend: null,
  remoteRunning: null,
  status: "connecting",
  error: null,
  queuedNote: null,
  steeredNote: null,

  async openConversation(id) {
    const cur = get();
    const same = cur.conversationId === id && (id !== null || cur.draft);
    const fromList = id === null ? undefined : cur.conversations.find((c) => c.id === id);
    const liveCount = id === null
      ? 0
      : inFlightTurns(cur).filter((t) => t.sessionId === id).length;
    // 换了一条:手上那一份是别的对话的 ⇒ 清掉。在飞的轮不清(它们按对话 id 认领)。
    // 回执计时器一并作废:那一句随着上一条对话离开了屏幕,等它回来时 REST 会交出已落库的那一份。
    if (!same) clearAllReceiptTimers();
    set({
      conversationId: id,
      draft: id === null,
      awaitingId: false,
      contextDecided: true,
      ...(same
        ? {}
          : {
            turns: [],
            draftAdoptedId: null,
            // 草稿没有可取的东西:直接算「取回过、是空的」(否则输入区上方一直写着「加载中」)
            stream: id === null ? { ...INITIAL_STREAM, loaded: true } : INITIAL_STREAM,
            // 坐标:历史里有这一行就用它(消息读面回来之前先按它算);没有就等读面,不拿上一条的顶上
            meta: id === null
              ? { kind: "open", projectId: null, archivedAt: null }
              : (fromList === undefined ? null : metaOf(fromList)),
            contextNotice: null,
            error: null,
            queuedNote: null,
            steeredNote: null,
            lastUserSend: null,
            lastUserEchoId: null,
          }),
      remoteRunning: null,
      status: liveCount > 0 ? "streaming" : "idle",
    });
    if (id === null) {
      void get().refreshRunning();
      return;
    }
    if (same && cur.stream.loaded) void get().loadConversation();
    else await get().loadConversation({ full: true });
    void get().refreshRunning();
    void get().markActiveRead();
  },

  acknowledgeDraftAdopted() {
    if (get().draftAdoptedId !== null) set({ draftAdoptedId: null });
  },

  async loadConversations() {
    const seq = ++listReqSeq;
    set({ conversationsLoading: true });
    try {
      // 归档的一起要:左栏「已归档」那一组读同一份,不为它多发一个请求
      const list = await api.listConversations({ includeArchived: true });
      if (seq !== listReqSeq) return;
      set((s) => {
        // 列表回来了 ⇒ 当前这条对话的坐标以它为准(立项之后类别变了、归档了,都从这里看到);
        // 列表里没有它(一条消息都没有的对话不进历史)⇒ 留手上那份。
        const row = s.conversationId === null ? undefined : list.find((c) => c.id === s.conversationId);
        return {
          conversations: list,
          conversationsLoading: false,
          conversationsLoaded: true,
          conversationsError: null,
          meta: row === undefined ? s.meta : metaOf(row),
        };
      });
    } catch (e) {
      if (seq !== listReqSeq) return;
      // 读不到 ⇒ 手上那一份照常显示,只记一句失败(不把「读不到」渲染成「没有」)
      set({ conversationsLoading: false, conversationsError: errorMessage(e) });
    }
  },

  async loadConversation(opts) {
    const id = get().conversationId;
    if (id === null) return;
    const seq = ++convReqSeq;
    // 在途的「加载更早」作废:整页重取会换掉「最旧那条」的坐标。
    ++olderReqSeq;
    const held = get().stream;
    // 第一页的三种情形:点名要整页 / 手上还没有已落库的行。其余都是增量。
    const full = opts?.full === true || held.newest === null;
    set((s) => ({
      stream: { ...(full ? INITIAL_STREAM : s.stream), loading: true, error: null },
    }));
    try {
      // 增量偶尔会攒下比一页更多的(断得久 + 那边一直在出活)⇒ 接着从新的游标往后取。
      for (let round = 0; round < 4; round++) {
        const issuedAt = Date.now();
        const r = await api.getConversationMessages(id, {
          limit: api.CONVERSATION_PAGE,
          ...(full ? {} : { after: get().stream.newest }),
        });
        // 期间换了一条对话 / 又发了一次重取 ⇒ 这一份数据不作数。
        if (seq !== convReqSeq || get().conversationId !== id) return;
        const msgs = Array.isArray(r.messages) ? r.messages : [];
        set((s) => ({
          ...streamPageState(
            s, msgs, r.conversation.projectId, full ? "first" : "newer", full ? r.more === true : null,
            // 这一页之后还有更新的 ⇒ 它还没覆盖到最新,本地轮先不动
            { issuedAt, exhaustive: !full && r.more !== true },
          ),
          meta: metaOf(r.conversation),
        }));
        if (full || r.more !== true || msgs.length === 0) break;
      }
    } catch (e) {
      if (seq !== convReqSeq || get().conversationId !== id) return;
      // 读不到 ⇒ 手上那一份照常显示,只记一句失败
      set((x) => ({ stream: { ...x.stream, loading: false, error: errorMessage(e) } }));
    }
  },

  async loadOlder() {
    const st = get().stream;
    const id = get().conversationId;
    const before = st.oldest;
    if (id === null || st.loadingMore || !st.more || before === null) return;
    const seq = ++olderReqSeq;
    set((s) => ({ stream: { ...s.stream, loadingMore: true, olderError: null } }));
    try {
      const r = await api.getConversationMessages(id, { limit: api.CONVERSATION_PAGE, before });
      // 翻页期间换了对话 / 整页重取了 ⇒ 这一页的坐标已经不作数,作废
      if (seq !== olderReqSeq || get().conversationId !== id) return;
      set((s) => ({
        ...streamPageState(s, Array.isArray(r.messages) ? r.messages : [], s.meta?.projectId ?? null, "older", r.more === true,
          { issuedAt: Date.now(), exhaustive: false }),
      }));
    } catch (e) {
      if (seq !== olderReqSeq || get().conversationId !== id) return;
      set((x) => ({ stream: { ...x.stream, loadingMore: false, olderError: errorMessage(e) } }));
    }
  },

  async markActiveRead() {
    const { conversationId, conversations } = get();
    if (conversationId === null) return;
    const row = conversations.find((c) => c.id === conversationId);
    // 没有未读就不发请求(每一次回合收口都会走到这里)
    if (row === undefined || row.unread === 0) return;
    // 先把本地那一行清零:列表上的「没看过」不该等一个往返。标不成也不影响阅读 ——
    // 下一次列表刷新会把服务端那份带回来。
    set((s) => ({
      conversations: s.conversations.map((c) => (c.id === conversationId ? { ...c, unread: 0 } : c)),
    }));
    try {
      await api.markConversationRead(conversationId);
    } catch {
      /* 如上:下一次刷新自愈 */
    }
  },

  async archiveConversation(id, archived) {
    try {
      await api.setConversationArchived(id, archived);
      set((s) => ({ conversationsRevision: s.conversationsRevision + 1 }));
      void get().loadConversations();
    } catch (e) {
      set({ error: { code: "archive_failed", message: errorMessage(e) } });
    }
  },

  sendMessage(text): boolean {
    const { conversationId, draft, awaitingId, contextDecided, meta } = get();
    const socket = useConnectionStore.getState().socket;
    if (!socket) return false;
    // 首屏还没决定打开哪一条 —— 没有可发送的对话(而不是发进 void)
    if (conversationId === null && !draft) return false;
    // 草稿的第一句已经发出、id 还没回来:这时再发一句 `null` 会被服务端当成「再新开一条」
    if (awaitingId) {
      set({
        error: {
          code: "send_pending",
          message: "第一句话还没落到对话里 —— 等一下再发。",
        },
      });
      return false;
    }
    const projectId = meta?.projectId ?? null;
    const socketStatus = useConnectionStore.getState().socketStatus;
    // 提示已经显示过了,用户开始说话 ⇒ 它不该一直挂着。
    set({ contextNotice: null });
    let optimisticTurn: Turn | null = null;
    const localId = `u_${Date.now().toString(36)}${(optimisticSeq++).toString(36)}`;
    if (conversationId !== null) {
      optimisticTurn = {
        ...newTurn(localId, "user", null, projectId, { source: "turn", trigger: { kind: "user" } }, conversationId),
        blocks: [{ kind: "text", text }],
        optimistic: true,
        localAt: Date.now(),
      };
      set((s) => ({ turns: mergeStreamTurns([optimisticTurn as Turn], s.turns) }));
      armReceiptTimer(localId);
    } else {
      // 草稿:没有 id 可标,不做乐观上屏 —— 回显(`message_start`)把新对话的 id 带回来时补出这一轮。
      // 回执计时器照 arm(到点没回显 ⇒ 这条草稿重新可发,并如实说一句可能没发出去)。
      draftReceiptId = localId;
      armReceiptTimer(localId);
      set({ awaitingId: true });
    }
    // **把「这一句发出去时上没上屏」记下来** —— server 的回显要靠它补出轮来(没上屏的那条路)。
    set({ lastUserSend: { text, optimistic: conversationId !== null } });
    // ⚠️ 发送仍可能失败(检查与发送之间连接断了)⇒ 把那句乐观上屏**撤掉**。
    const delivered = socket.send({ type: "send", conversationId, content: text });
    if (!delivered) {
      if (optimisticTurn !== null) {
        clearReceiptTimer(optimisticTurn.id);
        set((s) => ({ turns: s.turns.filter((t) => t !== optimisticTurn) }));
      } else {
        clearDraftReceipt();
      }
      set({
        awaitingId: false,
        lastUserSend: null,
        error: { code: "socket_disconnected", message: notSentMessage(socketStatus, "消息") },
      });
      return false;
    }
    return true;
  },

  sendInterrupt(): boolean {
    const conversationId = get().conversationId;
    const socket = useConnectionStore.getState().socket;
    if (!socket || conversationId === null) return false;
    // ⚠️ 判据是 **socket 返回的那个 `false`**(它看的是 `ws.readyState`),不是界面那份状态镜像。
    // 范围收窄(2026-11-10 用户裁决):`channel: "client"` = 只停**甲方通道**(业务经理)的回合。
    const delivered = socket.send({ type: "interrupt", conversationId, channel: "client" });
    if (!delivered) {
      set({
        error: {
          code: "socket_disconnected",
          message: notSentMessage(useConnectionStore.getState().socketStatus, "停止指令"),
        },
      });
      return false;
    }
    // **按完立刻补问一次运行态**:服务端那份是快照,用户按下停止的那一轮可能早就结束了;
    // 补问一次,灯与按钮立刻按事实收回。这一问**不是**等它停。
    void get().refreshRunning();
    return true;
  },

  async refreshRunning(): Promise<ReadonlySet<string> | null> {
    const { conversationId, meta } = get();
    if (conversationId === null) {
      set({ remoteRunning: null });
      return null;
    }
    const target = { id: conversationId, projectId: meta?.projectId ?? null };
    try {
      // ⚠️ `runtime !== "host"` = 读不到 ⇒ `remoteRunning = null`(「没有服务端信息」,不是「没人跑」)。
      const running = await liveTurnsOfContext(target);
      // 迟到的响应不许覆盖已经换过的对话
      if (get().conversationId !== conversationId) return null;
      if (running === null) {
        set({ remoteRunning: null });
        return null;
      }
      // 判据与 `channelOf` 的第 4 步同源:甲方亲口发起 ⇒ 甲方通道;三类客户端待办 ⇒ 甲方通道;其余 ⇒ 内部。
      let client = false;
      let internal = false;
      for (const t of running) {
        const tr = t.trigger;
        const reachesClient =
          tr.kind === "user" || (tr.kind === "todo" && todoKindReachesClient(tr.todoKind));
        if (reachesClient) client = true;
        else internal = true;
      }
      set({ remoteRunning: { client, internal } });
      // 同时交出「此刻占着闩的那些 agent」—— 本地哪几轮过期了的判据输入(`staleTurnIds`)。
      return new Set(running.map((t) => t.agentId));
    } catch {
      // 读不到 ≠ 没在跑 —— 如实清成「没有服务端信息」,让本地 `inFlight` 说话。
      if (get().conversationId !== conversationId) return null;
      set({ remoteRunning: null });
      return null;
    }
  },

  reset() {
    // 在途的取回与回执超时一并作废:它们回来时写的已经是重置之后的那份状态了。
    convReqSeq += 1;
    listReqSeq += 1;
    olderReqSeq += 1;
    clearAllReceiptTimers();
    set({
      conversationId: null,
      draft: false,
      awaitingId: false,
      draftAdoptedId: null,
      contextDecided: false,
      meta: null,
      contextNotice: null,
      conversations: [],
      conversationsLoading: false,
      conversationsLoaded: false,
      conversationsError: null,
      turns: [],
      stream: INITIAL_STREAM,
      inFlight: {},
      inFlightOrder: [],
      currentTurn: null,
      lastUserEchoId: null,
      lastUserSend: null,
      remoteRunning: null,
      error: null,
      status: "idle",
      queuedNote: null,
      steeredNote: null,
    });
  },
}));

/** 当前打开的这条对话挂的项目(`null` = 没挂项目 / 还没定)。 */
export function activeProjectIdOf(s: Pick<ConversationsState, "meta">): string | null {
  return s.meta?.projectId ?? null;
}
