/**
 * 业务经理页的两份读面(2026-12-04 · 批 1.1;2026-12-06 批 4 随「跨项目的流」退役改成按对话)
 *
 * ── 这两份读面证明什么 ──────────────────────────────────────────
 *
 * 「业务经理管很多项目、项目是一份列表」在**读面**上是两件事:一条对话的消息
 * (`conversationMessagesOf`,`GET /api/conversations/:id/messages`)+ 每个项目一份表态事实
 * (`listBmActions`)。这里钉的是读面本身的这几条:
 *
 *   ① **一条对话的全序与坐标**:按 `(createdAt, id)` 升序,每条自带 `projectId` /
 *      `sessionId`(既有)+ `projectName` / `sessionLabel` / `sessionKind`;头上有服务端
 *      算好的 `title`;对话不存在 ⇒ `null`(端点 404);
 *   ② **窗口是这条对话的最新 `limit` 条**,`more` 说还有没有更早的;
 *      **窗口切在「可能上甲方通道」的行上**:内部待办叫醒的回合不进窗口 ——
 *      不然它们把上得了屏的消息挤出窗口;
 *   ③ **游标翻页不重不漏**(含同毫秒的现场;两个方向);
 *   ④ **表态事实按项目分家**:每个项目的 `questions` / `answered` / 工作项里
 *      **只有它自己的**(串了项目 = 把乙项目的待办显示在甲项目名下)。
 *
 * ⚠️ 2026-12-04 那条「跨项目的流」(`listClientFacingMessages`,把所有项目的消息并成
 * 一条时间线)已于批 4 退役:对话历史是**列表**,主区是**一条对话**。切页那一套
 * (窗口 + 两个方向的游标 + 预筛)原样留给单条对话,下面钉的就是它。

 * ⚠️ 判据不在这里:哪些是「待你动作」、哪些塌缩成一行事实,仍然只在
 * `web/src/entities/streamCards.ts`;预筛与前端 `channelOf` 的一致性由
 * `tests/web/bm-stream-surface.test.ts` 跨边界钉住。
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { openPlatformMemoryDb } from "../../src/platform/storage/index.js";
import { createPlatformApp, type HttpDeps } from "../../src/platform/transport/http.js";
import { insertAgent } from "../../src/platform/storage/repo/agents.js";
import { insertProject, addMember } from "../../src/platform/storage/repo/projects.js";
import { insertWork } from "../../src/platform/storage/repo/works.js";
import { insertArtifact, setArtifactStatus } from "../../src/platform/storage/repo/artifacts.js";
import {
  markClientQuestionAnswered, recordClientQuestion,
} from "../../src/platform/storage/repo/clientQuestions.js";
import {
  appendSessionMessage, insertSession,
} from "../../src/platform/storage/repo/sessions.js";
import {
  BM_STREAM_PAGE, conversationMessagesOf, listBmActions,
} from "../../src/platform/transport/views.js";

let db: ReturnType<typeof openPlatformMemoryDb>;
const T = 1_700_000_000_000;

beforeEach(() => {
  db = openPlatformMemoryDb();
  insertAgent(db, { id: "bm", role: "business_manager", specialization: null, displayName: "业务经理", createdAt: 1 });
  insertAgent(db, { id: "cw", role: "coding_worker", specialization: "engineering", displayName: "工程师", createdAt: 1 });
  for (const [id, name] of [["p1", "甲项目"], ["p2", "乙项目"]] as const) {
    insertProject(db, { id, name, client: "甲方", goal: "g", status: "active", createdAt: 1 });
    addMember(db, id, "bm", 1);
    addMember(db, id, "cw", 1);
  }
});
afterEach(() => db.close());

/** 只挂 HTTP 的轻装配(与 `project-messages-window.test.ts` 同款)—— 钉端点本身。 */
function app() {
  const deps: HttpDeps = {
    db,
    dataDir: "/tmp/bm-read-faces-test",
    cwd: "/tmp",
    personaName: "三生",
    version: "test",
    modelId: null,
    provider: null,
    hasAnyProvider: false,
    now: () => T,
    newId: (prefix) => `${prefix}_x`,
    reset: () => ({ cleared: [], totalRows: 0 }),
    harnessDirs: { dataDir: "/tmp/bm-read-faces-test", factoryDir: "/tmp/bm-read-faces-test-factory" },
    settings: {
      read: () => ({}),
      write: async () => ({ ok: true as const, settings: {} }),
      providers: () => [],
    },
  };
  return createPlatformApp(deps);
}

