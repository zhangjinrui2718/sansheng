/**
 * C4 · 交付对话(设计 1 §2.11.6):`openDeliverableSession` 的幂等与形状
 *
 * ── 这个文件守的是 C4 真正的危险面 ───────────────────────────────
 *
 * C1 / A3 实测报过的那条地雷:**按「最新那一条」挑会话**。交付会话一建出来,后续
 * **所有角色**的消息都会被写进它 —— 消息一条不少,只是分错了会话。
 *
 * 当年的拆法是 `ensureSession` 按 `(project_id, channel)` 取;2026-10-07 的真机事故
 * 证明那还不够(「最新那条 client」= 最后一条交付线),判据于是改成**按 `kind` 认**
 * (`ensureMainSession`);到领域模型重构批 4(2026-12-06)`,ensureSession` 与
 * `findSessionByChannel` 连同过渡期的旧指令形状一起删了。
 *
 * ⇒ 这里留下的是仍然成立的那两组:
 *
 *   ① **`openDeliverableSession` 幂等**:同一条交付物只建一条对话
 *      (at-least-once 的重放是安全的),而且它同时是 `handover` 的终止判据
 *      (读面 `runtime/dispatcher.ts` 的 `deliveredArtifactIds` 读的就是这一列);
 *   ② **建出来的形状**:`channel='client'` + `deliverable_artifact_id`。
 *
 * 「哪条对话是甲方看得到的」由 `main-session-routing.test.ts` 钉(`ensureMainSession`),
 * 「交付之后内部消息不串进交付对话」由 `c4-deliverable-session-e2e.test.ts` 钉。
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { openPlatformMemoryDb } from "../../src/platform/storage/index.js";
import { insertProject } from "../../src/platform/storage/repo/projects.js";
import { ensureProjectOrg } from "../../src/platform/runtime/org.js";
import { insertArtifact } from "../../src/platform/storage/repo/artifacts.js";
import {
  getSession,
  insertSession, listSessionMessages, listSessions, openDeliverableSession,
  deliverableSessionId,
} from "../../src/platform/storage/repo/sessions.js";

let db: Database.Database;
let seq = 0;
const T0 = 1_700_000_000_000;

const newId = (p: string): string => `${p}_${++seq}`;

beforeEach(() => {
  db = openPlatformMemoryDb();
  seq = 0;
  insertProject(db, {
    id: "p1", name: "语音机器人调研", client: "甲方",
    goal: "给出三条技术路线的对比与选型建议", status: "active", createdAt: T0,
  });
  ensureProjectOrg(db, "p1", T0);
});
afterEach(() => db.close());

/**
 * 027 起正文住文件:测试里仍从「想写的正文」造出**落点三列** ——
 * sha256 与字节数都是真的(`node:crypto` 现算),不是占位串;正文本身不再进库。
 */
function bodyAt(path: string, content: string) {
  return {
    bodyPath: path,
    bodySha256: createHash("sha256").update(content, "utf8").digest("hex"),
    bodyBytes: Buffer.byteLength(content, "utf8"),
  };
}

/** 一条已验收的交付物(项目经理整合完的现场)。 */
function mkDeliverable(id = "d1"): string {
  insertArtifact(db, {
    id, projectId: "p1", conversationId: null,
    kind: "deliverable", status: "accepted", authorAgentId: "pm",
    title: `交付物 ${id}`, ...bodyAt(`artifacts/${id}.md`, "正文"), metadataJson: null,
    createdAt: T0 + 100, updatedAt: T0 + 100, workId: null,
  });
  return id;
}

const open = (artifactId: string, at = T0 + 1000) =>
  openDeliverableSession(db, {
    projectId: "p1", deliverableArtifactId: artifactId, channel: "client", createdAt: at,
  });

// ══════════════════════════════════════════════════════════════════
// ② openDeliverableSession:幂等 + 建出来的形状
// ══════════════════════════════════════════════════════════════════

describe("C4 · `openDeliverableSession`(平台在 `handover` 回合成功后开的那条对话)", () => {
  it("建出来的行:`channel='client'` + `deliverable_artifact_id` 指向那条交付物", () => {
    const d = mkDeliverable("d1");
    const r = open(d);
    expect(r).toEqual({ created: true, sessionId: deliverableSessionId(d) });
    expect(getSession(db, r.sessionId)).toEqual({
      id: "s_deliv_d1", projectId: "p1", createdAt: T0 + 1000,
      channel: "client", deliverableArtifactId: "d1",
      // migration 024:一场交付 = **一条独立的对话线**(`kind='thread'`),
      // 名字取**交付物自己的标题**(那是真数据,不是编的)。
      //
      // ⚠️ 为什么不是 `main`:真机实测一个跑完的项目底下有 **8 条**会话
      // (7 场交付 + 1 条内部),全叫 `main` 且没名字 ⇒ 页签上 8 个一样的「主对话」。
      kind: "delivery", title: "交付物 d1",
      // 043:两列新加的,建出来时都是空(没看过 / 没归档)
      lastReadAt: null, archivedAt: null,
    });
    // 它是**没有消息**的一条空对话:正文由业务经理随后的回合说,平台不替它叙事
    expect(listSessionMessages(db, r.sessionId)).toEqual([]);
  });

  it("**幂等**:同一条交付物只建一条会话(at-least-once 的重放安全)", () => {
    const d = mkDeliverable("d1");
    const first = open(d, T0 + 1000);
    const second = open(d, T0 + 9999);
    expect(second).toEqual({ created: false, sessionId: first.sessionId });
    expect(
      db.prepare(`SELECT COUNT(*) AS n FROM project_sessions WHERE deliverable_artifact_id = ?`).get(d),
    ).toEqual({ n: 1 });
    // 幂等判据读的是**库**(那一列),不是本次调用的入参
    expect(listSessions(db, "p1")).toHaveLength(1);
  });

  it("**悬空引用被外键响亮拒掉**(NO ACTION,不是 CASCADE —— 删交付物不该连带删对话)", () => {
    expect(() => open("d_不存在")).toThrow(/FOREIGN KEY constraint failed/i);
    expect(listSessions(db, "p1")).toHaveLength(0);
  });

  it("`deliverable_artifact_id` 没有 ON DELETE 子句:删掉交付物**不**静默删掉那场对话", () => {
    // 这条断言读 schema 的原文,而不是靠行为推 —— 行为上「删了会怎样」取决于
    // 那一刻有没有外键在管,而 schema 原文是**判据本身**。
    const row = db
      .prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name='project_sessions'`)
      .get() as { sql: string };
    expect(row.sql).toMatch(/deliverable_artifact_id\s+TEXT\s+REFERENCES\s+artifacts\(id\)/i);
    expect(row.sql, "加了 ON DELETE 子句就改了失效方向")
      .not.toMatch(/deliverable_artifact_id\s+TEXT\s+REFERENCES\s+artifacts\(id\)\s+ON\s+DELETE/i);
  });

  it("`insertSession` 的缺省通道是 `internal`(既有调用方与测试不必声明它)", () => {
    insertSession(db, { id: "s_plain", projectId: "p1", createdAt: T0 });
    expect(getSession(db, "s_plain")).toMatchObject({ channel: "internal", deliverableArtifactId: null });
  });
});
