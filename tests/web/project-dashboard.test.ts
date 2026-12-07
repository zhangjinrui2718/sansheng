/**
 * 项目页的**仪表盘** —— 判据(`lib/dashboard.ts`)+ 接线
 *
 * ── 测什么 ────────────────────────────────────────────────────────
 *
 * 1. **「最要紧」是排序,不是评价** —— 档位顺序**写死在一处**(`PRIORITY`),
 *    每一档都有**该去的地方**(能点过去),没有地址的档位必须**明说它没有**。
 * 2. **读不到 ≠ 没事** —— 运行态读不到时,第一档是 `unreadable`,
 *    **不是** `none`。这一条与 `ProjectLiveView.runtime = "unavailable"`、
 *    `DataState` 的四态同源:「不知道」与「没有」在屏幕上长得一模一样。
 * 3. **计数不许自己数** —— 数字读服务端算好的 `detail.counts`;
 *    自己数一遍会与左栏徽标漂开,而**两个地方显示不同的数字**是最难查的一类病。
 * 4. **一个实体只渲染一处** —— 项目页**不再**渲染工作项列表
 *    (它与工作项页各渲染一遍同一个实体,而两处各渲染一遍的地方,**关联必然丢**)。
 *
 * ⚠️ 判据里刻意**没有**「排版好不好看」:那不是判据,是审美。
 *
 * ── 2026-12-05(领域模型重构批 1)──────────────────────────────────
 * 仪表盘从项目首页搬进**项目详情的「概览」分段**(`features/projects/ProjectOverview.tsx`;
 * `routes/ProjectDetail.tsx` 拆成概览 / 记录两个文件)。项目从地址来、由外壳当 prop 给 ——
 * 于是多出一条判据:**每张卡、每一档的地址都自带项目**(界面里没有「当前项目」,
 * 不带项目的地址落到项目页就是「找不到这个项目」)。
 */
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  PRIORITY,
  countCards,
  costWarning,
  nextThing,
  outcomeCards,
  overviewCardsOf,
} from "../../web/src/lib/dashboard";
import type { DashboardFacts, NextThingKey } from "../../web/src/lib/dashboard";
import { DashboardCards } from "../../web/src/components/dashboard/DashboardCards";
import { NoticeBody } from "../../web/src/features/projects/ProjectRecords";
import { CostSummary } from "../../web/src/features/projects/Cost";
import { platformNoticeLabel } from "../../web/src/lib/platformNotices";
import { toHash } from "../../web/src/app/router";
import type {
  BlockerView,
  ProjectDetail,
  ProjectLiveView,
  ProjectUsageView,
  WorkView,
} from "../../shared/types/platform";

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string): string => readFileSync(join(here, "..", "..", rel), "utf8");

const projectOverview = read("web/src/features/projects/ProjectOverview.tsx");
const projectRecords = read("web/src/features/projects/ProjectRecords.tsx");
const dashboard = read("web/src/lib/dashboard.ts");
// v5(2026-11-20):右栏收件箱退场,详情实例的唯一落点搬到了对话页本体。
const chatSurface = read("web/src/features/chat/ChatSurface.tsx");

/** 去掉注释再找 —— 注释里写着反面教材会让 grep 命中假阳性。 */
const stripComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

// ── 夹具 ──────────────────────────────────────────────────────────

const work = (over: Partial<WorkView> = {}): WorkView =>
  ({
    id: "w_1",
    projectId: "p_1",
    title: "写调研",
    goal: "写调研",
    status: "in_progress",
    assigneeAgentId: "a_9",
    assigneeName: "研究员",
    parentWorkId: null,
    dependsOn: [],
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...over,
  }) as WorkView;

const blocker = (over: Partial<BlockerView> = {}): BlockerView =>
  ({
    id: "b_1",
    projectId: "p_1",
    title: "等第三方接口",
    detail: "",
    severity: "high",
    status: "open",
    raisedByAgentId: "a_9",
    blockedWorkIds: ["w_1"],
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...over,
  }) as BlockerView;

const live = (over: Partial<ProjectLiveView> = {}): ProjectLiveView =>
  ({
    runtime: "ok",
    runningTurns: 0,
    ...over,
  }) as ProjectLiveView;

const facts = (over: Partial<DashboardFacts> = {}): DashboardFacts => ({
  projectId: "p_1",
  works: { data: [], loading: false, error: null },
  blockers: { data: [], loading: false, error: null },
  pendingQuestions: { count: 0, loading: false, error: null },
  pendingAcceptance: { count: 0, loading: false, error: null },
  live: live(),
  liveState: { loading: false, error: null },
  ...over,
});

// ── 判据 ──────────────────────────────────────────────────────────

