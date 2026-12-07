/**
 * 「组织运行态」的**状态派生**(纯函数)。
 *
 * ── 为什么需要它 ────────────────────────────────────────────────
 *
 * 项目页那张卡原先只是把 `session_messages` 里 `kind='system'` 的行原样摊开 ——
 * 于是一条「已经自动接回」的停止告警与一条「永远不会自愈」的停止告警**长得一模一样**,
 * 用户只能问「这个到底解没解决?」。这两类事实的状态**都在库里/运行态里查得出来**,
 * 所以这里把它们派生出来,而不是编一句「已处理」。
 *
 * ── 两类记录的状态语义**完全不同**(这是本文件最重要的一条)──────
 *
 *   - **停止推进**:运行态**快照**。它会不会自己过去,取决于「此刻还有没有可执行的
 *     待办」—— 兜底定时器每 10 秒重查一次(`GET /live` 的 `dispatch.intervalMs`)。
 *     所以它的状态是**派生**的,不是写死的。
 *   - **合规告警**:既成事实的**记录**(那个回合确实没留工作记录)。它**没有**「已解决」
 *     这个状态,也**不该有** —— 平台不替模型补那行 `[未播报]`,补出来的「已解决」
 *     是编造现场(7-N)。它能被表达的只有:这是记录、不是待办;能降频的只有机制。
 *
 * ⚠️ 判据全部来自**现成的两个读面**:`GET /api/projects/:id/live`(「此刻」的唯一读面)
 * 与 `GET /api/projects/:id/messages`。**不加表、不加写面、不改迁移。**
 */
import type { ProjectLiveView, SessionMessageView } from "@shared/types/platform";
import { durationLabel } from "./duration";
import { collectPlatformNotices, type PlatformNotice } from "./platformNotices";

/**
 * 一条停止推进的**状态档**。`label` 给人看,`why` 是判据(仓库纪律:屏幕上每个判断
 * 都要能追到事实),`action` 答「要不要我动手」。
 */
export type StopStateKey =
  /** 已经在接着跑(此刻有回合在跑 / 正在排空 / 这条之后又落了回合) */
  | "resumed"
  /** 还没接上,但**会被接上**:兜底定时器每 10 秒重查一次,而队里还有可执行待办 */
  | "will_resume"
  /** 卡在等甲方:流水线停下来的原因是「有问题等你答」 */
  | "waiting_client"
  /** **不会自愈**:待办的尝试预算用尽,平台不再叫醒它们 —— 这一档才真的要人看 */
  | "stalled"
  /** 已收口:那一刻之后没有可执行的活了(未终态工作项 0) */
  | "done"
  /** 运行态读不到(`GET /live` 没拿到)—— **不许**渲染成上面任何一档 */
  | "unreadable";

export interface StopState {
  readonly key: StopStateKey;
  readonly label: string;
  /** 为什么判成这一档(一句话,能追到事实) */
  readonly why: string;
  /** 要不要用户动作 —— 不需要时明确写「不需要你动作」 */
  readonly action: string;
}

export interface StopStateInput {
  readonly createdAt: number;
  /** 「此刻」的运行态;`null` = 读不到(还不算「空闲」) */
  readonly live: ProjectLiveView | null;
  /** 这条记录**之后**落库的回合数(assistant 消息条数)—— 「已接回」的直接证据 */
  readonly turnsAfter: number;
  /**
   * 这个项目已经结项(2026-12-08):记录是**历史** —— 不读运行态(结项之后没有「此刻」,那一份也不取),
   * 只看「这条之后有没有再做」。不说「读不到」:读不到说的是「现在的情况不知道」,
   * 而一个结了项的项目现在的情况是明摆着的。
   */
  readonly finished?: boolean;
}

/** 「已结项」那一档:手上的活都做完了(进行中的项目与已结项的项目的历史记录共用这一句)。 */
const doneState = (): StopState => ({
  key: "done",
  label: "已结项",
  why: "手上的活都做完了,之后没有新的活",
  action: "不需要你动作",
});

/** 这条记录之后又做过 ⇒ 已经接着做了(两种来路共用这一句:读运行态 / 已结项的项目看历史)。 */
const resumedAfter = (turnsAfter: number): StopState => ({
  key: "resumed",
  label: "已经接着做了",
  why: `这条之后又做完了 ${turnsAfter} 轮`,
  action: "不需要你动作",
});

/** 库里的可执行待办总数(`collectTodos().runnable`,排空器自己的判据)。 */
function runnableTodos(live: ProjectLiveView): number {
  return live.agents.reduce((n, a) => n + a.todos.length, 0);
}

/** 预算用尽、平台**不再叫醒**的待办总数。 */
function exhaustedTodos(live: ProjectLiveView): number {
  return live.agents.reduce((n, a) => n + a.exhaustedTodos, 0);
}

/**
 * 一条停止记录此刻是**哪一档**。判据顺序是刻意的:先判「读得到吗」,再判「在跑吗」,
 * 最后才落到「会不会自愈」—— 每一档都只要一条事实,不做推测。
 */
