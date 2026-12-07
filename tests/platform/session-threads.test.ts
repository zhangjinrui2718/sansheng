/**
 * 2026-10-06 第二批 · **对话是一等实体**(migration 024)
 *
 * ── 这一批钉的四条机制 ────────────────────────────────────────────
 *
 *   ① **存储早就支持多会话**,真正把模型钉死在 1:1 的是上面四层 ——
 *      `send` 只带 `projectId` / `ensureSession` 复用最新一条 /
 *      会话池键是 `(项目, 角色)` / 前端没有列表。这一批把那四层换掉。
 *   ② **会话池键带上 `sessionId`** —— 否则同一项目的两条线共用一个 SDK 会话,
 *      模型分不清:甲方在「v2 的想法」里说的话会出现在「调研推进」的上下文里。
 *   ③ **`sessionId` 在 WS 事件上必填** —— 一个事件落错会话的表现是
 *      「模型在 A 线说的话出现在 B 线的面板里」,而那**看起来就是一段正常回复**。
 *   ④ **`send` 的 `sessionId` 可省、但要校验归属** —— 省掉是「落到主对话」
 *      (看得见的错);不校验归属是「落到甲方看不见的地方」(看不见的错)。
 */
import { beforeEach, describe, expect, it, afterEach } from "vitest";
import Database from "better-sqlite3";
import { openPlatformMemoryDb } from "../../src/platform/storage/index.js";
import { runMigrations } from "../../src/platform/infra/migrations.js";
import {
  insertSession, listSessions, getSession, isSessionKind, toSessionRow, SESSION_KINDS,
} from "../../src/platform/storage/repo/sessions.js";
import { insertProject } from "../../src/platform/storage/repo/projects.js";

const T0 = 1_700_000_000_000;
let db: Database.Database;

beforeEach(() => {
  db = openPlatformMemoryDb();
  runMigrations(db);
  insertProject(db, {
    id: "p1", name: "美股平台", client: "个人用户",
    goal: "出一份完整方案", status: "active", createdAt: T0,
  });
});
afterEach(() => db.close());

const mkThread = (id: string, title: string | null): void => {
  insertSession(db, {
    id, projectId: "p1", createdAt: T0, channel: "internal", kind: "open", title,
  });
};

// ══════════════════════════════════════════════════════════════════
// ① 对话的种类(migration 043:open | project | delivery;024–042 是 main | thread)
// ══════════════════════════════════════════════════════════════════

