/**
 * BC2 Collaboration · project_sessions / session_messages 仓储
 *
 * 对话是**项目的会话**,不是项目的边界 —— 这是本次升级最关键的一处作用域变更
 * 的落点:工件、工作项、阻塞、变更全部按 `project_id` 归属,对话只是它们的
 * 来源线索之一。
 *
 * 所以 `artifacts.conversation_id` **刻意不加外键**:工件必须比对话活得久。
 */
import type Database from "better-sqlite3";
import type { TriggerTodoKind, TurnTriggerKind } from "@shared/types/platform.js";

export type SessionMessageKind = "user" | "assistant" | "thinking" | "tool" | "system";

export const MESSAGE_KINDS: readonly SessionMessageKind[] = [
  "user",
  "assistant",
  "thinking",
  "tool",
  "system",
];

export function isSessionMessageKind(v: unknown): v is SessionMessageKind {
  return typeof v === "string" && (MESSAGE_KINDS as readonly string[]).includes(v);
}

/**
 * 会话的**通道**(`project_sessions.channel`,migration 017)。
 *
 *   - `internal` = 项目的内部会话:角色回合 / 系统通知 / 工作项执行都写这里
 *   - `client`   = **交付对话**:平台在 `handover` 回合**成功结束后**开的那条
 *     (`runtime/dispatcher.ts` 的消费块第三支),它同时带
 *     `deliverable_artifact_id`
 *
 * ⚠️ **它与前端 `TurnChannel`(`web/src/lib/data.ts`)不是同一个东西**,只是
 * 名字撞了:那个是**渲染通道**(按 `agentId → role → clientFacing` 算出来的),
 * 这个是**会话的归属**。两者独立,所以「甲方视图里看得见」由前端那条判据保证,
 * 不需要读这一列(设计 1 §2.10 / §2.12 的 A3)。
 */
export type SessionChannel = "internal" | "client";

export const SESSION_CHANNELS: readonly SessionChannel[] = ["internal", "client"];

export function isSessionChannel(v: unknown): v is SessionChannel {
  return typeof v === "string" && (SESSION_CHANNELS as readonly string[]).includes(v);
}

/**
 * 会话**是哪条对话**(migration 043,2026-12-05 领域模型重构批 2;此前是 024 的
 * `main | thread`)。与上面的 `SessionChannel` **正交**:`channel` 说的是「这条线是谁的」
 * (交付对话才是 `client`),`kind` 说的是「它是哪一种对话」(会话身份)。
 *
 * 对话归**甲方与业务经理**,挂在哪个项目**可空**:
 *
 *   - `open`      没挂项目的对话(谈新项目、随口聊)。存量里甲方另开的线也归这一类,
 *                 它原来挂的项目**保留**(历史不改写)。
 *   - `project`   **项目对话**:每个项目恰一条(`idx_session_project_conversation`)。
 *                 组织主动向甲方交代的话、排空器触发的回合都落这里 —— 以前叫「主对话」。
 *   - `delivery`  **交付对话**:每份交付物一条,同时是「已交付」的凭据(以前叫「交付线」)。
 */
export type SessionKind = "open" | "project" | "delivery";

export const SESSION_KINDS: readonly SessionKind[] = ["open", "project", "delivery"];

export function isSessionKind(v: unknown): v is SessionKind {
  return typeof v === "string" && (SESSION_KINDS as readonly string[]).includes(v);
}

// ── 会话消息的**封套**(migration 019)────────────────────────────
//
// 这两维此前只活在 WS 封套上、**一条都没落库**,于是刷新之后前端拿不到判据
// (`SessionMessageView` 上没有它们)⇒ 只能回退到按角色的两跳判据 ⇒ 业务经理被
// 工件/待办叫醒的那一轮**在刷新后又出现在对话页上**。019 把封套落进
// `session_messages.origin_source` / `trigger_kind`,这个类型就是那两列的读侧形状。
//
// 与 WS 契约逐个对齐(**不要在这里新造取值域**):
//   · `SessionMessageSource`  = `TurnMessageStart.source` | `BroadcastMessageStart.source`
//     (契约里那条 `_MessageStartHasExactlyTwoSources` 断言只有这两个);
//   · `SessionMessageTriggerKind` = `TurnTrigger["kind"]`(`TurnTriggerKind`,shared)。
//
// ⚠️ **它落的是封套的输入,不是「算好的通道」。** 落通道等于把某个版本的显示判据
// 冻进数据 —— 而那条判据已经改过两次(按角色 → 按触发源),再改一次就得整体重算
// 存量行,而重算的输入(封套)恰好没存。详见 `migrations/019_message_origin.sql`。
//
// ⚠️ 共享类型里**没有运行期数组**(server 侧禁 value import `@shared/*`),
// 所以这两组闭集在这里各写一份 —— 与上面的 `MESSAGE_KINDS` 同一条处置,
// 并由文件末尾那两条编译期断言钉住「与 shared 的联合互为子集」。
export const MESSAGE_ORIGIN_SOURCES = ["turn", "broadcast"] as const;
export type SessionMessageSource = (typeof MESSAGE_ORIGIN_SOURCES)[number];

export function isSessionMessageSource(v: unknown): v is SessionMessageSource {
  return typeof v === "string" && (MESSAGE_ORIGIN_SOURCES as readonly string[]).includes(v);
}

export const MESSAGE_TRIGGER_KINDS = ["user", "todo"] as const;
export type SessionMessageTriggerKind = (typeof MESSAGE_TRIGGER_KINDS)[number];

export function isSessionMessageTriggerKind(v: unknown): v is SessionMessageTriggerKind {
  return typeof v === "string" && (MESSAGE_TRIGGER_KINDS as readonly string[]).includes(v);
}

