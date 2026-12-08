/**
 * 成员屏的**按时态分栏 + 「正在做什么」**(2026-10-06)—— 可读性与「现在」的判据
 *
 * ── 为什么要这份测试 ────────────────────────────────────────────
 *
 * 改的是两件最容易**悄悄退回去**的事:
 *
 *   ① **摆放** —— 上一版四份内容同时铺开(成员 KV + 4 个人的对话卡 +
 *      4 个角色的能力面)。没有断言的话,下次有人把 `MemberPane` 换回
 *      「所有成员 inline」也不会有任何东西红,而页面上看起来只是「又变长了」。
 *   ② **时态与「不知道」** —— 用户的原话是「我担心系统已经挂了,而实际还在运行」。
 *      这一版给了三种状态:**在跑** / **此刻没在跑**(host 快照说的)/
 *      **读不到**(unavailable)/ **还不知道**(还没拿到快照)。它们**看起来必须不一样**,
 *      而退化的方向永远是「都长得像一切正常」。所以负样本写得比正样本硬。
 *
 * 组件是纯 props 的(`MemberRoleTabs` / `MemberPane`),与 `HarnessRolePane`
 * / `ConversationCard` / `TurnView` 同一处置 —— 导出给测试,不起服务、不 stub fetch。
 *
 * ── 2026-10-06(同日第二刀):这一版又改了什么 ─────────────────────
 *
 * 用户的原话:「(成员页底部的两段)这个信息不要展示了,我感觉没什么意思」+
 * 「成员的 harness 管理可以放在成员的 tab 下面,可以把「成员」「harness」这两个
 * tab 也合并了」。对本文件的影响:
 *
 *   - `MemberPane` 上那个传「只读角色能力面」的 prop **删掉了**(那块内容换成
 *     成员面板里的 `RoleHarnessSection`,它自己取数)。测试夹具原来与那个 prop
 *     同名,也一并改名成 `roleHarness(...)` —— 这样「删干净」可以由一条 grep
 *     (三个已删除的名字:harness 路由页 / 角色页签 / 那个 prop)在 `web/src/`
 *     与 `tests/web/` 里 **0 命中**来验证,而不是靠读代码。
 *   - 原来的判据 ⑧(「求解不了」≠「0 个」)原来是断言成员页那块只读能力面的;
 *     那块已删,**整组挪到 `tests/web/harness-by-role.test.ts` 判据 ⑤**,断言对象
 *     换成 `HarnessRolePane`。
 *   - 新增两条:
 *       · 判据 ① 里的「成员页签一次只渲染一个成员的 harness 面板」(正负样本);
 *       · 判据 ⑩「页签角标 = 欠活数字 + `roleIssueCount` 告警」(原 harness 页
 *         页签那个角标的功能,两个页签合并后不能丢)。
 *     ⚠️ 「一次只渲染一个角色」这条判据原来是 harness 页的角色页签承担的
 *     (harness 页的角色页签),那个组件已删 —— 现在由**成员页签**承担,断言就在上面
 *     那两条里。
 *
 * ── 2026-10-06(同日第三刀):harness 从成员面板里**搬出去单独成卡** ─────
 *
 * 用户的原话:「成员中,角色配置 单独放一个卡片出来,未来角色的 harness 配置
 * 就放在这个地方」。对本文件的影响:
 *
 *   - `MemberPane` 不再接收**任何** harness 相关的 prop(那个 `onHarnessSaved`
 *     也一起删掉 —— 没有读者了就是死参数),面板里也不再渲染 harness。
 *   - 判据 ① 里那两条断言**改了方向**:以前断言「成员面板里**有** harness 那一块」,
 *     现在断言「**没有**」;并新增一条**位置与归属**的断言(组合组件
 *     `MemberTabPanels` = 页面实际用的结构:面板在上、harness 卡在下)。
 *     `MembersPage` 依赖 store,SSR 下驱动不了,所以走组合组件而不是硬渲染页面。
 *   - 卡片头自己的判据(状态摘要、告警 Pill、`embedded` 不出两层 `Section`)
 *     在 `tests/web/harness-by-role.test.ts` 判据 ⑦⑧ —— 这里不重复一份。
 *
 * ── 一个渲染细节(写断言时必须知道)────────────────────────────
 *
 * `renderToStaticMarkup` 会在**相邻文本节点**之间插 `<!-- -->`
 * (例如 `已叫醒 {2}/{3} 次` → `已叫醒 <!-- -->2<!-- -->/<!-- -->3<!-- --> 次`)。
 * 所以断言**正文**一律先过 `visible()`(它同时剥掉标签里的属性 —— 页面上故意
 * 把判断依据写进了 `title=`,那是用户看不见的字,不能算进正文);
 * 断言**属性**(`data-tone` / `data-state` / `aria-selected`)才用原始 html。
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type {
  ArtifactView,
  HarnessView,
  MemberActivityView,
  MemberConversationView,
  MemberView,
  ProjectLiveView,
  ProjectRole,
  PromptUnitView,
  RoleHarnessView,
  SessionMessageView,
  WorkView,
} from "@shared/types/platform";
import type { RelationContext } from "@/lib/relations";
import {
  MemberPane,
  MemberTabPanels,
  debtFacts,
  exhaustedFact,
  elapsedSinceFetch,
  formatAge,
  memberDebt,
} from "@/features/members/MembersSection";
// 2026-11-20(v5 Wave D):MemberRoleTabs(页签)退役,换成全员并发板。
import { MemberBoard, liveLineOf } from "@/components/members/MemberCard";
import { memberLine, memberStalled } from "@/components/members/activity";
import { liveHeadline, stopState } from "@/lib/orgState";
import { RoleHarnessDisclosure, roleIssueCount } from "@/components/members/RoleHarness";

/**
 * 只留**可见正文**:去掉标签(属性跟在里面一起走)与 SSR 插的 `<!-- -->`。
 *
 * ⚠️ 为什么必须去掉属性,而不是直接在原始 html 上断言「不许出现某句话」——
 * 这一版页面上**故意**把「读不到不等于空闲」「预算用尽不再叫醒 N 件」这类
 * 判断依据写进了 `title=`。直接在 html 上断言会被自己的说明文字打红,
 * 而那种红是假故障(判据写错方向:用户**看不见** title 里的字)。
 * 所以负样本一律断在**可见正文**上,正样本也是 —— 两边口径一致。
 */
const visible = (html: string): string =>
  html
    .replace(/ title="[^"]*"/g, "")
    .replace(/<!-- -->/g, "")
    .replace(/<[^>]*>/g, "");

const ROOT = process.cwd();

// ── 夹具 ────────────────────────────────────────────────────────

const BM_ID = "agent-bm";
const WK_ID = "agent-wk";

const BM: MemberView = {
  id: BM_ID,
  role: "business_manager",
  displayName: "业务经理",
  specialization: null,
};

const WK: MemberView = {
  id: WK_ID,
  role: "research_worker",
  displayName: "研究员",
  specialization: "engineering",
};

