/**
 * 设置写入 · 唯一实现
 *
 * ── 为什么必须只有一份 ──────────────────────────────────────────
 *
 * 这段逻辑里有一条**很容易写错、写错了后果很隐蔽**的规则:
 *
 * > 用户没填 apiKey(undefined)或填的是掩码串 → **保留旧真值**;
 * > 填了新真值 → 用它。
 *
 * 漏掉这条的后果是:用户改了一下模型名,保存后 **API key 被清空** ——
 * 而界面上看不出任何异常(掩码照常显示),直到下一次调用报「No API key」。
 *
 * 旧系统在 `src/server/http.ts` 的 PUT 里有一份,新平台的 settings 路由也要,
 * 复制一份就是两处独立的、都可能写错的实现。所以提取到这里。
 *
 * ── 与旧系统的关系 ──────────────────────────────────────────────
 *
 * 两者都调 `applySettingsPatch`。旧侧多一步 `kernel.invalidate()`
 * (那是旧 kernel 的生命周期,不属于设置本身),所以它不由本模块负责。
 */
import {
  feishuFolderTokenOf, genProviderId, isMaskedApiKey, isThinkingLevel,
  providerIdsOf, sanitizeRoleModels,
  type ProviderConfig, type Settings, type SettingsStore,
} from "./settings.js";
import { maskApiKey } from "./keyring.js";
import type { FeishuSettings, RoleModels, SettingsPublic } from "@shared/types/settings.js";

/** PUT /api/settings 的请求体形态(所有字段可选,局部更新)。 */
export interface SettingsPatch {
  providers?: Array<Partial<ProviderConfig>>;
  activeProviderId?: string;
  /**
   * 角色 → provider 条目 id(2026-12-04)。**整表替换**(与 `providers` 同一条
   * 纪律:传了就是新全表,没传就是不动);非法项(未知角色 / 指向不存在的条目)
   * 丢掉而不是报错 —— 见 `sanitizeRoleModels`。
   */
  roleModels?: Record<string, string>;
  cwd?: string;
  personaName?: string;
  costBudgetUsd?: number;
  /** 飞书那一节(2026-11-29):也是局部更新 —— 没传的键保留旧值。 */
  feishu?: Partial<FeishuSettings>;
}

export type ApplyResult =
  | { readonly ok: true; readonly settings: Settings }
  | { readonly ok: false; readonly error: string };

/** 把库里的设置转成可下发的形状(apiKey 掩码)。 */
export function toPublicSettings(s: Settings): SettingsPublic {
  return {
    providers: s.providers.map((p) => ({
      id: p.id,
      label: p.label,
      provider: p.provider,
      modelId: p.modelId,
      apiKey: maskApiKey(p.apiKey),
      hasApiKey: p.apiKey.length > 0,
      baseUrl: p.baseUrl,
      thinkingLevel: p.thinkingLevel,
    })),
    activeProviderId: s.activeProviderId,
    roleModels: s.roleModels,
    cwd: s.cwd,
    personaName: s.personaName,
    costBudgetUsd: s.costBudgetUsd,
    feishu: s.feishu,
  };
}

function isPatch(v: unknown): v is SettingsPatch {
  return v !== null && typeof v === "object";
}

/**
 * 应用一次设置更新并落盘。
 *
 * **不抛异常** —— 设置写失败要给用户一句能读懂的话,而不是一个栈回溯。
 */
