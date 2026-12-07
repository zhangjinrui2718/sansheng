/**
 * `dashboard.ts` —— 项目页的**仪表盘**判据:「现在最要紧的一件事」
 *
 * ── 它治的是什么病 ────────────────────────────────────────────────
 *
 * 改版前的项目页是**一叠清单**:工作项、提问、变更、阻塞,每段一份,
 * 读者要自己在四段里比出「哪件最要紧」。
 *
 * ⇒ 于是**「最要紧」变成了读者的活**。而那恰恰是**平台该给**的答案 ——
 * 平台手里有全部结构化事实(哪些阻塞是高危的、哪些问题在等甲方、
 * 哪些交付物还没验收),却把它们摊平成四个数字。
 *
 * ⚠️ **「最要紧」是**排序**,不是**评价** —— 判据全部来自库里读到的状态,
 * 一条也不来自模型、也不来自「我觉得」。而且**顺序写死在一处**,
 * 想改只改这一张表(§7 里「项目页最要紧一件事怎么排」是留给甲方的题,
 * 排序规则落在这个文件的 `PRIORITY` 里 —— 换规则 = 改一处 + 一条测试)。
 *
 * ── 三条纪律 ──────────────────────────────────────────────────────
 *
 * 1. **读不到 ≠ 没事** —— 运行态读不到时,第一档就是「读不到」,
 *    **不是**「此刻没有待办」。这与 `ProjectLiveView.runtime = "unavailable"`
 *    与 `DataState` 的四态同源。
 * 2. **每一档都要有地址** —— 「最要紧的那件事」必须**能点过去**;
 *    跳不过去的那句话只是一句提醒。
 * 3. **没有待办就说没有** —— 但**不许**编一件出来充数
 *    (「一切顺利」不是待办,「没有需要你动作的事」才是事实)。
 */
import { toProjectConversation, toProjectSection, type AppLocation } from "../app/router";
import { isProjectFinished } from "../entities/projectGroups";
import { blockerLocation, workLocation } from "./entityMeta";
import { blockerSeverityLabel } from "./vocab";
import type {
  BlockerView,
  ProjectDeliverablesView,
  ProjectDetail,
  ProjectLiveView,
  WorkView,
} from "@shared/types/platform";

/**
 * 仪表盘读到的事实。
 *
 * ⚠️ **每一份都带自己的加载态** —— 与关系栏同一条纪律:
 * 「还没查到」与「查过了是 0」在屏幕上长得一模一样,
 * 而把一次读失败说成「没有待办」是**自信的假话**。
 */
export interface DashboardFacts {
  /** 这些事实属于**哪个项目** —— 每一档的地址都要靠它(项目内的地址一律自带项目)。 */
  projectId: string;
  /**
   * 这个项目的项目对话是哪一条(`GET /api/projects` 带的;可省)——「等你答」那一档的地址
   * 靠它直接落到那条对话;没带 ⇒ 退到按项目的旧地址(`toProjectConversation`)。
   */
  conversationId?: string;
  /** 本项目的工作项(用于数「在跑 / 停了 / 坏了」)。 */
  works: { data: readonly WorkView[]; loading: boolean; error: string | null };
  /** 本项目的阻塞(用于数「高危未解决」)。 */
  blockers: { data: readonly BlockerView[]; loading: boolean; error: string | null };
  /** 等甲方答的问题数。 */
  pendingQuestions: { count: number; loading: boolean; error: string | null };
  /** 已交付、还没验收的交付物数。 */
  pendingAcceptance: { count: number; loading: boolean; error: string | null };
  /** 此刻的运行态;`null` = 读不到(不是「空闲」)。 */
  live: ProjectLiveView | null;
  /** 读运行态本身的状态(区分「读不到」与「没在跑」)。 */
  liveState: { loading: boolean; error: string | null };
}

/** 一件事。 */
export interface NextThing {
  /** 稳定的档位 id(渲染与测试都按它认,不按文案)。 */
  key: string;
  /** 一句话:最要紧的那件事是什么。 */
  label: string;
  /** 判据 —— 为什么是它(一句话,能追到事实)。 */
  why: string;
  /** 去哪儿。`null` = 没有该去的地方(真的没有待办)。 */
  to: AppLocation | null;
  /** 这一档**要不要用户动作**(不用时明确写「不需要你动作」)。 */
  action: string;
}