/**
 * `todo_kind` 的**读侧**校验(migration 022)。
 *
 * ⚠️ **库里那一列没有 CHECK 约束**,而这里就是那个闭集(理由写在
 * `migrations/022_todo_kind.sql`:它的取值域是 `TriggerTodoKind`,每加一种待办就要
 * 写一条迁移,而增删它的地方是 `runtime/dispatcher.ts` 的 `TODO_KINDS`)。
 * 所以闭集在代码里,由三条东西钉住,哪条漏了都会**当场红**而不是静默降级:
 *   · 这里:读到一个不认识的取值 → **抛错**(与上面两个守卫逐字同形);
 *   · `appendSessionMessage` 的入参类型:`TriggerTodoKind`,不是 `string`;
 *   · `hub.ts` 的 `_TodoKindParity`:shared 的联合与 `TODO_KINDS` 双向互为子集。
 *
 * ⚠️ **`TriggerTodoKind` 是 type-only import**(server 侧禁 value import
 * `@shared/*`),所以这里**枚举不出那份取值表** —— 与上面那两组闭集的做法不同,
 * 只能拿 `TODO_KINDS` 的一份本地镜像。而那正是「两份定义迟早漂」的那一种。
 *
 * ⇒ 所以这里改为**不枚举**:`isSessionMessageTodoKind` 认的是
 * `TriggerTodoKind` 这个类型,而运行时只做**形状**校验(非空 string)。
 * 取值域的权威是 `appendSessionMessage` 的入参类型 + `_TodoKindParity`;
 * 读到一个**形状上**就不对的值(不是 string / 空串)立刻抛错。
 *
 * ⚠️ **这个取舍是有代价的**:库里若真出现一个拼错的 `todo_kind`,这里**不会**在读侧
 * 认出来(形状合法)。它落到 `MessageOrigin` 的 `todoKind` 上之后,
 * `todoKindReachesClient` 对它返回 `false` —— 即 **fail-closed**(正文留在内部通道,
 * 不上屏)。方向是安全的:读面**看不到**一条本该给甲方看的消息,而不是反过来。
 */
export function isSessionMessageTodoKind(v: unknown): v is TriggerTodoKind {
  return typeof v === "string" && v !== "";
}

/**
 * 编译期对账:`A` 与 `B` 必须**互为子集**(多一个 / 少一个都红)。
 *
 * 为什么要它:上面那两组闭集是 shared 联合的**第二处**写法(第一处是协议类型)。
 * 只有 shared 那一侧增长(例如 `TurnTrigger` 加第三种 `kind`)而这里漏跟时,
 * 读侧会**抛**在一条合法数据上 —— 那是最糟的形态(数据没错,代码落后)。
 * 这条断言把那个时刻提前到编译期。
 */
type _MutuallyAssignable<A extends string, B extends string> = [A] extends [B]
  ? [B] extends [A]
    ? true
    : false
  : false;
type _AssertTrue<T extends true> = T;

type _OriginSourcesInSync = _AssertTrue<
  _MutuallyAssignable<SessionMessageSource, "turn" | "broadcast">
>;
type _TriggerKindsInSync = _AssertTrue<
  _MutuallyAssignable<SessionMessageTriggerKind, TurnTriggerKind>
>;

export interface SessionRow {
  id: string;
  /**
   * `null` = **没挂项目的对话**(第一个项目之前的那一段;12 建的那条「接待会话」是它的前身)。
   * ⚠️ 043 起**可以有很多条**(「全局只有一条」的唯一索引已删);数量上唯一的是项目对话。
   */
  projectId: string | null;
  createdAt: number;
  /** 见 {@link SessionChannel}。没挂项目的对话与项目对话是 `internal`(它们不是交付开出来的)。 */
  channel: SessionChannel;
  /**
   * 这条对话是**哪条交付物**开出来的(`null` = 不是交付开出来的)。
   *
   * 它同时是 `handover` 规则的**终止判据** —— 读面在
   * `runtime/dispatcher.ts` 的 `deliveredArtifactIds`。
   */
  deliverableArtifactId: string | null;
  /** 这条会话是哪一种对话(见 {@link SessionKind};migration 043)。 */
  kind: SessionKind;
  /** 这条对话叫什么。**`null` = 没起名** —— 不编一个出来(理由同上) */
  title: string | null;
  /**
   * 对话列表上的「已读到哪」(migration 043):比它新的、业务经理说的话算未读。
   * `null` = 一条都没看过。存量行由迁移回填成各自最新一条消息的时刻(见该迁移文件头)。
   */
  lastReadAt: number | null;
  /** 非空 = 已归档(migration 043)。**对话只归档不删除** —— 记录一条不丢。 */
  archivedAt: number | null;
}

export interface SessionMessageRow {
  id: string;
  sessionId: string;
  /** NULL = 甲方(用户)说的话。用户不是 agents 表里的角色。 */
  agentId: string | null;
  kind: SessionMessageKind;
  content: string;
  createdAt: number;
  /**
   * 这个封套是谁发的(`session_messages.origin_source`,migration 019)。
   *
   * **`null` = 不属于任何封套** —— `kind='system'` 的平台通知,以及 019 之前的
   * 存量行。读侧把它如实交给 `views.ts`,由那里合成
   * `MessageOrigin` 的 `{ source: "unknown" }`。
   */
  originSource: SessionMessageSource | null;
  /** 这一轮为什么存在(**只在 `originSource === "turn"` 时有值**)。 */
  triggerKind: SessionMessageTriggerKind | null;
  /**
   * **哪一类待办**叫醒了这一轮(`session_messages.todo_kind`,migration 022)。
   *
   * 只在 `originSource === "turn" AND triggerKind === "todo"` 时有值。
   * ⚠️ **`null` 不等于「不是待办」** —— 022 之前的存量行(以及一切没有落过这一列的
   * 行)都是 `null`,读侧如实合成 `{ kind: "todo" }`(**不带** `todoKind`)并继续走
   * 「一律进内部通道」的旧判据。回填是编造,理由写在 `migrations/022_todo_kind.sql`。
   */
  todoKind: TriggerTodoKind | null;
}

interface RawConversation {
  id: string;
  project_id: string | null;
  created_at: number;
  channel: string;
  deliverable_artifact_id: string | null;
  kind: string;
  title: string | null;
  last_read_at: number | null;
  archived_at: number | null;
}

interface RawMessage {
  id: string;
  session_id: string;
  agent_id: string | null;
  kind: string;
  content: string;
  created_at: number;
  origin_source: string | null;
  trigger_kind: string | null;
  todo_kind: string | null;
}

