/**
 * 传输层 · WS 枢纽
 *
 * ── 它是什么 ────────────────────────────────────────────────────
 *
 * 一个进程内的广播点:所有浏览器连接登记在这里,服务端事件从这里扇出。
 * 它同时是 `ClientChannel` 的真实实现 —— 也就是说,业务经理调 `ask_client`
 * 时,那条问题**经由这里**到达用户屏幕。
 *
 * 旧系统对应物是 `kernel.attachSink` + `wss` 的组合,但那时 sink 被捕获进
 * kernel 闭包,于是**首个连接的死亡会切断所有输出**(旧代码注释里的 S1/A7
 * 记着这个事故)。这里用集合 + 逐连接发送,某个连接死了只影响它自己。
 *
 * ── 为什么事件要带 projectId ─────────────────────────────────────
 *
 * 「按项目分组呈现」是经校准的裁决:项目即上下文容器,用户切项目 = 切上下文。
 * 所以前端拿到一条事件时,必须能判断它属于哪个项目 —— 否则多项目并行时
 * 两条流会混在一起。
 *
 * ── `tell` 为什么落库 ────────────────────────────────────────────
 *
 * `tell_client` 是播报,**不替代落库** —— 这是 `business_manager.protocol`
 * 里明写的规则(「播报过的话在会话里、在甲方的记忆里,但不在项目上」)。
 * 所以播报同时做两件事:写一条 session message(项目活过会话),广播三个事件
 * (用户立刻看见)。只广播不落库的话,刷新页面它就没了。
 */
import { WebSocketServer, type WebSocket } from "ws";
import type { Server as HttpServer } from "node:http";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type Database from "better-sqlite3";
import type { ClientChannel, ClientQuestion } from "../client/port.js";
import { getArtifact } from "../storage/repo/artifacts.js";
import {
  listSessions, insertSession, appendSessionMessage, findSessionByChannel, getSession,
  type SessionChannel, type SessionRow,
} from "../storage/repo/sessions.js";
import { createConversation, latestOpenConversation } from "../storage/repo/conversations.js";
import { scopeKey, scopeOf, type TurnScope } from "../runtime/turnScope.js";
import { getProjectRow } from "../storage/repo/projects.js";
import { toClientQuestionView, toTurnUsageView, toWorkView } from "./views.js";
import { getAgent, listAgents } from "../storage/repo/agents.js";
import { ROLE_SPECS } from "../identity/role.js";
import type { TurnUsageRow } from "../storage/repo/usage.js";
import type {
  ClientCommand, ClientQuestionView, ServerEvent, TriggerTodoKind, TurnTrigger, WsToolInfo,
} from "@shared/types/platform.js";
import type { TodoKind } from "../runtime/dispatcher.js";

