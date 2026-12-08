/**
 * 全员并发板(v5 Wave D,2026-11-20)—— 成员页的新形态。
 *
 * ── 裁决变更记录 ────────────────────────────────────────────────
 *
 * **2026-11-20 用户裁决**:「成员是可以并发的吧,重新设计一下现在项目成员的
 * 展示方式。」它**取代**了 2026-10-06 的「一行成员页签 + 一次只渲染一个成员的
 * 面板」—— 那是防杂乱的设计,与「并发可见」正好相反:两个角色同时在跑时,
 * 页签形态要你点两次才能确认,而忙闩的键本来就是 `(项目, agent)`(hub.ts),
 * 用户回合与内部推进**真的会同时跑**(serve.ts)。
 *
 * 新形态:**每个成员一张卡,五张(四角色 + 编制)同屏常渲染** —— 谁在跑、
 * 跑了多久、手上有什么、欠着什么,一眼全见;并发直接可见。点一张卡
 * (`?member=` 深链接不变)⇒ 那个成员的完整面板(`MemberPane`,原样保留)
 * 在板**之下**展开 —— 板回答「现在谁在干什么」,面板回答「这个人的一切」。
 *
 * ── 卡面的数据(全部现成,零新增请求)────────────────────────────
 *
 *   · 状态行:`TurnStatus`(三态判据的唯一落点,与面板共用);
 *   · **一行话**:`memberLine`(`activity.ts`)—— 正在写 / 在做 / 停住了 / 接下来,只挑一件说;
 *     已结项的项目换成「参与几条工作项 · 产出几件工件」(2026-12-08,企业级打磨 P7:
 *     此前一张卡最多七行,把面板里的话又说了一遍;五个人齐刷刷「此刻没在跑」不是信息);
 *   · 最近一条记录:`lastMessage`(落库痕迹)。
 *
 * ⚠️ 三种「不知道」的纪律与面板逐字相同(见 `TurnStatus` 文件头):
 * 读不到不许说成空闲,没拿到快照不许说成读不到。
 */
import type { MemberActivityView, MemberView, ProjectLiveView } from "@shared/types/platform";
import type { Turn } from "@/stores/conversations";
import { Pill } from "@/components/ui/primitives";
import { ROLE_LABEL, MESSAGE_KIND_LABEL, excerpt } from "@/lib/vocab";
import { memberLine, memberDebt, membersInOrgOrder } from "./activity";
import { TurnStatus } from "./TurnStatus";

/**
 * 该成员**正在流**的那一轮的一行摘要(判据,导出给测试)。
 *
 *   · 最新块是工具 ⇒ 「刚调 {工具名}」(工具名只存在于 WS 在飞轮里,落库永远没有);
 *   · 最新块是正文 ⇒ 「在写:…」(截 24 字);
 *   · 只有思考 ⇒ 「在推演…」;
 *   · 没有在飞轮 ⇒ `null`(整行不出现 —— 不是「没在跑」,是「没有正在流的东西」,
 *     在跑与否由 `TurnStatus` 按快照说)。
 *
 * ⚠️ 看的是**最后一个块**:流式追加时它就是「此刻」;倒序找,不排序。
 */
export function liveLineOf(turns: readonly Turn[]): string | null {
  if (turns.length === 0) return null;
  const t = turns[turns.length - 1]!;
  for (let i = t.blocks.length - 1; i >= 0; i -= 1) {
    const b = t.blocks[i]!;
    if (b.kind === "tool") return `刚调 ${b.tool.name}`;
    if (b.kind === "text" && b.text.trim() !== "") return `在写:${excerpt(b.text, 24)}`;
  }
  return "在推演…";
}

/**
 * 一张成员卡。**整卡可点**(`aria-expanded` 表达展开态;展开的完整面板在板之下,
 * 不在卡里 —— 卡保持「一眼可扫」的密度)。
 */
