/**
 * Sansheng · 应用外壳与路由(V2)
 *
 * ── V2 改了什么 ────────────────────────────────────────────────
 * 布局换成 AppShell(app/AppShell.tsx):frame + 左栏(恒在、可折叠)+ 圆角页卡。
 * 左栏 = 导航(app/Sidebar.tsx)+ 按页面而定的那份列表。
 *
 * ── 2026-12-05(领域模型重构批 1)────────────────────────────────
 * 导航收成 3 项:**业务经理 / 项目 / 记忆**。项目是**列表 → 点开看详情**
 * (`features/projects/`):工作项 / 工件 / 交付物 / 成员 / 记录是详情里的分段,
 * 不再各占一个一级路由(旧地址在 `app/router.ts` 里重定向)。
 *
 * ── 2026-12-06(领域模型重构批 4):对话也从地址来 ──────────────────
 * 业务经理页 = **对话历史 + 单条对话**(`#/chat?conversation=<id | new>`)。界面里**没有
 * 「当前项目」**:`app/deepLink.ts` 那套项目坐标(`useProjectCoordinate`)随「一条跨项目的流」
 * 一起退场。store 从一个 2000 行的 `stores/chat.ts` 拆成三域(连接 / 项目 / 对话),
 * 跨域的事件分派在 `stores/events.ts`。
 *
 * ── 保留的纪律 ────────────────────────────────────────────────
 * 1. 路由表在 `app/router.ts`(**地址是唯一真相**);此处 re-export 一次,
 *    新增路由只改那个文件。
 * 2. App 级 socket 单例 mount 即连;项目列表 App 唯一负责(所有路由都挂着),
 *    按 `projectsRevision` 重拉,各页面只读 store。
 * 3. **地址与对话 store 怎么对齐,全应用只挂一处**(`useConversationAddress`)——
 *    挂多处就会有多份「谁先改的」,地址与 store 来回抢(项目坐标那套当年就是这么坏过的)。
 * 4. 所有请求经 `lib/api.ts`。
 */
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import type { AppConfigResponse, HealthResponse } from "@shared/types/platform";
import { AppShell } from "./app/AppShell";
import { Sidebar } from "./app/Sidebar";
import { TopBar } from "./components/shell/TopBar";
import { ChatSurface } from "./features/chat/ChatSurface";
import { ProjectsPage } from "./features/projects/ProjectsPage";
import { SettingsPanel } from "./components/settings/SettingsPanel";
import { MemoryPage } from "./features/memory/MemoryPage";
import { AboutPage } from "./features/about/AboutPage";
import { HarnessManagePage } from "./features/harness/HarnessManagePage";
import { useSettingsStore, activeProviderOf } from "./stores/settings";
import { useConnectionStore } from "./stores/connection";
import { useConversationsStore } from "./stores/conversations";
import { useProjectsStore } from "./stores/projects";
import { initAppSocket } from "./lib/appSocket";
import { getConfig, getHealth } from "./lib/api";
import {
  conversationInAddress,
  paramOf,
  switchProjectIn,
  toConversation,
  toRoute,
  useAppLocation,
} from "./app/router";
import { useConversationAddress } from "./app/conversationAddress";
import type { Route } from "./app/router";

/**
 * 路由态在 `app/router.ts`(**地址是唯一真相**,不是组件 state)。
 * 这里 re-export 一次,好让 `TopBar`/`Sidebar` 继续 `import type { Route}`;
 * 新增路由只改那个文件,不会出现「两处各写一份字面量然后悄悄漂移」。
 */
export type { Route } from "./app/router";

