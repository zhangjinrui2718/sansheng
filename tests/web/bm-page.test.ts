/**
 * 业务经理那条流 · 对话页(批 1.2 界面这一半,2026-12-05)
 *
 * 业务经理独立于项目:与他的对话是**一条**跨项目的流,项目是一份列表。这一份钉的是
 * 那一页多出来的判断与接线:
 *
 *   ① 跨项目的表态怎么来(`bmActionRowsOf` / `bmStreamFactsOf`):逐个项目过一遍既有判据,
 *      外面只加一个项目名 —— 「什么算在等你」仍然只有 entities/streamCards.ts 一处;
 *   ② 塌缩事实落在**已加载的那段**里(`factsInWindow`):流是分页的,更早的事实不许堆到顶上;
 *   ③ 每一段消息属于哪个项目、哪条线(`streamGroupLabel`);
 *   ④ 这句话发给谁(`chatTargetOf`):地址点名了项目 ⇒ 说话对象必须是它;
 *   ⑤ 两层都按范围筛(`turnsInScope`)、每一轮按自己的坐标取上下文(`partitionTurns` 的 ctxFor);
 *   ⑥ 渲染与接线(行动区带项目名、段小标题、「看全部」恒在、「没收到回执」看得见 …)。
 *
 * store 那一半(取回 / 合并 / 回执 / 重连对账)在 tests/web/bm-stream.test.ts;
 * 服务端那一半在 tests/platform/bm-read-faces.test.ts。
 * 变异自检:.probe/mutation-bm-page.py(每条点名这里的一条测试)。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type {
  BmProjectActions,
  ClientQuestionView,
  Turn,
  WorkView,
} from "../../shared/types/platform";
import type { StreamFact } from "../../web/src/entities/streamCards";
import {
  actionRowKey,
  bmActionRowsOf,
  bmStreamFactsOf,
  chatTargetOf,
  factsInWindow,
  streamGroupLabel,
  targetSpeaks,
  turnsInScope,
} from "../../web/src/entities/bmStream";
import { channelContextOf, partitionTurns } from "../../web/src/lib/data";
import { targetPlaceholderOf } from "../../web/src/features/chat/ChatSurface";
import { ConversationStream } from "../../web/src/features/chat/MessageList";
import { StreamFactView } from "../../web/src/features/chat/StreamFacts";
import { ActionRail } from "../../web/src/features/chat/ActionRail";

const WEB_SRC = join(process.cwd(), "web/src");
/** 与 stream-cards 同一把尺:剥注释后判 —— 判据那句话本身就写在注释里,不剥等于自己判红。 */
const source = (rel: string): string =>
  readFileSync(join(WEB_SRC, rel), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

// ── 夹具 ──────────────────────────────────────────────────────────

const question = (over: Partial<ClientQuestionView> = {}): ClientQuestionView => ({
  id: "q_1",
  projectId: "p1",
  projectName: "美股量化平台",
  question: "现金账户档位选哪个?",
  options: ["PDT 档", "现金档"],
  lean: "建议现金档",
  intent: null,
  askedByAgentId: "a_bm",
  askedByName: "三生",
  createdAt: 1_700_000_200_000,
  status: "open",
  ...over,
});

const work = (over: Partial<WorkView> = {}): WorkView =>
  ({
    id: "w_1",
    projectId: "p1",
    parentWorkId: null,
    title: "拆解出来的活",
    goal: "g",
    status: "open",
    assigneeAgentId: "a_wk",
    assigneeName: "研究员",
    priority: 3,
    createdAt: 1_700_000_150_000,
    updatedAt: 1_700_000_150_000,
    dependsOn: [],
    confirmedAt: null,
    ...over,
  }) as WorkView;

const actionsOf = (over: Partial<BmProjectActions> = {}): BmProjectActions => ({
  projectId: "p1",
  projectName: "美股量化平台",
  status: "active",
  unconfirmedCount: 0,
  awaitingAcceptance: [],
  recentDeliveryVerdicts: [],
  questions: [],
  closedProjectQuestions: [],
  answered: [],
  unconfirmedWorks: [],
  confirmedWorks: [],
  ...over,
});

const turn = (id: string, over: Partial<Turn> = {}): Turn =>
  ({
    id,
    projectId: "p1",
    sessionId: "s_main",
    role: "user",
    blocks: [{ kind: "text", text: `消息 ${id}` }],
    startedAt: 1_700_000_000_000,
    agentId: null,
    origin: { source: "unknown" },
    ...over,
  }) as Turn;

const T0 = 1_700_000_000_000;

// ── ① 跨项目的表态 ─────────────────────────────────────────────────

describe("bmActionRowsOf · 行动区跨项目", () => {
  const both = [
    actionsOf({
      questions: [question({ id: "q_late", createdAt: T0 + 500 })],
      awaitingAcceptance: [
        { artifactId: "art_a", title: "风控方案", deliveredAt: T0 + 900, deliverableType: "html_report" },
      ],
    }),
    actionsOf({
      projectId: "p2",
      projectName: "GMSR 攻略",
      questions: [question({ id: "q_early", projectId: "p2", createdAt: T0 + 100 })],
    }),
  ];

  it("两个项目各有在等你 ⇒ 都出,各带自己的项目名", () => {
    const rows = bmActionRowsOf(both, null, false, null);
    expect(rows.map((r) => r.projectName)).toEqual(["GMSR 攻略", "美股量化平台", "美股量化平台"]);
    expect(rows.map((r) => r.item.type)).toEqual(["question", "question", "acceptance"]);
  });

  it("按锚定时刻排:最早等你的在最上(不分项目先后)", () => {
    const rows = bmActionRowsOf(both, null, false, null);
    expect(rows.map((r) => r.item.at)).toEqual([T0 + 100, T0 + 500, T0 + 900]);
  });

  it("只看一个项目 ⇒ 只出那个项目的(行动区的范围跟着那条流走)", () => {
    const rows = bmActionRowsOf(both, "p2", false, null);
    expect(rows.map((r) => r.projectId)).toEqual(["p2"]);
    expect(rows[0]?.item.type).toBe("question");
    expect(bmActionRowsOf(both, "p_none", false, null)).toEqual([]);
  });

  it("加载中 / 读失败 ⇒ 不出假行动项(「读不到」由行动区那一行说,不在这里编)", () => {
    expect(bmActionRowsOf(both, null, true, null).length).toBe(3); // 旧行在手 ⇒ 照常出项,不闪
    const failed = bmActionRowsOf([actionsOf({ questions: [question()] })], null, false, "boom");
    // 判据只看「行在不在手」:读失败而旧行还在 ⇒ 照常出;一行都不在 ⇒ 不出
    expect(failed.length).toBe(1);
    expect(bmActionRowsOf([], null, true, "boom")).toEqual([]);
  });

  it("已收口项目的提问只数不渲染(既有判据原样继承)", () => {
    const closed = actionsOf({
      status: "done",
      closedProjectQuestions: [question()],
    });
    expect(bmActionRowsOf([closed], null, false, null)).toEqual([]);
  });

  it("「确认开工」:开关是服务端计数;锚 = 最新一条未确认工作项的产生时刻", () => {
    const p = actionsOf({
      unconfirmedCount: 2,
      unconfirmedWorks: [work({ id: "w_a", createdAt: T0 + 10 }), work({ id: "w_b", createdAt: T0 + 30 })],
    });
    const rows = bmActionRowsOf([p], null, false, null);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.item).toMatchObject({ type: "confirm", at: T0 + 30, count: 2 });
    // 计数说 0 ⇒ 一条都不出,哪怕清单里有没确认的(服务端计数是总开关)
    expect(bmActionRowsOf([{ ...p, unconfirmedCount: 0 }], null, false, null)).toEqual([]);
  });

  it("行动区的 key 带项目 id:两个项目各有一条「确认开工」也不撞", () => {
    const confirmOf = (projectId: string): BmProjectActions =>
      actionsOf({
        projectId,
        unconfirmedCount: 1,
        unconfirmedWorks: [work({ projectId })],
      });
    const rows = bmActionRowsOf([confirmOf("p1"), confirmOf("p2")], null, false, null);
    const keys = rows.map(actionRowKey);
    expect(keys).toEqual(["p1:plan", "p2:plan"]);
  });
});

