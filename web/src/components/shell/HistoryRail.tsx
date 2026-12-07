/**
 * 项目左栏 —— **一份项目列表**(紧凑形态)。
 *
 * ── 它在哪些页面出现(2026-12-06,领域模型重构批 4 起)──────────────
 * 业务经理独立于项目:与他的对话和项目是两样东西,项目是**一份列表**
 * (「业务经理管着非常多的项目,项目作为一个列表,而不是和业务经理的对话有关系」)。
 * 这份紧凑列表现在只在一处当导航用:
 *   · **项目页**:左栏就是这份列表,点一个项目 = 右侧换成它的详情
 *     (`#/projects?project=X&section=…`)。
 * 业务经理页的左栏自批 4 起是**对话历史**(`features/chat/ConversationRail`)——
 * 2026-12-05 到 12-06 之间那里放的是这份列表(点项目 = 只看那个项目的对话),随
 * 「一条跨项目的流」一起退场。别的页面(记忆)左栏只有导航。
 *
 * ⚠️ **它不持有「当前项目」** —— 高亮哪一个由调用方给(`activeProjectId` = 地址里的项目),
 * 点行只转发意图;改地址的事归调用方。
 *
 * ── 三条纪律(不变)─────────────────────────────────────────────
 * · **「待你回答 N 个问题」按项目分组**:`counts.pendingQuestions` 那个字段就是
 * 为本栏徽标准备的(契约注释原话),按项目分组呈现,不是把全仓问题混成一条流水账。
 * · 分组判据在 `entities/projectGroups.ts`(`groupProjects`,与项目页主区那份列表共用)。
 * · 数据源:`projects`(`GET /api/projects`),随 `projectsRevision` 重拉。
 *
 * 2026-12-08(企业级打磨 P5):行与对话历史共用一套样式(`.ss-rail-*`);读面走左栏共用的
 * `RailReadState`(还在读是一行小字,不再拿虚线框装「加载中」);空态上那个「缘起」的装饰头删了 ——
 * 它不说明任何事,空态只需要说清是什么。
 */
import { useProjectsStore } from "@/stores/projects";
import { Pill, toneColor } from "@/components/ui/primitives";
import { RailReadState } from "@/components/shell/RailReadState";
import { projectStatusLabel, projectStatusTone } from "@/lib/vocab";
import { groupProjects } from "@/entities/projectGroups";
import type { ProjectSummary } from "@shared/types/platform";

export function HistoryRail(props: {
  /** 此刻高亮的项目(对话页 = 说话对象那个项目;项目页 = 地址里的项目)。 */
  activeProjectId: string | null;
  /** 点一个项目 = 右侧换成它的详情。 */
  onPick: (projectId: string) => void;
}) {
  const projects = useProjectsStore((s) => s.projects);
  const loading = useProjectsStore((s) => s.projectsLoading);
  const fetched = useProjectsStore((s) => s.projectsFetched);
  const error = useProjectsStore((s) => s.error);
  const loadProjects = useProjectsStore((s) => s.loadProjects);

  /** 只有**项目列表自己**读失败才叫「项目列表读不到」(见下面那一块的注释)。 */
  const loadFailed = error !== null && error.code.endsWith("_load_failed");

  // 项目列表的加载由 App 统一负责(它在所有路由下都挂着,且按 projectsRevision
  // 重拉)—— 本组件只读 store,不自己 fetch,避免同一份列表在两处各拉一次;
  // 「重试」是例外:那是用户点了才拉的。
  return (
    <ProjectListView
      projects={projects}
      loading={loading}
      fetched={fetched}
      error={loadFailed && error !== null ? error.message : null}
      activeProjectId={props.activeProjectId}
      onPick={props.onPick}
      onRetry={() => void loadProjects()}
    />
  );
}

