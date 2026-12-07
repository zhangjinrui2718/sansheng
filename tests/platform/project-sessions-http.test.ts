/**
 * `GET /api/projects/:id/sessions` —— 一个项目下面有哪几条对话。
 *
 * ── 2026-12-06(领域模型重构批 4)这个文件换了个对象 ──────────────
 *
 * 它原来钉 `GET /api/sessions`(全部项目的线一次取齐,左栏二级目录的数据源)。
 * 那条端点随「对话归甲方与业务经理」退役了:业务经理页的历史读 `GET /api/conversations`,
 * 那个「全局只有一条没挂项目的对话」的前提也不再成立。这里留下的是单项目那条端点上
 * 仍然成立、且会让读它的人说错话的几条:
 *
 *   ① **保证项目对话存在**(惰性建、幂等):一个刚立项、还没说过一句话的项目返回
 *      恰一条 `kind='project'` —— 三十多个平台测试靠它查出「这个项目的对话是哪条」;
 *      项目不存在 ⇒ 404;
 *   ② **次序在服务端定**:项目对话在前(哪怕它最不活跃),其余按最近活跃度;
 *   ③ **标题与对话列表是同一个判据**(`views.ts` 的 `conversationTitleOf`):交付对话 =
 *      它交付的那份工件的标题;没挂项目的对话 = 甲方第一句话的前 24 个字。写成两处,
 *      它们会在工件改名那天当场漂开;
 *   ④ **对话列表是纯读面**:读它不凭空建对话(原文件 ② 那条判据搬到这里 ——
 *      「一次读操作不该改写事实」)。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type Database from "better-sqlite3";
import { openPlatformMemoryDb } from "../../src/platform/storage/index.js";
import { insertArtifact } from "../../src/platform/storage/repo/artifacts.js";
import { insertProject } from "../../src/platform/storage/repo/projects.js";
import { ensureOrg, ensureProjectOrg } from "../../src/platform/runtime/org.js";
import { appendSessionMessage, insertSession } from "../../src/platform/storage/repo/sessions.js";
import { createGitWorkspace } from "../../src/platform/workspace/git.js";
import { createPlatformApp, type HttpDeps } from "../../src/platform/transport/http.js";
import type { ConversationSummaryView, SessionSummaryView } from "@shared/types/platform.js";

const P1 = "p-sessions-1";
const P2 = "p-sessions-2";
const NOW = 1_760_000_000_000;

let db: Database.Database;
let workRoot = "";
let seq = 0;
let bm = "";

/** 027 起正文住文件:索引里的三列必须与盘上那份一致,测试里就真写一份。 */
function writeArtifactBody(id: string, body: string): { path: string; sha: string; bytes: number } {
  const path = join(workRoot, "artifacts", `${id}.md`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
  return { path, sha: createHash("sha256").update(body).digest("hex"), bytes: Buffer.byteLength(body) };
}

function makeDeps(): HttpDeps {
  return {
    db,
    dataDir: "/tmp/project-sessions-http-test",
    cwd: workRoot,
    personaName: "三生",
    version: "test",
    modelId: null,
    provider: null,
    hasAnyProvider: false,
    now: () => NOW,
    newId: (prefix) => `${prefix}_${(seq += 1)}`,
    workspace: createGitWorkspace(),
    reset: () => ({ cleared: [], totalRows: 0 }),
    harnessDirs: { dataDir: "/tmp/project-sessions-http-test", factoryDir: "/tmp/project-sessions-http-factory" },
    settings: {
      read: () => ({}),
      write: async () => ({ ok: true as const, settings: {} }),
      providers: () => [],
    },
  };
}

const app = (): ReturnType<typeof createPlatformApp> => createPlatformApp(makeDeps());

async function ofProject(projectId: string): Promise<SessionSummaryView[]> {
  const res = await app().request(`/api/projects/${projectId}/sessions`);
  expect(res.status).toBe(200);
  return ((await res.json()) as { sessions: SessionSummaryView[] }).sessions;
}

async function conversationList(): Promise<ConversationSummaryView[]> {
  const res = await app().request("/api/conversations?archived=1");
  expect(res.status).toBe(200);
  return ((await res.json()) as { conversations: ConversationSummaryView[] }).conversations;
}

const sessionCount = (): number =>
  (db.prepare(`SELECT COUNT(*) AS n FROM project_sessions`).get() as { n: number }).n;

/** 一条用户消息(封套合法:`origin_source='turn'` ⟺ `trigger_kind` 有值)。 */
function say(sessionId: string, at: number, content = "你好"): void {
  appendSessionMessage(db, {
    id: `m_${sessionId}_${at}`,
    sessionId,
    agentId: null,
    kind: "user",
    content,
    createdAt: at,
    originSource: "turn",
    triggerKind: "user",
  });
}

beforeEach(() => {
  db = openPlatformMemoryDb();
  seq = 0;
  workRoot = mkdtempSync(join(tmpdir(), "project-sessions-"));
  insertProject(db, {
    id: P1, name: "项目一", client: "甲方", goal: "把对话列出来", status: "active", createdAt: NOW,
  });
  insertProject(db, {
    id: P2, name: "项目二", client: "甲方", goal: "另一件事", status: "active", createdAt: NOW,
  });
  // ⚠️ 两个播种函数返回的都是**显示串**(`"bm(入项目)"`),不是 id。作者 id 从
  // `project_assignments` 里取 —— 不硬编码角色名(AGENTS.md:角色只有一处真相)。
  ensureOrg(db, NOW);
  ensureProjectOrg(db, P1, NOW);
  const row = db
    .prepare(`SELECT agent_id FROM project_assignments WHERE project_id = ? ORDER BY agent_id`)
    .get(P1) as { agent_id: string } | undefined;
  bm = row?.agent_id ?? "";
});
afterEach(() => db.close());

describe("① 保证项目对话存在(惰性建、幂等);项目不存在 ⇒ 404", () => {
  it("还没说过一句话的项目 ⇒ 恰一条 `kind='project'`;再读一次仍然只有一条", async () => {
    expect(sessionCount(), "起点:库里一条对话都没有").toBe(0);
    const rows = await ofProject(P1);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "project", title: "项目一" });
    expect((await ofProject(P1)).map((s) => s.id), "幂等:读一次不许多建一条").toEqual([rows[0]!.id]);
    expect(sessionCount()).toBe(1);
  });

  it("只列这个项目的对话:别的项目的、没挂项目的都不进来", async () => {
    insertSession(db, { id: "s1_main", projectId: P1, createdAt: NOW });
    insertSession(db, { id: "s1_line", projectId: P1, createdAt: NOW + 1, kind: "open", title: "另一面" });
    insertSession(db, { id: "s2_main", projectId: P2, createdAt: NOW });
    insertSession(db, { id: "s_open", projectId: null, createdAt: NOW });
    expect((await ofProject(P1)).map((s) => s.id).sort()).toEqual(["s1_line", "s1_main"]);
  });

  it("项目不存在 ⇒ 404(不是空列表:空列表在界面上与「还没有对话」长得一样)", async () => {
    expect((await app().request("/api/projects/p_nope/sessions")).status).toBe(404);
    expect(sessionCount(), "一次失败的读取不许留下新建的对话").toBe(0);
  });
});