describe("bmStreamFactsOf · 塌缩事实跨项目", () => {
  const list = [
    actionsOf({
      answered: [
        { id: "q_1", projectId: "p1", question: "档位选哪个?", answeredAt: T0 + 100, consumedAt: null, decisionArtifactId: null },
      ],
      confirmedWorks: [
        { id: "w_1", confirmedAt: T0 + 200, createdAt: T0 + 10, status: "open" },
        { id: "w_2", confirmedAt: T0 + 200, createdAt: T0 + 20, status: "open" },
      ],
    }),
    actionsOf({
      projectId: "p2",
      projectName: "GMSR 攻略",
      recentDeliveryVerdicts: [
        { artifactId: "art_0", title: "船长攻略", verdict: "accept", note: null, at: T0 + 50 },
      ],
    }),
  ];

  it("看全部对话:每条事实带项目名(它可能落在别的项目的两句话之间)", () => {
    const facts = bmStreamFactsOf(list, null, false, null);
    expect(facts.map((f) => f.scope)).toEqual(["GMSR 攻略", "美股量化平台", "美股量化平台"]);
    expect(facts.map((f) => f.at)).toEqual([T0 + 50, T0 + 100, T0 + 200]);
  });

  it("只看一个项目:不带项目名(页面头部已经写着),也只出那个项目的", () => {
    const facts = bmStreamFactsOf(list, "p2", false, null);
    expect(facts).toHaveLength(1);
    expect(facts[0]?.scope).toBeUndefined();
  });

  it("「已确认开工」按批次:同一毫秒确认的两条算一次", () => {
    const facts = bmStreamFactsOf([list[0]!], "p1", false, null);
    expect(facts.filter((f) => f.kind === "plan-confirmed")).toEqual([
      { kind: "plan-confirmed", at: T0 + 200, count: 2 },
    ]);
  });
});

