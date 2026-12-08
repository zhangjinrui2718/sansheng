/**
 * 全员并发板的灵魂判据(v5 Wave D,2026-11-20)
 *
 * **板渲染全部成员,与选中无关** —— 这一波要修的正是「一次只看一个」:
 * 并发是真的(忙闩键 = (项目, agent),用户回合 ∥ 内部推进可达),而页签形态
 * 要你点两次才能确认「现在有两个人在跑」。板上五张卡同屏,谁在跑一眼全见。
 *
 * 三条判据:
 *   ① 卡数 = 成员数,不随 `selectedId` 变(选谁都渲染全部 —— 板不是过滤器);
 *   ② 三态纪律在卡上成立:runtime 不是 host 时,**读不到不许点亮、不许说空闲**;
 *   ③ 实时行(`liveLineOf`)取最后一个块:工具名 / 在写摘录 / 在推演,空轮 ⇒ null。
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { MemberActivityView, MemberView } from "../../shared/types/platform";
import type { Turn } from "../../web/src/entities/turn";
import { MemberBoard, liveLineOf } from "../../web/src/components/members/MemberCard";
import { formatAge, memberLine, membersInOrgOrder } from "../../web/src/components/members/activity";

const member = (id: string, role: MemberView["role"]): MemberView =>
  ({ id, role, displayName: id, specialization: null });

const BM = member("bm", "business_manager");
const WK = member("wk", "research_worker");
const QA = member("qa", "quality_reviewer");

const activity = (
  agentId: string,
  over: Partial<MemberActivityView> = {},
): MemberActivityView =>
  ({
    agentId,
    turn: null,
    currentWorks: [],
    readyWorks: 0,
    waitingWorks: 0,
    todos: [],
    exhaustedTodos: 0,
    lastMessage: null,
    ...over,
  }) as MemberActivityView;

const board = (members: MemberView[], selectedId: string | null, activityOf: (id: string) => MemberActivityView | null, runtime: "host" | "unavailable" | null = "host") =>
  renderToStaticMarkup(
    createElement(MemberBoard, {
      members,
      selectedId,
      onSelect: vi.fn(),
      activityOf,
      issuesOf: () => 0,
      runtime,
      liveTurnsOf: () => [],
      age: (ms: number) => formatAge(ms),
    }),
  );

describe("① 板渲染全部成员,与选中无关(本波的灵魂判据)", () => {
  it("三个成员 ⇒ 三张卡;选谁都不减半(板不是过滤器)", () => {
    const acts = (id: string) => activity(id);
    expect((board([BM, WK, QA], WK.id, acts).match(/data-member-card=/g) ?? []).length).toBe(3);
    expect((board([BM, WK, QA], null, acts).match(/data-member-card=/g) ?? []).length).toBe(3);
    // 反方向同样成立(变异「只渲染选中的那张」会让这一格当场变红)
    expect((board([BM, WK, QA], BM.id, acts).match(/data-member-card=/g) ?? []).length).toBe(3);
  });

  it("只有展开的那张 aria-expanded=true", () => {
    const html = board([BM, WK, QA], WK.id, (id) => activity(id));
    expect((html.match(/aria-expanded="true"/g) ?? []).length).toBe(1);
    expect((html.match(/aria-expanded="false"/g) ?? []).length).toBe(2);
  });

  it("在跑的成员卡带「在跑 · 已跑」;没跑的说「此刻没在跑」(不是「空闲」)", () => {
    const acts = (id: string) =>
      id === WK.id ? activity(id, { turn: { elapsedMs: 65_000, trigger: { kind: "user" } } }) : activity(id);
    const html = board([BM, WK], null, acts);
    expect(html).toContain("在跑 · 已跑");
    expect(html).toContain("此刻没在跑");
    expect(html).not.toContain("空闲");
  });
});

describe("② 卡上的三态纪律(与面板同一份 TurnStatus)", () => {
  it("runtime 不是 host ⇒ 给灰点、说「此刻的状态读不到」,即便快照带着 turn 也不点亮", () => {
    const acts = () =>
      activity(WK.id, { turn: { elapsedMs: 1_000, trigger: { kind: "user" } } });
    const html = board([WK], null, acts, "unavailable");
    expect(html).toContain('data-state="unknown"');
    expect(html).toContain("此刻的状态读不到");
    expect(html, "读不到却点亮了在跑").not.toContain("在跑 · 已跑");
  });

  it("还没拿到快照 ⇒ 「正在读取此刻的状态…」(连「读不到」都还不能断言)", () => {
    const html = board([WK], null, () => null, "host");
    expect(html).toContain("正在读取此刻的状态…");
    expect(html).not.toContain("此刻没在跑");
  });
});

describe("③ liveLineOf · 实时行(WS 在飞轮的最后一格)", () => {
  const turn = (blocks: Turn["blocks"]): Turn[] =>
    [{ id: "t1", projectId: "p1", sessionId: "s", role: "assistant", blocks, startedAt: 1, agentId: "wk", origin: { source: "unknown" } }] as unknown as Turn[];

  it("最后一个块是工具 ⇒ 「刚调 {工具名}」", () => {
    expect(
      liveLineOf(turn([
        { kind: "text", text: "先读一下" },
        { kind: "tool", tool: { id: "t", name: "code_read" } },
      ])),
    ).toBe("刚调 code_read");
  });

  it("最后是正文 ⇒ 「在写:…」(截 24 字);只有思考 ⇒ 「在推演…」", () => {
    expect(liveLineOf(turn([{ kind: "text", text: "正在合并四份报告的结论部分" }]))).toContain("在写:");
    expect(liveLineOf(turn([{ kind: "thinking", text: "推理" }]))).toBe("在推演…");
  });

  it("没有在飞轮 ⇒ null(整行不出现;在跑与否由 TurnStatus 按快照说)", () => {
    expect(liveLineOf([])).toBeNull();
  });
});

describe("④ 卡 = 角色 + 状态 + 一行话(2026-12-08,企业级打磨 P7)", () => {
  const textOf = (html: string): string => html.replace(/ title="[^"]*"/g, "").replace(/<!-- -->/g, "").replace(/<[^>]*>/g, "");
  const bare = activity(WK.id);

  it("一行话按要紧程度只挑一件:正在写 > 在做 > 停住了 > 接下来 > 没有", () => {
    const current = [{ id: "w1", title: "把导出接口写完", status: "in_progress" as const, ageMs: 0 }];
    const todos = [
      { kind: "review_work" as const, label: "审查产出:接口说明", attempts: 0, maxAttempts: 3, target: null },
    ];
    expect(memberLine({ activity: null, streaming: "刚调 code_read", finished: null }), "正在写的那一句不依赖快照").toBe("刚调 code_read");
    expect(memberLine({ activity: null, streaming: null, finished: null })).toBeNull();
    expect(memberLine({ activity: { ...bare, currentWorks: current }, streaming: null, finished: null })).toBe("在做:把导出接口写完");
    expect(
      memberLine({ activity: { ...bare, currentWorks: [...current, { ...current[0]!, id: "w2" }] }, streaming: null, finished: null }),
    ).toBe("在做:把导出接口写完 等 2 件");
    expect(memberLine({ activity: { ...bare, exhaustedTodos: 2 }, streaming: null, finished: null })).toBe(
      "2 件活试了几次都没推进,平台不再自动重试",
    );
    expect(memberLine({ activity: { ...bare, todos }, streaming: null, finished: null })).toBe("接下来:审查产出:接口说明");
    expect(memberLine({ activity: { ...bare, todos: [...todos, { ...todos[0]!, label: "b" }] }, streaming: null, finished: null })).toBe(
      "接下来:审查产出:接口说明 等 2 件",
    );
    expect(memberLine({ activity: bare, streaming: null, finished: null })).toBeNull();
  });

  it("卡上:在做的显示「在做:…」;接着的显示「接下来:…」;都不说「空闲」", () => {
    const working = textOf(
      board([WK], null, () => activity(WK.id, { currentWorks: [{ id: "w1", title: "把导出接口写完", status: "in_progress", ageMs: 0 }] })),
    );
    expect(working).toContain("在做:把导出接口写完");
    expect(working).not.toContain("空闲");
    const queued = textOf(
      board([WK], null, () =>
        activity(WK.id, { todos: [{ kind: "review_work", label: "审查产出:接口说明", attempts: 0, maxAttempts: 3, target: null }] }),
      ),
    );
    expect(queued).toContain("接下来:审查产出:接口说明");
    expect(queued).toContain("此刻没在跑");
  });

  it("停住了的成员卡说「停住了,需要你看」,不说「此刻没在跑」;读不到的时候不说停", () => {
    const stalled = board([WK], null, () => activity(WK.id, { exhaustedTodos: 2 }));
    expect(textOf(stalled)).toContain("停住了,需要你看");
    expect(textOf(stalled), "停住了还说「此刻没在跑」").not.toContain("此刻没在跑");
    expect(textOf(stalled)).toContain("平台不再自动重试");
    const unreadable = board([WK], null, () => activity(WK.id, { exhaustedTodos: 2 }), "unavailable");
    expect(textOf(unreadable)).not.toContain("停住了");
    expect(textOf(unreadable)).toContain("此刻的状态读不到");
  });

  it("已结项的项目:卡上不说「此刻」,说做成了什么", () => {
    const html = renderToStaticMarkup(
      createElement(MemberBoard, {
        members: [WK, BM],
        selectedId: null,
        onSelect: vi.fn(),
        // 快照带着「在跑」也不画:结了项的项目没有此刻
        activityOf: (id: string) => activity(id, { turn: { elapsedMs: 65_000, trigger: { kind: "user" } } }),
        issuesOf: () => 0,
        liveTurnsOf: () => [],
        finishedOf: (m: MemberView) => (m.id === WK.id ? { works: 3, artifacts: 2 } : { works: 0, artifacts: 0 }),
        age: (ms: number) => formatAge(ms),
        runtime: "host",
      }),
    );
    const text = textOf(html);
    expect(text).toContain("参与 3 条工作项 · 产出 2 件工件");
    expect(text).toContain("没有参与工作项");
    // 只说有的那一半:不执行工作项的角色(项目经理)不写「参与 0 条」
    expect(memberLine({ activity: bare, streaming: null, finished: { works: 0, artifacts: 3 } })).toBe("产出 3 件工件");
    expect(memberLine({ activity: bare, streaming: null, finished: { works: 2, artifacts: 0 } })).toBe("参与 2 条工作项");
    expect(text, "结了项的项目还说在跑 / 没在跑").not.toContain("在跑");
    expect(text).not.toContain("此刻");
    expect(text).not.toContain("空闲");
  });

  it("进来时只看板:地址里没点名谁,就不替用户展开第一个人的面板(与项目列表同一条规矩)", () => {
    const section = readFileSync(join(process.cwd(), "web/src/features/members/MembersSection.tsx"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(section).toContain("const selected = members.data.find((m) => m.id === activeId) ?? null;");
    expect(section, "又在替用户挑第一个成员").not.toContain("members.data[0]");
  });

  it("卡上没有内部编号(角色 / 成员);角标带着自己的意思", () => {
    const html = renderToStaticMarkup(
      createElement(MemberBoard, {
        members: [WK],
        selectedId: null,
        onSelect: vi.fn(),
        activityOf: () => activity(WK.id, { readyWorks: 2 }),
        issuesOf: () => 1,
        liveTurnsOf: () => [],
        age: (ms: number) => formatAge(ms),
        runtime: "host",
      }),
    );
    const text = textOf(html);
    expect(text, "成员编号上了卡").not.toContain(WK.id);
    expect(text, "角色的内部编号上了卡").not.toContain("research_worker");
    expect(text).toContain("研究员");
    expect(text).toContain("2 件待做");
    expect(text).toContain("配置 1 处");
  });
});

/**
 * 静态标记里有没有「控件套控件」:按出现顺序扫控件的开始 / 结束标签 ——
 * 一个控件还没关上又开了另一个控件就报出来。
 * (成员卡整卡是一个按钮,「读不到」那一行曾经经一个组件在里面渲染出一个「?」按钮:
 * 源码上看不出嵌套 —— 中间隔着 `<TurnStatus>`;渲染成标记才看得见。)
 */
