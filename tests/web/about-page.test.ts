/**
 * 「关于」页与「?」弹层 —— 给甲方的使用指南(2026-12-07,企业级打磨 P3 重写)
 *
 * ── 它盯的是什么 ────────────────────────────────────────────────────
 *
 * 解释必须有一个查得到的地方(否则「删注释」就变成了「删信息」),但那个地方是给**甲方**看的。
 * 此前这一页是 34 条词语连着 id、文件路径、端点全文的工程备注(6690 字)。现在它是一份指南:
 * 怎么开始 / 该你表态的四件事 / 怎么读屏幕 / 词语 / 已知限制 / 本机信息。
 *
 * 判据,每条都是「看起来正常但其实空了」的那种失败:
 *
 *   ① **条目全渲染** —— `GLOSSARY` 的键是闭合联合,少渲染一条**不会报错**,
 *      只是用户永远读不到它。所以逐条比对,不是数个数。
 *   ② **没有空条目** —— 空的那一行在界面上等于「这页坏了」。
 *   ③ **全页没有代码标识符** —— 文件路径、端点、条目 id 一旦回到屏上,「给甲方看」就又是一句空话。
 *   ④ **「关于」不是第四个页签** —— 导航恒 3 项。它由顶栏末尾的 `?` 打开。
 *
 * ⚠️ 源码扫描先剥注释:这几份文件里都有解释「为什么这么放」的注释,裸 grep 会
 * 命中注释里的反面教材。
 */
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AboutPage } from "../../web/src/features/about/AboutPage";
import { localInfoOf } from "../../web/src/features/about/localInfo";
import { HelpBody } from "../../web/src/components/ui/Help";
import { GLOSSARY, GLOSSARY_AREAS, GAP_AREAS, KNOWN_GAPS } from "../../web/src/lib/glossary";
import type { GlossaryId } from "../../web/src/lib/glossary";
import { ROLE_LABEL } from "../../web/src/lib/vocab";
import { toHash, toConversation, toRoute } from "../../web/src/app/router";

const WEB_SRC = join(process.cwd(), "web/src");
const readWebSrc = (rel: string): string => readFileSync(join(WEB_SRC, rel), "utf8");
const stripComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const source = (rel: string): string => stripComments(readWebSrc(rel));
/** 去掉标签之后的可见字(属性里的 `data-*` 不是给人读的)。 */
const visibleText = (html: string): string => html.replace(/<[^>]+>/g, "");

const html = (): string => renderToStaticMarkup(createElement(AboutPage));
const IDS = Object.keys(GLOSSARY) as GlossaryId[];

describe("关于页 · 使用指南", () => {
  it("六段,顺序固定:怎么开始 / 该你表态的四件事 / 怎么读屏幕 / 词语 / 已知限制 / 本机信息", () => {
    const s = html();
    const titles = ["怎么开始", "该你表态的四件事", "怎么读屏幕", "词语", "已知限制", "本机信息"];
    for (const t of titles) expect(s, `缺「${t}」`).toContain(t);
    for (let i = 1; i < titles.length; i++) {
      expect(s.indexOf(titles[i - 1]), `${titles[i - 1]} 该排在 ${titles[i]} 前面`).toBeLessThan(s.indexOf(titles[i]));
    }
  });

  it("三步开始:每步一句,前三步都是真链接(设置 / 新对话 / 全部项目)", () => {
    const s = html();
    const links: Array<[string, string]> = [
      ["去设置", toHash(toRoute("settings"))],
      ["去对话", toHash(toConversation(null))],
      ["全部项目", toHash(toRoute("projects"))],
    ];
    for (const [label, href] of links) {
      expect(s, `缺链接「${label}」`).toContain(`<a class="ss-link" href="${href}">${label}</a>`);
    }
  });

  it("该你表态的四件事按顺序,用的都是界面上已有的词(不另造一个「待你结项」)", () => {
    const s = html();
    const order = ["待你回答", "待你确认开工", "待你验收", "同意结项"];
    for (let i = 1; i < order.length; i++) {
      expect(s.indexOf(order[i - 1])).toBeLessThan(s.indexOf(order[i]));
    }
    expect(s).not.toContain("待你结项");
  });

  it("怎么读屏幕:四种样子按顺序 —— 还在读 / 读不到 / 真的没有 / 读到了", () => {
    const s = html();
    const order = ["还在读", "读不到", "真的没有", "读到了"];
    for (let i = 1; i < order.length; i++) {
      expect(s.indexOf(order[i - 1])).toBeLessThan(s.indexOf(order[i]));
    }
    // 左边那一样用的是真样式:空态的虚线框就是 `ss-empty`,不是画一个像的。
    expect(s).toContain('class="ss-empty"');
  });

  it("开头一句点出五个角色,名字只从唯一的那张表来", () => {
    const s = html();
    for (const name of Object.values(ROLE_LABEL)) expect(s).toContain(name);
    expect(source("features/about/AboutPage.tsx")).toContain("ROLE_LABEL.business_manager");
    for (const name of Object.values(ROLE_LABEL)) {
      expect(source("features/about/AboutPage.tsx"), `关于页自己又写了一遍「${name}」`).not.toContain(`"${name}"`);
    }
  });
});

