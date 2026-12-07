/**
 * 项目详情的外壳(2026-12-05,领域模型重构批 1)—— 页头 + 六个分段的页签 + 当前分段。
 *
 * 用户原话:「项目是有列表的,项目详情展开才会看到各个工件 交付物啥的」。
 * ⇒ 项目不再是五个一级页面(项目 / 工作项 / 工件 / 交付物 / 成员),而是**列表里的一行**,
 *   点开才是这里:页头说「这是哪个项目」,页签说「看它的哪一面」。
 *
 * ⚠️ **项目从地址来**(`#/projects?project=X&section=…`),这一页不读 store 的「当前项目」——
 * 界面里已经没有那个概念。页头的名字、状态、徽标读的是**项目详情**(`detailState`,
 * 由 `ProjectsPage` 取一次传下来),与分段里的事实同源;需要详情的分段(概览 / 记录 /
 * 工件)也都收这一份,不各自再取。
 *
 * ⚠️ **页签是真链接**(`<a>`):每一面都有自己的地址,可以分享、可以后退。
 * 缺省那一面(概览)不写进地址(`toProjectSection`)。
 */
import type { AppLocation } from "@/app/router";
import {
  paramOf, PROJECT_SECTIONS, toHash, toProjectConversation, toProjectSection, type ProjectSection,
} from "@/app/router";
import type { ProjectDetailState } from "@/lib/data";
import { useProjectsStore } from "@/stores/projects";
import { Pill } from "@/components/ui/primitives";
import { projectStatusLabel, projectStatusTone } from "@/lib/vocab";
import { SECTION_LABELS } from "./sections";
import { ProjectOverview } from "./ProjectOverview";
import { ProjectRecords } from "./ProjectRecords";
import { WorksSection } from "@/features/works/WorksSection";
import { MembersSection } from "@/features/members/MembersSection";
import { ArtifactFlowSection } from "@/features/artifacts/ArtifactFlow";
import { DeliverablesSection } from "@/features/deliverables/DeliverableBoard";

export function ProjectDetailPage({
  projectId,
  section,
  loc,
  detailState,
}: {
  projectId: string;
  section: ProjectSection;
  loc: AppLocation;
  /** 外壳取好的那一份(取数实例唯一;能走到这一页说明服务端没说「不存在」)。 */
  detailState: ProjectDetailState;
}) {
  const project = detailState.detail;
  /** 这个项目的项目对话是哪一条(项目列表带的;还没有那条对话时不出 ⇒ 地址助手退到按项目的旧地址)。 */
  const conversationId = useProjectsStore(
    (s) => s.projects.find((p) => p.id === projectId)?.conversationId,
  );
  /** 地址里点名的阻塞(`…&blocker=<id>`):「记录」分段据此定位 + 高亮。 */
  const pickedBlocker = paramOf(loc, "blocker");
  /**
   * 有货等着验收时,页签上带个数 —— 「让我验收的东西找不到在哪里」的那条教训。
   * 数字读服务端算好的 `counts`(与项目列表那一行、左栏同一个来源);详情还没到 / 读不到
   * 时不显示(不编一个数)。
   */
  const awaiting = project?.counts.pendingAcceptance ?? 0;

  return (
    <div className="ss-page" data-role="project-detail" data-project-id={projectId} data-section={section}>
      <header className="flex items-baseline justify-between gap-3 flex-wrap">
        <div className="flex items-baseline gap-2 min-w-0 flex-wrap">
          <a
            href="#/projects"
            className="ss-meta"
            data-role="project-back"
            style={{ color: "var(--bone-dim)", textDecoration: "underline dotted", textUnderlineOffset: 3 }}
          >
            全部项目
          </a>
          {/* 详情还没到 / 读不到 ⇒ 名字位置只写「项目」—— 不拿列表里的旧名字冒充这次读到的。 */}
          <h1 className="ss-title">{project?.name ?? "项目"}</h1>
          {project && (
            <Pill tone={projectStatusTone(project.status)}>{projectStatusLabel(project.status)}</Pill>
          )}
          {/* 职责的工作间(039):一个身份标记 —— 不然它和一个普通项目长得一样。 */}
          {project?.duty !== undefined && <Pill tone="mute">职责</Pill>}
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {project?.client ? <span className="ss-note">甲方 {project.client}</span> : null}
          {/* 去这个项目和业务经理的对话(每个项目恰一条项目对话;地址由助手给)。 */}
          <a
            href={toHash(toProjectConversation({ id: projectId, conversationId }))}
            className="sansheng-button"
            style={{ padding: "2px 8px", fontSize: 11 }}
            title="去这个项目和业务经理的对话"
            data-role="project-to-chat"
          >
            对话
          </a>
        </div>
      </header>

      <nav
        className="flex items-center gap-2 flex-wrap"
        aria-label="项目详情的分段"
        data-role="project-sections"
        style={{ margin: "12px 0 16px" }}
      >
        {PROJECT_SECTIONS.map((s) => (
          <a
            key={s}
            href={toHash(toProjectSection(projectId, s))}
            className="ss-pill"
            data-tone={section === s ? "jade" : "bone"}
            data-section-tab={s}
            aria-current={section === s ? "page" : undefined}
            style={{ textDecoration: "none", cursor: "pointer" }}
          >
            {SECTION_LABELS[s]}
            {s === "deliverables" && awaiting > 0 && (
              <span data-role="section-badge"> {awaiting}</span>
            )}
          </a>
        ))}
      </nav>

      {section === "overview" && <ProjectOverview projectId={projectId} detailState={detailState} />}
      {section === "works" && <WorksSection projectId={projectId} />}
      {section === "artifacts" && <ArtifactFlowSection projectId={projectId} detailState={detailState} />}
      {section === "deliverables" && <DeliverablesSection projectId={projectId} />}
      {section === "members" && <MembersSection projectId={projectId} />}
      {section === "records" && (
        <ProjectRecords
          projectId={projectId}
          detailState={detailState}
          pickedBlocker={pickedBlocker}
        />
      )}
    </div>
  );
}
