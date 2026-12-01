/**
 * 交付物放到飞书(041,2026-11-29)· 宿主级端到端 + 设置往返 —— 回归
 *
 * ── 它证明什么(前两份测试证明不了的)──────────────────────────
 *
 * `feishu-docs.test.ts`(进程层与纯函数)与 `feishu-publish.test.ts`(工具、规则、
 * 读面)是在内存库上直接调。这一份多的是**宿主把它们接起来的那一段**:真进程内的
 * 排空循环、真会话(裹着真适配器)、真 HTTP 端点、真落库。
 *
 * ⚠️ 假会话**不会自己调工具**:模型的动作由测试在假会话收到任务正文时**直接调平台
 * 工具**扮演 —— 所以这里证明的是「接线」,不是「模型会不会照做」(后者只能真机实测)。
 *
 *   ① 一整条:整合出来的定稿 ⇒ 平台叫醒项目经理 ⇒ 他发到飞书(假 lark-cli)⇒
 *      平台读回核对 ⇒ 记了账 ⇒ 交付待办出现 ⇒ 业务经理交付 ⇒ 平台开交付线。
 *   ② 飞书不通 ⇒ 不叫醒项目经理、不烧他的额度,并落一条平台通知。
 *   ③ 设置:开关与根文件夹的往返;旧配置文件读出来是缺省(开关开着)。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { serve } from "@hono/node-server";
import type { Server } from "node:http";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentSession, AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { createPlatformHost, type PlatformHost } from "../../src/platform/host/serve.js";
import { attachHub } from "../../src/platform/transport/hub.js";
import { listProviders } from "../../src/platform/runtime/agentRuntime/pi/providers.js";
import type { CreateSessionFn } from "../../src/platform/runtime/agentRuntime/pi/session.js";
import { openPlatformDb } from "../../src/platform/storage/index.js";
import { loadProjectForAuthz } from "../../src/platform/storage/repo/projects.js";
import { getAgent } from "../../src/platform/storage/repo/agents.js";
import { insertArtifact } from "../../src/platform/storage/repo/artifacts.js";
import { insertWork } from "../../src/platform/storage/repo/works.js";
import { ensureProjectOrg } from "../../src/platform/runtime/org.js";
import { listDeliverablePublications } from "../../src/platform/storage/repo/deliverablePublications.js";
import { listProjectSummaries } from "../../src/platform/transport/views.js";
import { createGitWorkspace } from "../../src/platform/workspace/git.js";
import { dispatch } from "../../src/platform/tools/registry.js";
import { SettingsStore, readFeishuSettings } from "../../src/platform/infra/settings.js";
import { applySettingsPatch, toPublicSettings } from "../../src/platform/infra/settingsApply.js";
import type { LarkRun, LarkRunner } from "../../src/platform/feishu/larkCli.js";
import type { ToolRunContext, ToolResult } from "../../src/platform/tools/types.js";
import type Database from "better-sqlite3";

vi.mock("../../src/platform/host/notify.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/platform/host/notify.js")>();
  return { ...actual, notifyDesktop: vi.fn() };
});

let dataDir = "";
let host: PlatformHost | undefined;
let server: Server | undefined;
let db: Database.Database | undefined;

beforeEach(() => {
  if (!process.env.SS_VERBOSE_HOST_LOGS) vi.spyOn(console, "log").mockImplementation(() => undefined);
  dataDir = mkdtempSync(join(tmpdir(), "ss-feishu-host-"));
  const p = listProviders()[0];
  const model = p?.models[0];
  if (p === undefined || model === undefined) throw new Error("内建 provider catalog 是空的");
  writeFileSync(
    join(dataDir, "settings.json"),
    JSON.stringify({
      providers: [{ id: "prov_test", label: "test", provider: p.id, modelId: model.id, apiKey: "test-key-not-used", thinkingLevel: "off" }],
      activeProviderId: "prov_test", cwd: dataDir, personaName: "测试",
    }),
    { mode: 0o600 },
  );
});

afterEach(async () => {
  db?.close();
  db = undefined;
  host?.close();
  host = undefined;
  await new Promise<void>((r) => (server !== undefined ? server.close(() => r()) : r()));
  server = undefined;
  rmSync(dataDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

// ── 假的 lark-cli(进程层那一面) ────────────────────────────────

/**
 * 假的 lark-cli:按命令回固定结果,并把导入的内容原样吐回来(`docs +fetch`)。
 * ⚠️ 「原样吐回来」是**真机形态**(飞书读回来的是带标签的 Markdown)—— 这里直接回
 * 原文,让「读回核对」这一步通过;截断那种形态由 `feishu-docs.test.ts` 覆盖。
 */
