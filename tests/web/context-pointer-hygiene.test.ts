/**
 * 上下文指针的卫生(migration 024 的后续;2026-12-06 领域模型重构批 4 按单条对话改写)
 *
 * ── 真机事故(2026-10-06 22:14)────────────────────────────────────
 *
 * 用户在**没挂项目的对话**里发了一句「之前做的美股自动化交易平台方案设计,7 份报告太
 * 繁琐了,给我合成一份报告」,然后**没有人回应**。
 *
 * 库里的现场:那句话**落库了**(没挂项目的对话里),业务经理也确实在跑(3 分 50 秒后
 * 开了 v2 项目)。所以不是「没收到」也不是「没执行」——是**界面这一侧**。
 *
 * 根因是 `startIntake()` **没有清 `sessionId`**:用户从项目 A 的对话切回没挂项目的对话,
 * `projectId=null`、`intakeActive=true`,**但 `sessionId` 还留着 A 的那条** ⇒ 发消息时
 * 把 A 的会话 id 一起发出去 ⇒ 服务端校验归属失败(`code: not_found`),消息被拒 ⇒
 * 用户只看到自己的乐观上屏气泡,然后什么都没有。
 *
 * ⚠️ 这条链路**不需要任何异常**:每一个动作都是正常点击。所以它极难被发现,
 * 而它的表现(「发了没人应」)与「服务端挂了」一模一样。
 *
 * ── 2026-12-06:那起事故在新模型下长什么样 ────────────────────────
 * 「当前」只有一样:**此刻打开的那条对话**(`conversationId`);发送只带
 * `{ conversationId, content }`。旧的三件套(`projectId` / `intakeActive` / `sessionId`)
 * 与 `startIntake()` 都退场 —— 「换上下文时漏清一个指针」这类 bug **没有第二个指针可漏**。
 * 仍然要钉的(每条各是一次真机事故的形状):
 *
 *   ① 从一条对话切到「新对话」草稿 ⇒ 发出去的 `conversationId` 是 `null`,**不带上一条的 id**;
 *   ② 在某条对话里 ⇒ 发出去的就是它的 id(正样本自检:① 不是因为「压根没发出去」才绿);
 *   ③ 没挂项目的对话里立项 ⇒ 这条对话**自己变成**项目对话(人不被切走、消息一条没搬),
 *      而且**带一句解释** —— 静默换掉界面就是「没人回应」的来源;
 *   ④ 在别的对话里立项 ⇒ 不拽走,给一条「去它的对话」的链接;
 *   ⑤ 提示不跟着人走到别的对话里(换一条就清),发消息之后也消失。
 *   ⑥ 中断指令同样只带对话 id;新对话草稿里没有可停的东西 ⇒ 不发。
 */
import { beforeEach, describe, expect, it } from "vitest";
import type { Turn } from "../../web/src/entities/turn";
import { applyEvent } from "../../web/src/stores/events";
import { useConversationsStore } from "../../web/src/stores/conversations";
import { useProjectsStore } from "../../web/src/stores/projects";
import { attachFakeSocket, openFixtureConversation, resetStores } from "./_store";

const turn = (id: string): Turn => ({
  id, projectId: null, sessionId: "c_free", role: "user",
  blocks: [{ kind: "text", text: id }], startedAt: 1, agentId: null,
  origin: { source: "turn", trigger: { kind: "user" } },
});

beforeEach(() => {
  resetStores();
});

