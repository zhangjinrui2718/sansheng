/**
 * 对话历史(业务经理页左栏的那份列表)—— 渲染面的判据(领域模型重构批 4 · 2026-12-06)
 *
 * 用户原话:「业务经理需要有对话历史」。历史是一份**列表**:按最后一条消息的时刻分组,每行有标题、
 * 多久以前、未读点、「等你 N」;归档的收起来、能取回。
 *
 * ── 测什么(渲染的是 `ConversationListView` —— 纯 props 的那一半)──────────
 *
 * ⚠️ 渲染的不是 `ConversationRail`:那一半从 zustand 取数,而 zustand 在 SSR 下读的是
 * **server snapshot**(store 创建时的初值),`setState` 再多次也读不到(实测渲染出来永远是空态)。
 * 所以组件按约定拆成「取数 + 渲染」两半(与项目页 `ProjectListPage` / `ProjectList` 同一条),
 * 这份文件摆的是渲染那一半的现场;取数那一半的接线(高亮从地址来 / 重拉合并窗口 /
 * 归档两个方向)是源码哨兵,在 `tests/web/bm-page.test.ts`。
 *
 *   1. 分组按最后一条消息的时刻(今天 / 7 天内 / 更早),空组不出现,组内不另排;
 *   2. 高亮哪一行**只由 `activeId` 决定**(地址里的那一条),草稿态只标在「+ 新对话」上;
 *   3. 未读点、「等你 N」读各自已有的数(「等你」读项目列表的计数,不在历史里再算一遍);
 *      挂的项目在项目列表里找不到 ⇒ 不出徽标(**读不到 ≠ 0**);
 *   4. 归档的收进「已归档」、**默认收起**(收起来的对话不该被当成历史的一部分铺在屏幕上);
 *   5. **读不到 ≠ 没有**:没查过 / 加载中 / 真的没有 / 读失败(带重试),四种各说各的;
 *      读失败与重新拉取时,手上那一份(上一次取回的)照常显示。
 *
 * 分组与相对时间的纯函数判据在 `tests/web/conversations-entity.test.ts`,这里不重测。
 */
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ConversationListView } from "../../web/src/features/chat/ConversationRail";
import type { ConversationSummaryView, ProjectSummary } from "../../shared/types/platform";

// ── 夹具 ────────────────────────────────────────────────────────

/** 一个固定的「现在」(本地 15:00 —— 离两头午夜都远,分组判据不踩日历边界)。 */
const NOW = new Date("2026-12-06T15:00:00").getTime();
const START_OF_TODAY = new Date(NOW).setHours(0, 0, 0, 0);
const FIVE_MIN_AGO = NOW - 5 * 60_000;
/** 昨天 23:59(过了 15 小时 —— 不在「今天」,在「7 天内」)。 */
const YESTERDAY_LATE = START_OF_TODAY - 60_000;
const EIGHT_DAYS_AGO = NOW - 8 * 24 * 60 * 60_000;

const row = (o: Partial<ConversationSummaryView> & { readonly id: string }): ConversationSummaryView => ({
  kind: "open",
  projectId: null,
  projectName: null,
  title: `对话 ${o.id}`,
  deliverableArtifactId: null,
  createdAt: 1,
  archivedAt: null,
  lastMessageAt: FIVE_MIN_AGO,
  preview: null,
  unread: 0,
  ...o,
});

const project = (over: Partial<ProjectSummary> = {}): ProjectSummary => ({
  id: "p_1",
  name: "项目甲",
  client: "Fuyao",
  goal: "",
  acceptanceCriteria: [],
  status: "active",
  createdAt: 1,
  counts: {
    works: 0,
    openWorks: 0,
    unconfirmedWorks: 0,
    artifacts: 0,
    pendingQuestions: 0,
    openBlockers: 0,
    pendingAcceptance: 0,
    failedWorks: 0,
  },
  ...over,
});

type Props = Parameters<typeof ConversationListView>[0];

function render(over: Partial<Props> = {}): string {
  const noop = (): void => undefined;
  return renderToStaticMarkup(
    createElement(ConversationListView, {
      conversations: [],
      loading: false,
      loaded: true,
      error: null,
      archiveFailed: null,
      projects: [],
      now: NOW,
      activeId: null,
      draftActive: false,
      onPick: noop,
      onNew: noop,
      onArchive: noop,
      onRetry: noop,
      ...over,
    } as Props),
  );
}