function fakeLarkCli(opts: { down?: boolean } = {}): { runner: LarkRunner; calls: string[][] } {
  const calls: string[][] = [];
  let lastImported = "";
  const runner = (async (run: LarkRun) => {
    calls.push([...run.args]);
    if (opts.down === true) {
      return { ok: false, kind: "network" as const, reason: "连不上飞书(测试)", exitCode: 4, envelope: null };
    }
    const args = run.args;
    if (args[0] === "whoami") {
      return { ok: true, data: { identity: "user", available: true, onBehalfOf: { userName: "Fuyao", openId: "ou_test" } } };
    }
    if (args[0] === "im" && args[1] === "+messages-send") {
      // 043:交付通知(甲方在手机上收到的那一条)。
      return { ok: true, data: { chat_id: "oc_test", message_id: "om_test" } };
    }
    if (args[0] === "drive" && args[1] === "+create-folder") {
      return { ok: true, data: { folder_token: "fld_fake", url: null } };
    }
    if (args[0] === "drive" && args[1] === "+import") {
      // ⚠️ **像真 CLI 那样把导入的文件读回来** —— 端口随后会 `docs +fetch` 核对内容;
      // 假一个「导入成功」回去,那份文档会被判成「不完整」(那正是真机截断时的形态,
      // 但这里要的是通过的那条路)。
      const fileIdx = args.indexOf("--file");
      const file = fileIdx >= 0 ? args[fileIdx + 1] : undefined;
      if (file !== undefined) {
        try {
          lastImported = readFileSync(file, "utf8");
        } catch {
          lastImported = "";
        }
      }
      return { ok: true, data: { token: "docc_fake", url: "https://example.feishu.cn/docx/docc_fake", job_status: 0, extra: [] } };
    }
    if (args[0] === "docs" && args[1] === "+fetch") {
      return { ok: true, data: { document: { document_id: "docc_fake", revision_id: 1, content: lastImported } } };
    }
    return { ok: false, kind: "api" as const, reason: `测试里没写的命令:${args.join(" ")}`, exitCode: 1, envelope: null };
  }) as LarkRunner;
  return { runner, calls };
}

// ── 假会话(模型由测试扮演) ────────────────────────────────────

type Call = (tool: string, args: Record<string, unknown>, role: string) => Promise<ToolResult>;

function makeSession(h: { prompts: string[]; call: Call }, act: (ctx: { role: string; text: string }) => Promise<string>): AgentSession {
  const listeners = new Set<(ev: AgentSessionEvent) => void>();
  const emit = (ev: AgentSessionEvent): void => { for (const l of [...listeners]) l(ev); };
  return {
    subscribe(fn: (ev: AgentSessionEvent) => void) {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    async prompt(text: string) {
      h.prompts.push(text);
      const m = /你是:[^\n]*?\(`([a-z_]+)`\)/.exec(text);
      const reply = await act({ role: m?.[1] ?? "unknown", text });
      emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: reply } } as AgentSessionEvent);
      emit({ type: "agent_settled" } as AgentSessionEvent);
      return { messages: [] };
    },
    async abort() { emit({ type: "agent_settled" } as AgentSessionEvent); },
    dispose() {},
  } as unknown as AgentSession;
}

interface Harness {
  readonly db: Database.Database;
  readonly prompts: string[];
  readonly baseUrl: string;
  readonly drain: () => Promise<void>;
}

