/**
 * 交付物放到飞书(041,2026-11-29)· 工具、规则、交付条件与读面 —— 回归
 *
 * ── 这一文件守什么 ───────────────────────────────────────────────
 *
 *   ① **工具 `deliverable_publish`**:只给项目经理;只发**已定稿的文档交付物**;
 *      同一份内容不重复发;导入不完整时如实报并给出处置。
 *   ② **规则 `publish_deliverables`**:有已定稿的文档交付物还没放到飞书 ⇒ 叫醒
 *      项目经理去发;开关关着 / 飞书不通 ⇒ 不叫(叫了也只会撞墙烧额度)。
 *   ③ **交付条件**:没放到飞书的文档交付物**不交付**给甲方(用户裁决的「平台保证」)。
 *   ④ **读面**:`GET /api/projects/:id/deliverables` 给全量交付物 + 飞书地址 +
 *      裁决 + 服务端算的计数。
 *
 * 工具那一侧在 `feishu-docs.test.ts` 的对面(进程层与纯函数);宿主级在
 * `feishu-host.test.ts`。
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
import { insertWork } from "../../src/platform/storage/repo/works.js";
import { insertArtifact } from "../../src/platform/storage/repo/artifacts.js";
import { insertDeliveryVerdict } from "../../src/platform/storage/repo/deliveryVerdicts.js";
import { openDeliverableSession } from "../../src/platform/storage/repo/sessions.js";
import {
  insertDeliverablePublication, listDeliverablePublications, okPublishedArtifactIds,
} from "../../src/platform/storage/repo/deliverablePublications.js";
import {
  collectTodos, handoverAllowed, renderTask, type DriverTodo,
} from "../../src/platform/runtime/dispatcher.js";
import { createGitWorkspace } from "../../src/platform/workspace/git.js";
import { dispatch } from "../../src/platform/tools/registry.js";
import { toProjectDeliverables } from "../../src/platform/transport/views.js";
import type { FeishuDocsPort } from "../../src/platform/feishu/port.js";
import type { ToolRunContext, ToolResult } from "../../src/platform/tools/types.js";

const NOW = new Date(2026, 10, 29, 10, 0, 0, 0).getTime();
const MIN = 60_000;

let db: Database.Database;
let workRoot = "";
let seq = 0;
/** 假的飞书端口:记录调用,按脚本回结果。 */
let calls: Array<{ kind: string; args: unknown }> = [];
let publishResult: "ok" | "incomplete" | "infra" = "ok";

beforeEach(() => {
  db = openPlatformMemoryDb();
  workRoot = mkdtempSync(join(tmpdir(), "ss-feishu-tool-"));
  seq = 0;
  calls = [];
  publishResult = "ok";
  insertProject(db, {
    id: "p1", name: "GMSR 攻略", client: "甲方", goal: "一份能照做的攻略", status: "active", createdAt: NOW - 1000 * MIN,
  });
  ensureProjectOrg(db, "p1", NOW - 1000 * MIN);
});
afterEach(() => {
  db.close();
  rmSync(workRoot, { recursive: true, force: true });
});

// ── 夹具 ────────────────────────────────────────────────────────

function sha(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}
function bodyAt(path: string, content: string): { bodyPath: string; bodySha256: string; bodyBytes: number } {
  const abs = join(workRoot, "projects", "p1", path);
  mkdirSync(join(abs, ".."), { recursive: true });
  writeFileSync(abs, content);
  return { bodyPath: path, bodySha256: sha(content), bodyBytes: Buffer.byteLength(content) };
}

/** 一份已定稿的文档交付物(正文在项目仓里,照 027 的规矩真写一份文件)。 */
function mkDeliverable(id = "art_d1", over: { status?: string; type?: string | null } = {}): void {
  insertArtifact(db, {
    id, projectId: "p1", conversationId: null, kind: "deliverable",
    status: over.status ?? "accepted", authorAgentId: "wk", title: `交付物 ${id}`,
    deliverableType: over.type === undefined ? "html_report" : over.type,
    ...bodyAt(`artifacts/${id}.html`, `<html><body><h1>${id}</h1><p>正文结尾标记</p></body></html>`),
    workId: null, createdAt: NOW - 100, updatedAt: NOW - 100,
  });
}

