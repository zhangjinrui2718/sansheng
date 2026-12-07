/**
 * 对话历史(领域模型重构批 4 · 2026-12-06)—— 业务经理页左栏的那份列表。
 *
 * 用户原话:「业务经理需要有对话历史」。此前左栏在这一页放的是项目列表(批 1.2 的过渡形态),
 * 对话是「一条跨项目的流」—— 那不是历史:没有列表、没有标题、开不了新对话。
 *
 * 现在左栏是**对话的列表**,主区是选中的那一条:
 *   · 栏头「+ 新对话」= 一条没挂项目的对话(发出第一句才建行);
 *   · 列表按最后一条消息的时刻分组(今天 / 7 天内 / 更早;判据在 `entities/conversations.ts`),
 *     每行:标题、相对时间、未读点、「等你 N」;归档的收进「已归档」(默认收起,可展开、可取回);
 *   · 一条消息都没有的对话不在列表里(服务端判)—— 空对话不成历史。
 *
 * ── 三条纪律 ──────────────────────────────────────────────────────
 * · **「等你 N」读项目列表已有的计数**(待答 + 待验收),按这条对话挂的项目对上 —— 同一个状态
 *   不许有两种说法;不在这里再判一遍「什么算在等你」。
 * · **读不到 ≠ 没有**:列表没回来 / 读失败,各说各的,不渲染成「还没有对话」。
 * · **它不持有「当前对话」** —— 高亮哪一行由地址决定(调用方给 `activeId`),点行只转发意图;
 *   改地址的事归 App。
 *
 * ── 2026-12-08(企业级打磨 P5):交付对话折成一组、行尾动作只在悬停时出现 ──────
 * 交付对话是平台替每份交付物开的,一个项目七份交付物就是七行 —— 对话历史被它自己的交付淹没。
 * 现在**同一个项目的交付对话(两条以上)折成一行**「交付 · 项目名 N」(判据 `railGroupsOf`):
 * 默认收起;打开的对话在里面才自动展开(手动开合过的以手动为准)。
 * 「归档 / 取回」是低频动作,此前每一行常显一枚文字按钮(看着像状态标签,又是全栏最小的点击目标)
 * ⇒ 只在悬停 / 聚焦那一行时出现(触屏没有悬停,常显)。
 *
 * ── 取数与渲染分两个组件 ─────────────────────────────────────────
 * `ConversationRail` 从两个域读事实、管三个效果(进页拉一次 / 「现在」每分钟走一格 /「该重拉了」
 * 合并成一个窗口);渲染全在 `ConversationListView`(**纯 props**)。与项目页「列表页 + 列表」
 * 同一条约定:静态渲染读不到 store 的当前值,渲染那一半要能脱离 store 摆现场
 * (回归 `tests/web/conversation-rail.test.ts`)。
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useConversationsStore } from "@/stores/conversations";
import { useProjectsStore } from "@/stores/projects";
import { RailReadState } from "@/components/shell/RailReadState";
import { Pill, RedNote } from "@/components/ui/primitives";
import {
  conversationTitleOf,
  railGroupsOf,
  relativeTimeOf,
  waitingOf,
  type RailGroup,
} from "@/entities/conversations";
import type { ConversationSummaryView, ProjectSummary } from "@shared/types/platform";

/** 历史重拉的合并窗口(毫秒)。 */
const REFRESH_COALESCE_MS = 400;

/** 相对时间每分钟走一格(「刚刚 / N 分钟前」不让它停在一小时前的那一刻)。 */
const CLOCK_TICK_MS = 60_000;

