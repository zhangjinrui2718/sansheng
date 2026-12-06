/**
 * Sansheng Chat Store · Zustand(项目为中心)
 *
 * ── 旧 → 新 的模型变化(整份重写)────────────────────────────────
 *
 * 旧 store 以 `conversationId` 组织一切:`send` 命令带 conversationId、
 * `load_conversation` / `bus_replay` 拉总线历史、`plan_*` 事件累积计划卡、
 * `pending_question` 是瞬态消息。这些机制在新架构里**都不存在了**:
 *
 *   - 「项目」是一等实体,每个项目**一条连续对话** → 本项目 = `projectId`;
 *   - 计划已删,换成 works(工作项)→ 计划卡相关代码整段删除;
 *   - `pending_question`(瞬态消息)→ `client_question`(**工件,持久**)→
 *     前端不再在 store 里攒提问,而是收到事件后**回查后端**(见 `bumpRevisions`);
 *   - 总线已删 → `busStream` 整个字段删除。
 *
 * ── 2026-12-05:对话不再按项目切(批 1.2)──────────────────────────
 *
 * 用户原话:「把业务经理单独独立出来,业务经理管着非常多的项目,项目作为一个列表,
 * 而不是和业务经理的对话有关系」。存储没动(每个项目仍各存一条主对话),动的是这个
 * store 的语义:
 *
 *   - `turns` = **业务经理那条流**(跨项目):接待 + 全部项目的主对话 / 另开的线 /
 *     交付线,按时间归并;每条轮自带 `projectId` / `sessionId`,标签从 `sessionMeta` 查;
 *   - 「当前项目」(`projectId` / `intakeActive` / `sessionId`)= **说话的对象**
 *     (这句话发给哪个项目的主对话,还是「不指定项目」的接待会话),不再是「在看哪段对话」;
 *   - 对话线不再是可选择的二级目录:输入区只发往主对话(另开的线 / 交付线仍在流里可读)。
 *
 * ⚠️ 下面各字段上 2026-12-05 之前写的注释,凡是说「换项目 = 换了一整条对话 / 清空 turns」
 *    的,描述的都是旧模型 —— 以每个字段**现在**的说明为准。
 *
 * ── 一条纪律:事件只是「有变更」的信号,真值回查后端 ────────────────
 *
 * WS 推来的 `work_changed` / `client_question` 只带增量
 * (一句 status / 一个 id),不带完整视图。store 因此**不自己拼数据**,只递增
 * `projectRevision` / `projectsRevision`,让页面按需回查 `GET /api/...` 拿权威数据。
 * 这样前后端不会有两份会漂移的真相。
 */
import { create } from "zustand";
import {
  eventProjectId,
  todoKindReachesClient,
  type ArtifactAcceptanceView,
  type BmMessageView,
  type ConversationKind,
  type DeliveryVerdict,
  type MessageOrigin,
  type ProjectSummary,
  type ServerEvent,
  type SessionMessageView,
  type TurnTrigger,
  type TurnTriggerKind,
  type TriggerTodoKind,
  type WsToolInfo,
} from "@shared/types/platform";
import * as api from "../lib/api";
import { invalidateHarnessCache, staleTurnIds, turnMayReachClient } from "../lib/data";
import { errorMessage, type MessageCursor } from "../lib/api";
import type { PlatformSocket, SocketStatus } from "../lib/ws";

export type Role = "user" | "assistant" | "system";

/**
 * 一个 turn 内的逻辑块。与旧 `shared/types/chat.ts` 的 `Block` 相比:
 * `plan` / `delivery` 两个成员已删除(计划概念已删),其余形状不变 ——
 * MessageList / ToolCallCard / ThinkingBlock 因此只需改 import,不用重写渲染。
 */
export type Block =
  | { kind: "thinking"; text: string }
  | { kind: "text"; text: string }
  | { kind: "tool"; tool: WsToolInfo };

/**
 * **这一轮是从哪个封套建出来的**(设计 1 §2.10 的通道分离,W2-④)。
 *
 * ⚠️ **W3-① 起它不再是前端自己的类型** —— 它就是契约里的
 * `MessageOrigin`(`shared/types/platform.ts`)。原因:落库行也要带同一个形状
 * (`SessionMessageView.origin`,migration 019),而那两处若各写一份,「刷新之后
 * 判据消失」那个 bug 会以「两份形状漂开」的形式**复发**。现在:
 *
 *   - 实时流:`originOfMessageStart` 读 `message_start` 的 `source` / `trigger`;
 *   - 刷新回填:`SessionMessageView.origin` **直接就是**这个类型;
 *   ⇒ 两条路产出同一个形状,`channelOf` 只认它一个。
 *
 * 两个维度合成一个字段,**不是两个平铺字段**:
 *
 *   - `source: "turn"` —— 回合封套(`TurnMessageStart`)。它**必须**带
 *     `trigger`(这一轮为什么存在)。
 *   - `source: "broadcast"` —— 播报封套(`BroadcastMessageStart`,`tell_client`
 *     投递给甲方的那条独立消息)。它**没有** `trigger`,而且是结构性的:
 *     播报无条件显示,不能被任何「回合级」判据连坐。
 *   - `source: "unknown"` —— **判据缺失**(不是「内部」)。两个来源:
 *     ① REST 回填一条 **019 之前写入的存量行**(那两列当时没被记录);
 *     ② `tool_start` 抢先建轮(`message_start` 还没到)。
 *
 * ── 为什么把 `trigger` 嵌进 `source` 而不是平铺两个字段 ──────────────
 *
 * 与契约同一条纪律:`{ source: "broadcast"; trigger: … }` 这种组合在**线上**
 * 根本不可能存在(`_BroadcastMustNotCarryTrigger` 是契约里的编译期断言)。
 * 平铺两个可空字段就等于把那个不可能的态重新变得可写 —— 而它一旦被写出来,
 * 「播报的显示判据」就又能被 `trigger` 顺手判错一次。这里让它**编译不过**。
 *
 * ── 为什么 `"unknown"` 是一个**显式取值**,而不是 `null` ─────────────
 *
 * 折成 `null` 之后 `channelOf` 里一个 `??` 或一次 `if (!origin)` 就会把
 * 「没有判据」静默当成某一侧 —— 而两条通道各错一次都要出人命(见 `channelOf`
 * 的说明)。第三个取值强制每一个读者显式表态。
 *
 * ── `trigger` 带 `kind` + **可选的** `todoKind`(migration 022 之后)────
 *
 * 019 只落 `trigger_kind`,`todoKind` 当时「不参与通道判定、也没有第二个读者」——
 * 那个判断在 2026-10-06 之后**不再成立**:`CLIENT_FACING_TODO_KINDS` 那三类待办
 * 的正文要进甲方通道,读面的判据就落在这条上。于是 022 把它落库,
 * `MessageOrigin` 的 `trigger` 随之多出一个**可选**的 `todoKind`
 * (可选而不是必填:`session_messages.todo_kind` 是可空列,022 之前的存量行是
 * `null`,**回填是编造**)。
 *
 * 两条路因此仍产出**同一个形状**:流式从 WS 封套取,刷新从库里的两列合成;
 * 两边缺 `todoKind` 时都退到「一律内部通道」(fail-closed)。
 */
export type TurnOrigin = MessageOrigin;

export interface Turn {
  /** = 后端那条消息的 `messageId`(轮表的键,见 `ChatState.inFlight`)。 */
  id: string;
  /**
   * 这一轮属于哪个**上下文**。取值域与 `message_start` / `tool_start` 信封上的
   * `projectId` 逐字同义:**`null` = 接待会话**(不是「没有项目」)。
   *
   * 为什么轮必须自己记着它(而不是从 store 的 `projectId` 推):一条 WS 连接上
   * 跑着**所有**项目的事件(`hub.broadcast()` 向所有连接扇出,不按项目过滤),
   * 而 `agent_end` 要 flush 的只能是**它自己那个上下文**的轮 —— 见下面
   * `ChatState.inFlight` 里记的那条跨项目截断。
   */
  projectId: string | null;
  /**
   * 这一轮落在**哪条对话线**上(migration 024)。**必填** ——
   * 一个项目下面可以有多条线,而按 `projectId` 过滤会把**所有线**混进同一个面板
   * (那在「一个项目一条对话」的年代是对的)。
   *
   * ⚠️ **它和 `projectId` 是两个维度**:`projectId` 答「哪个项目」,
   * `sessionId` 答「这个项目里的哪条线」。接待会话的 `sessionId` 是那唯一一条
   * 接待会话的 id —— 它**不是** `null`(null 在这里是「读不到」,不是「没有」)。
   */
  sessionId: string;
  role: Role;
  blocks: Block[];
  startedAt: number;
  endedAt?: number;
  usage?: { input: number; output: number };
  isStreaming?: boolean;
  /**
   * 谁在说话。**`null` = 甲方** —— 与 `message_start.agentId` /
   * `tool_start.agentId` / `SessionMessageView.agentId` /
   * `session_messages.agent_id` 四处**逐字同义**,不新造取值域。
   *
   * A2 只负责**存**(两个能建轮的事件 + REST 回填那条路径);过滤与标注是 A3 的活,
   * 而 **A3 已经落地**:`web/src/lib/data.ts` 的 `channelOf` 用它做两跳判定
   * (`agentId → 成员 role → clientFacing`),`MessageList` 据此把轮分到
   * 甲方通道 / 内部通道并显示被滤掉的条数。
   *
   * ⚠️ **W2-④ 起它不再是主判据** —— `channelOf` 现在先看 `origin`(这一轮
   * 为什么存在 / 这个封套是谁发的),`agentId` 只用来答「是不是甲方自己说的」;
   * 角色的 `clientFacing` 两跳退化成 `origin === unknown` 时的回退(见 `origin`)。
   */
  agentId: string | null;
  /**
   * 这一轮是从哪个封套建出来的(见 `TurnOrigin`)。**建轮那一刻定盘** ——
   * `delta` / `message_end` 不带这两维(与 `agentId` 同一条纪律,设计 1 §2.10.2)。
   *
   * 判据是**「为什么有这一轮」与「这个封套是谁发的」两个正交维度**,不是「谁在
   * 说话」:`worker` 被工件叫醒的那一轮、业务经理被 `report_downstream` 叫醒的
   * 那一轮,说话人没变(`agentId` 照旧),但**正文不是对甲方说的话**。
   */
  origin: TurnOrigin;
  /**
   * **这一轮是乐观上屏出来的**(`sendMessage` 里甲方刚发出、服务端还没回执)。
   *
   * 它的 id 是前端自己编的(`u_…`),不是落库那条消息的 id ⇒ REST 那一层永远不会
   * 「按 id 认领」它。它的去留只由两件事决定:服务端的回显(`message_start(user)` 一到
   * 就换成真 id,见 `applyEvent`)与回执超时(`armReceiptTimer`)。重取**不许**碰它 ——
   * 抹掉就是「我说了话,它没了」(与 `sendMessage` 里撤回乐观轮那条纪律同一个方向)。
   */
  optimistic?: true;
  /**
   * **这一轮是本地产生的**(乐观上屏 / 回显补出来 / 收口 flush),已落库那一层还没按 id
   * 接手;值 = 产生那一刻的**本地**时间。
   *
   * 两个读者:次序(`byStreamOrder` —— 本地轮排在已落库那些之后,不拿浏览器时钟去跟
   * 服务端时钟比大小)与增量取回时的取舍(`mergeStreamTurns` —— 一次请求发出**之前**
   * 就已经收口的本地轮,如果那一页没交出来,它就不在这条流的窗口里)。
   */
  localAt?: number;
}

export type ChatStatus = "idle" | "streaming" | "error" | "connecting";

