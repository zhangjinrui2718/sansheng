/**
 * 「项目」这一页的入口 —— 地址说看**列表**还是看**某个项目的详情**。
 *
 *   `#/projects`                              列表
 *   `#/projects?project=X&section=…           项目 X 的详情里的某一分段
 *
 * ⚠️ **三种屏,不许混**(「读不到 ≠ 没有」,判据是纯函数 `screen.ts`):
 *   · 没点名项目 ⇒ 列表(列表自己的四态在列表里);
 *   · 点名的项目**服务端明说不存在**(`not_found`)⇒ 如实说「找不到这个项目」+ 出路(回列表);
 *     别的读失败(断连 / 500)**不**这么说 —— 那是「读不到」,由详情里的各块如实说;
 *   · 其余 ⇒ 详情。
 *
 * ⚠️ **项目详情在这一页只取一次**(`useProjectDetail`),页头与当前分段共用这一份:
 * 切分段不重拉;页头的名字 / 状态 / 徽标与分段里的事实**同源**,不会一处说
 * 「加载中」、另一处说「没有」(两个 hook 实例各自 fetch 的老毛病,见 `useProjectDetail`)。
 */
import type { AppLocation } from "@/app/router";
import { paramOf, sectionOf, toRoute } from "@/app/router";
import { useProjectDetail } from "@/lib/data";
import { EmptyState, PageHeader } from "@/components/ui/primitives";
import { ProjectListPage } from "./ProjectListPage";
import { ProjectDetailPage } from "./ProjectDetailPage";
import { projectScreenOf } from "./screen";

export function ProjectsPage({
  loc,
  navigate,
  onNewProject,
}: {
  loc: AppLocation;
  /** 改地址的唯一入口(地址是唯一真相;这一页自己不碰 `location.hash`)。 */
  navigate: (next: AppLocation) => void;
  /** 「+ 谈新项目」:去业务经理的对话、不指定项目(那一页的入口在那里)。 */
  onNewProject: () => void;
}) {
  const projectId = paramOf(loc, "project");
  const section = sectionOf(loc);
  // 没点名项目时它不发请求;hook 在任何提前返回之前调用。
  const detailState = useProjectDetail(projectId);
  const screen = projectScreenOf({ projectId, notFound: detailState.notFound });

  if (projectId === null || projectId === "" || screen === "list") {
    return (
      <ProjectListPage
        onPick={(id) => navigate(toRoute("projects", { project: id }))}
        onNew={onNewProject}
      />
    );
  }
  if (screen === "missing") {
    return (
      <div className="ss-page" data-role="project-missing" data-project-id={projectId}>
        <PageHeader title="项目" />
        <EmptyState>找不到这个项目</EmptyState>
        <div>
          <button
            type="button"
            className="sansheng-button"
            onClick={() => navigate(toRoute("projects"))}
            data-role="project-missing-back"
          >
            回到项目列表
          </button>
        </div>
      </div>
    );
  }
  return <ProjectDetailPage projectId={projectId} section={section} loc={loc} detailState={detailState} />;
}