export function ConversationRail(props: {
  /** 此刻打开的那条对话(地址里的);`null` = 没打开哪一条。 */
  activeId: string | null;
  /** 「新对话」正被点着(草稿态)。 */
  draftActive: boolean;
  onPick(id: string): void;
  onNew(): void;
}) {
  const conversations = useConversationsStore((s) => s.conversations);
  const loading = useConversationsStore((s) => s.conversationsLoading);
  const loaded = useConversationsStore((s) => s.conversationsLoaded);
  const error = useConversationsStore((s) => s.conversationsError);
  const revision = useConversationsStore((s) => s.conversationsRevision);
  const loadConversations = useConversationsStore((s) => s.loadConversations);
  const archiveConversation = useConversationsStore((s) => s.archiveConversation);
  const archiveFailed = useConversationsStore((s) =>
    s.error?.code === "archive_failed" ? s.error.message : null,
  );
  const projects = useProjectsStore((s) => s.projects);
  const [now, setNow] = useState(() => Date.now());

  const lastRevisionRef = useRef(revision);

  // 进这一页拉一次(`loadConversations` 是 store 的动作,引用稳定)。
  useEffect(() => {
    void loadConversations();
  }, [loadConversations]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), CLOCK_TICK_MS);
    return () => clearInterval(t);
  }, []);

  // 「该重拉了」(别的对话里来了消息 / 收口 / 立项 / 重连)⇒ 合并成一个窗口再拉:
  // 一次排空里十几个回合接连收口,每个都拉一次就是一场请求风暴。挂载时那一次不算(上面已经拉了)。
  useEffect(() => {
    if (lastRevisionRef.current === revision) return;
    const t = setTimeout(() => {
      lastRevisionRef.current = revision;
      void loadConversations();
    }, REFRESH_COALESCE_MS);
    return () => clearTimeout(t);
  }, [revision, loadConversations]);

  return (
    <ConversationListView
      conversations={conversations}
      loading={loading}
      loaded={loaded}
      error={error}
      archiveFailed={archiveFailed}
      projects={projects}
      now={now}
      activeId={props.activeId}
      draftActive={props.draftActive}
      onPick={props.onPick}
      onNew={props.onNew}
      onArchive={(id, archived) => void archiveConversation(id, archived)}
      onRetry={() => void loadConversations()}
    />
  );
}

/** 渲染的那一半:事实全从 props 来(不碰 store),`now` 是相对时间的基准。 */
export function ConversationListView(props: {
  conversations: readonly ConversationSummaryView[];
  loading: boolean;
  /** 至少取回过一次(此前「加载中」与「还没有」分不开)。 */
  loaded: boolean;
  /** 列表读失败的原因(`null` = 没在读失败)。 */
  error: string | null;
  /** 归档 / 取回没成时 store 的那句解释(`null` = 没有)。 */
  archiveFailed: string | null;
  /** 项目列表(「等你 N」读它已有的计数;读不到 ≠ 0)。 */
  projects: readonly ProjectSummary[];
  /** 「现在」—— 外壳每分钟走一格。 */
  now: number;
  /** 此刻打开的那条对话(地址里的);`null` = 没打开哪一条。 */
  activeId: string | null;
  /** 「新对话」正被点着(草稿态)。 */
  draftActive: boolean;
  onPick(id: string): void;
  onNew(): void;
  /** `archived = true` 收进「已归档」,`false` 取回。 */
  onArchive(id: string, archived: boolean): void;
  onRetry(): void;
}) {
  const { conversations, projects, error } = props;
  const [showArchived, setShowArchived] = useState(false);
  /** 手动展开 / 收起过的那几组交付(没动过的组:打开的对话在里面才展开)。 */
  const [toggled, setToggled] = useState<Record<string, boolean>>({});

  const groups = useMemo(() => railGroupsOf(conversations, props.now), [conversations, props.now]);
  const projectNameOf = (projectId: string): string | null =>
    projects.find((p) => p.id === projectId)?.name ?? null;
  const rowOf: RowOf = (c, opts = {}) => (
    <ConversationRow
      key={c.id}
      conversation={c}
      projectNameOf={projectNameOf}
      // 「等你 N」是项目的事:折在交付组里的行不各标一遍(组头标过一次)
      waiting={opts.inCluster ? null : waitingOf(c, projects)}
      time={relativeTimeOf(c.lastMessageAt, props.now)}
      isActive={c.id === props.activeId}
      archived={opts.archived}
      inCluster={opts.inCluster}
      onSelect={() => props.onPick(c.id)}
      onArchive={() => props.onArchive(c.id, !opts.archived)}
    />
  );
  const clusterOf = (item: DeliveryClusterItem): ReactNode => (
    <DeliveryCluster
      key={item.projectId}
      item={item}
      open={toggled[item.projectId] ?? item.conversations.some((c) => c.id === props.activeId)}
      projectName={item.projectName ?? projectNameOf(item.projectId)}
      waiting={waitingOf(item.conversations[0]!, projects)}
      now={props.now}
      onToggle={() => setToggled((t) => ({ ...t, [item.projectId]: !(t[item.projectId] ?? false) }))}
      rowOf={rowOf}
    />
  );

  return (
    <aside className="sansheng-card overflow-hidden flex flex-col" style={{ minHeight: 0 }}>
      <div
        className="flex items-center justify-between px-3 py-2 flex-none"
        style={{ borderBottom: "1px solid var(--ink-3)" }}
      >
        <span style={{ fontSize: "var(--text-caption)", color: "var(--bone-dim)" }}>对话</span>
        <button
          className="sansheng-button"
          style={{
            padding: "2px 8px", fontSize: "var(--text-caption)",
            ...(props.draftActive
              ? { border: "1px solid var(--jade)", background: "var(--ink-2)", color: "var(--bone)" }
              : {}),
          }}
          onClick={props.onNew}
          title="开一条新对话 —— 说说你想做什么,三生会和你对齐,谈拢后立项"
          data-role="rail-new"
          data-active={props.draftActive ? "true" : undefined}
        >
          + 新对话
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-1.5 flex flex-col gap-1">
        {/* 读面(没查过 / 还在读 / 读失败带重试 / 真的没有)由左栏共用的那一份说;读失败时手上那一份照常显示。 */}
        <RailReadState
          what="对话列表"
          rows={conversations}
          loading={props.loading}
          asked={props.loaded || props.loading}
          error={error}
          errorRole="conversation-list-error"
          onRetry={props.onRetry}
          empty={<RailNote text="还没有对话 —— 点「+ 新对话」说说你想做什么" />}
        >
          {() => (
            <>
              {props.archiveFailed !== null && <RedNote className="ss-note">{props.archiveFailed}</RedNote>}
              {groups.map((g) =>
                g.key === "archived" ? (
                  <div key={g.key}>
                    <button
                      type="button"
                      className="ss-rail-group ss-rail-group-toggle"
                      onClick={() => setShowArchived((v) => !v)}
                      aria-expanded={showArchived}
                      data-role="rail-archived-toggle"
                    >
                      {showArchived ? "▾" : "▸"} {g.label} {g.items.length}
                    </button>
                    {/* 已归档的组不折,条目一定是一条对话 */}
                    {showArchived && (
                      <div data-rail-group={g.key}>
                        {g.items.map((item) => (item.kind === "conversation" ? rowOf(item.conversation, { archived: true }) : null))}
                      </div>
                    )}
                  </div>
                ) : (
                  <div key={g.key}>
                    <div className="ss-rail-group" data-rail-group={g.key}>
                      {g.label}
                    </div>
                    {g.items.map((item) => (item.kind === "deliveries" ? clusterOf(item) : rowOf(item.conversation)))}
                  </div>
                ),
              )}
            </>
          )}
        </RailReadState>
      </div>
    </aside>
  );
}