export interface ChatState {
  // ── 项目 ──
  projects: ProjectSummary[];
  projectsLoading: boolean;
  /**
   * 业务经理那条流的取数状态(见 `StreamState`)。
   *
   * ⚠️ 与 `error` 分开:`error` 会让对话页进入错误态、顶掉正在看的内容;
   * 而「这一页重取失败」只影响流本身 —— 手上还有上一次取回的那一份,该照常显示。
   */
  stream: StreamState;
  /**
   * **说话的对象是哪个项目**(2026-12-05 起)—— 这句话发给谁的主对话。
   *
   * ⚠️ 它**不再是「在看哪段对话」**:那条流是跨项目的,换它不清 `turns`。
   * 项目页 / 交付物 / 工件 / 成员 / 工作项仍按它决定「说的是哪个项目」。
   */
  projectId: string | null;
  /**
   * **说话的对象是「不指定项目」**(接待会话 —— 第一个项目之前那段,谈拢后立项)。
   *
   * 2026-12-05 起它是**缺省**的说话对象:零项目、或有项目但还没点过,都是它。
   * (旧版「有项目时刻意不进接待」的理由是「进了接待就只剩一段空对话」——
   * 那条流跨项目之后这个理由不成立了。)
   *
   * 为什么不把它编码成 `projectId === null`:null 还有一个含义 —— **列表还没回来 /
   * 首屏还没决定**。合法组合:`(true, null)` 说话对象是接待;`(false, id)` 是某个项目;
   * `(false, null)` 只在首屏决定之前出现(那时输入区不许发)。
   */
  intakeActive: boolean;
  /**
   * **说话对象那条线**(主对话)的 id —— 发送与乐观上屏都用它;`null` = 还解析不出来。
   *
   * 2026-12-05 起**输入区只发往主对话**(另开的线 / 交付线仍在流里可读,但不再是
   * 可选择的落点)。它从 `sessionMeta` 里按说话对象解析(见 `mainSessionIdOf`);
   * 一个还没说过话的项目在这里是 `null` —— 那时**不做乐观上屏**,发送时也不带
   * `sessionId`(契约里它可选,省略 = 服务端按项目解析出主对话)。
   *
   * ⚠️ 接待会话的发送**从不**带 `sessionId`(全局只有那一条),所以接待中它是 `null`。
   */
  sessionId: string | null;
  /**
   * 每条会话在业务经理那条流里的坐标与标签 —— 从流的读面
   * (`GET /api/bm/messages` 的 `sessionLabel` / `sessionKind` / `projectId`)里带回来,
   * 键 = sessionId。**在飞的轮靠它标出「这句说的是哪个项目、哪条线」**。
   *
   * ⚠️ 一条**刚出生**的会话(第一条消息正在流)在这里还没有条目:那时只标得出项目名,
   * 线名要等这一轮收口、流重取之后才补上 —— 不编一个。
   */
  sessionMeta: Record<string, BmSessionMeta>;
  /** 首屏上下文是否已经决定过(见 `decideInitialContext`)。 */
  contextDecided: boolean;
  /**
   * **上下文刚刚换过,以及为什么**(`null` = 没换过)。
   *
   * ⚠️ **2026-10-06 真机事故的修复**。接待会话里立项之后,服务端会把接待会话的
   * 消息**整体迁进新项目**并删掉接待会话(C4 的设计:那段对话就是立项背景)。
   * 客户端随即切到新项目 —— 但**切换是静默的**,而用户刚经历的是「我发了一句话,
   * 等了很久,界面变了,我的话不知道去哪了」。
   *
   * 迁移本身是对的(不留着接待会话是因为它的工具面是接待模式的)。缺的是
   * **告诉任何人它发生过** —— 7-N:见不到的现场等于没有现场。
   *
   * ⚠️ 它是**前端状态**,不落库:库里不该为一次界面提示多一行 `system` 消息
   * (`session_messages` 的 `kind='system'` 只有两个生产者,都是平台自己的事实)。
   */
  contextNotice: string | null;
  /** 当前项目的工作项 / 工件 / 提问发生变更 —— 详情页据此回查。 */
  projectRevision: number;
  /**
   * **运行态**的 revision —— 成员页「正在做什么」区与工件页 DAG 的在跑标记据此回查。
   *
   * 为什么与 `projectRevision` 分开:那一位是一个**粗**信号(任何项目里一个回合
   * 结束都推它),而它带的读者会重拉整个项目的工件 / 对话 / 工作项。运行态要的
   * 是**立刻**跟着 `message_start` / `tool_start` / `agent_end` 动 —— 把它挂在
   * projectRevision 上等于让每一个工具调用触发一次全项目重拉。
   *
   * ⚠️ 它**不是**「现在有没有人在跑」的真相,**只是一个『去查一下』的敲门砖**:
   * 真相永远来自 `GET /api/projects/:id/live`(见 `lib/data.ts` 的
   * `useProjectLive`)。WS 会断,库与宿主不会。
   */
  activityRevision: number;
  /**
   * **执行轨迹**(`turn_events` ·「他做了什么」)的 revision —— 成员面板那一块据此回查。
   *
   * 为什么再单独一位:`activityRevision` 的读者是运行态(`message_start` /
   * `tool_start` 一到就要动),而轨迹是**工具调用结束**那一刻才落行的
   * (服务端先落库、后广播 `tool_end`)。挂在前者身上等于让每个工具调用的**开始**
   * 也触发一次轨迹重拉 —— 那时行还没写,拉回来的是旧数据。
   *
   * 与它们一样只是『去查一下』的敲门砖,不是真相;真相在库里。
   */
  turnLogRevision: number;
  /** 项目列表本身的变更(新建 / 状态变化 / 待答问题数变化)。 */
  projectsRevision: number;

  // ── 对话 ──
  /**
   * **业务经理那条流**(2026-12-05 起跨项目):已收口的轮 —— 已落库那一层
   * (`loadBmStream` 取回的消息,按服务端时钟排)+ 本地那一层(乐观上屏的那一句、
   * 回显补出来的、刚被 `agent_end` flush 出来、REST 还没按 id 接手的轮,排在后面)。
   * 接待 + 全部项目都在里面;每条轮自带 `projectId` / `sessionId`。次序见 `byStreamOrder`。
   *
   * 两层怎么合、本地轮什么时候算被接手 —— 判据在 `mergeStreamTurns`(纯函数)。
   *
   * ⚠️ 已落库那一层**只装可能上甲方通道的行**(服务端预筛),且 `stream.filterProjectId`
   * 给了就只取那个项目的;本地那一层不分项目(在飞与刚收口的轮都有),页面按过滤筛它们。
   */
  turns: Turn[];
  /**
   * **进行中的轮表,键 = `messageId`**(设计 1 §2.10.3 的修法)。
   *
   * ── 为什么不能只有一个槽 ─────────────────────────────────────────
   *
   * 后端一个回合里可以**并发存在多条消息**:业务经理「先说话 → 调 `tell_client`
   * 播报 → 再说话」时,播报会在回合**内部**发一整套独立信封
   * (`hub.ts` 的 `message_start(msgB)` + `delta` + `message_end`,`tools/client.ts`
   * 里是 `await`)—— 而 `msgA` 的正文还没流完。只有**一个** `currentTurn` 槽时,
   * `message_start(msgB)` 直接把它覆盖掉,随后回来的 `delta(msgA, 后半段)`
   * 没有 `messageId` 校验、就往 `msgB` 上追加 ⇒ **前半段正文从没进过任何一轮**,
   * 而刷新后 REST 又给出两条独立消息 ⇒ 流式视图与刷新后视图不一致,
   * 且「少了半段」在界面上看不出来(§2.10.3 探针,修复前实测)。
   *
   * ── 语义 ────────────────────────────────────────────────────────
   *
   * - **建轮**只有两处:`message_start(role: "assistant")` 与 `tool_start`
   *   (后者带 `agentId`,设计 1 §2.10.2)—— 身份在建轮那一刻就定了。
   * - `delta` / `thinking_delta` / `message_end` / `tool_end` **只找它自己那个
   *   `messageId`**;**找不到就丢**(沿用「不猜角色」纪律:猜错角色是把用户的话
   *   永久写成助手消息,丢一个 delta 最多少几个字)。
   * - `message_end` 只**收口**自己那一轮(`isStreaming: false` + usage),
   *   **不移出轮表** —— 同一回合后面还可能有它的迟到 delta(§2.10.3 的探针里
   *   `delta(msgA,"BBB")` 就在 `message_end(msgB)` **之后**)。
   * - `agent_end` 才把**它自己那个上下文**的轮按开始顺序一起 flush 进 `turns`
   *   (判据是 `turn.projectId === e.projectId` 的**恒等比较** —— 见下面那条
   *   跨项目截断;`null` = 接待会话,是一个真上下文,不是「通配」)。
   *
   * ── 为什么每轮都要记 `projectId`(bug②,实测)────────────────────────
   *
   * `appSocket.ts` 把这条连接上的**全部**事件无条件灌进 store,而
   * `hub.broadcast()` 是向所有连接扇出、**不按项目过滤**的。于是「用户坐在项目 A
   * 看它流」与「排空器在项目 B 跑 pm/qa」共用同一条事件流,修前的 `agent_end`
   * **把整张表一起 flush**(不看到底是谁的回合):
   *
   *     A message_start(a1) → A delta(a1,"前半")
   *     B message_start(b1) → B delta(b1,"B 的产出")
   *     B agent_end        ⇒ a1 被 flush 出表 + inFlight 清空
   *     A delta(a1,"后半") ⇒ 表里没有 a1 ⇒ **整段丢字(A 被截断)**
   *
   * 丢字发生在**数据层**(`delta` 按 `messageId` 认领、找不到就丢 —— §2.10.3
   * 「不猜角色」的同一条纪律),**渲染层救不了**:从没进过 `inFlight` 的 delta
   * 没有任何地方能补回来。
   *
   * ⚠️ **它不是 A2 引入的**:单槽时代 `delta` 的守卫是
   * `const cur = get().currentTurn; if (!cur) return;`(`git show b5dac9b^:`
   * 第 363-364 行),B 的 `agent_end` 把 `currentTurn` 置 null 之后,A 的迟到
   * delta 同样被丢。A2 改变的是「一次 `agent_end` 能 flush 几轮」—— 那个 N
   * 现在**可以跨项目**。
   */
  inFlight: Record<string, Turn>;
  /**
   * 进行中轮的**开始顺序**。
   *
   * `Record` 自己没有顺序,而 `agent_end` flush 出来的次序必须稳定 ——
   * `startedAt` 是 `Date.now()`,同一毫秒内建的两轮排序会是任意的(单测里必然同毫秒),
   * 所以顺序必须显式存,不能从 `startedAt` 推。
   */
  inFlightOrder: string[];
  /**
   * **兼容指针**:最近一次被写入的进行中轮(`message_start` / `tool_start` /
   * 任一 delta / `message_end` 都会同步它)。
   *
   * 它**不是**存储 —— 存储是上面的 `inFlight`。
   *
   * ⚠️ **今天它在 `web/src/` 里没有读者**(A2 写下这段时说「渲染层只读这一个
   * 字段」,而 A3 已经落地:`features/chat/MessageList.tsx` 现在消费
   * `inFlightTurns()` 并把结果过一遍 `partitionTurns`,不再看这个指针)。
   * 保留并继续维护它有两个理由:
   *   1. `web/src/stores/chat.ts` 之外仍有测试在读它;
   *   2. 一个**指向已收口那一轮**的指针是比 `null` 更难查的错 —— 所以 `agent_end`
   *      只在它指向的轮真的被收口时交接(见那个分支)。
   */
  currentTurn: Turn | null;
  /**
   * server 回显「用户自己那条消息」时用的 messageId。
   *
   * 后端对用户消息**也**广播 `message_start(user)` + `delta` + `message_end`
   * (协议是统一信封,见 `host/serve.ts`);而前端在 sendMessage 里已经把用户那句话
   * 乐观上屏了,所以 `message_start(user)` 直接 return。
   *
   * **但那个 return 曾经漏掉一件事:没记住「这个 messageId 是用户的」。**
   * 于是紧随其后的 `delta(用户原文)` 走到 `currentTurn ?? newTurn(..., "assistant")`
   * ——`currentTurn` 是 null(user 轮进了 `turns`,不在 `currentTurn`)——
   * **用户自己的话被建成一个助手轮**。
   *
   * happy path 下它只是几秒的重复显示(助手 `message_start` 到达时覆盖掉);
   * 但若这一轮在助手 `message_start` 之前失败或被中断,`agent_end` 会把这个幽灵轮
   * append 进 `turns` —— **用户的字就永久变成一条助手消息**。
   *
   * 真机证据:某轮 WS 收到的 delta 累计 543 字符 = 落库助手正文 458 + 用户那句 85。
   *
   * ── A2 之后它还需要吗:需要,但它不再是唯一的防线 ────────────────────
   *
   * 换成轮表之后,用户那条 delta **本来就找不到轮**(`message_start(user)` 不建轮,
   * 表里没有那个 `messageId`)—— 所以幽灵轮在今天已经不可能由这条路径产生。
   * 这条判断仍然**逐字保留**,理由是它记的是另一件事:**「这个 id 是甲方的」这件事
   * 本身**,与「表里有没有它」无关。保留它 = 将来若有人给 user 轮也建一条(合理需求,
   * 比如把回显用来做已送达标记),不会顺手把幽灵气泡复活。**A1 未改动它**
   * (`git show --stat 9bfad0f` 里没有 `web/src/stores/chat.ts`;它由 `f9174b5` 引入)。
   */
  lastUserEchoId: string | null;

  /**
   * 上一次 `sendMessage` 的**原文**,以及那一轮**有没有乐观上屏**。
   *
   * ── 为什么需要它(2026-10-07 真机:接待里甲方的话根本不显示)────────
   *
   * 接待会话里 `sendMessage` 的 `line` **恒为 `null`**(见那个函数:`intakeActive`
   * 时根本不发 `sessionId`,而乐观上屏以 `line !== null` 为条件)⇒ **接待里不做
   * 乐观上屏**。可是 `message_start` 的 user 分支**假设已经上屏了**:
   * 它只记 `lastUserEchoId` 就 `return`,**不建轮**;随后 `delta` / `thinking_delta`
   * 又都按 `lastUserEchoId` 跳过。
   *
   * ⇒ 两边各让一步的结果是**没有一条路给接待里那句甲方的话建轮**:
   * 屏幕上只剩业务经理的回复,甲方自己说的话**只有刷新(或重进接待,REST 重取)
   * 才看得到**。真机现象正是「我发的信息怎么看不到了」+「刷新页面也能看到」。
   *
   * 判据放在这里而不是 `intakeActive` 上:发送与回显之间上下文可能已经变了,
   * 而「这一句我到底上没上屏」是**发送那一刻的事实**,不该事后推断。
   */
  lastUserSend: { readonly text: string; readonly optimistic: boolean } | null;

