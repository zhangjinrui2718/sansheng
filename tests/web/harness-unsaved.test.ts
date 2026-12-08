/**
 * 「没保存的修改」的判据(2026-12-08 企业级打磨 P7b)
 *
 * 角色配置有两个编辑面(角色配置页、成员卡下面那张配置卡),各能改提示词正文;角色配置页还能改工具勾选。
 * 走查时抓到的缺陷:工具勾选住在编辑器自己的 state 里 —— 换一个角色就没了(再往前更糟:
 * 沿用了上一个角色的勾选,那时点「保存」会把别的角色的清单写进来);提示词草稿住在页面里,
 * 离开页面就没了;两样都不说一声。
 *
 * 现在的做法与设置页同一套(P4 建立的「没保存的修改不许静默丢」):
 *   ① 两种草稿都住在工作台里(`useHarnessWorkspace`),各按各的 id 存 ⇒ 同一页里换角色 / 换成员不丢;
 *   ② 「有没有没保存的」只有一处判法(`components/harness/unsaved.ts`);
 *   ③ 离开页面由 `useLeaveGuard` 拦下,页面根部出一条提示(`LeaveBar`):继续编辑 / 放弃修改并离开。
 *      这三段原先写在设置页里面,现在三个编辑面都调同一个钩子。
 *
 * ⚠️ SSR 里钩子不跑,守卫的三段(登记 / 关标签页那一问 / 放弃并离开)与页面的接线只能钉源码;
 * 真点一下的走查在评审实例上做(AGENTS.md「P7b」一节)。纯函数那几条是真跑。
 */
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { HarnessView, ProjectRole, PromptUnitView, RoleHarnessView, ToolSetFileView } from "@shared/types/platform";
import {
  factoryToolsOf,
  hasUnsavedChanges,
  sameToolSet,
  toolBaselineOf,
  unsavedPromptIds,
  unsavedToolRoles,
} from "@/components/harness/unsaved";
import { LeaveBar } from "@/components/ui/SaveBar";

const WEB_SRC = join(process.cwd(), "web/src");

