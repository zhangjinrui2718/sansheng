/**
 * 回合按对话跑(领域模型重构批 3 · 2026-12-05)· 判据
 *
 * 用户原话:「1. 业务经理需要有对话历史 2. 项目是有列表的,项目详情展开才会看到各个工件
 * 交付物啥的 2.现在产品的领域模型需要完全重构一下,你自己先思考清楚」。
 *
 * 批 2(043)让「对话」在库里成了一等实体;批 3 让**运行时**也按它说话:
 *
 *   · **发到哪条对话**只有一处判据(`transport/hub.ts` 的 `resolveSend`):
 *     `send { conversationId }`(`null` = 新开一条)。批 3 到批 4 之间并存过一个按项目的
 *     过渡形状(`{ projectId, sessionId? }`),**批 4(2026-12-06)已删** —— 还按它发的
 *     (没刷新的旧页面)收到 `bad_command`,枢纽不猜它想发给谁;
 *   · **「忙」与会话池的键 = 对话挂的项目,没挂项目就是这条对话自己**
 *     (`runtime/turnScope.ts`)—— 两条没挂项目的对话各跑各的,互不算忙;
 *   · **立项不改写历史**:没挂项目的对话里立了项 ⇒ 这条对话**变成**那个项目的项目对话
 *     (只改它这一行的两列,消息一条不搬;批 3 之前是把消息搬走再删掉原对话);
 *   · 没挂项目的对话里业务经理忙时**不再拒收**:先落库,能补话就补进这一轮,补不了排队;
 *     那一轮结束后这条对话**自己续跑**(有轮数上界、有尝试预算、刹车期内不跑、
 *     甲方按过停止就不自动续跑),10 秒兜底定时器多扫一条 SQL。
 *
 * ── 四组判据 ────────────────────────────────────────────────────
 *
 *  ① 上下文的键(纯函数)—— 它是「忙 / 中断 / 丢弃会话 / 运行态读面」四件事共用的那一把键;
 *  ② 枢纽这一层:发到哪条对话、忙不忙、停止停哪里(**不起宿主**:这些判据全在 `hub.ts`);
 *  ③ 端到端:真宿主 + 真 WS + 注入的假 SDK 会话 —— 立项转换、排队 / 补话 / 续跑 /
 *     预算 / 停止 / 刹车、两条对话互不连坐、按对话的运行态读面;
 *  ④ 存储:迁移 044、挂上项目时排队账跟着走、删掉的东西不许回来。
 *
 * ⚠️ **行为回归的脊柱**(`steer` / `busy-queue` / `busy-latch-granularity` /
 * `interrupt` / `dispatch-trigger` …)按新键另迁了一份,那几份文件一条判据没丢;
 * 这里只放批 3 **新立**的判据,不重复它们。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { serve } from "@hono/node-server";
import type { Server } from "node:http";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket, type WebSocketServer } from "ws";
import type { AgentSession, AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type Database from "better-sqlite3";
import { createPlatformHost, type PlatformHost } from "../../src/platform/host/serve.js";
import { attachHub, PlatformHub, type InterruptTarget } from "../../src/platform/transport/hub.js";
import { listProviders } from "../../src/platform/runtime/agentRuntime/pi/providers.js";
import type { CreateSessionFn } from "../../src/platform/runtime/agentRuntime/pi/session.js";
import { ensureOrg, ensureProjectOrg } from "../../src/platform/runtime/org.js";
import { DEFAULT_MAX_ATTEMPTS } from "../../src/platform/runtime/dispatcher.js";
import { insertProject } from "../../src/platform/storage/repo/projects.js";
import { openPlatformMemoryDb } from "../../src/platform/storage/index.js";
import { runMigrations } from "../../src/platform/infra/migrations.js";
import { allMigrations, MIGRATIONS_DIR } from "./_migrations.js";
import {
  appendSessionMessage, getSession, insertSession, listSessions, type SessionRow,
} from "../../src/platform/storage/repo/sessions.js";
import {
  attachConversationToProject, createConversation, projectConversationOf, setConversationArchived,
} from "../../src/platform/storage/repo/conversations.js";
import {
  bumpQueuedAttempts, exhaustQueuedClientMessages, insertQueuedClientMessage,
  openConversationsWithQueued, pendingQueuedClientMessages, pendingQueuedClientMessagesOfConversation,
} from "../../src/platform/storage/repo/queuedClientMessages.js";
import { scopeKey, scopeOf, turnInScope } from "../../src/platform/runtime/turnScope.js";
import { toConversationLiveView, type LiveRuntimeSnapshot } from "../../src/platform/transport/views.js";

const T0 = 1_760_000_000_000;
/** 组织里业务经理的 id(`ORG`)—— 忙闩的键是 `(上下文, 角色)`。 */
const BM = "bm";
const AUTH_TEXT = '{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}';
const RATE_LIMIT_TEXT = "429 Too Many Requests — rate limit exceeded";
/** 项目上下文里那一行(`runtime/projectContext.ts`)—— 假会话靠它认「这一轮带没带项目」。 */
const PROJECT_ID_RE = /项目 ID:`([^`]+)`/;

// ══════════════════════════════════════════════════════════════════
// ① 上下文的键(纯函数)
// ══════════════════════════════════════════════════════════════════

describe("① 上下文的键(`runtime/turnScope.ts`):挂了项目 = 项目,没挂 = 这条对话自己", () => {
  it("挂了项目 ⇒ 就是项目 id;没挂 ⇒ `{ conversationId }`(编码只在平台内部用)", () => {
    expect(scopeOf("pA", "s1")).toBe("pA");
    expect(scopeOf(null, "s1")).toEqual({ conversationId: "s1" });
    expect(scopeKey("pA")).toBe("pA");
    expect(scopeKey({ conversationId: "s1" })).toBe("s1");
  });

  it("两条没挂项目的对话是**两个键** —— 互不算忙、停止不连坐的前提", () => {
    expect(scopeKey(scopeOf(null, "s1"))).not.toBe(scopeKey(scopeOf(null, "s2")));
    // 挂同一个项目的两条对话共用一把键(项目里所有对话共用按角色的闩,2026-10 的粒度不变)
    expect(scopeKey(scopeOf("pA", "s1"))).toBe(scopeKey(scopeOf("pA", "s2")));
  });

  it("⚠️ 老调用点的 `null` 响亮失败,报的是听得懂的一句话(不是 `Cannot read properties of null`)", () => {
    // 批 3 之前「没挂项目」是用 `null` 表示的;老调用点漏改时会走到这里。
    let message = "";
    try {
      scopeKey(null as unknown as string);
    } catch (e) {
      message = e instanceof Error ? e.message : String(e);
    }
    expect(message).toContain("scopeKey");
    expect(message).toContain("不再用 null");
    expect(message).not.toContain("Cannot read properties");
  });

  it("`turnInScope`:项目那一支只认同项目的回合(是哪条对话不论);对话那一支只认同一条没挂项目的对话", () => {
    const inProject = { projectId: "pA", conversationId: null };
    const looseA = { projectId: null, conversationId: "sA" };
    const looseB = { projectId: null, conversationId: "sB" };
    expect(turnInScope(inProject, "pA")).toBe(true);
    expect(turnInScope(inProject, "pB")).toBe(false);
    // 挂了项目的回合不属于任何一条「没挂项目的对话」的上下文
    expect(turnInScope(inProject, { conversationId: "pA" })).toBe(false);
    expect(turnInScope(looseA, { conversationId: "sA" })).toBe(true);
    expect(turnInScope(looseA, { conversationId: "sB" })).toBe(false);
    // 反过来:没挂项目的回合不属于任何项目
    expect(turnInScope(looseB, "pA")).toBe(false);
    expect(turnInScope(looseB, "sB")).toBe(false);
  });
});

// ══════════════════════════════════════════════════════════════════
// ② 枢纽:发到哪条对话、忙不忙、停止停哪里(不起宿主)
// ══════════════════════════════════════════════════════════════════

/** 假的 WS 连接:只记下发了什么,不真起服务。 */
class FakeSocket {
  readonly sent: Array<Record<string, unknown>> = [];
  private readonly handlers = new Map<string, Array<(raw: unknown) => void>>();
  on(event: string, fn: (raw: unknown) => void): void {
    const list = this.handlers.get(event) ?? [];
    list.push(fn);
    this.handlers.set(event, list);
  }
  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  receive(cmd: unknown): void {
    for (const fn of this.handlers.get("message") ?? []) fn(JSON.stringify(cmd));
  }
  asWebSocket(): WebSocket {
    return this as unknown as WebSocket;
  }
  of(type: string): Array<Record<string, unknown>> {
    return this.sent.filter((e) => e.type === type);
  }
}

interface HubFixture {
  readonly db: Database.Database;
  readonly hub: PlatformHub;
  readonly sock: FakeSocket;
  /** `onUserMessage` / `onUserMessageQueued` 收到的 `(对话行, 正文)`。 */
  readonly delivered: Array<{ kind: "user" | "queued"; conversation: SessionRow; content: string }>;
  readonly interrupts: Array<{ target: InterruptTarget; channel: string | undefined }>;
  send(cmd: unknown): Promise<void>;
}

let seq = 0;
const nextId = (p: string): string => `${p}_new${++seq}`;

/** 让枢纽那一轮异步处理跑完(`handleRaw` 是 fire-and-forget)。 */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await new Promise<void>((r) => setTimeout(r, 2));
};

function makeHub(withQueue: boolean): HubFixture {
  const db = openPlatformMemoryDb();
  runMigrations(db);
  insertProject(db, { id: "pA", name: "A", client: "甲方", goal: "g", acceptanceCriteria: [], status: "active", createdAt: T0 });
  insertProject(db, { id: "pB", name: "B", client: "甲方", goal: "g", acceptanceCriteria: [], status: "active", createdAt: T0 });
  ensureOrg(db, T0);
  insertSession(db, { id: "s_open_a", projectId: null, createdAt: T0 });
  insertSession(db, { id: "s_open_b", projectId: null, createdAt: T0 + 1 });
  insertSession(db, { id: "s_open_old", projectId: null, createdAt: T0 + 2, archivedAt: T0 + 9 });
  insertSession(db, { id: "s_pa_main", projectId: "pA", createdAt: T0 });
  insertSession(db, {
    id: "s_pa_line", projectId: "pA", createdAt: T0 + 1, channel: "internal", kind: "open", title: "另开的一条",
  });

  const delivered: HubFixture["delivered"] = [];
  const interrupts: HubFixture["interrupts"] = [];
  const sock = new FakeSocket();
  const hub = new PlatformHub(
    { db, now: () => T0 + 100, newId: nextId },
    {
      onUserMessage: async (conversation, content) => {
        delivered.push({ kind: "user", conversation, content });
      },
      // 未接这条的宿主(旧测试桩)维持旧行为:`code:"busy"` 拒收。
      ...(withQueue
        ? {
            onUserMessageQueued: async (conversation: SessionRow, content: string) => {
              delivered.push({ kind: "queued", conversation, content });
            },
          }
        : {}),
      onAnswerQuestion: async () => undefined,
      onInterrupt: (target, channel) => {
        interrupts.push({ target, channel });
      },
    },
  );
  hub.addClient(sock.asWebSocket());
  return {
    db, hub, sock, delivered, interrupts,
    send: async (cmd) => {
      sock.receive(cmd);
      await settle();
    },
  };
}

describe("② `send` 按对话 —— 发到哪条对话只有枢纽这一处判据", () => {
  let f: HubFixture;
  afterEach(() => f.db.close());

  it("新形状 `conversationId: null` = **新开一条**:行由服务端建,交给宿主的是**那一行**;再发一次 null 是另一条", async () => {
    f = makeHub(true);
    await f.send({ type: "send", conversationId: null, content: "我想做个东西" });
    expect(f.delivered).toHaveLength(1);
    const first = f.delivered[0]!;
    expect(first.kind).toBe("user");
    expect(first.content).toBe("我想做个东西");
    expect(first.conversation.projectId, "没挂项目").toBeNull();
    expect(first.conversation.kind).toBe("open");
    // 行真的在库里(这一轮的落库、事件、中断登记都按它这个 id)
    expect(getSession(f.db, first.conversation.id)?.projectId).toBeNull();

    await f.send({ type: "send", conversationId: null, content: "另一件事" });
    expect(f.delivered[1]!.conversation.id, "`null` 每次都是新对话,不复用上一条").not.toBe(first.conversation.id);
    expect(listSessions(f.db, null).map((x) => x.id).sort())
      .toEqual(["s_new1", "s_new2", "s_open_a", "s_open_b", "s_open_old"]);
  });

  it("新形状给 id ⇒ 就是那条(归档的也照交 —— 「说话就是还要用它」是宿主的事,枢纽不替它判)", async () => {
    f = makeHub(true);
    await f.send({ type: "send", conversationId: "s_open_a", content: "接着说" });
    expect(f.delivered.map((d) => d.conversation.id)).toEqual(["s_open_a"]);
    await f.send({ type: "send", conversationId: "s_open_old", content: "收起来的那条也还能说" });
    expect(f.delivered[1]!.conversation.id).toBe("s_open_old");
  });

  it("⚠️ 对话不存在 ⇒ `not_found` 并带上 `conversationId`;**不退回别处**(那条消息没有落进去)", async () => {
    f = makeHub(true);
    await f.send({ type: "send", conversationId: "s_missing", content: "发往不存在的地方" });
    expect(f.delivered, "不许悄悄落到「最近一条」或新建一条上").toEqual([]);
    const err = f.sock.of("error")[0]!;
    expect(err.error).toMatchObject({ code: "not_found" });
    expect(err.conversationId).toBe("s_missing");
    // 批 4 起错误的坐标只有 `conversationId`(对话不存在 ⇒ 它挂在哪个项目也不知道,
    // 以前这里写死的 `projectId: null` 是「没挂项目」的意思 —— 那是编的)
    expect(err).not.toHaveProperty("projectId");
    expect(listSessions(f.db, null), "一次失败的发送不许留下新建的对话").toHaveLength(3);
  });

  it("新形状与旧形状同时给 ⇒ 不猜,`bad_command`", async () => {
    f = makeHub(true);
    await f.send({ type: "send", conversationId: null, projectId: "pA", content: "两个都给了" });
    expect(f.delivered, "不猜以哪个为准 —— 猜错的后果是消息落进另一条对话").toEqual([]);
    expect(f.sock.of("error")[0]!.error).toMatchObject({ code: "bad_command" });
    await f.send({ type: "send", conversationId: "s_open_a", projectId: null, content: "还是两个都给了" });
    expect(f.delivered).toEqual([]);
    expect(f.sock.of("error")[1]).toMatchObject({ conversationId: "s_open_a", error: { code: "bad_command" } });
    expect(listSessions(f.db, null), "一次失败的发送不许留下新建的对话").toHaveLength(3);
  });

  it("旧形状(按项目,批 4 删)⇒ 一律 `bad_command`:不落、不建行、不猜是哪条对话", async () => {
    f = makeHub(true);
    const before = listSessions(f.db, null).length + listSessions(f.db, "pA").length + listSessions(f.db, "pB").length;
    // 没刷新的旧页面还会这么发:三种写法都曾是合法的过渡形状
    for (const cmd of [
      { type: "send", projectId: "pA", content: "在吗" },
      { type: "send", projectId: null, content: "旧的接待入口" },
      { type: "send", projectId: "pA", sessionId: "s_pa_line", content: "在那条线上说" },
    ]) {
      await f.send(cmd);
    }
    expect(f.delivered, "一条都不许交出去 —— 猜错的后果是消息落进另一条对话").toEqual([]);
    expect(f.sock.of("error").map((e) => (e.error as { code: string }).code)).toEqual(["bad_command", "bad_command", "bad_command"]);
    expect(f.sock.of("error").every((e) => !("conversationId" in e)), "不知道是哪条 ⇒ 不带 conversationId").toBe(true);
    expect(
      listSessions(f.db, null).length + listSessions(f.db, "pA").length + listSessions(f.db, "pB").length,
      "被拒的发送不许留下新建的对话",
    ).toBe(before);
    // 项目不存在也**不再**是 `not_found`:那是在猜「它想发给哪个项目」
    f.sock.of("error").length = 0;
    await f.send({ type: "send", projectId: "p_missing", content: "项目不存在" });
    expect(f.sock.of("error")[0]!.error).toMatchObject({ code: "bad_command" });
  });

  it("缺 `conversationId`、或它不是对话 id / null ⇒ `bad_command`(不建行)", async () => {
    f = makeHub(true);
    for (const cmd of [
      { type: "send", content: "没说是哪条" },
      { type: "send", conversationId: 42, content: "不是字符串" },
      { type: "send", conversationId: "", content: "空串不是 id" },
    ]) {
      await f.send(cmd);
    }
    expect(f.delivered).toEqual([]);
    expect(f.sock.of("error").map((e) => (e.error as { code: string }).code)).toEqual(["bad_command", "bad_command", "bad_command"]);
    expect(listSessions(f.db, null), "空串不许被当成「新建一条」").toHaveLength(3);
  });
});

describe("② 忙不忙 / 停哪里 —— 键 = 对话挂的项目,没挂项目就是这条对话自己", () => {
  let f: HubFixture;
  afterEach(() => f.db.close());

  it("没挂项目的对话 A 上业务经理忙 ⇒ 发给 A 排队;发给 B 照常(两条对话互不算忙)", async () => {
    f = makeHub(true);
    f.hub.setBusy(scopeOf(null, "s_open_a"), BM, true, { kind: "user" });
    await f.send({ type: "send", conversationId: "s_open_a", content: "A:再补一句" });
    await f.send({ type: "send", conversationId: "s_open_b", content: "B:另一条对话" });
    expect(f.delivered.map((d) => [d.kind, d.conversation.id])).toEqual([
      ["queued", "s_open_a"],
      ["user", "s_open_b"],
    ]);
    expect(f.sock.of("error")).toEqual([]);
  });

  it("挂同一个项目的两条对话**共用一把闩**:项目对话上业务经理忙 ⇒ 另开的那条线上也排队(粒度 = 2026-10 定的 `(项目, 角色)`,没变)", async () => {
    f = makeHub(true);
    f.hub.setBusy("pA", BM, true, { kind: "user" });
    await f.send({ type: "send", conversationId: "s_pa_line", content: "那条线上的追问" });
    await f.send({ type: "send", conversationId: "s_pa_main", content: "项目对话上" });
    expect(f.delivered.map((d) => d.conversation.id)).toEqual(["s_pa_line", "s_pa_main"]);
    expect(f.delivered.every((d) => d.kind === "queued")).toBe(true);
    // 别的项目、没挂项目的对话不受影响
    await f.send({ type: "send", conversationId: "s_open_a", content: "没挂项目的不受影响" });
    expect(f.delivered[2]!.kind).toBe("user");
  });

  it("没接排队那条的宿主(旧测试桩)⇒ 维持拒收:`busy`,并带上 `conversationId`(没挂项目的对话只靠 `projectId: null` 分不出是哪条)", async () => {
    f = makeHub(false);
    f.hub.setBusy(scopeOf(null, "s_open_a"), BM, true, { kind: "user" });
    await f.send({ type: "send", conversationId: "s_open_a", content: "会被拒" });
    expect(f.delivered).toEqual([]);
    expect(f.sock.of("error")).toHaveLength(1);
    expect(f.sock.of("error")[0]).toMatchObject({
      projectId: null, conversationId: "s_open_a", error: { code: "busy" },
    });
  });

  it("`interrupt` 按对话:没挂项目 ⇒ 只停这条对话;挂了项目 ⇒ 停那个项目(与「忙」同一个键);不存在 ⇒ `not_found`", async () => {
    f = makeHub(true);
    await f.send({ type: "interrupt", conversationId: "s_open_a", channel: "client" });
    await f.send({ type: "interrupt", conversationId: "s_pa_line" });
    await f.send({ type: "interrupt", conversationId: "s_missing" });
    expect(f.interrupts).toEqual([
      { target: { scope: { conversationId: "s_open_a" } }, channel: "client" },
      { target: { scope: "pA" }, channel: undefined },
    ]);
    expect(f.sock.of("error")).toHaveLength(1);
    expect(f.sock.of("error")[0]).toMatchObject({ conversationId: "s_missing", error: { code: "not_found" } });
  });

  it("旧形状的 `interrupt`(带 `projectId`,批 4 删)⇒ `bad_command`,一个回合都不停;两个都给 ⇒ 不猜", async () => {
    f = makeHub(true);
    for (const cmd of [
      { type: "interrupt", projectId: "pA" },
      { type: "interrupt", projectId: null, channel: "client" },
      { type: "interrupt", projectId: "pA", conversationId: "s_pa_main" },
      { type: "interrupt" },
    ]) {
      await f.send(cmd);
    }
    expect(f.interrupts, "「停所有没挂项目的对话」这个目标已经不存在;更不许猜是哪一处").toEqual([]);
    expect(f.sock.of("error").map((e) => (e.error as { code: string }).code)).toEqual(["bad_command", "bad_command", "bad_command", "bad_command"]);
    expect(f.sock.of("error")[2]).toMatchObject({ conversationId: "s_pa_main" });
  });
});

// ══════════════════════════════════════════════════════════════════
// ③ 端到端:真宿主 + 真 WS + 注入的假 SDK 会话
// ══════════════════════════════════════════════════════════════════

/** 一轮里假会话能做的事(测试的脚本通过它决定这一轮怎么走)。 */
interface TurnCtx {
  /** 这一轮的任务正文(宿主拼好的那一份:上下文 + 历史 + 这一句话)。 */
  readonly text: string;
  /** 挂起,直到测试放行或这一轮被中止;返回 `true` = 是被中止放开的。 */
  hold(): Promise<boolean>;
  /** 说一句正文(正常收尾)。 */
  reply(delta: string): void;
  /** provider 把这一条回复拒了(pi 的形状:`stopReason:"error"` + `errorMessage`)。 */
  providerRejects(errorMessage: string): void;
  /** 真的调一次 `project_open`(走平台工具 —— 立项是业务经理的动作)。 */
  openProject(args: { name: string; goal: string }): Promise<unknown>;
  /** 把队列里的补话送进模型(SDK 的行为:当前这批工具调用跑完之后)。返回送进去几句。 */
  drainSteerQueue(): number;
}
type Script = (ctx: TurnCtx) => Promise<void> | void;

interface FakeSession {
  session: AgentSession;
  readonly prompts: string[];
  /** `steer()` 收到的原话。 */
  readonly steered: string[];
  aborted: number;
  disposed: boolean;
  /** 此刻卡在「等放行」上(= 这一轮正在跑)。 */
  gated: boolean;
  release(): void;
}

/**
 * 假 SDK 会话(发 **pi 方言**的事件 —— 宿主建出来的会话外面裹着真的适配器)。
 * 每一轮开头才去取脚本(`script()`)⇒ 测试可以在一轮跑着的时候换掉后面几轮的行为。
 */
function makeCreateSession(
  script: () => Script,
  sink: FakeSession[],
  /** 这条会话的端口有没有 `steer`(SDK 有;测试注入的会话多半没有 ⇒ 宿主自动退回排队)。 */
  steerCapable: () => boolean,
): CreateSessionFn {
  return async (opts) => {
    const listeners = new Set<(ev: AgentSessionEvent) => void>();
    const emit = (ev: AgentSessionEvent): void => {
      for (const l of [...listeners]) l(ev);
    };
    const queue: string[] = [];
    let releaseGate: (() => void) | null = null;
    let aborted = false;
    const s: FakeSession = {
      prompts: [], steered: [], aborted: 0, disposed: false, gated: false,
      release: () => {
        const r = releaseGate;
        releaseGate = null;
        r?.();
      },
      session: null as unknown as AgentSession,
    };
    const tools = opts.customTools ?? [];
    const raw = {
      subscribe(fn: (ev: AgentSessionEvent) => void) {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
      async prompt(payload?: unknown) {
        aborted = false;
        const text = typeof payload === "string" ? payload : "";
        s.prompts.push(text);
        const ctx: TurnCtx = {
          text,
          hold: () => new Promise<boolean>((res) => {
            if (aborted) {
              res(true);
              return;
            }
            s.gated = true;
            releaseGate = () => {
              releaseGate = null;
              s.gated = false;
              res(aborted);
            };
          }),
          reply: (delta) => {
            emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta } } as AgentSessionEvent);
          },
          providerRejects: (errorMessage) => {
            emit({
              type: "message_end",
              message: {
                role: "assistant", model: "fake-model",
                stopReason: "error", errorMessage,
                usage: { input: 3, output: 0, cacheRead: 0 },
              },
            } as AgentSessionEvent);
          },
          openProject: async (args) => {
            const open = tools.find((t) => t.name === "project_open");
            if (open === undefined) throw new Error("夹具:这个会话的工具面里没有 project_open");
            emit({ type: "tool_execution_start", toolCallId: "tc_open", toolName: "project_open", args: {} } as AgentSessionEvent);
            // SDK 的 `execute` 有五个形参,平台的壳只用前两个(后三个在这里没有意义)
            const result = await open.execute(
              "tc_open", { ...args, client: "甲方", criteria: ["交付一份对比与选型建议"] },
              undefined, undefined, {} as never,
            );
            emit({
              type: "tool_execution_end", toolCallId: "tc_open", toolName: "project_open", result, isError: false,
            } as AgentSessionEvent);
            return result;
          },
          drainSteerQueue: () => {
            let n = 0;
            while (queue.length > 0) {
              const t = queue.shift()!;
              emit({ type: "message_start", message: { role: "user", content: [{ type: "text", text: t }] } } as AgentSessionEvent);
              emit({ type: "queue_update", steering: [...queue], followUp: [] } as AgentSessionEvent);
              n += 1;
            }
            return n;
          },
        };
        try {
          await script()(ctx);
        } finally {
          emit({ type: "agent_settled" } as AgentSessionEvent);
        }
        return { messages: [] };
      },
      async abort() {
        aborted = true;
        s.aborted += 1;
        releaseGate?.();
      },
      dispose() {
        s.disposed = true;
      },
      async steer(text: string) {
        queue.push(text);
        s.steered.push(text);
        // 与 SDK 的 `_queueSteer` 同序:先同步广播队列快照,再返回。
        emit({ type: "queue_update", steering: [...queue], followUp: [] } as AgentSessionEvent);
        return "queued" as const;
      },
      clearQueue() {
        queue.length = 0;
      },
    } as unknown as AgentSession;
    if (!steerCapable()) {
      // 没有 `steer` / `clearQueue` 这两个入口(= 「端口不能补话」那一种受阻)
      delete (raw as { steer?: unknown }).steer;
      delete (raw as { clearQueue?: unknown }).clearQueue;
    }
    s.session = raw;
    sink.push(s);
    return { session: s.session };
  };
}

/** 端到端的用例里,假会话的端口能不能补话(缺省不能 ⇒ 忙时的话走排队;补话那条用例打开它)。 */
let steerCapable = false;

interface Harness {
  send(cmd: unknown): void;
  db(): Database.Database;
  events: Array<Record<string, unknown>>;
  of(type: string): Array<Record<string, unknown>>;
  errors(code: string): Array<Record<string, unknown>>;
  sessions: FakeSession[];
  /** 换掉**后面几轮**的行为(正在跑的那一轮不受影响)。 */
  setScript(s: Script): void;
  /** 接下来几轮挂起(等 `release()`);0 = 不挂。 */
  hold: number;
  /** 挂起被放行之后,要不要把队列里的补话送进模型(SDK 的正常行为)。 */
  drainOnRelease: boolean;
  /**
   * 假会话的端口能不能补话 —— **必须在宿主起来之前设**(会话建出来时就定了)。
   * 缺省 `false`:忙时的话一律走排队(`steerBlocker` 的 `unavailable` 那一格)。
   */
  steerCapable: boolean;
  /** 手动跑一趟排空器(= 10 秒兜底定时器那一趟)。 */
  tick(): Promise<void>;
  live(conversationId: string): Promise<Response>;
}

/** 缺省行为:要挂就挂一会儿,否则回一句。 */
const plainScript: Script = async (ctx) => {
  const h = current();
  if (h.hold > 0) {
    h.hold -= 1;
    const wasAborted = await ctx.hold();
    if (!wasAborted && h.drainOnRelease) ctx.drainSteerQueue();
    if (!wasAborted) ctx.reply("好。");
    return;
  }
  ctx.reply("好。");
};

let dataDir = "";
let root = "";
let host: PlatformHost | undefined;
let server: Server | undefined;
let wss: WebSocketServer | undefined;
let ws: WebSocket | undefined;
let baseUrl = "";
let events: Array<Record<string, unknown>> = [];
let sessions: FakeSession[] = [];
let script: Script = plainScript;
let current: () => Harness = () => {
  throw new Error("宿主还没起来");
};

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function until(what: string, cond: () => boolean, ms = 6000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return;
    await sleep(10);
  }
  const codeOf = (e: Record<string, unknown>): unknown =>
    (e.error as { code?: string } | undefined)?.code;
  throw new Error(`等待超时:${what} —— 事件=${JSON.stringify(events.map((e) => e.type ?? codeOf(e) ?? "?"))}`);
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  dataDir = mkdtempSync(join(tmpdir(), "ss-conv-runtime-"));
  const p = listProviders()[0];
  const model = p?.models[0];
  if (p === undefined || model === undefined) {
    throw new Error("内建 provider catalog 是空的 —— 夹具造不出「已配置 provider」的现场");
  }
  writeFileSync(
    join(dataDir, "settings.json"),
    JSON.stringify({
      providers: [
        { id: "prov_test", label: "test", provider: p.id, modelId: model.id, apiKey: "test-key-not-used", thinkingLevel: "off" },
      ],
      activeProviderId: "prov_test",
      cwd: dataDir,
      personaName: "测试",
    }),
    { mode: 0o600 },
  );
  events = [];
  sessions = [];
  script = plainScript;
  steerCapable = false;
});

afterEach(async () => {
  for (const s of sessions) s.release();
  const h = host;
  if (h !== undefined) {
    const end = Date.now() + 3000;
    while (h.hub.runningTurns().length > 0 && Date.now() < end) await sleep(10);
  }
  ws?.close();
  ws = undefined;
  host?.close();
  host = undefined;
  wss?.close();
  wss = undefined;
  await new Promise<void>((r) => (server !== undefined ? server.close(() => r()) : r()));
  server = undefined;
  rmSync(dataDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

async function startHost(o: { brakeMs?: number } = {}): Promise<Harness> {
  root = join(dataDir, "ws");
  mkdirSync(root, { recursive: true });
  host = createPlatformHost({
    dataDir,
    host: "127.0.0.1",
    port: 0,
    version: "test",
    cwd: root,
    // 定时器挪到一小时之后:这里要的是**回合结束的门铃**与**手动触发的兜底**,不让真定时器掺进来
    dispatchIntervalMs: 3_600_000,
    createSession: makeCreateSession(() => script, sessions, () => steerCapable),
    ...(o.brakeMs !== undefined
      ? { providerBrakeBaseCooldownMs: o.brakeMs, providerBrakeMaxCooldownMs: o.brakeMs }
      : {}),
  });
  const started = serve({ fetch: host.app.fetch, port: 0, hostname: "127.0.0.1" });
  server = started as unknown as Server;
  await new Promise<void>((r) => started.once("listening", () => r()));
  const addr = server.address();
  if (addr === null || typeof addr === "string") throw new Error("拿不到监听端口");
  baseUrl = `http://127.0.0.1:${addr.port}`;
  wss = attachHub(server, host.hub);
  ws = new WebSocket(`ws://127.0.0.1:${addr.port}/ws`);
  await new Promise<void>((resolve, reject) => {
    ws!.once("open", () => resolve());
    ws!.once("error", reject);
  });
  ws.on("message", (raw: unknown) => {
    try {
      events.push(JSON.parse(String(raw)) as Record<string, unknown>);
    } catch {
      /* 非 JSON 的帧不是这一份要断言的东西 */
    }
  });
  const captured = host;
  const h: Harness = {
    send: (cmd) => ws!.send(JSON.stringify(cmd)),
    db: () => captured.booted.deps.db,
    events,
    of: (type) => events.filter((e) => e.type === type),
    errors: (code) => events.filter((e) => (e.error as { code?: string } | undefined)?.code === code),
    sessions,
    setScript: (s) => {
      script = s;
    },
    hold: 0,
    drainOnRelease: false,
    steerCapable: false,
    tick: () => captured.dispatchTimer.runNow(),
    live: (conversationId) => fetch(`${baseUrl}/api/conversations/${encodeURIComponent(conversationId)}/live`),
  };
  current = () => h;
  return h;
}

