/**
 * 「三生现在能不能开始干活」—— 首启那一屏的判据(2026-12-07,企业级打磨 P2)。
 *
 * ── 治的是什么病 ────────────────────────────────────────────────
 *
 * 此前 App 里是一行 `needsSetup = !settings || …`:设置**还在读**(`settings === null`)
 * 也算「没配」⇒ 每次刷新都先闪一下「未配置 API Key」,几十毫秒后才换成对话页;
 * 设置**读失败**同样被说成「没配」—— 那是把「读不到」渲染成「没有」,这套界面反复吃过这个亏。
 *
 * ── 四种状态,各有各的屏幕 ──────────────────────────────────────
 *
 *   | 状态 | 什么时候 | 屏幕上 |
 *   |---|---|---|
 *   | `loading` | 设置还没读到,也没报错 | 空白页卡(不闪「没配」) |
 *   | `unreadable` | 设置读失败 | 「设置读不到」+ 原因 + 重试 |
 *   | `unconfigured` | 一条能用的条目都没有(没配供应商,或默认那条没有密钥) | 首启提示 + 去设置 |
 *   | `ready` | 其它 | 正常的页面 |
 */
import type { ProviderConfig, SettingsPublic } from "@shared/types/settings";

/** 当前激活的 provider 配置(可能 undefined)。 */
export function activeProviderOf(s: SettingsPublic | null): ProviderConfig | undefined {
  if (!s) return undefined;
  return s.providers.find((p) => p.id === s.activeProviderId) ?? s.providers[0];
}

export type SetupState = "loading" | "unreadable" | "unconfigured" | "ready";

/**
 * @param settings 设置读面的数据;`null` = 还没读到(或读失败)
 * @param error 设置读面的错误;`null` = 没报错
 */
export function setupStateOf(settings: SettingsPublic | null, error: string | null): SetupState {
  if (settings === null) return error === null ? "loading" : "unreadable";
  const active = activeProviderOf(settings);
  if (active === undefined || !active.hasApiKey) return "unconfigured";
  return "ready";
}
