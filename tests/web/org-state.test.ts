/**
 * 「组织运行态」的状态派生(2026-10-05)
 *
 * ── 这一组钉的是什么 ────────────────────────────────────────────
 *
 * 用户看到项目页那张卡问的是:「这条停止推进,到底解没解决?」——而**同一个类名下的
 * 两条记录,状态可能完全不同**:一条早被兜底定时器接回去了,一条卡在预算用尽上。
 * 本文件把五档判据逐条钉住,外加两条最容易说反的负样本:
 *
 *   1. **读不到 ≠ 空闲**:`GET /live` 没拿到时必须是 `unreadable`,**不许**落到
 *      「已接回 / 会被接回 / 已收口」任何一档(那是这个项目修过一次的谎)。
 *   2. **接回的判据是「回合」,不是「消息」**:用户/平台通知落在记录之后不算接回。
 *   3. **有可执行待办 ⇒ 会被接回**,排在「在等你」之前:两者同时成立时平台照样会动。
 *
 * ⚠️ **合规告警在这一层没有状态,也不该有**(`orgRuntime().compliance` 是原样的记录):
 * 那一个回合确实没留工作记录,平台不替模型补 —— 任何「已解决」都是编造现场。
 */
import { describe, expect, it } from "vitest";
import type { MemberActivityView, ProjectLiveView, SessionMessageView } from "@shared/types/platform";
import { liveHeadline, needsAttention, orgRuntime, stopState } from "@/lib/orgState";
import type { StopStateInput } from "@/lib/orgState";
import { collectPlatformNotices } from "@/lib/platformNotices";
import { durationLabel } from "@/lib/duration";

const T0 = 1_700_000_000_000;

/** 真机原文(与 `tests/web/platform-notices.test.ts` 同一份,逐字不改写)。 */
const REAL_STOP =
  "⚠️ 组织停止推进(8 次派发 · 其中 2 个真回合):已达单次排空上限 8 次派发(其中 2 个真回合)," +
  "仍有待办没跑完 —— 已停下(不是静默停:这条会广播并落库)\n本轮路径:pm → wk → wk → pm → wk → wk → pm → qa";
const REAL_COMPLIANCE =
  "⚠️ 平台检测:平台叫醒的回合没留工作记录(未调 tell_client,正文也没有行首标记)\n" +
  "项目 pj_x · bm · 回合 msg_1\n待办类别 report_downstream;成功投递的 tell_client 0 次(共调用 0 次);" +
  "收尾时项目级未消费事件 4 条\n正文前 120 字:[工作记录] …";

function agent(over: Partial<MemberActivityView> = {}): MemberActivityView {
  return {
    agentId: "wk",
    turn: null,
    currentWorks: [],
    readyWorks: 0,
    waitingWorks: 0,
    todos: [],
    exhaustedTodos: 0,
    lastMessage: null,
    ...over,
  };
}

function live(over: Partial<ProjectLiveView> = {}): ProjectLiveView {
  return {
    projectId: "pj_x",
    at: T0,
    runtime: "host",
    dispatch: { intervalMs: 10_000, lastRunAgeMs: 4_000, draining: false },
    runningTurns: 0,
    openWorks: 1,
    pendingQuestions: 0,
    agents: [agent()],
    ...over,
  };
}

function msg(
  id: string,
  kind: SessionMessageView["kind"],
  content: string,
  createdAt: number,
): Pick<SessionMessageView, "id" | "kind" | "content" | "createdAt"> {
  return { id, kind, content, createdAt };
}