/**
 * 往 `project_sessions` 插一行。
 *
 * `channel` 缺省 `internal`(与 schema 的 `DEFAULT` 一致):**存量调用方**
 * (测试、没挂项目的对话、以及项目对话)写的就是内部会话。交付对话**不**走缺省 ——
 * 它由 {@link openDeliverableSession} 显式带 `channel: "client"` 写。
 *
 * ⚠️ **`kind` 的缺省按「挂在哪」推**(migration 043):没挂项目 ⇒ `open`,挂了 ⇒ `project`。
 * 这与 043 给存量行做的是同一条判据(024 之前每一行要么是接待会话、要么是项目的主对话),
 * 所以老调用方一个都不用改;要建交付对话必须**显式**说 —— 它同时要带交付物 id,
 * 缺省推不出来。
 */
export function insertSession(
  db: Database.Database,
  row: {
    id: string;
    projectId: string | null;
    createdAt: number;
    channel?: SessionChannel;
    deliverableArtifactId?: string | null;
    /** 缺省:没挂项目 ⇒ `open`,挂了 ⇒ `project`(见上)。 */
    kind?: SessionKind;
    title?: string | null;
    /** 缺省 `null`(一条都没看过)。 */
    lastReadAt?: number | null;
    /** 缺省 `null`(没归档)。 */
    archivedAt?: number | null;
  },
): void {
  db.prepare(
    `INSERT INTO project_sessions
       (id, project_id, created_at, channel, deliverable_artifact_id, kind, title, last_read_at, archived_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    row.id,
    row.projectId,
    row.createdAt,
    row.channel ?? "internal",
    row.deliverableArtifactId ?? null,
    row.kind ?? (row.projectId === null ? "open" : "project"),
    row.title ?? null,
    row.lastReadAt ?? null,
    row.archivedAt ?? null,
  );
}

/** 一行原始会话 → {@link SessionRow}(**闭集校验只写一处**;`repo/conversations.ts` 也走它)。 */
export function toSessionRow(raw: RawConversation): SessionRow {
  if (!isSessionChannel(raw.channel)) {
    throw new Error(
      `project_sessions 表里出现未定义 channel「${raw.channel}」(id=${raw.id})—— ` +
        `闭集是 ${SESSION_CHANNELS.join(" | ")},schema 的 CHECK 本该拦住它`,
    );
  }
  // ⚠️ 迁移之前的历史现场(`.probe/` 的库副本)没有这几列 ⇒ 兜底,与迁移给存量行做的
  // 是同一条判据(024 之前:没挂项目 = 接待会话,挂了 = 项目的主对话)。抛错的那条纪律
  // 在这里**故意不适用** —— 那不是「数据错了」,是「这张表更宽了」。
  const kind = raw.kind === undefined ? (raw.project_id === null ? "open" : "project") : raw.kind;
  if (!isSessionKind(kind)) {
    throw new Error(
      `project_sessions 表里出现未定义 kind「${kind}」(id=${raw.id})—— ` +
        `闭集是 ${SESSION_KINDS.join(" | ")},schema 的 CHECK 本该拦住它`,
    );
  }
  return {
    id: raw.id,
    projectId: raw.project_id,
    createdAt: raw.created_at,
    channel: raw.channel,
    deliverableArtifactId: raw.deliverable_artifact_id,
    kind,
    title: raw.title ?? null,
    lastReadAt: raw.last_read_at ?? null,
    archivedAt: raw.archived_at ?? null,
  };
}

export function getSession(db: Database.Database, id: string): SessionRow | null {
  const raw = db.prepare(`SELECT * FROM project_sessions WHERE id = ?`).get(id) as
    | RawConversation
    | undefined;
  return raw ? toSessionRow(raw) : null;
}

/**
 * 某个项目(或接待会话)的全部会话,新的在前。
 *
 * `projectId === null` 要写成 `IS NULL` —— SQL 里 `project_id = NULL` 恒为
 * unknown,一条也查不出来。这不是风格问题:写成 `= ?` 的话接待会话的历史会
 * **静默变成空列表**,而「空列表」和「这段对话真的没有消息」在接口上长得一样。
 */
export function listSessions(db: Database.Database, projectId: string | null): SessionRow[] {
  const rows = (
    projectId === null
      ? db
          .prepare(`SELECT * FROM project_sessions WHERE project_id IS NULL ORDER BY created_at DESC`)
          .all()
      : db
          .prepare(`SELECT * FROM project_sessions WHERE project_id = ? ORDER BY created_at DESC`)
          .all(projectId)
  ) as RawConversation[];
  return rows.map(toSessionRow);
}

/**
 * **全部项目的会话**(左栏二级目录的读面)。
 *
 * ⚠️ 它**不是** `listSessions(db, null)` —— 那个按 `project_id IS NULL` 取,返回的是
 * **接待会话**(第一个项目之前的那一条)。两者混起来的失败形态很具体:接待会话
 * 会被渲染成「某个项目的线」,而它在左栏里有自己的一行(`接待 · 谈新项目`),
 * 于是在界面上出现两次 —— 而两次点进去是**不同的对话**。
 *
 * 接待会话在左栏里是**独立入口**,所以这里只取 `project_id IS NOT NULL`。
 */
export function listAllSessions(db: Database.Database): SessionRow[] {
  const rows = db
    .prepare(
      `SELECT * FROM project_sessions WHERE project_id IS NOT NULL ORDER BY created_at DESC`,
    )
    .all() as RawConversation[];
  return rows.map(toSessionRow);
}

/** `listBmStreamRows` 的查询参数(见那个函数的说明)。 */
export interface BmStreamQuery {
  /** 只看这个项目的会话;`null` = 全部(含没挂项目的对话) */
  readonly projectId: string | null;
  /**
   * 只看**这一条对话**(migration 043;`GET /api/conversations/:id/messages` 用它)。
   * 省略 = 不按对话筛。给了就以它为准(与 `projectId` 同时给时两者都要满足)。
   */
  readonly sessionId?: string;
  /** 窗口大小(全局,不是每会话);已经规范化成非负整数 */
  readonly limit: number;
  /** 游标:只取严格早于 `(beforeAt, beforeId)` 的行;`beforeAt === null` = 第一页 */
  readonly beforeAt: number | null;
  readonly beforeId: string | null;
  /**
   * 游标的另一个方向(2026-12-05):只取严格晚于 `(afterAt, afterId)` 的行 ——
   * 手上已经有一份、只想取「这之后新落库的」(增量取回)。`before*` 与 `after*`
   * 同时给时 `before*` 优先;两半同样必须成对。
   */
  readonly afterAt: number | null;
  readonly afterId: string | null;
  /**
   * 面向甲方的待办类别 —— **由调用方从 `CLIENT_FACING_TODO_KINDS` 交进来**。
   * 那个闭集的唯一真相在 shared,这里不抄一份(两份定义迟早漂)。
   */
  readonly clientFacingTodoKinds: readonly string[];
}

/** 一行候选:消息本身 + 它那条会话的坐标(标签由视图层给)。 */
export interface BmStreamRow {
  readonly message: SessionMessageRow;
  /** `null` = 没挂项目 */
  readonly projectId: string | null;
  readonly sessionKind: SessionKind;
  readonly sessionTitle: string | null;
  readonly deliverableArtifactId: string | null;
}

/**
 * 「这条消息**可能**上甲方屏」的 SQL 预筛 —— `listBmStreamRows` 与
 * `repo/conversations.ts`(对话列表的「最后一条 / 未读」)**同一个函数**,别名固定是 `m`。
 *
 * 判据与理由(为什么是超集、为什么先筛再取窗口)写在 {@link listBmStreamRows} 上;
 * 这里只是把它交出来,免得两处各写一遍 —— 那是「两份定义迟早漂」的那一种。
 * 返回的 `params` 必须按原序排在调用方自己的参数**前面**。
 */
export function clientSurfaceFilter(clientFacingTodoKinds: readonly string[]): {
  readonly sql: string;
  readonly params: unknown[];
} {
  const kinds = clientFacingTodoKinds;
  const surface = [
    "m.kind IN ('user', 'system')",
    // ⚠️ 说话人为空的行**一律留下**:前端那份判据的第 2 步对它们无条件判甲方通道,
    // 与消息种类无关。`(agent_id NULL, kind assistant)` 这种形状现实中写不出来
    // (说话人为空只有两个作者:甲方与平台通知),但「预筛是前端的超集」这条性质
    // 不该押在一个库里没有 CHECK 保证的约定上 —— `tests/web/bm-stream-surface.test.ts`
    // 的全组合矩阵就是在这里抓到过 60 行。留下的代价是零(这种行不存在)。
    "m.agent_id IS NULL",
    "m.origin_source IS NULL",
    "m.origin_source = 'broadcast'",
    "m.trigger_kind = 'user'",
    ...(kinds.length > 0
      ? [`(m.trigger_kind = 'todo' AND m.todo_kind IN (${kinds.map(() => "?").join(", ")}))`]
      : []),
  ];
  return { sql: `(${surface.join(" OR ")})`, params: [...kinds] };
}

/** 业务经理那条流的一页:**升序**的 `limit` 行以内,加「游标那个方向还有没有更多」。 */
export interface BmStreamPage {
  readonly rows: BmStreamRow[];
  readonly more: boolean;
}

/**
 * 业务经理那条流的一页(2026-12-05)—— **只取可能上甲方通道的行**,
 * 全局按 `(created_at, id)` 取一个窗口,可带游标(往回翻 / 往前增量取)。
 * 交出的**永远是升序的一页** + 「那个方向还有没有更多」。
 *
 * ── 窗口落在哪 ──────────────────────────────────────────────────
 *
 * 不带游标 = 最新的 `limit` 条;带游标 = **贴着游标**的那一端的 `limit` 条
 * (往回翻取紧挨着的更早的,往前取紧挨着的更晚的)—— 而不是离游标最远的那一头。
 * 「切哪一段」与「还有没有更多」只在这里判一次(`limit + 1` 探底),视图层只做映射。
 *
 * ── 为什么先筛再取窗口(顺序不能反)───────────────────────────────
 *
 * 主对话会话里**多数行是内部推演**(实测一个用户库:48 条里 14 条上得了甲方
 * 通道,其余是 `execute_work` / `review_work` / … 叫醒的回合)。若先取「最新 N 条」
 * 再由前端滤通道,取回来的几乎全是内部行 ⇒ 滤完所剩无几,而更早那些**本来上得了屏**
 * 的消息被挤在窗口外 —— 跨项目合并时这件事按项目数放大。
 *
 * ── 筛掉的是什么(而且**只**筛这一类)─────────────────────────────
 *
 * 只排除「有说话人、种类不是甲方 / 平台通知、`origin_source = 'turn'`、且待办类别
 * 不在面向甲方那个闭合集里」的行:前端 `channelOf` 对这一类**无论说话人是谁都判内部**。
 * 留下的是**超集** ——
 * 工作记录(行首 `[未播报]`)、非面向甲方角色的待办回合……仍由前端 `channelOf` 判。
 * ⇒ 判据仍然只有一处(前端),这里只是让窗口切在有意义的行上。
 * `tests/web/bm-stream-surface.test.ts` 跨边界钉住这一条:被这里排除的行,
 * 前端那份判据必须也判内部。
 *
 * ⚠️ **没有索引可用**:过滤条件不可下推,每次调用扫一遍 `session_messages` 再排序
 * 取前 N。今天这张表是几千行的量级(毫秒级);到十万行量级再补 `(created_at, id)` 索引。
 */
export function listBmStreamRows(db: Database.Database, q: BmStreamQuery): BmStreamPage {
  if (q.limit === 0) return { rows: [], more: false };
  const surface = clientSurfaceFilter(q.clientFacingTodoKinds);
  const where = [surface.sql];
  const params: unknown[] = [...surface.params];
  if (q.projectId !== null) {
    where.push("s.project_id = ?");
    params.push(q.projectId);
  }
  if (q.sessionId !== undefined) {
    where.push("s.id = ?");
    params.push(q.sessionId);
  }
  // 游标两半必须成对:只给一半不是一个有效的坐标 ⇒ 当作第一页(不猜另一半)。
  // ⚠️ 这条只在这里判(视图层原样交过来)。两个方向同时给时往回翻优先。
  const backward = q.beforeAt !== null && q.beforeId !== null;
  const forward = !backward && q.afterAt !== null && q.afterId !== null;
  if (backward) {
    where.push("(m.created_at < ? OR (m.created_at = ? AND m.id < ?))");
    params.push(q.beforeAt, q.beforeAt, q.beforeId);
  }
  if (forward) {
    where.push("(m.created_at > ? OR (m.created_at = ? AND m.id > ?))");
    params.push(q.afterAt, q.afterAt, q.afterId);
  }
  // 两个方向都是「贴着游标的那一端先取」:窗口落在游标旁边,而不是离它最远的那一头。
  const order = forward ? "ASC" : "DESC";
  const fetched = db
    .prepare(
      `SELECT m.*, s.project_id AS s_project_id, s.kind AS s_kind, s.title AS s_title,
              s.deliverable_artifact_id AS s_deliverable
       FROM session_messages m
       JOIN project_sessions s ON s.id = m.session_id
       WHERE ${where.join(" AND ")}
       ORDER BY m.created_at ${order}, m.id ${order}
       LIMIT ?`,
    )
    .all(...params, q.limit + 1) as Array<
      RawMessage & {
        s_project_id: string | null;
        s_kind: string;
        s_title: string | null;
        s_deliverable: string | null;
      }
    >;
  const more = fetched.length > q.limit;
  // 对外统一成升序的一页:往前取时 SQL 本来就是升序;往回翻 / 第一页取的是倒序,翻回来。
  const page = forward ? fetched.slice(0, q.limit) : fetched.slice(0, q.limit).reverse();
  return {
    more,
    rows: page.map((r) => {
    const kind = r.s_kind;
    if (!isSessionKind(kind)) {
      throw new Error(
        `project_sessions 表里出现未定义 kind「${kind}」(id=${r.session_id})—— ` +
          `闭集是 ${SESSION_KINDS.join(" | ")},schema 的 CHECK 本该拦住它`,
      );
    }
      return {
        message: toSessionMessageRow(r),
        projectId: r.s_project_id,
        sessionKind: kind,
        sessionTitle: r.s_title,
        deliverableArtifactId: r.s_deliverable,
      };
    }),
  };
}

/**
 * **某个通道**的那条会话(设计 1 §2.11.6)。
 *
 * ⚠️ **这是 C4 拆地雷的落点:按 `(project_id, channel)` 取,不再挑「项目里最新
 * 那条会话」。** 旧写法(`listSessions(...)[0]`)的失败形态是静默的 —— 交付会话
 * 一建出来,六处调用点会把**所有角色**的消息都写进它(消息都在,只是分错了会话)。
 *
 * 多条同通道会话时取**最新**的那条,`id` 作次序的第二个键 —— 让选择是**全序**的,
 * 同一个 `created_at` 也不会漂。这条次序对 `internal` 无意义(每个项目至多一条,
 * 它只由 {@link ensureSession} 惰性建出),对 `client` 才是语义:每次交付开一条
 * 新对话,甲方接下来的话该落在**最新的那场**上。
 */
export function findSessionByChannel(
  db: Database.Database,
  projectId: string,
  channel: SessionChannel,
): SessionRow | null {
  const raw = db
    .prepare(
      `SELECT * FROM project_sessions
       WHERE project_id = ? AND channel = ?
       ORDER BY created_at DESC, id DESC LIMIT 1`,
    )
    .get(projectId, channel) as RawConversation | undefined;
  return raw ? toSessionRow(raw) : null;
}

/**
 * **交付会话的 id** —— 由交付物 id 派生(`s_deliv_<artifact>`),不是随机生成。
 *
 * 三个理由,都不是口味:
 *   1. 它就是「一条交付物**至多**一条交付会话」这条不变量的**可读形态** ——
 *      `SELECT id FROM project_sessions` 里一眼看得出哪条对话属于哪条交付物;
 *   2. 它让**并发**的第二次写入撞主键(响亮失败),而不是安静地开出第二条对话
 *      —— 幂等的第一道仍然是 {@link openDeliverableSession} 的 SELECT,但坏掉的
 *      检查不该变成「静默多一条」;
 *   3. 它不需要把 `newId` 塞进 `runtime/dispatcher.ts` 的 `DrainDeps`(那个接口
 *      被 26 处测试的依赖字面量实现着,加一个只为建会话服务的必填字段,是把
 *      「谁生成 id」这个与排空无关的事塞进排空的契约里)。
 */
export function deliverableSessionId(deliverableArtifactId: string): string {
  return `s_deliv_${deliverableArtifactId}`;
}

/**
 * 平台在 `handover` 回合**成功结束后**开一条交付对话(设计 1 §2.11.6)。
 *
 * **幂等 / at-least-once**:同一个交付物**只建一条**会话 —— 判据是
 * `deliverable_artifact_id` 那列(读**库**,不是读本次调用的入参)。第二次调用
 * 返回 `{ created: false }`,调用方据此决定要不要广播。
 *
 * ⚠️ 它**只建会话行**,不写任何消息:这场交付的正文由业务经理在随后的回合里
 * 用 `tell_client` 说 —— 平台替它说话就又成了「平台写一份自己的叙事」。
 *
 * ⚠️ 它**不校验**交付物存在:那条外键(`REFERENCES artifacts(id)`,NO ACTION)
 * 会替我们拒掉悬空引用,而且是**响亮**的。在这里再查一遍只会多一处会漂的真相。
 */
/** 这条交付物的标题;读不到就 `null`(**不编一个**)。 */
function deliverableTitleOf(db: Database.Database, artifactId: string): string | null {
  const row = db.prepare(`SELECT title FROM artifacts WHERE id = ?`).get(artifactId) as
    | { title: string }
    | undefined;
  return row === undefined ? null : row.title;
}

export function openDeliverableSession(
  db: Database.Database,
  input: {
    projectId: string;
    deliverableArtifactId: string;
    channel: "client";
    createdAt: number;
  },
): { created: boolean; sessionId: string } {
  const existing = db
    .prepare(
      `SELECT id FROM project_sessions WHERE deliverable_artifact_id = ? LIMIT 1`,
    )
    .get(input.deliverableArtifactId) as { id: string } | undefined;
  if (existing !== undefined) return { created: false, sessionId: existing.id };

  const sessionId = deliverableSessionId(input.deliverableArtifactId);
  insertSession(db, {
    id: sessionId,
    projectId: input.projectId,
    createdAt: input.createdAt,
    channel: input.channel,
    deliverableArtifactId: input.deliverableArtifactId,
    // ⚠️ **`kind='delivery'`**(migration 043;024–042 是 `thread`,再之前是缺省的 `main`)。
    //
    // 一场交付 = 一条**独立的对话**(C4 原本就是为这个设计的),它不是「项目的
    // 那条项目对话」。而真机实测证明了差别:一个跑完的项目底下有 8 条会话
    // (7 场交付 + 1 条内部),全叫 `main` 时页签上是 **8 个一模一样的「主对话」**。
    // 043 把存量交付线(不论原来的 kind)统一归到 `delivery`。
    //
    // ⚠️ **存量行的 title 不重写**:读面靠 `deliverable_artifact_id → 工件标题`
    // 兜底命名(见 `http.ts` 的 sessions 端点)。改存量 title 等于「为了好看去改事实」。
    kind: "delivery",
    // 交付物的标题是**真数据**(工件自己的 title),不是编的名字。
    title: deliverableTitleOf(db, input.deliverableArtifactId),
  });
  return { created: true, sessionId };
}

/**
 * 往 `session_messages` 插一行。
 *
 * ── ⚠️ `originSource` / `triggerKind` 是**必填实参**(不是可选)──────────
 *
 * 它们就是「这一轮为什么存在」的落库形状(W3-① 的闭合点)。**可选 = 漏填也
 * 编译得过**,而漏填的表现是这条消息刷新之后**悄悄走回退判据** —— 业务经理被
 * 待办叫醒的那一轮正文重新出现在对话页上,而界面上完全看不出来:那正是这次
 * 要修的 bug。必填之后,每个调用点都必须显式说清自己写的是什么封套(TS 会把
 * 它们全部点出来),`null` 也要白纸黑字写出来。
 *
 * 三条不变式在**这唯一一个写口**上判(库里的 CHECK 只能逐列判,表达不了
 * 「哪两列的组合是合法的」):
 *
 *   · `triggerKind` 有值 ⟺ `originSource === "turn"` —— 回合**必然**有触发维度
 *     (契约上 `TurnMessageStart.trigger` 必填),而播报 / 系统通知没有说话人之外
 *     的维度;
 *   · `originSource === "broadcast"` 时 `triggerKind` 必须是 `null` —— 这是契约里
 *     `_BroadcastMustNotCarryTrigger` 的落库侧同一条纪律(播报无条件显示,
 *     不许被任何回合级判据连坐);
 *   · `todoKind` 有值 ⟹ `triggerKind === "todo"`(migration 022)—— 甲方亲口发起的
 *     那一轮与播报**都没有**「哪一类待办」,给了就是编造。
 *     ⚠️ **反过来不设守卫**:`triggerKind === 'todo'` 而 `todoKind` 为 `null` 是
 *     合法形状(022 之前的存量行全是),下面那条注释写了为什么。
 *
 * 违反时**抛**,不静默降级:一条错封套写进库之后,现场只剩下一个读不出来的
 * `unknown`(见 7-N)。
 */
export function appendSessionMessage(
  db: Database.Database,
  row: {
    id: string;
    sessionId: string;
    agentId: string | null;
    kind: SessionMessageKind;
    content: string;
    createdAt: number;
    /** 见 {@link SessionMessageRow.originSource};`null` = 不属于任何封套 */
    originSource: SessionMessageSource | null;
    /** 见 {@link SessionMessageRow.triggerKind};`null` = 没有说话人之外的维度 */
    triggerKind: SessionMessageTriggerKind | null;
    /** 见 {@link SessionMessageRow.todoKind};`null` = 不是待办叫醒的 / 022 之前的行 */
    todoKind?: TriggerTodoKind | null;
  },
): void {
  const isTurn = row.originSource === "turn";
  if (isTurn !== (row.triggerKind !== null)) {
    throw new Error(
      `appendSessionMessage: 封套形状不合法(origin_source=${String(row.originSource)}, ` +
        `trigger_kind=${String(row.triggerKind)})—— ` +
        `trigger_kind 有值 ⟺ origin_source === "turn";` +
        `播报 / 系统通知必须写成 trigger_kind=null(id=${row.id})`,
    );
  }
  const todoKind = row.todoKind ?? null;
  // ⚠️ **单向不变式**,刻意不是双向。
  //
  //   有 `todoKind` ⟹ `triggerKind === "todo"`(「甲方亲口发起的、播报的、
  //   系统通知的,都没有『哪一类待办』」—— 给了就是编造)
  //
  // 反过来**不成立**:`triggerKind === "todo"` 而 `todoKind === NULL` 是**合法形状**
  // —— 022 之前的存量行**全是**这样(`session_messages.todo_kind` 可空,而回填是
  // 编造,见 `migrations/022_todo_kind.sql`),而夹具与任何「只关心它是不是待办
  // 回合」的调用点也**不必**知道是哪一类。
  //
  // 我第一版写成了双向(`(todoKind !== null) !== (triggerKind === 'todo')`),
  // 结果它把上面那些**合法的**行全部拒绝掉 —— 一个守卫比它守的不变式更严,
  // 就会在正确的输入上炸,而那种错误看起来像「代码坏了」而不是「守卫写错了」。
  if (todoKind !== null && row.triggerKind !== "todo") {
    throw new Error(
      `appendSessionMessage: 封套形状不合法(trigger_kind=${String(row.triggerKind)}, ` +
        `todo_kind=${String(todoKind)})—— ` +
        `todo_kind 有值 ⟹ trigger_kind === "todo";` +
        `甲方亲口发起的那一轮与播报都没有「哪一类待办」(id=${row.id})`,
    );
  }
  db.prepare(
    `INSERT INTO session_messages
       (id, session_id, agent_id, kind, content, created_at, origin_source, trigger_kind, todo_kind)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    row.id, row.sessionId, row.agentId, row.kind, row.content, row.createdAt,
    row.originSource, row.triggerKind, todoKind,
  );
}