// ── ② 事实落在已加载的那段里 ───────────────────────────────────────

describe("factsInWindow · 流是分页的", () => {
  const fact = (at: number): StreamFact => ({ kind: "plan-confirmed", at, count: 1 });
  const facts = [fact(T0 - 5_000), fact(T0 - 1), fact(T0), fact(T0 + 800), fact(T0 + 99_999)];

  it("比手上最旧那条消息还早的裁掉(否则几十条旧事实堆到流的顶上)", () => {
    expect(factsInWindow(facts, { oldestAt: T0, more: true }).map((f) => f.at)).toEqual([
      T0,
      T0 + 800,
      T0 + 99_999,
    ]);
  });

  it("只裁早的那一头:比最新消息还晚的事实是刚发生的事,照常显示", () => {
    const kept = factsInWindow(facts, { oldestAt: T0, more: true });
    expect(kept.some((f) => f.at === T0 + 99_999)).toBe(true);
  });

  it("翻到头了(整段历史都在手上)⇒ 一条都不裁", () => {
    expect(factsInWindow(facts, { oldestAt: T0, more: false })).toHaveLength(facts.length);
  });

  it("手上一条已落库的消息都没有 ⇒ 没有可比的坐标,不出事实", () => {
    expect(factsInWindow(facts, { oldestAt: null, more: true })).toEqual([]);
    // 但翻到头 + 空:整段历史就这么多,照常出
    expect(factsInWindow(facts, { oldestAt: null, more: false })).toHaveLength(facts.length);
  });
});

// ── ③ 段小标题 ─────────────────────────────────────────────────────

describe("streamGroupLabel · 这一段属于哪个项目、哪条线", () => {
  const nameOf = (id: string) => (id === "p1" ? "美股量化平台" : null);
  const label = (
    projectId: string | null,
    meta: { kind: "project" | "delivery"; label: string } | undefined,
    filter: string | null,
  ): string | null => streamGroupLabel({ projectId, meta, projectNameOf: nameOf, filter });

  it("接待的那一段 ⇒「谈新项目」", () => {
    expect(label(null, undefined, null)).toBe("谈新项目");
  });

  it("看全部:主对话标项目名;别的线标「项目名 · 线名」", () => {
    expect(label("p1", { kind: "project", label: "主对话" }, null)).toBe("美股量化平台");
    expect(label("p1", { kind: "delivery", label: "风控方案 · 交付" }, null)).toBe(
      "美股量化平台 · 风控方案 · 交付",
    );
  });

  it("只看一个项目:主对话不标(常态不上屏);别的线只标线名", () => {
    expect(label("p1", { kind: "project", label: "主对话" }, "p1")).toBeNull();
    expect(label("p1", { kind: "delivery", label: "风控方案 · 交付" }, "p1")).toBe("风控方案 · 交付");
  });

  it("还不知道是哪条线(刚出生的会话)⇒ 只标得出项目名,不编线名", () => {
    expect(label("p1", undefined, null)).toBe("美股量化平台");
    expect(label("p1", undefined, "p1")).toBeNull();
  });

  it("项目名还没到 ⇒「项目」兜底,不显示 id", () => {
    expect(label("p9", { kind: "project", label: "主对话" }, null)).toBe("项目");
  });
});

