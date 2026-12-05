/**
 * 业务经理那条**跨项目**的流 —— store 这一半的回归(2026-12-05 · 批 1.2)
 *
 * ── 这条流的模型 ────────────────────────────────────────────────
 *
 * 存储没动(每个项目仍各存一条主对话),动的是 `stores/chat.ts` 的语义:`turns` 是
 * 接待 + 全部项目归并成的一条流;`projectId` / `sessionId` 只是**说话的对象**。
 *
 * ── 这一份钉的六件事 ────────────────────────────────────────────
 *
 *   1. **两层怎么合**(`mergeStreamTurns`,纯函数):按 id 归并;已落库那一层在前
 *      (服务端时钟)、本地产生的轮在后(浏览器时钟)—— 两层不按时间混排;乐观轮永不丢。
 *   2. **增量取回**:第一次是最新一页,之后只取「比手上最新那条更新的」;请求发出前
 *      就收口却没被交出来的本地轮才丢,在途时收口的留着。
 *   3. **回执**:乐观轮靠服务端回显换成真 id;回执丢了由超时撤掉并如实说一句。
 *   4. **收口**:只有**可能上甲方通道**的轮落进流(`turnMayReachClient` 是 `channelOf`
 *      的超集 —— 判据仍只有一处,这里用全组合矩阵钉住「超集」)。
 *   5. **翻页**:游标是已落库那一层最旧那条,本地轮再旧也不当游标。
 *   6. **重连对账**:别的项目里在飞的轮也看得见 ⇒ 各按各的运行态收掉过期的那些。
 *
 * 服务端那一半(预筛 / 两个方向的游标)在 `tests/platform/bm-read-faces.test.ts`;
 * 「服务端预筛是前端判据的超集」在 `tests/web/bm-stream-surface.test.ts`。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  BmMessageView, BmMessagesResponse, ConversationKind, MessageOrigin, ProjectLiveView,
  ServerEvent, TriggerTodoKind,
} from "@shared/types/platform";
import * as api from "@/lib/api";
import type { PlatformSocket } from "@/lib/ws";
import { channelContextOf, channelOf, turnMayReachClient } from "@/lib/data";
import {
  OPTIMISTIC_TTL_MS, mainSessionIdOf, mergeStreamTurns, useChatStore, type Turn,
} from "@/stores/chat";

// ⚠️ 必须 mock 掉 `@/lib/api`:store 的取回 / 运行态都走它。工厂里不能引用外层变量。
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    getBmMessages: vi.fn(),
    getProjectLive: vi.fn(),
    getIntakeLive: vi.fn(),
  };
});

const T = 1_700_000_000_000;
const mocked = vi.mocked(api.getBmMessages);

// ── 夹具 ────────────────────────────────────────────────────────

type RowEnv = {
  sessionId?: string;
  projectId?: string | null;
  /** 缺省 = 甲方自己(`null`);给了 `"bm"` 之类就是那个角色说的 */
  agentId?: string | null;
  kind?: BmMessageView["kind"];
  content?: string;
  origin?: MessageOrigin;
  sessionKind?: ConversationKind;
  sessionLabel?: string;
  projectName?: string | null;
};

/** 流读面交出来的一行(`GET /api/bm/messages` 的 `BmMessageView`)。 */
function row(id: string, createdAt: number, env: RowEnv = {}): BmMessageView {
  const projectId = env.projectId === undefined ? "p1" : env.projectId;
  const agentId = env.agentId === undefined ? null : env.agentId;
  const origin: MessageOrigin =
    env.origin ??
    (agentId === null
      ? { source: "turn", trigger: { kind: "user" } }
      : { source: "turn", trigger: { kind: "todo", todoKind: "handover" } });
  return {
    id,
    createdAt,
    projectId,
    sessionId: env.sessionId ?? "s1",
    agentId,
    agentName: null,
    kind: env.kind ?? (agentId === null ? "user" : "assistant"),
    content: env.content ?? `正文 ${id}`,
    origin,
    projectName: projectId === null ? null : (env.projectName ?? "甲项目"),
    sessionLabel: env.sessionLabel ?? "主对话",
    sessionKind: env.sessionKind ?? "project",
  };
}

function turn(id: string, startedAt: number, over: Partial<Turn> = {}): Turn {
  return {
    id,
    startedAt,
    projectId: "p1",
    sessionId: "s1",
    role: "assistant",
    blocks: [{ kind: "text", text: id }],
    endedAt: startedAt,
    isStreaming: false,
    agentId: "bm",
    origin: { source: "turn", trigger: { kind: "user" } },
    ...over,
  };
}

const ids = (): string[] => useChatStore.getState().turns.map((t) => t.id);
const load = (projectId: string | null = null, opts?: { full?: boolean }): Promise<void> =>
  useChatStore.getState().loadBmStream(projectId, opts);
