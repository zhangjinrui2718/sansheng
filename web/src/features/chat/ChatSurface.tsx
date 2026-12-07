/**
 * 对话面板 —— **一条对话**(领域模型重构批 4 · 2026-12-06)
 *
 * 业务经理页 = **对话历史(左栏)+ 单条对话(这里)**。对话归甲方与业务经理,挂在哪个项目
 * 可空;打开哪一条由地址决定(`#/chat?conversation=<id | new>`,store 是它的镜像)。
 * 这一页从上到下:页头(标题 + 项目详情链接)→「项目此刻」→ 消息 → 行动区 → 输入区。
 *
 * ── 相对 2026-12-05 那一版(一条跨项目的流)换了什么 ────────────────
 *  1. **没有「范围」与「发给谁」**:流就是当前这条对话;发给谁由打开的是哪条对话决定。
 *     `filter` / `onScope` 两个 prop、「看全部」、「发给」下拉全部退场。
 *  2. **行动区仍是全局的**(`ActionRail`):四类表态是项目的事实;当前这条对话所属项目的
 *     那几行排在最前、不标项目名,其余带项目名、点过去是那个项目的对话。
 *  3. **塌缩事实只取这条对话挂的那个项目的**(项目对话才有;判据仍在 `entities/streamCards.ts`,
 *     接线在 `entities/bmStream.ts`)。
 *  4. **有未读就标已读**:正开着这条对话时来了新消息,不等下一次列表刷新才清掉那个点。
 *
 * ── 一条没变的纪律:状态灯 / 停止 / 补话只认「这条对话」────────────────
 * 在飞的轮表记着**所有**对话的轮;这三样只按当前这条对话(它的 `sessionId`)算 ——
 * 别的对话里正在说的话不许让这一屏亮「推演中」,也不许给一个停不掉的停止按钮
 * (判据 `channelActivityOf`,与服务端「忙」的键同源:对话挂的项目,没挂项目就是它自己)。
 *
 * ── 更早的纪律(一个字没动)────────────────────────────────────────
 *  · **「推演中」不等于「输入框禁用」**(bug A):只有**甲方通道**在这条对话里有在飞的轮才算;
 *    内部在跑只显示「内部推进中」。2026-11-25 起甲方在业务经理回答期间也可以继续发
 *    (补进当前这一轮;补不了排队)。
 *  · **判据的成分跟着 `channelOf` 走**(W2-④):输入框与屏幕上显示的东西是同一个判据。
 *  · **中断入口的可见性 = 此刻能不能停**(`interruptAvailableOf`),不跟输入框的可用性走。
 *  · socket 由 App 级单例持有(`lib/appSocket.ts`),本组件只经 store 发命令;所有请求经 `lib/api.ts`。
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { inFlightTurns, useConversationsStore } from "@/stores/conversations";
import { useConnectionStore } from "@/stores/connection";
import { useProjectsStore } from "@/stores/projects";
import { useSettingsStore, activeProviderOf } from "@/stores/settings";
import { MessageList } from "./MessageList";
import { ChatComposer } from "./ChatComposer";
import { RedNote } from "@/components/ui/primitives";
import { projectLocation } from "@/lib/entityMeta";
import { toConversation, toHash } from "@/app/router";
import { cardsUnavailableOf } from "@/entities/streamCards";
import { bmActionRowsOf, bmStreamFactsOf, factsInWindow } from "@/entities/bmStream";
import { conversationHeadingOf, projectConversationIdOf } from "@/entities/conversations";
import { ActionRail } from "./ActionRail";
import type { PlanCardContext } from "./StreamFacts";
import {
  channelActivityOf,
  channelContextOf,
  interruptAvailableOf,
  projectNowOf,
  remoteClaimsRunning,
  REMOTE_WATCH_INTERVAL_MS,
  surfaceStatusOf,
  useAgentsDirectory,
  useBmActions,
  useHarnessRoles,
  useProjectLive,
  type SurfaceStatus,
} from "@/lib/data";

export function ChatSurface(props: {
  /** 去另一条对话(立项之后那句解释里的「去它的对话」)。改地址归 App —— 这里只转发。 */
  onOpenConversation: (conversationId: string) => void;
}) {
  const [input, setInput] = useState("");
  const conversationId = useConversationsStore((s) => s.conversationId);
  const draft = useConversationsStore((s) => s.draft);
  const awaitingId = useConversationsStore((s) => s.awaitingId);
  const contextDecided = useConversationsStore((s) => s.contextDecided);
  const meta = useConversationsStore((s) => s.meta);
  /** 当前这条对话在历史里的那一行(未读数从它来);新对话草稿 / 列表还没回来 ⇒ `null`。 */
  const row = useConversationsStore((s) =>
    s.conversationId === null ? null : (s.conversations.find((c) => c.id === s.conversationId) ?? null),
  );
  const unread = useConversationsStore((s) =>
    s.conversationId === null ? 0 : (s.conversations.find((c) => c.id === s.conversationId)?.unread ?? 0),
  );
  const conversations = useConversationsStore((s) => s.conversations);
  // ⚠️ 选择器只取**引用稳定**的字段(与 MessageList 同一条):`inFlightTurns(s)`
  // 每次调用都返回新数组,直接当 selector 会让 useSyncExternalStore 每次渲染都
  // 读到「新快照」。
  const status = useConversationsStore((s) => s.status);
  const inFlight = useConversationsStore((s) => s.inFlight);
  const inFlightOrder = useConversationsStore((s) => s.inFlightOrder);
  const stream = useConversationsStore((s) => s.stream);
  const error = useConversationsStore((s) => s.error);
  const remoteRunning = useConversationsStore((s) => s.remoteRunning);
  const contextNotice = useConversationsStore((s) => s.contextNotice);
  const queuedNote = useConversationsStore((s) => s.queuedNote);
  const steeredNote = useConversationsStore((s) => s.steeredNote);
  const sendMessage = useConversationsStore((s) => s.sendMessage);
  const sendInterrupt = useConversationsStore((s) => s.sendInterrupt);
  const refreshRunning = useConversationsStore((s) => s.refreshRunning);
  const markActiveRead = useConversationsStore((s) => s.markActiveRead);
  const projects = useProjectsStore((s) => s.projects);
  const socketStatus = useConnectionStore((s) => s.socketStatus);
  const settings = useSettingsStore((s) => s.settings);
  const hasKey = !!activeProviderOf(settings)?.hasApiKey;

  /** 这条对话挂的项目;`null` = 没挂项目(或新对话草稿)。 */
  const projectId = meta?.projectId ?? null;
  const project = projectId === null ? null : (projects.find((p) => p.id === projectId) ?? null);
  const projectNameOf = useCallback(
    (id: string) => projects.find((p) => p.id === id)?.name ?? null,
    [projects],
  );
  // 标题只有服务端一个来源:消息读面给的(`meta.title`)优先,其次是历史那一行。
  // 草稿刚落成、标题还没到的那一小段(`meta.title === undefined`)仍叫「新对话」——
  // 不闪一下「正在打开…」:那会把一条甲方正在里面说话的对话说成还没打开。
  // ⚠️ 「还没有标题」只在读面**还没失败**时才算草稿期:地址点名了一个库里没有的对话
  // (没有哪个读面认识它、消息读面又读失败了)⇒ 页头如实说「对话读不到」,不叫「新对话」
  // (2026-12-06 走查抓到:`meta === null` 时 `meta?.title === undefined` 同样成立)。
  const unreadable = meta === null && row === null && stream.error !== null;
  const heading = conversationHeadingOf({
    draft: draft || (meta?.title === undefined && !unreadable),
    title: meta?.title != null ? meta.title : (row?.title ?? null),
    projectId,
    projectNameOf,
    known: meta !== null || row !== null,
    unreadable,
  });

  // 有未读就标已读:正开着这条对话时来了新消息(列表随 `agent_end` 重拉,带回未读数),
  // 那个点不该留到下一次点开。没有未读不发请求(每一次回合收口都会走到这里)。
  useEffect(() => {
    if (unread > 0) void markActiveRead();
  }, [unread, markActiveRead]);

  /** 当前上下文。`null` = 没挂项目的对话(与 `Turn.projectId` 逐字同义,不是通配)。 */
  const live = useMemo(
    () =>
      conversationId === null
        ? []
        : inFlightTurns({ inFlight, inFlightOrder }).filter((t) => t.sessionId === conversationId),
    [inFlight, inFlightOrder, conversationId],
  );

  // 「谁面向甲方」的两跳输入,与 `MessageList` **同两个来源** —— 判据是同一条 `channelOf`,
  // 不是这里另立一份。⚠️ `channelOf` 的主判据是 `Turn.origin`;角色两跳只在
  // `origin === {source:"unknown"}` 时才被读到,但**这里仍要传 `ctx`** —— 否则整段历史
  // 按 fail-closed 被滤掉,输入框的判据会与屏幕上的内容对不上。
  const agents = useAgentsDirectory();
  const harness = useHarnessRoles();
  // 这条对话的坐标此刻是什么就按它取(刚立项那一两帧里,还在飞的轮可能带着旧坐标 ——
  // 它们按 `sessionId` 已经被上面那一步筛过了,这里只决定「unknown 回退」按哪种上下文判)。
  const ctx = useMemo(
    () =>
      channelContextOf({
        agents: agents.data,
        roles: harness.roles,
        ready: harness.ready,
        intake: projectId === null,
      }),
    [agents.data, harness.roles, harness.ready, projectId],
  );
  /**
   * **传输层的连接状态** —— 「连接断了」这件事此前在整个界面上**没有一处看得见**。
   *
   * ⚠️ 它同时毁掉三件事:输入框永久死锁(本地轮表收不到 `agent_end`)、
   * 「■ 中断」按下去没反应(命令被静默丢弃)、发出去的消息静默丢失
   * (乐观上屏已经让它看起来发出去了)。
   */
  const activity = useMemo(
    () => channelActivityOf(live, ctx, projectId, conversationId),
    [live, ctx, projectId, conversationId],
  );
  const surface = surfaceStatusOf(status, activity, remoteRunning);
  /**
   * **甲方通道正在跑** —— 甲方自己那句(乐观上屏那条不在 `inFlight` 里)、
   * `tell_client` 的播报、或**用户触发**的那一轮正文。内部角色在跑**不**进这个
   * 判据 —— 那正是 bug A 的现场。它决定顶部那盏灯与**输入框的措辞**。
   *
   * ⚠️ **W2-④ 起判据的成分跟着 `channelOf` 变了**(同一个判据,不是第二处真相):
   * 「业务经理被工件叫醒的那一轮」算内部 —— 它在屏幕上也不显示。
   * ⚠️ **2026-11-25(补话)起它不再禁用输入框** —— 回答期间可以继续发:发出去的话由
   * 服务端补进当前这一轮(补不了就排队,两条路都不会丢)。内部角色在跑不许锁死输入框,
   * 这一条没有变。
   */
  /** 这条对话里有在飞的轮(内部也算)—— 「有没有东西可以停」的**本地**那一半。 */
  const liveCount = activity.client.length + activity.internal.length;
  /**
   * **「此刻能不能停」** —— 判据在 `lib/data.ts` 的 `interruptAvailableOf`(**唯一一处**)。
   *
   * ⚠️ 它**不等于** `liveCount > 0`:刷新页面 / 切走再切回之后本地轮表里没有这条对话的轮
   * (WS 没有回放),而服务端那一轮**真的还在跑** ⇒ 那盏灯写着「推演中」、手上却没有任何
   * 办法停下来(用户原话:「和业务经理聊天的时候 没有停止对话的能力」)。
   * ⚠️ **范围 = 甲方通道**(2026-11-10 用户裁决):「停止」停的是**我和业务经理的对话**。
   * ⚠️ **第三个参数是连接状态**:连接断了的时候这条指令**发不出去** ⇒ **不给入口**
   * (摆一个按下去必然无效的按钮比没有按钮更坏)。
   */
  const interruptible = interruptAvailableOf(activity, remoteRunning, socketStatus, {
    scope: "client",
  });

  /**
   * **服务端那份运行态是快照** —— 它可能已经过期(那一轮早就结束了,而 WS 断了
   * 没送来 `agent_end`)。⇒ 只要它**说「在跑」**,就定期**重问**一次,直到服务端
   * 说「没人跑」。不轮询的后果:刷新页面之后那盏灯与「■ 中断」按钮会**一直亮着**。
   * ⚠️ `remoteRunning === null`(**读不到**)⇒ 不轮询(见 `remoteClaimsRunning`)。
   */
  useEffect(() => {
    if (!remoteClaimsRunning(remoteRunning)) return;
    const t = setInterval(() => void refreshRunning(), REMOTE_WATCH_INTERVAL_MS);
    return () => clearInterval(t);
  }, [remoteRunning, refreshRunning]);

  // 首屏还没决定打开哪一条(对话历史没回来)⇒ 没有可发送的对话;决定了 ⇒ 草稿或某一条都能发。
  const hasContext = contextDecided && (draft || conversationId !== null);

  function send(): boolean {
    const text = input.trim();
    // ⚠️ 2026-11-25 起不再因 `clientBusy` 拦:对方在回答时发的话会补进当前这一轮
    // (服务端判;补不了就排队)。这里只拦「没上下文 / 没配 Key / 空句子」。
    if (!text || !hasKey || !hasContext) return false;
    // ⚠️ **返回「有没有发出去」** —— 没发出去时**不清输入框**:
    // 用户的话还在他手里(清掉就是「我说了话,它没了」)。
    // 新对话草稿的第一句发出后、id 还没回来的那一小段里 store 也会拒(`send_pending`,
    // 那句话已经在路上了 —— 再发一句服务端会当成再新开一条),输入框照留。
    return sendMessage(text);
  }

  const reason: "noContext" | "noKey" | undefined =
    !hasContext ? "noContext" : !hasKey ? "noKey" : undefined;
  /**
   * **甲方亲自触发的回合正在这条对话上跑** —— 现在发的话会补进它。
   *
   * ⚠️ 判据与服务端同源(`runtime/steer.ts` 的 `steerBlocker`):只有**甲方触发**
   * (`trigger.kind === "user"`)的回合才补得进去。甲方通道里另有一类轮是业务经理向甲方
   * **播报**(内部任务叫醒的)—— 往那一轮里补话会被服务端拒绝、退回排队;
   * 对它说「会补进这一轮」就是一句假话。
   */
  const steerable = activity.client.some(
    (t) => t.origin.source === "turn" && t.origin.trigger.kind === "user",
  );

  // ── D2:「项目此刻」一行(v3,2026-11-17)──────────────────────────
  // 说的是**这条对话挂的那个项目**。数据两个来源都**不新增请求路径**:live 走 `useProjectLive`
  // 慢轮询(5s),计数读项目列表(WS 事件 bump `projectsRevision` 时它会重拉)。
  // 判据在 `lib/data.ts` 的 `projectNowOf`(零态 ⇒ null,整行不渲染;读不到 ⇒ 一行
  // 「运行态读不到」,不渲染成「没人干活」)。没挂项目的对话没有这一行。
  const liveNow = useProjectLive(projectId, { pollMs: 5000 });
  const projectHref = projectId === null ? null : toHash(projectLocation(projectId));
  const nameOf = useCallback(
    (agentId: string) => agents.data.find((a) => a.id === agentId)?.displayName || agentId,
    [agents.data],
  );
  const nowLine = useMemo(() => {
    if (projectId === null || project === null) return null;
    return projectNowOf({
      projectId,
      live: liveNow.data,
      liveError: liveNow.error,
      pendingQuestions: project.counts.pendingQuestions,
      pendingAcceptance: project.counts.pendingAcceptance,
      openBlockers: project.counts.openBlockers,
      now: Date.now(),
      nameOf,
    });
  }, [project, projectId, liveNow.data, liveNow.error, nameOf]);

  // ── 表态:行动区(未完结,全局)+ 塌缩事实(完结,只取这条对话挂的那个项目的)──
  // 一份取数实例(`GET /api/bm/actions`,每个项目一份事实)同时喂两处,不会两处说法漂移。
  const bmActions = useBmActions();
  const conversationIdOf = useCallback(
    (pid: string) =>
      projectConversationIdOf(conversations, pid) ??
      projects.find((p) => p.id === pid)?.conversationId ??
      null,
    [conversations, projects],
  );
  const actions = useMemo(
    () =>
      bmActionRowsOf(
        bmActions.data,
        { activeProjectId: projectId, conversationIdOf },
        bmActions.loading,
        bmActions.error,
      ),
    [bmActions.data, bmActions.loading, bmActions.error, projectId, conversationIdOf],
  );
  const allFacts = useMemo(
    // 表态是项目级状态、锚在项目的**项目对话**上:只有项目对话里才有(交付对话 / 没挂项目的对话没有)
    () => (meta?.kind === "project" ? bmStreamFactsOf(bmActions.data, projectId, bmActions.loading, bmActions.error) : []),
    [bmActions.data, bmActions.loading, bmActions.error, meta?.kind, projectId],
  );
  // 事实按锚定时刻归并进流,而流是分页的 ⇒ 只留落在**已加载的那段**里的
  // (判据 `factsInWindow`:更早的属于还没加载的历史,不许堆到流的顶上)。
  const facts = useMemo(
    () => factsInWindow(allFacts, { oldestAt: stream.oldest?.at ?? null, more: stream.more }),
    [allFacts, stream.oldest, stream.more],
  );
  const cardsUnavailable = cardsUnavailableOf({
    // 行动区是**全局**的:这一格恒给一个非 null 的坐标(那个判据里的 `null` 只表示「没有表态」)
    projectId: projectId ?? "all",
    detailError: bmActions.error,
    questionsError: bmActions.error,
  });
  /** 计划确认卡要的上下文,按项目 id 取 —— 只有出了「确认开工」那一行的项目才需要。 */
  const plans = useMemo(() => {
    const out = new Map<string, PlanCardContext>();
    const byId = new Map(bmActions.data.map((p) => [p.projectId, p]));
    for (const rowOfActions of actions) {
      if (rowOfActions.item.type !== "confirm" || out.has(rowOfActions.projectId)) continue;
      const summary = projects.find((p) => p.id === rowOfActions.projectId);
      const factsOfProject = byId.get(rowOfActions.projectId);
      // 项目列表还没到 ⇒ 这一行点开暂时没有表单(读不到 ≠ 没有);两份都到了自然会有。
      if (summary === undefined || factsOfProject === undefined) continue;
      out.set(rowOfActions.projectId, {
        projectId: rowOfActions.projectId,
        goal: summary.goal,
        acceptanceCriteria: summary.acceptanceCriteria,
        works: { data: factsOfProject.unconfirmedWorks, loading: bmActions.loading, error: bmActions.error },
        // 确认之后:项目列表重拉(计数变了)+ 表态清单重拉(那一行该消失)—— 推一下
        // `projectsRevision`,两个读者都挂在它上面。
        onConfirmed: () =>
          useProjectsStore.setState((s) => ({ projectsRevision: s.projectsRevision + 1 })),
      });
    }
    return out;
  }, [actions, bmActions.data, bmActions.loading, bmActions.error, projects]);
  /** 行动区里点项目名:去那个项目的项目对话;查不到(列表没回来)就退到项目页。 */
  const linkOf = useCallback(
    (pid: string) => {
      const cid = conversationIdOf(pid);
      return toHash(cid !== null ? toConversation(cid) : projectLocation(pid));
    },
    [conversationIdOf],
  );
  return (
    // ⚠️ **必须撑满页卡**(`height: "100%"`)—— V2 外壳把每一页都包在一层整页滚动的容器里
    // (`App.tsx` 的 `page()`),对话页的根节点如果不定高,就会被消息内容撑到几千像素高:
    // 输入区与行动区落到视口之外、页面卡又是 `overflow: hidden` ⇒ **说不了话、表不了态**
    // (2026-12-05 真机走查抓到)。撑满之后**只有消息列表自己滚动**。
    <section className="sansheng-card overflow-hidden flex flex-col" style={{ minHeight: 0, height: "100%" }}>
      <div
        className="px-4 py-2 flex items-center justify-between flex-none"
        style={{ borderBottom: "1px solid var(--ink-3)" }}
      >
        <div className="flex items-center gap-2 min-w-0">
          {/* 这条对话的标题(项目对话 = 项目名 / 交付对话 = 交付物标题 / 其余 = 第一句话)。 */}
          <span
            className="truncate"
            style={{ fontSize: "var(--text-label)", color: "var(--bone)" }}
            data-role="conversation-title"
          >
            {heading}
          </span>
          {/* 挂了项目 ⇒ 进「项目详情」的常驻入口(地址自带项目)。 */}
          {projectHref !== null && (
            <a
              href={projectHref}
              title="项目详情:最要紧的事 / 工作项 / 工件 / 交付物 / 成员 / 记录"
              style={{
                fontSize: "var(--text-caption)", color: "var(--cyan)",
                textDecoration: "underline dotted", flex: "none",
              }}
              data-role="conversation-project-link"
            >
              详情
            </a>
          )}
        </div>
        <div className="flex items-center gap-2 flex-none ss-meta">
          {/* ⚠️ S-G(2026-11-17,减法):五态里只有 **推演中 / 出错** 上屏 —— 就绪/连接中/内部推进中
              是常态或由别处表达(连接态在 composer 的连接行)。常态不上屏,出事才出声。
              ⚠️ 这一盏灯说的是**这条对话**的甲方通道(见文件头那条纪律)。 */}
          {(surface === "streaming" || surface === "error") && (
            <SurfaceStatusIndicator status={surface} />
          )}
          {/* 中断按钮的可见性跟「**能不能停**」走,不跟输入框的可用性走 ——
              否则「内部在跑」时既解除了输入框禁用、又撤掉了唯一的中断入口
              (Esc 那条路要求输入框处于禁用态,见 ChatComposer)。
              ⚠️ **服务端那份是快照**:它可能已经过期。所以点下去之后服务端会幂等地忽略它,
              而下一轮 `refreshRunning()` 会把灯与按钮一起收回。 */}
          {interruptible && (
            <button
              className="sansheng-button"
              style={{ padding: "2px 8px", fontSize: "var(--text-caption)" }}
              onClick={sendInterrupt}
              title={
                liveCount > 0
                  ? "中断这一轮(等价于 Esc)"
                  : "中断服务端还在跑的这一轮(本地没看到它)"
              }
              data-role="interrupt"
            >
              ■ 中断
            </button>
          )}
        </div>
      </div>

      {/* ── D2:「项目此刻」(v3,2026-11-17)── 零态整行不渲染(见 projectNowOf)。 */}
      {nowLine !== null && (
        <div
          className="flex-none flex items-center flex-wrap px-4 py-1.5"
          style={{
            gap: "2px 8px",
            borderBottom: "1px solid var(--ink-3)",
            background: "var(--ink-2)",
            fontSize: "var(--text-caption)",
          }}
          data-role="project-now"
        >
          {nowLine.unreadable ? (
            <span className="ss-meta">
              运行态读不到
              {"　"}
              {projectHref !== null && (
                <a
                  href={projectHref}
                  style={{ color: "var(--cyan)", textDecoration: "underline dotted" }}
                >
                  看详情
                </a>
              )}
            </span>
          ) : (
            nowLine.segments.map((s) => (
              <a
                key={`${s.kind}:${s.label}`}
                href={s.href}
                title={s.title}
                style={{
                  color: "var(--bone-dim)",
                  textDecoration: "underline dotted",
                  textUnderlineOffset: 3,
                  padding: "0 6px",
                }}
              >
                {s.label}
              </a>
            ))
          )}
        </div>
      )}

      {/* ⚠️ **上下文刚换过时的那一句解释**(2026-10-06 真机事故的修复,换了一件衣服):
          没挂项目的对话里立项 ⇒ 这条对话**自己变成了**那个项目的项目对话(消息一条没搬)。
          人不用被切走,但界面变了这件事必须有解释;在别的对话里立的项 ⇒ 给一条去那里的链接。
          它不是一条平台记录(库里不该为界面提示多写一行),所以是前端状态。 */}
      {contextNotice !== null && (
        <div
          className="flex-none"
          style={{
            padding: "6px 16px", fontSize: "var(--text-caption)", lineHeight: "1.6",
            color: "var(--bone-dim)",
            background: "var(--ink-1)",
            borderBottom: "1px solid var(--ink-3)",
          }}
          data-role="context-notice"
        >
          {contextNotice.text}
          {contextNotice.conversationId !== null && (
            <>
              {"　"}
              <a
                href={toHash(toConversation(contextNotice.conversationId))}
                style={{ color: "var(--cyan)", textDecoration: "underline dotted" }}
              >
                去它的对话
              </a>
            </>
          )}
        </div>
      )}

      {/*
        ⚠️ **连接断了** —— 这件事此前在整个界面上**没有一处看得见**,而它同时毁掉三件事:
        输入框永久死锁(本地轮表收不到 `agent_end`)、「■ 中断」按下去没反应
        (命令在非 OPEN 时被静默丢弃)、发出去的消息静默丢失(乐观上屏已经让它
        看起来发出去了)⇒ 界面必须**说这件事**,而不是装作一切正常。
      */}
      {socketStatus === "closed" && (
        <RedNote
          className="flex-none"
          style={{
            padding: "6px 16px", fontSize: "var(--text-caption)", lineHeight: "1.6",
            background: "var(--ink-1)", borderBottom: "1px solid var(--ink-3)",
          }}
        >
          连接已断开,正在重连… —— 这期间发不出去的消息与停止指令都不会生效
        </RedNote>
      )}
      {/*
        ⚠️ **「没发出去」必须看得见** —— 用户那句话还稳稳地停在输入框 / 屏幕上,
        而服务端一条也没收到。静默它 = 用户以为消息到了。
        `send_unconfirmed`:那句话乐观上屏了 / 草稿的第一句发出去了,但**送达回执一直没来**
        (15 秒)—— 不说的话那一句会一直挂着,看起来像已经发出去了。
        `send_pending`:新对话的第一句还在路上,这时再发会被服务端当成再新开一条。
      */}
      {error !== null &&
        (error.code === "socket_disconnected" ||
          error.code === "send_unconfirmed" ||
          error.code === "send_pending") && (
          <RedNote
            className="flex-none"
            style={{
              padding: "6px 16px", fontSize: "var(--text-caption)", lineHeight: "1.6",
              background: "var(--ink-1)", borderBottom: "1px solid var(--ink-3)",
            }}
            data-role="send-failed"
          >
            {error.message}
          </RedNote>
        )}

      {/*
        036(2026-11-22):「已排队」那一行 —— 甲方在收件人正跑回合时说了话,
        服务端落库排队(不再拒收)。消息本体就在上面的流里;这一行说的是
        **它之外的另一件事**:「他现在顾不上,这句话会在他下一轮带上」。
        store 只记当前这条对话的;这条对话的回合收口(agent_end)即过期。
      */}
      {queuedNote !== null && (
        <div
          className="flex-none"
          style={{
            padding: "4px 16px", fontSize: "var(--text-caption)", lineHeight: "1.6",
            color: "var(--bone-dim)",
            borderTop: "1px solid var(--ink-3)",
          }}
          data-role="queued-note"
        >
          这句话已排队 —— 他这一轮结束就会带上,不会丢。
        </div>
      )}

      {/*
        补话(2026-11-25):「已补进当前这一轮」那一行 —— 与上面「已排队」互斥
        (服务端一句话只报其中一种),过期点相同。它说的是这句话**不用等下一轮**。
      */}
      {steeredNote !== null && (
        <div
          className="flex-none"
          style={{
            padding: "4px 16px", fontSize: "var(--text-caption)", lineHeight: "1.6",
            color: "var(--bone-dim)",
            borderTop: "1px solid var(--ink-3)",
          }}
          data-role="steered-note"
        >
          这句话已经补进当前这一轮 —— 他做完手上的事就能看到。
        </div>
      )}

      <MessageList facts={facts} />

      {/* V2 行动区:四个「等你动作」状态点钉在输入区上方 —— 位置恒定,
          不随对话滚动漂移(v5 流内卡的病);零待办整区消失。2026-12-06 起全局。 */}
      <ActionRail
        actions={actions}
        unavailable={cardsUnavailable}
        plans={plans}
        linkOf={(r) => linkOf(r.projectId)}
      />

      <ChatComposer
        value={input}
        onChange={setInput}
        onSubmit={send}
        onInterrupt={sendInterrupt}
        interruptible={interruptible}
        steerable={steerable}
        connection={socketStatus}
        disabled={!hasKey || !hasContext}
        reason={reason}
        placeholder={
          socketStatus === "closed"
            ? "连接已断开,正在重连…"
            : socketStatus === "connecting"
              ? "连接中…"
              : !contextDecided
                ? "正在打开…"
                : !hasKey
                  ? "请先在「设置」配置 API Key"
                  : steerable
                    ? "他正在回答 —— 现在发的话会补进这一轮…"
                    : draft
                      ? "说说你想做什么 —— 三生会和你对齐,谈拢后立项"
                      : "说点什么…"
        }
      />
    </section>
  );
}

