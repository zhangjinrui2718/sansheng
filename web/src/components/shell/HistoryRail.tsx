/**
 * 项目左栏 —— **一份项目列表**(紧凑形态)。
 *
 * ── 它在哪些页面出现(2026-12-05,领域模型重构批 1)────────────────
 * 业务经理独立于项目:与他的对话和项目是两样东西,项目是**一份列表**
 * (「业务经理管着非常多的项目,项目作为一个列表,而不是和业务经理的对话有关系」)。
 * 这份紧凑列表在两处当导航用:
 *   · **对话页**:点一个项目 = 在对话里**只看这个项目的对话**(地址 `#/chat?project=X`);
 *     「谈新项目」= 去对话页、不指定项目(`onNew`);
 *   · **项目页**:左栏就是这份列表,点一个项目 = 右侧换成它的详情
 *     (`#/projects?project=X&section=…`)。
 * 别的页面(记忆)左栏只有导航。
 *
 * ⚠️ **它不持有「当前项目」** —— 高亮哪一个由调用方给(`activeProjectId`:对话页是
 * 说话对象那个项目,项目页是地址里的项目),点行只转发意图;改地址的事归调用方。
 *
 * ── 三条纪律(不变)─────────────────────────────────────────────
 * · **「待你回答 N 个问题」按项目分组**:`counts.pendingQuestions` 那个字段就是
 * 为本栏徽标准备的(契约注释原话),按项目分组呈现,不是把全仓问题混成一条流水账。
 * · 分组判据在 `entities/projectGroups.ts`(`groupProjects`,与项目页主区那份列表共用)。
 * · 数据源:`projects`(`GET /api/projects`),随 `projectsRevision` 重拉。
 */
import { useMemo } from "react";
import { useChatStore } from "@/stores/chat";
import { Pill, toneColor } from "@/components/ui/primitives";
import { projectStatusLabel, projectStatusTone } from "@/lib/vocab";
import { groupProjects } from "@/entities/projectGroups";
import type { ProjectSummary } from "@shared/types/platform";

export function HistoryRail(props: {
  /** 此刻高亮的项目(对话页 = 说话对象那个项目;项目页 = 地址里的项目)。 */
  activeProjectId: string | null;
  /** 点一个项目。对话页 = 只看这个项目的对话;项目页 = 换成它的详情。 */
  onPick: (projectId: string) => void;
  /** 「谈新项目」:去对话页、不指定项目。不给 = 按钮不出现。 */
  onNew?: () => void;
}) {
  const projects = useChatStore((s) => s.projects);
  const loading = useChatStore((s) => s.projectsLoading);
  const error = useChatStore((s) => s.error);

  /** D1:状态分组(判据见 `entities/projectGroups.ts`)。 */
  const groups = useMemo(() => groupProjects(projects), [projects]);
  /** 只有**项目列表自己**读失败才叫「加载失败」(见下面那一块的注释)。 */
  const loadFailed = error !== null && error.code.endsWith("_load_failed");

  // 项目列表的加载由 App 统一负责(它在所有路由下都挂着,且按 projectsRevision
  // 重拉)—— 本组件只读 store,不自己 fetch,避免同一份列表在两处各拉一次。
  return (
    <aside className="sansheng-card overflow-hidden flex flex-col" style={{ minHeight: 0 }}>
      <div
        className="flex items-center justify-between px-3 py-2 flex-none"
        style={{ borderBottom: "1px solid var(--ink-3)" }}
      >
        <span style={{ fontSize: 12, color: "var(--bone-dim)" }}>项目</span>
        {props.onNew !== undefined && (
          <button
            className="sansheng-button"
            style={{ padding: "2px 8px", fontSize: 11 }}
            onClick={props.onNew}
            title="谈一个新项目 —— 对齐诉求,你只需要说想要什么"
            data-role="rail-new"
          >
            + 谈新项目
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-1.5 flex flex-col gap-1">
        {/*
          ⚠️ **「加载失败」只对真的是取数失败的错误说** —— 别的错误(例如「他正忙着,
          你那条没发出去」「没收到送达回执」)说成「加载失败」是一句**假话**:项目列表
          **没有**加载失败,失败的是「你那条消息没发出去」。那几条现在各有各的落点
          (对话页的横幅与会话里的那一块),左栏只报项目列表自己的事。
        */}
        {loadFailed && error !== null && (
          <div
            className="rounded-md px-3 py-2"
            style={{
              background: "var(--ink-2)",
              border: "1px solid var(--cinnabar)",
              color: "var(--cinnabar)",
              fontSize: 11,
            }}
          >
            加载失败: {error.message}
          </div>
        )}
        {loading && projects.length === 0 && !loadFailed && <RailEmpty text="加载中…" />}
        {!loading && projects.length === 0 && !loadFailed && <RailEmpty text="暂无项目" />}

        {groups.map((group) => (
          <div key={group.key}>
            <div
              className="px-2 pt-2 pb-0.5 flex items-baseline gap-1.5"
              style={{ fontSize: 11, color: "var(--bone-mute)" }}
              data-rail-group={group.key}
            >
              {group.label}
              <span>{group.items.length}</span>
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
    <div
      className="rounded-md"
      style={{
        background: isActive ? "var(--ink-2)" : "transparent",
        border: `1px solid ${isActive ? "var(--jade)" : "transparent"}`,
        borderLeft: isActive ? undefined : "1px solid var(--ink-3)",
      }}
    >
      <div className="flex items-start gap-1 px-2 py-1.5">
        <button
          type="button"
          onClick={props.onSelect}
          className="text-left flex-1 min-w-0"
          style={{ background: "none", border: "none", padding: 0, cursor: "pointer" }}
          title={`${p.name} · ${projectStatusLabel(p.status)} · ${p.client || "无甲方"} · 工作项 ${p.counts.openWorks}/${p.counts.works} 未完成 · 工件 ${p.counts.artifacts}`}
          data-role="rail-project"
          data-project-id={p.id}
          aria-current={isActive ? "true" : undefined}
        >
          <div className="flex items-center justify-between gap-2">
            <span
              className="font-serif truncate"
              style={{ fontSize: 13, color: "var(--bone)", letterSpacing: ".04em" }}
            >
              {p.name}
            </span>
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
                <Pill tone="amber" title={`${p.name} 有 ${pending} 个问题等你回答`}>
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
          </div>
        </button>
      </div>
    </div>
  );
}

/**
 * 左栏自己的空态 —— **故意不叫 `EmptyState`**。
 *
 * ⚠️ **同名陷阱**:`ui/primitives.tsx` 里有一个真正的 `EmptyState`(通用空态卡),
 * 而这一个带「缘起」头 + 虚线框,是**左栏专有的那一种**。
 * 两个组件同名而形状不同 ⇒ 迟早有人 import 错,而**屏幕上看起来完全正常**
 * (都是一个空态框)⇒ 没有检查会红。
 * ⇒ 所以这个叫 `RailEmpty`。
 */
function RailEmpty({ text }: { text: string }) {
  return (
    <div
      className="rounded-md flex flex-col items-center justify-center text-center px-4 py-6"
      style={{
        background: "var(--ink-2)",
        border: "1px dashed var(--ink-3)",
        color: "var(--bone-mute)",
      }}
    >
      <div className="font-serif text-base" style={{ color: "var(--bone-dim)", letterSpacing: ".06em" }}>
        缘起
      </div>
      <p className="text-xs mt-1 leading-relaxed">{text}</p>
    </div>
  );
}
