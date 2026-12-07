/**
 * 业务经理页 = **对话历史 + 单条对话**(领域模型重构批 4 · 2026-12-06)
 *
 * 业务经理管着很多项目;与他的对话归他自己 —— 左栏是历史列表,主区是选中的那一条。
 * 这一份钉的是那一页多出来的判断与接线:
 *
 *   ① **表态**(`bmActionRowsOf` / `bmStreamFactsOf` / `factsInWindow`):四类「等你表态」是**项目**的事实。
 *      行动区是**全局的** —— 所有项目的待办都在,当前这条对话所属项目的排最前、不标项目名,
 *      其余带项目名、是真链接;塌缩事实只取**这条对话挂的那个项目**的(项目对话才有)。
 *      「什么算在等你」仍然只有 entities/streamCards.ts 一处,这里只是接线。
 *   ② 塌缩事实落在**已加载的那段**里(`factsInWindow`):流是分页的,更早的事实不许堆到顶上;
 *   ③ 每一轮按自己的坐标取上下文(`partitionTurns` 的 ctxFor:没挂项目 / 挂了项目两种回退判据);
 *   ④ 渲染与接线(行动区的行、页头标题、状态灯只认这条对话、有未读就标已读、左栏是哪份列表 …)。
 *
 * ── 2026-12-06 随「一条跨项目的流」退役的(前身是批 1.2 的那一版,59 条)──────
 *   · `streamGroupLabel`(换项目插小标题)、`ConversationStream` 的 `groupOf`:一条对话里不分组;
 *   · `chatTargetOf` / `targetSpeaks` / 「发给谁」下拉与它的占位:发给谁由打开的是哪条对话决定
 *     (地址与 store 怎么对齐在 tests/web/conversation-address.test.ts);
 *   · `turnsInScope` / `filter=`:store 的 `turns` 已经只是这条对话的;
 *   · `StreamFactView` 的项目名标签(那条流跨项目时才需要标);
 *   · 「看全部」「范围标题」「只要地址点名了项目就有看全部」:没有范围了。
 *   行为判据没有丢:上面每一条在新模型下对应的那件事,要么在本文件里换了个说法,要么在
 *   conversation-stream / conversation-address / conversation-rail 三份里。
 *
 * store 那一半(取回 / 合并 / 回执 / 重连对账)在 tests/web/conversation-stream.test.ts;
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
  WorkView,
} from "../../shared/types/platform";
import type { StreamFact } from "../../web/src/entities/streamCards";
import type { Turn } from "../../web/src/entities/turn";
import {
  actionRowKey,
  bmActionRowsOf,
  bmStreamFactsOf,
  factsInWindow,
} from "../../web/src/entities/bmStream";
import { channelContextOf, partitionTurns } from "../../web/src/lib/data";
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

describe("bmActionRowsOf · 行动区是全局的,当前对话所属项目排最前", () => {
  /** 没挂项目的对话(或新对话草稿)⇒ 只有一段。 */
  const noActive = { activeProjectId: null, conversationIdOf: (): string | null => null };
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
    const rows = bmActionRowsOf(both, noActive, false, null);
    expect(rows.map((r) => r.projectName)).toEqual(["GMSR 攻略", "美股量化平台", "美股量化平台"]);
    expect(rows.every((r) => r.active === false)).toBe(true);
    expect(rows.map((r) => r.item.type)).toEqual(["question", "question", "acceptance"]);
  });

  it("按锚定时刻排:最早等你的在最上(不分项目先后)", () => {
    const rows = bmActionRowsOf(both, noActive, false, null);
    expect(rows.map((r) => r.item.at)).toEqual([T0 + 100, T0 + 500, T0 + 900]);
  });

  it("★ 当前这条对话所属项目的那几行排最前、标 active;其余按锚定时刻排在后面(一个待办都不丢)", () => {
    const inP2 = bmActionRowsOf(both, { activeProjectId: "p2", conversationIdOf: (): string | null => null }, false, null);
    expect(inP2.map((r) => [r.projectId, r.active])).toEqual([["p2", true], ["p1", false], ["p1", false]]);
    expect(inP2.map((r) => r.item.at)).toEqual([T0 + 100, T0 + 500, T0 + 900]);
    // 换一条挂在 p1 上的对话 ⇒ p1 的那两条(更晚等的)排到 p2 那条(更早等的)前面 —— 段内仍按时刻
    const inP1 = bmActionRowsOf(both, { activeProjectId: "p1", conversationIdOf: (): string | null => null }, false, null);
    expect(inP1.map((r) => [r.projectId, r.active, r.item.at])).toEqual([
      ["p1", true, T0 + 500], ["p1", true, T0 + 900], ["p2", false, T0 + 100],
    ]);
    // 所属项目在清单里没有行(或项目列表还没回来)⇒ 全都算「其余」,一条不少
    const unknown = bmActionRowsOf(both, { activeProjectId: "p_none", conversationIdOf: (): string | null => null }, false, null);
    expect(unknown).toHaveLength(3);
    expect(unknown.every((r) => r.active === false)).toBe(true);
  });

  it("每行带着「去那个项目的对话」是哪一条(查不到 ⇒ null,调用方退到项目页 —— 链接永远有落点)", () => {
    const rows = bmActionRowsOf(both, {
      activeProjectId: null, conversationIdOf: (pid) => (pid === "p2" ? "c_p2" : null),
    }, false, null);
    expect(rows.map((r) => [r.projectId, r.conversationId])).toEqual([["p2", "c_p2"], ["p1", null], ["p1", null]]);
  });

  it("加载中 / 读失败 ⇒ 不出假行动项(「读不到」由行动区那一行说,不在这里编)", () => {
    expect(bmActionRowsOf(both, noActive, true, null).length).toBe(3); // 旧行在手 ⇒ 照常出项,不闪
    const failed = bmActionRowsOf([actionsOf({ questions: [question()] })], noActive, false, "boom");
    // 判据只看「行在不在手」:读失败而旧行还在 ⇒ 照常出;一行都不在 ⇒ 不出
    expect(failed.length).toBe(1);
    expect(bmActionRowsOf([], noActive, true, "boom")).toEqual([]);
  });

  it("已收口项目的提问只数不渲染(既有判据原样继承)", () => {
    const closed = actionsOf({
      status: "done",
      closedProjectQuestions: [question()],
    });
    expect(bmActionRowsOf([closed], noActive, false, null)).toEqual([]);
  });

  it("「确认开工」:开关是服务端计数;锚 = 最新一条未确认工作项的产生时刻", () => {
    const p = actionsOf({
      unconfirmedCount: 2,
      unconfirmedWorks: [work({ id: "w_a", createdAt: T0 + 10 }), work({ id: "w_b", createdAt: T0 + 30 })],
    });
    const rows = bmActionRowsOf([p], noActive, false, null);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.item).toMatchObject({ type: "confirm", at: T0 + 30, count: 2 });
    // 计数说 0 ⇒ 一条都不出,哪怕清单里有没确认的(服务端计数是总开关)
    expect(bmActionRowsOf([{ ...p, unconfirmedCount: 0 }], noActive, false, null)).toEqual([]);
  });

  it("行动区的 key 带项目 id:两个项目各有一条「确认开工」也不撞", () => {
    const confirmOf = (projectId: string): BmProjectActions =>
      actionsOf({
        projectId,
        unconfirmedCount: 1,
        unconfirmedWorks: [work({ projectId })],
      });
    const rows = bmActionRowsOf([confirmOf("p1"), confirmOf("p2")], noActive, false, null);
    const keys = rows.map(actionRowKey);
    expect(keys).toEqual(["p1:plan", "p2:plan"]);
  });
});

