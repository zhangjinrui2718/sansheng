/**
 * 新对话草稿里甲方自己的话必须上屏(2026-10-07 真机事故的回归;2026-12-06 领域模型重构批 4
 * 按「新对话 = 发出第一句才建行」改写 —— 前身是 `tests/web/intake-user-echo.test.ts`)
 *
 * ── 现场(用户原话,2026-10-07)────────────────────────────────────
 *
 *   「在接待项目的对话聊天记录里面，我发的信息怎么看不到了」
 *   「还没到立项阶段呢，我觉得是前端的问题，我重启了服务，然后点进来又看见了」
 *   「直接刷新页面也能看到」
 *
 * **「刷新就能看到」把它钉死在前端**:消息一直在库里(REST 取得到),只有**实时那条路**没有它。
 *
 * ── 两条规矩各让一步,合起来是个洞 ────────────────────────────────
 *
 * | 位置 | 它说 | 它假设 |
 * |---|---|---|
 * | `sendMessage` | 草稿没有对话 id(`conversationId: null`)⇒ **不做乐观上屏**(拿不到 id,不编一个) | 反正 server 会回显 |
 * | `message_start` 的 user 分支 | 只记 `lastUserEchoId` 就 `return`,**不建轮** | 「用户那条消息在 sendMessage 里已乐观上屏」 |
 *
 * 而 `delta` / `thinking_delta` 又都按 `lastUserEchoId` 跳过 ⇒ **草稿里甲方那句话没有任何一条路
 * 能进 `turns`**:屏幕上只剩业务经理的回复。已有的对话里(有 id)两条规矩对得上。
 *
 * 修法(今天的样子):回显到达时,如果这一句**没有**乐观上屏,就用回显把轮补出来 ——
 * 正文取发送时记下的原文(回显不带正文),对话 id **取回显带来的那个**(仍然不编);
 * 顺带**草稿落成**:这条对话从此有了 id(`conversationId`),地址随后跟上(`draftAdoptedId`)。
 *
 * ── 走真 socket(`lib/appSocket.ts` + 假 WebSocket)─────────────────
 * 这里要看的是**线上实际发出去的帧**:草稿那一句必须是 `{ conversationId: null }`。
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ServerEvent } from "@shared/types/platform";

class FakeWebSocket {
  static OPEN = 1;
  static CLOSED = 3;
  static instances: FakeWebSocket[] = [];
  url: string;
  readyState = FakeWebSocket.OPEN;
  sentMessages: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }
  send(data: string): void {
    this.sentMessages.push(data);
  }
  close(): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.();
  }
}

type Stores = typeof import("../../web/src/stores/conversations.js");
type Events = typeof import("../../web/src/stores/events.js");
type Connection = typeof import("../../web/src/stores/connection.js");
type Fixtures = typeof import("./_store.js");

let stores: Stores;
let events: Events;
let connection: Connection;
let fixtures: Fixtures;
let appSocket: { getAppSocket(): unknown };

// ⚠️ **动态 import**:`appSocket` 在用的时候读 `window` / `WebSocket`,
// 而 stub 必须在它被求值之前装好(与 `app-socket.test.ts` 同一条理由)。
beforeAll(async () => {
  FakeWebSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeWebSocket);
  vi.stubGlobal("window", { location: { protocol: "http:", host: "127.0.0.1:5173" } });
  events = await import("../../web/src/stores/events.js");
  stores = await import("../../web/src/stores/conversations.js");
  connection = await import("../../web/src/stores/connection.js");
  fixtures = await import("./_store.js");
  const socketMod = await import("../../web/src/lib/appSocket.js");
  socketMod.initAppSocket();
  appSocket = socketMod;
});

afterAll(() => vi.unstubAllGlobals());
afterEach(() => vi.useRealTimers());

beforeEach(() => {
  FakeWebSocket.instances[0]!.sentMessages.length = 0;
  fixtures.resetStores();
  // 夹具归零时会退掉 socket;这里要的是真 socket 的发送路径 ⇒ 把 App 级单例挂回去。
  // (假 WebSocket 的 `onopen` 从不触发 ⇒ 连接态是 connecting,不会踩响「从不通到通 ⇒ 对账」。)
  connection.useConnectionStore.getState().attachSocket(appSocket.getAppSocket() as never);
  fixtures.openFixtureConversation({ id: null });
});

const s = () => stores.useConversationsStore.getState();
const userTurns = () => s().turns.filter((t) => t.role === "user");
/** 线上实际发出去的帧(已解析)。 */
const sent = (): Array<Record<string, unknown>> =>
  FakeWebSocket.instances[0]!.sentMessages.map((d) => JSON.parse(d) as Record<string, unknown>);

