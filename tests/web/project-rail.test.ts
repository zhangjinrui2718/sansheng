/**
 * 项目左栏(项目页 / 记忆页左栏的那份列表)—— 渲染面的判据(企业级打磨 P5 · 2026-12-08)
 *
 * 这份判据此前**不存在**:项目左栏直接从 store 取数,静态渲染摆不了现场,「读不到 ≠ 没有」
 * 只有源码哨兵(「错误块挂出来的条件是 loadFailed」)—— 哨兵钉得住接线,钉不住**说出来的是哪一句**。
 * P5 把它按对话历史同一条约定拆成「取数 + 渲染」两半(`HistoryRail` / `ProjectListView`),这里摆渲染那一半。
 *
 *   1. 读不到 ≠ 没有:没查过 / 还在读 / 真的没有 / 读失败(带重试),四种各说各的;
 *      读失败与重新拉取时,手上那一份(上一次取回的)照常显示(列表是导航,不该因为一次刷新失败消失);
 *   2. 分组与组内顺序走判据层(`groupProjects`,与项目页主区那份列表共用);
 *   3. 高亮只由 `activeProjectId`(地址里的那个)决定;徽标只在非零时出现。
 */
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ProjectListView } from "../../web/src/components/shell/HistoryRail";
import type { ProjectSummary } from "../../shared/types/platform";

const project = (o: Partial<ProjectSummary> & { readonly id: string }): ProjectSummary => ({
  id: o.id,
  name: `项目 ${o.id}`,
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
  ...o,
});

type Props = Parameters<typeof ProjectListView>[0];

function render(over: Partial<Props> = {}): string {
  const noop = (): void => undefined;
  return renderToStaticMarkup(
    createElement(ProjectListView, {
      projects: [],
      loading: false,
      fetched: true,
      error: null,
      activeProjectId: null,
      onPick: noop,
      onRetry: noop,
      ...over,
    } as Props),
  );
}

const rowsOf = (html: string): string[] =>
  [...html.matchAll(/data-role="rail-project" data-project-id="([^"]+)"/g)].map((m) => m[1]!);
const groupsOf = (html: string): string[] =>
  [...html.matchAll(/data-rail-group="([a-z]+)"/g)].map((m) => m[1]!);
const count = (html: string, needle: string): number => html.split(needle).length - 1;

describe("项目左栏 · 读不到 ≠ 没有", () => {
  const stale = [project({ id: "p_stale", name: "上一次取回的那个项目" })];

  it("⚠️ 还没查过(既不在加载、也没取回过)⇒ 什么都不说 —— 不说「加载中」,更不说「还没有项目」;栏头照常在", () => {
    const html = render({ loading: false, fetched: false });
    expect(html).not.toContain("加载中…");
    expect(html).not.toContain("还没有项目");
    expect(html).toContain(">项目</span>");
  });

  it("⚠️ 还在读 ⇒ 「加载中…」,不说「还没有项目」(列表没到 ≠ 没有)", () => {
    const html = render({ loading: true, fetched: false });
    expect(html).toContain("加载中…");
    expect(html).not.toContain("还没有项目");
  });

  it("取到过、确实是空的 ⇒ 「还没有项目」(虚线框 = 真的没有)", () => {
    const html = render({ loading: false, fetched: true, projects: [] });
    expect(html).toContain("ss-empty");
    expect(html).toContain("还没有项目");
  });

  it("⚠️ 读失败、手上是空的 ⇒ 只说读不到并带「重试」—— 一次读失败不许被说成「你还没有项目」", () => {
    const html = render({ fetched: true, error: "服务没有应答(502)", projects: [] });
    expect(html).toContain('data-role="project-list-error"');
    expect(html).toContain("项目列表读不到:服务没有应答(502)");
    expect(count(html, "重试")).toBe(1);
    expect(html).not.toContain("还没有项目");
  });

  it("⚠️ 读失败、手上有上一次那一份 ⇒ 那一份照常显示,顶上说一句读不到(重试只有一处)", () => {
    const html = render({ fetched: true, error: "服务没有应答(502)", projects: stale });
    expect(html).toContain("项目列表读不到:服务没有应答(502)");
    expect(count(html, "重试")).toBe(1);
    expect(rowsOf(html)).toEqual(["p_stale"]);
    expect(html).not.toContain("还没有项目");
  });

  it("⚠️ 重新拉取中(手上有上一次那一份)⇒ 不闪「加载中」,列表照常显示", () => {
    const html = render({ loading: true, fetched: true, projects: stale });
    expect(html).not.toContain("加载中…");
    expect(rowsOf(html)).toEqual(["p_stale"]);
  });

  it("⚠️ 重新拉取中、手上是空的 ⇒ 说「加载中…」,不说「还没有项目」", () => {
    const html = render({ loading: true, fetched: true, projects: [] });
    expect(html).toContain("加载中…");
    expect(html).not.toContain("还没有项目");
  });

  it("⚠️ 还在读 / 读不到都不拿虚线框装(虚线 = 真的没有);红壳由底座给", () => {
    expect(render({ loading: true, fetched: false })).not.toContain("ss-empty");
    expect(render({ fetched: true, error: "断网了" })).not.toContain("ss-empty");
    expect(render({ fetched: true, error: "断网了" })).toContain("读不到");
    expect(render({ fetched: true, projects: [] })).toContain("ss-empty");
  });
});

