/**
 * 对话消息流(**单条对话**)—— 对话域 store 的回归
 *
 * ── 这一份从哪来(2026-12-06 · 领域模型重构批 4)──────────────────
 * 前身是 `tests/web/bm-stream.test.ts`(2026-12-05 · 批 1.2):那一版钉的是「业务经理跨项目的
 * 一条流」——`turns` 是没挂项目的对话 + 全部项目归并成的一条流,`projectId` / `sessionId` 只是说话的对象。
 * 批 4 起业务经理页 = **对话历史 + 单条对话**:`turns` 只是当前打开的那条对话的消息,
 * 「当前」只有一样(`conversationId`)。**判据一条条迁过来,只换键**:
 *
 *   1. **两层怎么合**(`mergeStreamTurns`,纯函数):按 id 归并;已落库那一层在前
 *      (服务端时钟)、本地产生的轮在后(浏览器时钟)—— 两层不按时间混排;乐观轮永不丢。
 *      (「范围」`scope` 随跨项目过滤退场 —— 一条对话里没有「别的项目的那一页」。)
 *   2. **增量取回**:第一次是最新一页,之后只取「比手上最新那条更新的」;请求发出前
 *      就收口却没被交出来的本地轮才丢,在途时收口的留着。
 *   3. **回执**:乐观轮靠服务端回显换成真 id;回执丢了由超时撤掉并如实说一句;
 *      **新对话草稿**(`conversationId: null`)不乐观上屏,回显带着服务端新建的 id 回来时落成。
 *   4. **收口**:只有**可能上甲方通道**的轮落进流(`turnMayReachClient` 是 `channelOf`
 *      的超集 —— 判据仍只有一处,这里用全组合矩阵钉住「超集」);**收口按对话**
 *      (`agent_end` 的 `sessionId`):别的对话的在飞轮一条都不动。
 *   5. **翻页**:游标是已落库那一层最旧那条,本地轮再旧也不当游标。
 *   6. **重连对账**:当前这条对话 + 别的对话里在飞的轮,各按各的运行态收掉过期的。
 *
 * ── 随「跨项目的流」退役的(2026-12-06)──────────────────────────
 *   · `mainSessionIdOf`(某个项目的主对话是哪一条)—— 「某个项目的项目对话是哪一条」现在
 *     读对话列表(`entities/conversations.ts` 的 `projectConversationIdOf`,
 *     回归 tests/web/conversations-entity.test.ts);
 *   · 「过滤之下别的项目里收口的本地轮不丢」—— `turns` 里不再有别的项目的轮;
 *   · 「立项:没挂项目的对话的消息被搬进了新项目 ⇒ 整页重取」—— 立项**不再搬消息**(这条对话自己变成
 *     项目对话;回归 tests/web/context-pointer-hygiene.test.ts)。
 *
 * 服务端那一半(预筛 / 两个方向的游标)在 `tests/platform/bm-read-faces.test.ts`;
 * 「服务端预筛是前端判据的超集」在 `tests/web/conversation-stream-surface.test.ts`。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  BmMessageView, ConversationMessagesResponse, MessageOrigin, ProjectLiveView,
  ServerEvent, TriggerTodoKind,
} from "@shared/types/platform";
import * as api from "@/lib/api";
import { channelContextOf, channelOf, turnMayReachClient } from "@/lib/data";
import { resyncAfterReconnect } from "@/stores/events";
import { applyEvent } from "@/stores/events";
import {
  INITIAL_STREAM, OPTIMISTIC_TTL_MS, mergeStreamTurns, useConversationsStore, type Turn,
} from "@/stores/conversations";
import {
  attachFakeSocket, conversationLive, fixtureConversationRow, openFixtureConversation, resetStores,
} from "./_store";

// ⚠️ 必须 mock 掉 `@/lib/api`:store 的取回 / 运行态 / 历史列表都走它。工厂里不能引用外层变量。
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    getConversationMessages: vi.fn(),
    getProjectLive: vi.fn(),
    getConversationLive: vi.fn(),
    listConversations: vi.fn(),
  };
});

const T = 1_700_000_000_000;
/** 此刻打开的这条对话(挂在 P 上)。 */
const C = "s1";
const P = "p1";
const mocked = vi.mocked(api.getConversationMessages);

// ── 夹具 ────────────────────────────────────────────────────────

type RowEnv = {
  sessionId?: string;
  projectId?: string | null;
  /** 缺省 = 甲方自己(`null`);给了 `"bm"` 之类就是那个角色说的 */
  agentId?: string | null;
  kind?: BmMessageView["kind"];
  content?: string;
  origin?: MessageOrigin;
};