export function App() {
  const { loc, navigate } = useAppLocation();
  /** 当前页面 —— 读的是 `location.hash`,所以 F5 / 分享链接落回同一页。 */
  const route = loc.route;
  const go = (r: Route) => navigate(toRoute(r));
  const [cfg, setCfg] = useState<AppConfigResponse | null>(null);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const loadSettings = useSettingsStore((s) => s.loadSettings);
  const settings = useSettingsStore((s) => s.settings);
  const provider = useConnectionStore((s) => s.provider);
  const modelId = useConnectionStore((s) => s.modelId);
  const totalUsage = useConnectionStore((s) => s.totalUsage);
  const currentUsage = useConnectionStore((s) => s.currentUsage);
  const status = useConversationsStore((s) => s.status);
  const projectsRevision = useProjectsStore((s) => s.projectsRevision);
  const loadProjects = useProjectsStore((s) => s.loadProjects);

  // App 级 socket 单例 —— mount 即连接,生命周期与 App 相同,路由切换不断流。
  // initAppSocket 幂等(StrictMode 双 effect 安全);无 cleanup —— 单例常驻。
  useEffect(() => {
    initAppSocket();
  }, []);

  // 项目列表:App 唯一负责(所有路由都挂着),WS 事件经 projectsRevision 触发重拉。
  useEffect(() => {
    void loadProjects();
  }, [loadProjects, projectsRevision]);

  /**
   * 地址 ↔ 对话 store 的同步(地址点名了一条就打开它;草稿落成、裸地址落定则改地址)。
   * ⚠️ **整个应用只挂这一处** —— 挂多处就会有多份「谁先改的」记据,它们互相看不见,
   * 于是地址与 store 来回抢(项目坐标那套当年的「点左栏没反应」就是这么来的)。
   */
  useConversationAddress(loc, navigate);

  useEffect(() => {
    getConfig()
      .then(setCfg)
      .catch(() => setCfg(null));

    const tick = () => {
      getHealth()
        .then(setHealth)
        .catch(() => setHealth(null));
    };
    tick();
    const id = setInterval(tick, 5000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const active = activeProviderOf(settings);
  const needsSetup = !settings || settings.providers.length === 0 || !active?.hasApiKey;

  /**
   * 去某一条对话(`null` = 新对话)。地址归这里改 —— 左栏 / 对话面板 / 项目页的「新项目」
   * 都只转发意图。裸 `#/chat`(导航项)不从这里出:它表示「落到最近的一条」。
   */
  const openConversation = (conversationId: string | null) => navigate(toConversation(conversationId));
  /** 对话页地址点名的那一条(`new` = 新对话草稿;`null` = 还没定)。 */
  const conversation = conversationInAddress(loc);

  /** 页卡内的滚动容器 —— 滚动只在这里出现一次,各路由渲染自己的内容块。 */
  const page = (node: ReactNode) => (
    <div className="overflow-y-auto" style={{ minHeight: 0, height: "100%" }}>
      {node}
    </div>
  );

  return (
    <AppShell
      topbar={
        <TopBar
          config={cfg}
          health={health}
          route={route}
          onRoute={go}
          currentUsage={currentUsage}
          totalUsage={totalUsage}
          status={status}
        />
      }
      sidebar={
        <Sidebar
          route={route}
          onRoute={go}
          projectInAddress={paramOf(loc, "project")}
          conversationInAddress={conversation}
          onOpenConversation={openConversation}
          // 项目页左栏点项目 = 右侧换成它的详情(留住分段,选中态不带 —— 判据在 router)。
          onPickProject={(id) => navigate(switchProjectIn(loc, id))}
        />
      }
    >
      {needsSetup && route !== "settings" ? (
        <SetupHint onGo={() => go("settings")} />
      ) : route === "chat" ? (
        page(<ChatSurface onOpenConversation={openConversation} />)
      ) : route === "projects" ? (
        page(<ProjectsPage loc={loc} navigate={navigate} onNewProject={() => openConversation(null)} />)
      ) : route === "about" ? (
        page(<AboutPage />)
      ) : route === "harness" ? (
        page(<HarnessManagePage />)
      ) : route === "memory" ? (
        page(<MemoryPage />)
      ) : (
        page(
          <div className="ss-page" style={{ maxWidth: 720 }}>
            <SettingsPanel />
          </div>,
        )
      )}
    </AppShell>
  );
}

function SetupHint({ onGo }: { onGo: () => void }) {
  return (
    <div className="h-full flex items-center justify-center p-6">
      <section
        className="rounded-lg overflow-hidden flex flex-col items-center justify-center"
        style={{
          minHeight: 0,
          background: "var(--surface)",
          border: "1px solid var(--surface-border)",
          maxWidth: 420,
          padding: 32,
        }}
      >
        <div className="flex flex-col items-center gap-3 max-w-md text-center px-6">
          <svg width="40" height="40" viewBox="0 0 64 64">
            <g stroke="var(--brand)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" fill="none">
              <path d="M16 22 L32 14 L48 22 L48 42 L32 50 L16 42 Z" />
              <path d="M32 14 L32 50" />
            </g>
            <circle cx="32" cy="32" r="3.5" fill="var(--brand)" />
          </svg>
          <div style={{ color: "var(--text-1)", letterSpacing: ".04em", fontSize: "var(--text-body-lg)" }}>
            未配置 API Key
          </div>
          <p style={{ color: "var(--text-2)", fontSize: "var(--text-caption)", lineHeight: 1.7 }}>
            至少配一个 LLM Provider 的 API Key 才能开始工作。
          </p>
          <button className="ss-button-primary" onClick={onGo} style={{ padding: "8px 16px" }}>
            去设置
          </button>
        </div>
      </section>
    </div>
  );
}