  /**
   * **服务端说「此刻这个上下文有回合在跑」** —— 刷新 / 切换之后补那盏灯。
   *
   * ── 为什么必须有它(2026-10-07 真机)────────────────────────────
   *
   * 顶部那盏灯(`surfaceStatusOf`)此前**只**由 WS 实时事件推出来
   * (`message_start` 建轮 → `delta` 追加 → `agent_end` 收口),而 **WS 没有回放**;
   * 加上 `selectProject` 会清 `inFlight` —— 于是「刷新页面」或「切走再切回来」时,
   * 一个**还在跑**的回合在屏幕上变成「就绪」。甲方以为它没动,其实它正在动。
   *
   * 「此刻」的真相在 `GET /live`(项目)+ `GET /api/intake/live`(接待),
   * 由 {@link ChatState.refreshRunning} 取回。
   *
   * ⚠️ **它是兜底,不是第二处真相**:本地一旦收到这个上下文的任何
   * `message_start` / `agent_end`,就把它清成 `null` —— 那时 `inFlight` 已经是
   * 更准的一份,继续留着它只会让一盏灯在回合结束后仍亮着(那正是「系统挂了而界面
   * 还在显示正在跑」的镜像,`lib/data.ts` 的 `liveForDisplay` 记着这条纪律)。
   *
   * `null` = **没有服务端信息**(还没查 / 查失败 / 已被本地事件取代)——
   * 它不代表「没在跑」,所以判据里必须与「查过了、没在跑」分开。
   */
  remoteRunning: { readonly client: boolean; readonly internal: boolean } | null;

  // ── 运行态 ──
  modelId: string | null;
  provider: string | null;
  status: ChatStatus;
  error: { code: string; message: string } | null;
  /**
   * **最近一句排队提示**(036,2026-11-22):甲方在收件人正跑回合时说了话,
   * 服务端落库排队并广播 `message_queued` —— 这格存的是那条事件。
   *
   * ⚠️ **消息本体照常进消息流**(它已落库并广播),这格只服务**那一句之外的
   * 话**:「他现在顾不上,这句话会在他下一轮带上」。渲染层只在
   * `sessionId` 与当前线一致时显示(别的那线的排队不该在这条线下面冒一行)。
   *
   * 过期:那条线上一次 `agent_end`(回应回合的边界)即清 —— 与
   * `code:"busy"` 错误同一条「回合收口时过期」的纪律。
   *
   * `projectId` 可以是 `null`:没挂项目的对话里也会排队(批 3 起不再拒收)。
   */
  queuedNote: { projectId: string | null; sessionId: string; messageId: string } | null;
  /**
   * 036 排队提示的**姊妹**(补话,2026-11-25):最近一句「这句话已经补进当前这一轮」。
   *
   * 与 `queuedNote` 的区别只有一处 —— 那句话**不等下一轮**:当前这批工具调用
   * 跑完后就会送进模型。两者互斥(服务端一句话只报其中一种),过期点相同
   * (那条线上一次 `agent_end`)。
   */
  steeredNote: { projectId: string | null; sessionId: string; messageId: string } | null;
  currentUsage: { input: number; output: number };
  totalUsage: { input: number; output: number };
  socket: PlatformSocket | null;
  /**
   * **传输层的连接状态**(`lib/ws.ts` 的 `SocketStatus`)。
   *
   * ⚠️ 「连接断了」此前在整个界面上**没有任何一处看得见** —— 而它同时毁掉三件事:
   *
   *   · 输入框**永久死锁**(它读的是本地那张轮表;断线时那条 `agent_end`
   *     永远等不到 ⇒ 本地永远说「他在跑」);
   *   · 「■ 中断」按下去**没有反应**(命令在非 OPEN 时被静默丢弃);
   *   · 发出去的消息**乐观上屏**然后被静默丢弃 ⇒ 用户以为消息到了。
   *
   * ⇒ 这一格是**事实**,界面必须照它说话(见 `ChatSurface` 的连接横幅、
   * `interruptAvailableOf` 的第三个参数、`sendMessage` 的前置检查)。
   */
  socketStatus: SocketStatus;

  loadProjects(): Promise<void>;
  /**
   * 取业务经理那条流(2026-12-05)。`projectId`:`null` = 全部项目(含接待);
   * 给了就只看那个项目(换过滤会清空再取)。
   *
   * 两种取法,由 store 自己按手上有什么决定:
   *   · **第一页**(还没取回过 / 换了过滤 / `opts.full`):全局最新的 `limit` 条;
   *   · **增量**(其余时候):只取比手上最新那条**更新**的行 —— 断线期间落库的、
   *     刚开的交付线、别的页签发来的话,都从这条路补上。
   *
   * ⚠️ **两种都是合并,不是替换**(`mergeStreamTurns`):请求在途时甲方又发了一句
   * (乐观轮)、或别的项目刚收口一轮(flush 出来的轮),这份响应里还没有它们 ——
   * 整体替换会让它们消失到下一次重取(「我说了话,它没了」);往回翻出来的更早几页
   * 也不在这一页里。
   */
  loadBmStream(projectId: string | null, opts?: { full?: boolean }): Promise<void>;
  /**
   * 往回翻一页(「加载更早的消息」)。游标 = 手上已落库的最旧那条(`stream.oldest`);
   * 没有更早的(`stream.more === false`)或正在翻时什么都不做。
   */
  loadOlderBmStream(): Promise<void>;
  /**
   * 把**说话的对象**换成某个项目(2026-12-05 起它不再切「在看哪段对话」)。
   *
   * ⚠️ `notice` 是**给用户看的一句话**(切换原因)。它在切换时出现在对话页顶部,
   * 直到下一次切换或用户发消息为止 —— 因为「界面变了」这件事必须**有解释**。
   */
  selectProject(id: string, opts?: { notice?: string }): Promise<void>;
  /**
   * **首屏的说话对象**:拉项目列表之后决定。
   *
   * 2026-12-05 起**总是「不指定项目」**(接待会话)—— 零项目、或有项目但还没点过都一样:
   * 那条流跨项目,说话不先选项目也看得到所有对话。做成 store 动作而不是 App 里的
   * effect,是要**等列表拉回来再决定**(地址里的项目坐标会在列表回来后由
   * `useProjectCoordinate` 接手,与这里的先后无关:它切的项目会覆盖这里的缺省)。
   *
   * 幂等:`contextDecided` 置起后再调直接返回(StrictMode 双 effect 安全)。
   */
  decideInitialContext(): Promise<void>;
  /**
   * 把说话的对象换成**「不指定项目」**(接待会话):谈一个新项目。
   *
   * 这是「新建」按钮现在做的事 —— 它不打开一张 name / client / goal 表单。
   * 立项由业务经理在谈拢之后执行(`project_open`),服务端随后广播 `project_opened`。
   * ⚠️ 流是跨项目的:进接待**不清** `turns` / `inFlight`。
   */
  startIntake(): Promise<void>;
  /**
   * 问一次服务端「**此刻**这个上下文有没有回合在跑」,写进 {@link remoteRunning}。
   *
   * 调用点都是**本地状态归零或可能过期**的时刻:换说话对象(`selectProject` /
   * `startIntake`)与 WS 重连(`ready`)。失败时清成 `null`(读不到 ≠ 没在跑),不抛。
   *
   * ⚠️ **返回值 = 此刻占着闩的那些 agent**(服务端忙闩的粒度就是
   * `(上下文, agent)`)⇒ 它是「本地那一格过期了哪些轮」的判据输入
   * (见 `lib/data.ts` 的 `staleTurnIds`)。
   * **`null` = 读不到** ⇒ 调用方**不许**据此清理任何东西。
   */
  refreshRunning(): Promise<ReadonlySet<string> | null>;
  /**
   * 发一句话。**返回它到底有没有发出去。**
   *
   * ⚠️ `false` = **没发出去**(连接断了 / 没有 socket)。调用方据此**别清输入框**
   * —— 用户的话还在他手里,清掉就是「我说了话,它没了」。
   */
  sendMessage(text: string): boolean;
  /** 中断说话对象那个上下文正在跑的那一轮。**返回指令有没有发出去。** */
  sendInterrupt(): boolean;
  /**
   * **重连之后对账** —— 断线期间发生的事,本地一条事件都没收到过。
   *
   * 做三件事:① 重新问一次运行态(灯与中断入口按事实收回);② 按**服务端那份**把本地
   * 过期的那几轮收掉(否则它们永远挂在「推演中」);③ 整页重取那条流(断线期间落库的
   * 行、以及被改过坐标的行 —— 比如立项时从接待搬进项目的那些 —— 都从这一步找回来)。
   *
   * ⚠️ 流是跨项目的 ⇒ **别的上下文**里在飞的轮也看得见,它们同样需要对账:
   * 逐个上下文问一次服务端,用的还是同一条判据(`staleTurnIds`)。
   */
  resyncAfterReconnect(): Promise<void>;
  /** 回答问题(HTTP POST;WS 也有等价命令,前端统一走 HTTP 有回执)。 */
  answerQuestion(questionId: string, answer: string): Promise<boolean>;
  /**
   * **甲方验收一份交付物**(029,HTTP POST)。
   *
   * 返回**服务端重新算出来的**收货进展;失败返回 `null`(message 已进 `error`,
   * 就地显示 —— 四条拒收都是可执行的处置,不能吞)。
   */
  submitVerdict(
    artifactId: string,
    verdict: DeliveryVerdict,
    note?: string,
  ): Promise<ArtifactAcceptanceView | null>;
  attachSocket(s: PlatformSocket | null): void;
  reset(): void;
  applyEvent(e: ServerEvent): void;
}

/** 一条会话在业务经理那条流里的坐标与标签(键 = sessionId,见 `ChatState.sessionMeta`)。 */
export interface BmSessionMeta {
  /** `null` = 没挂项目的对话 */
  readonly projectId: string | null;
  readonly kind: ConversationKind;
  /** 服务端给的标签:另开的线用甲方起的名、交付线用交付物标题、项目对话是「主对话」 */
  readonly label: string;
}

/**
 * 业务经理那条流的取数状态(见 `ChatState.stream`)。
 *
 * ⚠️ `loaded` 与 `loading` 分开,是为了「加载中」与「还没有消息」不是同一句话:
 * 还没取回过就说「没有消息」,是把「还没查过」渲染成「没有」。
 */
export interface StreamState {
  /** 正在取(第一页 / 增量 / 立项后的整页重取) */
  loading: boolean;
  /** 至少成功取回过一次 */
  loaded: boolean;
  /** 最近一次取回失败的原因;`null` = 没失败。失败时手上那一份照常显示。 */
  error: string | null;
  /**
   * 游标的两个端点 —— 都是**已落库那一层**的坐标(`createdAt` 是服务端时钟,彼此可比;
   * 本地产生的轮不在这条轴上,见 `byStreamOrder`):
   *   · `oldest`:「加载更早」从它往前翻(`more` = 它之前还有没有);
   *   · `newest`:增量取回从它往后取。
   * `null` = 手上还没有已落库的行。
   */
  oldest: MessageCursor | null;
  newest: MessageCursor | null;
  /** 这个窗口之前还有没有更早的消息 */
  more: boolean;
  /** 正在往回翻一页 */
  loadingMore: boolean;
  /** 往回翻失败的原因;`null` = 没失败 */
  olderError: string | null;
  /**
   * 这条流按哪个项目取(`null` = 全部项目,含接待)。
   * ⚠️ 它只是**取数的范围**:在飞的轮不分项目(页面按它筛在飞的那一段)。
   */
  filterProjectId: string | null;
}

const INITIAL_STREAM: StreamState = {
  loading: false, loaded: false, error: null,
  oldest: null, newest: null, more: false,
  loadingMore: false, olderError: null, filterProjectId: null,
};

/**
 * 乐观轮最多等回执多久(毫秒)。回显正常几毫秒就到;过这么久还没到,说明那一句的
 * 回执丢了(发出之后连接断的 / 服务端拒了却没带上)—— 那时把乐观轮撤掉并如实说一句
 * (`armReceiptTimer`),而不是让它一直挂在流里冒充「已经发出去了」。
 */
export const OPTIMISTIC_TTL_MS = 15_000;

const byStartedAt = (a: Turn, b: Turn): number =>
  a.startedAt - b.startedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** 已落库那一层 = 0,本地产生的轮 = 1(见 `Turn.localAt`)。 */
function layerOf(t: Turn): number {
  return t.localAt === undefined ? 0 : 1;
}

/**
 * 流里的次序:**已落库的那一层在前**(服务端时钟),**本地产生的轮在后**(本地时钟)。
 *
 * 为什么不按时间混排:两层的时钟不是同一个 —— 本地轮的 `startedAt` 是浏览器时钟,
 * 已落库行的 `createdAt` 是服务端时钟;手机浏览器差几十秒很常见,混排会把刚发出的
 * 那一句排到几分钟前的消息中间去。而「本地轮比手上已落库的行都新」是真的:它们是
 * 上一次取回之后才产生的;增量取回会按 id 把它们换成已落库的那一份,自动回到时间轴上
 * 正确的位置。
 */
function byStreamOrder(a: Turn, b: Turn): number {
  return layerOf(a) - layerOf(b) || byStartedAt(a, b);
}

/** 一条已落库的轮在流那个全序上的坐标(`startedAt` 就是服务端的 `createdAt`)。 */
function cursorOf(t: Turn): MessageCursor {
  return { at: t.startedAt, id: t.id };
}