const apply = (e: ServerEvent): void => useChatStore.getState().applyEvent(e);

/** 业务经理的一次回合封套(`message_start`)。 */
function start(
  messageId: string,
  env: { projectId?: string | null; sessionId?: string; agentId?: string | null; todoKind?: TriggerTodoKind },
): ServerEvent {
  const agentId = env.agentId === undefined ? "bm" : env.agentId;
  const projectId = env.projectId === undefined ? "p1" : env.projectId;
  const sessionId = env.sessionId ?? "s1";
  return env.todoKind === undefined
    ? { type: "message_start", messageId, role: "assistant", agentId, projectId, sessionId, source: "turn", trigger: { kind: "user" } }
    : { type: "message_start", messageId, role: "assistant", agentId, projectId, sessionId, source: "turn", trigger: { kind: "todo", todoKind: env.todoKind } };
}

function delta(messageId: string, text: string, projectId: string | null = "p1", sessionId = "s1"): ServerEvent {
  return { type: "delta", projectId, sessionId, messageId, text };
}

function echo(messageId: string, projectId: string | null = "p1", sessionId = "s1"): ServerEvent {
  return {
    type: "message_start", messageId, role: "user", agentId: null,
    projectId, sessionId, source: "turn", trigger: { kind: "user" },
  };
}

/** 一个假 socket —— `delivered` 假扮「这句话到底有没有发出去」。 */
function fakeSocket(delivered = true): PlatformSocket {
  return {
    send: () => delivered,
    sendToProject: () => delivered,
    interrupt: () => delivered,
    getStatus: () => "open",
    onStatus: () => () => undefined,
  } as unknown as PlatformSocket;
}

function liveBody(agentIds: Array<[string, boolean]>, runtime: "host" | "unavailable" = "host"): { live: ProjectLiveView } {
  const body = {
    projectId: "p",
    at: T,
    runtime,
    dispatch: { intervalMs: 10_000, lastRunAgeMs: 1_000, draining: false },
    runningTurns: agentIds.filter(([, running]) => running).length,
    openWorks: 0,
    pendingQuestions: 0,
    agents: agentIds.map(([agentId, running]) => ({
      agentId,
      turn: running ? { trigger: { kind: "user" } } : null,
      currentWorks: [], readyWorks: 0, waitingWorks: 0, todos: [], exhaustedTodos: 0, lastMessage: null,
    })),
  } as unknown as ProjectLiveView;
  // ⚠️ 读面的响应体外面有一层 `{ live }`(与 `api.getProjectLive` 的返回同形)
  return { live: body };
}

beforeEach(() => {
  mocked.mockReset();
  vi.mocked(api.getProjectLive).mockReset();
  vi.mocked(api.getIntakeLive).mockReset();
  useChatStore.getState().reset();
  useChatStore.setState({
    projectId: "p1",
    intakeActive: false,
    sessionId: "s1",
    lastUserEchoId: null,
    lastUserSend: null,
    remoteRunning: null,
    socket: fakeSocket(),
    socketStatus: "open",
  });
});
afterEach(() => {
  vi.useRealTimers();
});

// ── ① 纯函数 ────────────────────────────────────────────────────

describe("① mergeStreamTurns · 两层怎么合", () => {
  it("按 id 归并:incoming 覆盖同一条,其余照留;已落库的在前(服务端时钟)、本地轮在后", () => {
    const rest = [turn("m1", T + 1), turn("m2", T + 2)];
    const held = [
      turn("older_page", T - 500),            // 往回翻出来的更早一页(不在这一页里)
      turn("m2", T + 2, { blocks: [{ kind: "text", text: "旧的半句" }] }), // 同一条 id
      turn("just_settled", T + 900),           // 刚收口的本地轮 —— ⚠️ 本地时钟比服务端**慢**
    ];
    const out = mergeStreamTurns(rest, held);
    expect(out.map((t) => t.id)).toEqual(["older_page", "m1", "m2", "just_settled"]);
    // 同一条 id 用 incoming 那份
    expect(out[2]!.blocks[0]).toEqual({ kind: "text", text: "m2" });
  });

  it("本地轮排在已落库那些之后 —— 浏览器时钟慢 5 分钟也不会把刚说的话排进历史中间", () => {
    const rest = [turn("m1", T), turn("m2", T + 1_000)];
    const local = turn("me", T - 300_000, { localAt: Date.now() });
    expect(mergeStreamTurns(rest, [local]).map((t) => t.id)).toEqual(["m1", "m2", "me"]);
    // 接手之后(REST 交出了同一条 id)⇒ 回到时间轴上它该在的位置
    const taken = mergeStreamTurns([turn("me", T + 2_000)], [local]);
    expect(taken.map((t) => t.id)).toEqual(["me"]);
    expect(taken[0]!.localAt).toBeUndefined();
  });

  it("乐观轮永远不丢(哪怕增量全覆盖也没交出来)—— 它的去留只由回显 / 超时决定", () => {
    const optimistic = turn("u_1", T, { localAt: T, optimistic: true, role: "user", agentId: null });
    const out = mergeStreamTurns([], [optimistic], { scope: null, issuedAt: T + 10_000, exhaustive: true });
    expect(out.map((t) => t.id)).toEqual(["u_1"]);
  });

  it("★ 增量全覆盖:请求发出之前就收口的本地轮没被交出来 ⇒ 丢;在途时收口的 ⇒ 留", () => {
    const issuedAt = 5_000;
    const before = turn("settled_before", 1_000, { localAt: 4_000 });
    const during = turn("settled_during", 9_000, { localAt: 6_000 });
    const coverage = { scope: null, issuedAt, exhaustive: true };
    expect(mergeStreamTurns([], [before, during], coverage).map((t) => t.id)).toEqual(["settled_during"]);
    // 恰好在发出的那一毫秒收口的:落库一定早于快照 ⇒ 也丢
    expect(mergeStreamTurns([], [turn("edge", 1, { localAt: issuedAt })], coverage)).toEqual([]);
  });

  it("不是全覆盖(只取最新一页 / 那一页之后还有更新的)⇒ 什么都不丢;范围外的项目也不丢", () => {
    const local = turn("local", 1_000, { localAt: 1, projectId: "p2" });
    expect(mergeStreamTurns([], [local], { scope: "p1", issuedAt: 9_000, exhaustive: true }).map((t) => t.id))
      .toEqual(["local"]);
    expect(mergeStreamTurns([], [local], { scope: null, issuedAt: 9_000, exhaustive: false })).toHaveLength(1);
  });
});