/** 业务经理**独有**的三样东西 —— 负样本就靠它们(传研究工时一个都不许出现)。 */
const BM_TODO_LABEL = "把这一批下游结果合并成一次汇报";
const BM_ARTIFACT_TITLE = "甲方交付验收报告";
const BM_MSG_EXCERPT = "我已经把本轮结论汇报给甲方";

/** 研究员自己的三样(正样本)。 */
const WK_TODO_LABEL = "执行工作项:把导出接口写完";
const WK_ARTIFACT_TITLE = "导出接口的实现说明";
const WK_MSG_EXCERPT = "我把导出接口写完";

/**
 * ⚠️ **2026-10-26:这一块从「清单」改成「全文」** —— 成员面板里那块
 * 「他产生了什么对话」原来是 `member-conversations` 给的一组摘要(每条截到
 * 90 字),用户要的是「**具体的对话内容**」。于是:
 *   · `MemberPane` 的 `conversation` / `conversationError` 两个 prop **删掉了**
 *     (它们的读者已经不在了);
 *   · 那两条判据(「条数用 SQL 真值」与「读不到 ≠ 0 条」)**一条没丢** ——
 *     它们搬到了 `tests/web/members-conversations.test.ts`,断言对象换成
 *     `AgentConversationBody`(新组件的纯 props 展示件)。
 */

function artifact(id: string, over: Partial<ArtifactView> = {}): ArtifactView {
  return {
    id,
    projectId: "p1",
    kind: "evidence",
    status: "open",
    title: `工件 ${id}`,
    bodyPath: `artifacts/art_${id}.md`,
    bodyBytes: 0,
    commitSha: null,
    authorAgentId: WK_ID,
    authorName: "研究员",
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    links: [],
    workId: null,
    ...over,
  };
}

const WK_ARTIFACTS: ArtifactView[] = [
  artifact("a1", { title: WK_ARTIFACT_TITLE }),
  artifact("a2", { title: "接口压测结果", kind: "note", status: "accepted" }),
];

const BM_ARTIFACTS: ArtifactView[] = [artifact("b1", { title: BM_ARTIFACT_TITLE, authorAgentId: BM_ID })];

/**
 * 一个角色的 harness 视图夹具。
 *
 * ⚠️ 名字(2026-10-06)刻意**不叫**那个已删除的 prop 名 —— 那个名字是本轮验收里
 * 「三个旧名字在 `web/src/` 与 `tests/web/` 0 命中」时必须消失的词。改名让
 * 「删干净」这件事可以被一条命令验证,而不是靠读代码。
 */
function roleHarness(
  role: ProjectRole,
  displayName: string,
  over: Partial<RoleHarnessView> = {},
): RoleHarnessView {
  return {
    role,
    displayName,
    clientFacing: role === "business_manager",
    ceiling: ["board_list", "board_read"],
    writeKinds: [],
    boundaryDeny: [],
    promptUnits: [],
    tools: ["board_list"],
    toolsSolved: true,
    blockedByCeiling: [],
    unknownTools: [],
    toolSet: {
      path: `/data/harness/tools/${role}.json`,
      state: "absent",
      allow: [],
      deny: [],
      removedByToolSet: [],
    },
    ...over,
  };
}

const WK_HARNESS = roleHarness("research_worker", "研究员");

/**
 * 两段删除之后**唯一**还会渲染的 body(如果它非空的话)需要的夹具。
 *
 * ⚠️ 「不在成员表里的发言」整段现在只在 `strangers` 非空时才渲染,而且
 * `MemberPane` 里那一块 harness 面板是**自足**的(自己 `getHarness()`,SSR 下
 * `useEffect` 不跑 ⇒ 永远停在「加载中」)。所以本文件要钉住「一次只渲染一个成员的
 * harness 面板」时,得走 `RoleHarnessDisclosure`(那正是 `RoleHarnessSection`
 * 取到数据之后画的东西)拿**带完整数据**的视图断言 —— 在「加载中」的 html 上断言
 * 「B 的单元不许出现」是恒真的假检查。
 */
const promptUnit = (id: string, over: Partial<PromptUnitView> = {}): PromptUnitView => ({
  id,
  loaded: true,
  chars: id.length,
  content: `# ${id}`,
  path: `/data/harness/system_prompts/${id}.md`,
  ...over,
});

const BM_ONLY_UNIT = "business_manager.core";
const WK_ONLY_UNIT = "research_worker.core";
const SHARED_UNIT = "collaboration.ask";

const BM_HARNESS = roleHarness("business_manager", "业务经理", {
  promptUnits: [promptUnit(BM_ONLY_UNIT), promptUnit(SHARED_UNIT)],
});
const WK_HARNESS_FULL = roleHarness("research_worker", "研究员", {
  promptUnits: [promptUnit(SHARED_UNIT), promptUnit(WK_ONLY_UNIT)],
});

const HARNESS_VIEW: HarnessView = {
  roles: [BM_HARNESS, WK_HARNESS_FULL],
  promptDir: "/data/harness/system_prompts/",
  toolsDir: "/data/harness/tools/",
  strayToolSetFiles: [],
  writable: true,
};

/** 只有一份快照能给的东西:`runtime` 与排空器心跳。 */
const DISPATCH: ProjectLiveView["dispatch"] = {
  intervalMs: 10_000,
  lastRunAgeMs: 4_000,
  draining: false,
};

function activity(agentId: string, over: Partial<MemberActivityView> = {}): MemberActivityView {
  return {
    agentId,
    turn: null,
    currentWorks: [],
    readyWorks: 0,
    waitingWorks: 0,
    todos: [],
    exhaustedTodos: 0,
    lastMessage: null,
    ...over,
  };
}

/** 研究员那一份「正在做什么」:有回合在跑、手上有活、排空器有两条待办。 */
const WK_ACTIVITY = activity(WK_ID, {
  turn: { elapsedMs: 65_000, trigger: { kind: "todo", todoKind: "execute_work" } },
  currentWorks: [{ id: "w1", title: "把导出接口写完", status: "in_progress", ageMs: 120_000 }],
  readyWorks: 2,
  todos: [{ kind: "review_work", label: WK_TODO_LABEL, attempts: 2, maxAttempts: 3, target: "w9" }],
  lastMessage: { kind: "assistant", excerpt: WK_MSG_EXCERPT, ageMs: 5_000 },
});

/** 业务经理那一份 —— 只在「传谁就渲染谁」的负样本里用到。 */
const BM_ACTIVITY = activity(BM_ID, {
  readyWorks: 1,
  todos: [{ kind: "report_downstream", label: BM_TODO_LABEL, attempts: 0, maxAttempts: 3, target: null }],
});

