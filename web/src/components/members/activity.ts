/**
 * 成员活动判据(v5 Wave D,2026-11-20 从 `features/members/MembersSection.tsx` 搬出)—— 纯逻辑,无 JSX。
 *
 * 搬家的理由:全员并发板(`MemberCard`)与成员面板(`MemberPane`)要读**同一份**
 * 判据(欠什么、为什么在跑、年龄怎么算)—— 判据住在路由文件里,组件就得反向
 * import 一条路由。搬家 ≠ 改写:逐字继承,注释里的裁决记录照搬。
 */
import type { MemberActivityView, ProjectLiveView, TriggerTodoKind, TurnTrigger } from "@shared/types/platform";
import { ROLE_LABEL } from "@/lib/vocab";

/**
 * 成员板上的次序 = 组织里的上下先后(业务经理 → 项目经理 → 研究员 / 工程师 → 质检)。
 * 次序取自 `ROLE_LABEL` 的键序 —— 它与 `ORG` 的次序逐项相同(`tests/web/role-names.test.ts` 钉住)。
 * 端点按角色编号的字母序返回(业务经理 / 工程师 / 项目经理 / 质检 / 研究员),那条次序对读的人没有含义:
 * 「谁管谁、活从谁手里到谁手里」要看得出上下,就得按组织排。次序相同的保持原来的先后。
 */
export function membersInOrgOrder<T extends { role: keyof typeof ROLE_LABEL }>(members: readonly T[]): T[] {
  const rank = (m: T): number => Object.keys(ROLE_LABEL).indexOf(m.role);
  return members
    .map((m, i) => ({ m, i, r: rank(m) }))
    .sort((x, y) => x.r - y.r || x.i - y.i)
    .map((x) => x.m);
}

/**
 * `TriggerTodoKind` 的中文读法 —— 说的是「平台接下来让他做的那件事」,用普通话
 * (2026-12-08,企业级打磨 P7:同一张表上原先写着「处置平台已经不再叫醒的待办」「处理到点的定时唤醒」
 * 这类内部叫法;项目页那一批已经把同一件事说成「平台不再自动重试」)。
 *
 * ⚠️ 为什么不在 `lib/vocab.ts`:vocab 是**契约状态的共享词表**,而这一列在
 * 2026-10-06 之前没有任何前端读者,先随成员页落地;真要第二次用到它,再搬。
 * ⚠️ **migration 022 修过一处静默降级**:这一列曾因数据不落库而全部显示英文。
 */
const TODO_KIND_LABEL: Record<TriggerTodoKind, string> = {
  answer_ask: "回答提问",
  attend_meeting: "参加评审会",
  review_change: "评审变更",
  fix_work_assignment: "改派工作项",
  resolve_blocked_work: "处理被卡住的工作项",
  recover_failed_work: "重新安排失败的工作项",
  decompose_project: "拆解项目",
  execute_work: "执行工作项",
  rework: "返工(质检判了不通过)",
  // 029:同一款待办的另一个入口 —— 甲方在界面上点了「要改」。
  rework_rejected: "重做(甲方拒收了交付物)",
  review_work: "审查产出",
  integrate: "整合成果",
  // 042:该整合而没整合 —— 收敛成一份给甲方的交付物。
  check_integration: "把零散的产出合成一份交付物",
  // 041(2026-11-29):整合与交付之间多出的一环 —— 文档交付物先放到飞书。
  publish_docs: "把文档交付物放到飞书",
  handover: "把交付物交给甲方",
  report_downstream: "向甲方汇报进展",
  resume_client: "处理甲方的答复",
  // 036:忙时排队的那句话,下一轮带上。
  answer_client_message: "回复甲方刚说的话",
  // 038:自己排的时间锚到点了。
  wakeup_due: "按约定的时间来做",
  // 039:职责到点 —— 开工(列功课)或收工(写自省),同一条待办的两种形态。
  duty_due: "按职责的安排开工 / 收工",
  close_project: "判断项目能否结项",
  escalate_stalled_work: "接手停住的活",
  review_undelivered_project: "判断项目为什么没有交付物",
};

/** 未知取值原样显示英文 —— 「显示英文」比「显示一个编的中文」诚实。 */
export function todoKindLabel(kind: string | undefined): string {
  if (kind === undefined) return "还没记录是哪一类活";
  return (TODO_KIND_LABEL as Record<string, string>)[kind] ?? kind;
}

/** 「这一轮为什么存在」。判据与契约 `TurnTrigger` 一致,只有两半。 */
export function triggerText(trigger: TurnTrigger): string {
  if (trigger.kind === "user") return "你亲口发起";
  return `平台派活:${todoKindLabel(trigger.todoKind)}`;
}

/**
 * 服务端算的 `ageMs` → 人话。粒度**刻意到秒**:成员页存在的理由是让用户看出
 * 「它还活着」,60s 粒度会让「已跑 1 分」在一分钟里一动不动。
 */
export function formatAge(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  const s = Math.floor(ms / 1000);
  // 单位写成汉字,与 `lib/duration.ts`(「10 秒」「2 小时」)同一种写法 —— 此前是「1分5s」,同一屏上两种写法。
  // 后一段是 0 就不说(「1 小时」,不是「1 小时 0 分」)。
  if (s < 60) return `${s} 秒`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 === 0 ? `${m} 分` : `${m} 分 ${s % 60} 秒`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 === 0 ? `${h} 小时` : `${h} 小时 ${m % 60} 分`;
  const d = Math.floor(h / 24);
  return h % 24 === 0 ? `${d} 天` : `${d} 天 ${h % 24} 小时`;
}

