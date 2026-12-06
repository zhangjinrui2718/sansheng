/**
 * 按角色配模型(2026-12-04)· **宿主**侧的判据
 *
 * ── 这一份钉什么(settings 侧那份钉不到的)──────────────────────
 *
 * `role-models.test.ts` 钉的是「配置怎么读怎么写」。这一份钉的是宿主拿到配置之后
 * **真的按角色分模型**的那三件事 —— 它们全都在「看起来完全正常」的范围里出错:
 *
 *   ① **两个角色真的拿到不同模型**(模型 / key / 思考档三者同源);
 *   ② **改一个角色的映射只丢那个角色的常驻会话** —— 此前写设置是
 *      `disposeAllSessions`,改一下工作目录会把五个角色正在跑的回合全打断;
 *   ③ **模型解析不出来时,那句报错要点名是哪个角色**(否则「工程师怎么都跑不起来」
 *      在日志里长得像「没配 provider」)。
 *
 * ⚠️ 夹具挑 provider 仍然只挑**有 env 映射**的(降级候选的第 ④ 条判据)——
 * 与 `provider-failure.test.ts` 同一条纪律。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createServer, type Server } from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import type { AgentSession, AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { createPlatformHost, type PlatformHost } from "../../src/platform/host/serve.js";
import { attachHub } from "../../src/platform/transport/hub.js";
import { listProviders, providerEnvKey } from "../../src/platform/runtime/agentRuntime/pi/providers.js";
import { ensureOrg, ensureProjectOrg } from "../../src/platform/runtime/org.js";
import { insertProject } from "../../src/platform/storage/repo/projects.js";
import { insertWork } from "../../src/platform/storage/repo/works.js";
import {
  clear as clearProviderBrake,
  isBraked as providerBrakeIsBraked,
  noteProviderFailure,
} from "../../src/platform/runtime/providerBrake.js";
import { listAttempts } from "../../src/platform/storage/repo/dispatch.js";
import type { CreateSessionFn } from "../../src/platform/runtime/agentRuntime/pi/session.js";
import { projectConversationId } from "./_conversations.js";

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 8000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return true;
    await sleep(10);
  }
  return cond();
}

/** agent 回合的任务正文里带着角色(`你是:研究员(`research_worker`)`)。 */
const ROLE_RE = /你是:.*?\(`([a-z_]+)`\)/;
/** 工作回合的任务正文以 `# 工作项 <id>` 开头 —— 执行角色从工作项的派工认。 */
const WORK_ID_RE = /^# 工作项 (\S+)/m;
const WORK_ASSIGNEE: Record<string, string> = { w_wk: "research_worker", w_cw: "coding_worker" };

interface Turn {
  readonly role: string | null;
  /** 这一轮用的模型(`provider/model`)—— 建会话那一刻定下的。 */
  readonly model: string;
  /**
   * 这一轮用的思考档。
   *
   * ⚠️ `apiKey` **在这里观察不到**:它由 `createPlatformSession` 那一层消费
   * (`PlatformSessionOptions.apiKey` → `armRuntimeApiKey`),`CreateSessionFn` 只拿到
   * model / thinkingLevel / modelRuntime。所以「三者同源」在这里能钉的是
   * **模型 + 思考档**(两条条目的思考档故意设成不同),凭据那一路由
   * `provider-key-channel.test.ts` 的哨兵管(不许回退 env 通道)。
   */
  readonly thinkingLevel: string | undefined;
}

/** 假会话:一轮正常收尾的回复(不跑工具、不报错)。 */
function makeCreateSession(turns: Turn[], disposed: string[]): CreateSessionFn {
  return async (opts) => {
    const modelLabel = opts.model !== undefined ? `${opts.model.provider}/${opts.model.id}` : "(无)";
    const thinkingLevel = opts.thinkingLevel;
    const listeners = new Set<(ev: AgentSessionEvent) => void>();
    let lastRole: string | null = null;
    const emit = (ev: AgentSessionEvent): void => {
      for (const l of [...listeners]) l(ev);
    };
    const session = {
      subscribe(fn: (ev: AgentSessionEvent) => void) {
        listeners.add(fn);
        return () => { listeners.delete(fn); };
      },
      async prompt(payload?: unknown) {
        const text = typeof payload === "string" ? payload : "";
        const workId = text.match(WORK_ID_RE)?.[1];
        lastRole = (workId !== undefined ? WORK_ASSIGNEE[workId] : undefined)
          ?? text.match(ROLE_RE)?.[1]
          ?? null;
        turns.push({ role: lastRole, model: modelLabel, thinkingLevel });
        emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "好。" } } as unknown as AgentSessionEvent);
        emit({
          type: "message_end",
          message: {
            role: "assistant", model: "fake-model", stopReason: "stop",
            usage: { input: 3, output: 2, cacheRead: 0 },
          },
        } as unknown as AgentSessionEvent);
        emit({ type: "agent_settled" } as AgentSessionEvent);
        return { messages: [] };
      },
      async abort() {},
      dispose() {
        disposed.push(lastRole ?? "(没跑过的会话)");
      },
    } as unknown as AgentSession;
    return { session };
  };
}