// ── ④ 这句话发给谁 ─────────────────────────────────────────────────

describe("chatTargetOf · 说话对象", () => {
  const nameOf = (id: string) => (id === "p1" ? "美股量化平台" : null);
  const target = (over: Partial<Parameters<typeof chatTargetOf>[0]>) =>
    chatTargetOf({
      filterId: null,
      filterKnown: null,
      listUnreadable: false,
      projectId: null,
      intakeActive: false,
      projectNameOf: nameOf,
      ...over,
    });

  it("地址没点名项目:接待 / 某个项目 / 首屏还没决定", () => {
    expect(target({ intakeActive: true })).toEqual({ kind: "intake" });
    expect(target({ projectId: "p1" })).toEqual({ kind: "project", projectId: "p1", projectName: "美股量化平台" });
    expect(target({})).toEqual({ kind: "undecided" });
    // 项目列表还没到 ⇒ 名字先用 id(不编一个名字)
    expect(target({ projectId: "p9" })).toEqual({ kind: "project", projectId: "p9", projectName: "p9" });
  });

  it("地址点名了项目、说话对象正是它 ⇒ 就是它", () => {
    expect(target({ filterId: "p1", filterKnown: true, projectId: "p1" })).toEqual({
      kind: "project",
      projectId: "p1",
      projectName: "美股量化平台",
    });
  });

  it("⚠️ 地址点名了项目、而说话对象还不是它(接待 / 别的项目)⇒ switching —— 不许把话发给别处", () => {
    expect(target({ filterId: "p1", filterKnown: true, intakeActive: true })).toEqual({
      kind: "switching",
      projectId: "p1",
    });
    expect(target({ filterId: "p1", filterKnown: true, projectId: "p2" })).toEqual({
      kind: "switching",
      projectId: "p1",
    });
  });

  it("列表读到了、里面没有它 ⇒ missing(指向空气的地址)", () => {
    expect(target({ filterId: "p_x", filterKnown: false, projectId: "p1" })).toEqual({
      kind: "missing",
      projectId: "p_x",
    });
  });

  it("⚠️ 列表还没到 ⇒ 只说「在切」,不说「不存在」(读不到 ≠ 不存在)", () => {
    expect(target({ filterId: "p_x", filterKnown: null, listUnreadable: false })).toEqual({
      kind: "switching",
      projectId: "p_x",
    });
  });

  it("列表读不到 ⇒ unreadable(判不了在不在列表里)", () => {
    expect(target({ filterId: "p_x", filterKnown: null, listUnreadable: true })).toEqual({
      kind: "unreadable",
      projectId: "p_x",
    });
  });

  it("targetSpeaks:只有「接待」与「某个项目」两档能发", () => {
    expect(targetSpeaks({ kind: "intake" })).toBe(true);
    expect(targetSpeaks({ kind: "project", projectId: "p1", projectName: "x" })).toBe(true);
    for (const t of [
      { kind: "undecided" } as const,
      { kind: "switching", projectId: "p1" } as const,
      { kind: "missing", projectId: "p1" } as const,
      { kind: "unreadable", projectId: "p1" } as const,
    ]) {
      expect(targetSpeaks(t)).toBe(false);
    }
  });

  it("发不了的那四档各有各的占位(互不相同,且没有一档写「先选上下文」)", () => {
    const texts = [
      target({ filterId: "p1", filterKnown: null }),
      target({ filterId: "p1", filterKnown: false }),
      target({ filterId: "p1", filterKnown: null, listUnreadable: true }),
      target({}),
    ].map(targetPlaceholderOf);
    expect(new Set(texts).size).toBe(4);
    for (const t of texts) expect(t).not.toContain("先选上下文");
    expect(targetPlaceholderOf({ kind: "missing", projectId: "p1" })).toContain("看全部");
    expect(targetPlaceholderOf({ kind: "unreadable", projectId: "p1" })).toContain("读不到");
  });
});

