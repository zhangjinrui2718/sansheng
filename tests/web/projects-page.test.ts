/**
 * 「项目」这一页(2026-12-05,领域模型重构批 1)—— **列表 → 点开看详情** 的判据
 *
 * 用户原话:「项目是有列表的,项目详情展开才会看到各个工件 交付物啥的」。
 * 这一页是这次重构里**新增的一屏**,三组判据:
 *
 *   ① **三种屏不许混**(`screen.ts`,纯函数):列表 / 找不到 / 详情 ——
 *      「找不到」只听**项目自己那一次读**明说的 `not_found`;列表没到、详情还在路上、
 *      别的读失败,都不是「不存在」。
 *   ② **列表的四态**(真渲染):加载中 / 读失败 / 真的没有 / 有数据 ——
 *      读不到不许被渲染成「还没有项目」(那是一本正经的假话,而且会让人去重建项目);
 *      别的错误不许冒充「列表加载失败」。
 *
 * ⚠️ 渲染的是 `ProjectList`(纯渲染那一半):静态渲染读不到 store 的当前值 ——
 * 页面按仓库的约定拆成「取数 + 渲染」(与成员页的板 / 面板同一条)。
 *   ③ **接线**:详情取数在这一页只有一个实例(页头与分段同源);六个分段都有名字、
 *      都有分支、都是真地址;整页不碰 store 的「当前项目」。
 */
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ApiError } from "../../web/src/lib/api";
import { notFoundOf } from "../../web/src/lib/data";
import { projectScreenOf } from "../../web/src/features/projects/screen";
import { ProjectList } from "../../web/src/features/projects/ProjectListPage";
import { listErrorOf } from "../../web/src/features/projects/screen";
import { SECTION_LABELS } from "../../web/src/features/projects/sections";
import { PROJECT_SECTIONS } from "../../web/src/app/router";
import type { ProjectSummary } from "../../shared/types/platform";

