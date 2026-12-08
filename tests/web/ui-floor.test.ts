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
 *   ⑤ **几何由档位给**(2026-12-08,企业级打磨):按钮只有两档(常规 28px / 紧凑 24px),写在样式表的一处;
 *      可点的东西的行内样式里**不许出现几何**(内边距 / 字号 / 行高 / 高 / 宽)。此前按语法树数出来 51 处 ——
 *      通用按钮类上 38 处(含 9 处写成样式常量的),十来种写法,实际只长成两种样子。
 *   ⑥ **用到的样式变量都有定义**(2026-12-08):没有回退值的 `var(--x)` 一定有人定义过。样式表里引用一个不存在的
 *      变量不是错误,只是什么都不出来 —— 工件关系图的节点引用了两个从没定义的变量,25 个节点一直没有底、没有边。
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

/**
 * 某个类**自己**的规则体(常态 / 悬停 / 禁用各算一条):选择器里以 `prefix` 开头的规则,
 * 但不含「与次要按钮共用的那一条几何规则」(它的选择器列表里有单独的 `.sansheng-button`),
 * 也不含紧凑档那一条(选择器里带着 `.sansheng-button-sm` —— 那是档位本身,不是这个类自己的几何)。
 */
function ownRules(css: string, prefix: string): string[] {
  const flat = stripCssComments(css).replace(/\s+/g, " ");
  return [...flat.matchAll(/([^{}]+)\{([^}]*)\}/g)]
    .filter((m) => {
      const selectors = (m[1] ?? "").trim().split(",").map((s) => s.trim());
      if (selectors.includes(".sansheng-button") || selectors.some((s) => s.includes("sansheng-button-sm"))) return false;
      return selectors.some((s) => s.startsWith(prefix));
    })
    .map((m) => m[2] ?? "");
}

// ── 语法树:找出「可点的东西挂着 ss-pill」与数字字号 ──────────────

/** 行内样式里属于「几何」的属性:内边距、字号、行高、高、宽。 */
const isGeometry = (name: string): boolean =>
  /^padding/.test(name) ||
  ["fontSize", "lineHeight", "height", "minHeight", "maxHeight", "width", "minWidth", "maxWidth"].includes(name);

/** 挂着按钮类的元素不许在行内写的「样子」:字色 / 底色 / 边 / 外框 —— 都由类给(底类 + 修饰类 + data-active)。 */
const BUTTON_LOOK_INLINE = /^(color|background|backgroundColor|border|borderColor|borderWidth|borderStyle|boxShadow|outline)/;

/** 挂在按钮类上会改掉几何的 Tailwind 工具类(尺寸那一组;`text-left` 这类对齐的不算)。 */
const GEOMETRY_UTILITY = /^(p|px|py|pt|pb|pl|pr)-|^h-|^min-h-|^max-h-|^leading-|^text-(xs|sm|base|lg|xl|2xl|3xl|\[)/;

type StyleConstants = Map<string, ts.ObjectLiteralExpression | null>;
interface StyleShape {
  names: Set<string>;
  /** 画布上按坐标摆放的节点(行内写着 `position: "absolute"` 或 `left` / `top`):它的位置与宽高是布局算出来的。 */
  placed: boolean;
}

/** 节点的「盒子」:高与宽。画布上的节点只豁免这一组 —— 内边距 / 字号 / 行高照查。 */
const isBox = (name: string): boolean => ["height", "minHeight", "maxHeight", "width", "minWidth", "maxWidth"].includes(name);

/** 同文件里的样式常量(`const X = {…}`,可带 `as const`):名字 → 对象字面量;同名声明不唯一、或初始化不是对象 ⇒ `null`。 */
function styleConstants(sf: ts.SourceFile): StyleConstants {
  const consts: StyleConstants = new Map();
  const add = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer !== undefined) {
      const init = ts.isAsExpression(node.initializer) ? node.initializer.expression : node.initializer;
      if (consts.has(node.name.text)) consts.set(node.name.text, null);
      else consts.set(node.name.text, ts.isObjectLiteralExpression(init) ? init : null);
    }
    ts.forEachChild(node, add);
  };
  add(sf);
  return consts;
}