describe("关于页 · 全页没有代码标识符", () => {
  it("可见的字里没有端点、文件路径、条目 id、内部类型名", () => {
    const text = visibleText(html());
    const forbidden =
      /\/api\/|\.(tsx?|md|sql|json)\b|\bGET\b|migration|\b[A-Z][A-Za-z]+View\b|\b[A-Z][A-Za-z]+Status\b|runtime:|ceiling/;
    expect(text.match(forbidden)?.join(" , ") ?? "").toBe("");
    for (const id of IDS) expect(text, `条目 id 上屏了:${id}`).not.toContain(id);
  });

  it("仪器自检:上面那条正则对旧写法必须命中(否则它是恒真的)", () => {
    const bad = visibleText(
      '<p>判据:lib/orgState.ts 的 needsAttention · 出处:GET /api/projects · runtime: "unavailable" ProjectLiveView notice.record</p>',
    );
    expect(bad.match(/\/api\/|\.(tsx?|md|sql|json)\b|\bGET\b|migration|\b[A-Z][A-Za-z]+View\b|\b[A-Z][A-Za-z]+Status\b|runtime:|ceiling/)).not.toBeNull();
    expect(bad).toContain("notice.record");
  });
});

describe("关于页 · 词语表全渲染", () => {
  it("每一条 `line` 都在页面上(逐条比对,不是数个数);词与多说的那一句也在", () => {
    const s = html();
    for (const id of IDS) {
      expect(s, `缺 ${id} 的 line`).toContain(GLOSSARY[id].line);
      expect(s, `缺 ${id} 的 term`).toContain(GLOSSARY[id].term);
      expect(s, `缺 ${id} 的 detail`).toContain(GLOSSARY[id].detail);
    }
  });

  it("**没有空条目** —— 空的行在界面上等于「这页坏了」;每个词都归在一个真的地方", () => {
    for (const id of IDS) {
      expect(GLOSSARY[id].term.trim(), id).not.toBe("");
      expect(GLOSSARY[id].line.trim(), id).not.toBe("");
      expect(GLOSSARY[id].detail.trim(), id).not.toBe("");
      expect(GLOSSARY_AREAS, `${id} 的 area 不在清单里`).toContain(GLOSSARY[id].area);
    }
  });

  it("每个地方至少有一个词,分组标题带着该组的条数", () => {
    const s = html();
    for (const area of GLOSSARY_AREAS) {
      const n = IDS.filter((id) => GLOSSARY[id].area === area).length;
      expect(n, `「${area}」一个词都没有 —— 要么删掉这个分组,要么把词归进来`).toBeGreaterThan(0);
      expect(s).toContain(`${area} · ${n} 个词`);
    }
  });

  it("自检:上一次渲染**真的**进了 html(否则上面几条是恒真的)", () => {
    const s = html();
    expect(s).toContain("词语");
    expect(s).not.toContain("__不存在的条目__");
    // 负样本:一个真条目的 line 必须能在 html 里找到,改一个字符就找不到 ⇒ 比对有效
    const first = GLOSSARY[IDS[0]].line;
    expect(s).toContain(first);
    expect(s).not.toContain(`${first}__x`);
  });
});