/** 第 `n` 句甲方话落在哪条对话(按 `message_start` 的先后)。 */
const conversationOfUserMessage = (h: Harness, n = 0): string => {
  const starts = h.of("message_start").filter((e) => e.role === "user");
  const id = starts[n]?.sessionId;
  if (typeof id !== "string") throw new Error(`第 ${n} 句甲方话的 message_start 还没到`);
  return id;
};
/** 那条对话里还没处置的排队账(按先后)。 */
const queuedRows = (h: Harness, conversationId: string) =>
  pendingQueuedClientMessagesOfConversation(h.db(), conversationId);
const promptsOf = (h: Harness, i = 0): string[] => h.sessions[i]?.prompts ?? [];

/** 等到没有回合在跑,再留一小段 —— 「之后也**没有**新回合起来」这种负断言要给平台机会起。 */
async function settled(): Promise<void> {
  await until("没有回合在跑", () => host!.hub.runningTurns().length === 0);
  await sleep(150);
}

/** 第一轮挂着时甲方排一句话(账落在这条对话上,次数 0);返回这条对话的 id。第一轮仍然挂着。 */
async function queueWhileFirstTurnHeld(h: Harness, text: string): Promise<string> {
  h.hold = 1;
  h.drainOnRelease = false;
  h.send({ type: "send", conversationId: null, content: "第一句,先忙你的" });
  await until("业务经理那一轮跑起来", () => h.sessions[0]?.gated === true);
  const convId = conversationOfUserMessage(h);
  h.send({ type: "send", conversationId: convId, content: text });
  await until("message_queued 到达", () => h.of("message_queued").length === 1);
  return convId;
}