/** 单条对话读面交出来的一行(`GET /api/conversations/:id/messages` 的 `BmMessageView`)。 */
function row(id: string, createdAt: number, env: RowEnv = {}): BmMessageView {
  const projectId = env.projectId === undefined ? P : env.projectId;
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
    sessionId: env.sessionId ?? C,
    agentId,
    agentName: null,
    kind: env.kind ?? (agentId === null ? "user" : "assistant"),
    content: env.content ?? `正文 ${id}`,
    origin,
    projectName: projectId === null ? null : "甲项目",
    sessionLabel: "甲项目",
    sessionKind: "project",
  };
}

/**
 * 读面的一页:`{ conversation, messages, more }`。坐标以 `conversation` 那一句为准
 * (`conversationHead` 缺省 = 打开的这条对话挂在 P 上)。
 */
function page(
  messages: BmMessageView[],
  more: boolean,
  conversationHead?: ConversationMessagesResponse["conversation"],
): ConversationMessagesResponse {
  return {
    conversation: conversationHead ?? { id: C, kind: "project", projectId: P, archivedAt: null, title: "甲项目" },
    messages,
    more,
  };
}

function turn(id: string, startedAt: number, over: Partial<Turn> = {}): Turn {
  return {
    id,
    startedAt,
    projectId: P,
    sessionId: C,
    role: "assistant",
    blocks: [{ kind: "text", text: id }],
    endedAt: startedAt,
    isStreaming: false,
    agentId: "bm",
    origin: { source: "turn", trigger: { kind: "user" } },
    ...over,
  };
}

const ids = (): string[] => useConversationsStore.getState().turns.map((t) => t.id);
const load = (opts?: { full?: boolean }): Promise<void> =>
  useConversationsStore.getState().loadConversation(opts);
const apply = (e: ServerEvent): void => applyEvent(e);

/** 业务经理的一次回合封套(`message_start`)。 */
function start(
  messageId: string,
  env: { projectId?: string | null; sessionId?: string; agentId?: string | null; todoKind?: TriggerTodoKind },
): ServerEvent {
  const agentId = env.agentId === undefined ? "bm" : env.agentId;
  const projectId = env.projectId === undefined ? P : env.projectId;
  const sessionId = env.sessionId ?? C;
  return env.todoKind === undefined
    ? { type: "message_start", messageId, role: "assistant", agentId, projectId, sessionId, source: "turn", trigger: { kind: "user" } }
    : { type: "message_start", messageId, role: "assistant", agentId, projectId, sessionId, source: "turn", trigger: { kind: "todo", todoKind: env.todoKind } };
}

function delta(messageId: string, text: string, projectId: string | null = P, sessionId = C): ServerEvent {
  return { type: "delta", projectId, sessionId, messageId, text };
}

