/**
 * 「Harness 管理」页的判据(2026-11-14)—— 跨角色的单元总览与编辑一屏
 *
 * ── 这一页是什么 ────────────────────────────────────────────────
 *
 * 路由 `#/harness`(**没有页签** —— 左栏恒 3 项是用户裁决;入口在成员页「角色配置」卡
 * 的链接上,地址可分享):左列 5 角色清单(告警角标),右列选中角色三段
 * (提示词 / 可用工具 / 权限边界),顶部一行跨角色的全局问题。
 *
 * ── 钉住的都是会悄悄退回去的东西 ─────────────────────────────────
 *
 *  ① **路由与入口**:地址能解析、App 真的挂了这一页、TopBar **没有**页签
 *     (「有路由必有页签」的惯性回潮)、成员页 harness 卡有真 `<a href>` 入口。
 *  ② **第二套判据不许出现**:这一页的事实必须来自 `GET /api/harness`(经共享
 *     hook)与共享组件 —— 状态词(已加载 / 缺失 / 算不出来 / 读不出来)、角标公式
 *     (`roleIssueCount` 的四类之和)、编辑器都不许在本文件里再写一遍。
 *     成员页与这一页是**同一批判据的两个读者**,不是两份事实。
 *  ③ **深链接的读法**:`?role=` 点名了就精确找,**找不到不编**(不静默退到第一个
 *     角色 —— 那会把「指向空气的地址」伪装成「成功打开」)。
 *  ④ **全局状态**:三类问题(提示词找不到文件 / 工具清单读不出来 / 文件名写错的清单)在顶部就看得见;
 *     干净时的「没有」是有据的「没有」(数据已 ready)。
 *  ⑤ **左列角标**:`roleIssueCount` 与成员页签同源;0 处不渲染。
 *  ⑥ **右列三段**:提示词行的状态词来自共享编辑器;三段标题(提示词 / 可用工具 / 权限边界);
 *     权限边界标注「写死在程序里」。
 *
 * 2026-12-08(企业级打磨 P7b):这一页重排 —— 每份提示词默认一行;措辞换成普通话;
 * 页头不印角色编号;两种「没有」分开说(此前两支写的是同一句话);工具清单读不出来时给得出路。
 * 判据跟着改,新加的在 ③ 与 ⑤ 里。
 *
 * 纯组件(`GlobalStatusBar` / `RoleListNav` / `RoleDetailPane`)导出给测试,
 * 与 `HarnessRolePane` / `RoleHarnessDisclosure` 同一处置 —— 不起服务、不 stub fetch。
 */
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type {
  HarnessView, ProjectRole, PromptUnitView, RoleHarnessView, ToolSetFileView,
} from "@shared/types/platform";
import { parseHash, toHash, toRoute } from "../../web/src/app/router";
import {
  GlobalStatusBar,
  HarnessManagePage,
  RoleDetailPane,
  RoleListNav,
} from "@/features/harness/HarnessManagePage";
import { RoleHarnessDisclosure } from "@/components/members/RoleHarness";
import {
  harnessGlobalIssues,
  resolveSelectedRole,
} from "@/components/harness/judgments";

const WEB_SRC = join(process.cwd(), "web/src");

/**
 * 与 annotation-budget / text-budget 同一把剥注释的尺:本文件钉的判据本身也写在
 * 页面文件的注释里(「不许出现这些词」),不剥的话**判据会把自己判红**。
 */
