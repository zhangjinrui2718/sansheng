/**
 * provider 故障(限流 / 断网 / 5xx / 额度)的**接线**回归(2026-10-22 批次)
 *
 * ── 这一批要钉住的是「接线」,不是「分类」 ────────────────────────────
 *
 * 分类器在 `tests/platform/provider-failure-classify.test.ts` 里(已提交、已绿),
 * 本文件**不重写**它。本文件钉的是三件事:
 *
 *   ① **看得见**:provider 把一次请求拒了(429 / 断网 / 5xx),平台这一侧
 *      **不许静默**。pi 把这类故障变成一条 `stopReason:"error"` 的 assistant
 *      消息(**不抛异常**)⇒ 「会话建不出来 / 抛错」那两条判据都不成立 ⇒
 *      此前平台上**什么都不报** —— 甲方看到的是「他答完了,然后就没有然后了」。
 *   ② **降级**:能换一家 provider 就换,别让一次外部抖动把一条活打死。
 *   ③ **不给「叫人用」的限流烧钱**:那个 3 次预算数的是「**组织试过了但没进展**」,
 *      provider 故障是「**外面在拒绝**」—— 三次抖动就能把一条**一次都没真跑过**
 *      的活推进 `exhausted`。
 *
 * ── 每条都有正样本 + 负样本,并做变异自检 ────────────────────────────
 *
 * ⚠️ 一个**什么都排除**的检查会让负样本绿、正样本红,方向相反的错法同理 ——
 * 所以每条负样本都必须是「**看起来像**那一类,但判据说不是」。
 * ⚠️ 变异自检不是「断言代码是这样写的」,而是**把判据改坏一遍**再断言它变红。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createServer, type Server } from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import type { AgentSession, AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { createPlatformHost, decideFailover, failoverCandidatesOf, type PlatformHost , hasDifferentCredentialOf } from "../../src/platform/host/serve.js";
import { attachHub } from "../../src/platform/transport/hub.js";
import { listProviders, providerEnvKey } from "../../src/platform/runtime/agentRuntime/pi/providers.js";
import { ensureOrg, ensureProjectOrg } from "../../src/platform/runtime/org.js";
import { insertProject } from "../../src/platform/storage/repo/projects.js";
import { getWork, insertWork } from "../../src/platform/storage/repo/works.js";
import { listSessions, listSessionMessages } from "../../src/platform/storage/repo/sessions.js";
import { listAttempts, bumpAttempt, markAttemptNotified, resetAttempt } from "../../src/platform/storage/repo/dispatch.js";
import { clear as clearProviderBrake } from "../../src/platform/runtime/providerBrake.js";
import { runTurn, type TurnResult } from "../../src/platform/runtime/turn.js";
import { openPlatformMemoryDb } from "../../src/platform/storage/index.js";
import { insertAgent } from "../../src/platform/storage/repo/agents.js";
import { insertSession } from "../../src/platform/storage/repo/sessions.js";
import { addMember } from "../../src/platform/storage/repo/projects.js";
import {
  collectTodos, drainProject, type DrainTurnReport,
} from "../../src/platform/runtime/dispatcher.js";
import type { CreateSessionFn } from "../../src/platform/runtime/agentRuntime/pi/session.js";
import { projectConversationId } from "./_conversations.js";

/** 限流原文(逐字 —— 改了就测不到真机那一形态)。 */
const RATE_LIMIT_TEXT = "429 Too Many Requests — rate limit exceeded";
/** 鉴权原文(分类成 auth ⇒ 不可重试、任何轴都不刹车 ⇒ 必然终态)。 */
const AUTH_TEXT = '{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}';
/** 额度原文:真机那条(分类成 quota ⇒ **不可重试** ⇒ 不降级)。 */
const QUOTA_TEXT =
  '{"type":"error","error":{"type":"rate_limit_error","message":"已达到 Token Plan 用量上限：请升级 Token Plan 套餐或购买积分补充用量。 (2056)"}}';

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** 轮询直到条件成立(真机链路是异步的,固定 sleep 会假绿也会假红)。 */
async function until(cond: () => boolean, ms = 5000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return true;
    await sleep(10);
  }
  return cond();
}

// ══════════════════════════════════════════════════════════════════
// ① turn 层:provider 故障被记下来(看得见的第一半)
// ══════════════════════════════════════════════════════════════════