const WEB_SRC = join(process.cwd(), "web/src");
const source = (rel: string): string =>
  readFileSync(join(WEB_SRC, rel), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

// ── 夹具 ────────────────────────────────────────────────────────

const project = (over: Partial<ProjectSummary> = {}): ProjectSummary => ({
  id: "p_1",
  name: "GMSR 攻略",
  client: "Fuyao",
  goal: "把 Q 区的船长攻略写成一份能带出门的文档",
  acceptanceCriteria: [],
  status: "active",
  createdAt: 1_700_000_000_000,
  counts: {
    works: 3,
    openWorks: 1,
    unconfirmedWorks: 0,
    artifacts: 9,
    pendingQuestions: 0,
    openBlockers: 0,
    pendingAcceptance: 0,
    failedWorks: 0,
  },
  ...over,
});

const counts = (over: Partial<ProjectSummary["counts"]>): ProjectSummary["counts"] => ({
  ...project().counts,
  ...over,
});

/**
 * 把列表渲染出来。渲染的是 `ProjectList`(纯渲染那一半)—— 静态渲染读不到 store 的
 * 当前值,所以页面按约定拆成「取数(`ProjectListPage`)+ 渲染(`ProjectList`)」,
 * 与成员页的板 / 面板同一条约定。
 */
function renderList(state: {
  projects: ProjectSummary[];
  loading: boolean;
  error: { code: string; message: string } | null;
}): string {
  return renderToStaticMarkup(
    createElement(ProjectList, { ...state, onPick: () => {}, onNew: () => {} }),
  );
}

// ── ① 三种屏 ────────────────────────────────────────────────────

describe("① 三种屏:列表 / 找不到 / 详情(判据是纯函数)", () => {
  it("地址没点名项目 ⇒ 列表(null 与空串同形)", () => {
    expect(projectScreenOf({ projectId: null, notFound: false })).toBe("list");
    expect(projectScreenOf({ projectId: "", notFound: false })).toBe("list");
  });

  it("项目自己那次读明说 not_found ⇒ 「找不到」", () => {
    expect(projectScreenOf({ projectId: "p_404", notFound: true })).toBe("missing");
  });

  it("⚠️ 点名了、但没人说它不存在 ⇒ 详情 —— 详情还在路上 / 别的读失败都不是「没有」", () => {
    expect(projectScreenOf({ projectId: "p_1", notFound: false })).toBe("detail");
    // 变异自检:改版前的判据是「列表到齐了而它不在里面 ⇒ 找不到」。同样一组事实
    // (项目在地址里、列表里暂时没有它)在那条判据下会说「找不到」—— 首帧列表是空的,
    // 于是深链一打开先闪一下「找不到这个项目」。那一格必须能红。
    const oldRule = (inList: boolean): string => (inList ? "detail" : "missing");
    expect(oldRule(false)).toBe("missing");
    expect(oldRule(false)).not.toBe(projectScreenOf({ projectId: "p_1", notFound: false }));
  });

  it("「不存在」只认机器可读的 code,不认文案(`notFoundOf`)", () => {
    expect(notFoundOf(new ApiError("not_found", "项目不存在", 404))).toBe(true);
    expect(notFoundOf(new ApiError("http_500", "项目不存在", 500))).toBe(false);
    expect(notFoundOf(new ApiError("socket_disconnected", "连接断了", 0))).toBe(false);
    // 文案一模一样、但不是 not_found ⇒ 不算(文案会改,code 才是判据)
    expect(notFoundOf(new Error("项目不存在"))).toBe(false);
    expect(notFoundOf(null)).toBe(false);
    expect(notFoundOf("项目不存在")).toBe(false);
  });
});

// ── ② 列表的四态 ────────────────────────────────────────────────

describe("② 项目列表:四态分开(真渲染)", () => {
  it("有数据 ⇒ 每个项目一行,按状态分组(在等你 → 进行中 → 已收口),空组不出现", () => {
    const html = renderList({
      projects: [
        project({ id: "p_idle", name: "闲着的", createdAt: 3 }),
        project({ id: "p_done", name: "做完的", status: "done", createdAt: 2 }),
        project({ id: "p_wait", name: "等你的", counts: counts({ pendingAcceptance: 2 }), createdAt: 1 }),
      ],
      loading: false,
      error: null,
    });
    expect((html.match(/data-role="project-row"/g) ?? []).length).toBe(3);
    const groups = [...html.matchAll(/data-list-group="([a-z]+)"/g)].map((m) => m[1]);
    expect(groups).toEqual(["waiting", "active", "closed"]);
    for (const name of ["等你的", "闲着的", "做完的"]) expect(html).toContain(name);
    // 变异自检:分组若退回「不分」,组标记就是 0 个
    expect((html.match(/data-list-group=/g) ?? []).length).toBeGreaterThan(0);
  });

  it("徽标:有货等着才出现,数读服务端的 counts;没有就不出现(不写一个 0)", () => {
    const html = renderList({
      projects: [
        project({ id: "p_wait", name: "等你的", counts: counts({ pendingAcceptance: 2, pendingQuestions: 1 }) }),
        project({ id: "p_idle", name: "闲着的" }),
      ],
      loading: false,
      error: null,
    });
    expect(html).toContain("待验收 2");
    expect(html).toContain("待答 1");
    // ⚠️ 这两条是「徽标与条件绑在一起」的判据:把「> 0」改成恒真,两个计数都会变成 2。
    expect((html.match(/待验收/g) ?? []).length).toBe(1);
    expect((html.match(/待答/g) ?? []).length).toBe(1);
  });

  it("行尾「对话」是真地址,自带项目", () => {
    const html = renderList({ projects: [project()], loading: false, error: null });
    expect(html).toContain('data-role="project-row-chat"');
    expect(html).toContain('href="#/chat?project=p_1"');
    // ⚠️ 不用 onClick 改 hash —— 右键复制 / 中键 / 后退三件全靠真 href
    expect(html).not.toContain("onclick");
    // 2026-12-08(企业级打磨 P6):走查量到这个链接只有 17px 高。文字链接的可点区域由 `a.ss-link` 给
    // (上下各垫 4px),行里的位置不因此挪动(`flex-none`:行尾动作不参与收缩)。
    expect(html).toMatch(/<a href="#\/chat\?project=p_1" class="ss-link flex-none"/);
  });

  it("行尾「对话」:列表带着这个项目的项目对话 id ⇒ 直接是那一条对话的地址(批 4,不绕重定向)", () => {
    const html = renderList({ projects: [project({ conversationId: "c_1" })], loading: false, error: null });
    expect(html).toContain('href="#/chat?conversation=c_1"');
    expect(html).not.toContain("#/chat?project=");
    // ⚠️ 负样本自检:空串不是「知道是哪一条」(服务端不会给,给了也不许拼出 `conversation=`)
    const blank = renderList({ projects: [project({ conversationId: "" })], loading: false, error: null });
    expect(blank).toContain('href="#/chat?project=p_1"');
  });

  it("⚠️ 还在加载 ⇒ 「加载中…」,不说「还没有项目」(列表没到 ≠ 没有)", () => {
    const html = renderList({ projects: [], loading: true, error: null });
    expect(html).toContain("加载中…");
    expect(html).not.toContain("还没有项目");
  });

  it("⚠️ 读失败 ⇒ 说读失败(带原文),不说「还没有项目」", () => {
    const html = renderList({ projects: [], loading: false, error: { code: "projects_load_failed", message: "boom" } });
    expect(html).toContain("加载失败:boom");
    expect(html).not.toContain("还没有项目");
    expect(html).not.toContain("加载中");
  });

  it("查完了、真的是空 ⇒ 才说「还没有项目」,并指出第一个项目去哪里谈", () => {
    const html = renderList({ projects: [], loading: false, error: null });
    expect(html).toContain("还没有项目");
    expect(html).toContain("业务经理");
    expect(html).not.toContain("加载失败");
  });

  it("⚠️ 别的错误(发不出去之类)不冒充「项目列表加载失败」—— 列表照常显示", () => {
    const html = renderList({
      projects: [project()],
      loading: false,
      error: { code: "socket_disconnected", message: "他正忙着" },
    });
    expect(html).not.toContain("加载失败");
    expect(html).not.toContain("他正忙着");
    expect(html).toContain("GMSR 攻略");
  });

  it("「算不算列表加载失败」只认 code(`listErrorOf`),与左栏同一条判据", () => {
    expect(listErrorOf({ code: "projects_load_failed", message: "boom" })).toBe("boom");
    expect(listErrorOf({ code: "socket_disconnected", message: "他正忙着" })).toBeNull();
    expect(listErrorOf(null)).toBeNull();
    // 变异自检:若改成「有任何错误都算列表失败」,上面第二条就会返回「他正忙着」
    const anythingCounts = (e: { message: string } | null): string | null => e?.message ?? null;
    expect(anythingCounts({ message: "他正忙着" })).toBe("他正忙着");
  });
});

// ── ③ 接线 ──────────────────────────────────────────────────────

describe("③ 接线:详情只取一次,六个分段都有落点", () => {
  const DETAIL_CONSUMERS = [
    "features/projects/ProjectsPage.tsx",
    "features/projects/ProjectDetailPage.tsx",
    "features/projects/ProjectOverview.tsx",
    "features/projects/ProjectRecords.tsx",
    "features/artifacts/ArtifactFlow.tsx",
  ];

  it("⚠️ `useProjectDetail(` 在这一页只出现一次(外壳),其余都收 `detailState` 这一份", () => {
    // 两个实例 = 两份 loading = 「页头有名字、分段说读不到」或反过来的那种不整齐;
    // 切分段时还会把整份详情重拉一遍。
    const callers = DETAIL_CONSUMERS.filter((rel) => source(rel).includes("useProjectDetail("));
    expect(callers).toEqual(["features/projects/ProjectsPage.tsx"]);
    expect(source("features/projects/ProjectsPage.tsx")).toContain("const detailState = useProjectDetail(projectId);");
    for (const rel of [
      "features/projects/ProjectDetailPage.tsx",
      "features/projects/ProjectOverview.tsx",
      "features/projects/ProjectRecords.tsx",
      "features/artifacts/ArtifactFlow.tsx",
    ]) {
      expect(source(rel), `${rel} 没收 detailState`).toContain("detailState: ProjectDetailState");
    }
    // 变异自检:模拟「分段自己再取一次」—— 那一格必须让上面的清单变长
    const mutated = [...DETAIL_CONSUMERS, "features/projects/ProjectOverview.tsx#again"];
    expect(mutated.filter((rel) => rel.includes("ProjectOverview")).length).toBeGreaterThan(
      DETAIL_CONSUMERS.filter((rel) => rel.includes("ProjectOverview")).length,
    );
  });

  it("页头的名字 / 状态 / 徽标读的是那一份详情(与分段同源),不读 store", () => {
    const shell = source("features/projects/ProjectDetailPage.tsx");
    expect(shell).toContain("const project = detailState.detail;");
    expect(shell).toContain("{project?.name ?? \"项目\"}");
    expect(shell).toContain("const awaiting = project?.counts.pendingAcceptance ?? 0;");
    expect(shell).not.toMatch(/useChatStore\(/);
    expect(source("features/projects/ProjectsPage.tsx")).not.toMatch(/useChatStore\(/);
    expect(source("features/projects/ProjectsPage.tsx")).toContain("projectScreenOf({ projectId, notFound: detailState.notFound })");
  });

  it("⚠️ 详情页头的「对话」带着这条项目对话(知道是哪一条就直接给那一条的地址,不绕重定向);不知道时才走旧的按项目的地址", () => {
    const shell = source("features/projects/ProjectDetailPage.tsx");
    expect(
      shell,
      "「对话」是这个项目回到业务经理那儿的入口 —— 地址由 toProjectConversation 生成,带上项目列表给的那条对话 id",
    ).toContain("href={toHash(toProjectConversation({ id: projectId, conversationId }))}");
    // 这个 id 从项目列表按 id 查(界面里没有「当前项目」),不写死、不从别的 store 拿
    expect(shell).toMatch(/useProjectsStore\(\s*\(s\) => s\.projects\.find\(\(p\) => p\.id === projectId\)\?\.conversationId,?\s*\)/);
    expect(shell).not.toMatch(/toProjectConversation\(\{ id: projectId \}\)/);
  });

  it("六个分段:名字都有、互不相同、外壳对每一个都有分支", () => {
    expect(PROJECT_SECTIONS).toHaveLength(6);
    const names = PROJECT_SECTIONS.map((s) => SECTION_LABELS[s]);
    for (const n of names) expect(n?.trim(), `分段缺名字:${n}`).toBeTruthy();
    expect(new Set(names).size).toBe(6);
    const shell = source("features/projects/ProjectDetailPage.tsx");
    const branchOf = (src: string, s: string): boolean =>
      new RegExp(`section === "${s}" && \\(?\\s*<`).test(src);
    for (const s of PROJECT_SECTIONS) {
      expect(branchOf(shell, s), `外壳没有「${s}」的分支`).toBe(true);
    }
    // 变异自检:少接一个分段的分支,上面那条循环必须能红(这里模拟「成员分支被摘掉」)
    const withoutMembers = shell.replace('section === "members" &&', 'section === "nope" &&');
    expect(withoutMembers).not.toBe(shell); // 替换真的发生了(没改坏却全绿 = 假绿)
    expect(branchOf(withoutMembers, "members")).toBe(false);
    expect(branchOf(shell, "nope")).toBe(false);
  });

  it("分段页签是真链接,地址由 toProjectSection 生成、自带项目", () => {
    const shell = source("features/projects/ProjectDetailPage.tsx");
    // 2026-12-07:页签改用分段控件 `Seg` 的链接形态(`hrefOf`)—— 每一项仍是真链接。
    expect(shell).toContain("hrefOf={(s) => toHash(toProjectSection(projectId, s))}");
    expect(shell).not.toContain("onclick");
    expect(shell).toContain('data-role="project-back"');
    expect(shell).toContain('href="#/projects"');
  });

  it("详情页头是一个位置行:「项目」回列表是真链接,后面跟着项目名(2026-12-08,企业级打磨 P6)", () => {
    const shell = source("features/projects/ProjectDetailPage.tsx");
    // 此前是「全部项目 ›」:项目只有一处列表,叫「全部」多一个名字;而且只有 17px 高、点得中的只是字。
    expect(shell).toContain('<nav aria-label="位置" className="flex items-baseline gap-2">');
    expect(shell).toMatch(/<a href="#\/projects" className="ss-crumb" data-role="project-back">\s*项目\s*<\/a>/);
    expect(shell).not.toContain("全部项目");
    expect(shell).not.toMatch(/<button[^>]*data-role="project-back"/);
    // 页头的「对话」:挂的是按钮的类(那个类自己带 24px 的下限),不再靠行内内边距凑
    expect(shell).toMatch(/className="sansheng-button"\s+title="去这个项目和业务经理的对话"\s+data-role="project-to-chat"/);
    expect(shell).not.toMatch(/className="sansheng-button"\s+style=\{\{\s*padding:/);
  });

  it("App 把项目页接上了:项目页左栏换项目走 switchProjectIn(选中态不带)", () => {
    const app = source("App.tsx");
    expect(app).toContain('route === "projects" ? (');
    expect(app).toContain("<ProjectsPage loc={loc} navigate={navigate}");
    expect(app).toContain("onPickProject={(id) => navigate(switchProjectIn(loc, id))}");
    // ⚠️ 换项目的地址**只**由 `switchProjectIn` 生成:手写 `toRoute("projects", { project: id })`
    // 会把上一个项目里的选中态(`work=` / `member=`)留在地址里。
    expect(app).not.toContain('toRoute("projects", { project: id })');
  });
});