/** 单次读回的**每会话**条数上限。见 {@link normalizeMessageLimit}。 */
export const MESSAGE_LIMIT_MAX = 2000;

/**
 * 把调用方给的 `limit` 规范化成 `[1, MESSAGE_LIMIT_MAX]` 的整数。
 *
 * **`0` 是唯一的例外**:它表示「一条都不要」,而不是「至少 1 条」——
 * `limit ≤ 0` 与 `NaN` / `Infinity` 一律归零(读面无界是失败,不是宽容)。
 * 调用方拿到 `0` 就该直接返回空,别把它喂给 SQL(`LIMIT NULL` 在 SQLite 里
 * 是**不设上限**,那正是这里要堵的路)。
 *
 * 规范化只写一处:`listSessionMessages` 与 `views.ts` 的 `listProjectMessages`
 * 都从这里取——两处各写一份 `Math.min(Math.max(...))` 迟早会漂。
 */
export function normalizeMessageLimit(limit: number): number {
  if (!Number.isFinite(limit)) return 0;
  return Math.min(Math.max(Math.floor(limit), 0), MESSAGE_LIMIT_MAX);
}

/**
 * 某个会话的**最新** `limit` 条消息,按时间**升序**返回(`[0]` 是最旧的那条)。
 *
 * ── ⚠️ 这个 `LIMIT` 切的是**尾巴**,不是头(bug①)────────────────────
 *
 * 它曾经是 `ORDER BY created_at LIMIT ?` —— 没有 `DESC` 的 `LIMIT` 切的是
 * **最早** n 条,于是「第 201 条起永远取不到」:对话页刷新之后历史冻在旧窗口,
 * 而库里新消息一条不少。修法就是让 `LIMIT` 作用在**降序**结果上,再 `reverse()`
 * 交回升序 —— 返回顺序是本函数原有的契约,调用方(归并 / 逐条比对测试)依赖它。
 *
 * ── `(created_at, id)` 是**全序**,不是「真实写下次序」的断言 ──────────
 *
 * **同一毫秒内的消息本来就不可排序**(本项目已踩过)。`id` 在这里只做第二键,
 * 把「同毫秒」变成一个有稳定答案的位置:要的是「两次读一模一样、换 `limit`
 * 不换行」,不声称这就是它们真正被插入的顺序。第二键与
 * {@link findSessionByChannel} 用同一把尺(`id`),所以同一毫秒的次序在整个
 * 仓储层是一致的。
 *
 * `limit ≤ 0` / 非有限 ⇒ 空数组(见 {@link normalizeMessageLimit});上限 2000。
 */
