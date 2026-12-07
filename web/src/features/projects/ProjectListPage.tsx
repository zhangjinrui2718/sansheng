/**
 * 项目列表(2026-12-05,领域模型重构批 1)—— 「项目是有列表的」的那份列表。
 *
 * 用户原话:「项目是有列表的,项目详情展开才会看到各个工件 交付物啥的」。
 * ⇒ 这一页只回答**两个问题**:我有哪些项目、哪些在等我 / 在跑 / 停着;
 *   一个项目里面的东西(工作项 / 工件 / 交付物 / 成员 / 记录)要点开才看到。
 *
 * · 分组判据 = `entities/projectGroups.ts`(`groupProjects`)—— 与左栏那份紧凑列表
 *   **同一份**:同一组项目在两处分到同一组、排同一顺序。
 * · 每行:名字 + 状态 + 职责标记 + 非零徽标(待答 / 待验收)+ 目标摘要一行 + 计数;
 *   行尾「对话」= 去业务经理的对话里只看这个项目说过的。
 * · 四态纪律照旧,且**只有一处写法**(`DataState` + `remoteListOf`):列表没到 ≠ 没有
 *   (加载中)、读失败说读失败,不渲染成空;红壳出自 `RedNote`(经 `ReadError`),不手写。
 *
 * 两个导出:`ProjectList`(**纯渲染**,props 进 —— 判据与排版都在这里,测试直接渲染它)
 * 与 `ProjectListPage`(只做一件事:把 store 里的列表接上去)。拆开是因为静态渲染读不到
 * store 的当前值 —— 与成员页「板 / 面板走组合组件」同一条约定。
 */
import { DataState, remoteListOf } from "@/components/ui/DataState";
import { EmptyState, PageHeader, Pill, toneColor } from "@/components/ui/primitives";
import { groupProjects } from "@/entities/projectGroups";
import { excerpt, fmtTime, projectStatusLabel, projectStatusTone } from "@/lib/vocab";
import { toConversation, toHash, toProjectConversation } from "@/app/router";
import { useProjectsStore } from "@/stores/projects";
import { listErrorOf, type ListError } from "./screen";
import { plainTextOfMarkdown } from "@/shared/lib/markdown";
import type { ProjectSummary } from "@shared/types/platform";

export function ProjectListPage({
  onPick,
  onNew,
}: {
  /** 点一行 = 展开它的详情(地址归调用方改)。 */
  onPick: (projectId: string) => void;
  /** 「+ 谈新项目」= 去业务经理的对话、不指定项目。 */
  onNew: () => void;
}) {
  // App 统一取列表(它在所有路由下都挂着,且按 projectsRevision 重拉)—— 这里只读。
  const projects = useProjectsStore((s) => s.projects);
  const loading = useProjectsStore((s) => s.projectsLoading);
  const error = useProjectsStore((s) => s.error);
  return <ProjectList projects={projects} loading={loading} error={error} onPick={onPick} onNew={onNew} />;
}