/** 假端口:发布成功 / 不完整 / 基础设施失败 三种剧本。 */
function fakePort(): FeishuDocsPort {
  return {
    host: "feishu",
    policy: () => ({ requirePublish: true, rootFolderToken: "fld_root", }),
    health: () => ({ state: "ready", checkedAt: NOW, problem: null, retryAt: null, userName: "甲方", episode: 1 }),
    probe: async () => ({ state: "ready", checkedAt: NOW, problem: null, retryAt: null, userName: "甲方", episode: 1 }),
    markUnavailable: () => ({ state: "unavailable", checkedAt: NOW, problem: "连不上", retryAt: NOW + MIN, userName: null, episode: 2 }),
    status: () => ({
      runtime: "available", cliPath: "/opt/homebrew/bin/lark-cli",
      health: { state: "ready", checkedAt: NOW, problem: null, retryAt: null, userName: "甲方", episode: 1 },
      policy: { requirePublish: true, rootFolderToken: "fld_root" },
    }),
    createFolder: async (input) => {
      calls.push({ kind: "createFolder", args: input });
      return { ok: true, value: { folderToken: "fld_p1", url: null } };
    },
    ensureRootFolder: async () => ({ ok: true, value: "fld_root" }),
    publish: async (input) => {
      calls.push({ kind: "publish", args: input });
      if (publishResult === "infra") {
        return { ok: false, kind: "network", reason: "连不上飞书(测试)" };
      }
      if (publishResult === "incomplete") {
        return {
          ok: false, kind: "incomplete",
          reason: "读回核对没过(测试)", hint: "把成稿拆成几份更小的文件",
          doc: { docToken: "docc_bad", url: "https://example.feishu.cn/docx/docc_bad" },
        };
      }
      return { ok: true, doc: { docToken: "docc_ok", url: "https://example.feishu.cn/docx/docc_ok", notes: [] } };
    },
  };
}

/**
 * ⚠️ **`port` 没有默认值** —— 有默认值的话「传 undefined 表示不装」会被换回假端口,
 * 于是「装配错误」那条断言永远绿(它什么都没测到)。要假端口就显式传 `fakePort()`。
 */
function ctx(agentId: string, port: FeishuDocsPort | undefined): ToolRunContext {
  const agent = getAgent(db, agentId);
  if (agent === null) throw new Error(`夹具里没有 agent ${agentId}`);
  return {
    db, agent, project: loadProjectForAuthz(db, "p1")!,
    now: () => NOW, newId: (p) => `${p}_${++seq}`,
    workspace: createGitWorkspace(), workspaceRoot: workRoot,
    ...(port !== undefined ? { feishuDocs: port } : {}),
  };
}

/**
 * `port = null` = **不装端口**(装配错误那条路)。
 * ⚠️ 不能用 `undefined` 表示「不装」—— 默认参数会把 `undefined` 当成「用缺省值」,
 * 于是那条测试会拿到一个假端口,断言「报了装配错误」却其实走通了(本项目栽过
 * 同款:一个测起来绿的断言,其实什么都没测到)。
 */
async function call(
  tool: string,
  args: Record<string, unknown>,
  agentId = "pm",
  port: FeishuDocsPort | null = fakePort(),
): Promise<ToolResult> {
  return await dispatch(tool, args, ctx(agentId, port ?? undefined));
}

// ── ① 工具 ──────────────────────────────────────────────────────