const groupsOf = (html: string): string[] =>
  [...html.matchAll(/data-rail-group="([a-z]+)"/g)].map((m) => m[1]!);
const rowsOf = (html: string): string[] =>
  [...html.matchAll(/data-role="rail-conversation" data-conversation-id="([^"]+)"/g)].map((m) => m[1]!);
const count = (html: string, needle: string): number => html.split(needle).length - 1;

// ── 分组与每一行 ────────────────────────────────────────────────

describe("对话历史 · 分组与每一行", () => {
  it("按最后一条消息的时刻分组:今天 / 7 天内 / 更早;空组不出现;组内保持服务端给的顺序", () => {
    const html = render({
      conversations: [
        row({ id: "c_today", lastMessageAt: FIVE_MIN_AGO }),
        row({ id: "c_yesterday", lastMessageAt: YESTERDAY_LATE }),
        row({ id: "c_earlier", lastMessageAt: EIGHT_DAYS_AGO }),
        row({ id: "c_today_2", lastMessageAt: NOW - 60_000 }),
      ],
    });
    expect(groupsOf(html)).toEqual(["today", "week", "earlier"]);
    expect(count(html, "今天")).toBe(1);
    expect(count(html, "7 天内")).toBe(1);
    expect(count(html, "更早")).toBe(1);
    // 组内不另排:同组两条保持给进去的顺序(服务端已按最新在前)
    const today = html.slice(html.indexOf('data-rail-group="today"'), html.indexOf('data-rail-group="week"'));
    expect([...today.matchAll(/data-conversation-id="([^"]+)"/g)].map((m) => m[1])).toEqual(["c_today", "c_today_2"]);
  });

  it("⚠️ 空组不出现:只有今天的 ⇒ 没有「7 天内 0 条」「更早 0 条」", () => {
    const html = render({ conversations: [row({ id: "c_today" })] });
    expect(groupsOf(html)).toEqual(["today"]);
    expect(html).not.toContain("7 天内");
    expect(html).not.toContain("更早");
  });

  it("每一行:标题是服务端算好的那个(前端不拼)、相对时间、这条对话的 id 与类别", () => {
    const html = render({
      conversations: [
        row({ id: "c_today", kind: "project", projectId: "p_1", title: "项目甲", unread: 0 }),
        row({ id: "c_yesterday", lastMessageAt: YESTERDAY_LATE, title: "帮我看看美股的数据源" }),
        // 读面没算出标题(`null`)⇒ 这一行如实叫「对话」,不拿 id 顶上
        row({ id: "c_earlier", lastMessageAt: EIGHT_DAYS_AGO, title: null }),
      ],
    });
    expect(rowsOf(html)).toEqual(["c_today", "c_yesterday", "c_earlier"]);
    expect(html).toContain('data-conversation-id="c_today" data-kind="project"');
    expect(html).toContain("项目甲");
    expect(html).toContain("帮我看看美股的数据源");
    expect(html).toContain("5 分钟前");
    expect(html).toContain("昨天");
    expect(html).toMatch(/\d+月\d+日/);
    // 读面没算出标题(`null`)⇒ 如实叫「对话」,不编名字 —— 也不拿 id 顶上(变异自检照出来的:
    // 原先这一行的夹具标题是「对话 c_earlier」,拿 id 顶上时长得一模一样)
    const earlierRow = html.slice(html.indexOf('data-conversation-id="c_earlier"'));
    const earlierBody = earlierRow.slice(0, earlierRow.indexOf('data-role="rail-archive"'));
    expect(earlierBody).toContain(">对话</span>");
    expect(earlierBody).not.toContain(">c_earlier<");
  });
});

// ── 高亮与草稿 ──────────────────────────────────────────────────

describe("对话历史 · 高亮只由地址决定", () => {
  it("★ 只有 `activeId` 那一行标着「当前」;别的行不标", () => {
    const conversations = [row({ id: "c_a" }), row({ id: "c_b" })];
    const html = render({ conversations, activeId: "c_b" });
    expect(count(html, 'aria-current="true"')).toBe(1);
    const b = html.slice(html.indexOf('data-conversation-id="c_b"'));
    expect(b.slice(0, b.indexOf("data-role=\"rail-archive\""))).toContain('aria-current="true"');
    // 没打开哪一条 ⇒ 一行都不标
    expect(count(render({ conversations, activeId: null }), "aria-current")).toBe(0);
  });

  it("「+ 新对话」:草稿态才标成当前;入口一直在", () => {
    expect(count(render({ draftActive: true }), 'data-role="rail-new" data-active="true"')).toBe(1);
    const idle = render({ draftActive: false });
    expect(idle).toContain('data-role="rail-new"');
    expect(idle).not.toContain("data-active");
    expect(idle).toContain("+ 新对话");
  });

  it("⚠️ 草稿态下已打开的行不再标「当前」是调用方的事 —— 这里只认两个 prop(不自作主张二选一)", () => {
    const conversations = [row({ id: "c_a" })];
    const html = render({ conversations, activeId: "c_a", draftActive: true });
    expect(count(html, 'aria-current="true"')).toBe(1);
    expect(html).toContain('data-active="true"');
  });
});

// ── 未读与「等你」 ──────────────────────────────────────────────

describe("对话历史 · 未读点与「等你 N」", () => {
  it("未读点只在 `unread > 0` 时出现,数写在标签里;没有就不出现(不写一个 0)", () => {
    const html = render({
      conversations: [row({ id: "c_a", unread: 3 }), row({ id: "c_b", unread: 0 })],
    });
    expect(count(html, 'data-role="unread-dot"')).toBe(1);
    expect(html).toContain('aria-label="3 条未读"');
    expect(html).not.toContain("0 条未读");
  });

  it("★ 「等你 N」= 这条对话挂的项目的 待答 + 待验收 —— 读项目列表的计数", () => {
    const html = render({
      conversations: [
        row({ id: "c_p1", kind: "project", projectId: "p_1", title: "项目甲" }),
        row({ id: "c_p2", kind: "project", projectId: "p_2", title: "项目乙" }),
        row({ id: "c_free" }),
      ],
      projects: [
        project({ counts: { ...project().counts, pendingQuestions: 1, pendingAcceptance: 2 } }),
        project({ id: "p_2", name: "项目乙" }),
      ],
    });
    // 只有一枚徽标(徽标的悬停提示里也有「等你」三个字,所以数的是徽标本身)
    expect(count(html, ">等你 3</span>")).toBe(1);
    expect(count(html, 'data-tone="amber"')).toBe(1);
    // 没挂项目的对话 / 项目里没有在等的事 ⇒ 不出徽标(不出「等你 0」)
    expect(html).not.toContain("等你 0");
    // 徽标挂在那一条对话的行上,不是项目乙的行上
    const p1 = html.slice(html.indexOf('data-conversation-id="c_p1"'));
    expect(p1.slice(0, p1.indexOf('data-conversation-id="c_p2"'))).toContain("等你 3");
  });

  it("⚠️ 挂的项目在项目列表里找不到(列表还没回来)⇒ 不出徽标 —— 读不到不是 0,也不是凭空一个数", () => {
    const html = render({
      conversations: [row({ id: "c_p9", kind: "project", projectId: "p_9", title: "项目玖" })],
      projects: [],
    });
    expect(html).not.toContain("等你");
    expect(html).toContain("项目玖");
  });

  it("单独一条交付对话:第二行用普通话说清它是什么、挂在哪个项目;项目对话只标「项目」(它的标题本来就是项目名)", () => {
    const delivery = render({
      conversations: [
        row({
          id: "c_dlv",
          kind: "delivery",
          projectId: "p_1",
          title: "最终交付物",
          deliverableArtifactId: "a_1",
        }),
      ],
      projects: [project()],
    });
    expect(delivery).toContain("最终交付物");
    expect(delivery).toContain("· 交付 · 项目甲");
    const projectRow = render({
      conversations: [row({ id: "c_p1", kind: "project", projectId: "p_1", title: "项目甲" })],
      projects: [project()],
    });
    // 名字只作为标题出现一次;第二行标的是「项目」两个字,不把项目名再写一遍
    expect(count(projectRow, ">项目甲</span>")).toBe(1);
    expect(projectRow).not.toContain("· 项目甲");
    expect(projectRow).toContain("· 项目<");
  });
});

// ── 交付对话折成一组(2026-12-08,企业级打磨 P5)──────────────────

describe("对话历史 · 同一个项目的交付对话折成一组", () => {
  const deliveries = [
    row({ id: "d_1", kind: "delivery", projectId: "p_1", title: "交付物一", lastMessageAt: NOW - 2 * 60_000 }),
    row({ id: "d_2", kind: "delivery", projectId: "p_1", title: "交付物二", lastMessageAt: NOW - 3 * 60_000 }),
  ];
  it("★ 两条以上折成一行「交付 · 项目名」+ 条数;默认收起 —— 组里的对话不在屏幕上", () => {
    const html = render({ conversations: deliveries, projects: [project()] });
    expect(count(html, 'data-role="rail-cluster"')).toBe(1);
    expect(html).toMatch(/data-role="rail-cluster" data-project-id="p_1" data-open="false"/);
    expect(html).toContain("交付 · 项目甲");
    expect(html).toContain('data-tone="mute">2</span>');
    expect(rowsOf(html)).toEqual([]);
    expect(html).not.toContain("交付物一");
  });

  it("★ 打开的对话在组里 ⇒ 这一组自动展开,那一行在屏幕上并标着「当前」", () => {
    const html = render({ conversations: deliveries, projects: [project()], activeId: "d_2" });
    expect(html).toMatch(/data-role="rail-cluster" data-project-id="p_1" data-open="true"/);
    expect(html).toContain('aria-expanded="true"');
    expect(rowsOf(html)).toEqual(["d_1", "d_2"]);
    expect(count(html, 'aria-current="true"')).toBe(1);
    expect(html).toContain("交付物二");
    // 组里的每一行仍能归档(两个方向与外面的一样)
    expect(count(html, 'data-role="rail-archive"')).toBe(2);
    // 项目名只在组名里出现一次;组里的行第二行只剩时间(组名已经说了这是哪个项目的交付)
    expect(count(html, "交付 · 项目甲")).toBe(1);
    expect(count(html, "· 交付")).toBe(0);
    expect(count(html, "2 分钟前<")).toBe(2);
  });

  it("组上标一次「等你 N」与未读点(不在组里的每一行各标一遍);时刻是组里最新那条的", () => {
    const html = render({
      conversations: [deliveries[0]!, { ...deliveries[1]!, unread: 2 }],
      projects: [project({ counts: { ...project().counts, pendingAcceptance: 3 } })],
    });
    expect(count(html, ">等你 3</span>")).toBe(1);
    expect(count(html, 'data-role="unread-dot"')).toBe(1);
    expect(html).toContain("2 分钟前");
  });

  it("⚠️ 组展开着的时候,「等你 N」仍只在组头出现一次(组里每一行不各标一遍);未读点组头一个、没看的那行各标各的", () => {
    // 复查自己的 P5 代码时照出来的:收起态只有组头在屏上,「只标一次」是天然的;展开之后
    // 组里每一行原先也各标一遍 —— 同一件事一行说七次。(变异自检钉着这一条。)
    const html = render({
      conversations: [deliveries[0]!, { ...deliveries[1]!, unread: 2 }],
      projects: [project({ counts: { ...project().counts, pendingAcceptance: 3 } })],
      activeId: "d_2",
    });
    expect(count(html, ">等你 3</span>")).toBe(1);
    const head = html.slice(0, html.indexOf('data-role="rail-cluster-children"'));
    const children = html.slice(html.indexOf('data-role="rail-cluster-children"'));
    expect(head).toContain("等你 3");
    expect(children).not.toContain("等你");
    // 未读:组头一个(里面有几条没看),组里没看的那一行自己一个(说的是「哪一条没看」)
    expect(count(head, 'data-role="unread-dot"')).toBe(1);
    expect(count(children, 'data-role="unread-dot"')).toBe(1);
  });

  it("已归档的交付对话不折(那一组里每行都能单独取回)", () => {
    const archived = deliveries.map((c) => ({ ...c, archivedAt: NOW - 60_000 }));
    const html = render({ conversations: archived, projects: [project()] });
    expect(html).not.toContain("rail-cluster");
    expect(html).toContain("▸ 已归档 2");
  });
});

// ── 归档 ────────────────────────────────────────────────────────

describe("对话历史 · 归档的收起来", () => {
  it("★ 归档的收进「已归档」、默认收起:那一行不在屏幕上,开关写着有几条", () => {
    const html = render({
      conversations: [
        row({ id: "c_live" }),
        // 今天才说过话、但已经归档的 ⇒ 不在「今天」那一组(归档最优先)
        row({ id: "c_arch", archivedAt: NOW - 60_000 }),
      ],
    });
    expect(groupsOf(html)).toEqual(["today"]);
    expect(html).toContain('data-role="rail-archived-toggle"');
    expect(html).toContain("▸ 已归档 1");
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("已归档 1");
    expect(rowsOf(html)).toEqual(["c_live"]);
  });

  it("没归档的 ⇒ 没有「已归档」这一组(不渲染「已归档 0」)", () => {
    const html = render({ conversations: [row({ id: "c_live" })] });
    expect(html).not.toContain("rail-archived-toggle");
    // 「归档」按钮的悬停提示里也有「已归档」三个字(那是去处,不是一组)—— 数的是组开关
    expect(html).not.toContain("▸ 已归档");
  });

  it("在列的每一行都有「归档」按钮(对话只归档不删);收起的时候没有「取回」", () => {
    const html = render({ conversations: [row({ id: "c_a" }), row({ id: "c_b" })] });
    expect(count(html, 'data-role="rail-archive"')).toBe(2);
    expect(count(html, 'aria-label="归档这条对话"')).toBe(2);
    expect(html).not.toContain("rail-unarchive");
    expect(html).not.toContain("删除");
  });
});

// ── 读不到 ≠ 没有 ───────────────────────────────────────────────

describe("对话历史 · 读不到 ≠ 没有", () => {
  const stale = [row({ id: "c_stale", title: "上一次取回的那一条" })];

  it("⚠️ 还没查过(既不在加载、也没取回过)⇒ 什么都不说 —— 不说「加载中」,更不说「还没有对话」", () => {
    const html = render({ loading: false, loaded: false });
    expect(html).not.toContain("加载中…");
    expect(html).not.toContain("还没有对话");
    expect(html).toContain('data-role="rail-new"'); // 入口照常在
  });

  it("⚠️ 还在加载 ⇒ 「加载中…」,不说「还没有对话」(列表没到 ≠ 没有)", () => {
    const html = render({ loading: true, loaded: false });
    expect(html).toContain("加载中…");
    expect(html).not.toContain("还没有对话");
  });

  it("取回过、确实是空的 ⇒ 说「还没有对话」并指路「+ 新对话」", () => {
    const html = render({ loading: false, loaded: true, conversations: [] });
    expect(html).toContain("还没有对话 —— 点「+ 新对话」说说你想做什么");
  });

  it("⚠️ 重新拉取中(手上还有上一次那一份)⇒ 不闪「加载中」,列表照常显示", () => {
    const html = render({ loading: true, loaded: true, conversations: stale });
    expect(html).not.toContain("加载中…");
    expect(rowsOf(html)).toEqual(["c_stale"]);
  });

  it("⚠️ 读失败 ⇒ 说读不到并带「重试」;手上那一份照常显示;不说「还没有对话」", () => {
    const html = render({
      loaded: true,
      error: "服务没有应答(502)",
      conversations: stale,
    });
    expect(html).toContain('data-role="conversation-list-error"');
    expect(html).toContain("对话列表读不到:服务没有应答(502)");
    expect(count(html, "重试")).toBe(1);
    expect(rowsOf(html)).toEqual(["c_stale"]);
    expect(html).not.toContain("还没有对话");
  });

  it("⚠️ 读失败且手上是空的 ⇒ 仍然只说读不到 —— 一次读失败不许被说成「你还没有对话」", () => {
    const html = render({ loaded: true, error: "断网了", conversations: [] });
    expect(html).toContain("对话列表读不到:断网了");
    expect(html).not.toContain("还没有对话");
  });

  it("⚠️ 重新拉取中、手上是空的 ⇒ 说「加载中…」,不说「还没有对话」(这一次还没回来,上一轮的空不代表现在)", () => {
    const html = render({ loading: true, loaded: true, conversations: [] });
    expect(html).not.toContain("还没有对话");
    expect(html).toContain("加载中…");
  });

  it("⚠️ 还在读 / 读不到都不拿虚线框装(虚线 = 真的没有);读失败那一块红壳由底座给", () => {
    const loading = render({ loading: true, loaded: false });
    expect(loading).not.toContain("ss-empty");
    expect(render({ loaded: true, error: "断网了" })).not.toContain("ss-empty");
    expect(render({ loaded: true, error: "断网了" })).toContain("读不到");
    // 只有「查过了、确实是空的」才是虚线框
    expect(render({ loaded: true, conversations: [] })).toContain("ss-empty");
  });

  it("归档 / 取回没成 ⇒ 把 store 的那句解释摆出来(不静默:点了没反应是最难查的一种)", () => {
    const html = render({ archiveFailed: "没归档成 —— 服务没有应答", conversations: stale });
    expect(html).toContain("没归档成 —— 服务没有应答");
    expect(rowsOf(html)).toEqual(["c_stale"]);
  });
});