export function listSessionMessages(
  db: Database.Database,
  sessionId: string,
  limit = 200,
): SessionMessageRow[] {
  const n = normalizeMessageLimit(limit);
  if (n === 0) return [];
  const rows = db
    .prepare(
      `SELECT * FROM session_messages WHERE session_id = ?
       ORDER BY created_at DESC, id DESC LIMIT ?`,
    )
    .all(sessionId, n) as RawMessage[];
  // 降序取尾巴、升序交回去 —— 两件事分开写,免得下次有人把 DESC 当成返回顺序
  return rows.reverse().map(toSessionMessageRow);
}

/**
 * 按 id 取一条消息(`null` = 没有)。
 *
 * 读者是 `renderTask` 的 `answer_client_message`:排队账只存 `message_id`,
 * 任务正文要按 id 取**甲方原话**(与 `renderRejectedPacket` 搬 note 同一条例外)。
 */
export function getSessionMessage(
  db: Database.Database,
  id: string,
): SessionMessageRow | null {
  const r = db
    .prepare(`SELECT * FROM session_messages WHERE id = ?`)
    .get(id) as RawMessage | undefined;
  return r === undefined ? null : toSessionMessageRow(r);
}

/**
 * 一行原始消息 → {@link SessionMessageRow}(**闭集校验只写一处**)。
 *
 * ⚠️ `kind` 与封套那两列**逐列验闭集**(与写口同一条纪律:表里的未定义值是
 * 数据错误,不是「跳过它」)。`null` 是合法值 —— 它表示「不属于任何封套」
 * (平台通知 / 019 之前的存量行),由 `views.ts` 合成 `{ source: "unknown" }`。
 * **两列的组合**不在这里判:那是写口(`appendSessionMessage`)的责任,读侧只管
 * 如实交出。
 */