async function startHost(
  act: (ctx: { role: string; text: string }) => Promise<string>,
  lark: { runner: LarkRunner },
): Promise<Harness> {
  const prompts: string[] = [];
  let seq = 0;
  let dbRef: Database.Database | undefined;
  const call: Call = async (tool, args, role) => {
    if (dbRef === undefined) throw new Error("库连接还没建好");
    const projectId = (dbRef.prepare(`SELECT id FROM projects LIMIT 1`).get() as { id: string } | undefined)?.id;
    if (projectId === undefined) throw new Error("库里还没有项目");
    const agent = dbRef.prepare(`SELECT id FROM agents WHERE role = ?`).get(role) as { id: string } | undefined;
    if (agent === undefined) throw new Error(`库里没有角色 ${role}`);
    const ctx: ToolRunContext = {
      db: dbRef, agent: getAgent(dbRef, agent.id)!, project: loadProjectForAuthz(dbRef, projectId)!,
      now: Date.now, newId: (p) => `${p}_t${++seq}`,
      workspace: createGitWorkspace(), workspaceRoot: dataDir,
      feishuDocs: host!.booted.deps.feishuDocs,
    };
    return await dispatch(tool, args, ctx);
  };
  const createSession: CreateSessionFn = async () => ({ session: makeSession({ prompts, call }, act) });
  host = createPlatformHost({
    dataDir, host: "127.0.0.1", port: 0, version: "test", createSession,
    dispatchIntervalMs: 0, // 定时器关掉:测试手动排空
    feishuRunner: lark.runner,
  });
  const started = serve({ fetch: host.app.fetch, port: 0, hostname: "127.0.0.1" });
  server = started as unknown as Server;
  await new Promise<void>((r) => started.once("listening", () => r()));
  const addr = server.address();
  if (addr === null || typeof addr === "string") throw new Error("拿不到监听端口");
  attachHub(server, host.hub);
  db = openPlatformDb(join(dataDir, "sansheng.db"));
  dbRef = db;
  return {
    db,
    prompts,
    baseUrl: `http://127.0.0.1:${addr.port}`,
    drain: async () => {
      await (host as unknown as { dispatchTimer: { runNow: (why: string) => Promise<unknown> } }).dispatchTimer.runNow("test");
    },
  };
}

/** 建一个项目 + 一条已定稿的文档交付物(正文真写一份文件)。 */
function seedDeliverable(h: Harness): string {
  const now = Date.now();
  h.db.prepare(
    `INSERT INTO projects (id, name, client, goal, status, created_at, acceptance_criteria)
     VALUES ('p1', 'GMSR 攻略', '甲方', '一份能照做的攻略', 'active', ?, '[]')`,
  ).run(now);
  ensureProjectOrg(h.db, "p1", now);
  insertWork(h.db, {
    id: "wk_root", projectId: "p1", parentWorkId: null, title: "根工作项", goal: "g",
    status: "done", confirmedAt: now, assigneeAgentId: "wk", createdAt: now, updatedAt: now,
  });
  const body = "<html><body><h1>成稿</h1><p>结尾标记XYZ</p></body></html>";
  const abs = join(dataDir, "projects", "p1", "artifacts", "art_d1.html");
  mkdirSync(join(abs, ".."), { recursive: true });
  h.db.prepare(
    `INSERT INTO artifacts (id, project_id, conversation_id, kind, status, author_agent_id, title,
       body_path, body_sha256, body_bytes, metadata_json, created_at, updated_at, work_id, deliverable_type)
     VALUES ('art_d1', 'p1', NULL, 'deliverable', 'accepted', 'wk', '成稿',
       'artifacts/art_d1.html', 'sha', ?, NULL, ?, ?, 'wk_root', 'html_report')`,
  ).run(body.length, now, now);
  writeFileSync(abs, body);
  return "art_d1";
}

// ── ① 端到端 ────────────────────────────────────────────────────

