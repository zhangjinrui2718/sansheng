/**
 * 改工作目录:**保存成功 ≠ 生效**(2026-12-07 评审实测)
 *
 * ── 现场 ────────────────────────────────────────────────────────
 *
 * 评审实例上把设置里的工作目录从 A 改成 B、保存:回执 200,`GET /api/settings` 报 B;
 * 而 `GET /api/config` 与 `GET /api/health` 报的**实际工作目录**还是 A —— 因为工作根是宿主
 * 启动那一刻取的一次(`host/serve.ts`:`const cwd = opts.cwd ?? booted.settings.cwd`),
 * 保存只会丢掉常驻会话(`reapplySettings`),**要重启服务才换根**。
 *
 * 这本身是一个可以接受的行为(工作根被烘进了工作区端口与代码服务,热切换是另一件事);
 * 不可接受的是界面对它撒谎 —— 设置页的回执写「已保存,下次发消息生效」。
 * 所以设置页现在读 `GET /api/config` 的实际值,两边不一致时如实说「重启服务后生效」
 * (`tests/web/settings-cwd-restart.test.ts` 钉那一侧)。
 *
 * ⚠️ 这一条钉的是**现状**,不是愿望:哪天工作目录做成了热切换,这里会红 ——
 * 那时把设置页那句提示和这份测试一起拿掉。
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createPlatformHost, type PlatformHost } from "../../src/platform/host/serve.js";
import { listProviders, providerEnvKey } from "../../src/platform/runtime/agentRuntime/pi/providers.js";
import type { SettingsPublic } from "@shared/types/settings";

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe("工作目录:保存之后、重启之前", () => {
  let dataDir: string | undefined;
  let host: PlatformHost | undefined;

  afterEach(async () => {
    await sleep(10);
    host?.close();
    host = undefined;
    if (dataDir !== undefined) rmSync(dataDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it("PUT /api/settings 换了工作目录 ⇒ 200;设置面报新值,而实际在用的(配置面 / 健康面)仍是启动时那个", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    // 只挑有 env 映射的 provider(与别的宿主测试同一条纪律)。
    const a = listProviders().find((p) => p.models.length > 0 && providerEnvKey(p.id) !== undefined);
    if (a === undefined || a.models[0] === undefined) throw new Error("内建 provider 目录是空的");
    dataDir = mkdtempSync(join(tmpdir(), "ss-settingscwd-"));
    const root = join(dataDir, "ws");
    const other = join(dataDir, "ws2");
    mkdirSync(root, { recursive: true });
    mkdirSync(other, { recursive: true });
    writeFileSync(
      join(dataDir, "settings.json"),
      JSON.stringify({
        providers: [
          { id: "prov_a", label: "A", provider: a.id, modelId: a.models[0].id, apiKey: "key-a", thinkingLevel: "off" },
        ],
        activeProviderId: "prov_a", cwd: root, personaName: "测试",
      }),
      { mode: 0o600 },
    );
    host = createPlatformHost({
      dataDir, host: "127.0.0.1", port: 0, version: "test", cwd: root,
      dispatchIntervalMs: 3_600_000,
    });

    const before = (await (await host.app.request("/api/settings")).json()) as SettingsPublic;
    expect(before.cwd).toBe(root);

    const res = await host.app.request("/api/settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...before, cwd: other }),
    });
    expect(res.status, "保存本身是成功的").toBe(200);

    // 设置面:新值。
    const after = (await (await host.app.request("/api/settings")).json()) as SettingsPublic;
    expect(after.cwd).toBe(other);
    // 实际在用的:设置页拿这两处对账 —— 不一致就如实说「要重启」。
    const config = (await (await host.app.request("/api/config")).json()) as { cwd: string };
    expect(config.cwd, "实际工作目录没换(宿主启动时取的一次)").toBe(root);
    const health = (await (await host.app.request("/api/health")).json()) as { cwd: string };
    expect(health.cwd).toBe(root);
  });
});
