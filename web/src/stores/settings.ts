/**
 * Sansheng Settings Store · 缓存 /api/settings、/api/providers
 *
 * 路径与错误处理统一交给 `lib/api.ts`(本文件的旧版是**直接 fetch** 的少数几个
 * 残点之一)。字段与行为不变:多 provider(providers[] + activeProviderId)。
 */
import { create } from "zustand";
import type { ProviderInfo, SettingsPublic } from "@shared/types/settings";
import * as api from "../lib/api";
// 「默认条目是哪一条」与首启判据住在判据层(`entities/setup.ts`);这里转出去,
// 原来从本文件 import 它的调用点不用改。
export { activeProviderOf } from "../entities/setup";
import { errorMessage } from "../lib/api";

interface SettingsState {
  settings: SettingsPublic | null;
  providers: ProviderInfo[];
  loaded: boolean;
  /**
   * 设置读面的错误 / 供应商目录读面的错误 —— **分开记**。
   * ⚠️ 此前合成一个 `error`:两次读各自 `set({ error: null })`,后成功的那个会把前一个的失败擦掉
   * (设置读失败、供应商目录读成功 ⇒ 错误没了、数据也没有 ⇒ 首启判据会把它当成「还在读」,屏幕一直是空白)。
   */
  settingsError: string | null;
  providersError: string | null;
  /**
   * 供应商目录的第一次读**落定没有**(成功或失败都算)。设置页「模型」那一段靠它分
   * 「还在读」与「读不到」(2026-12-07)—— 没有 `providersError` 不等于读到了。
   */
  providersLoaded: boolean;
  /**
   * 每保存成功一次 +1。`/api/config` 是**另一个**读面(顶栏的名字、设置页对账用的工作目录),
   * 它不经过本 store —— App 订阅这个数,变了就重取一次,两个读面才不会各说各的。
   */
  savedRevision: number;

  loadSettings(): Promise<void>;
  loadProviders(): Promise<void>;
  /** 保存并落缓存;**把服务端存下的那一份返回**(设置页拿它当新的基准 —— 那里有服务端分配/校正过的值)。 */
  saveSettings(next: SettingsPublic): Promise<SettingsPublic>;
}

export const useSettingsStore = create<SettingsState>((set) => ({
  settings: null,
  providers: [],
  loaded: false,
  settingsError: null,
  providersError: null,
  providersLoaded: false,
  savedRevision: 0,

  async loadSettings() {
    try {
      const data = await api.getSettings();
      set({ settings: data, loaded: true, settingsError: null });
    } catch (e) {
      set({ loaded: true, settingsError: errorMessage(e) });
    }
  },

  async loadProviders() {
    try {
      const { providers } = await api.getProviders();
      set({ providers: Array.isArray(providers) ? providers : [], providersError: null, providersLoaded: true });
    } catch (e) {
      set({ providers: [], providersError: errorMessage(e), providersLoaded: true });
    }
  },

  async saveSettings(next) {
    const { settings } = await api.putSettings(next);
    set((s) => ({ settings, settingsError: null, savedRevision: s.savedRevision + 1 }));
    return settings;
  },
}));