/** 两家**有 env 映射**的 provider(降级候选判据要求)。 */
function pickTwo(): [{ id: string; modelId: string }, { id: string; modelId: string }] {
  const ps = listProviders().filter((p) => p.models.length > 0 && providerEnvKey(p.id) !== undefined);
  const a = ps[0];
  const b = ps.find((p) => p.id !== a?.id);
  if (a === undefined || a.models[0] === undefined || b === undefined || b.models[0] === undefined) {
    throw new Error("内建 provider catalog 造不出两家可用 provider");
  }
  return [{ id: a.id, modelId: a.models[0].id }, { id: b.id, modelId: b.models[0].id }];
}

let dataDir: string;
let root: string;
let host: PlatformHost | undefined;
let server: Server | undefined;
let wss: WebSocketServer | undefined;
let ws: WebSocket | undefined;
let turns: Turn[];
let disposed: string[];
let events: Array<Record<string, unknown>>;
let A: { id: string; modelId: string };
let B: { id: string; modelId: string };

const labelA = (): string => `${A.id}/${A.modelId}`;
const labelB = (): string => `${B.id}/${B.modelId}`;

function writeSettings(roleModels: Record<string, string>, extra?: { ghost?: boolean }): void {
  const providers: Array<Record<string, unknown>> = [
    { id: "prov_a", label: "A", provider: A.id, modelId: A.modelId, apiKey: "key-a", thinkingLevel: "off" },
    { id: "prov_b", label: "B", provider: B.id, modelId: B.modelId, apiKey: "key-b", thinkingLevel: "high" },
  ];
  if (extra?.ghost === true) {
    // 模型 id 不在目录里 ⇒ `resolveModel` 返回 null ⇒ 那个角色建不出会话
    providers.push({
      id: "prov_ghost", label: "坏条目", provider: A.id, modelId: "ghost-model",
      apiKey: "key-ghost", thinkingLevel: "off",
    });
  }
  writeFileSync(
    join(dataDir, "settings.json"),
    JSON.stringify({ providers, activeProviderId: "prov_a", roleModels, cwd: root, personaName: "测试" }),
    { mode: 0o600 },
  );
}

async function startHost(roleModels: Record<string, string>, extra?: { ghost?: boolean; withWs?: boolean }): Promise<void> {
  writeSettings(roleModels, extra);
  host = createPlatformHost({
    dataDir,
    host: "127.0.0.1",
    port: 0,
    version: "test",
    cwd: root,
    // 定时器挪到一小时之后:这里要的是**显式触发**,不是兜底 tick。
    dispatchIntervalMs: 3_600_000,
    maxCascadeRounds: 4,
    createSession: makeCreateSession(turns, disposed),
  });
  if (extra?.withWs !== true) return;
  server = createServer();
  wss = attachHub(server, host.hub);
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
  const addr = server.address();
  if (addr === null || typeof addr === "string") throw new Error("拿不到监听端口");
  ws = new WebSocket(`ws://127.0.0.1:${addr.port}/ws`);
  ws.on("message", (raw: unknown) => {
    try {
      events.push(JSON.parse(String(raw)) as Record<string, unknown>);
    } catch {
      /* 非 JSON 不入账 */
    }
  });
  await new Promise<void>((res, rej) => {
    ws!.once("open", () => res());
    ws!.once("error", rej);
  });
}

/** 建项目 + 两条分别派给研究员 / 工程师的工作项。 */
function seedProject(): void {
  const db = host!.booted.deps.db;
  ensureOrg(db, 1);
  insertProject(db, { id: "p1", name: "p1", client: "甲方", goal: "g", status: "active", createdAt: 1 });
  ensureProjectOrg(db, "p1", 1);
  for (const [id, assignee] of [["w_wk", "wk"], ["w_cw", "cw"]] as const) {
    insertWork(db, {
      confirmedAt: 1, id, projectId: "p1", parentWorkId: null, title: id, goal: "g",
      status: "open", assigneeAgentId: assignee, createdAt: 1, updatedAt: 1,
    });
  }
}

