/**
 * Sidebar —— V2 左栏:导航块 + 按页面而定的那一份列表,全路由恒在(设计书 §3.1)
 *
 * · **导航 3 项:业务经理 / 项目 / 记忆**(2026-12-05,领域模型重构批 1)。
 *   用户原话「项目是有列表的,项目详情展开才会看到各个工件 交付物啥的」——
 *   此前的「交付物」「工件」两项(以及只留深链的工作项 / 成员)都是**某一个项目里面的事**,
 *   现在住进项目详情的分段里,不再占一级导航。
 *   - **业务经理带徽标** = 所有项目里「等你」的总数(待答 + 待验收;读服务端算好的计数,
 *     前端只做加法)。四类表态是项目的事实,都在那一页的行动区里(全局)。
 *   - 设置退为顶栏图标;关于保持顶栏 `?`。
 * · **导航以下是哪份列表,看当前页面**:
 *   - 业务经理页:**对话历史**(`features/chat/ConversationRail`,2026-12-06 领域模型重构批 4)——
 *     「+ 新对话」在栏头,下面按最后一条消息的时刻分组;点一行 = 打开那条对话。
 *     (2026-12-05 到 12-06 之间这里是项目列表的紧凑形态,随「一条跨项目的流」一起退场。)
 *   - 项目页:**点开了某个项目之后**才是项目列表 —— 「列表 + 详情」里的那一半,点项目 = 右侧换成它的详情;
 *     列表屏(`#/projects`,没点名项目)只留导航 —— 主区就是那份列表(带目标摘要与计数),
 *     左栏再放一份紧凑的是同一个东西画两遍(2026-12-08,企业级打磨 P6;此前两处各一份);
 *   - 记忆页:只有导航(项目列表与那一页无关)。
 * · 折叠态由 AppShell 管(整栏 48px 只留导航图标;列表只在展开态可见)。
 * · 导航按钮是**真 button 且走 onRoute**(地址可分享;不用 pushState 手写)。
 */
import type { Route } from "@/app/router";
import { HistoryRail } from "@/components/shell/HistoryRail";
import { ConversationRail } from "@/features/chat/ConversationRail";
import { useProjectsStore } from "@/stores/projects";
import { NEW_CONVERSATION_PARAM } from "@/entities/conversations";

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
   * 对话页的地址点名的那一条对话(`NEW_CONVERSATION_PARAM` = 新对话草稿;`null` = 还没定)。
   * 高亮哪一行由它决定 —— 地址是唯一真相。
   */
  conversationInAddress: string | null;
  /** 打开一条对话(`null` = 新对话)。改地址的事归 App(地址是唯一真相),这里只转发。 */
  onOpenConversation: (conversationId: string | null) => void;
  /** 在项目页的左栏点一个项目 = 右侧换成它的详情(改地址同样归 App)。 */
  onPickProject: (projectId: string) => void;
}) {
  /** 所有项目里「等你」的总数(待答 + 待验收)—— 业务经理那一项的徽标。 */
  const waiting = useProjectsStore((s) =>
    s.projects.reduce(
      (n, p) => n + (p.counts.pendingQuestions ?? 0) + (p.counts.pendingAcceptance ?? 0),
      0,
    ),
  );
  const conversation = props.conversationInAddress;
  /**
   * 导航以下挂不挂列表:业务经理页恒挂对话历史;项目页**点开了某个项目**才挂项目列表
   * (「点了哪个项目」只认地址 —— 空串与没写同义,与 `ProjectsPage` 的列表屏同一条判据)。
   */
  const projectOpen = props.projectInAddress !== null && props.projectInAddress !== "";
  const withRail = props.route === "chat" || (props.route === "projects" && projectOpen);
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
      {withRail ? (
        <>
          <div className="ss-sidebar-divider" />
          <div className="ss-sidebar-rail">
            {props.route === "chat" ? (
              <ConversationRail
                activeId={
                  conversation === null || conversation === NEW_CONVERSATION_PARAM ? null : conversation
                }
                draftActive={conversation === NEW_CONVERSATION_PARAM}
                onPick={props.onOpenConversation}
                onNew={() => props.onOpenConversation(null)}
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