describe("① 工具 deliverable_publish", () => {
  it("✅ 发出去了:记账 + 回灌地址 + 落进「三生交付物 / 项目名」", async () => {
    mkDeliverable();
    const r = await call("deliverable_publish", { artifactId: "art_d1" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.text).toContain("https://example.feishu.cn/docx/docc_ok");
    const pubs = listDeliverablePublications(db, "p1");
    expect(pubs).toHaveLength(1);
    expect(pubs[0]!.status).toBe("ok");
    expect(pubs[0]!.docToken).toBe("docc_ok");
    expect(okPublishedArtifactIds(db, "p1").has("art_d1")).toBe(true);
    // 文件夹:先取根,再建项目那个
    const folders = calls.filter((c) => c.kind === "createFolder");
    expect(folders).toHaveLength(1);
    expect((folders[0]!.args as { name: string }).name).toBe("GMSR 攻略");
  });

  it("❌ 不是交付物 / 不是文档类型 / 没定稿 ⇒ 拒收,且都带处置", async () => {
    insertArtifact(db, {
      id: "art_note", projectId: "p1", conversationId: null, kind: "note", status: "open",
      authorAgentId: "wk", title: "一条笔记", deliverableType: null,
      ...bodyAt("artifacts/art_note.md", "x"), workId: null, createdAt: NOW, updatedAt: NOW,
    });
    const notDeliverable = await call("deliverable_publish", { artifactId: "art_note" });
    expect(notDeliverable.ok).toBe(false);
    if (!notDeliverable.ok) expect(notDeliverable.message).toContain("不是交付物");

    mkDeliverable("art_cs", { type: "code_service" });
    const codeService = await call("deliverable_publish", { artifactId: "art_cs" });
    expect(codeService.ok).toBe(false);
    if (!codeService.ok) expect(codeService.message).toContain("代码服务");

    mkDeliverable("art_open", { status: "open" });
    const notFinal = await call("deliverable_publish", { artifactId: "art_open" });
    expect(notFinal.ok).toBe(false);
    if (!notFinal.ok) expect(notFinal.message).toContain("定稿");
  });

  it("❌ 别的项目的交付物 ⇒ 当作没有(不暴露存在性)", async () => {
    insertProject(db, { id: "p2", name: "别的项目", client: "x", goal: "g", status: "active", createdAt: NOW });
    ensureProjectOrg(db, "p2", NOW);
    insertArtifact(db, {
      id: "art_other", projectId: "p2", conversationId: null, kind: "deliverable", status: "accepted",
      authorAgentId: "wk", title: "别的项目的", deliverableType: "html_report",
      ...bodyAt("artifacts/art_other.html", "<p>x</p>"), workId: null, createdAt: NOW, updatedAt: NOW,
    });
    const r = await call("deliverable_publish", { artifactId: "art_other" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("not_found");
  });

  it("✅ 同一份内容不重复发(返回原地址;不新建文档)", async () => {
    mkDeliverable();
    await call("deliverable_publish", { artifactId: "art_d1" });
    const again = await call("deliverable_publish", { artifactId: "art_d1" });
    expect(again.ok).toBe(true);
    if (again.ok) expect(again.text).toContain("已经在飞书了");
    expect(calls.filter((c) => c.kind === "publish")).toHaveLength(1);
    expect(listDeliverablePublications(db, "p1")).toHaveLength(1);
  });

  it("❌ 导入不完整 ⇒ 如实报、给出处置、记一行 incomplete(**不算已放到飞书**)", async () => {
    mkDeliverable();
    publishResult = "incomplete";
    const r = await call("deliverable_publish", { artifactId: "art_d1" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain("不完整");
    const pubs = listDeliverablePublications(db, "p1");
    expect(pubs).toHaveLength(1);
    expect(pubs[0]!.status).toBe("incomplete");
    // ⚠️ **incomplete 不算「已放到飞书」** —— 否则它会被交付出去。
    expect(okPublishedArtifactIds(db, "p1").has("art_d1")).toBe(false);
  });

  it("❌ 导入不完整 ⇒ 同样的内容不再重发(除非带 retryIncomplete)", async () => {
    mkDeliverable();
    publishResult = "incomplete";
    await call("deliverable_publish", { artifactId: "art_d1" });
    const again = await call("deliverable_publish", { artifactId: "art_d1" });
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.message).toContain("retryIncomplete");
    expect(calls.filter((c) => c.kind === "publish")).toHaveLength(1);
    publishResult = "ok";
    const retry = await call("deliverable_publish", { artifactId: "art_d1", retryIncomplete: true });
    expect(retry.ok).toBe(true);
  });

  it("❌ 飞书不通 ⇒ 拒收 + 说清「不要重试」(基础设施故障不烧模型额度)", async () => {
    mkDeliverable();
    publishResult = "infra";
    const r = await call("deliverable_publish", { artifactId: "art_d1" });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.message).toContain("不要反复重试");
      expect(r.message).toContain("blocker_open");
    }
    expect(listDeliverablePublications(db, "p1")).toHaveLength(0);
  });

  it("❌ 没接飞书端口 ⇒ 报装配错误(不是「发出去了」)", async () => {
    mkDeliverable();
    const r = await call("deliverable_publish", { artifactId: "art_d1" }, "pm", null);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain("装配错误");
  });

  it("❌ file 只认项目仓里的 .md(绝对路径 / ..  / 非 .md 都拒收)", async () => {
    mkDeliverable();
    for (const bad of ["/etc/passwd", "../outside.md", "docs/x.txt"]) {
      const r = await call("deliverable_publish", { artifactId: "art_d1", file: bad });
      expect(r.ok, `${bad} 应当被拒收`).toBe(false);
    }
  });

  it("✅ file 指向仓里的 Markdown 成稿 ⇒ 发的是那份文件(正文是导读页时)", async () => {
    mkDeliverable();
    mkdirSync(join(workRoot, "projects", "p1", "docs"), { recursive: true });
    writeFileSync(join(workRoot, "projects", "p1", "docs", "guide.md"), "# 成稿\n\n正文结尾标记");
    const r = await call("deliverable_publish", { artifactId: "art_d1", file: "docs/guide.md" });
    expect(r.ok).toBe(true);
    const published = calls.find((c) => c.kind === "publish");
    expect(published).toBeDefined();
    const args = published!.args as { content: string; ext: string; title: string };
    expect(args.ext).toBe("md");
    expect(args.content).toContain("成稿");
    expect(args.title).toBe("交付物 art_d1");
  });

  it("❌ 别的角色不能调它(只有项目经理持这条能力)", async () => {
    mkDeliverable();
    const r = await call("deliverable_publish", { artifactId: "art_d1" }, "wk");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("denied");
  });

  it("❌ 正文读不到 ⇒ 拒收(**不是**当成空正文发出去)", async () => {
    mkDeliverable();
    // 把正文文件删掉:索引在、内容不在(027 之后工件正文住项目仓里的文件)
    rmSync(join(workRoot, "projects", "p1", "artifacts", "art_d1.html"), { force: true });
    const r = await call("deliverable_publish", { artifactId: "art_d1" });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.message).toContain("读不到");
      expect(r.message).toContain("不是");
    }
    expect(calls.filter((c) => c.kind === "publish")).toHaveLength(0);
  });
});