describe("①② 发出去的只带「此刻打开的那条对话」", () => {
  it("从一条对话切到「新对话」草稿 ⇒ 发出去的 conversationId 是 null,不带上一条的 id", async () => {
    openFixtureConversation({ id: "c_A", projectId: "pA" });
    const socket = attachFakeSocket();
    // 切到新对话(地址 `?conversation=new` 落到 store 的那一步)
    await useConversationsStore.getState().openConversation(null);
    expect(useConversationsStore.getState().sendMessage("谈一个新项目")).toBe(true);
    expect(socket.sent).toHaveLength(1);
    expect(socket.sent[0]).toEqual({ type: "send", conversationId: null, content: "谈一个新项目" });
    // ⚠️ 这条是 2026-10-06 那次修的全部:**上一条对话的 id 不能带进新对话**
    expect(JSON.stringify(socket.sent[0]), "上一条对话的 id 不能跟着发出去").not.toContain("c_A");
  });

  it("⚠️ 正样本自检:在某条对话里 ⇒ 发出去的就是它的 id,而且只有这三个键", () => {
    openFixtureConversation({ id: "c_A", projectId: "pA" });
    const socket = attachFakeSocket();
    expect(useConversationsStore.getState().sendMessage("在吗")).toBe(true);
    expect(socket.sent).toEqual([{ type: "send", conversationId: "c_A", content: "在吗" }]);
    // 没有「项目」「会话」那两维 —— 发给谁由打开的是哪条对话决定,多一维就多一条能错的路径
    expect(Object.keys(socket.sent[0] as object).sort()).toEqual(["content", "conversationId", "type"]);
  });

  it("⑥ 中断指令同样只带对话 id;新对话草稿里没有可停的东西 ⇒ 不发、返回 false", () => {
    openFixtureConversation({ id: "c_A", projectId: "pA" });
    const socket = attachFakeSocket();
    expect(useConversationsStore.getState().sendInterrupt()).toBe(true);
    expect(socket.sent).toEqual([{ type: "interrupt", conversationId: "c_A", channel: "client" }]);
    socket.sent.length = 0;
    useConversationsStore.getState().openConversation(null);
    expect(useConversationsStore.getState().sendInterrupt()).toBe(false);
    expect(socket.sent).toEqual([]);
  });
});

describe("③④ 立项之后:界面变了这件事必须有解释", () => {
  it("★ 没挂项目的对话里立项 ⇒ 这条对话自己变成项目对话:人不被切走、消息一条没搬、带一句解释", () => {
    openFixtureConversation({ id: "c_free", projectId: null });
    useConversationsStore.setState({ turns: [turn("u1"), turn("a1")] });
    applyEvent({ type: "project_opened", projectId: "p_new", name: "新项目", conversationId: "c_free" });

    const s = useConversationsStore.getState();
    // 人不被切走:还是这一条(它从没挂项目的对话变成了 p_new 的项目对话)
    expect([s.conversationId, s.draft]).toEqual(["c_free", false]);
    expect(s.meta).toEqual({ kind: "project", projectId: "p_new", archivedAt: null });
    // 消息一条没搬:手上这一份原样在(立项不再「把接待的消息迁进新项目、再删掉原对话」)
    expect(s.turns.map((t) => t.id)).toEqual(["u1", "a1"]);
    // 切换必须有解释 —— 说清「这段对话从现在起是这个项目的对话」;不需要「去别处」的链接
    expect(s.contextNotice).toEqual({
      text: "已立项「新项目」—— 这段对话从现在起是这个项目的对话。",
      conversationId: null,
    });
    // 两个列表都要重拉(项目列表多了它;历史里这一行的类别 / 标题变了)
    expect(useProjectsStore.getState().projectsRevision).toBe(1);
    expect(s.conversationsRevision).toBe(1);
    expect(s.error).toBeNull();
  });

  it("在一条已经挂了项目的对话里又立了一个 ⇒ 不拽走;解释后面跟一条去它(新项目的对话)的链接", () => {
    openFixtureConversation({ id: "c_p1", projectId: "p1" });
    applyEvent({ type: "project_opened", projectId: "p_new", name: "新项目", conversationId: "c_new" });

    const s = useConversationsStore.getState();
    expect(s.conversationId).toBe("c_p1");
    expect(s.meta).toMatchObject({ kind: "project", projectId: "p1" });
    expect(s.contextNotice).toEqual({ text: "已立项「新项目」。", conversationId: "c_new" });
    expect(useProjectsStore.getState().projectsRevision).toBe(1);
    expect(s.conversationsRevision).toBe(1);
  });

  it("⑤a 换一条对话 ⇒ 上一条的解释不跟着走", async () => {
    openFixtureConversation({ id: "c_p1", projectId: "p1" });
    applyEvent({ type: "project_opened", projectId: "p_new", name: "新项目", conversationId: "c_new" });
    expect(useConversationsStore.getState().contextNotice).not.toBeNull();
    await useConversationsStore.getState().openConversation("c_p2");
    expect(useConversationsStore.getState().contextNotice).toBeNull();
  });

  it("⑤b 发消息后提示消失 —— 它已经完成使命,不该一直挂着", () => {
    openFixtureConversation({ id: "c_free", projectId: null });
    useConversationsStore.setState({ contextNotice: { text: "已立项「新项目」。", conversationId: null } });
    attachFakeSocket();
    expect(useConversationsStore.getState().sendMessage("开始吧")).toBe(true);
    expect(useConversationsStore.getState().contextNotice).toBeNull();
  });
});