describe("「现在最要紧的一件事」:档位顺序", () => {
  it("档位集合是闭合的 —— 顺序写死在一处", () => {
    expect([...PRIORITY]).toEqual([
      "next_unreadable",
      "next_high_blocker",
      "next_waiting_client",
      "next_waiting_acceptance",
      "next_stalled_work",
      "next_running",
      "next_none",
    ]);
  });

  it("① 运行态读不到 ⇒ 第一档是「读不到」,绝不是「没有待办」", () => {
    const t = nextThing(facts({ live: null }));
    expect(t.key).toBe("next_unreadable");
    // ⚠️ 负样本:「一切正常」是这里最容易写出来的一句**自信的假话**。
    expect(t.key).not.toBe("next_none");
    expect(t.label).toContain("读不到");
    // 读不到时**不许**给一个地址 —— 指到某处去等于说「那里有你该看的东西」。
    expect(t.to).toBeNull();
  });

  it("①b 运行态明确是 unavailable(不是 null)⇒ 同样判「读不到」", () => {
    const t = nextThing(facts({ live: live({ runtime: "unavailable" }) }));
    expect(t.key).toBe("next_unreadable");
  });

  it("② 高危阻塞 ⇒ 排第一,而且带地址", () => {
    const t = nextThing(
      facts({
        blockers: { data: [blocker({ severity: "critical" })], loading: false, error: null },
        pendingQuestions: { count: 3, loading: false, error: null },
      }),
    );
    expect(t.key).toBe("next_high_blocker");
    // ⚠️ 地址必须带**项目 id** —— 阻塞只存在于某一个项目里,
    // 不带 id 的地址是「半个地址」:它只在「你正好在看那个项目」时成立。
    expect(t.to).not.toBeNull();
    expect(toHash(t.to!)).toContain("project=p_1");
    expect(toHash(t.to!)).toContain("blocker=b_1");
    // 落在项目详情的「记录」分段(阻塞住在那里)
    expect(toHash(t.to!)).toContain("section=records");
  });

  it("②b 低危阻塞**不**触发这一档(严重度是判据的一部分)", () => {
    const t = nextThing(
      facts({ blockers: { data: [blocker({ severity: "low" })], loading: false, error: null } }),
    );
    expect(t.key).not.toBe("next_high_blocker");
  });

  it("②c 已解决的阻塞**不**触发这一档", () => {
    const t = nextThing(
      facts({ blockers: { data: [blocker({ status: "resolved" })], loading: false, error: null } }),
    );
    expect(t.key).not.toBe("next_high_blocker");
  });

  it("③ 等甲方答 ⇒ 排在「停了的工作项」之前(球在甲方那边)", () => {
    const t = nextThing(
      facts({
        pendingQuestions: { count: 2, loading: false, error: null },
        works: { data: [work({ status: "failed" })], loading: false, error: null },
      }),
    );
    expect(t.key).toBe("next_waiting_client");
    // 还不知道这个项目的项目对话是哪一条(`conversationId` 可省)⇒ 按项目的旧地址,
    // 它自带项目(不带就落不到这个项目的提问上);由地址助手对齐到那条项目对话
    expect(t.to).toEqual({ route: "chat", params: { project: "p_1" } });
  });

  it("③' 知道这个项目的项目对话是哪一条 ⇒ 直接给那一条的地址,不再绕旧地址(批 4)", () => {
    const t = nextThing(
      facts({
        conversationId: "c_1",
        pendingQuestions: { count: 2, loading: false, error: null },
      }),
    );
    expect(t.to).toEqual({ route: "chat", params: { conversation: "c_1" } });
    expect(toHash(t.to!)).toBe("#/chat?conversation=c_1");
    // ⚠️ 负样本自检:没带 `conversationId` 时不会凭空长出一个对话 id
    expect(nextThing(facts({ pendingQuestions: { count: 2, loading: false, error: null } })).to).not.toEqual(
      t.to,
    );
  });

  it("④ 等甲方验收 ⇒ 落到项目详情的「交付物」分段,地址自带项目", () => {
    const t = nextThing(
      facts({ pendingAcceptance: { count: 1, loading: false, error: null } }),
    );
    expect(t.key).toBe("next_waiting_acceptance");
    expect(t.to).toEqual({ route: "projects", params: { project: "p_1", section: "deliverables" } });
  });

  it("⑤ 停了的工作项(失败)⇒ 这一档说「平台会自己重划范围」", () => {
    const t = nextThing(
      facts({ works: { data: [work({ status: "failed" })], loading: false, error: null } }),
    );
    expect(t.key).toBe("next_stalled_work");
    expect(t.action).toContain("不需要你动作");
    // 变异自检:项目换了,地址跟着换(地址取自 `facts.projectId`,不是写死的)
    const other = nextThing(facts({ projectId: "p_9", works: { data: [work({ status: "failed" })], loading: false, error: null } }));
    expect(toHash(other.to!)).toContain("project=p_9");
  });

  it("⑥ 正在跑 ⇒ 有这一档,但明说「不需要你动作」", () => {
    const t = nextThing(facts({ live: live({ runningTurns: 2 }) }));
    expect(t.key).toBe("next_running");
    expect(t.action).toContain("不需要你动作");
  });

  it("⑦ 真的没有 ⇒ 明说「此刻没有等你动作的事」,不许编一件出来充数", () => {
    const t = nextThing(facts());
    expect(t.key).toBe("next_none");
    expect(t.label).toContain("没有");
    expect(t.to).toBeNull();
  });

  it("⚠️ 每一档都要说清「要不要你动作」", () => {
    const keys: NextThingKey[] = [...PRIORITY];
    for (const key of keys) {
      const t = nextThing(factsFor(key));
      expect(t.action.length).toBeGreaterThan(0);
      expect(t.why.length).toBeGreaterThan(0);
    }
  });
});

