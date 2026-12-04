/**
 * 按角色配模型(2026-12-04)· settings 侧的判据
 *
 * ── 这一份钉什么 ────────────────────────────────────────────────
 *
 * 「研究员用强模型、工程师用小模型」在库里只有一个落点:`Settings.roleModels`
 * (角色 → **provider 条目 id**)。它有三条容易写错、而且写错了**看起来完全正常**的
 * 边界,这里逐条钉住:
 *
 *   ① **指向不存在条目的值必须被丢掉**(读盘与写入两侧)—— 否则那个角色会
 *      「怎么都跑不起来」,而界面上看不出任何异常;
 *   ② **未知角色必须被丢掉** —— 角色集变了之后的老配置不该把新角色钉死;
 *   ③ **「没传就是不动」**(与 `providers` / `feishu` 同一条纪律)——
 *      但 `providers` 被删时,指向它的映射**仍然**要跟着丢。
 *
 * 另带一条顺手修掉的旧缺口:`thinkingLevel` 此前**没有枚举校验**,脏字符串会被
 * 原样存下、原样传给 SDK。
 *
 * 宿主侧(按角色解析模型 / 只丢变了的角色的会话 / 按角色降级)在
 * `role-model-host.test.ts`。
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SettingsStore, sanitizeRoleModels, providerIdsOf, isThinkingLevel,
} from "../../src/platform/infra/settings.js";
import { applySettingsPatch, toPublicSettings } from "../../src/platform/infra/settingsApply.js";

const PROVIDERS = [
  { id: "prov_a", label: "A", provider: "minimax-cn", modelId: "MiniMax-M3", apiKey: "key-a", thinkingLevel: "off" },
  { id: "prov_b", label: "B", provider: "zai", modelId: "glm-5.4", apiKey: "key-b", thinkingLevel: "off" },
] as const;

describe("sanitizeRoleModels · 角色 → 条目的唯一读法", () => {
  const ids = providerIdsOf(PROVIDERS);

  it("不是对象 / 是数组 / 是 null ⇒ 空表(不是「全角色都配了」)", () => {
    expect(sanitizeRoleModels(undefined, ids)).toEqual({});
    expect(sanitizeRoleModels(null, ids)).toEqual({});
    expect(sanitizeRoleModels("coding_worker", ids)).toEqual({});
    expect(sanitizeRoleModels(["coding_worker"], ids)).toEqual({});
  });

  it("未知角色 / 非字符串 / 空串 / 悬空 id 一律丢,合法项原样保留", () => {
    expect(
      sanitizeRoleModels(
        {
          coding_worker: "prov_b",
          research_worker: "prov_ghost",
          business_manager: "",
          project_manager: 42,
          quality_reviewer: null,
          nonsense_role: "prov_a",
        },
        ids,
      ),
    ).toEqual({ coding_worker: "prov_b" });
  });

  it("负样本:条目 id 存在但角色写错大小写 / 带空格 ⇒ 丢(不猜)", () => {
    expect(sanitizeRoleModels({ " coding_worker": "prov_b", Coding_Worker: "prov_b" }, ids)).toEqual({});
  });
});

describe("isThinkingLevel · 思考档位的枚举判据", () => {
  it("五个值之一才是;其余(数字 / null / 别的字符串)都不是", () => {
    for (const lv of ["off", "minimal", "low", "medium", "high"]) {
      expect(isThinkingLevel(lv)).toBe(true);
    }
    for (const bad of ["", "OFF", "xhigh", "max", 3, null, undefined, {}]) {
      expect(isThinkingLevel(bad)).toBe(false);
    }
  });
});

describe("SettingsStore · 读盘", () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ss-rolemodels-"));
    file = join(dir, "settings.json");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function write(raw: Record<string, unknown>): SettingsStore {
    writeFileSync(file, JSON.stringify({ providers: PROVIDERS, activeProviderId: "prov_a", cwd: dir, personaName: "测试", ...raw }), { mode: 0o600 });
    return new SettingsStore(file, null);
  }

  it("旧文件没有 roleModels ⇒ 空表(全部角色跟随默认)", () => {
    expect(write({}).load().roleModels).toEqual({});
  });

  it("悬空 id 与未知角色在读盘时就丢了", () => {
    const s = write({
      roleModels: { coding_worker: "prov_b", research_worker: "prov_ghost", nonsense_role: "prov_a" },
    }).load();
    expect(s.roleModels).toEqual({ coding_worker: "prov_b" });
  });

  it("thinkingLevel 是脏值 ⇒ 退回 medium(此前会原样存下并传给 SDK)", () => {
    writeFileSync(
      file,
      JSON.stringify({
        providers: [{ ...PROVIDERS[0], thinkingLevel: "xhigh" }],
        activeProviderId: "prov_a", cwd: dir, personaName: "测试",
      }),
      { mode: 0o600 },
    );
    expect(new SettingsStore(file, null).load().providers[0]?.thinkingLevel).toBe("medium");
  });
});

describe("applySettingsPatch · 写入", () => {
  let dir: string;
  let store: SettingsStore;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ss-rolemodels-patch-"));
    const file = join(dir, "settings.json");
    writeFileSync(
      file,
      JSON.stringify({
        providers: PROVIDERS, activeProviderId: "prov_a",
        roleModels: { coding_worker: "prov_b" }, cwd: dir, personaName: "测试",
      }),
      { mode: 0o600 },
    );
    store = new SettingsStore(file, null);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("没传 roleModels ⇒ 不动它", () => {
    const r = applySettingsPatch(store, { personaName: "三生" });
    expect(r.ok).toBe(true);
    expect(r.ok && r.settings.roleModels).toEqual({ coding_worker: "prov_b" });
  });

  it("传了 ⇒ 整表替换(没出现在表里的角色回到默认)+ 悬空 / 未知角色丢掉", () => {
    const r = applySettingsPatch(store, {
      roleModels: { research_worker: "prov_a", project_manager: "prov_ghost", nonsense: "prov_a" },
    });
    expect(r.ok && r.settings.roleModels).toEqual({ research_worker: "prov_a" });
    // 落盘的也是这一份(下一次 load 读回来一致)
    expect(store.load().roleModels).toEqual({ research_worker: "prov_a" });
  });

  it("providers 被删 ⇒ 指向它的角色映射跟着丢(哪怕没传 roleModels)", () => {
    const r = applySettingsPatch(store, { providers: [PROVIDERS[0]] });
    expect(r.ok && r.settings.roleModels).toEqual({});
  });

  it("掩码 key 保留旧真值(既有纪律,顺手回归)", () => {
    const r = applySettingsPatch(store, {
      providers: [{ ...PROVIDERS[1], apiKey: "****" }],
      roleModels: { coding_worker: "prov_b" },
    });
    expect(r.ok && r.settings.providers.find((p) => p.id === "prov_b")?.apiKey).toBe("key-b");
  });

  it("toPublicSettings 带 roleModels(设置页那张表的数据来源)", () => {
    expect(toPublicSettings(store.load()).roleModels).toEqual({ coding_worker: "prov_b" });
  });

  it("thinkingLevel 脏值 ⇒ medium(写入侧)", () => {
    const r = applySettingsPatch(store, {
      providers: [{ ...PROVIDERS[0], thinkingLevel: "max" }],
    });
    expect(r.ok && r.settings.providers[0]?.thinkingLevel).toBe("medium");
  });
});
