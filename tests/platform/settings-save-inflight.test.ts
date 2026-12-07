/**
 * 保存设置**不打断正在跑的那一轮**(2026-12-07,企业级打磨 P4)· 宿主级判据
 *
 * ── 治的是什么 ──────────────────────────────────────────────────
 *
 * `PUT /api/settings` 之后宿主要丢常驻会话。按角色换模型那条路早就是「正在跑的等它收尾再丢」
 * (`role-model-host.test.ts` ②,机制是 `deferredDisposes`);但**工作目录 / 显示名**变了走的是
 * 「全部丢掉」那条路,那里仍是硬丢 —— 改一下工作目录、点保存,五个角色正在跑的活当场被打断。
 * 「点了一下保存」不该带来这个后果。
 *
 * 判据(真宿主 + 假会话 + 真 HTTP):
 *   ① 回合进行中保存一个**新的工作目录**:这一轮没被丢、仍在登记表里;收尾之后才被丢;
 *   ② 负样本:原样保存(什么都没变)⇒ 回合收尾之后会话**仍在池里**(① 的丢弃是工作目录引起的,
 *      不是「每轮结束都丢」)。
 *
 * ⚠️ 夹具挑 provider 仍然只挑**有 env 映射**的(降级候选的判据),与同目录其它宿主级测试同一条纪律。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentSession, AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { createPlatformHost, type PlatformHost } from "../../src/platform/host/serve.js";
import { listProviders, providerEnvKey } from "../../src/platform/runtime/agentRuntime/pi/providers.js";
import { ensureOrg, ensureProjectOrg } from "../../src/platform/runtime/org.js";
import { insertProject } from "../../src/platform/storage/repo/projects.js";
import { insertWork } from "../../src/platform/storage/repo/works.js";
import type { CreateSessionFn } from "../../src/platform/runtime/agentRuntime/pi/session.js";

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

/** 假会话:一轮跑 `onPrompt`(它可以在这期间发 HTTP),然后正常收尾。`disposed` 记它有没有被丢。 */
interface FakeSession {
  readonly role: string | null;
  disposed: boolean;
}

function makeCreateSession(onPrompt: (s: FakeSession) => Promise<void>): CreateSessionFn {
  return async () => {
    const listeners = new Set<(ev: AgentSessionEvent) => void>();
    const fake: FakeSession = { role: null, disposed: false };
    const emit = (ev: AgentSessionEvent): void => {
      for (const l of [...listeners]) l(ev);
    };
    const session = {
      subscribe(fn: (ev: AgentSessionEvent) => void) {
        listeners.add(fn);
        return () => {
          listeners.delete(fn);
        };
      },
      async prompt(payload?: unknown) {
        const text = typeof payload === "string" ? payload : "";
        const workId = text.match(WORK_ID_RE)?.[1];
        fake.role = (workId !== undefined ? WORK_ASSIGNEE[workId] : undefined) ?? text.match(ROLE_RE)?.[1] ?? null;
        await onPrompt(fake);
        emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "好。" } } as unknown as AgentSessionEvent);
        emit({
          type: "message_end",
          message: { role: "assistant", model: "fake-model", stopReason: "stop", usage: { input: 3, output: 2, cacheRead: 0 } },
        } as unknown as AgentSessionEvent);
        emit({ type: "agent_settled" } as AgentSessionEvent);
        return { messages: [] };
      },
      async abort() {},
      dispose() {
        fake.disposed = true;
      },
    } as unknown as AgentSession;
    return { session };
  };
}

let dataDir: string;
let root: string;
let host: PlatformHost | undefined;
let provider: { id: string; modelId: string };

function writeSettings(): void {
  writeFileSync(
    join(dataDir, "settings.json"),
    JSON.stringify({
      providers: [{ id: "prov_a", label: "A", provider: provider.id, modelId: provider.modelId, apiKey: "key-a", thinkingLevel: "off" }],
      activeProviderId: "prov_a",
      roleModels: {},
      cwd: root,
      personaName: "测试",
    }),
    { mode: 0o600 },
  );
}