describe("stopState · 停止推进的五档判据", () => {
  const base = { createdAt: T0, turnsAfter: 0 };

  it("⚠️ **读不到**优先于一切:`live === null` 不许落到任何「已接回 / 空闲」档", () => {
    // 负样本的关键:即便「之后又落了 5 个回合」,读不到运行态也只能说读不到
    const s = stopState({ ...base, live: null, turnsAfter: 5 });
    expect(s.key).toBe("unreadable");
    expect(s.why).toContain("读不到");
    expect(s.action).toContain("读不到不等于空闲");
    expect(needsAttention(s), "读不到不是「要你动手」,别把它染成告警色").toBe(false);
  });

  it("此刻有活在做 / 平台正在派活 ⇒ 正在接着做", () => {
    expect(stopState({ ...base, live: live({ runningTurns: 2 }), turnsAfter: 0 }).key).toBe("resumed");
    const draining = stopState({
      ...base,
      live: live({ dispatch: { intervalMs: 10_000, lastRunAgeMs: 1_000, draining: true } }),
      turnsAfter: 0,
    });
    expect(draining.label).toBe("正在接着做");
    expect(draining.why).toContain("平台正在派活");
  });

  it("这条之后又落了回合 ⇒ 已经接着做了(判据是**回合**,不是任何消息)", () => {
    const s = stopState({ ...base, live: live({ openWorks: 1 }), turnsAfter: 3 });
    expect(s.key).toBe("resumed");
    expect(s.label).toBe("已经接着做了");
    expect(s.why).toContain("又做完了 3 轮");
  });

  it("还有活等着做 ⇒ **会自己接着做**(平台每 10 秒自动检查一次),且带上上次检查的时间", () => {
    const s = stopState({
      ...base,
      live: live({ agents: [agent({ todos: [{ kind: "execute_work", label: "干活", attempts: 1, maxAttempts: 3, target: "w1" }] })] }),
      turnsAfter: 0,
    });
    expect(s.key).toBe("will_resume");
    expect(s.label).toBe("会自己接着做");
    expect(s.why).toContain("1 件活等着做");
    expect(s.why).toContain("每 10 秒自动检查一次");
    expect(s.why).toContain("上次是 4 秒前");
    expect(s.action).toBe("不需要你动作");
    // 启动后还没检查过:如实说,不编一个时间
    const fresh = stopState({
      ...base,
      live: live({ dispatch: { intervalMs: 10_000, lastRunAgeMs: null, draining: false }, agents: [agent({ todos: [{ kind: "execute_work", label: "干活", attempts: 0, maxAttempts: 3, target: "w1" }] })] }),
      turnsAfter: 0,
    });
    expect(fresh.why).toContain("启动后还没检查过");
    expect(fresh.why).not.toContain("上次");
  });

  it("⚠️ 待办与「等你答」同时成立 ⇒ 说**会被接回**,不说「在等你」(说反会让人以为不答就不动)", () => {
    const s = stopState({
      ...base,
      live: live({
        pendingQuestions: 2,
        agents: [agent({ todos: [{ kind: "execute_work", label: "干活", attempts: 0, maxAttempts: 3, target: "w1" }] })],
      }),
      turnsAfter: 0,
    });
    expect(s.key).toBe("will_resume");
    expect(needsAttention(s)).toBe(false);
  });

  it("没有能自己开工的活、但有问题等甲方 ⇒ 在等你(这一档要人动手)", () => {
    const s = stopState({ ...base, live: live({ pendingQuestions: 2, openWorks: 1 }), turnsAfter: 0 });
    expect(s.key).toBe("waiting_client");
    // 指引指对地方:问题在**业务经理页**回答(左栏那一项就叫这个名字;右栏与「待答」页签早已不在)。
    expect(s.action).toContain("业务经理页");
    expect(s.action).not.toMatch(/对话页|右栏|待答页/);
    expect(needsAttention(s)).toBe(true);
  });

  it("**试了几次都没推进 ⇒ 停住了,需要你看** —— 这一档才是真的要人看", () => {
    const s = stopState({
      ...base,
      live: live({ agents: [agent({ exhaustedTodos: 3 })] }),
      turnsAfter: 0,
    });
    expect(s.key).toBe("stalled");
    expect(s.label).toBe("停住了,需要你看");
    expect(s.why).toContain("3 件活试了几次都没推进");
    expect(s.action).toContain("「成员」");
    expect(needsAttention(s)).toBe(true);
  });

  it("手上的活都做完了 ⇒ 已结项(那一刻之后没有新的活)", () => {
    const s = stopState({ ...base, live: live({ openWorks: 0 }), turnsAfter: 0 });
    expect(s.key).toBe("done");
    expect(s.action).toBe("不需要你动作");
  });

  it("兜底档:还有活没做完、但没有一件能开工 ⇒ 如实说「停着,没有下一步」", () => {
    const s = stopState({ ...base, live: live({ openWorks: 4 }), turnsAfter: 0 });
    expect(s.key).toBe("stalled");
    expect(s.label).toBe("停着,没有下一步");
    expect(s.why).toContain("4 件活没做完");
    expect(s.action).toContain("「工作项」");
  });
});