const renderPane = (over: {
  member: MemberView;
  activity: MemberActivityView | null;
  /**
   * ⚠️ **2026-10-26 新增** —— 「他说了什么」那块自己取数(它有自己的端点),
   * 所以面板要拿得到 `projectId`。
   */
  projectId: string;
  artifacts: readonly ArtifactView[];
  /**
   * 本项目的工作项(身份条里「产出于」那一格要翻成标题)。
   *
   * ⚠️ **默认给空数组** —— 没有它的话 `works.find(...)` 会当场崩,
   * 而夹具里恰好没有带 workId 的工件 ⇒ 崩不崩只看夹具,不看代码。
   */
  works?: readonly WorkView[];
  /** 关系上下文(「一圈邻居」)。默认给「空但读得到」= 真的没有。 */
  relations?: RelationContext;
  runtime: ProjectLiveView["runtime"] | null;
  dispatch: ProjectLiveView["dispatch"] | null;
  fetchedAt: number | null;
  now: number;
}) =>
  renderToStaticMarkup(
    createElement(MemberPane, {
      works: [],
      relations: {
        projectId: over.projectId,
        works: { data: [], loading: false, error: null },
      },
      ...over,
    }),
  );

/** 最常用的那一次渲染:host 快照、无本地漂移(fetchedAt === now)。 */
const renderWorker = (over: Partial<Parameters<typeof renderPane>[0]> = {}) =>
  renderPane({
    member: WK,
    activity: WK_ACTIVITY,
    projectId: "p1",
    artifacts: WK_ARTIFACTS,
    runtime: "host",
    dispatch: DISPATCH,
    fetchedAt: 1_000,
    now: 1_000,
    ...over,
  });

// ── 判据 1:一次只渲染一个成员 ──────────────────────────────────

describe("① 一次只渲染一个成员(这一版要修的正是「四个人的内容同时铺开」)", () => {
  it("传研究员 ⇒ 业务经理**独有**的内容一个都不许出现(负样本)", () => {
    const text = visible(renderWorker({ activity: WK_ACTIVITY }));
    expect(text, "研究员面板里出现了业务经理的显示名").not.toContain("业务经理");
    expect(text, "出现了业务经理独有的待办").not.toContain(BM_TODO_LABEL);
    expect(text, "出现了业务经理独有的工件").not.toContain(BM_ARTIFACT_TITLE);
    expect(text, "出现了业务经理独有的发言").not.toContain(BM_MSG_EXCERPT);

    // 正样本:研究员自己的三样都在(证明上面的负样本不是「整页啥都没渲染」)
    expect(text, "角色名(与 harness 页同一个词)").toContain("研究员");
    expect(text).toContain(WK_TODO_LABEL);
    expect(text).toContain(WK_ARTIFACT_TITLE);
    expect(text).toContain(WK_MSG_EXCERPT);
  });

  it("传业务经理 ⇒ 研究员独有的内容不许出现(反方向)", () => {
    const text = visible(
      renderPane({
        member: BM,
        activity: BM_ACTIVITY,
        artifacts: BM_ARTIFACTS,
        runtime: "host",
        dispatch: DISPATCH,
        fetchedAt: 1_000,
        now: 1_000,
      }),
    );
    expect(text).not.toContain(WK_TODO_LABEL);
    expect(text).not.toContain(WK_ARTIFACT_TITLE);
    expect(text).not.toContain(WK_MSG_EXCERPT);
    expect(text).toContain(BM_TODO_LABEL);
    expect(text).toContain(BM_ARTIFACT_TITLE);
  });

  it("板:每个成员一张卡,与选中无关;只有展开的那张 aria-expanded=true", () => {
    // 2026-11-20 判据变更记录:MemberRoleTabs(页签,一次一个)退役 ——
    // 用户裁决「成员可以并发」,全员板让并发一眼可见。角色名判据不变:
    // 卡面主体仍是角色名(2026-10-06 的「不写第二遍」纪律照旧)。
    const html = renderToStaticMarkup(
      createElement(MemberBoard, {
        members: [BM, WK],
        selectedId: WK_ID,
        onSelect: vi.fn(),
        activityOf: (id: string) => (id === WK_ID ? WK_ACTIVITY : BM_ACTIVITY),
        issuesOf: () => 0,
        liveTurnsOf: () => [],
        age: (ms: number) => formatAge(ms),
        runtime: "host",
      }),
    );
    expect((html.match(/data-member-card=/g) ?? []).length, "两个成员 ⇒ 两张卡(不随选中减半)").toBe(2);
    expect((html.match(/aria-expanded="true"/g) ?? []).length, "只有展开的那张").toBe(1);
    const text = visible(html);
    expect(text).toContain("业务经理");
    expect(text).toContain("研究员");
    expect(text, "角色名只出现一次语义,不再有第二个说法").not.toContain("执行者");
    expect(text).not.toContain("质检审查员");
  });

  it("【harness 合并】一次只渲染一个成员的 harness 面板:A 成员的角色渲染出来,B 成员独有的单元一个都不许出现", () => {
    // 为什么走 `RoleHarnessDisclosure` 而不是 `MemberPane` 本身:`MemberPane` 里挂的
    // `RoleHarnessSection` **自己取数**(`useEffect`),而 `renderToStaticMarkup`
    // 不跑 effect ⇒ SSR 下它永远停在「加载中」,一个单元 id 都不渲染。在那种 html 上
    // 断言「B 的单元不许出现」是**恒真**的假检查(本项目对「空转的检查」有明确警惕)。
    // `RoleHarnessDisclosure` 正是 `RoleHarnessSection` 取到数据之后画的那一层 ——
    // 同一条渲染路径,只是把数据从 props 喂进来,于是正负样本都不空转。
    const disclosure = (role: ProjectRole) =>
      renderToStaticMarkup(
        createElement(RoleHarnessDisclosure, {
          role,
          view: HARNESS_VIEW,
          loading: false,
          error: null,
          drafts: {},
          backups: {},
          onDraftChange: vi.fn(),
          onApplied: vi.fn(),
        }),
      );

    const asWorker = disclosure(WK.role);
    expect(asWorker, "研究员那块里出现了业务经理独有的单元").not.toContain(BM_ONLY_UNIT);
    expect(asWorker, "研究员自己的单元不在 ⇒ 上面的负样本是空转的").toContain(WK_ONLY_UNIT);

    const asBm = disclosure(BM.role);
    expect(asBm, "业务经理那块里出现了研究员独有的单元").not.toContain(WK_ONLY_UNIT);
    expect(asBm).toContain(BM_ONLY_UNIT);
  });

  it("【harness 单独成卡】它**不在**成员面板卡片里(负样本)", () => {
    // 2026-10-06(第三刀):用户原话「成员中,角色配置 单独放一个卡片出来,
    // 未来角色的 harness 配置就放在这个地方」。所以这条断言的方向**反过来**了 ——
    // 以前断言成员面板里**有**它,现在断言**没有**。
    const pane = renderWorker();
    expect(pane, "「角色配置」还在成员面板卡片里").not.toContain("角色配置");
    expect(pane, "harness 的配置折叠块还在成员面板里").not.toContain("展开配置(提示词 ·");
    expect(pane, "`RoleHarnessSection` 画出来的东西还在面板里").not.toContain(WK_ONLY_UNIT);
    expect(pane, "旧的只读「角色能力面」还在 —— 两处并存了").not.toContain("角色能力面");
  });

  it("【harness 单独成卡】它在面板**之后**、同一个 tab 面板里另起一块(位置与归属)", () => {
    // ⚠️ `MembersPage` 依赖 store(`useChatStore`),SSR 下驱动不了 —— 照本文件
    // 既有做法,把页面里那两块**纯 props** 的组合抽出来断言:`MemberTabPanels`
    // 就是页面实际用的那个组合(member / harness 两个槽)。
    const paneHtml = renderWorker();
    const stack = renderToStaticMarkup(
      createElement(MemberTabPanels, {
        member: createElement(MemberPane, {
          member: WK,
          activity: WK_ACTIVITY,
          artifacts: WK_ARTIFACTS,
          runtime: "host",
          dispatch: DISPATCH,
          fetchedAt: 1_000,
          now: 1_000,
        }),
        harness: createElement(RoleHarnessDisclosure, {
          role: WK.role,
          view: HARNESS_VIEW,
          loading: false,
          error: null,
          drafts: {},
          backups: {},
          onDraftChange: vi.fn(),
          onApplied: vi.fn(),
        }),
      }),
    );

    // 归属:面板那一段里没有 harness
    const paneStart = stack.indexOf("手上的活");
    const harnessStart = stack.indexOf("角色配置");
    expect(harnessStart, "组合里根本没有 harness 那块").toBeGreaterThan(-1);
    // 位置:harness 卡排在成员面板之后(用面板自己的内容当锚点)
    expect(harnessStart, "harness 排在成员面板前面").toBeGreaterThan(paneStart);
    // 正样本:工件(面板里最后一块)也在 harness 之前 ⇒ 不是「整页只有 harness」
    expect(stack.indexOf(WK_ARTIFACT_TITLE)).toBeLessThan(harnessStart);

    // 而面板单独渲染时确实没有它(与上一条负样本互为证据)
    expect(paneHtml).not.toContain("角色配置");
    expect(stack).toContain("角色配置");
    expect(stack).toContain(WK_ONLY_UNIT);
  });

  it("面板里的折叠块默认都不展开(否则一屏又被消息与常量刷满)", () => {
    const html = renderWorker();
    // ⚠️ 2026-10-26:面板里原先**唯一**的折叠块是那块「他产生了什么对话」
    //    (每条 90 字的摘要列表)—— 它被换成了「他说了什么」那块全文读面,
    //    而那块自己取数(SSR 下没数据 ⇒ 不渲染任何 details)。
    //    ⇒ 「至少有一个 details」这条**正样本自检**搬到了
    //    `tests/web/members-conversations.test.ts`(那里能注入数据);
    //    **这里保留的是那条真正的不变式**:面板里不许有展开的折叠块。
    expect(/<details[^>]*\sopen/.test(html), "有 details 是展开的 —— 默认折叠的承诺破了").toBe(false);
  });
});

