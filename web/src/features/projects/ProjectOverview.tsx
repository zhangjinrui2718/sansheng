/**
 * 项目详情 · **概览**分段 —— 一个项目「是什么、做到哪、等我答什么」,一眼说完。
 *
 * (2026-12-05,领域模型重构批 1:原「项目详情」一整页拆成「概览」与「记录」两个分段。
 * 用户原话「项目是有列表的,项目详情展开才会看到各个工件 交付物啥的」。)
 *
 * 数据全部来自只读端点,由 `lib/data.ts` 的 hooks 统一读取:
 *
 *   GET /api/projects/:id          → ProjectDetail(目标 / 成员 / 工作项 / 待答问题 / 阻塞)
 *   GET /api/projects/:id/asks     → **角色之间**的提问(这里只要个数,详单在「记录」)
 *   GET /api/projects/:id/changes  → 变更记录(同上,只要个数)
 *   GET /api/projects/:id/live     → 此刻的运行态(仪表盘的「在跑」档要它)
 *   GET /api/projects/:id/usage    → 成本汇总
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
import { Clamp, Disclosure, EmptyState, Section, StatStrip } from "@/components/ui/primitives";
import { DataState, remoteOf } from "@/components/ui/DataState";
import { Help } from "@/components/ui/Help";
import { ClientQuestionCard } from "@/features/chat/ClientQuestionCard";
import { useProjectAsks, useProjectChanges, useProjectLive, useProjectUsage, type ProjectDetailState } from "@/lib/data";
import { projectStatusLabel, projectStatusTone } from "@/lib/vocab";
import { DashboardCards } from "@/components/dashboard/DashboardCards";
import { countCards, nextThing } from "@/lib/dashboard";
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
  const { data: asks } = useProjectAsks(projectId);
  const { data: changes } = useProjectChanges(projectId);
  // 「此刻」的唯一读面。`pollMs: 0` = **不轮询**:状态行要的是「打开/事件后刷新」
  // 而不是每 2.5 秒重画一次(WS 事件会推 `activityRevision`,见 `useProjectLive`)。
  const live = useProjectLive(projectId, { pollMs: 0 });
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
  /** 「现在最要紧的一件事」—— **排序**,不是评价(判据全在 dashboard.ts)。 */
  const next = useMemo(() => nextThing(dashboardFacts), [dashboardFacts]);
  /**
   * 计数卡 —— **数字读服务端算好的 `detail.counts`**,地址由 `dashboard.countCards`
   * 统一给(页面不许手拼地址;每张卡的地址都自带项目)。
   */
  const cards = useMemo(
    () =>
      countCards(
        {
          works: detail?.counts.works ?? 0,
          openWorks: detail?.counts.openWorks ?? 0,
          artifacts: detail?.counts.artifacts ?? 0,
          pendingQuestions: detail?.counts.pendingQuestions ?? 0,
          openBlockers: detail?.counts.openBlockers ?? 0,
          pendingAcceptance: detail?.counts.pendingAcceptance ?? 0,
        },
        projectId,
        conversationId,
      ),
    [detail?.counts, projectId, conversationId],
  );

  return (
    <div data-role="project-overview">
      {/* 表头那几个数(状态 / 内部提问 / 变更 / 成员)。⚠️ 「成员」的名册不在这里 ——
          它的家在「成员」分段,那边有状态、有对话、有工件;这里只留计数。 */}
      <div className="flex items-center justify-end gap-2 flex-wrap" style={{ marginBottom: 12 }}>
        {detail && (
          <StatStrip
            items={[
              { label: "状态", value: projectStatusLabel(detail.status), tone: projectStatusTone(detail.status) },
              {
                label: "内部提问",
                value: asks.length,
                title: "角色之间的提问,不是问你的 —— 不需要你处理",
              },
              { label: "变更", value: changes.length },
              { label: "成员", value: detail.members.length },
            ]}
          />
        )}
      </div>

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
                      <span className="ss-body" style={{ color: "var(--bone)" }}>
                        {detail.goal}
                      </span>
                    </Clamp>
                    <Disclosure summary="展开全文">
                      <div className="ss-body" style={{ color: "var(--bone)", whiteSpace: "pre-wrap" }}>
                        {detail.goal}
                      </div>
                    </Disclosure>
                  </div>
                ) : (
                  <div className="sansheng-card p-3 ss-body" style={{ color: "var(--bone)" }}>
                    {detail.goal}
                  </div>
                )
              ) : (
                <EmptyState>暂无目标</EmptyState>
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
                {(detail.status === "done" || detail.status === "abandoned") && (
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

            <CostSummary load={usage} />
          </>
        )}
      </DataState>
    </div>
  );
}
