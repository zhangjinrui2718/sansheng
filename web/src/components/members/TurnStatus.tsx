/**
 * 「此刻状态」那一格(v5 Wave D,2026-11-20 从 `features/members/MembersSection.tsx` 抽出)。
 *
 * 抽出的理由:全员并发板的每张卡与成员面板要读**同一份**三态判据 ——
 * 两处各写一份,「读不到」迟早在一处被说成「空闲」。三种「不知道」不许长得像
 * 「一切正常」(原判据逐字继承,顺序也是判据的一部分):
 *
 *   1. 没拿到快照(`activity === null` 或 `runtime === null`)—— 连「读不到」都
 *      还不能断言 ⇒ 「正在读取运行态…」;
 *   2. `runtime === "unavailable"` —— **这个进程没接上运行期快照**,不是「它停着」
 *      ⇒ 灰点 + 「运行态读不到」(库里的部分照常显示);
 *   3. `turn !== null` —— 在跑,给会走的秒数;
 *   4. 停住了(2026-12-08,企业级打磨 P7)—— 没在跑、没有能开工的活,却有试了几次都没推进的:
 *      「停住了,需要你看」(与项目页的同一档同一句话);
 *   5. 其余 —— 才允许说「此刻没有回合在跑」(刻意不说「空闲」:空闲还要看活与待办)。
 *
 * ⚠️ 卡片那一处传 `help={false}`(2026-12-08,企业级打磨 P7):成员卡**整卡是一个按钮**,而这行里的 `?`
 * 也是一个按钮 —— 按钮里套按钮不合 HTML(点 `?` 会连带展开卡片,键盘焦点也不可靠)。说明留在面板里:
 * 卡片只说结论,点开才解释。
 */
import type { MemberActivityView, ProjectLiveView } from "@shared/types/platform";
import { memberStalled, triggerText } from "./activity";
import { Help } from "@/components/ui/Help";

export function TurnStatus({
  runtime,
  activity,
  age,
  help = true,
}: {
  /** 这份快照的运行期来源;`null` = 还没拿到过快照 */
  runtime: ProjectLiveView["runtime"] | null;
  /** 这个人在快照里的那一条;`null` = 还没拿到(或快照里没有他) */
  activity: MemberActivityView | null;
  /** 快照值 → 屏上此刻的年龄(见 `activity.ts` 的 elapsedSinceFetch) */
  age: (ms: number) => string;
  /** 「读不到」那一行带不带 `?` 说明;整卡可点的卡片传 `false`(按钮里不许再有一个按钮) */
  help?: boolean;
}) {
  if (activity === null || runtime === null) {
    return (
      <>
        <span className="ss-live-dot" data-state="unknown" />
        <span className="ss-meta" style={{ color: "var(--bone-dim)" }}>
          正在读取此刻的状态…
        </span>
      </>
    );
  }
  if (runtime === "unavailable") {
    return (
      <>
        <span className="ss-live-dot" data-state="unknown" />
        <span
          className="ss-meta"
          style={{ color: "var(--amber)" }}
          title="读不到此刻的状态,不是「它停着」"
        >
          此刻的状态读不到
        </span>
        {help && <Help id="member.runtime" />}
      </>
    );
  }
  if (activity.turn !== null) {
    return (
      <>
        <span className="ss-live-dot" />
        <span className="ss-body" style={{ color: "var(--jade)" }}>
          在跑 · 已跑 {age(activity.turn.elapsedMs)}
        </span>
        <span className="ss-meta">{triggerText(activity.turn.trigger)}</span>
      </>
    );
  }
  // 停住了:没在跑、手上没有能开工的活,却有试了几次都没推进的 —— 与项目页那一档同一句话
  //(`lib/orgState.ts` 的 `stalled`;记录页那一档的指引是「到成员里看是谁的活停了」)。
  if (memberStalled(runtime, activity)) {
    return (
      <>
        <span className="ss-live-dot" data-state="unknown" />
        <span className="ss-meta" style={{ color: "var(--amber)" }}>
          停住了,需要你看
        </span>
      </>
    );
  }
  return (
    <span className="ss-meta" title="没在跑 ≠ 手上没活 · 看它欠着什么">
      此刻没在跑
    </span>
  );
}