/**
 * 「本地收到这份快照之后过了多久」(加法为什么成立的前提:同一台机器 ——
 * `platform-serve` 与浏览器同机时钟;哪天不同机,换成两次快照的差值外推)。
 * 这是**展示层面的推进**,不是重新取数:误差只在两次轮询之间累积,只影响显示。
 */
export function elapsedSinceFetch(fetchedAt: number | null, now: number): number {
  if (fetchedAt === null) return 0;
  return Math.max(0, now - fetchedAt);
}

/**
 * 「它欠着几件事」= `readyWorks + todos.length`(口径的逐项理由见原版:
 * 不含 waitingWorks —— 前置未满不算欠;不含 exhaustedTodos —— 那是卡住不是欠)。
 * 和会重叠(一条 execute_work 待办往往正是 readyWorks 里的那条),准确读法是
 * 「需要它动手的处数」—— 宁可偏大也不偏小。
 */
export function memberDebt(activity: MemberActivityView | null): number {
  if (activity === null) return 0;
  return activity.readyWorks + activity.todos.length;
}

/**
 * 「试了几次都没推进」那件事的**唯一一种写法**(卡上的一行话、面板的事实行、「接下来排给他的」下面那句都用它)。
 * 此前三处各写一遍,「2 件」「有 2 件活」来回漂。
 */
export function exhaustedFact(count: number): string {
  return `${count} 件活试了几次都没推进,平台不再自动重试`;
}

/**
 * 「他欠着什么」的一行事实。**只有 > 0 的才出现** —— 0 占版面会淹掉有信息的那项。
 * `withExhausted: false` = 「试了几次都没推进」那一条不在这里说(面板在「接下来排给他的」清单为空时
 * 在那一块里说它 —— 同一块里说两遍是噪音;清单不为空时那一块在列清单,就回到这里说)。
 */
export function debtFacts(activity: MemberActivityView, opts: { withExhausted?: boolean } = {}): string[] {
  const facts: string[] = [];
  if (activity.readyWorks > 0) facts.push(`马上能做 ${activity.readyWorks} 件`);
  if (activity.waitingWorks > 0) facts.push(`在等别的工作项 ${activity.waitingWorks} 件`);
  if (activity.exhaustedTodos > 0 && opts.withExhausted !== false) facts.push(exhaustedFact(activity.exhaustedTodos));
  return facts;
}

/**
 * 「停住了,需要你看」:这个人此刻没在跑、手上没有能开工的活,却有试了几次都没推进的
 * (平台不再自动重试)。判据与项目页的同一档一致(`lib/orgState.ts` 的 `stalled`):
 * 记录页那一档的指引就是「到成员里看是谁的活停了」—— 所以成员卡上要认得出是谁。
 * ⚠️ 只在 `runtime === "host"` 时才算数:读不到的时候不说停。
 */
export function memberStalled(runtime: ProjectLiveView["runtime"] | null, activity: MemberActivityView | null): boolean {
  if (runtime !== "host" || activity === null || activity.turn !== null) return false;
  return activity.exhaustedTodos > 0 && activity.todos.length === 0;
}

/**
 * 成员卡上**那一行话**:只挑一件事说,按要紧程度排 ——
 *
 *   已结项的项目 ⇒ 不说「此刻」,说做成了什么(参与几条工作项、产出几件工件);
 *   正在写的那一句(WS 在飞轮,比 2.5 秒一次的快照更「现在」)⇒ 原样用;
 *   手上有活 ⇒ 「在做:<第一条>」;
 *   停住了 ⇒ 「有 N 件试了几次都没推进,平台不再自动重试」;
 *   接着有活 ⇒ 「接下来:<第一条待办>」;
 *   都没有 ⇒ `null`(卡片不说「空闲」—— 在跑与否由状态行那一份回答)。
 */
export function memberLine(input: {
  activity: MemberActivityView | null;
  /** 正在写的那一句(`liveLineOf`);没有就是 `null` */
  streaming: string | null;
  /** 已结项的项目:这个成员参与了几条工作项、产出几件工件;进行中的项目传 `null` */
  finished: { works: number; artifacts: number } | null;
}): string | null {
  if (input.finished !== null) {
    const { works, artifacts } = input.finished;
    // 只说有的那一半(项目经理不执行工作项,「参与 0 条」不是信息)
    const parts = [
      ...(works > 0 ? [`参与 ${works} 条工作项`] : []),
      ...(artifacts > 0 ? [`产出 ${artifacts} 件工件`] : []),
    ];
    return parts.length === 0 ? "没有参与工作项" : parts.join(" · ");
  }
  // 正在写的那一句来自实时连接,不依赖快照 —— 快照还没到也照说。
  if (input.streaming !== null) return input.streaming;
  const activity = input.activity;
  if (activity === null) return null;
  const first = activity.currentWorks[0];
  if (activity.turn === null && activity.exhaustedTodos > 0 && activity.todos.length === 0) {
    return exhaustedFact(activity.exhaustedTodos);
  }
  if (first !== undefined) {
    return `在做:${first.title}${activity.currentWorks.length > 1 ? ` 等 ${activity.currentWorks.length} 件` : ""}`;
  }
  const todo = activity.todos[0];
  if (todo !== undefined) return `接下来:${todo.label}${activity.todos.length > 1 ? ` 等 ${activity.todos.length} 件` : ""}`;
  return null;
}
