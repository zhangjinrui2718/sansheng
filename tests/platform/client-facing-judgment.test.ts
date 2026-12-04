/**
 * 「谁面向甲方」的判据只有一处(2026-12-04 · 批 1.0)
 *
 * ── 为什么要有这一份 ────────────────────────────────────────────
 *
 * 判据本体是代码内常量 `ROLE_SPECS[role].clientFacing`,读它的函数只有
 * `hub.ts` 的 `clientFacingAgentId(db)`。但历史上**还有两处绕开它**:
 *
 *   · `serve.ts` 的答复路径写死 `answeredByAgentId: "bm"` —— 组织表换 id 时它会
 *     **静默归错人**,而屏幕上一切正常(这就是本项目第 3 类静默失败);
 *   · 前端判通道读的是**项目成员表**(`GET /api/projects/:id/members`)——
 *     跨项目的业务经理对话里根本没有「当前项目」这个前提。
 *
 * 前者已改成读 `clientFacingAgentId(db)`;后者改成读全局 `GET /api/agents`
 * (`tests/web/channel-*.test.ts` 现在喂的就是 `agents`)。
 *
 * ⚠️ 这是**源码级哨兵**(与 `session-load-policy.test.ts` 同款):它钉的是
 * 「不许再出现写死的 agent id」这条纪律,不是行为 —— 行为由那几份通道测试管。
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const SERVE = readFileSync("src/platform/host/serve.ts", "utf8");
const HUB = readFileSync("src/platform/transport/hub.ts", "utf8");

/** 注释里的字不是判据(与 text-budget / annotation-budget 同一条剥注释纪律)。 */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/(^|[^:"'`\\])\/\/[^\n"'`]*$/gm, "$1");
}
const SERVE_CODE = stripComments(SERVE);
const HUB_CODE = stripComments(HUB);

describe("谁面向甲方 · 判据只有一处", () => {
  it("serve.ts 里不出现写死的 agent id 作为答复人", () => {
    expect(SERVE).not.toMatch(/answeredByAgentId:\s*"[A-Za-z_]+"/);
  });

  it("答复那一处读的是 clientFacingAgentId(db),并把结果交出去", () => {
    const at = SERVE.indexOf("onAnswerQuestion:");
    expect(at, "找不到 onAnswerQuestion —— 接线改了?先更新这份哨兵").toBeGreaterThan(-1);
    const block = SERVE.slice(at, at + 1500);
    expect(block).toContain("clientFacingAgentId(db)");
    expect(block).toMatch(/answeredByAgentId:\s*answerer/);
    // 读不到面向甲方的角色时**不许**拿一个写死的 id 顶上
    expect(block).toContain("no_client_facing_agent");
  });

  it("判据本体(那个常量)只有两处读,各回答一个不同的问题", () => {
    // ⚠️ 只数**代码**(注释里提到过它,注释不是判据)。
    //   · hub.ts 的 `clientFacingAgentId`:**谁是**面向甲方的那个 agent;
    //   · serve.ts 的 `channelForAgent`:**这个** agent 是不是面向甲方(回合写进哪条通道)。
    // 多出第三处就红 —— 那意味着又有人绕过这两处自己判了一遍。
    const inHub = (HUB_CODE.match(/ROLE_SPECS\[a\.role\]\.clientFacing/g) ?? []).length;
    const inServe = (SERVE_CODE.match(/ROLE_SPECS\[[^\]]+\]\.clientFacing/g) ?? []).length;
    expect(inHub, "hub.ts 的 clientFacingAgentId").toBe(1);
    expect(inServe, "serve.ts 的 channelForAgent").toBe(1);
  });
});
