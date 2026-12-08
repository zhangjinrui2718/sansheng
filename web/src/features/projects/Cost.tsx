/**
 * 成本观测面(2026-10-08)—— **只读、不设上界**。
 *
 * 用户裁决:「针对『成本没有上界』现在这个阶段可以放松一点,先只做 observation」。
 * 所以这里**没有任何闸门**:不拦、不警告、不自动停。它只把三件已经在库里的事摆出来:
 *   · 花了多少(全历史 / 窗口 / 今日,窗口必须写出来 —— 一个没有窗口的
 *     合计数字看起来永远是对的)⇒ `CostSummary`(概览分段);
 *   · 谁花的(byAgent)、**谁用哪个模型**(byAgentModel)、**花在哪件活上**(byWork)
 *     ⇒ `CostBreakdown`(记录分段)。
 *
 * 三条反造假纪律:
 *   · 还没查完 ⇒ 「加载中」,不是 0(0 会被读成「这个项目一分钱没花」);
 *   · 读失败 ⇒ 把 error 印出来,不渲染成空表;
 *   · `updatedAt === null`(窗口内一笔都没有)⇒ 如实说,不拿「现在」冒充。
 *
 * 2026-12-05(领域模型重构批 1):原来是一整段(汇总行常显、详单折叠),现在拆成
 * 项目详情的两个分段里的两块 —— 取数在分段容器里(同一份 `useProjectUsage`),这里只排版。
 */
import { Disclosure, EmptyState, Flag, Section } from "@/components/ui/primitives";
import { DataState, remoteOf } from "@/components/ui/DataState";
import { fmtTokens, fmtTime } from "@/lib/vocab";
import { costWarning } from "@/lib/dashboard";
import type { ProjectUsageView } from "@shared/types/platform";

/** 与 `useProjectUsage` 的返回同形(结构化类型;取数在分段容器里)。 */
export type UsageLoad = {
  data: ProjectUsageView | null;
  loading: boolean;
  error: string | null;
};

const ALL_TIME = "全历史";

/**
 * 概览分段里的成本:三个总数 + 参考线提醒。
 * `finished`(已结项的项目):只说全历史 —— 结项之后没有「最近 7 天」「今日」「最近一次」,那几格只会是一排 0。
 */
export function CostSummary({ load, finished = false }: { load: UsageLoad; finished?: boolean }) {
  return (
    <Section title="成本" helpId="usage.cost">
      <DataState
        what="用量"
        variant="card"
        state={remoteOf(load.data, load.error, load.loading)}
        errorLabel="读不到用量"
        loadingLabel="加载中…"
        unavailable="读不到用量。"
      >
        {(u) => (
          <div className="sansheng-card p-3">
            <div className="flex items-center gap-x-8 gap-y-2 flex-wrap">
              {(finished
                ? [{ label: ALL_TIME, b: u.allTime }]
                : [
                    { label: ALL_TIME, b: u.allTime },
                    { label: `最近 ${u.window.days} 天`, b: u.totals },
                    { label: "今日", b: u.today },
                  ]
              ).map(({ label, b }) => {
                const total = b.input + b.output;
                return (
                  <div key={label} className="flex flex-col">
                    <span className="ss-meta">{label}</span>
                    <span
                      className="ss-body"
                      style={{ color: "var(--bone)" }}
                      title={`${total.toLocaleString()} token(输入 ${b.input.toLocaleString()} / 输出 ${b.output.toLocaleString()}),${b.turns} 轮有花费`}
                    >
                      {fmtTokens(total)} token · {b.turns} 轮
                    </span>
                  </div>
                );
              })}
              {!finished && (
                <span className="ss-meta ml-auto">
                  {/* `updatedAt === null` = 最近这段时间里一笔都没有(窗口必须写出来 —— 「这个窗口」是开发者对自己说的话) */}
                  {u.updatedAt === null
                    ? `最近 ${u.window.days} 天没有花费`
                    : `最近一次花费 ${fmtTime(u.updatedAt)}`}
                </span>
              )}
            </div>
            {(() => {
              const warn = costWarning(u.totals.input + u.totals.output);
              return warn !== null ? (
                <div className="mt-1.5">
                  <Flag tone="amber">{warn}</Flag>
                </div>
              ) : null;
            })()}
          </div>
        )}
      </DataState>
    </Section>
  );
}