type Kind = "user" | "assistant" | "thinking" | "tool" | "system";
type TodoKind =
  | "handover" | "execute_work" | "review_work" | "report_downstream" | "resume_client" | "rework";

type Envelope = {
  /** 说话人;`null` = 甲方自己。缺省 = 面向甲方的那个角色 */
  agentId?: string | null;
  kind?: Kind;
  originSource?: "turn" | "broadcast" | null;
  triggerKind?: "user" | "todo" | null;
  todoKind?: TodoKind | null;
};

/** 落一行消息。缺省形状 = 甲方亲口发起的那一轮;封套由 `env` 给(三列必须自洽)。 */
function say(
  sessionId: string, id: string, content: string, at: number,
  env: Envelope = {},
): void {
  const agentId = env.agentId === undefined ? "bm" : env.agentId;
  appendSessionMessage(db, {
    id, sessionId, agentId,
    kind: env.kind ?? (agentId === null ? "user" : "assistant"),
    content, createdAt: at,
    originSource: env.originSource === undefined ? "turn" : env.originSource,
    triggerKind: env.triggerKind === undefined ? "user" : env.triggerKind,
    todoKind: env.todoKind ?? null,
  });
}

type Query = NonNullable<Parameters<typeof conversationMessagesOf>[2]>;

/** 一条对话的那一页(夹具里固定读 `s1`);对话不存在时 `page()` 自己抛,免得断言空转。 */
function page(q: Query = {}, conversationId = "s1") {
  const r = conversationMessagesOf(db, conversationId, q);
  if (r === null) throw new Error(`夹具里的对话 ${conversationId} 不存在`);
  return r;
}
const ids = (q: Query = {}): string[] => page(q).messages.map((m) => m.id);

