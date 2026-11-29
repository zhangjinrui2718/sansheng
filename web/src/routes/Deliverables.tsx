/**
 * 「交付物」页的路由壳(2026-11-29,041)—— 地址在这里,排版与取数在
 * `features/deliverables/DeliverableBoard.tsx`。
 *
 * ── 地址语法(与工作项页同一条纪律)────────────────────────────────
 *   `#/deliverables`                         有等你验收的就先看它
 *   `#/deliverables?view=all`                看全部(缺省那一侧**不写进地址**)
 *   `#/deliverables?artifact=art_x&project=p_1`   深链接:直接拉开某一份
 *
 * ⚠️ `view` 的缺省**取决于数据**(有等你验收的 ⇒ 待你验收;没有 ⇒ 全部),所以缺省时
 * 地址里什么都不写;点回缺省那一侧时把参数拿掉,地址保持干净。
 * ⚠️ 换项目 ⇒ 清掉 `artifact=`(它指向旧项目的 id);首帧不清、地址带来的换项目不清
 * (判据在 `app/router.ts` 的 `shouldClearSelection`)。
 * ⚠️ 当前项目是 store 的(`chat` 那条注释的同一个理由),本页不往地址里手写 `project=`。
 */
import { useCallback, useEffect, useRef } from "react";
import { DeliverableBoard } from "@/features/deliverables/DeliverableBoard";
import {
  paramOf, shouldClearSelection, useAppLocation,
  type ProjectChangeState,
} from "@/app/router";
import { isDeliverablesView, type DeliverableFilter } from "@/entities/deliverables";
import { useChatStore } from "@/stores/chat";

export function DeliverablesPage() {
  const projectId = useChatStore((s) => s.projectId);
  const intakeActive = useChatStore((s) => s.intakeActive);
  const scope = intakeActive ? null : projectId;

  const { loc, setParam } = useAppLocation();
  const rawView = paramOf(loc, "view");
  const view: DeliverableFilter | null = isDeliverablesView(rawView) ? rawView : null;
  const openId = paramOf(loc, "artifact");
  const setOpenId = useCallback((id: string | null) => setParam("artifact", id), [setParam]);
  const addressProject = paramOf(loc, "project");

  const selState = useRef<ProjectChangeState>({ mounted: false, projectId: scope });
  useEffect(() => {
    const prev = selState.current;
    selState.current = { mounted: true, projectId: scope };
    if (!shouldClearSelection(prev, scope, addressProject)) return;
    setOpenId(null);
  }, [scope, addressProject, setOpenId]);

  return (
    <DeliverableBoard
      projectId={scope}
      view={view}
      onView={(v) => setParam("view", v)}
      openId={openId}
      onOpen={setOpenId}
    />
  );
}
