/**
 * Sansheng 共享类型:Settings (M1.5 · 多 provider)
 */
import type { ProjectRole } from "./platform";

export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high";

/**
 * 角色 → 用哪个 provider 条目(2026-12-04 · 按角色配模型)。
 *
 * 值是 `providers[].id`(**条目 id**,不是 provider 名 —— 同一家的两个模型 / 两把
 * key 是两条条目,角色要指到具体那一条)。**没配的角色跟随默认**
 * (`activeProviderId`);指向不存在条目的值在读盘与写入两侧都会被丢掉
 * (与 `activeProviderId` 的回落纪律同一条)。
 */
export type RoleModels = Partial<Record<ProjectRole, string>>;

/** 一个已配置的 LLM provider(可配多个,activeProviderId 指定当前用哪个) */
export interface ProviderConfig {
  id: string;              // 唯一 id,如 "prov_ab12cd"
  label: string;           // 用户起的显示名,如 "MiniMax 主力"
  provider: string;        // pi provider id,如 "minimax-cn"
  modelId: string;         // 模型 id,如 "MiniMax-M3"
  apiKey: string;          // 服务端返回时已 mask
  hasApiKey: boolean;      // 服务端计算,前端只读
  baseUrl?: string;        // 可选自定义 gateway
  thinkingLevel: ThinkingLevel;
}

/**
 * 飞书文档(2026-11-29):文档类交付物放到飞书的开关与落点。
 *
 * `requirePublish` 的缺省是**开** —— 用户裁决「交付物一定是要飞书文档」;
 * 设置页留这个开关是为了飞书长期不可用时还能继续交付(关掉 = 回到本地预览的老行为)。
 */
export interface FeishuSettings {
  requirePublish: boolean;
  /** 「三生交付物」根文件夹的 token;空串 = 还没建(第一次发布时由平台建并记下)。 */
  rootFolderToken: string;
  rootFolderUrl: string;
}

export interface SettingsPublic {
  providers: ProviderConfig[];
  activeProviderId: string;
  /** 角色 → provider 条目 id;没配的角色跟随默认(2026-12-04)。 */
  roleModels: RoleModels;
  cwd: string;
  personaName: string;
  agentDir?: string;
  costBudgetUsd?: number;
  feishu: FeishuSettings;
}

export interface ProviderInfo {
  id: string;
  name: string;
  models: ModelInfo[];
}

export interface ModelInfo {
  id: string;
  name: string;
  provider: string;
  contextWindow?: string;
  reasoning: boolean;
}