describe("项目左栏 · 行与分组", () => {
  it("分组与组内顺序走判据层:在等你的在最上、已结项在最下,空组不出现;组名后面写条数", () => {
    const html = render({
      projects: [
        project({ id: "p_done", status: "done", createdAt: 9 }),
        project({ id: "p_plain" }),
        project({ id: "p_ask", counts: { ...project({ id: "x" }).counts, pendingQuestions: 2 }, createdAt: 5 }),
      ],
    });
    expect(groupsOf(html)).toEqual(["waiting", "active", "closed"]);
    expect(rowsOf(html)).toEqual(["p_ask", "p_plain", "p_done"]);
    expect(html).toContain('data-rail-group="waiting">在等你<span style="margin-left:4px">1</span>');
    // 空组不出现(「在跑 0」「停着 0」不是信息)
    expect(html).not.toContain("在跑");
    expect(html).not.toContain("停着");
  });

  it("★ 高亮只由 `activeProjectId` 决定(地址里的那个);别的行不标,没选就一行都不标", () => {
    const projects = [project({ id: "p_a" }), project({ id: "p_b" })];
    const html = render({ projects, activeProjectId: "p_b" });
    expect(count(html, 'aria-current="true"')).toBe(1);
    const b = html.slice(html.indexOf('data-project-id="p_b"'));
    expect(b.slice(0, b.indexOf("</button>"))).toContain('aria-current="true"');
    expect(count(render({ projects, activeProjectId: null }), "aria-current")).toBe(0);
  });

  it("徽标只在非零时出现:待答 N / 待验收 N;是 0 就不出(不写一个 0)", () => {
    const plain = render({ projects: [project({ id: "p_plain" })] });
    expect(plain).not.toContain("待答");
    expect(plain).not.toContain("待验收");
    const both = render({
      projects: [project({ id: "p_busy", counts: { ...project({ id: "x" }).counts, pendingQuestions: 2, pendingAcceptance: 1 } })],
    });
    expect(both).toContain("待答 2");
    expect(both).toContain('data-role="acceptance-badge"');
    expect(both).toContain("待验收 1");
    // 「待验收」是 041 补上的:此前只影响分组、不出徽标 —— 左栏看不出哪个项目有货等着验收
    const acceptOnly = render({
      projects: [project({ id: "p_acc", counts: { ...project({ id: "x" }).counts, pendingAcceptance: 3 } })],
    });
    expect(acceptOnly).not.toContain("待答");
    expect(acceptOnly).toContain("待验收 3");
  });

  it("职责的工作间带「职责」标记(不然它与一个普通项目长得一样);普通项目不带", () => {
    const duty = { cadence: "每天 09:00", status: "active" as const, nextDueAt: null };
    const html = render({ projects: [project({ id: "p_duty", name: "日报", duty }), project({ id: "p_plain" })] });
    expect(count(html, ">职责</span>")).toBe(1);
    const dutyRow = html.slice(html.indexOf('data-project-id="p_duty"'));
    expect(dutyRow.slice(0, dutyRow.indexOf('data-project-id="p_plain"'))).toContain(">职责</span>");
  });
});
