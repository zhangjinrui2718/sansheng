/**
 * 对话成为一等实体(migration 043 · 2026-12-05 · 领域模型重构批 2)。
 *
 * 用户原话:「1. 业务经理需要有对话历史 2. 项目是有列表的,项目详情展开才会看到各个工件
 * 交付物啥的 2.现在产品的领域模型需要完全重构一下,你自己先思考清楚」。
 *
 * 此前的模型里对话是**项目的附属品**:每条对话必须挂在项目上,第一个项目之前只有一条
 * 全局的「接待会话」。043 起对话归甲方与业务经理,挂在哪个项目**可空**:
 * `open`(没挂项目)/ `project`(项目对话,每项目恰一条)/ `delivery`(交付对话)。
 *
 * ── 三组判据 ────────────────────────────────────────────────────
 *
 *  ① 迁移 043 —— 库停在 042、带旧形状的夹具,再**用真的迁移跑一遍**:
 *     · **每一张表**的行数迁移前后相等(不是「我记得的那几张」);
 *     · 外键扫描是**动态的**:`PRAGMA foreign_key_list` 求出 `project_sessions` 的传递子表,
 *       逐张核对「迁移备份了它」。012 的配方只备份两张,而 036 之后级联链长了一节 ——
 *       照抄会把排队账**静默清空**且 `foreign_key_check` 一声不响(下面有自检);
 *     · 存量行的映射逐 id 核对(含两个容易判错的形状);
 *     · 约束与索引。
 *  ② 仓储:`repo/conversations.ts` + `sessions.ts` 的缺省与闭集。
 *  ③ HTTP:四条端点 + `GET /api/projects` 每项的 `conversationId`。
 *
 * ⚠️ 这一批**只加不改**:运行时还按 `projectId | null` 说话(批 3 才换成按对话),
 * 所以 HTTP 那几条读面此刻没有前端读者 —— 先立读面,是为了让「对话」这一层的判据
 * 在运行时换键**之前**就有一组可变异的测试钉着。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type Database from "better-sqlite3";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { openPlatformMemoryDb } from "../../src/platform/storage/index.js";
import { runMigrations } from "../../src/platform/infra/migrations.js";
import { allMigrations, MIGRATIONS_DIR } from "./_migrations.js";
import { insertAgent } from "../../src/platform/storage/repo/agents.js";
import { insertArtifact } from "../../src/platform/storage/repo/artifacts.js";
import { insertProject } from "../../src/platform/storage/repo/projects.js";
import {
  appendSessionMessage, getSession, insertSession, listSessionMessages, SESSION_KINDS, toSessionRow,
  type SessionKind,
} from "../../src/platform/storage/repo/sessions.js";
import {
  attachConversationToProject, createConversation, listConversations,
  markConversationRead, projectConversationOf, setConversationArchived,
} from "../../src/platform/storage/repo/conversations.js";
import { createPlatformApp, type HttpDeps } from "../../src/platform/transport/http.js";
import { createGitWorkspace } from "../../src/platform/workspace/git.js";
import {
  conversationPreviewOf, conversationTitleFrom, CONVERSATION_PREVIEW_CHARS,
} from "../../src/platform/transport/views.js";
import type {
  ConversationMessagesResponse, ConversationSummaryView, ProjectSummary, TriggerTodoKind,
} from "@shared/types/platform.js";

const TARGET = 43;
const T0 = 1_760_000_000_000;
const BM = "bm";
/** `todo_kind` 的闭集在 shared(`CLIENT_FACING_TODO_KINDS`):交付够得上甲方,执行够不上。 */
const CLIENT_TODO = "handover" satisfies TriggerTodoKind;
const INTERNAL_TODO = "execute_work" satisfies TriggerTodoKind;

let workRoot = "";

// ══════════════════════════════════════════════════════════════════
// 小工具
// ══════════════════════════════════════════════════════════════════

/** 封套的四种合法形状(与 `appendSessionMessage` 的三条不变式一一对应)。 */
type Envelope =
  | { origin: null; trigger: null; todo?: undefined }
  | { origin: "turn"; trigger: "user"; todo?: undefined }
  | { origin: "turn"; trigger: "todo"; todo: TriggerTodoKind | null }
  | { origin: "broadcast"; trigger: null; todo?: undefined };

function put(
  db: Database.Database, id: string, sessionId: string, at: number,
  who: "user" | "bm" | "platform", kind: "user" | "assistant" | "system", env: Envelope, content = `正文 ${id}`,
): void {
  appendSessionMessage(db, {
    id, sessionId, createdAt: at, content,
    agentId: who === "bm" ? BM : null,
    kind,
    originSource: env.origin,
    triggerKind: env.trigger,
    todoKind: env.todo ?? null,
  });
}

/** 甲方说的一句话。 */
const say = (db: Database.Database, id: string, s: string, at: number, content?: string): void =>
  put(db, id, s, at, "user", "user", { origin: "turn", trigger: "user" }, content);
/** 业务经理回甲方的话(甲方亲口发起的那一轮)。 */
const reply = (db: Database.Database, id: string, s: string, at: number, content?: string): void =>
  put(db, id, s, at, "bm", "assistant", { origin: "turn", trigger: "user" }, content);
/** 组织内部的回合(执行工作项)—— 不上甲方屏。 */
const internal = (db: Database.Database, id: string, s: string, at: number, content?: string): void =>
  put(db, id, s, at, "bm", "assistant", { origin: "turn", trigger: "todo", todo: INTERNAL_TODO }, content);
/** 交付那一轮 —— 待办类别面向甲方,上得了屏。 */
const handover = (db: Database.Database, id: string, s: string, at: number, content?: string): void =>
  put(db, id, s, at, "bm", "assistant", { origin: "turn", trigger: "todo", todo: CLIENT_TODO }, content);
/** 平台通知(没有说话人)。 */
const notice = (db: Database.Database, id: string, s: string, at: number, content?: string): void =>
  put(db, id, s, at, "platform", "system", { origin: null, trigger: null }, content);

