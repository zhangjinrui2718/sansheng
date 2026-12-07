/**
 * 设置页 · 工作目录的回执要如实(2026-12-07 评审补)
 *
 * 实测:改了工作目录、保存,回执写「✓ 已保存,下次发消息生效」—— 对这一项是假话:
 * 工作根在宿主启动时取一次,要**重启服务**才换(`tests/platform/settings-cwd.test.ts`
 * 钉服务端那一侧的现状)。⇒ 设置页读 `GET /api/config` 的实际值,两边不一致时:
 *   · 回执改口「工作目录重启服务后生效」;
 *   · 字段底下常显一行「重启前实际在用的是 …」。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const WEB_SRC = join(process.cwd(), "web/src");
const source = (rel: string): string =>
  readFileSync(join(WEB_SRC, rel), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

describe("设置页:工作目录改了要重启才生效,界面如实说", () => {
  const panel = source("components/settings/SettingsPanel.tsx");

  it("读了服务此刻实际在用的工作目录(GET /api/config),不是只看自己刚保存的草稿", () => {
    expect(panel).toContain("getConfig()");
    expect(panel).toContain("setEffectiveCwd(c.cwd)");
    // 判据 = 「保存的」与「实际在用的」不一致(两边都不是空才知道)。
    expect(panel).toContain("settings.cwd !== effectiveCwd");
  });

  it("不一致时:回执改口 + 字段底下常显一行(不是 1.8 秒就消失的那句)", () => {
    expect(panel).toContain('"✓ 已保存 —— 工作目录重启服务后生效" : "✓ 已保存,下次发消息生效"');
    expect(panel).toContain('data-role="cwd-pending-restart"');
    expect(panel).toContain("重启服务后才生效;重启前实际在用的是");
    // 常显那一行里摆的是**实际在用的**那个,不是新保存的那个。
    expect(panel).toMatch(/data-role="cwd-pending-restart"[\s\S]{0,200}重启前实际在用的是 <code>\{effectiveCwd\}<\/code>/);
  });

  it("`GET /api/config` 这条读面有读者了(此前只有外壳为「未配模型」那一面读它)", () => {
    const api = source("lib/api.ts");
    expect(api).toContain('request<AppConfigResponse>("/config")');
  });
});