describe("① runTurn · provider 故障要留下现场", () => {
  let db: ReturnType<typeof openPlatformMemoryDb>;

  beforeEach(() => {
    db = openPlatformMemoryDb();
    insertAgent(db, { id: "bm", role: "business_manager", specialization: null, displayName: "业务经理", createdAt: 1 });
    insertProject(db, { id: "p1", name: "测试", client: "甲", goal: "g", status: "active", createdAt: 1 });
    addMember(db, "p1", "bm", 1);
    insertSession(db, { id: "s1", projectId: "p1", createdAt: 1, channel: "internal" });
  });
  afterEach(() => db.close());

  function fakeSession(
    script: (emit: (ev: AgentSessionEvent) => void) => void,
  ): { session: AgentSession; prompts: string[] } {
    const listeners: Array<(ev: AgentSessionEvent) => void> = [];
    const prompts: string[] = [];
    const session = {
      subscribe(fn: (ev: AgentSessionEvent) => void) {
        listeners.push(fn);
        return () => {
          const i = listeners.indexOf(fn);
          if (i >= 0) listeners.splice(i, 1);
        };
      },
      async prompt(text: string) {
        prompts.push(text);
        const emit = (ev: AgentSessionEvent) => { for (const l of [...listeners]) l(ev); };
        script(emit);
        emit({ type: "agent_settled" } as AgentSessionEvent);
        return { messages: [] };
      },
      async abort() {},
      dispose() {},
    };
    return { session: session as unknown as AgentSession, prompts };
  }

  /** provider 把这条 assistant 消息拒了(pi 的形状:`stopReason:"error"` + `errorMessage`)。 */
  const providerErrorMessage = (errorMessage: string) =>
    ({
      type: "message_end",
      message: {
        role: "assistant", model: "fake-model",
        stopReason: "error", errorMessage,
        usage: { input: 3, output: 0, cacheRead: 0 },
      },
    }) as unknown as AgentSessionEvent;

  const textDelta = (delta: string) =>
    ({ type: "message_update", message: {}, assistantMessageEvent: { type: "text_delta", delta } }) as unknown as AgentSessionEvent;
  // ⚠️ 这个 describe 的假会话**直接**喂给 runTurn(不经过适配器翻译),所以要正文
  // 得用平台方言的事件(上面那个 `textDelta` 是 pi 方言,这里不会产生正文)。
  const okText = (delta: string) =>
    ({ type: "message_update", deltaKind: "text", delta }) as unknown as AgentSessionEvent;
  /** 一条**正常结束**的 assistant 消息(重试成功之后 SDK 发的那种)。 */
  const okMessageEnd = (stopReason = "stop") =>
    ({
      type: "message_end",
      message: { role: "assistant", model: "fake-model", stopReason, usage: { input: 5, output: 2, cacheRead: 0 } },
    }) as unknown as AgentSessionEvent;

  async function turn(script: Parameters<typeof fakeSession>[0]): Promise<TurnResult> {
    const fake = fakeSession(script);
    return runTurn({
      session: fake.session, db, agentId: "bm", projectId: "p1",
      message: "做点事", timeoutMs: 2000,
    });
  }

  it("正样本:provider 拒了 ⇒ `providerError` 有值,kind 与状态码都对", async () => {
    const r = await turn((emit) => { emit(providerErrorMessage(RATE_LIMIT_TEXT)); });
    expect(r.providerError).toBeDefined();
    expect(r.providerError?.kind).toBe("rate_limit");
    expect(r.providerError?.status).toBe(429);
    // 可重试的故障才谈得上「换一家再试」。
    expect(r.providerError?.retryable).toBe(true);
    // 原文要留着 —— 它是「当时到底发生了什么」的唯一现场。
    expect(r.providerError?.message).toContain("rate limit");
  });

  it("负样本:正常答完 ⇒ `providerError` 是空的(不是「永远有值」)", async () => {
    const r = await turn((emit) => { emit(textDelta("这是答复。")); });
    expect(r.providerError).toBeUndefined();
  });

  it("额度(真机那条)判成 `quota` 且**不可重试** —— 换 provider 治不了", async () => {
    const r = await turn((emit) => { emit(providerErrorMessage(QUOTA_TEXT)); });
    expect(r.providerError?.kind).toBe("quota");
    expect(r.providerError?.retryable).toBe(false);
  });

  it("SDK 自动重试了几次、最后还是被拒 ⇒ `providerRetries` 记下来(重试了但没人知道 = 白重试)", async () => {
    // pi SDK 自己的那层重试(`auto_retry_start`)是**看不见**的 ——
    // 平台原先只看得见「最终失败了」,看不见「已经重试过 2 次」⇒
    // 界面上那句话会让人以为是「一次就挂」。
    // ⚠️ 事件顺序照 SDK 的真实行为(pi-coding-agent 1.2.0 `agent-session.js`):
    // 先为出错的回复发 `message_end`、这一轮跑完才重试(`auto_retry_start`)。
    //    (2026-11-25 之前这里喂的是「先重试后报错」—— 与 SDK 相反,于是下面那条
    //    「重试成功」的样本根本无从发现:实测一个重试成功的回合仍带着 providerError。)
    const r = await turn((emit) => {
      emit(providerErrorMessage(RATE_LIMIT_TEXT));
      emit({
        type: "auto_retry_start", attempt: 1, maxAttempts: 3, delayMs: 2000, errorMessage: "429",
      } as unknown as AgentSessionEvent);
      emit({
        type: "auto_retry_start", attempt: 2, maxAttempts: 3, delayMs: 4000, errorMessage: "429",
      } as unknown as AgentSessionEvent);
      emit(providerErrorMessage(RATE_LIMIT_TEXT));
    });
    expect(r.providerRetries, "重试次数要能被看见").toBe(2);
    expect(r.providerError?.kind).toBe("rate_limit");
  });

  it("SDK 自动重试**成功** ⇒ 这一回合不是 provider 故障(此前仍带着 providerError,被当成故障处置)", async () => {
    const r = await turn((emit) => {
      emit(providerErrorMessage(RATE_LIMIT_TEXT)); // 出错的回复先结束
      emit({
        type: "auto_retry_start", attempt: 1, maxAttempts: 3, delayMs: 2000, errorMessage: "429",
      } as unknown as AgentSessionEvent);
      emit(okText("这是重试之后的正常答复。"));
      emit(okMessageEnd());
    });
    expect(r.text, "答复照常带回").toContain("正常答复");
    expect(r.providerError, "被救回来的抖动不是故障", undefined).toBeUndefined();
    expect(r.providerRetries, "但重试过这件事仍要看得见").toBe(1);
    expect(r.unanswered, "也不是「没下文」").toBeNull();
  });

  it("负样本:最后一次仍是出错 ⇒ 故障留着(不是「只要重试过就算好」)", async () => {
    const r = await turn((emit) => {
      emit(providerErrorMessage(RATE_LIMIT_TEXT));
      emit({ type: "auto_retry_start", attempt: 1 } as unknown as AgentSessionEvent);
      emit(providerErrorMessage(RATE_LIMIT_TEXT));
    });
    expect(r.providerError?.kind).toBe("rate_limit");
  });

  it("负样本:被中止的那一条不算「救回来了」—— 故障现场留着", async () => {
    const r = await turn((emit) => {
      emit(providerErrorMessage(RATE_LIMIT_TEXT));
      emit({ type: "auto_retry_start", attempt: 1 } as unknown as AgentSessionEvent);
      emit(okMessageEnd("aborted"));
    });
    expect(r.providerError?.kind, "中止 ≠ 恢复").toBe("rate_limit");
  });

  it("负样本:没有重试 ⇒ `providerRetries` 缺席(不是「永远有值」)", async () => {
    const r = await turn((emit) => { emit(textDelta("答复。")); });
    expect(r.providerRetries).toBeUndefined();
  });

  it("有 provider 故障时**不**判「没下文」(同一个故障报两次 = 报多了就没人看)", async () => {
    // 没有正文 + provider 拒了 —— 两条判据都成立。
    // ⚠️ 这里断言的是**抑制**:provider 故障走 `provider_error` 那条通道。
    const r = await turn((emit) => { emit(providerErrorMessage(RATE_LIMIT_TEXT)); });
    expect(r.providerError).toBeDefined();
    expect(r.unanswered, "provider 故障不许再报一次「没下文」").toBeNull();
  });

  it("负样本:没有 provider 故障时,「没下文」照旧要报(判据没被改坏)", async () => {
    const r = await turn(() => { /* 一句话都没说 */ });
    expect(r.providerError).toBeUndefined();
    expect(r.unanswered?.kind).toBe("no_text");
  });
});

// ══════════════════════════════════════════════════════════════════
// ② 降级判据(纯函数):六条纪律,每条都有正负样本
// ══════════════════════════════════════════════════════════════════