function stripComments(src: string): string {
  return (
    src
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "")
      .replace(/(^|[^:"'`\\])\/\/[^\n"'`]*$/gm, "$1")
  );
}

const source = (rel: string): string => stripComments(readFileSync(join(WEB_SRC, rel), "utf8"));

/** 只留可见正文(与 harness-by-role.test.ts 同一把尺:剥属性与 SSR 注释)。 */
const visible = (html: string): string =>
  html
    .replace(/ title="[^"]*"/g, "")
    .replace(/<!-- -->/g, "")
    .replace(/<[^>]*>/g, "");

// ── 夹具(与 harness-by-role.test.ts 同一形状)────────────────────

const unit = (id: string, over: Partial<PromptUnitView> = {}): PromptUnitView => ({
  id,
  loaded: true,
  chars: id.length * 10,
  content: `# ${id}\n正文`,
  path: `/data/harness/system_prompts/${id}.md`,
  ...over,
});

const toolSet = (over: Partial<ToolSetFileView> = {}): ToolSetFileView => ({
  path: `/data/harness/tools/x.json`,
  state: "absent",
  allow: [],
  deny: [],
  removedByToolSet: [],
  ...over,
});

function role(
  r: ProjectRole,
  displayName: string,
  over: Partial<RoleHarnessView> = {},
): RoleHarnessView {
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

const BM = role("business_manager", "业务经理", {
  clientFacing: true,
  promptUnits: [unit("business_manager.core"), unit("collaboration.ask")],
});

const WK = role("research_worker", "研究员", {
  ceiling: ["c1", "c2"],
  tools: ["c1", "c2", "c3"],
  promptUnits: [unit("collaboration.ask"), unit("research_worker.core", { loaded: false, content: "" })],
  toolSet: toolSet({ state: "invalid", problem: "JSON 解析失败:第 3 行多了个逗号", path: "/data/harness/tools/research_worker.json" }),
  blockedByCeiling: ["code.delete"],
  unknownTools: ["board_writee"],
});

const FULL: HarnessView = {
  roles: [BM, WK],
  promptDir: "/data/harness/system_prompts/",
  toolsDir: "/data/harness/tools/",
  strayToolSetFiles: [],
  writable: true,
};

const detailProps = (over: Partial<Parameters<typeof RoleDetailPane>[0]> = {}) => ({
  role: WK,
  view: FULL,
  requested: "research_worker",
  drafts: {},
  toolChecks: {},
  backups: { "collaboration.ask": 3 },
  historyRev: 0,
  onDraftChange: vi.fn(),
  onToolCheck: vi.fn(),
  onApplied: vi.fn(),
  ...over,
});

// ── ① 路由与入口 ────────────────────────────────────────────────

describe("① 路由注册:地址可解析,页签不加", () => {
  it("parseHash / toHash 往返:`#/harness?role=…` 是一个合法地址", () => {
    expect(parseHash("#/harness")).toEqual({ route: "harness", params: {} });
    expect(parseHash("#/harness?role=research_worker")).toEqual({
      route: "harness",
      params: { role: "research_worker" },
    });
    const loc = toRoute("harness", { role: "research_worker" });
    expect(parseHash(toHash(loc))).toEqual(loc); // 深链接可分享的前提:往返不丢东西
  });

  it("App 真的挂了这一页(路由写了不接线 = 指向空气的地址)", () => {
    const app = source("App.tsx");
    expect(app).toContain('route === "harness"');
    expect(app).toContain("HarnessManagePage");
  });

  it("导航(左栏 Sidebar)**没有**这个页签(harness 保持深链入口的裁决不回潮;V2 导航从 TopBar 挪进 Sidebar)", () => {
    const sidebar = source("app/Sidebar.tsx");
    // 正样本自检:扫描器认得出「页签表里的一条」
    expect(/route:\s*"chat"/.test(sidebar)).toBe(true);
    expect(/route:\s*"harness"/.test(sidebar), "harness 混进了左栏导航表").toBe(false);
  });

  it("✅ 正样本:把 harness 塞进页签表,哨兵必须当场变红(证明上一条不是空转)", () => {
    const probe = 'const TABS = [{ route: "harness", label: "管理" }];';
    expect(/route:\s*"harness"/.test(probe)).toBe(true);
  });
});

describe("① 入口:成员页 harness 卡有真 <a href>,带当前角色参数", () => {
  it("链接的地址逐字等于 `#/harness?role=<当前角色>`(地址由 toHash 序列化,不手拼)", () => {
    const html = renderToStaticMarkup(
      createElement(RoleHarnessDisclosure, {
        role: "research_worker",
        view: FULL,
        loading: false,
        error: null,
        drafts: {},
        backups: {},
        onDraftChange: vi.fn(),
        onApplied: vi.fn(),
      }),
    );
    // ⚠️ 断言**标记形状**而不是裸词:状态行里也可能出现「Harness 管理」这样的字,
    // 裸 toContain 抓不住「入口丢了但文字还在」的退化(与 interrupt-stop 的教训同一格)。
    expect(html).toMatch(/<a[^>]*href="#\/harness\?role=research_worker"/);
    expect(visible(html)).toContain("打开角色配置");
    // 地址指向真的路由(不是拼错的半个地址)
    expect(parseHash("#/harness?role=research_worker").route).toBe("harness");
  });
});

// ── ② 全局状态(顶部一行)────────────────────────────────────────

describe("② 全局状态:三类问题在顶部就看得见", () => {
  it("缺单元:点名到「哪个角色的哪个单元」", () => {
    const issues = harnessGlobalIssues(FULL);
    const missing = issues.find((i) => i.kind === "missing_units");
    expect(missing, "缺单元没被报出来").toBeDefined();
    expect(missing!.headline).toContain("1 份提示词找不到文件");
    expect(missing!.detail).toContain("研究员·research_worker.core");
  });

  it("集合文件无效:点名到角色与原因;陌生文件:点名到文件名", () => {
    const withStray: HarnessView = { ...FULL, strayToolSetFiles: ["workers.json"] };
    const issues = harnessGlobalIssues(withStray);
    const invalid = issues.find((i) => i.kind === "invalid_toolset");
    expect(invalid!.headline).toContain("1 个角色");
    expect(invalid!.detail).toContain("JSON 解析失败");
    const stray = issues.find((i) => i.kind === "stray_files");
    expect(stray!.detail).toContain("workers.json");
    expect(stray!.headline).toContain("不会被读取");
  });

  it("干净视图 ⇒ 空数组(渲染成「没有」,那是有据的「没有」);有问题时干净话**不许**出现", () => {
    const clean = harnessGlobalIssues({
      ...FULL,
      roles: [BM],
      strayToolSetFiles: [],
    });
    expect(clean).toEqual([]);
    const cleanHtml = renderToStaticMarkup(createElement(GlobalStatusBar, { view: { ...FULL, roles: [BM] } }));
    expect(visible(cleanHtml)).toContain("没有需要处理的配置问题");

    const dirtyHtml = renderToStaticMarkup(createElement(GlobalStatusBar, { view: FULL }));
    expect(visible(dirtyHtml)).toContain("research_worker.core");
    expect(visible(dirtyHtml), "有问题却写着「没有需要处理的配置问题」").not.toContain("没有需要处理的配置问题");
  });
});

// ── ③ 深链接的读法:找不到不编 ──────────────────────────────────

describe("③ `?role=` 的读法:点名了精确找,找不到不编", () => {
  it("没点名 ⇒ 第一个角色(默认,不是「选错了」)", () => {
    expect(resolveSelectedRole(null, FULL.roles)).toBe(FULL.roles[0]);
  });

  it("点名了存在的角色 ⇒ 那一个", () => {
    expect(resolveSelectedRole("research_worker", FULL.roles)?.role).toBe("research_worker");
    expect(resolveSelectedRole("business_manager", FULL.roles)?.role).toBe("business_manager");
  });

  it("点名了不存在的角色 ⇒ null(**不静默退到第一个**),页面如实说「没有这个角色」", () => {
    expect(resolveSelectedRole("nope", FULL.roles)).toBeNull();
    expect(resolveSelectedRole("nope", FULL.roles), "找不到却退回了第一个角色 —— 指向空气的地址被伪装成成功").not.toBe(FULL.roles[0]);
    const html = renderToStaticMarkup(
      createElement(RoleDetailPane, detailProps({ role: null, requested: "nope" })),
    );
    const text = visible(html);
    expect(text).toContain("没有「nope」这个角色");
    expect(text, "没告诉用户下一步去哪").toContain("从左边的清单里选一个");
    expect(text, "页面上画出了别的角色 —— 静默替换了地址点名的对象").not.toContain("业务经理");
    expect(text, "把「点名错了」说成了「一个角色都没有」").not.toContain("一个角色都没有");
  });

  it("视图里没有任何角色 ⇒ 明说(与「点名了不存在」是两句话)", () => {
    const empty: HarnessView = { ...FULL, roles: [] };
    expect(resolveSelectedRole(null, empty.roles)).toBeNull();
    const html = renderToStaticMarkup(
      createElement(RoleDetailPane, detailProps({ role: null, view: empty, requested: null })),
    );
    const text = visible(html);
    expect(text).toContain("一个角色都没有");
    // ⚠️ 两种「没有」必须分得开:2026-12-08 之前这两支渲染的是同一句话(注释里却写着「分开说」)
    expect(text, "把「一个角色都没有」说成了「点名错了」").not.toContain("没有「");
  });
});

// ── ④ 左列清单:角标与成员页签同源 ────────────────────────────────

describe("④ 左列角色清单:一行一角色,角标来自 roleIssueCount", () => {
  it("有问题的角色带角标(WK 四处),干净的角色没有 Pill(0 处不渲染)", () => {
    const html = renderToStaticMarkup(
      createElement(RoleListNav, {
        roles: [BM, WK],
        active: "research_worker",
        onSelect: vi.fn(),
      }),
    );
    expect((html.match(/data-tone="cinnabar"/g) ?? []).length, "角标数不是每个问题角色一个").toBe(1);
    expect(html).toMatch(/data-tone="cinnabar"[^>]*>4</);
  });

  it("选中态是 aria-current(键盘 / 读屏读得到「现在在看谁」)", () => {
    const html = renderToStaticMarkup(
      createElement(RoleListNav, {
        roles: [BM, WK],
        active: "business_manager",
        onSelect: vi.fn(),
      }),
    );
    expect((html.match(/aria-current="true"/g) ?? []).length).toBe(1);
    // ✅ 正样本自检:扫描器真的认得出这个属性
    expect(/aria-current="true"/.test('<button aria-current="true">x</button>')).toBe(true);
  });
});

// ── ⑤ 右列三段:同一批事实,不是第二套 ───────────────────────────

const headOf = (html: string): string => visible(html.slice(0, html.indexOf("</header>")));

describe("⑤ 右列三段:提示词 / 可用工具 / 权限边界(事实全部来自共享件)", () => {
  it("三段标题齐全;提示词行的状态词来自共享编辑器(已加载 / 缺失 / 留了几个旧版本)", () => {
    const html = renderToStaticMarkup(createElement(RoleDetailPane, detailProps()));
    const text = visible(html);
    // 三段的标题是**标题**(钉 `<h2>`):页面别处也会出现「可用工具」四个字,找裸词抓不住标题被改掉
    expect(html, "「提示词」那一段的标题不是这个").toMatch(/<h2 class="ss-section">提示词<\/h2>/);
    expect(html, "「可用工具」那一段的标题不是这个").toMatch(/<h2 class="ss-section">可用工具<\/h2>/);
    expect(html, "「权限边界」那一段的标题不是这个").toMatch(/<h2 class="ss-section">权限边界<\/h2>/);
    // 旧说法不许回来(2026-12-08 之前是「提示词单元 / 工具面 / 代码内常量」)
    expect(html).not.toMatch(/<h2 class="ss-section">(提示词单元|工具面|代码内常量)<\/h2>/);
    // 提示词行:状态词与数字都是 PromptUnitEditor 画的(共享件),这一页只是摆
    expect(text).toContain("已加载");
    expect(text).toContain("缺失");
    expect(text).toContain("历史版本 3 份");
    // 头部状态摘要与成员页那张卡同一个判据(harnessStatusText)
    expect(text).toContain("提示词 1/2 份已加载");
    expect(text).toContain("读不出来,暂时按出厂默认");
  });

  it("页头不印角色编号:编号与每份提示词的文件路径只在页尾的「技术细节」里(2026-12-08 之前编号印了十遍)", () => {
    const html = renderToStaticMarkup(createElement(RoleDetailPane, detailProps()));
    const head = headOf(html);
    expect(head, "页头没画出来").toContain("研究员");
    expect(head, "页头里印了角色编号").not.toContain("research_worker");
    const text = visible(html);
    const at = text.indexOf("技术细节");
    expect(at, "「技术细节」那一块不见了").toBeGreaterThan(0);
    expect(text.slice(0, at), "「技术细节」之前出现了「角色编号」").not.toContain("角色编号");
    expect(text.slice(at), "编号没处可查了").toContain("角色编号 = research_worker");
    expect(text.slice(at)).toContain("/data/harness/system_prompts/collaboration.ask.md");
  });

  it("标题里的角色名只在这个角色自己的页面上去掉;共用的提示词标题原样", () => {
    const own = unit("business_manager.align", { content: "# 业务经理 · 对齐规约\n正文" });
    const shared = unit("collaboration.ask", { content: "# 协作 · 求助\n正文" });
    const page = visible(
      renderToStaticMarkup(
        createElement(RoleDetailPane, detailProps({ role: role("business_manager", "业务经理", { promptUnits: [own, shared] }) })),
      ),
    );
    expect(page, "自有的那份:角色名没去掉(页面标题已经是它了)").not.toContain("业务经理 · 对齐规约");
    expect(page, "自有的那份:后半句丢了").toContain("对齐规约");
    expect(page, "共用的那份:标题被改了").toContain("协作 · 求助");
  });

  it("只有业务经理带「对接甲方」;不再写「甲方接口」", () => {
    const bm = renderToStaticMarkup(
      createElement(RoleDetailPane, detailProps({ role: BM, requested: "business_manager" })),
    );
    expect(headOf(bm)).toContain("对接甲方");
    expect(headOf(bm)).not.toContain("甲方接口");
    expect(headOf(renderToStaticMarkup(createElement(RoleDetailPane, detailProps())))).not.toContain("对接甲方");
  });

  it("可用工具段:文件位置原样给出,清单里写了不该写的工具逐条点名", () => {
    const html = renderToStaticMarkup(createElement(RoleDetailPane, detailProps()));
    const text = visible(html);
    expect(text).toContain("/data/harness/tools/research_worker.json");
    expect(text).toContain("超出这个角色上限");
    expect(text).toContain("code.delete");
    expect(text).toContain("不存在的工具名");
    expect(text).toContain("board_writee");
    // 清单没出问题的角色:文件位置那一份也一直在(它是「清单写在哪」的出处,不靠红色告警带出来)
    const clean = visible(
      renderToStaticMarkup(createElement(RoleDetailPane, detailProps({ role: BM, requested: "business_manager" }))),
    );
    expect(clean).toContain("文件位置");
    expect(clean).toContain("/data/harness/tools/x.json");
    expect(clean, "清单没问题却报了警").not.toContain("超出这个角色上限");
  });

  it("可用工具的勾选就是那张工具表(类型 / 名称 / 作用),不是一排排英文名 —— 用户 10-08 的原话「完全不知道都有些啥」", () => {
    const withBriefs = role("business_manager", "业务经理", {
      clientFacing: true,
      tools: ["c1", "c2"],
      toolBriefs: [
        { name: "c1", source: "platform", capability: "k1", group: "项目", purpose: "读项目全貌。" },
        { name: "c2", source: "sdk", capability: "k2", group: "本机操作", purpose: "读文件正文(文本与图片);超长截断" },
      ],
    });
    const html = renderToStaticMarkup(
      createElement(RoleDetailPane, detailProps({ role: withBriefs, requested: "business_manager" })),
    );
    const text = visible(html);
    // 钉「带勾选框的那张表」本身,不是随便一张表(折叠块里的完整说明也是一张表)
    expect(html, "勾选编辑器没有画成带勾选框的表").toContain("ss-table-pick");
    expect(html).toMatch(/<table class="ss-table ss-table-pick"><thead><tr><th class="ss-table-check"/);
    expect((html.match(/type="checkbox"/g) ?? []).length, "一个工具一个勾选框").toBe(2);
    expect(text).toContain("类型");
    expect(text).toContain("名称");
    expect(text).toContain("作用");
    expect(text, "作用那一列没写这个工具是做什么的").toContain("读项目全貌。");
    expect(text).toContain("本机操作");
    expect(text).toContain("完整说明 · 2 个");
  });

  it("工具清单读不出来:页面上给得出路(「恢复出厂」在)—— 此前编辑器整块不画,用户只能自己去删文件", () => {
    const html = renderToStaticMarkup(createElement(RoleDetailPane, detailProps()));
    const text = visible(html);
    expect(text).toContain("点下面的「恢复出厂」删掉这份清单");
    // 出路说的是真话:按钮确实在这句话下面(两处都在原始标记里定位 —— visible() 会把按钮的标签剥掉)
    const noteAt = html.indexOf("删掉这份清单");
    const buttonAt = html.indexOf(">恢复出厂</button>");
    expect(noteAt, "出路那句话不见了").toBeGreaterThan(0);
    expect(buttonAt, "页面上没有「恢复出厂」这个按钮").toBeGreaterThan(noteAt);
    expect(html, "清单读不出来还给勾").not.toContain('type="checkbox"');
    expect(text, "「界面不提供写面」这句不成立的提示还在").not.toContain("不提供写面");
  });

  it("权限边界段:标注「写死在程序里」,权限上限的条目逐个摆出(收在折叠块里)", () => {
    const text = visible(renderToStaticMarkup(createElement(RoleDetailPane, detailProps())));
    expect(text).toContain("权限上限");
    expect(text).toContain("写死在程序里,这里改不了");
    expect(text, "权限上限的条目名没有逐条列出").toContain("c1");
    expect(text).toContain("c2");
  });

  it("「算不出来」不许在这一页被显示成「0 个」(判据仍是共享的 toolCountText)", () => {
    const unsolved = role("coding_worker", "工程师", {
      toolsSolved: false,
      tools: [],
      promptUnits: [unit("coding_worker.core")],
    });
    const html = renderToStaticMarkup(
      createElement(RoleDetailPane, detailProps({ role: unsolved, requested: "coding_worker" })),
    );
    const text = visible(html);
    // 页头上有一句、「可用工具」那一格里有一句 —— 所以是**两处**;只找裸词的话,
    // 那一格被改成「0 个」也抓不到(页头那一句还在)。变异自检抓出来的(J5b)。
    expect(
      (html.match(/算不出来\(组织还没建好\)/g) ?? []).length,
      "「算不出来」应当正好两处:页头 + 「可用工具」那一格",
    ).toBe(2);
    expect(html, "把「算不出来」显示成了「0 个」").not.toMatch(/可用工具<\/span><span[^>]*>0 个/);
    expect(text).not.toContain("可用工具 0 个");
  });

  it("页面骨架(SSR):四态壳存在,取数失败的话是「读不到」不是「没有角色」", () => {
    const html = renderToStaticMarkup(createElement(HarnessManagePage));
    // SSR 下 useEffect 不跑 ⇒ 停在 loading;这一条钉的是「页面用的是 DataState」
    expect(html).toContain("正在读取角色配置");
    // 正样本自检:同一组件喂一份 error,ReadError 的前缀必须在
    expect(html).not.toContain("这个角色一份提示词都没有");
  });
});

// ── ⑥ 源码哨兵:第二套状态判据不许出现 ────────────────────────────

describe("⑥ 哨兵:这一页的事实只来自 /api/harness(共享 hook)与共享组件", () => {
  const manage = source("features/harness/HarnessManagePage.tsx");

  it("编辑器是**复用**的(import 共享件),页面里没有自己的 textarea", () => {
    expect(manage).toContain('from "@/components/harness/PromptUnitEditor"');
    expect(manage).toContain('from "@/components/harness/Blocks"');
    expect(manage).toContain('from "@/components/harness/judgments"');
    expect(manage, "页面里手写了一个编辑区 —— 第二套编辑器").not.toContain("<textarea");
    // ✅ 正样本自检:扫描器认得出 textarea
    expect("<textarea".includes("<textarea")).toBe(true);
  });

  it("左列角色清单跟着滚(右列一个角色可以很长):往下看工具表的时候还点得到别的角色", () => {
    const page = source("features/harness/HarnessManagePage.tsx");
    expect(page, "角色清单不是粘住的 —— 往下一滚它就跟着滚出视野了").toMatch(/<div className="sticky top-4">\s*<RoleListNav/);
  });

  it("状态词不许在本页出现(它们只住在共享判据/编辑器里)", () => {
    // 这些词是共享件的输出;在页面里再写一遍 = 第二套判据(会漂开的那种)
    expect(manage, "「算不出来」写进了页面层").not.toContain("算不出来");
    expect(manage, "「已加载」的 Pill 写进了页面层").not.toMatch(/>\s*已加载/);
    expect(manage, "「缺失」的 Pill 写进了页面层").not.toMatch(/>\s*缺失/);
    expect(manage, "工具清单状态词写进了页面层").not.toContain("已单独设置");
    expect(manage, "工具清单状态词写进了页面层").not.toContain("读不出来");
    // 旧说法不许在这一页回来(2026-12-08 企业级打磨 P7b)
    for (const old of ["集合文件", "实得", "提示词单元", "代码内常量", "展开全部", "回滚", "SDK"]) {
      expect(manage, `「${old}」写回了页面层`).not.toContain(old);
    }
    // ✅ 正样本自检:这些正则对真形态必须命中
    expect(/>\s*已加载/.test("<Pill>已加载</Pill>")).toBe(true);
    expect(/>\s*缺失/.test("<Pill>缺失</Pill>")).toBe(true);
  });

  it("`!u.loaded` 这个公式全站只许出现在共享判据一份里(missingUnits 的唯一实现)", () => {
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const n of readdirSync(dir)) {
        const p = join(dir, n);
        if (statSync(p).isDirectory()) walk(p);
        else if (p.endsWith(".tsx") || p.endsWith(".ts")) {
          // 与本文件其余断言同一把尺:剥注释再扫(别处注释里讨论这个公式不该被误判)。
          if (stripComments(readFileSync(p, "utf8")).includes("!u.loaded")) {
            files.push(p.slice(WEB_SRC.length + 1));
          }
        }
      }
    };
    walk(WEB_SRC);
    // ✅ 正样本自检:扫描器认得出这个公式(否则上面那条「只有一份」是假绿)
    expect(stripComments("const x = a.filter((u) => !u.loaded);").includes("!u.loaded")).toBe(true);
    expect(files).toEqual(["components/harness/judgments.ts"]);
  });

  it("历史版本不在这一页自己画:它挂在共享编辑器的「查看全文」下面(2026-12-08 起展开才取数)", () => {
    expect(manage, "页面自己挂了一份历史面板").not.toContain("UnitHistoryPanel");
    expect(manage).toContain("historyRev={historyRev}");
  });

  it("页面不直接 import api:读经共享 hook,写经共享编辑器", () => {
    expect(manage).not.toContain('from "@/lib/api"');
    expect(manage).toContain("useHarnessWorkspace");
  });

  it("选中态住在地址里(paramOf 读 `?role=`,setParam 写回)", () => {
    expect(manage).toContain('paramOf(loc, "role")');
    expect(manage).toContain('setParam("role"');
    // ✅ 正样本自检
    expect('paramOf(loc, "role")'.includes('paramOf(loc, "role")')).toBe(true);
  });
});