describe("bmStreamFactsOf · 塌缩事实只取这条对话挂的那个项目", () => {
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

  it("★ 只出这条对话挂的那个项目的,按锚定时刻排;不带项目名(页头已经写着是哪个项目)", () => {
    expect(bmStreamFactsOf(list, "p2", false, null)).toEqual([
      { kind: "verdict", at: T0 + 50, artifactId: "art_0", title: "船长攻略", verdict: "accept", note: null },
    ]);
    expect(bmStreamFactsOf(list, "p1", false, null).map((f) => [f.kind, f.at])).toEqual([
      ["answered", T0 + 100], ["plan-confirmed", T0 + 200],
    ]);
  });

  it("没挂项目的对话(projectId === null)⇒ 没有项目级的塌缩事实;清单里没有那个项目 ⇒ 空", () => {
    expect(bmStreamFactsOf(list, null, false, null)).toEqual([]);
    expect(bmStreamFactsOf(list, "p_none", false, null)).toEqual([]);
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

// ── ③ 每一轮按自己的坐标取上下文 ──────────────────────────────────

describe("partitionTurns · 一条对话里两种上下文(没挂项目 / 挂了项目)", () => {
  // 角色不在目录里 + 封套没到 ⇒ 走回退判据:没挂项目的对话里判甲方通道,挂了项目的 fail-closed。
  // (一条对话里的轮通常同一个坐标;刚立项那一两帧里在飞的轮还带着旧坐标,乐观上屏的也是。)
  const unknown = (id: string, projectId: string | null): Turn =>
    turn(id, { projectId, agentId: "a_x", role: "assistant" });
  const base = { agents: [], roles: [], ready: true } as const;
  const intakeCtx = channelContextOf({ ...base, intake: true });
  const projectCtx = channelContextOf({ ...base, intake: false });
  const mixed = [unknown("i", null), unknown("p", "p1")];

  it("按轮选上下文:没挂项目那一轮判甲方通道,挂了项目那一轮 fail-closed 判内部", () => {
    const r = partitionTurns(mixed, projectCtx, (t) => (t.projectId === null ? intakeCtx : projectCtx));
    expect(r.timeline.map((t) => t.turn.id)).toEqual(["i"]);
    expect(r.hidden).toBe(1);
  });

  it("不给 ctxFor ⇒ 全部用同一份 ctx", () => {
    const byIntake = partitionTurns(mixed, intakeCtx);
    expect(byIntake.timeline).toHaveLength(2);
    const byProject = partitionTurns(mixed, projectCtx);
    expect(byProject.timeline).toHaveLength(0);
    expect(byProject.hidden).toBe(2);
  });
});

// ── ⑥ 渲染 ─────────────────────────────────────────────────────────

describe("ActionRail · 全局的行", () => {
  const rows = bmActionRowsOf(
    [
      actionsOf({ unconfirmedCount: 1, unconfirmedWorks: [work()] }),
      actionsOf({ projectId: "p2", projectName: "GMSR 攻略", unconfirmedCount: 1, unconfirmedWorks: [work({ projectId: "p2" })] }),
    ],
    { activeProjectId: "p1", conversationIdOf: (pid) => `c_${pid}` },
    false,
    null,
  );
  const render = (): string =>
    renderToStaticMarkup(
      createElement(ActionRail, {
        actions: rows, unavailable: null, plans: new Map(),
        linkOf: (r) => `#/chat?conversation=c_${r.projectId}`,
      }),
    );

  it("当前这条对话所属项目的行排最前、不标项目名;其余项目的行标项目名、点它 = 去那个项目的对话", () => {
    const html = render();
    // 当前对话挂在 p1 上 ⇒ p1 那条不标;p2 那条标,而且是去「p2 的项目对话」的真链接
    expect(html).not.toContain("美股量化平台");
    expect(html).toContain("GMSR 攻略");
    expect(html).toContain('href="#/chat?conversation=c_p2"');
    // 两个项目各一条「确认开工」—— 都在(行 key 不撞)
    expect(html.match(/data-action-type="confirm"/g)).toHaveLength(2);
    // p1 那条排在 p2 那条前面
    expect(html.indexOf('data-project-id="p1"')).toBeLessThan(html.indexOf('data-project-id="p2"'));
  });
});

// ── ④ 接线(源码级)────────────────────────────────────────────────

describe("接线 · 对话页", () => {
  const chat = source("features/chat/ChatSurface.tsx");
  const list = source("features/chat/MessageList.tsx");

  it("打开哪条对话从地址来;页面自己不改地址(改地址归 App),只转发「去它的对话」", () => {
    expect(chat).toContain("onOpenConversation: (conversationId: string) => void;");
    expect(chat).not.toContain("setParam(");
    expect(chat).not.toContain("navigate(");
    // 「发给谁」的下拉与范围选择整个退场:发给谁由打开的是哪条对话决定
    expect(chat).not.toMatch(/<select/);
    expect(chat).not.toContain("全部对话");
    expect(chat).not.toContain("看全部");
    expect(chat).toMatch(/<MessageList\s+facts=\{facts\}\s*\/>/);
  });

  it("页头标题只有一个来源(服务端算的标题);新对话草稿 / 标题还没到 / 读面还没回来 / 读不到 都由判据给", () => {
    expect(chat).toContain("const heading = conversationHeadingOf({");
    // 「还没有标题 = 草稿期」只在读面还没失败时成立;读不到的那一位真的传进了判据
    // (2026-12-06 走查抓到:地址点名了一个库里没有的对话,页头叫「新对话」)
    expect(chat).toContain("const unreadable = meta === null && row === null && stream.error !== null;");
    expect(chat).toContain("draft: draft || (meta?.title === undefined && !unreadable),");
    expect(chat).toContain("    known: meta !== null || row !== null,\n    unreadable,\n  });");
    expect(chat).toContain("title: meta?.title != null ? meta.title : (row?.title ?? null),");
    expect(chat).toContain('data-role="conversation-title"');
    // 前端不拼标题(「第一句话的前 24 个字」只在服务端算一处)
    expect(chat).not.toMatch(/\.slice\(0, 24\)|firstClientContent|\.substring\(/);
  });

  it("行动区是全局的:当前对话所属项目排最前;点项目名去那个项目的对话,查不到退到项目页", () => {
    expect(chat).toMatch(/bmActionRowsOf\(\s*bmActions\.data,\s*\{ activeProjectId: projectId, conversationIdOf \},\s*bmActions\.loading,\s*bmActions\.error,\s*\)/);
    expect(chat).toContain("toHash(cid !== null ? toConversation(cid) : projectLocation(pid))");
    expect(chat).toContain("<ActionRail");
    expect(chat).toContain("linkOf={(r) => linkOf(r.projectId)}");
    expect(chat).toContain("unavailable={cardsUnavailable}");
  });

  it("塌缩事实只留已加载的那段;只取这条对话挂的那个项目的,而且只有项目对话才有", () => {
    expect(chat).toMatch(/factsInWindow\(allFacts, \{ oldestAt: stream\.oldest\?\.at \?\? null, more: stream\.more \}\)/);
    expect(chat).toContain(
      'meta?.kind === "project" ? bmStreamFactsOf(bmActions.data, projectId, bmActions.loading, bmActions.error) : []',
    );
  });

  it("「没收到送达回执」与「第一句还在路上」看得见(那句话乐观上屏了 / 草稿发出去了,回执一直没来)", () => {
    expect(chat).toContain('error.code === "send_unconfirmed"');
    expect(chat).toContain('error.code === "send_pending"');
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

  it("状态灯 / 停止 / 补话只认当前这条对话(在飞的轮先按 sessionId 筛,别的对话在说话不亮灯)", () => {
    expect(chat).toMatch(/conversationId === null\s*\?\s*\[\]\s*:\s*inFlightTurns\(\{ inFlight, inFlightOrder \}\)\.filter\(\(t\) => t\.sessionId === conversationId\)/);
    expect(chat).toContain("channelActivityOf(live, ctx, projectId, conversationId)");
  });

  it("有未读就标已读(正开着这条对话时来了新消息,不等下一次点开才清掉那个点)", () => {
    expect(chat).toMatch(/useEffect\(\(\) => \{\s*if \(unread > 0\) void markActiveRead\(\);\s*\}, \[unread, markActiveRead\]\);/);
  });

  it("立项之后那句解释是前端状态(库里不多写一行);在别的对话里立的项 ⇒ 带「去它的对话」的真链接", () => {
    expect(chat).toContain('data-role="context-notice"');
    expect(chat).toContain("contextNotice.conversationId !== null &&");
    expect(chat).toContain("href={toHash(toConversation(contextNotice.conversationId))}");
    expect(chat).toContain("去它的对话");
  });

  it("新对话草稿的第一句在路上时输入区可发但 store 会拒:页面不自己拦(拦的理由由 store 说)", () => {
    // 输入区只看「有没有上下文 / 有没有配 Key」;`awaitingId` 那一道在 store(send_pending),理由要上屏
    expect(chat).toContain("const hasContext = contextDecided && (draft || conversationId !== null);");
    expect(chat).toContain('!hasContext ? "noContext" : !hasKey ? "noKey" : undefined');
    expect(chat).not.toContain("awaitingId &&");
    expect(chat).toContain(": draft");
    expect(chat).toContain('"说说你想做什么 —— 三生会和你对齐,谈拢后立项"');
  });

  it("MessageList:在飞的轮只取当前这条对话的(按 sessionId);新对话草稿一条都不取;没有范围筛选", () => {
    expect(list).toMatch(/conversationId === null \? \[\] : inFlightAll\.filter\(\(t\) => t\.sessionId === conversationId\)/);
    expect(list).toContain("const turns = held;");
    expect(list).not.toContain("turnsInScope(");
    expect(list).not.toMatch(/filter=\{/);
  });

  it("MessageList:每一轮按自己的坐标取上下文(没挂项目 / 挂了项目两种)", () => {
    expect(list).toMatch(/partitionTurns\(turns, projectCtx, ctxFor\)/);
    expect(list).toMatch(/partitionTurns\(streaming, projectCtx, ctxFor\)/);
    expect(list).toContain("turn.projectId === null ? intakeCtx : projectCtx");
  });

  it("MessageList:一条对话里没有段小标题(不按项目 / 线分组)", () => {
    expect(list).not.toContain("groupOf");
    expect(list).not.toContain("stream-group");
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

  it("⚠️ MessageList:换了一条对话时滚动归零不依赖容器(上滚着切对话也要落到新对话的底部)", () => {
    expect(list).toMatch(/apply\(\{\s*kind: "reset",\s*metrics: el === null \? \{ scrollTop: 0, clientHeight: 0, scrollHeight: 0 \} : metricsOf\(el\),\s*\}\);\s*if \(el !== null\) doScroll\(scrollBehaviorFor\("reset"\)\);/);
    expect(list).toMatch(/\}, \[conversationId, apply, doScroll\]\);/);
  });

  it("MessageList:往回翻出来的一页插在视口上方,滚动位置顺移(浏览器自带的锚定关掉)", () => {
    expect(list).toContain('overflowAnchor: "none"');
    expect(list).toContain("oldest < lastOldestRef.current &&");
    expect(list).toContain("el.scrollTop += grew;");
  });
});

describe("接线 · 左栏与外壳", () => {
  it("Sidebar:导航「对话」改名「业务经理」+ 徽标(所有项目里等你答 / 验收的总数)", () => {
    const sb = source("app/Sidebar.tsx");
    expect(sb).toContain('{ route: "chat", label: "业务经理", icon: <IconChat /> },');
    expect(sb).toMatch(/t\.route === "chat" && waiting > 0 && \(\s*<span className="ss-nav-badge" data-role="nav-bm-badge">/);
    // 徽标读服务端算好的计数,前端只做加法
    expect(sb).toContain("(n, p) => n + (p.counts.pendingQuestions ?? 0) + (p.counts.pendingAcceptance ?? 0),");
  });

  it("⚠️ Sidebar:业务经理页的左栏是**对话历史**;项目页的左栏是项目列表(右侧换成它的详情)", () => {
    const sb = source("app/Sidebar.tsx");
    // 业务经理页:高亮读地址里的那一条(`new` = 新对话草稿);点行 / 点「新对话」只转发意图
    expect(sb).toMatch(/<ConversationRail\s+activeId=\{[\s\S]*?\}\s+draftActive=\{conversation === NEW_CONVERSATION_PARAM\}\s+onPick=\{props\.onOpenConversation\}\s+onNew=\{\(\) => props\.onOpenConversation\(null\)\}\s*\/>/);
    // 2026-12-05(领域模型重构批 1):项目页左栏 = 列表 + 详情里的那一半 —— 点项目换右侧详情,
    // 高亮读**地址**里的项目(那一页没有「当前项目」)。
    expect(sb).toContain("<HistoryRail activeProjectId={props.projectInAddress} onPick={props.onPickProject} />");
    // 「点项目 ⇒ 去他的对话」那一步退场(项目列表不再挂在业务经理页下面)
    expect(sb).not.toContain("onOpenChat");
    // 挂不挂列表由一个判据说:业务经理页恒挂;项目页**点开了某个项目**才挂
    // (2026-12-08 企业级打磨 P6:列表屏的主区就是那份列表,左栏再放一份是同一个东西画两遍);
    // 记忆页不挂列表(那一页与项目、对话都无关)
    expect(sb).toContain('const withRail = props.route === "chat" || (props.route === "projects" && projectOpen);');
    expect(sb).toContain('const projectOpen = props.projectInAddress !== null && props.projectInAddress !== "";');
    expect(sb).toContain("{withRail ? (");
    expect(sb).not.toContain('props.route === "projects" ? (');
  });

  it("ConversationRail:高亮哪一行由地址决定(activeId 是 prop);点行只转发意图;「等你 N」读项目列表的计数", () => {
    const rail = source("features/chat/ConversationRail.tsx");
    expect(rail).toContain("isActive={c.id === props.activeId}");
    expect(rail).toContain("onSelect={() => props.onPick(c.id)}");
    expect(rail).toContain("onClick={props.onNew}");
    // 它自己不打开对话、不改地址、不读 store 的「当前对话」来高亮
    expect(rail).not.toContain("openConversation(");
    expect(rail).not.toMatch(/s\.conversationId\)/);
    expect(rail).toContain('data-role="rail-new"');
    expect(rail).toContain('data-role={props.archived ? "rail-unarchive" : "rail-archive"}');
    // 归档是「收起来」不是删除:收起来的能取回(对话只归档不删)—— 两个方向不能接反
    // (接反 = 点「归档」把对话取回、点「取回」把它收起来)
    // (2026-12-08 P5:在列的 / 已归档的 / 折在交付组里的三处共用同一个 `rowOf` —— 方向只在这一处判:
    //  没归档的 ⇒ 归档,已归档的 ⇒ 取回)
    expect(rail).toContain("onArchive={() => props.onArchive(c.id, !opts.archived)}");
    expect(rail).toContain("onArchive={(id, archived) => void archiveConversation(id, archived)}");
    expect(rail.match(/isActive=\{/g)?.length).toBe(1);
    // 分组与「等你」都走判据层(不在组件里再判一遍);交付组里的行不各标一遍(组头标过一次)
    expect(rail).toContain("railGroupsOf(conversations, props.now)");
    expect(rail).toContain("waiting={opts.inCluster ? null : waitingOf(c, projects)}");
    expect(rail).toContain("conversationTitleOf(c)");
    // 读不到 ≠ 没有:读面走左栏共用的那一份(没查过 / 还在读 / 读失败带重试 / 真的没有,各说各的);
    // 红壳与「重试」不许在这一份里手写
    expect(rail).toContain('errorRole="conversation-list-error"');
    expect(rail).toContain("asked={props.loaded || props.loading}");
    expect(rail).not.toContain("加载失败:");
    expect(rail).not.toContain(">重试</button>");
    // 历史重拉按合并窗口走(一次排空里十几个回合接连收口 ⇒ 不是一个回合一次请求)
    expect(rail).toContain("REFRESH_COALESCE_MS");
    expect(rail).toContain("conversationsRevision");
    // 取数与渲染分家:渲染那一半不碰 store(静态渲染读不到 store 的当前值,回归 conversation-rail.test.ts)
    const view = rail.slice(rail.indexOf("export function ConversationListView"));
    expect(view.length, "渲染那一半要还在(否则下面几条扫了个寂寞)").toBeGreaterThan(1000);
    expect(view).not.toMatch(/use(Conversations|Projects)Store\(/);
  });

  it("HistoryRail:只有一级 —— 会话线二级 / 接待入口 / 另开一条线都不许回来", () => {
    const rail = source("components/shell/HistoryRail.tsx");
    for (const dead of ["sessionsByProject", "newThread", "sessionIndexError", "接待 · 谈新项目", "NewThreadForm", "rail-chevron", "onOpenChat"]) {
      expect(rail, dead).not.toContain(dead);
    }
    // 2026-12-05:点行只转发意图(`onPick`) —— 在哪一页、点了去哪由 Sidebar 决定;
    // 右栏自己不碰地址、不读 store 的「当前项目」(那个指针已经没有了)。
    expect(rail).toContain("onSelect={() => props.onPick(p.id)}");
    expect(rail).not.toMatch(/useConversationsStore\(\(s\) => s\.conversationId\)/);
    // 「+ 谈新项目」退场:新对话的入口在业务经理页的对话历史里(`rail-new` 在 ConversationRail)
    expect(rail).not.toContain('data-role="rail-new"');
    // 徽标那两条判据仍在(它们各有自己的测试钉着,这里只确认没被重写带走)
    expect(rail).toContain('data-role="acceptance-badge"');
    expect(rail).toContain('p.duty !== undefined && <Pill tone="mute">职责</Pill>');
  });

  it("⚠️ HistoryRail:左栏只报项目列表自己的加载失败(别的错误各有各的落点)", () => {
    const rail = source("components/shell/HistoryRail.tsx");
    expect(rail).toContain('const loadFailed = error !== null && error.code.endsWith("_load_failed");');
    expect(rail).toContain("error={loadFailed && error !== null ? error.message : null}");
    // 「查过了」= 取到过一次 **或正在读**(2026-12-08 写渲染测试时照出来:只认「取到过」⇒ 第一次读的时候
    // 左栏一个字都不说);渲染面的四种说法在 tests/web/project-rail.test.ts
    expect(rail).toContain("asked={props.fetched || props.loading}");
    // 「缘起」那个装饰头与它独一份的空态壳退场(2026-12-08):空态只需要说清是什么
    expect(rail).not.toContain("缘起");
    expect(rail).not.toContain("RailEmpty");
  });

  it("App:地址与对话 store 怎么对齐全应用只挂一处;「打开一条对话」= 改地址;socket 与项目列表恒在", () => {
    const app = source("App.tsx");
    expect(app.match(/useConversationAddress\(loc, navigate\)/g)).toHaveLength(1);
    expect(app).toContain("const openConversation = (conversationId: string | null) => navigate(toConversation(conversationId));");
    // 左栏与对话页各挂一处,两处都要真的接:变异 P4 只拆左栏那一处,而 `toContain` 只要还剩一处
    // 就成立(2026-12-06 实测漏网)⇒ 这里数出现次数。
    expect(app.match(/onOpenConversation=\{openConversation\}/g)).toHaveLength(2);
    expect(app).toContain("page(<ChatSurface onOpenConversation={openConversation} />)");
    expect(app).toContain("initAppSocket();");
    // 「接待」那一步(立项前先建一条没挂项目的对话)退场:新对话是草稿,发出第一句才建行
    expect(app).not.toContain("startIntake(");
    expect(app).not.toContain("intakeActive");
  });

  it("useBmActions 随 projectsRevision 重拉(答问 / 裁决 / 确认开工之后的事件都推它)", () => {
    const data = source("lib/data.ts");
    expect(data).toMatch(/export function useBmActions\(\): Loaded<BmProjectActions\[\]> \{\s*const revision = useProjectsStore\(\(s\) => s\.projectsRevision\);\s*const r = useLoad\(\(\) => api\.getBmActions\(\), \[revision\]\);/);
  });

  it("重连之后表态清单回查一次(断线期间的提问 / 裁决事件一条都没收到过)", () => {
    const events = source("stores/events.ts");
    expect(events).toMatch(/void conv\.loadConversations\(\);\s*useProjectsStore\.setState\(\(s\) => \(\{ projectsRevision: s\.projectsRevision \+ 1 \}\)\);\s*\}/);
  });
});
