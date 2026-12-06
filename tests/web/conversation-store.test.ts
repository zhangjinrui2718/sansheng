/**
 * 对话域 store + 事件分派的哨兵(领域模型重构批 4 · 2026-12-06)
 *
 * 批 4 把 `stores/chat.ts`(2000 行)拆成三域,业务经理页从「一条跨项目的流」换成
 * 「对话历史 + 单条对话」。换键(说话对象 = 此刻打开的那条对话)带来一批**新的判据**,
 * 它们在旧形态下不存在(那时「当前」是一个项目指针、一条流里什么都有),这份文件逐条钉住:
 *
 *   ① 事件属于哪条对话(`sessionOfEvent`:缺了就抛,不降级);
 *   ② **别的对话的事件:记下来,但不碰这一条对话的屏幕** —— 一条 WS 上跑着全部对话的事件,
 *      轮表(`inFlight`)是全部对话的,消息(`turns`)/ 状态 / 错误 / 提示只是当前这条的;
 *   ③ 换一条对话:在飞的轮留着(按对话 id 认领),切回来时接得上;坐标不拿上一条的顶上;
 *   ④ 标已读:有未读才发、本地先清零、只发一次;
 *   ⑤ 历史列表:读不到 ≠ 没有;当前这条对话的坐标以列表为准;
 *   ⑥ 归档 / 取回:不装成功;
 *   ⑦ 运行态:没挂项目的对话读它自己的读面;读不到 ≠ 没人在跑;晚到的不覆盖换过的;
 *   ⑧ 发送的两道闸(首屏没决定打开哪一条 ⇒ 不发)。
 *
 * 取数走**真的 `lib/api.ts`**(只桩 `fetch`,按路径答话)—— 请求的方法 / 路径 / 正文一起被钉住。
 * 取数的三种页(第一页 / 增量 / 翻页)、回执、重连对账在 `tests/web/conversation-stream.test.ts`;
 * 草稿那条路在 `tests/web/conversation-draft.test.ts`。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ConversationMessagesResponse,
  ConversationSummaryView,
  ServerEvent,
  TriggerTodoKind,
} from "@shared/types/platform";
import { applyEvent } from "@/stores/events";
import {
  activeTurns,
  inFlightTurns,
  sessionOfEvent,
  useConversationsStore,
  type Turn,
} from "@/stores/conversations";
import { useProjectsStore } from "@/stores/projects";
import {
  attachFakeSocket,
  conversationLive,
  fixtureConversationRow,
  openFixtureConversation,
  resetStores,
} from "./_store";

// ── 取数的桩:只桩 fetch,走真的 api.ts ───────────────────────────

interface Call {
  readonly method: string;
  readonly path: string;
  readonly search: string;
  readonly body: unknown;
}

/** 一条路由的答话:返回值 = 200 的正文;返回 `Response` = 原样交出去(给失败用)。 */
type Handler = (call: Call) => unknown | Response | Promise<unknown | Response>;

const badGateway = (): Response => new Response("", { status: 502, statusText: "Bad Gateway" });

/** 路径里的对话 id(`/api/conversations/<id>/…`)。 */
const conversationIdIn = (path: string): string => /^\/api\/conversations\/([^/]+)/.exec(path)![1]!;

/**
 * 按 `方法 + 路径` 答话。缺省答话都是「空的合法答」(空列表 / 没消息 / 没人在跑)——
 * 用例只覆盖它要看的哪几条。**没给路由的请求会让 store 收到 502**(而不是静默成功)。
 */