/**
 * 行内样式里写了哪些属性。对象字面量、同文件的样式常量、展开、条件都认;
 * **认不出(调用出来的对象 / 从别的文件 import 的常量)返回 `null`** —— 读不到不等于没有,调用方按违规报出来。
 */
function styleShape(sf: ts.SourceFile, expr: ts.Expression, consts: StyleConstants, depth = 0): StyleShape | null {
  if (depth > 5) return null;
  if (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr)) {
    return styleShape(sf, expr.expression, consts, depth + 1);
  }
  if (ts.isIdentifier(expr)) {
    const target = consts.get(expr.text);
    return target === undefined || target === null ? null : styleShape(sf, target, consts, depth + 1);
  }
  if (ts.isConditionalExpression(expr)) {
    const yes = styleShape(sf, expr.whenTrue, consts, depth + 1);
    const no = styleShape(sf, expr.whenFalse, consts, depth + 1);
    if (yes === null || no === null) return null;
    return { names: new Set([...yes.names, ...no.names]), placed: yes.placed || no.placed };
  }
  if (!ts.isObjectLiteralExpression(expr)) return null;
  const names = new Set<string>();
  let placed = false;
  for (const prop of expr.properties) {
    if (ts.isPropertyAssignment(prop)) {
      const name = prop.name.getText(sf).replace(/^["']|["']$/g, "");
      names.add(name);
      if (
        (name === "position" && ts.isStringLiteral(prop.initializer) && prop.initializer.text === "absolute") ||
        name === "left" ||
        name === "top"
      ) {
        placed = true;
      }
      continue;
    }
    if (ts.isSpreadAssignment(prop)) {
      const inner = styleShape(sf, prop.expression, consts, depth + 1);
      if (inner === null) return null;
      for (const n of inner.names) names.add(n);
      placed = placed || inner.placed;
      continue;
    }
    return null;
  }
  return { names, placed };
}

/** 一个元素的类名拆成一项一项(动态类名 —— 条件 / 模板字符串 —— 把里面出现的每个字面量都算上)。 */
function classNameParts(sf: ts.SourceFile, node: ts.JsxOpeningElement | ts.JsxSelfClosingElement): string[] {
  const attr = node.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(sf) === "className");
  const init = attr?.initializer;
  if (init === undefined) return [];
  if (ts.isStringLiteral(init)) return init.text.split(/\s+/).filter(Boolean);
  const parts: string[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) parts.push(...n.text.split(/\s+/).filter(Boolean));
    ts.forEachChild(n, visit);
  };
  if (ts.isJsxExpression(init) && init.expression !== undefined) visit(init.expression);
  return parts;
}