// ── ⑤ 两层都按范围筛;每一轮按自己的坐标取上下文 ─────────────────────

describe("turnsInScope · 本地那一层按范围筛", () => {
  const turns = [turn("a", { projectId: null }), turn("b", { projectId: "p1" }), turn("c", { projectId: "p2" })];

  it("不筛(看全部):接待与全部项目都在", () => {
    expect(turnsInScope(turns, null).map((t) => t.id)).toEqual(["a", "b", "c"]);
  });

  it("只看一个项目:只留它的(接待的那一段也不留)", () => {
    expect(turnsInScope(turns, "p2").map((t) => t.id)).toEqual(["c"]);
    expect(turnsInScope(turns, "p1").map((t) => t.id)).toEqual(["b"]);
  });
});

describe("partitionTurns · 一条流里两种上下文", () => {
  // 角色不在目录里 + 封套没到 ⇒ 走回退判据:接待里判甲方通道,项目里 fail-closed。
  const unknown = (id: string, projectId: string | null): Turn =>
    turn(id, { projectId, agentId: "a_x", role: "assistant" });
  const base = { agents: [], roles: [], ready: true } as const;
  const intakeCtx = channelContextOf({ ...base, intake: true });
  const projectCtx = channelContextOf({ ...base, intake: false });
  const mixed = [unknown("i", null), unknown("p", "p1")];

  it("按轮选上下文:接待那段判甲方通道,项目那段 fail-closed 判内部", () => {
    const r = partitionTurns(mixed, projectCtx, (t) => (t.projectId === null ? intakeCtx : projectCtx));
    expect(r.timeline.map((t) => t.turn.id)).toEqual(["i"]);
    expect(r.hidden).toBe(1);
  });

  it("不给 ctxFor ⇒ 全部用同一份 ctx(旧行为一个字没变)", () => {
    const byIntake = partitionTurns(mixed, intakeCtx);
    expect(byIntake.timeline).toHaveLength(2);
    const byProject = partitionTurns(mixed, projectCtx);
    expect(byProject.timeline).toHaveLength(0);
    expect(byProject.hidden).toBe(2);
  });
});

// ── ⑥ 渲染 ─────────────────────────────────────────────────────────

describe("ConversationStream · 段小标题", () => {
  const groupOf = (t: { projectId: string | null }) => t.projectId;
  const history = [
    { kind: "turn" as const, at: T0, turn: turn("a", { projectId: "p1" }) },
    { kind: "turn" as const, at: T0 + 1, turn: turn("b", { projectId: "p1" }) },
    { kind: "turn" as const, at: T0 + 2, turn: turn("c", { projectId: "p2" }) },
  ];
  const render = (group: ((t: Turn) => string | null) | undefined, streaming: Turn[] = []) =>
    renderToStaticMarkup(
      createElement(ConversationStream, { history, streaming: streaming.map((turn) => ({ turn, channel: "client" as const })), hiddenNote: null, ...(group === undefined ? {} : { groupOf: group }) }),
    );
  const headings = (html: string): string[] => [...html.matchAll(/data-role="stream-group"[^>]*>.*?<span class="ss-stream-group-label">(.*?)<\/span>/g)].map((m) => m[1] ?? "");

  it("组变了才插一行小标题(同组的几句只在最前面标一次)", () => {
    expect(headings(render(groupOf))).toEqual(["p1", "p2"]);
  });

  it("不分组(没给 groupOf)⇒ 一行小标题都没有", () => {
    expect(headings(render(undefined))).toEqual([]);
  });

  it("只看一个项目时的主对话不标(null),也不打断上一组", () => {
    const labels = new Map<string, string | null>([["a", "p1"], ["b", null], ["c", null]]);
    expect(headings(render((t) => labels.get(t.id) ?? null))).toEqual(["p1"]);
  });

  it("在飞的轮接着在飞的组:同组不重复标,换组照标", () => {
    expect(headings(render(groupOf, [turn("d", { projectId: "p2" }), turn("e", { projectId: "p1" })]))).toEqual([
      "p1",
      "p2",
      "p1",
    ]);
  });
});