describe("① 对话的种类(migration 043):对话归甲方与业务经理,挂在哪个项目可空", () => {
  it("**一个项目挂多条对话在 schema 层面合法** —— 项目对话恰一条,其余随便几条", () => {
    insertSession(db, { id: "s_main", projectId: "p1", createdAt: T0 });
    mkThread("s_a", "调研推进");
    mkThread("s_b", "收口与验收");
    expect(listSessions(db, "p1").map((s) => s.id).sort()).toEqual(["s_a", "s_b", "s_main"]);
    expect(listSessions(db, "p1").map((s) => s.kind).sort()).toEqual(["open", "open", "project"]);
  });

  it("`kind` 是三个取值的闭集,且有 CHECK(043 换掉了 024 的两值闭集)", () => {
    // 与 022 的 `todo_kind` 相反:那一列的取值域随 `TODO_KINDS` 变,所以**故意**
    // 不建 CHECK;这一列是稳定闭集,建 CHECK 能让坏数据(含 043 之前的旧取值)在库层就被拦。
    const sql = db.prepare(
      `SELECT sql FROM sqlite_master WHERE type='table' AND name='project_sessions'`,
    ).get() as { sql: string };
    expect(sql.sql).toMatch(/CHECK\s*\(\s*kind\s+IN\s*\(\s*'open'\s*,\s*'project'\s*,\s*'delivery'\s*\)\s*\)/);
    expect(sql.sql).toMatch(/CHECK\s*\(\s*kind\s*<>\s*'project'\s+OR\s+project_id\s+IS\s+NOT\s+NULL\s*\)/);
    expect(sql.sql).not.toMatch(/'main'|'thread'/);
    expect(SESSION_KINDS).toEqual(["open", "project", "delivery"]);
  });

  it("⚠️ 缺省按「挂在哪」推:挂了项目 ⇒ `project`,没挂 ⇒ `open`;名字没人起就是 null", () => {
    insertSession(db, { id: "s_plain", projectId: "p1", createdAt: T0 });
    insertSession(db, { id: "s_intake", projectId: null, createdAt: T0 });
    expect(getSession(db, "s_plain")!.kind).toBe("project");
    expect(getSession(db, "s_intake")!.kind, "没挂项目的对话是 open —— 它不是「某条线」").toBe("open");
    expect(getSession(db, "s_plain")!.title, "没人起过名就是 null —— **不编一个出来**").toBeNull();
    // 两列新字段缺省都是 null(一条都没看过 / 没归档)
    expect(getSession(db, "s_plain")!.lastReadAt).toBeNull();
    expect(getSession(db, "s_plain")!.archivedAt).toBeNull();
  });

  it("CHECK 真的拦得住坏值 —— 包括 043 之前的旧取值", () => {
    // ⚠️ 这一条**同时**说明一件要紧的事:读侧那个「未定义 kind 抛错」的守卫
    // **走不到 SQL 能构造的输入**(CHECK 先拦住了)。它防的是**迁移之前**的库 ——
    // 那种库根本没有这一列,而 `.probe/` 留着的真机副本就是那种库。
    expect(isSessionKind("weird")).toBe(false);
    expect(isSessionKind("main"), "旧取值不再认识").toBe(false);
    expect(isSessionKind("open")).toBe(true);
    for (const bad of ["weird", "main", "thread"]) {
      expect(() =>
        db.prepare(
          `INSERT INTO project_sessions (id, project_id, created_at, channel, kind)
           VALUES (?, 'p1', ?, 'internal', ?)`,
        ).run(`s_bad_${bad}`, T0, bad),
      ).toThrow(/CHECK constraint failed/);
    }
  });

  it("⚠️ **迁移之前的库**(没有 kind 列)读得出来,且兜底成 project / open", () => {
    // 这是上面那条守卫的**真实可达路径**:真机上 2026-10-06 之前的库副本。
    // 它不是「数据错了」,是「这张表更宽了」⇒ 兜底成与迁移给存量行做的同一条判据
    // (024 之前:挂了项目 = 项目的主对话,没挂 = 没挂项目的对话)。
    // 直接喂一行缺列的原始行(043 之后 kind 参与表级 CHECK,`DROP COLUMN kind` 已构造不出来)。
    type Raw = Parameters<typeof toSessionRow>[0];
    const legacy = { id: "s_legacy", project_id: "p1", created_at: T0, channel: "internal", deliverable_artifact_id: null, title: null };
    const row = toSessionRow(legacy as Raw);
    expect(row.kind).toBe("project");
    expect(row.title).toBeNull();
    expect(row.lastReadAt).toBeNull();
    expect(toSessionRow({ ...legacy, project_id: null } as Raw).kind).toBe("open");
  });

  it("⚠️ **没挂项目的对话可以有很多条** —— 「接待会话全局只许一条」那条索引随 043 退场", () => {
    insertSession(db, { id: "s_open_1", projectId: null, createdAt: T0 });
    expect(() => insertSession(db, { id: "s_open_2", projectId: null, createdAt: T0 + 1 })).not.toThrow();
    const names = db.prepare(`SELECT name FROM sqlite_master WHERE type='index'`).all() as Array<{ name: string }>;
    expect(names.map((n) => n.name)).not.toContain("idx_session_single_intake");
    expect(names.map((n) => n.name)).toContain("idx_session_project_conversation");
  });

  it("⚠️ **项目对话每项目恰一条** —— 第二条被唯一索引拦住;别的项目、别的种类不受限", () => {
    insertSession(db, { id: "s_main", projectId: "p1", createdAt: T0 });
    expect(() => insertSession(db, { id: "s_second", projectId: "p1", createdAt: T0 + 1 })).toThrow(/UNIQUE/);
    // 同一个项目下再来交付对话与没挂项目的对话照旧合法(部分索引只收 kind='project')
    expect(() => insertSession(db, { id: "s_open", projectId: "p1", createdAt: T0 + 2, kind: "open" })).not.toThrow();
    expect(() =>
      insertSession(db, { id: "s_deliv", projectId: "p1", createdAt: T0 + 3, channel: "client", kind: "delivery" }),
    ).not.toThrow();
    // 别的项目当然还能有它自己的项目对话
    db.prepare(`INSERT INTO projects (id, name, client, goal, status, created_at) VALUES ('p2','第二个','甲方','目标','active',1)`).run();
    expect(() => insertSession(db, { id: "s_main_2", projectId: "p2", createdAt: T0 + 4 })).not.toThrow();
  });

  it("⚠️ 项目对话必须挂着项目(说不通的行在 schema 层就拦住)", () => {
    expect(() =>
      db.prepare(
        `INSERT INTO project_sessions (id, project_id, created_at, channel, kind)
         VALUES ('s_nowhere', NULL, ?, 'internal', 'project')`,
      ).run(T0),
    ).toThrow(/CHECK constraint failed/);
  });
});

// ══════════════════════════════════════════════════════════════════
// ② 会话池的键:两条线必须各自一个 SDK 会话
// ══════════════════════════════════════════════════════════════════