describe("① 宿主级:定稿 ⇒ 叫醒项目经理 ⇒ 发到飞书 ⇒ 交付 ⇒ 开交付线", () => {
  it("走完一整条:发布记录落库、交付待办出现、交付线被平台开出来", async () => {
    const lark = fakeLarkCli();
    const seen: string[] = [];
    const h = await startHost(async ({ role, text }) => {
      seen.push(role);
      if (role === "project_manager" && text.includes("放到飞书")) {
        // 模型的动作由测试扮演:调工具(这一段是异步的)。
        const tool = await (await import("../../src/platform/tools/registry.js")).dispatch(
          "deliverable_publish", { artifactId: "art_d1" },
          {
            db: h.db!, agent: getAgent(h.db!, "pm")!, project: loadProjectForAuthz(h.db!, "p1")!,
            now: Date.now, newId: (p) => `${p}_t1`,
            workspace: createGitWorkspace(), workspaceRoot: dataDir,
            feishuDocs: host!.booted.deps.feishuDocs,
          } as ToolRunContext,
        );
        return tool.ok ? "已放到飞书。" : `没发出去:${(tool as { message: string }).message}`;
      }
      if (role === "business_manager" && text.includes("交付")) return "这份交付物给你了。";
      return "好的。";
    }, lark);
    seedDeliverable(h);

    await h.drain();

    // ① 项目经理被叫醒去发
    expect(seen).toContain("project_manager");
    const pubs = listDeliverablePublications(h.db, "p1");
    expect(pubs.length).toBeGreaterThanOrEqual(1);
    expect(pubs.some((p) => p.status === "ok")).toBe(true);
    expect(pubs.some((p) => p.docToken === "docc_fake")).toBe(true);
    // ② 真的调了 lark-cli(导入 + 建文件夹)
    expect(lark.calls.some((c) => c.includes("+import"))).toBe(true);
    // ③ 交付待办出现了(⇒ 业务经理被叫醒去交付)
    expect(seen).toContain("business_manager");
    // ④ 平台把交付线开出来了
    const sessions = h.db.prepare(
      `SELECT id FROM project_sessions WHERE deliverable_artifact_id = 'art_d1'`,
    ).all() as Array<{ id: string }>;
    expect(sessions.length).toBe(1);
    // ⑤ 043:交付那一刻,甲方在手机上收到的那条通知(带飞书文档地址)
    // ⚠️ 三生的界面在 127.0.0.1,甲方在手机上打不开 ⇒ 这条消息是他唯一的即时入口。
    const sent = lark.calls.find((c) => c[0] === "im" && c[1] === "+messages-send");
    expect(sent, "交付时要给甲方发一条飞书消息").toBeDefined();
    expect(sent).toContain("ou_test");
    expect(sent!.some((a) => a.includes("docx/docc_fake"))).toBe(true);
  });

  it("❌ 飞书不通 ⇒ 不叫醒项目经理(不烧他的额度),并落一条平台通知", async () => {
    const lark = fakeLarkCli({ down: true });
    const seen: string[] = [];
    const h = await startHost(async ({ role }) => {
      seen.push(role);
      return "好的。";
    }, lark);
    seedDeliverable(h);

    await h.drain();

    // 项目经理**没有**被叫起来发(飞书不通 ⇒ 这条待办不产出)
    expect(seen).not.toContain("project_manager");
    expect(listDeliverablePublications(h.db, "p1")).toHaveLength(0);
    // 但甲方看得见「停住了」—— 平台通知落在项目的内部会话里
    const notices = h.db.prepare(
      `SELECT content FROM session_messages WHERE kind = 'system' ORDER BY created_at DESC LIMIT 5`,
    ).all() as Array<{ content: string }>;
    expect(notices.some((n) => n.content.startsWith("⚠️ 飞书"))).toBe(true);
  });

  it("读面:GET /api/projects/:id/deliverables 给全量交付物与飞书地址", async () => {
    const lark = fakeLarkCli();
    const h = await startHost(async () => "好的。", lark);
    seedDeliverable(h);
    h.db.prepare(
      `INSERT INTO deliverable_publications
         (project_id, artifact_id, host, doc_token, url, status, source, source_path,
          source_sha256, published_by, published_at)
       VALUES ('p1', 'art_d1', 'feishu', 'docc_fake', 'https://example.feishu.cn/docx/docc_fake',
               'ok', 'body', NULL, 'sha', 'pm', ?)`,
    ).run(Date.now());

    const res = await fetch(`${h.baseUrl}/api/projects/p1/deliverables`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      deliverables: { items: Array<{ docs: Array<{ url: string }> }>; counts: { total: number } };
    };
    expect(body.deliverables.items).toHaveLength(1);
    expect(body.deliverables.items[0]!.docs[0]!.url).toBe("https://example.feishu.cn/docx/docc_fake");
    expect(body.deliverables.counts.total).toBe(1);

    // 设置页那一节:状态读得到,且说清是谁
    const st = await fetch(`${h.baseUrl}/api/feishu/status`);
    expect(st.status).toBe(200);
    const s = (await st.json()) as { feishu: { runtime: string; health: { userName: string | null } } };
    expect(s.feishu.runtime).toBe("available");
  });
});

