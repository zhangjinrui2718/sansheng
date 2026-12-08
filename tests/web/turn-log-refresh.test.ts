/**
 * 「他做了什么」:随工具调用刷新 + 未结束的回合被标出来(2026-11-25)· 回归
 *
 * ── 这个机制补的是什么 ──────────────────────────────────────────
 *
 * 轨迹行(`turn_events`)此前在回合收口时整批落库,于是:
 *   ① 回合进行中,成员面板那一块一个字都不长 —— 长回合里只能看实时流,
 *      刷新一下页面就什么都没有了;
 *   ② 断线期间落库的行,重连之后没人去取(WS 没有回放)。
 * 现在工具行每次调用结束就落库,**服务端先写行、后广播 `tool_end`** ——
 * 前端在 `tool_end` 上敲 `turnLogRevision`,成员面板那一块据此重拉;
 * 没收口的回合带 `finished: false`,界面标「未结束」。
 *
 * ── 钉住的四件事 ────────────────────────────────────────────────
 *
 *   ① `tool_end`(且**只有** `tool_end`)敲那一下 —— `tool_start` 不敲:
 *      那时行还没写,拉回来的是旧数据;
 *   ② 本地轮表里有没有那一轮都敲(刷新之后轮表是空的,轨迹照样在长);
 *   ③ 重连对账时**无条件**敲 —— 哪怕运行态读不到(`/live` 为 unavailable);
 *   ④ 界面:没收口的回合有标记,已收口的没有(负样本不许一起亮)。
 *
 * ── 2026-12-06(领域模型重构批 4):这次迁移换了什么键 ─────────────
 * `stores/chat.ts` 拆成三域:`turnLogRevision` 现在在**项目域**
 * (`stores/projects.ts`);敲它的分派在 `stores/events.ts`(`applyEvent` 的导出
 * 函数,不再是 store 上的方法)。闸门也换了一维:只敲「事件的项目 = **打开的
 * 那条对话挂的项目**」的那些(打开哪条对话由 `openFixtureConversation` 摆)。
 * 运行态「读不到」从「`/live` 为 null」变成 `runtime: "unavailable"`(两者
 * 都是 `liveTurnsOfContext` 交出 null 的那条路)。没挂项目的对话的 `/live`
 * 端点(`getIntakeLive`)随「接待会话」一起退场。
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { AgentTurnView, ProjectLiveView, ServerEvent } from "@shared/types/platform";
import { AgentTurnLogBody } from "@/components/members/AgentTurnLog";
import { applyEvent, resyncAfterReconnect } from "../../web/src/stores/events.js";
import { useConversationsStore } from "../../web/src/stores/conversations.js";
import { useProjectsStore } from "../../web/src/stores/projects.js";
import * as api from "@/lib/api";
import { openFixtureConversation, resetStores } from "./_store";

// 重连对账会问运行态(`refreshRunning` / 整页重取走 `@/lib/api`)—— 必须 mock,
// 否则测试会真的去发 HTTP 请求。
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    getProjectLive: vi.fn(),
    getConversationLive: vi.fn(),
    getConversationMessages: vi.fn(),
    listConversations: vi.fn(),
  };
});

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string): string => readFileSync(join(here, "..", "..", rel), "utf8");

/** 只留**可见正文**:去掉标签(属性跟在一起一起走)与 SSR 插的 `<!-- -->`。 */
const visible = (html: string): string =>
  html.replace(/<!-- -->/g, "").replace(/<[^>]*>/g, "");

// ── 夹具 ────────────────────────────────────────────────────────

const P = "p1";
/** 此刻打开的这条对话(挂在 P 上)。事件夹具的 `sessionId` 说的就是它。 */
const C = "s1";

function turnView(over: Partial<AgentTurnView> = {}): AgentTurnView {
  return {
    turnId: "turn_1",
    sessionId: "s1",
    workId: null,
    createdAt: 1_700_000_000_000,
    finished: true,
    events: [
      { seq: 1, kind: "tool", tool: "board_list", argsSummary: "{}", resultSummary: "3 条工件", isError: false, durationMs: 12 },
    ],
    ...over,
  };
}