/**
 * 端到端的用例给足时间:这里的失败长相应该是**某一条 `until` 的现场**(它自己带 6 秒上界、
 * 报出来的是事件清单),而不是套件默认 5 秒抢先触发的「Test timed out」。
 */
const itE2E = (name: string, fn: () => Promise<void>): void => {
  it(name, fn, 20_000);
};

describe("③ 按对话发话", () => {
  itE2E("`conversationId: null` = 新开一条:事件把 id 带回来、消息落在它里面;再按 id 发 ⇒ 同一条、同一个会话;再发 null ⇒ 另一条", async () => {
    const h = await startHost();
    h.send({ type: "send", conversationId: null, content: "我想做个东西" });
    await until("第一轮收尾", () => h.of("agent_end").length === 1);

    const convId = conversationOfUserMessage(h);
    const userStart = h.of("message_start").find((e) => e.role === "user")!;
    expect(userStart.projectId, "没挂项目的对话:事件上 `projectId` 是 null").toBeNull();
    expect(userStart.sessionId).toBe(convId);
    expect(h.db().prepare(`SELECT project_id, kind, archived_at FROM project_sessions WHERE id = ?`).get(convId))
      .toEqual({ project_id: null, kind: "open", archived_at: null });
    const rows = h.db().prepare(`SELECT kind, agent_id FROM session_messages WHERE session_id = ? ORDER BY created_at, id`).all(convId);
    expect(rows, "甲方那句 + 业务经理那句,都在这条对话里").toEqual([
      { kind: "user", agent_id: null }, { kind: "assistant", agent_id: BM },
    ]);
    // 这一轮的每个事件都带着这条对话的 id
    for (const e of h.of("message_end")) expect(e.sessionId).toBe(convId);

    h.send({ type: "send", conversationId: convId, content: "接着说" });
    await until("第二轮收尾", () => h.of("agent_end").length === 2);
    expect(h.sessions, "同一条对话 ⇒ 同一个常驻会话").toHaveLength(1);
    expect(promptsOf(h)[1]!.trimEnd().endsWith("接着说")).toBe(true);

    h.send({ type: "send", conversationId: null, content: "换个话题" });
    await until("第三轮收尾", () => h.of("agent_end").length === 3);
    expect(conversationOfUserMessage(h, 2), "`null` 是另一条对话").not.toBe(convId);
    expect(h.sessions, "另一条对话 ⇒ 另一个会话(各跑各的)").toHaveLength(2);
  });

  itE2E("在归档的对话里开口 ⇒ 这条对话拿回来(对话只归档不删,说话就是「还要用它」)", async () => {
    const h = await startHost();
    h.send({ type: "send", conversationId: null, content: "第一句" });
    await until("第一轮收尾", () => h.of("agent_end").length === 1);
    const convId = conversationOfUserMessage(h);
    setConversationArchived(h.db(), convId, Date.now());
    expect(getSession(h.db(), convId)?.archivedAt).not.toBeNull();

    h.send({ type: "send", conversationId: convId, content: "把这条拿回来" });
    await until("第二轮收尾", () => h.of("agent_end").length === 2);
    expect(getSession(h.db(), convId)?.archivedAt, "取消归档").toBeNull();
  });

  itE2E("对话不存在 ⇒ 一句 `not_found`,不落别处", async () => {
    const h = await startHost();
    h.send({ type: "send", conversationId: "s_missing", content: "发往不存在的地方" });
    await until("not_found 到达", () => h.errors("not_found").length === 1);
    expect(h.errors("not_found")[0]).toMatchObject({ conversationId: "s_missing" });
    expect(h.sessions, "没有会话被建出来").toHaveLength(0);
    expect(h.of("message_start")).toEqual([]);
  });
});

