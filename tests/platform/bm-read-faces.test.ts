/**
 * 业务经理跨项目读面(2026-12-04 · 批 1.1)
 *
 * ── 这两份读面证明什么 ──────────────────────────────────────────
 *
 * 「业务经理管很多项目、项目是一份列表、对话不再按项目分」在**存储**上做不到
 * (消息归属项目只能经会话一跳,工件 / 提问 / 裁决 / 唤醒 / 职责的 `project_id` 全是
 * NOT NULL)—— 所以本轮做的是**读面**:一条跨项目的流 + 每个项目一份表态事实。
 * 这里钉的是读面本身的三条:
 *
 *   ① **跨项目归并 + 全序**:所有会话(含接待)按 `(createdAt, id)` 排成一条,
 *      每条自带 `projectId` / `sessionId`(既有)+ `projectName` / `sessionLabel`(新补);
 *   ② **每会话各取最新 N 条**(不是「全体最新 N 条」—— 与 `listProjectMessages`
 *      同一条语义:被挤掉的那条会话在页面上看不出来);
 *   ③ **表态事实按项目分家**:每个项目的 `questions` / `answered` / `works` 里
 *      **只有它自己的**(串了项目 = 把乙项目的待办显示在甲项目名下)。
 *
 *   ④ **HTTP 面**(③ 那一组):两个端点原样交出 ① ②;`limit` 解析不了的值
 *      (`abc` / 空串)退回 200 —— 不退回 0(那会把「参数写错」显示成
 *      「一条消息都没有」,而两者在屏幕上长得一样)。
 *
 * ⚠️ 判据不在这里:哪些是「待你动作」、哪些塌缩成一行事实,仍然只在
 * `web/src/entities/streamCards.ts`。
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
  insertSession, appendSessionMessage,
} from "../../src/platform/storage/repo/sessions.js";
import {
  listClientFacingMessages, listBmActions,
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

function say(sessionId: string, id: string, content: string, at: number, agentId: string | null = "bm"): void {
  appendSessionMessage(db, {
    id, sessionId, agentId, kind: agentId === null ? "user" : "assistant",
    content, createdAt: at, originSource: "turn", triggerKind: "user",
  });
}

describe("① listClientFacingMessages · 跨项目归并 + 全序 + 坐标", () => {
  it("两个项目 + 接待会话的消息归并成一条,每条带项目名与会话标签", () => {
    insertSession(db, { id: "s1", projectId: "p1", createdAt: T, kind: "main" });
    insertSession(db, { id: "s2", projectId: "p2", createdAt: T, kind: "main" });
    insertSession(db, { id: "s0", projectId: null, createdAt: T, kind: "main" });
    say("s1", "m1", "甲的第一句", T + 10);
    say("s2", "m2", "乙的第一句", T + 20);
    say("s0", "m0", "接待里的话", T + 30, null);

    const rows = listClientFacingMessages(db);
    expect(rows.map((r) => r.id)).toEqual(["m1", "m2", "m0"]);
    expect(rows[0]).toMatchObject({ projectId: "p1", sessionId: "s1", projectName: "甲项目", sessionLabel: "主对话" });
    expect(rows[1]).toMatchObject({ projectId: "p2", projectName: "乙项目" });
    // 接待会话没有项目 —— `projectName` 是 null(不是空串,也不是「未命名」)
    expect(rows[2]).toMatchObject({ projectId: null, projectName: null });
  });

  it("同一毫秒的两条按 id 二次排序(全序:两次调用结果一样)", () => {
    // ⚠️ 夹具故意让**迭代顺序与 id 顺序相反**:会话按 `created_at DESC` 迭代
    // (s1 更晚建 ⇒ 先迭代),而 s1 里那条的 id 更大。JS 的 sort 是稳定的 ——
    // 迭代顺序若恰好等于 id 顺序,「把第二键删掉」这个变异就**不会**变红。
    insertSession(db, { id: "s2", projectId: "p2", createdAt: T, kind: "main" });
    insertSession(db, { id: "s1", projectId: "p1", createdAt: T + 5, kind: "main" });
    say("s1", "m_z", "甲(id 大、先被迭代)", T);
    say("s2", "m_a", "乙(id 小、后被迭代)", T);
    const first = listClientFacingMessages(db).map((r) => r.id);
    expect(first, "同毫秒的第二键必须是 id(不是迭代顺序)").toEqual(["m_a", "m_z"]);
    expect(listClientFacingMessages(db).map((r) => r.id), "两次读一模一样(不漂)").toEqual(first);
  });

  it("交付线的标签用交付物标题;没起名的线是「对话」", () => {
    // 交付线引用工件(外键)⇒ 工件先建
    insertArtifact(db, {
      id: "art_1", projectId: "p1", conversationId: null, kind: "deliverable", status: "accepted",
      authorAgentId: "cw", title: "T+1 模拟盘服务",
      bodyPath: "artifacts/art_1.md", bodySha256: "f".repeat(64), bodyBytes: 3,
      metadataJson: null, createdAt: T, updatedAt: T,
    });
    insertSession(db, { id: "s1", projectId: "p1", createdAt: T, kind: "main" });
    insertSession(db, { id: "s2", projectId: "p1", createdAt: T, kind: "thread", title: null });
    insertSession(db, {
      id: "s3", projectId: "p1", createdAt: T, kind: "thread", title: null,
      channel: "client", deliverableArtifactId: "art_1",
    });
    say("s1", "m1", "主对话", T + 1);
    say("s2", "m2", "另开的线", T + 2);
    say("s3", "m3", "交付说明", T + 3);
    const labels = listClientFacingMessages(db).map((r) => r.sessionLabel);
    expect(labels).toEqual(["主对话", "对话", "T+1 模拟盘服务"]);
  });

  it("★ limit 是**每条会话**各取最新 N 条(不是全体最新 N 条)", () => {
    insertSession(db, { id: "s1", projectId: "p1", createdAt: T, kind: "main" });
    insertSession(db, { id: "s2", projectId: "p2", createdAt: T, kind: "main" });
    // 乙项目那条会话很吵(5 条),甲项目只有 1 条 —— 全体最新 2 条会把甲那条挤掉
    for (let i = 0; i < 5; i++) say("s2", `b${i}`, `乙 ${i}`, T + 100 + i);
    say("s1", "a0", "甲唯一的一句", T + 1);
    const rows = listClientFacingMessages(db, 2);
    expect(rows.map((r) => r.id)).toEqual(["a0", "b3", "b4"]);
  });

  it("limit = 0 ⇒ 一条都不要(不是「不设上限」)", () => {
    insertSession(db, { id: "s1", projectId: "p1", createdAt: T, kind: "main" });
    say("s1", "m1", "一句", T);
    expect(listClientFacingMessages(db, 0)).toEqual([]);
  });
});

describe("② listBmActions · 表态事实按项目分家", () => {
  function seedQuestion(projectId: string, id: string, title: string): void {
    insertArtifact(db, {
      id, projectId, conversationId: null, kind: "client_question", status: "open",
      authorAgentId: "bm", title,
      bodyPath: `artifacts/${id}.md`, bodySha256: "f".repeat(64), bodyBytes: 3,
      metadataJson: null, createdAt: T, updatedAt: T,
    });
    recordClientQuestion(db, { questionArtifactId: id, projectId, askedBy: "bm", askedAt: T });
  }

  it("每个项目一条;questions / works 只含它自己的(串项目 = 把乙的待办显示在甲名下)", () => {
    seedQuestion("p1", "q1", "甲的问题");
    seedQuestion("p2", "q2", "乙的问题");
    insertWork(db, {
      confirmedAt: null, id: "w1", projectId: "p1", parentWorkId: null, title: "甲的活", goal: "g",
      status: "open", assigneeAgentId: "cw", createdAt: T, updatedAt: T,
    });

    const rows = listBmActions(db);
    const p1 = rows.find((r) => r.projectId === "p1");
    const p2 = rows.find((r) => r.projectId === "p2");
    expect(p1?.projectName).toBe("甲项目");
    expect(p1?.questions.map((q) => q.id)).toEqual(["q1"]);
    expect(p2?.questions.map((q) => q.id)).toEqual(["q2"]);
    expect(p1?.works.map((w) => w.id)).toEqual(["w1"]);
    expect(p2?.works).toEqual([]);
    // 未确认工作项计数是**服务端算**的(前端不自己数)
    expect(p1?.unconfirmedCount).toBe(1);
    expect(p2?.unconfirmedCount).toBe(0);
    expect(p1?.status).toBe("active");
  });

  it("已收口项目的提问落在 `closedProjectQuestions`(只数不渲染的那一份),且不串到别的项目", () => {
    db.prepare(`UPDATE projects SET status = 'done' WHERE id = 'p2'`).run();
    seedQuestion("p2", "q2", "乙收口后的问题");
    const rows = listBmActions(db);
    const p1 = rows.find((r) => r.projectId === "p1");
    const p2 = rows.find((r) => r.projectId === "p2");
    expect(p2?.questions).toEqual([]);
    expect(p2?.closedProjectQuestions.map((q) => q.id)).toEqual(["q2"]);
    // 甲项目(在跑)名下**不许**出现乙的收口提问
    expect(p1?.closedProjectQuestions).toEqual([]);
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

describe("③ HTTP 面 · GET /api/bm/*", () => {
  function seedTwo() {
    insertSession(db, { id: "s1", projectId: "p1", createdAt: T, kind: "main" });
    insertSession(db, { id: "s2", projectId: "p2", createdAt: T, kind: "main" });
    for (let i = 0; i < 4; i++) say("s2", `b${i}`, `乙 ${i}`, T + 100 + i);
    say("s1", "a0", "甲唯一的一句", T + 1);
  }

  it("/api/bm/messages:不传 limit ⇒ 每条会话 200;`?limit=2` 原样生效;解析不了的值退回 200", async () => {
    seedTwo();
    const a = app();
    const all = await a.request("/api/bm/messages");
    expect(all.status).toBe(200);
    expect(((await all.json()) as { messages: unknown[] }).messages, "不传 limit ⇒ 全量(5 条)").toHaveLength(5);
    const ok = await a.request("/api/bm/messages?limit=2");
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { messages: Array<{ id: string; projectName: string }> };
    expect(body.messages.map((m) => m.id)).toEqual(["a0", "b2", "b3"]);
    expect(body.messages[0]!.projectName).toBe("甲项目");

    // `abc` / 空 ⇒ 200 条(不是 0 条:那会把「参数写错」显示成「一条消息都没有」)
    for (const bad of ["abc", ""]) {
      const res = await a.request(`/api/bm/messages?limit=${bad}`);
      const b = (await res.json()) as { messages: unknown[] };
      expect(b.messages, `limit=${JSON.stringify(bad)}`).toHaveLength(5);
    }
  });

  it("/api/bm/actions:每个项目一条,带项目名与**服务端算的**未确认计数", async () => {
    seedTwo();
    insertWork(db, {
      confirmedAt: null, id: "w1", projectId: "p1", parentWorkId: null, title: "甲的活", goal: "g",
      status: "open", assigneeAgentId: "cw", createdAt: T, updatedAt: T,
    });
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
});
