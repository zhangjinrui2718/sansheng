/**
 * Sansheng 前端 App 级 socket 单例单测
 *
 * 守的是**同一个不变量**(旧版已守过,只是协议换了):socket 生命周期与 App 相同,
 * 不绑在某个路由组件的 useEffect 上 —— 否则切到「项目 / 记忆」页即断开,
 * 那些页上的回答按钮会把命令发进 null socket 并**静默 no-op**,流式输出也会中断。
 *
 * 接线(2026-12-06 起):每一帧交给 `stores/events.ts` 的 `applyEvent`(事件唯一入口),
 * socket 本身交给连接域(`stores/connection.ts` 的 `attachSocket`)。
 *
 * 测试形态:node 环境 + stub 全局 window/WebSocket(FakeWebSocket 记录 sent),
 * 不引 jsdom/RTL(禁新增依赖)。
 *
 * ── 2026-12-06(领域模型重构批 4):这次迁移换了什么键 ────────────────
 *  · 旧的大 store 拆三域:socket 在**连接域**(经 `attachSocket` 挂上),
 *    发送 / 乐观上屏 / `status` 在**对话域**(`stores/conversations.ts`),
 *    `modelId` / `provider` 在**连接域**;
 *  · 发话按**对话**:`send { conversationId, content }` —— 旧版 `projectId` +
 *    `sessionId` 两个键(发到哪个项目 / 哪条线)在批 4 合成这一个键(对话 id);
 *  · 消息类事件夹具必带 `sessionId`(它是对话 id;`applyEvent` 缺了它**抛**,不降级);
 *  · **退役**「首屏上下文 · decideInitialContext」整个 describe 里的 3 条
 *    (`decideInitialContext` / `loadBmStream` 已随旧 store 删除):首屏「打开哪一条」
 *    现在由地址判据 `decideConversationAddress`(`web/src/app/conversationAddress.ts`)
 *    决定,判据已由 `tests/web/conversation-address.test.ts` 全量钉住(裸地址落
 *    最近的一条 / 一条都没有 ⇒ 新对话 / 列表没回来 ⇒ 什么都不做),这里不抄第二份;
 *  · 其中「立项之后怎么切」两条改写成新模型下的对应行为(`project_opened` 按
 *    `conversationId` 认领:立项的那条对话自己变成项目对话,人不被切走)。
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { initAppSocket, getAppSocket } from "../../web/src/lib/appSocket.js";
import { applyEvent } from "../../web/src/stores/events.js";
import { useConnectionStore } from "../../web/src/stores/connection.js";
import { useConversationsStore } from "../../web/src/stores/conversations.js";
import { conversationLive, openFixtureConversation, resetStores } from "./_store";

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

beforeAll(() => {
  FakeWebSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeWebSocket);
  vi.stubGlobal("window", { location: { protocol: "http:", host: "127.0.0.1:5173" } });
});

afterAll(() => {
  vi.unstubAllGlobals();
});

/** 打开的那条对话(挂在 P 上)—— 发话按对话,不再按项目。 */
const P = "p-wire";
const C = "c-wire";

describe("App 级 socket 单例", () => {
  it("initAppSocket 建立单例:重复 init(StrictMode 双 effect)不再新建连接", () => {
    const s1 = initAppSocket();
    const s2 = initAppSocket();
    expect(s1).toBe(s2);
    expect(getAppSocket()).toBe(s1);
    // socket 同时交给连接域(attachSocket)—— 界面读连接状态走的是它
    expect(useConnectionStore.getState().socket).toBe(s1);
    expect(FakeWebSocket.instances.length).toBe(1);
    expect(FakeWebSocket.instances[0]!.url).toContain("/ws");
  });

  it("store 动作经单例发送契约里的 send 命令(按对话发话)", () => {
    expect(useConnectionStore.getState().socket).toBeTruthy();
    openFixtureConversation({ id: C, projectId: P });
    const inst = FakeWebSocket.instances[0]!;
    inst.sentMessages.length = 0;

    useConversationsStore.getState().sendMessage("你好");
    const parsed = inst.sentMessages.map((m) => JSON.parse(m) as Record<string, unknown>);
    // ⚠️ 发话按**对话**:`conversationId` 就是「哪条对话 / 哪条线」—— 旧版的
    // `projectId`(发到哪个项目)与 `sessionId`(哪条线)两个键合成了这一个。
    expect(
      parsed.some((c) => c.type === "send" && c.conversationId === C && c.content === "你好"),
    ).toBe(true);
    // 乐观上屏:用户那条消息立刻进 turns(不等 server 回 message_start)
    expect(useConversationsStore.getState().turns.some((t) => t.role === "user")).toBe(true);
  });

  it("server 事件 → applyEvent:ready:连接域只记「连上了」;此刻的状态归对话域", () => {
    const inst = FakeWebSocket.instances[0]!;
    // 2026-12-07 之前这一帧带 `modelId` / `provider` / `cwd`,这条测试喂的是 "m1" / "p1" ——
    // 而真服务端发的一直是写死的 null / null / "":**它证明的是一条真机上不存在的通道**。
    // 现在那一帧只有 `{ type: "ready" }`;「此刻用哪个模型」只有 GET /api/health 一个读面
    // (服务端那一侧由 tests/platform/settings-live.test.ts ④ 钉着)。
    inst.onmessage?.({ data: JSON.stringify({ type: "ready" }) });
    // 连接域里不许再有那两个字段 —— 多出来的字段只会让读它的人以为还有第二个来源。
    expect("modelId" in useConnectionStore.getState()).toBe(false);
    expect("provider" in useConnectionStore.getState()).toBe(false);
    expect(useConversationsStore.getState().status).toBe("idle");
  });

  it("onProject 只派发该项目的事件(eventProjectId 分派)", () => {
    const socket = getAppSocket()!;
    const seen: string[] = [];
    const off = socket.onProject("p-a", (e) => seen.push(e.type));
    const inst = FakeWebSocket.instances[0]!;
    // ⚠️ 消息类事件夹具必带 `sessionId`(每帧都过 `applyEvent`,缺了它按契约**抛**)
    // 别的项目的事件不该进来
    inst.onmessage?.({
      data: JSON.stringify({ type: "delta", projectId: "p-b", sessionId: "c-elsewhere", messageId: "m", text: "x" }),
    });
    // 本项目的事件要进来
    inst.onmessage?.({
      data: JSON.stringify({ type: "agent_end", projectId: "p-a", sessionId: "c-elsewhere", ts: 1 }),
    });
    off();
    inst.onmessage?.({
      data: JSON.stringify({ type: "agent_end", projectId: "p-a", sessionId: "c-elsewhere", ts: 2 }),
    });
    expect(seen).toEqual(["agent_end"]);
  });
});

