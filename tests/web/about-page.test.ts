/**
 * 「关于」页 —— 说明书的三张表,以及它与页签的边界
 *
 * ── 它盯的是什么 ────────────────────────────────────────────────────
 *
 * 第一刀把 27 处悬停解释收进 `lib/glossary.ts`(页面上不再有长注解),于是解释
 * **必须有一个查得到的地方**,否则「删注释」就变成了「删信息」。这一页是那地方。
 *
 * 三条判据,每条都是「看起来正常但其实空了」的那种失败:
 *
 *   ① **条目全渲染** —— `GLOSSARY` 的键是闭合联合,少渲染一条**不会报错**,
 *      只是用户永远读不到它。所以逐条比对,不是数个数。
 *   ② **没有空条目** —— `line / basis / source` 任一为空 ⇒ 屏幕上出现一行空白,
 *      而空白在 chrome 里与「这页坏了」长得一样。
 *   ③ **「关于」不是第四个页签** —— 导航恒 3 项(`AGENTS.md` 那条判据:业务经理 / 项目 / 记忆)。
 *      它由顶栏末尾的 `?` 打开;哪天有人图省事把它塞进 `TABS`,导航就变成 4 项了。
 *
 * ⚠️ 源码扫描先剥注释:这几份文件里都有解释「为什么这么放」的注释,裸 grep 会
 * 命中注释里的反面教材(交付物 iframe 那条判据吃过这个亏:报 3 处,剥完是 0)。
 */
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AboutPage } from "../../web/src/features/about/AboutPage";
import { GLOSSARY, KNOWN_GAPS } from "../../web/src/lib/glossary";
import type { GlossaryId } from "../../web/src/lib/glossary";

const WEB_SRC = join(process.cwd(), "web/src");
const readWebSrc = (rel: string): string => readFileSync(join(WEB_SRC, rel), "utf8");
const stripComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const source = (rel: string): string => stripComments(readWebSrc(rel));

const html = (): string => renderToStaticMarkup(createElement(AboutPage));
const IDS = Object.keys(GLOSSARY) as GlossaryId[];

describe("关于页 · 词汇表全渲染", () => {
  it("每一条 `line` 都在页面上(逐条比对,不是数个数)", () => {
    const s = html();
    for (const id of IDS) expect(s, `缺 ${id}`).toContain(GLOSSARY[id].line);
  });

  it("每一条 `basis` 与 `id` 也在(`?` 点开看到的是同一份数据)", () => {
    const s = html();
    for (const id of IDS) {
      expect(s).toContain(id);
      // basis 里有 `<` / `>` 的会被转义,只验前 12 个字符这一段足够定位
      expect(s).toContain(GLOSSARY[id].basis.slice(0, 12));
    }
  });

  it("**没有空条目** —— 空的行在界面上等于「这页坏了」", () => {
    for (const id of IDS) {
      expect(GLOSSARY[id].line.trim(), id).not.toBe("");
      expect(GLOSSARY[id].basis.trim(), id).not.toBe("");
      expect(GLOSSARY[id].source.trim(), id).not.toBe("");
    }
  });

  it("自检:上一次渲染**真的**进了 html(否则上面几条是恒真的)", () => {
    const s = html();
    expect(s).toContain("词汇表");
    expect(s).not.toContain("__不存在的条目__");
    // 负样本:一个真条目的 line 必须能在 html 里找到,改一个字符就找不到 ⇒ 比对有效
    const first = GLOSSARY[IDS[0]].line;
    expect(s).toContain(first);
    expect(s).not.toContain(`${first}__x`);
  });
});

describe("关于页 · 四态", () => {
  it("四支各有一行,**顺序即判据**(还没查过 / 读失败 / 读不到 / 拿到了)", () => {
    const s = html();
    for (const word of ["还没查过", "读失败", "查完了但读不到", "拿到了"]) {
      expect(s, `缺 ${word}`).toContain(word);
    }
    // 顺序 = 判据:先问「拿到了吗」,再问「为什么没拿到」
    expect(s.indexOf("还没查过")).toBeLessThan(s.indexOf("读失败"));
    expect(s.indexOf("读失败")).toBeLessThan(s.indexOf("查完了但读不到"));
    expect(s.indexOf("查完了但读不到")).toBeLessThan(s.indexOf("拿到了"));
  });

  it("四态指向的落点是真的(`DataState.tsx` 里确实有这个判别联合)", () => {
    const ds = source("components/ui/DataState.tsx");
    for (const kind of ["loading", "error", "unavailable", "ready"]) {
      expect(ds, `DataState 缺 ${kind}`).toContain(`kind: "${kind}"`);
    }
  });
});