/** 列表里的一行怎么摆 —— 在列的 / 已归档的 / 折在交付组里的三处共用它(高亮与归档的方向只在这里判一次)。 */
type RowOf = (
  c: ConversationSummaryView,
  opts?: { readonly archived?: boolean; readonly inCluster?: boolean },
) => ReactNode;

type DeliveryClusterItem = Extract<RailGroup["items"][number], { kind: "deliveries" }>;

/**
 * 同一个项目的几条交付对话折成的一行:点主体 = 展开 / 收起。
 * 没手动开合过的组 **打开的对话在里面才展开** —— 不然点开的那一行藏在收起的组里,屏上没有高亮。
 * 「等你 N」是项目的事,整组只在组头标一次;时刻 = 组里最新那条的。
 */
function DeliveryCluster(props: {
  item: DeliveryClusterItem;
  open: boolean;
  projectName: string | null;
  /** `null` = 项目列表里还没有那个项目(读不到 ≠ 0)⇒ 不出徽标。 */
  waiting: number | null;
  now: number;
  onToggle(): void;
  rowOf: RowOf;
}) {
  const { item } = props;
  const unread = item.conversations.reduce((n, c) => n + c.unread, 0);
  return (
    <div className="ss-rail-cluster" data-role="rail-cluster" data-project-id={item.projectId} data-open={props.open ? "true" : "false"}>
      <div className="ss-rail-row">
        <button type="button" className="ss-rail-main" onClick={props.onToggle} aria-expanded={props.open}>
          <span className="ss-rail-line">
            <span className="ss-rail-title">
              <span className="ss-rail-caret" aria-hidden="true">
                ▸
              </span>
              {props.projectName !== null ? `交付 · ${props.projectName}` : "交付"}
            </span>
            <Pill tone="mute">{item.conversations.length}</Pill>
            <UnreadDot unread={unread} />
          </span>
          <span className="ss-rail-meta">
            <span>{relativeTimeOf(item.lastMessageAt, props.now)}</span>
            <WaitingPill waiting={props.waiting} />
          </span>
        </button>
      </div>
      {props.open && (
        <div className="ss-rail-children" data-role="rail-cluster-children">
          {item.conversations.map((c) => props.rowOf(c, { inCluster: true }))}
        </div>
      )}
    </div>
  );
}