/** 渲染的那一半:事实全从 props 来(不碰 store)—— 与对话历史那条左栏同一条约定(静态渲染摆得了现场)。 */
export function ProjectListView(props: {
  projects: readonly ProjectSummary[];
  loading: boolean;
  /** 查过了:取到过一次(成功或失败都算),或者正在读;没查过 ⇒ 什么都不说。 */
  fetched: boolean;
  /** **项目列表自己**读失败的原因(`null` = 没在读失败)。 */
  error: string | null;
  activeProjectId: string | null;
  onPick(projectId: string): void;
  onRetry(): void;
}) {
  return (
    <aside className="sansheng-card overflow-hidden flex flex-col" style={{ minHeight: 0 }}>
      <div
        className="flex items-center justify-between px-3 py-2 flex-none"
        style={{ borderBottom: "1px solid var(--ink-3)" }}
      >
        <span style={{ fontSize: "var(--text-caption)", color: "var(--bone-dim)" }}>项目</span>
      </div>

      <div className="flex-1 overflow-y-auto p-1.5 flex flex-col gap-1">
        {/*
          ⚠️ **「读不到」只对真的是取数失败的错误说** —— 别的错误(例如「他正忙着,
          你那条没发出去」「没收到送达回执」)说成「加载失败」是一句**假话**:项目列表
          **没有**加载失败,失败的是「你那条消息没发出去」。那几条现在各有各的落点
          (对话页的横幅与会话里的那一块),左栏只报项目列表自己的事(过滤在上面的容器里)。
          读面(没查过 / 还在读 / 读失败带上一次那一份 / 真的没有)由左栏共用的那一份说。
        */}
        <RailReadState
          what="项目列表"
          rows={props.projects}
          loading={props.loading}
          asked={props.fetched || props.loading}
          error={props.error}
          errorRole="project-list-error"
          onRetry={props.onRetry}
          empty={<div className="ss-empty">还没有项目</div>}
        >
          {(rows) => (
            <>
              {groupProjects(rows).map((group) => (
                <div key={group.key}>
                  <div className="ss-rail-group" data-rail-group={group.key}>
                    {group.label}
                    <span style={{ marginLeft: 4 }}>{group.items.length}</span>
                  </div>
                  {group.items.map((p) => (
                    <ProjectNode
                      key={p.id}
                      project={p}
                      isActive={p.id === props.activeProjectId}
                      pending={p.counts.pendingQuestions}
                      onSelect={() => props.onPick(p.id)}
                    />
                  ))}
                </div>
              ))}
            </>
          )}
        </RailReadState>
      </div>
    </aside>
  );
}

/** 列表里的一行:名字 + 状态点 + 非零徽标(S-G:默认视场里就这三样)。 */
function ProjectNode(props: {
  project: ProjectSummary;
  isActive: boolean;
  pending: number;
  onSelect(): void;
}) {
  const { project: p, isActive, pending } = props;
  // 状态点颜色:已收口 ⇒ 灰阶(组的归属已说了状态,绿点会读成「在跑」)
  const dotColor =
    p.status === "done" || p.status === "abandoned"
      ? "var(--ink-4)"
      : toneColor(projectStatusTone(p.status));

  return (
    <div className="ss-rail-row" data-active={isActive ? "true" : undefined}>
      <button
        type="button"
        onClick={props.onSelect}
        className="ss-rail-main"
        title={`${p.name} · ${projectStatusLabel(p.status)} · ${p.client || "无甲方"} · 工作项 ${p.counts.openWorks}/${p.counts.works} 未完成 · 工件 ${p.counts.artifacts}`}
        data-role="rail-project"
        data-project-id={p.id}
        aria-current={isActive ? "true" : undefined}
      >
        <span className="ss-rail-line">
          <span className="ss-rail-title">{p.name}</span>
          <span className="flex-none flex items-center gap-1.5">
            {/* 职责的工作间(039):一个身份标记 —— 不然它在左栏里和一个普通项目长得一样。 */}
            {p.duty !== undefined && <Pill tone="mute">职责</Pill>}
            {/* S-G:状态 pill → 一个状态点(悬停项目名可读全文)。非零徽标保留。 */}
            <span
              aria-hidden
              style={{
                width: 7, height: 7, borderRadius: "50%",
                background: dotColor,
                flex: "none",
              }}
            />
            {pending > 0 && (
              <Pill tone="amber" title={`${p.name} 有 ${pending} 个问题待你回答`}>
                待答 {pending}
              </Pill>
            )}
            {/* 041(2026-11-29):「待验收」此前只影响分组、不出徽标 —— 于是左栏看不出
                哪个项目有货等着验收(用户原话「让我验收的东西,我都找不到在哪里」)。 */}
            {p.counts.pendingAcceptance > 0 && (
              <span data-role="acceptance-badge" className="flex-none">
                <Pill tone="amber">待验收 {p.counts.pendingAcceptance}</Pill>
              </span>
            )}
          </span>
        </span>
      </button>
    </div>
  );
}
