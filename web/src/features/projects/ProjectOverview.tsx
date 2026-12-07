/**
 * 项目详情 · **概览**分段 —— 一个项目「是什么、做到哪、等我答什么」,一眼说完。
 *
 * (2026-12-05,领域模型重构批 1:原「项目详情」一整页拆成「概览」与「记录」两个分段。
 * 用户原话「项目是有列表的,项目详情展开才会看到各个工件 交付物啥的」。)
 *
 * 数据全部来自只读端点,由 `lib/data.ts` 的 hooks 统一读取:
 *
 *   GET /api/projects/:id          → ProjectDetail(目标 / 成员 / 工作项 / 待答问题 / 阻塞 / 验收记录)
 *   GET /api/projects/:id/live     → 此刻的运行态(仪表盘的「在跑」档要它;**已结项的项目不取**)
 *   GET /api/projects/:id/usage    → 成本汇总
 *
 * ── 一屏的次序(2026-12-08,企业级打磨 P6)──────────────────────────
 * 计数卡 → 「现在最要紧的一件事」→ 目标 → 待你回答 → 成本;块与块之间是 `.ss-stack` 的 16px
 * (此前分区标题贴着上一张卡的下沿)。原先页头下面还有一行右浮的统计(状态 / 内部提问 / 变更 / 成员):
 * 状态页头已经写着,其余三个数「记录」「成员」分段各自带着 —— 同一个数两处说,这一页却多一行、多两次请求。
 * **已结项的项目没有「此刻」**:卡片换成成果(交付物 / 已验收 / 工件 / 工作项),「最要紧的一件事」不出,
 * 运行态那一份也不取(判据 `isProjectFinished`;卡片选哪一组在 `lib/dashboard.ts` 的 `overviewCardsOf`;
 * 「交付物 / 已验收」两个数取交付物清单的读面,进行中的项目不取那一份);成本只说全历史。
 * ⚠️ 运行态要等详情读到才取(结没结项读的是详情),第一次读还在路上时「最要紧」那张卡不出 ——
 * 「还没读到」不许被说成「读不到」。
 *
 * ⚠️ **「工作项」清单不在这一段** —— 它与「工作项」分段各渲染一遍同一个实体,
 * 而两处各渲染一遍的地方,**关联必然丢**(你在 A 处点中它,B 处不知道)。
 * 工作项只住在「工作项」分段;这一段只留**计数**与**一条要紧的事**。
 * ⇒ 「待你回答」**留着** —— 它是甲方真正要动手的地方,别处没有「本项目的全部提问」这一面。
 *
 * ── 待答问题与内部提问怎么分开 ───────────────────────────────────
 *   - `ClientQuestionView`(本段「待你回答」)= 等甲方拍板,有输入框、点了会真的落成
 *     decision 工件;
 *   - `AskView`(「记录」分段的内部协作)= 角色问角色,甲方不是对话的一方。
 * 契约原话:「甲方看不到横向沟通,只看发给自己那部分」。
 *
 * 反造假纪律:没有就显示空态,不摆 0 占位、不造示例行;每个计数都来自服务端算好的
 * `detail.counts`(自己数一遍会与左栏徽标漂开)。
 */
import { useMemo } from "react";
import { Clamp, Disclosure, EmptyState, Section } from "@/components/ui/primitives";
import { DataState, remoteOf } from "@/components/ui/DataState";
import { Help } from "@/components/ui/Help";
import { ClientQuestionCard } from "@/features/chat/ClientQuestionCard";
import { Markdown } from "@/features/chat/Markdown";
import {
  useProjectDeliverables,
  useProjectLive,
  useProjectUsage,
  type ProjectDetailState,
} from "@/lib/data";
import { isProjectFinished } from "@/entities/projectGroups";
import { DashboardCards } from "@/components/dashboard/DashboardCards";
import { nextThing, overviewCardsOf } from "@/lib/dashboard";
import { useProjectsStore } from "@/stores/projects";
import { CostSummary } from "./Cost";

