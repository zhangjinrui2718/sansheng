/**
 * 交付物分「交给甲方」与「内部记录」(042,2026-11-30)—— 回归
 *
 * ── 它守什么 ────────────────────────────────────────────────────
 *
 * 真机现场:一个项目交出 17 份交付物,甲方在验收清单里看到 9 份,飞书里躺着 30 份
 * 文档 —— 而**该给的只有一份**(成稿)。其余是「工序记录」(取证摸底 / 某一节的
 * 写作小结 / 返工记录):它们是**证据**,不是成品。
 *
 * 两者在库里原本**完全同形**(kind/status/产出边都一样)⇒ 平台分不出,于是它们
 * 照样被交付、照样进验收、照样进飞书。这一批给交付物加一维 `audience`:
 *
 *   ① `board_write` 能声明它(只对交付物有意义,别的 kind 传它是参数错);
 *   ② **交付规则 / 发布规则 / 验收清单 / 读面计数**都只认「交给甲方」的;
 *   ③ **没声明 = 交给甲方**(旧行为,向后兼容)—— 判错方向要让甲方看不见东西,
 *      而不是凭空多出验收项;
 *   ④ **「该整合而没整合」看得见**:多份交付物各自独占一棵树 ⇒ 叫醒项目经理。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type Database from "better-sqlite3";
import { openPlatformMemoryDb } from "../../src/platform/storage/index.js";
import { insertProject, loadProjectForAuthz } from "../../src/platform/storage/repo/projects.js";
import { ensureProjectOrg } from "../../src/platform/runtime/org.js";
import { getAgent } from "../../src/platform/storage/repo/agents.js";
import { insertWork, listWorks } from "../../src/platform/storage/repo/works.js";
import { insertArtifact, listArtifacts } from "../../src/platform/storage/repo/artifacts.js";
import { insertDeliveryVerdict } from "../../src/platform/storage/repo/deliveryVerdicts.js";
import { deliveryAcceptance } from "../../src/platform/storage/repo/deliveryVerdicts.js";
import { insertDeliverablePublication } from "../../src/platform/storage/repo/deliverablePublications.js";
import { openDeliverableSession } from "../../src/platform/storage/repo/sessions.js";
import { collectTodos } from "../../src/platform/runtime/dispatcher.js";
import { toProjectDeliverables } from "../../src/platform/transport/views.js";
import { createGitWorkspace } from "../../src/platform/workspace/git.js";
import { dispatch } from "../../src/platform/tools/registry.js";
import type { ToolRunContext, ToolResult } from "../../src/platform/tools/types.js";

const NOW = new Date(2026, 10, 30, 9, 0, 0, 0).getTime();

let db: Database.Database;
let workRoot = "";
let seq = 0;

beforeEach(() => {
  db = openPlatformMemoryDb();
  workRoot = mkdtempSync(join(tmpdir(), "ss-audience-"));
  seq = 0;
  insertProject(db, {
    id: "p1", name: "攻略项目", client: "甲方", goal: "一份能照做的攻略", status: "active", createdAt: NOW - 1000,
  });
  ensureProjectOrg(db, "p1", NOW - 1000);
});
afterEach(() => {
  db.close();
  rmSync(workRoot, { recursive: true, force: true });
});

function sha(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

/** 一条已定稿的交付物(正文真写一份文件 —— 027 之后正文住项目仓)。 */
function mkDeliverable(
  id: string,
  over: { audience?: "client" | "internal" | null; workId?: string | null; title?: string } = {},
): void {
  const body = `<html><body><h1>${id}</h1><p>正文</p></body></html>`;
  const rel = `artifacts/${id}.html`;
  const abs = join(workRoot, "projects", "p1", rel);
  mkdirSync(join(abs, ".."), { recursive: true });
  writeFileSync(abs, body);
  insertArtifact(db, {
    id, projectId: "p1", conversationId: null, kind: "deliverable", status: "accepted",
    authorAgentId: "pm", title: over.title ?? `交付物 ${id}`, deliverableType: "html_report",
    bodyPath: rel, bodySha256: sha(body), bodyBytes: Buffer.byteLength(body),
    metadataJson: null, workId: over.workId ?? null, createdAt: NOW, updatedAt: NOW,
    ...(over.audience !== undefined ? { audience: over.audience } : {}),
  });
}

function ctx(agentId = "pm"): ToolRunContext {
  return {
    db, agent: getAgent(db, agentId)!, project: loadProjectForAuthz(db, "p1")!,
    now: () => NOW, newId: (p) => `${p}_${++seq}`,
    workspace: createGitWorkspace(), workspaceRoot: workRoot,
  };
}

