/**
 * 空态哨兵 —— 空态说清三件事:是什么情况 / 以后怎么才会有 / 一个动作(2026-12-07,企业级打磨 P2)。
 *
 * ── 治的是什么病 ────────────────────────────────────────────────
 *
 * 全站 23 处空态(14 个文件,按语法树数)走查下来:
 *   · 「暂无用户画像」「暂无工件」—— 只说「没有」,不说**怎么才会有**(记忆页的三段全是这种);
 *   · 「目录为空(已读到,真没有条目)」—— 开发者对自己说的话上了屏;
 *   · 「查询中…」套着空态的壳 —— 加载不是空态:那会把「还在读」渲染成「没有」;
 *   · 没有一处给动作:项目列表空态让人「到业务经理里谈第一个」,却不给一个能点的东西;
 *   · **底座自己在违反第一条**:`<DataState>` 的「加载中」与「读不到」两支在三种外观下都渲染成 `<EmptyState>` ——
 *     文字对了,虚线框在说「查过了,没有」(改掉这两处之后是 21 处 / 13 个文件)。
 *
 * ── 判据 ────────────────────────────────────────────────────────
 *
 *   ① 空态里不许出现「加载中 / 查询中 / 读取中」(还在读不是空态);
 *   ② 空态里不许出现开发者口吻(「已读到」「真没有」「没接上」「不是没…」);
 *   ③ 用户在这儿真能做点什么的那几处,必须带一个**真链接**的动作(`action` + `href`);
 *      平台自己会补上的(拆解、审查)只说「之后会出现在这里」—— 那是文案的事,不由这一条管。
 *   ④ `EmptyState` 自己的行为:有动作才渲染 `.ss-empty-action`;
 *   ⑤ 读面四态的底座(`<DataState>`)不拿空态壳装「加载中 / 读不到」:加载中一律一行小字;
 *      读不到与读失败是同一种红壳(四种外观下都是)。
 *
 * 「暂无」这个词由界面词表管(`UI_TERM_RULES` 的「空态的说法」,`tests/web/ui-vocabulary.test.ts`)。
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import ts from "typescript";
import { DataState, type DataStateVariant } from "@/components/ui/DataState";
import { EmptyState } from "@/components/ui/primitives";

const WEB_SRC = join(process.cwd(), "web/src");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.tsx$/.test(name)) out.push(full);
  }
  return out;
}

interface EmptyUsage {
  file: string;
  line: number;
  /** 标签之间的全部文字(表达式取源码)。 */
  text: string;
  /** `action={…}` 的源码;没给就是 `null`。 */
  action: string | null;
}