export function MemberCard({
  member,
  activity,
  runtime,
  age,
  issues,
  streamingLine,
  finished,
  expanded,
  onSelect,
}: {
  member: MemberView;
  /** 这个人在快照里的那一条;`null` = 还没拿到快照 */
  activity: MemberActivityView | null;
  /** 快照运行期来源;`null` = 还没拿到过快照 */
  runtime: ProjectLiveView["runtime"] | null;
  /** 快照值 → 屏上此刻年龄 */
  age: (ms: number) => string;
  /** 这个**角色**的配置需要注意处数(角标;0 = 不显示) */
  issues: number;
  /** 正在流的实时行(`liveLineOf`);`null` = 整行不出现 */
  streamingLine: string | null;
  /** 已结项的项目:这个人参与了几条工作项、产出几件工件;进行中的项目传 `null`(卡上说「此刻」) */
  finished: { works: number; artifacts: number } | null;
  expanded: boolean;
  onSelect: () => void;
}) {
  const debt = memberDebt(activity);
  const line = memberLine({ activity, streaming: streamingLine, finished });
  const last = activity?.lastMessage ?? null;
  return (
    <button
      type="button"
      aria-expanded={expanded}
      onClick={onSelect}
      data-member-card={member.id}
      title={`点开看${ROLE_LABEL[member.role]}的详情`}
      className="sansheng-card p-3 text-left flex flex-col gap-2 min-h-24"
      style={{ borderColor: expanded ? "var(--jade)" : undefined }}
    >
      {/* ── 头:角色名 + 两个角标(待做 / 配置)。角标带着自己的意思(此前是两个光秃秃的数字,
          一个是手上的活、一个是配置告警,长得一模一样)。内部编号(agentId / role)不在这里 ——
          它在面板底部的「技术细节」里。 */}
      <div className="flex items-center gap-1.5 flex-wrap">
        <span style={{ fontSize: "var(--text-label)", color: "var(--bone)", fontWeight: 500 }}>
          {ROLE_LABEL[member.role]}
        </span>
        {debt > 0 && (
          <Pill tone="cinnabar" title={`手上在做 + 排给他的活,共 ${debt} 处(两处有重叠)`}>
            {debt} 件待做
          </Pill>
        )}
        {issues > 0 && (
          <Pill tone="cinnabar" title={`角色配置有 ${issues} 处要注意(不是他手上的活)`}>
            配置 {issues} 处
          </Pill>
        )}
      </div>

      {/* ── 状态行:三态判据的唯一落点(TurnStatus,与面板共用)。已结项的项目没有「此刻」。 ── */}
      {finished === null && (
        <div className="flex items-center gap-1.5 flex-wrap" style={{ fontSize: "var(--text-caption)" }}>
          <TurnStatus runtime={runtime} activity={activity} age={age} help={false} />
        </div>
      )}

      {/* ── 那一行话:正在写 / 在做 / 停住了 / 接下来 / (已结项)做成了什么 ── */}
      {line !== null && (
        <div
          className="truncate"
          style={{ fontSize: "var(--text-caption)", color: finished === null ? "var(--bone)" : "var(--bone-dim)" }}
          title={line}
        >
          {line}
        </div>
      )}

      {/* ── 最近一条记录(只有真的有才占版面)───────────────────── */}
      {last !== null && (
        <div className="ss-meta truncate" title="最近一次留下记录的时刻 · 不回答「现在在不在跑」">
          最近:{MESSAGE_KIND_LABEL[last.kind]} {excerpt(last.excerpt, 30)} · {age(last.ageMs)}
        </div>
      )}
    </button>
  );
}

/**
 * 全员板:**每个成员一张卡,与选中无关** —— 这是本波的灵魂判据
 * (哨兵:`tests/web/members-board.test.ts` 钉「渲染数量 = 成员数,不随选中变」)。
 */
export function MemberBoard({
  members,
  selectedId,
  onSelect,
  activityOf,
  issuesOf,
  runtime,
  liveTurnsOf,
  finishedOf,
  age,
}: {

  members: readonly MemberView[];
  /** 已结项的项目:每个成员做成了什么;进行中的项目不传(卡上说「此刻」) */
  finishedOf?: (member: MemberView) => { works: number; artifacts: number } | null;
  /** 当前展开的成员;`null` = 没有展开(板照常渲染全部卡) */
  selectedId: string | null;
  onSelect: (agentId: string) => void;
  activityOf: (agentId: string) => MemberActivityView | null;
  issuesOf: (role: MemberView["role"]) => number;
  runtime: ProjectLiveView["runtime"] | null;
  /** 该成员正在流的轮(WS 在飞表按 agentId 过滤)—— 卡上实时行用 */
  liveTurnsOf: (agentId: string) => readonly Turn[];
  age: (ms: number) => string;
}) {
  return (
    <div className="ss-member-board-wrap">
      <div className="ss-member-board" data-role="member-board">
        {membersInOrgOrder(members).map((m) => (
          <MemberCard
            key={m.id}
            member={m}
            activity={activityOf(m.id)}
            runtime={runtime}
            age={age}
            issues={issuesOf(m.role)}
            streamingLine={liveLineOf(liveTurnsOf(m.id))}
            finished={finishedOf?.(m) ?? null}
            expanded={m.id === selectedId}
            onSelect={() => onSelect(m.id)}
          />
        ))}
      </div>
    </div>
  );
}