describe("③ 立项不改写历史", () => {
  itE2E("没挂项目的对话里立项 ⇒ **这条对话变成**那个项目的项目对话(同一个 id、消息一条不搬),旧会话丢掉", async () => {
    const h = await startHost();
    h.setScript(async (ctx) => {
      if (ctx.text.trimEnd().endsWith("直接立项吧")) {
        await ctx.openProject({ name: "语音机器人调研", goal: "给出三条技术路线的对比" });
        ctx.reply("项目建好了。");
        return;
      }
      ctx.reply("好。");
    });
    h.send({ type: "send", conversationId: null, content: "我想做一个语音机器人的调研,直接立项吧" });
    await until("project_opened 到达", () => h.of("project_opened").length === 1);

    const convId = conversationOfUserMessage(h);
    const opened = h.of("project_opened")[0]!;
    expect(opened.conversationId, "事件带的就是这条对话").toBe(convId);
    const projectId = opened.projectId;
    expect(typeof projectId).toBe("string");
    expect(h.db().prepare(`SELECT project_id, kind FROM project_sessions WHERE id = ?`).get(convId))
      .toEqual({ project_id: projectId, kind: "project" });
    // 消息一条没搬:全部还在这一条对话里,别的对话一行都没有
    expect(h.db().prepare(`SELECT session_id, COUNT(*) AS n FROM session_messages GROUP BY session_id`).all())
      .toEqual([{ session_id: convId, n: 2 }]);
    // 立项那一刻不叫组织起来(用户还没看过目标)—— `dispatch-trigger.test.ts` 钉着的那条纪律没动
    expect((h.db().prepare(`SELECT COUNT(*) AS n FROM works`).get() as { n: number }).n).toBe(0);

    await until("这条对话的旧会话被丢掉(工具面变了)", () => h.sessions[0]!.disposed === true);
    expect(host!.sessionCount()).toBe(0);

    // 之后在这条对话里说话 ⇒ **新会话**(旧的那条已丢)、带着项目的上下文。
    // ⚠️ 按内容找会话,不按下标:这一轮一结束门铃就叫醒项目经理,下标随时在变。
    h.send({ type: "send", conversationId: convId, content: "开工吧" });
    const inProject = (): string[] | null => {
      const found = h.sessions.filter((x, i) => i > 0 && x.prompts.some((p) => p.trimEnd().endsWith("开工吧")));
      return found.length === 1 ? found[0]!.prompts : null;
    };
    await until("项目内的那一轮跑起来", () => inProject() !== null);
    expect(inProject()![0]!.match(PROJECT_ID_RE)?.[1]).toBe(projectId);
    expect(h.sessions[0]!.prompts.some((p) => p.includes("开工吧")), "旧会话没有被复用").toBe(false);
  });

  itE2E("已经挂在项目里的对话里又立了一个项目 ⇒ 新项目**自己有一条**项目对话,事件带它的 id;原对话一动不动", async () => {
    const h = await startHost();
    const db = h.db();
    ensureOrg(db, 1);
    insertProject(db, { id: "pA", name: "旧项目", client: "甲方", goal: "g", acceptanceCriteria: [], status: "active", createdAt: 1 });
    ensureProjectOrg(db, "pA", 1);
    h.setScript(async (ctx) => {
      if (ctx.text.trimEnd().endsWith("再立一个项目")) {
        await ctx.openProject({ name: "第二个项目", goal: "另一件事" });
        ctx.reply("建好了。");
        return;
      }
      ctx.reply("好。");
    });
    h.send({ type: "send", conversationId: null, content: "再立一个项目" });
    await until("project_opened 到达", () => h.of("project_opened").length === 1);
    const convId = conversationOfUserMessage(h);
    // 上面那句是在一条没挂项目的对话里说的 ⇒ 它挂上了新项目(上一条用例的规矩)。
    // 这里要的是「已经挂在项目里」:再立第二个。
    const first = h.of("project_opened")[0]!;
    h.send({ type: "send", conversationId: convId, content: "再立一个项目" });
    await until("第二次 project_opened", () => h.of("project_opened").length === 2);
    const second = h.of("project_opened")[1]!;
    expect(second.projectId).not.toBe(first.projectId);

    expect(second.conversationId, "新项目的对话是**另一条**,不是说话的这条").not.toBe(convId);
    expect(projectConversationOf(db, second.projectId as string)?.id).toBe(second.conversationId);
    expect(h.db().prepare(`SELECT project_id, kind FROM project_sessions WHERE id = ?`).get(convId))
      .toEqual({ project_id: first.projectId, kind: "project" });
    // 甲方那两句话都还在原对话里
    expect((h.db().prepare(`SELECT COUNT(*) AS n FROM session_messages WHERE session_id = ?`).get(convId) as { n: number }).n)
      .toBeGreaterThanOrEqual(4);
  });
});