/** 与 annotation-budget / text-budget 同一把剥注释的尺:判据本身也写在组件注释里。 */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/(^|[^:"'`\\])\/\/[^\n"'`]*$/gm, "$1");
}

const source = (rel: string): string => stripComments(readFileSync(join(WEB_SRC, rel), "utf8"));

/** `web/src` 下全部 `.ts` / `.tsx`(递归)。 */
function allSources(dir: string = WEB_SRC): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...allSources(full));
    else if (/\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

const visible = (html: string): string =>
  html.replace(/ title="[^"]*"/g, "").replace(/<!-- -->/g, "").replace(/<[^>]*>/g, "");

// ── 夹具(与 harness-by-role.test.ts 同一形状)────────────────────

const unit = (id: string): PromptUnitView => ({
  id,
  loaded: true,
  chars: id.length * 10,
  content: `# ${id}\n正文`,
  path: `/data/harness/system_prompts/${id}.md`,
});

const toolSet = (over: Partial<ToolSetFileView> = {}): ToolSetFileView => ({
  path: "/data/harness/tools/x.json",
  state: "absent",
  allow: [],
  deny: [],
  removedByToolSet: [],
  ...over,
});

function role(r: ProjectRole, displayName: string, over: Partial<RoleHarnessView> = {}): RoleHarnessView {
  return {
    role: r,
    displayName,
    clientFacing: false,
    ceiling: ["c1", "c2", "c3"],
    writeKinds: [],
    boundaryDeny: [],
    promptUnits: [],
    tools: ["c1"],
    toolsSolved: true,
    blockedByCeiling: [],
    unknownTools: [],
    toolSet: toolSet(),
    ...over,
  };
}

/** 业务经理:没有工具清单(出厂 2 个);提示词两份,其中 `collaboration.ask` 与研究员共用。 */
const BM = role("business_manager", "业务经理", {
  promptUnits: [unit("business_manager.core"), unit("collaboration.ask")],
  tools: ["ask_client", "project_list"],
});
/** 研究员:有工具清单,只留 1 个(出厂 2 个,`read` 被清单收回)。 */
const WK = role("research_worker", "研究员", {
  promptUnits: [unit("collaboration.ask")],
  tools: ["board_list"],
  toolSet: toolSet({ state: "ok", allow: ["board_list"], removedByToolSet: ["read"] }),
});
const VIEW: HarnessView = {
  roles: [BM, WK],
  promptDir: "/data/harness/system_prompts/",
  toolsDir: "/data/harness/tools/",
  strayToolSetFiles: [],
  writable: true,
};

const CONTENT_OF = (id: string): string => `# ${id}\n正文`;

/**
 * 提示条是这一页根节点的**最后一个**子元素:它收尾之后直接就是根节点的收尾(贴着底边跟着滚动靠的是这个位置)。
 * ⚠️ 逐字比,不用 `<LeaveBar[\s\S]*?\/>…` 那种惰性正则 —— 它后面再多挂一个 `<span />`,正则会一路吃到
 * 那个 `<span />` 的 `/>` 上,照样匹配(变异自检抓出来的:判据弱,不是变异弱)。
 */
const lastChildTail = (lastProp: string): string =>
  `        ${lastProp}\n      />\n    </div>\n  );\n}\n`;

// ── ① 纯函数:哪一些算「没保存」─────────────────────────────────

describe("① 没保存的修改 —— 判据只有一处", () => {
  it("出厂全部 = 现在生效的 + 被清单收回的;基线:没有清单按出厂全部,有清单按现在生效的", () => {
    expect(factoryToolsOf(BM)).toEqual(["ask_client", "project_list"]);
    expect(factoryToolsOf(WK), "被清单收回的也算出厂能给的吗 —— 算,不然勾不回来").toEqual(["board_list", "read"]);
    expect([...toolBaselineOf(BM)]).toEqual(["ask_client", "project_list"]);
    expect([...toolBaselineOf(WK)], "有清单时基线是清单允许的,不是出厂全部").toEqual(["board_list"]);
    // 清单读不出来:编辑器不画,基线按出厂全部算(那一栏不会被读成「改过」)
    expect([...toolBaselineOf({ ...WK, toolSet: toolSet({ state: "invalid" }) })]).toEqual(["board_list"]);
  });

  it("`sameToolSet`:与顺序无关;少一个、多一个都不算同一批", () => {
    expect(sameToolSet(new Set(["a", "b"]), new Set(["b", "a"]))).toBe(true);
    expect(sameToolSet(new Set(["a"]), new Set(["a", "b"]))).toBe(false);
    expect(sameToolSet(new Set(["a", "b"]), new Set(["a", "c"]))).toBe(false);
    expect(sameToolSet(new Set(), new Set())).toBe(true);
  });

  it("提示词:没留草稿 / 与保存着的一样 ⇒ 不算;改过 ⇒ 算,几个角色共用一份只算一次", () => {
    expect(unsavedPromptIds(VIEW, {})).toEqual([]);
    expect(unsavedPromptIds(VIEW, { "business_manager.core": CONTENT_OF("business_manager.core") })).toEqual([]);
    expect(unsavedPromptIds(VIEW, { "collaboration.ask": "改过的" }), "共用的那份只报一次").toEqual(["collaboration.ask"]);
    expect(unsavedPromptIds(VIEW, { "business_manager.core": "甲", "collaboration.ask": "乙" })).toEqual([
      "business_manager.core",
      "collaboration.ask",
    ]);
    // 视图里没有的 unit id 留了草稿 ⇒ 不算(没有对应的东西可保存)
    expect(unsavedPromptIds(VIEW, { "ghost.unit": "x" })).toEqual([]);
  });

  it("工具勾选:没留草稿 / 与现状一致 ⇒ 不算;与现状不一样 ⇒ 算(现状按清单算,不按出厂全部算)", () => {
    expect(unsavedToolRoles(VIEW, {})).toEqual([]);
    expect(unsavedToolRoles(VIEW, { research_worker: new Set(["board_list"]) })).toEqual([]);
    expect(unsavedToolRoles(VIEW, { business_manager: new Set(["ask_client"]) })).toEqual(["business_manager"]);
    // 有清单的角色把被收回的勾回来 —— 改过
    expect(unsavedToolRoles(VIEW, { research_worker: new Set(["board_list", "read"]) })).toEqual(["research_worker"]);
    expect(
      unsavedToolRoles(VIEW, {
        business_manager: new Set(["ask_client"]),
        research_worker: new Set(["board_list", "read"]),
      }),
    ).toEqual(["business_manager", "research_worker"]);
  });

  it("有没有没保存的:提示词或工具勾选,任一改过就算;都没改不算", () => {
    expect(hasUnsavedChanges(VIEW, {}, {})).toBe(false);
    expect(hasUnsavedChanges(VIEW, { "collaboration.ask": "改过的" }, {})).toBe(true);
    expect(hasUnsavedChanges(VIEW, {}, { business_manager: new Set(["ask_client"]) })).toBe(true);
    expect(hasUnsavedChanges(VIEW, { "business_manager.core": CONTENT_OF("business_manager.core") }, { research_worker: new Set(["board_list"]) })).toBe(false);
  });
});

// ── ② 那一条提示 ────────────────────────────────────────────────

describe("② 被拦下之后出一条提示(与设置页同一条)", () => {
  const noop = vi.fn();
  const bar = (blocked: boolean): string =>
    renderToStaticMarkup(createElement(LeaveBar, { blocked, stay: noop, discard: noop, discardAndLeave: noop }));

  it("没被拦下 ⇒ 什么都不画(各处编辑器自己标着「未保存」,不再立一条)", () => {
    expect(bar(false)).toBe("");
  });

  it("被拦下 ⇒ 说清为什么没跳,给出「继续编辑 / 放弃修改并离开」;没有一颗总的「保存」", () => {
    const html = bar(true);
    expect(visible(html)).toContain("刚才没有跳转 —— 这里有未保存的修改");
    expect(html).toContain("继续编辑");
    expect(html).toContain("放弃修改并离开");
    // 角色配置页没有「一个总的保存」(每份提示词、每个角色的工具清单各有各的保存按钮)——
    // 摆一颗出来是装饰:点了什么都保存不了。
    expect(html, "没有总的保存却摆了一颗「保存」").not.toMatch(/>保存<\/button>/);
    expect(html).not.toContain("放弃修改</button>");
    // 整页滚动的长页面:贴着底边跟着滚动(不是浮在撑满的页卡底边)
    expect(html).toMatch(/<div class="ss-savebar ss-savebar-sticky"/);
    expect(html).toContain('data-mode="blocked"');
  });
});

// ── ③ 源码:守卫只有一处实现,三个编辑面都接在它上面 ─────────────────

describe("③ 守卫只有一处(`useLeaveGuard`),三个编辑面都调它", () => {
  it("登记守卫 / 关标签页那一问,整个 web/src 里只有 leaveGuard.ts 一处", () => {
    const files = allSources();
    expect(files.length).toBeGreaterThan(50); // 仪器自检:真扫到了东西
    expect(files.filter((f) => /\bsetLeaveGuard\(/.test(source(f.slice(WEB_SRC.length + 1))))).toEqual([
      join(WEB_SRC, "app/leaveGuard.ts"),
    ]);
    expect(files.filter((f) => /beforeunload/.test(source(f.slice(WEB_SRC.length + 1))))).toEqual([
      join(WEB_SRC, "app/leaveGuard.ts"),
    ]);
  });

  it("钩子:只在改过之后登记;同一页里的导航放行(读最新的 `inPage`);拦下时记去处;`release` 先撤守卫再交还去处", () => {
    const hook = source("app/leaveGuard.ts");
    expect(hook).toMatch(/if \(!dirty\) \{\s*setLeaveGuard\(null\);\s*setBlocked\(false\);\s*return;/);
    expect(hook).toContain("if (inPageRef.current(target)) return true;");
    expect(hook).toContain("inPageRef.current = inPage;");
    expect(hook).toMatch(/pendingRef\.current = target;\s*setBlocked\(true\);\s*return false;/);
    expect(hook).toMatch(/if \(!dirty\) return;\s*const ask = \(e: BeforeUnloadEvent\)/);
    expect(hook).toContain('window.addEventListener("beforeunload", ask)');
    // 留下:只清「被拦下」,守卫还在(还没保存)
    expect(hook).toMatch(/const stay = useCallback\(\(\): void => \{\s*pendingRef\.current = null;\s*setBlocked\(false\);/);
    // 放弃并离开 / 保存并离开:先撤守卫再换页(守卫此刻还登记着,不撤会被自己拦下)
    expect(hook).toMatch(/setBlocked\(false\);\s*setLeaveGuard\(null\);\s*return target;/);
  });

  it("工作台:给了 `inPage` 才登记守卫(没人画提示条的调用方不许登记);放弃 = 两种草稿一起回到保存着的那一份", () => {
    const ws = source("components/harness/useHarnessWorkspace.ts");
    expect(ws).toContain("dirty: unsaved && inPage !== undefined,");
    expect(ws).toContain("inPage: inPage ?? NEVER_IN_PAGE,");
    expect(ws).toMatch(/const discardAll = useCallback\(\(\): void => \{\s*setToolChecks\(\{\}\);/);
    expect(ws).toContain("if (v !== null) setDrafts(draftsOf(v));");
    expect(ws).toMatch(/const target = release\(\);\s*discardAll\(\);\s*if \(target !== null\) navigate\(target\);/);
    // 换页用的 `navigate` 由调用方递进来:这里不自己再建一份路由(每多一份,后退被拦下时就多压一条历史)
    expect(ws).not.toContain("useAppLocation(");
    expect(ws, "「有没有没保存的」必须走那一份判据").toContain("const unsaved = view !== null && hasUnsavedChanges(view, drafts, toolChecks);");
  });

  it("工作台:每次挂载只取一次数,没读者时不取(再取一次会把没保存的草稿冲掉)", () => {
    const ws = source("components/harness/useHarnessWorkspace.ts");
    expect(ws).toContain("if (!enabled || loadedRef.current) return;");
    expect(ws).toMatch(/loadedRef\.current = true;\s*setView\(v\);/);
    expect(ws).toContain("const enabled = options?.enabled ?? true;");
  });

  it("角色配置页:换角色放行(草稿都在工作台里);提示条是这一页的最后一个子元素", () => {
    const page = source("features/harness/HarnessManagePage.tsx");
    expect(page).toContain('useHarnessWorkspace({ inPage: (target) => target.route === "harness" })');
    expect(page).toContain("toolChecks={ws.toolChecks}");
    expect(page).toContain("onToolCheck={ws.onToolCheck}");
    // 勾选要能写回工作台:编辑器报上来的新勾选经这一行交给工作台(少了它,点了勾选框什么都不会变)
    expect(page).toContain("onCheckedChange={(next) => onToolCheck(role.role, next)}");
    expect(page).toContain("checked={toolChecks[role.role] ?? toolBaselineOf(role)}");
    expect(page, "被拦下却没画提示 = 静默卡死").toContain("<LeaveBar");
    expect(page).toContain("blocked={ws.blocked}");
    expect(page).toContain("discardAndLeave={() => ws.discardAndLeave(navigate)}");
    // 「最后一个子元素」要逐字钉到根节点的收尾上:只比「在 DataState 之后」的话,它后面再挂一个别的元素也照样过。
    expect(
      page.endsWith(lastChildTail("discardAndLeave={() => ws.discardAndLeave(navigate)}")),
      "提示条要是这一页的最后一个子元素(贴着底边跟着滚动)—— 它收尾之后只能是根节点的收尾",
    ).toBe(true);
  });

  it("成员页:工作台由页面持有(卡会换角色、会卸载);换成员 / 收起成员放行;没点开成员不取数;提示条在页面最末", () => {
    const members = source("features/members/MembersSection.tsx");
    expect(members).toContain("enabled: selected !== null,");
    expect(members).toContain('t.route === "projects" &&');
    expect(members).toContain('paramOf(t, "project") === projectId &&');
    expect(members).toContain('paramOf(t, "section") === "members" &&');
    expect(members).toContain("members.data.some((m) => m.id === paramOf(t, \"member\"))");
    expect(members).toContain("ws={harnessWs}");
    expect(members, "保存之后页签角标要跟上(revision 接在工作台上)").toContain("onApplied: () => setHarnessRevision((r) => r + 1)");
    expect(members).toContain("blocked={harnessWs.blocked}");
    expect(members).toContain("discardAndLeave={() => harnessWs.discardAndLeave(navigate)}");
    expect(
      members.endsWith(lastChildTail("discardAndLeave={() => harnessWs.discardAndLeave(navigate)}")),
      "提示条在页面最末,不在卡里 —— 它收尾之后只能是根节点的收尾",
    ).toBe(true);
    // 卡自己不再建工作台(建了就是第二份草稿,卡一卸载就丢)
    const card = source("components/members/RoleHarness.tsx");
    expect(card).not.toMatch(/useHarnessWorkspace\(/);
    expect(card).toContain("ws: HarnessWorkspace;");
    expect(card).toContain("drafts={ws.drafts}");
  });

  it("设置页也迁到了同一个钩子上(行为不变:同一页里切分段放行,保存并离开 / 放弃并离开都走 `release`)", () => {
    const panel = source("components/settings/SettingsPanel.tsx");
    expect(panel).toContain('useLeaveGuard({ dirty, inPage: (target) => target.route === "settings" })');
    expect(panel, "保存并离开 + 放弃并离开,两处都从钩子拿去处").toMatch(/const target = guard\.release\(\);/g);
    expect(panel.match(/const target = guard\.release\(\);/g)).toHaveLength(2);
    expect(panel).toContain("onStay={guard.stay}");
    expect(panel).toContain("if (target !== null) navigate(target);");
  });
});