describe("StreamFactView · 带项目名", () => {
  const fact: StreamFact = { kind: "plan-confirmed", at: T0, count: 3 };

  it("带 scope(看全部对话)⇒ 渲染项目名", () => {
    const html = renderToStaticMarkup(createElement(StreamFactView, { fact: { ...fact, scope: "GMSR 攻略" } }));
    expect(html).toContain('data-role="stream-fact-scope"');
    expect(html).toContain("GMSR 攻略");
    expect(html).toContain("已确认开工 · 3 条");
  });

  it("不带 scope(只看一个项目)⇒ 不渲染空的标签", () => {
    const html = renderToStaticMarkup(createElement(StreamFactView, { fact }));
    expect(html).not.toContain("stream-fact-scope");
  });
});

describe("ActionRail · 跨项目的行", () => {
  const rows = bmActionRowsOf(
    [
      actionsOf({ unconfirmedCount: 1, unconfirmedWorks: [work()] }),
      actionsOf({ projectId: "p2", projectName: "GMSR 攻略", unconfirmedCount: 1, unconfirmedWorks: [work({ projectId: "p2" })] }),
    ],
    null,
    false,
    null,
  );
  const render = (showProject: boolean): string =>
    renderToStaticMarkup(createElement(ActionRail, { actions: rows, unavailable: null, plans: new Map(), showProject }));

  it("看全部对话:每行标项目名,点它 = 只看那个项目的对话", () => {
    const html = render(true);
    expect(html).toContain("美股量化平台");
    expect(html).toContain("GMSR 攻略");
    expect(html).toContain('href="#/chat?project=p1"');
    expect(html).toContain('href="#/chat?project=p2"');
    // 两个项目各一条「确认开工」—— 都在(行 key 不撞)
    expect(html.match(/data-action-type="confirm"/g)).toHaveLength(2);
  });

  it("只看一个项目:不标项目名(页面头部已经写着)", () => {
    const html = render(false);
    expect(html).not.toContain("ss-action-project");
    expect(html).toContain("确认开工");
  });
});

// ── ⑦ 接线(源码级)────────────────────────────────────────────────