describe("③ 没挂项目的对话里业务经理忙时:补话 / 排队 / 续跑", () => {
  itE2E("能补进去就补进这一轮:`message_steered` 带 `projectId: null` 与这条对话的 id,不排队、不开第二轮", async () => {
    steerCapable = true;
    const h = await startHost();
    h.hold = 1;
    h.drainOnRelease = true;
    h.send({ type: "send", conversationId: null, content: "第一句,先忙你的" });
    await until("业务经理那一轮跑起来", () => h.sessions[0]?.gated === true);
    const convId = conversationOfUserMessage(h);

    h.send({ type: "send", conversationId: convId, content: "等一下,需求改了" });
    await until("message_steered 到达", () => h.of("message_steered").length === 1);
    expect(h.of("message_steered")[0]).toMatchObject({ projectId: null, sessionId: convId });
    expect(h.of("message_queued")).toEqual([]);
    expect(h.sessions[0]!.steered).toEqual(["等一下,需求改了"]);

    h.sessions[0]!.release();
    await until("这一轮收尾", () => h.of("agent_end").length === 1);
    await until("补进去的那句销账", () => queuedRows(h, convId).length === 0);
    expect(promptsOf(h), "补进去了 ⇒ 不需要第二轮").toHaveLength(1);
  });

  itE2E("补话没赶上一轮结束(回执没来)⇒ 这一轮收尾后**这条对话自己续跑**把那句带上,不等 10 秒兜底", async () => {
    steerCapable = true;
    const h = await startHost();
    h.hold = 1;
    // 放行之后**不**把队列里那句送进模型 = 回执还没来,这一轮就结束了(账留着、SDK 里那半句被丢掉)
    h.drainOnRelease = false;
    h.send({ type: "send", conversationId: null, content: "第一句,先忙你的" });
    await until("业务经理那一轮跑起来", () => h.sessions[0]?.gated === true);
    const convId = conversationOfUserMessage(h);
    h.send({ type: "send", conversationId: convId, content: "等一下,需求改了" });
    await until("message_steered 到达", () => h.of("message_steered").length === 1);
    expect(queuedRows(h, convId)).toHaveLength(1);

    h.sessions[0]!.release();
    await until("这一轮收尾后紧接着续跑", () => promptsOf(h).length === 2);
    expect(promptsOf(h)[1]).toContain("# 现在轮到你了");
    expect(promptsOf(h)[1]).toContain("等一下,需求改了");
    await until("销账", () => queuedRows(h, convId).length === 0);
  });

  itE2E("补不进去(这一轮先结束了)⇒ 排队:账记在这条对话上(`project_id IS NULL`、次数 0);那一轮收尾后**这条对话自己续跑**把话带上", async () => {
    const h = await startHost();
    h.hold = 1;
    h.drainOnRelease = false;
    h.send({ type: "send", conversationId: null, content: "第一句,先忙你的" });
    await until("业务经理那一轮跑起来", () => h.sessions[0]?.gated === true);
    const convId = conversationOfUserMessage(h);

    h.send({ type: "send", conversationId: convId, content: "趁你忙:补一句" });
    await until("message_queued 到达", () => h.of("message_queued").length === 1);
    expect(h.of("message_queued")[0]).toMatchObject({ projectId: null, sessionId: convId });
    expect(h.errors("busy"), "不拒收").toEqual([]);
    expect(queuedRows(h, convId).map((r) => ({ project: r.projectId, attempts: r.attempts, consumed: r.consumedAt })))
      .toEqual([{ project: null, attempts: 0, consumed: null }]);

    h.sessions[0]!.release();
    await until("续跑的那一轮到达业务经理", () => promptsOf(h).length === 2);
    const again = promptsOf(h)[1]!;
    expect(again).toContain("# 现在轮到你了");
    expect(again).toContain("趁你忙:补一句");
    await until("续跑收尾、账被消费", () => queuedRows(h, convId).length === 0 && h.of("agent_end").length === 2);
    // 续跑那一轮的事件仍落在这条对话上,而且是「内部任务」的封套(不是甲方亲口发起的)
    const starts = h.of("message_start").filter((e) => e.role === "assistant");
    expect(starts[1]).toMatchObject({
      projectId: null, sessionId: convId, agentId: BM, trigger: { kind: "todo", todoKind: "answer_client_message" },
    });
  });

  itE2E("续跑那一轮里甲方又排了一句 ⇒ 那一轮收尾后**紧接着**再跑一轮把它带上(不等 10 秒兜底)", async () => {
    const h = await startHost();
    h.hold = 2; // 第一轮与续跑那一轮都挂起
    h.drainOnRelease = false;
    h.send({ type: "send", conversationId: null, content: "第一句,先忙你的" });
    await until("业务经理那一轮跑起来", () => h.sessions[0]?.gated === true);
    const convId = conversationOfUserMessage(h);
    h.send({ type: "send", conversationId: convId, content: "排的第一句" });
    await until("message_queued 到达", () => h.of("message_queued").length === 1);

    h.sessions[0]!.release();
    await until("续跑那一轮跑起来并挂起", () => promptsOf(h).length === 2 && h.sessions[0]!.gated === true);
    expect(promptsOf(h)[1]).toContain("排的第一句");
    h.send({ type: "send", conversationId: convId, content: "续跑期间排的第二句" });
    await until("第二句也排队", () => h.of("message_queued").length === 2);

    h.sessions[0]!.release();
    await until("紧接着的第三轮", () => promptsOf(h).length === 3);
    expect(promptsOf(h)[2]).toContain("续跑期间排的第二句");
    expect(promptsOf(h)[2], "第一句上一轮已经带到").not.toContain("排的第一句");
    await until("账全部消费", () => queuedRows(h, convId).length === 0);
  });

  itE2E("兜底:那一趟没续上(重启之后账还在)⇒ 10 秒定时器那一趟扫到它,照样带上", async () => {
    const h = await startHost();
    h.send({ type: "send", conversationId: null, content: "第一句" });
    await until("第一轮收尾", () => h.of("agent_end").length === 1);
    const convId = conversationOfUserMessage(h);
    const db = h.db();
    // 直接落一条排队账,不留任何门铃 —— 只有定时器那一趟能发现它
    appendSessionMessage(db, {
      id: "m_late", sessionId: convId, agentId: null, kind: "user", content: "服务重启前排的话",
      createdAt: Date.now(), originSource: "turn", triggerKind: "user",
    });
    insertQueuedClientMessage(db, {
      id: "qm_late", projectId: null, sessionId: convId, messageId: "m_late", createdAt: Date.now(), consumedAt: null,
    });
    expect(openConversationsWithQueued(db, DEFAULT_MAX_ATTEMPTS)).toEqual([convId]);

    await h.tick();
    await until("定时器那一趟把话带上", () => promptsOf(h).length === 2);
    expect(promptsOf(h)[1]).toContain("服务重启前排的话");
    await until("账被消费", () => queuedRows(h, convId).length === 0);
  });

  itE2E("预算:连续 3 轮没带上 ⇒ **告诉甲方一次**(`queued_exhausted`),之后不再自动续跑;他再开口时一起带上", async () => {
    const h = await startHost();
    h.hold = 1;
    h.drainOnRelease = false;
    h.send({ type: "send", conversationId: null, content: "第一句,先忙你的" });
    await until("业务经理那一轮跑起来", () => h.sessions[0]?.gated === true);
    const convId = conversationOfUserMessage(h);
    h.send({ type: "send", conversationId: convId, content: "一直没带上的那句" });
    await until("message_queued 到达", () => h.of("message_queued").length === 1);

    // 续跑的回合:provider 以鉴权错误拒掉(不进刹车,也没有备用可切)⇒ 每一轮都「没带上」
    h.setScript(async (ctx) => { ctx.providerRejects(AUTH_TEXT); });
    h.sessions[0]!.release();
    await until("第 1 轮续跑失败", () => promptsOf(h).length === 2 && queuedRows(h, convId)[0]?.attempts === 1);
    expect(h.errors("queued_exhausted"), "第一次失败不说").toEqual([]);

    await h.tick();
    await until("第 2 轮续跑失败", () => promptsOf(h).length === 3 && queuedRows(h, convId)[0]?.attempts === 2);
    expect(h.errors("queued_exhausted")).toEqual([]);

    await h.tick();
    await until("第 3 轮续跑失败 ⇒ 预算用尽", () =>
      promptsOf(h).length === 4 && queuedRows(h, convId)[0]?.attempts === DEFAULT_MAX_ATTEMPTS);
    // ⚠️ 账是同步写的、事件走 WS 是异步到的 —— 等事件,不等账。
    await until("queued_exhausted 到达", () => h.errors("queued_exhausted").length === 1);
    const exhausted = h.errors("queued_exhausted");
    expect(exhausted).toHaveLength(1);
    expect(exhausted[0]).toMatchObject({ projectId: null, conversationId: convId });
    expect((exhausted[0]!.error as { message: string }).message).toContain("不再自动重试");

    // 之后定时器照常敲,但不再选中这条对话(预算满了)、也不再重播
    await h.tick();
    await sleep(120);
    expect(promptsOf(h)).toHaveLength(4);
    expect(h.errors("queued_exhausted")).toHaveLength(1);
    expect(openConversationsWithQueued(h.db(), DEFAULT_MAX_ATTEMPTS)).toEqual([]);

    // 甲方再开口 ⇒ 这一轮把没带上的话一起带上(不看尝试次数),并销账
    h.setScript(plainScript);
    h.send({ type: "send", conversationId: convId, content: "我回来了" });
    await until("甲方这一轮跑起来", () => promptsOf(h).length === 5);
    const last = promptsOf(h)[4]!;
    expect(last).toContain("# 先补上");
    expect(last).toContain("一直没带上的那句");
    expect(last.trimEnd().endsWith("我回来了"), "他刚说的那句在最后").toBe(true);
    await until("销账", () => queuedRows(h, convId).length === 0);
  });

  itE2E("预算烧穿之后:甲方亲自开口的那一轮**也失败** ⇒ 平台不再自动续跑那些话(续跑那一趟自己也看预算,不只靠定时器那一趟筛)", async () => {
    const h = await startHost();
    const convId = await queueWhileFirstTurnHeld(h, "一直没带上的那句");
    h.setScript(async (ctx) => { ctx.providerRejects(AUTH_TEXT); });
    h.sessions[0]!.release();
    await until("第 1 轮续跑失败", () => promptsOf(h).length === 2 && queuedRows(h, convId)[0]?.attempts === 1);
    await h.tick();
    await until("第 2 轮续跑失败", () => promptsOf(h).length === 3 && queuedRows(h, convId)[0]?.attempts === 2);
    await h.tick();
    await until("第 3 轮续跑失败 ⇒ 预算用尽", () =>
      promptsOf(h).length === 4 && queuedRows(h, convId)[0]?.attempts === DEFAULT_MAX_ATTEMPTS);
    await until("queued_exhausted 到达", () => h.errors("queued_exhausted").length === 1);

    // 甲方再开口:这一轮照样把那句话带上(不看尝试次数)—— 但这一轮也失败了。
    // 这一轮的收尾是**不经定时器筛选**的那条路 ⇒ 续跑那一趟必须自己看预算。
    h.send({ type: "send", conversationId: convId, content: "我回来了" });
    await until("甲方这一轮跑起来", () => promptsOf(h).length === 5);
    expect(promptsOf(h)[4]).toContain("# 先补上");
    await settled();
    expect(promptsOf(h), "他那一轮失败之后,平台**不**自己再开一轮去带烧穿的那句").toHaveLength(5);
    expect(queuedRows(h, convId).map((r) => r.attempts)).toEqual([DEFAULT_MAX_ATTEMPTS]);
    expect(h.errors("queued_exhausted"), "也不重播").toHaveLength(1);
  });

  itE2E("甲方按了停止 ⇒ 排下的话**不自动续跑**(记满预算,留给他的下一句);兜底那一趟也不带", async () => {
    const h = await startHost();
    h.hold = 1;
    h.drainOnRelease = false;
    h.send({ type: "send", conversationId: null, content: "第一句,先忙你的" });
    await until("业务经理那一轮跑起来", () => h.sessions[0]?.gated === true);
    const convId = conversationOfUserMessage(h);
    h.send({ type: "send", conversationId: convId, content: "排队的半句" });
    await until("message_queued 到达", () => h.of("message_queued").length === 1);

    h.send({ type: "interrupt", conversationId: convId, channel: "client" });
    await until("那一轮被停掉", () => h.sessions[0]!.aborted === 1 && h.sessions[0]!.gated === false);
    await until("agent_end 到达", () => h.of("agent_end").length === 1);
    await sleep(200);
    expect(promptsOf(h), "「停止」的意思是当前的对话能终止下来,不是「接着回答十秒前排队的那句」").toHaveLength(1);
    expect(queuedRows(h, convId).map((r) => r.attempts), "记满:自动续跑不再选中它")
      .toEqual([DEFAULT_MAX_ATTEMPTS]);

    await h.tick();
    await sleep(120);
    expect(promptsOf(h)).toHaveLength(1);

    // 他的下一句把排下的一起带上
    h.send({ type: "send", conversationId: convId, content: "我想好了,继续" });
    await until("下一轮跑起来", () => promptsOf(h).length === 2);
    const next = promptsOf(h)[1]!;
    expect(next).toContain("# 先补上");
    expect(next).toContain("排队的半句");
    expect(next.trimEnd().endsWith("我想好了,继续")).toBe(true);
    await until("销账", () => queuedRows(h, convId).length === 0);
  });

  itE2E("甲方按过停止之后:他的下一句那一轮**也失败** ⇒ 停过的那些话照样不自动续跑", async () => {
    const h = await startHost();
    const convId = await queueWhileFirstTurnHeld(h, "排队的半句");
    h.send({ type: "interrupt", conversationId: convId, channel: "client" });
    await until("那一轮被停掉、那句话记满", () =>
      h.sessions[0]!.aborted === 1 && queuedRows(h, convId)[0]?.attempts === DEFAULT_MAX_ATTEMPTS);
    await settled();

    // 他的下一轮把排下的一起带上(他亲自开口,不看次数)—— 但这一轮也失败了。
    // 这一轮的收尾是**不经定时器筛选**的那条路 ⇒ 续跑那一趟必须自己看预算。
    h.setScript(async (ctx) => { ctx.providerRejects(AUTH_TEXT); });
    h.send({ type: "send", conversationId: convId, content: "我想好了,继续" });
    await until("他的下一轮跑起来", () => promptsOf(h).length === 2);
    expect(promptsOf(h)[1]).toContain("# 先补上");
    await settled();
    expect(promptsOf(h), "他那一轮失败之后,平台不自己再开一轮去带**他停过**的那句").toHaveLength(2);
    expect(queuedRows(h, convId).map((r) => r.attempts)).toEqual([DEFAULT_MAX_ATTEMPTS]);
  });

  itE2E("刹车期内不续跑(外面在拒绝,重跑只是再撞一次),也不再烧预算", async () => {
    const h = await startHost({ brakeMs: 600_000 });
    h.hold = 1;
    h.drainOnRelease = false;
    h.send({ type: "send", conversationId: null, content: "第一句,先忙你的" });
    await until("业务经理那一轮跑起来", () => h.sessions[0]?.gated === true);
    const convId = conversationOfUserMessage(h);
    h.send({ type: "send", conversationId: convId, content: "限流期间排的话" });
    await until("message_queued 到达", () => h.of("message_queued").length === 1);

    // 续跑那一轮撞上限流 ⇒ 刹车启动(与排空器同一个刹车,冷却 10 分钟)
    h.setScript(async (ctx) => { ctx.providerRejects(RATE_LIMIT_TEXT); });
    h.sessions[0]!.release();
    await until("续跑那一轮被限流拒掉", () => promptsOf(h).length === 2 && queuedRows(h, convId)[0]?.attempts === 1);
    expect(h.errors("provider_error").length).toBeGreaterThan(0);

    await h.tick();
    await sleep(120);
    await h.tick();
    await sleep(120);
    expect(promptsOf(h), "刹车期内一趟都不跑").toHaveLength(2);
    expect(queuedRows(h, convId)[0]?.attempts, "不跑就不烧").toBe(1);
    expect(h.errors("queued_exhausted")).toEqual([]);
  });
});