export function toSessionMessageRow(r: RawMessage): SessionMessageRow {
  if (!isSessionMessageKind(r.kind)) {
    throw new Error(`session_messages 表里出现未定义 kind「${r.kind}」(id=${r.id})`);
  }
  if (r.origin_source !== null && !isSessionMessageSource(r.origin_source)) {
    throw new Error(
      `session_messages 表里出现未定义 origin_source「${r.origin_source}」(id=${r.id})`,
    );
  }
  if (r.trigger_kind !== null && !isSessionMessageTriggerKind(r.trigger_kind)) {
    throw new Error(
      `session_messages 表里出现未定义 trigger_kind「${r.trigger_kind}」(id=${r.id})`,
    );
  }
  if (r.todo_kind !== null && !isSessionMessageTodoKind(r.todo_kind)) {
    throw new Error(
      `session_messages 表里出现非法的 todo_kind「${r.todo_kind}」(id=${r.id})`,
    );
  }
  return {
    id: r.id,
    sessionId: r.session_id,
    agentId: r.agent_id,
    kind: r.kind,
    content: r.content,
    createdAt: r.created_at,
    originSource: r.origin_source,
    triggerKind: r.trigger_kind,
    todoKind: r.todo_kind,
  };
}

/**
 * **一个 agent 在一个项目的哪些对话线上说过话**,每条线一个计数。
 *
 * ── 为什么计数必须来自 SQL `GROUP BY` ────────────────────────────
 *
 * 与 `memberConversations` 同一条纪律:条数是**真值**,而「返回了多少条」是
 * 分页。两者混在一起的那一版,会在消息一多时**静默少数** —— 而少数的那一版和
 * 正确的那一版在屏幕上长得一模一样。
 *
 * ⚠️ **只数他自己**(`agent_id = ?`):平台通知与甲方的话都是 `agent_id IS NULL`,
 * 不该被算成「他说了几句」。
 */
