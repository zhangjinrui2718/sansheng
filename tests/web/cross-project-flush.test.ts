/**
 * bug② · **跨项目 flush 串扰**(A2 实测报的)
 *
 * ── 现场 ────────────────────────────────────────────────────────
 *
 * `appSocket.ts` 把一个 WS 连接上的**全部**事件无条件灌进 store:
 *
 *     sock.on((e) => useChatStore.getState().applyEvent(e))
 *
 * 而 `hub.broadcast()`(`transport/hub.ts:170`)是**向所有连接扇出、不按项目过滤**。
 * 于是「用户坐在项目 A 看它流」与「排空器在项目 B 跑 pm/qa」共用同一条事件流:
 *
 *     A message_start(a1) → A delta(a1,"前半")
 *     B message_start(b1) → B delta(b1,"B 的产出")
 *     B agent_end        ← **修前:把 A 的轮一起 flush 出表,并清空 inFlight**
 *     A delta(a1,"后半") ← **修前:表里没有 a1 ⇒ 整段丢字(A 被截断)**
 *     A agent_end
 *
 * 丢字发生在**数据层**(`delta` 按 `messageId` 认领,找不到就丢 —— 那是
 * §2.10.3「不猜角色」的同一条纪律),**不是渲染层能救的**:渲染层再聪明也看不到
 * 一个从没进过 `inFlight` 的 delta。
 *
 * ⚠️ **严重度**:修前**同样会截断** —— 单槽时代 `delta` 的守卫是
 * `const cur = get().currentTurn; if (!cur) return;`(`git show b5dac9b^:
 * web/src/stores/chat.ts` 第 363-364 行),B 的 `agent_end` 把 `currentTurn`
 * 置 null 之后,A 的迟到 delta 一样被丢。**所以这不是 A2 引入的**;A2 改变的是
 * 「一次 `agent_end` 能 flush 几轮」—— 那个 N 现在**可以跨项目**。
 *
 * ── 修法 ────────────────────────────────────────────────────────
 *
 * 轮本身就记着自己属于哪个上下文,`agent_end` **只 flush 自己那个上下文的轮**。
 *
 * ── 2026-12-06(领域模型重构批 4):键从「项目」换成「对话」──────────
 * 批 3 起没挂项目的对话各跑各的,它们的 `projectId` **都是 `null`** —— 再按项目收,
 * 这起事故就换了件衣服回来(一条对话的收口把另一条正在流的轮冲掉)。所以:
 *
 *   · 轮记着**它在哪条对话**上(`Turn.sessionId`,与七条消息类事件必填的 `sessionId` 同义);
 *   · `agent_end` 按 `sessionId` **恒等比较**只收自己那条对话的轮;
 *   · 而且只有**当前打开的那条对话**的轮才落进 `turns`(别的对话的轮收口即出表 ——
 *     它们在各自的历史里,打开时由 REST 交出已落库的那一份)。
 *
 * 下面每一条用例都换成了这个键;最后一条是「两条没挂项目的对话」—— 那正是换了键才堵得住的洞。
 *
 * ── 探针的正负样本(三类静默失败纪律)─────────────────────────────
 *
 * 每个诊断都要拿已知答案的样本自检,所以本文件既有**必须命中**的样本,也有
 * **必须不命中**的:
 *   - 负样本:`agent_end` 对自己那条对话的轮**必须照样 flush**(修复不许把
 *     `agent_end` 变成空操作)、两条没挂项目的对话之间不许互相清、
 *     `tool_start` 建出来的轮也必须带上下文(第二个建轮点最容易漏)。
 *   - 正样本:交错的 B `agent_end` **不许碰** A 的轮。
 */
import { beforeEach, describe, expect, it } from "vitest";
import { applyEvent } from "../../web/src/stores/events.js";
import { inFlightTurns, useConversationsStore } from "../../web/src/stores/conversations.js";
import { fixtureConversationRow, openFixtureConversation, resetStores } from "./_store.js";