describe("① conversationMessagesOf · 一条对话的全序 / 坐标 / 不存在", () => {
  it("升序;每条带项目名与这条对话的标签;头上有服务端算好的标题", () => {
    insertSession(db, { id: "s1", projectId: "p1", createdAt: T, kind: "project" });
    say("s1", "m2", "后说的", T + 20);
    say("s1", "m1", "先说的", T + 10);
    const r = page();
    expect(r.messages.map((x) => x.id)).toEqual(["m1", "m2"]);
    expect(r.messages[0]).toMatchObject({
      projectId: "p1", sessionId: "s1", projectName: "甲项目", sessionLabel: "主对话", sessionKind: "project",
    });
    // 标题 = 项目名(项目对话)—— 与对话列表同一个判据,页头不依赖「这一条在列表里」
    expect(r.conversation).toMatchObject({ id: "s1", kind: "project", projectId: "p1", title: "甲项目" });
  });

  it("没挂项目的对话:`projectName` 是 null(不是空串,也不是「未命名」);标题 = 甲方第一句话的前 24 个字", () => {
    insertSession(db, { id: "s1", projectId: null, createdAt: T, kind: "open" });
    say("s1", "m0", "我想做一个   能自动复盘的交易系统,顺便把  数据 也管起来", T, { agentId: null });
    say("s1", "m1", "好,我先确认几件事", T + 1);
    const r = page();
    expect(r.messages.every((x) => x.projectId === null && x.projectName === null)).toBe(true);
    // 折叠空白后取前 24 个字(「…数据 」后面那个空格在截断处 ⇒ 去掉),超出加省略号
    expect(r.conversation.title, "空白折叠、按字符截到 24 个").toBe("我想做一个 能自动复盘的交易系统,顺便把 数据…");
  });

  it("同一毫秒的几条按 id 二次排序(全序:两次调用结果一样)", () => {
    // ⚠️ 夹具故意让**写入顺序既不是 id 顺序、也不是它的反序**(a, c, b):
    // SQL 对并列键的次序是不确定的 —— 两行、或者写入顺序恰好等于 id 顺序时,
    // 「把第二键删掉」这个变异会碰巧看不出来。
    insertSession(db, { id: "s1", projectId: "p1", createdAt: T, kind: "project" });
    say("s1", "m_a", "先写、id 最小", T);
    say("s1", "m_c", "再写、id 最大", T);
    say("s1", "m_b", "最后写、id 居中", T);
    expect(ids(), "同毫秒的第二键必须是 id(不是写入顺序)").toEqual(["m_a", "m_b", "m_c"]);
    expect(ids(), "两次读一模一样(不漂)").toEqual(["m_a", "m_b", "m_c"]);
  });

  it("标签:交付对话用交付物标题;没起名的对话是「对话」;项目对话不标线名", () => {
    // 交付对话引用工件(外键)⇒ 工件先建
    insertArtifact(db, {
      id: "art_1", projectId: "p1", conversationId: null, kind: "deliverable", status: "accepted",
      authorAgentId: "cw", title: "T+1 模拟盘服务",
      bodyPath: "artifacts/art_1.md", bodySha256: "f".repeat(64), bodyBytes: 3,
      metadataJson: null, createdAt: T, updatedAt: T,
    });
    insertSession(db, { id: "s2", projectId: "p1", createdAt: T, kind: "open", title: null });
    insertSession(db, { id: "s3", projectId: "p1", createdAt: T, kind: "delivery", deliverableArtifactId: "art_1" });
    say("s2", "m2", "另开的线", T + 2);
    say("s3", "m3", "交付说明", T + 3, { originSource: "broadcast", triggerKind: null });
    expect(page({}, "s2").messages[0]).toMatchObject({ sessionLabel: "对话", sessionKind: "open" });
    // 标题是**服务端**算的:这条对话还没有标题字段,页头拿到的却是交付物的名字
    expect(page({}, "s3").conversation.title).toBe("T+1 模拟盘服务");
    expect(page({}, "s3").messages[0]).toMatchObject({ sessionLabel: "T+1 模拟盘服务", sessionKind: "delivery" });
  });

  it("对话不存在 ⇒ `null`(端点回 404 —— **不是空列表**:空列表在界面上与「还没说话」长得一样)", async () => {
    insertSession(db, { id: "s1", projectId: "p1", createdAt: T, kind: "project" });
    expect(conversationMessagesOf(db, "s_nope", {})).toBeNull();
    const res = await app().request("/api/conversations/s_nope/messages");
    expect(res.status).toBe(404);
    const ok = await app().request("/api/conversations/s1/messages");
    expect(ok.status).toBe(200);
  });
});