describe("关于页 · 已知不实之处", () => {
  it("每一条的 `what` / `where` 都渲染出来(缺口写成清单,不留给读者猜)", () => {
    const s = html();
    for (const g of KNOWN_GAPS) {
      expect(s, `缺 ${g.what}`).toContain(g.what);
      expect(s, `缺落点:${g.what}`).toContain(g.where.slice(0, 12));
    }
  });

  it("**没有空条目** —— 一条空缺口比没有缺口更糟", () => {
    expect(KNOWN_GAPS.length).toBeGreaterThan(0);
    for (const g of KNOWN_GAPS) {
      expect(g.what.trim()).not.toBe("");
      expect(g.why.trim()).not.toBe("");
      expect(g.where.trim()).not.toBe("");
    }
  });

  it("不重复:同一个 `what` 只许出现一条", () => {
    const whats = KNOWN_GAPS.map((g) => g.what);
    expect(new Set(whats).size).toBe(whats.length);
  });
});

describe("接线 · 「关于」是 `?`,不是第七个页签", () => {
  it("TopBar 里有那个入口,且它走 `onRoute(\"about\")`", () => {
    const tb = source("components/shell/TopBar.tsx");
    expect(tb).toContain('onRoute("about")');
  });

  it("**左栏导航 `TABS` 恒 3 项(业务经理/项目/记忆),且里面没有 about/settings/artifacts/deliverables/works/members**", () => {
    // 判据变更记录(2026-11-21,V2 重做):导航从 TopBar 挪进左栏 Sidebar;
    // 项目恢复一级;设置退为顶栏图标。
    // 2026-11-21 用户裁决「工件是一等公民」:导航改 4 项,工作项与成员
    // **退到工件的内部上下文**(路由保留作深链过程视图,不占一级导航)。
    // 2026-11-29 用户裁决(041):导航 4 → 5 项 —— 用户原话「让我验收的东西,我都找不到在
    // 哪里……我们应该有一个专门的页面来展示项目交付物」⇒「交付物」回到一级,带非零的
    // 「待你验收」徽标。settings / about / works / members 照旧不在里面。
    // 2026-12-05(业务经理那条流,批 1.2):「对话」改名「业务经理」—— 业务经理独立于
    // 项目,与他的对话是一条跨项目的流,导航上那个入口就是他。项数不变。
    // 2026-12-05(领域模型重构批 1):导航 5 → 3 项 —— 用户原话「项目是有列表的,项目详情
    // 展开才会看到各个工件 交付物啥的」⇒ 工件与交付物成为**项目详情里的分段**,不再占一级;
    // 「待你验收」的落点 = 项目列表那一行上的徽标 + 业务经理页的行动区。
    const sb = source("app/Sidebar.tsx");
    const block = sb.slice(sb.indexOf("const TABS"), sb.indexOf("];", sb.indexOf("const TABS")));
    const routes = block.match(/\{ route: "/g) ?? [];
    expect(routes.length).toBe(3);
    expect(block).not.toContain('"about"');
    expect(block).not.toContain('"settings"');
    expect(block).not.toContain('"works"');
    expect(block).not.toContain('"members"');
    expect(block).not.toContain('"artifacts"');
    expect(block).not.toContain('"deliverables"');
    expect(block).toContain('route: "chat", label: "业务经理"');
    expect(block).toContain('route: "projects", label: "项目"');
    expect(block).toContain('route: "memory", label: "记忆"');
    // 变异自检:把 about 塞进 TABS ⇒ 上面两条当场变红(这里模拟一次)
    const mutated = block.replace('{ route: "chat", label: "业务经理", icon: <IconChat /> },', '{ route: "chat", label: "业务经理", icon: <IconChat /> },\n  { route: "about", label: "关于" },');
    expect(mutated).toContain('"about"');
    expect((mutated.match(/\{ route: "/g) ?? []).length).toBe(4);
  });

  it("`about` 是一条真的路由(union 在 app/router.ts 里,由 App 接到分支)", () => {
    const app = source("App.tsx");
    // 判据没变:**必须在闭合集合里**,且**真的接到一条分支**。
    // ⚠️ 落点从 App.tsx 换到了 app/router.ts(2026-10-26,路由搬进地址) ——
    //    这不意味着 App 不再声明路由,而是「声明」与「分支」分居两个文件。
    expect(source("app/router.ts")).toMatch(/\| "about"/);
    expect(app).toContain('import { AboutPage } from "./features/about/AboutPage"');
    expect(app).toContain('<AboutPage />');
    // 变异自检:只加 union 不接分支 ⇒ 这一格必须能抓到
    // (V2 布局:分支形态是 page(<AboutPage />) —— replace 必须真的删掉它)
    const unionOnly = app.replace("page(<AboutPage />)", "");
    expect(unionOnly).not.toContain("<AboutPage />");
  });
});
