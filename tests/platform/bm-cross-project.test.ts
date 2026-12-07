/**
 * 业务经理能办任何一个项目的事 + 翻得到自己的历史(领域模型重构批 5 · 2026-12-06 · 端到端)
 *
 * ── 换掉的那条规则 ──────────────────────────────────────────────
 *
 * 对话归业务经理、挂的项目可空(批 2 / 批 3)。在此之前没挂项目的对话里它只拿得到三项能力
 * (立项 / 两条记忆)—— 连 `project_read` 都调不了,而任务正文却写着「要细节用 project_read」;
 * 甲方新开一条对话说「上次那个项目怎么样了」,它既办不了、也想不起以前谈过什么。
 *
 * 现在:面向甲方的角色(只有业务经理)的每次工具调用按「参数里的 `projectId` → 这条对话挂的项目」
 * 决定挂在哪个项目上,并**按那个项目**重过 scope 门;两个新工具让它翻自己的历史。
 *
 * 这一组**过真的会话工厂 + 真的 SDK 适配壳 + 真的派发器 + 真的工具**,只有 SDK 那一层是假的
 * (捕获 `customTools`,直接调它的 `execute`)。纯函数的判据在 `tests/platform/call-project.test.ts`。
 *
 * 不需要 provider、不需要 API key、不需要网络。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type Database from "better-sqlite3";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentSession, AgentSessionEvent, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { RuntimeEvent, RuntimeSession } from "../../src/platform/runtime/agentRuntime/types.js";
import { CLIENT_FACING_TODO_KINDS } from "@shared/types/platform.js";
import { openPlatformMemoryDb } from "../../src/platform/storage/index.js";
import { insertAgent } from "../../src/platform/storage/repo/agents.js";
import {
  addMember, closeProject, insertProject, removeMember, updateProject,
} from "../../src/platform/storage/repo/projects.js";
import { listArtifacts } from "../../src/platform/storage/repo/artifacts.js";
import { appendSessionMessage, insertSession } from "../../src/platform/storage/repo/sessions.js";
import { createConversation, setConversationArchived } from "../../src/platform/storage/repo/conversations.js";
import { SqliteMemory } from "../../src/platform/memory/sqliteMemory.js";
import { createGitWorkspace } from "../../src/platform/workspace/git.js";
import type { ClientChannel } from "../../src/platform/client/port.js";
import { createPlatformSession, type CreateSessionFn } from "../../src/platform/runtime/agentRuntime/pi/session.js";
import { declaresProjectId } from "../../src/platform/runtime/callProject.js";
import { buildToolContext, type RuntimeDeps } from "../../src/platform/runtime/assembly.js";
import { dispatch } from "../../src/platform/tools/registry.js";
import { renderProjectContext } from "../../src/platform/runtime/projectContext.js";
import { runTurn } from "../../src/platform/runtime/turn.js";
import { paramNames } from "../../src/platform/runtime/agentRuntime/pi/toolsAdapter.js";
import { ALL_TOOLS, expandCapabilities, isSdkToolName, type ToolName } from "../../src/platform/harness/capability.js";
import { PROJECT_ROLES, ROLE_SPECS } from "../../src/platform/identity/role.js";
import { TOOL_INDEX } from "../../src/platform/tools/registry.js";
import { isExchangeRow } from "../../src/platform/tools/conversations.js";

const T0 = 1_760_000_000_000;
const ORG = ["business_manager", "project_manager", "research_worker", "coding_worker", "quality_reviewer"] as const;

let db: Database.Database;
let workRoot = "";
let seq = 0;
let deps: RuntimeDeps;
const ids = {} as Record<(typeof ORG)[number], string>;
/** 假的甲方通道:只记下谁往哪个项目播了什么。 */
const told: Array<{ projectId: string; message: string; agentId: string }> = [];
const asked: unknown[] = [];

// ══════════════════════════════════════════════════════════════════
// 夹具
// ══════════════════════════════════════════════════════════════════

beforeEach(() => {
  workRoot = mkdtempSync(join(tmpdir(), "sansheng-bm-x-"));
  db = openPlatformMemoryDb();
  seq = 0;
  told.length = 0;
  asked.length = 0;
  for (const role of ORG) {
    ids[role] = `ag_${role}`;
    insertAgent(db, {
      id: ids[role]!, role, specialization: null, displayName: role, createdAt: T0,
    });
  }
  const project = (id: string, name: string, status: "active" | "paused", members: readonly string[]): void => {
    insertProject(db, {
      id, name, client: "甲方", goal: `目标 ${name}`, status, createdAt: T0, acceptanceCriteria: [],
    });
    for (const m of members) addMember(db, id, m, T0);
  };
  const everyone = ORG.map((r) => ids[r]!);
  project("p1", "一期", "active", everyone);
  project("p2", "二期", "active", everyone);
  project("p3", "三期", "active", everyone);
  closeProject(db, "p3", "done", T0 + 1);
  project("p4", "四期", "paused", everyone);
  // 业务经理**不是**成员的项目(今天 org-sync 会把它补进去;这里钉的是「没补到时也不放行」)
  project("p9", "别人的", "active", everyone.filter((id) => id !== ids.business_manager));

  const client: ClientChannel = {
    ask: async (input) => {
      asked.push(input);
    },
    tell: async (input) => {
      told.push(input);
    },
  };
  deps = {
    db,
    memory: new SqliteMemory(db, { newId: (p) => `${p}_${++seq}`, now: () => T0 }),
    client,
    now: () => T0,
    newId: (p) => `${p}_${++seq}`,
    workspace: createGitWorkspace(),
    workspaceRoot: workRoot,
  };
});
afterEach(() => {
  db.close();
  rmSync(workRoot, { recursive: true, force: true });
});

interface Outcome {
  readonly ok: boolean;
  readonly code: string | undefined;
  readonly text: string;
  readonly data: Readonly<Record<string, unknown>>;
}