describe("② 窗口是这条对话的最新 N 条 · more · 预筛", () => {
  it("★ 最新 N 条 + `more` 说还有没有更早的;全取回来了 ⇒ more 为假", () => {
    insertSession(db, { id: "s1", projectId: "p1", createdAt: T, kind: "project" });
    for (let i = 0; i < 5; i++) say("s1", `b${i}`, `第 ${i} 句`, T + 100 + i);
    const two = page({ limit: 2 });
    expect(two.messages.map((m) => m.id), "最新 2 条").toEqual(["b3", "b4"]);
    expect(two.more, "更早的还有").toBe(true);
    const all = page({ limit: 6 });
    expect(all.messages.map((m) => m.id)).toEqual(["b0", "b1", "b2", "b3", "b4"]);
    expect(all.more).toBe(false);
    expect(BM_STREAM_PAGE, "缺省一页 200(前端 CONVERSATION_PAGE 与它同一个数)").toBe(200);
  });

  it("limit ≤ 0 ⇒ 一条都不要、more 为假(不是「不设上限」)", () => {
    insertSession(db, { id: "s1", projectId: "p1", createdAt: T, kind: "project" });
    say("s1", "m1", "一句", T);
    expect(page({ limit: 0 })).toEqual({ conversation: expect.any(Object), messages: [], more: false });
    expect(page({ limit: -5 }).messages).toEqual([]);
  });

  it("★ 预筛:内部待办叫醒的回合不进窗口 —— 不然它们把上得了屏的消息挤出去", () => {
    insertSession(db, { id: "s1", projectId: "p1", createdAt: T, kind: "project" });
    // 甲方那一句**最早**;它后面跟着 60 条内部推演(两个角色、思考与工具都有)
    say("s1", "u0", "甲方的一句", T, { agentId: null });
    for (let i = 0; i < 20; i++) {
      say("s1", `w${i}`, `执行 ${i}`, T + 1 + i * 3, { agentId: "cw", triggerKind: "todo", todoKind: "execute_work" });
      say("s1", `t${i}`, `思考 ${i}`, T + 2 + i * 3, {
        agentId: "cw", kind: "thinking", triggerKind: "todo", todoKind: "review_work",
      });
      say("s1", `x${i}`, `工具 ${i}`, T + 3 + i * 3, {
        agentId: "bm", kind: "tool", triggerKind: "todo", todoKind: "rework",
      });
    }
    // 正样本自检:这些行**真的在库里**(否则「窗口里没有它们」不是因为预筛)
    expect(db.prepare(`SELECT COUNT(*) AS n FROM session_messages`).get()).toEqual({ n: 61 });
    const r = page({ limit: 50 });
    expect(r.messages.map((m) => m.id), "只回得上甲方通道的那一类").toEqual(["u0"]);
    expect(r.more).toBe(false);
  });

  it("预筛留下的是**超集**:播报 / 平台通知 / 面向甲方的待办 / 019 之前的存量行都在", () => {
    insertSession(db, { id: "s1", projectId: "p1", createdAt: T, kind: "project" });
    say("s1", "bc", "播报", T + 1, { originSource: "broadcast", triggerKind: null });
    say("s1", "sys", "平台通知", T + 2, { agentId: null, kind: "system", originSource: null, triggerKind: null });
    say("s1", "ho", "交付那一轮", T + 3, { triggerKind: "todo", todoKind: "handover" });
    // 019 之前的存量行两列都是空的 —— 前端走回退判据(按角色),所以这里**不能**排除它
    say("s1", "legacy", "019 之前的存量行", T + 4, { originSource: null, triggerKind: null });
    // 022 之前的待办行没有类别 —— 前端对它「一律进内部通道」⇒ 同样不进窗口
    say("s1", "todo_no_kind", "022 之前的待办行", T + 5, { triggerKind: "todo", todoKind: null });
    expect(ids()).toEqual(["bc", "sys", "ho", "legacy"]);
  });

  it("别的对话的消息不进来(一条对话由 id 指名,没有按项目筛这回事)", () => {
    insertSession(db, { id: "s1", projectId: "p1", createdAt: T, kind: "project" });
    insertSession(db, { id: "s2", projectId: "p1", createdAt: T, kind: "open" });
    say("s1", "a0", "项目对话里的", T + 1);
    say("s2", "b0", "另一条线上的", T + 2);
    expect(ids()).toEqual(["a0"]);
    expect(page({}, "s2").messages.map((m) => m.id)).toEqual(["b0"]);
  });
});

