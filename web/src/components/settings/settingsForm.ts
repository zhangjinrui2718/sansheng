/**
 * 设置页表单的判据层(2026-12-07,企业级打磨 P4)—— 纯函数,不碰 React、不取数。
 *
 * ── 它治的是什么 ────────────────────────────────────────────────
 *
 * 此前设置页的「保存」永远可点、永远亮着:没改过也能保存(保存一次 = 按角色重算一遍会话),
 * 改了之后没有任何「还没保存」的提示,点左栏去别的页,改的东西静默消失;
 * 保存失败只说「✗ 保存失败」,服务端给的原因被丢掉。
 *
 * 现在「有没有改过」是一个**比出来的事实**(草稿 vs 保存着的那一份),四件事都从它来:
 *   · 保存条只在改过之后出现;
 *   · 没改过时没有东西可保存;
 *   · 改过之后离开这一页会被拦一下;
 *   · 「放弃修改」= 回到保存着的那一份。
 *
 * ⚠️ **新建的条目由浏览器这边发 id**(`prov_` + 8 位十六进制,与服务端的 `genProviderId` 同形)。
 * 此前新建的条目保存时**不带 id**,于是「把它设为默认」只能先留空让服务端「取第一个」——
 * 加了第二条、勾它做默认、保存,默认其实落回了第一条;按角色指到新建条目上的选择也被丢掉。
 */
import type { ProviderConfig, ProviderInfo, RoleModels, SettingsPublic, ThinkingLevel } from "@shared/types/settings";
import type { ProjectRole } from "@shared/types/platform";
import { ROLE_LABEL } from "@/lib/vocab";

/** 编辑中的一条模型服务。`apiKey` 是**新输入的**密钥;空串 = 不改动。 */
export interface DraftProvider {
  readonly id: string;
  readonly label: string;
  readonly provider: string;
  readonly modelId: string;
  readonly apiKey: string;
  /** 服务端算的:这一条存没存过密钥(只用来决定输入框里的提示语)。 */
  readonly hasApiKey: boolean;
  readonly baseUrl: string;
  readonly thinkingLevel: ThinkingLevel;
}

/** 整张表单的草稿。保存在服务端的「默认那一条」与「按角色指定」都指向 `drafts[].id`。 */
export interface SettingsForm {
  readonly drafts: readonly DraftProvider[];
  readonly activeId: string;
  readonly roleModels: RoleModels;
  readonly cwd: string;
  readonly personaName: string;
}

export const THINKING_LEVELS: readonly ThinkingLevel[] = ["off", "minimal", "low", "medium", "high"];

/** 思考档在界面上的说法(闭集逐项对齐;界面上不出现 off / minimal 这样的取值名)。 */
export const THINKING_LABEL: Record<ThinkingLevel, string> = {
  off: "关闭",
  minimal: "最低",
  low: "低",
  medium: "中",
  high: "高",
};

/**
 * 键是不是一个已知角色 —— 角色表只从 `ROLE_LABEL` 来(它由 `tests/web/role-names.test.ts`
 * 对着后端 `ORG` 逐项对照),这里不另写一份角色清单。
 */
export function isRole(k: string): k is ProjectRole {
  return Object.prototype.hasOwnProperty.call(ROLE_LABEL, k);
}