interface Handle {
  /** 交给 SDK 的工具定义(按名字找;不在工具面上 ⇒ undefined)。 */
  tool(name: string): ToolDefinition | undefined;
  /** 真的调一次工具(走会话包装层 → 派发器 → 工具)。 */
  call(name: string, args?: Record<string, unknown>): Promise<Outcome>;
}

async function session(agentId: string, projectId: string | null): Promise<Handle> {
  let tools: ToolDefinition[] = [];
  const createSession: CreateSessionFn = async (opts) => {
    tools = opts.customTools ?? [];
    return { session: { id: "fake-session" } as unknown as AgentSession };
  };
  const r = await createPlatformSession(deps, agentId, projectId, {
    cwd: workRoot,
    agentDir: join(workRoot, "agent"),
    createSession,
  });
  if (!r.ok) throw new Error(`会话没建出来:${r.detail}`);
  return {
    tool: (name) => tools.find((t) => t.name === name),
    call: async (name, args = {}) => {
      const t = tools.find((x) => x.name === name);
      if (t === undefined) {
        return { ok: false, code: "not_in_face", text: `工具 ${name} 不在这个会话的工具面上`, data: {} };
      }
      type SdkResult = { content: { type: string; text: string }[]; details: Record<string, unknown> };
      const out = (await (
        t.execute as unknown as (id: string, a: Record<string, unknown>) => Promise<SdkResult>
      )("tc", args));
      return {
        ok: out.details["ok"] === true,
        code: typeof out.details["code"] === "string" ? out.details["code"] : undefined,
        text: out.content.map((c) => c.text).join("\n"),
        data: (out.details["data"] as Record<string, unknown> | undefined) ?? {},
      };
    },
  };
}

/** `conversation_read` 里一行「某人说了什么」的行首:`[12-06 17:44] 甲方:`。 */
const SAID_LINE = /^\[\d\d-\d\d \d\d:\d\d\] /;

type Envelope =
  | { origin: null; trigger: null; todo?: undefined }
  | { origin: "turn"; trigger: "user"; todo?: undefined }
  | { origin: "turn"; trigger: "todo"; todo: "handover" | "execute_work" | null }
  | { origin: "broadcast"; trigger: null; todo?: undefined };

/** 往一条对话里落一行。`who` = user / bm / pm / platform。 */
function put(
  conversationId: string, id: string, at: number, who: "user" | "bm" | "pm" | "platform",
  kind: "user" | "assistant" | "system" | "tool" | "thinking", env: Envelope, content: string,
): void {
  appendSessionMessage(db, {
    id,
    sessionId: conversationId,
    agentId: who === "user" || who === "platform"
      ? null
      : ids[who === "bm" ? "business_manager" : "project_manager"]!,
    kind,
    content,
    createdAt: at,
    originSource: env.origin,
    triggerKind: env.trigger,
    ...("todo" in env ? { todoKind: env.todo } : {}),
  });
}

const user = (c: string, id: string, at: number, text: string): void =>
  put(c, id, at, "user", "user", { origin: "turn", trigger: "user" }, text);

// ══════════════════════════════════════════════════════════════════