export function stopState(input: StopStateInput): StopState {
  const { live, turnsAfter } = input;
  if (input.finished === true) {
    return turnsAfter > 0 ? resumedAfter(turnsAfter) : doneState();
  }
  if (live === null) {
    return {
      key: "unreadable",
      label: "此刻的状态读不到",
      why: "这一条是那时候的记录;现在的情况读不到",
      action: "不需要你动作 —— 刷新页面再看一次(读不到不等于空闲)",
    };
  }
  const running = live.runningTurns;
  if (running > 0 || live.dispatch.draining) {
    return {
      key: "resumed",
      label: "正在接着做",
      why:
        `此刻${running > 0 ? `有 ${running} 轮工作在做` : "平台正在派活"}` +
        (turnsAfter > 0 ? `;这条之后又做完了 ${turnsAfter} 轮` : ""),
      action: "不需要你动作",
    };
  }
  if (turnsAfter > 0) {
    return resumedAfter(turnsAfter);
  }
  // ⚠️ 顺序:**有可执行待办 ⇒ 会自己接着做**,排在「等你」之前。
  // 两者同时成立时(既有待办、又欠着甲方一个回答),平台仍会把待办跑掉 ——
  // 那时说「在等你」是不准确的,让人以为不答就不动。
  const pending = runnableTodos(live);
  if (pending > 0) {
    return {
      key: "will_resume",
      label: "会自己接着做",
      why:
        `还有 ${pending} 件活等着做;平台每 ${durationLabel(live.dispatch.intervalMs)}自动检查一次` +
        (live.dispatch.lastRunAgeMs !== null
          ? `(上次是 ${durationLabel(live.dispatch.lastRunAgeMs)}前)`
          : "(启动后还没检查过)"),
      action: "不需要你动作",
    };
  }
  if (live.pendingQuestions > 0) {
    return {
      key: "waiting_client",
      label: "在等你",
      why: `眼下没有能自己开工的活,但有 ${live.pendingQuestions} 个问题待你回答`,
      // 问题在业务经理页回答(输入框上方那一块是全局的,带项目名)—— 指引指到那里。
      action: "到业务经理页回答(输入框上方)",
    };
  }
  const exhausted = exhaustedTodos(live);
  if (exhausted > 0) {
    return {
      key: "stalled",
      label: "停住了,需要你看",
      why: `有 ${exhausted} 件活试了几次都没推进,平台不再自动重试`,
      action: "到「成员」里看是谁的活停了",
    };
  }
  if (live.openWorks === 0) {
    return doneState();
  }
  return {
    key: "stalled",
    label: "停着,没有下一步",
    why: `还有 ${live.openWorks} 件活没做完,但没有一件能开工(在等别的工作项,或派错了人)`,
    action: "到「工作项」里看它们在等什么",
  };
}

/**
 * 「此刻」那一行摘要 —— 与状态档同源,给卡片顶部一句话用。
 *
 * ⚠️ `live === null` 时必须**明写读不到**:把它渲染成「空闲」是这个项目已经修过一次的
 * 那类谎(见 `ProjectLiveView.runtime` 的注释)。
 */
export function liveHeadline(live: ProjectLiveView | null): string {
  if (live === null) return "此刻的运行状态读不到(读不到不等于空闲)";
  const pending = runnableTodos(live);
  const exhausted = exhaustedTodos(live);
  return [
    `此刻 ${live.runningTurns} 轮工作在做`,
    `没做完的活 ${live.openWorks} 件`,
    `等着开工 ${pending} 件`,
    ...(exhausted > 0 ? [`停住了、不会自己恢复 ${exhausted} 件`] : []),
    ...(live.pendingQuestions > 0 ? [`待你回答 ${live.pendingQuestions} 个`] : []),
    `平台每 ${durationLabel(live.dispatch.intervalMs)}自动检查一次${
      live.dispatch.lastRunAgeMs !== null ? `(上次是 ${durationLabel(live.dispatch.lastRunAgeMs)}前)` : ""
    }`,
  ].join(" · ");
}

/** 需要用户动手的那几档(卡片据此决定要不要给提示色)。 */
export function needsAttention(state: StopState): boolean {
  return state.key === "stalled" || state.key === "waiting_client";
}

export interface OrgRuntime {
  /** 停止推进:新的在前,每条带派生出来的状态 */
  readonly stops: readonly { readonly notice: PlatformNotice; readonly state: StopState }[];
  /** 合规告警:**记录**,不派生状态 */
  readonly compliance: readonly PlatformNotice[];
  /** 停止推进里需要用户动作的条数(0 = 不需要他做任何事) */
  readonly attention: number;
  /** 其他平台通知(认不出类别的),同样只报事实 */
  readonly others: readonly PlatformNotice[];
}

/**
 * 把 `GET /messages` 里的平台通知 + `GET /live` 的此刻事实,合成项目页要的两组。
 *
 * `turnsAfter` 用 `kind === "assistant"` 的**会话消息**数 —— 它比 `turn_usage` 更适合
 * 这里:usage 只记有 token 的回合,而「有没有接上」问的是「有没有动作」。
 */
export function orgRuntime(input: {
  readonly messages: readonly Pick<SessionMessageView, "id" | "kind" | "content" | "createdAt">[];
  readonly live: ProjectLiveView | null;
  /** 这个项目已经结项:每条「停下过」都按历史看(见 `StopStateInput.finished`)。 */
  readonly finished?: boolean;
}): OrgRuntime {
  const notices = collectPlatformNotices(input.messages);
  const turns = input.messages.filter((m) => m.kind === "assistant");
  const stops = notices.stops.map((notice) => ({
    notice,
    state: stopState({
      createdAt: notice.createdAt,
      live: input.live,
      turnsAfter: turns.filter((t) => t.createdAt > notice.createdAt).length,
      finished: input.finished,
    }),
  }));
  return {
    stops,
    compliance: notices.compliance,
    attention: stops.filter((s) => needsAttention(s.state)).length,
    // 认不出类别的那些**照原样留着**并带出去(页面只在真的有时才渲染那一段)——
    // 分类失手退化成「其他」,而不是让一条记录静默消失。
    others: notices.all.filter((n) => n.kind === "other"),
  };
}