describe("② decideFailover · 降级判据的六条纪律", () => {
  const rateLimit = {
    kind: "rate_limit" as const, retryable: true,
    message: RATE_LIMIT_TEXT, status: 429,
  };
  const quota = {
    kind: "quota" as const, retryable: false,
    message: QUOTA_TEXT, status: 429,
  };
  const ok = {
    failure: rateLimit, toolCalls: 0, timedOut: false, aborted: false,
    hasBackup: true, otherTurnRunning: false,
  };

  it("正样本:一切就绪 ⇒ 降级", () => {
    expect(decideFailover(ok).degrade).toBe(true);
  });

  it("①额度/凭据类故障 + 备用**同一份凭据** ⇒ **不**降级(负样本:它长得像限流)", () => {
    // ⚠️ 真机那条 provider 自报 `rate_limit_error`,真实语义是账户级额度耗尽 ——
    // 换一家**同凭据**的 provider 照样撞墙。hasDifferentCredential 缺省 false = 保守现状。
    expect(decideFailover({ ...ok, failure: quota }).degrade).toBe(false);
    expect(decideFailover({ ...ok, failure: quota }).reason).toContain("没有不同凭据");
  });

  it("①b 归属判断(2026-11-13):额度故障 + 备用有**不同凭据** ⇒ 降级放行", () => {
    // 凭据 = apiKey 字符串:不同 key = 不同账号,换过去是有效的。
    // 放行之后**仍要走后面的门**(toolCalls / 超时 / 忙闩一条不少)。
    expect(decideFailover({ ...ok, failure: quota, hasDifferentCredential: true }).degrade).toBe(true);
    expect(decideFailover({ ...ok, failure: quota, hasDifferentCredential: true }).reason).toContain("quota");
    const auth = { kind: "auth" as const, retryable: false, message: "invalid api key" };
    expect(decideFailover({ ...ok, failure: auth, hasDifferentCredential: true }).degrade).toBe(true);
    expect(decideFailover({ ...ok, failure: auth, hasDifferentCredential: false }).degrade).toBe(false);
  });

  it("①c hasDifferentCredentialOf:同 key = 同账号(不降),不同 key = 不同账号(可降)", () => {
    const failed = { id: "a", provider: "p1", modelId: "m", apiKey: "sk-same" } as never;
    const same = { id: "b", provider: "p2", modelId: "m", apiKey: "sk-same" } as never;
    const diff = { id: "c", provider: "p3", modelId: "m", apiKey: "sk-other" } as never;
    expect(hasDifferentCredentialOf([same], failed)).toBe(false);
    expect(hasDifferentCredentialOf([diff], failed)).toBe(true);
    // 故障那家未知(理论上不该发生)⇒ 有候选就算不同凭据(保守放行给调用方判断)
    expect(hasDifferentCredentialOf([diff], undefined)).toBe(true);
    expect(hasDifferentCredentialOf([], undefined)).toBe(false);
  });

  it("②本回合干过活 ⇒ **不**降级(有副作用,重跑不安全)", () => {
    expect(decideFailover({ ...ok, toolCalls: 1 }).degrade).toBe(false);
    expect(decideFailover({ ...ok, toolCalls: 1 }).reason).toContain("干过活");
  });

  it("③回合超时 ⇒ **不**降级(重跑只是再买一遍卡死行为)", () => {
    expect(decideFailover({ ...ok, timedOut: true }).degrade).toBe(false);
  });

  it("④回合被中断 ⇒ **不**降级(那是用户的决定,不是故障)", () => {
    expect(decideFailover({ ...ok, aborted: true }).degrade).toBe(false);
  });

  it("⑤没有备用 provider ⇒ **不**降级", () => {
    expect(decideFailover({ ...ok, hasBackup: false }).degrade).toBe(false);
  });

  it("⑥还有别的回合在跑 ⇒ **不**降级(保守起见:凭据自 2026-11-28 走内存,这条闸保留待单独验证)", () => {
    expect(decideFailover({ ...ok, otherTurnRunning: true }).degrade).toBe(false);
    expect(decideFailover({ ...ok, otherTurnRunning: true }).reason).toContain("别的回合");
  });
});

// ══════════════════════════════════════════════════════════════════
// ③④ 宿主:聊天路径与工作路径
// ══════════════════════════════════════════════════════════════════

interface Harness {
  /** 每一轮(按 prompt 解析出来的身份)。 */
  readonly turns: Array<{ projectId: string | null; role: string | null; workId: string | null }>;
  /**
   * 每次**新建**会话时用的模型(`provider/model`)。
   *
   * ⚠️ 它是「旧会话有没有被丢弃」的唯一可观察面:会话池里还留着旧会话时,
   * 下一轮**复用**它 ⇒ 不会新建 ⇒ 这个数组不会长。
   */
  readonly models: string[];
  /** 这一轮 provider 原文 —— 夹具可换(限流 / 额度)。 */
  errorText: string;
  /** 这一轮要不要先跑一次工具(模拟「已经干过活」)。 */
  useTool: boolean;
  /**
   * 假会话被 `dispose()` 时,它**上一轮扮演的角色**(2026-11-25)——「哪条会话被
   * 真的丢弃了」的直接观察面。此前只有 `models` 那个间接面(下一轮有没有新建),
   * 它分不清「降级丢的」与「上下文超长丢的」。
   * ⚠️ 按角色记而不是数次数:聊天回合一结束排空器就被叫醒,别的角色的回合
   * 撞上同一条报错也会丢它自己的会话 —— 数次数会把它们混进来。
   */
  disposedRoles: string[];
  /**
   * 这一轮「先被拒、SDK 自动重试后恢复」(2026-11-25)—— 事件顺序照 SDK 的真实行为:
   * 出错的回复先 `message_end`,然后 `auto_retry_start`,再是一条正常结束的回复。
   */
  recover: boolean;
  db: import("better-sqlite3").Database | null;
}