// ── ② 规则 ──────────────────────────────────────────────────────

describe("② 规则 publish_deliverables(整合与交付之间多出的一环)", () => {
  /** 造一条交付会话(＝「已经交付给甲方」)。 */
  function deliver(artifactId: string): void {
    openDeliverableSession(db, {
      projectId: "p1", deliverableArtifactId: artifactId, channel: "client", createdAt: NOW,
    });
  }

  it("有已定稿的文档交付物还没放到飞书 ⇒ 叫醒项目经理", () => {
    mkDeliverable();
    const board = collectTodos({
      db, projectId: "p1", now: NOW,
      feishu: { required: true, ready: true },
    });
    const todo = board.runnable.find((t) => t.kind === "publish_docs");
    expect(todo).toBeDefined();
    expect(todo?.role).toBe("project_manager");
    expect(todo?.refs).toContain("art_d1");
  });

  it("已经放到飞书 ⇒ 不再叫", () => {
    mkDeliverable();
    insertDeliverablePublication(db, {
      projectId: "p1", artifactId: "art_d1", host: "feishu", docToken: "d1", url: "u",
      status: "ok", source: "body", sourcePath: null, sourceSha256: "0".repeat(64),
      publishedBy: "pm", publishedAt: NOW,
    });
    const board = collectTodos({
      db, projectId: "p1", now: NOW,
      feishu: { required: true, ready: true },
    });
    expect(board.runnable.find((t) => t.kind === "publish_docs")).toBeUndefined();
  });

  it("开关关着 ⇒ 不叫(回到 041 之前的行为)", () => {
    mkDeliverable();
    const board = collectTodos({
      db, projectId: "p1", now: NOW,
      feishu: { required: false, ready: true },
    });
    expect(board.runnable.find((t) => t.kind === "publish_docs")).toBeUndefined();
  });

  it("飞书不通 ⇒ 不叫(叫了也只会撞墙、把额度烧光)", () => {
    mkDeliverable();
    const board = collectTodos({
      db, projectId: "p1", now: NOW,
      feishu: { required: true, ready: false },
    });
    expect(board.runnable.find((t) => t.kind === "publish_docs")).toBeUndefined();
  });

  it("这一环没接线 ⇒ 不叫(存量调用方逐字保持 041 之前的行为)", () => {
    mkDeliverable();
    const board = collectTodos({ db, projectId: "p1", now: NOW });
    expect(board.runnable.find((t) => t.kind === "publish_docs")).toBeUndefined();
  });

  it("⚠️ 任务正文里带「还没放到飞书」的清单与处置(指令在代码里,不依赖提示词文件)", () => {
    mkDeliverable();
    const board = collectTodos({
      db, projectId: "p1", now: NOW,
      feishu: { required: true, ready: true },
    });
    const todo = board.runnable.find((t) => t.kind === "publish_docs");
    expect(todo).toBeDefined();
    const text = renderTask(db, todo as DriverTodo);
    expect(text).toContain("放到飞书");
    expect(text).toContain("art_d1");
    expect(text).toContain("deliverable_publish");
  });
});