describe("③ 两条没挂项目的对话:各跑各的", () => {
  itE2E("A 上业务经理正跑着,B 照样能跑;在 A 里按停止只停 A", async () => {
    const h = await startHost();
    h.hold = 2;
    h.send({ type: "send", conversationId: null, content: "A 的第一句" });
    await until("A 的那一轮跑起来", () => h.sessions[0]?.gated === true);
    const convA = conversationOfUserMessage(h, 0);

    h.send({ type: "send", conversationId: null, content: "B 的第一句" });
    await until("B 的那一轮也跑起来(A 还没结束)", () => h.sessions[1]?.gated === true);
    expect(h.sessions[0]!.gated, "A 没有被 B 打断").toBe(true);
    expect(h.of("message_queued"), "B 不是排队,是真的跑起来了").toEqual([]);
    expect(h.sessions[0]!.prompts[0]!.trimEnd().endsWith("A 的第一句")).toBe(true);
    expect(h.sessions[1]!.prompts[0]!.trimEnd().endsWith("B 的第一句")).toBe(true);

    h.send({ type: "interrupt", conversationId: convA, channel: "client" });
    await until("A 被停掉", () => h.sessions[0]!.aborted === 1 && h.sessions[0]!.gated === false);
    expect(h.sessions[1]!.aborted, "B 一点没被碰").toBe(0);
    expect(h.sessions[1]!.gated, "B 还在跑").toBe(true);

    h.sessions[1]!.release();
    await until("B 正常收尾", () => h.of("agent_end").length === 2);
  });

  itE2E("运行态读面 `GET /api/conversations/:id/live` 按对话算:别的对话在跑不算到它头上;读不到的如实 404", async () => {
    const h = await startHost();
    h.hold = 1;
    h.send({ type: "send", conversationId: null, content: "A 的第一句" });
    await until("A 的那一轮跑起来", () => h.sessions[0]?.gated === true);
    const convA = conversationOfUserMessage(h, 0);

    const liveA = await (await h.live(convA)).json() as { live: Record<string, unknown> };
    expect(liveA.live).toMatchObject({
      runtime: "host", runningTurns: 1, turns: [{ agentId: BM, trigger: { kind: "user" } }],
    });

    // 另一条对话跑完一轮(空闲)⇒ 它的读面是 0,哪怕 A 还在跑
    h.send({ type: "send", conversationId: null, content: "B 的第一句" });
    await until("B 那一轮收尾", () => h.of("agent_end").length === 1);
    const convB = conversationOfUserMessage(h, 1);
    const liveB = await (await h.live(convB)).json() as { live: Record<string, unknown> };
    expect(liveB.live).toMatchObject({ runtime: "host", runningTurns: 0, turns: [] });
    expect((await (await h.live(convA)).json() as { live: { runningTurns: number } }).live.runningTurns).toBe(1);

    const missing = await h.live("s_missing");
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as { error: { code: string } }).error.code).toBe("not_found");

    h.sessions[0]!.release();
    await until("A 收尾", () => h.of("agent_end").length === 2);
  });
});