function stubApi(over: Record<string, Handler> = {}): Call[] {
  const calls: Call[] = [];
  const list: Handler = () => ({ conversations: [] });
  const headOf = (id: string): ConversationMessagesResponse["conversation"] => {
    const row = useConversationsStore.getState().conversations.find((c) => c.id === id);
    return row === undefined
      ? { id, kind: "open", projectId: null, archivedAt: null, title: null }
      : { id, kind: row.kind, projectId: row.projectId, archivedAt: row.archivedAt, title: row.title };
  };
  const routes: Record<string, Handler> = {
    "GET /api/conversations": list,
    "GET /api/conversations/*/messages": (c) => {
      const id = conversationIdIn(c.path);
      return { conversation: headOf(id), messages: [], more: false };
    },
    "POST /api/conversations/*/read": (c) => ({ id: conversationIdIn(c.path), lastReadAt: 7 }),
    "PATCH /api/conversations/*": (c) => {
      const id = conversationIdIn(c.path);
      return fixtureConversationRow({ id, archivedAt: 9 });
    },
    "GET /api/conversations/*/live": () => conversationLive([]),
    "GET /api/projects/*/live": () => ({
      live: { projectId: "p", at: 1, runtime: "host", runningTurns: 0, agents: [] },
    }),
    ...over,
  };
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const u = new URL(url, "http://127.0.0.1");
    const call: Call = {
      method: init?.method ?? "GET",
      path: u.pathname,
      search: u.search,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
    };
    calls.push(call);
    const hit =
      routes[`${call.method} ${call.path}`] ??
      Object.entries(routes)
        .filter(([k]) => k.endsWith("/*") || k.includes("/*/"))
        .find(([k]) => {
          const [m, prefix] = k.split(" ") as [string, string];
          if (m !== call.method) return false;
          const cut = prefix.indexOf("*");
          return cut < 0
            ? call.path === prefix
            : call.path.startsWith(prefix.slice(0, cut)) && call.path.endsWith(prefix.slice(cut + 1));
        })?.[1];
    if (hit === undefined) return badGateway();
    const out = await hit(call);
    // 处理函数给的普通对象 = 200 的正文(要包成 Response —— `readJson` 读的是 `res.text()`)
    return out instanceof Response ? out : new Response(JSON.stringify(out), { status: 200 });
  });
  return calls;
}

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const st = () => useConversationsStore.getState();
const projects = () => useProjectsStore.getState();

// ── 事件夹具(消息类事件必带 `sessionId` —— 它就是对话 id)──────────

function start(
  messageId: string,
  env: { sessionId: string; projectId?: string | null; agentId?: string | null; todoKind?: TriggerTodoKind },
): ServerEvent {
  const agentId = env.agentId === undefined ? "bm" : env.agentId;
  const projectId = env.projectId === undefined ? "p1" : env.projectId;
  return env.todoKind === undefined
    ? { type: "message_start", messageId, role: "assistant", agentId, projectId, sessionId: env.sessionId, source: "turn", trigger: { kind: "user" } }
    : { type: "message_start", messageId, role: "assistant", agentId, projectId, sessionId: env.sessionId, source: "turn", trigger: { kind: "todo", todoKind: env.todoKind } };
}
const delta = (messageId: string, text: string, sessionId: string, projectId: string | null = "p1"): ServerEvent =>
  ({ type: "delta", projectId, sessionId, messageId, text });
const end = (sessionId: string, projectId: string | null = "p1", ts = 1): ServerEvent =>
  ({ type: "agent_end", projectId, sessionId, ts });

const turn = (id: string, sessionId = "c1"): Turn => ({
  id, projectId: "p1", sessionId, role: "assistant",
  blocks: [{ kind: "text", text: id }], startedAt: 1, endedAt: 1, isStreaming: false,
  agentId: "bm", origin: { source: "turn", trigger: { kind: "user" } },
});

const notes = (s: ReturnType<typeof st>) => ({
  error: s.error, status: s.status, queuedNote: s.queuedNote, steeredNote: s.steeredNote,
});

