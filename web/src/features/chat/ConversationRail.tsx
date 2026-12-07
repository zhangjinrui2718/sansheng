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
 * ── 取数与渲染分两个组件 ─────────────────────────────────────────
 * `ConversationRail` 从两个域读事实、管三个效果(进页拉一次 / 「现在」每分钟走一格 /「该重拉了」
 * 合并成一个窗口);渲染全在 `ConversationListView`(**纯 props**)。与项目页「列表页 + 列表」
 * 同一条约定:静态渲染读不到 store 的当前值,渲染那一半要能脱离 store 摆现场
 * (回归 `tests/web/conversation-rail.test.ts`)。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useConversationsStore } from "@/stores/conversations";
import { useProjectsStore } from "@/stores/projects";
import { Pill } from "@/components/ui/primitives";
import {
  conversationTitleOf,
  groupConversations,
  relativeTimeOf,
  waitingOf,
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

  const groups = useMemo(() => groupConversations(conversations, props.now), [conversations, props.now]);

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
        {/* ⚠️ 「读不到」只对真的是取数失败说;手上那一份(上一次取回的)照常显示在下面。 */}
        {error !== null && (
          <div
            className="rounded-md px-3 py-2"
            style={{ background: "var(--ink-2)", border: "1px solid var(--cinnabar)", color: "var(--cinnabar)", fontSize: "var(--text-caption)" }}
            data-role="conversation-list-error"
          >
            对话列表读不到:{error}
            <button
              type="button"
              className="sansheng-button"
              style={{ padding: "0 6px", fontSize: "var(--text-caption)", marginLeft: 6 }}
              onClick={props.onRetry}
            >
              重试
            </button>
          </div>
        )}
        {props.loading && !props.loaded && <RailNote text="加载中…" />}
        {props.loaded && !props.loading && conversations.length === 0 && error === null && (
          <RailNote text="还没有对话 —— 点「+ 新对话」说说你想做什么" />
        )}
        {props.archiveFailed !== null && <RailNote text={props.archiveFailed} />}
        {groups.map((g) =>
          g.key === "archived" ? (
            <div key={g.key}>
              <button
                type="button"
                className="w-full text-left px-2 pt-2 pb-0.5"
                style={{ background: "none", border: "none", cursor: "pointer", fontSize: "var(--text-caption)", color: "var(--bone-mute)" }}
                onClick={() => setShowArchived((v) => !v)}
                aria-expanded={showArchived}
                data-role="rail-archived-toggle"
              >
                {showArchived ? "▾" : "▸"} {g.label} {g.items.length}
              </button>
              {showArchived && (
                <div data-rail-group={g.key}>
                  {g.items.map((c) => (
                    <ConversationNode
                      key={c.id}
                      conversation={c}
                      projectNameOf={(pid) => projects.find((p) => p.id === pid)?.name ?? null}
                      waiting={waitingOf(c, projects)}
                      time={relativeTimeOf(c.lastMessageAt, props.now)}
                      isActive={c.id === props.activeId}
                      archived
                      onSelect={() => props.onPick(c.id)}
                      onArchive={() => props.onArchive(c.id, false)}
                    />
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div key={g.key}>
              <div
                className="px-2 pt-2 pb-0.5"
                style={{ fontSize: "var(--text-caption)", color: "var(--bone-mute)" }}
                data-rail-group={g.key}
              >
                {g.label}
              </div>
              {g.items.map((c) => (
                <ConversationNode
                  key={c.id}
                  conversation={c}
                  projectNameOf={(pid) => projects.find((p) => p.id === pid)?.name ?? null}
                  waiting={waitingOf(c, projects)}
                  time={relativeTimeOf(c.lastMessageAt, props.now)}
                  isActive={c.id === props.activeId}
                  onSelect={() => props.onPick(c.id)}
                  onArchive={() => props.onArchive(c.id, true)}
                />
              ))}
            </div>
          ),
        )}
      </div>
    </aside>
  );
}

/** 列表里的一行:标题 + 未读点;第二行:多久以前 · 属于哪个项目 · 等你 N。 */
function ConversationNode(props: {
  conversation: ConversationSummaryView;
  projectNameOf(projectId: string): string | null;
  /** `null` = 项目列表里还没有那个项目(读不到 ≠ 0)⇒ 不出徽标。 */
  waiting: number | null;
  time: string;
  isActive: boolean;
  archived?: boolean;
  onSelect(): void;
  onArchive(): void;
}) {
  const { conversation: c } = props;
  // 交付对话的标题是交付物;它挂在哪个项目另说一句(项目对话的标题本来就是项目名)
  const project = c.kind === "delivery" && c.projectId !== null ? props.projectNameOf(c.projectId) : null;
  return (
    <div
      className="rounded-md flex items-start"
      style={{
        background: props.isActive ? "var(--ink-2)" : "transparent",
        border: `1px solid ${props.isActive ? "var(--jade)" : "transparent"}`,
        borderLeft: props.isActive ? undefined : "1px solid var(--ink-3)",
      }}
    >
      <button
        type="button"
        onClick={props.onSelect}
        className="text-left flex-1 min-w-0 px-2 py-1.5"
        style={{ background: "none", border: "none", cursor: "pointer" }}
        title={c.preview ?? conversationTitleOf(c)}
        data-role="rail-conversation"
        data-conversation-id={c.id}
        data-kind={c.kind}
        aria-current={props.isActive ? "true" : undefined}
      >
        <div className="flex items-center justify-between gap-2">
          <span
            className="font-serif truncate"
            style={{ fontSize: "var(--text-label)", color: "var(--bone)", letterSpacing: ".04em" }}
          >
            {conversationTitleOf(c)}
          </span>
          {c.unread > 0 && (
            <span
              aria-label={`${c.unread} 条未读`}
              title={`${c.unread} 条未读`}
              data-role="unread-dot"
              style={{ width: 7, height: 7, borderRadius: "50%", background: "var(--cyan)", flex: "none" }}
            />
          )}
        </div>
        <div className="flex items-center gap-1.5 ss-meta" style={{ fontSize: "var(--text-caption)" }}>
          <span style={{ color: "var(--bone-mute)" }}>{props.time}</span>
          {project !== null && (
            <span className="truncate" style={{ color: "var(--bone-dim)", maxWidth: 120 }} title={project}>
              · {project}
            </span>
          )}
          {(props.waiting ?? 0) > 0 && (
            <Pill tone="amber" title="有问题待你回答,或有交付物待你验收">等你 {props.waiting}</Pill>
          )}
        </div>
      </button>
      <button
        type="button"
        onClick={props.onArchive}
        className="flex-none ss-meta"
        style={{
          background: "none", border: "none", cursor: "pointer", padding: "2px 6px",
          color: "var(--bone-mute)", fontSize: "var(--text-caption)",
        }}
        title={props.archived ? "取回这条对话" : "收进「已归档」(对话只归档不删,随时能取回)"}
        data-role={props.archived ? "rail-unarchive" : "rail-archive"}
        aria-label={props.archived ? "取回这条对话" : "归档这条对话"}
      >
        {props.archived ? "取回" : "归档"}
      </button>
    </div>
  );
}

function RailNote({ text }: { text: string }) {
  return (
    <div
      className="rounded-md text-center px-3 py-4"
      style={{ background: "var(--ink-2)", border: "1px dashed var(--ink-3)", color: "var(--bone-mute)", fontSize: "var(--text-caption)" }}
      data-role="conversation-list-note"
    >
      {text}
    </div>
  );
}