// ── ② 设置往返 ──────────────────────────────────────────────────

describe("② 设置:开关与根文件夹的往返", () => {
  it("旧配置文件(没有 feishu 那一节)读出来是缺省:**开关是开的**", () => {
    const s = readFeishuSettings(undefined);
    expect(s.requirePublish).toBe(true);
    expect(s.rootFolderToken).toBe("");
  });

  it("存进去再读出来,逐项相同(含文件夹链接 → token)", () => {
    const dir = mkdtempSync(join(tmpdir(), "ss-feishu-settings-"));
    try {
      const store = new SettingsStore(join(dir, "settings.json"), null);
      store.save({
        providers: [], activeProviderId: "", cwd: dir, personaName: "三生",
        feishu: { requirePublish: false, rootFolderToken: "fld_x", rootFolderUrl: "https://x.feishu.cn/drive/folder/fld_x" },
      });
      const loaded = store.load();
      expect(loaded.feishu.requirePublish).toBe(false);
      expect(loaded.feishu.rootFolderToken).toBe("fld_x");

      // 局部更新:只改开关,文件夹地址**留着**(与 providers 同一条纪律)
      const r = applySettingsPatch(store, { feishu: { requirePublish: true } });
      expect(r.ok).toBe(true);
      const after = store.load();
      expect(after.feishu.requirePublish).toBe(true);
      expect(after.feishu.rootFolderToken).toBe("fld_x");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("⚠️ 开关写着「关」就真是关(不被读成开着)", () => {
    // 读面那一节的缺省是「开」,但**用户关掉之后必须仍然是关** ——
    // 被读成开着的话,平台会继续拦着交付,而甲方以为自己已经放开了。
    expect(readFeishuSettings({ requirePublish: false }).requirePublish).toBe(false);
    expect(readFeishuSettings({ requirePublish: true }).requirePublish).toBe(true);
    // 键写成了别的类型 ⇒ 退回缺省(开着),不猜一个
    expect(readFeishuSettings({ requirePublish: "nope" }).requirePublish).toBe(true);
  });

  it("贴一整条文件夹链接 ⇒ 存进去的是 token(服务端只认 token)", () => {
    const dir = mkdtempSync(join(tmpdir(), "ss-feishu-settings2-"));
    try {
      const store = new SettingsStore(join(dir, "settings.json"), null);
      store.save({ providers: [], activeProviderId: "", cwd: dir, personaName: "三生", feishu: readFeishuSettings(undefined) });
      applySettingsPatch(store, { feishu: { rootFolderToken: "https://x.feishu.cn/drive/folder/fld_abc" } });
      expect(store.load().feishu.rootFolderToken).toBe("fld_abc");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("下发给前端的形状里带着飞书那一节(前端要显示它)", () => {
    const pub = toPublicSettings({
      providers: [], activeProviderId: "", cwd: "/tmp", personaName: "三生",
      feishu: { requirePublish: true, rootFolderToken: "fld_x", rootFolderUrl: "" },
    });
    expect(pub.feishu.requirePublish).toBe(true);
    expect(pub.feishu.rootFolderToken).toBe("fld_x");
  });
});