describe("② turnMayReachClient 是 channelOf 的超集(全组合矩阵)", () => {
  const TODO_KINDS: Array<TriggerTodoKind | undefined> = [
    undefined, "handover", "report_downstream", "resume_client", "answer_client_message",
    "execute_work", "review_work", "rework", "decompose_project",
  ];
  const ORIGINS: MessageOrigin[] = [
    { source: "unknown" },
    { source: "broadcast" },
    { source: "turn", trigger: { kind: "user" } },
    ...TODO_KINDS.filter((k): k is TriggerTodoKind => k !== undefined)
      .map((k): MessageOrigin => ({ source: "turn", trigger: { kind: "todo", todoKind: k } })),
  ];
  const CTXS = [
    channelContextOf({
      agents: [{ id: "bm", role: "business_manager" }, { id: "cw", role: "coding_worker" }],
      roles: [{ role: "business_manager", clientFacing: true }, { role: "coding_worker", clientFacing: false }],
      ready: true, intake: false,
    }),
    channelContextOf({
      agents: [{ id: "bm", role: "business_manager" }, { id: "cw", role: "coding_worker" }],
      roles: [{ role: "business_manager", clientFacing: true }, { role: "coding_worker", clientFacing: false }],
      ready: false, intake: true,
    }),
    channelContextOf({ agents: [], roles: [], ready: false, intake: false }),
    channelContextOf({ agents: [], roles: [], ready: true, intake: true }),
  ];

  it("★ channelOf 判 client 的每一轮,turnMayReachClient 必须也判「有可能」", () => {
    let client = 0;
    let internal = 0;
    let supersetSlack = 0;
    for (const agentId of [null, "bm", "cw"] as const) {
      for (const role of ["user", "assistant", "system"] as const) {
        for (const origin of ORIGINS) {
          for (const text of ["一段话", "[未播报] 内部工作记录"]) {
            const t: Turn = {
              id: "x", startedAt: 1, projectId: "p1", sessionId: "s1", role, agentId, origin,
              blocks: [{ kind: "text", text }],
            };
            for (const ctx of CTXS) {
              const channel = channelOf(t, ctx);
              const may = turnMayReachClient(t);
              if (channel === "client") {
                client += 1;
                expect(may, `client 却说不可能:${JSON.stringify({ agentId, role, origin, text, intake: ctx.intake })}`)
                  .toBe(true);
              } else if (channel === "internal") {
                internal += 1;
                if (may) supersetSlack += 1;
              }
            }
          }
        }
      }
    }
    // 自检:矩阵两边都真的有行,而且超集是**真超集**(不是恒真)
    expect(client).toBeGreaterThan(20);
    expect(internal).toBeGreaterThan(50);
    expect(supersetSlack, "留得比 client 多(说话人那一跳故意不看)").toBeGreaterThan(0);
  });

  it("纯内部的轮一眼判掉:别的角色的待办回合 / 行首 [未播报] 的工作记录 / 内部类别的待办", () => {
    const base: Turn = { ...turn("x", 1), blocks: [{ kind: "text", text: "一段话" }] };
    expect(turnMayReachClient({ ...base, agentId: "cw", origin: { source: "turn", trigger: { kind: "todo", todoKind: "execute_work" } } })).toBe(false);
    expect(turnMayReachClient({ ...base, origin: { source: "turn", trigger: { kind: "todo", todoKind: "rework" } } })).toBe(false);
    expect(turnMayReachClient({
      ...base, origin: { source: "turn", trigger: { kind: "todo", todoKind: "handover" } },
      blocks: [{ kind: "text", text: "[未播报] 评估 1 条" }],
    })).toBe(false);
    // 面向甲方的那几类待办、甲方亲口发起的、播报 ⇒ 有可能
    expect(turnMayReachClient({ ...base, origin: { source: "turn", trigger: { kind: "todo", todoKind: "handover" } } })).toBe(true);
    expect(turnMayReachClient({ ...base, origin: { source: "broadcast" } })).toBe(true);
    expect(turnMayReachClient({ ...base, role: "user", agentId: null })).toBe(true);
  });
});

