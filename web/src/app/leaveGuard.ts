/**
 * 离开守卫(2026-12-07,企业级打磨 P4)—— 「这一页有没保存的修改」时,拦一下导航。
 *
 * ── 治的是什么 ──────────────────────────────────────────────────
 *
 * 设置页改了一半、点左栏去别的页 ⇒ 组件卸载,改的东西**静默消失**,屏幕上没有任何异常。
 * 表单自己知道「改没改过」,但导航发生在它外面(左栏 / 顶栏 / 浏览器的前进后退 / 关标签页),
 * 所以它需要一处能对导航说「等一下」的地方 —— 就是这里。
 *
 * ── 三条纪律 ────────────────────────────────────────────────────
 *
 *   ① **同一时刻最多一个守卫**(单页应用一次只有一页在前台;后来者覆盖前者)。
 *   ② 守卫只回答「**现在能不能走**」(`true` = 能),**不负责**问用户、也不负责之后去哪 ——
 *      那是页面自己的事(它知道改成什么样、要去哪里)。
 *   ③ 守卫拦下的只有**换页**;同一页里改参数(切分段)由守卫自己判断(通常放行)。
 *
 * 读者:`app/router.ts` 的 `navigate` / `setParam` / `hashchange` 三处,外加各表单自己的
 * `beforeunload`(关标签页 / 刷新只有浏览器那一道,这里管不到)。
 *
 * ⚠️ 这是模块级的一份状态,**不进 React**:导航可能在渲染之外发生(`hashchange`、
 * `navigate` 被别的组件调用),放进 state 就会出现「守卫还没提交、导航已经过去」的窗口。
 */
import type { AppLocation } from "./router";

export type LeaveGuard = (target: AppLocation) => boolean;

let guard: LeaveGuard | null = null;

/** 登记 / 撤下守卫(`null` = 撤下)。表单在「改过」与「没改过」之间切换时调它。 */
export function setLeaveGuard(next: LeaveGuard | null): void {
  guard = next;
}

/** 现在能不能去 `target`:没有守卫,或者守卫放行。 */
export function leaveAllowed(target: AppLocation): boolean {
  return guard === null || guard(target);
}