/**
 * 顶部状态指示(纯 props,导出给测试)。
 *
 * 五档里只有 `internal` 是新加的,而且它**不**禁用输入框:它是「流水线在动」的
 * 可见性,不是「你不能说话」—— 后者只由 `streaming`(业务经理正在回你)表达。
 */
export function SurfaceStatusIndicator({ status }: { status: SurfaceStatus }) {
  const label =
    status === "streaming"
      ? "推演中"
      : status === "internal"
        ? "内部推进中"
        : status === "error"
          ? "出错"
          : status === "connecting"
            ? "连接中"
            : "就绪";
  const className =
    status === "error"
      ? "sansheng-text-cinnabar"
      : status === "streaming"
        ? "sansheng-text-jade"
        : "sansheng-text-mute";
  const title =
    status === "streaming"
      ? "甲方通道在跑(你发起的那一轮,或对你说的一条播报)"
      : status === "internal"
        ? // ⚠️ 这里**不许**只写「你可以照常说话」:那一句在当前服务端是**空头承诺** ——
          // `hub.ts` 的「项目忙」闩由 `serve.ts` 的 `drainOne` 在**整次级联**期间持有,
          // 发出去的 `send` 会被拒(错误 `busy` 显示在会话里)。前端能诚实的部分:输入框
          // **可用**(不再是「推演中」禁用)、内部在跑**说得出来**、被拒时**看得见**。
          // v5 去角色化(2026-11-20):不点名内部角色 —— 甲方对话面只有一个声音。
          "组织内部在推进 —— 输入框保持可用;" +
          "这一轮推进结束前发消息可能被拒(那条错误会显示在会话里)"
        : undefined;
  return (
    <span className={`${className} flex items-center gap-1`} title={title}>
      ● {label}
      <ElapsedSince streaming={status === "streaming" || status === "internal"} />
    </span>
  );
}

