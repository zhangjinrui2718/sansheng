/**
 * 保存条(只收参数)—— 「有没保存的修改」与「刚才的跳转被拦下了」都在这一条上说。
 *
 * 2026-12-07(企业级打磨 P4)随设置页写的;2026-12-08(P7b)挪成通用件:角色配置页与成员卡里
 * 「没保存就走」也用它 —— 离开守卫是同一套(`app/leaveGuard.ts` 的 `useLeaveGuard`)。
 *
 *   · **没改过就不渲染** —— 一个永远亮着的「保存」让人以为总有东西没存。
 *   · 「被拦下」那一款多说一句为什么没跳,并给出路:留下 / 放弃并离开 / 先保存再走。
 *   · `onSave` 不给 = 这一条上没有「保存」:每一处修改各有自己的保存按钮的页面(角色配置)
 *     没有一个总的保存,摆一颗出来是装饰。
 *   · `sticky`:整页滚动的长页面用 —— 条是页面的**最后一个子元素**,贴着页卡底边跟着滚动。
 *     设置页是另一种布局(页面撑满、里面自己滚),条用绝对定位贴底,不用这一档。
 */
import type { ReactNode } from "react";

/** 保存条此刻是哪一种:不显示 / 改过 / 改过且刚才有一次跳转被拦下了。 */
export type SaveBarState =
  | { readonly kind: "hidden" }
  | { readonly kind: "dirty"; readonly problem: string | null }
  | { readonly kind: "blocked"; readonly problem: string | null };

export function saveBarState(dirty: boolean, blocked: boolean, problem: string | null): SaveBarState {
  if (!dirty) return { kind: "hidden" };
  if (blocked) return { kind: "blocked", problem };
  return { kind: "dirty", problem };
}

export function SaveBar(props: {
  state: SaveBarState;
  saving: boolean;
  /** 上一次保存失败的原因(服务端原话);成功或放弃之后清掉。 */
  error: string | null;
  /** 不给 = 条上没有「保存」(见文件头)。 */
  onSave?(): void;
  onDiscard(): void;
  onStay(): void;
  onDiscardAndLeave(): void;
  /** 整页滚动的长页面:贴着页卡底边跟着滚动(条要是页面的最后一个子元素)。 */
  sticky?: boolean;
}): ReactNode {
  const { state } = props;
  if (state.kind === "hidden") return null;
  const lead = state.kind === "blocked" ? "刚才没有跳转 —— 这里有未保存的修改" : "有未保存的修改";
  return (
    <div
      className={props.sticky === true ? "ss-savebar ss-savebar-sticky" : "ss-savebar"}
      data-role="save-bar"
      data-mode={state.kind}
      role="status"
      aria-live="polite"
    >
      <span className="ss-savebar-text">
        {lead}
        {state.problem ? ` —— ${state.problem}` : ""}
      </span>
      {props.error !== null ? (
        <span className="ss-savebar-text" style={{ color: "var(--danger)" }}>
          没保存上:{props.error}
        </span>
      ) : null}
      {state.kind === "blocked" ? (
        <>
          <button type="button" className="sansheng-button" onClick={props.onStay}>
            继续编辑
          </button>
          <button type="button" className="sansheng-button" onClick={props.onDiscardAndLeave}>
            放弃修改并离开
          </button>
        </>
      ) : (
        <button type="button" className="sansheng-button" onClick={props.onDiscard}>
          放弃修改
        </button>
      )}
      {props.onSave !== undefined && (
        <button
          type="button"
          className="sansheng-button sansheng-button-primary"
          disabled={state.problem !== null || props.saving}
          onClick={props.onSave}
        >
          {props.saving ? "保存中…" : "保存"}
        </button>
      )}
    </div>
  );
}

/**
 * 「拦下才出现」的那一条:每一处修改各有自己的保存按钮的页面用(角色配置页、成员卡)。
 * 没改过、也没被拦下 ⇒ 不画(各处编辑器自己标着「未保存」,不必再立一条);
 * 改了没保存就去别的页 ⇒ 说清为什么没跳,给出「继续编辑 / 放弃修改并离开」。
 */
export function LeaveBar(props: {
  blocked: boolean;
  stay(): void;
  discard(): void;
  discardAndLeave(): void;
}): ReactNode {
  return (
    <SaveBar
      sticky
      state={props.blocked ? { kind: "blocked", problem: null } : { kind: "hidden" }}
      saving={false}
      error={null}
      onDiscard={props.discard}
      onStay={props.stay}
      onDiscardAndLeave={props.discardAndLeave}
    />
  );
}