function scanTsx(rel: string, source: string): {
  pillControls: string[];
  smallFonts: string[];
  smallTextareas: string[];
  /** 可点的东西的行内样式里写着几何(或样式认不出) */
  controlGeometry: string[];
  /** 挂着按钮类、又挂了会改几何的工具类 */
  buttonUtilityGeometry: string[];
  /** 修饰类(紧凑 / 危险动作 / 清单里的行)没与底类同挂 —— 单挂一个修饰类什么都不生效 */
  orphanModifier: string[];
  /** 挂着按钮类的元素在行内写字色 / 底色 / 边(按下不放的状态只有一个画法:`data-active` + 样式表) */
  buttonInlineLook: string[];
  /** 没挂 `ss-entry-check` 的勾选框(原生的只有 13×13) */
  bareCheckboxes: string[];
  /** 仪器读到了多少:可点元素的个数 / 其中挂按钮类的个数 */
  controls: number;
  buttonClassed: number;
} {
  const sf = ts.createSourceFile(rel, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const consts = styleConstants(sf);
  const bareCheckboxes: string[] = [];
  const pillControls: string[] = [];
  const smallFonts: string[] = [];
  const smallTextareas: string[] = [];
  const controlGeometry: string[] = [];
  const buttonUtilityGeometry: string[] = [];
  const orphanModifier: string[] = [];
  const buttonInlineLook: string[] = [];
  let controls = 0;
  let buttonClassed = 0;
  const line = (node: ts.Node): number => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const visit = (node: ts.Node): void => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(sf);
      if (tag === "input") {
        const type = node.attributes.properties.find(
          (p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(sf) === "type",
        );
        const typeInit = type?.initializer;
        if (typeInit !== undefined && ts.isStringLiteral(typeInit) && typeInit.text === "checkbox" && !classNameParts(sf, node).includes("ss-entry-check")) {
          bareCheckboxes.push(`${rel}:${line(node)}  <input type='checkbox'> 没挂 ss-entry-check`);
        }
      }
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
      // ── ⑤ 可点的东西不带行内几何 ──
      const role = node.attributes.properties.find(
        (p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(sf) === "role",
      );
      const isButtonRole =
        role !== undefined && role.initializer !== undefined && ts.isStringLiteral(role.initializer) && role.initializer.text === "button";
      if (tag === "button" || tag === "a" || tag === "summary" || isButtonRole) {
        controls += 1;
        const parts = classNameParts(sf, node);
        const button = parts.filter((c) => /^sansheng-button/.test(c));
        if (button.length > 0) buttonClassed += 1;
        const label = `${rel}:${line(node)}  <${tag}>`;
        const style = node.attributes.properties.find(
          (p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(sf) === "style",
        );
        const styleInit = style?.initializer;
        let shape: StyleShape | null = { names: new Set(), placed: false };
        if (styleInit !== undefined) {
          shape =
            ts.isJsxExpression(styleInit) && styleInit.expression !== undefined
              ? styleShape(sf, styleInit.expression, consts)
              : null;
        }
        if (shape === null) {
          controlGeometry.push(`${label} style 认不出(不是对象字面量,也不是同文件的样式常量)`);
        } else {
          // 画布上的节点(依赖图 / 工件关系图):宽高是布局算出来的,不算;其余几何照查
          const geo = [...shape.names].filter((name) => isGeometry(name) && !(shape?.placed === true && isBox(name))).sort();
          if (geo.length > 0) controlGeometry.push(`${label} 行内几何=[${geo.join(", ")}]`);
        }
        const utils = parts.filter((c) => GEOMETRY_UTILITY.test(c));
        if (button.length > 0 && utils.length > 0) buttonUtilityGeometry.push(`${label} 工具类=[${utils.join(", ")}]`);
        const hasBase = parts.includes("sansheng-button") || parts.includes("sansheng-button-primary");
        for (const modifier of ["sansheng-button-sm", "sansheng-button-danger", "sansheng-button-quiet"]) {
          if (parts.includes(modifier) && !hasBase) orphanModifier.push(`${label} 只挂了 ${modifier}`);
        }
        if (button.length > 0 && shape !== null) {
          const look = [...shape.names].filter((name) => BUTTON_LOOK_INLINE.test(name)).sort();
          if (look.length > 0) buttonInlineLook.push(`${label} 行内写样子=[${look.join(", ")}]`);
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
  return {
    pillControls,
    smallFonts: found.map((f) => f.text),
    smallTextareas,
    controlGeometry,
    buttonUtilityGeometry,
    orphanModifier,
    buttonInlineLook,
    bareCheckboxes,
    controls,
    buttonClassed,
  };
}

/**
 * 用到却没人定义的样式变量:`var(--x)` **没带回退值**,而 `--x` 既不在任何样式表里、也没在 TS / TSX 里写进去
 * (行内样式对象的键、`setProperty`)。带回退值的 `var(--x, 备用值)` 不算 —— 取不到时它用备用值,是写法的一部分。
 */
function undefinedStyleVars(files: { rel: string; text: string }[]): string[] {
  const defined = new Set<string>();
  const used: { name: string; rel: string }[] = [];
  for (const f of files) {
    const text = f.text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    if (f.rel.endsWith(".css")) {
      for (const m of text.matchAll(/(--[a-zA-Z0-9-]+)\s*:/g)) defined.add(m[1] ?? "");
    } else {
      for (const m of text.matchAll(/["'`](--[a-zA-Z0-9-]+)["'`]\s*:|setProperty\(\s*["'`](--[a-zA-Z0-9-]+)["'`]/g)) {
        defined.add(m[1] ?? m[2] ?? "");
      }
    }
    for (const m of text.matchAll(/var\(\s*(--[a-zA-Z0-9-]+)\s*([^)]*)\)/g)) {
      if (!(m[2] ?? "").trim().startsWith(",")) used.push({ name: m[1] ?? "", rel: f.rel });
    }
  }
  return used.filter((u) => !defined.has(u.name)).map((u) => `${u.rel}  var(${u.name}) 没有定义`);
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

  it("按钮只有两档,几何写在样式表的一处:常规 28px、紧凑 24px;主按钮与危险动作只管颜色(2026-12-08)", () => {
    // 改之前在评审实例上逐页量过:通用按钮类上 38 处行内几何,长出来是 24 / 26 / 30px 三种高度 ——
    // 「26px」那一档谁也没定过,是 `4px 12px` 的内边距碰巧撑出来的。现在只有两档。
    const both = ".sansheng-button, .sansheng-button-primary";
    expect(decl(globals, both, "min-height")).toBe("var(--button-height-sm)");
    expect(decl(globals, both, "padding")).toBe("4px var(--button-padding-x)");
    expect(decl(globals, both, "font-size")).toBe("13px");
    const compact = ".sansheng-button.sansheng-button-sm, .sansheng-button-primary.sansheng-button-sm";
    expect(decl(globals, compact, "min-height")).toBe("var(--button-height-xs)");
    expect(decl(globals, compact, "padding")).toBe("2px var(--button-padding-x-sm)");
    expect(decl(globals, compact, "font-size")).toBe("var(--text-caption)");
    // 横向内边距的两个数只有一个来源(tokens):常规 12、紧凑 8
    expect(tokenPx(tokens, "button-padding-x")).toBe(12);
    expect(tokenPx(tokens, "button-padding-x-sm")).toBe(8);
    // 主按钮 / 危险动作自己的规则里只有颜色:高度、内边距、字号一项都不许再写一遍(同一个按钮两种颜色,
    // 不该有两套尺寸)。2026-12-07 主按钮自己带齐过几何,同月收成与次要按钮同一份。
    for (const prefix of [".sansheng-button-primary", ".sansheng-button.sansheng-button-danger", ".sansheng-button.sansheng-button-quiet"]) {
      const rules = ownRules(globals, prefix);
      expect(rules.length, `${prefix} 自己的规则读不出来 —— 解析方式可能坏了`).toBeGreaterThan(0);
      for (const body of rules) {
        expect(body, `${prefix} 自己写了几何:${body}`).not.toMatch(/(?:^|;)\s*(min-height|padding|font-size|line-height|border-radius|display):/);
      }
    }
    // 主按钮仍是主按钮的样子:边框 / 底色 / 字色在它自己的规则里
    expect(decl(globals, ".sansheng-button-primary", "border")).toBe("1px solid var(--jade)");
    expect(decl(globals, ".sansheng-button-primary", "background")).toBe("var(--jade)");
    expect(decl(globals, ".sansheng-button-primary", "color")).toBe("var(--ink-0)");
    // 禁用态两个类同一套(2026-12-07 的那条规矩,几何收拢之后原样保留)
    expect(globals).toMatch(/\.sansheng-button\[disabled\],\s*\.sansheng-button-primary\[disabled\]\s*\{[^}]*opacity:\s*0\.4;/);
    // 仪器自检:ownRules 找得到「与次要按钮共用的那一条」之外的所有规则,且不会把共用的那条算进去
    expect(ownRules(globals, ".sansheng-button-primary").some((b) => /min-height/.test(b))).toBe(false);
  });

  it("挂在 <a> 上的按钮也够 24:下限写在按钮类上(基线规则只认标签)—— 2026-12-08", () => {
    // 走查量到项目页头的「对话」(<a class="sansheng-button">)只有 22px 高:`button, summary, [role=button]`
    // 那条基线规则只认标签,不认类。下限写在类上,挂它的 <a> / <button> / 未来的元素一律够。
    // 同日稍后(按钮档位):这条下限并进了「常规档 28px」那条共用的规则 —— 上一条已经量过它。
    expect(decl(globals, ".sansheng-button, .sansheng-button-primary", "min-height")).toBe("var(--button-height-sm)");
    expect(tokenPx(tokens, "button-height-sm")).toBeGreaterThanOrEqual(24);
    // 同批:详情页头的位置行「项目 › 某某项目」—— 前一节是回列表的真链接,可点区域与 a.ss-link 同一个做法
    expect(decl(globals, ".ss-crumb", "padding-top")).toBe("4px");
    expect(decl(globals, ".ss-crumb", "padding-bottom")).toBe("4px");
    expect(decl(globals, ".ss-crumb", "margin-top")).toBe("-4px");
    expect(decl(globals, ".ss-crumb", "margin-bottom")).toBe("-4px");
  });

  it("文字链接的可点区域至少 24px:上下各垫 5px 再用负外边距抵掉(行高不变,12px 字号下 14+10=24px);下划线跟着字走(2026-12-08)", () => {
    expect(decl(globals, "a.ss-link", "padding-top")).toBe("5px");
    expect(decl(globals, "a.ss-link", "padding-bottom")).toBe("5px");
    expect(decl(globals, "a.ss-link", "margin-top")).toBe("-5px");
    expect(decl(globals, "a.ss-link", "margin-bottom")).toBe("-5px");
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

describe("界面底线 · ⑤ 几何由档位给(2026-12-08)", () => {
  const globals = readFileSync(join(WEB_SRC, "styles/globals.css"), "utf8");
  const scanned = FILES.filter((f) => f.rel.endsWith(".tsx")).map((f) => scanTsx(f.rel, readFileSync(f.abs, "utf8")));

  it("可点的东西(<button> / <a> / <summary> / role=button)的行内样式里没有几何 —— 高度 / 内边距 / 字号由它挂的类给", () => {
    const offenders = scanned.flatMap((s) => s.controlGeometry);
    expect(offenders, offenders.join("\n")).toEqual([]);
  });

  it("挂着按钮类的元素不再挂改几何的工具类;紧凑档与危险动作是与底类同挂的修饰类(单挂一个什么都不生效)", () => {
    const utils = scanned.flatMap((s) => s.buttonUtilityGeometry);
    expect(utils, utils.join("\n")).toEqual([]);
    const orphans = scanned.flatMap((s) => s.orphanModifier);
    expect(orphans, orphans.join("\n")).toEqual([]);
  });

  it("勾选框与单选同一个做法:可点的地方 24×24、方框自己画(原生只有 13×13);全仓库的勾选框都挂这一个类", () => {
    // 走查量到:角色配置页的工具勾选 12 个、设置页三处,都是 13×13 —— 这一页剩下的「过小的点击目标」全是它们。
    expect(decl(globals, ".ss-entry-check", "width")).toBe("24px");
    expect(decl(globals, ".ss-entry-check", "height")).toBe("24px");
    expect(decl(globals, ".ss-entry-check::before", "width")).toBe("16px");
    const bare = scanned.flatMap((s) => s.bareCheckboxes);
    expect(bare, bare.join("\n")).toEqual([]);
    // 仪器自检
    expect(scanTsx("x.tsx", '<input type="checkbox" />').bareCheckboxes).toEqual(["x.tsx:1  <input type='checkbox'> 没挂 ss-entry-check"]);
    expect(scanTsx("x.tsx", '<input type="checkbox" className="ss-entry-check" /><input type="radio" className="ss-entry-radio" />').bareCheckboxes).toEqual([]);
  });

  it("单行输入框与常规档的按钮一样高(同一行的输入框与按钮不该差 2px)", () => {
    expect(decl(globals, ".sansheng-input", "min-height")).toBe("var(--button-height-sm)");
  });

  it("按下不放的状态只有一种画法:`data-active` 写在样式表里,悬停时也保持;调用点不在行内写按钮的字色 / 底色 / 边", () => {
    const flat = stripCssComments(globals).replace(/\s+/g, " ");
    expect(flat).toMatch(
      /\.sansheng-button\[data-active="true"\], \.sansheng-button\[data-active="true"\]:not\(\[disabled\]\):hover \{ background: var\(--ink-2\); color: var\(--bone\); border-color: var\(--jade\); \}/,
    );
      // 改之前角色配置页的角色清单在行内写着「选中的那一行:底 / 字色 / 边」—— 与样式表里的 data-active 是同一件事的第二种画法
      const inline = scanned.flatMap((s) => s.buttonInlineLook);
      expect(inline, inline.join("\n")).toEqual([]);
      // 清单里的行(角色配置页的角色清单):平时不画边,选中的那一行边框回到石绿 —— 也只有这一种画法
      const quiet = ".sansheng-button.sansheng-button-quiet";
      expect(decl(globals, `${quiet}, ${quiet}:not([disabled]):hover`, "border-color")).toBe("transparent");
      expect(decl(globals, `${quiet}[data-active="true"], ${quiet}[data-active="true"]:not([disabled]):hover`, "border-color")).toBe("var(--jade)");
  });

  it("代码服务的文件树:每一行的缩进在类里按深度算(调用点只报深度,不写内边距)", () => {
    expect(decl(globals, ".ss-file-row", "padding")).toBe("0 0 0 calc(12px + var(--depth, 0) * 14px)");
    // 深度是调用点报的:文件树在 CodeService 里,行上只带 --depth
    const code = readFileSync(join(WEB_SRC, "components/deliverable/CodeService.tsx"), "utf8");
    expect(code).toContain('className="ss-file-row"');
    expect(code).toContain('"--depth": depth');
  });

  it("仪器自检:行内对象 / 同文件的样式常量 / 展开与条件 / 动态类名里的几何都读得出来;画布上的节点、颜色与布局不算", () => {
    const one = (code: string) => scanTsx("x.tsx", code);
    expect(one('<button className="sansheng-button" style={{ padding: "1px 8px" }} />').controlGeometry).toEqual([
      "x.tsx:1  <button> 行内几何=[padding]",
    ]);
    // 写成样式常量(改之前角色配置页里 9 处都是这样 —— 只扫行内字面量会漏掉它们)
    expect(
      one('const BTN = { padding: "1px 6px", fontSize: "var(--text-caption)" } as const;\n<button className="sansheng-button" style={BTN} />')
        .controlGeometry,
    ).toEqual(["x.tsx:2  <button> 行内几何=[fontSize, padding]"]);
    expect(one('const A = { color: "red" };\n<button style={{ ...A, ...(on ? { height: 20 } : {}) }} />').controlGeometry).toEqual([
      "x.tsx:2  <button> 行内几何=[height]",
    ]);
    // 认不出的样式按违规报出来 —— 读不到不等于没有
    expect(one("<button style={props.style} />").controlGeometry).toEqual([
      "x.tsx:1  <button> style 认不出(不是对象字面量,也不是同文件的样式常量)",
    ]);
    expect(one("<button style={{ ...makeStyle() }} />").controlGeometry[0]).toContain("style 认不出");
    expect(one('<button style="padding:4px" />').controlGeometry[0]).toContain("style 认不出");
    // <a> 与 role=button 也算可点的东西
    expect(one('<a href="#/x" style={{ fontSize: 12 }} />').controlGeometry).toEqual(["x.tsx:1  <a> 行内几何=[fontSize]"]);
    expect(one('<span role="button" style={{ width: 10 }} />').controlGeometry).toEqual(["x.tsx:1  <span> 行内几何=[width]"]);
    // 工具类 / 修饰类(动态类名里的字面量也算)
    expect(one('<button className="sansheng-button px-3" />').buttonUtilityGeometry).toEqual(["x.tsx:1  <button> 工具类=[px-3]"]);
    expect(one('<button className="sansheng-button-primary min-h-8 text-sm" />').buttonUtilityGeometry).toEqual([
      "x.tsx:1  <button> 工具类=[min-h-8, text-sm]",
    ]);
    expect(one('<button className={on ? "sansheng-button-sm" : ""} />').orphanModifier).toEqual(["x.tsx:1  <button> 只挂了 sansheng-button-sm"]);
    expect(one('<button className="sansheng-button-danger" />').orphanModifier).toEqual(["x.tsx:1  <button> 只挂了 sansheng-button-danger"]);
    expect(one('<button className="sansheng-button-quiet" />').orphanModifier).toEqual(["x.tsx:1  <button> 只挂了 sansheng-button-quiet"]);
    // 行内写样子:挂了按钮类的元素不许(字色 / 底色 / 边都由类给);不是按钮的东西照旧可以
    expect(one('<button className="sansheng-button" style={{ borderColor: "var(--jade)" }} />').buttonInlineLook).toEqual([
      "x.tsx:1  <button> 行内写样子=[borderColor]",
    ]);
    expect(one('<button className="ss-fold-toggle" style={{ color: "var(--cinnabar)" }} />').buttonInlineLook).toEqual([]);
    // 画布上的节点:宽高不算(布局算的),内边距照查(该搬进它自己的类)
    expect(
      one('<button className="ss-dag-node" style={{ left: 8, top: 8, width: 190, height: 62, padding: 6 }} />').controlGeometry,
    ).toEqual(["x.tsx:1  <button> 行内几何=[padding]"]);
    // 不算的:颜色与布局、画布上节点的坐标与宽高、对齐用的 text-left、撑满的 w-full、不是控件的东西
    const ok = scanTsx(
      "x.tsx",
      [
        '<button className="ss-fold-toggle" style={{ background: "transparent", color: "var(--bone)" }} />',
        '<button className="ss-dag-node" style={{ left: 8, top: 8, width: 190, height: 62 }} />',
        '<button className="ss-artifact-node" style={{ position: "absolute", left: 8, top: 8, width: 168, height: 52 }} />',
        '<button className="sansheng-button sansheng-button-sm text-left flex-none" />',
        '<button className="sansheng-button sansheng-button-quiet w-full justify-between" data-active="true" />',
        '<span style={{ padding: 4, fontSize: 12 }} />',
      ].join("\n"),
    );
    expect(ok.controlGeometry).toEqual([]);
    expect(ok.buttonUtilityGeometry).toEqual([]);
    expect(ok.orphanModifier).toEqual([]);
    expect(ok.controls).toBe(5);
    expect(ok.buttonClassed).toBe(2);
    expect(ok.buttonInlineLook).toEqual([]);
  });

  it("仪器读到了东西:全仓库的可点元素与挂按钮类的元素不少于立规矩的时候(读不到文件也会全绿 —— 那是假通过)", () => {
    const controls = scanned.reduce((n, s) => n + s.controls, 0);
    const buttonClassed = scanned.reduce((n, s) => n + s.buttonClassed, 0);
    expect(controls).toBeGreaterThanOrEqual(125);
    expect(buttonClassed).toBeGreaterThanOrEqual(67);
  });

  it("画布上的节点有底有边,依赖图与工件关系图同一个样子(工件图的节点此前引用了两个从没定义的变量,25 个节点没有底也没有边)", () => {
    for (const sel of [".ss-dag-node", ".ss-artifact-node"]) {
      expect(decl(globals, sel, "border"), `${sel} 的边`).toBe("1px solid var(--ink-3)");
      expect(decl(globals, sel, "background"), `${sel} 的底`).toBe("var(--ink-2)");
      expect(decl(globals, sel, "border-radius")).toBe("6px");
    }
    // 选中的那一个:提一档亮度
    expect(decl(globals, '.ss-artifact-node[data-selected="true"]', "background")).toBe("var(--ink-3)");
  });

  it("筛选表单的输入框与下拉和旁边的紧凑按钮一样高(评审实例上量到矮 1px)", () => {
    expect(decl(globals, ".ss-filter-input", "min-height")).toBe("var(--button-height-xs)");
    expect(decl(globals, ".ss-filter-input", "font-size")).toBe("var(--text-caption)");
  });
});

describe("界面底线 · ⑥ 用到的样式变量都有定义(2026-12-08)", () => {
  const source = FILES.map((f) => ({ rel: f.rel, text: readFileSync(f.abs, "utf8") }));

  it("没有回退值的 `var(--x)`:样式表或组件里一定有人定义过它(行内写进去的运行期变量也算定义)", () => {
    const missing = undefinedStyleVars(source);
    expect(missing, missing.join("\n")).toEqual([]);
    // 仪器读到了东西:全仓库用到的变量不少于立规矩的时候(读不到文件也会全绿 —— 那是假通过)
    const names = new Set(source.flatMap((f) => [...f.text.matchAll(/var\(\s*(--[a-zA-Z0-9-]+)/g)].map((m) => m[1] ?? "")));
    expect(names.size).toBeGreaterThanOrEqual(100);
  });

  it("仪器自检:没定义的变量会被抓到;带回退值的、运行期写进去的、写在注释里的不算", () => {
    const css = (body: string) => [{ rel: "a.css", text: body }];
    expect(undefinedStyleVars(css(".n { background: var(--panel); border: 1px solid var(--line); }"))).toEqual([
      "a.css  var(--panel) 没有定义",
      "a.css  var(--line) 没有定义",
    ]);
    expect(undefinedStyleVars(css(":root { --panel: #111; } .n { background: var(--panel); }"))).toEqual([]);
    // 带回退值:取不到就用备用值,是写法的一部分
    expect(undefinedStyleVars(css(".n { color: var(--nav-item-color, var(--text-2)); }"))).toEqual([]);
    expect(undefinedStyleVars(css(".n { color: var(--nav-item-color, #ccc); }"))).toEqual([]);
    // 运行期写进去的变量:行内样式对象的键 / setProperty
    expect(
      undefinedStyleVars([
        { rel: "a.css", text: ".row { padding-left: calc(12px + var(--depth, 0) * 14px); width: var(--scale); }" },
        { rel: "b.tsx", text: '<div style={{ "--depth": depth }} />\ndocument.documentElement.style.setProperty("--scale", "1");' },
      ]),
    ).toEqual([]);
    // 写在注释里的示例不算
    expect(undefinedStyleVars(css("/* 以前是 var(--panel) */ .n { color: red; }\n// var(--line)\n"))).toEqual([]);
    expect(undefinedStyleVars([{ rel: "c.tsx", text: "// var(--panel) 旧写法\n<div />" }])).toEqual([]);
  });
});

/** 扫单个 TSX 文件里「交互控件里套交互控件」的情况(如 `<button>` 里套 `<span role="button">` / `<a>` / `<button>`)。 */
function findNestedInteractive(rel: string, src: string): string[] {
  const sf = ts.createSourceFile(rel, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const INTERACTIVE = new Set(["button", "a", "input", "select", "textarea", "summary"]);
  const tagOf = (node: ts.JsxOpeningElement | ts.JsxSelfClosingElement): string | null => {
    const tag = node.tagName.getText(sf);
    if (INTERACTIVE.has(tag)) return tag;
    for (const a of node.attributes.properties) {
      if (ts.isJsxAttribute(a) && a.name.getText(sf) === "role" && a.initializer) {
        const val = a.initializer.getText(sf).replace(/^["']|["']$/g, "");
        if (val === "button" || val === "link") return `${tag}[role=${val}]`;
      }
    }
    return null;
  };
  const hits: string[] = [];
  const stack: string[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isJsxElement(n)) {
      const hit = tagOf(n.openingElement);
      if (hit !== null && stack.length > 0) {
        const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
        hits.push(`${rel}:${line}  <${hit}> 嵌在 <${stack[stack.length - 1]}> 里`);
      }
      if (hit !== null) stack.push(hit);
      ts.forEachChild(n, visit);
      if (hit !== null) stack.pop();
      return;
    }
    if (ts.isJsxSelfClosingElement(n)) {
      const hit = tagOf(n);
      if (hit !== null && stack.length > 0) {
        const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
        hits.push(`${rel}:${line}  <${hit}> 嵌在 <${stack[stack.length - 1]}> 里`);
      }
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return hits;
}

describe("界面底线 · ⑦ 控件里不许嵌控件(2026-12-08 P8)", () => {
  it("全仓 TSX 不出现交互控件嵌套(按钮里套按钮 / 链接 / role=button;此前成员卡与工件行各踩过一次)", () => {
    const offenders = FILES.filter((f) => f.rel.endsWith(".tsx")).flatMap((f) =>
      findNestedInteractive(f.rel, readFileSync(f.abs, "utf8")),
    );
    expect(offenders, offenders.join("\n")).toEqual([]);
  });

  it("仪器自检:按钮套按钮、按钮套 role=button、链接套输入框都能抓到;同级并列不算", () => {
    expect(
      findNestedInteractive("x.tsx", '<button><span role="button">验收</span></button>'),
    ).toEqual(["x.tsx:1  <span[role=button]> 嵌在 <button> 里"]);
    expect(
      findNestedInteractive("x.tsx", '<a href="#/x"><input type="checkbox" /></a>'),
    ).toEqual(["x.tsx:1  <input> 嵌在 <a> 里"]);
    expect(
      findNestedInteractive("x.tsx", '<div><button>看详情</button><button>验收</button></div>'),
    ).toEqual([]);
  });
});