export function ProjectList({
  projects,
  loading,
  error,
  onPick,
  onNew,
}: {
  projects: readonly ProjectSummary[];
  /** 列表在拉(首帧的 `[]` 是「还没查到」,不是「真的没有」)。 */
  loading: boolean;
  /** store 里错误的原样 —— 哪些算「列表加载失败」由 `listErrorOf` 判。 */
  error: ListError;
  /** 点一行 = 展开它的详情(地址归调用方改)。 */
  onPick: (projectId: string) => void;
  /** 「+ 谈新项目」= 去业务经理的对话、不指定项目。 */
  onNew: () => void;
}) {
  return (
    <div className="ss-page" data-role="project-list">
      <PageHeader
        title="项目"
        hint={projects.length > 0 ? `${projects.length} 个` : undefined}
        aside={
          <button
            type="button"
            className="sansheng-button"
            style={{ padding: "2px 8px", fontSize: "var(--text-caption)" }}
            onClick={onNew}
            title="谈一个新项目 —— 对齐诉求,你只需要说想要什么"
            data-role="list-new"
          >
            + 谈新项目
          </button>
        }
      />

      <DataState
        what="项目列表"
        variant="note"
        state={remoteListOf(projects, loading, listErrorOf(error))}
        loadingLabel="加载中…"
      >
        {(rows) =>
          rows.length === 0 ? (
            <EmptyState
              action={
                <a className="ss-link" href={toHash(toConversation(null))}>
                  谈新项目
                </a>
              }
            >
              还没有项目 —— 和业务经理谈一个想做的事,谈拢就是第一个
            </EmptyState>
          ) : (
            groupProjects(rows).map((group) => (
              <section key={group.key} className="grid gap-2" style={{ marginBottom: 8 }}>
                <div className="ss-meta" data-list-group={group.key}>
                  {group.label} {group.items.length}
                </div>
                {group.items.map((p) => (
                  <ProjectRow key={p.id} project={p} onPick={onPick} />
                ))}
              </section>
            ))
          )
        }
      </DataState>
    </div>
  );
}

/**
 * 列表里的一行。名字那块是**真按钮**(点了展开详情);徽标与左栏同源(服务端算的 `counts`)。
 * 状态点:已收口 ⇒ 灰阶(组的归属已说了状态,绿点会读成「在跑」)。
 */
function ProjectRow({ project: p, onPick }: { project: ProjectSummary; onPick: (projectId: string) => void }) {
  const dotColor =
    p.status === "done" || p.status === "abandoned"
      ? "var(--ink-4)"
      : toneColor(projectStatusTone(p.status));
  // 目标是模型写的、常带 markdown 记号:一行摘要里原样露出 `**` 就是没渲染 —— 去掉记号再截。
  const plainGoal = plainTextOfMarkdown(p.goal);
  return (
    <article
      className="sansheng-card p-3 grid gap-1"
      data-role="project-row"
      data-project-id={p.id}
      data-project-status={p.status}
    >
      <div className="flex items-start justify-between gap-3">
        <button
          type="button"
          onClick={() => onPick(p.id)}
          className="text-left flex-1 min-w-0"
          style={{ background: "none", border: "none", padding: 0, cursor: "pointer" }}
          title={`${p.name} · ${projectStatusLabel(p.status)} · ${p.client || "无甲方"}`}
          data-role="project-row-name"
        >
          <span className="flex items-center gap-2 min-w-0">
            <span className="ss-title truncate" style={{ color: "var(--bone)" }}>
              {p.name}
            </span>
            {p.duty !== undefined && <Pill tone="mute">职责</Pill>}
            <span
              aria-hidden
              style={{ width: 7, height: 7, borderRadius: "50%", background: dotColor, flex: "none" }}
              title={projectStatusLabel(p.status)}
            />
            {p.counts.pendingQuestions > 0 && (
              <Pill tone="amber">待答 {p.counts.pendingQuestions}</Pill>
            )}
            {p.counts.pendingAcceptance > 0 && (
              <Pill tone="amber">待验收 {p.counts.pendingAcceptance}</Pill>
            )}
          </span>
        </button>
        <a
          href={toHash(toProjectConversation(p))}
          className="ss-meta flex-none"
          data-role="project-row-chat"
          style={{ color: "var(--cyan)", textDecoration: "underline dotted", textUnderlineOffset: 3 }}
          title="去这个项目和业务经理的对话"
        >
          对话
        </a>
      </div>
      <div className="ss-note" style={{ color: "var(--bone-dim)" }} title={plainGoal}>
        {p.goal.length > 0 ? excerpt(plainGoal, 120) : "还没有写目标"}
      </div>
      <div className="ss-meta">
        <span>工作项 {p.counts.openWorks}/{p.counts.works} 未完成</span>
        <span> · </span>
        <span>工件 {p.counts.artifacts}</span>
        <span> · </span>
        <span>建于 {fmtTime(p.createdAt)}</span>
      </div>
    </article>
  );
}