// ── 判据 2:「正在做什么」真的显示出来 ────────────────────────────

describe("② 「正在做什么」:在跑的回合 / 手里的活 / 排空器的待办", () => {
  it("有在跑的回合 ⇒ 「已跑 <年龄>」+ 为什么在跑", () => {
    const text = visible(renderWorker());
    expect(text).toContain("在跑 · 已跑 1 分 5 秒");
    expect(text).toContain("平台派活");
    expect(text).toContain("执行工作项"); // todoKind 的中文读法
  });

  it("trigger 是 user ⇒ 「你亲口发起」", () => {
    const text = visible(
      renderWorker({ activity: activity(WK_ID, { turn: { elapsedMs: 12_000, trigger: { kind: "user" } } }) }),
    );
    expect(text).toContain("在跑 · 已跑 12 秒");
    expect(text).toContain("你亲口发起");
    expect(text).not.toContain("平台派活");
  });

  it("currentWorks ⇒ 状态 Pill(中文)+ 标题 + 「更新于 <年龄>」", () => {
    const text = visible(renderWorker());
    expect(text).toContain("进行中"); // workStatusLabel('in_progress')
    expect(text).toContain("把导出接口写完");
    expect(text).toContain("更新于 2 分"); // 120_000ms
  });

  it("blocked 的活也在这一块里,而且状态是红的那个词", () => {
    const text = visible(
      renderWorker({
        activity: activity(WK_ID, {
          currentWorks: [{ id: "w2", title: "等甲方定接口字段", status: "blocked", ageMs: 3_000 }],
        }),
      }),
    );
    expect(text).toContain("被卡住");
    expect(text).toContain("等甲方定接口字段");
  });

  it("todos ⇒ label + 「已自动派过 N 次(最多 M 次)」", () => {
    const text = visible(renderWorker());
    expect(text).toContain(WK_TODO_LABEL);
    expect(text).toContain("已自动派过 2 次(最多 3 次)");
  });

  it("平台自动检查的节奏(项目级):周期 + 上次 + 正在派活时的那句话", () => {
    const text = visible(renderWorker());
    expect(text).toContain("平台每 10 秒自动检查一次");
    expect(text).toContain("上次是 4 秒前");
    expect(text).not.toContain("平台正在派活");

    const draining = visible(
      renderWorker({ dispatch: { intervalMs: 10_000, lastRunAgeMs: 4_000, draining: true } }),
    );
    expect(draining).toContain("平台正在派活");
  });

  it("周期说人话:一小时不写成「3600 秒」(与项目页那句同一个函数 durationLabel)", () => {
    const text = visible(
      renderWorker({ dispatch: { intervalMs: 3_600_000, lastRunAgeMs: 7_200_000, draining: false } }),
    );
    expect(text).toContain("平台每 1 小时自动检查一次");
    expect(text).toContain("上次是 2 小时前");
    expect(text).not.toContain("3600");
  });

  it("host 快照 + lastRunAgeMs=null ⇒ 「服务启动后还没检查过」(不是「没在跑」)", () => {
    const text = visible(
      renderWorker({ dispatch: { intervalMs: 10_000, lastRunAgeMs: null, draining: false } }),
    );
    expect(text).toContain("服务启动后还没检查过");
    expect(text).not.toContain("空闲");
  });

  it("最近的落库痕迹:「最近一条:<kind 中文> <摘要> · <年龄>」", () => {
    const text = visible(renderWorker());
    expect(text).toContain("最近一条:");
    expect(text).toContain("发言"); // KIND_LABEL.assistant
    expect(text).toContain(WK_MSG_EXCERPT);
  });

  it("host 快照 + turn=null ⇒ **才**允许说「此刻没在跑」", () => {
    const text = visible(renderWorker({ activity: activity(WK_ID, { readyWorks: 1 }) }));
    expect(text).toContain("此刻没在跑");
    expect(text).not.toContain("已跑");
    expect(text).not.toContain("此刻的状态读不到");
  });

  it("待办为空且预算没用尽 ⇒ 「现在没有排给他的活」(真的有快照才敢说)", () => {
    const text = visible(renderWorker({ activity: activity(WK_ID, { readyWorks: 0 }) }));
    expect(text).toContain("现在没有排给他的活");
  });

  it("待办为空但有试了几次没推进的 ⇒ 说清「平台不再自动重试」,不许静默留空", () => {
    const text = visible(renderWorker({ activity: activity(WK_ID, { readyWorks: 1, exhaustedTodos: 2 }) }));
    expect(text).toContain("2 件活试了几次都没推进,平台不再自动重试");
  });
});