/** server 对甲方那条消息的回显(契约:`source` / `trigger` / `sessionId` 都必填)。 */
function userEcho(messageId: string, sessionId: string, projectId: string | null): ServerEvent {
  return {
    type: "message_start", projectId, messageId, role: "user", agentId: null,
    sessionId, source: "turn", trigger: { kind: "user" },
  };
}

describe("草稿的第一句:发送时不上屏(成因),回显必须把轮补出来、并把草稿落成", () => {
  it("★ 发出去的是 `conversationId: null`;回显到了 ⇒ 那句话出现,对话 id 用回显带来的那个(不编)", () => {
    expect(s().sendMessage("你好")).toBe(true);
    expect(sent()).toEqual([{ type: "send", conversationId: null, content: "你好" }]);
    // ① 前提自检:草稿里确实**没有**乐观轮 —— 这就是那个洞的入口。
    //    (这条断言如果哪天红了,说明 `sendMessage` 开始给草稿上屏了,那时本文件的
    //     后半段判据要跟着重新论证,而不是让它继续绿着。)
    expect(userTurns()).toHaveLength(0);
    expect(s().awaitingId, "第一句在路上").toBe(true);

    // ② 回显到达 ⇒ 那句话必须出现
    events.applyEvent(userEcho("m1", "s_new", null));
    const t = userTurns()[0];
    expect(t).toBeDefined();
    expect(t!.blocks).toEqual([{ kind: "text", text: "你好" }]);
    // ③ 对话 id 用**回显带来的那个**,不是编的
    expect([t!.sessionId, t!.projectId]).toEqual(["s_new", null]);
    expect(t!.origin).toEqual({ source: "turn", trigger: { kind: "user" } });
    // ④ 草稿落成:从此打开的是这条对话;地址要跟上(`draftAdoptedId` 只在这一小段里有值)
    expect([s().conversationId, s().draft, s().awaitingId, s().draftAdoptedId]).toEqual(["s_new", false, false, "s_new"]);
    expect(s().meta).toEqual({ kind: "open", projectId: null, archivedAt: null });
  });

  it("落成之后的第二句带着真 id 乐观上屏(与已有的对话同一条路);两句都在", () => {
    s().sendMessage("第一句");
    events.applyEvent(userEcho("m1", "s_new", null));
    expect(s().sendMessage("第二句")).toBe(true);
    expect(sent().at(-1)).toEqual({ type: "send", conversationId: "s_new", content: "第二句" });
    events.applyEvent(userEcho("m2", "s_new", null));
    expect(userTurns().map((t) => t.blocks[0])).toEqual([
      { kind: "text", text: "第一句" },
      { kind: "text", text: "第二句" },
    ]);
    expect(userTurns().every((t) => t.optimistic === undefined)).toBe(true);
  });

  it("★ 第一句在路上时再发一句 ⇒ 拒(第二句的 `null` 会被服务端当成**再新开一条**),并如实说", () => {
    s().sendMessage("第一句");
    expect(s().sendMessage("第二句")).toBe(false);
    expect(sent()).toHaveLength(1);
    expect(s().error).toMatchObject({ code: "send_pending" });
    expect(s().error?.message).toContain("等一下再发");
    // 回显到了 ⇒ 锁解开
    events.applyEvent(userEcho("m1", "s_new", null));
    expect(s().awaitingId).toBe(false);
    expect(s().sendMessage("第二句")).toBe(true);
  });

  it("草稿的回执超时 ⇒ 草稿重新可发,并如实说一句「可能没发出去」(不让它一直锁在这儿)", () => {
    vi.useFakeTimers();
    s().sendMessage("你好");
    vi.advanceTimersByTime(stores.OPTIMISTIC_TTL_MS);
    expect([s().conversationId, s().draft, s().awaitingId]).toEqual([null, true, false]);
    expect(s().error).toMatchObject({ code: "send_unconfirmed" });
    expect(s().error?.message).toContain("没发出去");
    expect(s().sendMessage("再试一次")).toBe(true);
    expect(sent()).toHaveLength(2);
  });

  it("草稿落成之后回执计时器停了(15 秒后不冒出「可能没发出去」)", () => {
    vi.useFakeTimers();
    s().sendMessage("你好");
    events.applyEvent(userEcho("m1", "s_new", null));
    vi.advanceTimersByTime(stores.OPTIMISTIC_TTL_MS * 2);
    // 新对话都开了、那句话也在:这时再说「可能没发出去」是一句假话
    expect([s().conversationId, s().draft, s().awaitingId]).toEqual(["s_new", false, false]);
    expect(userTurns().map((t) => t.id)).toEqual(["m1"]);
    expect(s().error).toBeNull();
  });

  it("回执超时**之后**回显才到 ⇒ 不再把这条草稿拽过去(人可能已经重发 / 换了地方);历史重拉一次让它出现在列表里", () => {
    vi.useFakeTimers();
    s().sendMessage("你好");
    vi.advanceTimersByTime(stores.OPTIMISTIC_TTL_MS);
    events.applyEvent(userEcho("m_late", "s_late", null));
    expect([s().conversationId, s().draft, s().draftAdoptedId]).toEqual([null, true, null]);
    expect(userTurns()).toHaveLength(0);
    expect(s().conversationsRevision, "那条对话在服务端已经存在了 ⇒ 左栏重拉").toBe(1);
  });

  it("地址跟上之后由 App 调 acknowledgeDraftAdopted 清掉那一位;换一条对话也清", async () => {
    s().sendMessage("你好");
    events.applyEvent(userEcho("m1", "s_new", null));
    expect(s().draftAdoptedId).toBe("s_new");
    s().acknowledgeDraftAdopted();
    expect(s().draftAdoptedId).toBeNull();
    s().acknowledgeDraftAdopted(); // 再调一次是无事发生
    expect(s().draftAdoptedId).toBeNull();

    fixtures.openFixtureConversation({ id: null });
    s().sendMessage("又一条");
    events.applyEvent(userEcho("m2", "s_new2", null));
    expect(s().draftAdoptedId).toBe("s_new2");
    await s().openConversation("s_other");
    expect([s().conversationId, s().draftAdoptedId]).toEqual(["s_other", null]);
  });
});

