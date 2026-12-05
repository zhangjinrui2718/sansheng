/**
 * Sidebar —— V2 左栏:导航块 + 按页面而定的那一份列表,全路由恒在(设计书 §3.1)
 *
 * · **导航 3 项:业务经理 / 项目 / 记忆**(2026-12-05,领域模型重构批 1)。
 *   用户原话「项目是有列表的,项目详情展开才会看到各个工件 交付物啥的」——
 *   此前的「交付物」「工件」两项(以及只留深链的工作项 / 成员)都是**某一个项目里面的事**,
 *   现在住进项目详情的分段里,不再占一级导航。
 *   - **业务经理带徽标** = 所有项目里「等你」的总数(待答 + 待验收;读服务端算好的计数,
 *     前端只做加法)。它是跨项目的那一页 —— 四类表态都在那一页的行动区里。
 *   - 设置退为顶栏图标;关于保持顶栏 `?`。
 * · **导航以下是哪份列表,看当前页面**:
 *   - 业务经理页:项目列表(紧凑)—— 点项目 = 只看这个项目的对话;「+ 谈新项目」在栏头;
 *   - 项目页:**同一份列表**就是「列表 + 详情」里的那一半 —— 点项目 = 右侧换成它的详情;
 *   - 记忆页:只有导航(项目列表与那一页无关)。
 * · 折叠态由 AppShell 管(整栏 48px 只留导航图标;列表只在展开态可见)。
 * · 导航按钮是**真 button 且走 onRoute**(地址可分享;不用 pushState 手写)。
 */
import type { Route } from "@/app/router";
import { HistoryRail } from "@/components/shell/HistoryRail";
import { useChatStore } from "@/stores/chat";

/** 导航项:声明式单一来源,顺序即视觉顺序。 */
const TABS: ReadonlyArray<{ route: Route; label: string; icon: React.ReactNode }> = [
  { route: "chat", label: "业务经理", icon: <IconChat /> },
  { route: "projects", label: "项目", icon: <IconDashboard /> },
  { route: "memory", label: "记忆", icon: <IconArchive /> },
];

export function Sidebar(props: {
  route: Route;
  onRoute: (r: Route) => void;
  /** 地址点名的项目(只在项目页有意义;那一页的项目从地址来,不读 store)。 */
  projectInAddress: string | null;
  /**
   * 去业务经理的对话:`null` = 不指定项目(谈新项目),给了项目 = 只看那个项目的对话。
   * 改地址的事归 App(地址是唯一真相),这里只转发。
   */
  onOpenChat: (projectId: string | null) => void;
  /** 在项目页的左栏点一个项目 = 右侧换成它的详情(改地址同样归 App)。 */
  onPickProject: (projectId: string) => void;
}) {
  /** 所有项目里「等你」的总数(待答 + 待验收)—— 业务经理那一项的徽标。 */
  const waiting = useChatStore((s) =>
    s.projects.reduce(
      (n, p) => n + (p.counts.pendingQuestions ?? 0) + (p.counts.pendingAcceptance ?? 0),
      0,
    ),
  );
  /**
   * 对话页高亮的是**说话的对象那个项目**(与输入区「发给谁」是同一件事的两处读面)。
   * ⚠️ 对话页的范围此刻还住在 store 里(它改到地址上来是后面几批的事);项目页不读它。
   */
  const chatProjectId = useChatStore((s) => s.projectId);
  const intakeActive = useChatStore((s) => s.intakeActive);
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
          </button>
        ))}
      </nav>
      {props.route === "chat" || props.route === "projects" ? (
        <>
          <div className="ss-sidebar-divider" />
          <div className="ss-sidebar-rail">
            {props.route === "chat" ? (
              <HistoryRail
                activeProjectId={intakeActive ? null : chatProjectId}
                onPick={props.onOpenChat}
                onNew={() => props.onOpenChat(null)}
              />
            ) : (
              <HistoryRail activeProjectId={props.projectInAddress} onPick={props.onPickProject} />
            )}
          </div>
        </>
      ) : null}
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
