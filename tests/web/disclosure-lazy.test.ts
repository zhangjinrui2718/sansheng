/**
 * `<Disclosure lazy>` 的判据(2026-12-08 企业级打磨 P7b)
 *
 * 普通的 `<Disclosure>` 是原生 `<details>`:收着的时候子内容**照样渲染**,只是看不见。
 * 对「展开才取数」的东西这不够 —— 子组件挂上就发请求,角色配置页此前一打开就为每份
 * 提示词各发一次历史请求,五个角色十来份,全是没人看的请求。
 *
 * `lazy` 那一档:子内容等展开才挂上(关回去就卸掉)。这一条钉三件事:
 *
 *  ① 默认不画子内容(负样本),`defaultOpen` 时画(正样本 —— 证明负样本不是「整块没渲染」);
 *  ② 不给 `lazy` 的老行为一个字没变(子内容照常渲染);
 *  ③ 历史面板用的是 `lazy` 那一档:收着的时候页面上没有「恢复到这一版」。
 *
 * ⚠️ SSR 里点不了 `<summary>`,所以「展开之后画出来」这一条只能钉源码(`onToggle` 写回状态)——
 * 真点一下的走查在评审实例上做(见 AGENTS.md「P7b」一节)。
 */
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Disclosure } from "@/components/ui/primitives";
import { UnitHistoryPanel } from "@/components/harness/HistoryPanel";

/** 与 annotation-budget / text-budget 同一把剥注释的尺:判据本身也写在组件注释里。 */
const source = (rel: string): string =>
  readFileSync(join(process.cwd(), "web/src", rel), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

describe("Disclosure 的 lazy:子内容等展开才画", () => {
  it("① 默认不画子内容;defaultOpen 时画(正样本证明负样本不是空转)", () => {
    const closed = renderToStaticMarkup(
      createElement(Disclosure, { summary: "历史版本", lazy: true }, "清单在这里"),
    );
    expect(closed).toContain("<summary>历史版本</summary>");
    expect(closed, "收着的时候子内容还是画出来了").not.toContain("清单在这里");
    expect(closed, "收着的时候 details 却是展开的").not.toMatch(/<details[^>]*\sopen/);

    const open = renderToStaticMarkup(
      createElement(Disclosure, { summary: "历史版本", lazy: true, defaultOpen: true }, "清单在这里"),
    );
    expect(open).toContain("清单在这里");
    expect(open).toMatch(/<details[^>]*\sopen/);
  });

  it("② 不给 lazy:老行为不变 —— 子内容照常渲染(只是收着看不见)", () => {
    const html = renderToStaticMarkup(createElement(Disclosure, { summary: "逐项看看" }, "条目在这里"));
    expect(html).toContain("条目在这里");
    expect(html).not.toMatch(/<details[^>]*\sopen/);
  });

  it("③ 展开与否跟着原生开关走(源码:onToggle 写回状态,open 才画 body)", () => {
    const src = source("components/ui/primitives.tsx");
    expect(src).toContain("onToggle={(e) => setOpen(e.currentTarget.open)}");
    expect(src).toContain("{open ? body : null}");
  });
});

describe("历史面板用的是 lazy 那一档", () => {
  it("收着的时候页面上没有「恢复到这一版」;展开才挂清单(源码)", () => {
    const html = renderToStaticMarkup(
      createElement(UnitHistoryPanel, { unitId: "research_worker.core", rev: 0, onRestored: () => {} }),
    );
    expect(html).toContain("<summary>历史版本</summary>");
    expect(html).not.toContain("恢复到这一版");
    expect(html).not.toContain("还没有历史版本");
    expect(source("components/harness/HistoryPanel.tsx")).toContain('<Disclosure lazy summary="历史版本">');
  });

  it("「恢复到这一版」要过一道确认(源码:默认是「恢复到这一版」,点了才换成「确认恢复」/「取消」)", () => {
    const src = source("components/harness/HistoryPanel.tsx");
    const confirmAt = src.indexOf("{confirming === e.sha ? (");
    expect(confirmAt, "确认态的分叉不见了").toBeGreaterThan(0);
    expect(src).toContain("onClick={() => setConfirming(e.sha)}");
    // 真正调恢复接口的那一下,只在确认态里(排在分叉之后)
    expect(src.indexOf("onClick={() => rollback(e.sha)}"), "「恢复到这一版」点一下就恢复了").toBeGreaterThan(confirmAt);
  });

  it("「查看全文」收着时,提示词编辑器不画历史面板(不发那一次请求的前提)", () => {
    const src = source("components/harness/PromptUnitEditor.tsx");
    expect(src).toContain("{expanded && !editing && historyRev !== undefined && unit.content.length > 0 && (");
  });
});