describe("没挂项目的对话 · 业务经理照样办项目里的事", () => {
  it("带上 projectId 就读得到别的项目(对话本身没挂项目)", async () => {
    const bm = await session(ids.business_manager, null);
    const r = await bm.call("project_read", { projectId: "p2" });
    expect(r.ok, r.text).toBe(true);
    expect(r.text).toContain("# 二期(p2)");
    expect(r.text).not.toContain("# 一期(");
  });

  it("写也落在**点名的那个项目**上 —— 自己声明 projectId 的(board_write)与被统一包进去的(tell_client)都一样", async () => {
    const bm = await session(ids.business_manager, null);
    const w = await bm.call("board_write", { projectId: "p2", kind: "note", title: "跨项目的一条", body: "正文" });
    expect(w.ok, w.text).toBe(true);
    expect(listArtifacts(db, "p2", { kind: "note" }).map((a) => a.title)).toEqual(["跨项目的一条"]);
    expect(listArtifacts(db, "p1")).toHaveLength(0);

    const t = await bm.call("tell_client", { projectId: "p2", text: "二期的进展" });
    expect(t.ok, t.text).toBe(true);
    expect(told, "播报落在点名的那个项目上,不是「当前项目」").toEqual([
      { projectId: "p2", message: "二期的进展", agentId: ids.business_manager },
    ]);
  });

  it("不带 projectId 调项目内工具 ⇒ 拒绝,并在拒绝里指路:先 project_list 查到 id 再带上(库里什么都没落)", async () => {
    const bm = await session(ids.business_manager, null);
    for (const [name, args] of [
      ["project_read", {}],
      ["knowledge_search", { query: "接口" }],
      ["tell_client", { text: "不该播出去" }],
    ] as const) {
      const r = await bm.call(name, args);
      expect(r.ok, `${name}:${r.text}`).toBe(false);
      expect(r.code, name).toBe("denied");
      expect(r.text, `${name} 的拒绝要说清下一步(8-F)`).toContain("project_list");
      expect(r.text, name).toContain("projectId");
      // 回灌的「现在能用的」名单里本来就有 project_list ⇒ 只查那个词不够,要查**正文**里那句指路
      expect(r.text.split("\n")[0], `${name} 的正文要叫它带上 projectId 重试`).toContain("再带上 projectId 重试");
    }
    expect(told).toEqual([]);
  });

  it("点名的项目不存在 ⇒ 拒绝,叫它用 project_list 查到正确的 id;不拿「当前项目」顶替", async () => {
    const bm = await session(ids.business_manager, null);
    const r = await bm.call("board_write", { projectId: "p_nope", kind: "note", title: "t", body: "b" });
    expect(r.ok).toBe(false);
    expect(r.code).toBe("denied");
    expect(r.text).toContain("找不到项目");
    expect(r.text).toContain("project_list");
    expect(listArtifacts(db, "p1")).toHaveLength(0);
    expect(listArtifacts(db, "p2")).toHaveLength(0);
  });

  it("点名的项目里它不是成员 ⇒ 拒绝,说清「不是这个项目的成员」(不叫它去查 id)", async () => {
    const bm = await session(ids.business_manager, null);
    const r = await bm.call("project_read", { projectId: "p9" });
    expect(r.ok).toBe(false);
    expect(r.text).toContain("不是项目 p9 的活跃成员");
    expect(r.text).toContain("不是这个项目的成员");
    expect(r.text).not.toContain("查到正确的 id");
  });

  it("projectId 形状不对(空串 / 数字)⇒ **参数错**,不是「找不到项目」", async () => {
    const bm = await session(ids.business_manager, null);
    for (const bad of ["", 42]) {
      const r = await bm.call("project_read", { projectId: bad });
      expect(r.ok).toBe(false);
      expect(r.code, `projectId=${JSON.stringify(bad)}`).toBe("invalid_args");
      expect(r.text).toContain("project_list");
    }
  });

  it("已收口的项目:读还在(收口后恰恰最该能读),写不行 —— 按**点名的那个项目**重过了 scope 门", async () => {
    const bm = await session(ids.business_manager, null);
    const read = await bm.call("project_read", { projectId: "p3" });
    expect(read.ok, read.text).toBe(true);

    for (const [name, args] of [
      ["board_write", { kind: "note", title: "t", body: "b" }],
      ["project_update", { goal: "改目标" }],
    ] as const) {
      const r = await bm.call(name, { projectId: "p3", ...args });
      expect(r.ok, `${name}:${r.text}`).toBe(false);
      expect(r.code, name).toBe("denied");
      expect(r.text, name).toContain("非 active");
    }
    expect(listArtifacts(db, "p3")).toHaveLength(0);
    expect(db.prepare(`SELECT goal FROM projects WHERE id = 'p3'`).get()).toEqual({ goal: "目标 三期" });
  });

  it("已暂停的项目:同上(读在、写不在)", async () => {
    const bm = await session(ids.business_manager, null);
    expect((await bm.call("project_read", { projectId: "p4" })).ok).toBe(true);
    const r = await bm.call("board_write", { projectId: "p4", kind: "note", title: "t", body: "b" });
    expect(r.ok).toBe(false);
    expect(r.text).toContain("paused");
    expect(listArtifacts(db, "p4")).toHaveLength(0);
  });

  it("不用项目的工具不带 projectId 就能调 —— 名单上的每一个都真的不读 ctx.project", async () => {
    const bm = await session(ids.business_manager, null);
    createConversation(db, { id: "c_old", createdAt: T0 });
    user("c_old", "m_old", T0 + 1, "上次聊的");

    const listed = await bm.call("project_list", {});
    expect(listed.ok, listed.text).toBe(true);
    expect(listed.text).toContain("一期");

    const opened = await bm.call("project_open", {
      name: "新项目", client: "甲方", goal: "做成什么样算成", criteria: ["点开就能看见结果"],
    });
    expect(opened.ok, opened.text).toBe(true);
    expect(typeof opened.data["projectId"]).toBe("string");
    const newId = opened.data["projectId"] as string;
    // 立项之后立项人在里面,出厂组织那五位也都进了(`ensureProjectOrg` 按出厂组织补人,
    // 不是按 agents 表 —— 所以这个夹具自己插的那几位不在,与批 5 无关)
    const members = db.prepare(
      `SELECT DISTINCT agent_id FROM project_assignments WHERE project_id = ?`,
    ).all(newId).map((r) => (r as { agent_id: string }).agent_id);
    expect(members).toContain(ids.business_manager);
    expect(members.length).toBeGreaterThanOrEqual(ORG.length);

    expect((await bm.call("memory_search", { query: "偏好" })).ok).toBe(true);

    const conversations = await bm.call("conversation_list", {});
    expect(conversations.ok, conversations.text).toBe(true);
    expect(conversations.text).toContain("`c_old`");
    expect((await bm.call("conversation_read", { conversationId: "c_old" })).text).toContain("上次聊的");
  });

  it("交给模型的工具定义里:不用项目的**没有** projectId(有也会让它去编一个 id),项目内的**都有**(模型得看得见才会带)", async () => {
    const bm = await session(ids.business_manager, null);
    expect(bm.tool("project_open")).toBeDefined();
    expect(paramNames(TOOL_INDEX.get("project_open")!)).not.toContain("projectId");
    expect(bm.tool("project_open")!.promptSnippet).not.toContain("projectId");
    expect(bm.tool("project_list")!.promptSnippet).not.toContain("projectId");
    expect(bm.tool("conversation_read")!.promptSnippet).not.toContain("projectId");
    // 自己声明了的
    expect(bm.tool("project_read")!.promptSnippet).toContain("projectId");
    // 原本没有、靠统一包装才有的(不包的话模型看不到这个参数)
    for (const wrappedOnly of ["knowledge_search", "ask_client", "board_read", "blocker_read"]) {
      expect(paramNames(TOOL_INDEX.get(wrappedOnly as never)!), `前置:${wrappedOnly} 原本没有`).not.toContain("projectId");
      expect(bm.tool(wrappedOnly)!.promptSnippet, wrappedOnly).toContain("projectId");
    }
  });
});

describe("挂在项目上的对话 · 缺省是对话挂的项目,带了才是别的", () => {
  const note = { kind: "note", title: "一条", body: "正文" };

  it("不带 ⇒ 落在对话挂的项目", async () => {
    const bm = await session(ids.business_manager, "p1");
    const r = await bm.call("board_write", note);
    expect(r.ok, r.text).toBe(true);
    expect(listArtifacts(db, "p1").map((a) => a.projectId)).toEqual(["p1"]);
    expect(listArtifacts(db, "p2")).toHaveLength(0);
  });

  it("带别的 ⇒ 落在别的项目;对话挂的那个没有", async () => {
    const bm = await session(ids.business_manager, "p1");
    const r = await bm.call("board_write", { projectId: "p2", ...note });
    expect(r.ok, r.text).toBe(true);
    expect(listArtifacts(db, "p2").map((a) => a.projectId)).toEqual(["p2"]);
    expect(listArtifacts(db, "p1")).toHaveLength(0);
  });

  it("带的恰好是对话挂的那个自己 ⇒ 一样成功(board_* 那道「不能往别的项目写」的闸不误伤)", async () => {
    const bm = await session(ids.business_manager, "p1");
    const r = await bm.call("board_write", { projectId: "p1", ...note });
    expect(r.ok, r.text).toBe(true);
    expect(listArtifacts(db, "p1")).toHaveLength(1);
  });
});