/** 一次取回**覆盖了什么** —— 增量取回时据此认定哪些本地轮已经被服务端那份对过账。 */
export interface StreamCoverage {
  /** 这一页覆盖哪个项目(`null` = 全部)—— 手上的轮不都在它的范围里 */
  readonly scope: string | null;
  /** 请求发出那一刻的本地时间 */
  readonly issuedAt: number;
  /** 这一页是不是「从游标起全覆盖」(增量取回才是;只取最新一页的不是) */
  readonly exhaustive: boolean;
}

/**
 * 把一批轮并进手上那一份(**纯函数,判据在这里**)—— `incoming` 按 id 覆盖
 * `held` 里同一条,其余照留。
 *
 * ── 为什么是合并而不是替换 ──────────────────────────────────────
 *
 * 取回的请求在途时,本地可能又多了轮:甲方刚发了一句(乐观上屏)、或别的项目刚收口
 * 一轮(`agent_end` flush 出来)。这份响应里**还没有它们** —— 整体替换会让它们消失
 * 到下一次重取,而屏幕上它看起来就是「我说了话,它没了」。往回翻出来的更早几页
 * 也不在最新一页里,替换会把它们卷走。
 *
 * ── 规则只有一条:按 id ──────────────────────────────────────────
 *
 * `incoming` 里有同一条 ⇒ 用它(它是更新的事实:REST 交出来的是已落库的那份);
 * 没有 ⇒ 留着。更早几页、回显补出来的甲方那句、刚收口的轮都是这一类。
 *
 * ⚠️ 乐观上屏的那一句**永远不丢**(`optimistic`):它的 id 是前端编的,REST 永远不会
 * 按 id 认领它。它的去留由回显(`message_start(user)` 一到就换成真 id)与回执超时
 * (`armReceiptTimer`)决定 —— 猜「同线同文、时间相近」会在甲方连发两句一样的话时认错。
 *
 * ── 唯一的例外:增量取回时,「请求发出前就收口了」却没被交出来的本地轮 ──────
 *
 * 已落库那一层的窗口切在「可能上甲方通道」的行上(服务端预筛)。一轮在 `issuedAt`
 * 之前就已经在本地收口 ⇒ 它落库一定早于服务端那次快照(收口是跟着落库之后的广播
 * 来的);它在这一页的范围里、这一页又是**全覆盖**的,却没交出来 ⇒ 它不在这条流的
 * 窗口里(纯内部的轮)⇒ 丢掉。请求在途时才收口的轮(`localAt > issuedAt`)快照里
 * 没有 ⇒ 留着,下一次增量取回接手。只取最新一页的(不是全覆盖)**什么都不丢** ——
 * 它答不了「更早的那些还在不在」。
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
    const inScope = coverage.scope === null || t.projectId === coverage.scope;
    return !(coverage.exhaustive && inScope && t.localAt <= coverage.issuedAt);
  });
  const out = [...incoming, ...kept];
  return kept.length === 0 ? out : out.sort(byStreamOrder);
}

/** 某个项目的主对话在 `sessionMeta` 里是哪一条(没取回过那个项目的消息 ⇒ `null`)。 */
export function mainSessionIdOf(
  meta: Readonly<Record<string, BmSessionMeta>>,
  projectId: string,
): string | null {
  for (const [sessionId, m] of Object.entries(meta)) {
    if (m.projectId === projectId && m.kind === "project") return sessionId;
  }
  return null;
}

/**
 * 某个上下文此刻占着闩的那些回合(`null` = **读不到**:运行态没装配,或请求失败)。
 *
 * ⚠️ **`runtime !== "host"` = 读不到,不是「没在跑」** —— 与
 * `ProjectLiveView.runtime` / `IntakeLiveView.runtime` 的注释同一条纪律。
 * 「读不到」必须落成 `null`,而 `null` 的读者不许据此清理任何东西。
 */
async function liveTurnsOfContext(
  projectId: string | null,
): Promise<ReadonlyArray<{ agentId: string; trigger: TurnTrigger }> | null> {
  if (projectId === null) {
    const live = (await api.getIntakeLive()).live;
    return live.runtime === "host" ? live.turns : null;
  }
  const live = (await api.getProjectLive(projectId)).live;
  if (live.runtime !== "host") return null;
  return live.agents.flatMap((a) =>
    a.turn === null ? [] : [{ agentId: a.agentId, trigger: a.turn.trigger }],
  );
}

/**
 * 流的请求序号(模块级):晚到的旧响应不许覆盖更新的那一份。
 * 重取与翻页各一个 —— 增量取回不动在途的「加载更早」;整页重取会换掉最旧那条的坐标,
 * 所以它把在途的翻页作废(`loadBmStream` 里 `++olderReqSeq`)。
 */
let streamReqSeq = 0;
let olderReqSeq = 0;

let optimisticSeq = 0;

/**
 * 乐观轮的**回执超时**(模块级,键 = 乐观轮的本地 id)。回显一到 / 发送失败 / 重置 ⇒ 清掉;
 * 到点时那条乐观轮还在(回执没来)⇒ 撤掉它,并如实说一句 —— 只在**没有别的错误**占着
 * 那一格时说(服务端自己给的拒收理由更要紧,不被这句话顶掉)。
 *
 * 为什么是定时器而不是「重取时顺带清」:回执丢了之后未必再有重取 —— 那一句就会一直
 * 挂在流里,看起来像已经发出去了。
 */
const receiptTimers = new Map<string, ReturnType<typeof setTimeout>>();

function clearReceiptTimer(localId: string): void {
  const timer = receiptTimers.get(localId);
  if (timer !== undefined) clearTimeout(timer);
  receiptTimers.delete(localId);
}

function armReceiptTimer(localId: string): void {
  clearReceiptTimer(localId);
  receiptTimers.set(
    localId,
    setTimeout(() => {
      receiptTimers.delete(localId);
      useChatStore.setState((s) => ({
        turns: s.turns.filter((t) => t.id !== localId),
        error: s.error ?? {
          code: "send_unconfirmed",
          message: "没收到送达回执,这句话可能没发出去 —— 确认后可以再发。",
        },
      }));
    }, OPTIMISTIC_TTL_MS),
  );
}

/** REST 交出来的一页落在流的哪一端:第一页(两个端点都定)/ 往回翻的一页 / 增量取回的一页。 */
type StreamEdge = "first" | "older" | "newer";

/**
 * 把 REST 交出来的一页(升序)并进手上那一份之后的状态(**纯计算**,写盘由调用方做;
 * `loadBmStream` 与 `loadOlderBmStream` 共用这一个落库口)。
 *
 *   · 轮:按 id 归并(`mergeStreamTurns`);
 *   · 会话标签:这一页里每条会话的坐标都记下(标签只有 REST 那一层知道);
 *   · 游标:第一页两个端点都定;往回翻只挪 `oldest`、`more` 听服务端的;增量只挪 `newest`。
 *   · 说话对象那条主对话的 id:现在解析得出来了就补上(之前这个项目还没取回过消息)。
 */
function streamPageState(
  s: Pick<ChatState, "turns" | "sessionMeta" | "sessionId" | "stream" | "projectId" | "intakeActive">,
  msgs: readonly BmMessageView[],
  edge: StreamEdge,
  more: boolean | null,
  coverage: StreamCoverage,
): Pick<ChatState, "turns" | "sessionMeta" | "sessionId" | "stream"> {
  const page = msgs.map((m) => messageToTurn(m, m.projectId));
  const sessionMeta: Record<string, BmSessionMeta> = { ...s.sessionMeta };
  for (const m of msgs) {
    sessionMeta[m.sessionId] = { projectId: m.projectId, kind: m.sessionKind, label: m.sessionLabel };
  }
  const first = page[0];
  const last = page[page.length - 1];
  // 已经有的那个 id 还认得出就留着 —— 一页里未必有主对话的行(交付线多的时候)。
  const sessionId =
    s.intakeActive || s.projectId === null
      ? s.sessionId
      : s.sessionId !== null && sessionMeta[s.sessionId] !== undefined
        ? s.sessionId
        : (mainSessionIdOf(sessionMeta, s.projectId) ?? null);
  return {
    turns: mergeStreamTurns(page, s.turns, coverage),
    sessionMeta,
    sessionId,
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
      // 只有第一页与增量那一页会带来更新的行;往回翻的一页**不许**把 `newest` 拖回去
      newest: edge === "older" || last === undefined ? s.stream.newest : cursorOf(last),
    },
  };
}