describe("orgRuntime · 两类记录分组 + 接回判据只认回合", () => {
  const rows = [
    msg("m-sys-old", "system", REAL_STOP, T0),
    msg("m-user", "user", "甲方说的话", T0 + 10), // 甲方说话**不算**接回
    msg("m-sys-note", "system", "⚠️ 平台检测:…", T0 + 20), // 平台通知也不算
    msg("m-turn", "assistant", "pm 干的活", T0 + 30), // 这才算
  ];

  it("`turnsAfter` 只数 assistant 消息:用户/平台消息落在后面不算「接回」", () => {
    const r = orgRuntime({
      messages: [msg("m-sys", "system", REAL_STOP, T0), msg("m-user", "user", "你好", T0 + 10)],
      live: live({ runningTurns: 0, openWorks: 3 }),
    });
    const s = r.stops[0]!.state;
    expect(s.key).not.toBe("resumed");
    expect(s.why).not.toContain("又有");
  });

  it("真回合落在后面 ⇒ 已经接着做了", () => {
    const r = orgRuntime({ messages: rows, live: live({ runningTurns: 0, openWorks: 1 }) });
    expect(r.stops).toHaveLength(1);
    expect(r.stops[0]!.state.key).toBe("resumed");
    expect(r.stops[0]!.state.why).toContain("又做完了 1 轮");
  });

  it("⚠️ 合规告警**不带状态**:它原样分组,不做任何派生", () => {
    const r = orgRuntime({ messages: rows, live: live() });
    expect(r.compliance.map((n) => n.id)).toEqual(["m-sys-note"]);
    expect(Object.keys(r.compliance[0]!)).not.toContain("state");
    // 而且它不该把项目页提示色点亮 —— 它是记录,不是要用户处理的事
    expect(r.attention).toBe(0);
  });

  it("需要用户动作的只数停止推进里 stalled / waiting_client 那两档", () => {
    const stalls = [
      msg("m-1", "system", REAL_STOP, T0),
      msg("m-2", "system", REAL_STOP.replace("(8 次派发", "(9 次派发"), T0 + 100),
    ];
    // 预算用尽 ⇒ 两条都 stalled ⇒ attention = 2
    const r = orgRuntime({ messages: stalls, live: live({ agents: [agent({ exhaustedTodos: 1 })] }) });
    expect(r.attention).toBe(2);
    // 换成「会被接回」⇒ attention = 0
    const r2 = orgRuntime({
      messages: stalls,
      live: live({ agents: [agent({ todos: [{ kind: "execute_work", label: "干活", attempts: 0, maxAttempts: 3, target: "w1" }] })] }),
    });
    expect(r2.attention).toBe(0);
  });

  it("分类器与 orgRuntime 同源:停止推进条数 == collectPlatformNotices().stops.length", () => {
    const n = collectPlatformNotices(rows);
    const r = orgRuntime({ messages: rows, live: live() });
    expect(r.stops.map((s) => s.notice.id)).toEqual(n.stops.map((s) => s.id));
  });
});