const OPEN_BLOCKER_STATES = new Set(["open", "acknowledged"]);
/** 高危:甲方要能据此重新决策(与 `report_downstream` 的越窗判据同源)。 */
const HIGH_SEVERITY = new Set(["high", "critical"]);
/** 没在推进的:失败 / 阻塞 —— 两种都需要人看一眼。 */
const STALLED_WORK = new Set(["failed", "blocked"]);

/**
 * 档位顺序 —— **刻意的**,每一条都有理由:
 *
 * 1. `unreadable` —— 运行态读不到。**排第一**是因为「不知道」比「知道有麻烦」更危险:
 *    读不到时若说「没待办」,用户会以为一切正常。
 * 2. `high_blocker` —— 高危阻塞未解决。它**影响时间表**,甲方要能据此重新决策。
 * 3. `waiting_client` —— 等甲方答。球在**甲方**那边 ⇒ 平台自己动不了 ⇒ 只有甲方能动。
 * 4. `waiting_acceptance` —— 等甲方验收。同上,球在甲方那边。
 * 5. `stalled_work` —— 有工作项停了(失败/阻塞)。平台会自己重划范围
 *    (`recover_failed_work`),所以这一档**不急**,排在甲方的事之后。
 * 6. `running` —— 正在跑。**不需要用户动作** —— 但仍要说出来,
 *    因为「没在跑」与「在跑」是两种完全不同的画面。
 * 7. `none` —— 此刻没有等你动作的事。
 */
export const PRIORITY = [
  "next_unreadable",
  "next_high_blocker",
  "next_waiting_client",
  "next_waiting_acceptance",
  "next_stalled_work",
  "next_running",
  "next_none",
] as const;

export type NextThingKey = (typeof PRIORITY)[number];

export function nextThing(facts: DashboardFacts): NextThing {
  // ① 读不到运行态 ⇒ 先说「读不到」,不许说「没待办」。
  if (facts.live === null || facts.live.runtime === "unavailable") {
    return {
      key: "next_unreadable",
      label: "此刻的状态读不到",
      why: "没拿到最新的运行状态 —— 读不到不等于没事",
      to: null,
      action: "不需要你动作 —— 刷新页面再看一次",
    };
  }

  // ② 高危阻塞未解决。
  const high = facts.blockers.data.filter(
    (b) => OPEN_BLOCKER_STATES.has(b.status) && HIGH_SEVERITY.has(b.severity),
  );
  if (high.length > 0) {
    return {
      key: "next_high_blocker",
      label: `有 ${high.length} 个严重阻塞没解决`,
      // 严重程度用界面上的说法(「重」/「致命」),不写库里的英文取值。
      why: `「${high[0]?.title ?? ""}」${high.length > 1 ? "等" : ""}还没处理,标成了「${blockerSeverityLabel(high[0]?.severity ?? "")}」`,
      // ⚠️ 地址带项目 id —— 阻塞只存在于某一个项目里(见 `entityMeta.blockerLocation`)。
      to: blockerLocation(facts.projectId, high[0]?.id ?? ""),
      action: "要你动作 —— 它影响时间表",
    };
  }

  // ③ 等甲方答。
  if (facts.pendingQuestions.count > 0) {
    return {
      key: "next_waiting_client",
      label: `有 ${facts.pendingQuestions.count} 个问题待你回答`,
      why: "还没等到你的回答 —— 你不答,这件事就停在这里",
      // 落到这个项目的项目对话(问答在业务经理页的行动区里;行动区是全局的,当前对话所属项目的排最前)。
      to: toProjectConversation({ id: facts.projectId, conversationId: facts.conversationId }),
      action: "要你动作 —— 到业务经理页回答(输入框上方)",
    };
  }

  // ④ 等甲方验收。
  if (facts.pendingAcceptance.count > 0) {
    return {
      key: "next_waiting_acceptance",
      label: `有 ${facts.pendingAcceptance.count} 份交付物待你验收`,
      why: "已经交给你了,还没有你的验收结论",
      // 041(2026-11-29):验收住在「交付物」那一处 —— 一处看全、带飞书地址
      // (2026-12-05 起是项目详情里的「交付物」分段)。
      to: toProjectSection(facts.projectId, "deliverables"),
      action: "要你动作 —— 在「交付物」里验收",
    };
  }

  // ⑤ 有工作项停了。
  const stalled = facts.works.data.filter((w) => STALLED_WORK.has(w.status));
  if (stalled.length > 0) {
    return {
      key: "next_stalled_work",
      label: `有 ${stalled.length} 件活停了`,
      // 「停了」= 做失败了,或被卡住(工作项的两个状态,用的是界面上的说法)。
      why: `「${stalled[0]?.title ?? ""}」${stalled.length > 1 ? "等" : ""}做失败了或被卡住,项目经理会重新安排`,
      to: workLocation(facts.projectId, stalled[0]?.id ?? ""),
      action: "暂时不需要你动作",
    };
  }

  // ⑥ 正在跑。
  const running = facts.live.runningTurns;
  if (running > 0) {
    return {
      key: "next_running",
      label: `有 ${running} 轮工作正在做`,
      why: "此刻正在干活的数量",
      // 谁在干、干到哪了 —— 成员页是全员并发板(工作项页看的是活的结构,不看人)。
      to: toProjectSection(facts.projectId, "members"),
      action: "不需要你动作",
    };
  }

  // ⑦ 真的没有。
  return {
    key: "next_none",
    label: "此刻没有等你动作的事",
    why: "严重阻塞 0 · 待你回答 0 · 待你验收 0 · 停了的工作项 0",
    to: null,
    action: "不需要你动作",
  };
}