it("mainSessionIdOf:某个项目的主对话是哪一条;没取回过那个项目 / 只有别的线 ⇒ null", () => {
  const meta = {
    s1: { projectId: "p1", kind: "project" as const, label: "主对话" },
    s2: { projectId: "p1", kind: "delivery" as const, label: "交付说明" },
    s3: { projectId: "p2", kind: "project" as const, label: "主对话" },
  };
  expect(mainSessionIdOf(meta, "p1")).toBe("s1");
  expect(mainSessionIdOf(meta, "p9")).toBeNull();
  expect(mainSessionIdOf({ s2: meta.s2 }, "p1")).toBeNull();
});

// ── ③ 取回 ──────────────────────────────────────────────────────

describe("③ 取回:第一页 / 增量 / 翻页", () => {
  it("第一次是最新一页:每条轮带行自己的项目与会话,标签记进 sessionMeta,游标两端落地", async () => {
    mocked.mockResolvedValue({
      messages: [row("m1", T + 1), row("m2", T + 2, { projectId: "p2", sessionId: "s2", projectName: "乙项目" })],
      more: true,
    });
    await load(null);
    expect(mocked).toHaveBeenCalledTimes(1);
    expect(mocked).toHaveBeenLastCalledWith({ projectId: null, limit: 200 });
    const s = useChatStore.getState();
    expect(s.turns.map((t) => [t.id, t.projectId, t.sessionId])).toEqual([["m1", "p1", "s1"], ["m2", "p2", "s2"]]);
    expect(s.sessionMeta).toEqual({
      s1: { projectId: "p1", kind: "project", label: "主对话" },
      s2: { projectId: "p2", kind: "project", label: "主对话" },
    });
    expect(s.stream).toMatchObject({
      loaded: true, loading: false, error: null, more: true, filterProjectId: null,
      oldest: { at: T + 1, id: "m1" }, newest: { at: T + 2, id: "m2" },
    });
    expect(s.turns.every((t) => t.localAt === undefined), "已落库的行不是本地轮").toBe(true);
  });

  it("★ 第二次起是增量:只取比手上最新那条更新的(after 游标);按 id 归并,更早那一端不动", async () => {
    mocked.mockResolvedValueOnce({ messages: [row("m1", T + 1), row("m2", T + 2)], more: true });
    await load(null);
    // 期间别的项目收口了一轮(本地轮;id 与稍后 REST 交出来的是同一个)
    useChatStore.setState((s) => ({
      turns: [...s.turns, turn("m3", Date.now(), { localAt: Date.now(), projectId: "p2", sessionId: "s2" })],
    }));
    mocked.mockResolvedValueOnce({ messages: [row("m3", T + 3, { projectId: "p2", sessionId: "s2" }), row("m4", T + 4)], more: false });
    await load(null);
    expect(mocked).toHaveBeenLastCalledWith({ projectId: null, limit: 200, after: { at: T + 2, id: "m2" } });
    const s = useChatStore.getState();
    expect(s.turns.map((t) => t.id)).toEqual(["m1", "m2", "m3", "m4"]);
    expect(s.turns.find((t) => t.id === "m3")?.localAt, "被已落库那一份接手 ⇒ 不再是本地轮").toBeUndefined();
    expect(s.stream.oldest, "更早那一端不动").toEqual({ at: T + 1, id: "m1" });
    expect(s.stream.more, "「还有没有更早」沿用上次的答案").toBe(true);
    expect(s.stream.newest).toEqual({ at: T + 4, id: "m4" });
  });

  it("★ 增量取回时:请求发出之前就收口、却没被交出来的本地轮丢掉;在途时收口的留着", async () => {
    mocked.mockResolvedValueOnce({ messages: [row("m1", T + 1)], more: false });
    await load(null);
    const now = Date.now();
    useChatStore.setState((s) => ({
      turns: [
        ...s.turns,
        // 中途接上来的连接里由 tool_start 建出来的轮:封套没到 ⇒ 收口时留了下来,
        // 而它在库里其实是一个内部回合(预筛不交它)
        turn("junk", now - 5_000, { localAt: now - 5_000, agentId: "cw", origin: { source: "unknown" } }),
        turn("fresh", now - 1_000, { localAt: now + 60_000 }),
      ],
    }));
    mocked.mockResolvedValueOnce({ messages: [], more: false });
    await load(null);
    expect(ids()).toEqual(["m1", "fresh"]);
  });

  it("过滤之下,别的项目里收口的本地轮不在这一页的范围里 ⇒ 不丢", async () => {
    mocked.mockResolvedValueOnce({ messages: [row("m1", T + 1)], more: false });
    await load("p1");
    useChatStore.setState((s) => ({
      turns: [...s.turns, turn("other", Date.now(), { localAt: Date.now() - 10_000, projectId: "p2", origin: { source: "unknown" } })],
    }));
    mocked.mockResolvedValueOnce({ messages: [], more: false });
    await load("p1");
    expect(ids()).toEqual(["m1", "other"]);
  });

  it("换了过滤 ⇒ 清空再取第一页,只取那个项目;点名整页(full)也取第一页", async () => {
    mocked.mockResolvedValue({ messages: [row("m1", T + 1)], more: false });
    await load(null);
    await load("p2");
    expect(mocked).toHaveBeenLastCalledWith({ projectId: "p2", limit: 200 });
    expect(useChatStore.getState().stream.filterProjectId).toBe("p2");
    mocked.mockClear();
    await load("p2", { full: true });
    expect(mocked).toHaveBeenLastCalledWith({ projectId: "p2", limit: 200 });
  });

  it("增量攒得比一页还多(断得久 + 那边一直在出活)⇒ 接着从新的游标往后取;没覆盖完之前不丢本地轮", async () => {
    mocked.mockResolvedValueOnce({ messages: [row("m1", T + 1)], more: false });
    await load(null);
    useChatStore.setState((s) => ({ turns: [...s.turns, turn("junk", Date.now(), { localAt: Date.now() - 9_000, agentId: "cw", origin: { source: "unknown" } })] }));
    // 第二轮卡住不回 —— 为了看清**第一轮之后那一刻**的状态
    let release!: (r: BmMessagesResponse) => void;
    mocked
      .mockResolvedValueOnce({ messages: [row("m2", T + 2)], more: true })
      .mockReturnValueOnce(new Promise<BmMessagesResponse>((resolve) => { release = resolve; }));
    const pending = load(null);
    await vi.waitFor(() => expect(mocked).toHaveBeenCalledTimes(3));
    expect(mocked).toHaveBeenNthCalledWith(3, { projectId: null, limit: 200, after: { at: T + 2, id: "m2" } });
    // 第一轮「之后还有更新的」⇒ 它还没覆盖到最新 ⇒ 这一刻**不许**对账本地轮
    // (它可能就在下一页里;提前丢掉 = 屏幕上闪没一下再回来)
    expect(ids()).toEqual(["m1", "m2", "junk"]);
    release({ messages: [row("m3", T + 3)], more: false });
    await pending;
    expect(ids()).toEqual(["m1", "m2", "m3"]);
  });

  it("取回失败 ⇒ 手上那一份照常显示,只记一句失败;取回过的事实不退回成「没有」", async () => {
    mocked.mockResolvedValueOnce({ messages: [row("m1", T + 1)], more: true });
    await load(null);
    mocked.mockRejectedValueOnce(new Error("连接被拒"));
    await load(null);
    const s = useChatStore.getState();
    expect(ids()).toEqual(["m1"]);
    expect(s.stream).toMatchObject({ loaded: true, loading: false, error: "连接被拒", more: true });
  });

  it("两次重取交叠:先发出、后回来的那一份作废(晚到的旧响应不许覆盖新的)", async () => {
    let release!: (r: BmMessagesResponse) => void;
    mocked.mockReturnValueOnce(new Promise<BmMessagesResponse>((resolve) => { release = resolve; }));
    const slow = load(null);
    mocked.mockResolvedValueOnce({ messages: [row("new", T + 9)], more: false });
    await load(null);
    release({ messages: [row("old", T + 1)], more: false });
    await slow;
    expect(ids()).toEqual(["new"]);
    expect(useChatStore.getState().stream.newest).toEqual({ at: T + 9, id: "new" });
  });

  it("★ 加载更早:游标是**已落库**的最旧那条(本地轮再旧也不当游标);更早的一页接在最前面", async () => {
    mocked.mockResolvedValueOnce({ messages: [row("m3", T + 3), row("m4", T + 4)], more: true });
    await load(null);
    useChatStore.setState((s) => ({ turns: [...s.turns, turn("local", T - 9_999, { localAt: T })] }));
    mocked.mockResolvedValueOnce({ messages: [row("m1", T + 1), row("m2", T + 2)], more: false });
    await useChatStore.getState().loadOlderBmStream();
    expect(mocked).toHaveBeenLastCalledWith({ projectId: null, limit: 200, before: { at: T + 3, id: "m3" } });
    const s = useChatStore.getState();
    expect(s.turns.map((t) => t.id)).toEqual(["m1", "m2", "m3", "m4", "local"]);
    expect(s.stream).toMatchObject({ oldest: { at: T + 1, id: "m1" }, newest: { at: T + 4, id: "m4" }, more: false, loadingMore: false });
    // 翻到头了 ⇒ 再点不发请求
    mocked.mockClear();
    await useChatStore.getState().loadOlderBmStream();
    expect(mocked).not.toHaveBeenCalled();
  });

  it("reset 之后手上什么都没有 ⇒ 下一次取回是第一页(不许带着旧游标去增量)", async () => {
    mocked.mockResolvedValue({ messages: [row("m1", T + 1)], more: false });
    await load(null);
    useChatStore.getState().reset();
    mocked.mockClear();
    await load(null);
    expect(mocked).toHaveBeenLastCalledWith({ projectId: null, limit: 200 });
    expect(ids()).toEqual(["m1"]);
  });

  it("翻页失败 ⇒ 记一句失败,手上那一份与游标都不动,可以再点", async () => {
    mocked.mockResolvedValueOnce({ messages: [row("m3", T + 3)], more: true });
    await load(null);
    mocked.mockRejectedValueOnce(new Error("超时"));
    await useChatStore.getState().loadOlderBmStream();
    expect(useChatStore.getState().stream).toMatchObject({ more: true, loadingMore: false, olderError: "超时", oldest: { at: T + 3, id: "m3" } });
  });
});

