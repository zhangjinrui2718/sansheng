/**
 * 界面底线哨兵 —— 字号与点击目标(2026-12-07,企业级打磨 · 基础规矩)。
 *
 * ── 治的是什么病 ────────────────────────────────────────────────
 *
 * 全仓库走查(2026-12-07,无头浏览器逐页量)实测:
 *
 *   | 页面 | 小于 12px 的字 | 过小的点击目标(高或宽 < 24px) |
 *   |---|---|---|
 *   | 工作项 · 依赖图 | 249 处 | 86 个里 60 个 |
 *   | 工作项 · 推进图 | 225 处 | 111 个里 85 个 |
 *   | 成员 | 227 处 | 53 个里 32 个 |
 *   | 项目概览 | 34 处 | 23 个里 11 个 |
 *
 * 根因只有三条,都不是哪一页写错了:
 *
 *   1. **字号阶梯最小的一档没人用**:tokens 里定义了 micro(11px),零处引用;各处直接手写
 *      `font-size: 10px` / `fontSize: 11`,一共 146 + 20 处。
 *   2. **分段页签是拿状态标签当按钮用的**(`.ss-pill`:16px 高、10px 字),六处都这样。
 *   3. **按钮没有高度下线**:行内 `padding: "1px 8px"` 想写多小就多小。
 *
 * ── 判据 ────────────────────────────────────────────────────────
 *
 *   ① **12px 是屏上最小的字**:tokens 的最小一档 ≥ 12px;CSS 与 TSX 里不出现小于 12 的数字字号。
 *   ② **24px 是最小的点击目标**:基线规则给所有按钮兜底(`button, summary, [role="button"]`),
 *      分段页签 28px,「?」入口 24×24 —— 数值从样式表里**读出来**比,不靠人记。
 *   ③ **状态标签不是按钮**:没有任何 `<button>` / `<a>` 挂着 `ss-pill`。
 *   ④ `Seg` 自己的行为:选中态、角标只在非零时出现、链接与按钮两种形态。
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import ts from "typescript";
import { Seg } from "@/components/ui/primitives";

const ROOT = process.cwd();
const WEB_SRC = join(ROOT, "web/src");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(css|ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}

const FILES = walk(WEB_SRC).map((abs) => ({ abs, rel: relative(WEB_SRC, abs) }));
const stripCssComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, "");

/** 样式表里某个选择器的某条声明(选择器按空白归一后逐字匹配;找不到返回 null)。 */
function decl(css: string, selector: string, prop: string): string | null {
  const flat = stripCssComments(css).replace(/\s+/g, " ");
  const m = new RegExp(`(?:^|})\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`).exec(flat);
  if (m === null) return null;
  const d = new RegExp(`(?:^|;)\\s*${prop}:\\s*([^;]+);`).exec(`;${m[1].trim()};`);
  return d === null ? null : d[1].trim();
}

function tokenPx(tokens: string, name: string): number | null {
  const m = new RegExp(`--${name}:\\s*([\\d.]+)(px|rem);`).exec(tokens);
  if (m === null) return null;
  return Number(m[1]) * (m[2] === "rem" ? 16 : 1);
}

// ── 语法树:找出「可点的东西挂着 ss-pill」与数字字号 ──────────────