describe("liveHeadline · 「此刻」那一行", () => {
  it("⚠️ 读不到时明写读不到(不许渲染成空闲)", () => {
    const t = liveHeadline(null);
    expect(t).toContain("读不到");
    expect(t).not.toContain("0 轮在跑");
  });

  it("读得到时给齐四件事实,停住了 / 等你答只在真有时才出现", () => {
    const t = liveHeadline(live({ runningTurns: 1, openWorks: 2, pendingQuestions: 0 }));
    expect(t).toContain("此刻 1 轮工作在做");
    expect(t).toContain("没做完的活 2 件");
    expect(t).toContain("平台每 10 秒自动检查一次");
    expect(t).toContain("上次是 4 秒前");
    expect(t).not.toContain("不会自己恢复");
    expect(t).not.toContain("待你回答");

    const t2 = liveHeadline(live({ agents: [agent({ exhaustedTodos: 2 })], pendingQuestions: 1 }));
    expect(t2).toContain("停住了、不会自己恢复 2 件");
    expect(t2).toContain("待你回答 1 个");
  });
});

// ── 2026-12-08(企业级打磨 P6):已结项的项目,「停下过」是历史 ──────────
//
// 结项之后没有「此刻」,运行态那一份也不取 ⇒ `live === null`。若照旧按「读不到」判,一个结了项的项目
// 会在每条历史记录上写「此刻的状态读不到 —— 刷新页面再看一次」:读不到说的是「现在的情况不知道」,
// 而一个结了项的项目现在的情况是明摆着的。
describe("已结项的项目:「停下过」是历史(2026-12-08)", () => {
  it("不读运行态也不说「读不到」:之后又做过的 ⇒ 已经接着做了;没有 ⇒ 已结项", () => {
    const after = orgRuntime({ messages: [msg("m-sys", "system", REAL_STOP, T0), msg("m-turn", "assistant", "pm 干的活", T0 + 30)], live: null, finished: true });
    expect(after.stops[0]!.state.key).toBe("resumed");
    expect(after.stops[0]!.state.label).toBe("已经接着做了");
    const lone = orgRuntime({ messages: [msg("m-sys", "system", REAL_STOP, T0)], live: null, finished: true });
    expect(lone.stops[0]!.state.key).toBe("done");
    expect(lone.stops[0]!.state.label).toBe("已结项");
    expect(lone.attention, "历史记录不是要你现在动手的事").toBe(0);
  });

  it("⚠️ 仪器自检:同一个项目**没结项**、运行态读不到 ⇒ 才说读不到(上一条不是因为夹具落空才绿的)", () => {
    const s = stopState({ createdAt: T0, live: null, turnsAfter: 0 });
    expect(s.key).toBe("unreadable");
    expect(s.action).toContain("刷新页面");
  });

  it("结项了就不看「此刻」:哪怕运行态里还有没做完的活、试够了没推进的,也按历史说", () => {
    const s = stopState({ createdAt: T0, live: live({ openWorks: 3, agents: [agent({ exhaustedTodos: 2 })] }), turnsAfter: 0, finished: true });
    expect(s.key).toBe("done");
    expect(needsAttention(s)).toBe(false);
  });
});