function nestedControls(html: string): string[] {
  const stack: string[] = [];
  const out: string[] = [];
  for (const m of html.matchAll(/<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/g)) {
    const tag = (m[2] ?? "").toLowerCase();
    if (!/^(button|a|input|select|textarea|summary)$/.test(tag)) continue;
    if (m[1] === "/") {
      const top = stack.pop();
      if (top !== tag) out.push(`</${tag}> 对不上 <${top ?? "无"}>`);
    } else {
      const outer = stack[stack.length - 1];
      if (outer !== undefined) out.push(`<${tag}> 套在 <${outer}> 里`);
      if (tag !== "input") stack.push(tag);
    }
  }
  return out;
}

describe("⑤ 卡片里只有一个按钮(2026-12-08,企业级打磨 P7)", () => {
  it("仪器自检:套了就报,没套不报(属性里带引号与 > 也不误报)", () => {
    expect(nestedControls('<button><span><button type="button">?</button></span></button>')).toEqual([
      "<button> 套在 <button> 里",
    ]);
    expect(nestedControls('<button><span>x</span></button><button>y</button>')).toEqual([]);
    expect(nestedControls('<input type="checkbox"><button>a</button>')).toEqual([]);
    expect(nestedControls('<a href="#/x" title="a > b">x</a><button>y</button>')).toEqual([]);
  });

  it("整卡是一个按钮,里面不许再有一个按钮 —— 「读不到」那一行曾在卡里带出一个「?」按钮", () => {
    const html = board([BM, WK, QA], null, (id) => activity(id, { exhaustedTodos: 2 }), "unavailable");
    expect(html).toContain("此刻的状态读不到");
    expect(nestedControls(html)).toEqual([]);
    // 三张卡 = 三个按钮:板上除卡片之外没有别的按钮
    expect(html.match(/<button/g) ?? []).toHaveLength(3);
  });
});