describe("② 组内次序:项目对话在前,其余按最近活跃度", () => {
  it("项目对话即使最不活跃也在最前", async () => {
    insertSession(db, { id: "s_stale_main", projectId: P1, createdAt: NOW });
    insertSession(db, { id: "s_hot", projectId: P1, createdAt: NOW + 1, kind: "open", title: "热" });
    insertSession(db, { id: "s_cold", projectId: P1, createdAt: NOW + 2, kind: "open", title: "冷" });
    say("s_stale_main", NOW);
    say("s_hot", NOW + 9_000);
    say("s_cold", NOW + 1_000);
    expect((await ofProject(P1)).map((s) => s.id)).toEqual(["s_stale_main", "s_hot", "s_cold"]);
  });
});

describe("③ 标题与对话列表是同一个判据", () => {
  it("交付对话:库里没有 title,两处都读出**它交付的那份工件**的标题", async () => {
    const file = writeArtifactBody("a-deliv", "报告正文");
    insertArtifact(db, {
      id: "a-deliv", projectId: P1, conversationId: null, kind: "deliverable",
      status: "accepted", authorAgentId: bm,
      title: "架构方案 v2",
      bodyPath: file.path, bodySha256: file.sha, bodyBytes: file.bytes,
      metadataJson: null, createdAt: NOW, updatedAt: NOW,
    });
    insertSession(db, { id: "s1_main", projectId: P1, createdAt: NOW });
    insertSession(db, {
      id: "s_deliv", projectId: P1, createdAt: NOW + 1,
      channel: "client", deliverableArtifactId: "a-deliv",
      // 043:带交付物的是「交付对话」—— 不写 kind 会被缺省判成项目对话,
      // 与上面那条 s1_main 撞「项目对话每项目恰一条」
      kind: "delivery",
    });
    expect(
      (db.prepare(`SELECT title FROM project_sessions WHERE id = ?`).get("s_deliv") as { title: string | null }).title,
      "正样本:这条对话的库里标题确实是 null",
    ).toBeNull();
    // 对话列表只收「说过话」的对话(`listConversations` 的判据)—— 要比两处,先让它说一句
    say("s_deliv", NOW + 2, "交付说明");

    const viaProject = (await ofProject(P1)).find((s) => s.id === "s_deliv");
    const viaList = (await conversationList()).find((c) => c.id === "s_deliv");
    expect(viaProject?.title).toBe("架构方案 v2");
    expect(viaList?.title, "两处读面对同一条对话不许有两个名字").toBe(viaProject?.title);
  });

  it("挂着项目的另开的线:标题 = 甲方第一句话的前 24 个字(两处相同);一句话都没说过 ⇒ null", async () => {
    insertSession(db, { id: "s1_main", projectId: P1, createdAt: NOW });
    insertSession(db, { id: "t_talked", projectId: P1, createdAt: NOW + 1, kind: "open" });
    insertSession(db, { id: "t_silent", projectId: P1, createdAt: NOW + 2, kind: "open" });
    say("t_talked", NOW + 3, "帮我把回测框架换成 vectorbt,顺便看一下手续费模型对不对得上实盘");
    const viaProject = await ofProject(P1);
    const viaList = await conversationList();
    expect(viaProject.find((s) => s.id === "t_talked")?.title).toBe("帮我把回测框架换成 vectorbt,顺便看一下…");
    expect(viaList.find((c) => c.id === "t_talked")?.title).toBe(viaProject.find((s) => s.id === "t_talked")?.title);
    expect(viaProject.find((s) => s.id === "t_silent")?.title).toBeNull();
  });
});

describe("④ 对话列表是纯读面", () => {
  it("读它不凭空建对话(一个刚立项、还没说过话的项目读完仍然没有对话)", async () => {
    expect(sessionCount()).toBe(0);
    expect(await conversationList()).toEqual([]);
    expect(sessionCount(), "一次读操作不许改写事实").toBe(0);
  });
});