// ── ④ 回执 ──────────────────────────────────────────────────────

describe("④ 发一句话与它的回执", () => {
  async function ready(): Promise<void> {
    mocked.mockResolvedValue({ messages: [row("m1", T + 1)], more: false });
    await load(null);
    mocked.mockClear();
  }

  it("★ 乐观上屏的是本地轮(排在最后);回显一到换成真 id,发送记录随之清掉", async () => {
    await ready();
    expect(useChatStore.getState().sendMessage("帮我看看")).toBe(true);
    const optimistic = useChatStore.getState().turns.find((t) => t.optimistic === true);
    expect(optimistic).toMatchObject({
      projectId: "p1", sessionId: "s1", role: "user", agentId: null,
      blocks: [{ kind: "text", text: "帮我看看" }],
    });
    expect(optimistic?.localAt).toBeTypeOf("number");
    expect(useChatStore.getState().turns.at(-1)?.id).toBe(optimistic?.id);

    apply(echo("m_real"));
    const s = useChatStore.getState();
    expect(s.turns.map((t) => t.id)).toEqual(["m1", "m_real"]);
    expect(s.turns[1]).toMatchObject({ projectId: "p1", sessionId: "s1" });
    expect(s.turns[1]?.optimistic).toBeUndefined();
    expect(s.turns[1]?.localAt, "还是本地轮(增量取回会按 id 接手它)").toBe(optimistic?.localAt);
    expect(s.lastUserSend).toBeNull();
  });

  it("增量取回抢在回显前面把那一句带回来了 ⇒ 回显只去掉乐观那一份,不出现两条", async () => {
    await ready();
    useChatStore.getState().sendMessage("帮我看看");
    mocked.mockResolvedValueOnce({
      messages: [row("m_real", T + 5, { content: "帮我看看" })], more: false,
    });
    await load(null);
    expect(useChatStore.getState().turns.filter((t) => t.optimistic === true)).toHaveLength(1);
    apply(echo("m_real"));
    expect(ids()).toEqual(["m1", "m_real"]);
    // 留的是**已落库**那一份(服务端时钟、排在它该在的位置),不是本地那条换了 id 的
    const kept = useChatStore.getState().turns[1]!;
    expect(kept.localAt).toBeUndefined();
    expect(kept.startedAt).toBe(T + 5);
  });

  it("接待会话里:不带 sessionId、不乐观上屏;回显到了用发送时记下的原文补出轮(本地轮)", async () => {
    await ready();
    useChatStore.setState({ intakeActive: true, projectId: null, sessionId: null });
    expect(useChatStore.getState().sendMessage("想做个项目")).toBe(true);
    expect(useChatStore.getState().turns).toHaveLength(1);
    apply(echo("i_real", null, "s_intake"));
    const s = useChatStore.getState();
    expect(s.turns.map((t) => [t.id, t.projectId, t.sessionId])).toEqual([["m1", "p1", "s1"], ["i_real", null, "s_intake"]]);
    expect(s.turns[1]).toMatchObject({ role: "user", blocks: [{ kind: "text", text: "想做个项目" }] });
    expect(s.turns[1]?.optimistic, "不是乐观轮(它是回显补出来的)").toBeUndefined();
    expect(s.turns[1]?.localAt).toBeTypeOf("number");
    expect(s.lastUserSend).toBeNull();
  });

  it("★ 回执超时:过了 TTL 回显还没到 ⇒ 撤掉乐观轮并如实说一句(不让它冒充「已经发出去了」)", async () => {
    vi.useFakeTimers();
    await ready();
    useChatStore.getState().sendMessage("帮我看看");
    vi.advanceTimersByTime(OPTIMISTIC_TTL_MS - 1);
    expect(useChatStore.getState().turns.some((t) => t.optimistic === true)).toBe(true);
    vi.advanceTimersByTime(1);
    const s = useChatStore.getState();
    expect(ids()).toEqual(["m1"]);
    expect(s.error).toMatchObject({ code: "send_unconfirmed" });
    expect(s.error?.message).toContain("没发出去");
  });

  it("回执超时时已经有别的错误占着那一格 ⇒ 不顶掉它(服务端自己给的拒收理由更要紧)", async () => {
    vi.useFakeTimers();
    await ready();
    useChatStore.getState().sendMessage("这句话会被拒");
    apply({ type: "error", projectId: "p1", error: { code: "project_closed", message: "项目已收口" } });
    vi.advanceTimersByTime(OPTIMISTIC_TTL_MS);
    expect(ids()).toEqual(["m1"]);
    expect(useChatStore.getState().error).toMatchObject({ code: "project_closed" });
  });

  it("回执到过之后再过 TTL ⇒ 什么都不发生(超时已经清掉)", async () => {
    vi.useFakeTimers();
    await ready();
    useChatStore.getState().sendMessage("帮我看看");
    apply(echo("m_real"));
    vi.advanceTimersByTime(OPTIMISTIC_TTL_MS * 2);
    expect(ids()).toEqual(["m1", "m_real"]);
    expect(useChatStore.getState().error).toBeNull();
  });

  it("没发出去(socket 回 false)⇒ 乐观轮当场撤掉,超时到点也不再响", async () => {
    vi.useFakeTimers();
    await ready();
    useChatStore.setState({ socket: fakeSocket(false) });
    expect(useChatStore.getState().sendMessage("帮我看看")).toBe(false);
    expect(useChatStore.getState().turns).toHaveLength(1);
    vi.advanceTimersByTime(OPTIMISTIC_TTL_MS);
    expect(useChatStore.getState().error).toMatchObject({ code: "socket_disconnected" });
  });

  it("别的页签发来的一句话(本页签没有发送记录)⇒ 回显只触发一次增量取回", async () => {
    await ready();
    mocked.mockResolvedValue({ messages: [], more: false });
    apply(echo("from_other_tab"));
    expect(mocked).toHaveBeenCalledTimes(1);
    expect(mocked).toHaveBeenLastCalledWith({ projectId: null, limit: 200, after: { at: T + 1, id: "m1" } });
    expect(ids()).toEqual(["m1"]);
  });
});

