/**
 * 顶栏读的两个读面 = **此刻生效**的那一份(2026-12-07,企业级打磨 P2)
 *
 * ── 现场 ────────────────────────────────────────────────────────
 *
 * 运行期建会话时,「这个角色用哪个条目」每次都读**当前**设置(`host/serve.ts` 的 `entryForRole`
 * → `settingsStore.load()`),所以设置页换完条目、保存,下一轮用的就是新的。
 * 而 `GET /api/health` 与 `GET /api/config` 报的是 `booted.provider` / `booted.settings.personaName`
 * —— **启动时的快照**。于是顶栏上的模型与名字一直是旧的,直到重启服务:
 * 界面说的和下一轮真用的不是一回事,而没有任何检查会红。
 *
 * ── 这一份钉什么 ────────────────────────────────────────────────
 *
 *   ① 改显示名 ⇒ 配置面立刻跟着变;
 *   ② 换默认条目 ⇒ 健康面报新条目,**并且下一轮真用的就是它** —— 两个断言缺一不可:
 *      只钉前者,「健康面读了设置、但建会话读的是另一份」照样绿;只钉后者,顶栏还是旧的。
 *   ③ 条目删光 ⇒ 健康面如实报「没有」,不是启动时那一条;
 *   ④ 就绪帧(`ready`)只说「连上了」—— 此前它带着写死的 `modelId: null / provider: null / cwd: ""`,
 *      hub 这一层根本拿不到这些值,读它的人却以为「服务端自报了模型」。
 *
 * ⚠️ 夹具挑 provider 只挑**有 env 映射**的(与别的宿主测试同一条纪律)。会话是假的:不跑模型、零 token。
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
import type { CreateSessionFn } from "../../src/platform/runtime/agentRuntime/pi/session.js";
import type { SettingsPublic } from "@shared/types/settings";
import type { AppConfigResponse, HealthResponse } from "@shared/types/platform.js";

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function until(what: string, cond: () => boolean, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return;
    await sleep(10);
  }
  throw new Error(`等待超时:${what}`);
}

/** 假会话:一轮正常收尾的回复(不跑工具、不报错);建会话那一刻拿到的模型记在 `models` 里。 */
function makeCreateSession(models: string[]): CreateSessionFn {
  return async (opts) => {
    const modelLabel = opts.model !== undefined ? `${opts.model.provider}/${opts.model.id}` : "(无)";
    const listeners = new Set<(ev: AgentSessionEvent) => void>();
    const emit = (ev: AgentSessionEvent): void => {
      for (const l of [...listeners]) l(ev);
    };
    const session = {
      subscribe(fn: (ev: AgentSessionEvent) => void) {
        listeners.add(fn);
        return () => { listeners.delete(fn); };
      },
      async prompt() {
        models.push(modelLabel);
        emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "好。" } } as unknown as AgentSessionEvent);
        emit({
          type: "message_end",
          message: { role: "assistant", model: "fake-model", stopReason: "stop", usage: { input: 3, output: 2, cacheRead: 0 } },
        } as unknown as AgentSessionEvent);
        emit({ type: "agent_settled" } as AgentSessionEvent);
        return { messages: [] };
      },
      async abort() {},
      dispose() {},
    } as unknown as AgentSession;
    return { session };
  };
}

/** 两家**有 env 映射**的 provider。 */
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
let frames: Array<Record<string, unknown>>;
let models: string[];
let A: { id: string; modelId: string };
let B: { id: string; modelId: string };

const labelA = (): string => `${A.id}/${A.modelId}`;
const labelB = (): string => `${B.id}/${B.modelId}`;

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  [A, B] = pickTwo();
  dataDir = mkdtempSync(join(tmpdir(), "ss-settings-live-"));
  root = join(dataDir, "ws");
  mkdirSync(root, { recursive: true });
  frames = [];
  models = [];
  writeFileSync(
    join(dataDir, "settings.json"),
    JSON.stringify({
      providers: [
        { id: "prov_a", label: "A", provider: A.id, modelId: A.modelId, apiKey: "key-a", thinkingLevel: "off" },
        { id: "prov_b", label: "B", provider: B.id, modelId: B.modelId, apiKey: "key-b", thinkingLevel: "off" },
      ],
      activeProviderId: "prov_a",
      cwd: root,
      personaName: "旧名字",
    }),
    { mode: 0o600 },
  );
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