describe("② 会话池键 = (上下文, 会话, 角色)", () => {
  it("键里**必须**有 `sessionId` 这一段;第一段是**上下文**(挂的项目,没挂项目 = 对话自己)", () => {
    // 这一条直接读 `serve.ts` 的 `pooledKey` 形状 —— 它是纯函数,不需要起宿主。
    // 判据是**字符串形状**:三段之间用 `::`,且第二段是会话 id。
    //
    // ⚠️ 为什么钉「形状」而不是「行为」:行为要起一个真宿主 + 真 provider,
    // 而那条路上「两条线真的拿到了两个不同的 SDK 会话」很难在单测里证伪 ——
    // 一旦退化成 `(项目, 角色)`,单测会**继续全绿**,而真机上两条线会互相污染。
    const src = readFileSync(
      new URL("../../src/platform/host/serve.ts", import.meta.url),
      "utf8",
    );
    const m = src.match(/function pooledKey\([^)]*\): string \{\s*return `([^`]+)`/);
    expect(m, "pooledKey 的实现形状变了 —— 请连同下面三段的判据一起看").not.toBeNull();
    // `${scopeKey(scope)}::${sessionId}::${agentId}`
    expect(m![1]).toContain("${sessionId}");
    // ⚠️ **第一段必须经 `scopeKey`**(`runtime/turnScope.ts`):`disposeSessionsFor` /
    // `onInterrupt` 那套前缀匹配靠它。批 3(2026-12-05)之前这里是
    // `${projectId ?? "<intake>"}` —— 没挂项目的对话可以有很多条之后,一个 `<intake>`
    // 前缀会让一条对话的丢弃 / 中断连坐到另一条。
    expect(m![1]!.startsWith("${scopeKey(scope)}")).toBe(true);
    // 字面量 `<intake>` 不许回来(行为级的判据在 `tests/platform/conversation-runtime.test.ts`)。
    expect(src).not.toContain('"<intake>"');
  });
});

// ══════════════════════════════════════════════════════════════════
// ③ 契约上的必填/可省
// ══════════════════════════════════════════════════════════════════

describe("③ 契约:事件必填 sessionId,send 按对话", () => {
  const TYPES = readFileSync(new URL("../../shared/types/platform.ts", import.meta.url), "utf8");

  it("七条消息类事件都带 `sessionId`", () => {
    for (const t of ["delta", "thinking_delta", "message_end", "tool_start", "tool_end", "agent_end"]) {
      expect(TYPES, `${t} 上必须有 sessionId`).toMatch(
        new RegExp(`type: "${t}"[\\s\\S]{0,220}?sessionId: string`),
      );
    }
  });

  it("排队 / 补话两条通知也带 `sessionId`(前端只在**那条线**上显示提示,漏传就会答非所问)", () => {
    // 2026-11-22 `message_queued`(036)与 2026-11-25 `message_steered`(补话)。
    // `projectId` 批 3 起**可为 null**:没挂项目的对话里也会排队、也会补话。
    for (const t of ["message_queued", "message_steered"]) {
      expect(TYPES, `${t} 上必须有 sessionId`).toMatch(
        new RegExp(`type: "${t}"; projectId: string \\| null; sessionId: string; messageId: string`),
      );
    }
  });

  it("两个建轮封套都带 `sessionId`", () => {
    expect(TYPES).toMatch(/interface TurnMessageStart[\s\S]*?sessionId: string/);
    expect(TYPES).toMatch(/interface BroadcastMessageStart[\s\S]*?sessionId: string/);
  });

  it("`send` 的新形状按对话:`conversationId` **必填**(`null` = 新开一条)", () => {
    // 领域模型重构批 3(2026-12-05):回合按对话跑。`conversationId` 必填 ——
    // 漏填的表现是「消息落到了别的对话里」,而那在界面上看不出来。
    expect(TYPES).toMatch(/type: "send";\s*content: string;\s*conversationId: string \| null;/);
  });

  it("`send` / `interrupt` 里**没有**按项目的旧形状(批 4 删):两条指令只认 `conversationId`", () => {
    // 2026-12-06:批 3 到批 4 之间并存过 `{ projectId, sessionId? }`,服务端在枢纽里翻译。
    // 前端切完之后它就从协议里删了 —— 留着的后果是「两份判据、两个答案」:
    // 一个客户端按项目发、另一个按对话发,同一条消息落在哪条对话取决于谁先到。
    const client = TYPES.slice(TYPES.indexOf("export type ClientCommand ="), TYPES.indexOf("export interface WsToolInfo"));
    for (const type of ["send", "interrupt"]) {
      const at = client.indexOf(`type: "${type}"`);
      expect(at, type).toBeGreaterThanOrEqual(0);
      // 这一条指令的成员到下一条指令(或联合的结尾)为止
      const rest = client.slice(at);
      const end = rest.indexOf("\n  | ", 10) === -1 ? rest.length : rest.indexOf("\n  | ", 10);
      expect(rest.slice(0, end), `${type} 不该再认 projectId / sessionId`).not.toMatch(/projectId|sessionId/);
    }
    expect(client, "interrupt 的 conversationId 只认对话 id(没有「全部没挂项目的对话」这种目标)")
      .toMatch(/type: "interrupt";\s*conversationId: string;/);
  });

  it("`SessionMessageView` 带 `sessionId` —— REST 回填那条路靠它分流", () => {
    expect(TYPES).toMatch(/interface SessionMessageView[\s\S]*?sessionId: string/);
  });
});

import { readFileSync } from "node:fs";