// ── ③ 交付条件(平台保证) ───────────────────────────────────────

describe("③ 没放到飞书的文档交付物不交付(用户裁决的「平台保证」)", () => {
  it("还没放到飞书 ⇒ 不产生交付待办", () => {
    mkDeliverable();
    const board = collectTodos({
      db, projectId: "p1", now: NOW,
      feishu: { required: true, ready: true },
    });
    expect(board.runnable.find((t) => t.kind === "handover")).toBeUndefined();
  });

  it("放到飞书之后 ⇒ 产生交付待办", () => {
    mkDeliverable();
    insertDeliverablePublication(db, {
      projectId: "p1", artifactId: "art_d1", host: "feishu", docToken: "d1", url: "u",
      status: "ok", source: "body", sourcePath: null, sourceSha256: "0".repeat(64),
      publishedBy: "pm", publishedAt: NOW,
    });
    const board = collectTodos({
      db, projectId: "p1", now: NOW,
      feishu: { required: true, ready: true },
    });
    expect(board.runnable.find((t) => t.kind === "handover")).toBeDefined();
  });

  it("开关关着 ⇒ 照旧交付(041 之前的行为)", () => {
    mkDeliverable();
    const board = collectTodos({
      db, projectId: "p1", now: NOW,
      feishu: { required: false, ready: true },
    });
    expect(board.runnable.find((t) => t.kind === "handover")).toBeDefined();
  });

  it("⚠️ 代码服务不放到飞书 ⇒ 不受这条限制(它的主体是仓库坐标,不是文档)", () => {
    insertArtifact(db, {
      id: "art_cs", projectId: "p1", conversationId: null, kind: "deliverable", status: "accepted",
      authorAgentId: "cw", title: "代码服务", deliverableType: "code_service",
      ...bodyAt("artifacts/art_cs.md", "说明"), workId: null, createdAt: NOW, updatedAt: NOW,
    });
    const board = collectTodos({
      db, projectId: "p1", now: NOW,
      feishu: { required: true, ready: true },
    });
    expect(board.runnable.find((t) => t.kind === "handover")).toBeDefined();
  });

  it("交付那一轮的任务正文里带飞书地址(业务经理要把它原样给甲方)", () => {    mkDeliverable();
    insertDeliverablePublication(db, {
      projectId: "p1", artifactId: "art_d1", host: "feishu", docToken: "d1",
      url: "https://example.feishu.cn/docx/d1",
      status: "ok", source: "body", sourcePath: null, sourceSha256: "0".repeat(64),
      publishedBy: "pm", publishedAt: NOW,
    });
    // ⚠️ **不要先开交付会话** —— 开了就是「已经交付过」,那条待办不再产生
    // (终止判据是交付会话那条边)。
    const board = collectTodos({
      db, projectId: "p1", now: NOW,
      feishu: { required: true, ready: true },
    });
    const todo = board.runnable.find((t) => t.kind === "handover");
    expect(todo).toBeDefined();
    const text = renderTask(db, todo as DriverTodo);
    expect(text).toContain("https://example.feishu.cn/docx/d1");
    expect(text).toContain("把地址原样交给甲方");
  });
});

// ── ④ 读面 ──────────────────────────────────────────────────────