/** 语法树:每一处 `<EmptyState …>…</EmptyState>` 的文字与动作。 */
function scanEmpties(rel: string, source: string): EmptyUsage[] {
  const sf = ts.createSourceFile(rel, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out: EmptyUsage[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isJsxElement(node) && node.openingElement.tagName.getText(sf) === "EmptyState") {
      const attr = node.openingElement.attributes.properties.find(
        (p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(sf) === "action",
      );
      out.push({
        file: rel,
        line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
        text: node.children.map((c) => c.getText(sf)).join(" ").replace(/\s+/g, " ").trim(),
        action: attr?.initializer?.getText(sf) ?? null,
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

const USAGES: EmptyUsage[] = walk(WEB_SRC)
  .filter((abs) => !abs.endsWith("components/ui/primitives.tsx"))
  .flatMap((abs) => scanEmpties(relative(WEB_SRC, abs), readFileSync(abs, "utf8")));

/**
 * 用户在这儿真能做点什么的那几处 —— 「文件:第几处空态」从 1 数,按文件里出现的先后。
 * (记忆页第三处是语料搜索的空态:平台自动整理,没有可给的动作。)
 */
const MUST_HAVE_ACTION: Record<string, number[]> = {
  "features/memory/MemoryPage.tsx": [1, 2],
  "features/projects/ProjectListPage.tsx": [1],
};

describe("空态 · ① 还在读不是空态", () => {
  it("空态里没有「加载中 / 查询中 / 读取中」", () => {
    const offenders = USAGES.filter((u) => /加载中|查询中|读取中|正在读/.test(u.text)).map((u) => `${u.file}:${u.line}  ${u.text}`);
    expect(offenders, offenders.join("\n")).toEqual([]);
  });
});

describe("空态 · ② 不说开发者口吻", () => {
  it("空态里没有「已读到 / 真没有 / 没接上 / 不是没…」", () => {
    const offenders = USAGES
      .filter((u) => /已读到|真没有|没接上|不是没|不是没接/.test(u.text))
      .map((u) => `${u.file}:${u.line}  ${u.text}`);
    expect(offenders, offenders.join("\n")).toEqual([]);
  });
});

describe("空态 · ③ 能做点什么的地方给一个真链接", () => {
  it("记忆页两段与项目列表的空态带 `action`,动作是真链接(`href`)", () => {
    for (const [file, indexes] of Object.entries(MUST_HAVE_ACTION)) {
      const inFile = USAGES.filter((u) => u.file === file);
      expect(inFile.length, `${file} 的空态数量变了 —— 先确认再改这张表`).toBeGreaterThanOrEqual(Math.max(...indexes));
      for (const i of indexes) {
        const action = inFile[i - 1]?.action ?? null;
        expect(action, `${file} 第 ${i} 处空态没有动作`).not.toBeNull();
        expect(action).toContain("href={toHash(");
        expect(action).toContain('className="ss-link"');
      }
    }
  });

  it("工作项整段为空时:项目在进行中才有「去对话」(已结项的项目说了一句也没人接)", () => {
    const works = readFileSync(join(WEB_SRC, "features/works/WorksSection.tsx"), "utf8");
    const m = /projectActive \? \(\s*<a className="ss-link" href=\{toHash\(toProjectConversation\(\{ id: projectId \}\)\)\}>\s*去对话\s*<\/a>\s*\) : undefined/.exec(
      works.replace(/\/\*[\s\S]*?\*\//g, ""),
    );
    expect(m, "工作项空态的动作丢了,或者不再按「项目在进行中」判").not.toBeNull();
    expect(works).toContain('s.projects.find((p) => p.id === projectId)?.status === "active"');
  });
});

describe("空态 · ④ EmptyState 的行为", () => {
  it("有动作才渲染动作位;动作是原样的链接", () => {
    const withAction = renderToStaticMarkup(
      createElement(EmptyState, {
        action: createElement("a", { className: "ss-link", href: "#/chat" }, "去对话"),
        children: "还没有画像",
      }),
    );
    expect(withAction).toContain('<div class="ss-empty-action"><a class="ss-link" href="#/chat">去对话</a></div>');
    const without = renderToStaticMarkup(createElement(EmptyState, { children: "还没写目标" }));
    expect(without).toContain("还没写目标");
    expect(without).not.toContain("ss-empty-action");
  });
});

describe("空态 · ⑤ 读面四态的底座", () => {
  const VARIANTS: DataStateVariant[] = ["empty", "note", "card", "inline"];
  type NotReady = { kind: "loading" } | { kind: "unavailable" } | { kind: "error"; error: string };
  const renderState = (variant: DataStateVariant, state: NotReady): string =>
    renderToStaticMarkup(createElement(DataState, { what: "成员", state, variant, children: () => "拿到了" }));

  it("加载中:四种外观下都没有空态壳,只有一行小字", () => {
    for (const variant of VARIANTS) {
      const html = renderState(variant, { kind: "loading" });
      expect(html, variant).toContain("成员加载中…");
      expect(html, `${variant}:加载中不许套空态的壳`).not.toContain("ss-empty");
    }
  });

  it("读不到:与读失败是同一种壳(红字),只是不加「加载失败:」的前缀", () => {
    for (const variant of VARIANTS) {
      const unreadable = renderState(variant, { kind: "unavailable" });
      expect(unreadable, variant).toContain("读不到成员。");
      expect(unreadable, variant).not.toContain("加载失败");
      expect(unreadable.replace("读不到成员。", "X"), `${variant}:读不到与读失败该是同一种壳`).toBe(
        renderState(variant, { kind: "error", error: "boom" }).replace("加载失败:boom", "X"),
      );
    }
  });

  it("「重试」入口只由底座给:给了 `onRetry` 才有,且只在读失败 / 读不到时出现", () => {
    const rows = (): string => "拿到了";
    const retry = createElement("button", { type: "button", className: "ss-link" }, "重试");
    const withRetry = (state: NotReady): string =>
      renderToStaticMarkup(createElement(DataState, { what: "成员", state, onRetry: () => undefined, children: rows }));
    for (const state of [{ kind: "error", error: "boom" }, { kind: "unavailable" }] as const) {
      expect(withRetry(state), JSON.stringify(state)).toContain('data-role="read-retry"');
      expect(withRetry(state)).toContain(">重试</button>");
    }
    expect(withRetry({ kind: "loading" })).not.toContain("重试");
    expect(withRetry({ kind: "loading" })).not.toContain("read-retry");
    // 不给 `onRetry` 就没有这个入口(别的读面不许多出一个按钮)。
    expect(renderState("empty", { kind: "error", error: "boom" })).not.toContain("重试");
    expect(retry).toBeTruthy();
  });

  it("源码里底座不再 import 空态壳", () => {
    const src = readFileSync(join(WEB_SRC, "components/ui/DataState.tsx"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(src).not.toContain("<EmptyState");
  });
});

describe("仪器自检", () => {
  it("空态的文字与动作都取得出来;自闭合的也算;别的标签不算", () => {
    const src = [
      'const a = <EmptyState action={<a href="#/x">去</a>}>还没有 X</EmptyState>;',
      'const b = <EmptyState>还没有 Y</EmptyState>;',
      'const c = <EmptyState>{q ? "没有" : "也没有"}</EmptyState>;',
      'const d = <RedEmpty>不是它</RedEmpty>;',
    ].join("\n");
    const found = scanEmpties("x.tsx", src);
    expect(found.map((f) => f.text)).toEqual(["还没有 X", "还没有 Y", '{q ? "没有" : "也没有"}']);
    expect(found.map((f) => f.action)).toEqual(['{<a href="#/x">去</a>}', null, null]);
  });

  it("①② 的坏样本喂进去必须被报出来", () => {
    const bad = scanEmpties("x.tsx", 'const a = <EmptyState>查询中…</EmptyState>;\nconst b = <EmptyState>目录为空(已读到,真没有条目)</EmptyState>;');
    expect(bad.filter((u) => /加载中|查询中|读取中|正在读/.test(u.text))).toHaveLength(1);
    expect(bad.filter((u) => /已读到|真没有|没接上|不是没/.test(u.text))).toHaveLength(1);
  });
});