/**
 * 「已经跑了多少秒」。
 *
 * ⚠️ **为什么需要它**(2026-10-06 真机事故):业务经理有一轮跑了 **3 分 50 秒**
 * —— 那三分钟里屏幕上只有用户自己的乐观上屏气泡,「推演中」四个字不动的。
 * 用户据此判断「被中断了、没人回应」。
 *
 * 而那段时间里系统**确实在干活**(开项目、拆解、读旧项目)。
 * ⇒ 一个**会走的秒数**是最便宜的证伪:它把「死了」与「在忙」分开。
 *
 * ⚠️ **它只是秒数,不是承诺**:不代表还剩多久。超过 60 秒换算成分钟 ——
 * 「已经 3 分 20 秒」比「已经 200 秒」可读得多。
 */
function ElapsedSince({ streaming }: { streaming: boolean }) {
  const [now, setNow] = useState(() => Date.now());
  const [since, setSince] = useState<number | null>(null);

  // 只在跑的时候计时;一停下来就把基准丢掉(下一次流式重新开始算)
  useEffect(() => {
    if (!streaming) {
      setSince(null);
      return;
    }
    setSince(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [streaming]);

  if (since === null) return null;
  const sec = Math.max(0, Math.round((now - since) / 1000));
  const text = sec < 60 ? `${sec} 秒` : `${Math.floor(sec / 60)} 分 ${sec % 60} 秒`;
  return (
    <span className="sansheng-text-mute" style={{ fontSize: "var(--text-caption)" }} title="这一轮已经跑了多久">
      {text}
    </span>
  );
}