describe("其余四个角色:一次会话属于一个项目(点名别的项目一律拒)", () => {
  it("工具定义里没有被包进 projectId(原本没有的仍然没有,原本有的还只有那一个)", async () => {
    for (const role of ORG) {
      if (role === "business_manager") continue;
      const h = await session(ids[role]!, "p1");
      for (const name of expandCapabilities(ROLE_SPECS[role].ceiling)) {
        if (!TOOL_INDEX.has(name as never)) continue; // SDK 内置(read / bash …)不在 customTools 里
        const t = h.tool(name);
        if (t === undefined) throw new Error(`${role} 的工具面上没有 ${name}`);
        const has = (t.parameters as { properties: Record<string, unknown> }).properties["projectId"] !== undefined;
        expect(has, `${role} 的 ${name}`).toBe(paramNames(TOOL_INDEX.get(name)!).split(", ").includes("projectId"));
        if (!paramNames(TOOL_INDEX.get(name)!).split(", ").includes("projectId")) {
          expect(t.promptSnippet, `${role} 的 ${name}`).not.toContain("projectId");
        }
      }
    }
  });

  it("其余角色在没有项目的上下文里工具面**没有**放开(仍只有不用项目的那一个;派发器那一道在 tools.test.ts)", async () => {
    const pm = await session(ids.project_manager, null);
    expect(pm.tool("project_list"), "project_list 只对业务经理进了「不用项目」的名单").toBeUndefined();
    expect(pm.tool("conversation_list")).toBeUndefined();
    expect(pm.tool("project_read")).toBeUndefined();
    expect(pm.tool("memory_search")).toBeDefined();
  });

  it("会话建好之后被移出项目 ⇒ 逐调用重新校验拦住,且**不附**给业务经理的那句「下一步」", async () => {
    // 这条路上调用没有点名别的项目(不带 projectId),走的是「组装上下文被拒」那一道;
    // 点名别的项目在它之前就被 `resolveCallProject` 拒了(下面几条),根本到不了这里。
    const pm = await session(ids.project_manager, "p1");
    removeMember(db, "p1", ids.project_manager, T0 + 5);
    const r = await pm.call("board_list", {});
    expect(r.ok).toBe(false);
    expect(r.code).toBe("denied");
    expect(r.text).toContain("不是项目 p1 的活跃成员");
    expect(r.text).not.toContain("不用带 projectId");
    expect(r.text).not.toContain("查到正确的 id");
  });

  it("项目经理往别的项目写被拦住 —— 业务经理的跨项目不是顺手给所有人的", async () => {
    const pm = await session(ids.project_manager, "p1");
    const r = await pm.call("board_write", { projectId: "p2", kind: "note", title: "t", body: "b" });
    expect(r.ok, r.text).toBe(false);
    expect(r.code).toBe("denied");
    expect(r.text).toContain("本次会话属于项目 p1");
    expect(listArtifacts(db, "p2")).toHaveLength(0);
  });

  it("**全量**:其余四个角色工具面上每一个自带 projectId 的工具,从 p1 的会话里点名 p2 ⇒ 一律拒(读与写都一样),p2 里什么都没落", async () => {
    for (const role of ORG) {
      if (role === "business_manager") continue;
      const h = await session(ids[role]!, "p1");
      const names = expandCapabilities(ROLE_SPECS[role].ceiling)
        .filter((name): name is ToolName => TOOL_INDEX.has(name as never))
        .filter((name) => declaresProjectId(TOOL_INDEX.get(name)!));
      expect(names.length, `${role} 的工具面上自带 projectId 的工具`).toBeGreaterThan(0);
      for (const name of names) {
        const r = await h.call(name, { projectId: "p2" });
        expect(r.ok, `${role} 的 ${name}:${r.text}`).toBe(false);
        expect(r.code, `${role} 的 ${name}`).toBe("denied");
        expect(r.text, `${role} 的 ${name}`).toContain("本次会话属于项目 p1");
        expect(r.text, `${role} 的 ${name}`).toContain("不能办项目 p2 的事");
      }
    }
    // 读的工具没读成(不靠返回内容判断),写的工具没写进去
    expect(db.prepare("SELECT COUNT(*) AS n FROM works WHERE project_id = 'p2'").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM blockers WHERE project_id = 'p2'").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM change_requests WHERE project_id = 'p2'").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM asks WHERE project_id = 'p2'").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM artifacts WHERE project_id = 'p2'").get()).toEqual({ n: 0 });
  });

  it("带的恰好是自己这个项目 ⇒ 不被这道闸拦(与不带一样,照常办;`board_*` 那道旧闸也不误伤)", async () => {
    const pm = await session(ids.project_manager, "p1");
    const w = await pm.call("board_write", { projectId: "p1", kind: "note", title: "自己项目的", body: "b" });
    expect(w.ok, w.text).toBe(true);
    expect(listArtifacts(db, "p1").map((a) => a.title)).toEqual(["自己项目的"]);
    const read = await pm.call("project_read", { projectId: "p1" });
    expect(read.ok, read.text).toBe(true);
    expect(read.text).toContain("# 一期(p1)");
  });

  it("空串当没带(与工具自己的读法 `?? 当前项目` 一致),不是「点名了别的项目」", async () => {
    const pm = await session(ids.project_manager, "p1");
    const r = await pm.call("board_write", { projectId: "", kind: "note", title: "空串", body: "b" });
    expect(r.ok, r.text).toBe(true);
    expect(listArtifacts(db, "p1").map((a) => a.title)).toEqual(["空串"]);
  });

  it("业务经理不受这道闸约束:同一个工具、同一种调用,它点名 p2 就办在 p2", async () => {
    const bm = await session(ids.business_manager, "p1");
    const r = await bm.call("board_write", { projectId: "p2", kind: "note", title: "业务经理的", body: "b" });
    expect(r.ok, r.text).toBe(true);
    expect(listArtifacts(db, "p2").map((a) => a.title)).toEqual(["业务经理的"]);
    expect(listArtifacts(db, "p1")).toHaveLength(0);
  });
});

