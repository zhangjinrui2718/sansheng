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
import { PRIORITY, countCards, nextThing, costWarning } from "../../web/src/lib/dashboard";
import type { DashboardFacts, NextThingKey } from "../../web/src/lib/dashboard";
import { DashboardCards } from "../../web/src/components/dashboard/DashboardCards";
import { toHash } from "../../web/src/app/router";
import type { BlockerView, ProjectLiveView, WorkView } from "../../shared/types/platform";

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string): string => readFileSync(join(here, "..", "..", rel), "utf8");

const projectOverview = read("web/src/features/projects/ProjectOverview.tsx");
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
    expect(stripComments(projectOverview)).toContain("detail?.counts.works");
    expect(stripComments(projectOverview)).toContain("detail?.counts.pendingAcceptance");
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
    expect(page).toMatch(/countCards\([\s\S]*\},\s+projectId,\s+conversationId,\s*\)/);
    // 批 4:「等你答」的地址靠**这个项目**的项目对话 —— 从项目列表里按当前项目找,
    // 不是「此刻打开的那条对话」(那可能是别的项目的,或者一条没挂项目的)
    expect(page).toMatch(
      /useProjectsStore\(\(s\) => s\.projects\.find\(\(p\) => p\.id === projectId\)\?\.conversationId\)/,
    );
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