// ── 判据 3:unavailable ≠ 空闲(这次改造的核心判据)────────────────

describe("③ runtime=unavailable 是「读不到」,不是「空闲」", () => {
  const unavailable = (over: Partial<Parameters<typeof renderPane>[0]> = {}) =>
    renderWorker({
      runtime: "unavailable",
      dispatch: { intervalMs: 10_000, lastRunAgeMs: null, draining: false },
      ...over,
    });

  it("出现「读不到」,并且**不许**出现「空闲」/「没有在跑」/「此刻没在跑」", () => {
    const html = unavailable({ activity: activity(WK_ID, { currentWorks: WK_ACTIVITY.currentWorks }) });
    const text = visible(html);
    expect(text).toContain("此刻的状态读不到");
    expect(text, "把「读不到」说成了空闲").not.toContain("空闲");
    expect(text, "把「读不到」说成了没在跑").not.toContain("没有在跑");
    expect(text, "把「读不到」说成了没有回合在跑").not.toContain("此刻没在跑");
    expect(text, "把「读不到」说成了已跑多久").not.toContain("已跑");
    // 灰点(不动、不上色)—— 「读不到」不能只有一个绿点或什么都没有
    expect(html).toContain('data-state="unknown"');

    // 硬版本:连**原始标记**里都不许出现这两个词。页面刻意把判断依据写进
    // `title=`,所以「不许出现空闲」必须在标记层面也成立 —— 否则任何按标记
    // 搜词的读法(以及截图里选中的文本之外的工具)都会把说明文字当成断言。
    expect(html, "原始标记里出现了「空闲」").not.toContain("空闲");
    expect(html, "原始标记里出现了「没有在跑」").not.toContain("没有在跑");
  });

  it("库里的那部分**照常显示**(读不到的是运行态,不是整个页面)", () => {
    const text = visible(
      unavailable({
        activity: activity(WK_ID, {
          currentWorks: [{ id: "w1", title: "把导出接口写完", status: "in_progress", ageMs: 60_000 }],
          readyWorks: 3,
          todos: [{ kind: "review_work", label: WK_TODO_LABEL, attempts: 1, maxAttempts: 3, target: null }],
        }),
      }),
    );
    expect(text).toContain("把导出接口写完");
    expect(text).toContain("进行中");
    expect(text).toContain("马上能做 3 件");
    expect(text).toContain(WK_TODO_LABEL);
    expect(text).toContain("已自动派过 1 次(最多 3 次)");
  });

  it("unavailable 时也不许照抄「服务启动后还没检查过」(那是「没发生」,不是「读不到」)", () => {
    const text = visible(unavailable());
    expect(text).toContain("上次检查的时间读不到");
    expect(text).not.toContain("服务启动后还没检查过");
  });

  it("防御:即便快照里错误地带着 turn,unavailable 也**不许**渲染成「在跑」", () => {
    const text = visible(
      unavailable({
        activity: activity(WK_ID, { turn: { elapsedMs: 99_000, trigger: { kind: "user" } } }),
      }),
    );
    expect(text).toContain("此刻的状态读不到");
    expect(text).not.toContain("已跑");
    expect(text).not.toContain("你亲口发起");
  });

  it("页签上也不许把「读不到」显示成「没在跑」:给灰点,不给绿点", () => {
    const html = renderToStaticMarkup(
      createElement(MemberBoard, {
        members: [WK],
        selectedId: WK_ID,
        onSelect: vi.fn(),
        // ⚠️ 即便快照里带着 turn:runtime 不是 host,就不许点亮
        activityOf: () => activity(WK_ID, { turn: { elapsedMs: 1_000, trigger: { kind: "user" } } }),
        issuesOf: () => 0,
        liveTurnsOf: () => [],
        age: (ms: number) => formatAge(ms),
        runtime: "unavailable",
      }),
    );
    expect(html).toContain('data-state="unknown"');
    expect(html, "读不到却点亮了实时点").not.toContain('class="ss-live-dot"></span>');
    expect(html).not.toContain("空闲");
    expect(html).not.toContain("没有在跑");
  });
});

// ── 判据 4:还没拿到过快照(data === null)也不许断言空闲 ──────────

describe("④ live.data === null(还没拿到过)⇒ 「正在读取」,不是「一切正常」", () => {
  const noSnapshot = renderPane({
    member: WK,
    activity: null,
    artifacts: [],
    runtime: null,
    dispatch: null,
    fetchedAt: null,
    now: 12_345,
  });

  it("出现「正在读取此刻的状态」,且不许出现任何「空闲 / 没在跑」的断言", () => {
    const text = visible(noSnapshot);
    expect(text).toContain("正在读取此刻的状态");
    expect(text).not.toContain("空闲");
    expect(text).not.toContain("没有在跑");
    expect(text).not.toContain("此刻没在跑");
    expect(text).not.toContain("已跑");
    expect(noSnapshot).toContain('data-state="unknown"');
    expect(noSnapshot).not.toContain("空闲");
    expect(noSnapshot).not.toContain("没有在跑");
  });

  it("**不许**把「还不知道」显示成一个空的「一切正常」", () => {
    const text = visible(noSnapshot);
    expect(text, "还没拿到快照就说「手上没有进行中的工作项」").not.toContain("手上没有进行中的工作项");
    expect(text, "还没拿到快照就说「排空器没有该它跑的待办」").not.toContain("现在没有排给他的活");
  });

  it("对话与工件这两块**不依赖**运行态,照常显示(它们来自别的端点)", () => {
    const text = visible(
      renderPane({
        member: WK,
        activity: null,
        projectId: "p1",
        artifacts: WK_ARTIFACTS,
        runtime: null,
        dispatch: null,
        fetchedAt: null,
        now: 0,
      }),
    );
    // ⚠️ 2026-10-26:对话那块从「清单」改成「全文」(`AgentConversations`),
    // 它**自己取数** ⇒ SSR 下它显示的是「正在读取对话内容…」,而不是条数。
    // 条数与「读不到」那两条判据搬到了 `tests/web/members-conversations.test.ts`。
    expect(text).toContain("他说了什么");
    expect(text).toContain("他产出了什么工件 · 2 件");
  });
});

// ── 判据 5:页签角标 = 「它欠着几件事」 ───────────────────────────