export function applySettingsPatch(store: SettingsStore, body: unknown): ApplyResult {
  if (!isPatch(body)) return { ok: false, error: "请求体不是合法 JSON 对象" };
  if (body.providers !== undefined && !Array.isArray(body.providers)) {
    return { ok: false, error: "providers 必须是数组" };
  }

  const cur = store.load();
  const curById = new Map(cur.providers.map((p) => [p.id, p]));

  // **不传 providers 就是「不动它」,不是「清空它」。**
  //
  // 这里原本写成 `(body.providers ?? [])`,于是「只改 cwd」的一次局部更新会把
  // 用户所有 provider 配置**全部清掉** —— 而接口返回 200、界面看不出异常,
  // 直到下次调用才发现没有 provider。测试(grep「局部更新」)当场抓到了它。
  const nextProviders: ProviderConfig[] =
    body.providers === undefined
      ? cur.providers
      : body.providers.map((p) => {
          const existing = p.id !== undefined && p.id !== "" ? curById.get(p.id) : undefined;
          // ── 这条是整段逻辑里唯一容易写错的地方(见文件头) ──
          let apiKey = existing?.apiKey ?? "";
          if (p.apiKey !== undefined && p.apiKey !== null && !isMaskedApiKey(p.apiKey)) {
            apiKey = p.apiKey;
          }
          return {
            id: p.id !== undefined && p.id !== "" ? p.id : genProviderId(),
            label: p.label !== undefined && p.label !== "" ? p.label : (p.provider ?? "未命名"),
            provider: p.provider ?? "",
            modelId: p.modelId ?? "",
            apiKey,
            ...(p.baseUrl !== undefined && p.baseUrl !== "" ? { baseUrl: p.baseUrl } : {}),
            // 脏值退回 "medium"(2026-12-04:此前是 `as ThinkingLevel` 原样透传)
            thinkingLevel: isThinkingLevel(p.thinkingLevel) ? p.thinkingLevel : "medium",
          };
        });

  // activeProviderId 指向一个已被删掉的 provider 时,回落到第一个 ——
  // 否则「活动 provider」会变成一个不存在的 id,而后续解析模型会静默失败
  let activeProviderId = body.activeProviderId ?? cur.activeProviderId;
  if (!nextProviders.some((p) => p.id === activeProviderId)) {
    activeProviderId = nextProviders[0]?.id ?? "";
  }

  // 角色 → 条目(2026-12-04):**没传就是不动**;传了就是整表替换。
  // ⚠️ 两种情形都要过一遍 `sanitizeRoleModels` —— 因为 `providers` 可能刚被改过
  // (删掉一条),那时「没传 roleModels」也会留下指向已删条目的值。
  const roleModels: RoleModels = sanitizeRoleModels(
    body.roleModels === undefined ? cur.roleModels : body.roleModels,
    providerIdsOf(nextProviders),
  );

  // 飞书那一节:没传就是「不动它」;传了就逐键合并(与 providers 同一条纪律 ——
  // 把没传的键清掉,等于「改一下开关,根文件夹地址没了」)。
  // (请求体只验过「是个对象」,所以这一节本身还得再防一手 null / 非对象。)
  const pf = body.feishu !== null && typeof body.feishu === "object" ? body.feishu : undefined;
  const feishu: FeishuSettings = pf === undefined ? cur.feishu : {
    requirePublish: pf.requirePublish === undefined ? cur.feishu.requirePublish : pf.requirePublish === true,
    // 换了文件夹而没给新地址 ⇒ 旧地址作废(留着它,设置页会显示一个指错了的链接)。
    rootFolderToken: pf.rootFolderToken === undefined ? cur.feishu.rootFolderToken : feishuFolderTokenOf(pf.rootFolderToken),
    rootFolderUrl: pf.rootFolderUrl !== undefined && typeof pf.rootFolderUrl === "string"
      ? pf.rootFolderUrl
      : pf.rootFolderToken === undefined ? cur.feishu.rootFolderUrl : "",
  };

  const next: Settings = {
    ...cur,
    providers: nextProviders,
    activeProviderId,
    roleModels,
    cwd: body.cwd ?? cur.cwd,
    personaName: body.personaName ?? cur.personaName,
    ...(body.costBudgetUsd !== undefined ? { costBudgetUsd: body.costBudgetUsd } : {}),
    feishu,
  };

  store.save(next);
  return { ok: true, settings: next };
}