/** 造出「恰好落在某一档」的事实。 */
function factsFor(key: NextThingKey): DashboardFacts {
  switch (key) {
    case "next_unreadable":
      return facts({ live: null });
    case "next_high_blocker":
      return facts({ blockers: { data: [blocker()], loading: false, error: null } });
    case "next_waiting_client":
      return facts({ pendingQuestions: { count: 1, loading: false, error: null } });
    case "next_waiting_acceptance":
      return facts({ pendingAcceptance: { count: 1, loading: false, error: null } });
    case "next_stalled_work":
      return facts({ works: { data: [work({ status: "failed" })], loading: false, error: null } });
    case "next_running":
      return facts({ live: live({ runningTurns: 1 }) });
    case "next_none":
      return facts();
  }
}

describe("计数卡", () => {
  it("每张卡都带一个能解析的地址", () => {
    const cards = countCards(
      {
        works: 5,
        openWorks: 2,
        artifacts: 9,
        pendingQuestions: 1,
        openBlockers: 0,
        pendingAcceptance: 0,
      },
      "p_1",
    );
    expect(cards.map((c) => c.key)).toEqual(["works", "openWorks", "artifacts", "blockers", "questions", "acceptance"]);
    for (const c of cards) {
      expect(c.to).not.toBeNull();
      const href = toHash(c.to!);
      expect(href.startsWith("#/")).toBe(true);
      // ⚠️ 每张卡都自带项目 —— 界面里没有「当前项目」了,不带项目的地址是半个地址
      expect(href, `${c.key} 这张卡不带项目`).toContain("project=p_1");
    }
  });

  it("⚠️ 地址里的项目取自入参(写死一个项目 = 所有项目的卡都指到同一个地方)", () => {
    const cards = countCards(
      {
        works: 1,
        openWorks: 1,
        artifacts: 1,
        pendingQuestions: 1,
        openBlockers: 1,
        pendingAcceptance: 1,
      },
      "p_9",
    );
    expect(cards).toHaveLength(6);
    for (const c of cards) expect(toHash(c.to!), `${c.key} 没跟着入参换项目`).toContain("project=p_9");
  });

  it("⚠️ 计数卡(「待答」)知道是哪一条 ⇒ 直接给那一条的地址,不绕旧地址(批 4);其余五张照旧带项目分段", () => {
    const facts: Parameters<typeof countCards>[0] = {
      works: 1, openWorks: 1, artifacts: 1, pendingQuestions: 1, openBlockers: 1, pendingAcceptance: 1,
    };
    const cards = countCards(facts, "p_1", "c_1");
    const questions = cards.find((c) => c.key === "questions");
    expect(questions?.to).toEqual({ route: "chat", params: { conversation: "c_1" } });
    expect(toHash(questions!.to!)).toBe("#/chat?conversation=c_1");
    for (const c of cards) {
      if (c.key === "questions") continue;
      expect(toHash(c.to!), `${c.key} 这张卡`).toContain("project=p_1");
    }
    // 不知道是哪一条 ⇒ 仍是自带项目的旧地址(由地址对齐那一处落到它的项目对话);不凭空长出一个对话 id
    const legacy = countCards(facts, "p_1").find((c) => c.key === "questions");
    expect(legacy?.to).toEqual({ route: "chat", params: { project: "p_1" } });
  });

  it("⚠️ 阻塞那张卡带项目 id —— 阻塞只存在于某一个项目里", () => {
    const cards = countCards(
      {
        works: 0,
        openWorks: 0,
        artifacts: 0,
        pendingQuestions: 0,
        openBlockers: 1,
        pendingAcceptance: 0,
      },
      "p_1",
    );
    const b = cards.find((c) => c.key === "blockers");
    expect(b).toBeDefined();
    expect(toHash(b!.to!)).toContain("project=p_1");
    // 且各卡落在各自的分段里(工作项 / 工件 / 记录 / 交付物;「待答」去对话页)
    const sectionOfCard = (key: string): string | undefined => {
      const c = cards.find((x) => x.key === key);
      return c?.to?.route === "projects" ? c.to.params["section"] : undefined;
    };
    expect(sectionOfCard("works")).toBe("works");
    expect(sectionOfCard("openWorks")).toBe("works");
    expect(sectionOfCard("artifacts")).toBe("artifacts");
    expect(sectionOfCard("blockers")).toBe("records");
    expect(sectionOfCard("acceptance")).toBe("deliverables");
    // 「待答」去对话页:不知道那条项目对话时是按项目的旧地址
    expect(cards.find((c) => c.key === "questions")?.to).toEqual({ route: "chat", params: { project: "p_1" } });
    // 知道时直接给那一条(批 4:项目列表带着 `conversationId`,不用绕重定向)
    const known = countCards(
      {
        works: 0,
        openWorks: 0,
        artifacts: 0,
        pendingQuestions: 1,
        openBlockers: 0,
        pendingAcceptance: 0,
      },
      "p_1",
      "c_1",
    );
    expect(known.find((c) => c.key === "questions")?.to).toEqual({ route: "chat", params: { conversation: "c_1" } });
  });
});