/**
 * 仪表盘上的**计数卡**(每张卡点了有地方去)。
 *
 * ⚠️ **计数不许自己算** —— 一律从 `detail.counts` 读(那是服务端算好的真值);
 * 自己数一遍会与左栏的徽标漂开,而**两个地方显示不同的数字**是最难查的一类病。
 */
export interface CountCard {
  key: string;
  label: string;
  value: number | null;
  /** 点了去哪儿;`null` = 不可点(没有该去的地方)。 */
  to: AppLocation | null;
  /** 这一格的判据(真 `title=`,不是悬停正文)。 */
  title: string;
}

export interface CountCardFacts {
  works: number;
  openWorks: number;
  artifacts: number;
  pendingQuestions: number;
  openBlockers: number;
  pendingAcceptance: number;
  /** 待质检的产出数(没读面就给 null ⇒ 那一格显示「读不到」)。 */
  pendingReviews?: number | null;
}

/**
 * 两组卡片都有的那两张(工件 / 工作项)—— 进行中的项目与已结项的项目都出它们,
 * 字只写一遍:同一张卡在两个地方不许有两种说法。
 */
function sharedCard(projectId: string, which: "artifacts" | "works", value: number): CountCard {
  return which === "artifacts"
    ? {
        key: "artifacts",
        label: "工件",
        value,
        to: toProjectSection(projectId, "artifacts"),
        title: "这个项目产出的工件数",
      }
    : {
        key: "works",
        label: "工作项",
        value,
        to: toProjectSection(projectId, "works"),
        title: "这个项目一共几条工作项",
      };
}

export function countCards(
  facts: CountCardFacts,
  projectId: string,
  /** 这个项目的项目对话(可省,见 `DashboardFacts.conversationId`)。 */
  conversationId?: string,
): CountCard[] {
  return [
    sharedCard(projectId, "works", facts.works),
    {
      key: "openWorks",
      label: "没做完",
      value: facts.openWorks,
      to: toProjectSection(projectId, "works"),
      title: "还没做完的工作项(正在做的、卡住的都算)",
    },
    sharedCard(projectId, "artifacts", facts.artifacts),
    {
      key: "blockers",
      label: "阻塞",
      value: facts.openBlockers,
      to: toProjectSection(projectId, "records"),
      title: "还没解决的阻塞",
    },
    {
      key: "questions",
      label: "待答",
      value: facts.pendingQuestions,
      to: toProjectConversation({ id: projectId, conversationId }),
      title: "待你回答的问题",
    },
    {
      key: "acceptance",
      label: "待验收",
      value: facts.pendingAcceptance,
      to: toProjectSection(projectId, "deliverables"),
      title: "已交付、还没验收的交付物",
    },
  ];
}

/** 已结项项目的成果从哪来:交付物清单的计数 —— 与「交付物」分段同一个读面,前端不自己数。 */
export type DeliverableCounts = Pick<ProjectDeliverablesView["counts"], "total" | "accepted" | "internal">;

/** 那份读面的状态:`data === null` = 还没读到或读不到(两种都由调用方按 `loading` / `error` 分开说)。 */
export interface DeliverableCountsLoad {
  readonly data: DeliverableCounts | null;
  readonly loading: boolean;
  readonly error: string | null;
}