export function ProjectOverview({
  projectId,
  /** 外壳取好的那一份(取数实例唯一,见 `useProjectDetail` 的注释)。 */
  detailState,
}: {
  projectId: string;
  detailState: ProjectDetailState;
}) {
  const { detail, blockers, loading, error } = detailState;
  /** 已结项的项目没有「此刻」—— 运行态那一份不取(传 `null` = 不发请求),「最要紧的一件事」也不出。 */
  const finished = detail !== null && isProjectFinished(detail.status);
  // 「此刻」的唯一读面。`pollMs: 0` = **不轮询**:状态行要的是「打开/事件后刷新」
  // 而不是每 2.5 秒重画一次(WS 事件会推 `activityRevision`,见 `useProjectLive`)。
  // ⚠️ 详情读到之前不知道结没结项 ⇒ 先不取(否则已结项的项目也会在第一帧打一次 `/live`)。
  const live = useProjectLive(detail === null || finished ? null : projectId, { pollMs: 0 });
  // 已结项的项目才取交付物清单 —— 成果卡上「交付物 / 已验收」两个数来自它(与「交付物」分段同一个读面)。
  const deliverables = useProjectDeliverables(finished ? projectId : null);
  const usage = useProjectUsage(projectId, { days: 7 });
  // 这个项目的项目对话是哪一条 —— 「等你答」的地址靠它直接落到那条对话(列表还没读到时
  // 可省,`toProjectConversation` 会退到按项目的旧地址;页面不为此再取一次数)。
  const conversationId = useProjectsStore((s) => s.projects.find((p) => p.id === projectId)?.conversationId);

  /**
   * 仪表盘的事实(判据在 `lib/dashboard.ts`)。
   *
   * ⚠️ **每一份都带自己的加载态** —— 「还没查到」与「查过了是 0」在屏幕上长得一样,
   * 而把一次读失败说成「此刻没有待办」是**自信的假话**。
   */
  const dashboardFacts = useMemo(
    () => ({
      projectId,
      conversationId,
      works: { data: detail?.works ?? [], loading, error },
      blockers: { data: blockers, loading, error },
      pendingQuestions: {
        count: detail?.pendingQuestions.length ?? 0,
        loading,
        error,
      },
      pendingAcceptance: {
        count: detail?.awaitingAcceptance.length ?? 0,
        loading,
        error,
      },
      live: live.data,
      liveState: { loading: live.loading, error: live.error },
    }),
    [detail?.works, detail?.pendingQuestions, detail?.awaitingAcceptance, blockers, loading, error, live.data, live.loading, live.error, projectId, conversationId],
  );
  /** 运行态第一次读还在路上:**「还没读到」不是「读不到」** —— 这一小会儿不下判断,那张卡不出。 */
  const liveReading = live.loading && live.data === null;
  /** 「现在最要紧的一件事」—— **排序**,不是评价(判据全在 dashboard.ts);已结项的项目不出这一张。 */
  const next = useMemo(
    () => (finished || liveReading ? null : nextThing(dashboardFacts)),
    [dashboardFacts, finished, liveReading],
  );
  /**
   * 卡片(进行中 = 计数,已结项 = 成果)—— 数字读服务端算好的 `detail.counts` 与交付物清单的计数,
   * 地址由 `lib/dashboard.ts` 统一给。已结项的项目在交付物清单读到之前不出卡
   * (出了只能说「读不到」,而事实是「还没读到」)。
   */
  const deliverableCounts = deliverables.data?.counts ?? null;
  const cards = useMemo(
    () =>
      detail === null || (finished && deliverables.loading && deliverableCounts === null)
        ? []
        : overviewCardsOf(detail, projectId, conversationId, finished
            ? { data: deliverableCounts, loading: deliverables.loading, error: deliverables.error }
            : undefined),
    [detail, projectId, conversationId, finished, deliverableCounts, deliverables.loading, deliverables.error],
  );

  return (
    <div data-role="project-overview" className="ss-stack">
      {/*
        仪表盘(2026-10-26)—— **计数卡 + 「现在最要紧的一件事」**。
        「待答」「待验收」「内部提问」「变更」都留着 —— 它们是这一段独有的。
      */}
      {detail && <DashboardCards cards={cards} next={next} />}

      <DataState
        what="这个项目"
        state={remoteOf(detail, error, loading)}
        variant="card"
        unavailable="读不到这个项目。"
        loadingLabel="加载中…"
      >
        {(detail) => (
          <>
            <Section title="目标">
              {detail.goal.length > 0 ? (
                detail.goal.length > 120 ? (
                  /* 长目标默认夹 4 行(Wave 7):首屏要的是「这是个什么项目」,
                     逐字读全文是点开之后的动作。全文仍在 DOM 里。 */
                  <div className="sansheng-card p-3">
                    <Clamp lines={4}>
                      <Markdown text={detail.goal} />
                    </Clamp>
                    <Disclosure summary="展开全文">
                      <Markdown text={detail.goal} />
                    </Disclosure>
                  </div>
                ) : (
                  // 目标是模型写的,常带 `**强调**` / 列表 —— 按 markdown 渲染,不裸露记号(2026-12-07)。
                  <div className="sansheng-card p-3">
                    <Markdown text={detail.goal} />
                  </div>
                )
              ) : (
                <EmptyState>还没写目标</EmptyState>
              )}
            </Section>

            {/* 待你回答:**0 时整节不渲染**(Wave 8)—— 计数卡的「待答 0」已经
                如实说了这个 0,一节空卡把同一个 0 再说一遍,一屏多出一块墙。
                >0 时它是甲方真正要动手的地方,整节常显。 */}
            {detail.pendingQuestions.length > 0 && (
              <Section
                title="待你回答"
                count={detail.pendingQuestions.length}
                hint="需要你处理"
                helpId="client-question"
              >
                {/* v5(2026-11-20):收口项目的提问从这里如实说明 ——
                    「这些提问兑现不了」的事实落点在这里(判据见 glossary 的
                    client-question.closed:终态项目被待答队列排除,但工件原样在)。 */}
                {isProjectFinished(detail.status) && (
                  <div className="ss-meta">
                    项目已结项 · 提问不再等答复
                    <Help id="client-question.closed" />
                  </div>
                )}
                <div className="grid gap-2">
                  {detail.pendingQuestions.map((q) => (
                    <ClientQuestionCard key={q.id} q={q} />
                  ))}
                </div>
              </Section>
            )}

            <CostSummary load={usage} finished={finished} />
          </>
        )}
      </DataState>
    </div>
  );
}