// ══════════════════════════════════════════════════════════════════

describe("conversation_read · 只读「你和甲方的来回」", () => {
  const row = (over: Partial<Parameters<typeof isExchangeRow>[0]>): Parameters<typeof isExchangeRow>[0] => ({
    kind: "assistant", agentId: "bm", content: "正文", originSource: "turn", triggerKind: "user", todoKind: null,
    ...over,
  });
  const bmFaces = (id: string): boolean => id === "bm";
  const kinds = [...CLIENT_FACING_TODO_KINDS];

  it("行级判据(纯函数):甲方 / 平台通知 / 面向甲方的说话人在甲方触发的回合与播报里说的话", () => {
    expect(isExchangeRow(row({ kind: "user", agentId: null }), bmFaces, kinds)).toBe(true);
    expect(isExchangeRow(row({ kind: "system", agentId: null, originSource: null, triggerKind: null }), bmFaces, kinds)).toBe(true);
    expect(isExchangeRow(row({ originSource: "broadcast", triggerKind: null }), bmFaces, kinds)).toBe(true);
    expect(isExchangeRow(row({ triggerKind: "todo", todoKind: "handover" }), bmFaces, kinds)).toBe(true);
    // 019 之前没有封套的存量行:看说话人
    expect(isExchangeRow(row({ originSource: null, triggerKind: null }), bmFaces, kinds)).toBe(true);
    expect(isExchangeRow(row({ originSource: null, triggerKind: null, agentId: "pm" }), bmFaces, kinds)).toBe(false);
  });

  it("行级判据:过程行、行首 `[未播报]` 的工作记录、内部待办叫醒的回合都**不算**", () => {
    expect(isExchangeRow(row({ kind: "tool" }), bmFaces, kinds), "工具结果不是你说的话").toBe(false);
    expect(isExchangeRow(row({ kind: "thinking" }), bmFaces, kinds)).toBe(false);
    expect(isExchangeRow(row({ content: "[未播报] 评估 1 条……" }), bmFaces, kinds), "它自己说了没播").toBe(false);
    expect(isExchangeRow(row({ content: "  [未播报] 缩进过" }), bmFaces, kinds)).toBe(false);
    expect(isExchangeRow(row({ content: "正文中段提到 \"[未播报]\" 不算" }), bmFaces, kinds)).toBe(true);
    expect(isExchangeRow(row({ triggerKind: "todo", todoKind: "execute_work" }), bmFaces, kinds), "内部待办").toBe(false);
    expect(isExchangeRow(row({ triggerKind: "todo", todoKind: null }), bmFaces, kinds), "没有类别的旧待办 ⇒ 内部").toBe(false);
    expect(isExchangeRow(row({ triggerKind: "todo", todoKind: "handover", agentId: "pm" }), bmFaces, kinds), "面向甲方的待办、但说话人不面向甲方").toBe(false);
    expect(
      isExchangeRow(row({ triggerKind: "todo", todoKind: "handover", agentId: "ghost" }), (id) => id === "bm", kinds),
      "面向甲方的待办、但查不到说话人的角色 ⇒ 不算(fail-closed)",
    ).toBe(false);
  });

  it("读回来只有来回:甲方说的、你说的、平台通知;内部推演与过程行不在里面", async () => {
    createConversation(db, { id: "c1", createdAt: T0 });
    user("c1", "m1", T0 + 1, "上次说的那个项目还要加东西");
    put("c1", "m2", T0 + 2, "bm", "assistant", { origin: "turn", trigger: "user" }, "好的,我去看一眼");
    put("c1", "m3", T0 + 3, "bm", "tool", { origin: "turn", trigger: "user" }, "{\"rows\":[…很长的研究结果…]}");
    put("c1", "m4", T0 + 4, "pm", "assistant", { origin: "turn", trigger: "todo", todo: "execute_work" }, "内部推演:拆成四条");
    put("c1", "m5", T0 + 5, "bm", "assistant", { origin: "turn", trigger: "todo", todo: "handover" }, "[未播报] 评估 1 条 —— 内部工作日志");
    put("c1", "m6", T0 + 6, "bm", "assistant", { origin: "turn", trigger: "todo", todo: "handover" }, "交付已经准备好了");
    put("c1", "m7", T0 + 7, "platform", "system", { origin: null, trigger: null }, "⚠️ 工作区 有文件没进版本库");

    const bm = await session(ids.business_manager, null);
    const r = await bm.call("conversation_read", { conversationId: "c1" });
    expect(r.ok, r.text).toBe(true);
    const lines = r.text.split("\n");
    expect(lines[0]).toContain("# 对话 `c1` · 没挂项目的对话 · 没挂项目");
    expect(lines.filter((l) => SAID_LINE.test(l))).toEqual([
      expect.stringContaining("甲方:上次说的那个项目还要加东西"),
      expect.stringContaining("你:好的,我去看一眼"),
      expect.stringContaining("你:交付已经准备好了"),
      expect.stringContaining("平台通知:⚠️ 工作区 有文件没进版本库"),
    ]);
    expect(r.text).not.toContain("很长的研究结果");
    expect(r.text).not.toContain("内部推演");
    expect(r.text).not.toContain("内部工作日志");
    expect(r.text).toContain("(到头了:更早的没有了)");
  });

  it("分页:取最新的几条,游标原样带回再取更早的一页,到头如实说", async () => {
    createConversation(db, { id: "c2", createdAt: T0 });
    for (let i = 1; i <= 5; i++) user("c2", `m${i}`, T0 + i * 1000, `第 ${i} 句`);
    const bm = await session(ids.business_manager, null);

    const p1 = await bm.call("conversation_read", { conversationId: "c2", limit: 2 });
    expect(p1.text).toContain("第 4 句");
    expect(p1.text).toContain("第 5 句");
    expect(p1.text).not.toContain("第 3 句");
    expect(p1.text).toContain(`还有更早的:再取一次,带上 beforeAt=${T0 + 4000} beforeId=m4`);

    const p2 = await bm.call("conversation_read", { conversationId: "c2", limit: 2, beforeAt: T0 + 4000, beforeId: "m4" });
    expect(p2.text).toContain("第 2 句");
    expect(p2.text).toContain("第 3 句");
    expect(p2.text).not.toContain("第 4 句");
    expect(p2.text).toContain("还有更早的");

    const p3 = await bm.call("conversation_read", { conversationId: "c2", limit: 2, beforeAt: T0 + 2000, beforeId: "m2" });
    expect(p3.text).toContain("第 1 句");
    expect(p3.text).not.toContain("第 2 句");
    expect(p3.text).toContain("(到头了:更早的没有了)");
  });

  it("一个忙碌的对话里过程行再多也数得够 —— 不许拿预筛的头一页滤完就说「只有两三句」", async () => {
    createConversation(db, { id: "c3", createdAt: T0 });
    let at = T0;
    // 甲方触发的回合里夹着 120 行过程记录(预筛放它们过:整轮都在「甲方触发」的范围内)
    put("c3", "q1", ++at, "user", "user", { origin: "turn", trigger: "user" }, "第一问");
    for (let i = 0; i < 120; i++) put("c3", `t${i}`, ++at, "bm", "tool", { origin: "turn", trigger: "user" }, `过程 ${i}`);
    put("c3", "a1", ++at, "bm", "assistant", { origin: "turn", trigger: "user" }, "第一答");
    user("c3", "q2", ++at, "第二问");
    for (let i = 0; i < 120; i++) put("c3", `u${i}`, ++at, "bm", "tool", { origin: "turn", trigger: "user" }, `过程二 ${i}`);
    put("c3", "a2", ++at, "bm", "assistant", { origin: "turn", trigger: "user" }, "第二答");

    const bm = await session(ids.business_manager, null);
    const r = await bm.call("conversation_read", { conversationId: "c3", limit: 3 });
    const said = r.text.split("\n").filter((l) => SAID_LINE.test(l));
    expect(said).toHaveLength(3);
    expect(said.map((l) => l.replace(SAID_LINE, ""))).toEqual(["你:第一答", "甲方:第二问", "你:第二答"]);
    expect(r.text).toContain("还有更早的");
    expect(r.text).not.toContain("过程");
  });

  it("只有过程行的对话如实说「还没有能给你看的来回」(不是空、也不是报错)", async () => {
    createConversation(db, { id: "c4", createdAt: T0 });
    put("c4", "t1", T0 + 1, "bm", "tool", { origin: "turn", trigger: "user" }, "过程");
    const bm = await session(ids.business_manager, null);
    const r = await bm.call("conversation_read", { conversationId: "c4" });
    expect(r.ok).toBe(true);
    expect(r.text).toContain("这条对话里还没有能给你看的来回");
  });

  it("参数错与找不到:游标只给一半 ⇒ invalid_args;对话 id 不对 ⇒ not_found 并指路 conversation_list", async () => {
    const bm = await session(ids.business_manager, null);
    createConversation(db, { id: "c6", createdAt: T0 });
    const half = await bm.call("conversation_read", { conversationId: "c6", beforeAt: T0 });
    expect(half.code, "游标只给一半不是一个有效的坐标").toBe("invalid_args");
    expect(half.text).toContain("成对");
    const missing = await bm.call("conversation_read", { conversationId: "c_nope" });
    expect(missing.code).toBe("not_found");
    expect(missing.text).toContain("conversation_list");
  });

  it("单条消息过长会截断,并注明原长(它是帮你记起谈过什么的,不是替你读长文档的)", async () => {
    createConversation(db, { id: "c5", createdAt: T0 });
    user("c5", "long", T0 + 1, "长".repeat(2000));
    const bm = await session(ids.business_manager, null);
    const r = await bm.call("conversation_read", { conversationId: "c5" });
    const line = r.text.split("\n").find((l) => SAID_LINE.test(l))!;
    expect(line).toContain("…(截断,共 2000 字)");
    expect(line).not.toContain("长".repeat(1501));
  });
});