/**
 * 概览该出哪一组卡片(**判据只有这一处**):已结项的项目出成果卡,其余出计数卡。
 * 概览分段只调它 —— 「已结项」那一条读详情里的状态(`isProjectFinished`),不在页面上再判一遍。
 *
 * ⚠️ 成果里「交付物 / 已验收」两个数**只认交付物清单的读面**。2026-12-08 走查实测:第一版拿详情里的
 * 「有过裁决的 + 还没验收的」当交付物数,一个交付过东西的已结项项目显示「交付物 0」—— 定稿了却没交出去的、
 * 结项时没来得及验收的都不在那两份清单里。同一个数在「交付物」分段是「全部 N」,这里必须是同一个来源。
 */
export function overviewCardsOf(
  detail: Pick<ProjectDetail, "counts" | "status">,
  projectId: string,
  /** 这个项目的项目对话(可省,见 `DashboardFacts.conversationId`)。 */
  conversationId?: string,
  /** 已结项的项目才用:交付物清单的计数。没给 / 读不到 ⇒ 那两张卡如实说「读不到」,不编一个数。 */
  outcome?: DeliverableCountsLoad,
): CountCard[] {
  if (isProjectFinished(detail.status)) {
    return outcomeCards(
      {
        deliverables: outcome?.data?.total ?? null,
        accepted: outcome?.data?.accepted ?? null,
        internal: outcome?.data?.internal ?? 0,
        artifacts: detail.counts.artifacts,
        works: detail.counts.works,
      },
      projectId,
    );
  }
  return countCards(
    {
      works: detail.counts.works,
      openWorks: detail.counts.openWorks,
      artifacts: detail.counts.artifacts,
      pendingQuestions: detail.counts.pendingQuestions,
      openBlockers: detail.counts.openBlockers,
      pendingAcceptance: detail.counts.pendingAcceptance,
    },
    projectId,
    conversationId,
  );
}

/**
 * 已结项项目的**成果卡**(2026-12-08,企业级打磨 P6)。结项之后没有「此刻」:概览不再说
 * 「现在最要紧的一件事」,也不出那排 0(没做完 0 / 阻塞 0 / 待答 0 / 待验收 0),只说做成了什么。
 *
 * ⚠️ 数字一律不自己数:工作项与工件读 `detail.counts`;交付物与已验收读交付物清单的计数
 * (与「交付物」分段里的「全部 N」是同一份)—— 两个地方显示不同的数字是最难查的一类病。
 */
export interface OutcomeCardFacts {
  /** 交付物一共几份(含内部记录);读不到时为 `null`(那一格显示「读不到」)。 */
  deliverables: number | null;
  /** 其中你验收通过的;读不到时为 `null`。 */
  accepted: number | null;
  /** 其中不交给你、只留档的内部记录有几份。 */
  internal: number;
  artifacts: number;
  works: number;
}

export function outcomeCards(facts: OutcomeCardFacts, projectId: string): CountCard[] {
  return [
    {
      key: "deliverables",
      label: "交付物",
      value: facts.deliverables,
      to: toProjectSection(projectId, "deliverables"),
      title:
        facts.internal > 0
          ? `一共 ${facts.deliverables} 份,其中内部记录 ${facts.internal} 份(不交给你)`
          : "这个项目一共有几份交付物",
    },
    {
      key: "accepted",
      label: "已验收",
      value: facts.accepted,
      to: toProjectSection(projectId, "deliverables"),
      title: "其中你验收通过的",
    },
    sharedCard(projectId, "artifacts", facts.artifacts),
    sharedCard(projectId, "works", facts.works),
  ];
}

// ── 成本参考线(Wave 9,2026-11-13)────────────────────────────
//
// 「成本没有上界」是 KNOWN_GAPS(用户裁决:先只做 observation,**不加闸门**)。
// 这一条不动它 —— 只在花费**超过参考线**时多一句可见的提醒。
// 参考线是**代码内常量**,不是配置:不假装有一个「可调预算」的开关。

/** 最近 7 天的 token 参考线(输入+输出,不含 cacheRead)。 */
export const WEEKLY_TOKEN_REFERENCE = 1_000_000;

/**
 * 成本提醒文案;**没超线返回 `null`**(不渲染任何东西 ——
 * 一切正常时多一行字就是噪音)。
 */
export function costWarning(weeklyTokens: number): string | null {
  if (weeklyTokens <= WEEKLY_TOKEN_REFERENCE) return null;
  return (
    `最近 7 天 ${weeklyTokens.toLocaleString()} token,已过参考线 ${WEEKLY_TOKEN_REFERENCE.toLocaleString()}。` +
    "成本没有上界 —— 这里只提醒,不拦截。"
  );
}
