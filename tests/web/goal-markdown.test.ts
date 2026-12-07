/**
 * 目标里的 markdown(2026-12-07,企业级打磨 P2)。
 *
 * ── 现场 ────────────────────────────────────────────────────────
 *
 * 项目目标是模型写的,常带 `**模块边界**`、`- 列表`、`` `代码` ``。此前三处都当纯文本裸渲染:
 * 项目概览的目标卡片、工作项面板的目标、项目列表的一行摘要 —— 屏幕上直接露出 `**`。
 *
 * ── 现在 ────────────────────────────────────────────────────────
 *
 *   · 整段的两处(概览 / 工作项面板)走全站唯一的 markdown 渲染面 `<Markdown>`
 *     (安全边界在 `shared/lib/markdown.ts`:裸 HTML 转义、危险协议降级 —— `markdown.test.ts` 钉着);
 *   · 一行摘要(项目列表)不能塞一个块级渲染面 ⇒ `plainTextOfMarkdown` 去掉记号再截。
 *     它**只去记号、不改内容**:认不出的写法原样保留。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { plainTextOfMarkdown } from "@/shared/lib/markdown";

const SRC = join(process.cwd(), "web/src");
const source = (rel: string): string =>
  readFileSync(join(SRC, rel), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

describe("plainTextOfMarkdown · 一行摘要里不露记号", () => {
  it("强调 / 代码 / 链接 / 图片:去掉记号,只留文字", () => {
    expect(plainTextOfMarkdown("覆盖 **全双工语音交互**、`兜底话术` 与 [约束](https://x.y/z)。")).toBe(
      "覆盖 全双工语音交互、兜底话术 与 约束。",
    );
    expect(plainTextOfMarkdown("![架构图](https://x.y/a.png)")).toBe("架构图");
  });

  it("行首的标题 / 引用 / 列表记号去掉", () => {
    expect(plainTextOfMarkdown("## 模块边界\n> 引用\n- 第一条\n* 第二条\n1. 第三条\n2) 第四条")).toBe(
      "模块边界\n引用\n第一条\n第二条\n第三条\n第四条",
    );
  });

  it("认不出的写法原样保留 —— 摘要不许悄悄改写内容", () => {
    // 单个星号 / 下划线:与正文里的星号、下划线分不清,不动。
    expect(plainTextOfMarkdown("2*3*4 与 snake_case_name")).toBe("2*3*4 与 snake_case_name");
    // 没闭合的强调:原样。
    expect(plainTextOfMarkdown("**没闭合")).toBe("**没闭合");
    expect(plainTextOfMarkdown("")).toBe("");
  });
});

describe("三处接线", () => {
  it("项目概览:目标卡片(长目标的夹断与全文、短目标)都走 <Markdown>", () => {
    const s = source("features/projects/ProjectOverview.tsx");
    expect(s.match(/<Markdown text=\{detail\.goal\} \/>/g)).toHaveLength(3);
    // 不许再把它当纯文本子节点裸渲染(`<Markdown text={detail.goal} />` 是属性,不算)。
    expect(s).not.toMatch(/\{detail\.goal\}\s*<\//);
  });

  it("工作项面板:目标的夹断与全文都走 <Markdown", () => {
    const s = source("features/works/WorksSection.tsx");
    expect(s.match(/<Markdown text=\{work\.goal\} \/>/g)).toHaveLength(2);
    expect(s).not.toMatch(/>\{work\.goal\}</);
  });

  it("项目列表:一行摘要先去记号再截;悬停全文也是去记号的", () => {
    const s = source("features/projects/ProjectListPage.tsx");
    expect(s).toContain("const plainGoal = plainTextOfMarkdown(p.goal);");
    expect(s).toContain("excerpt(plainGoal, 120)");
    expect(s).toContain("title={plainGoal}");
    expect(s).not.toContain("excerpt(p.goal");
  });
});