const liveNobodyRunning = (): ProjectLiveView => ({
  projectId: P,
  at: 1_700_000_000_000,
  runtime: "host",
  dispatch: { intervalMs: 10_000, lastRunAgeMs: 1_000, draining: false },
  runningTurns: 0,
  openWorks: 0,
  pendingQuestions: 0,
  agents: [],
});

const toolEnd = (projectId: string): ServerEvent => ({
  type: "tool_end", projectId, sessionId: C, messageId: "m-ghost",
  tool: { id: "t1", name: "board_list", result: { content: [] }, isError: false },
});

const rev = (): number => useProjectsStore.getState().turnLogRevision;

beforeEach(() => {
  vi.mocked(api.getProjectLive).mockReset();
  vi.mocked(api.getConversationLive).mockReset();
  vi.mocked(api.getConversationMessages).mockReset();
  vi.mocked(api.listConversations).mockReset();
  // 重连对账收尾的整页重取 / 历史重拉(void 发起,不 await)—— 给它们合法的空答,
  // 免得这些「顺手」的取回把无关的失败带进用例。
  vi.mocked(api.getConversationMessages).mockResolvedValue({
    conversation: { id: C, kind: "project", projectId: P, archivedAt: null, title: null },
    messages: [],
    more: false,
  });
  vi.mocked(api.listConversations).mockResolvedValue([]);
  resetStores();
  openFixtureConversation({ id: C, projectId: P });
  // ⚠️ 轮表**故意是空的**(openFixtureConversation 清掉了它):「刷新页面之后」
  // 就是这个形状 —— 轨迹照样要能长。
});

// ── ① ② ③ store ────────────────────────────────────────────────

describe("turnLogRevision · 什么时候敲这一下", () => {
  it("① 正样本:`tool_end` 敲一下 —— 本地轮表里**没有**那一轮也敲(刷新之后就是这种形状)", () => {
    applyEvent(toolEnd(P));
    expect(rev()).toBe(1);
    // 轮表没被这次事件建出一轮来(找不到就丢 —— 那条纪律没变;表本身在对话域)。
    expect(useConversationsStore.getState().inFlight).toEqual({});
  });

  it("① 负样本:`tool_start` **不**敲 —— 那时行还没写,拉回来的是旧数据", () => {
    applyEvent({
      type: "tool_start", projectId: P, sessionId: C, messageId: "m-ghost",
      agentId: "wk", tool: { id: "t1", name: "board_list", args: {} },
    });
    expect(rev()).toBe(0);
  });

  it("① 负样本:别的项目的 `tool_end` 不敲 —— 成员面板只显示当前项目的人", () => {
    applyEvent(toolEnd("p-other"));
    expect(rev()).toBe(0);
  });

  it("③ 重连对账时敲一下 —— 运行态**读不到**(`runtime: \"unavailable\"`)也照敲:轨迹是库里的行", async () => {
    vi.mocked(api.getProjectLive).mockResolvedValue({
      live: { ...liveNobodyRunning(), runtime: "unavailable" },
    });
    await resyncAfterReconnect();
    expect(rev()).toBe(1);
  });

  it("③ 重连对账时敲一下 —— 没有过期轮(运行态答了、但没有要收的轮)也照敲", async () => {
    vi.mocked(api.getProjectLive).mockResolvedValue({ live: liveNobodyRunning() });
    await resyncAfterReconnect();
    expect(rev()).toBe(1);
  });
});

// ── 接线哨兵(源码级)───────────────────────────────────────────