/** 两块地:A = 用户正开着的对话(挂在 PA 上),B = 另一条对话(挂在 PB 上,排空器在后台跑)。 */
const PA = "p-alpha";
const PB = "p-beta";
const CA = "c-alpha";
const CB = "c-beta";
const BM = "ag_bm";
const PM = "ag_pm";

beforeEach(() => {
  resetStores();
  openFixtureConversation({ id: CA, projectId: PA });
});

const textsOf = (id: string): string[] =>
  (useConversationsStore.getState().turns.find((t) => t.id === id)?.blocks ?? [])
    .filter((b): b is { kind: "text"; text: string } => b.kind === "text")
    .map((b) => b.text);

describe("bug② · 交错的两个上下文:同一条 WS 上的 agent_end 不许跨上下文 flush", () => {
  it("**正样本**:B 的 agent_end 清不动 A 正在流的轮,A 的迟到 delta 不丢字", () => {
    const s = () => useConversationsStore.getState();
    // 两条对话历史列表里都有(左栏取回过)⇒ 下面「历史重拉」的计数里只有收口那一次
    useConversationsStore.setState({
      conversations: [
        fixtureConversationRow({ id: CA, projectId: PA }),
        fixtureConversationRow({ id: CB, projectId: PB }),
      ],
    });
    const revBefore = s().conversationsRevision;

    // ── A:用户正开着的对话,一轮正在流 ──
    applyEvent({ type: "message_start", projectId: PA, sessionId: CA, messageId: "a1", role: "assistant", agentId: BM , source: "turn", trigger: { kind: "user" }});
    applyEvent({ type: "delta", projectId: PA, sessionId: CA, messageId: "a1", text: "前半" });

    // ── B:排空器在后台跑出来的一个回合 ──
    applyEvent({ type: "message_start", projectId: PB, sessionId: CB, messageId: "b1", role: "assistant", agentId: PM , source: "turn", trigger: { kind: "todo", todoKind: "decompose_project" }});
    applyEvent({ type: "delta", projectId: PB, sessionId: CB, messageId: "b1", text: "B 的产出" });
    // B 里还有一轮是**对甲方说的**(交代下游结果)—— 与 b1 同一个上下文、同一个 agent_end
    applyEvent({ type: "message_start", projectId: PB, sessionId: CB, messageId: "b2", role: "assistant", agentId: BM , source: "turn", trigger: { kind: "todo", todoKind: "report_downstream" }});
    applyEvent({ type: "delta", projectId: PB, sessionId: CB, messageId: "b2", text: "B 向甲方交代" });
    applyEvent({ type: "agent_end", projectId: PB, sessionId: CB, ts: 1 });

    // ① A 的轮**还在表里**(修复前:被 B 的 agent_end 一起 flush 掉 ⇒ undefined)
    expect(s().inFlight["a1"]).toBeDefined();
    // ② B 自己那两轮照常收口(修复不许把 agent_end 变成空操作)。
    //    ⚠️ 它们属于**另一条对话** ⇒ 都出表,而且都不进**这一条**的流
    //    (b2 是面向甲方的那一轮,它落在 B 自己的对话里;历史那一行该刷新)。
    expect(s().inFlight["b1"]).toBeUndefined();
    expect(s().inFlight["b2"]).toBeUndefined();
    expect(s().turns.map((t) => t.id)).toEqual([]);
    expect(s().conversationsRevision - revBefore, "B 那一行(最后一条 / 未读)该刷新;且只有收口这一次").toBe(1);

    // ③ A 的迟到 delta 仍进它自己那一轮(修复前:表里没有 a1 ⇒ 整段丢字)
    applyEvent({ type: "delta", projectId: PA, sessionId: CA, messageId: "a1", text: "后半" });
    applyEvent({ type: "agent_end", projectId: PA, sessionId: CA, ts: 2 });

    // 修复前这里只有 ["前半"] —— 「后半」从没进过任何一轮(数据层截断)
    expect(textsOf("a1")).toEqual(["前半后半"]);
    expect(s().inFlight).toEqual({});
  });

  it("**正样本**:B 的 agent_end 不许把「A 还在推演」的状态改成 idle(那会让顶部状态与输入框措辞提前变回就绪)", () => {
    const s = () => useConversationsStore.getState();
    applyEvent({ type: "message_start", projectId: PA, sessionId: CA, messageId: "a1", role: "assistant", agentId: BM , source: "turn", trigger: { kind: "user" }});
    expect(s().status).toBe("streaming");

    applyEvent({ type: "message_start", projectId: PB, sessionId: CB, messageId: "b1", role: "assistant", agentId: PM , source: "turn", trigger: { kind: "todo", todoKind: "decompose_project" }});
    applyEvent({ type: "agent_end", projectId: PB, sessionId: CB, ts: 1 });

    // 修复前:idle —— 顶部「推演中」那盏灯与输入框的状态行(「正在回答 · 现在发的话
    // 会补进这一轮」)都吃这同一个值 ⇒ 灯提前熄、措辞提前变回「就绪」,而 A 还在流。
    // (2026-11-25 起回答期间本来就可以再发一句 —— 那句话会补进 A,不是「提前解锁」。)
    expect(s().status).toBe("streaming");

    // 收口自己那一轮之后才回 idle
    applyEvent({ type: "agent_end", projectId: PA, sessionId: CA, ts: 2 });
    expect(s().status).toBe("idle");
  });

  it("**正样本**:`tool_start` 建出来的轮也带着自己的上下文(第二个建轮点)", () => {
    const s = () => useConversationsStore.getState();
    // B 的轮只由 tool_start 建出来(message_start 缺席 —— 那是允许的,§2.10.2)
    applyEvent({
      type: "tool_start", projectId: PB, sessionId: CB, messageId: "b-tool", agentId: PM,
      tool: { id: "t1", name: "decompose_project" },
    });
    // A 的 agent_end 不许碰它:A 在 B 之后收口
    applyEvent({ type: "message_start", projectId: PA, sessionId: CA, messageId: "a1", role: "assistant", agentId: BM , source: "turn", trigger: { kind: "user" }});
    applyEvent({ type: "agent_end", projectId: PA, sessionId: CA, ts: 1 });
    expect(s().inFlight["b-tool"]).toBeDefined();

    // 反过来,B 自己的孩子自己收(它是内部回合 ⇒ 出表;而且它属于 B,不进当前这条的流)
    applyEvent({ type: "agent_end", projectId: PB, sessionId: CB, ts: 2 });
    expect(s().inFlight["b-tool"]).toBeUndefined();
    expect(s().inFlight).toEqual({});
    expect(s().turns.map((t) => t.id)).toEqual(["a1"]);
  });

  it("**负样本/边界**:没挂项目的对话(`projectId: null`)与挂了项目的对话各收各的(null 是一个真坐标,不是「通配」)", () => {
    const s = () => useConversationsStore.getState();
    // 一条没挂项目的对话正在流 + 当前这条(挂在 PA 上)正在流,同时存在
    applyEvent({ type: "message_start", projectId: PA, sessionId: CA, messageId: "a1", role: "assistant", agentId: BM , source: "turn", trigger: { kind: "user" }});
    applyEvent({ type: "message_start", projectId: null, sessionId: "c-free", messageId: "i1", role: "assistant", agentId: BM , source: "turn", trigger: { kind: "user" }});
    applyEvent({ type: "agent_end", projectId: null, sessionId: "c-free", ts: 1 });

    // 没挂项目那条的 agent_end 只收它自己那一轮;当前这条的不受影响、也不进当前这条的流
    expect(s().inFlight["i1"]).toBeUndefined();
    expect(s().inFlight["a1"]).toBeDefined();
    expect(s().turns).toEqual([]);
    expect(s().status, "当前这条还在流").toBe("streaming");

    // A 的 agent_end 只收 A 那一条 ⇒ 只有 a1 落进当前这条的流
    applyEvent({ type: "agent_end", projectId: PA, sessionId: CA, ts: 2 });
    expect(s().inFlight).toEqual({});
    expect(s().inFlightOrder).toEqual([]);
    expect(s().turns.map((t) => t.id)).toEqual(["a1"]);
  });

  it("★ **两条没挂项目的对话**(`projectId` 都是 null):一条收口不许动另一条正在流的轮 —— 按项目收时这里就是同一块地", () => {
    const s = () => useConversationsStore.getState();
    // 当前开着的这条没挂项目,一轮正在流
    openFixtureConversation({ id: "c-free-a", projectId: null });
    applyEvent({ type: "message_start", projectId: null, sessionId: "c-free-a", messageId: "a1", role: "assistant", agentId: BM , source: "turn", trigger: { kind: "user" }});
    applyEvent({ type: "delta", projectId: null, sessionId: "c-free-a", messageId: "a1", text: "前半" });
    // 另一条没挂项目的对话(别的页签 / 别的窗口开的)一轮也正在流,而且先收口
    applyEvent({ type: "message_start", projectId: null, sessionId: "c-free-b", messageId: "b1", role: "assistant", agentId: BM , source: "turn", trigger: { kind: "user" }});
    applyEvent({ type: "delta", projectId: null, sessionId: "c-free-b", messageId: "b1", text: "那边的话" });
    applyEvent({ type: "agent_end", projectId: null, sessionId: "c-free-b", ts: 1 });

    // 当前这条的轮还在表里、状态还是「推演中」、迟到 delta 不丢
    expect(s().inFlight["a1"]).toBeDefined();
    expect(s().status).toBe("streaming");
    expect(s().turns).toEqual([]);
    applyEvent({ type: "delta", projectId: null, sessionId: "c-free-a", messageId: "a1", text: "后半" });
    applyEvent({ type: "agent_end", projectId: null, sessionId: "c-free-a", ts: 2 });
    expect(textsOf("a1")).toEqual(["前半后半"]);
    expect(s().status).toBe("idle");
  });

  it("**负样本**:同一个项目里两条消息照旧一起 flush(修复不许伤单项目路径)", () => {
    const s = () => useConversationsStore.getState();
    applyEvent({ type: "message_start", projectId: PA, sessionId: CA, messageId: "a1", role: "assistant", agentId: BM , source: "turn", trigger: { kind: "user" }});
    applyEvent({ type: "message_start", projectId: PA, sessionId: CA, messageId: "a2", role: "assistant", agentId: BM , source: "turn", trigger: { kind: "user" }});
    applyEvent({ type: "delta", projectId: PA, sessionId: CA, messageId: "a1", text: "AAA" });
    applyEvent({ type: "delta", projectId: PA, sessionId: CA, messageId: "a2", text: "BBB" });
    applyEvent({ type: "agent_end", projectId: PA, sessionId: CA, ts: 1 });

    // 同一条对话的整张表按开始顺序一起收口(A2 的原始语义,一字不改)
    expect(s().turns.map((t) => t.id)).toEqual(["a1", "a2"]);
    expect(s().inFlight).toEqual({});
    expect(s().inFlightOrder).toEqual([]);
    expect(s().currentTurn).toBeNull();
    expect(inFlightTurns(s())).toEqual([]);
  });

  it("**负样本**:别的项目的 agent_end 不许把 A 的 `currentTurn` 兼容指针打空", () => {
    const s = () => useConversationsStore.getState();
    applyEvent({ type: "message_start", projectId: PA, sessionId: CA, messageId: "a1", role: "assistant", agentId: BM , source: "turn", trigger: { kind: "user" }});
    applyEvent({ type: "message_start", projectId: PB, sessionId: CB, messageId: "b1", role: "assistant", agentId: PM , source: "turn", trigger: { kind: "todo", todoKind: "decompose_project" }});
    // 指针此刻在 B 上(最后写入的是 B)——
    applyEvent({ type: "agent_end", projectId: PB, sessionId: CB, ts: 1 });
    // B 收口后指针必须落回**还活着的那一轮**,不能是 null / 也不能指向已收口的 b1
    expect(s().currentTurn?.id).toBe("a1");
    applyEvent({ type: "agent_end", projectId: PA, sessionId: CA, ts: 2 });
    expect(s().currentTurn).toBeNull();
  });
});