describe("conversation_list · 先看有过哪些对话", () => {
  function seed(): void {
    createConversation(db, { id: "c_old", createdAt: T0, title: "起过名的" });
    user("c_old", "m1", T0 + 1, "很早的一句");
    createConversation(db, { id: "c_new", createdAt: T0 + 10 });
    user("c_new", "m2", T0 + 20, "这是一个没有起名的对话的第一句话,超过二十四个字");
    createConversation(db, { id: "c_gone", createdAt: T0 + 5 });
    user("c_gone", "m3", T0 + 30, "归掉的");
    setConversationArchived(db, "c_gone", T0 + 31);
    // 一条消息都没有的对话不进列表
    createConversation(db, { id: "c_empty", createdAt: T0 + 50 });
  }

  it("新的在前;三种对话各叫各的;没起名的给甲方第一句的开头;归档的缺省不列", async () => {
    seed();
    const bm = await session(ids.business_manager, null);
    const r = await bm.call("conversation_list", {});
    expect(r.ok, r.text).toBe(true);
    expect(r.text).toContain("2 条对话(新的在前)");
    const idsInOrder = [...r.text.matchAll(/^- `(c_\w+)`/gm)].map((m) => m[1]);
    expect(idsInOrder).toEqual(["c_new", "c_old"]);
    expect(r.text).toContain("`c_old`「起过名的」 · 没挂项目的对话");
    expect(r.text).not.toContain("「c_new」");
    expect(r.text).toContain("开头:这是一个没有起名的对话的第一句话,超过二十四个字");
    expect(r.text, "归档的缺省不列").not.toContain("`c_gone`");
  });

  it("includeArchived 才列归档的;条数有上限;列表末尾指路 conversation_read", async () => {
    seed();
    const bm = await session(ids.business_manager, null);
    const r = await bm.call("conversation_list", { includeArchived: true, limit: 2 });
    expect(r.text).toContain("2 条对话");
    const idsInOrder = [...r.text.matchAll(/^- `(c_\w+)`/gm)].map((m) => m[1]);
    expect(idsInOrder, "归档的那条最后一句最新,排在最前").toEqual(["c_gone", "c_new"]);
    expect(r.text).toContain("`c_gone`");
    expect(r.text).toContain("(已归档)");
    expect(r.text, "条数有上限").not.toContain("`c_old`");
    expect(r.text).toContain("用 `conversation_read`");
    const all = await bm.call("conversation_list", { includeArchived: true });
    expect([...all.text.matchAll(/^- `(c_\w+)`/gm)].map((m) => m[1])).toEqual(["c_gone", "c_new", "c_old"]);
    expect(all.text).not.toContain("c_empty");
  });

  it("按项目筛;一条都没有时如实说空;项目 id 不对 ⇒ 拒绝并指路 project_list", async () => {
    const bm = await session(ids.business_manager, null);
    createConversation(db, { id: "c_free", createdAt: T0 });
    user("c_free", "m1", T0 + 1, "没挂项目的");
    insertSession(db, { id: "c_p1", projectId: "p1", createdAt: T0 + 2 });
    user("c_p1", "m2", T0 + 3, "项目对话里的一句");

    const ofP1 = await bm.call("conversation_list", { projectId: "p1" });
    expect(ofP1.text).toContain("`c_p1`");
    expect(ofP1.text).toContain("项目:「一期」(`p1`)");
    expect(ofP1.text).not.toContain("`c_free`");
    const none = await bm.call("conversation_list", { projectId: "p2" });
    expect(none.ok).toBe(true);
    expect(none.text).toContain("挂在项目 p2 上的对话一条都没有");
    const bad = await bm.call("conversation_list", { projectId: "p_nope" });
    expect(bad.ok).toBe(false);
    expect(bad.text).toContain("project_list");
  });

  it("直接派发(不经会话包装层)也拦得住:conversation_list 点名的项目不存在 ⇒ not_found 并指路", async () => {
    const c = buildToolContext(deps, ids.business_manager, null);
    if (!c.ok) throw new Error(c.detail);
    const r = await dispatch("conversation_list", { projectId: "p_nope" }, c.ctx);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe("not_found");
      expect(r.message).toContain("project_list");
    }
  });

  it("一条对话都没有 ⇒ 如实说空", async () => {
    const bm = await session(ids.business_manager, null);
    const r = await bm.call("conversation_list", {});
    expect(r.ok).toBe(true);
    expect(r.text).toBe("还没有任何有来往的对话。");
  });
});