export interface AgentSessionLineCount {
  sessionId: string;
  messageCount: number;
  /** 他在这条线上的最后一条消息的时刻 */
  lastMessageAt: number;
}

export function countAgentSessionLines(
  db: Database.Database,
  projectId: string,
  agentId: string,
): AgentSessionLineCount[] {
  const rows = db
    .prepare(
      `SELECT m.session_id AS sessionId,
              COUNT(*) AS n,
              MAX(m.created_at) AS lastAt
         FROM session_messages m
         JOIN project_sessions s ON s.id = m.session_id
        WHERE s.project_id = ? AND m.agent_id = ?
        GROUP BY m.session_id`,
    )
    .all(projectId, agentId) as Array<{
      sessionId: string;
      n: number;
      lastAt: number;
    }>;
  return rows.map((r) => ({
    sessionId: r.sessionId,
    messageCount: r.n,
    lastMessageAt: r.lastAt,
  }));
}

/**
 * **某个 agent 在一条对话线上的消息** —— 他自己的话 **+ 甲方在同一线上的话**。
 *
 * ── 为什么带上甲方的话 ────────────────────────────────────────────
 *
 * 他说的每一句都是**回**某一句话的。没有甲方那一句,屏幕上就是一串没有对象的
 * 回答;而「他为什么说这句」在库里**只有那一条**记录(别的角色的话不在这里,
 * 平台通知也不在这里)。
 *
 * ⚠️ **甲方的话与平台通知必须靠 `kind` 分开** —— 两者在库里都是
 * `agent_id IS NULL`(见 `memberConversations` 的同名判据):只按 `agent_id`
 * 过滤会把 `kind='system'` 的平台通知也端上来,那是**平台**的记录,不是对话。
 *
 * ⚠️ **顺序与窗口**:最新 `limit` 条,再倒回**正序**(旧 → 新)交回去 ——
 * 与 {@link listSessionMessages} 同一把尺(`created_at DESC, id DESC` 取尾巴、
 * 升序交回),所以同一毫秒的次序在整个仓储层是一致的。
 */