// ── 2026-12-08(企业级打磨 P6):说的是普通话 ──────────────────────
//
// 这几句话印在项目页「记录」分段的卡片上,读者是甲方。此前写着「可执行待办」「未终态工作项」
// 「尝试预算用尽」「每 3600s」—— 那是开发者对自己的说法。判据只有一条:**任何一档的话里
// 都不许再出现内部叫法与裸秒数**;钉的是全部八档(含读不到),不是挑一档。
describe("说的是普通话(2026-12-08)", () => {
  const todo = { kind: "execute_work" as const, label: "干活", attempts: 0, maxAttempts: 3, target: "w1" };
  const every: Record<string, StopStateInput> = {
    unreadable: { createdAt: T0, live: null, turnsAfter: 0 },
    "resumed · 在做": { createdAt: T0, live: live({ runningTurns: 2 }), turnsAfter: 0 },
    "resumed · 派活中": { createdAt: T0, live: live({ dispatch: { intervalMs: 3_600_000, lastRunAgeMs: 7_200_000, draining: true } }), turnsAfter: 0 },
    "resumed · 之后做过": { createdAt: T0, live: live({ openWorks: 1 }), turnsAfter: 5 },
    will_resume: { createdAt: T0, live: live({ agents: [agent({ todos: [todo] })] }), turnsAfter: 0 },
    waiting_client: { createdAt: T0, live: live({ pendingQuestions: 2, openWorks: 1 }), turnsAfter: 0 },
    "stalled · 试够了": { createdAt: T0, live: live({ agents: [agent({ exhaustedTodos: 3 })] }), turnsAfter: 0 },
    done: { createdAt: T0, live: live({ openWorks: 0 }), turnsAfter: 0 },
    "stalled · 没有下一步": { createdAt: T0, live: live({ openWorks: 4 }), turnsAfter: 0 },
  };
  /** 内部叫法与裸记法:出现在任何一档的 label / why / action 里都算违规。 */
  const JARGON = /可执行待办|未终态|预算|排空|兜底|忙闩|叫醒|自愈|回合|[0-9]\s?s(?=[\s);·,]|$)/;

  it("⚠️ 夹具覆盖全部八档(少一档,下面那条就是空转)", () => {
    const keys = new Set(Object.values(every).map((input) => stopState(input).key));
    expect([...keys].sort()).toEqual(["done", "resumed", "stalled", "unreadable", "waiting_client", "will_resume"]);
    // 两个「停住了」各有一句自己的话;「正在接着做」的两种情形(有活在做 / 平台正在派活)话不同。
    const said = Object.values(every).map((input) => {
      const s = stopState(input);
      return `${s.label}|${s.why}`;
    });
    expect(new Set(said).size, "九种情形各说各的话").toBe(said.length);
  });

  it("每一档的话里都没有内部叫法,也没有裸秒数", () => {
    for (const [name, input] of Object.entries(every)) {
      const s = stopState(input);
      expect(`${s.label}|${s.why}|${s.action}`, name).not.toMatch(JARGON);
    }
    expect(`${liveHeadline(null)}|${liveHeadline(live({ agents: [agent({ todos: [todo], exhaustedTodos: 1 })], pendingQuestions: 1 }))}`).not.toMatch(JARGON);
  });

  it("⚠️ 仪器自检:旧写法喂回去,它会被判出来(否则上面那条是恒真)", () => {
    for (const old of ["还有 2 条可执行待办", "未终态工作项 2", "每 3600s 自动检查一次", "预算用尽 3 条", "上次 4s 前", "8 个真回合"]) {
      expect(old, old).toMatch(JARGON);
    }
    for (const plain of ["还有 2 件活等着做", "每 1 小时自动检查一次", "试了几次都没推进", "又做完了 3 轮"]) {
      expect(plain, plain).not.toMatch(JARGON);
    }
  });

  it("时长带单位:秒 → 分钟 → 小时 → 天;四舍五入之后落在上一档,不说「60 分钟」", () => {
    expect(durationLabel(0)).toBe("0 秒");
    expect(durationLabel(4_000)).toBe("4 秒");
    expect(durationLabel(59_400)).toBe("59 秒");
    expect(durationLabel(59_600)).toBe("1 分钟");
    expect(durationLabel(10_000)).toBe("10 秒");
    expect(durationLabel(3_600_000)).toBe("1 小时");
    expect(durationLabel(80_000)).toBe("1 分钟");
    expect(durationLabel(90_000)).toBe("2 分钟"); // 四舍五入:一分半说「2 分钟」
    expect(durationLabel(5_400_000)).toBe("2 小时");
    expect(durationLabel(86_400_000)).toBe("1 天");
    expect(durationLabel(3 * 86_400_000)).toBe("3 天");
  });

  it("时长不猜:负数与非数值说「—」,不编一个数", () => {
    expect(durationLabel(-5)).toBe("—");
    expect(durationLabel(Number.NaN)).toBe("—");
    expect(durationLabel(Number.POSITIVE_INFINITY)).toBe("—");
  });
});