/** 新建条目的 id:与服务端 `genProviderId()` 同形(`prov_` + 8 位十六进制)。 */
export function newEntryId(): string {
  const bytes = new Uint8Array(4);
  globalThis.crypto.getRandomValues(bytes);
  return `prov_${[...bytes].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export function toDrafts(settings: SettingsPublic): DraftProvider[] {
  return settings.providers.map((p) => ({
    id: p.id,
    label: p.label,
    provider: p.provider,
    modelId: p.modelId,
    apiKey: "", // 不回显真值/掩码,留空表示不改
    hasApiKey: p.hasApiKey,
    baseUrl: p.baseUrl ?? "",
    thinkingLevel: p.thinkingLevel,
  }));
}

/** 保存着的那一份 → 表单的起点(「放弃修改」回到的就是它)。 */
export function formOf(settings: SettingsPublic): SettingsForm {
  return {
    drafts: toDrafts(settings),
    activeId: settings.activeProviderId,
    roleModels: { ...settings.roleModels },
    cwd: settings.cwd,
    personaName: settings.personaName,
  };
}

/** 新建一条:供应商与模型先落到目录里的第一家(没有目录就空着,由表单判据拦住保存)。 */
export function newDraft(catalog: readonly ProviderInfo[]): DraftProvider {
  const first = catalog[0];
  return {
    id: newEntryId(),
    label: first?.name ?? "",
    provider: first?.id ?? "",
    modelId: first?.models[0]?.id ?? "",
    apiKey: "",
    hasApiKey: false,
    baseUrl: "",
    thinkingLevel: "medium",
  };
}

/** 换了供应商:模型跟着落到那一家的第一个(上一家的模型 id 在这一家没有意义)。 */
export function modelAfterProviderChange(catalog: readonly ProviderInfo[], providerId: string): string {
  return catalog.find((p) => p.id === providerId)?.models[0]?.id ?? "";
}

/**
 * 删掉一条;删的正好是默认那一条时,默认落到剩下的第一条(一条不剩就是空)。
 * 这只是草稿上的操作 —— 没保存之前「放弃修改」能把它要回来。
 */
export function withoutDraft(form: SettingsForm, id: string): Pick<SettingsForm, "drafts" | "activeId"> {
  const drafts = form.drafts.filter((d) => d.id !== id);
  return { drafts, activeId: form.activeId === id ? (drafts[0]?.id ?? "") : form.activeId };
}

/** 一条在列表行上的一句话:供应商 · 模型 · 思考:档位(目录里找不到的原样显示 id,不猜)。 */
export function entryLine(d: DraftProvider, catalog: readonly ProviderInfo[]): string {
  const info = catalog.find((p) => p.id === d.provider);
  const model = info?.models.find((m) => m.id === d.modelId);
  const providerName = info?.name ?? d.provider;
  const modelName = model?.name ?? d.modelId;
  const context = model?.contextWindow && model.contextWindow !== "" ? ` · ${model.contextWindow}` : "";
  return `${providerName || "未选供应商"} · ${modelName || "未选模型"}${context} · 思考:${THINKING_LABEL[d.thinkingLevel]}`;
}

/** 角色映射的规范形态:已知角色、指向仍然存在的条目、按键排序(两边同一种写法才比得出「改没改」)。 */
function roleModelsOf(form: Pick<SettingsForm, "drafts" | "roleModels">): RoleModels {
  const ids = new Set(form.drafts.map((d) => d.id));
  const out: RoleModels = {};
  for (const role of Object.keys(ROLE_LABEL)) {
    const id = form.roleModels[role as ProjectRole];
    if (id !== undefined && id !== "" && ids.has(id)) out[role as ProjectRole] = id;
  }
  return out;
}

/** 草稿的规范形态(一份可以逐字比的 JSON)。密钥也算进去:输入了新密钥 = 改过。 */
function snapshotOf(form: SettingsForm): string {
  return JSON.stringify({
    providers: form.drafts.map((d) => [d.id, d.label, d.provider, d.modelId, d.baseUrl, d.thinkingLevel, d.apiKey]),
    activeId: form.activeId,
    roleModels: roleModelsOf(form),
    cwd: form.cwd,
    personaName: form.personaName,
  });
}

/** 改没改过 —— 草稿与保存着的那一份逐项比。设置还没读到时谈不上「改过」。 */
export function isDirty(saved: SettingsPublic | null, form: SettingsForm): boolean {
  return saved === null ? false : snapshotOf(formOf(saved)) !== snapshotOf(form);
}

export interface SettingsFormPayload {
  readonly providers: Array<Omit<ProviderConfig, "apiKey" | "hasApiKey"> & { readonly apiKey: string }>;
  readonly activeProviderId: string;
  readonly roleModels: RoleModels;
  readonly cwd: string;
  readonly personaName: string;
}

/**
 * 要发给服务端的那一份。密钥空串原样带过去 = 「不改动」(服务端保留旧值);
 * 接口地址清空时不带这个键 = 删掉它(服务端按整条替换)。
 */
export function payloadOf(form: SettingsForm): SettingsFormPayload {
  return {
    providers: form.drafts.map((d) => ({
      id: d.id,
      label: d.label,
      provider: d.provider,
      modelId: d.modelId,
      apiKey: d.apiKey,
      ...(d.baseUrl !== "" ? { baseUrl: d.baseUrl } : {}),
      thinkingLevel: d.thinkingLevel,
    })),
    activeProviderId: form.activeId,
    roleModels: roleModelsOf(form),
    cwd: form.cwd,
    personaName: form.personaName,
  };
}

/**
 * 现在能不能保存 —— 不能的话,原因就是一句给人读的话。
 *
 * 这些情形服务端都**收得下**:没选模型的条目会被原样存起来,等到有人干活那一刻才报
 * 「解析不出模型」;空的显示名会让左上角没有名字。在保存之前就说,比在别处报强。
 */
export function formProblem(form: SettingsForm): string | null {
  for (const d of form.drafts) {
    if (d.provider === "") return `「${d.label || "新条目"}」还没选供应商`;
    if (d.modelId === "") return `「${d.label || "新条目"}」还没选模型`;
  }
  if (form.drafts.length > 0 && !form.drafts.some((d) => d.id === form.activeId)) return "还没选默认那一条";
  if (form.cwd.trim() === "") return "工作目录不能是空的";
  if (form.personaName.trim() === "") return "显示名不能是空的";
  return null;
}