describe("关于页 · 已知限制", () => {
  it("每一条的 `what` / `why` 都渲染出来(做不到的写成清单,不留给读者猜)", () => {
    const s = html();
    for (const g of KNOWN_GAPS) {
      expect(s, `缺 ${g.what}`).toContain(g.what);
      expect(s, `缺原因:${g.what}`).toContain(g.why);
    }
  });

  it("**没有空条目**、不重复、每一条都归在一个真的类别里", () => {
    expect(KNOWN_GAPS.length).toBeGreaterThan(0);
    for (const g of KNOWN_GAPS) {
      expect(g.what.trim()).not.toBe("");
      expect(g.why.trim()).not.toBe("");
      expect(GAP_AREAS).toContain(g.area);
    }
    const whats = KNOWN_GAPS.map((g) => g.what);
    expect(new Set(whats).size).toBe(whats.length);
    const s = html();
    for (const area of GAP_AREAS) expect(KNOWN_GAPS.some((g) => g.area === area), `「${area}」一条都没有`).toBe(true);
    for (const area of GAP_AREAS) expect(s).toContain(area);
  });
});

describe("「?」弹层", () => {
  it("点开是三行:哪个词 / 一句话 / 多说一句 —— 每一条都是", () => {
    for (const id of IDS) {
      const s = visibleText(renderToStaticMarkup(createElement(HelpBody, { id })));
      expect(s, id).toContain(GLOSSARY[id].term);
      expect(s, id).toContain(GLOSSARY[id].line);
      expect(s, id).toContain(GLOSSARY[id].detail);
    }
  });

  it("「判据」「来源」两栏退场(那是写给读代码的人的)", () => {
    const help = source("components/ui/Help.tsx");
    expect(help).not.toContain(".basis");
    expect(help).not.toContain(".source");
    const s = renderToStaticMarkup(createElement(HelpBody, { id: "work.deps" }));
    expect(visibleText(s)).not.toMatch(/判据|来源/);
    // 证据没有丢:挪到了词语表每条上方的注释里(下面这条读的是**带注释**的原文)。
    const glossary = readWebSrc("lib/glossary.ts");
    expect(glossary.match(/\/\/ 判据 /g)?.length ?? 0, "每一条词语上方要有一行「判据」注释").toBe(IDS.length);
  });
});

describe("关于页 · 本机信息", () => {
  const health = { ok: true, version: "0.1.0", modelId: "m1", provider: "p1", cwd: "/w", dataDir: "/d" };

  it("四行,顺序固定;没接上模型时那一行如实写", () => {
    expect(localInfoOf(health, null)).toEqual({
      kind: "ready",
      data: [
        { label: "版本", value: "0.1.0" },
        { label: "模型", value: "m1(p1)" },
        { label: "数据目录", value: "/d" },
        { label: "工作目录", value: "/w" },
      ],
    });
    expect(localInfoOf({ ...health, modelId: null, provider: null }, null)).toMatchObject({
      data: [{}, { value: "还没接上" }, {}, {}],
    });
  });

  it("还在读 / 读不到是两种,不混;读不到带着原文", () => {
    expect(localInfoOf(null, null)).toEqual({ kind: "loading" });
    expect(localInfoOf(health, "boom")).toEqual({ kind: "error", error: "boom" });
    // 读失败之后手里那一份不许再冒充现状
    expect(localInfoOf(null, "boom")).toEqual({ kind: "error", error: "boom" });
  });

  it("页面接线:读的是 /api/health 这一个读面,读不到走红字 + 重试", () => {
    const info = source("features/about/localInfo.ts");
    expect(info).toContain("getHealth()");
    const page = source("features/about/AboutPage.tsx");
    expect(page).toContain("<LocalInfo />");
    // 四态用全站唯一的那个组件,重试入口由它给 —— 关于页不自己写一遍状态链。
    expect(page).toContain("<DataState ");
    expect(page).toContain("onRetry={retry}");
    expect(page).not.toMatch(/state\.kind ===/);
  });
});

describe("接线 · 「关于」是 `?`,不是第四个页签", () => {
  it("TopBar 里有那个入口,且它走 `onRoute(\"about\")`", () => {
    const tb = source("components/shell/TopBar.tsx");
    expect(tb).toContain('onRoute("about")');
  });

  it("**左栏导航 `TABS` 恒 3 项(业务经理/项目/记忆),且里面没有 about/settings/artifacts/deliverables/works/members**", () => {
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
    expect(source("app/router.ts")).toMatch(/\| "about"/);
    expect(app).toContain('import { AboutPage } from "./features/about/AboutPage"');
    expect(app).toContain('<AboutPage />');
    // 变异自检:只加 union 不接分支 ⇒ 这一格必须能抓到
    const unionOnly = app.replace("page(<AboutPage />)", "");
    expect(unionOnly).not.toContain("<AboutPage />");
  });
});