describe("③ 游标翻页", () => {
  function seedFive(): void {
    insertSession(db, { id: "s1", projectId: "p1", createdAt: T, kind: "project" });
    for (const [id, at] of [["a0", 1], ["b1", 2], ["b2", 3], ["a3", 4], ["b4", 5]] as const) {
      say("s1", id, id, T + at);
    }
  }

  it("★ 一页页往回翻:严格更早、不重不漏,翻到头 more 为假", () => {
    seedFive();
    const seen: string[] = [];
    let cursor: Query = {};
    for (let p = 0; p < 10; p++) {
      const r = page({ limit: 2, ...cursor });
      seen.push(...r.messages.map((m) => m.id));
      if (!r.more) break;
      const oldest = r.messages[0]!;
      cursor = { beforeAt: oldest.createdAt, beforeId: oldest.id };
    }
    // 倒着翻:第二页 [b1, b2]、第三页 [a0];拼起来(各自页内升序)不重不漏
    expect(seen).toEqual(["a3", "b4", "b1", "b2", "a0"]);
    expect(new Set(seen).size, "不重").toBe(5);
  });

  it("同毫秒的现场:游标落在中间那一对上,不漏也不重", () => {
    insertSession(db, { id: "s1", projectId: "p1", createdAt: T, kind: "project" });
    for (const id of ["a", "b", "c", "d"]) say("s1", `m_${id}`, id, T);
    const first = page({ limit: 2 });
    expect(first.messages.map((m) => m.id)).toEqual(["m_c", "m_d"]);
    const second = page({ limit: 2, beforeAt: first.messages[0]!.createdAt, beforeId: first.messages[0]!.id });
    expect(second.messages.map((m) => m.id)).toEqual(["m_a", "m_b"]);
    expect(second.more).toBe(false);
  });

  it("游标只给一半 ⇒ 不是有效坐标 ⇒ 当第一页(不猜另一半)", () => {
    seedFive();
    expect(ids({ limit: 2, beforeAt: T + 3 })).toEqual(["a3", "b4"]);
    expect(ids({ limit: 2, beforeId: "b2" })).toEqual(["a3", "b4"]);
  });

  it("★ 增量游标(afterAt / afterId):只取严格晚于那个坐标的 —— 前端「手上最新那条之后」", () => {
    seedFive();
    // 手上是 [a0, b1];之后新落库的是 [b2, a3, b4]
    const r = page({ afterAt: T + 2, afterId: "b1" });
    expect(r.messages.map((m) => m.id), "仍然升序交出去").toEqual(["b2", "a3", "b4"]);
    expect(r.more, "那个方向没有了").toBe(false);
    // 手上已经是最新的 ⇒ 空(增量取回的常态:大多数时候什么都没有)
    expect(page({ afterAt: T + 5, afterId: "b4" })).toMatchObject({ messages: [], more: false });
  });

  it("增量游标的窗口贴着游标,不是最新的那几条:more 说「那个方向还有」", () => {
    insertSession(db, { id: "s1", projectId: "p1", createdAt: T, kind: "project" });
    for (let i = 0; i < 6; i++) say("s1", `m${i}`, `第 ${i} 句`, T + i);
    // 手上最新是 m0;之后新落库 5 条,一页只取 2 ⇒ 取**紧挨着游标**的两条,不是最新的两条
    const r = page({ afterAt: T, afterId: "m0", limit: 2 });
    expect(r.messages.map((m) => m.id)).toEqual(["m1", "m2"]);
    expect(r.more, "更新的还有 ⇒ 前端接着从 m2 往后取").toBe(true);
    const next = page({ afterAt: r.messages[1]!.createdAt, afterId: "m2", limit: 2 });
    expect(next.messages.map((m) => m.id)).toEqual(["m3", "m4"]);
    expect(next.more).toBe(true);
  });

  it("增量游标:同毫秒不漏不重;只给一半 / 与往回翻同时给 ⇒ 当第一页 / 往回翻优先", () => {
    insertSession(db, { id: "s1", projectId: "p1", createdAt: T, kind: "project" });
    for (const id of ["a", "b", "c", "d"]) say("s1", `m_${id}`, id, T);
    expect(ids({ afterAt: T, afterId: "m_b" }), "同一毫秒里 id 更大的两条").toEqual(["m_c", "m_d"]);
    expect(ids({ limit: 2, afterAt: T }), "只给 afterAt").toEqual(["m_c", "m_d"]);
    expect(ids({ limit: 2, afterId: "m_b" }), "只给 afterId").toEqual(["m_c", "m_d"]);
    expect(
      ids({ limit: 2, beforeAt: T, beforeId: "m_c", afterAt: T, afterId: "m_a" }),
      "两个方向同时给 ⇒ 往回翻优先(取比 m_c 早的)",
    ).toEqual(["m_a", "m_b"]);
  });
});