// ══════════════════════════════════════════════════════════════════
// ④ 存储
// ══════════════════════════════════════════════════════════════════

describe("④ 挂上项目时,排队账跟着走(同一个事务)", () => {
  it("账上的 `project_id` 与「这条对话此刻挂的项目」恒相等 —— 排空器按项目才查得到它", () => {
    const db = openPlatformMemoryDb();
    try {
      insertProject(db, { id: "p1", name: "项目", client: "甲方", goal: "g", acceptanceCriteria: [], status: "active", createdAt: T0 });
      createConversation(db, { id: "s_open", createdAt: T0 });
      appendSessionMessage(db, {
        id: "m1", sessionId: "s_open", agentId: null, kind: "user", content: "忙时排的一句",
        createdAt: T0 + 1, originSource: "turn", triggerKind: "user",
      });
      insertQueuedClientMessage(db, {
        id: "q1", projectId: null, sessionId: "s_open", messageId: "m1", createdAt: T0 + 1, consumedAt: null,
      });
      expect(pendingQueuedClientMessages(db, "p1"), "挂上去之前:项目里查不到这句").toEqual([]);

      attachConversationToProject(db, { conversationId: "s_open", projectId: "p1" });

      expect(db.prepare(`SELECT project_id, consumed_at, attempts FROM queued_client_messages WHERE id = 'q1'`).get())
        .toEqual({ project_id: "p1", consumed_at: null, attempts: 0 });
      expect(pendingQueuedClientMessages(db, "p1").map((r) => r.id), "挂上去之后:排空器按项目查得到").toEqual(["q1"]);
      expect(pendingQueuedClientMessagesOfConversation(db, "s_open").map((r) => r.id)).toEqual(["q1"]);
    } finally {
      db.close();
    }
  });
});

describe("④ 运行态读面的两半(`toConversationLiveView`,不起宿主)", () => {
  const NOW = T0 + 5000;
  const snap = (turns: LiveRuntimeSnapshot["turns"][number][]): LiveRuntimeSnapshot => ({
    turns, dispatch: { intervalMs: 10_000, lastRunAt: NOW }, drainingProjects: ["pA"],
  });
  const user = { kind: "user" } as const;
  const todo = { kind: "todo", todoKind: "answer_client_message" } as const;

  it("没挂项目的对话只算它自己的回合;挂了项目的算整个项目(与「忙」同一个键);时间从回合开始算", () => {
    const view = toConversationLiveView({ id: "sA", projectId: null }, NOW, snap([
      { projectId: null, conversationId: "sA", agentId: BM, startedAt: T0, trigger: user },
      { projectId: null, conversationId: "sB", agentId: BM, startedAt: T0, trigger: user },
      { projectId: "pA", conversationId: null, agentId: "pm", startedAt: T0, trigger: todo },
    ]));
    expect(view).toEqual({
      at: NOW, runtime: "host", runningTurns: 1,
      turns: [{ agentId: BM, elapsedMs: NOW - T0, trigger: user }],
    });

    const inProject = toConversationLiveView({ id: "s_line", projectId: "pA" }, NOW, snap([
      { projectId: "pA", conversationId: null, agentId: "pm", startedAt: T0, trigger: todo },
      { projectId: null, conversationId: "sA", agentId: BM, startedAt: T0, trigger: user },
    ]));
    expect(inProject.turns.map((t) => t.agentId), "项目里的对话:项目的回合都算,别的对话的不算").toEqual(["pm"]);
  });

  it("读不到运行态 ⇒ `runtime: \"unavailable\"`(不是「没人在跑」);时钟倒退只报 0", () => {
    expect(toConversationLiveView({ id: "sA", projectId: null }, NOW, null))
      .toEqual({ at: NOW, runtime: "unavailable", runningTurns: 0, turns: [] });
    const backwards = toConversationLiveView({ id: "sA", projectId: null }, T0, snap([
      { projectId: null, conversationId: "sA", agentId: BM, startedAt: T0 + 999, trigger: user },
    ]));
    expect(backwards.turns[0]!.elapsedMs).toBe(0);
    // 这个 0 与「读不到」的那个 0 **含义不同**(这里是「读到了、确实没人跑」)⇒ `runtime` 必须分开报
    expect(toConversationLiveView({ id: "sA", projectId: null }, NOW, snap([])))
      .toEqual({ at: NOW, runtime: "host", runningTurns: 0, turns: [] });
  });
});

describe("④ 排队账的预算(仓储):10 秒兜底挑哪些对话、一次尝试怎么记", () => {
  it("`openConversationsWithQueued` 只挑「没挂项目 · 没处置 · 预算没满 · 没归档」的对话;记一次 / 记满各改各的行", () => {
    const db = openPlatformMemoryDb();
    try {
      insertProject(db, { id: "p1", name: "项目", client: "甲方", goal: "g", acceptanceCriteria: [], status: "active", createdAt: T0 });
      const queued = (id: string, sessionId: string, projectId: string | null): void => {
        appendSessionMessage(db, {
          id: `m_${id}`, sessionId, agentId: null, kind: "user", content: `话 ${id}`,
          createdAt: T0 + 1, originSource: "turn", triggerKind: "user",
        });
        insertQueuedClientMessage(db, {
          id, projectId, sessionId, messageId: `m_${id}`, createdAt: T0 + 1, consumedAt: null,
        });
      };
      for (const id of ["s_live", "s_archived", "s_consumed", "s_spent", "s_in_project"]) {
        createConversation(db, { id, createdAt: T0 });
      }
      queued("q_live", "s_live", null);            // 该带
      queued("q_archived", "s_archived", null);    // 甲方把这条对话收起来了 ⇒ 平台不自己开口
      queued("q_consumed", "s_consumed", null);    // 已经带上过了
      queued("q_spent", "s_spent", null);          // 预算烧穿(只剩甲方下一句那条路)
      queued("q_in_project", "s_in_project", "p1");// 账写着项目 ⇒ 归排空器管
      setConversationArchived(db, "s_archived", T0 + 5);
      db.prepare(`UPDATE queued_client_messages SET consumed_at = ? WHERE id = 'q_consumed'`).run(T0 + 6);
      db.prepare(`UPDATE queued_client_messages SET attempts = 3 WHERE id = 'q_spent'`).run();
      expect(openConversationsWithQueued(db, 3), "只有一条该带").toEqual(["s_live"]);

      // 一次没带上:只记**这一轮带着跑的**那几行;已处置的行不动,不存在的 id 不报错
      expect(bumpQueuedAttempts(db, ["q_live", "q_consumed", "q_missing"])).toBe(1);
      expect(db.prepare(`SELECT attempts FROM queued_client_messages WHERE id = 'q_live'`).get()).toEqual({ attempts: 1 });
      expect(db.prepare(`SELECT attempts FROM queued_client_messages WHERE id = 'q_consumed'`).get()).toEqual({ attempts: 0 });
      expect(openConversationsWithQueued(db, 3), "预算没满 ⇒ 下一趟兜底还会来").toEqual(["s_live"]);
      expect(openConversationsWithQueued(db, 1), "预算是入参:上限 1 时它已经满了").toEqual([]);

      // 甲方按过停止 ⇒ 这条对话里没处置的全部记满(已经更满的不动)
      expect(exhaustQueuedClientMessages(db, "s_live", 3)).toBe(1);
      expect(db.prepare(`SELECT attempts FROM queued_client_messages WHERE id = 'q_live'`).get()).toEqual({ attempts: 3 });
      expect(exhaustQueuedClientMessages(db, "s_live", 3), "幂等:第二次没得改").toBe(0);
      expect(openConversationsWithQueued(db, 3)).toEqual([]);
    } finally {
      db.close();
    }
  });
});

