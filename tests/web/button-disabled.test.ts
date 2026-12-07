/**
 * 按钮禁用态 —— 2026-12-07 评审补
 *
 * 实测(评审实例,对话页「新对话」):输入框为空,「发送 ⏎」已经是 `disabled`,
 * 可它是满亮度的品牌色、悬停还变亮 —— 与能点的时候一模一样。
 * 根因:禁用样式只写了 `.sansheng-button[disabled]`,主按钮用的是另一个 class
 * (`sansheng-button-primary`),选择器根本不匹配。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const css = readFileSync(join(process.cwd(), "web/src/styles/globals.css"), "utf8");

describe("按钮禁用态", () => {
  it("主按钮与次要按钮同一个禁用样式(半透明 + not-allowed)", () => {
    expect(css).toMatch(
      /\.sansheng-button\[disabled\],\s*\.sansheng-button-primary\[disabled\]\s*\{[^}]*opacity:\s*0\.4;[^}]*cursor:\s*not-allowed;/,
    );
  });

  it("禁用的按钮不吃悬停样式(悬停选择器都带 :not([disabled]))", () => {
    expect(css).toContain(".sansheng-button:not([disabled]):hover");
    expect(css).toContain(".sansheng-button-primary:not([disabled]):hover");
    // 旧的无条件悬停选择器不许回来(回来就等于禁用态又被点亮)。
    expect(css).not.toMatch(/\.sansheng-button(-primary)?:hover/);
  });
});
