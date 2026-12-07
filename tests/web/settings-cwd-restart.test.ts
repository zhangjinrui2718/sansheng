/**
 * 设置页 · 工作目录的回执要如实(2026-12-07 评审补;同日企业级打磨 P4 随面板拆分而改指向)
 *
 * 实测:改了工作目录、保存,回执写「✓ 已保存,下次发消息生效」—— 对这一项是假话:
 * 工作根在宿主启动时取一次,要**重启服务**才换(`tests/platform/settings-cwd.test.ts`
 * 钉服务端那一侧的现状)。⇒ 设置页读 `GET /api/config` 的实际值,两边不一致时:
 *   · 回执改口「工作目录重启服务后生效」;
 *   · 字段底下常显一行「重启前实际在用的是 …」。
 *
 * 2026-12-07(P4):字段那一行搬去了 `GeneralSection.tsx`,回执抽成纯函数 `saveReceipt`
 * (`SettingsPanel.tsx`)—— 判据不变,直接比函数的返回值与渲染结果,不再靠源码里的整句字符串。
 */
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { saveReceipt } from "../../web/src/components/settings/SettingsPanel";
import { GeneralSection } from "../../web/src/components/settings/GeneralSection";

const WEB_SRC = join(process.cwd(), "web/src");
const source = (rel: string): string =>
  readFileSync(join(WEB_SRC, rel), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
/** 只留可见正文(去掉标签与 SSR 插的 `<!-- -->`)。 */
const visible = (html: string): string => html.replace(/<!-- -->/g, "").replace(/<[^>]*>/g, "");
const noop = (): void => undefined;

describe("设置页:工作目录改了要重启才生效,界面如实说", () => {
  const panel = source("components/settings/SettingsPanel.tsx");

  it("读了服务此刻实际在用的工作目录(GET /api/config),不是只看自己刚保存的草稿", () => {
    expect(panel).toContain("getConfig()");
    expect(panel).toContain("setEffectiveCwd(c.cwd)");
    // 判据 = 「保存的」与「实际在用的」不一致(两边都不是空才知道)。
    expect(panel).toContain("settings.cwd !== effectiveCwd");
  });

  it("回执:保存的与实际在用的不一致 ⇒ 说要重启;一致或读不到实际值 ⇒ 说下一轮生效", () => {
    expect(saveReceipt({ cwd: "/new" }, "/old")).toBe("已保存 —— 工作目录重启服务后生效");
    expect(saveReceipt({ cwd: "/same" }, "/same")).toBe("已保存 —— 新设置从下一轮开始用");
    // 读不到「实际在用哪个」时不许瞎说要重启(那是把「不知道」说成一个具体结论)。
    expect(saveReceipt({ cwd: "/x" }, null)).toBe("已保存 —— 新设置从下一轮开始用");
  });

  it("字段底下常显一行(不是 1.8 秒就消失的那句),摆的是**实际在用的**那个;一致时没有这一行", () => {
    const pending = renderToStaticMarkup(
      createElement(GeneralSection, {
        personaName: "三生", cwd: "/new", effectiveCwd: "/old", cwdPendingRestart: true,
        onPersonaName: noop, onCwd: noop,
      }),
    );
    expect(pending).toContain('data-role="cwd-pending-restart"');
    expect(visible(pending)).toContain("重启服务后才生效;重启前实际在用的是 /old。");
    expect(visible(pending)).not.toContain("重启前实际在用的是 /new");
    const same = renderToStaticMarkup(
      createElement(GeneralSection, {
        personaName: "三生", cwd: "/old", effectiveCwd: "/old", cwdPendingRestart: false,
        onPersonaName: noop, onCwd: noop,
      }),
    );
    expect(same).not.toContain('data-role="cwd-pending-restart"');
  });

  it("`GET /api/config` 这条读面有读者了(此前只有外壳为「未配模型」那一面读它)", () => {
    const api = source("lib/api.ts");
    expect(api).toContain('request<AppConfigResponse>("/config")');
  });
});