describe("只给业务经理", () => {
  it("conversation.read 只在业务经理的 ceiling 里;其余四个角色的工具面上没有这两个工具", async () => {
    const holders = PROJECT_ROLES.filter((r) => ROLE_SPECS[r].ceiling.includes("conversation.read"));
    expect(holders).toEqual(["business_manager"]);
    for (const role of ORG) {
      const h = await session(ids[role]!, "p1");
      expect(h.tool("conversation_list") !== undefined, `${role} 的 conversation_list`).toBe(role === "business_manager");
      expect(h.tool("conversation_read") !== undefined, `${role} 的 conversation_read`).toBe(role === "business_manager");
    }
  });

  it("其余角色即便直接派发也被 ceiling 门拦住(第二道:会话可能是旧配置下建的)", () => {
    // dispatch 的第 2 步按角色 ceiling 再判一次;这里只钉静态事实,行为在 tools.test.ts 的派发器用例里
    for (const role of ORG) {
      if (role === "business_manager") continue;
      expect(ROLE_SPECS[role].ceiling, role).not.toContain("conversation.read");
    }
  });
});

describe("登记:能力表里声称的每个平台工具,注册表里都真的有(声称有 ≠ 实际有)", () => {
  it("ALL_TOOLS 里除 SDK 内置之外,每一个都在注册表里", () => {
    const missing = ALL_TOOLS.filter((t) => !isSdkToolName(t) && !TOOL_INDEX.has(t));
    expect(missing).toEqual([]);
    // 正样本自检:两个新工具在能力表里,也在注册表里(否则上面那圈是空转)
    expect(ALL_TOOLS).toContain("conversation_list");
    expect(ALL_TOOLS).toContain("conversation_read");
    expect(TOOL_INDEX.has("conversation_read")).toBe(true);
  });
});

// ══════════════════════════════════════════════════════════════════

