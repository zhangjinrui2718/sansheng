/**
 * Sidebar —— V2 左栏:导航块 + 项目列表,全路由恒在(设计书 §3.1)
 *
 * · 导航 5 项:业务经理 / 项目 / 交付物 / 工件 / 记忆。
 *   - **「对话」改名「业务经理」并带徽标**(2026-12-05 · 批 1.2):业务经理独立于项目,
 *     与他的对话是一条跨项目的流 —— 导航上那个入口就是他。徽标 = 所有项目里
 *     「等你」的总数(待答 + 待验收;读服务端算好的计数,前端只做加法,与「交付物」
 *     徽标同一条纪律)。
 *   - **工件是一等公民**(2026-11-21 用户裁决:所有交互和展示围绕工件展开,角色与
 *     工作项退到「以工件为交付序列的内部」—— 它们的路由保留作深链过程视图,
 *     但不再占一级导航);设置退为顶栏图标;关于保持顶栏 `?`。
 *   - **交付物**(2026-11-29,041):用户原话「让我验收的东西,我都找不到在哪里」——
 *     验收散在一条条对话线里,左栏没有入口。它带一个非零徽标 = 所有项目里
 *     「待你验收」的总数(与服务端 `counts.pendingAcceptance` 同一个数,不在前端数)。
 *     原裁决「导航恒 4 项」按这一次的「专门的页面」改为 5 项。
 * · 项目列表 = HistoryRail 嵌入:**只有一级**(状态分组判据不动);会话线二级与
 *   接待入口 2026-12-05 退场 —— 项目是一份列表,不再挂在对话下面。
 * · 折叠态由 AppShell 管(整栏 48px 只留导航图标;项目列表只在展开态可见)。
 * · 导航按钮是**真 button 且走 onRoute**(地址可分享;不用 pushState 手写)。
 */
import type { Route } from "@/app/router";
import { HistoryRail } from "@/components/shell/HistoryRail";
import { useChatStore } from "@/stores/chat";

/** 导航项:声明式单一来源,顺序即视觉顺序。「项目」恢复一级(V2)。 */
const TABS: ReadonlyArray<{ route: Route; label: string; icon: React.ReactNode }> = [
  { route: "chat", label: "业务经理", icon: <IconChat /> },
  { route: "project", label: "项目", icon: <IconDashboard /> },
  { route: "deliverables", label: "交付物", icon: <IconDeliverable /> },
  { route: "artifacts", label: "工件", icon: <IconLayers /> },
  { route: "memory", label: "记忆", icon: <IconArchive /> },
];

export function Sidebar(props: {
  route: Route;
  onRoute: (r: Route) => void;
  /**
   * 去业务经理的对话:`null` = 不指定项目(谈新项目),给了项目 = 只看那个项目的对话。
   * 改地址的事归 App(地址是唯一真相),这里只转发。
   */
  onOpenChat: (projectId: string | null) => void;
}) {
  /** 所有项目里「待你验收」的总数。读的是服务端算好的计数,前端只做加法。 */
  const awaiting = useChatStore((s) =>
    s.projects.reduce((n, p) => n + (p.counts.pendingAcceptance ?? 0), 0),
  );
  /** 所有项目里「等你」的总数(待答 + 待验收)—— 业务经理那一项的徽标,同上。 */
  const waiting = useChatStore((s) =>
    s.projects.reduce(
      (n, p) => n + (p.counts.pendingQuestions ?? 0) + (p.counts.pendingAcceptance ?? 0),
      0,
    ),
  );
  return (
    <div className="ss-sidebar-inner">
      <nav className="ss-nav" aria-label="主导航">
        {TABS.map((t) => (
          <button
            key={t.route}
            type="button"
            className="ss-nav-item"
            data-active={props.route === t.route ? "true" : undefined}
            onClick={() => props.onRoute(t.route)}
            title={t.label}
          >
            <span className="ss-nav-icon" aria-hidden>
              {t.icon}
            </span>
            <span className="ss-nav-label">{t.label}</span>
            {t.route === "chat" && waiting > 0 && (
              <span className="ss-nav-badge" data-role="nav-bm-badge">
                {waiting}
              </span>
            )}
            {t.route === "deliverables" && awaiting > 0 && (
              <span className="ss-nav-badge" data-role="nav-acceptance-badge">
                {awaiting}
              </span>
            )}
          </button>
        ))}
      </nav>
      <div className="ss-sidebar-divider" />
      <div className="ss-sidebar-rail">
        <HistoryRail
          // 只有在对话页,点项目才是「只看这个项目的对话」;别的页点项目只换当前项目。
          onOpenChat={props.route === "chat" ? (id) => props.onOpenChat(id) : undefined}
          onNew={() => props.onOpenChat(null)}
        />
      </div>
    </div>
  );
}

/* —— 线性图标(stroke 2 / 16px,颜色随 currentColor)——
   不引图标库:每个导航位一枚内联 SVG,零依赖。 */
function Svg({ children }: { children: React.ReactNode }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      {children}
    </svg>
  );
}
function IconChat() {
  return (
    <Svg>
      <path d="M2.5 4.5A2 2 0 0 1 4.5 2.5h7a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H8l-3 2.5V11.5h-.5a2 2 0 0 1-2-2Z" />
    </Svg>
  );
}
function IconDashboard() {
  return (
    <Svg>
      <rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1" />
      <rect x="9" y="2.5" width="4.5" height="4.5" rx="1" />
      <rect x="2.5" y="9" width="4.5" height="4.5" rx="1" />
      <rect x="9" y="9" width="4.5" height="4.5" rx="1" />
    </Svg>
  );
}
function IconArchive() {
  return (
    <Svg>
      <rect x="2.5" y="3" width="11" height="3.5" rx="1" />
      <path d="M3.5 6.5V13a1 1 0 0 0 1 1h7a1 1 0 0 0 1-1V6.5" />
      <path d="M6.5 9.5h3" />
    </Svg>
  );
}
function IconLayers() {
  return (
    <Svg>
      <path d="M8 2.5 14 6 8 9.5 2 6Z" />
      <path d="m2 9 6 3.5L14 9" />
    </Svg>
  );
}
/** 一份文档 + 一个对勾:交付物 = 交到手上的那一份。 */
function IconDeliverable() {
  return (
    <Svg>
      <path d="M4 2.5h5.5L12.5 5.5V13.5H3.5V2.5Z" />
      <path d="M9.5 2.5v3h3" />
      <path d="m5.5 9.5 1.5 1.5 3-3" />
    </Svg>
  );
}