/**
 * 建项目 + 两条工作项,然后**反复触发排空**直到研究员与工程师都真的跑过,
 * 再等回合收尾落定(`inflight` 清干净 —— 否则「延迟丢弃」会在断言之后才发生)。
 */
async function settle(): Promise<void> {
  seedProject();
  for (let i = 0; i < 8; i++) {
    await host!.dispatchTimer.runNow();
    await until(() => host!.hub.runningTurns().length === 0, 3000);
    if (ran("coding_worker") !== undefined && ran("research_worker") !== undefined) break;
  }
  await until(() => host!.hub.runningTurns().length === 0, 3000);
  await sleep(120);
}

async function putSettings(body: unknown): Promise<number> {
  const res = await host!.app.request("/api/settings", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return res.status;
}

const ran = (role: string): Turn | undefined => turns.find((t) => t.role === role);

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  clearProviderBrake();
  dataDir = mkdtempSync(join(tmpdir(), "ss-rolemodel-"));
  root = join(dataDir, "ws");
  mkdirSync(root, { recursive: true });
  turns = [];
  disposed = [];
  events = [];
  [A, B] = pickTwo();
});

afterEach(async () => {
  await sleep(10);
  ws?.close();
  ws = undefined;
  host?.close();
  host = undefined;
  wss?.close();
  wss = undefined;
  await new Promise<void>((r) => (server !== undefined ? server.close(() => r()) : r()));
  server = undefined;
  rmSync(dataDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("① 两个角色真的拿到不同模型(模型 + 思考档同源)", () => {
  it("工程师用 roleModels 指的那条,研究员跟随默认;思考档跟着条目走", async () => {
    await startHost({ coding_worker: "prov_b" });
    await settle();

    const cw = ran("coding_worker");
    const wk = ran("research_worker");
    expect(cw?.model, "工程师应当用 roleModels 指的那条").toBe(labelB());
    expect(wk?.model, "没配的角色跟随默认").toBe(labelA());
    // ⚠️ 同源:模型是 B 那条的,思考档就必须是 B 那条的 ——
    // 分开取的话会出现「模型是 A、思考档是 B」这种看起来完全正常的错配。
    expect(cw?.thinkingLevel).toBe("high");
    expect(wk?.thinkingLevel).toBe("off");
  }, 20_000);

  it("负样本:没有第二个角色用 B(映射只影响被指的那个角色)", async () => {
    await startHost({ coding_worker: "prov_b" });
    await settle();
    const onB = turns.filter((t) => t.model === labelB()).map((t) => t.role);
    expect(onB.length, "工程师那一轮应当真的用了 B").toBeGreaterThan(0);
    expect(onB.every((r) => r === "coding_worker"), `B 被用在了别的角色上:${onB.join(",")}`).toBe(true);
  }, 20_000);
});

describe("② 改一个角色的映射 ⇒ 只丢那个角色的常驻会话", () => {
  async function runUntilIdle(): Promise<void> {
    await settle();
  }

  it("正样本:工程师换条目 ⇒ 只丢工程师的", async () => {
    await startHost({ coding_worker: "prov_b" });
    await runUntilIdle();
    disposed.length = 0;
    expect(await putSettings({ roleModels: { coding_worker: "prov_a" } })).toBe(200);
    // 正在跑的会话是**延迟**丢弃的(回合收尾才真丢)⇒ 等它落定
    await until(() => disposed.includes("coding_worker"), 2000);
    expect(disposed).toContain("coding_worker");
    expect(disposed).not.toContain("research_worker");
  }, 20_000);

  it("负样本:映射没变(原样回传)⇒ 一个都不丢", async () => {
    await startHost({ coding_worker: "prov_b" });
    await runUntilIdle();
    disposed.length = 0;
    expect(await putSettings({ roleModels: { coding_worker: "prov_b" } })).toBe(200);
    await sleep(150);
    expect(disposed).toEqual([]);
  }, 20_000);

  it("负样本:只改一个角色的映射,别的角色(默认那条)不动 ⇒ 只丢那一个", async () => {
    await startHost({});
    await runUntilIdle();
    disposed.length = 0;
    expect(await putSettings({ roleModels: { research_worker: "prov_b" } })).toBe(200);
    await until(() => disposed.includes("research_worker"), 2000);
    expect(disposed).toContain("research_worker");
    expect(disposed).not.toContain("coding_worker");
  }, 20_000);

  it("工作目录变了 ⇒ 全丢(会话的 cwd 是建那一刻定下的)", async () => {
    await startHost({ coding_worker: "prov_b" });
    await runUntilIdle();
    disposed.length = 0;
    const other = join(dataDir, "ws2");
    mkdirSync(other, { recursive: true });
    expect(await putSettings({ cwd: other })).toBe(200);
    expect(disposed).toContain("coding_worker");
    expect(disposed).toContain("research_worker");
  }, 20_000);
});

describe("③ 模型解析不出来 ⇒ 报错点名是哪个角色", () => {
  it("业务经理被指到一条模型不认识的条目 ⇒ `no_model`,消息里写着「业务经理」", async () => {
    await startHost({ business_manager: "prov_ghost" }, { ghost: true, withWs: true });
    const db = host!.booted.deps.db;
    ensureOrg(db, 1);
    insertProject(db, { id: "p1", name: "p1", client: "甲方", goal: "g", status: "active", createdAt: 1 });
    ensureProjectOrg(db, "p1", 1);
    ws!.send(JSON.stringify({ type: "send", conversationId: projectConversationId(host!.booted.deps.db, "p1"), content: "在吗" }));
    await until(() => events.some((e) => (e.error as { code?: string } | undefined)?.code === "no_model"));
    const ev = events.find((e) => (e.error as { code?: string } | undefined)?.code === "no_model");
    const msg = String((ev?.error as { message?: string } | undefined)?.message ?? "");
    expect(msg, "不点名角色的话,「工程师怎么都跑不起来」在日志里长得像「没配 provider」").toContain("业务经理");
    // 负样本:业务经理那一轮**没有真的建出会话**(别的角色照常,它们用默认条目)
    expect(turns.some((t) => t.role === "business_manager")).toBe(false);
  }, 20_000);
});

describe("④ 刹车按条目分桶:强模型那条退避时,便宜通道照常跑", () => {
  it("A 在退避期 ⇒ 用 A 的角色不派发(且不烧尝试预算),用 B 的角色照常派发", async () => {
    await startHost({ coding_worker: "prov_b" });
    // 直接给 A 记一次额度故障 —— 等价于「强模型额度耗尽」那一路已经发生。
    noteProviderFailure("prov_a", "quota", Date.now());
    seedProject();
    for (let i = 0; i < 4; i++) {
      await host!.dispatchTimer.runNow();
      await until(() => host!.hub.runningTurns().length === 0, 3000);
    }
    expect(ran("coding_worker"), "工程师那条便宜通道不该被连坐").toBeDefined();
    expect(ran("research_worker"), "用 A 的角色在退避期 ⇒ 不派发").toBeUndefined();
    // 不烧尝试预算:被刹住的那条待办在账本里**一行都没有**
    const ledger = listAttempts(host!.booted.deps.db, "p1");
    expect([...ledger.keys()].some((k) => k.includes("w_wk")), "被刹住的待办不许 bumpAttempt").toBe(false);
    expect([...ledger.keys()].some((k) => k.includes("w_cw")), "跑起来的那条照常记账").toBe(true);
  }, 30_000);
});

describe("⑤ 成功只清那一条:别的条目的退避不受影响", () => {
  it("业务经理在 B 上成功一轮 ⇒ B 的刹车解除,A 的退避原样还在", async () => {
    await startHost({ business_manager: "prov_b" }, { withWs: true });
    const db = host!.booted.deps.db;
    ensureOrg(db, 1);
    insertProject(db, { id: "p1", name: "p1", client: "甲方", goal: "g", status: "active", createdAt: 1 });
    ensureProjectOrg(db, "p1", 1);
    // 两条条目都在退避期(等价于「强模型额度耗尽」+「便宜通道刚被限流」)
    noteProviderFailure("prov_a", "quota", Date.now());
    noteProviderFailure("prov_b", "rate_limit", Date.now());
    expect(providerBrakeIsBraked("prov_a", Date.now())).toBe(true);
    expect(providerBrakeIsBraked("prov_b", Date.now())).toBe(true);

    ws!.send(JSON.stringify({ type: "send", conversationId: projectConversationId(host!.booted.deps.db, "p1"), content: "在吗" }));
    await until(() => turns.some((t) => t.role === "business_manager"));

    expect(providerBrakeIsBraked("prov_b", Date.now()), "它用的那条通了 ⇒ 解除").toBe(false);
    expect(
      providerBrakeIsBraked("prov_a", Date.now()),
      "B 通了不代表 A 的额度也回来了 —— 清全部会把强模型那条的退避一起抹掉",
    ).toBe(true);
  }, 20_000);
});