const PROJECT_ID_RE = /项目 ID:`([^`]+)`/;
const ROLE_RE = /你是:.*?\(`([a-z_]+)`\)/;
const WORK_ID_RE = /^# 工作项 (\S+)/m;

function makeHarness(): Harness {
  return {
    turns: [], models: [], errorText: RATE_LIMIT_TEXT, useTool: false,
    disposedRoles: [], recover: false, db: null,
  };
}

function makeCreateSession(h: Harness): CreateSessionFn {
  return async (opts) => {
    if (opts.model !== undefined) {
      h.models.push(`${opts.model.provider}/${opts.model.id}`);
    }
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
        const projectId = text.match(PROJECT_ID_RE)?.[1] ?? null;
        const role = text.match(ROLE_RE)?.[1] ?? null;
        lastRole = role;
        const workId = text.match(WORK_ID_RE)?.[1] ?? null;
        h.turns.push({ projectId, role, workId });
        if (h.useTool) {
          // ⚠️ 「已经干过活」的现场:一次工具调用(可能已有副作用 ⇒ 不许重跑)。
          emit({
            type: "tool_execution_start", toolCallId: "t1", toolName: "board_write", args: {},
          } as unknown as AgentSessionEvent);
          emit({
            type: "tool_execution_end", toolCallId: "t1", toolName: "board_write",
            result: { content: [{ text: "ok" }] }, isError: false,
          } as unknown as AgentSessionEvent);
        }
        // provider 把这一轮拒了。
        emit({
          type: "message_end",
          message: {
            role: "assistant", model: "fake-model",
            stopReason: "error", errorMessage: h.errorText,
            usage: { input: 3, output: 0, cacheRead: 0 },
          },
        } as unknown as AgentSessionEvent);
        if (h.recover) {
          // SDK 自己的重试把它救回来了(pi 的真实顺序:出错的回复先结束、这一轮跑完才重试)。
          emit({ type: "auto_retry_start", attempt: 1, maxAttempts: 3, delayMs: 2000, errorMessage: h.errorText } as unknown as AgentSessionEvent);
          emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "重试之后恢复了。" } } as unknown as AgentSessionEvent);
          emit({
            type: "message_end",
            message: {
              role: "assistant", model: "fake-model", stopReason: "stop",
              usage: { input: 5, output: 2, cacheRead: 0 },
            },
          } as unknown as AgentSessionEvent);
        }
        emit({ type: "agent_settled" } as AgentSessionEvent);
        return { messages: [] };
      },
      async abort() {},
      dispose() {
        h.disposedRoles.push(lastRole ?? "(没跑过的会话)");
      },
    } as unknown as AgentSession;
    return { session };
  };
}

let dataDir: string;
let root: string;
let host: PlatformHost | undefined;
let server: Server | undefined;
let wss: WebSocketServer | undefined;
let ws: WebSocket | undefined;
let h: Harness;
let events: Array<Record<string, unknown>>;

/** 夹具里「备用 provider」用的模型(`provider/model`)。 */
function backupModelLabel(): string {
  const ps = listProviders().filter((p) => p.models.length > 0 && providerEnvKey(p.id) !== undefined);
  const a = ps[0];
  const b = ps.find((p) => p.id !== a?.id);
  if (b === undefined || b.models[0] === undefined) {
    throw new Error("内建 provider catalog 造不出「备用 provider」");
  }
  return `${b.id}/${b.models[0].id}`;
}

/** 写一份 settings:一个或两个 provider。 */
function writeSettings(opts: { backup: boolean; sameCredential?: boolean }): void {
  // ⚠️ **只挑有 env 映射的 provider**(2026-10-22 复核补的):降级候选的第 ④ 条判据是
  // 「有凭据通道」(`providerEnvKey` 有映射)—— 夹具原来挑的是 `amazon-bedrock`
  // (无映射)⇒ 它被那条判据排除 ⇒ 「切不回去」那条行为根本不可能发生 ⇒ 断言它等于
  // 什么都没断言。(2026-11-28 起凭据走 ModelRuntime 的内存、不再经 env,那条过滤
  // 在机制上已不是必需,但**保留着**—— 所以夹具仍要挑有映射的。)
  const ps = listProviders().filter((p) => p.models.length > 0 && providerEnvKey(p.id) !== undefined);
  const a = ps[0];
  const b = ps.find((p) => p.id !== a?.id);
  if (a === undefined || a.models[0] === undefined) {
    throw new Error("内建 provider catalog 是空的 —— 夹具造不出「已配置 provider」的现场");
  }
  const providers = [
    {
      id: "prov_a", label: "A", provider: a.id, modelId: a.models[0]!.id,
      apiKey: "key-a-not-used", thinkingLevel: "off",
    },
  ];
  if (opts.backup && b !== undefined && b.models[0] !== undefined) {
    providers.push({
      id: "prov_b", label: "B", provider: b.id, modelId: b.models[0]!.id,
      // 归属判断(2026-11-13)的夹具轴:sameCredential = 备用与故障那家**同一份 key**
      // (同一个账号开了两个 provider 条目)⇒ 额度故障换过去照样撞墙 ⇒ 不降级。
      apiKey: opts.sameCredential === true ? "key-a-not-used" : "key-b-not-used",
      thinkingLevel: "off",
    });
  }
  writeFileSync(
    join(dataDir, "settings.json"),
    JSON.stringify({
      providers, activeProviderId: "prov_a", cwd: root, personaName: "测试",
    }),
    { mode: 0o600 },
  );
}

async function startHost(o: {
  backup: boolean; sameCredential?: boolean; maxCascadeRounds?: number;
} = { backup: false }): Promise<void> {
  writeSettings({ backup: o.backup, sameCredential: o.sameCredential });
  host = createPlatformHost({
    dataDir,
    host: "127.0.0.1",
    port: 0,
    version: "test",
    cwd: root,
    // 定时器挪到一小时之后:这里要的是**显式触发**,不是兜底 tick。
    dispatchIntervalMs: 3_600_000,
    maxCascadeRounds: o.maxCascadeRounds ?? 1,
    createSession: makeCreateSession(h),
  });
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
  h.db = host.booted.deps.db;
}

/** 建项目 + 一条派给执行角色的工作项。 */
function seedProject(workId: string | null): void {
  const db = h.db!;
  ensureOrg(db, 1);
  insertProject(db, {
    id: "p1", name: "p1", client: "甲方", goal: "g", status: "active", createdAt: 1,
  });
  ensureProjectOrg(db, "p1", 1);
  if (workId !== null) {
    insertWork(db, { confirmedAt: 1,
      id: workId, projectId: "p1", parentWorkId: null, title: workId, goal: "g",
      status: "open", assigneeAgentId: "wk", createdAt: 1, updatedAt: 1,
    });
  }
}

const errorEvents = (code: string): Array<Record<string, unknown>> =>
  events.filter((e) => (e.error as { code?: string } | undefined)?.code === code);

/** 项目内部会话里那条 `⚠️ 供应商` 平台通知。 */
function failoverNotices(): string[] {
  const db = h.db!;
  const out: string[] = [];
  for (const s of listSessions(db, "p1")) {
    for (const m of listSessionMessages(db, s.id)) {
      if (m.kind === "system" && m.content.startsWith("⚠️ 供应商")) out.push(m.content);
    }
  }
  return out;
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  // 批次31:刹车是**进程级内存状态**,与本文件所有测试共享同一份模块状态 ——
  // 不清的话,上一条测试留下的退避期会把这一条的 dispatchTimer 派发静默挡住
  // (症状是「工作项没被派发」,看起来像判据坏了,其实是夹具互相污染)。
  clearProviderBrake();
  dataDir = mkdtempSync(join(tmpdir(), "ss-providerfail-"));
  root = join(dataDir, "ws");
  mkdirSync(root, { recursive: true });
  h = makeHarness();
  events = [];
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

// ── ③ 聊天路径 ──────────────────────────────────────────────────

describe("③ 宿主 · 聊天路径:provider 故障要上屏", () => {
  it("正样本:广播 `error` / code `provider_error`,且消息说清「怎么办」", async () => {
    await startHost({ backup: true });
    seedProject(null);
    ws!.send(JSON.stringify({ type: "send", conversationId: projectConversationId(host!.booted.deps.db, "p1"), content: "在吗" }));
    await until(() => errorEvents("provider_error").length > 0);
    const evs = errorEvents("provider_error");
    expect(evs.length, "provider 故障必须上屏 —— 此前它什么都不报").toBeGreaterThan(0);
    const msg = String((evs[0]!.error as { message?: string }).message ?? "");
    // 分类的中文说法 + HTTP 状态码 + provider 原文 + 已重试次数 + 可执行的下一步。
    expect(msg).toContain("供应商限流");
    expect(msg).toContain("429");
    expect(msg).toContain("rate limit");
    expect(msg).toContain("重试");
  });

  it("正样本:同一个事件带**结构化**的 `provider`(界面按它排「一句话 / 下一步 / 原文折叠」;2026-12-07)", async () => {
    await startHost({ backup: true });
    seedProject(null);
    ws!.send(JSON.stringify({ type: "send", conversationId: projectConversationId(host!.booted.deps.db, "p1"), content: "在吗" }));
    await until(() => errorEvents("provider_error").length > 0);
    const provider = (errorEvents("provider_error")[0]!.error as { provider?: Record<string, unknown> }).provider;
    expect(provider, "没有结构化说明 ⇒ 界面只能把一整行原话塞给甲方").toBeDefined();
    expect(provider!.kind).toBe("rate_limit");
    expect(provider!.status).toBe(429);
    expect(provider!.origin, "供应商原话放在 origin 里(界面上默认折叠)").toEqual(expect.stringContaining("rate limit"));
    expect(typeof provider!.retries).toBe("number");
    // 夹具带了备用条目 ⇒ 这一次降级了:`degradedTo` 点名换到了哪一条,下一步说「再发一次」。
    expect(provider!.degradedTo).toEqual(expect.stringContaining("/"));
    expect(provider!.nextStep).toContain("备用模型");
    // 上屏的字里不许有行话(界面词表:provider → 模型 / 一家)。
    expect(String(provider!.nextStep)).not.toMatch(/provider|凭据|凭据/);
  });

  it("负样本:provider 故障时**不**广播 `unanswered_turn`(限流不是「模型没说话」)", async () => {
    await startHost({ backup: true });
    seedProject(null);
    ws!.send(JSON.stringify({ type: "send", conversationId: projectConversationId(host!.booted.deps.db, "p1"), content: "在吗" }));
    await until(() => errorEvents("provider_error").length > 0);
    expect(errorEvents("unanswered_turn").length, "同一个故障报两次 = 报多了就没人看").toBe(0);
  });
});

// ── ④ 工作路径 ──────────────────────────────────────────────────

describe("④ 宿主 · 工作路径:降级 / 终态", () => {
  it("正样本:没有备用 provider + 鉴权故障 ⇒ 工作项记 `failed`,并写出 `work_failed` 事件", async () => {
    await startHost({ backup: false });
    // 批次31改夹具:rate_limit 无备用现在走**刹车路径**;2026-11-14 双轴化之后
    // quota 也走**长轴刹车**(不记 failed)。「failed + work_failed 事件」这条
    // 判据改用**鉴权原文** —— auth 任何轴都不进(配置问题等不好),必然终态。
    h.errorText = AUTH_TEXT;
    seedProject("w1");
    await host!.dispatchTimer.runNow();
    await until(() => getWork(h.db!, "w1")?.status === "failed");
    expect(getWork(h.db!, "w1")?.status).toBe("failed");
    // `updateWorkStatus` 是唯一写口,它自动写出 `work_failed` outbox 事件 ——
    // 没有它,业务经理永远不知道这条活死了。
    const rows = h.db!
      .prepare(`SELECT kind FROM dispatch_events WHERE project_id = 'p1' AND kind = 'work_failed'`)
      .all() as Array<{ kind: string }>;
    expect(rows.length, "`failed` 必须留一条工作记录,否则它就是静默的死").toBeGreaterThan(0);
  });

  it("正样本:有备用 provider + 本回合没干过活 ⇒ **降级**,工作项**不**记 failed", async () => {
    await startHost({ backup: true, maxCascadeRounds: 1 });
    seedProject("w1");
    await host!.dispatchTimer.runNow();
    await until(() => failoverNotices().length > 0);
    const notices = failoverNotices();
    expect(notices.length, "降级必须落一条平台通知(前端原样渲染)").toBeGreaterThan(0);
    expect(notices[0]).toContain("⚠️ 供应商");
    // 降级成功 ⇒ 这条活**原封不动**地等着(仍是 `in_progress`),排空器下一轮重派。
    expect(getWork(h.db!, "w1")?.status).not.toBe("failed");
    expect(getWork(h.db!, "w1")?.status).toBe("in_progress");
  });

  it("负样本:本回合**跑过工具** ⇒ **不**降级 ⇒ 工作项记 `failed`", async () => {
    await startHost({ backup: true, maxCascadeRounds: 1 });
    h.useTool = true;
    seedProject("w1");
    await host!.dispatchTimer.runNow();
    await until(() => getWork(h.db!, "w1")?.status === "failed");
    // 有工具调用就可能已有副作用(写文件 / 发消息 / 提交)⇒ 重跑不安全。
    expect(failoverNotices().length, "已经干过活的回合不许重跑").toBe(0);
    expect(getWork(h.db!, "w1")?.status).toBe("failed");
  });

  it("额度耗尽 + 备用**同一份凭据** ⇒ 不降级 ⇒ **quota 长轴刹车**(不记 failed,探测式恢复)", async () => {
    // 归属判断(2026-11-13):key-a = key-b = 同一个账号 —— 换条目不换账号,治不了
    // ⇒ 不降级。2026-11-14 双轴化:不降级的 quota 不再记 failed,改走长轴刹车
    // (停下来探测恢复;恢复后自动续跑 —— 终态没人唤起,与用户裁决矛盾)。
    await startHost({ backup: true, sameCredential: true, maxCascadeRounds: 1 });
    h.errorText = QUOTA_TEXT;
    seedProject("w1");
    await host!.dispatchTimer.runNow();
    await until(() => failoverNotices().some((c) => c.includes("额度已用完")));
    expect(getWork(h.db!, "w1")?.status, "长轴刹车不记 failed").not.toBe("failed");
    expect(failoverNotices().some((c) => c.includes("备用 provider")), "同凭据不降级 ⇒ 无切换通知").toBe(false);
  });

  it("正样本:额度耗尽 + 备用**不同凭据** ⇒ 降级(归属判断放行)⇒ 不记 failed", async () => {
    // key-a ≠ key-b = 两个账号 —— A 家额度耗尽,切到 B 家是**有效的**。
    // 这正是 AGENTS.md「额度/鉴权不降级……但如果用户配了另一个账户的 provider,
    // 这条就不对了」备案的那一格。
    await startHost({ backup: true, maxCascadeRounds: 1 });
    h.errorText = QUOTA_TEXT;
    seedProject("w1");
    await host!.dispatchTimer.runNow();
    await until(() => failoverNotices().some((c) => c.includes("备用 provider")));
    expect(getWork(h.db!, "w1")?.status, "降级 ⇒ 活还在(不记 failed)").not.toBe("failed");
  });

  it("负样本:还有别的回合在跑 ⇒ **不**降级(保守起见,见 decideFailover 的那条)", async () => {
    await startHost({ backup: true, maxCascadeRounds: 1 });
    seedProject("w1");
    // 占用**另一个角色**的忙闩 ⇒ 换 provider 会打到它。
    // ⚠️ 占的必须是**排空器不会去等**的那个角色(质检)—— 占住项目经理的话,
    // 排空器自己会卡在忙闩上等它,那一轮就变成「测试超时」而不是「不降级」。
    host!.hub.setBusy("p1", "qc", true, { kind: "user" });
    await host!.dispatchTimer.runNow();
    // 批次31改期望:busy ⇒ **不降级**(没建备用会话,models 不长),但
    // rate_limit 现在走**刹车路径** —— 工作项不记 failed、进退避,播的是
    // 「已暂停」而不是「已切换」。「不降级」这条判据改由 models 数组钉住。
    expect(h.models.length, "别的回合正跑时不许降级(没建备用会话)").toBe(1);
    const switched = failoverNotices().filter((c) => c.includes("备用 provider"));
    expect(switched.length, "不许出现「已切换」通知").toBe(0);
    expect(getWork(h.db!, "w1")?.status, "刹车路径不记 failed").not.toBe("failed");
    expect(
      failoverNotices().filter((c) => c.includes("已暂停")).length,
      "降不了级 ⇒ 进刹车并播暂停通知",
    ).toBe(1);
    host!.hub.setBusy("p1", "qc", false);
  });
});

// ══════════════════════════════════════════════════════════════════
// ⑧ 上下文超长(⑥)· 撞上就**真的**丢弃这条会话
// ══════════════════════════════════════════════════════════════════
//
// 2026-11-25 补钉:`context-overflow.test.ts` 只钉了 dispatcher 对
// `sessionReset` 标志的语义(不消费、不重置预算),**宿主有没有真的把会话丢掉**
// 此前没有判据 —— 上一批的变异 M13 只改了一句没人读的文案,所以「全红」里
// 那一条是假的(在干净的 master 上实测:施加 M13,测试照样全过)。

/** 上下文超长的原文(分类成 context_overflow ⇒ 不可重试、病在会话不在供应商)。 */
const OVERFLOW_TEXT = "prompt is too long: 215000 tokens > 200000 maximum";

describe("⑧ 上下文超长 · 撞上就真的丢弃这条会话", () => {
  it("正样本:工作路径 ⇒ 执行者那条会话被丢弃,工作项**不**记 failed", async () => {
    await startHost({ backup: true, maxCascadeRounds: 1 });
    h.errorText = OVERFLOW_TEXT;
    seedProject("w1");
    await host!.dispatchTimer.runNow();
    expect(h.turns.length, "只跑一轮(上界 1)").toBe(1);
    expect(
      h.disposedRoles,
      "超长的会话必须被丢弃 —— 留着它,下一轮照样撞",
    ).toEqual(["research_worker"]);
    expect(host!.sessionCount(), "会话池里不该再留着它").toBe(0);
    // 换会话不是判失败:活还在,下一次派发从库里重放历史开新会话。
    expect(getWork(h.db!, "w1")?.status).not.toBe("failed");
    expect(h.models.length, "超长不降级(换家没用,上下文还超着)").toBe(1);
  });

  it("正样本:聊天路径 ⇒ 业务经理那条会话同样丢弃(甲方下一次说话自动重放历史)", async () => {
    await startHost({ backup: true });
    h.errorText = OVERFLOW_TEXT;
    seedProject(null);
    ws!.send(JSON.stringify({ type: "send", conversationId: projectConversationId(host!.booted.deps.db, "p1"), content: "在吗" }));
    await until(() => errorEvents("provider_error").length > 0);
    expect(
      h.disposedRoles,
      "聊天路径的超长会话同样要丢",
    ).toContain("business_manager");
  });

  it("负样本:别的供应商故障(鉴权)**不**丢会话 —— 丢会话是超长专有的处置", async () => {
    await startHost({ backup: false, maxCascadeRounds: 1 });
    h.errorText = AUTH_TEXT;
    seedProject("w1");
    await host!.dispatchTimer.runNow();
    await until(() => getWork(h.db!, "w1")?.status === "failed");
    expect(h.disposedRoles, "鉴权失败是配置问题,会话本身是好的").toEqual([]);
    expect(host!.sessionCount()).toBe(1);
  });
});

// ══════════════════════════════════════════════════════════════════
// ⑤ dispatcher:provider 故障不烧「叫人用」的预算
// ══════════════════════════════════════════════════════════════════

describe("⑤ dispatcher · 降级成功 ⇒ 尝试预算归零", () => {
  let db: ReturnType<typeof openPlatformMemoryDb>;
  const T0 = 1_700_000_000_000;

  beforeEach(() => {
    db = openPlatformMemoryDb();
    insertProject(db, {
      id: "p1", name: "语音机器人调研", client: "甲方",
      goal: "给出三条技术路线的对比与选型建议", status: "active", createdAt: T0,
    });
    ensureProjectOrg(db, "p1", T0);
    insertWork(db, { confirmedAt: 1,
      id: "R", projectId: "p1", parentWorkId: null, title: "根", goal: "结论",
      status: "done", assigneeAgentId: "wk", createdAt: T0, updatedAt: T0,
    });
    db.prepare(`UPDATE works SET review_state = 'done' WHERE id = 'R'`).run();
  });
  afterEach(() => db.close());

  const okTurn: DrainTurnReport = { aborted: false, timedOut: false, text: "好了", toolCalls: [] };

  /** 「整合」这条待办的 `targetState` 不动 ⇒ 预算真的会烧掉。 */
  const integrateTodo = (): boolean =>
    collectTodos({ db, projectId: "p1", now: T0 }).runnable.some((t) => t.kind === "integrate");

  it("正样本:降级成功 ⇒ 下一轮**又**派发了同一条待办(预算没被烧掉)", async () => {
    expect(integrateTodo(), "夹具前提:「整合」这条待办得在").toBe(true);
    const deps = {
      db, projectId: "p1", now: () => T0, log: () => {}, maxAttemptsPerTodo: 1, reportBatchSize: 1,
      maxRounds: 3,
      runAgentTurn: async () => ({ ...okTurn, failoverApplied: true }),
      runWork: async () => { throw new Error("这一串里没有工作项要执行"); },
    };
    const first = await drainProject(deps);
    // ⚠️ **这就是「预算归零」的可观测面**:预算只有 1 次。provider 故障把它清零,
    // 于是这条待办每一轮都还能被叫醒(3 轮上限 ⇒ 叫醒 3 次)。
    expect(
      first.visited.filter((v) => v.kind === "integrate").length,
      "provider 故障不该烧掉那个「叫人用」的预算",
    ).toBe(3);
    // 账本上也看得见:预算被清零(不是 1、不是 3)。
    const ledger = [...listAttempts(db, "p1").values()].find((a) => a.todoKey.startsWith("integrate"));
    expect(ledger?.attempts, "预算要归零").toBe(0);
  });

  it("负样本:普通的失败**照旧**烧预算(判据没被改坏)", async () => {
    const deps = {
      db, projectId: "p1", now: () => T0, log: () => {}, maxAttemptsPerTodo: 1, reportBatchSize: 1,
      maxRounds: 3,
      runAgentTurn: async () => ({ ...okTurn, failed: true }),
      runWork: async () => { throw new Error("这一串里没有工作项要执行"); },
    };
    const first = await drainProject(deps);
    expect(first.visited.filter((v) => v.kind === "integrate").length).toBe(1);
    // 预算没被重置 ⇒ 第二轮已经用尽 ⇒ 不再派发。
    const ledger = [...listAttempts(db, "p1").values()].find((a) => a.todoKey.startsWith("integrate"));
    expect(ledger?.attempts, "普通的失败就该烧预算 —— 否则「叫醒三次就停」那条纪律没了").toBe(1);
  });

  it("仓库层:`resetAttempt` 把预算归零、`notified_at` 清空", async () => {
    const { bumpAttempt, resetAttempt } = await import("../../src/platform/storage/repo/dispatch.js");
    expect(bumpAttempt(db, { projectId: "p1", todoKey: "k", targetState: null, at: T0 })).toBe(1);
    expect(bumpAttempt(db, { projectId: "p1", todoKey: "k", targetState: null, at: T0 })).toBe(2);
    expect(listAttempts(db, "p1").get("k")?.attempts).toBe(2);
    resetAttempt(db, "p1", "k");
    expect(listAttempts(db, "p1").get("k")?.attempts).toBe(0);
    // ⚠️ `notified_at` 也得清:它非空 = 「平台真的停在那里并播报过」。
    expect(listAttempts(db, "p1").get("k")?.notifiedAt).toBeNull();
    // 归零之后下一次 bump 从 1 重新数。
    expect(bumpAttempt(db, { projectId: "p1", todoKey: "k", targetState: null, at: T0 })).toBe(1);
  });

  it("不变式:一条待办回到**可派发**时,`notified_at` 必然已经是 NULL ⇒ 降级清它不会砸掉 `escalate_abandoned_todo` 的判据", async () => {
    const { bumpAttempt, markAttemptNotified, resetAttempt, listAttempts: ledger } = await import(
      "../../src/platform/storage/repo/dispatch.js"
    );
    const key = "k2";
    // 预算用尽(3 次)⇒ 平台**真的停在那里**并播报过 ⇒ 灯亮。
    for (let i = 0; i < 3; i += 1) {
      bumpAttempt(db, { projectId: "p1", todoKey: key, targetState: T0, at: T0 });
    }
    markAttemptNotified(db, "p1", key, T0);
    expect(ledger(db, "p1").get(key)?.notifiedAt).not.toBeNull();

    // 目标动了 ⇒ `bumpAttempt` 在**同一条 UPDATE** 里把 attempts 归 1
    // **并**把 notified_at 清掉 ⇒ 这条待办回到**可派发**状态。
    expect(bumpAttempt(db, { projectId: "p1", todoKey: key, targetState: T0 + 1, at: T0 })).toBe(1);
    expect(ledger(db, "p1").get(key)?.attempts).toBe(1);
    expect(ledger(db, "p1").get(key)?.notifiedAt).toBeNull();

    // ⇒ 推论(本函数注释里写着的那条):**可派发 ⇒ notified_at 必为 NULL**。
    // 所以 `resetAttempt` 清的那盏灯本来就是灭的,`escalate_abandoned_todo`
    // (`dispatcher.ts:2090` 读 `notifiedAt`)的判据不受影响。
    resetAttempt(db, "p1", key);
    expect(ledger(db, "p1").get(key)?.notifiedAt).toBeNull();
    expect(ledger(db, "p1").get(key)?.attempts).toBe(0);
  });
});

// ══════════════════════════════════════════════════════════════════
// ⑥ 变异自检:把判据改坏,检查必须当场变红
// ══════════════════════════════════════════════════════════════════

describe("⑥ 变异自检 · 判据没有静默失效", () => {
  /**
   * **真的把源码改坏一遍**,再跑同一批断言。
   *
   * ⚠️ 只断言「源码里有这句」是不够的:一个写坏的模式会返回 0 命中,而那看起来
   * 像「判据没了」。所以这里**真的改坏真的源码**(写成一份同目录的副本)、
   * **真的重新 import 它**、**真的跑一遍行为断言** —— 判据改坏之后,那些断言
   * 必须当场变红。
   *
   * ⚠️ 副本必须放在**同一个目录**里:它有相对 import(`../../agentRuntime/pi/providers.js`),
   * 放到别处会解析不到。
   */
  const serveSource = (): string =>
    readFileSync(join(import.meta.dirname, "../../src/platform/host/serve.ts"), "utf8");

  const MUTANT_DIR = join(import.meta.dirname, "../../src/platform/host");
  let mutantSeq = 0;

  /** 把源码按 `mutations` 改坏,写成副本,重新 import,拿回 `decideFailover`。 */
  async function mutatedDecideFailover(
    mutations: Array<[RegExp, string]>,
  ): Promise<typeof import("../../src/platform/host/serve.js").decideFailover> {
    let src = serveSource();
    for (const [re, to] of mutations) {
      expect(src, `变异点没找到(源码已经变了):${re}`).toMatch(re);
      src = src.replace(re, to);
    }
    // ⚠️ **每次用不同的文件名**:模块加载器按路径缓存,同一个路径的第二次
    // import 拿到的可能是**上一次**那份(⇒ 变异 ② 拿到变异 ① 的代码,
    // 而那条断言「恰好」红着 —— 一个看起来很真的假信号)。
    const file = join(MUTANT_DIR, `serve.__mutant__${++mutantSeq}__.ts`);
    writeFileSync(file, src, "utf8");
    try {
      vi.resetModules();
      const mod = (await import(file)) as typeof import("../../src/platform/host/serve.js");
      return mod.decideFailover;
    } finally {
      rmSync(file, { force: true });
    }
  }

  const rateLimit = { kind: "rate_limit" as const, retryable: true, message: RATE_LIMIT_TEXT };
  const quota = { kind: "quota" as const, retryable: false, message: QUOTA_TEXT };
  const base = {
    toolCalls: 0, timedOut: false, aborted: false,
    hasBackup: true, otherTurnRunning: false,
  };

  it("变异 ①:去掉「本回合干过活就不降级」⇒ **降级发生了** ⇒ 真断言必须变红", async () => {
    // 真判据:干过活 ⇒ 不降级。
    expect(decideFailover({ failure: rateLimit, ...base, toolCalls: 1 }).degrade).toBe(false);
    // 改坏:判据去掉 ⇒ 干过活也降级 ⇒ 上面那条断言当场变红。
    const broken = await mutatedDecideFailover([
      [/if \(input\.toolCalls > 0\) \{/, "if (false) {"],
    ]);
    expect(broken({ failure: rateLimit, ...base, toolCalls: 1 }).degrade).toBe(true);
  });

  it("变异 ②:去掉「额度没有不同凭据就不降级」⇒ **同凭据额度也降级了** ⇒ 真断言必须变红", async () => {
    // 真判据:额度 + 无不同凭据 ⇒ 不降级(换了也没用)。
    expect(decideFailover({ failure: quota, ...base }).degrade).toBe(false);
    const broken = await mutatedDecideFailover([
      [/if \(!input\.failure\.retryable && !\(quotaLike && input\.hasDifferentCredential === true\)\) \{/, "if (false) {"],
    ]);
    expect(broken({ failure: quota, ...base }).degrade).toBe(true);
  });

  it("变异 ③:抹掉归属例外(hasDifferentCredential 恒 false)⇒ **不同凭据的额度也不降了** ⇒ 真断言必须变红", async () => {
    // 真判据:额度 + 不同凭据 ⇒ 放行降级。
    expect(decideFailover({ failure: quota, ...base, hasDifferentCredential: true }).degrade).toBe(true);
    const broken = await mutatedDecideFailover([
      [/input\.hasDifferentCredential === true/, "false"],
    ]);
    expect(broken({ failure: quota, ...base, hasDifferentCredential: true }).degrade).toBe(false);
  });

  it("变异 ③:去掉「还有别的回合在跑就不降级」⇒ **误伤别的回合** ⇒ 真断言必须变红", async () => {
    expect(decideFailover({ failure: rateLimit, ...base, otherTurnRunning: true }).degrade).toBe(false);
    const broken = await mutatedDecideFailover([
      [/if \(input\.otherTurnRunning\) \{/, "if (false) {"],
    ]);
    expect(broken({ failure: rateLimit, ...base, otherTurnRunning: true }).degrade).toBe(true);
  });
});

// ══════════════════════════════════════════════════════════════════
// ⑦ 复核补钉:四条**没有断言**的行为(2026-10-22 复核)
// ══════════════════════════════════════════════════════════════════

/**
 * ⚠️ 这一节是**复核阶段补的**,不是写实现时写的。
 *
 * 查法:把实现逐条改坏(变异),看有没有测试变红。**改坏了却全绿** ⇒ 那条
 * 行为**没有断言** —— 代码是对的,但没有钉住它,下次有人改坏它时没人会知道。
 *
 * ⚠️ 其中一条查出来是**假结论**:reviewer 报「去掉 `disposeAllSessions` 之后
 * 42 条全绿」,但它自己的变异**根本没生效**(改的不是承重的那一行)⇒
 * 「全绿」是假的。**所以「没牙」这个结论必须自己重跑一遍、并且先确认变异
 * 真的生效** —— 变异没生效的「全绿」与「真的没牙」长得一模一样。
 */
describe("⑦ 复核补钉:四条没有断言的行为", () => {
  it("M2:provider 故障后重置预算 ⇒ 连「已经播报过」的灯也要灭", () => {
    const db = openPlatformMemoryDb();
    // `dispatch_attempts.project_id` 有外键 ⇒ 先有项目。
    insertProject(db, {
      id: "p1", name: "p1", client: "甲方", goal: "g", status: "active", createdAt: 1,
    });
    bumpAttempt(db, { projectId: "p1", todoKey: "k", targetState: 1, at: 1 });
    // 点亮灯:预算用尽时平台会播报一次(`markAttemptNotified`)。
    markAttemptNotified(db, "p1", "k", 2);
    expect(listAttempts(db, "p1").get("k")?.notifiedAt).toBe(2);
    resetAttempt(db, "p1", "k");
    expect(listAttempts(db, "p1").get("k")?.attempts, "次数归零").toBe(0);
    expect(
      listAttempts(db, "p1").get("k")?.notifiedAt,
      "灯也要灭:灯亮着 = 这条待办已被判定为「叫不醒」⇒ 不会再被派发," +
        "而 `escalate_abandoned_todo` 会据此把活儿换手给 PM",
    ).toBeNull();
    db.close();
  });

  it("M9:降级 ⇒ **旧会话被丢弃**(旧会话绑的是旧模型,继续用就是把请求发到已经限流的那家)", async () => {
    await startHost({ backup: true, maxCascadeRounds: 1 });
    seedProject("w1");
    await host!.dispatchTimer.runNow();
    await until(() => failoverNotices().length > 0);
    const before = h.models.length;
    // 降级之后的下一轮 ⇒ 必须**新建**会话(旧的已被丢弃)⇒ 模型是备用那家的。
    await host!.dispatchTimer.runNow();
    const grew = await until(() => h.models.length > before, 8000);
    expect(
      h.models[h.models.length - 1],
      "降级后新建的会话必须用**新** provider 的模型",
    ).toBe(backupModelLabel());
  });

  it("M10:连续两次 provider 故障 ⇒ **不**切回刚故障过的那家(否则两家来回打)", async () => {
    await startHost({ backup: true, maxCascadeRounds: 1 });
    seedProject("w1");
    await host!.dispatchTimer.runNow();
    await until(() => failoverNotices().length > 0);
    // 第二轮:刚切过去的那家也坏了 ⇒ 没有别的候选。
    await host!.dispatchTimer.runNow();
    // 批次31改期望:第二家也坏 + 无候选 ⇒ 原来记 failed;现在 rate_limit 走
    // **刹车路径**(不记 failed、进退避)。「不切回第一家」的可观察面改成
    // models 数组停在 2(第一家→备用,没有第三次建会话)。
    expect(
      await until(() => failoverNotices().some((c) => c.includes("已暂停")), 8000),
      "第二轮降不了级 ⇒ 进刹车(通知落库)",
    ).toBe(true);
    expect(
      h.models.length,
      "只降级一次:第二家也坏 ⇒ 没有第三次建会话(**不是**切回第一家)",
    ).toBe(2);
    expect(getWork(h.db!, "w1")?.status, "刹车路径不记 failed").not.toBe("failed");
    expect(
      failoverNotices().filter((c) => c.includes("备用 provider")).length,
      "只降级一次",
    ).toBe(1);
  });

  it("降级候选:没有凭据通道的 provider **不**被选中(切过去必然也拿不到 key)", () => {
    const ps = listProviders();
    const noEnv = ps.find((p) => p.models.length > 0 && providerEnvKey(p.id) === undefined);
    const withEnv = ps.find((p) => p.models.length > 0 && providerEnvKey(p.id) !== undefined);
    if (
      noEnv === undefined || withEnv === undefined ||
      noEnv.models[0] === undefined || withEnv.models[0] === undefined
    ) {
      throw new Error("内建 catalog 造不出「有/无凭据通道」这一对现场");
    }
    const cfg = (id: string, p: typeof noEnv): import("../../src/platform/infra/settings.js").ProviderConfig => ({
      id, label: id, provider: p.id, modelId: p.models[0]!.id,
      apiKey: "key-not-used", thinkingLevel: "off",
    });
    const cands = failoverCandidatesOf(
      [cfg("prov_no_env", noEnv), cfg("prov_with_env", withEnv)],
      undefined,
      new Set<string>(),
    );
    expect(
      cands.map((c) => c.id),
      "没有 env 映射的 provider 切过去拿不到 key(凭据只经 env 通道进 SDK)",
    ).toEqual(["prov_with_env"]);
  });
});

// ══════════════════════════════════════════════════════════════════
// ⑨ SDK 自动重试成功 ⇒ 不按 provider 故障处置(2026-11-25 补钉)
// ══════════════════════════════════════════════════════════════════
//
// 2026-10-22 的接线把「出错的回复结束」直接当成这一回合的 provider 故障;而 Pi SDK
// 是先为出错的回复发结束事件、这一轮跑完才重试。于是一次被 SDK 自己救回来的限流
// 也会走故障处置:广播 provider_error、启动刹车、有待用 provider 时白切换并销毁
// 全部会话,而且这一轮被标成失败 ⇒ 待办不销账 ⇒ 下一轮重做一遍。
// 修法在 turn.ts(后面正常结束的回复把 providerError 清掉);这里钉它在两条路径上
// 的**后果**。夹具挑「有备用 provider」—— 那是后果最重的一档,也最容易看出来。

describe("⑨ SDK 自动重试成功 ⇒ 不按 provider 故障处置", () => {
  it("聊天路径:有备用 provider 也不降级、不报 provider_error、不刹车,答复照常落库", async () => {
    await startHost({ backup: true });
    h.recover = true;
    seedProject(null);
    ws!.send(JSON.stringify({ type: "send", conversationId: projectConversationId(host!.booted.deps.db, "p1"), content: "在吗" }));
    await until(() =>
      listSessions(h.db!, "p1").some((s) =>
        listSessionMessages(h.db!, s.id).some((m) => m.kind === "assistant" && m.content.includes("恢复了")),
      ),
    );
    await sleep(30); // 给「晚到一拍」的故障广播留窗口 —— 下面几条断言的是**没有**。

    expect(errorEvents("provider_error"), "被救回来的抖动不是故障").toHaveLength(0);
    expect(errorEvents("turn_failed")).toHaveLength(0);
    expect(failoverNotices(), "不降级、不刹车 ⇒ 没有任何供应商通知").toHaveLength(0);
    // ⚠️ 数的是「有没有用上备用 provider 的模型」,不是会话数:回合一结束排空器会把
    // 项目经理也叫醒(项目零工作项),它会用**同一家** provider 再建一条会话。
    expect(
      h.models.filter((m) => m === backupModelLabel()),
      "没有任何会话用上备用 provider 的模型(= 没有降级)",
    ).toHaveLength(0);
    expect(
      h.turns.filter((t) => t.role === "business_manager").length,
      "业务经理的这一轮只跑了一次(没有因为「失败」被重做)",
    ).toBe(1);
  });

  it("工作路径:工作项不记 failed、不降级,这一轮算它跑完了", async () => {
    await startHost({ backup: true, maxCascadeRounds: 1 });
    h.recover = true;
    seedProject("w1");
    await host!.dispatchTimer.runNow();
    await until(() => h.turns.length === 1);
    await sleep(30);

    expect(getWork(h.db!, "w1")?.status, "没有被拒到底 ⇒ 不是 failed").not.toBe("failed");
    expect(failoverNotices()).toHaveLength(0);
    expect(h.models).toHaveLength(1);
    expect(
      h.db!.prepare(`SELECT COUNT(*) AS n FROM dispatch_events WHERE project_id = 'p1' AND kind = 'work_failed'`).get() as { n: number },
    ).toEqual({ n: 0 });
  });
});