async function startHost(onPrompt: (s: FakeSession) => Promise<void>): Promise<void> {
  writeSettings();
  host = createPlatformHost({
    dataDir,
    host: "127.0.0.1",
    port: 0,
    version: "test",
    cwd: root,
    // 定时器挪到一小时之后:这里要的是**显式触发**,不是兜底 tick。
    dispatchIntervalMs: 3_600_000,
    maxCascadeRounds: 1,
    createSession: makeCreateSession(onPrompt),
  });
}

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

async function putSettings(body: unknown): Promise<number> {
  const res = await host!.app.request("/api/settings", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return res.status;
}

/** 触发一次排空,等两轮都跑起来、并且「回合进行中保存」那一步做完,再等它们收尾。 */
async function runOneDrain(during: () => Promise<void>): Promise<void> {
  seedProject();
  await host!.dispatchTimer.runNow();
  await until(during, 4000);
  await until(() => host!.hub.runningTurns().length === 0, 4000);
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  dataDir = mkdtempSync(join(tmpdir(), "ss-settings-inflight-"));
  root = join(dataDir, "ws");
  mkdirSync(root, { recursive: true });
  const first = listProviders().filter((p) => p.models.length > 0 && providerEnvKey(p.id) !== undefined)[0];
  if (first === undefined || first.models[0] === undefined) throw new Error("内建 provider catalog 造不出可用的 provider");
  provider = { id: first.id, modelId: first.models[0].id };
});

afterEach(async () => {
  await sleep(10);
  host?.close();
  host = undefined;
  rmSync(dataDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("保存设置不打断正在跑的那一轮", () => {
  it("① 回合进行中换工作目录:这一轮没被丢、仍在跑;收尾之后才被丢", async () => {
    const other = join(dataDir, "ws2");
    mkdirSync(other, { recursive: true });
    const seen: Array<{ role: string | null; disposedDuringTurn: boolean; turnsRunningAfterSave: number; status: number | null }> = [];
    let saved = false;
    await startHost(async (s) => {
      if (saved) return;
      saved = true;
      const status = await putSettings({ cwd: other });
      seen.push({
        role: s.role,
        disposedDuringTurn: s.disposed,
        turnsRunningAfterSave: host!.hub.runningTurns().length,
        status,
      });
    });
    await runOneDrain(async () => seen.length > 0);

    expect(seen.length).toBe(1);
    expect(seen[0]?.status).toBe(200);
    expect(seen[0]?.disposedDuringTurn, "回合进行中,这条会话不许被丢").toBe(false);
    expect(seen[0]?.turnsRunningAfterSave, "保存之后这一轮仍在登记表里(没有被打断)").toBeGreaterThan(0);
  }, 20_000);

  it("① 续:收尾之后,换过工作目录的那条会话才被丢掉(新设置对之后新建的会话生效)", async () => {
    const other = join(dataDir, "ws2");
    mkdirSync(other, { recursive: true });
    const sessions: FakeSession[] = [];
    let saved = false;
    let disposedDuringTurn: boolean | null = null;
    await startHost(async (s) => {
      sessions.push(s);
      if (saved) return;
      saved = true;
      expect(await putSettings({ cwd: other })).toBe(200);
      disposedDuringTurn = s.disposed;
    });
    await runOneDrain(async () => saved);
    expect(disposedDuringTurn).toBe(false);
    await until(() => sessions[0]?.disposed === true, 3000);
    expect(sessions[0]?.disposed, "收尾之后要真丢掉 —— 否则下一轮还在用旧工作目录的会话").toBe(true);
  }, 20_000);

  it("② 负样本:原样保存(什么都没变)⇒ 会话一个都不丢(① 的丢弃是工作目录引起的)", async () => {
    const sessions: FakeSession[] = [];
    let saved = false;
    await startHost(async (s) => {
      sessions.push(s);
      if (saved) return;
      saved = true;
      expect(await putSettings({ cwd: root })).toBe(200);
    });
    await runOneDrain(async () => saved);
    await sleep(200);
    expect(sessions.length).toBeGreaterThan(0);
    for (const s of sessions) expect(s.disposed, `「${s.role ?? "?"}」的会话被丢了`).toBe(false);
  }, 20_000);
});