/** 记录分段里的成本:谁花的 · 哪个模型 · 花在哪件活上(详单,默认折叠)。 */
export function CostBreakdown({ load, finished = false }: { load: UsageLoad; finished?: boolean }) {
  // 窗口写进标题与空态(2026-12-07 评审实测):详单只取最近 N 天,而「概览」的全历史
  // 写着 26 回合 / 1.27M token —— 这里却只说「没有详单」,同一个项目两处说法对不上。
  const days = load.data?.window.days;
  return (
    <Section title={days === undefined ? "成本详单" : `成本详单(最近 ${days} 天)`}>
      <DataState
        what="用量"
        variant="card"
        state={remoteOf(load.data, load.error, load.loading)}
        errorLabel="读不到用量"
        loadingLabel="加载中…"
        unavailable="读不到用量。"
      >
        {(u) =>
          u.byAgent.length > 0 || u.byAgentModel.length > 0 || u.byWork.length > 0 ? (
            <Disclosure summary="谁花的 · 哪个模型 · 花在哪件活上">
              <div className="grid gap-2">
                {u.byAgent.length > 0 && (
                  <div className="sansheng-card p-3">
                    <div className="ss-meta mb-1">谁花的</div>
                    {u.byAgent.map((a) => (
                      <div key={a.agentId} className="flex items-center gap-2">
                        <span className="ss-body" style={{ color: "var(--bone-dim)" }}>
                          {a.agentName}
                        </span>
                        <span className="ss-meta ml-auto">
                          {fmtTokens(a.input + a.output)} token · {a.turns} 轮
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {/*
                  谁用哪个模型(2026-12-04 · 按角色配模型的观测面):`byAgent`
                  只说「谁在花钱」,这一格说「谁用哪个模型在花钱」——
                  「研究员用强模型、工程师用小模型」唯一能验证的地方。
                  `model === null` 是**没报 / 混用 / 老行**,显示「未知」,不并进别的模型。
                */}
                {u.byAgentModel.length > 0 && (
                  <div className="sansheng-card p-3">
                    <div className="ss-meta mb-1">谁用哪个模型</div>
                    {u.byAgentModel.map((a) => (
                      <div key={`${a.agentId}::${a.model ?? "__unknown__"}`} className="flex items-center gap-2">
                        <span className="ss-body" style={{ color: "var(--bone-dim)" }}>
                          {a.agentName} · {a.model ?? "未知"}
                        </span>
                        <span className="ss-meta ml-auto">
                          {fmtTokens(a.input + a.output)} token · {a.turns} 轮
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {u.byWork.length > 0 && (
                  <div className="sansheng-card p-3">
                    <div className="ss-meta mb-1">花在哪件活上</div>
                    {u.byWork.map((w) => (
                      <div key={w.workId ?? "__platform__"} className="flex items-center gap-2">
                        <span className="ss-body" style={{ color: "var(--bone-dim)" }}>
                          {w.workTitle ?? (w.workId === null ? "不挂工作项的花费" : w.workId)}
                        </span>
                        <span className="ss-meta ml-auto">
                          {fmtTokens(w.input + w.output)} token · {w.turns} 轮
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </Disclosure>
          ) : (
            <EmptyState>
              {finished
                ? `项目已结项,最近 ${days ?? ""} 天没有新花费(全历史见概览)`
                : `最近 ${days ?? ""} 天没有花费`}
            </EmptyState>
          )
        }
      </DataState>
    </Section>
  );
}