describe("排版:卡片是真链接", () => {
  it("链接是真 <a href> —— 右键复制 / 中键 / 后退三件全靠它", () => {
    const cards = countCards(
      {
        works: 5,
        openWorks: 2,
        artifacts: 9,
        pendingQuestions: 1,
        openBlockers: 0,
        pendingAcceptance: 0,
      },
      "p_1",
    );
    const html = renderToStaticMarkup(
      createElement(DashboardCards, { cards, next: nextThing(facts()) }),
    );
    expect(html).toContain("<a ");
    expect(html).toContain('href="#/projects?project=p_1&amp;section=works"');
    // ⚠️ 负样本:onClick 改 hash 会让「右键复制地址」消失,而页面看起来一模一样。
    expect(html).not.toContain("onclick");
  });
});

// ── 接线(源码级)────────────────────────────────────────────────────

describe("接线:项目详情的概览分段 = 仪表盘", () => {
  it("⚠️ 概览**不再**渲染工作项列表 —— 一个实体只渲染一处(列表在「工作项」分段)", () => {
    // 负样本。改版前这里是 `detail.works.map(...)`。
    expect(stripComments(projectOverview)).not.toContain("detail.works.map(");
  });

  it("概览挂了仪表盘", () => {
    expect(projectOverview).toContain("<DashboardCards");
  });

  it("⚠️ 计数读服务端算好的 detail.counts —— 不许自己数一遍", () => {
    // 自己数一遍会与左栏徽标漂开,而「两个地方显示不同的数字」是最难查的一类病。
    // 2026-12-08(P6):页面把详情**原样**交给判据层(`overviewCardsOf`),数字只在判据层读 ——
    // 页面上一个 `.counts.` 都不该剩(留一处就多一处会漂的地方)。
    const page = stripComments(projectOverview);
    expect(page).not.toMatch(/\.counts\./);
    expect(page).toMatch(/overviewCardsOf\(detail, projectId, conversationId, finished\s*\?/);
    const lib = stripComments(dashboard);
    expect(lib).toContain("detail.counts.works");
    expect(lib).toContain("detail.counts.pendingAcceptance");
    expect(lib).not.toMatch(/\.works\.length|\.artifacts\.length/);
  });

  it("⚠️ 档位名只允许出现在 lib/dashboard.ts —— 页面不许自己判「哪件最要紧」", () => {
    const page = stripComments(projectOverview);
    // ⚠️ 档位名带 `next_` 前缀是有意的:**`orgState.ts` 的派生状态里已经有
    // `waiting_client` / `unreadable` 两个同名键**(那是「组织运行态」那一套)。
    // 两套**不同的**状态机用同一批词 ⇒ grep 一次出来两个意思 ⇒ 前缀把它们隔开。
    for (const key of PRIORITY) {
      expect(page).not.toContain(`"${key}"`);
    }
    // 而「怎么算」只能有一处:页面调 `nextThing(`。
    expect(page).toContain("nextThing(");
  });

  it("⚠️ 表态卡的取数层仍只有一个实例(2026-12-05 起是 useBmActions,唯一落点 = ChatSurface)", () => {
    // 多个 hook 实例 = 多份 loading = 「一处写加载中、另一处写没有」。
    // v5 判据变更记录(2026-11-20):原判据在 ChatRightRail(R-A),右栏退场后
    // 搬到这里 —— 判据本身没变(详情实例唯一),变的是落点。
    // 2026-12-05(业务经理那条流,批 1.2):那条流跨项目之后,表态的事实从
    // `GET /api/bm/actions` 来(每个项目一份,`useBmActions` 一份取数实例同时喂
    // 行动区与塌缩事实)—— 对话页不再取单个项目的详情(`useProjectDetail(` 在
    // ChatSurface 里出现 0 次)。判据还是那一条:取数实例唯一。
    expect(chatSurface).not.toContain("useProjectDetail(");
    const readers = [
      chatSurface,
      read("web/src/features/chat/MessageList.tsx"),
      read("web/src/features/chat/ActionRail.tsx"),
      read("web/src/features/chat/StreamFacts.tsx"),
    ];
    expect(readers.filter((f) => f.includes("useBmActions(")).length).toBe(1);
  });

  it("⚠️ 概览分段的项目来自外壳(地址),不读 store 的「当前项目」", () => {
    const page = stripComments(projectOverview);
    expect(page).toContain("<DashboardCards cards={cards} next={next} />");
    expect(page).not.toMatch(/useChatStore\(\(s\) => s\.projectId\)/);
    expect(page).not.toMatch(/selectProject\(/);
    expect(page).not.toMatch(/useConversationsStore\(/);
    // `facts.projectId` 必须真被用上(写死一个常量项目 = 所有项目的卡都指到同一个地方)
    expect(page).toMatch(/projectId,\s+conversationId,\s+works:\s*\{/);
    expect(page).toMatch(/overviewCardsOf\(detail, projectId, conversationId, finished/);
    // 批 4:「等你答」的地址靠**这个项目**的项目对话 —— 从项目列表里按当前项目找,
    // 不是「此刻打开的那条对话」(那可能是别的项目的,或者一条没挂项目的)
    expect(page).toMatch(
      /useProjectsStore\(\(s\) => s\.projects\.find\(\(p\) => p\.id === projectId\)\?\.conversationId\)/,
    );
  });
});

// ── 2026-12-08(企业级打磨 P6):已结项的项目只说成果 ────────────────
//
// 结项之后没有「此刻」:概览不再说「现在最要紧的一件事」,也不出那一排 0
// (没做完 0 / 阻塞 0 / 待答 0 / 待验收 0),只说做成了什么。
describe("概览出哪一组卡片:进行中 = 计数,已结项 = 成果", () => {
  const COUNTS = { works: 11, openWorks: 0, artifacts: 9, pendingQuestions: 0, openBlockers: 0, pendingAcceptance: 0 };
  const verdict = (id: string, v: string) => ({ id, verdict: v }) as unknown as ProjectDetail["recentDeliveryVerdicts"][number];
  const detailOf = (
    status: string,
    extra: Partial<Pick<ProjectDetail, "recentDeliveryVerdicts" | "awaitingAcceptance">> = {},
  ): Pick<ProjectDetail, "counts" | "recentDeliveryVerdicts" | "awaitingAcceptance" | "status"> =>
    ({
      status,
      counts: COUNTS,
      recentDeliveryVerdicts: [],
      awaitingAcceptance: [],
      ...extra,
    }) as unknown as Pick<ProjectDetail, "counts" | "recentDeliveryVerdicts" | "awaitingAcceptance" | "status">;

  it("进行中的项目出六张计数卡 —— 与 countCards 逐张相同(没有第二套算法)", () => {
    const cards = overviewCardsOf(detailOf("active"), "p_1", "c_1");
    expect(cards).toEqual(countCards(COUNTS, "p_1", "c_1"));
    // 草稿 / 暂停 / 待收货都还是「进行中」的那一组(只有两个终态算结项)
    for (const s of ["draft", "paused", "awaiting_acceptance"]) {
      expect(overviewCardsOf(detailOf(s), "p_1").map((c) => c.key)).toEqual([
        "works", "openWorks", "artifacts", "blockers", "questions", "acceptance",
      ]);
    }
  });

  /** 交付物清单读面的三种状态。 */
  const OUTCOME = { data: { total: 5, accepted: 2, internal: 1 }, loading: false, error: null } as const;

  it("已结项 / 已放弃的项目出四张成果卡 —— 那一排 0 不再出现", () => {
    for (const s of ["done", "abandoned"]) {
      const cards = overviewCardsOf(detailOf(s), "p_1", undefined, OUTCOME);
      expect(cards.map((c) => c.key), s).toEqual(["deliverables", "accepted", "artifacts", "works"]);
      expect(cards.map((c) => c.label), s).toEqual(["交付物", "已验收", "工件", "工作项"]);
      expect(cards.map((c) => c.value), s).toEqual([5, 2, 9, 11]);
      for (const c of cards) expect(toHash(c.to!), `${s} ${c.key} 这张卡不带项目`).toContain("project=p_1");
    }
    const sections = overviewCardsOf(detailOf("done"), "p_1", undefined, OUTCOME).map((c) => (c.to?.route === "projects" ? c.to.params["section"] : null));
    expect(sections).toEqual(["deliverables", "deliverables", "artifacts", "works"]);
    // 其中有内部记录(不交给你的)⇒ 悬停里说清,数与「交付物」分段的「全部 5」是同一个
    expect(overviewCardsOf(detailOf("done"), "p_1", undefined, OUTCOME)[0]?.title).toContain("内部记录 1 份");
    expect(overviewCardsOf(detailOf("done"), "p_1", undefined, { ...OUTCOME, data: { total: 5, accepted: 2, internal: 0 } })[0]?.title).not.toContain("内部记录");
  });

  it("⚠️ 「交付物 / 已验收」两个数只认交付物清单的读面(与「交付物」分段是同一份)—— 不从详情里拼", () => {
    // 2026-12-08 走查实测:第一版拿「有过裁决的 + 还没验收的」当交付物数,一个交付过东西的已结项项目显示「交付物 0」。
    // 这里详情里两份清单都是空的,而清单读面说有 5 份 ⇒ 卡片必须说 5。
    const cards = overviewCardsOf(detailOf("done"), "p_1", undefined, OUTCOME);
    expect(cards[0]?.value).toBe(5);
    expect(cards[1]?.value).toBe(2);
  });

  it("⚠️ 读面没给 / 读不到 ⇒ 那两张卡说「读不到」,不编一个数;工件与工作项照旧", () => {
    for (const outcome of [undefined, { data: null, loading: false, error: "读不到交付物" }]) {
      const cards = overviewCardsOf(detailOf("done"), "p_1", undefined, outcome);
      expect(cards.map((c) => c.value)).toEqual([null, null, 9, 11]);
    }
    const html = renderToStaticMarkup(
      createElement(DashboardCards, { cards: overviewCardsOf(detailOf("done"), "p_1", undefined), next: null }),
    );
    expect(html.match(/读不到/g)).toHaveLength(2);
  });

  it("一份都没交付过的已结项项目如实出 0(不编数,也不藏卡)", () => {
    expect(outcomeCards({ deliverables: 0, accepted: 0, internal: 0, artifacts: 3, works: 4 }, "p_1").map((c) => c.value)).toEqual([0, 0, 3, 4]);
  });

  it("进行中的项目即使给了交付物清单,也不出成果卡(判据只看状态)", () => {
    const cards = overviewCardsOf(detailOf("active"), "p_1", "c_1", OUTCOME);
    expect(cards.some((c) => c.key === "accepted")).toBe(false);
    expect(cards).toEqual(countCards(COUNTS, "p_1", "c_1"));
  });
});

describe("「现在最要紧的一件事」这张卡可以不出", () => {
  const cards = countCards({ works: 1, openWorks: 1, artifacts: 1, pendingQuestions: 0, openBlockers: 0, pendingAcceptance: 0 }, "p_1");

  it("next = null ⇒ 卡片那一排照出,「最要紧」那一张不渲染", () => {
    const html = renderToStaticMarkup(createElement(DashboardCards, { cards, next: null }));
    expect(html).toContain('href="#/projects?project=p_1&amp;section=works"');
    expect(html).not.toContain("ss-dashboard-next");
    expect(html).not.toContain("data-next-key");
    expect(html).not.toContain("现在最要紧的一件事");
  });

  it("⚠️ 仪器自检:给了 next 就渲染(上一条不是因为选择器写错才绿的)", () => {
    const html = renderToStaticMarkup(createElement(DashboardCards, { cards, next: nextThing(facts({ live: live({ runningTurns: 2 }) })) }));
    expect(html).toContain("ss-dashboard-next");
    expect(html).toContain('data-next-key="next_running"');
    expect(html).toContain("有 2 轮工作正在做");
    expect(html).toContain('href="#/projects?project=p_1&amp;section=members"');
  });

  it("每一档的话都是普通话:不印库里的英文取值,也不把页面指向已经不存在的地方", () => {
    for (const key of [...PRIORITY]) {
      const t = nextThing(factsFor(key));
      expect(`${t.label}${t.why}${t.action}`, key).not.toMatch(/[a-z]+\/[a-z]+|open\/|high\/|failed\/|对话页|行动区|输入区|球在你/);
    }
    const high = nextThing(factsFor("next_high_blocker"));
    expect(high.label).toBe("有 1 个严重阻塞没解决");
    expect(high.why).toBe("「等第三方接口」还没处理,标成了「重」");
    expect(high.action).toContain("要你动作");
    const stalled = nextThing(factsFor("next_stalled_work"));
    expect(stalled.why).toContain("做失败了或被卡住");
    expect(stalled.action).toBe("暂时不需要你动作");
  });
});

describe("已结项的项目:概览与记录都没有「此刻」", () => {
  const page = stripComments(projectOverview);

  it("⚠️ 运行态那一份按「已结项」决定取不取(传 null = 不发请求);「最要紧」那张卡也不出", () => {
    // 判据只有一处:`isProjectFinished(detail.status)`(与左栏分组、项目列表的圆点、状态表是同一个)。
    // 钉的是**定义的那一行**:页面上另有一处也读 `isProjectFinished(detail.status)`(结项项目的提问说明),
    // 只钉函数名的话,把定义改成恒假也不会红(变异 O3 第一轮就是这样漏网的)。
    expect(page).toContain("const finished = detail !== null && isProjectFinished(detail.status);");
    // 详情读到之前不知道结没结项 ⇒ 先不取(否则已结项的项目第一帧也会打一次 /live —— 走查实测)
    expect(page).toContain("useProjectLive(detail === null || finished ? null : projectId, { pollMs: 0 })");
    expect(page).toContain("finished || liveReading ? null : nextThing(dashboardFacts)");
    expect(page).toContain("<DashboardCards cards={cards} next={next} />");
    // 负样本:不许在页面上再写一遍终态判断(两个地方判「结没结项」就会漂)
    expect(page).not.toMatch(/status === "done"|status === "abandoned"/);
  });

  it("⚠️ 「还没读到」不是「读不到」:运行态第一次读还在路上时不下判断,交付物清单读到之前不出卡", () => {
    expect(page).toContain("const liveReading = live.loading && live.data === null;");
    expect(page).toMatch(/finished && deliverables\.loading && deliverableCounts === null\)\s*\? \[\]/);
    // 已结项的项目才取交付物清单(进行中的项目不为它多打一次请求)
    expect(page).toContain("useProjectDeliverables(finished ? projectId : null)");
  });

  it("页头下面右浮的那一行统计退场,连同它多出来的两次请求", () => {
    // 状态页头已经写着;内部提问 / 变更 / 成员三个数「记录」「成员」分段各自带着。
    expect(page).not.toContain("<StatStrip");
    expect(page).not.toMatch(/\buseProjectAsks\(|\buseProjectChanges\(/);
    expect(page).not.toMatch(/import \{[^}]*StatStrip/);
  });

  it("记录分段:「此刻」那一行只为没结项的项目渲染,运行态那一份同样不取", () => {
    const records = stripComments(projectRecords);
    expect(records).toContain("isProjectFinished(detail.status)");
    expect(records).toContain("useProjectLive(detail === null || finished ? null : projectId, { pollMs: 0 })");
    expect(records).toMatch(/\{finished \? null : \(\s*<div className="ss-note mb-1\.5">/);
    // 「还没读到」不是「读不到」:第一次读还在路上时说正在读
    expect(records).toContain('{live.data === null && live.loading ? "此刻的状态加载中…" : liveHeadline(live.data)}');
  });

  it("记录分段:已结项的项目把「停下过」当历史看(判据层带着 finished)", () => {
    const records = stripComments(projectRecords);
    expect(records).toContain("orgRuntime({ messages, live: live.data, finished })");
  });

  it("两段的根节点用同一个竖向节奏(块与块 16px)—— 节奏只有样式表里的一处定义", () => {
    expect(page).toMatch(/data-role="project-overview" className="ss-stack"/);
    expect(stripComments(projectRecords)).toMatch(/data-role="project-records" className="ss-stack"/);
    const css = read("web/src/styles/globals.css");
    expect(css).toMatch(/\.ss-stack \{\s*display: flex;\s*flex-direction: column;\s*gap: 16px;\s*\}/);
  });
});

describe("成本汇总:窗口里一笔都没有时说人话(2026-12-08)", () => {
  const zero = { input: 0, output: 0, turns: 0 };
  const usage = (updatedAt: number | null): ProjectUsageView =>
    ({
      projectId: "p_1",
      window: { days: 7, since: 1, until: 2 },
      totals: zero,
      allTime: { input: 1_200, output: 300, turns: 3 },
      today: zero,
      byAgent: [],
      byAgentModel: [],
      byWork: [],
      byDay: [],
      byDayTruncated: false,
      updatedAt,
    }) as unknown as ProjectUsageView;
  const textOf = (u: ProjectUsageView): string =>
    renderToStaticMarkup(createElement(CostSummary, { load: { data: u, loading: false, error: null } })).replace(/<[^>]+>/g, "");

  it("窗口内没有花费 ⇒ 「最近 7 天没有花费」—— 「窗口」是开发者对自己说的话", () => {
    const text = textOf(usage(null));
    expect(text).toContain("最近 7 天没有花费");
    expect(text).not.toMatch(/这个窗口|最近一笔/);
    expect(text).toContain("最近 7 天");
  });

  it("窗口内有花费 ⇒ 说最近一次是什么时候(不拿「现在」冒充,也不说「没有」)", () => {
    const text = textOf(usage(1_700_000_000_000));
    expect(text).toContain("最近一次花费");
    expect(text).not.toContain("没有花费");
  });

  it("已结项的项目只说全历史 —— 没有「最近 7 天」「今日」「最近一次」(结项之后没有此刻,那几格只会是一排 0)", () => {
    const text = renderToStaticMarkup(createElement(CostSummary, { load: { data: usage(null), loading: false, error: null }, finished: true })).replace(/<[^>]+>/g, "");
    expect(text).toContain("全历史");
    expect(text).not.toMatch(/最近|今日|没有花费/);
    expect(text).toContain("3 轮");
  });
});

describe("平台记录的正文:现场收进「技术细节」,内容照旧常显", () => {
  const REAL =
    "⚠️ 组织停止推进(8 次派发 · 其中 2 个真回合):已达单次排空上限 8 次派发(其中 2 个真回合)," +
    "仍有待办没跑完 —— 已停下\n本轮路径:pm → wk";

  it("停下过 / 漏了工作记录:全文在 DOM 里,但默认折叠在「技术细节」下面", () => {
    for (const content of [REAL, "⚠️ 平台检测:平台叫醒的回合没留工作记录\n项目 pj_x · bm · 回合 msg_1"]) {
      const html = renderToStaticMarkup(createElement(NoticeBody, { content, technical: true }));
      // 全文不许丢(分类靠首行前缀,搜索与测试都靠它)—— 每一份认它自己第二行里的那句
      expect(html).toContain(content.split("\n")[1]!);
      expect(html).toContain("<details");
      expect(html).not.toMatch(/<details[^>]*\open/);
      expect(html).toContain("技术细节");
      expect(html).not.toContain("展开全文");
    }
  });

  it("其他通知(供应商 / 工作区 / 定时 / 飞书):正文就是内容 ⇒ 首行常显;长的全文折叠", () => {
    const short = renderToStaticMarkup(createElement(NoticeBody, { content: "⚠️ 飞书:暂时连不上,15 分钟后再试" }));
    expect(short).toContain("暂时连不上");
    expect(short).not.toContain("<details");
    const long = renderToStaticMarkup(
      createElement(NoticeBody, { content: "⚠️ 供应商:已切换到另一家模型服务。" + "后续每一步都会记录在这里。".repeat(12) }),
    );
    expect(long).toContain("已切换到另一家模型服务");
    expect(long).toContain("展开全文");
    expect(long).not.toContain("技术细节");
  });

  it("⚠️ 记录分段:停下过与漏了工作记录两类都走 technical;悬停里不再放库里的编号与英文取值", () => {
    const records = stripComments(projectRecords);
    expect(records).toContain("<NoticeBody content={r.notice.content} technical />");
    expect(records).toContain('technical={r.kind === "compliance"}');
    expect(records).not.toMatch(/title=\{[^}]*\.id\}/);
    expect(records).not.toMatch(/title=\{`(?:AskStatus|ChangeStatus)\./);
    expect(records).not.toContain("上级提问");
    // 类名与判据层同源(页面上不另写一张名字表)
    expect(records).toContain('platformNoticeLabel("stop")');
    expect(records).toContain("platformNoticeLabel(r.kind)");
    expect(platformNoticeLabel("stop")).toBe("自动派工停过");
  });
});

// ── 成本参考线(Wave 9,2026-11-13)────────────────────────────────
//
// 「成本没有上界」是 KNOWN_GAPS:这一条**不是闸门**,只是超线后多一句可见提醒。
// 钉三格:超线 ⇒ 有文案;没超线 ⇒ null(不渲染任何东西,一切正常不加字);
// 文案必须带「只提醒,不拦截」—— 不许把参考线说成预算。
describe("成本参考线(costWarning)", () => {
  it("超过 100 万 ⇒ 有提醒,且明说『只提醒,不拦截』", () => {
    const t = costWarning(1_000_001);
    expect(t).not.toBeNull();
    expect(t!).toContain("1,000,001");
    expect(t!).toContain("只提醒,不拦截");
  });
  it("没超线 ⇒ null(一切正常时不多一个字)", () => {
    expect(costWarning(1_000_000)).toBeNull();
    expect(costWarning(0)).toBeNull();
  });
});