async function startHost(): Promise<void> {
  host = createPlatformHost({
    dataDir,
    host: "127.0.0.1",
    port: 0,
    version: "test",
    cwd: root,
    // 定时器挪到一小时之后:这里只要甲方亲自发话触发的那一轮。
    dispatchIntervalMs: 3_600_000,
    createSession: makeCreateSession(models),
  });
  server = createServer();
  wss = attachHub(server, host.hub);
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
  const addr = server.address();
  if (addr === null || typeof addr === "string") throw new Error("拿不到监听端口");
  ws = new WebSocket(`ws://127.0.0.1:${addr.port}/ws`);
  ws.on("message", (raw: unknown) => {
    try {
      frames.push(JSON.parse(String(raw)) as Record<string, unknown>);
    } catch {
      /* 非 JSON 不入账 */
    }
  });
  await new Promise<void>((resolve, reject) => {
    ws!.once("open", () => resolve());
    ws!.once("error", reject);
  });
}

const getSettings = async (): Promise<SettingsPublic> =>
  (await (await host!.app.request("/api/settings")).json()) as SettingsPublic;
const getHealth = async (): Promise<HealthResponse> =>
  (await (await host!.app.request("/api/health")).json()) as HealthResponse;
const getConfig = async (): Promise<AppConfigResponse> =>
  (await (await host!.app.request("/api/config")).json()) as AppConfigResponse;

async function putSettings(body: unknown): Promise<number> {
  const res = await host!.app.request("/api/settings", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return res.status;
}

/** 甲方亲自发一句,等业务经理那一轮收尾(会话是假的,不花 token)。 */
async function sayAndSettle(): Promise<void> {
  ws!.send(JSON.stringify({ type: "send", conversationId: null, content: "你好" }));
  await until("业务经理那一轮跑过", () => models.length > 0);
  await until("没有回合在跑", () => host!.hub.runningTurns().length === 0);
  await sleep(80);
}

describe("顶栏读的两个读面 = 此刻生效的(保存设置之后立刻跟着变)", () => {
  it("① 改显示名 ⇒ 配置面立刻是新名字(此前是启动时的快照,要重启才换)", async () => {
    await startHost();
    expect((await getConfig()).personaName, "启动时读到的就是设置里的").toBe("旧名字");

    const before = await getSettings();
    expect(await putSettings({ ...before, personaName: "新名字" }), "保存本身是成功的").toBe(200);

    expect((await getConfig()).personaName).toBe("新名字");
    // 工作目录不在此列:它是启动时取的一次(要重启才换,`settings-cwd.test.ts` 钉着现状)。
    expect((await getConfig()).cwd).toBe(root);
  }, 20_000);

  it("② 换默认条目 ⇒ 健康面报新条目,并且下一轮真用的就是它(两个断言说的是同一件事)", async () => {
    await startHost();
    // 先跑一轮:确认起点 —— 健康面与真用的都是 A。
    await sayAndSettle();
    expect(models).toEqual([labelA()]);
    expect(await getHealth()).toMatchObject({ provider: A.id, modelId: A.modelId });

    const before = await getSettings();
    expect(await putSettings({ ...before, activeProviderId: "prov_b" }), "保存本身是成功的").toBe(200);

    // 健康面:新条目 —— 不等重启。
    const health = await getHealth();
    expect(health).toMatchObject({ provider: B.id, modelId: B.modelId });

    // 下一轮真用的:必须与健康面说的是同一条(否则「顶栏说的」与「实际跑的」是两个来源)。
    await sayAndSettle();
    expect(models[models.length - 1]).toBe(labelB());
    expect({ provider: health.provider, modelId: health.modelId }).toEqual(
      { provider: B.id, modelId: B.modelId },
    );
    expect((await getConfig()).hasAnyProvider).toBe(true);
  }, 30_000);

  it("③ 条目删光 ⇒ 两个读面如实报「没有」,不是启动时那一条", async () => {
    await startHost();
    expect((await getHealth()).modelId).toBe(A.modelId);

    const before = await getSettings();
    expect(await putSettings({ ...before, providers: [], activeProviderId: "" })).toBe(200);

    expect(await getHealth()).toMatchObject({ ok: true, modelId: null, provider: null, cwd: root });
    expect((await getConfig()).hasAnyProvider).toBe(false);
  }, 20_000);

  it("④ 就绪帧只说「连上了」—— 不带模型 / 工作目录的占位字段", async () => {
    await startHost();
    await until("收到就绪帧", () => frames.length > 0);
    // 此前这一帧是 { type: "ready", modelId: null, provider: null, cwd: "" }:三个字段是 hub 写死的,
    // 这一层拿不到那些值。「此刻用哪个模型」只有 /api/health 一个读面(上面三条)。
    expect(frames[0]).toEqual({ type: "ready" });
  }, 20_000);
});