describe("没挂项目的对话 · 任务正文里列最近谈过的对话", () => {
  /** 最小假会话:只把 prompt 收到的文本记下来,然后立刻 settle。 */
  function captureSession(): { session: RuntimeSession<RuntimeEvent>; prompts: string[] } {
    const prompts: string[] = [];
    const listeners: Array<(ev: AgentSessionEvent) => void> = [];
    const s = {
      subscribe(fn: (ev: AgentSessionEvent) => void) {
        listeners.push(fn);
        return () => listeners.splice(listeners.indexOf(fn), 1);
      },
      async prompt(text: string) {
        prompts.push(text);
        for (const l of [...listeners]) l({ type: "agent_settled" } as unknown as AgentSessionEvent);
      },
      abort() {},
      dispose() {},
      getActiveToolNames() {
        return [];
      },
    };
    return { session: s as unknown as RuntimeSession<RuntimeEvent>, prompts };
  }

  it("接线:真的回合里,脚下这条对话不在「你以前谈过的」里(runTurn 把 sessionId 交给了它)", async () => {
    createConversation(db, { id: "c_foot", createdAt: T0 });
    user("c_foot", "m1", T0 + 1, "脚下这条的第一句");
    createConversation(db, { id: "c_prev", createdAt: T0 - 100 });
    user("c_prev", "m2", T0 - 99, "上一条的第一句");
    const fake = captureSession();
    await runTurn({
      session: fake.session, db, agentId: ids.business_manager, projectId: null, message: "接着上次那个",
      injectPending: false, timeoutMs: 2000, sessionId: "c_foot",
    });
    const prompt = fake.prompts[0] ?? "";
    expect(prompt).toContain(HEADER);
    expect(prompt).toContain("`c_prev`");
    expect(prompt, "脚下这条不列").not.toContain("`c_foot`");
    expect(prompt.indexOf(HEADER)).toBeLessThan(prompt.lastIndexOf("接着上次那个"));
  });

  const HEADER = "## 平台记录:你最近和甲方谈过的(没挂项目的对话)";

  function seed(): void {
    for (let i = 1; i <= 10; i++) {
      createConversation(db, { id: `c${i}`, createdAt: T0 + i });
      user(`c${i}`, `m${i}`, T0 + 100 + i, `第 ${i} 条对话的甲方第一句话`);
    }
    // 挂了项目的不算「没挂项目的对话」
    insertSession(db, { id: "c_proj", projectId: "p1", createdAt: T0 + 200 });
    user("c_proj", "m_proj", T0 + 201, "项目对话里的一句");
    // 归档的不列
    createConversation(db, { id: "c_arch", createdAt: T0 + 300 });
    user("c_arch", "m_arch", T0 + 301, "归掉的");
    setConversationArchived(db, "c_arch", T0 + 302);
  }

  it("列最近 8 条、新的在前、带 id 与最后一句的时间;脚下这条不列", () => {
    seed();
    const c = renderProjectContext(db, ids.business_manager, null, { currentConversationId: "c10" });
    expect(c.projectId).toBeNull();
    expect(c.summary).toContain("最近谈过的对话");
    const section = c.text.slice(c.text.indexOf(HEADER));
    const listed = [...section.matchAll(/^- `(c\d+)`/gm)].map((m) => m[1]);
    expect(listed, "最多 8 条;正样本自检:夹具里有 10 条").toHaveLength(8);
    expect(listed).toEqual(["c9", "c8", "c7", "c6", "c5", "c4", "c3", "c2"]);
    expect(section).toContain("`c9`「第 9 条对话的甲方第一句话」 · 最后一句 ");
    expect(section).not.toContain("c10");
    expect(section).not.toContain("c_proj");
    expect(section).not.toContain("c_arch");
    expect(section).toContain("**这是平台从库里查出来的,不是甲方这句话里说的。**");
    expect(section).toContain("用 `conversation_read`");
    expect(section).toContain("全部对话用 `conversation_list`");
  });

  it("没起名的取甲方第一句的前 24 个字;起过名的用名字", () => {
    createConversation(db, { id: "c_named", createdAt: T0, title: "已经起名" });
    user("c_named", "m1", T0 + 1, "内容无所谓");
    createConversation(db, { id: "c_long", createdAt: T0 + 2 });
    user("c_long", "m2", T0 + 3, "一二三四五六七八九十一二三四五六七八九十一二三四五六十");
    const c = renderProjectContext(db, ids.business_manager, null);
    expect(c.text).toContain("`c_named`「已经起名」");
    expect(c.text).toContain("「一二三四五六七八九十一二三四五六七八九十一二三四…」");
    expect(c.text).not.toContain("二十五");
  });

  it("一条都没有 ⇒ 这一段整个不出现(不写废话);项目清单那一段还在", () => {
    const c = renderProjectContext(db, ids.business_manager, null);
    expect(c.text).not.toContain(HEADER);
    expect(c.text).toContain("一期");
  });

  it("挂在项目上的对话**不注入**这一段(项目里的事由项目上下文带)", () => {
    seed();
    const c = renderProjectContext(db, ids.business_manager, "p1");
    expect(c.projectId).toBe("p1");
    expect(c.text).not.toContain(HEADER);
  });

  it("项目清单那一句从此是真的:没挂项目的对话里它拿得到 project_read,提示里写明参数怎么填", () => {
    const c = renderProjectContext(db, ids.business_manager, null);
    expect(c.text).toContain("要细节用 `project_read`(参数 projectId 填 `p2`)");
  });
});

// ══════════════════════════════════════════════════════════════════

describe("提示词单元与新规则对得上(模型看到的说明不许自相矛盾)", () => {
  const UNITS = join(import.meta.dirname, "../../harness/system_prompts");
  const read = (name: string): string => readFileSync(join(UNITS, name), "utf8");

  it("三份业务经理单元里不再有「接待」那套说法(那个全局只有一条的会话已经不存在)", () => {
    for (const name of ["business_manager.core.md", "business_manager.align.md", "business_manager.protocol.md"]) {
      expect(read(name), name).not.toContain("接待");
    }
  });

  it("align:写清了「这条对话没有挂项目」时怎么办 —— 项目内工具带 projectId、id 先用 project_list 查", () => {
    const align = read("business_manager.align.md");
    expect(align).toContain("这条对话没有挂项目");
    expect(align).toContain("`projectId`");
    expect(align).toContain("`project_list`");
    expect(align).toContain("这条对话会变成\n  那个项目的项目对话");
  });

  it("core / protocol / align 都指了翻历史的那两个工具(模型得被告知才用得上)", () => {
    for (const name of ["business_manager.core.md", "business_manager.align.md", "business_manager.protocol.md"]) {
      const text = read(name);
      expect(text, name).toContain("conversation_list");
      expect(text, name).toContain("conversation_read");
      expect(text, name).toContain("projectId");
    }
  });

  it("protocol 的动词表里「不带 projectId = 这条对话挂的项目;没挂项目就必须带」", () => {
    const protocol = read("business_manager.protocol.md");
    expect(protocol).toContain("不带 = 这条对话挂的项目;这条对话没挂项目就必须带");
    expect(protocol).toContain("不带会被拒,拒绝里会提醒你带");
  });

  it("core 写了已收口的项目只剩「读」和「开下一个版本」(与 scope 门逐字同一个意思)", () => {
    const core = read("business_manager.core.md");
    expect(core).toContain("已经收口的项目,同样会被拒并说清原因");
    expect(core).toContain("已收口的项目里只剩「读」和「开下一个版本」");
  });
});