describe("④ listBmActions · 表态事实按项目分家", () => {
  function seedQuestion(projectId: string, id: string, title: string): void {
    insertArtifact(db, {
      id, projectId, conversationId: null, kind: "client_question", status: "open",
      authorAgentId: "bm", title,
      bodyPath: `artifacts/${id}.md`, bodySha256: "f".repeat(64), bodyBytes: 3,
      metadataJson: null, createdAt: T, updatedAt: T,
    });
    recordClientQuestion(db, { questionArtifactId: id, projectId, askedBy: "bm", askedAt: T });
  }

  function seedWork(id: string, projectId: string, confirmedAt: number | null): void {
    insertWork(db, {
      confirmedAt, id, projectId, parentWorkId: null, title: `活 ${id}`, goal: "g",
      status: "open", assigneeAgentId: "cw", createdAt: T, updatedAt: T,
    });
  }

  it("每个项目一条;questions / 未确认工作项只含它自己的(串项目 = 把乙的待办显示在甲名下)", () => {
    seedQuestion("p1", "q1", "甲的问题");
    seedQuestion("p2", "q2", "乙的问题");
    seedWork("w1", "p1", null);

    const rows = listBmActions(db);
    const p1 = rows.find((r) => r.projectId === "p1");
    const p2 = rows.find((r) => r.projectId === "p2");
    expect(p1?.projectName).toBe("甲项目");
    expect(p1?.questions.map((q) => q.id)).toEqual(["q1"]);
    expect(p2?.questions.map((q) => q.id)).toEqual(["q2"]);
    expect(p1?.unconfirmedWorks.map((w) => w.id)).toEqual(["w1"]);
    expect(p2?.unconfirmedWorks).toEqual([]);
    // 未确认工作项计数是**服务端算**的(前端不自己数)
    expect(p1?.unconfirmedCount).toBe(1);
    expect(p2?.unconfirmedCount).toBe(0);
    expect(p1?.status).toBe("active");
  });

  it("工作项拆两份:没确认的给整份(确认开工那张卡要用),已确认的只留确认时刻", () => {
    seedWork("w1", "p1", null);
    seedWork("w2", "p1", T + 5);
    const p1 = listBmActions(db).find((r) => r.projectId === "p1");
    expect(p1?.unconfirmedWorks.map((w) => w.id)).toEqual(["w1"]);
    expect(p1?.confirmedWorks.map((w) => [w.id, w.confirmedAt])).toEqual([["w2", T + 5]]);
    // 已确认的那一份**不带整份**(不然跨项目每次回合收口都在重拉全部工作项)
    expect(Object.keys(p1!.confirmedWorks[0]!).sort()).toEqual(["confirmedAt", "createdAt", "id", "status"]);
  });

  it("已收口项目的提问落在 `closedProjectQuestions`(只数不渲染的那一份),且不串到别的项目", () => {
    db.prepare(`UPDATE projects SET status = 'done' WHERE id = 'p2'`).run();
    seedQuestion("p2", "q2", "乙收口后的问题");
    const rows = listBmActions(db);
    const p1 = rows.find((r) => r.projectId === "p1");
    const p2 = rows.find((r) => r.projectId === "p2");
    expect(p2?.questions).toEqual([]);
    expect(p2?.closedProjectQuestions.map((q) => q.id)).toEqual(["q2"]);
    expect(p1?.closedProjectQuestions, "甲项目(在跑)名下不许出现乙的收口提问").toEqual([]);
  });

  it("已答复的提问(`answered`,塌缩事实的来源)也按项目分家", () => {
    seedQuestion("p2", "q2", "乙的问题");
    // 真实流程(`POST /api/client-questions/:id/answer`):提问转 accepted + 写 decision 工件 + 记答复边
    setArtifactStatus(db, "q2", "accepted", T + 5);
    insertArtifact(db, {
      id: "d2", projectId: "p2", conversationId: null, kind: "decision", status: "accepted",
      authorAgentId: "bm", title: "乙的答复",
      bodyPath: "artifacts/d2.md", bodySha256: "f".repeat(64), bodyBytes: 3,
      metadataJson: null, createdAt: T + 5, updatedAt: T + 5,
    });
    markClientQuestionAnswered(db, "q2", "d2", T + 5);
    const rows = listBmActions(db);
    expect(rows.find((r) => r.projectId === "p1")?.answered, "甲名下不许有乙的已答复提问").toEqual([]);
    const p2 = rows.find((r) => r.projectId === "p2");
    expect(p2?.answered.map((q) => q.id)).toEqual(["q2"]);
    expect(p2?.answered[0]).toMatchObject({ question: "乙的问题", answeredAt: T + 5, consumedAt: null });
    expect(p2?.questions, "答过之后不再是待答").toEqual([]);
  });
});