function scanTsx(rel: string, source: string): { pillControls: string[]; smallFonts: string[]; smallTextareas: string[] } {
  const sf = ts.createSourceFile(rel, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const pillControls: string[] = [];
  const smallFonts: string[] = [];
  const smallTextareas: string[] = [];
  const line = (node: ts.Node): number => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const visit = (node: ts.Node): void => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(sf);
      // 输入框(textarea)不是按钮,基线规则管不到它:行内写死的最低高度 / 高度也不许低于 24
      if (tag === "textarea") {
        const style = node.attributes.properties.find(
          (p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(sf) === "style",
        );
        const init = style?.initializer;
        if (init !== undefined && ts.isJsxExpression(init) && init.expression !== undefined && ts.isObjectLiteralExpression(init.expression)) {
          for (const prop of init.expression.properties) {
            if (!ts.isPropertyAssignment(prop)) continue;
            const name = prop.name.getText(sf).replace(/^["']|["']$/g, "");
            if (name !== "minHeight" && name !== "height") continue;
            if (ts.isNumericLiteral(prop.initializer) && Number(prop.initializer.text) < 24) {
              smallTextareas.push(`${rel}:${line(node)}  <textarea ${name}: ${prop.initializer.text}>`);
            }
          }
        }
      }
      if (tag === "button" || tag === "a") {
        const cls = node.attributes.properties.find(
          (p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(sf) === "className",
        );
        const init = cls?.initializer;
        if (init !== undefined && ts.isStringLiteral(init) && init.text.split(/\s+/).includes("ss-pill")) {
          pillControls.push(`${rel}:${line(node)}  <${tag} className="ss-pill">`);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  // 数字字号:先剥注释(注释里有「以前是 fontSize: 10」这类示例),再按出现位置先后报出来。
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  const found: Array<{ at: number; text: string }> = [];
  const note = (at: number, px: number, how: string): void => {
    if (px < 12) found.push({ at, text: `${rel}: ${how}` });
  };
  for (const m of code.matchAll(/fontSize:\s*(\d+(?:\.\d+)?)(?![\d.])/g)) note(m.index ?? 0, Number(m[1]), `fontSize: ${m[1]}`);
  for (const m of code.matchAll(/fontSize=\{(\d+(?:\.\d+)?)\}/g)) note(m.index ?? 0, Number(m[1]), `fontSize={${m[1]}}`);
  for (const m of code.matchAll(/text-\[(\d+(?:\.\d+)?)px\]/g)) note(m.index ?? 0, Number(m[1]), `text-[${m[1]}px]`);
  found.sort((a, b) => a.at - b.at);
  return { pillControls, smallFonts: found.map((f) => f.text), smallTextareas };
}

describe("界面底线 · ① 12px 是屏上最小的字", () => {
  const tokens = readFileSync(join(WEB_SRC, "styles/tokens.css"), "utf8");

  it("字号阶梯:最小一档是 caption,且 ≥ 12px;没有比它更小的档", () => {
    const sizes = [...tokens.matchAll(/--text-[a-z-]+:\s*calc\((\d+(?:\.\d+)?)px/g)].map((m) => Number(m[1]));
    expect(sizes.length, "字号阶梯读不出来 —— 解析方式可能坏了").toBeGreaterThanOrEqual(7);
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(12);
    expect(tokens).not.toMatch(/--text-micro/);
  });

  it("样式表里没有小于 12px 的 font-size", () => {
    const offenders = FILES.filter((f) => f.rel.endsWith(".css")).flatMap((f) =>
      [...stripCssComments(readFileSync(f.abs, "utf8")).matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)]
        .filter((m) => Number(m[1]) < 12)
        .map((m) => `${f.rel}: font-size: ${m[1]}px`),
    );
    expect(offenders).toEqual([]);
  });

  it("TS / TSX 里没有小于 12 的数字字号(行内 style、SVG、Tailwind 任意值)", () => {
    const offenders = FILES.filter((f) => /\.tsx?$/.test(f.rel)).flatMap((f) => scanTsx(f.rel, readFileSync(f.abs, "utf8")).smallFonts);
    expect(offenders, offenders.join("\n")).toEqual([]);
  });

  it("仪器自检:小于 12 的数字字号会被抓到;写在注释里的示例不算", () => {
    const bad = scanTsx("x.tsx", 'const a = <t fontSize={10} />; const b = <p style={{ fontSize: 11 }}>x</p>;');
    expect(bad.smallFonts).toEqual(["x.tsx: fontSize={10}", "x.tsx: fontSize: 11"]);
    expect(scanTsx("x.tsx", 'const c = <p className="text-[10px]" />;').smallFonts).toEqual(["x.tsx: text-[10px]"]);
    const ok = scanTsx("x.tsx", "// 以前这里是 style={{ fontSize: 10 }}\nconst d = <t fontSize={12} />;\nconst e = <p style={{ fontSize: \"var(--text-caption)\" }}>x</p>;");
    expect(ok.smallFonts).toEqual([]);
  });

  it("输入框(textarea)行内写死的最低高度 / 高度不低于 24 —— 2026-12-08 走查:对话输入框是 22,全页最小的一块", () => {
    const offenders = FILES.filter((f) => /\.tsx?$/.test(f.rel)).flatMap((f) => scanTsx(f.rel, readFileSync(f.abs, "utf8")).smallTextareas);
    expect(offenders, offenders.join("\n")).toEqual([]);
    // 仪器自检:行内的数字高度读得出来;24 及以上、不写高度(交给样式表)的都不算
    expect(scanTsx("x.tsx", 'const a = <textarea style={{ minHeight: 22 }} />;').smallTextareas).toEqual(["x.tsx:1  <textarea minHeight: 22>"]);
    expect(scanTsx("x.tsx", 'const b = <textarea style={{ minHeight: 24, height: 60 }} />; const c = <textarea className="ss-input" />;').smallTextareas).toEqual([]);
  });
});

describe("界面底线 · ② 24px 是最小的点击目标", () => {
  const globals = readFileSync(join(WEB_SRC, "styles/globals.css"), "utf8");
  const tokens = readFileSync(join(WEB_SRC, "styles/tokens.css"), "utf8");

  it("控件几何的四档至少是 24 / 28 / 32 / 36px", () => {
    expect(tokenPx(tokens, "button-height-xs")).toBeGreaterThanOrEqual(24);
    expect(tokenPx(tokens, "button-height-sm")).toBeGreaterThanOrEqual(28);
    expect(tokenPx(tokens, "button-height-default")).toBeGreaterThanOrEqual(32);
    expect(tokenPx(tokens, "button-height-lg")).toBeGreaterThanOrEqual(36);
  });

  it("基线规则:所有按钮、折叠标题、role=button 的高度不低于最小一档", () => {
    expect(decl(globals, 'button, summary, [role="button"]', "min-height")).toBe("var(--button-height-xs)");
  });

  it("主按钮自己带齐几何(内边距 / 边框 / 字号)—— 不靠每个调用点用行内样式补(2026-12-07)", () => {
    // 走查实测:只挂 `sansheng-button-primary` 的按钮是 26×24、字贴着边 —— 那个类此前只管颜色。
    expect(decl(globals, ".sansheng-button-primary", "padding")).toBe("6px 12px");
    expect(decl(globals, ".sansheng-button-primary", "border")).toBe("1px solid var(--jade)");
    expect(decl(globals, ".sansheng-button-primary", "font-size")).toBe("13px");
    // 仪器自检:次要按钮的几何读得出来(说明 decl 不是对什么都返回 null)
    expect(decl(globals, ".sansheng-button", "padding")).toBe("6px 12px");
  });

  it("次要按钮的那个类自己带 24px 的下限(它也挂在 <a> 上,基线规则管不到)—— 2026-12-08", () => {
    // 走查量到项目页头的「对话」(<a class="sansheng-button">)只有 22px 高:`button, summary, [role=button]`
    // 那条基线规则只认标签,不认类。下限写在类上,挂它的 <a> / <button> / 未来的元素一律够 24。
    expect(decl(globals, ".sansheng-button", "min-height")).toBe("var(--button-height-xs)");
    // 同批:详情页头的位置行「项目 › 某某项目」—— 前一节是回列表的真链接,可点区域与 a.ss-link 同一个做法
    expect(decl(globals, ".ss-crumb", "padding-top")).toBe("4px");
    expect(decl(globals, ".ss-crumb", "padding-bottom")).toBe("4px");
    expect(decl(globals, ".ss-crumb", "margin-top")).toBe("-4px");
    expect(decl(globals, ".ss-crumb", "margin-bottom")).toBe("-4px");
  });

  it("文字链接的可点区域至少 24px:上下各垫 4px 再用负外边距抵掉(行高不变);下划线跟着字走(2026-12-08)", () => {
    expect(decl(globals, "a.ss-link", "padding-top")).toBe("4px");
    expect(decl(globals, "a.ss-link", "padding-bottom")).toBe("4px");
    expect(decl(globals, "a.ss-link", "margin-top")).toBe("-4px");
    expect(decl(globals, "a.ss-link", "margin-bottom")).toBe("-4px");
    expect(decl(globals, "a.ss-link", "text-underline-offset")).toBe("3px");
    // 只垫 `<a>`:按钮形态的链接(`button.ss-link`)走按钮的基线规则,自带 24px
    expect(decl(globals, ".ss-link", "padding-top")).toBeNull();
  });

  it("左栏行尾的动作(归档 / 取回):够 24px 高,平时不出现,悬停或聚焦那一行才出现;触屏常显(2026-12-08)", () => {
    expect(decl(globals, ".ss-rail-action", "min-height")).toBe("var(--button-height-xs)");
    expect(decl(globals, ".ss-rail-action", "opacity")).toBe("0");
    const flat = stripCssComments(globals).replace(/\s+/g, " ");
    expect(flat).toMatch(/\.ss-rail-row:hover \.ss-rail-action, \.ss-rail-row:focus-within \.ss-rail-action \{ opacity: 1; \}/);
    expect(flat).toMatch(/@media \(hover: none\) \{ \.ss-rail-action \{ opacity: 1; \} \}/);
  });

  it("「默认」的单选:可点的地方 24×24(原生只有 16×16),圈自己画(2026-12-08)", () => {
    expect(decl(globals, ".ss-entry-radio", "width")).toBe("24px");
    expect(decl(globals, ".ss-entry-radio", "height")).toBe("24px");
    expect(decl(globals, ".ss-entry-radio::before", "width")).toBe("16px");
  });

  it("分段页签 28px;「?」入口 24×24;「点开看细节」的标题至少 24px", () => {
    expect(decl(globals, ".ss-seg-tab", "min-height")).toBe("var(--button-height-sm)");
    expect(decl(globals, ".ss-help-btn", "width")).toBe("24px");
    expect(decl(globals, ".ss-help-btn", "height")).toBe("24px");
    expect(decl(globals, ".ss-disclosure > summary", "min-height")).toBe("24px");
  });

  it("分段控件用的是语义名,不在组件样式里另造颜色", () => {
    for (const sel of [".ss-seg", ".ss-seg-tab", ".ss-seg-badge"]) {
      const flat = stripCssComments(globals).replace(/\s+/g, " ");
      const block = new RegExp(`(?:^|})\\s*${sel.replace(".", "\\.")}\\s*\\{([^}]*)\\}`).exec(flat);
      expect(block, `${sel} 的样式块读不出来`).not.toBeNull();
      for (const m of block![1].matchAll(/(?:background|color):\s*([^;]+);/g)) {
        expect(m[1].trim(), `${sel} 里写了颜色值 ${m[1].trim()} —— 应该用 theme.css 的语义名`).toMatch(/^(var\(--[a-z0-9-]+\)|transparent)$/);
      }
    }
  });
});

describe("界面底线 · ③ 状态标签不是按钮", () => {
  it("没有任何 <button> / <a> 挂着 ss-pill", () => {
    const offenders = FILES.filter((f) => f.rel.endsWith(".tsx")).flatMap((f) => scanTsx(f.rel, readFileSync(f.abs, "utf8")).pillControls);
    expect(offenders, offenders.join("\n")).toEqual([]);
  });

  it("仪器自检:拿标签当按钮会被抓到;非交互元素上的标签不算", () => {
    const bad = scanTsx("x.tsx", '<button type="button" className="ss-pill" data-tone="jade">概览</button>');
    expect(bad.pillControls).toHaveLength(1);
    const ok = scanTsx("x.tsx", '<span className="ss-pill" data-tone="jade">进行中</span><button className="ss-seg-tab">概览</button>');
    expect(ok.pillControls).toEqual([]);
  });
});

describe("界面底线 · ④ 分段控件 Seg", () => {
  const items = [
    { key: "overview", label: "概览" },
    { key: "deliverables", label: "交付物", badge: 3 },
    { key: "works", label: "工作项", badge: 0 },
  ];

  it("按钮形态:选中项带 aria-selected,容器是 tablist;不点不回报", () => {
    const clicks: string[] = [];
    const html = renderToStaticMarkup(
      createElement(Seg, { ariaLabel: "筛选", mark: "x-filter", value: "deliverables", onChange: (k: string) => clicks.push(k), items }),
    );
    expect(html).toContain('role="tablist"');
    expect(html).toContain('data-role="x-filter"');
    expect(html.match(/aria-selected="true"/g)).toHaveLength(1);
    expect(html).toMatch(/<button[^>]*aria-selected="true"[^>]*data-tab="deliverables"/);
    expect(html.match(/class="ss-seg-tab"/g)).toHaveLength(3);
    expect(html).toContain('<span class="ss-seg-badge">3</span>');
    expect(html).not.toContain('<span class="ss-seg-badge">0</span>');
    expect(clicks).toEqual([]);
  });

  it("链接形态:每一项都是真链接,选中项带 aria-current=page", () => {
    const html = renderToStaticMarkup(
      createElement(Seg, { ariaLabel: "分段", value: "works", hrefOf: (k: string) => `#/p?section=${k}`, items }),
    );
    expect(html.startsWith('<nav class="ss-seg"')).toBe(true);
    expect(html.match(/<a href="#\/p\?section=[a-z]+" class="ss-seg-tab"/g)).toHaveLength(3);
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).not.toContain("<button");
  });

  it("角标:只有非零才渲染(「0」不是信息)", () => {
    const html = renderToStaticMarkup(
      createElement(Seg, { ariaLabel: "筛选", value: "a", items: [{ key: "a", label: "甲" }, { key: "b", label: "乙", badge: 0 }] }),
    );
    expect(html).not.toContain("ss-seg-badge");
  });
});