function echo(messageId: string, projectId: string | null = P, sessionId = C): ServerEvent {
  return {
    type: "message_start", messageId, role: "user", agentId: null,
    projectId, sessionId, source: "turn", trigger: { kind: "user" },
  };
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
  vi.mocked(api.getConversationLive).mockReset();
  // 历史列表:缺省空答(对账收尾、草稿落成都会顺手重拉它 —— 不让无关失败带进用例)
  vi.mocked(api.listConversations).mockReset();
  vi.mocked(api.listConversations).mockResolvedValue([]);
  resetStores();
  openFixtureConversation({ id: C, projectId: P });
  attachFakeSocket();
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
    const out = mergeStreamTurns([], [optimistic], { issuedAt: T + 10_000, exhaustive: true });
    expect(out.map((t) => t.id)).toEqual(["u_1"]);
  });

  it("★ 增量全覆盖:请求发出之前就收口的本地轮没被交出来 ⇒ 丢;在途时收口的 ⇒ 留", () => {
    const issuedAt = 5_000;
    const before = turn("settled_before", 1_000, { localAt: 4_000 });
    const during = turn("settled_during", 9_000, { localAt: 6_000 });
    const coverage = { issuedAt, exhaustive: true };
    expect(mergeStreamTurns([], [before, during], coverage).map((t) => t.id)).toEqual(["settled_during"]);
    // 恰好在发出的那一毫秒收口的:落库一定早于快照 ⇒ 也丢
    expect(mergeStreamTurns([], [turn("edge", 1, { localAt: issuedAt })], coverage)).toEqual([]);
  });

  it("不是全覆盖(只取最新一页 / 那一页之后还有更新的)⇒ 什么都不丢", () => {
    const local = turn("local", 1_000, { localAt: 1 });
    expect(mergeStreamTurns([], [local], { issuedAt: 9_000, exhaustive: false })).toHaveLength(1);
    // 只取最新一页(第一页)连 coverage 都不带
    expect(mergeStreamTurns([], [local]).map((t) => t.id)).toEqual(["local"]);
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

// ── ③ 取回 ──────────────────────────────────────────────────────

describe("③ 取回:第一页 / 增量 / 翻页", () => {
  it("第一次是最新一页:每条轮的坐标取自读面那一句(conversation),游标两端落地", async () => {
    // ⚠️ 行上的 `projectId` 故意给一个过期的值 —— 轮的坐标**不逐行猜**,以 `conversation` 为准
    mocked.mockResolvedValue(page([row("m1", T + 1, { projectId: "过期值" }), row("m2", T + 2)], true));
    await load();
    expect(mocked).toHaveBeenCalledTimes(1);
    expect(mocked).toHaveBeenLastCalledWith(C, { limit: 200 });
    const s = useConversationsStore.getState();
    expect(s.turns.map((t) => [t.id, t.projectId, t.sessionId])).toEqual([["m1", P, C], ["m2", P, C]]);
    // 这条对话的坐标(页头标题、挂的项目)也从那一句来
    expect(s.meta).toEqual({ kind: "project", projectId: P, archivedAt: null, title: "甲项目" });
    expect(s.stream).toMatchObject({
      loaded: true, loading: false, error: null, more: true,
      oldest: { at: T + 1, id: "m1" }, newest: { at: T + 2, id: "m2" },
    });
    expect(s.turns.every((t) => t.localAt === undefined), "已落库的行不是本地轮").toBe(true);
  });

  it("★ 第二次起是增量:只取比手上最新那条更新的(after 游标);按 id 归并,更早那一端不动", async () => {
    mocked.mockResolvedValueOnce(page([row("m1", T + 1), row("m2", T + 2)], true));
    await load();
    // 期间这条对话收口了一轮(本地轮;id 与稍后 REST 交出来的是同一个)
    useConversationsStore.setState((s) => ({
      turns: [...s.turns, turn("m3", Date.now(), { localAt: Date.now() })],
    }));
    mocked.mockResolvedValueOnce(page([row("m3", T + 3), row("m4", T + 4)], false));
    await load();
    expect(mocked).toHaveBeenLastCalledWith(C, { limit: 200, after: { at: T + 2, id: "m2" } });
    const s = useConversationsStore.getState();
    expect(s.turns.map((t) => t.id)).toEqual(["m1", "m2", "m3", "m4"]);
    expect(s.turns.find((t) => t.id === "m3")?.localAt, "被已落库那一份接手 ⇒ 不再是本地轮").toBeUndefined();
    expect(s.stream.oldest, "更早那一端不动").toEqual({ at: T + 1, id: "m1" });
    expect(s.stream.more, "「还有没有更早」沿用上次的答案").toBe(true);
    expect(s.stream.newest).toEqual({ at: T + 4, id: "m4" });
  });

  it("★ 增量取回时:请求发出之前就收口、却没被交出来的本地轮丢掉;在途时收口的留着", async () => {
    mocked.mockResolvedValueOnce(page([row("m1", T + 1)], false));
    await load();
    const now = Date.now();
    useConversationsStore.setState((s) => ({
      turns: [
        ...s.turns,
        // 中途接上来的连接里由 tool_start 建出来的轮:封套没到 ⇒ 收口时留了下来,
        // 而它在库里其实是一个内部回合(预筛不交它)
        turn("junk", now - 5_000, { localAt: now - 5_000, agentId: "cw", origin: { source: "unknown" } }),
        turn("fresh", now - 1_000, { localAt: now + 60_000 }),
      ],
    }));
    mocked.mockResolvedValueOnce(page([], false));
    await load();
    expect(ids()).toEqual(["m1", "fresh"]);
  });

  it("换了一条对话 ⇒ 清空再取第一页,只取那条对话;点名整页(full)也取第一页", async () => {
    mocked.mockResolvedValue(page([row("m1", T + 1)], false));
    await load();
    // 换到一条没挂项目的对话:坐标以它的读面那一句为准
    const free = { id: "s2", kind: "open" as const, projectId: null, archivedAt: null, title: "随便聊聊" };
    mocked.mockResolvedValue(page([row("n1", T + 5, { projectId: null, sessionId: "s2" })], false, free));
    await useConversationsStore.getState().openConversation("s2");
    expect(mocked).toHaveBeenLastCalledWith("s2", { limit: 200 });
    const s = useConversationsStore.getState();
    expect(s.conversationId).toBe("s2");
    expect(s.turns.map((t) => [t.id, t.projectId, t.sessionId])).toEqual([["n1", null, "s2"]]);
    expect(s.meta).toEqual({ kind: "open", projectId: null, archivedAt: null, title: "随便聊聊" });
    mocked.mockClear();
    await load({ full: true });
    expect(mocked).toHaveBeenLastCalledWith("s2", { limit: 200 });
  });

  it("★ 换了一条对话之后,上一条那次在途的取回回来 ⇒ 作废(不写进这一条,也不动这一条的游标)", async () => {
    let release!: (r: ConversationMessagesResponse) => void;
    const stale = new Promise<ConversationMessagesResponse>((resolve) => { release = resolve; });
    mocked.mockImplementation(async (id: string) =>
      id === C ? stale : page([row("n1", T + 9, { projectId: null, sessionId: "s2" })], false,
        { id: "s2", kind: "open", projectId: null, archivedAt: null, title: null }));
    void load(); // s1 的第一次取回,卡在路上
    await useConversationsStore.getState().openConversation("s2");
    release(page([row("old", T + 1)], false));
    await stale;
    await Promise.resolve();
    const s = useConversationsStore.getState();
    expect(s.turns.map((t) => t.id)).toEqual(["n1"]);
    expect(s.stream).toMatchObject({
      loaded: true, loading: false, newest: { at: T + 9, id: "n1" }, oldest: { at: T + 9, id: "n1" },
    });
    expect(s.meta?.projectId).toBeNull();
  });

  it("★ 换了一条对话之后,上一条那次在途的取回回来(切到的是「新对话」草稿)⇒ 同样作废(草稿里不许出现上一条的消息)", async () => {
    // 点「新对话」这条路**不取数**(没有可取的东西)⇒ 没有新的请求序号把旧那次作废 ——
    // 挡住它的只有「这一份是不是当前这条对话的」那一句
    let release!: (r: ConversationMessagesResponse) => void;
    const stale = new Promise<ConversationMessagesResponse>((resolve) => { release = resolve; });
    mocked.mockReturnValueOnce(stale);
    void load(); // s1 的第一次取回,卡在路上
    await useConversationsStore.getState().openConversation(null);
    release(page([row("old", T + 1)], false));
    await stale;
    await Promise.resolve();
    const s = useConversationsStore.getState();
    expect([s.conversationId, s.draft]).toEqual([null, true]);
    expect(s.turns).toEqual([]);
    expect(s.meta).toEqual({ kind: "open", projectId: null, archivedAt: null });
    expect(s.stream).toMatchObject({ loaded: true, loading: false, newest: null, oldest: null });
  });

  it("增量攒得比一页还多(断得久 + 那边一直在出活)⇒ 接着从新的游标往后取;没覆盖完之前不丢本地轮", async () => {
    mocked.mockResolvedValueOnce(page([row("m1", T + 1)], false));
    await load();
    useConversationsStore.setState((s) => ({ turns: [...s.turns, turn("junk", Date.now(), { localAt: Date.now() - 9_000, agentId: "cw", origin: { source: "unknown" } })] }));
    // 第二轮卡住不回 —— 为了看清**第一轮之后那一刻**的状态
    let release!: (r: ConversationMessagesResponse) => void;
    mocked
      .mockResolvedValueOnce(page([row("m2", T + 2)], true))
      .mockReturnValueOnce(new Promise<ConversationMessagesResponse>((resolve) => { release = resolve; }));
    const pending = load();
    await vi.waitFor(() => expect(mocked).toHaveBeenCalledTimes(3));
    expect(mocked).toHaveBeenNthCalledWith(3, C, { limit: 200, after: { at: T + 2, id: "m2" } });
    // 第一轮「之后还有更新的」⇒ 它还没覆盖到最新 ⇒ 这一刻**不许**对账本地轮
    // (它可能就在下一页里;提前丢掉 = 屏幕上闪没一下再回来)
    expect(ids()).toEqual(["m1", "m2", "junk"]);
    release(page([row("m3", T + 3)], false));
    await pending;
    expect(ids()).toEqual(["m1", "m2", "m3"]);
  });

  it("取回失败 ⇒ 手上那一份照常显示,只记一句失败;取回过的事实不退回成「没有」", async () => {
    mocked.mockResolvedValueOnce(page([row("m1", T + 1)], true));
    await load();
    mocked.mockRejectedValueOnce(new Error("连接被拒"));
    await load();
    const s = useConversationsStore.getState();
    expect(ids()).toEqual(["m1"]);
    expect(s.stream).toMatchObject({ loaded: true, loading: false, error: "连接被拒", more: true });
  });

  it("两次重取交叠:先发出、后回来的那一份作废(晚到的旧响应不许覆盖新的)", async () => {
    let release!: (r: ConversationMessagesResponse) => void;
    mocked.mockReturnValueOnce(new Promise<ConversationMessagesResponse>((resolve) => { release = resolve; }));
    const slow = load();
    mocked.mockResolvedValueOnce(page([row("new", T + 9)], false));
    await load();
    release(page([row("old", T + 1)], false));
    await slow;
    expect(ids()).toEqual(["new"]);
    expect(useConversationsStore.getState().stream.newest).toEqual({ at: T + 9, id: "new" });
  });

  it("★ 加载更早:游标是**已落库**的最旧那条(本地轮再旧也不当游标);更早的一页接在最前面", async () => {
    mocked.mockResolvedValueOnce(page([row("m3", T + 3), row("m4", T + 4)], true));
    await load();
    useConversationsStore.setState((s) => ({ turns: [...s.turns, turn("local", T - 9_999, { localAt: T })] }));
    mocked.mockResolvedValueOnce(page([row("m1", T + 1), row("m2", T + 2)], false));
    await useConversationsStore.getState().loadOlder();
    expect(mocked).toHaveBeenLastCalledWith(C, { limit: 200, before: { at: T + 3, id: "m3" } });
    const s = useConversationsStore.getState();
    expect(s.turns.map((t) => t.id)).toEqual(["m1", "m2", "m3", "m4", "local"]);
    expect(s.stream).toMatchObject({ oldest: { at: T + 1, id: "m1" }, newest: { at: T + 4, id: "m4" }, more: false, loadingMore: false });
    // 翻到头了 ⇒ 再点不发请求
    mocked.mockClear();
    await useConversationsStore.getState().loadOlder();
    expect(mocked).not.toHaveBeenCalled();
  });

  it("reset 之后手上什么都没有 ⇒ 没有可取的对话(不发请求);重新打开一条 ⇒ 下一次取回是第一页", async () => {
    mocked.mockResolvedValue(page([row("m1", T + 1)], false));
    await load();
    resetStores();
    // 「什么都没有」包括取数状态:游标、取回过、更早那一端 —— 哪一条来打开都该从第一页起
    const s0 = useConversationsStore.getState();
    expect(s0.stream).toEqual(INITIAL_STREAM);
    expect(s0).toMatchObject({
      conversationId: null, draft: false, awaitingId: false, draftAdoptedId: null, contextDecided: false,
      meta: null, turns: [], inFlight: {}, inFlightOrder: [], currentTurn: null,
      lastUserEchoId: null, lastUserSend: null, remoteRunning: null, error: null, queuedNote: null, steeredNote: null,
      conversations: [], conversationsLoaded: false, conversationsError: null,
    });
    mocked.mockClear();
    await load();
    expect(mocked, "没有打开哪一条对话 ⇒ 不带着旧游标去增量,也不凭空取").not.toHaveBeenCalled();
    openFixtureConversation({ id: C, projectId: P });
    await load();
    expect(mocked).toHaveBeenLastCalledWith(C, { limit: 200 });
    expect(ids()).toEqual(["m1"]);
  });

  it("翻页失败 ⇒ 记一句失败,手上那一份与游标都不动,可以再点", async () => {
    mocked.mockResolvedValueOnce(page([row("m3", T + 3)], true));
    await load();
    mocked.mockRejectedValueOnce(new Error("超时"));
    await useConversationsStore.getState().loadOlder();
    expect(useConversationsStore.getState().stream).toMatchObject({ more: true, loadingMore: false, olderError: "超时", oldest: { at: T + 3, id: "m3" } });
  });
});

// ── ④ 回执 ──────────────────────────────────────────────────────

describe("④ 发一句话与它的回执", () => {
  async function ready(): Promise<void> {
    mocked.mockResolvedValue(page([row("m1", T + 1)], false));
    await load();
    mocked.mockClear();
  }

  it("★ 乐观上屏的是本地轮(排在最后);回显一到换成真 id,发送记录随之清掉", async () => {
    await ready();
    const socket = attachFakeSocket();
    expect(useConversationsStore.getState().sendMessage("帮我看看")).toBe(true);
    // 发出去的形状:对话 id + 正文(没有「项目」或「会话」那两维了 —— 发给谁由打开的是哪条对话决定)
    expect(socket.sent).toEqual([{ type: "send", conversationId: C, content: "帮我看看" }]);
    const optimistic = useConversationsStore.getState().turns.find((t) => t.optimistic === true);
    expect(optimistic).toMatchObject({
      projectId: P, sessionId: C, role: "user", agentId: null,
      blocks: [{ kind: "text", text: "帮我看看" }],
    });
    expect(optimistic?.localAt).toBeTypeOf("number");
    expect(useConversationsStore.getState().turns.at(-1)?.id).toBe(optimistic?.id);

    apply(echo("m_real"));
    const s = useConversationsStore.getState();
    expect(s.turns.map((t) => t.id)).toEqual(["m1", "m_real"]);
    expect(s.turns[1]).toMatchObject({ projectId: P, sessionId: C });
    expect(s.turns[1]?.optimistic).toBeUndefined();
    expect(s.turns[1]?.localAt, "还是本地轮(增量取回会按 id 接手它)").toBe(optimistic?.localAt);
    expect(s.lastUserSend).toBeNull();
  });

  it("增量取回抢在回显前面把那一句带回来了 ⇒ 回显只去掉乐观那一份,不出现两条", async () => {
    await ready();
    useConversationsStore.getState().sendMessage("帮我看看");
    mocked.mockResolvedValueOnce(page([row("m_real", T + 5, { content: "帮我看看" })], false));
    await load();
    expect(useConversationsStore.getState().turns.filter((t) => t.optimistic === true)).toHaveLength(1);
    apply(echo("m_real"));
    expect(ids()).toEqual(["m1", "m_real"]);
    // 留的是**已落库**那一份(服务端时钟、排在它该在的位置),不是本地那条换了 id 的
    const kept = useConversationsStore.getState().turns[1]!;
    expect(kept.localAt).toBeUndefined();
    expect(kept.startedAt).toBe(T + 5);
  });

  it("新对话草稿:发的是 `conversationId: null`、不乐观上屏;回显带着服务端新建的 id 回来 ⇒ 草稿落成、用发送时记下的原文补出轮", async () => {
    await ready();
    openFixtureConversation({ id: null });
    const socket = attachFakeSocket();
    expect(useConversationsStore.getState().sendMessage("想做个项目")).toBe(true);
    expect(socket.sent.at(-1)).toEqual({ type: "send", conversationId: null, content: "想做个项目" });
    expect(useConversationsStore.getState().turns).toHaveLength(0);
    expect(useConversationsStore.getState().awaitingId, "第一句在路上:这时再发会被服务端当成再新开一条").toBe(true);

    apply(echo("i_real", null, "s_new"));
    const s = useConversationsStore.getState();
    expect([s.conversationId, s.draft, s.awaitingId, s.draftAdoptedId]).toEqual(["s_new", false, false, "s_new"]);
    expect(s.meta).toEqual({ kind: "open", projectId: null, archivedAt: null });
    expect(s.turns.map((t) => [t.id, t.projectId, t.sessionId])).toEqual([["i_real", null, "s_new"]]);
    expect(s.turns[0]).toMatchObject({ role: "user", blocks: [{ kind: "text", text: "想做个项目" }] });
    expect(s.turns[0]?.optimistic, "不是乐观轮(它是回显补出来的)").toBeUndefined();
    expect(s.turns[0]?.localAt).toBeTypeOf("number");
    expect(s.lastUserSend).toBeNull();
  });

  it("★ 回执超时:过了 TTL 回显还没到 ⇒ 撤掉乐观轮并如实说一句(不让它冒充「已经发出去了」)", async () => {
    vi.useFakeTimers();
    await ready();
    useConversationsStore.getState().sendMessage("帮我看看");
    vi.advanceTimersByTime(OPTIMISTIC_TTL_MS - 1);
    expect(useConversationsStore.getState().turns.some((t) => t.optimistic === true)).toBe(true);
    vi.advanceTimersByTime(1);
    const s = useConversationsStore.getState();
    expect(ids()).toEqual(["m1"]);
    expect(s.error).toMatchObject({ code: "send_unconfirmed" });
    expect(s.error?.message).toContain("没发出去");
  });

  it("回执超时时已经有别的错误占着那一格 ⇒ 不顶掉它(服务端自己给的拒收理由更要紧)", async () => {
    vi.useFakeTimers();
    await ready();
    useConversationsStore.getState().sendMessage("这句话会被拒");
    apply({ type: "error", projectId: P, conversationId: C, error: { code: "project_closed", message: "项目已收口" } });
    vi.advanceTimersByTime(OPTIMISTIC_TTL_MS);
    expect(ids()).toEqual(["m1"]);
    expect(useConversationsStore.getState().error).toMatchObject({ code: "project_closed" });
  });

  it("回执到过之后再过 TTL ⇒ 什么都不发生(超时已经清掉)", async () => {
    vi.useFakeTimers();
    await ready();
    useConversationsStore.getState().sendMessage("帮我看看");
    apply(echo("m_real"));
    vi.advanceTimersByTime(OPTIMISTIC_TTL_MS * 2);
    expect(ids()).toEqual(["m1", "m_real"]);
    expect(useConversationsStore.getState().error).toBeNull();
  });

  it("没发出去(socket 回 false)⇒ 乐观轮当场撤掉,超时到点也不再响", async () => {
    vi.useFakeTimers();
    await ready();
    attachFakeSocket(false);
    expect(useConversationsStore.getState().sendMessage("帮我看看")).toBe(false);
    expect(useConversationsStore.getState().turns).toHaveLength(1);
    vi.advanceTimersByTime(OPTIMISTIC_TTL_MS);
    expect(useConversationsStore.getState().error).toMatchObject({ code: "socket_disconnected" });
  });

  it("别的页签发来的一句话(本页签没有发送记录)⇒ 回显只触发一次增量取回", async () => {
    await ready();
    mocked.mockResolvedValue(page([], false));
    apply(echo("from_other_tab"));
    expect(mocked).toHaveBeenCalledTimes(1);
    expect(mocked).toHaveBeenLastCalledWith(C, { limit: 200, after: { at: T + 1, id: "m1" } });
    expect(ids()).toEqual(["m1"]);
  });
});

// ── ⑤ 收口 ──────────────────────────────────────────────────────

describe("⑤ 回合收口:哪些轮落进流", () => {
  it("★ 只有**可能上甲方通道**的轮落进流(本地轮);纯内部的轮收口即出表;别的对话的在飞轮不动", async () => {
    mocked.mockResolvedValue(page([], false));
    await load();
    mocked.mockClear();
    // 这两条对话历史列表里都有(左栏取回过)⇒ 下面只有「收口」会让历史重拉
    useConversationsStore.setState({
      conversations: [fixtureConversationRow({ id: C }), fixtureConversationRow({ id: "s_p2", projectId: "p2" })],
    });
    const revBefore = useConversationsStore.getState().conversationsRevision;
    // 项目对话里多数行是内部推演(执行 / 审查 / 质检的回合写在同一条会话里)⇒ 它们也在这条对话里收口
    apply(start("a1", {}));
    apply(delta("a1", "给甲方的答复"));
    apply(start("w1", { agentId: "cw", todoKind: "execute_work" }));
    apply(start("b2", { todoKind: "rework" }));
    apply(start("h3", { todoKind: "handover" }));
    apply(delta("h3", "[未播报] 评估 1 条"));
    apply(start("x1", { projectId: "p2", sessionId: "s_p2" }));
    expect(useConversationsStore.getState().inFlightOrder).toEqual(["a1", "w1", "b2", "h3", "x1"]);

    apply({ type: "agent_end", projectId: P, sessionId: C, ts: T });
    const s = useConversationsStore.getState();
    expect(s.turns.map((t) => t.id)).toEqual(["a1"]);
    expect(s.turns[0]).toMatchObject({
      projectId: P, sessionId: C, isStreaming: false, blocks: [{ kind: "text", text: "给甲方的答复" }],
    });
    expect(s.turns[0]?.localAt).toBeTypeOf("number");
    expect(s.inFlightOrder, "别的对话还在飞").toEqual(["x1"]);
    // ⚠️ 状态灯说的是**这条对话**:别的对话里那一轮在飞,这一屏不亮「推演中」
    expect(s.status).toBe("idle");
    expect(s.conversationsRevision - revBefore, "收口 ⇒ 历史那一行(最后一条 / 未读)该刷新;没有没见过的对话 ⇒ 只这一次").toBe(1);
    // 没有没见过的对话 ⇒ 不触发消息重取
    expect(mocked).not.toHaveBeenCalled();
  });

  it("收口时流里已经有同一条 id(增量取回抢在收口前面)⇒ 留已落库那一份", async () => {
    mocked.mockResolvedValue(page([row("a1", T + 5, { agentId: "bm" })], false));
    await load();
    apply(start("a1", {}));
    apply(delta("a1", "给甲方的答复"));
    apply({ type: "agent_end", projectId: P, sessionId: C, ts: T });
    const s = useConversationsStore.getState();
    expect(s.turns).toHaveLength(1);
    expect(s.turns[0]).toMatchObject({ id: "a1", startedAt: T + 5 });
    expect(s.turns[0]?.localAt).toBeUndefined();
  });

  it("★ 一条本页签没见过的对话开始说话(多半是刚开的交付对话)⇒ 历史重拉一次把那一行补上;已认识的 / 纯内部的不触发", () => {
    const rev = () => useConversationsStore.getState().conversationsRevision;
    expect(rev()).toBe(0);
    apply(start("d0", { sessionId: "s_deliver", todoKind: "handover" }));
    expect(rev(), "没见过的对话、说的话可能上甲方屏 ⇒ 左栏重拉(标题只有服务端算得出)").toBe(1);
    // 再说一句:历史列表还没把它带回来(列表里还没有它)⇒ 仍然算没见过
    apply(start("d1", { sessionId: "s_deliver", todoKind: "handover" }));
    expect(rev()).toBe(2);

    useConversationsStore.setState({ conversations: [{ id: "s_known" } as never] });
    apply(start("k0", { sessionId: "s_known" }));
    expect(rev(), "已认识的对话不重拉(收口时再刷)").toBe(2);

    // 纯内部的轮不触发:它不上甲方屏,历史列表里不会有因为它才有的行
    apply(start("w1", { agentId: "cw", sessionId: "s_internal", todoKind: "execute_work" }));
    apply(start("w2", { agentId: "cw", sessionId: "s_internal", todoKind: "review_work" }));
    expect(rev()).toBe(2);
  });
});

// ── ⑥ 重连对账 ───────────────────────────────────────────────────

describe("⑥ 重连对账", () => {
  it("★ 当前这条对话 + 别的对话里在飞的轮,各按各的运行态收掉过期的;读不到的那一段不动", async () => {
    // 手上已经有已落库的行(游标在)—— 这样才看得出重连后是「整页」而不是「增量」
    mocked.mockResolvedValue(page([row("m1", T + 1)], false));
    await load();
    mocked.mockClear();
    apply(start("a1", {}));
    apply(start("b1", { agentId: "cw", projectId: "p2", sessionId: "s_p2", todoKind: "execute_work" }));
    apply(start("c1", { projectId: "p3", sessionId: "s_p3" }));
    useConversationsStore.setState({ currentTurn: useConversationsStore.getState().inFlight.a1 ?? null });
    vi.mocked(api.getProjectLive).mockImplementation(async (id: string) => {
      if (id === "p1") return liveBody([["bm", false]]);
      if (id === "p2") return liveBody([["cw", false]]);
      return liveBody([], "unavailable");
    });

    await resyncAfterReconnect();
    const s = useConversationsStore.getState();
    expect(s.inFlightOrder, "p1 / p2 的都过期了;p3 读不到 ⇒ 不动").toEqual(["c1"]);
    expect(s.currentTurn?.id, "兼容指针指向的轮被收掉 ⇒ 交接给还活着的那一轮").toBe("c1");
    // ⚠️ 剩下那一轮在**别的对话**里 ⇒ 这一条的状态灯是「就绪」,不是「推演中」
    expect(s.status).toBe("idle");
    expect(mocked, "整页重取(不带 after)").toHaveBeenCalledWith(C, { limit: 200 });
    expect(vi.mocked(api.listConversations), "历史也重拉(断线期间别的对话动过)").toHaveBeenCalled();
  });

  it("当前这条对话的运行态读不到 ⇒ 它在飞的轮一条都不清(读不到的时候「清掉」就是在瞎猜)", async () => {
    mocked.mockResolvedValue(page([], false));
    await load();
    apply(start("a1", {}));
    vi.mocked(api.getProjectLive).mockResolvedValue(liveBody([["bm", false]], "unavailable"));
    await resyncAfterReconnect();
    expect(useConversationsStore.getState().inFlightOrder).toEqual(["a1"]);
  });

  it("没挂项目的对话:运行态读它自己的读面;读不到同样一条都不清", async () => {
    openFixtureConversation({ id: "c_free", projectId: null });
    apply(start("a1", { projectId: null, sessionId: "c_free" }));
    vi.mocked(api.getConversationLive).mockResolvedValue(conversationLive([], "unavailable"));
    const running = await useConversationsStore.getState().refreshRunning();
    expect(running, "读不到 ⇒ null(调用方不许据此清理任何东西)").toBeNull();
    expect(useConversationsStore.getState().remoteRunning).toBeNull();
    await resyncAfterReconnect();
    expect(useConversationsStore.getState().inFlightOrder).toEqual(["a1"]);

    vi.mocked(api.getConversationLive).mockResolvedValue(
      conversationLive([{ agentId: "bm", trigger: { kind: "user" } }]),
    );
    expect(await useConversationsStore.getState().refreshRunning()).toEqual(new Set(["bm"]));
    expect(useConversationsStore.getState().remoteRunning).toEqual({ client: true, internal: false });
  });
});