describe("⑤ HTTP 面 · GET /api/conversations/:id/messages 与 /api/bm/actions", () => {
  function seedTwo() {
    insertSession(db, { id: "s1", projectId: "p1", createdAt: T, kind: "project" });
    insertSession(db, { id: "s2", projectId: "p2", createdAt: T, kind: "project" });
    for (let i = 0; i < 5; i++) say("s2", `b${i}`, `乙 ${i}`, T + 100 + i);
    say("s1", "a0", "甲唯一的一句", T + 1);
  }
  const firstTwo = ["b3", "b4"];
  const url = "/api/conversations/s2/messages";

  it("不传参数 ⇒ 缺省窗口;`?limit=2` 生效并带 `more`;解析不了的值退回缺省", async () => {
    seedTwo();
    const a = app();
    const all = await a.request(url);
    expect(all.status).toBe(200);
    const allBody = (await all.json()) as { messages: unknown[]; more: boolean };
    expect(allBody.messages, "不传 limit ⇒ 缺省窗口(200)装得下这 5 条").toHaveLength(5);
    expect(allBody.more).toBe(false);

    const ok = await a.request(`${url}?limit=2`);
    const body = (await ok.json()) as { messages: Array<{ id: string; projectName: string }>; more: boolean };
    expect(body.messages.map((m) => m.id)).toEqual(firstTwo);
    expect(body.messages[0]!.projectName).toBe("乙项目");
    expect(body.more).toBe(true);

    // `abc` / 空 ⇒ 缺省窗口(不是 0 条:那会把「参数写错」显示成「一条消息都没有」)
    for (const bad of ["abc", ""]) {
      const res = await a.request(`${url}?limit=${bad}`);
      const b = (await res.json()) as { messages: unknown[] };
      expect(b.messages, `limit=${JSON.stringify(bad)}`).toHaveLength(5);
    }
    // 游标写坏(非数字 / 只给一半)⇒ 当第一页,不 500
    for (const q of ["beforeAt=abc&beforeId=b4", "beforeAt=1700000000102", "beforeId=b4"]) {
      const res = await a.request(`${url}?limit=2&${q}`);
      expect(res.status, q).toBe(200);
      expect(((await res.json()) as { messages: Array<{ id: string }> }).messages.map((m) => m.id), q)
        .toEqual(firstTwo);
    }
  });

  it("?afterAt=…&afterId=… :只取比它更新的(增量取回);写坏 ⇒ 当第一页", async () => {
    seedTwo();
    const a = app();
    const newer = await a.request(`${url}?afterAt=1700000000101&afterId=b1&limit=2`);
    expect(newer.status).toBe(200);
    const body = (await newer.json()) as { messages: Array<{ id: string }>; more: boolean };
    expect(body.messages.map((m) => m.id)).toEqual(["b2", "b3"]);
    expect(body.more).toBe(true);

    for (const q of ["afterAt=abc&afterId=b1", "afterAt=1700000000101", "afterId=b1", "afterAt=&afterId="]) {
      const res = await a.request(`${url}?limit=2&${q}`);
      expect(res.status, q).toBe(200);
      expect(((await res.json()) as { messages: Array<{ id: string }> }).messages.map((m) => m.id), q)
        .toEqual(firstTwo);
    }
  });

  it("一条对话由 `:id` 指名:别处的消息不进来;那条流留下的 `?project=` 不再是参数(带着它也只回这一条)", async () => {
    seedTwo();
    const res = await app().request("/api/conversations/s1/messages?project=p2");
    const body = (await res.json()) as { messages: Array<{ id: string; projectId: string }> };
    expect(body.messages.map((m) => m.id)).toEqual(["a0"]);
    expect(body.messages.every((m) => m.projectId === "p1")).toBe(true);
  });

  it("/api/bm/actions:每个项目一条,带项目名与**服务端算的**未确认计数", async () => {
    seedTwo();
    seedWorkForHttp();
    const res = await app().request("/api/bm/actions");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      projects: Array<{ projectId: string; projectName: string; unconfirmedCount: number }>;
    };
    expect(body.projects.map((p) => p.projectId)).toEqual(["p1", "p2"]);
    expect(body.projects.find((p) => p.projectId === "p1")).toMatchObject({
      projectName: "甲项目", unconfirmedCount: 1,
    });
    expect(body.projects.find((p) => p.projectId === "p2")?.unconfirmedCount).toBe(0);
  });

  it("缺省窗口常量 = 200(改它要连前端那一页一起看)", () => {
    expect(BM_STREAM_PAGE).toBe(200);
  });
});

function seedWorkForHttp(): void {
  insertWork(db, {
    confirmedAt: null, id: "w1", projectId: "p1", parentWorkId: null, title: "甲的活", goal: "g",
    status: "open", assigneeAgentId: "cw", createdAt: T, updatedAt: T,
  });
}