// ── ⑤ 收口 ──────────────────────────────────────────────────────

describe("⑤ 回合收口:哪些轮落进流", () => {
  it("★ 只有**可能上甲方通道**的轮落进流(本地轮);纯内部的轮收口即出表;别的项目的在飞轮不动", async () => {
    mocked.mockResolvedValue({ messages: [], more: false });
    await load(null);
    mocked.mockClear();
    // 这几条线本页签都见过(标签取回过)⇒ 收口那一步不该为「补线名」去重取
    useChatStore.setState({
      sessionMeta: {
        s1: { projectId: "p1", kind: "project", label: "主对话" },
        s_p2: { projectId: "p2", kind: "project", label: "主对话" },
      },
    });
    apply(start("a1", {}));
    apply(delta("a1", "给甲方的答复"));
    apply(start("w1", { agentId: "cw", sessionId: "s_internal", todoKind: "execute_work" }));
    apply(start("b2", { todoKind: "rework" }));
    apply(start("h3", { todoKind: "handover" }));
    apply(delta("h3", "[未播报] 评估 1 条"));
    apply(start("x1", { projectId: "p2", sessionId: "s_p2" }));
    expect(useChatStore.getState().inFlightOrder).toEqual(["a1", "w1", "b2", "h3", "x1"]);

    apply({ type: "agent_end", projectId: "p1", sessionId: "s1", ts: T });
    const s = useChatStore.getState();
    expect(s.turns.map((t) => t.id)).toEqual(["a1"]);
    expect(s.turns[0]).toMatchObject({
      projectId: "p1", sessionId: "s1", isStreaming: false, blocks: [{ kind: "text", text: "给甲方的答复" }],
    });
    expect(s.turns[0]?.localAt).toBeTypeOf("number");
    expect(s.inFlightOrder, "别的项目还在飞").toEqual(["x1"]);
    expect(s.status).toBe("streaming");
    // 没取回新东西(没有没见过的线)⇒ 不触发重取
    expect(mocked).not.toHaveBeenCalled();
  });

  it("收口时流里已经有同一条 id(增量取回抢在收口前面)⇒ 留已落库那一份", async () => {
    mocked.mockResolvedValue({ messages: [row("a1", T + 5, { agentId: "bm" })], more: false });
    await load(null);
    apply(start("a1", {}));
    apply(delta("a1", "给甲方的答复"));
    apply({ type: "agent_end", projectId: "p1", sessionId: "s1", ts: T });
    const s = useChatStore.getState();
    expect(s.turns).toHaveLength(1);
    expect(s.turns[0]).toMatchObject({ id: "a1", startedAt: T + 5 });
    expect(s.turns[0]?.localAt).toBeUndefined();
  });

  it("★ 一条没见过的线开始说话(多半是刚开的交付线)⇒ 增量取回一次把线名补上;纯内部的线不触发", async () => {
    mocked.mockResolvedValue({ messages: [row("m1", T + 1)], more: false });
    await load(null);
    mocked.mockClear();
    mocked.mockResolvedValue({
      messages: [row("m1", T + 1), row("d1", T + 2, { sessionId: "s_deliver", sessionKind: "delivery", sessionLabel: "《交付说明》" })],
      more: false,
    });
    apply(start("d0", { sessionId: "s_deliver", todoKind: "handover" }));
    await vi.waitFor(() => expect(useChatStore.getState().sessionMeta.s_deliver).toBeDefined());
    expect(useChatStore.getState().sessionMeta.s_deliver).toEqual({
      projectId: "p1", kind: "delivery", label: "《交付说明》",
    });

    mocked.mockClear();
    apply(start("w1", { agentId: "cw", sessionId: "s_internal", todoKind: "execute_work" }));
    expect(mocked).not.toHaveBeenCalled();
  });
});