beforeEach(() => {
  resetStores();
  openFixtureConversation({ id: "c1", projectId: "p1" });
  attachFakeSocket();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

// ── ① ──────────────────────────────────────────────────────────

describe("① 事件属于哪条对话:sessionOfEvent", () => {
  it("有 `sessionId` ⇒ 原样交出;缺了 / 空串 ⇒ 抛(不降级成「同一条对话」)", () => {
    expect(sessionOfEvent({ sessionId: "c1" })).toBe("c1");
    expect(() => sessionOfEvent({})).toThrow(/sessionId/);
    expect(() => sessionOfEvent({ sessionId: "" })).toThrow(/sessionId/);
    expect(() => sessionOfEvent({ sessionId: undefined })).toThrow(/sessionId/);
  });

  it("★ 缺 `sessionId` 的事件进门就抛 —— 不许把它当成当前这条对话的(那会让「按对话收口」的判据全空)", () => {
    useConversationsStore.setState({ inFlight: { m1: { ...turn("m1"), isStreaming: true } }, inFlightOrder: ["m1"] });
    // 下面四条是**故意**缺 sessionId 的(守 sessionOfEvent 的抛)—— 类型上要绕过契约(`as unknown as
    // ServerEvent`),源码级扫描那边由字面量里的 `fixture-lint: allow` 逐条放行
    expect(() =>
      applyEvent({
        // fixture-lint: allow
        type: "agent_end", projectId: "p1", ts: 1,
      } as unknown as ServerEvent),
    ).toThrow(/sessionId/);
    // 那一轮没被当成「当前这条对话的」收掉
    expect(inFlightTurns(st()).map((t) => t.id)).toEqual(["m1"]);
    expect(st().turns).toEqual([]);
    expect(() =>
      applyEvent({
        // fixture-lint: allow
        type: "message_start", messageId: "m9", role: "assistant", agentId: "bm", projectId: "p1",
        source: "turn", trigger: { kind: "user" },
      } as unknown as ServerEvent),
    ).toThrow(/sessionId/);
    expect(inFlightTurns(st())).toHaveLength(1);
    expect(() =>
      applyEvent({
        // fixture-lint: allow
        type: "delta", projectId: "p1", messageId: "m1", text: "x",
      } as unknown as ServerEvent),
    ).toThrow(/sessionId/);
    expect(() =>
      applyEvent({
        // fixture-lint: allow
        type: "message_queued", projectId: "p1", messageId: "m1",
      } as unknown as ServerEvent),
    ).toThrow(/sessionId/);
  });

  it("⚠️ 负样本:带了 `sessionId` 的同一批事件照常处理(上一条不是因为「谁都抛」才绿的)", () => {
    useConversationsStore.setState({ inFlight: { m1: { ...turn("m1"), isStreaming: true } }, inFlightOrder: ["m1"] });
    applyEvent(delta("m1", "x", "c1"));
    applyEvent(end("c1"));
    expect(st().turns.map((t) => [t.id, t.blocks[0]])).toEqual([["m1", { kind: "text", text: "m1x" }]]);
    expect(inFlightTurns(st())).toEqual([]);
  });
});

// ── ② ──────────────────────────────────────────────────────────

describe("② 别的对话的事件:记下来,但不碰这一条对话的屏幕", () => {
  it("★ 同一个项目里的另一条对话开始说话:轮进表(切过去要能接上),但这一条的状态 / 错误 / 消息不动", () => {
    applyEvent(start("m2", { sessionId: "c2" }));
    const s = st();
    expect(inFlightTurns(s).map((t) => t.sessionId)).toEqual(["c2"]);
    expect(activeTurns(s)).toEqual([]);
    expect([s.status, s.error, s.turns]).toEqual(["idle", null, []]);
    applyEvent(delta("m2", "你好", "c2"));
    expect(st().inFlight["m2"]!.blocks).toEqual([{ kind: "text", text: "你好" }]);
    expect(st().status).toBe("idle");
  });

  it("★ 另一条对话收口(同一个项目):它的轮出表、**不落进这一条的消息**;这一条的状态不动;历史照重拉", () => {
    useConversationsStore.setState({
      conversations: [fixtureConversationRow({ id: "c1" }), fixtureConversationRow({ id: "c2" })],
    });
    applyEvent(start("m2", { sessionId: "c2" }));
    applyEvent(delta("m2", "你好", "c2"));
    applyEvent(end("c2"));
    const s = st();
    expect(inFlightTurns(s)).toEqual([]);
    expect(s.turns).toEqual([]);
    expect([s.status, s.currentTurn]).toEqual(["idle", null]);
    // 它那一行(最后一条 / 未读)变了 ⇒ 历史重拉;工作项大概率也被改过 ⇒ 项目那两位照推
    expect(s.conversationsRevision).toBe(1);
    expect([projects().projectRevision, projects().projectsRevision]).toEqual([1, 1]);
  });

  it("★ 另一条对话收口,不许把这一条**正在流的轮**收掉、也不许把这一条的状态改回空闲", () => {
    applyEvent(start("m1", { sessionId: "c1" }));
    applyEvent(start("m2", { sessionId: "c2" }));
    expect(st().status).toBe("streaming");
    applyEvent(end("c2"));
    const s = st();
    expect(inFlightTurns(s).map((t) => t.id)).toEqual(["m1"]);
    expect(activeTurns(s).map((t) => t.id)).toEqual(["m1"]);
    expect([s.status, s.turns]).toEqual(["streaming", []]);
    // 这一条自己收口 ⇒ 才落进消息
    applyEvent(end("c1"));
    expect(st().turns.map((t) => t.id)).toEqual(["m1"]);
    expect(st().status).toBe("idle");
  });

  it("排队 / 补话提示只记当前这条对话的;过期也只认**它自己那条对话**的收口", () => {
    applyEvent({ type: "message_queued", projectId: "p1", sessionId: "c2", messageId: "mq2" });
    applyEvent({ type: "message_steered", projectId: "p1", sessionId: "c2", messageId: "ms2" });
    expect([st().queuedNote, st().steeredNote]).toEqual([null, null]);
    applyEvent({ type: "message_queued", projectId: "p1", sessionId: "c1", messageId: "mq1" });
    expect(st().queuedNote).toEqual({ projectId: "p1", sessionId: "c1", messageId: "mq1" });
    applyEvent(end("c2"));
    expect(st().queuedNote?.messageId, "别的对话收口不该把它清掉").toBe("mq1");
    applyEvent(end("c1"));
    expect(st().queuedNote).toBeNull();
  });

  it("★ `error` 按对话认:别的对话的错误不把这一条刷成错误态;这一条的照常", () => {
    const before = notes(st());
    applyEvent({ type: "error", projectId: "p1", conversationId: "c2", error: { code: "provider_error", message: "限流" } });
    expect(notes(st())).toEqual(before);
    applyEvent({ type: "error", projectId: "p1", conversationId: "c2", error: { code: "busy", message: "他正忙着" } });
    expect(notes(st())).toEqual(before);
    applyEvent({ type: "error", projectId: "p1", conversationId: "c1", error: { code: "provider_error", message: "限流" } });
    expect([st().status, st().error?.code]).toEqual(["error", "provider_error"]);
  });

  it("`error` 只带项目(回合级的错误按项目广播):不是这条对话挂的项目 ⇒ 不理;是的 ⇒ 显示", () => {
    const before = notes(st());
    applyEvent({ type: "error", projectId: "p9", error: { code: "provider_error", message: "别的项目限流" } });
    expect(notes(st())).toEqual(before);
    applyEvent({ type: "error", projectId: "p1", error: { code: "provider_error", message: "限流" } });
    expect([st().status, st().error?.code]).toEqual(["error", "provider_error"]);
  });

  it("打开的是没挂项目的对话:别的项目的错误不理;没挂项目的(项目为空)照常显示", () => {
    openFixtureConversation({ id: "c_free", projectId: null });
    applyEvent({ type: "error", projectId: "p9", error: { code: "provider_error", message: "别的项目" } });
    expect([st().status, st().error]).toEqual(["idle", null]);
    applyEvent({ type: "error", projectId: null, error: { code: "provider_error", message: "限流" } });
    expect(st().error?.code).toBe("provider_error");
  });

  it("项目级事件按**这条对话挂的项目**认:别的项目的事只推列表那一位,不推详情与运行态", () => {
    applyEvent({ type: "work_changed", projectId: "p9", workId: "w1", status: "done" });
    expect([projects().projectsRevision, projects().projectRevision, projects().activityRevision]).toEqual([1, 0, 0]);
    applyEvent({ type: "work_changed", projectId: "p1", workId: "w1", status: "done" });
    expect([projects().projectsRevision, projects().projectRevision, projects().activityRevision]).toEqual([2, 1, 1]);
  });

  it("⚠️ 打开的是没挂项目的对话:别的对话的工具开始动了,不推这一屏的运行态(项目对不上)", () => {
    openFixtureConversation({ id: "c_free", projectId: null });
    applyEvent({
      type: "tool_start", projectId: "p9", sessionId: "c9", messageId: "m9", agentId: "cw",
      tool: { id: "t1", name: "bash", status: "running" } as never,
    });
    expect(projects().activityRevision).toBe(0);
    expect(st().status).toBe("idle");
  });
});

// ── ③ ──────────────────────────────────────────────────────────

describe("③ 换一条对话:在飞的轮留着,回来时接得上", () => {
  it("★ 切走再切回:这一条的在飞轮不清(按对话 id 认领),回来时立刻是「在回答」;消息各取各的", async () => {
    const calls = stubApi();
    useConversationsStore.setState({ conversations: [fixtureConversationRow({ id: "c2", projectId: "p1" })] });
    applyEvent(start("m1", { sessionId: "c1" }));
    expect(st().status).toBe("streaming");

    await st().openConversation("c2");
    let s = st();
    expect([s.conversationId, s.status]).toEqual(["c2", "idle"]);
    expect(inFlightTurns(s).map((t) => t.id), "在飞的轮不随切换清掉").toEqual(["m1"]);
    expect(activeTurns(s)).toEqual([]);

    await st().openConversation("c1");
    s = st();
    expect([s.conversationId, s.status]).toEqual(["c1", "streaming"]);
    expect(activeTurns(s).map((t) => t.id)).toEqual(["m1"]);
    expect(calls.filter((c) => c.path.endsWith("/messages")).map((c) => c.path)).toEqual([
      "/api/conversations/c2/messages",
      "/api/conversations/c1/messages",
    ]);
  });

  it("坐标先按历史里那一行算(消息读面回来之前);历史里没有它 ⇒ 等读面,不拿上一条的顶上", async () => {
    stubApi();
    useConversationsStore.setState({
      conversations: [fixtureConversationRow({ id: "c_dlv", projectId: "p1", kind: "delivery", title: "最终交付物" })],
    });
    const opening = st().openConversation("c_dlv");
    expect(st().meta, "同步段就按历史那一行算").toEqual({
      kind: "delivery", projectId: "p1", archivedAt: null, title: "最终交付物",
    });
    await opening;
    expect(st().meta).toMatchObject({ kind: "delivery", projectId: "p1" });

    const unknown = st().openConversation("c_unknown");
    expect(st().meta, "历史里没有 ⇒ 不拿上一条的坐标顶上").toBeNull();
    await unknown;
    expect(st().meta).toMatchObject({ kind: "open", projectId: null });
  });

  it("换一条 ⇒ 上一条的提示 / 错误 / 排队提示 / 发送记录都不跟过来;同一条再打开 ⇒ 手上那一份留着", async () => {
    stubApi();
    useConversationsStore.setState({
      turns: [turn("t1")],
      error: { code: "provider_error", message: "上一条的错误" },
      contextNotice: { text: "已立项「新项目」。", conversationId: "c9" },
      queuedNote: { projectId: "p1", sessionId: "c1", messageId: "mq" },
      steeredNote: { projectId: "p1", sessionId: "c1", messageId: "ms" },
      lastUserSend: { text: "上一句", optimistic: true },
      lastUserEchoId: "m0",
      draftAdoptedId: "c1",
    });
    await st().openConversation("c1"); // 同一条:什么都不清
    expect(st().turns.map((t) => t.id)).toEqual(["t1"]);
    expect(st().error?.code).toBe("provider_error");
    expect(st().contextNotice?.conversationId).toBe("c9");

    await st().openConversation("c2");
    const s = st();
    expect(s.turns).toEqual([]);
    expect([s.error, s.contextNotice, s.queuedNote, s.steeredNote, s.lastUserSend, s.lastUserEchoId, s.draftAdoptedId])
      .toEqual([null, null, null, null, null, null, null]);
  });

  it("新对话草稿:没有可取的东西 ⇒ 直接算「取回过、是空的」;一个取数请求都不发", async () => {
    const calls = stubApi();
    useConversationsStore.setState({ conversations: [fixtureConversationRow({ id: "c1", projectId: "p1", unread: 2 })] });
    await st().openConversation(null);
    const s = st();
    expect([s.conversationId, s.draft, s.contextDecided]).toEqual([null, true, true]);
    expect([s.stream.loaded, s.stream.loading]).toEqual([true, false]);
    expect(s.meta).toEqual({ kind: "open", projectId: null, archivedAt: null });
    expect(calls, "草稿没有消息可取、没有运行态可问、没有可标已读的").toEqual([]);
  });
});

// ── ④ ──────────────────────────────────────────────────────────

describe("④ 标已读:有未读才发,本地先清零,只发一次", () => {
  it("★ 有未读 ⇒ 本地那一行立刻清零(不等往返),只发一个请求", async () => {
    const calls = stubApi();
    useConversationsStore.setState({
      conversations: [
        fixtureConversationRow({ id: "c1", projectId: "p1", unread: 3 }),
        fixtureConversationRow({ id: "c2", projectId: "p1", unread: 5 }),
      ],
    });
    const marking = st().markActiveRead();
    expect(st().conversations.map((c) => [c.id, c.unread]), "同步段就清零").toEqual([["c1", 0], ["c2", 5]]);
    await marking;
    expect(calls.map((c) => [c.method, c.path])).toEqual([["POST", "/api/conversations/c1/read"]]);
    await settle();
    expect(calls).toHaveLength(1);
  });

  it("没有未读 / 历史里没有这一行 / 新对话草稿 ⇒ 不发请求(每一次回合收口都会走到这里)", async () => {
    const calls = stubApi();
    useConversationsStore.setState({ conversations: [fixtureConversationRow({ id: "c1", projectId: "p1" })] });
    await st().markActiveRead(); // unread = 0
    await st().openConversation("c_not_in_list"); // 历史里没有(它的读面回来时顺手调过一次,也没发)
    useConversationsStore.setState({ conversations: [] });
    await st().markActiveRead(); // 历史是空的
    await st().openConversation(null);
    await st().markActiveRead(); // 草稿
    await settle();
    expect(calls.filter((c) => c.path.endsWith("/read"))).toEqual([]);
  });

  it("标不成也不把未读数改回去、也不报错 —— 下一次列表刷新会把服务端那份带回来", async () => {
    stubApi({ "POST /api/conversations/*/read": badGateway });
    useConversationsStore.setState({ conversations: [fixtureConversationRow({ id: "c1", projectId: "p1", unread: 2 })] });
    await st().markActiveRead();
    expect(st().conversations[0]!.unread).toBe(0);
    expect(st().error).toBeNull();
  });
});

// ── ⑤ ──────────────────────────────────────────────────────────

describe("⑤ 历史列表:读不到 ≠ 没有;当前这条对话的坐标以列表为准", () => {
  it("★ 列表回来了 ⇒ 当前这条对话的坐标以它为准(立项之后类别变了、挂的项目变了)", async () => {
    stubApi({
      "GET /api/conversations": () => ({
        conversations: [
          fixtureConversationRow({ id: "c1", projectId: "p_new", kind: "project", title: "新项目" }),
          fixtureConversationRow({ id: "c_gone", archivedAt: 9 }),
        ],
      }),
    });
    openFixtureConversation({ id: "c1", projectId: null });
    expect(st().meta?.kind).toBe("open");
    await st().loadConversations();
    expect(st().meta).toEqual({ kind: "project", projectId: "p_new", archivedAt: null, title: "新项目" });
    const s = st();
    expect([s.conversations.map((c) => c.id), s.conversationsLoaded, s.conversationsLoading, s.conversationsError])
      .toEqual([["c1", "c_gone"], true, false, null]);
  });

  it("列表里没有当前这条(一条消息都没有的对话不进历史)⇒ 坐标留手上那份", async () => {
    stubApi({ "GET /api/conversations": () => ({ conversations: [fixtureConversationRow({ id: "c_other" })] }) });
    await st().loadConversations();
    expect(st().meta).toMatchObject({ kind: "project", projectId: "p1" });
  });

  it("⚠️ 读失败 ⇒ 手上那一份照常显示,只记一句失败;「取回过」不退回成「没有」", async () => {
    let fail = false;
    stubApi({
      "GET /api/conversations": () => {
        if (fail) return badGateway();
        return { conversations: [fixtureConversationRow({ id: "c1" }), fixtureConversationRow({ id: "c2" })] };
      },
    });
    await st().loadConversations();
    fail = true;
    await st().loadConversations();
    const s = st();
    expect(s.conversations.map((c) => c.id)).toEqual(["c1", "c2"]);
    expect([s.conversationsLoaded, s.conversationsLoading]).toEqual([true, false]);
    expect(s.conversationsError).toMatch(/502/);
  });

  it("两次重拉交叠:先发出、后回来的那一份作废(晚到的旧响应不许覆盖新的)", async () => {
    let releaseFirst: ((r: unknown) => void) | null = null;
    let n = 0;
    stubApi({
      "GET /api/conversations": () => {
        n += 1;
        return n === 1
          ? new Promise((resolve) => {
              releaseFirst = resolve;
            })
          : { conversations: [fixtureConversationRow({ id: "new" })] };
      },
    });
    const first = st().loadConversations();
    await st().loadConversations();
    expect(st().conversations.map((c) => c.id)).toEqual(["new"]);
    (releaseFirst as ((r: unknown) => void) | null)!({ conversations: [fixtureConversationRow({ id: "old" })] });
    await first;
    expect(st().conversations.map((c) => c.id)).toEqual(["new"]);
  });
});

// ── ⑥ ──────────────────────────────────────────────────────────

describe("⑥ 归档 / 取回", () => {
  it("归档成功 ⇒ 历史重拉(那一行进了「已归档」);重拉带着「归档的一起要」", async () => {
    const calls = stubApi();
    await st().archiveConversation("c1", true);
    await settle();
    expect(calls.find((c) => c.method === "PATCH")).toMatchObject({
      path: "/api/conversations/c1", body: { archived: true },
    });
    expect(st().conversationsRevision).toBe(1);
    expect(calls.filter((c) => c.path === "/api/conversations").map((c) => c.search)).toEqual(["?archived=1"]);
    expect(st().error).toBeNull();
  });

  it("取回 = 同一个请求、`archived: false`(对话只归档不删 —— 没有「删除」这个动作)", async () => {
    const calls = stubApi();
    await st().archiveConversation("c1", false);
    await settle();
    expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ archived: false });
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  it("⚠️ 没归档成 ⇒ 不装成功:不重拉、不推重拉,把原因说出来", async () => {
    const calls = stubApi({ "PATCH /api/conversations/*": badGateway });
    await st().archiveConversation("c1", true);
    await settle();
    expect(st().error).toMatchObject({ code: "archive_failed" });
    expect(st().error?.message).toMatch(/502/);
    expect(st().conversationsRevision).toBe(0);
    expect(calls).toHaveLength(1);
  });
});

// ── ⑦ ──────────────────────────────────────────────────────────

describe("⑦ 运行态:没挂项目的对话读它自己的读面;读不到 ≠ 没人在跑", () => {
  it("★ 没挂项目的对话 ⇒ 问的是这条对话自己的 /live(不是项目的);甲方通道 / 内部按触发方式分", async () => {
    const calls = stubApi({
      "GET /api/conversations/*/live": () =>
        conversationLive([
          { agentId: "bm", trigger: { kind: "user" } },
          { agentId: "pm", trigger: { kind: "todo", todoKind: "decompose_project" } },
        ]),
    });
    openFixtureConversation({ id: "c_free", projectId: null });
    const running = await st().refreshRunning();
    expect(calls.map((c) => c.path)).toEqual(["/api/conversations/c_free/live"]);
    expect([...running!].sort()).toEqual(["bm", "pm"]);
    expect(st().remoteRunning).toEqual({ client: true, internal: true });
  });

  it("挂了项目 ⇒ 问项目的 /live(与服务端忙闩同一个键)", async () => {
    const calls = stubApi();
    await st().refreshRunning();
    expect(calls.map((c) => c.path)).toEqual(["/api/projects/p1/live"]);
  });

  it("⚠️ 读不到(运行态没装配 / 请求失败)⇒ 清成「没有服务端信息」、返回 null —— 不是「没人在跑」", async () => {
    stubApi({ "GET /api/projects/*/live": () => ({ live: { projectId: "p1", at: 1, runtime: "unavailable", runningTurns: 0, agents: [] } }) });
    expect(await st().refreshRunning()).toBeNull();
    expect(st().remoteRunning).toBeNull();

    vi.stubGlobal("fetch", async () => badGateway());
    expect(await st().refreshRunning()).toBeNull();
    expect(st().remoteRunning).toBeNull();
  });

  it("★ 晚到的运行态不许覆盖已经换过的对话", async () => {
    let release: ((r: unknown) => void) | null = null;
    stubApi({
      "GET /api/projects/p1/live": () =>
        new Promise((resolve) => {
          release = resolve;
        }),
      "GET /api/conversations/*/live": () => conversationLive([{ agentId: "bm", trigger: { kind: "user" } }]),
    });
    const late = st().refreshRunning(); // c1(挂在 p1 上)
    useConversationsStore.setState({ conversationId: "c_free", meta: { kind: "open", projectId: null, archivedAt: null } });
    expect(await st().refreshRunning()).toEqual(new Set(["bm"])); // 新的这一条:有人在跑
    (release as ((r: unknown) => void) | null)!({
      live: { projectId: "p1", at: 1, runtime: "host", runningTurns: 0, agents: [] },
    });
    expect(await late).toBeNull();
    expect(st().remoteRunning, "上一条的运行态(没人在跑)不许盖到这一条上").toEqual({ client: true, internal: false });
  });
});

// ── ⑧ ──────────────────────────────────────────────────────────

describe("⑧ 发送的闸", () => {
  it("⚠️ 首屏还没决定打开哪一条(既不是草稿、也没有对话)⇒ 不发、返回 false、不乐观上屏", () => {
    const socket = attachFakeSocket();
    useConversationsStore.setState({ conversationId: null, draft: false, contextDecided: false, meta: null });
    expect(st().sendMessage("在吗")).toBe(false);
    expect(socket.sent).toEqual([]);
    expect(st().turns).toEqual([]);
    expect(st().error).toBeNull();
  });

  it("没有 socket ⇒ 不发、返回 false", () => {
    resetStores();
    openFixtureConversation({ id: "c1", projectId: "p1" });
    expect(st().sendMessage("在吗")).toBe(false);
    expect(st().sendInterrupt()).toBe(false);
    expect(st().turns).toEqual([]);
  });
});