describe("⑤ 页签角标 = 它欠着几件事(口径:readyWorks + todos.length)", () => {
  it("口径逐项钉住", () => {
    expect(memberDebt(activity(WK_ID, { readyWorks: 5, todos: WK_ACTIVITY.todos }))).toBe(6);
    expect(memberDebt(activity(WK_ID, { readyWorks: 0, todos: [] }))).toBe(0);
    // 没拿到快照 ⇒ 0(不许凭空造一个数出来)
    expect(memberDebt(null)).toBe(0);
    // waitingWorks 与 exhaustedTodos **不进角标**(它们是「还动不了 / 已经不叫它了」)
    expect(memberDebt(activity(WK_ID, { waitingWorks: 9, exhaustedTodos: 9 }))).toBe(0);
  });

  it("角标数字与口径一致;不欠事的成员**不显示**角标(负样本)", () => {
    const debtful = activity(WK_ID, {
      readyWorks: 5,
      todos: [
        { kind: "execute_work", label: "a", attempts: 0, maxAttempts: 3, target: null },
        { kind: "review_work", label: "b", attempts: 0, maxAttempts: 3, target: null },
      ],
    });
    const clean = activity(BM_ID, { readyWorks: 0, todos: [] });
    const html = renderToStaticMarkup(
      createElement(MemberBoard, {
        members: [WK, BM],
        selectedId: null,
        onSelect: vi.fn(),
        activityOf: (id: string) => (id === WK_ID ? debtful : clean),
        issuesOf: () => 0,
        liveTurnsOf: () => [],
        age: (ms: number) => formatAge(ms),
        runtime: "host",
      }),
    );
    const text = visible(html);
    expect(text).toContain("7"); // 5 + 2
    expect((html.match(/data-tone="cinnabar"/g) ?? []).length, "只有欠着事的那个成员有角标").toBe(1);
    // 角标数字与口径**同源**:这里是 5 + 2 = 7,不是随便一个数
    expect(memberDebt(debtful)).toBe(7);
  });

  it("页签:有回合在跑的那一个才点亮实时点", () => {
    const html = renderToStaticMarkup(
      createElement(MemberBoard, {
        members: [WK, BM],
        selectedId: null,
        onSelect: vi.fn(),
        activityOf: (id: string) =>
          id === WK_ID ? activity(WK_ID, { turn: { elapsedMs: 1_000, trigger: { kind: "user" } } }) : activity(BM_ID),
        issuesOf: () => 0,
        liveTurnsOf: () => [],
        age: (ms: number) => formatAge(ms),
        runtime: "host",
      }),
    );
    expect((html.match(/class="ss-live-dot"><\/span>/g) ?? []).length, "只有在跑的那一个有点").toBe(1);
  });

  // ⚠️ 原 harness 页那一行角色页签带的**告警角标**(四类需要注意的处数),合并之后
  // 挂在这里 —— 不搬就等于把那条可见性静默丢掉。
  it("⑩ 页签角标之二 = `roleIssueCount`(角色配置 的告警),与「欠活」各有一个 title", () => {
    // 构造一个 `promptUnits` 里带 `loaded: false` 的角色 ⇒ 它的 roleIssueCount 是 1
    const dirty = roleHarness("research_worker", "研究员", {
      promptUnits: [promptUnit(WK_ONLY_UNIT, { loaded: false, content: "" })],
    });
    const clean = roleHarness("business_manager", "业务经理");
    const roles = [dirty, clean];
    const issuesOf = (role: ProjectRole) => {
      const r = roles.find((x) => x.role === role);
      return r === undefined ? 0 : roleIssueCount(r);
    };
    // 那个数必须**真的**来自 `loaded: false`(不是手写的一个 1)
    expect(issuesOf("research_worker"), "roleIssueCount 没把缺单元算进去").toBe(1);
    expect(issuesOf("business_manager")).toBe(0);

    const activityOf = (id: string) =>
      id === WK_ID ? activity(WK_ID, { readyWorks: 2 }) : activity(BM_ID);
    const html = renderToStaticMarkup(
      createElement(MemberBoard, {
        members: [WK, BM],
        selectedId: null,
        onSelect: vi.fn(),
        activityOf,
        issuesOf,
        liveTurnsOf: () => [],
        age: (ms: number) => formatAge(ms),
        runtime: "host",
      }),
    );
    // 欠活 2 + harness 告警 1 ⇒ 两个 cinnabar 角标,而且各自的 title 说不同的事。
    // (措辞按「悬停收口」波次压短:钉的是「两件事分开说」,不是原来的句子长度。)
    expect((html.match(/data-tone="cinnabar"/g) ?? []).length, "欠活 + harness 告警 = 两个角标").toBe(2);
    // 角标带着自己的意思(2026-12-08,企业级打磨 P7:此前是两个光秃秃的数字,长得一模一样)
    expect(html).toContain("2 件待做");
    expect(html).toContain("配置 1 处");
    expect(html).toContain("角色配置有 1 处要注意");

    // 负样本:全部正常(告警 0)⇒ 只剩「欠活」那一个角标,告警那句一个字都不出现
    const okHtml = renderToStaticMarkup(
      createElement(MemberBoard, {
        members: [WK],
        selectedId: null,
        onSelect: vi.fn(),
        activityOf,
        issuesOf: () => 0,
        liveTurnsOf: () => [],
        age: (ms: number) => formatAge(ms),
        runtime: "host",
      }),
    );
    expect((okHtml.match(/data-tone="cinnabar"/g) ?? []).length, "正常时不该有告警角标").toBe(1);
    expect(okHtml).not.toContain("角色配置有");
  });
});

// ── 判据 6:零值不占版面 ────────────────────────────────────────

describe("⑥ 数量为 0 的事实不许占版面", () => {
  it("waitingWorks = 0 ⇒ 页面上不出现「在等别的工作项」", () => {
    const text = visible(renderWorker({ activity: activity(WK_ID, { readyWorks: 2, waitingWorks: 0 }) }));
    expect(text).toContain("马上能做 2 件");
    expect(text, "「在等别的工作项 0 件」占了版面").not.toContain("在等别的工作项");
  });

  it("exhaustedTodos = 0 ⇒ 不出现「不再自动重试」", () => {
    const text = visible(renderWorker({ activity: activity(WK_ID, { readyWorks: 1, exhaustedTodos: 0 }) }));
    expect(text).not.toContain("不再自动重试");
  });

  it("✅ 正样本(证明上面两条不是空转):> 0 时**必须**出现", () => {
    const text = visible(
      renderWorker({ activity: activity(WK_ID, { readyWorks: 2, waitingWorks: 3, exhaustedTodos: 4 }) }),
    );
    expect(text).toContain("马上能做 2 件");
    expect(text).toContain("在等别的工作项 3 件");
    expect(text).toContain("4 件活试了几次都没推进,平台不再自动重试");
  });

  it("三项全 0 ⇒ 那一行整个不渲染", () => {
    expect(debtFacts(activity(WK_ID, { readyWorks: 0, waitingWorks: 0, exhaustedTodos: 0 }))).toEqual([]);
    const text = visible(renderWorker({ activity: activity(WK_ID) }));
    expect(text).not.toContain("马上能做");
    expect(text).not.toContain("在等别的工作项");
    expect(text).not.toContain("不再自动重试");
  });
});

// ── 判据 7:条数来自真实数组 / SQL 真值 ──────────────────────────