function allTables(db: Database.Database): string[] {
  return (
    db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`)
      .all() as Array<{ name: string }>
  ).map((r) => r.name);
}

/** 每一张表的行数。 */
function countsOf(db: Database.Database): Record<string, number> {
  const out: Record<string, number> = {};
  for (const t of allTables(db)) {
    out[t] = (db.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get() as { n: number }).n;
  }
  return out;
}

/**
 * 迁移前后行数不一样的表。`schema_version` 不比 —— 它多出的那一行是迁移自己的记账。
 */
function diffOf(a: Record<string, number>, b: Record<string, number>): string[] {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter((t) => t !== "schema_version" && a[t] !== b[t])
    .sort();
}

/**
 * `root` 的**传递**子表(`PRAGMA foreign_key_list` 现算,不靠一份写死的清单)。
 * 不分 ON DELETE 的动作:级联的会被静默清空,NO ACTION 的会让 DROP 响亮失败 —— 两种都得知道。
 */
function childrenOf(db: Database.Database, root: string): Set<string> {
  const kids = new Map<string, string[]>();
  for (const t of allTables(db)) {
    for (const fk of db.prepare(`PRAGMA foreign_key_list("${t}")`).all() as Array<{ table: string }>) {
      const list = kids.get(fk.table) ?? [];
      list.push(t);
      kids.set(fk.table, list);
    }
  }
  const seen = new Set<string>();
  const queue = [root];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const child of kids.get(cur) ?? []) {
      if (seen.has(child)) continue;
      seen.add(child);
      queue.push(child);
    }
  }
  return seen;
}

const MIGRATION_043 = readFileSync(join(MIGRATIONS_DIR, "043_conversations.sql"), "utf8");

/** 迁移正文里「备份了哪些表」—— 从 `CREATE TABLE x_b043 AS SELECT * FROM x` 现解析。 */
function backupSourcesOf(sql: string): string[] {
  return [...sql.matchAll(/CREATE TABLE (\w+)_b043 AS SELECT \* FROM (\w+);/g)].map((m) => m[2]!);
}

/**
 * 012 的配方(自检用):只备份 `project_sessions` 与 `session_messages`,把排队表那三行拿掉。
 * ⚠️ 每一行都断言「找得到」再拿掉 —— 找不到时静默跳过会让自检变成一句空话。
 */
function twoBackupVariant(sql: string): string {
  const lines = [
    "CREATE TABLE queued_client_messages_b043 AS SELECT * FROM queued_client_messages;",
    "INSERT INTO queued_client_messages (id, project_id, session_id, message_id, created_at, consumed_at)",
    "SELECT id, project_id, session_id, message_id, created_at, consumed_at",
    "FROM queued_client_messages_b043;",
    "DROP TABLE queued_client_messages_b043;",
  ];
  let out = sql;
  for (const line of lines) {
    expect(out, `自检的变异点找得到:${line.slice(0, 48)}`).toContain(line);
    out = out.replace(line, `-- 自检拿掉:${line}`);
  }
  return out;
}

const fileNameOf = (m: { version: number; name: string }): string =>
  `${String(m.version).padStart(3, "0")}_${m.name}.sql`;

/**
 * 把库停在 042(只灌 043 之前的迁移),再写一份**旧形状**的夹具。
 *
 * 夹具盖住 043 文件头列的每一种存量形状(外加两种边界):
 *   s_intake   没挂项目的对话(`main` + 没挂项目)
 *   p1_main    项目对话(`main`)
 *   p1_thread  甲方另开的线(`thread`,挂着一个项目)
 *   d_pre024   **024 之前**的交付线:`kind='main'` + `channel='client'` + 交付物 —— 按 kind 先判会判错
 *   d_post024  024 之后的交付线:`thread` + `client` + 交付物
 *   p3_early / p3_late     同一个项目两条不带交付物的 `main`:按 created_at,早的是项目对话
 *   p4_a / p4_b            同上但 created_at 相同:按 id 决胜(与写入顺序无关)
 *   p2_empty   一条消息都没有的线
 * 外加两行排队账(一行没处置、一行已处置)—— 它们是「012 配方会静默清空」的现场。
 */
function stageAt42(): Database.Database {
  const dir = mkdtempSync(join(tmpdir(), "ss-m043-"));
  for (const m of allMigrations()) {
    if (m.version >= TARGET) continue;
    copyFileSync(join(MIGRATIONS_DIR, fileNameOf(m)), join(dir, fileNameOf(m)));
  }
  const db = openPlatformMemoryDb({ migrationsDir: dir });
  rmSync(dir, { recursive: true, force: true });

  for (const id of ["p1", "p2", "p3", "p4"]) {
    insertProject(db, {
      id, name: `项目 ${id}`, client: "甲方", goal: "g", acceptanceCriteria: [], status: "active", createdAt: T0,
    });
  }
  insertAgent(db, { id: BM, role: "business_manager", specialization: null, displayName: "业务经理", createdAt: T0 });
  for (const a of ["deliv_a", "deliv_b"]) deliverable(db, a, "p1", `交付物 ${a}`);

  const old = db.prepare(
    `INSERT INTO project_sessions (id, project_id, created_at, deliverable_artifact_id, channel, kind, title)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  //  ⚠️ p3_late / p4_b 故意**先写**:映射按 (created_at, id),不按写入顺序
  old.run("p3_late", "p3", T0 + 9, null, "internal", "main", null);
  old.run("p4_b", "p4", T0 + 80, null, "internal", "main", null);
  old.run("s_intake", null, T0 + 1, null, "internal", "main", null);
  old.run("p1_main", "p1", T0 + 2, null, "internal", "main", null);
  old.run("p1_thread", "p1", T0 + 3, null, "internal", "thread", "问一下进度");
  old.run("d_pre024", "p1", T0 + 4, "deliv_a", "client", "main", null);
  old.run("p2_main", "p2", T0 + 5, null, "internal", "main", null);
  old.run("d_post024", "p2", T0 + 6, "deliv_b", "client", "thread", null);
  old.run("p2_empty", "p2", T0 + 7, null, "internal", "thread", "空的一条");
  old.run("p3_early", "p3", T0 + 8, null, "internal", "main", null);
  old.run("p4_a", "p4", T0 + 80, null, "internal", "main", null);

  say(db, "i_u", "s_intake", T0 + 11);
  reply(db, "i_a", "s_intake", T0 + 12);
  say(db, "m_u", "p1_main", T0 + 21);
  reply(db, "m_a", "p1_main", T0 + 22);
  notice(db, "m_s", "p1_main", T0 + 23);
  say(db, "t_u", "p1_thread", T0 + 31);
  say(db, "da_u", "d_pre024", T0 + 41);
  reply(db, "da_a", "d_pre024", T0 + 42);
  say(db, "n_u", "p2_main", T0 + 51);
  say(db, "db_u", "d_post024", T0 + 61);
  handover(db, "db_a", "d_post024", T0 + 62);
  say(db, "e_u", "p3_early", T0 + 71);

  const queued = db.prepare(
    `INSERT INTO queued_client_messages (id, project_id, session_id, message_id, created_at, consumed_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  queued.run("q_pending", "p1", "p1_main", "m_u", T0 + 21, null);
  queued.run("q_done", "p2", "d_post024", "db_u", T0 + 61, T0 + 62);
  return db;
}

/** 一份定稿交付物(042 状态下 `artifacts` 的列都在;正文真写一份文件)。 */
function deliverable(db: Database.Database, id: string, projectId: string, title: string): void {
  const body = `# ${title}\n`;
  const path = join(workRoot, "artifacts", `${id}.md`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
  insertArtifact(db, {
    id, projectId, conversationId: null, kind: "deliverable",
    status: "accepted", authorAgentId: BM,
    title,
    bodyPath: path, bodySha256: createHash("sha256").update(body).digest("hex"), bodyBytes: Buffer.byteLength(body),
    metadataJson: null, createdAt: T0, updatedAt: T0,
  });
}

const projection = (db: Database.Database): Array<Record<string, unknown>> =>
  db.prepare(`SELECT * FROM project_sessions ORDER BY id`).all() as Array<Record<string, unknown>>;

beforeEach(() => {
  workRoot = mkdtempSync(join(tmpdir(), "ss-conv-"));
});
/** `migrationsDirThrough` 造的临时目录(跑完那条迁移再用,用例结束后删)。 */
let throughDirs: string[] = [];
afterEach(() => {
  rmSync(workRoot, { recursive: true, force: true });
  for (const d of throughDirs) rmSync(d, { recursive: true, force: true });
  throughDirs = [];
});

/**
 * 只含 **≤ version** 迁移文件的目录 —— 「迁移只跑到这一条」
 * (`runMigrations` 的 `migrationsDir`):043 的用例不该被后来的迁移(044 加了一列)搅浑。
 */
function migrationsDirThrough(version: number): string {
  const dir = mkdtempSync(join(tmpdir(), "ss-conv-through-"));
  throughDirs.push(dir);
  for (const m of allMigrations()) {
    if (m.version > version) continue;
    copyFileSync(join(MIGRATIONS_DIR, fileNameOf(m)), join(dir, fileNameOf(m)));
  }
  return dir;
}

// ══════════════════════════════════════════════════════════════════
// ① 迁移 043
// ══════════════════════════════════════════════════════════════════

describe("① 迁移 043 · 逐表相等(在 042 的库 + 旧形状夹具上真跑)", () => {
  it("★ 每一张表的行数迁移前后相等;外键与完整性检查干净;中转表不残留", () => {
    const db = stageAt42();
    expect(db.prepare(`SELECT MAX(version) AS v FROM schema_version`).get(), "正样本:库确实停在 042")
      .toEqual({ v: TARGET - 1 });
    const before = countsOf(db);
    expect(before["queued_client_messages"], "正样本:排队账真的有两行(否则「没被清空」是空话)").toBe(2);
    expect(before["session_messages"]).toBeGreaterThan(0);

    const result = runMigrations(db, { migrationsDir: migrationsDirThrough(TARGET) });
    expect(result.applied, "只跑到 043(044 是下一条,另有自己的用例)").toEqual([TARGET]);

    const after = countsOf(db);
    expect(diffOf(before, after), "迁移不改任何一张表的行数").toEqual([]);
    expect(db.prepare(`PRAGMA foreign_key_check`).all()).toEqual([]);
    expect(db.prepare(`PRAGMA integrity_check`).all()).toEqual([{ integrity_check: "ok" }]);
    expect(allTables(db).filter((t) => t.endsWith("_b043")), "中转表全部删掉").toEqual([]);
    db.close();
  });

  it("外键扫描是动态的:project_sessions 的传递子表,迁移逐张都备份了", () => {
    const db = stageAt42();
    const closure = childrenOf(db, "project_sessions");
    // 036 之后级联链长了一节:排队账挂着消息,消息挂着会话
    expect([...closure].sort()).toEqual(["queued_client_messages", "session_messages"]);
    // 扫描器自检:不是「什么都算子表」
    expect([...childrenOf(db, "session_messages")]).toEqual(["queued_client_messages"]);
    expect([...childrenOf(db, "schema_version")]).toEqual([]);

    const backedUp = backupSourcesOf(MIGRATION_043);
    expect(backedUp, "备份三张,不是 012 的两张").toEqual([
      "project_sessions", "session_messages", "queued_client_messages",
    ]);
    for (const t of ["project_sessions", ...closure]) {
      expect(backedUp, `${t} 必须被备份 —— 重建 project_sessions 会动到它`).toContain(t);
    }
    db.close();
  });

  it("★ 自检:照 012 的配方只备份两张 ⇒ 排队账被清空,而 foreign_key_check 一声不响 —— 靠逐表相等才看得见", () => {
    const db = stageAt42();
    const before = countsOf(db);
    db.exec(twoBackupVariant(MIGRATION_043));
    const after = countsOf(db);
    expect(after["queued_client_messages"]).toBe(0);
    expect(diffOf(before, after)).toEqual(["queued_client_messages"]);
    // 这正是它可怕的地方:外键检查与完整性检查都是干净的
    expect(db.prepare(`PRAGMA foreign_key_check`).all()).toEqual([]);
    expect(db.prepare(`PRAGMA integrity_check`).all()).toEqual([{ integrity_check: "ok" }]);
    db.close();
  });

  it("★ 存量行逐条映射(含「024 之前的交付线」与「两条 main」两种容易判错的形状)", () => {
    const db = stageAt42();
    runMigrations(db, { migrationsDir: migrationsDirThrough(TARGET) });
    const expected: Record<string, [SessionKind, string | null]> = {
      s_intake: ["open", null],
      p1_main: ["project", "p1"],
      // 另开的线:类别换成没挂项目那一类,**原来挂的项目保留**(历史不改写)
      p1_thread: ["open", "p1"],
      // ⚠️ kind 是 main、却带交付物 ⇒ 交付对话。只看 kind 分不出它与 p1_main(都是 main):
      // 一律判项目对话就撞唯一索引;靠「同项目更早的 main」那条兜住,则被**静默降级**成
      // 另开的线(变异 M1 实测的是这种)—— 迁移不报任何错,只有逐 id 的映射看得见
      d_pre024: ["delivery", "p1"],
      p2_main: ["project", "p2"],
      d_post024: ["delivery", "p2"],
      p2_empty: ["open", "p2"],
      // 两条不带交付物的 main:早的是项目对话(按 created_at,不按写入顺序)
      p3_early: ["project", "p3"],
      p3_late: ["open", "p3"],
      // created_at 相同 ⇒ 按 id 决胜
      p4_a: ["project", "p4"],
      p4_b: ["open", "p4"],
    };
    const rows = projection(db);
    expect(rows.map((r) => r["id"]).sort()).toEqual(Object.keys(expected).sort());
    for (const [id, [kind, projectId]] of Object.entries(expected)) {
      expect([getSession(db, id)?.kind, getSession(db, id)?.projectId], id).toEqual([kind, projectId]);
    }
    // 每个项目恰一条项目对话
    for (const p of ["p1", "p2", "p3", "p4"]) {
      expect(rows.filter((r) => r["project_id"] === p && r["kind"] === "project").map((r) => r["id"]))
        .toHaveLength(1);
    }
    db.close();
  });

  it("除类别之外一列不改:消息还挂在原来那条对话上,排队账原样,已读时刻回填成最新一条消息", () => {
    const db = stageAt42();
    const sessionsBefore = projection(db);
    const messagesBefore = db.prepare(`SELECT * FROM session_messages ORDER BY id`).all();
    const queuedBefore = db.prepare(`SELECT * FROM queued_client_messages ORDER BY id`).all();
    runMigrations(db, { migrationsDir: migrationsDirThrough(TARGET) });

    for (const b of sessionsBefore) {
      const a = getSession(db, b["id"] as string)!;
      expect([a.createdAt, a.channel, a.deliverableArtifactId, a.title], `会话 ${a.id}`)
        .toEqual([b["created_at"], b["channel"], b["deliverable_artifact_id"], b["title"]]);
      expect(a.archivedAt, "升级不归档任何对话").toBeNull();
      const times = listSessionMessages(db, a.id).map((m) => m.createdAt);
      expect(a.lastReadAt, `会话 ${a.id} 的已读时刻`).toEqual(times.length > 0 ? Math.max(...times) : null);
    }
    expect(db.prepare(`SELECT * FROM session_messages ORDER BY id`).all()).toEqual(messagesBefore);
    expect(db.prepare(`SELECT * FROM queued_client_messages ORDER BY id`).all()).toEqual(queuedBefore);
    db.close();
  });

  it("索引:009 那个原样重建;「项目对话每项目恰一条」是部分唯一索引;「接待会话全局一条」不再重建", () => {
    const db = stageAt42();
    runMigrations(db, { migrationsDir: migrationsDirThrough(TARGET) });
    const idxRows = db.prepare(
      `SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'project_sessions'`,
    ).all() as Array<{ name: string; sql: string | null }>;
    const indexes = new Map(idxRows.map((r) => [r.name, r.sql ?? ""]));
    expect(indexes.has("idx_project_sessions_project"), "009 建过的索引随 DROP TABLE 丢了,必须重建").toBe(true);
    expect(indexes.has("idx_session_single_intake"), "没挂项目的对话从此可以有很多条").toBe(false);
    expect(indexes.get("idx_session_project_conversation")).toContain("UNIQUE");
    expect(indexes.get("idx_session_project_conversation")).toContain("WHERE kind = 'project'");
    const kept = db.prepare(
      `SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('idx_session_messages', 'idx_queued_client_pending')`,
    ).all();
    expect(kept, "009 / 036 建过的索引要跟着各自的表回来").toHaveLength(2);
    db.close();
  });

  it("约束:项目对话每项目恰一条 / 类别闭集 / 项目对话必须有项目 / 没挂项目的对话与排队账都可以没有项目", () => {
    const db = stageAt42();
    runMigrations(db, { migrationsDir: migrationsDirThrough(TARGET) });
    const insert = (id: string, projectId: string | null, kind: string): void => {
      db.prepare(`INSERT INTO project_sessions (id, project_id, created_at, kind) VALUES (?, ?, ?, ?)`)
        .run(id, projectId, T0 + 900, kind);
    };
    expect(() => insert("p1_second", "p1", "project")).toThrow(/UNIQUE/i);
    expect(() => insert("x_main", null, "main")).toThrow(/CHECK/i);
    expect(() => insert("x_thread", "p1", "thread")).toThrow(/CHECK/i);
    expect(() => insert("x_weird", "p1", "weird")).toThrow(/CHECK/i);
    expect(() => insert("x_orphan", null, "project")).toThrow(/CHECK/i);
    // 这些都要进得去(负样本:约束没有过紧)
    insert("open_2", null, "open");
    insert("open_3", null, "open");
    insert("line_2", "p1", "open");
    insert("deliv_2", "p1", "delivery");
    const q = db.prepare(
      `INSERT INTO queued_client_messages (id, project_id, session_id, message_id, created_at) VALUES (?, ?, ?, ?, ?)`,
    );
    q.run("q_open", null, "open_2", "i_u", T0 + 11);
    expect(db.prepare(`SELECT project_id FROM queued_client_messages WHERE id = 'q_open'`).get()).toEqual({ project_id: null });
    expect(SESSION_KINDS).toEqual(["open", "project", "delivery"]);
    db.close();
  });
});

// ══════════════════════════════════════════════════════════════════
// ② 仓储
// ══════════════════════════════════════════════════════════════════

describe("② 仓储 · repo/conversations.ts 与 sessions.ts 的缺省", () => {
  let db: Database.Database;
  beforeEach(() => {
    db = openPlatformMemoryDb();
    insertAgent(db, { id: BM, role: "business_manager", specialization: null, displayName: "业务经理", createdAt: T0 });
    for (const id of ["p1", "p2"]) {
      insertProject(db, { id, name: `项目 ${id}`, client: "甲方", goal: "g", acceptanceCriteria: [], status: "active", createdAt: T0 });
    }
  });
  afterEach(() => db.close());

  it("insertSession:类别缺省按「挂在哪」推;两列新加的缺省为空;显式给的照写", () => {
    insertSession(db, { id: "s_open", projectId: null, createdAt: T0 });
    insertSession(db, { id: "s_proj", projectId: "p1", createdAt: T0 });
    insertSession(db, {
      id: "s_d", projectId: "p1", createdAt: T0, kind: "delivery", channel: "client",
      lastReadAt: T0 + 5, archivedAt: T0 + 6,
    });
    expect(getSession(db, "s_open")).toMatchObject({ kind: "open", projectId: null, lastReadAt: null, archivedAt: null });
    expect(getSession(db, "s_proj")).toMatchObject({ kind: "project", projectId: "p1", channel: "internal" });
    expect(getSession(db, "s_d")).toMatchObject({
      kind: "delivery", lastReadAt: T0 + 5, archivedAt: T0 + 6,
    });
    expect(getSession(db, "nope")).toBeNull();
  });

  it("toSessionRow:没有新列的旧现场按同一条判据兜底;类别不在闭集里 ⇒ 抛(不静默当成某一种)", () => {
    const legacy = { id: "l1", project_id: null, created_at: 1, channel: "internal", deliverable_artifact_id: null, title: null };
    expect(toSessionRow(legacy as Parameters<typeof toSessionRow>[0])).toMatchObject({ kind: "open", lastReadAt: null, archivedAt: null });
    expect(toSessionRow({ ...legacy, id: "l2", project_id: "p1" } as Parameters<typeof toSessionRow>[0]).kind).toBe("project");
    const raw = { ...legacy, kind: "main", last_read_at: null, archived_at: null };
    expect(() => toSessionRow(raw as Parameters<typeof toSessionRow>[0])).toThrow(/未定义 kind「main」/);
  });

  it("createConversation:一条没挂项目的对话,**不写消息**;可以开很多条", () => {
    const a = createConversation(db, { id: "c1", createdAt: T0 });
    createConversation(db, { id: "c2", createdAt: T0 + 1, title: "起过名" });
    expect(a).toMatchObject({ id: "c1", kind: "open", projectId: null, channel: "internal", title: null });
    expect(getSession(db, "c2")?.title).toBe("起过名");
    expect(db.prepare(`SELECT COUNT(*) AS n FROM session_messages`).get()).toEqual({ n: 0 });
  });

  describe("listConversations · 列表数的是哪些行、怎么排、未读怎么算", () => {
    beforeEach(() => {
      insertSession(db, { id: "s_p1", projectId: "p1", createdAt: T0 });
      insertSession(db, { id: "s_p2", projectId: "p2", createdAt: T0 });
      insertSession(db, { id: "s_open", projectId: null, createdAt: T0 });
      insertSession(db, { id: "s_empty", projectId: null, createdAt: T0 });
      insertSession(db, { id: "s_arch", projectId: null, createdAt: T0, archivedAt: T0 + 90 });
      // s_p1:平台通知(没有说话人 ⇒ 它**在**预筛里,但不计未读)⇒ 甲方一句 ⇒ 业务经理一句
      //      ⇒ 之后还有一条内部回合(不在预筛里,不许把这条对话顶上去)
      notice(db, "m_n", "s_p1", T0 + 10, "⚠️ 供应商");
      say(db, "m_u", "s_p1", T0 + 11, "第一句");
      reply(db, "m_a", "s_p1", T0 + 12, "  回复\n  折叠 空白  ");
      internal(db, "m_i", "s_p1", T0 + 13, "[未播报] 内部");
      // s_open:甲方的最后一句话比业务经理的新
      say(db, "o_u1", "s_open", T0 + 30);
      reply(db, "o_a", "s_open", T0 + 31, "旧答复");
      reply(db, "o_a2", "s_open", T0 + 32, "再一句");
      say(db, "o_u2", "s_open", T0 + 33, "最新一句");
      // s_p2:只有甲方说过
      say(db, "n_u", "s_p2", T0 + 20);
      say(db, "a_u", "s_arch", T0 + 40);
    });
    const list = (includeArchived = false): ReturnType<typeof listConversations> =>
      listConversations(db, { includeArchived, clientFacingTodoKinds: [CLIENT_TODO] });

    it("★ 排序按「最新一条可能上甲方屏的消息」;内部回合不把对话顶上去;空对话不进列表", () => {
      const rows = list();
      expect(rows.map((c) => c.id)).toEqual(["s_open", "s_p2", "s_p1"]);
      const p1 = rows.find((c) => c.id === "s_p1")!;
      // 仓储交的是**正文原样**(截短与折叠是读面的事)
      expect(p1).toMatchObject({ kind: "project", projectId: "p1", lastMessageAt: T0 + 12, preview: "  回复\n  折叠 空白  " });
      expect(rows.find((c) => c.id === "s_open")).toMatchObject({
        kind: "open", projectId: null, lastMessageAt: T0 + 33, preview: "最新一句",
      });
    });

    it("★ 未读 = 比已读时刻新的、业务经理说的话:平台通知不算,甲方自己的不算,一条都没看过 ⇒ 全算", () => {
      const by = Object.fromEntries(list().map((c) => [c.id, c]));
      expect(by["s_p1"]).toMatchObject({ lastReadAt: null, unread: 1 });
      expect(by["s_open"]!.unread, "两条答复都还没看过").toBe(2);
      expect(by["s_p2"]!.unread).toBe(0);
    });

    it("归档的缺省不列;`includeArchived` 才列,且带着归档时刻", () => {
      expect(list().map((c) => c.id)).not.toContain("s_arch");
      const arch = list(true).find((c) => c.id === "s_arch");
      expect(arch).toMatchObject({ archivedAt: T0 + 90, lastMessageAt: T0 + 40 });
    });
  });

  it("markConversationRead:已读时刻只往前走;未读随之归零;没有这条对话 ⇒ null", () => {
    createConversation(db, { id: "c1", createdAt: T0 });
    reply(db, "a1", "c1", T0 + 10);
    reply(db, "a2", "c1", T0 + 20);
    expect(markConversationRead(db, "c1", T0 + 10)).toMatchObject({ lastReadAt: T0 + 10 });
      expect(markConversationRead(db, "c1", T0 + 5)?.lastReadAt, "后到的旧读不把它拉回去").toBe(T0 + 10);
    expect(markConversationRead(db, "nope", T0)).toBeNull();
    const unreadOf = (): number =>
      listConversations(db, { includeArchived: true, clientFacingTodoKinds: [CLIENT_TODO] }).find((c) => c.id === "c1")!.unread;
    expect(unreadOf()).toBe(1);
    markConversationRead(db, "c1", T0 + 20);
    expect(unreadOf()).toBe(0);
  });

  it("setConversationArchived:归档 / 取消归档都落库;没有这条对话 ⇒ null(不凭空建一条)", () => {
    createConversation(db, { id: "c1", createdAt: T0 });
    expect(setConversationArchived(db, "c1", T0 + 7)).toMatchObject({ archivedAt: T0 + 7 });
    expect(setConversationArchived(db, "c1", null)?.archivedAt).toBeNull();
    expect(setConversationArchived(db, "nope", T0)).toBeNull();
    expect(getSession(db, "nope")).toBeNull();
  });

  it("projectConversationOf:只认项目对话;没有就 null,**不惰性建**", () => {
    expect(projectConversationOf(db, "p1")).toBeNull();
    expect(db.prepare(`SELECT COUNT(*) AS n FROM project_sessions`).get(), "读面不凭空多出一条").toEqual({ n: 0 });
    insertSession(db, { id: "s_line", projectId: "p1", createdAt: T0, kind: "open" });
    insertSession(db, { id: "s_d", projectId: "p1", createdAt: T0, kind: "delivery", channel: "client" });
    expect(projectConversationOf(db, "p1"), "别的类别不算").toBeNull();
    insertSession(db, { id: "s_p1", projectId: "p1", createdAt: T0 });
    expect(projectConversationOf(db, "p1")?.id).toBe("s_p1");
  });

  describe("attachConversationToProject · 立项时把所在对话变成项目对话", () => {
    it("★ 只改两列(类别、挂在哪):消息一条不搬、不复制,其余列不动", () => {
      const c = createConversation(db, { id: "c1", createdAt: T0, title: "想做一个东西" });
      say(db, "u1", "c1", T0 + 10);
      reply(db, "a1", "c1", T0 + 11);
      const before = db.prepare(`SELECT * FROM session_messages ORDER BY id`).all();

      const row = attachConversationToProject(db, { conversationId: "c1", projectId: "p1" });
      expect(row).toEqual({ ...c, kind: "project", projectId: "p1" });
      expect(projectConversationOf(db, "p1")?.id).toBe("c1");
      expect(db.prepare(`SELECT * FROM session_messages ORDER BY id`).all(), "消息原样留在同一条对话里")
        .toEqual(before);
      expect(db.prepare(`SELECT COUNT(*) AS n FROM project_sessions`).get(), "没有新开一条").toEqual({ n: 1 });
    });

    it("三种前置条件都响亮失败:对话不存在 / 不是没挂项目的对话 / 那个项目已有项目对话(schema 拦)", () => {
      createConversation(db, { id: "c1", createdAt: T0 });
      createConversation(db, { id: "c2", createdAt: T0 });
      expect(() => attachConversationToProject(db, { conversationId: "nope", projectId: "p1" })).toThrow(/不存在/);
      attachConversationToProject(db, { conversationId: "c1", projectId: "p1" });
      expect(() => attachConversationToProject(db, { conversationId: "c1", projectId: "p2" }), "已经挂了项目")
        .toThrow(/不是一条没挂项目的对话/);
      expect(() => attachConversationToProject(db, { conversationId: "c2", projectId: "p1" }), "p1 已有项目对话")
        .toThrow(/UNIQUE/i);
      expect(getSession(db, "c2"), "失败之后 c2 原样不动").toMatchObject({ kind: "open", projectId: null });
      expect(() => attachConversationToProject(db, { conversationId: "c2", projectId: "p_missing" }), "项目不存在")
        .toThrow(/FOREIGN KEY/i);
    });
  });
});

// ══════════════════════════════════════════════════════════════════
// ③ HTTP 读面
// ══════════════════════════════════════════════════════════════════

describe("③ HTTP · /api/conversations* 与项目列表上的 conversationId", () => {
  let db: Database.Database;
  let now = T0;
  let seq = 0;
  beforeEach(() => {
    db = openPlatformMemoryDb();
    now = T0 + 500;
    seq = 0;
    insertAgent(db, { id: BM, role: "business_manager", specialization: null, displayName: "业务经理", createdAt: T0 });
    for (const [id, name] of [["p1", "美股量化平台"], ["p2", "乙项目"]] as const) {
      insertProject(db, { id, name, client: "甲方", goal: "g", acceptanceCriteria: [], status: "active", createdAt: T0 });
    }
    deliverable(db, "deliv_1", "p1", "风控方案");

    insertSession(db, { id: "s_p1", projectId: "p1", createdAt: T0 });
    insertSession(db, { id: "s_p2", projectId: "p2", createdAt: T0 });
    insertSession(db, { id: "s_open", projectId: null, createdAt: T0 });
    insertSession(db, {
      id: "s_deliv", projectId: "p1", createdAt: T0, kind: "delivery", channel: "client", deliverableArtifactId: "deliv_1",
    });
    insertSession(db, { id: "s_empty", projectId: null, createdAt: T0 });
    insertSession(db, { id: "s_arch", projectId: null, createdAt: T0, archivedAt: T0 + 90 });
    say(db, "p1_u", "s_p1", T0 + 11, "帮我做个风控方案");
    reply(db, "p1_a", "s_p1", T0 + 12, "好,我先拆解一下");
    internal(db, "p1_i", "s_p1", T0 + 13);
    say(db, "p2_u", "s_p2", T0 + 20);
    say(db, "open_u", "s_open", T0 + 30);
    handover(db, "deliv_a", "s_deliv", T0 + 40, "风控方案做好了,请验收");
    say(db, "arch_u", "s_arch", T0 + 50);
  });
  afterEach(() => db.close());

  const app = (): ReturnType<typeof createPlatformApp> =>
    createPlatformApp(((): HttpDeps => ({
      db, dataDir: "/tmp/conversations-test", cwd: workRoot, personaName: "三生", version: "test",
      modelId: null, provider: null, hasAnyProvider: false,
      now: () => now,
      newId: (prefix) => `${prefix}_${(seq += 1)}`,
      workspace: createGitWorkspace(),
      reset: () => ({ cleared: [], totalRows: 0 }),
      harnessDirs: { dataDir: "/tmp/conversations-test", factoryDir: "/tmp/conversations-factory" },
      settings: { read: () => ({}), write: async () => ({ ok: true as const, settings: {} }), providers: () => [] },
    }))());

  const list = async (query = ""): Promise<ConversationSummaryView[]> => {
    const res = await app().request(`/api/conversations${query}`);
    expect(res.status).toBe(200);
    return ((await res.json()) as { conversations: ConversationSummaryView[] }).conversations;
  };

  it("★ 列表:按最新一条排序;标题按类别兜底(项目名 / 交付物标题);带归属、预览、未读;空对话与归档的不在", async () => {
    const rows = await list();
    expect(rows.map((c) => c.id)).toEqual(["s_deliv", "s_open", "s_p2", "s_p1"]);
    expect(rows.find((c) => c.id === "s_p1")).toEqual({
      id: "s_p1", kind: "project", projectId: "p1", projectName: "美股量化平台", title: "美股量化平台",
      deliverableArtifactId: null, createdAt: T0, archivedAt: null, lastMessageAt: T0 + 12,
      preview: "好,我先拆解一下", unread: 1,
    });
    // 交付对话:标题取交付物(库里的 title 是空)
    expect(rows.find((c) => c.id === "s_deliv")).toMatchObject({
      kind: "delivery", title: "风控方案", deliverableArtifactId: "deliv_1", lastMessageAt: T0 + 40, unread: 1,
    });
    // 没挂项目的对话:标题 = **甲方说的第一句话**(批 4,2026-12-06)—— 取第一句是为了稳定,
    // 「最后一句」另有去处(预览)。库里没有 title,也不编一个「对话 2」。
    expect(rows.find((c) => c.id === "s_open")).toMatchObject({
      kind: "open", projectId: null, projectName: null, title: "正文 open_u",
    });
    expect((await list("?archived=1")).map((c) => [c.id, c.archivedAt])).toContainEqual(["s_arch", T0 + 90]);
  });

  it("预览只做排版整理:空白折叠、超出截短加省略号;不摘要、不改写", () => {
    const long = "甲".repeat(CONVERSATION_PREVIEW_CHARS + 30);
    expect(conversationPreviewOf(`  第一行\n\n第二行  有   空格  `)).toBe("第一行 第二行 有 空格");
    expect(conversationPreviewOf(long)).toBe(`${"甲".repeat(CONVERSATION_PREVIEW_CHARS)}…`);
    expect(conversationPreviewOf("短句")).toBe("短句");
  });

  it("★ 单条对话的消息:只给这一条的、只给可能上甲方屏的;对话不存在 ⇒ 404(不是空列表)", async () => {
    const res = await app().request("/api/conversations/s_p1/messages");
    expect(res.status).toBe(200);
    const body = (await res.json()) as ConversationMessagesResponse;
    // 头上带服务端算好的标题(与列表同一个判据)—— 页头的名字不依赖「这一条在列表里」
    expect(body.conversation).toEqual({ id: "s_p1", kind: "project", projectId: "p1", archivedAt: null, title: "美股量化平台" });
    expect(body.messages.map((m) => m.id)).toEqual(["p1_u", "p1_a"]);
    expect(body.more).toBe(false);

    const missing = await app().request("/api/conversations/nope/messages");
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as { error: { code: string } }).error.code).toBe("not_found");

    // 一条消息都没有的对话:200 + 空列表(与「对话不存在」分开)
    const empty = await app().request("/api/conversations/s_empty/messages");
    expect(empty.status).toBe(200);
    expect(((await empty.json()) as ConversationMessagesResponse).messages).toEqual([]);
  });

  it("切页与游标:不带游标 = 最新一页;往回翻 / 往前增量;每条带它这条对话的坐标", async () => {
    const page = async (query: string): Promise<ConversationMessagesResponse> =>
      (await (await app().request(`/api/conversations/s_p1/messages${query}`)).json()) as ConversationMessagesResponse;
    // 不带游标 = 最新的一页
    const page1 = await page("?limit=1");
    expect(page1.messages.map((m) => m.id)).toEqual(["p1_a"]);
    expect(page1.more).toBe(true);
    // 游标 = 手上最旧那条的坐标 ⇒ 取紧挨着它之前的
    const oldest = page1.messages[0]!;
    const page2 = await page(`?limit=1&beforeAt=${oldest.createdAt}&beforeId=${oldest.id}`);
    expect(page2.messages.map((m) => m.id)).toEqual(["p1_u"]);
    expect(page2.more).toBe(false);
    // 增量方向:手上最新那条之后新落库的
    reply(db, "p1_a2", "s_p1", T0 + 14, "后来的一句");
    const page3 = await page(`?limit=5&afterAt=${oldest.createdAt}&afterId=${oldest.id}`);
    expect(page3.messages.map((m) => m.id)).toEqual(["p1_a2"]);

    expect(oldest).toMatchObject({
      sessionId: "s_p1", sessionKind: "project", projectName: "美股量化平台", sessionLabel: "主对话",
    });
    // 一条消息都没有的交付对话不进列表 —— 单条读面照样报得出它的名字(交付物的标题)
    insertSession(db, {
      id: "s_deliv_fresh", projectId: "p1", createdAt: T0, kind: "delivery", channel: "client", deliverableArtifactId: "deliv_1",
    });
    const fresh = (await (await app().request("/api/conversations/s_deliv_fresh/messages")).json()) as ConversationMessagesResponse;
    expect(fresh).toMatchObject({ messages: [], more: false, conversation: { kind: "delivery", title: "风控方案" } });
  });

  it("★ 没挂项目的对话的标题:取**第一句**(不随之后的对话变),前 24 个字超出加省略号;只有空白 / 一句没说 ⇒ null", async () => {
    say(db, "open_long", "s_empty", T0 + 60, "  我想做一个\n能自动复盘的 交易系统,顺便把数据也管起来  ");
    reply(db, "open_reply", "s_empty", T0 + 61, "后来的一句不该当标题");
    const rows = await list();
    expect(rows.find((c) => c.id === "s_empty")?.title, "折叠空白、按字符截到 24 个").toBe("我想做一个 能自动复盘的 交易系统,顺便把数据也…");
    // 纯函数本身:一句话都没有 / 只有空白 ⇒ null(不编名字);不把一个字劈成半个
    expect(conversationTitleFrom(null)).toBeNull();
    expect(conversationTitleFrom("   ")).toBeNull();
    expect(conversationTitleFrom("短句")).toBe("短句");
    expect(conversationTitleFrom("𝕏".repeat(30))).toBe(`${"𝕏".repeat(24)}…`);
    insertSession(db, { id: "s_blank", projectId: null, createdAt: T0 + 70 });
    say(db, "blank_u", "s_blank", T0 + 71, "   ");
    const blank = (await list("?archived=1")).find((c) => c.id === "s_blank");
    expect(blank?.title, "第一句只有空白 ⇒ 服务端如实说没有标题(前端叫「对话」)").toBeNull();
  });

  it("★ 标已读:未读归零;已读时刻取服务端的时钟;对话不存在 ⇒ 404", async () => {
    expect((await list()).find((c) => c.id === "s_p1")!.unread).toBe(1);
    const res = await app().request("/api/conversations/s_p1/read", { method: "POST" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: "s_p1", lastReadAt: now });
    expect((await list()).find((c) => c.id === "s_p1")!.unread).toBe(0);
    expect((await app().request("/api/conversations/nope/read", { method: "POST" })).status).toBe(404);
  });

  it("★ 归档 / 取消归档:改的是 archived_at;对话与消息一条不少;没有删除这条路", async () => {
    const messagesBefore = db.prepare(`SELECT COUNT(*) AS n FROM session_messages`).get();
    const archive = await app().request("/api/conversations/s_p1", {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ archived: true }),
    });
    expect(archive.status).toBe(200);
    expect(((await archive.json()) as ConversationSummaryView).archivedAt).toBe(now);
    expect((await list()).map((c) => c.id)).not.toContain("s_p1");
    expect((await list("?archived=1")).map((c) => c.id)).toContain("s_p1");

    now += 1000;
    const restore = await app().request("/api/conversations/s_p1", {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ archived: false }),
    });
    expect(((await restore.json()) as ConversationSummaryView).archivedAt).toBeNull();
    expect((await list()).map((c) => c.id)).toContain("s_p1");
    expect(db.prepare(`SELECT COUNT(*) AS n FROM session_messages`).get(), "归档不动消息").toEqual(messagesBefore);

    // 对话只归档不删除:没有 DELETE 这条路(路由不认 ⇒ 404),对话还在
    const del = await app().request("/api/conversations/s_p1", { method: "DELETE" });
    expect(del.status).toBe(404);
    expect(getSession(db, "s_p1")).not.toBeNull();
  });

  it("PATCH 的坏请求:对话不存在 ⇒ 404;正文不是 { archived: boolean } ⇒ 400(不改任何一列)", async () => {
    expect((await app().request("/api/conversations/nope", {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ archived: true }),
    })).status).toBe(404);
    const bad = async (body: string): Promise<number> =>
      (await app().request("/api/conversations/s_p1", {
        method: "PATCH", headers: { "content-type": "application/json" }, body,
      })).status;
    expect(await bad(JSON.stringify({ archived: "yes" }))).toBe(400);
    expect(await bad(JSON.stringify({ title: "改名" }))).toBe(400);
    expect(await bad("不是 json")).toBe(400);
    expect(getSession(db, "s_p1")?.archivedAt).toBeNull();
  });

  it("一条消息都没有的对话不在列表里,但地址指得到:PATCH 照样能归档它(不编预览、不编未读)", async () => {
    expect((await list("?archived=1")).map((c) => c.id)).not.toContain("s_empty");
    const res = await app().request("/api/conversations/s_empty", {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ archived: true }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      id: "s_empty", kind: "open", projectId: null, archivedAt: now, lastMessageAt: T0, preview: null, unread: 0,
    });
  });

  it("★ GET /api/projects:每个项目带它项目对话的 id;还没有那条对话的项目**不带这个字段**(不是 null)", async () => {
    insertProject(db, { id: "p3", name: "丙项目", client: "甲方", goal: "g", acceptanceCriteria: [], status: "active", createdAt: T0 });
    const res = await app().request("/api/projects");
    expect(res.status).toBe(200);
    const projects = ((await res.json()) as { projects: ProjectSummary[] }).projects;
    expect(projects.find((p) => p.id === "p1")?.conversationId).toBe("s_p1");
    expect(projects.find((p) => p.id === "p2")?.conversationId).toBe("s_p2");
    expect(Object.hasOwn(projects.find((p) => p.id === "p3")!, "conversationId")).toBe(false);
  });
});