describe("④ 迁移 044 · `queued_client_messages.attempts`(纯加列)", () => {
  let throughDirs: string[] = [];
  afterEach(() => {
    for (const d of throughDirs) rmSync(d, { recursive: true, force: true });
    throughDirs = [];
  });

  const fileNameOf = (m: { version: number; name: string }): string =>
    `${String(m.version).padStart(3, "0")}_${m.name}.sql`;
  /** 只含 **≤ version** 迁移文件的目录(`runMigrations` 的 `migrationsDir`)。 */
  function migrationsDirThrough(version: number): string {
    const dir = mkdtempSync(join(tmpdir(), "ss-conv-runtime-through-"));
    throughDirs.push(dir);
    for (const m of allMigrations()) {
      if (m.version > version) continue;
      copyFileSync(join(MIGRATIONS_DIR, fileNameOf(m)), join(dir, fileNameOf(m)));
    }
    return dir;
  }

  it("库停在 043、账上已有行 ⇒ 加列之后旧行一行不动、`attempts` 一律 0;索引与外键照旧", () => {
    const db = openPlatformMemoryDb({ migrationsDir: migrationsDirThrough(43) });
    try {
      insertProject(db, { id: "p1", name: "项目", client: "甲方", goal: "g", acceptanceCriteria: [], status: "active", createdAt: T0 });
      insertSession(db, { id: "s_open", projectId: null, createdAt: T0 });
      appendSessionMessage(db, {
        id: "m1", sessionId: "s_open", agentId: null, kind: "user", content: "一句",
        createdAt: T0 + 1, originSource: "turn", triggerKind: "user",
      });
      // 043 形状:没有 attempts 这一列(所以用裸 SQL 写夹具)
      const q = db.prepare(
        `INSERT INTO queued_client_messages (id, project_id, session_id, message_id, created_at, consumed_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      q.run("q_pending", null, "s_open", "m1", T0 + 1, null);
      q.run("q_done", "p1", "s_open", "m1", T0 + 2, T0 + 3);
      expect(db.prepare(`SELECT MAX(version) AS v FROM schema_version`).get(), "正样本:库确实停在 043")
        .toEqual({ v: 43 });
      const cols = (db.prepare(`PRAGMA table_info(queued_client_messages)`).all() as Array<{ name: string }>)
        .map((c) => c.name);
      expect(cols, "正样本:这一列还没有").not.toContain("attempts");
      const indexesBefore = (db.prepare(`PRAGMA index_list(queued_client_messages)`).all() as Array<{ name: string }>)
        .map((i) => i.name).sort();
      const rowsBefore = db.prepare(`SELECT * FROM queued_client_messages ORDER BY id`).all();

      const result = runMigrations(db, { migrationsDir: migrationsDirThrough(44) });
      expect(result.applied).toEqual([44]);

      const after = db.prepare(`SELECT * FROM queued_client_messages ORDER BY id`).all() as Array<Record<string, unknown>>;
      const strip = (r: Record<string, unknown>): Record<string, unknown> => {
        const { attempts: _added, ...old } = r;
        return old;
      };
      expect(after.map(strip), "旧行一行不动(多出来的那一列下面单独比)").toEqual(rowsBefore);
      expect(after.map((r) => r.attempts), "新列一律从 0 起").toEqual([0, 0]);
      expect(
        (db.prepare(`PRAGMA index_list(queued_client_messages)`).all() as Array<{ name: string }>).map((i) => i.name).sort(),
      ).toEqual(indexesBefore);
      expect(db.prepare(`PRAGMA foreign_key_check`).all()).toEqual([]);

      // 幂等:再跑一遍什么都不应用
      expect(runMigrations(db, { migrationsDir: migrationsDirThrough(44) }).applied).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("全新的库:这一列在,`NOT NULL`、缺省 0;迁移文件只有一条加列语句(不重建表 —— 重建才是会静默清空账的那种)", () => {
    const db = openPlatformMemoryDb();
    try {
      const col = (db.prepare(`PRAGMA table_info(queued_client_messages)`).all() as Array<{
        name: string; type: string; notnull: number; dflt_value: string | null;
      }>).find((c) => c.name === "attempts");
      expect(col).toMatchObject({ type: "INTEGER", notnull: 1, dflt_value: "0" });
      const sql = readFileSync(join(MIGRATIONS_DIR, "044_queued_attempts.sql"), "utf8");
      const statements = sql
        .split("\n").filter((l) => l.trim() !== "" && !l.trim().startsWith("--"))
        .join(" ").replace(/\s+/g, " ").trim();
      expect(statements, "只有一条 `ALTER TABLE … ADD COLUMN`").toMatch(/^ALTER TABLE queued_client_messages ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;$/);
      expect(statements).not.toMatch(/DROP TABLE|CREATE TABLE/);
    } finally {
      db.close();
    }
  });
});

describe("④ 删掉的东西不许回来(源码哨兵)", () => {
  /**
   * 只留**代码行**:整行注释(`//` / `/*` / `*` 开头)不算 —— 哨兵问的是「有没有调用」,
   * 而「这里原来是 `ensureSession(...)`」那种历史说明是文档,不是调用。
   */
  const codeLinesOf = (src: string): string =>
    src.split("\n").filter((l) => !/^\s*(\/\/|\/\*|\*)/.test(l)).join("\n");
  const serveSrc = codeLinesOf(readFileSync(new URL("../../src/platform/host/serve.ts", import.meta.url), "utf8"));
  const hubSrc = codeLinesOf(readFileSync(new URL("../../src/platform/transport/hub.ts", import.meta.url), "utf8"));

  it("`<intake>` 字面量退场:没挂项目的对话用它自己的 id 当键(两条这样的对话并存之后,一个共同前缀会让丢弃 / 中断连坐)", () => {
    expect(serveSrc).not.toContain('"<intake>"');
    expect(hubSrc).not.toContain('"<intake>"');
  });

  it("立项不再搬消息、宿主不再自己挑线:`adoptIntakeMessages` / `resolveClientTargetSession` 没有回来", () => {
    expect(serveSrc).not.toContain("adoptIntakeMessages");
    expect(serveSrc).not.toContain("resolveClientTargetSession");
  });

  it("平台通知与排空回合落**项目对话**:`serve.ts` 只经 `ensureMainSession` 取它(按 kind 认,不按「谁最新」)", () => {
    expect(serveSrc).not.toMatch(/\bensureSession\(/);
    expect(serveSrc).not.toContain('findSessionByChannel');
    // 正样本:这条哨兵不是空的 —— 宿主确实在很多处取项目对话(通知 / 排空 / 立项),全走它
    expect((serveSrc.match(/\bensureMainSession\(/g) ?? []).length).toBeGreaterThanOrEqual(10);
  });

  it("排队的任务正文只有一份:排空器与宿主续跑都读 `runtime/queuedTask.ts`", () => {
    const dispatcherSrc = codeLinesOf(
      readFileSync(new URL("../../src/platform/runtime/dispatcher.ts", import.meta.url), "utf8"),
    );
    expect(dispatcherSrc).toContain('renderQueuedClientMessagesTask(db, todo.refs)');
    expect(serveSrc).toContain("renderQueuedClientMessagesTask(db, rows.map((r) => r.id))");
    expect(serveSrc).toContain("renderUserTurnWithQueued(db, leftover.map((r) => r.id), content)");
  });

  it("批 4 删掉的旧读面与过渡形状没有回来:按项目取甲方消息 / 接待读面 / 全局会话索引 / 另开一条 / `ensureSession` 本体", () => {
    const httpSrc = codeLinesOf(
      readFileSync(new URL("../../src/platform/transport/http.ts", import.meta.url), "utf8"),
    );
    for (const gone of [
      '"/api/bm/messages"',                    // 甲方消息按对话读(GET /api/conversations/:id/messages)
      '"/api/intake/',                       // 「接待会话」那三条读面(没挂项目的对话按对话读)
      '"/api/sessions"',                     // 全局会话索引(GET /api/conversations 取代)
      '"/api/projects/:id/sessions", async', // 「另开一条」(新对话取代;只读的 GET 留着)
    ]) {
      expect(httpSrc, gone).not.toContain(gone);
    }
    expect(hubSrc, "`ensureSession` 本体已删(只留 ensureMainSession,按 kind 认)").not.toMatch(/export function ensureSession\(/);
    // 正样本:这条哨兵不是空的 —— 留用的那几条读面确实还在
    expect(httpSrc).toContain('"/api/bm/actions"');
    expect(httpSrc).toContain('"/api/conversations/:id/messages"');
    expect(httpSrc).toContain('app.get("/api/projects/:id/sessions"');
  });
});