describe("接线 · 取数钩子读的是这一位", () => {
  it("`useAgentTurnEvents` 的依赖里有 `turnLogRevision` —— 没有它,敲了也没人重拉", () => {
    const src = read("web/src/lib/data.ts");
    const fn = src.slice(src.indexOf("export function useAgentTurnEvents"));
    const body = fn.slice(0, fn.indexOf("\n}\n"));
    expect(body).toContain("s.turnLogRevision");
    expect(body).toMatch(/\[projectId, agentId, revision, turnLogRevision\]/);
  });

  it("事件分派在 `tool_end` 分支里**先敲再判轮表**(顺序写反 = 刷新之后永远不敲)", () => {
    const src = read("web/src/stores/events.ts");
    const branch = src.slice(src.indexOf('case "tool_end": {'), src.indexOf('case "message_end": {'));
    const bumpAt = branch.indexOf("turnLogRevision:");
    const earlyReturnAt = branch.indexOf("if (!cur) return;");
    expect(bumpAt).toBeGreaterThan(-1);
    // `if (cur === undefined) return;` 的等价写法也算 —— 判的是「敲」在「提前返回」之前。
    expect(bumpAt).toBeLessThan(earlyReturnAt);
  });
});

// ── ④ 界面 ──────────────────────────────────────────────────────

describe("AgentTurnLogBody · 这一轮属于哪条工作项(2026-12-08,企业级打磨 P7)", () => {
  const renderWith = (workTitleOf?: (id: string) => string | null): string =>
    renderToStaticMarkup(
      createElement(AgentTurnLogBody, {
        agentName: "研究员",
        turns: [
          turnView({ turnId: "t_known", workId: "w1" }),
          turnView({ turnId: "t_untitled", workId: "w_no_title" }),
          turnView({ turnId: "t_none", workId: null }),
        ],
        loading: false,
        error: null,
        workTitleOf,
      }),
    );

  it("查得到标题就写标题;查不到才退回编号;不属于任何工作项的明说", () => {
    const text = visible(renderWith((id) => (id === "w1" ? "把导出接口写完" : null)));
    expect(text).toContain("工作项:把导出接口写完");
    expect(text, "查得到标题时不再出现编号").not.toContain("工作项:w1");
    expect(text).toContain("工作项:w_no_title");
    expect(text).toContain("不属于任何工作项");
  });

  it("不传查标题的函数 ⇒ 一律写编号(查不到就不编一个标题)", () => {
    const text = visible(renderWith());
    expect(text).toContain("工作项:w1");
    expect(text).not.toContain("把导出接口写完");
  });
});

describe("AgentTurnLogBody · 未结束的回合被标出来", () => {
  function render(turns: readonly AgentTurnView[]): string {
    return renderToStaticMarkup(
      createElement(AgentTurnLogBody, { agentName: "研究员", turns, loading: false, error: null }),
    );
  }

  it("④ 正样本:没收口的回合带「未结束」,折叠标题里也计数(默认收起也要看得出有回合在长)", () => {
    const text = visible(render([
      turnView({ turnId: "turn_open", finished: false }),
      turnView({ turnId: "turn_done", finished: true }),
    ]));
    expect(text).toContain("未结束");
    expect(text).toContain("1 个未结束");
    expect(text).toContain("记录会继续增加");
  });

  it("④ 负样本:全部已收口 ⇒ 没有标记、没有说明行(「未结束」不许常亮)", () => {
    const text = visible(render([turnView(), turnView({ turnId: "turn_2" })]));
    expect(text).not.toContain("未结束");
    expect(text).not.toContain("行会继续增加");
  });

  it("说明行不许把「未收口」说成「还在跑」—— 读面分不开它与「进程中途退出」", () => {
    const text = visible(render([turnView({ finished: false })]));
    // 正着说:这一行必须给出那两句实话。只列禁用词挡不住换一种说法 ——
    // 变异把它改成「这一轮还在跑。」时,旧的写法(只禁「正在跑」「进行中」)没有红。
    expect(text).toContain("记录会继续增加");
    expect(text).toContain("服务中途退出过");
    expect(text).not.toMatch(/还在跑|正在跑|仍在跑|进行中/);
  });
});