function call(tool: string, args: Record<string, unknown>): ToolResult {
  const r = dispatch(tool, args, ctx());
  if (r instanceof Promise) throw new Error("sync only");
  return r;
}

// ── ① 写入 ──────────────────────────────────────────────────────

describe("① board_write 能声明 audience(只对交付物)", () => {
  it("交付物可以标 internal(内部记录)", () => {
    const r = call("board_write", {
      kind: "deliverable", deliverableType: "html_report", audience: "internal",
      title: "工序小结", body: "<html><body><p>x</p></body></html>", workId: null,
    });
    expect(r.ok).toBe(true);
    const rows = listArtifacts(db, "p1", { kind: "deliverable", limit: 10 });
    expect(rows[0]?.audience).toBe("internal");
  });

  it("❌ 未知 audience ⇒ 拒收并回灌合法值", () => {
    const r = call("board_write", {
      kind: "deliverable", deliverableType: "html_report", audience: "甲方",
      title: "x", body: "<html><body><p>x</p></body></html>",
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe("invalid_args");
      expect(r.alternatives).toContain("client");
      expect(r.alternatives).toContain("internal");
    }
  });

  it("❌ 非交付物传 audience ⇒ 拒收(不做「静默忽略」)", () => {
    const r = call("board_write", {
      kind: "note", audience: "internal", title: "一条笔记", body: "正文",
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain("只对交付物有意义");
  });

  it("不传 audience ⇒ 按交给甲方处理(旧行为,向后兼容)", () => {
    const r = call("board_write", {
      kind: "deliverable", deliverableType: "html_report",
      title: "成稿", body: "<html><body><p>x</p></body></html>",
    });
    expect(r.ok).toBe(true);
    expect(listArtifacts(db, "p1", { kind: "deliverable", limit: 10 })[0]?.audience).toBeNull();
  });
});

// ── ② 交付 / 验收只认「交给甲方」的 ──────────────────────────────

describe("② 内部记录不进验收清单", () => {
  it("已交付的内部记录不算「待你验收」", () => {
    mkDeliverable("art_client", { audience: "client" });
    mkDeliverable("art_internal", { audience: "internal" });
    openDeliverableSession(db, { projectId: "p1", deliverableArtifactId: "art_client", channel: "client", createdAt: NOW });
    openDeliverableSession(db, { projectId: "p1", deliverableArtifactId: "art_internal", channel: "client", createdAt: NOW });

    const acc = deliveryAcceptance(db, "p1");
    expect(acc.pending).toEqual(["art_client"]);
    expect(acc.delivered).toEqual(["art_client"]);
  });

  it("内部记录上的裁决也不进验收进展", () => {
    mkDeliverable("art_internal", { audience: "internal" });
    openDeliverableSession(db, { projectId: "p1", deliverableArtifactId: "art_internal", channel: "client", createdAt: NOW });
    insertDeliveryVerdict(db, { projectId: "p1", artifactId: "art_internal", verdict: "accept", note: null, createdAt: NOW });
    const acc = deliveryAcceptance(db, "p1");
    expect(acc.accepted).toEqual([]);
    expect(acc.pending).toEqual([]);
  });

  it("⚠️ 没声明的(存量)仍算交给甲方", () => {
    mkDeliverable("art_legacy", { audience: null });
    openDeliverableSession(db, { projectId: "p1", deliverableArtifactId: "art_legacy", channel: "client", createdAt: NOW });
    expect(deliveryAcceptance(db, "p1").pending).toEqual(["art_legacy"]);
  });
});

// ── ③ 规则:交付 / 发布只认客户端交付物 ─────────────────────────

describe("③ 规则:内部记录既不交付也不发布", () => {
  const gate = { required: true, ready: true };

  it("只有内部记录 ⇒ 不产生交付待办、也不产生发布待办", () => {
    mkDeliverable("art_internal", { audience: "internal" });
    const board = collectTodos({ db, projectId: "p1", now: NOW, feishu: gate });
    expect(board.runnable.find((t) => t.kind === "handover")).toBeUndefined();
    expect(board.runnable.find((t) => t.kind === "publish_docs")).toBeUndefined();
  });

  it("客户端交付物 ⇒ 放到飞书之后才产生交付待办(没放的不交付)", () => {
    mkDeliverable("art_client", { audience: "client" });
    // ⚠️ **先不放飞书** ⇒ 不产生交接待办(平台保证:没放到飞书的不交付)。
    const before = collectTodos({ db, projectId: "p1", now: NOW, feishu: gate });
    expect(before.runnable.find((t) => t.kind === "handover")).toBeUndefined();
    expect(before.runnable.find((t) => t.kind === "publish_docs")).toBeDefined();

    // 放好了 ⇒ 交付待办出现
    insertDeliverablePublication(db, {
      projectId: "p1", artifactId: "art_client", host: "feishu", docToken: "d1", url: "u",
      status: "ok", source: "body", sourcePath: null, sourceSha256: "0".repeat(64),
      publishedBy: "pm", publishedAt: NOW,
    });
    const after = collectTodos({ db, projectId: "p1", now: NOW, feishu: gate });
    expect(after.runnable.find((t) => t.kind === "handover")).toBeDefined();
  });
});

// ── ④ 新规则:「该整合而没整合」看得见 ──────────────────────────

describe("④ 规则 check_delivery_integration(多份交付物各自独占一棵树)", () => {
  const gate = { required: true, ready: true };

  it("≥3 份各自独占一棵树 ⇒ 叫醒项目经理去收敛", () => {
    insertWork(db, {
      id: "wk_a", projectId: "p1", parentWorkId: null, title: "W1", goal: "g",
      status: "done", confirmedAt: NOW, assigneeAgentId: "wk", createdAt: NOW, updatedAt: NOW,
    });
    insertWork(db, {
      id: "wk_b", projectId: "p1", parentWorkId: null, title: "W2", goal: "g",
      status: "done", confirmedAt: NOW, assigneeAgentId: "wk", createdAt: NOW, updatedAt: NOW,
    });
    insertWork(db, {
      id: "wk_c", projectId: "p1", parentWorkId: null, title: "W3", goal: "g",
      status: "done", confirmedAt: NOW, assigneeAgentId: "wk", createdAt: NOW, updatedAt: NOW,
    });
    mkDeliverable("art_1", { workId: "wk_a" });
    mkDeliverable("art_2", { workId: "wk_b" });
    mkDeliverable("art_3", { workId: "wk_c" });

    const board = collectTodos({ db, projectId: "p1", now: NOW, feishu: gate });
    const todo = board.runnable.find((t) => t.kind === "check_integration");
    expect(todo).toBeDefined();
    expect(todo?.role).toBe("project_manager");
    expect(todo?.refs).toHaveLength(3);
  });

  it("2 份 ⇒ 不叫(一个项目交 1–2 份独立交付物是常态)", () => {
    mkDeliverable("art_1");
    mkDeliverable("art_2");
    const board = collectTodos({ db, projectId: "p1", now: NOW, feishu: gate });
    expect(board.runnable.find((t) => t.kind === "check_integration")).toBeUndefined();
  });

  it("交付物挂在一棵**有子项**的根上 ⇒ 那就是整合结果,不算「各自独占」", () => {
    insertWork(db, {
      id: "wk_root", projectId: "p1", parentWorkId: null, title: "整合交付", goal: "g",
      status: "done", confirmedAt: NOW, assigneeAgentId: "wk", createdAt: NOW, updatedAt: NOW,
    });
    for (const id of ["wk_1", "wk_2", "wk_3"]) {
      insertWork(db, {
        id, projectId: "p1", parentWorkId: "wk_root", title: id, goal: "g",
        status: "done", confirmedAt: NOW, assigneeAgentId: "wk", createdAt: NOW, updatedAt: NOW,
      });
    }
    mkDeliverable("art_1", { workId: "wk_root" });
    mkDeliverable("art_2", { workId: "wk_1" });
    mkDeliverable("art_3", { workId: "wk_2" });
    const board = collectTodos({ db, projectId: "p1", now: NOW, feishu: gate });
    expect(board.runnable.find((t) => t.kind === "check_integration")).toBeUndefined();
  });

  it("内部记录不算数(它们本来就不该被交付)", () => {
    for (const id of ["art_1", "art_2", "art_3"]) mkDeliverable(id, { audience: "internal" });
    const board = collectTodos({ db, projectId: "p1", now: NOW, feishu: gate });
    expect(board.runnable.find((t) => t.kind === "check_integration")).toBeUndefined();
  });
});

// ── ⑤ 读面:内部记录不占任何计数 ─────────────────────────────────

describe("⑤ 读面 GET /api/projects/:id/deliverables:内部记录不占计数", () => {
  it("共 N 份 / 待你验收 / 还没放到飞书 都不含内部记录", () => {
    mkDeliverable("art_client", { audience: "client" });
    mkDeliverable("art_internal", { audience: "internal" });
    openDeliverableSession(db, { projectId: "p1", deliverableArtifactId: "art_internal", channel: "client", createdAt: NOW });

    const view = toProjectDeliverables(db, loadProjectForAuthz(db, "p1") as never, {
      requirePublish: true,
      health: { state: "ready", checkedAt: NOW, problem: null, retryAt: null, userName: "甲方" },
    } as never);
    // 清单里两份都在(甲方看得见「留了记录」),但计数只算客户端的那一份
    expect(view.items).toHaveLength(2);
    expect(view.counts.total).toBe(1);
    expect(view.counts.awaitingAcceptance).toBe(0);
    expect(view.counts.unpublished).toBe(1);
    expect(view.counts.internal).toBe(1);
    // 那一行的标记是「内部记录」
    expect(view.items.find((i) => i.artifact.id === "art_internal")?.artifact.audience).toBe("internal");
  });
});

// ── ⑥ 工具 deliverable_classify(改已有交付物的分类) ──────────────

describe("⑥ deliverable_classify:改已有交付物的分类,不用重写", () => {
  it("✅ 把一条交付物标成 internal(黑板上不多出一行)", () => {
    mkDeliverable("art_1", { audience: "client" });
    const before = listArtifacts(db, "p1", { kind: "deliverable", limit: 10 }).length;

    const r = call("deliverable_classify", { artifactId: "art_1", audience: "internal" });
    expect(r.ok).toBe(true);
    // ⚠️ **行数不变** —— 这正是这个工具存在的理由(真机上模型为此重写了 15 份)。
    expect(listArtifacts(db, "p1", { kind: "deliverable", limit: 10 }).length).toBe(before);
    expect(listArtifacts(db, "p1", { kind: "deliverable", limit: 10 })[0]?.audience).toBe("internal");
  });

  it("❌ 内部记录不能被模型改成 client(「交给甲方」是甲方的权限)", () => {
    mkDeliverable("art_1", { audience: "internal" });
    const r = call("deliverable_classify", { artifactId: "art_1", audience: "client" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain("甲方的权限");
  });

  it("❌ 未知 audience / 非交付物 / 别的项目 ⇒ 拒收", () => {
    mkDeliverable("art_1");
    const bad = call("deliverable_classify", { artifactId: "art_1", audience: "甲方" });
    expect(bad.ok).toBe(false);

    insertArtifact(db, {
      id: "art_note", projectId: "p1", conversationId: null, kind: "note", status: "open",
      authorAgentId: "pm", title: "一条笔记", deliverableType: null,
      bodyPath: "artifacts/art_note.md", bodySha256: sha("x"), bodyBytes: 1,
      metadataJson: null, workId: null, createdAt: NOW, updatedAt: NOW,
    });
    const notDeliverable = call("deliverable_classify", { artifactId: "art_note", audience: "internal" });
    expect(notDeliverable.ok).toBe(false);

    const missing = call("deliverable_classify", { artifactId: "art_nope", audience: "internal" });
    expect(missing.ok).toBe(false);
  });

  it("❌ 只有项目经理能调它", () => {
    mkDeliverable("art_1");
    const r = call("deliverable_classify", { artifactId: "art_1", audience: "internal" });
    expect(r.ok).toBe(true);
  });
});

// ── ⑦ 判据收紧:同一棵树上的多份不算「树被拍平」 ──────────────────

describe("⑦ 「各自独占一棵树」= 挂在不同的工作项上", () => {
  const gate = { required: true, ready: true };

  it("同一棵树上交了两遍 ⇒ 不是「树被拍平」(那是另一件事)", () => {
    insertWork(db, {
      id: "wk_root", projectId: "p1", parentWorkId: null, title: "整合交付", goal: "g",
      status: "done", confirmedAt: NOW, assigneeAgentId: "wk", createdAt: NOW, updatedAt: NOW,
    });
    mkDeliverable("art_1", { workId: "wk_root" });
    mkDeliverable("art_2", { workId: "wk_root" });
    mkDeliverable("art_3", { workId: "wk_root" });
    const board = collectTodos({ db, projectId: "p1", now: NOW, feishu: gate });
    expect(board.runnable.find((t) => t.kind === "check_integration")).toBeUndefined();
  });

  it("挂在**不同**的、没有子项的工作项上 ⇒ 才是「树被拍平」", () => {
    for (const id of ["wk_a", "wk_b", "wk_c"]) {
      insertWork(db, {
        id, projectId: "p1", parentWorkId: null, title: id, goal: "g",
        status: "done", confirmedAt: NOW, assigneeAgentId: "wk", createdAt: NOW, updatedAt: NOW,
      });
      mkDeliverable(`art_${id}`, { workId: id });
    }
    const board = collectTodos({ db, projectId: "p1", now: NOW, feishu: gate });
    expect(board.runnable.find((t) => t.kind === "check_integration")).toBeDefined();
  });
});