const newTurn = (
  id: string,
  role: Role,
  agentId: string | null,
  projectId: string | null,
  origin: TurnOrigin,
  /** 落在哪条对话线上(migration 024) */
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
 * `message_start` 上的**两维一次读完**,并在这里把「封套没到」与「封套说自己是
 * 播报」分开(设计 1 §2.10 的 W2-④)。
 *
 * 写成函数(而不是散在 `applyEvent` 里一个三元)是为了给**漏填**一个响亮的现场。
 * 契约上这两维是必填,`tsc` 会把 `src/` 的每个构造点都点出来 —— 但 `tests/**`
 * **完全不参与 typecheck**(两条 tsconfig 的 include / exclude,见 AGENTS.md),
 * 于是一个手搓的夹具漏填 `trigger` 时:
 *
 *   - 旧形状:`channelOf` 读 `origin.trigger.kind` ⇒ 一句 `Cannot read properties
 *     of undefined` —— 现场里看不出是哪条契约字段漏了(与 7-D/7-M「不要惩罚不
 *     携带错误信息的偏差」相反);
 *   - 更糟的形状:静默降级成 `unknown` ⇒ 那一轮**悄悄走回退判据**,测试照样绿。
 *
 * 所以这里**抛**(fail loud):本项目对「不可能发生、而猜错会静默判错」的处理
 * 就是抛(`views.ts` 的 `usageAgentOrThrow`、`organize` 的 `channel.ask` 同款)。
 * 真实运行路径上它不可能触发:四个发射点都在 `src/` 里,受 `tsc` 约束。
 */
/**
 * `TurnTriggerKind` 的 module-level 类型守卫(与 `ToolCallCard` 的 `hasContentArray`
 * 同款约定:不用断言糊过去)。
 *
 * 只验**参与判定的那一维** `kind`:`todoKind` 是闭合集,但它既不参与通道判定、
 * 也不被前端读取 —— 在这里再抄一份闭合集就是第三处真相(AGENTS.md「派生值上到
 * 线上就是第二处真相」)。**W3-① 起这条收窄不再是「前端自己的选择」**:
 * 落库的 `trigger_kind` 存的**就是**这一维,所以下面 REST 回填那条路与这里
 * 读的是同一个形状(`MessageOrigin` 的 `trigger: { kind }`)。
 */
function isTurnTriggerKind(value: unknown): value is TurnTriggerKind {
  return value === "user" || value === "todo";
}

function originOfMessageStart(e: { source?: unknown; trigger?: unknown }): TurnOrigin {
  const source = e.source;
  if (source === "broadcast") {
    // 播报封套**不带** `trigger`(契约里的编译期断言 `_BroadcastMustNotCarryTrigger`)。
    // 带了也不影响判定 —— 播报无条件显示 —— 所以这里不把它当错误。
    return { source: "broadcast" };
  }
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
  // ⚠️ **`todoKind` 一路带过去**(migration 022):`kind === 'todo'` 时它是**必需**的,
  // 而读面的通道判据(`web/src/lib/data.ts` 的 `channelOf` 第 4 步)按它分流 ——
  // `handover` / `report_downstream` / `resume_client` 的正文要进甲方通道。
  //
  // 之前这里写死「只取 kind」,理由是「落库那条路根本拿不到它」。那个理由在 022
  // 之后**不成立**了(那一列已经落库),而留着就等于让流式那一路与刷新那一路
  // 给出**不同答案** —— W3-① 的原样复发。
  //
  // 拿不到 / 不是合法取值时**不带这个键**(而不是塞一个猜的值):`MessageOrigin`
  // 的 `todoKind` 是可选的,缺它时 `todoKindReachesClient` 返回 `false`,
  // 方向 fail-closed(留在内部通道,不上屏)。
  if (kind !== "todo" || !isSessionTodoKind(trigger?.todoKind)) {
    return { source: "turn", trigger: { kind } };
  }
  return { source: "turn", trigger: { kind, todoKind: trigger.todoKind } };
}

/**
 * WS 封套上的 `todoKind` 形状校验。
 *
 * ⚠️ 它**只做形状判断,不枚举取值域** —— `TriggerTodoKind` 是 shared 的联合,
 * 而增删它的地方是 `runtime/dispatcher.ts` 的 `TODO_KINDS`(server 侧禁 value
 * import `@shared/*`,前端也拿不到那份数组)。枚举一份就是「两份定义迟早漂」。
 *
 * 一个不认识 / 拼错的取值落到这里会被**丢掉**(fail-closed):那条消息按「内部待办」
 * 处理,留在内部通道。方向是安全的 —— **读面看不到一条本该给甲方的消息**,
 * 而不是反过来把内部推演上屏。
 */
function isSessionTodoKind(value: unknown): value is TriggerTodoKind {
  return typeof value === "string" && value !== "";
}

/**
 * 轮表的**唯一写口**:写进 / 更新一条进行中的轮,并同步 `currentTurn` 兼容指针。
 *
 * 做成一个函数而不是在 7 个分支里各手写一遍,是为了让「`inFlight` 与
 * `inFlightOrder` 不会脱节」这条不变量只有一处需要维护:`isNew` 由表本身推导,
 * 调用方不可能忘记追加顺序。
 */
/**
 * ⚠️ **`inFlight` 是**所有**会话的进行中轮,不分对话线** ——
 * `flushAgentEnd` / `currentTurn` 的跨会话截断靠它成立
 * (见 `ChatState.inFlight` 那条注释)。所以这里**不过滤**,过滤在**渲染那一侧**
 * (`channelActivityOf(..., sessionId)`)。
 *
 * 曾经想过在这里按 `sessionId` 挡掉别的线,那是错的:业务经理在 A 线跑一个回合
 * 时,那个 `agent_end` 必须还能把这一轮 flush 掉 —— 按线挡住会让它永远收不了尾。
 */
function withTurn(
  s: Pick<ChatState, "inFlight" | "inFlightOrder">,
  t: Turn,
): Pick<ChatState, "inFlight" | "inFlightOrder" | "currentTurn"> {
  const known = Object.prototype.hasOwnProperty.call(s.inFlight, t.id);
  return {
    inFlight: { ...s.inFlight, [t.id]: t },
    inFlightOrder: known ? s.inFlightOrder : [...s.inFlightOrder, t.id],
    currentTurn: t,
  };
}

/**
 * 进行中的轮,按**开始顺序**(渲染层在 `turns` 之后接着渲染这一段)。
 *
 * A2 交出去的那两件事**A3 已经落地**,今天的读者是
 * `features/chat/MessageList.tsx`:
 *   1. 它把 `inFlightTurns(...)` 的结果接在 `turns` 之后渲染(不再是单槽
 *      `currentTurn`)—— §2.10.3「流式期间同时看到两轮」在屏幕上成立;
 *   2. 它把那一段也过一遍 `partitionTurns(turns/live, ctx)`,`ctx` 由
 *      `agentId → 成员 role → /api/harness 的 clientFacing` 两跳算出
 *      (`web/src/lib/data.ts` 的 `channelOf`),被滤掉的条数如实显示。
 *
 * ⚠️ 它**只按开始顺序返回** —— 不替调用方决定「非甲方轮在甲方视图里留不留」
 * (§2.10.4 那条决定在渲染层,由 `partitionTurns` 承担)。
 */
export function inFlightTurns(
  s: Pick<ChatState, "inFlight" | "inFlightOrder">,
): Turn[] {
  return s.inFlightOrder
    .map((id) => s.inFlight[id])
    .filter((t): t is Turn => t !== undefined);
}

/**
 * 会话消息(后端扁平形状)→ turn。
 *
 * `kind: "tool"` 的行**没有**结构化字段(一条消息只有 content),所以这里不编造
 * 工具名 —— `name` 直接用契约里的原始 kind 值,`result` 放 content。宁可显示
 * 一个英文 kind,也不假装知道当时调的是什么工具。
 *
 * `agentId` 照抄(`SessionMessageView.agentId`,null = 甲方)—— §2.10.1 记的
 * 「拿到又丢掉」在这里收口;**用它做什么是 A3**。
 *
 * ── ✅ **`origin` 不再是 `unknown`(W3-① 已闭合)**────────────────────
 *
 * 这里曾经**只能**给 `{ source: "unknown" }`:库里没落那两维,`SessionMessageView`
 * 上也就没有 ⇒ 刷新之后判据消失 ⇒ `channelOf` 走回退(按角色两跳,fail-open)
 * ⇒ **业务经理被工件/待办叫醒的那一轮正文,刷新一次又出现在对话页上**
 * (流式那条路是对的,两条路不一致,而界面上看不出来)。
 *
 * 现在 `SessionMessageView.origin` **就是** `MessageOrigin`(migration 019 把
 * 封套落进了 `session_messages.origin_source` / `trigger_kind`)⇒ 这里**照抄**,
 * 不猜、不编:
 *
 * ```ts
 * origin: m.origin,   // 而不是 { source: "unknown" }
 * ```
 *
 * **两条路因此是同一个判据**:实时流读 WS 封套(`originOfMessageStart`),
 * 刷新读库里的同两维(`toMessageView` → `messageOriginOf`)—— 两侧的形状是
 * 同一个类型(`MessageOrigin`),所以「一边改了另一边没改」编译期就会红。
 *
 * ⚠️ **`unknown` 仍然存在,不是死代码**:019 之前写入的存量行那两列是 `NULL`
 * (当时没有记录,回填就是编造),它们照样落到 `unknown` 上,由 `channelOf` 的
 * 回退判据兜住 —— 见 `web/src/lib/data.ts` 的第 5 步。
 *
 * `projectId` 由调用方给:回填那条路径自己知道拉的是谁的对话
 * (`selectProject(id)` 给 `id`,`loadIntakeMessages()` 给 `null`)——
 * **不从 `Turn` 之外的地方猜**。
 */
function messageToTurn(m: SessionMessageView, projectId: string | null): Turn {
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
    // REST 回填那条路:`sessionId` **行里就有**(契约的 `SessionMessageView.sessionId`),
    // 不猜、不从 projectId 反推。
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
 * **「没发出去」的那句话** —— 传输层断了的时候,界面必须**如实说**。
 *
 * ⚠️ 「还在连」与「已经断了」是**两件事**:前者等一下就好,后者要等重连 ——
 * 说成同一句就是在骗用户(他会以为是平台坏了,于是反复重试)。
 */
function notSentMessage(status: SocketStatus, subject: string): string {
  return status === "connecting"
    ? `连接中,${subject}还没发出去 —— 等一下再发`
    : `连接已断开,${subject}没发出去 —— 重连之后请再发一次`;
}

/**
 * **当前那个 socket 的状态订阅** —— 换 socket 时要退掉上一次的那个。
 *
 * ⚠️ 它是**模块级**的而不是 store 的一个字段:它不是界面要读的事实
 * (界面读的是 `socketStatus`),而是「谁还订着」的资源账。
 */
let socketStatusUnsubscribe: (() => void) | null = null;

export const useChatStore = create<ChatState>((set, get) => ({
  projects: [],
  projectsLoading: false,
  sessionMeta: {},
  stream: INITIAL_STREAM,
  projectId: null,
  intakeActive: false,
  sessionId: null,
  contextDecided: false,
  contextNotice: null,
  projectRevision: 0,
  projectsRevision: 0,
  activityRevision: 0,
  turnLogRevision: 0,

  turns: [],
  inFlight: {},
  inFlightOrder: [],
  currentTurn: null,
  lastUserEchoId: null,
  lastUserSend: null,
  remoteRunning: null,

  modelId: null,
  provider: null,
  status: "connecting",
  error: null,
  queuedNote: null,
  steeredNote: null,
  currentUsage: { input: 0, output: 0 },
  totalUsage: { input: 0, output: 0 },
  socket: null,
  socketStatus: "connecting",

  attachSocket(socket) {
    // ⚠️ **退订上一次的那个订阅** —— 否则换 socket 时旧订阅还活着,
    // 它的回调会把状态写到已经不该被它写的 store 上。
    socketStatusUnsubscribe?.();
    socketStatusUnsubscribe = null;
    set({ socket });
    if (socket === null) {
      set({ socketStatus: "connecting" });
      return;
    }
    set({ socketStatus: socket.getStatus() });
    socketStatusUnsubscribe = socket.onStatus((st) => {
      const was = get().socketStatus;
      set({ socketStatus: st });
      // ⚠️ **「从不通到通」的那一下 ⇒ 对账**:断线期间服务端那边发生的事,
      // 本地一条事件都没收到过(WS 没有回放)⇒ 本地那张轮表可能永远留着
      // 一轮**已经结束**的轮(输入框就此永久死锁)。
      if (st === "open" && was !== "open") void get().resyncAfterReconnect();
    });
  },

  async loadProjects() {
    set({ projectsLoading: true });
    try {
      const { projects } = await api.listProjects();
      set({ projects: Array.isArray(projects) ? projects : [], projectsLoading: false, error: null });
    } catch (e) {
      set({ projectsLoading: false, error: { code: "projects_load_failed", message: errorMessage(e) } });
    }
  },

  async loadBmStream(projectId, opts) {
    const seq = ++streamReqSeq;
    // 在途的「加载更早」作废:整页重取会换掉「最旧那条」的坐标(见 `streamPageState`)。
    ++olderReqSeq;
    const held = get().stream;
    const filterChanged = held.filterProjectId !== projectId;
    // 第一页的三种情形:点名要整页 / 换了过滤 / 手上还没有已落库的行。其余都是增量。
    const full = opts?.full === true || filterChanged || held.newest === null;
    if (filterChanged) {
      // 换了过滤 ⇒ 手上那一份是别的范围的 ⇒ 清掉(在飞的轮不用清:页面按过滤筛它们)
      set({ turns: [], sessionMeta: {} });
    }
    set((s) => ({
      stream: {
        ...(full ? INITIAL_STREAM : s.stream),
        filterProjectId: projectId,
        loading: true,
        error: null,
      },
    }));
    try {
      // 增量偶尔会攒下比一页更多的(断得久 + 那边一直在出活)⇒ 接着从新的游标往后取。
      for (let round = 0; round < 4; round++) {
        const issuedAt = Date.now();
        const r = await api.getBmMessages({
          projectId, limit: api.BM_STREAM_PAGE,
          ...(full ? {} : { after: get().stream.newest }),
        });
        // 期间又发了一次重取 ⇒ 那一份数据更新,这一份作废;换了过滤同理。
        if (seq !== streamReqSeq || get().stream.filterProjectId !== projectId) return;
        const msgs = Array.isArray(r.messages) ? r.messages : [];
        set((s) =>
          streamPageState(s, msgs, full ? "first" : "newer", full ? r.more === true : null, {
            scope: projectId, issuedAt,
            // 这一页之后还有更新的 ⇒ 它还没覆盖到最新,本地轮先不动
            exhaustive: !full && r.more !== true,
          }),
        );
        if (full || r.more !== true || msgs.length === 0) break;
      }
    } catch (e) {
      if (seq !== streamReqSeq || get().stream.filterProjectId !== projectId) return;
      // 读不到 ⇒ 手上那一份照常显示,只记一句失败(不把「读不到」渲染成「没有」)
      set((x) => ({ stream: { ...x.stream, loading: false, error: errorMessage(e) } }));
    }
  },

  async loadOlderBmStream() {
    const st = get().stream;
    const before = st.oldest;
    if (st.loadingMore || !st.more || before === null) return;
    const filterProjectId = st.filterProjectId;
    const seq = ++olderReqSeq;
    set((s) => ({ stream: { ...s.stream, loadingMore: true, olderError: null } }));
    try {
      const r = await api.getBmMessages({ projectId: filterProjectId, limit: api.BM_STREAM_PAGE, before });
      // 翻页期间换了过滤 / 整页重取了 ⇒ 这一页的坐标已经不作数,作废
      if (seq !== olderReqSeq || get().stream.filterProjectId !== filterProjectId) return;
      set((s) =>
        streamPageState(
          s, Array.isArray(r.messages) ? r.messages : [], "older", r.more === true,
          { scope: filterProjectId, issuedAt: Date.now(), exhaustive: false },
        ),
      );
    } catch (e) {
      if (seq !== olderReqSeq || get().stream.filterProjectId !== filterProjectId) return;
      set((x) => ({ stream: { ...x.stream, loadingMore: false, olderError: errorMessage(e) } }));
    }
  },

  async selectProject(id, opts) {
    const meta = mainSessionIdOf(get().sessionMeta, id);
    set({
      projectId: id,
      intakeActive: false,
      sessionId: meta,
      contextNotice: opts?.notice ?? null,
      // 上一个上下文的运行态在这一刻作废 —— 留着它会让新项目的灯按旧项目亮。
      remoteRunning: null,
      error: null,
      // ⚠️ 流是跨项目的:换说话对象**不清** `turns` / `inFlight` —— 别的项目正在流的轮
      //    也在这条流里,清掉它们 = 屏幕上正在打字的那一段凭空消失。
      status: inFlightTurns(get()).length > 0 ? "streaming" : "idle",
    });
    void get().refreshRunning();
  },

  async decideInitialContext() {
    if (get().contextDecided) return;
    set({ contextDecided: true });
    // **先等列表回来再决定** —— 这正是不能写成 `useEffect` 靠 projectsLoading
    // 判断的原因(那时读到的是本次渲染的旧值 false)
    await get().loadProjects();
    // 说话的对象缺省是「不指定项目」(接待会话)—— 零项目、或有项目但还没点过都一样。
    // 地址里带了项目坐标的话,`useProjectCoordinate` 会在列表回来后切过去,覆盖这个缺省。
    if (get().projectId === null) await get().startIntake();
  },

  async startIntake() {
    set({
      projectId: null,
      intakeActive: true,
      // ⚠️ 这一行是 2026-10-06 真机事故的修复:不清的话 `sendMessage` 会把**上一个项目
      // 的 sessionId** 连同 `projectId: null` 一起发出去 ⇒ 服务端校验归属 ⇒ 消息被拒,
      // 而用户只看到自己的乐观上屏气泡,然后什么都没有。
      sessionId: null,
      // 上一个上下文的运行态作废;下面会补问新的那一份。
      remoteRunning: null,
      error: null,
      // 流是跨项目的:进接待不清 `turns` / `inFlight`(见 `selectProject`)。
      status: inFlightTurns(get()).length > 0 ? "streaming" : "idle",
    });
    void get().refreshRunning();
  },

  async refreshRunning(): Promise<ReadonlySet<string> | null> {
    const { projectId, intakeActive } = get();
    // 既不在项目、也不在接待 —— 没有「这个上下文」可言
    if (!intakeActive && projectId === null) {
      set({ remoteRunning: null });
      return null;
    }
    try {
      // ⚠️ **`runtime !== "host"` = 读不到,不是「没在跑」** —— 与
      // `ProjectLiveView.runtime` / `IntakeLiveView.runtime` 的注释同一条纪律
      // (成员页 `Members.tsx` 就是这么分的:只有 `runtime === "host"` 时
      // `turn` 才是事实)。
      //
      // 此前这里**没看 `runtime`**:运行态没接上的装配里 `agents[].turn` 全是
      // `null` ⇒ 被读成「一个人都没在跑」⇒ **把「读不到」说成了「空闲」**,
      // 而它喂的是那盏灯与(现在)中断入口的可见性。
      // 「读不到」必须落成 `remoteRunning = null` —— 那一位是「没有服务端信息」,
      // 不是「服务端说没人跑」(判据见 `lib/data.ts` 的 `interruptAvailableOf`)。
      // 两个读面(接待 / 项目)的取法在 `liveTurnsOfContext` 里,读不到一律交回 `null`。
      const running = await liveTurnsOfContext(intakeActive ? null : projectId);
      if (running === null) {
        set({ remoteRunning: null });
        return null;
      }
      // 判据与 `channelOf` 的第 4 步同源(**不另立一份**):
      //   甲方亲口发起 ⇒ 甲方通道;三类客户端待办 ⇒ 甲方通道;其余 ⇒ 内部。
      // ⚠️ 这里**不做角色两跳** —— `live` 只给 `agentId`,而
      // `handover` / `report_downstream` / `resume_client` 是**只有业务经理**
      // 会持有的待办,所以「按待办类别判」在这一处已经等价。
      let client = false;
      let internal = false;
      for (const t of running) {
        const tr = t.trigger;
        const reachesClient =
          tr.kind === "user" || (tr.kind === "todo" && todoKindReachesClient(tr.todoKind));
        if (reachesClient) client = true;
        else internal = true;
      }
      // 迟到的响应不许覆盖已经换过的上下文(与 `loadIntakeMessages` 同一条纪律)
      const now = get();
      if (now.projectId !== projectId || now.intakeActive !== intakeActive) return null;
      set({ remoteRunning: { client, internal } });
      // ⚠️ **同时交出「此刻占着闩的那些 agent」** —— 它是「本地那一格过期了哪些轮」
      // 的判据输入(`lib/data.ts` 的 `staleTurnIds`)。
      // 粒度与服务端忙闩一致:`(上下文, agent)`。
      return new Set(running.map((t) => t.agentId));
    } catch {
      // 读不到 ≠ 没在跑 —— 如实清成「没有服务端信息」,让本地 `inFlight` 说话。
      set({ remoteRunning: null });
      return null;
    }
  },

  sendMessage(text): boolean {
    const { projectId, intakeActive, socket, socketStatus, sessionId } = get();
    if (!socket) return false;
    // 既没选项目、也不在接待会话 —— 没有可发送的上下文(而不是发进 void)
    if (projectId === null && !intakeActive) return false;
    // ⚠️ **连接断了不许假装发出去了**:WS 不在 OPEN 时 `send` 会**把它丢掉**,
    // 而下面那段乐观上屏已经让这句话**看起来发出去了** —— 用户以为消息到了,
    // 服务端一条也没收到。
    //
    // ⇒ **判据是 socket 自己返回的那个 `false`**,不是界面那份状态镜像:
    // 「能不能发出去」只有 socket 知道(它看的是 `ws.readyState`),
    // 而 `socketStatus` 那份是**给显示用的镜像**(重连提示 / 中断入口的可见性)。
    // 拿镜像当闸门 = 两个真相,漂开的时候是**用户那句话被吞了**。
    // 这一轮属于**当前上下文**(接待会话 = null)—— 乐观上屏这一轮不进
    // `inFlight`,所以 `projectId` 在这里只做「这条轮属于哪段对话」的如实标注。
    //
    // `origin` 是 **`trigger.kind === "user"` 的正样本**:这是甲方亲口发起的那一轮,
    // 它当然进甲方通道(与 server 回显那条 `message_start(user)` 同源)。
    // ⚠️ **`sessionId` 还没解析出来时不做乐观上屏** —— 而不是拿一个假的填上。
    // 拿 `""` 或 `"<unknown>"` 填进去,那条轮就永远匹配不上任何真实的会话,
    // 而它躺在时间线上看起来完全正常(7-N:见不到的现场等于没有现场)。
    // ⚠️ **接待会话里根本不发 `sessionId`** —— 全局只有那一条接待会话
    // (迁移里的部分唯一索引),没有「选哪条」这回事,带上它只会多一条能错的路径。
    // 这条与 `startIntake` 里清指针是**两层**:一层治「指针带过来」,
    // 一层治「就算带过来了也别发」。
    // 提示已经显示过了,用户开始新的话题 ⇒ 它不该一直挂着。
    set({ contextNotice: null });
    const line = intakeActive ? null : sessionId;
    /** 乐观上屏的那一条 —— 发送失败时**按引用**把它撤掉。 */
    let optimisticTurn: Turn | null = null;
    if (line !== null) {
      const localId = `u_${Date.now().toString(36)}${(optimisticSeq++).toString(36)}`;
      optimisticTurn = {
        ...newTurn(
          localId,
          "user",
          null,
          projectId,
          { source: "turn", trigger: { kind: "user" } },
          line,
        ),
        blocks: [{ kind: "text", text }],
        optimistic: true,
        localAt: Date.now(),
      };
      set((s) => ({ turns: mergeStreamTurns([optimisticTurn as Turn], s.turns) }));
      armReceiptTimer(localId);
    }
    // **把「这一句发出去时上没上屏」记下来** —— 接待会话不上屏(`line` 恒为 null),
    // server 的 `message_start(user)` 回显要靠它补出轮来。回显一到这条记录就清掉
    // (一句发送对应一条回执;见 `applyEvent` 的 user 分支)。
    set({ lastUserSend: { text, optimistic: line !== null } });
    // 接待会话发送 `projectId: null` —— 契约里这就是「第一个项目之前」那条会话
    //
    // ⚠️ **发送仍可能失败**(检查与发送之间连接断了)⇒ 那就把那句乐观上屏**撤掉** ——
    // 否则用户看着自己的话稳稳地停在屏幕上,而服务端一条也没收到
    // (那与「消息被吞了」在屏幕上长得一模一样)。
    const delivered = socket.sendToProject(intakeActive ? null : projectId, text, line ?? undefined);
    if (!delivered) {
      if (optimisticTurn !== null) {
        const gone = optimisticTurn;
        clearReceiptTimer(gone.id);
        set((s) => ({ turns: s.turns.filter((t) => t !== gone) }));
      }
      set({
        lastUserSend: null,
        error: {
          code: "socket_disconnected",
          message: notSentMessage(socketStatus, "消息"),
        },
      });
      return false;
    }
    return true;
  },

  sendInterrupt(): boolean {
    const { projectId, intakeActive, socket, socketStatus } = get();
    if (!socket) return false;
    if (projectId === null && !intakeActive) return false;
    // ⚠️ **连接断了 ⇒ 这条指令发不出去** —— 与「摆一个按下去必然无效的按钮」同源。
    // ⚠️ 判据同样是 **socket 返回的那个 `false`**(它看的是 `ws.readyState`),
    // 不是界面那份状态镜像(镜像只管显示)。
    // ⚠️ **范围收窄(2026-11-10 用户裁决)**:`channel: "client"` = 只停**甲方通道**
    // (业务经理)的回合 —— 「我说的停止,是当前的对话能终止下来,而不是终止
    // 整个项目在做的事情」。项目经理 / 工程师 / 质检的后台活不受影响;要停整个
    // 项目走组织路线(告诉业务经理)。两个停止入口(页头「■ 中断」与输入区
    // 「■ 停止」)都走这一条路 ⇒ 收窄只写这一处。
    const delivered = socket.interrupt(intakeActive ? null : projectId, "client");
    if (!delivered) {
      set({
        error: {
          code: "socket_disconnected",
          message: notSentMessage(socketStatus, "停止指令"),
        },
      });
      return false;
    }
    // ⚠️ **按完立刻补问一次运行态**:服务端那份是**快照**,而用户按下停止的那一轮
    // 可能**早就结束**了(他刷新过页面才按的)⇒ 服务端会幂等忽略,界面却还亮着
    // 「推演中」。补问一次,灯与按钮立刻按事实收回。
    //
    // ⚠️ 这一问**不是**等它停:abort 是异步的,此刻服务端可能仍报「在跑」——
    // 那就由 `ChatSurface` 的补问定时器接着收(每隔 `REMOTE_WATCH_INTERVAL_MS`)。
    void get().refreshRunning();
    return true;
  },

  /**
   * **重连之后对账** —— 断线期间发生的事,本地一条事件都没收到过(WS 没有回放)。
   *
   * 四件事:
   *   ① 重新问一次服务端那份运行态(灯与中断入口按事实收回);
   *   ② **把本地过期的那几轮收掉** —— 断线期间结束的那一轮,它的 `agent_end`
   *      永远等不到 ⇒ 本地那张轮表永远留着它 ⇒ 输入框**永久死锁**
   *      (它读的是本地那张表);
   *   ③ 那一轮的**最终正文**在库里 ⇒ 把它找回来(否则用户看到的是半句话凭空消失)。
   *
   * ⚠️ 判据在 `lib/data.ts` 的 `staleTurnIds`(纯函数),粒度与服务端忙闩一致:
   * `(上下文, agent)`。
   *
   * ④ **执行轨迹补齐**:断线期间落库的轨迹行,本地一条 `tool_end` 都没收到过
   * ⇒ 敲一下 `turnLogRevision`,让开着的成员面板重拉。它排在最前面、不看
   * `/live` 读不读得到 —— 轨迹是库里的行,与运行态无关。
   */
  async resyncAfterReconnect() {
    // ④ 执行轨迹补齐:断线期间落库的轨迹行,本地一条 `tool_end` 都没收到过 ⇒ 敲一下
    //    `turnLogRevision`,让开着的成员面板重拉。排在最前面、不看 `/live` 读不读得到。
    set((s) => ({ turnLogRevision: s.turnLogRevision + 1 }));
    const { inFlight, inFlightOrder, projectId, intakeActive } = get();
    const contextKey = intakeActive ? null : projectId;
    const stale = new Set<string>();
    // ① 服务端那份 —— **读不到(`null`)⇒ 什么都不清**(读不到的时候「清掉」就是在瞎猜)。
    const runningAgentIds = await get().refreshRunning();
    if (runningAgentIds !== null) {
      const local = inFlightTurns({ inFlight, inFlightOrder }).filter((t) => t.projectId === contextKey);
      for (const id of staleTurnIds(local, runningAgentIds)) stale.add(id);
    }
    // ② 别的上下文:流里也在显示它们的在飞轮 ⇒ 各问各的运行态(同一条判据;答不了的不清)。
    const others = [...new Set(inFlightOrder.map((id) => inFlight[id]?.projectId))].filter(
      (p): p is string | null => p !== undefined && p !== contextKey,
    );
    for (const pid of others) {
      try {
        const running = await liveTurnsOfContext(pid);
        if (running === null) continue;
        const local = inFlightTurns({ inFlight, inFlightOrder }).filter((t) => t.projectId === pid);
        for (const id of staleTurnIds(local, new Set(running.map((t) => t.agentId)))) stale.add(id);
      } catch {
        // 读不到 ≠ 没在跑 —— 这一段不动
      }
    }
    if (stale.size > 0) {
      const kept = (s: Pick<ChatState, "inFlight" | "inFlightOrder">) => ({
        inFlight: Object.fromEntries(Object.entries(s.inFlight).filter(([id]) => !stale.has(id))),
        inFlightOrder: s.inFlightOrder.filter((id) => !stale.has(id)),
      });
      set((s) => {
        const rest = kept(s);
        const stillLive = inFlightTurns(rest);
        return {
          ...rest,
          // 兼容指针只在它指向的轮真的被收掉时交接(与 `agent_end` 同一条纪律)
          currentTurn:
            s.currentTurn !== null && stale.has(s.currentTurn.id)
              ? (stillLive[stillLive.length - 1] ?? null)
              : s.currentTurn,
          status: stillLive.length > 0 ? "streaming" : s.status === "streaming" ? "idle" : s.status,
        };
      });
    }
    // ③ 整页重取那条流:断线期间落库的行、以及被改过坐标的行(立项时从接待搬进项目的)。
    void get().loadBmStream(get().stream.filterProjectId, { full: true });
    // ④ 表态清单回查:断线期间的提问 / 裁决 / 工作项变更事件一条都没收到过 ⇒ 敲一下
    //    `projectsRevision`(对话页的跨项目行动区、左栏徽标、项目页都靠它重拉)。
    //    不看 `/live` 读不读得到 —— 列表在库里,WS 断了它也还在变。
    set((s) => ({ projectsRevision: s.projectsRevision + 1 }));
  },

  async answerQuestion(questionId, answer) {
    try {
      await api.answerClientQuestion(questionId, answer);
      // 答完 → 问题从队列消失、落一条 decision 工件:两个列表都该重拉。
      set((s) => ({
        projectRevision: s.projectRevision + 1,
        projectsRevision: s.projectsRevision + 1,
      }));
      return true;
    } catch (e) {
      set({ error: { code: "answer_failed", message: errorMessage(e) } });
      return false;
    }
  },

  /**
   * **甲方的验收裁决**(029)。
   *
   * 与 `answerQuestion` 逐字同形,理由也同:两条都改「有事在等你」的计数 ——
   * 验收掉一份,项目可能从**待收货**回到**进行中**(甚至立刻可以收口),
   * 所以三个 revision 全推一格,让项目列表的徽标、项目页与工作项页一起重拉。
   *
   * ⚠️ **失败要如实回给调用方**(返回 `null` + 把 message 带出去):服务端有四条
   * 拒收(不是交付物 / 已收口 / 还没交付给你 / 理由太长),那些话是给用户看的
   * 处置 —— 吞掉它们会让按钮「点了没反应」。
   */
  async submitVerdict(artifactId, verdict, note) {
    try {
      const r = await api.submitDeliveryVerdict(artifactId, verdict, note);
      set((s) => ({
        projectRevision: s.projectRevision + 1,
        projectsRevision: s.projectsRevision + 1,
        activityRevision: s.activityRevision + 1,
      }));
      return r.acceptance;
    } catch (e) {
      const message = errorMessage(e);
      set({ error: { code: "verdict_failed", message } });
      return null;
    }
  },

  reset() {
    // 在途的取回与回执超时一并作废:它们回来时写的已经是重置之后的那份状态了。
    streamReqSeq += 1;
    olderReqSeq += 1;
    for (const timer of receiptTimers.values()) clearTimeout(timer);
    receiptTimers.clear();
    set({
      turns: [],
      sessionMeta: {},
      stream: INITIAL_STREAM,
      inFlight: {},
      inFlightOrder: [],
      currentTurn: null,
      currentUsage: { input: 0, output: 0 },
      error: null,
      status: "idle",
      // 运行态的 revision 一起归零:重置之后屏幕上那份「正在做什么」没有意义了。
      activityRevision: 0,
    });
  },

  applyEvent(e) {
    switch (e.type) {
      case "ready": {
        set({
          modelId: e.modelId,
          provider: e.provider,
          status: "idle",
          error: null,
        });
        // ⚠️ **`ready` 是「刚连上/刚重连上」那一刻** —— WS **没有回放**,所以
        // 断线期间开始、到现在还在跑的那一轮,本地一条事件都没收到过。
        // 不在这里补问一次,灯就会停在「就绪」而它其实在跑(真机:刷新 / 切页)。
        void get().refreshRunning();
        return;
      }
      case "pong":
        return;

      case "message_start": {
        // 用户那条消息在 sendMessage 里已乐观上屏,server 的 message_start
        // 再上一条就是重复。助手消息才是流式的载体。
        //
        // ⚠️ **必须记住这个 id 再 return** —— 否则紧随其后的用户 delta 会被
        // 误建成助手轮(见 `lastUserEchoId` 的注释)。**用户消息不建轮** ——
        // 它不该出现在 `inFlight` 里(那会让渲染层多一个「推演中」的甲方气泡)。
        if (e.role === "user") {
          set({ lastUserEchoId: e.messageId });
          // **这一句的回执到了**(2026-10-07 真机那条的延续):
          //
          //   · 乐观上屏过的 ⇒ 把那条轮的 id 换成服务端给的真 id —— 之后它与其它的轮
          //     没有任何区别,增量取回会按 id 接手它。回执没到之前它的 id 是前端编的,
          //     REST 永远不会认领它(见 `Turn.optimistic`)。
          //   · 没乐观上屏的(接待会话从不带 `sessionId`;或回执超时先一步把乐观轮撤了)
          //     ⇒ 靠这条回显**补出轮来**。正文用发送时记下的原文(回显不带正文,而
          //     `delta` 按 id 被跳过),`sessionId` 用回显带来的那个 —— 不编一个。
          //
          // ⚠️ `lastUserSend` 用完即清:一句发送对应一条回执。留着的话,别的页签发来的
          // 一句话(本页签没有它的发送记录)会拿**上一句的原文**去补轮。
          const sent = get().lastUserSend;
          if (sent !== null) {
            set((s) => {
              const pending = sent.optimistic ? s.turns.find((t) => t.optimistic === true) : undefined;
              if (pending === undefined) {
                if (s.turns.some((t) => t.id === e.messageId)) return { lastUserSend: null };
                const t = newTurn(e.messageId, "user", null, e.projectId, originOfMessageStart(e), e.sessionId);
                return {
                  turns: mergeStreamTurns(
                    [{ ...t, blocks: [{ kind: "text", text: sent.text }], localAt: Date.now() }], s.turns,
                  ),
                  lastUserSend: null,
                };
              }
              clearReceiptTimer(pending.id);
              const rest = s.turns.filter((t) => t !== pending);
              // 流里已经有这个真 id(增量取回抢在回显前面把它带回来了)⇒ 只去掉乐观那一份。
              return {
                turns: rest.some((t) => t.id === e.messageId)
                  ? rest
                  : mergeStreamTurns(
                      [{ ...pending, id: e.messageId, sessionId: e.sessionId, optimistic: undefined }], rest,
                    ),
                lastUserSend: null,
              };
            });
          } else {
            // 本页签没有这一句的发送记录 ⇒ 是别的页签发的:增量取回把它带进来。
            void get().loadBmStream(get().stream.filterProjectId);
          }
          return;
        }
        // 建轮的唯一入口之一(另一个是 tool_start)。`agentId` 在这里落进轮里,
        // 之后就由 `messageId` 认领 —— `delta` 系列事件不带 agentId(§2.10.2)。
        // `projectId` 同样只在这里落一次:认领靠 `messageId`,而**收口要靠它**。
        //
        // ⚠️ **W2-④:这里同时落 `origin`(两维一起)** —— 建轮那一刻定盘,与
        // `agentId` / `projectId` 同一个位置。`delta` / `message_end` 不带这两维,
        // 所以之后再没有第二次机会。**必须先过 `originOfMessageStart`**:
        // 一个漏填的夹具在这里**抛**(不是静默降级),否则 `channelOf` 会读到一个
        // 没有 `trigger` 的 `origin` —— 那正是 W1-① 警告的那个 TypeError。
        const origin = originOfMessageStart(e);
        const turn: Turn = {
          ...newTurn(e.messageId, "assistant", e.agentId, e.projectId, origin, e.sessionId),
          isStreaming: true,
        };
        set((s) => ({
          ...withTurn(s, turn),
          status: "streaming",
          error: null,
          // 「有人在跑」这件事要**立刻**反映到成员页 / 工件页的运行态上:
          // 建轮这一刻正是它从「空闲」变「在跑」的时刻。跨项目的轮不在这里刷
          // (恒等比较,与 `inFlight` 的收口判据同粒度)。
          activityRevision:
            e.projectId === s.projectId ? s.activityRevision + 1 : s.activityRevision,
        }));
        // 一条**本页签没见过的线**正在说话(多半是刚开的交付线):线名只有 REST 那一层
        // 知道(交付线的标签是交付物标题)⇒ 增量取回一次把它补上。纯内部的线不触发
        // (它们的会话本来就不在这条流里);过滤在别的项目上时也不触发(取不回来)。
        const filter = get().stream.filterProjectId;
        if (
          turnMayReachClient(turn) && get().sessionMeta[e.sessionId] === undefined &&
          (filter === null || filter === e.projectId)
        ) {
          void get().loadBmStream(filter);
        }
        return;
      }
      case "delta": {
        // ① 已知是 server 对用户消息的回显 —— 乐观上屏时显示过了,不能再建一条。
        //    (轮表之后它本来也找不到轮;保留见 `lastUserEchoId` 的注释。)
        if (e.messageId === get().lastUserEchoId) return;
        // ② **按 messageId 认领**。找不到就意味着没人宣布过这条消息 —— 与
        //    「不猜角色」是同一条纪律:原实现是 `?? newTurn(e.messageId, "assistant")`,
        //    **它替 server 猜了一个角色**,而猜错的代价是用户自己的话被冒充成助手
        //    (真机踩过)。丢一个 delta 最多少几个字。§2.10.3 的另一半就在这一行:
        //    没有这行校验,`delta(msgA, 后半段)` 会追加到**别人**(msgB)那一轮上。
        const cur = get().inFlight[e.messageId];
        if (!cur) return;
        const blocks = [...cur.blocks];
        const last = blocks[blocks.length - 1];
        if (last && last.kind === "text") blocks[blocks.length - 1] = { kind: "text", text: last.text + e.text };
        else blocks.push({ kind: "text", text: e.text });
        set((s) => ({ ...withTurn(s, { ...cur, blocks, isStreaming: true }), status: "streaming" }));
        return;
      }
      case "thinking_delta": {
        // 推理与正文是两条流,永不混流(契约注释里的 7-I 现场)。这里靠 block
        // 的 kind 分开累积 —— 与正文各自的「最后一个同类块」拼接。
        //
        // ⚠️ **与 delta 分支逐字平行、但不合并成一个函数**:两条流的判据一旦被
        // 「抽公共」抽错(比如把 kind 当成参数传),7-I 就会回来 —— 那次是
        // 1853 字符内部推理被当成正式回复展示给甲方。
        if (e.messageId === get().lastUserEchoId) return;
        const cur = get().inFlight[e.messageId];
        if (!cur) return;
        const blocks = [...cur.blocks];
        const last = blocks[blocks.length - 1];
        if (last && last.kind === "thinking") {
          blocks[blocks.length - 1] = { kind: "thinking", text: last.text + e.text };
        } else {
          blocks.push({ kind: "thinking", text: e.text });
        }
        set((s) => ({ ...withTurn(s, { ...cur, blocks, isStreaming: true }), status: "streaming" }));
        return;
      }
      case "tool_start": {
        // `tool_start` **自己也能建轮**(设计 1 §2.10.2 表格第 2 行)—— 它是
        // `agentId` 的另一个构造点。已有该 messageId 的轮时**不覆盖身份**:
        // 身份在建轮那一刻就定了,`tool_start` 不该改写消息的作者。
        // **上下文同理**(`projectId` 跟着已有轮走)—— 否则一个只由 tool_start
        // 建出来的轮会在 `agent_end` 时被当成「别人家的」而漏收口。
        //
        // ⚠️ **`origin` 同理:跟着已有轮走。** 由 `tool_start` **从头**建出来的轮
        // 只能拿到 `{source:"unknown"}` —— 这个封套上根本没有那两维(契约有意为之:
        // 它们是**建轮**那一刻定的,不是每个事件都抄一遍)。真实路径上它不出现
        // (`serve.ts` 的 `emitMessageStart` 总在 `runTurn` 之前),只可能是
        // 「中途接上来的连接」或测试里的孤轮 —— 那时按 `channelOf` 的回退判据处置,
        // 而不是在这里猜一个 `trigger`。
        const t =
          get().inFlight[e.messageId] ??
          newTurn(
            e.messageId, "assistant", e.agentId, e.projectId,
            { source: "unknown" }, e.sessionId,
          );
        set((s) => ({
          ...withTurn(s, { ...t, blocks: [...t.blocks, { kind: "tool", tool: e.tool }] }),
          // 「他最后一次动手是什么工具」在运行态里是一个要显示的事实 —— 工具一开始
          // 就要刷(而不是等回合结束),否则一个 16 分钟的长回合里那一格永远是旧的。
          activityRevision:
            e.projectId === s.projectId ? s.activityRevision + 1 : s.activityRevision,
        }));
        return;
      }
      case "tool_end": {
        // ① 轨迹回查的敲门砖 —— **先敲**:下面找不到那一轮就 `return` 了,而
        //    「他做了什么」读的是库里的行(服务端先落库、后广播这一条),
        //    它不依赖本地轮表里有没有这一轮(刷新之后轮表是空的,轨迹照样在长)。
        set((s) => ({
          turnLogRevision:
            e.projectId === s.projectId ? s.turnLogRevision + 1 : s.turnLogRevision,
        }));
        // 只更新**它自己那个 messageId** 的那一轮里的那张工具卡。找不到就丢。
        const cur = get().inFlight[e.messageId];
        if (!cur) return;
        const blocks = cur.blocks.map((b) =>
          b.kind === "tool" && b.tool.id === e.tool.id ? { kind: "tool" as const, tool: e.tool } : b,
        );
        set((s) => ({ ...withTurn(s, { ...cur, blocks }) }));
        return;
      }
      case "message_end": {
        // **只收口它自己那一轮**(§2.10.3 验收判据)。两条边界:
        //   ① 找不到这一轮 → 丢(不猜、不新建);
        //   ② **收口 ≠ 移出轮表** —— 同一回合后面还可能有它的迟到 delta,
        //      §2.10.3 的探针里 `delta(msgA,"BBB")` 就落在 `message_end(msgB)` 之后。
        //      真正把轮移出表的是 `agent_end`。
        const cur = get().inFlight[e.messageId];
        if (!cur) return;
        const usage = e.usage;
        set((s) => ({
          ...withTurn(s, { ...cur, isStreaming: false, usage: usage ?? cur.usage }),
          currentUsage: {
            input: s.currentUsage.input + (usage?.input ?? 0),
            output: s.currentUsage.output + (usage?.output ?? 0),
          },
        }));
        return;
      }
      case "agent_end": {
        // 整张轮表按**开始顺序**flush,但**只 flush `e.projectId` 那个上下文的轮**
        // —— 一条 WS 连接上跑着所有项目的事件(见 `ChatState.inFlight` 里记的
        // bug② 现场)。判据是恒等比较:`null`(接待会话)是一个真上下文,
        // **不是通配**;所以别的项目的 `agent_end` 既清不动本项目正在流的轮,
        // 也不会被本项目的 `agent_end` 顺手清掉。
        set((s) => {
          const mine = inFlightTurns(s).filter((t) => t.projectId === e.projectId);
          const finished = mine.map((t) => ({
            ...t,
            endedAt: Date.now(),
            isStreaming: false,
          }));
          const flushed = new Set(mine.map((t) => t.id));
          const kept = {
            inFlight: Object.fromEntries(
              Object.entries(s.inFlight).filter(([id]) => !flushed.has(id)),
            ),
            inFlightOrder: s.inFlightOrder.filter((id) => !flushed.has(id)),
          };
          const stillLive = inFlightTurns(kept);
          // 收尾按项目做(把它自己那个上下文里**所有线**上在飞的轮都收掉),落进流的是
          // 其中**可能上甲方通道**的那些(超集判据 `turnMayReachClient`;判据仍在
          // `channelOf` 一处)。纯内部的轮 —— 别的角色的回合、被内部待办叫醒的那几轮 ——
          // 收口即出表:流是给甲方看的那一条,已落库那一层本来也只取这一类(服务端预筛)。
          // 流里已经有同一条 id(增量取回抢在收口前面把它带回来了)⇒ 留已落库那一份。
          const settledAt = Date.now();
          const settled = finished
            .filter((t) => turnMayReachClient(t) && !s.turns.some((x) => x.id === t.id))
            .map((t) => ({ ...t, localAt: settledAt }));
          return {
            turns: settled.length > 0 ? mergeStreamTurns(settled, s.turns) : s.turns,
            ...kept,
            // ⚠️ **「他正忙着」那条拒收在回合收口时过期** —— 它解释的是
            // 「为什么你那条没发出去」,而理由是「他当时在跑一个回合」。
            // 那一轮停了,这句话就成了**过期的事实**（「他在跑」而他已经不跑了）。
            // 别的错误**不许**在这里被清掉(失败现场要留着,见 7-N)。
            error: s.error?.code === "busy" ? null : s.error,
            // 排队提示同一条「回合收口时过期」的纪律:**那条线上**的回应回合
            // 结束了(排队消息要么被带上、要么那条待办失败待重试——后者会有
            // 自己的可见路径),这行提示不再描述现在。
            queuedNote: s.queuedNote !== null && s.queuedNote.sessionId === e.sessionId
              ? null
              : s.queuedNote,
            // 补话提示同一条「回合收口时过期」的纪律:那一轮结束了,
            // 「现在发的话会补进这一轮」就不再描述现在。
            steeredNote: s.steeredNote !== null && s.steeredNote.sessionId === e.sessionId
              ? null
              : s.steeredNote,
            // 兼容指针只在**它指向的轮真的被收口**时交接:`withTurn` 的语义是
            // 「最近一次被写入的进行中轮」,所以交接给还活着的那一轮(没有才 null)。
            // 直接置 null 会让别的项目收口把本项目的指针打空 —— 与「清空轮表」
            // 是同一个错的两种叫法。
            currentTurn: stillLive.length > 0 ? (stillLive[stillLive.length - 1] ?? null) : null,
            // **还有回合在流时不许回到 idle**:`ChatSurface.tsx:112` 的发送键正是
            // `status === "streaming"` 才禁用,别的项目一收口就解锁发送,等于允许
            // 用户在本项目还在推演时再发一句;顶部「推演中」(同文件 :90)也吃这个值。
            status: stillLive.length > 0 ? "streaming" : "idle",
            // 一轮结束 = 工作项 / 工件大概率被改过 —— 让页面回查。
            // (两个 revision 仍然无条件推:排空器改的可能是**别的**项目,
            //  左栏徽标与项目详情都该有机会回查。)
            projectRevision: s.projectRevision + 1,
            projectsRevision: s.projectsRevision + 1,
            // 一个回合收口 ⟹ 谁在跑 / 最后活动 / 待办都变了(排空器可能立刻接上
            // 下一个角色)。跨项目的收口不刷这一屏。
            activityRevision:
              e.projectId === s.projectId ? s.activityRevision + 1 : s.activityRevision,
          };
        });
        // ⚠️ **一轮收口之后补问一次运行态**(2026-10-07):`remoteRunning` 是
        // 一份**快照**,而排空器可能立刻接上下一个角色 —— 只在上下文入口问一次,
        // 会让「上一轮开始时问的那份」一直挂着:灯该灭的时候不灭(就是
        // `liveForDisplay` 警告的那个方向的镜像)。
        // **重问而不是清空**:同一上下文里可能还有**别的**回合在跑(它的
        // `message_start` 发生在这次快照之前,本地根本没收到过)。
        if (e.projectId === get().projectId) void get().refreshRunning();
        return;
      }

      case "project_opened": {
        // 业务经理在**接待会话**里把项目立起来了(契约 `ServerEvent.project_opened`)。
        // 列表要重拉(左栏多一条);如果用户此刻就坐在接待会话里,直接切到新项目 ——
        // 那条对话的消息已经被服务端迁进新项目了,留在原地会看到一段空对话。
        //
        // **只在接待中才切**:同一事件也可能来自「用户在项目 A 里让业务经理又立了一个
        // 项目 B」,那时把用户从 A 拽走比让他自己点过去更糟。
        const onIntake = get().intakeActive;
        // ⚠️ **工具面带上下文**:接待阶段(project = null)与项目内同一角色的工具面
        // 不一样(scope 门)。而这份判据是**标签页级缓存**的 ⇒ 不失效的话,用户立完
        // 项之后打开成员页,看到的仍是「接待阶段」那一份(某些角色是 0 个工具),
        // 而它看起来完全正常。
        invalidateHarnessCache();
        set((s) => ({ projectsRevision: s.projectsRevision + 1 }));
        // 接待会话的消息被服务端**搬进了新项目**(id 不变,项目与会话变了)⇒ 手上那一份里
        // 它们的坐标已经不对。增量取回只看「比最新那条更新的」,看不见这种改动 ⇒ 整页重取。
        void get().loadBmStream(get().stream.filterProjectId, { full: true });
        if (onIntake) {
          // ⚠️ **带一句解释过去**。接待会话的消息已经被服务端迁进新项目、
          // 接待会话本身被删掉了 —— 那是一次**静默的上下文变更**,而用户刚
          // 经历的是「我发了一句话、等了很久、界面变了」。
          //
          // 迁移是对的(C4 的设计:那段对话就是立项背景),缺的只是**告诉任何人
          // 它发生过**。这句话是那一半。
          void get().selectProject(e.projectId, {
            notice: `已立项「${e.name}」—— 你刚才在接待会话里说的那些话,已经一起搬到这个项目里了。`,
          });
        }
        return;
      }

      case "usage_recorded": {
        // F1(2026-11-17):这个 case 曾经**不存在**(N2)—— 平台每落一笔
        // `turn_usage` 都会广播(hub.emitUsageRecorded),前端却掉在地上,于是
        // **后台回合**(排空器叫醒的内部角色)烧的 token 在顶栏永远看不见:
        // `message_end` 只累计轮表里还有它的那轮,而轮表随 `agent_end` 按上下文 flush。
        // ⚠️ 接法按 hub 自己写的纪律(emitUsageRecorded 注释):**事件会丢,库不会**
        // —— 这里累积的是「本次连接以来看到的合计」(Σ),权威值仍在项目页「成本」段
        // (GET /api/projects/:id/usage)。与 `message_end` 的 `currentUsage`(▸)
        // 是两个桶:▸ = 这一屏可见轮的反馈,Σ = 会话内全部已见笔数。
        const u = e.usage;
        set((s) => ({
          totalUsage: {
            input: s.totalUsage.input + u.input,
            output: s.totalUsage.output + u.output,
          },
        }));
        return;
      }

      case "client_question":
      case "client_question_answered":
      case "work_changed":
      case "blocker_changed": {
        // 事件只是「有变更」的信号,真值回查后端(见文件头)。两个戳分开是有意的:
        // 别的项目来了一个问题 → 左栏徽标该动,但当前项目的详情不该重拉。
        //
        // ⚠️ `artifact_created` **曾经**在这个 case 组里 —— 它被删掉是因为
        // `hub.emitArtifactCreated` **零调用方**(B3 实测):这条分支从来不会到达,
        // 而它做的事与 `agent_end` 逐字相同(两个 revision 都 +1)⇒ 接上它也不会
        // 产生任何可观察差异。删「照不到的分支」,不删契约里的类型(见报告)。
        const pid = eventProjectId(e);
        const active = get().projectId;
        set((s) => ({
          projectsRevision: s.projectsRevision + 1,
          projectRevision: s.projectRevision + (pid === null || pid === active ? 1 : 0),
          // `work_changed` 会改变「他手上正在做的事」,所以运行态也要刷
          // (`artifact_created` / `client_question` 那几个不影响它,但仍然无害 ——
          //  这几位都在同一个 case 组里,判据是「当前上下文」)。
          activityRevision:
            pid === null || pid === active ? s.activityRevision + 1 : s.activityRevision,
        }));
        return;
      }

      case "overdue_asks": {
        // 调度器每 60s 扫一次超时的角色间提问,集合**变化时**才广播这一条
        // (scheduler.ts)。它曾经是一条断头路:契约、广播、注释都在,前端没人听
        // (2026-11-13 接上)。它改变的是「内部协作」那份列表(`useProjectAsks`
        // 读 `projectRevision`),不动运行态 —— 谁在跑与超时无关。
        const pid = e.projectId;
        const active = get().projectId;
        set((s) => ({
          projectsRevision: s.projectsRevision + 1,
          projectRevision: s.projectRevision + (pid === active ? 1 : 0),
        }));
        return;
      }

      case "message_queued": {
        // 036:甲方在收件人正跑回合时说了话 —— 消息本体已照常进流
        // (`message_start`/`delta`/`message_end` 那三条),这一条说的是另一件事:
        // 「这句话排上了队,他下一轮带上」。只记**当前项目**的(别的项目排队
        // 不该在这里冒一行);过期点在下面 `agent_end`。
        if (e.projectId !== get().projectId) return;
        set({ queuedNote: { projectId: e.projectId, sessionId: e.sessionId, messageId: e.messageId } });
        return;
      }

      case "message_steered": {
        // 补话(2026-11-25):甲方在收件人正跑**甲方触发**的回合时说了话,服务端把它
        // 补进了当前这一轮(不是排队)。消息本体同样已照常进流;这一条只说
        // 「这句话会在这一轮里被听到」。只记**当前项目**的;过期点在 `agent_end`。
        if (e.projectId !== get().projectId) return;
        // 两者互斥:补进去了就不是排队。
        set((s) => ({
          queuedNote: s.queuedNote !== null && s.queuedNote.messageId === e.messageId
            ? null
            : s.queuedNote,
          steeredNote: { projectId: e.projectId, sessionId: e.sessionId, messageId: e.messageId },
        }));
        return;
      }

      case "error": {
        // 带 projectId 的错误只对那个项目有意义:别的项目的面板不该被刷成错误态。
        if (e.projectId !== undefined && e.projectId !== get().projectId) return;
        // ⚠️ **`code === "busy"` 不是故障,是「他正在跑」这条事实** ——
        // 服务端拒收的原文就是「与你对话的那位正在跑一个回合,等它结束或**先中断**」。
        //
        // 两条处置(都直接服务于「停止对话的能力」):
        //   ① 顶灯**不许变红** —— 那盏灯的「出错」是给真故障的,而这一条的意思
        //      是「他在忙」⇒ 走「推演中」那一档;
        //   ② 把这次拒收**记成运行态证据** —— 它证明服务端此刻确实有回合在跑,
        //      而文案里写着「先中断」⇒ 界面上必须真的有那个中断入口
        //      (`lib/data.ts` 的 `interruptAvailableOf` 读的就是这一位)。
        // 下一轮 `refreshRunning()` 会用服务端自己的读数校正它。
        if (e.error.code === "busy") {
          set((s) => ({
            status: "streaming",
            error: e.error,
            remoteRunning: { client: true, internal: s.remoteRunning?.internal ?? false },
          }));
          return;
        }
        set({ status: "error", error: e.error });
        return;
      }

      case "cascade_stopped": {
        // 驱动者循环在异常位置停下了。**不能当成普通 idle** —— 界面回到 idle
        // 而用户以为「还在跑」或「已经做完了」,这两种误解都会让他在错误的时刻
        // 做决定。服务端同时落了一条 system 会话消息(刷新后还在),
        // 这里只负责把两个 revision 推一推,让那条消息和列表尽快出现在屏幕上。
        const pid = eventProjectId(e);
        const active = get().projectId;
        set((s) => ({
          projectsRevision: s.projectsRevision + 1,
          projectRevision: s.projectRevision + (pid === null || pid === active ? 1 : 0),
          // 排空器**停下了** —— 这正是运行态最需要立刻显示的一件事(它从「有回合
          // 在跑」变成「没人再被叫醒」),所以这一位也要推。
          activityRevision:
            pid === null || pid === active ? s.activityRevision + 1 : s.activityRevision,
        }));
        return;
      }
    }
  },
}));

/** 供组件按 id 找项目(左栏/详情页共用,避免各自 find)。 */
export function projectById(
  projects: ProjectSummary[],
  id: string | null,
): ProjectSummary | undefined {
  if (id === null) return undefined;
  return projects.find((p) => p.id === id);
}