// ── 立项之后的前端切换 ─────────────────────────────────────────────
//
// 2026-12-06(批 4)起 `project_opened` 按**对话**认领:事件带 `conversationId`。
// 没挂项目的对话里立项 ⇒ 那条对话**自己**变成新项目的项目对话(消息一条没搬),
// 人不用被切走,但「界面变了」这件事必须有解释;在别的对话里立的项 ⇒ 新项目另有
// 它自己的对话,给一条去那里的链接,不把人拽走。
// (旧版那两条「切到新项目 / 不拽走」钉的是 store 的 `projectId` 指针 —— 那个
//  指针已退场;对应的新行为是 `meta` 与 `contextNotice`,见下。)
describe("project_opened · 立项之后的前端切换", () => {
  /** 桩掉 fetch:立项那条路会补问一次运行态(`GET /api/projects/:id/live`)。 */
  function stubApi(routes: Record<string, unknown> = {}): void {
    vi.stubGlobal("fetch", async (url: string) => {
      const raw = String(url).replace("/api", "");
      const path = raw.split("?")[0] ?? raw;
      const hit = path in routes ? path : undefined;
      if (hit === undefined) {
        return { ok: false, status: 404, statusText: "Not Found", text: async () => "{}" };
      }
      return { ok: true, status: 200, statusText: "OK", text: async () => JSON.stringify(routes[hit]) };
    });
  }

  it("**在没挂项目的对话里**收到 project_opened → 这条对话自己变成那个项目的项目对话(人不被切走,但界面变了必须有解释)", () => {
    resetStores();
    openFixtureConversation({ id: C, projectId: null });
    stubApi({ "/projects/pj_new/live": { live: conversationLive([]) } });
    applyEvent({ type: "project_opened", projectId: "pj_new", name: "新项目", conversationId: C });
    const s = useConversationsStore.getState();
    // 人不用被切走:打开的还是这一条
    expect(s.conversationId).toBe(C);
    // 但它的类别与挂的项目变了 —— 那句话后面不再需要链接(就是这一条)
    expect(s.meta?.kind).toBe("project");
    expect(s.meta?.projectId).toBe("pj_new");
    expect(s.contextNotice?.text).toContain("已立项");
    expect(s.contextNotice?.conversationId).toBeNull();
  });

  it("**在别的项目的对话里**收到 project_opened → 不把用户拽走(给一条去那边的链接,列表该刷新)", () => {
    resetStores();
    openFixtureConversation({ id: C, projectId: "pj_a" });
    const revBefore = useConversationsStore.getState().conversationsRevision;
    applyEvent({ type: "project_opened", projectId: "pj_b", name: "另一个", conversationId: "c_other" });
    const s = useConversationsStore.getState();
    expect(s.conversationId).toBe(C);
    expect(s.meta?.projectId).toBe("pj_a");
    // 界面变了这件事必须有解释,且带去那条对话的链接
    expect(s.contextNotice?.conversationId).toBe("c_other");
    // 历史该重拉(列表要补上新项目那一行)
    expect(useConversationsStore.getState().conversationsRevision).toBe(revBefore + 1);
  });
});