// ── 契约副本的**编译期对账** ────────────────────────────────────
//
// `shared/types/platform.ts` 的 `TriggerTodoKind` 是 `runtime/dispatcher.ts` 的
// `TodoKind` 的**逐字副本**,不是 import:契约面(`shared/`)不得反向依赖 `src/`
// —— 连 type-only 都会把 runtime(及其 `better-sqlite3`)拖进 web 的类型程序
// (`tsconfig.web.json` 只 include `web/src` 与 `shared/`)。
//
// 副本会漂,所以这里放一对**双向互相可赋值**的断言。它**只可能落在 server 侧**
// (契约面自己看不见 `TodoKind`),而落在 transport 是因为这里正是「runtime 的
// 待办种类 → 契约的 `trigger.todoKind`」那个接缝。
//
// 负样本(已实跑):从契约的 `TriggerTodoKind` 里删掉 `"handover"`
// ⇒ `Type 'false' does not satisfy the constraint 'true'.`;加回来 ⇒ 0 error。
type AssertTrue<T extends true> = T;
type MutuallyAssignable<A extends string, B extends string> =
  [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type _TodoKindParity = AssertTrue<MutuallyAssignable<TodoKind, TriggerTodoKind>>;

export interface HubDeps {
  readonly db: Database.Database;
  readonly now: () => number;
  readonly newId: (prefix: string) => string;
}

/**
 * 一条**占着忙闩**的回合。
 *
 * `startedAt` 与 `trigger` 是这次新加的两位 —— 在此之前闩只是一个
 * `Set<string>`(「有没有人在跑」)。成员页要回答的是「**它在做什么、已经做了多久、
 * 为什么开始**」,而那三问的答案只有闩自己知道:
 *
 *   - `startedAt` —— 闩的占用时刻。**不能**改用别的近似(例如最近一条消息的
 *     时间戳):一个正在跑的长回合在两次工具调用之间可以安静好几分钟,而那段安静
 *     与「卡住了」在时间戳上完全一样,在闩上不一样。
 *   - `trigger` —— 这一轮为什么存在(`TurnTrigger`,与 `message_start.trigger`
 *     同源):用户亲口发起,还是排空器按某条待办叫醒的。
 *
 * ⚠️ **它是内存事实,进程重启即清零。** 读面(`views.ts` 的
 * `toProjectLiveView`)因此必须把「闩上没有它」与「库里也没有它的活动」
 * 分开呈现 —— 前者是「此刻没在跑」,后者才是「一直没动过」。
 */
export interface BusyTurn {
  readonly projectId: string | null;
  /**
   * 这一轮跑在**哪条没挂项目的对话**上;挂了项目的回合(以及只按项目叫醒的排空回合)
   * 是 `null` —— 那些回合按项目记,不按对话记(与 `TurnScope` 同一条规则)。
   */
  readonly conversationId: string | null;
  readonly agentId: string;
  readonly startedAt: number;
  readonly trigger: TurnTrigger;
}

/**
 * 一个回合的**上下文** —— 忙闩与会话池的键:**对话挂在的项目;没挂项目就是这条对话自己**。
 * 定义与判据在 `runtime/turnScope.ts`(枢纽、宿主、读面三处共用,哪一处都不能被另两处
 * 反向依赖)。这里只转出类型,给实现 `HubHandlers` 的调用方用。
 */
export type { TurnScope } from "../runtime/turnScope.js";

/**
 * 「停掉哪些回合」的目标。按对话来的是**一个上下文**;过渡期的旧形状
 * `interrupt { projectId: null }`(「接待」)说的是**所有没挂项目的对话**——
 * 旧的接待流把它们的消息并成一条,所以停的也得是全部。
 */
export type InterruptTarget =
  | { readonly kind: "scope"; readonly scope: TurnScope }
  | { readonly kind: "unattached" };

/** `send` 指令(新旧两个形状的并集,见 `ClientCommand`)。 */
type SendCommand = Extract<ClientCommand, { type: "send" }>;
/** `interrupt` 指令(同上)。 */
type InterruptCommand = Extract<ClientCommand, { type: "interrupt" }>;

/**
 * `send` 的指令解码结果:发到哪条对话;失败时带上下文(错误要弹在对的地方)。
 * `conversationId: null` = 新开一条 —— 解码时就建行,**跟着第一句话建**,不留空对话。
 */
export type SendTarget =
  | { readonly ok: true; readonly conversation: SessionRow }
  | {
      readonly ok: false;
      readonly code: string;
      readonly message: string;
      readonly projectId: string | null;
      readonly conversationId?: string;
    };

/** 新形状的判别:`conversationId` 这一位**在**(值是字符串或 `null`)。 */
function isConversationSend(cmd: SendCommand): cmd is Extract<SendCommand, { conversationId: string | null }> {
  return "conversationId" in cmd
    && (typeof cmd.conversationId === "string" || cmd.conversationId === null);
}
function isConversationInterrupt(cmd: InterruptCommand): cmd is Extract<InterruptCommand, { conversationId: string }> {
  return "conversationId" in cmd && typeof cmd.conversationId === "string";
}

export interface HubHandlers {
  /**
   * 甲方发一句话。`conversation` 是枢纽解出来的**目标对话**(新形状按 id、旧形状翻译、
   * `null` 新建)—— 宿主不再自己挑线:「发到哪条对话」只有枢纽这一处判据。
   */
  readonly onUserMessage: (conversation: SessionRow, content: string) => Promise<void>;
  /**
   * **忙时排队**(036,2026-11-22):收件人(业务经理)正跑回合时甲方又说了话
   * —— host 负责把消息落库、记账(`queued_client_messages`)并广播
   * `message_queued`;之后由谁带上,看这条对话挂没挂项目:
   *   · 挂了 ⇒ 排空器的 `answer_client_message` 待办在项目里带上;
   *   · 没挂 ⇒ 宿主自己续跑这条对话(`continueOpenConversation`,批 3)。
   *
   * **可选**:没接这条的宿主(旧测试桩)维持旧行为 —— `code:"busy"` 拒收。
   */
  readonly onUserMessageQueued?: (conversation: SessionRow, content: string) => Promise<void>;
  /** 用户答了一个 client_question */
  readonly onAnswerQuestion: (questionId: string, answer: string) => Promise<void>;
  /**
   * 中断某个上下文正在跑的回合。`channel === "client"` 时只停**甲方通道**
   * (业务经理)的回合(范围收窄,2026-11-10);缺省 = 全部(原有超集)。
   */
  readonly onInterrupt: (target: InterruptTarget, channel?: "client") => void;
}

export class PlatformHub {
  private readonly clients = new Set<WebSocket>();
  /**
   * **常驻会话的忙闩 —— 键是 `(上下文, agent)`,不是上下文。**
   *
   * ── 它保护的到底是什么 ──────────────────────────────────────────
   *
   * 「**一条常驻会话**不能被两条流同时写」—— `host/serve.ts` 的 `runAgentTurn`
   * 自己写着「两条流打在同一条常驻会话上就是一次真正的竞态」。而常驻会话的键
   * 就是 `(上下文, agent)`(四个角色各一条:工具面 / 提示词不同),所以闩的键
   * 必须与它**同粒度**。按项目记的时候:worker 在跑 ⇒ 整个项目算忙 ⇒ 甲方
   * **发不出话**,而他要找的是业务经理那条会话 —— 与 worker 那条根本不是同一条。
   *
   * ⚠️ **错在「粗」,不在「方向」**:用户消息走业务经理,**排空器也会叫醒业务
   * 经理**(`report_downstream` 的 targetRole 就是它),所以「用户那条路永远与
   * 排空不撞车」是假的 —— `(上下文, agent)` 才是对的判据。
   *
   * 键的编码只在枢纽内部用(`<上下文>::<agent>`;上下文见 `TurnScope` —— 挂的项目,
   * 或没挂项目时那条对话自己);对外 API 收对话行 / 项目 id / `TurnScope`,不引入哨兵值。
   */
  private readonly busy = new Map<string, BusyTurn>();
  /**
   * 等着占用某个 `(上下文, agent)` 的排队者(FIFO)。
   *
   * **只有排空器会排队**(见 `acquireTurn`):它每条回合都要占用那个角色的会话,
   * 而甲方那条路正在用同一个业务经理时它必须**等**。不能改成「跳过这一回合」——
   * 排空器按回合记账(`dispatch_attempts`),跳过会被记成「叫醒过一次却没动」,
   * 三次就把那条待办的预算烧光,然后广播一条**假的** `cascade_stopped`。
   *
   * 甲方那条路**不占这个队列**(2026-11-22 起也不再拒收):忙时它走
   * `onUserMessageQueued` 落库排队(036),空出来由排空器带上 —— 与这里的
   * FIFO 等待队列是两套机制:这里排的是**回合闩**,那边排的是**甲方的话**。
   */
  private readonly waiters = new Map<string, Array<{ trigger: TurnTrigger; resolve: () => void }>>();

  constructor(
    private readonly deps: HubDeps,
    private readonly handlers: HubHandlers,
  ) {}

  clientCount(): number {
    return this.clients.size;
  }

  /** 闩的键(`<上下文>::<agent>`)。 */
  private key(scope: TurnScope, agentId: string): string {
    return `${PlatformHub.contextPrefix(scope)}${agentId}`;
  }
  /** 某个上下文里全部键的前缀。 */
  private static contextPrefix(scope: TurnScope): string {
    return `${scopeKey(scope)}::`;
  }

  /**
   * 这个上下文里**有没有**回合在跑;给了 `agentId` 就只看那一个角色。
   *
   * 不给 agent 的那条是**保守判据**(「这个上下文里还有活」)—— 给诊断与
   * 「整个上下文在不在跑」的既有读者用;真正保护会话的是带 agent 的那条。
   */
  isBusy(scope: TurnScope, agentId?: string): boolean {
    if (agentId !== undefined) return this.busy.has(this.key(scope, agentId));
    // ⚠️ `busy` 从 `Set<string>` 改成了 `Map<string, BusyTurn>`(登记
    // `startedAt` / `trigger`,给成员页的「正在做什么」)—— 遍历时**键在第一位**,
    // 别把 `k` 当成字符串用(这里是 `[key, turn]`)。
    const prefix = PlatformHub.contextPrefix(scope);
    for (const key of this.busy.keys()) if (key.startsWith(prefix)) return true;
    return false;
  }

  /**
   * 占用 / 释放 `(上下文, agent)` 的回合闩。
   *
   * ⚠️ **甲方那条路的占用必须是同步的**:`send` 的忙判据与这次占用落在**同一个
   * tick** 里,否则两条挨着到的 WS 消息会双双通过判据(`handleRaw` 对每条消息
   * 各自 fire-and-forget)。`await` 一下这个缝就重新出现 —— 那正是「同一个角色
   * 两条流打进同一条会话」的入口。
   *
   * 释放时**直接把闩交给队首**(队首仍然算「忙」),而不是先清空再让排队者重新
   * 抢:后者会出现一个「闩空着」的窗口,甲方的消息可以插到一个已经排队的排空
   * 回合前面 —— 排空于是永远轮不到(饿死),而现场看起来只是「它一直没动」。
   */
  setBusy(scope: TurnScope, agentId: string, v: true, trigger: TurnTrigger): void;
  setBusy(scope: TurnScope, agentId: string, v: false): void;
  setBusy(
    scope: TurnScope,
    agentId: string,
    v: boolean,
    // ⚠️ 缺省值是给**绕过类型**的调用方(JS 测试、诊断脚本)兜的底,不是给 TS 调用
    // 方的:上面那个 `v: true` 的重载要求 `trigger` **必填**(漏填编译不过)。
    // 读面会把它显示成「你亲口发起」,所以这一位在真实路径上**必须**由调用点声明。
    trigger: TurnTrigger = { kind: "user" },
  ): void {
    const key = this.key(scope, agentId);
    const own = (startedAt: number, ownTrigger: TurnTrigger): BusyTurn => ({
      projectId: typeof scope === "string" ? scope : null,
      conversationId: typeof scope === "string" ? null : scope.conversationId,
      agentId,
      startedAt,
      trigger: ownTrigger,
    });
    if (v) {
      // 占用必须同步(见上)。`startedAt` 取 `deps.now()` —— 与平台其它时间戳
      // 同一个时钟(测试注入假时钟时它跟着走,否则「已跑多久」在测试里不可控)。
      this.busy.set(key, own(this.deps.now(), trigger));
      return;
    }
    const q = this.waiters.get(key);
    const next = q?.shift();
    if (q !== undefined && q.length === 0) this.waiters.delete(key);
    // 交班:闩**不放空**(它一直是「忙」),但登记换成**新回合自己那一份** ——
    // 沿用上一个回合的 `startedAt` 会把「已跑多久」算成两段之和。
    if (next !== undefined) {
      this.busy.set(key, own(this.deps.now(), next.trigger));
      next.resolve();
      return;
    }
    this.busy.delete(key);
  }

  /**
   * 此刻**占着闩**的全部回合(读面用:`GET /api/projects/:id/live`、
   * `GET /api/conversations/:id/live`)。
   *
   * 返回的是**登记时刻的拷贝** —— 调用方拿到之后闩可能已经被释放,所以它必须
   * 被读成「快照」而不是「订阅」。这里也正是 `BusyTurn` 那几位(`startedAt` /
   * `trigger` / `conversationId`)唯一的读点。
   */
  runningTurns(): readonly BusyTurn[] {
    return [...this.busy.values()];
  }

  /**
   * 等到 `(上下文, agent)` 空出来再占用(排空器**每条回合**一次;没挂项目的对话里
   * 宿主的续跑也是它)。
   *
   * 返回值是释放函数 —— 语义与 `setBusy(..., false)` 完全一样(它就是这个)。
   */
  acquireTurn(scope: TurnScope, agentId: string, trigger: TurnTrigger): Promise<() => void> {
    const key = this.key(scope, agentId);
    const release = (): void => this.setBusy(scope, agentId, false);
    // 队里已经有人时也照排 —— 否则「后到者插队」会把先到的排空饿死
    if (!this.busy.has(key) && !this.waiters.has(key)) {
      this.busy.set(key, {
        projectId: typeof scope === "string" ? scope : null,
        conversationId: typeof scope === "string" ? null : scope.conversationId,
        agentId,
        startedAt: this.deps.now(),
        trigger,
      });
      return Promise.resolve(release);
    }
    return new Promise<() => void>((resolve) => {
      const q = this.waiters.get(key) ?? [];
      q.push({ trigger, resolve: () => resolve(release) });
      this.waiters.set(key, q);
    });
  }

  // ── 连接管理 ──────────────────────────────────────────────────

  addClient(ws: WebSocket): void {
    this.clients.add(ws);
    ws.on("close", () => this.clients.delete(ws));
    ws.on("error", () => this.clients.delete(ws));

    this.sendTo(ws, {
      type: "ready",
      modelId: null,
      provider: null,
      cwd: "",
    });

    ws.on("message", (raw: unknown) => {
      void this.handleRaw(ws, raw);
    });
  }

  private async handleRaw(ws: WebSocket, raw: unknown): Promise<void> {
    let cmd: ClientCommand;
    try {
      const text = typeof raw === "string" ? raw : Buffer.isBuffer(raw) ? raw.toString("utf8") : String(raw);
      cmd = JSON.parse(text) as ClientCommand;
    } catch {
      this.sendTo(ws, { type: "error", error: { code: "bad_json", message: "消息不是合法 JSON" } });
      return;
    }
    if (cmd === null || typeof cmd !== "object" || typeof cmd.type !== "string") {
      this.sendTo(ws, { type: "error", error: { code: "bad_command", message: "缺少 type" } });
      return;
    }

    try {
      switch (cmd.type) {
        case "ping":
          this.sendTo(ws, { type: "pong", ts: this.deps.now() });
          return;
        case "send": {
          // ── 先解「发到哪条对话」(新旧两个形状在这一处收拢)──────────────
          const target = this.resolveSend(cmd);
          if (!target.ok) {
            this.sendTo(ws, {
              type: "error", projectId: target.projectId,
              ...(target.conversationId !== undefined ? { conversationId: target.conversationId } : {}),
              error: { code: target.code, message: target.message },
            });
            return;
          }
          const conv = target.conversation;
          // ── 忙判据的粒度是 `(上下文, 收件人)`,不是整个上下文 ──────────────
          //
          // 这条消息的收件人是**面向甲方的那个角色**(`ROLE_SPECS.clientFacing`,
          // 今天只有业务经理 —— 见 `clientFacingAgentId`)。按整个上下文判会把
          // 「worker 正在跑」也读成「业务经理忙」⇒ 甲方在与 worker 那条会话无关的
          // 通道上被拒,而他要找的人(业务经理)那条会话根本没被占。
          //
          // 上下文 = 这条对话挂的项目,没挂项目就是这条对话自己(`scopeOf`)——
          // 与宿主占用闩用的是同一个键、同一条判据。
          //
          // 反过来**必须仍然拦**:业务经理自己正在回你时(`send` 打在同一条常驻
          // 会话上)第二条不许再开一轮 —— 这是负样本,证明不是「什么都不拦」。
          const scope = scopeOf(conv.projectId, conv.id);
          const to = clientFacingAgentId(this.deps.db);
          const taken = to !== null ? this.isBusy(scope, to) : this.isBusy(scope);
          if (taken) {
            // ── 忙时不再拒收,而是排队(036,2026-11-22)──────────────────
            //
            // 旧文案「等它结束或先中断」指的那条路,在刷新/断线的界面上可能
            // 根本没有中断入口(批次 32 的现场)—— 服务端指的路界面走不通;
            // 而拒收 = 甲方那句话哪儿都没落,他多半以为自己说过了。
            // ⇒ 消息照常落库 + 记一条排队账,能补话就补进当前这一轮:
            //     · 挂了项目的对话 ⇒ 排空器 `answer_client_message` 在项目里带上;
            //     · 没挂项目的对话 ⇒ 宿主自己续跑这条对话(批 3;此前是直接拒收 ——
            //       理由是「排空器按项目查不到它」,现在它有了自己的载体)。
            // ⇒ 未接线宿主:维持拒收。
            if (this.handlers.onUserMessageQueued !== undefined) {
              await this.handlers.onUserMessageQueued(conv, cmd.content);
              return;
            }
            this.sendTo(ws, {
              type: "error", projectId: conv.projectId, conversationId: conv.id,
              error: {
                code: "busy",
                message: "与你对话的那位正在跑一个回合,等它结束或先中断",
              },
            });
            return;
          }
          await this.handlers.onUserMessage(conv, cmd.content);
          return;
        }
        case "answer_client_question":
          await this.handlers.onAnswerQuestion(cmd.questionId, cmd.answer);
          return;
        case "interrupt": {
          const target = this.resolveInterrupt(cmd);
          if (!target.ok) {
            this.sendTo(ws, {
              type: "error",
              ...(target.conversationId !== undefined ? { conversationId: target.conversationId } : {}),
              error: { code: target.code, message: target.message },
            });
            return;
          }
          this.handlers.onInterrupt(target.target, cmd.channel);
          return;
        }
        default: {
          // 穷尽性检查:新增 ClientCommand 时这里会编译失败
          const never: never = cmd;
          this.sendTo(ws, {
            type: "error",
            error: { code: "unknown_command", message: `未知指令 ${JSON.stringify(never)}` },
          });
        }
      }
    } catch (e) {
      // 错误要带上下文。`projectId: null` 是**没挂项目的对话**;字段整个缺席是
      // 「与任何上下文无关」(如 JSON 解析失败)—— 前端据此决定弹在哪。
      // `conversationId`:按对话发来的指令(新形状)带上它 —— 没挂项目的对话
      // `projectId` 都是 `null`,只靠它分不出是哪一条。
      const projectId =
        "projectId" in cmd && (typeof cmd.projectId === "string" || cmd.projectId === null)
          ? cmd.projectId
          : undefined;
      const conversationId =
        "conversationId" in cmd && typeof cmd.conversationId === "string" ? cmd.conversationId : undefined;
      this.sendTo(ws, {
        type: "error",
        ...(projectId !== undefined ? { projectId } : {}),
        ...(conversationId !== undefined ? { conversationId } : {}),
        error: { code: "handler_failed", message: e instanceof Error ? e.message : String(e) },
      });
    }
  }

  /**
   * `send` 发到哪条对话 —— **新旧两个形状的唯一翻译点**。
   *
   *   · 新形状 `{ conversationId: "s_…" }` ⇒ 那条对话(不存在 ⇒ `not_found`,**不退回
   *     别处**:落到一条甲方看不见的对话里,比报错坏得多);
   *   · 新形状 `{ conversationId: null }` ⇒ **新开一条**(行跟着第一句话建);
   *   · 旧形状 `{ projectId: "p_…", sessionId? }`(过渡,批 4 删)⇒ `sessionId` 给了就
   *     是那条(必须挂在这个项目上);没给 = 那个项目的项目对话(`ensureMainSession`,
   *     惰性建 —— 与批 3 之前逐字相同的行为);
   *   · 旧形状 `{ projectId: null, sessionId? }`(「接待」)⇒ 最近一条没挂项目的对话
   *     (没有就建一条);给了 `sessionId` 就 是那条(必须没挂项目)。
   *
   * ⚠️ 校验「这条对话在不在这个项目里」—— 不校验就是「一条对话可以被任意项目引用」,
   * 消息会落进一个甲方在当前界面**看不见**的会话,而界面上什么都不显示
   * (7-N:见不到的现场等于没有现场)。
   */
  private resolveSend(cmd: SendCommand): SendTarget {
    const db = this.deps.db;
    if (isConversationSend(cmd)) {
      // 两个形状同时给 ⇒ **不猜**以哪个为准:猜错的后果是消息落进另一条对话,而那看不出来。
      if ("projectId" in cmd && cmd.projectId !== undefined) {
        return {
          ok: false, code: "bad_command", projectId: null,
          ...(typeof cmd.conversationId === "string" ? { conversationId: cmd.conversationId } : {}),
          message: "send 同时给了 conversationId 与 projectId —— 不知道以哪个为准,消息没有落进去",
        };
      }
      if (cmd.conversationId === null) {
        return {
          ok: true,
          conversation: createConversation(db, { id: this.deps.newId("s"), createdAt: this.deps.now() }),
        };
      }
      const conv = getSession(db, cmd.conversationId);
      if (conv === null) {
        return {
          ok: false, code: "not_found", projectId: null, conversationId: cmd.conversationId,
          message: `对话 ${cmd.conversationId} 不存在 —— 消息没有落进去(而不是落到别处你看不见的地方)`,
        };
      }
      return { ok: true, conversation: conv };
    }
    // ── 过渡形状 ────────────────────────────────────────────────
    if (typeof cmd.projectId !== "string" && cmd.projectId !== null) {
      return {
        ok: false, code: "bad_command", projectId: null,
        message: "send 既没有 conversationId,也没有合法的 projectId",
      };
    }
    if (cmd.projectId !== null) {
      const projectId: string = cmd.projectId;
      // 项目不存在是硬错误(与宿主此前的那句话逐字相同):往不存在的项目里写消息,
      // 会让那条对话永远读不出来。
      if (getProjectRow(db, projectId) === null) {
        return { ok: false, code: "not_found", projectId, message: "项目不存在" };
      }
      if (cmd.sessionId === undefined) {
        const conv = getSession(db, ensureMainSession(db, projectId, this.deps.now(), this.deps.newId));
        return conv === null
          ? { ok: false, code: "not_found", projectId, message: "项目对话建不出来" }
          : { ok: true, conversation: conv };
      }
      const conv = getSession(db, cmd.sessionId);
      if (conv === null || conv.projectId !== projectId) {
        return {
          ok: false, code: "not_found", projectId, conversationId: cmd.sessionId,
          message:
            `对话 ${cmd.sessionId} 不在这个项目里 —— 消息没有落进去(而不是落到某处你看不见的地方)`,
        };
      }
      return { ok: true, conversation: conv };
    }
    if (cmd.sessionId === undefined) {
      const conv = latestOpenConversation(db)
        ?? createConversation(db, { id: this.deps.newId("s"), createdAt: this.deps.now() });
      return { ok: true, conversation: conv };
    }
    const conv = getSession(db, cmd.sessionId);
    if (conv === null || conv.projectId !== null) {
      return {
        ok: false, code: "not_found", projectId: null, conversationId: cmd.sessionId,
        message: `对话 ${cmd.sessionId} 不是一条没挂项目的对话 —— 消息没有落进去`,
      };
    }
    return { ok: true, conversation: conv };
  }

  /**
   * `interrupt` 停哪个上下文 —— 与 `resolveSend` 同一对形状。
   * 新形状按对话:挂了项目 = 那个项目(项目里所有对话共用一把闩,停也停整个项目 ——
   * 与「忙」同一个键);没挂项目 = 只有这条对话自己。对话不存在 ⇒ `not_found`,不猜。
   */
  private resolveInterrupt(
    cmd: InterruptCommand,
  ): { readonly ok: true; readonly target: InterruptTarget } | {
      readonly ok: false; readonly code: string; readonly message: string; readonly conversationId?: string;
    } {
    if (isConversationInterrupt(cmd)) {
      const conv = getSession(this.deps.db, cmd.conversationId);
      if (conv === null) {
        return {
          ok: false, code: "not_found", conversationId: cmd.conversationId, message: `对话 ${cmd.conversationId} 不存在`,
        };
      }
      return { ok: true, target: { kind: "scope", scope: scopeOf(conv.projectId, conv.id) } };
    }
    if (typeof cmd.projectId === "string") {
      return { ok: true, target: { kind: "scope", scope: cmd.projectId } };
    }
    return { ok: true, target: { kind: "unattached" } };
  }

  // ── 广播 ──────────────────────────────────────────────────────

  broadcast(ev: ServerEvent): void {
    for (const ws of [...this.clients]) this.sendTo(ws, ev);
  }

  private sendTo(ws: WebSocket, ev: ServerEvent): void {
    try {
      ws.send(JSON.stringify(ev));
    } catch {
      // 写失败说明这条连接坏了 —— 摘掉它,但**不影响别的连接**
      // (旧系统的 S1/A7 事故就是 sink 被单连接捕获)
      this.clients.delete(ws);
    }
  }

  // ── 事件发射(host 与工具共用)────────────────────────────────

  /**
   * 「某条消息开始流了」——**它同时是前端唯一能建轮的事件之一**,所以
   * `agentId` 必填(见 `shared/types/platform.ts` 的 ServerEvent 说明):
   * 漏填不会报错,只会让前端把这条流当成一个**无名助手**(静默)。
   *
   * `agentId === null` = **甲方**(用户在说话),与 `session_messages.agent_id`
   * 同义。**不给默认值**是刻意的:默认值会让漏传的调用点编译通过。
   *
   * ── 为什么还要 `trigger`(2026-10-06 新增,**必填**)──────────────
   *
   * `agentId` 只答「谁在说话」,答不了「这一轮为什么存在」:排空器叫醒业务经理
   * 时说话人还是业务经理,但那一轮(`report_downstream` / `answer_ask` …)的
   * **正文不是对甲方说的话**。所以封套上必须显式带上这一轮是**谁触发的**
   * —— 与 `agentId` 同一条纪律:**不给默认值**,漏传的调用点编译不过。
   *
   * 由此发出的封套 `source` 恒为 `"turn"`(回合驱动流程)。**播报不是回合**,
   * 它走下面的 `emitBroadcastStart` —— 两者的区别是这一层唯一能判「该不该进
   * 对话页」的信息,所以不许在别处「顺手用 trigger 判一下」(播报封套上根本没有
   * `trigger`,那一支编译不过)。
   */
  emitMessageStart(
    projectId: string | null,
    sessionId: string,
    messageId: string,
    role: "user" | "assistant",
    agentId: string | null,
    trigger: TurnTrigger,
  ): void {
    this.broadcast({
      type: "message_start", source: "turn", projectId, sessionId,
      messageId, role, agentId, trigger,
    });
  }

  /**
   * **播报封套**的建轮事件 —— 只有 `clientChannel.tell` 用,所以是 private。
   *
   * 与 `emitMessageStart` 的差别只有一处,而且是**结构性**的:它不带 `trigger`
   * (类型上就不允许带,见 `BroadcastMessageStart`)。
   *
   * ── 为什么播报**不能**复用回合封套 ──────────────────────────────
   *
   * `tell_client` 是**无条件**投递给甲方的播报(它自己落库、有自己的 `messageId`),
   * 不属于任何一个回合 —— 「工件触发的汇报」那一轮里,正文该被收进内部视图,
   * 而同轮的播报该照常显示。若两者共用同一个形状,「显示与否」就只能靠
   * 回合级的 `trigger` 去猜 ⇒ 那条播报会被**连坐判掉**,而界面上少一条线是
   * 看不出来的。
   */
  private emitBroadcastStart(
    projectId: string | null,
    sessionId: string,
    messageId: string,
    role: "user" | "assistant",
    agentId: string | null,
  ): void {
    this.broadcast({
      type: "message_start", source: "broadcast", projectId, sessionId,
      messageId, role, agentId,
    });
  }
  emitDelta(projectId: string | null, sessionId: string, messageId: string, text: string): void {
    this.broadcast({ type: "delta", projectId, sessionId, messageId, text });
  }
  /** 内部推理走**独立**事件 —— 与 delta 永不混流(7-I 的现场)。 */
  emitThinking(projectId: string | null, sessionId: string, messageId: string, text: string): void {
    this.broadcast({ type: "thinking_delta", projectId, sessionId, messageId, text });
  }
  /**
   * 一条助手消息流完了。
   *
   * `usage` 的字段是 `input` / `output` / `cacheRead`(契约 2026-10-05 扩了
   * `cacheRead`;在此之前前端只累加 input+output ⇒ **缓存命中那部分完全不计**,
   * 而它恰恰是省钱的那一块)。
   *
   * ⚠️ **今天没有任何调用点传 `usage`** —— `grep -rn 'emitMessageEnd(' src/` 的
   * **六个**调用点(本文件 `tell` 那条 + `host/serve.ts` 的五处:用户回显、
   * 两条助手收尾、执行那条路的两个收尾)全是**两个实参**。也就是说前端那条
   * 「本轮 in/out」的显示**上游是空的**(2026-10-06 逐点复核;旧注释写「五个、
   * `serve.ts` 四处」,与代码不符)。本批次新增的实时通道是
   * `emitUsageRecorded`(回合级、带 `projectId`、由 `runTurn` 的
   * `onUsageRecorded` 驱动);这个 per-message 的字段保留原样,等宿主接线。
   *
   * ⚠️ 接线之前先看读者:`web/src/stores/chat.ts` 的 `currentUsage` 只累加
   * `input + output`(同一处的 `cacheRead` **没有读者**)—— 只把写侧接上,
   * 缓存命中的那部分仍然不会显示(契约 2026-10-05 扩它就是为了这个)。
   */
  emitMessageEnd(
    projectId: string | null,
    sessionId: string,
    messageId: string,
    usage?: { input: number; output: number; cacheRead: number },
  ): void {
    this.broadcast({
      type: "message_end", projectId, sessionId, messageId,
      ...(usage !== undefined ? { usage } : {}),
    });
  }
  /**
   * **一个回合的用量刚落库** —— 实时把这一笔推给前端。
   *
   * ── 为什么事件里必须带 `projectId`(而不是让前端按当前上下文猜)──────
   *
   * 「按项目分组呈现」是这个界面的基本裁决:多项目并行时,一条不带 `projectId`
   * 的事件会被前端累积到**当前**那个项目上 —— A 项目烧的 token 记到 B 头上,
   * 而且两边都是合法数字,事后查不出来(bug② 那一类)。
   *
   * `projectId === null` 是**接待会话**(那笔账还没有项目,见 migration 018),
   * 不是「没有上下文」—— 契约里的 `ServerEvent` 对这个区分有整段说明。
   *
   * 载荷是**那一行**而不是新的合计:合计由 `GET /api/projects/:id/usage` 给权威值
   * (事件会丢,库不会)。与 `work_changed` / `blocker_changed` 同一条纪律。
   */
  emitUsageRecorded(row: TurnUsageRow): void {
    this.broadcast({
      type: "usage_recorded",
      projectId: row.projectId,
      usage: toTurnUsageView(this.deps.db, row),
    });
  }
  /**
   * 「某个工具开始跑了」。`tool_start` **自己也能建轮**
   * (`get().currentTurn ?? newTurn(e.messageId, ...)`)⇒ 同样必填 `agentId`。
   */
  emitToolStart(
    projectId: string | null,
    sessionId: string,
    messageId: string,
    tool: WsToolInfo,
    agentId: string | null,
  ): void {
    this.broadcast({ type: "tool_start", projectId, sessionId, messageId, agentId, tool });
  }
  emitToolEnd(projectId: string | null, sessionId: string, messageId: string, tool: WsToolInfo): void {
    this.broadcast({ type: "tool_end", projectId, sessionId, messageId, tool });
  }
  emitAgentEnd(projectId: string | null, sessionId: string): void {
    this.broadcast({ type: "agent_end", projectId, sessionId, ts: this.deps.now() });
  }

  /**
   * 业务经理刚立起了项目 —— 由 host 在回合结束后调用。
   *
   * `conversationId` = 新项目的项目对话(每项目恰一条):在一条没挂项目的对话里立的,
   * 就是那条对话本身(它变成了项目对话,消息一条没搬);在已经挂了项目的对话里又立了
   * 一个,是平台当场给新项目建的那条。
   *
   * **由 host 在回合结束后调用**,不由工具直接广播:工具在回合中间执行,
   * 那时候广播会让前端在一条正在流的回合里换上下文(半个回合的输出落错面板)。
   */
  emitProjectOpened(projectId: string, name: string, conversationId: string): void {
    this.broadcast({ type: "project_opened", projectId, name, conversationId });
  }

  // ⚠️ 这里**没有** `emitArtifactCreated`:它自批次 12 引入起就没有任何调用方
  // (工件变化目前只经 HTTP 回查到达前端),于 B3 死代码清理删除。
  // 与之配套的 `artifact_created` 契约成员 / 前端 handler 由各自的持有者处置。

  emitWorkChanged(projectId: string, workId: string, status: string): void {
    this.broadcast({ type: "work_changed", projectId, workId, status: status as never });
  }

  /** 把它转成 `client_question` 事件(工具落库之后由 channel.ask 触发)。 */
  emitClientQuestion(q: ClientQuestionView): void {
    this.broadcast({ type: "client_question", question: q });
  }

  // ── ClientChannel 实现 ────────────────────────────────────────

  /**
   * 真实的甲方通道。
   *
   * 它**不做落库** —— 提问工件由 `ask_client` 工具在调用本方法**之前**已经写好
   * (顺序反了会出现「问题已经发给用户但库里没有记录」,用户答完之后无处回填)。
   * 这里只负责把已有的那条工件广播出去。
   */
  get clientChannel(): ClientChannel {
    return {
      ask: async (input: ClientQuestion & { questionId: string; projectId: string }) => {
        const row = getArtifact(this.deps.db, input.questionId);
        if (row === null) {
          throw new Error(
            `channel.ask 收到的 questionId ${input.questionId} 在库里不存在 —— ` +
              `提问必须**先落库再投递**(见 ask_client 工具的注释)`,
          );
        }
        this.emitClientQuestion(toClientQuestionView(this.deps.db, row, (id) => nameOf(this.deps.db, id)));
      },

      tell: async ({ projectId, message, agentId }) => {
        // 播报也要落库:项目活过会话,只广播的话刷新就没了。
        // **作者是调用方给的真实 agent id** —— 从前这里写死成业务经理的 id,
        // 今天恰好对(只有它会播报),但组织表换 id 的那一刻就**静默归错人**。
        const at = this.deps.now();
        // **落点是「甲方看得到的那条对话」= 主对话**(`ensureMainSession`)。
        //
        // ⚠️ **这里原来是 `ensureSession(..., 'client')`**,注释写着「交付对话开出来
        // 之后,播报落在**那场交付的对话**里」—— 2026-10-07 真机上那个假设是错的:
        // 甲方在界面上读的是**主对话**(前端 `stores/chat.ts` 默认取项目对话那条;
        // 043 之前 `kind === 'main'`,043 起 `kind === 'project'`),
        // 而交付线有 7 条(每份已验收交付物一条)⇒ 播报掉进最后一条交付线,
        // 甲方在他的对话里看到的字面就是「业务经理不给回复」。
        // 「甲方看得到的那条对话」现在只有一处定义,见 `ensureMainSession` 的注释。
        const sessionId = ensureMainSession(
          this.deps.db, projectId, at, this.deps.newId,
        );
        appendSessionMessage(this.deps.db, {
          id: this.deps.newId("m"),
          sessionId,
          agentId,
          kind: "assistant",
          content: message,
          createdAt: at,
          // **封套:播报**(W3-① 落库)。它与下面 `emitBroadcastStart` 那一行是
          // **同一件事的两个落点** —— 实时流说「这是播报」,库里也要说同一句,
          // 否则刷新之后这条播报会走回退判据(业务经理 → clientFacing ⇒ 显示)。
          // 今天两者结论相同,但那是巧合;**判据必须落在同一个形状上**。
          //
          // `triggerKind: null` 不是省略 —— 契约上播报**不许**带 trigger
          // (`_BroadcastMustNotCarryTrigger`),写口的不变式会拒掉别的写法。
          originSource: "broadcast", triggerKind: null,
        });
        const messageId = this.deps.newId("msg");
        // **播报封套**(`source: "broadcast"`),不是回合封套 —— 它不带 `trigger`:
        // 播报与「这一轮为什么存在」正交,它无条件显示。见 `emitBroadcastStart`。
        this.emitBroadcastStart(projectId, sessionId, messageId, "assistant", agentId);
        this.emitDelta(projectId, sessionId, messageId, message);
        this.emitMessageEnd(projectId, sessionId, messageId);
      },
    };
  }
}

// ── 辅助 ────────────────────────────────────────────────────────

function nameOf(db: Database.Database, agentId: string): string {
  const a = getAgent(db, agentId);
  return a !== null ? a.displayName : agentId;
}

/**
 * 「甲方说的话落进谁那条常驻会话」—— **面向甲方的那个角色**。
 *
 * 判据是代码内常量 `ROLE_SPECS[role].clientFacing`(今天只有业务经理为 true),
 * **不是写死的 `"bm"`**:`agents` 表里 id 是数据,`client.test.ts` 的夹具就是
 * `ag_business_manager` —— 写死的实现会静默问错人。
 *
 * 查不出来(组织还没播种)返回 `null`:调用方按「这个上下文里**任一角色**忙」
 * 处置(fail-closed —— 宁可多拒一条消息,不可让两条流打进同一条会话)。
 */
export function clientFacingAgentId(db: Database.Database): string | null {
  return listAgents(db).find((a) => ROLE_SPECS[a.role].clientFacing)?.id ?? null;
}

/**
 * 拿**这个通道**的那条会话,没有就建一条。**每个项目一条连续对话**(经校准的裁决)。
 *
 * `projectId === null` = **没挂项目的对话**(第一个项目之前的那一段)。
 * ⚠️ 012–042 之间它全局只有一条(`idx_session_single_intake` 机械保证);**043 起那条索引已删**,
 * 这类对话可以有很多条 —— 批 3 之前运行时还按 `projectId: null` 说话,所以函数体里取的是
 * **最新那一条**(`listSessions` 新的在前),与旧读法逐字相同。批 3 换成按对话 id 之后这里不再有读者。
 *
 * ── ⚠️ `channel` 是**必填实参**,这就是 C4 拆的那条地雷 ─────────────
 *
 * 旧写法没有通道参数,于是只能 `listSessions(db, projectId)[0]` —— **挑项目里最新
 * 那条会话**。它今天恰好对(每项目一条),但交付会话(C4)一建出来,六处调用点就会
 * 把**所有角色**的消息都写进那条交付对话:消息一条不少,只是**分错了会话**,而
 * 表现是静默的(设计 1 §2.11.6)。现在每处调用点各自声明自己写的是内部通道还是
 * 甲方通道,库里的判据是 `(project_id, channel)`。
 *
 * **`client` 有一条明确回退(不是「挑最新的」)**:这条项目**还没有**交付对话时,
 * 落回项目内部会话。没有这条回退,任何一个 `client` 调用点都会给项目**凭空造出**
 * 一条会话,于是「拆地雷不改行为」当场为假。
 *
 * ⚠️ **下面两句在 2026-10-07 被真机证伪,别再照着它们推「主对话」**:
 *
 *   1. 「回退目标是唯一的(每个项目至多一条 `internal`)」——**假**。甲方在对话页
 *      「另开一条」建的就是 `kind='thread'` + `channel='internal'`(真机
 *      `s_muxqbr6lpm924kbh`,标题「问一下进度」)。于是「取最新」会把回退目标
 *      从主对话挪到那条线程上。
 *   2. 「那条内部会话就是甲方此刻能看到的对话」——**只在项目里没有别的会话时成立**。
 *      前端默认展示的是 `kind='project'` 那条(`web/src/stores/chat.ts`;043 之前写作 `main`)。
 *
 * ⇒ **「甲方看得到的那条对话」请用 `ensureMainSession`**(按 `kind` 认)。
 *
 * ⚠️ 惰性建出来的会话**一律是 `internal`**:`client` 通道的会话只由平台在
 * `handover` 回合成功后开(`repo/sessions.ts` 的 `openDeliverableSession`)。
 * 让「甲方通道」可以由一次用户消息凭空产生,等于把「哪条对话是哪场交付开的」
 * 这个问题重新变成猜的。
 *
 * ⚠️ 接待会话**不校验项目存在**(没有项目可校验);项目会话必须校验 —— 往不存在的
 * 项目里写消息会让那条对话永远读不出来。
 */
/**
 * **项目的项目对话**(`kind = 'project'`,2026-10-07 至 2026-12-05 叫「主对话」、`kind = 'main'`)
 * —— **「甲方看得到的那条对话」只有这一处定义**。函数名里的 `Main` 留到批 6 统一改名。
 *
 * ── 为什么不能拿 `ensureSession(..., channel)` 代替它(2026-10-07 真机事故)──
 *
 * `ensureSession` 的判据是 `(project_id, channel)` 且**取最新**那条。于是「主对话」
 * 被实现成了「某通道下最新的一条会话」,而项目里一旦出现别的会话,它就漂:
 *
 *   - `channel='client'`:每份**已验收交付物**都由 `handover` 开一条交付线
 *     (`openDeliverableSession`)。真机这个项目开了 **7 条**(6 份子稿 + 1 份整合稿)
 *     ⇒ `ensureSession(..., 'client')` 返回的是**最后一条交付线**;
 *   - `channel='internal'`:甲方在对话页「另开一条」会建一条内部会话
 *     (当时 **`kind='thread'`**;043 起是 `kind='open'`,通道不变)
 *     ⇒ `ensureSession(..., 'internal')` 返回**最新的那条线程**,不是主对话。
 *     ⚠️ `ensureSession` 的注释里写着「每个项目至多一条 `internal`」——**那句是假的**
 *     (真机 `s_muxqbr6lpm924kbh` 就是一条 `internal` 线程,标题「问一下进度」)。
 *
 * 真机后果(用户报的现象是「项目都交付了,业务经理不给甲方回复」):
 *
 * | 写入面 | 落到了 | 应该落 |
 * |---|---|---|
 * | 甲方在界面上发消息(显式带 sessionId) | 主对话 ✅ | 主对话 |
 * | 平台驱动的回合(`mainSessionOf`) | 最新一条交付线 ❌ | 主对话 |
 * | `tell_client` 播报 | 最新一条交付线 ❌ | 主对话 |
 * | 未指定 `sessionId` 的甲方消息 | 最新一条交付线 ❌ | 主对话 |
 * | **前端默认展示** | **主对话**(`stores/chat.ts` 当时取 `kind === "main"`) | 一致 |
 *
 * ⇒ 甲方那条对话从 `14:35:59` 起**一个字都没有**(3.5 小时示范到项目收口),而
 * 「已交付完成」那条播报躺在第 7 条交付线里 —— 屏幕上就是「业务经理不给甲方回复」。
 *
 * **判据因此按 `kind` 认,不按 `channel` 认**:`kind`(043 起项目对话是 `project`)是会话自己的身份,
 * 与「谁最新」无关。`channel` 说的是「这条线是谁的」(甲方 / 内部),
 * 两者本来就不是一回事 —— 主对话的 `channel` 是 `internal`,而它里面的
 * **逐条消息**仍按封套判通道(`web/src/lib/data.ts` 的 `channelOf`),
 * 所以业务经理在主对话里向甲方交代照样渲染成甲方通道 ✅。
 *
 * ⚠️ **只收挂了项目的对话**(批 3,2026-12-05):「项目对话」是项目的属性,没挂项目的
 * 对话没有「哪条是主的」这个问题 —— 甲方在那里按对话 id 说话(`send { conversationId }`),
 * 组织也不会主动往里说话。批 3 之前 `projectId === null` 在这里的意思是「最新那条
 * 没挂项目的对话」,那条取法随运行时换键一起退场(旧指令形状的翻译不经过这里)。
 */
export function ensureMainSession(
  db: Database.Database,
  projectId: string,
  at: number,
  newId: (p: string) => string,
): string {
  if (getProjectRow(db, projectId) === null) {
    throw new Error(`项目 ${projectId} 不存在 —— 不能往不存在的项目里写消息`);
  }
  const main = listSessions(db, projectId).find((s) => s.kind === "project");
  if (main !== undefined) return main.id;
  // 惰性建:排空器第一次叫醒某个角色时,项目里可能还没有任何会话行。
  // `channel='internal'` 与 `kind='project'` 是两个维度,后者才是「项目对话」的身份。
  const id = newId("s");
  insertSession(db, { id, projectId, createdAt: at, channel: "internal", kind: "project" });
  return id;
}

export function ensureSession(
  db: Database.Database,
  projectId: string | null,
  at: number,
  newId: (p: string) => string,
  channel: SessionChannel,
): string {
  // ⚠️ **这不是「主对话」的判据。** 它按 `(project_id, channel)` **取最新**那条,
  // 而 2026-10-07 真机证明「最新」不等于「甲方看得到的那条」:两条漂移路径都踩过 ——
  // ① `channel='client'`:每份已验收交付物开一条交付线(`handover`)⇒ 拿到**最后一条
  // 交付线**;② `channel='internal'`:甲方在对话页「另开一条」建的是一条内部会话
  // (当时 `kind='thread'`,真机 `s_muxqbr6lpm924kbh`;043 起是 `kind='open'`)⇒ 拿到
  // **最新那条线程**。要项目对话请用 `ensureMainSession`(按 `kind` 认)。
  // 这里保留 `(project_id, channel)` 是为了**别的**用途(例如「这场交付的对话是哪条」)。
  //
  // 接待会话:通道对它没有意义(它既不是项目主会话,也不是交付对话)。
  // schema 的 `DEFAULT 'internal'` 就是它的通道。
  // ⚠️ 批 3 起**没有运行时读者**:没挂项目的对话按 id 说话,「取最新一条」只活在测试夹具里
  // (它建的是「第一条项目之前的接待会话」)。`ensureSession` 整个函数随旧指令形状在批 4 一起删。
  if (projectId === null) {
    const open = listSessions(db, null);
    if (open.length > 0) return open[0]!.id;
    const id = newId("s");
    insertSession(db, { id, projectId: null, createdAt: at, channel: "internal", kind: "open" });
    return id;
  }
  if (getProjectRow(db, projectId) === null) {
    throw new Error(`项目 ${projectId} 不存在 —— 不能往不存在的项目里写消息`);
  }
  const picked =
    findSessionByChannel(db, projectId, channel) ??
    (channel === "client" ? findSessionByChannel(db, projectId, "internal") : null);
  if (picked !== null) return picked.id;
  const id = newId("s");
  insertSession(db, { id, projectId, createdAt: at, channel: "internal" });
  return id;
}

// ── 挂到 http.Server 上 ─────────────────────────────────────────

/** 只放行本机 Origin(与旧系统 B4 的处置一致;无 Origin 的客户端放行)。 */
function isAllowedOrigin(origin: string): boolean {
  try {
    const u = new URL(origin);
    return u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "::1";
  } catch {
    return false;
  }
}

export function attachHub(server: HttpServer, hub: PlatformHub): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true });

  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname !== "/ws") {
      socket.destroy();
      return;
    }
    const originRaw = req.headers.origin;
    const origin = Array.isArray(originRaw) ? originRaw[0] : originRaw;
    if (typeof origin === "string" && !isAllowedOrigin(origin)) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
  });

  wss.on("connection", (ws: WebSocket) => hub.addClient(ws));

  // 心跳:30 秒 ping 一次,没 pong 的判定为死连接
  const timer = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.readyState === ws.OPEN) ws.ping();
    }
  }, 30_000);
  timer.unref?.();

  return wss;
}