describe("④ 读面 GET /api/projects/:id/deliverables", () => {
  it("一份不多、一份不少:带飞书地址、裁决、计数", () => {
    mkDeliverable("art_d1");
    mkDeliverable("art_d2");
    insertDeliverablePublication(db, {
      projectId: "p1", artifactId: "art_d1", host: "feishu", docToken: "d1",
      url: "https://example.feishu.cn/docx/d1",
      status: "ok", source: "body", sourcePath: null, sourceSha256: "0".repeat(64),
      publishedBy: "pm", publishedAt: NOW,
    });
    openDeliverableSession(db, {
      projectId: "p1", deliverableArtifactId: "art_d1", channel: "client", createdAt: NOW,
    });
    insertDeliveryVerdict(db, {
      projectId: "p1", artifactId: "art_d1", verdict: "reject", note: "第五节不对", createdAt: NOW,
    });
    const view = toProjectDeliverables(db, loadProjectForAuthz(db, "p1") as never, {
      requirePublish: true,
      health: { state: "ready", checkedAt: NOW, problem: null, retryAt: null, userName: "甲方" },
    } as never);
    expect(view.items).toHaveLength(2);
    expect(view.counts.total).toBe(2);
    expect(view.counts.rejected).toBe(1);
    expect(view.counts.unpublished).toBe(1);
    const row = view.items.find((i) => i.artifact.id === "art_d1");
    expect(row?.docs[0]?.url).toBe("https://example.feishu.cn/docx/d1");
    expect(row?.verdicts).toHaveLength(1);
    expect(row?.verdicts[0]?.note).toBe("第五节不对");
    expect(row?.delivery?.sessionId).toBeDefined();
  });

  it("「待你验收」与收口门同源:已交付、甲方没表态、且项目没收口", () => {
    mkDeliverable("art_d1");
    openDeliverableSession(db, {
      projectId: "p1", deliverableArtifactId: "art_d1", channel: "client", createdAt: NOW,
    });
    const view = toProjectDeliverables(db, loadProjectForAuthz(db, "p1") as never, {
      requirePublish: true,
      health: { state: "ready", checkedAt: NOW, problem: null, retryAt: null, userName: "甲方" },
    } as never);
    expect(view.counts.awaitingAcceptance).toBe(1);
  });

  it("⚠️ 不完整的那次发布**不算文档**(甲方点开一份缺了尾巴的,还以为那就是交付物)", () => {
    mkDeliverable("art_d1");
    insertDeliverablePublication(db, {
      projectId: "p1", artifactId: "art_d1", host: "feishu", docToken: "docc_bad",
      url: "https://example.feishu.cn/docx/docc_bad", status: "incomplete",
      source: "body", sourcePath: null, sourceSha256: "0".repeat(64),
      publishedBy: "pm", publishedAt: NOW,
    });
    const view = toProjectDeliverables(db, loadProjectForAuthz(db, "p1") as never, {
      requirePublish: true,
      health: { state: "ready", checkedAt: NOW, problem: null, retryAt: null, userName: "甲方" },
    } as never);
    const row = view.items.find((i) => i.artifact.id === "art_d1");
    expect(row?.docs).toHaveLength(0);
    // 而它**仍然**算「还没放到飞书」(那一格要在)
    expect(view.counts.unpublished).toBe(1);
  });

  it("已收口的项目 ⇒ 没有等你验收的东西(兑现不了的队列不是队列)", () => {
    mkDeliverable("art_d1");
    openDeliverableSession(db, {
      projectId: "p1", deliverableArtifactId: "art_d1", channel: "client", createdAt: NOW,
    });
    db.prepare("UPDATE projects SET status = 'done' WHERE id = 'p1'").run();
    const view = toProjectDeliverables(db, loadProjectForAuthz(db, "p1") as never, {
      requirePublish: true,
      health: { state: "ready", checkedAt: NOW, problem: null, retryAt: null, userName: "甲方" },
    } as never);
    expect(view.counts.awaitingAcceptance).toBe(0);
  });
});

// ── ⑤ 开交付线前再判一次(纵深防线) ─────────────────────────────

describe("⑤ 平台开交付线之前再判一次「放到飞书没有」", () => {
  /** 只带 handoverAllowed 需要的那些依赖。 */
  function depsFor(gate: { required: boolean; ready: boolean }): never {
    return {
      db,
      projectId: "p1",
      now: () => NOW,
      log: () => undefined,
      feishu: { gate: () => gate, unavailable: () => false },
    } as never;
  }

  it("还没放到飞书 ⇒ 不开交付线", () => {
    mkDeliverable();
    expect(handoverAllowed(depsFor({ required: true, ready: true }), "art_d1")).toBe(false);
  });

  it("放到飞书之后 ⇒ 开交付线", () => {
    mkDeliverable();
    insertDeliverablePublication(db, {
      projectId: "p1", artifactId: "art_d1", host: "feishu", docToken: "d1", url: "u",
      status: "ok", source: "body", sourcePath: null, sourceSha256: "0".repeat(64),
      publishedBy: "pm", publishedAt: NOW,
    });
    expect(handoverAllowed(depsFor({ required: true, ready: true }), "art_d1")).toBe(true);
  });

  it("开关关着 ⇒ 照旧开(041 之前的行为)", () => {
    mkDeliverable();
    expect(handoverAllowed(depsFor({ required: false, ready: true }), "art_d1")).toBe(true);
  });

  it("代码服务 ⇒ 不受这条限制", () => {
    mkDeliverable("art_cs", { type: "code_service" });
    expect(handoverAllowed(depsFor({ required: true, ready: true }), "art_cs")).toBe(true);
  });
});