export function listAgentSessionMessages(
  db: Database.Database,
  sessionId: string,
  agentId: string,
  limit = 200,
): SessionMessageRow[] {
  const n = normalizeMessageLimit(limit);
  if (n === 0) return [];
  const rows = db
    .prepare(
      `SELECT * FROM session_messages
        WHERE session_id = ?
          AND (agent_id = ? OR (agent_id IS NULL AND kind = 'user'))
        ORDER BY created_at DESC, id DESC
        LIMIT ?`,
    )
    .all(sessionId, agentId, n) as RawMessage[];
  return rows.reverse().map(toSessionMessageRow);
}

// ── 供应商通知:审计聚合(不是结构化遥测)────────────────────────
//
// provider 故障「看得见」的那一半(批次 30 / 31)落的是 `session_messages`:
// `kind='system'`、`agent_id` 为 NULL、**首行前缀 `⚠️ 供应商`**(生产者是
// `host/serve.ts` 的 `announceProviderFailover` / `announceProviderBrakePaused`,
// 全库只有它们两处写这个前缀)。
//
// ⚠️ **平台没有结构化的降级表** —— 「降级无结构化记录」在「已知不实之处」
// (About 页 `KNOWN_GAPS`)里如实记着,本函数**不改变**那条事实:它只是把
// 已有审计痕迹按前缀聚合成一个读面(与前端 `platformNotices.ts` 认前缀是
// 同一条判据)。前缀改了,这里与前端一起失效 —— 那是刻意的:事实来源是
// 消息正文本身,不是第二份结构。
//
// ⚠️ 次序与 {@link listSessionMessages} 同一把尺:`created_at DESC, id DESC`
// (同一毫秒不可排序,`id` 只做第二键把「同毫秒」变成有稳定答案的位置)。
export const PROVIDER_NOTICE_LIMIT = 20;

export interface ProviderNoticeRow {
  sessionId: string;
  /**
   * `null` = 理论上可能(接待会话没有项目)。现役的两个生产者只写项目内部
   * 会话(`ensureSession(db, projectId, …)`),所以实际不会是它 —— 但**读面
   * 不编造**:类型如实留 `null`,由上层决定怎么显示,不在此处悄悄丢行。
   */
  projectId: string | null;
  content: string;
  createdAt: number;
}

/**
 * 最近的 provider 通知(`⚠️ 供应商` 前缀的 `system` 消息),新的在前。
 *
 * 跨项目、跨会话聚合 —— 这是有意的:诊断读面问的是「provider 什么时候出过
 * 问题」,那个问题不归属任何一个项目。上限缺省 {@link PROVIDER_NOTICE_LIMIT}
 * (设置页那个折叠段的口径,「近 20 条」),调用方给更小的值就取更少。
 */
export function listProviderNotices(
  db: Database.Database,
  limit = PROVIDER_NOTICE_LIMIT,
): ProviderNoticeRow[] {
  const n = limit > 0 ? Math.floor(limit) : 0;
  if (n === 0) return [];
  return db
    .prepare(
      `SELECT m.session_id AS sessionId, s.project_id AS projectId,
              m.content AS content, m.created_at AS createdAt
         FROM session_messages m
         JOIN project_sessions s ON s.id = m.session_id
        WHERE m.kind = 'system' AND m.content LIKE '⚠️ 供应商:%'
        ORDER BY m.created_at DESC, m.id DESC
        LIMIT ?`,
    )
    .all(n) as ProviderNoticeRow[];
}
