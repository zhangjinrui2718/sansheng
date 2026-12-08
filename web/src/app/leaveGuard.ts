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
 *   ③ 守卫拦下的只有**换页**;同一页里改参数(切分段 / 换角色)由守卫自己判断 ——
 *      草稿留在页面上的就放行(`inPage`)。
 *
 * 读者:`app/router.ts` 的 `navigate` / `setParam` / `hashchange` 三处。
 *
 * ── `useLeaveGuard`(2026-12-08,P7b):三个编辑面共用的一套 ─────────
 *
 * 「改过就登记」「关标签页 / 刷新交给浏览器那一道问」「记下被拦下的那一次要去哪」这三段
 * 原先写在设置页里面;角色配置页与成员卡也要同一套 ⇒ 收成一个钩子,三个页面都调它
 * (设置页 2026-12-08 已迁过来;那条提示是 `components/ui/SaveBar.tsx`)。
 * ⚠️ **拦下了却没人说 = 静默卡死** —— 调用方必须把 `blocked` 画出来(`SaveBar` / `LeaveBar`)。
 *
 * ⚠️ 守卫本身是模块级的一份状态,**不进 React**:导航可能在渲染之外发生(`hashchange`、
 * `navigate` 被别的组件调用),放进 state 就会出现「守卫还没提交、导航已经过去」的窗口。
 */
import { useCallback, useEffect, useRef, useState } from "react";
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

/**
 * 「有没保存的修改」的页面共用的那一套(见文件头)。只收参数,不知道草稿长什么样。
 *
 *   - `dirty`:这一页现在有没有没保存的修改。改过才登记守卫;
 *   - `inPage`:这次导航算不算「还在这一页里」(草稿不丢 —— 设置页切分段、角色配置页换角色);
 *     算就放行,不算就拦下。
 *
 * 交回三样:`blocked`(刚才有一次跳转被拦下了,要画出来)、`stay()`(留下继续改)、
 * `release()`(撤守卫并交还被拦下的那一次要去哪 —— 放弃并离开 / 保存并离开都从这里走)。
 */
export function useLeaveGuard({
  dirty,
  inPage,
}: {
  dirty: boolean;
  inPage: (target: AppLocation) => boolean;
}): {
  readonly blocked: boolean;
  stay(): void;
  release(): AppLocation | null;
} {
  const [blocked, setBlocked] = useState(false);
  /** 被拦下的那一次要去哪。 */
  const pendingRef = useRef<AppLocation | null>(null);
  /** 守卫登记的那一刻拿到的 `inPage` 会一直被用到撤下为止 —— 所以读最新的那一份,不读闭包里旧的。 */
  const inPageRef = useRef(inPage);
  inPageRef.current = inPage;

  // 只在改过之后登记。
  useEffect(() => {
    if (!dirty) {
      setLeaveGuard(null);
      setBlocked(false);
      return;
    }
    setLeaveGuard((target) => {
      if (inPageRef.current(target)) return true;
      pendingRef.current = target;
      setBlocked(true);
      return false;
    });
    return () => setLeaveGuard(null);
  }, [dirty]);

  // 关标签页 / 刷新只有浏览器那一道能问。
  useEffect(() => {
    if (!dirty) return;
    const ask = (e: BeforeUnloadEvent): void => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [dirty]);

  const stay = useCallback((): void => {
    pendingRef.current = null;
    setBlocked(false);
  }, []);

  const release = useCallback((): AppLocation | null => {
    const target = pendingRef.current;
    pendingRef.current = null;
    setBlocked(false);
    // 先撤守卫再换页:守卫此刻还登记着(它随下一次渲染才卸),不撤的话这一跳会被自己拦下。
    setLeaveGuard(null);
    return target;
  }, []);

  return { blocked, stay, release };
}