describe("⑦ 「N 条」「N 件」的 N 必须来自真实数据", () => {
  it("工件数 = 传入数组的 length;每一件都在页面上", () => {
    const four = [
      artifact("a1", { title: "工件一" }),
      artifact("a2", { title: "工件二" }),
      artifact("a3", { title: "工件三" }),
      artifact("a4", { title: "工件四" }),
    ];
    const text = visible(renderWorker({ artifacts: four }));
    expect(text).toContain("他产出了什么工件 · 4 件");
    for (const a of four) expect(text).toContain(a.title);
    expect(text, "凭空多报了一件").not.toContain("· 5 件");
  });

  // ⚠️ 2026-10-26:原来这里有两条关于**对话条数**的判据(「用 `group.total`
  // 这个 SQL 真值」与「一条都没有时如实说 0」)。对话那块从「清单」改成
  // 「**全文**」(`AgentConversations`)之后,条数由**新端点**给
  // (`AgentConversationLineView.messageCount`,同样是 SQL `GROUP BY` 的真值)
  // ⇒ **两条判据一条没丢**,断言对象换成新组件的纯 props 展示件,
  // 搬到了 `tests/web/members-conversations.test.ts`。
  //
  // ⚠️ 这里保留的是**工件**那条 —— 它与对话无关,不受那次改动影响。

  it("一条都没有的成员:工件那栏如实说 0,而且说清是「还没有」", () => {
    const text = visible(renderWorker({ artifacts: [] }));
    expect(text).toContain("他产出了什么工件 · 0 件");
    expect(text).toContain("他还没有产出的工件。");
  });
});

// ── 判据 12–14(2026-12-08,企业级打磨 P7):已结项的项目 / 内部编号 / 措词同源 ──

