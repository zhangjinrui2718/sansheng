/**
 * 项目列表的**状态分组**(D1,2026-11-17 v3)—— 判据是纯函数,两处列表共用一份。
 *
 * 「在等你」永远在最上(有事在等你的项目不该混在九个进行中里);
 * 组序固定:在等你 → 在跑 → 停着 → 进行中 → 已收口;组内按创建时间**最近优先**。
 * 判据全部来自 `ProjectSummary` 已有字段(counts + status + runningTurns),不新增请求:
 *   · 在等你 = `pendingQuestions > 0 || pendingAcceptance > 0`(含派生「待收货」);
 *   · 在跑 = `runningTurns > 0`(宿主忙闩聚合;live 未装配时字段不出现,
 *     该组自然不渲染 —— **读不到 ≠ 没人跑**,不降级成「停着/进行中」);
 *   · 停着 = `counts.failedWorks > 0`(db 可算,恒有);
 *   · 已收口 = 终态(done / abandoned);
 *   · 其余(active / draft / paused)→ 进行中。
 * ⚠️ **空组不渲染**(默认安静)—— 「已收口 0」不是信息。
 *
 * 读者有两处(2026-12-05 起):左栏那份紧凑列表(`components/shell/HistoryRail.tsx`)
 * 与项目页主区的那份列表(`features/projects/ProjectListPage.tsx`)——
 * 同一组项目在两处必须分到同一组、排在同一顺序,所以判据不许各写一遍。
 */
import type { ProjectSummary } from "@shared/types/platform";

export type RailGroup = {
  key: "waiting" | "running" | "stalled" | "active" | "closed";
  label: string;
  items: ProjectSummary[];
};

/**
 * 项目已经结束(已结项 / 已放弃)。⚠️ **判据只有这一处** —— 左栏的状态点、列表行、概览「只说成果」、
 * 这里的「已结项」分组都问它(2026-12-08,企业级打磨 P6:此前同一个判断写在三处)。
 */
export function isProjectFinished(status: string): boolean {
  return status === "done" || status === "abandoned";
}

export function groupProjects(projects: readonly ProjectSummary[]): RailGroup[] {
  const waiting: ProjectSummary[] = [];
  const running: ProjectSummary[] = [];
  const stalled: ProjectSummary[] = [];
  const active: ProjectSummary[] = [];
  const closed: ProjectSummary[] = [];
  for (const p of projects) {
    const isWaiting = p.counts.pendingQuestions > 0 || p.counts.pendingAcceptance > 0;
    const terminal = isProjectFinished(p.status);
    if (terminal) closed.push(p);
    else if (isWaiting) waiting.push(p);
    else if ((p.runningTurns ?? 0) > 0) running.push(p);
    else if ((p.counts.failedWorks ?? 0) > 0) stalled.push(p);
    else active.push(p);
  }
  const byRecent = (a: ProjectSummary, b: ProjectSummary) => b.createdAt - a.createdAt;
  return (
    [
      { key: "waiting", label: "在等你", items: waiting.sort(byRecent) },
      { key: "running", label: "在跑", items: running.sort(byRecent) },
      { key: "stalled", label: "停着", items: stalled.sort(byRecent) },
      { key: "active", label: "进行中", items: active.sort(byRecent) },
      { key: "closed", label: "已结项", items: closed.sort(byRecent) },
    ] as RailGroup[]
  ).filter((g) => g.items.length > 0);
}
