/**
 * 首启那一屏:四种状态,各有各的屏幕(2026-12-07,企业级打磨 P2)。
 *
 * ── 治的是什么病 ────────────────────────────────────────────────
 *
 * App 里原先是 `needsSetup = !settings || …`:
 *   · 设置**还在读**也算「没配」⇒ 每次刷新先闪一下「未配置 API Key」;
 *   · 设置**读失败**同样被说成「没配」—— 把「读不到」渲染成「没有」;
 *   · 文案是行话(「至少配一个 LLM Provider 的 API Key 才能开始工作」)。
 *
 * 判据在 `entities/setup.ts`(`setupStateOf`),屏幕在 `components/settings/SetupScreens.tsx`,
 * App 只负责按状态挑屏幕。这一份钉:判据的七种输入、两屏上的字、App 的接线、
 * 以及设置 store 里两个读面的错误**不许合成一个字段**(合成时后成功的会擦掉前一个的失败)。
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { SettingsPublic } from "@shared/types/settings";
import { activeProviderOf, setupStateOf } from "@/entities/setup";
import { SetupHint, SetupUnreadable } from "@/components/settings/SetupScreens";
import * as api from "@/lib/api";
import { useSettingsStore } from "@/stores/settings";

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, getSettings: vi.fn(), getProviders: vi.fn(), putSettings: vi.fn() };
});

const WEB_SRC = join(process.cwd(), "web/src");
const source = (rel: string): string =>
  readFileSync(join(WEB_SRC, rel), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

function settings(over: Partial<SettingsPublic> = {}): SettingsPublic {
  return {
    providers: [{ id: "p1", label: "一", provider: "x", modelId: "m", apiKey: "", hasApiKey: true, thinkingLevel: "off" }],
    activeProviderId: "p1",
    roleModels: {},
    cwd: "/tmp/ws",
    personaName: "三生",
    ...over,
  } as unknown as SettingsPublic;
}
const NO_KEY = { id: "p1", label: "一", provider: "x", modelId: "m", apiKey: "", hasApiKey: false, thinkingLevel: "off" };

describe("首启判据 setupStateOf", () => {
  it("设置还没到、也没报错 ⇒ loading(不是「没配」)", () => {
    expect(setupStateOf(null, null)).toBe("loading");
  });

  it("设置读失败 ⇒ unreadable(读不到 ≠ 没有)", () => {
    expect(setupStateOf(null, "Unexpected token < in JSON")).toBe("unreadable");
  });

  it("一条条目都没有 ⇒ unconfigured", () => {
    expect(setupStateOf(settings({ providers: [], activeProviderId: "" }), null)).toBe("unconfigured");
  });

  it("默认那条没有密钥 ⇒ unconfigured", () => {
    expect(setupStateOf(settings({ providers: [NO_KEY] }), null)).toBe("unconfigured");
  });

  it("activeProviderId 指向不存在的条目 ⇒ 落到第一条(与运行期同一条判据)", () => {
    const s = settings({ activeProviderId: "ghost" });
    expect(activeProviderOf(s)?.id).toBe("p1");
    expect(setupStateOf(s, null)).toBe("ready");
  });

  it("有能用的条目 ⇒ ready;此时另一个读面的错误不参与判据", () => {
    expect(setupStateOf(settings(), null)).toBe("ready");
    expect(setupStateOf(settings(), "供应商目录读不到")).toBe("ready");
  });
});

describe("两屏上的字", () => {
  it("首启提示:说是什么情况、怎么办、一个动作;没有行话", () => {
    const html = renderToStaticMarkup(createElement(SetupHint, { onGo: () => undefined }));
    expect(html).toContain("还没接上模型");
    expect(html).toContain("去设置");
    // 动作是这一屏唯一的主按钮(全站主按钮的两个类)—— 静态预览里量到过:少了基类,
    // 它只有 24px 高、像一枚小标签,不像这一屏该点的那一个。
    expect(html).toContain('class="sansheng-button sansheng-button-primary"');
    for (const jargon of ["API Key", "Provider", "LLM", "未配置"]) {
      expect(html, `首启屏上不该出现「${jargon}」`).not.toContain(jargon);
    }
  });

  it("读不到:如实说读不到、带原因、给重试;不说「没配」", () => {
    const html = renderToStaticMarkup(createElement(SetupUnreadable, { reason: "EACCES: permission denied", onRetry: () => undefined }));
    expect(html).toContain("设置读不到");
    expect(html).toContain("EACCES: permission denied");
    expect(html).toContain("重试");
    expect(html).not.toContain("还没接上模型");
    expect(html).toContain('class="sansheng-button sansheng-button-primary"');
  });
});

describe("App 的接线", () => {
  const app = source("App.tsx");

  it("四种状态各挑一块屏幕,顺序是:还在读 → 读不到 → 没配 → 正常页面", () => {
    expect(app).toContain('const setup = setupStateOf(settings, settingsError);');
    expect(app).toContain('const needsSetup = setup === "unconfigured";');
    expect(app).toMatch(
      /setup === "loading" \? \(\s*page\(null\)\s*\) : setup === "unreadable" \? \(\s*page\(<SetupUnreadable reason=\{settingsError \?\? ""\} onRetry=\{\(\) => void loadSettings\(\)\} \/>\)/,
    );
    expect(app).toContain('needsSetup && route !== "settings" ? (');
  });

  it("⚠️ 不许再手写「设置没到就算没配」—— 那会把还在读 / 读不到都说成「没配」", () => {
    expect(app).not.toMatch(/!\s*settings\s*\|\|/);
    // 旧的私有 SetupHint(行话版)不许回来:首启屏只有 components/settings/SetupScreens.tsx 一处。
    expect(app).not.toContain("function SetupHint");
    expect(app).not.toContain("API Key");
  });
});

describe("设置 store:两个读面的错误分开记", () => {
  it("设置读失败之后,供应商目录读成功 ⇒ 设置的失败还在(否则首启判据把它当成「还在读」,屏幕一直空白)", async () => {
    const mocked = api as unknown as { getSettings: ReturnType<typeof vi.fn>; getProviders: ReturnType<typeof vi.fn> };
    useSettingsStore.setState({ settings: null, loaded: false, settingsError: null, providersError: null });
    mocked.getSettings.mockRejectedValueOnce(new Error("设置文件不是合法 JSON"));
    await useSettingsStore.getState().loadSettings();
    expect(useSettingsStore.getState().settingsError).toContain("不是合法 JSON");
    expect(setupStateOf(useSettingsStore.getState().settings, useSettingsStore.getState().settingsError)).toBe("unreadable");

    mocked.getProviders.mockResolvedValueOnce({ providers: [] });
    await useSettingsStore.getState().loadProviders();
    expect(useSettingsStore.getState().settingsError, "供应商目录的成功不许擦掉设置的失败").toContain("不是合法 JSON");
    expect(setupStateOf(useSettingsStore.getState().settings, useSettingsStore.getState().settingsError)).toBe("unreadable");
  });

  it("保存成功一次,savedRevision +1(App 靠它重取 /api/config);失败不动", async () => {
    const mocked = api as unknown as { putSettings: ReturnType<typeof vi.fn> };
    const before = useSettingsStore.getState().savedRevision;
    const next = settings({ personaName: "新名字" });
    mocked.putSettings.mockResolvedValueOnce({ settings: next });
    await useSettingsStore.getState().saveSettings(next);
    expect(useSettingsStore.getState().savedRevision).toBe(before + 1);
    expect(useSettingsStore.getState().settings?.personaName).toBe("新名字");

    mocked.putSettings.mockRejectedValueOnce(new Error("settings_write_failed"));
    await expect(useSettingsStore.getState().saveSettings(next)).rejects.toThrow("settings_write_failed");
    expect(useSettingsStore.getState().savedRevision).toBe(before + 1);
  });
});