// ── ⑥ 立项与重连 ─────────────────────────────────────────────────

describe("⑥ 立项 / 重连之后", () => {
  it("立项:接待的消息被搬进了新项目(id 不变、坐标变了)⇒ 整页重取 —— 增量看不见被改过的行", async () => {
    mocked.mockResolvedValue({ messages: [row("i1", T + 1, { projectId: null })], more: false });
    useChatStore.setState({ intakeActive: true, projectId: null, sessionId: null });
    await load(null);
    mocked.mockClear();
    apply({ type: "project_opened", projectId: "p_new", name: "新项目" });
    expect(mocked).toHaveBeenCalledTimes(1);
    expect(mocked).toHaveBeenLastCalledWith({ projectId: null, limit: 200 });
  });

  it("★ 重连对账:说话对象那个上下文 + 别的项目里在飞的轮,各按各的运行态收掉过期的;读不到的那一段不动", async () => {
    // 手上已经有已落库的行(游标在)—— 这样才看得出重连后是「整页」而不是「增量」
    mocked.mockResolvedValue({ messages: [row("m1", T + 1)], more: false });
    await load(null);
    mocked.mockClear();
    apply(start("a1", {}));
    apply(start("b1", { agentId: "cw", projectId: "p2", sessionId: "s_p2", todoKind: "execute_work" }));
    apply(start("c1", { projectId: "p3", sessionId: "s_p3" }));
    useChatStore.setState({ currentTurn: useChatStore.getState().inFlight.a1 ?? null });
    vi.mocked(api.getProjectLive).mockImplementation(async (id: string) => {
      if (id === "p1") return liveBody([["bm", false]]);
      if (id === "p2") return liveBody([["cw", false]]);
      return liveBody([], "unavailable");
    });

    await useChatStore.getState().resyncAfterReconnect();
    const s = useChatStore.getState();
    expect(s.inFlightOrder, "p1 / p2 的都过期了;p3 读不到 ⇒ 不动").toEqual(["c1"]);
    expect(s.currentTurn?.id, "兼容指针指向的轮被收掉 ⇒ 交接给还活着的那一轮").toBe("c1");
    expect(s.status, "还有一轮在飞").toBe("streaming");
    expect(mocked, "整页重取(不带 after)").toHaveBeenCalledWith({ projectId: null, limit: 200 });
  });

  it("说话对象那个上下文的运行态读不到 ⇒ 它在飞的轮一条都不清(读不到的时候「清掉」就是在瞎猜)", async () => {
    mocked.mockResolvedValue({ messages: [], more: false });
    await load(null);
    apply(start("a1", {}));
    vi.mocked(api.getProjectLive).mockResolvedValue(liveBody([["bm", false]], "unavailable"));
    await useChatStore.getState().resyncAfterReconnect();
    expect(useChatStore.getState().inFlightOrder).toEqual(["a1"]);
  });
});