describe("⑥ 五个人排成一行(2026-12-08,企业级打磨 P7)", () => {
  const globals = readFileSync(join(process.cwd(), "web/src/styles/globals.css"), "utf8");
  /** 这一档里最窄的一张卡有多宽(取这一档最窄的那一头算)。 */
  const narrowest = (cols: number, width: number, gap: number): number => (width - (cols - 1) * gap) / cols;

  it("排布跟着容器宽度走:容器 ≥ 884px 时五列;窄下去 3 / 2 / 1 列,每一档里卡片都不窄于 170px", () => {
    const base = /\n  \.ss-member-board \{([^}]*)\}/.exec(globals)?.[1] ?? "";
    expect(base).toContain("grid-template-columns: repeat(5, minmax(0, 1fr));");
    const gap = Number(/gap: (\d+)px/.exec(base)?.[1]);
    expect(gap).toBeGreaterThan(0);
    const tiers = [
      ...globals.matchAll(
        /@container \(width < (\d+)px\) \{\s*\.ss-member-board \{ grid-template-columns: (?:repeat\((\d+), )?minmax\(0, 1fr\)\)?; \}/g,
      ),
    ].map((m) => ({ below: Number(m[1]), cols: Number(m[2] ?? 1) }));
    expect(tiers).toEqual([
      { below: 884, cols: 3 },
      { below: 560, cols: 2 },
      { below: 360, cols: 1 },
    ]);
    expect(narrowest(5, 884, gap)).toBeGreaterThanOrEqual(170);
    for (const t of tiers) expect(narrowest(t.cols, t.below, gap), `${t.below}px 以下换成 ${t.cols} 列`).toBeGreaterThanOrEqual(170);
  });

  it("容器那一层紧包着网格(网格不能查它自己 —— 容器查询只对它的后代生效)", () => {
    const src = readFileSync(join(process.cwd(), "web/src/components/members/MemberCard.tsx"), "utf8");
    expect(src).toMatch(/<div className="ss-member-board-wrap">\s*<div className="ss-member-board" data-role="member-board">/);
    // 外层得真的声明成容器,否则下面几条容器查询没有查询对象(窄窗口下不会换档)
    expect(globals).toMatch(/\.ss-member-board-wrap \{\s*container-type: inline-size;\s*\}/);
  });
});

describe("⑦ 板按组织里的上下先后排(不按角色编号的字母序)", () => {
  it("乱序进来,按 业务经理 → 项目经理 → 研究员 / 工程师 → 质检 出去;不改调用方手里的数组", () => {
    const html = board([QA, WK, BM], null, (id) => activity(id));
    expect([...html.matchAll(/data-member-card="([^"]+)"/g)].map((m) => m[1])).toEqual([BM.id, WK.id, QA.id]);
    const input = [QA, BM];
    membersInOrgOrder(input);
    expect(input.map((m) => m.id)).toEqual([QA.id, BM.id]);
  });
});