// ↓↓↓ 负样本:修复不许把已有的对话那条路改坏
describe("已有的对话里,这条路一个字没变", () => {
  beforeEach(() => {
    fixtures.openFixtureConversation({ id: "s1", projectId: "p1" });
  });

  it("⚠️ 负样本:已有的对话里仍然乐观上屏,且回显**不重复**建轮", () => {
    expect(s().sendMessage("做点事")).toBe(true);
    expect(sent()).toEqual([{ type: "send", conversationId: "s1", content: "做点事" }]);
    expect(userTurns()).toHaveLength(1); // 乐观上屏(有 id 的路径没变)
    events.applyEvent(userEcho("m9", "s1", "p1"));
    expect(userTurns()).toHaveLength(1); // 回显不新增第二条
    expect(userTurns()[0]!.blocks[0]).toEqual({ kind: "text", text: "做点事" });
    expect([userTurns()[0]!.id, userTurns()[0]!.sessionId]).toEqual(["m9", "s1"]);
  });

  it("⚠️ 回显说的是**别的对话**里的一句话 ⇒ 不进这条对话的流,只让历史重拉(它那一行该刷新)", () => {
    s().sendMessage("在吗");
    const before = s().conversationsRevision;
    events.applyEvent(userEcho("mx", "s_other", "p_other"));
    expect(userTurns()).toHaveLength(1);
    expect(s().turns.every((t) => t.sessionId === "s1")).toBe(true);
    expect(s().conversationsRevision - before).toBe(1);
    // 紧跟着这条对话自己那句的回显 ⇒ 照常换 id(不被上一条带偏)
    events.applyEvent(userEcho("m_mine", "s1", "p1"));
    expect(userTurns().map((t) => [t.id, t.blocks[0]])).toEqual([["m_mine", { kind: "text", text: "在吗" }]]);
  });

  it("⚠️ 负样本:不是本页签发的那句话(没有发送记录)⇒ 回显不建轮 —— 由增量取回带进来", () => {
    expect(s().lastUserSend).toBeNull();
    events.applyEvent(userEcho("mx", "s1", "p1"));
    expect(userTurns()).toHaveLength(0);
  });

  it("⚠️ 负样本:助手回答照旧建轮(没被这条改动连坐)", () => {
    events.applyEvent({
      type: "message_start", projectId: "p1", messageId: "m_bm", role: "assistant",
      agentId: "bm", sessionId: "s1", source: "turn", trigger: { kind: "user" },
    });
    // ⚠️ 助手轮进的是 `inFlight`(流式期间渲染在 `turns` 之后),
    // 由 `agent_end` 才 flush 进 `turns` —— 与甲方那条走的是**两条不同的路**。
    expect(Object.values(s().inFlight).filter((t) => t.role === "assistant")).toHaveLength(1);
    expect(s().turns).toHaveLength(0);
  });
});