describe("⑫ 已结项的项目没有「此刻」:面板不画运行态那一块", () => {
  const finishedHtml = renderWorker({ finished: true });

  it("不出现「此刻没在跑」「已跑」「手上的活」—— 快照带着运行态也不画", () => {
    const text = visible(finishedHtml);
    expect(text, "结了项的项目还说谁没在跑").not.toContain("此刻没在跑");
    expect(text).not.toContain("已跑");
    expect(text).not.toContain("手上的活");
    expect(text).not.toContain("接下来排给他的");
    expect(text).not.toContain("平台每");
  });

  it("做成了什么照常在:工件、说过的话、负责的工作项的入口都在", () => {
    const text = visible(finishedHtml);
    expect(text).toContain(WK_ARTIFACT_TITLE);
    expect(text).toContain("他产出了什么工件 · 2 件");
    expect(text).toContain("他说了什么");
    expect(text).toContain("负责的工作项");
  });

  it("✅ 正样本:进行中的项目(不传 finished)照旧有「此刻」那一块", () => {
    expect(visible(renderWorker())).toContain("手上的活");
  });

  it("已结项的项目连运行态那一份都不取;详情页把「结没结项」交给分段(只看代码,不看注释)", () => {
    const onScreen = (rel: string): string =>
      readFileSync(join(ROOT, rel), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    const section = onScreen("web/src/features/members/MembersSection.tsx");
    expect(section).toContain("|| finished ? null : projectId");
    expect(section).toContain("const finished = detailState.detail !== null && isProjectFinished(detailState.detail.status);");
    expect(onScreen("web/src/features/projects/ProjectDetailPage.tsx")).toContain(
      "<MembersSection projectId={projectId} detailState={detailState} />",
    );
  });
});

describe("⑬ 内部编号退进「技术细节」:阅读线上只有中文名", () => {
  it("「技术细节」之前不出现角色的内部编号与成员编号;折叠块里两个都有", () => {
    const html = renderWorker();
    const at = html.indexOf("技术细节");
    expect(at, "面板里没有「技术细节」这一块").toBeGreaterThan(-1);
    const reading = html.slice(0, at);
    expect(reading, "角色的内部编号出现在阅读线上").not.toContain("research_worker");
    expect(reading, "成员编号出现在阅读线上").not.toContain(WK_ID);
    expect(reading).toContain("研究员");
    const fold = html.slice(at);
    expect(fold).toContain("research_worker");
    expect(fold).toContain(WK_ID);
  });
});

describe("⑭ 措词与项目页同源:同一件事在两页上是同一句话", () => {
  it("「停住了,需要你看」与「平台不再自动重试」—— 与记录页那一档逐字相同", () => {
    const stalled = stopState({
      createdAt: 1,
      live: {
        runtime: "host",
        runningTurns: 0,
        openWorks: 2,
        pendingQuestions: 0,
        agents: [activity(WK_ID, { exhaustedTodos: 2 })],
        dispatch: DISPATCH,
      } as unknown as ProjectLiveView,
      turnsAfter: 0,
    });
    expect(stalled.key).toBe("stalled");
    expect(stalled.label).toBe("停住了,需要你看");
    expect(stalled.why).toContain("平台不再自动重试");
    // 成员页:卡上那一档的标签、面板里那句话
    const html = renderToStaticMarkup(
      createElement(MemberBoard, {
        members: [WK],
        selectedId: null,
        onSelect: vi.fn(),
        activityOf: () => activity(WK_ID, { exhaustedTodos: 2 }),
        issuesOf: () => 0,
        liveTurnsOf: () => [],
        age: (ms: number) => formatAge(ms),
        runtime: "host",
      }),
    );
    expect(visible(html)).toContain(stalled.label);
    expect(visible(html)).toContain("平台不再自动重试");
    expect(visible(html), "停住了还说「此刻没在跑」").not.toContain("此刻没在跑");
  });

  it("读不到的时候不说停;在跑的时候也不说停", () => {
    const stalledActivity = activity(WK_ID, { exhaustedTodos: 2 });
    expect(memberStalled("host", stalledActivity)).toBe(true);
    expect(memberStalled("unavailable", stalledActivity)).toBe(false);
    expect(memberStalled(null, stalledActivity)).toBe(false);
    expect(memberStalled("host", null)).toBe(false);
    expect(memberStalled("host", activity(WK_ID, { exhaustedTodos: 2, turn: { elapsedMs: 1, trigger: { kind: "user" } } }))).toBe(false);
    // 还有能开工的活 ⇒ 不算停
    expect(
      memberStalled("host", activity(WK_ID, { exhaustedTodos: 2, todos: [{ kind: "review_work", label: "x", attempts: 0, maxAttempts: 3, target: null }] })),
    ).toBe(false);
  });

  it("成员板上方那一句与概览页同一个函数(liveHeadline),不再自己列三个统计数", () => {
    expect(
      liveHeadline({
        runtime: "host",
        runningTurns: 2,
        openWorks: 3,
        pendingQuestions: 1,
        agents: [],
        dispatch: DISPATCH,
      } as unknown as ProjectLiveView),
    ).toBe("此刻 2 轮工作在做 · 没做完的活 3 件 · 等着开工 0 件 · 待你回答 1 个 · 平台每 10 秒自动检查一次(上次是 4 秒前)");
    const section = readFileSync(join(ROOT, "web/src/features/members/MembersSection.tsx"), "utf8");
    expect(section).toContain("liveHeadline(live.data)");
    // 只看代码(注释里记着旧说法,那不是屏幕上的字)—— 与 text-budget 同一条剥注释的写法
    const onScreen = section.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(onScreen, "旧的三个统计数(在跑轮次 / 未终态工作项)还在").not.toContain("未终态工作项");
    expect(onScreen).not.toContain("在跑轮次");
  });
});

// ── 判据 8 已移动 ────────────────────────────────────────────────
//
// 原来的判据 ⑧「角色能力面:工具面『求解不了』不许显示成『0 个』」断言的是
// `MemberPane` 里那块**只读的**能力面。2026-10-06 把「成员 + harness」两个页签
// 合并时,那块视图整块删掉(换成可写的 harness 面板),三条判据**一条没丢**:
// **整组挪到 `tests/web/harness-by-role.test.ts` 的判据 ⑤**,断言对象换成
// `HarnessRolePane`(它自己就实现了那三例:求解不了 ≠ 0、正样本 0 个、
// blockedByCeiling 与 ceiling 条目可见)。
//
// 这里不再重复一份 —— 同一条判据在两个文件里各写一遍,正是这次要清掉的重复。

// ── 判据 9:时间真的在走(展示层面的推进)────────────────────────

describe("⑨ 年龄会随本地时间往前推(时间看起来在走)", () => {
  it("formatAge 的粒度:秒 → 分 → 时 → 天,非法值不猜", () => {
    expect(formatAge(0)).toBe("0 秒");
    expect(formatAge(12_000)).toBe("12 秒");
    expect(formatAge(59_999)).toBe("59 秒");
    expect(formatAge(65_000)).toBe("1 分 5 秒");
    // 整的那一档不拖一个「0」:与 `lib/duration.ts` 的「1 小时」同一种写法
    expect(formatAge(3_600_000)).toBe("1 小时");
    expect(formatAge(180_000)).toBe("3 分");
    expect(formatAge(90_000_000)).toBe("1 天 1 小时");
    expect(formatAge(3_720_000)).toBe("1 小时 2 分");
    expect(formatAge(-1)).toBe("—");
    expect(formatAge(Number.NaN)).toBe("—");
  });

  it("elapsedSinceFetch:没有快照时加 0;时钟回拨不给负数", () => {
    expect(elapsedSinceFetch(null, 99_999)).toBe(0);
    expect(elapsedSinceFetch(1_000, 4_500)).toBe(3_500);
    expect(elapsedSinceFetch(1_000, 500)).toBe(0);
  });

  it("快照 ageMs=10s、本地已过 5s ⇒ 屏上是 15 秒(加法只影响显示)", () => {
    const text = visible(
      renderWorker({
        activity: activity(WK_ID, { turn: { elapsedMs: 10_000, trigger: { kind: "user" } } }),
        fetchedAt: 1_000,
        now: 6_000,
      }),
    );
    expect(text).toContain("已跑 15 秒");
  });
});

// ── 判据 ⑪:`member-conversations` 读不到 ≠「他没有说过话」 ────────────
//
// 2026-10-06 合并 harness 到成员页时,页面上**唯一**渲染 `conversations.error`
// 的那一处被删掉了 ⇒ 端点失败时每个人的对话块都会显示「还没有发言。」(0 条),
// 而那句话是假的:这一次请求根本没成功。两者在屏幕上一模一样,所以必须分开。
//
// ⚠️ **2026-10-26:这条判据搬走了,但没丢** —— 对话那块从「清单」改成「全文」
// 之后,读面与端点都换了(`AgentConversations` + 新的 agent 级端点),所以
// 断言对象换成新组件,文件是 `tests/web/members-conversations.test.ts`。
// 判据本身(「读不到」不许显示成「0 条」/「他没说过话」)逐字保留在那里。
describe("⑪ 对话记录「读不到」不许显示成「没有发言」", () => {
  it("这条判据已经搬到 `tests/web/members-conversations.test.ts`(见上面的注释)", () => {
    // ⚠️ 这里**故意不断言任何东西**:断言对象(那个 prop)已经不存在了,
    // 留一个空的 `it` 会让人以为这里还有判据。真正的判据在
    // `tests/web/members-conversations.test.ts` 的判据 ④。
    expect(true).toBe(true);
  });
});

// ── 判据 15–16(2026-12-08,企业级打磨 P7):同一句话只说一遍 / 空的摘要行不占位 ──

describe("⑮ 「试了几次都没推进」只有一种写法,面板里只说一遍", () => {
  const SENTENCE = "件活试了几次都没推进,平台不再自动重试";

  it("卡上那一行、事实行、「接下来」下面那句是同一句话(此前三处各写一遍,「2 件」「有 2 件活」来回漂)", () => {
    expect(exhaustedFact(2)).toBe(`2 ${SENTENCE}`);
    expect(memberLine({ activity: activity(WK_ID, { exhaustedTodos: 2 }), streaming: null, finished: null })).toBe(exhaustedFact(2));
    expect(debtFacts(activity(WK_ID, { exhaustedTodos: 2 }))).toEqual([exhaustedFact(2)]);
    expect(debtFacts(activity(WK_ID, { exhaustedTodos: 2 }), { withExhausted: false })).toEqual([]);
  });

  it("清单为空 ⇒ 在「接下来排给他的」下面说一次(不在事实行再说一遍);清单不为空 ⇒ 回到事实行说一次", () => {
    const emptyList = visible(renderWorker({ activity: activity(WK_ID, { readyWorks: 1, exhaustedTodos: 2 }) }));
    expect(emptyList.split(SENTENCE).length - 1, "这句话在面板里出现的次数").toBe(1);
    expect(emptyList).toContain(`现在没有排给他的活 —— 但${exhaustedFact(2)}。`);

    const todo = { kind: "review_work" as const, label: "审查产出:接口说明", attempts: 1, maxAttempts: 3, target: "w9" };
    const withList = visible(renderWorker({ activity: activity(WK_ID, { todos: [todo], exhaustedTodos: 1 }) }));
    expect(withList.split(SENTENCE).length - 1, "这句话在面板里出现的次数").toBe(1);
    expect(withList).toContain("审查产出:接口说明");
    expect(withList, "清单不为空时不写「现在没有排给他的活」").not.toContain("现在没有排给他的活");
  });
});

describe("⑯ 摘要行有话才出现(已结项的项目里它常常是空的)", () => {
  const EMPTY_ROW = /<div class="flex flex-wrap items-center gap-x-3 gap-y-1"><\/div>/;

  it("已结项 + 名字与角色名相同 + 没有方向 ⇒ 不渲染一个空的摘要行", () => {
    const html = renderWorker({ finished: true, member: { ...WK, displayName: "研究员", specialization: null } });
    expect(html).not.toMatch(EMPTY_ROW);
  });

  it("✅ 正样本:有方向(两个执行角色)照旧渲染那一行", () => {
    const html = renderWorker({
      finished: true,
      member: { ...WK, displayName: "研究员", specialization: "engineering" },
    });
    expect(html).not.toMatch(EMPTY_ROW);
    expect(visible(html)).toContain("方向 工程");
  });
});