/**
 * 列表里的一行:第一行标题(+ 未读点);第二行 多久以前 · 项目 / 交付;行尾「归档 / 取回」只在悬停时出现。
 * `inCluster`:缩在交付组里的那几行(组名已经说了是哪个项目,第二行只剩时间)。
 */
function ConversationRow(props: {
  conversation: ConversationSummaryView;
  projectNameOf(projectId: string): string | null;
  /** `null` = 不出徽标:项目列表里还没有那个项目(读不到 ≠ 0),或者它在交付组里(组头标过一次)。 */
  waiting: number | null;
  time: string;
  isActive: boolean;
  archived?: boolean;
  inCluster?: boolean;
  onSelect(): void;
  onArchive(): void;
}): ReactNode {
  const { conversation: c } = props;
  // 它挂在哪个项目(名字;没挂 / 读不到名字 ⇒ 什么都不说)
  const attached = noteOf(c.projectName ?? (c.projectId !== null ? props.projectNameOf(c.projectId) : null));
  // 第二行:项目对话只标「项目」(它的标题本来就是项目名,不再写一遍);
  // 没折起来的交付对话标「交付」+ 项目(它的标题是交付物,不是项目);折在交付组里的只剩时间(组名说过)。
  const kindNote =
    c.kind === "project"
      ? "项目"
      : c.kind === "delivery" && !props.inCluster
        ? `交付${attached}`
        : null;
  return (
    <div
      className="ss-rail-row"
      data-active={props.isActive ? "true" : undefined}
      data-in-cluster={props.inCluster ? "true" : undefined}
    >
      <button
        type="button"
        onClick={props.onSelect}
        className="ss-rail-main"
        title={c.preview ?? conversationTitleOf(c)}
        data-role="rail-conversation"
        data-conversation-id={c.id}
        data-kind={c.kind}
        aria-current={props.isActive ? "true" : undefined}
      >
        <span className="ss-rail-line">
          <span className="ss-rail-title">{conversationTitleOf(c)}</span>
          <UnreadDot unread={c.unread} />
        </span>
        <span className="ss-rail-meta">
          <span>{props.time}</span>
          {kindNote !== null && <span>· {kindNote}</span>}
          <WaitingPill waiting={props.waiting} />
        </span>
      </button>
      <button
        type="button"
        onClick={props.onArchive}
        className="ss-rail-action"
        title={props.archived ? "取回这条对话" : "收进「已归档」(对话只归档不删,随时能取回)"}
        data-role={props.archived ? "rail-unarchive" : "rail-archive"}
        aria-label={props.archived ? "取回这条对话" : "归档这条对话"}
      >
        {props.archived ? "取回" : "归档"}
      </button>
    </div>
  );
}

function noteOf(name: string | null): string {
  return name === null ? "" : ` · ${name}`;
}

/** 未读点:有未读才出现(数写在标签里);没有就不画,不写一个 0。 */
function UnreadDot({ unread }: { unread: number }) {
  if (unread <= 0) return null;
  return (
    <span
      aria-label={`${unread} 条未读`}
      title={`${unread} 条未读`}
      data-role="unread-dot"
      style={{ width: 7, height: 7, borderRadius: "50%", background: "var(--cyan)", flex: "none" }}
    />
  );
}

/** 「等你 N」(读项目列表已有的计数);`null` = 读不到 ⇒ 不出徽标(读不到不是一个数)。 */
function WaitingPill({ waiting }: { waiting: number | null }) {
  if ((waiting ?? 0) <= 0) return null;
  return <Pill tone="amber" title="有问题待你回答,或有交付物待你验收">等你 {waiting}</Pill>;
}

/** 真的没有(查过了、是空的)才用虚线框;还在读 / 读不到由底座说。 */
function RailNote({ text }: { text: string }) {
  return (
    <div className="ss-empty" data-role="conversation-list-note">
      {text}
    </div>
  );
}