describe("接线 · 对话页", () => {
  const chat = source("features/chat/ChatSurface.tsx");
  const list = source("features/chat/MessageList.tsx");

  it("进页面 / 换范围就取那条流;范围从地址来,由 App 交给它(页面自己不改地址)", () => {
    expect(chat).toContain("void loadBmStream(filterId);");
    // layout effect:换范围时先清掉上一个范围的那一份再上屏(异步 effect 会同屏一帧)
    expect(chat).toMatch(/useLayoutEffect\(\(\) => \{\s*void loadBmStream\(filterId\);\s*\}, \[filterId, loadBmStream\]\);/);
    expect(chat).not.toContain("setParam(");
    expect(chat).toMatch(/<MessageList\s+facts=\{facts\}\s+filter=\{filterId\}\s*\/>/);
  });

  it("事实只留已加载的那段;行动区跟着范围走(看全部才标项目名)", () => {
    expect(chat).toMatch(/factsInWindow\(allFacts, \{ oldestAt: stream\.oldest\?\.at \?\? null, more: stream\.more \}\)/);
    expect(chat).toContain("showProject={filterId === null}");
  });

  it("⚠️ 带地址时不渲染「发给谁」的选择(说话对象锁定为地址点名的项目)", () => {
    expect(chat).toMatch(/\{filterId !== null \? \(\s*<span className="ss-bm-target-name"[\s\S]*?<\/span>\s*\) : \(\s*<>\s*<select/);
  });

  it("⚠️ 只要地址点名了项目就有「看全部」(找不到那个项目时它正是出路)", () => {
    expect(chat).toMatch(/\{filterId !== null && \(\s*<button[\s\S]*?data-role="bm-scope-all"/);
    expect(chat).not.toMatch(/filterId !== null && filterProject !== null/);
  });

  it("「没收到送达回执」看得见(那句话乐观上屏了,回执一直没来)", () => {
    expect(chat).toContain('transportError.code === "send_unconfirmed"');
    expect(chat).toContain('data-role="send-failed"');
  });

  it("⚠️ 对话页撑满页卡高度 —— 只有消息列表滚动(输入区与行动区不许被消息挤出视口)", () => {
    // 真机走查抓到(2026-12-05):V2 外壳把每一页包在一层整页滚动的容器里(App.tsx 的 page()),
    // 对话页的根节点如果不定高,就被消息撑到一万多像素高 —— 输入区与行动区落到视口之外,
    // 而页面卡是 overflow: hidden ⇒ 说不了话、表不了态(master 上选一个有历史的项目同样如此)。
    // 测试量不了布局,钉的是那一行写法;真浏览器里的核对记在 AGENTS.md。
    expect(chat).toContain(
      '<section className="sansheng-card overflow-hidden flex flex-col" style={{ minHeight: 0, height: "100%" }}>',
    );
  });

  it("范围标题:看全部 =「全部对话」", () => {
    expect(chat).toMatch(/filterId === null\s*\?\s*"全部对话"/);
  });

  it("MessageList:两层都按范围筛(已落库 + 本地 / 在飞)", () => {
    expect(list.match(/turnsInScope\(/g)).toHaveLength(2);
    expect(list).toMatch(/turnsInScope\(held, filter\)/);
    expect(list).toMatch(/turnsInScope\(inFlightAll, filter\)/);
  });

  it("MessageList:每一轮按自己的坐标取上下文(接待 / 项目两种)", () => {
    expect(list).toMatch(/partitionTurns\(turns, projectCtx, ctxFor\)/);
    expect(list).toMatch(/partitionTurns\(streaming, projectCtx, ctxFor\)/);
    expect(list).toContain("turn.projectId === null ? intakeCtx : projectCtx");
  });

  it("MessageList:三态 —— 还没取回过不许显示空态,读不到要说读不到并给重试", () => {
    expect(list).toMatch(/if \(nothing && !stream\.loaded\) \{\s*return stream\.error === null \? \(\s*<StreamStatus text="加载中…" \/>/);
    expect(list).toContain("text={`对话读不到:${stream.error}`}");
    // ⚠️ 开关要与那一块**绑在一起**判:只查标记在不在的话,把开关改成恒假它照样绿
    // (变异自检 M9 第一轮就是这么漏网的 —— 漏网是判据弱,不是变异弱)。
    expect(list).toMatch(/\{stream\.error !== null && \(\s*<div className="flex items-center justify-center gap-2 ss-note" data-role="stream-stale">/);
    expect(list).toContain("最新的消息没取到:");
  });

  it("MessageList:往回翻的按钮只在还有更早的时候出现,走 store 的游标", () => {
    expect(list).toMatch(/\{stream\.more && \([\s\S]*?data-role="load-older"[\s\S]*?onClick=\{\(\) => void loadOlder\(\)\}/);
    expect(list).toContain('disabled={stream.loadingMore}');
  });

  it("⚠️ MessageList:换范围时滚动归零不依赖容器(上滚着切项目也要落到新范围的底部)", () => {
    expect(list).toMatch(/apply\(\{\s*kind: "reset",\s*metrics: el === null \? \{ scrollTop: 0, clientHeight: 0, scrollHeight: 0 \} : metricsOf\(el\),\s*\}\);\s*if \(el !== null\) doScroll\(scrollBehaviorFor\("reset"\)\);/);
    expect(list).toMatch(/\}, \[filter, apply, doScroll\]\);/);
  });

  it("MessageList:往回翻出来的一页插在视口上方,滚动位置顺移(浏览器自带的锚定关掉)", () => {
    expect(list).toContain('overflowAnchor: "none"');
    expect(list).toContain("oldest < lastOldestRef.current &&");
    expect(list).toContain("el.scrollTop += grew;");
  });
});

describe("接线 · 外壳", () => {
  it("App:范围读地址,「看全部 / 只看这个项目」改地址;去某个项目的对话 = 带项目坐标", () => {
    const app = source("App.tsx");
    expect(app).toContain('const chatFilter = paramOf(loc, "project");');
    expect(app).toMatch(/<ChatSurface\s+filter=\{chatFilter\}\s+onScope=\{\(projectId\) => setParam\("project", projectId\)\}/);
    expect(app).toContain('navigate(toRoute("chat", { project: projectId }))');
    expect(app).toContain("void startIntake();");
    expect(app).toContain("onOpenChat={openChat}");
  });

  it("Sidebar:导航「对话」改名「业务经理」+ 徽标(所有项目里等你答 / 验收的总数)", () => {
    const sb = source("app/Sidebar.tsx");
    expect(sb).toContain('{ route: "chat", label: "业务经理", icon: <IconChat /> },');
    expect(sb).toMatch(/t\.route === "chat" && waiting > 0 && \(\s*<span className="ss-nav-badge" data-role="nav-bm-badge">/);
    // 徽标读服务端算好的计数,前端只做加法
    expect(sb).toContain("(n, p) => n + (p.counts.pendingQuestions ?? 0) + (p.counts.pendingAcceptance ?? 0),");
  });

  it("⚠️ Sidebar:同一份项目列表,在业务经理页是「只看这个项目的对话」,在项目页是「右侧换成它的详情」", () => {
    const sb = source("app/Sidebar.tsx");
    // 业务经理页:点项目 ⇒ 去他的对话、只看这个项目;「+ 谈新项目」= 不指定项目
    expect(sb).toMatch(/<HistoryRail\s+activeProjectId=\{intakeActive \? null : chatProjectId\}\s+onPick=\{props\.onOpenChat\}\s+onNew=\{\(\) => props\.onOpenChat\(null\)\}\s*\/>/);
    // 2026-12-05(领域模型重构批 1):项目页左栏 = 列表 + 详情里的那一半 —— 点项目换右侧详情,
    // 高亮读**地址**里的项目(那一页没有「当前项目」);不给「谈新项目」(那是业务经理页的入口)。
    expect(sb).toContain("<HistoryRail activeProjectId={props.projectInAddress} onPick={props.onPickProject} />");
    // 变异自检:项目页若改回读 store 的「当前项目」,这一格必须抓到(地址与 store 会来回抢)
    expect(sb).not.toContain("onPick={props.onOpenChat} />");
    // 记忆页不挂这份列表(那一页与项目无关)
    expect(sb).toContain('props.route === "chat" || props.route === "projects" ? (');
  });

  it("HistoryRail:只有一级 —— 会话线二级 / 接待入口 / 另开一条线都不许回来", () => {
    const rail = source("components/shell/HistoryRail.tsx");
    for (const dead of ["sessionsByProject", "newThread", "sessionIndexError", "接待 · 谈新项目", "NewThreadForm", "rail-chevron"]) {
      expect(rail, dead).not.toContain(dead);
    }
    // 2026-12-05:点行只转发意图(`onPick`) —— 在哪一页、点了去哪由 Sidebar 决定;
    // 右栏自己不碰地址、不读 store 的「当前项目」。
    expect(rail).toContain("onSelect={() => props.onPick(p.id)}");
    expect(rail).not.toMatch(/useChatStore\(\(s\) => s\.projectId\)/);
    expect(rail).toContain('data-role="rail-new"');
    // 徽标那两条判据仍在(它们各有自己的测试钉着,这里只确认没被重写带走)
    expect(rail).toContain('data-role="acceptance-badge"');
    expect(rail).toContain('p.duty !== undefined && <Pill tone="mute">职责</Pill>');
  });

  it("⚠️ HistoryRail:左栏只报项目列表自己的加载失败(别的错误各有各的落点)", () => {
    const rail = source("components/shell/HistoryRail.tsx");
    expect(rail).toContain('const loadFailed = error !== null && error.code.endsWith("_load_failed");');
    expect(rail).toMatch(/\{loadFailed && error !== null && \(/);
  });

  it("useBmActions 随 projectsRevision 重拉(答问 / 裁决 / 确认开工之后的事件都推它)", () => {
    const data = source("lib/data.ts");
    expect(data).toMatch(/export function useBmActions\(\): Loaded<BmProjectActions\[\]> \{\s*const revision = useChatStore\(\(s\) => s\.projectsRevision\);\s*const r = useLoad\(\(\) => api\.getBmActions\(\), \[revision\]\);/);
  });

  it("重连之后表态清单回查一次(断线期间的提问 / 裁决事件一条都没收到过)", () => {
    const store = source("stores/chat.ts");
    expect(store).toMatch(/void get\(\)\.loadBmStream\(get\(\)\.stream\.filterProjectId, \{ full: true \}\);\s*set\(\(s\) => \(\{ projectsRevision: s\.projectsRevision \+ 1 \}\)\);\s*\},/);
  });
});
