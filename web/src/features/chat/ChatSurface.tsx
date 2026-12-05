/**
 * 对话面板(旧 `ChatSurface`)—— **业务经理的那条流**(2026-12-05 · 批 1.2 重做)
 *
 * ── 这一批改了什么 ──────────────────────────────────────────────
 * 业务经理独立于项目:他管着很多项目,与他的对话是**一条**;项目是一份列表(左栏)。
 * 所以这一页不再「一个项目一段对话」,而是:
 *
 *  1. **一条跨项目的流**(`MessageList`):接待 + 全部项目的甲方通道消息按服务端时间排成
 *     一条,每换一个项目插一行小标题。地址 `#/chat?project=X` = 只看项目 X
 *     (左栏点项目就落到这里),头部「看全部」回到全部对话。`filter` / `onScope` 两个 prop
 *     是这一页与地址之间的全部接口 —— 地址由 App 持有(「地址是唯一真相」)。
 *  2. **行动区跨项目**(`ActionRail`):「在等你」的事从所有项目来,每行带项目名。
 *     数据是 `GET /api/bm/actions`(`useBmActions`),判据仍是 `entities/streamCards.ts`
 *     那一份 —— 逐个项目过一遍的接线在 `entities/bmStream.ts`。
 *  3. **输入区多一行「发给谁」**:不指定项目(谈新项目)/ 某个项目的主对话。
 *     ⚠️ 地址点名了项目时**锁定**为它:看着 A 的对话、把话发给 B 是最坏的一种错位
 *     (判据 `chatTargetOf`)。切换说话对象不再换「在看哪段对话」—— 流不动。
 *
 * ── 一条没变的纪律:状态灯 / 停止 / 补话只认「说话的对象」────────────
 * 那条流里别的项目正在跑的轮也看得见,但「■ 停止」停得了的只有**说话对象那个项目**
 * 的甲方通道(`sendInterrupt` 发的就是它)。所以这三样仍然按 `contextKey`
 * (= 说话的对象)算,不按整条流算 —— 否则会出现一个按下去停不掉的按钮。
 *
 * ── 相对更早的旧版 ──────────────────────────────────────────────
 *  1. **没有 kernel 了**:旧版头部有「内核卡住了 → ↻ 重置 Kernel」,新契约里没有这条路径。
 *  2. **`/plan` 快捷指令删除**:计划概念已删(换成项目经理拆 works)。
 *  3. **没有项目也能说话**:`ClientCommand.send.projectId` 可为 `null`,那是接待会话。
 *  4. socket 仍由 App 级单例持有(lib/appSocket.ts),本组件只经 store 发命令。
 *  5. **「推演中」不再等于「输入框禁用」(bug A,2026-10-05)**:只有**甲方通道**在
 *     说话对象那个上下文里有在飞的轮才算;内部在跑只显示「内部推进中」。
 *     运行态按通道派生(`lib/data.ts` 的 `channelActivityOf` / `surfaceStatusOf`)。
 *  6. **W2-④(2026-10-06):判据的成分跟着 `channelOf` 变了** —— 输入框与屏幕上显示的
 *     东西永远是同一个判据,不许在这里另立一份。
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { inFlightTurns, useChatStore } from "@/stores/chat";
import { useSettingsStore, activeProviderOf } from "@/stores/settings";
import { MessageList } from "./MessageList";
import { ChatComposer } from "./ChatComposer";
import { RedNote } from "@/components/ui/primitives";
import { projectLocation } from "@/lib/entityMeta";
import { toHash } from "@/app/router";
import { cardsUnavailableOf } from "@/entities/streamCards";
import {
  bmActionRowsOf,
  bmStreamFactsOf,
  chatTargetOf,
  factsInWindow,
  targetSpeaks,
  type ChatTarget,
} from "@/entities/bmStream";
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
  /** 这条流按哪个项目看(`#/chat?project=X`);`null` = 全部对话(接待 + 全部项目)。 */
  filter: string | null;
  /** 换范围:`null` = 看全部,给了项目 id = 只看那个项目。改的是**地址**。 */
  onScope: (projectId: string | null) => void;
}) {
  const [input, setInput] = useState("");
  const filterId = props.filter;
  const status = useChatStore((s) => s.status);
  // ⚠️ 选择器只取**引用稳定**的字段(与 MessageList 同一条):`inFlightTurns(s)`
  // 每次调用都返回新数组,直接当 selector 会让 useSyncExternalStore 每次渲染都
  // 读到「新快照」。
  const inFlight = useChatStore((s) => s.inFlight);
  const inFlightOrder = useChatStore((s) => s.inFlightOrder);
  // 「说话的对象」—— 2026-12-05 起它不再是「在看哪段对话」(那条流跨项目)。
  const projectId = useChatStore((s) => s.projectId);
  const intakeActive = useChatStore((s) => s.intakeActive);
  const projects = useChatStore((s) => s.projects);
  const projectsLoading = useChatStore((s) => s.projectsLoading);
  const contextDecided = useChatStore((s) => s.contextDecided);
  const sendMessage = useChatStore((s) => s.sendMessage);
  const sendInterrupt = useChatStore((s) => s.sendInterrupt);
  const startIntake = useChatStore((s) => s.startIntake);
  const selectProject = useChatStore((s) => s.selectProject);
  const loadBmStream = useChatStore((s) => s.loadBmStream);
  const stream = useChatStore((s) => s.stream);
  const settings = useSettingsStore((s) => s.settings);
  const hasKey = !!activeProviderOf(settings)?.hasApiKey;

  // 取那条流:进这一页、以及换范围的时候。取第一页还是增量由 store 按手上有什么判。
  // ⚠️ 用 layout effect:换范围时**先清掉上一个范围的那一份再上屏** —— 异步 effect 会
  // 让「新范围的名字」与「旧范围的消息」同屏一帧。
  useLayoutEffect(() => {
    void loadBmStream(filterId);
  }, [filterId, loadBmStream]);

  // ── 说话的对象是谁(判据 `chatTargetOf`,纯函数)──────────────────
  const filterProject = filterId === null ? null : (projects.find((p) => p.id === filterId) ?? null);
  const listUnreadable = useChatStore((s) => s.error?.code.endsWith("_load_failed") === true);
  /**
   * 地址点名的那个项目在不在列表里。`null` = **还判不了**:
   * 列表没回来、或列表读不到 —— 那时说「项目不存在」是一句假话(读不到 ≠ 不存在)。
   * 「列表回来了」的判据 = 首屏那次加载走完了(`contextDecided` 由 `decideInitialContext`
   * 在调 `loadProjects()` 的同一拍置起,所以它为真而 `projectsLoading` 为假 ⇒ 读到过)。
   */
  const filterKnown: boolean | null =
    filterId === null
      ? null
      : filterProject !== null
        ? true
        : contextDecided && !projectsLoading && !listUnreadable
          ? false
          : null;
  const target = useMemo(
    () =>
      chatTargetOf({
        filterId,
        filterKnown,
        listUnreadable,
        projectId,
        intakeActive,
        projectNameOf: (id) => projects.find((p) => p.id === id)?.name ?? null,
      }),
    [filterId, filterKnown, listUnreadable, projectId, intakeActive, projects],
  );
  const hasContext = targetSpeaks(target);
  /** 说话的对象是哪个项目(「不指定项目」= `null`)—— 页头「详情」与「项目此刻」行的范围。 */
  const scopeProjectId =
    filterId !== null ? (filterProject?.id ?? null) : target.kind === "project" ? target.projectId : null;
  const scopeProject = scopeProjectId === null ? null : (projects.find((p) => p.id === scopeProjectId) ?? null);
  const scopeTitle =
    filterId === null
      ? "全部对话"
      : (scopeProject?.name ??
        (target.kind === "missing"
          ? "找不到这个项目"
          : target.kind === "unreadable"
            ? "项目列表读不到"
            : "正在打开…"));

  /** 当前上下文。`null` = 接待会话(与 `Turn.projectId` 逐字同义,不是通配)。 */
  const contextKey = intakeActive ? null : projectId;
  const live = useMemo(
    () => inFlightTurns({ inFlight, inFlightOrder }),
    [inFlight, inFlightOrder],
  );

  // 「谁面向甲方」的两跳输入,与 `MessageList` **同两个来源** —— 判据是同一条 `channelOf`,
  // 不是这里另立一份。⚠️ `channelOf` 的主判据是 `Turn.origin`;角色两跳只在
  // `origin === {source:"unknown"}` 时才被读到,但**这里仍要传 `ctx`** —— 否则整段历史
  // 按 fail-closed 被滤掉,输入框的判据会与屏幕上的内容对不上。
  const agents = useAgentsDirectory();
  const harness = useHarnessRoles();
  const ctx = useMemo(
    () =>
      channelContextOf({
        agents: agents.data,
        roles: harness.roles,
        ready: harness.ready,
        intake: intakeActive,
      }),
    [agents.data, harness.roles, harness.ready, intakeActive],
  );
  // ⚠️ **两个维度都要给**:`contextKey` 是「哪个项目」,`sessionId` 是「这个项目里的哪条线」。
  const sessionId = useChatStore((s) => s.sessionId);
  // 服务端那份「此刻有回合在跑」—— 本地 WS 状态在刷新/切换之后会归零,
  // 那一份是**唯一**还能说出「它还在跑」的东西(见 `surfaceStatusOf` 的第三个参数)。
  const remoteRunning = useChatStore((s) => s.remoteRunning);
  /**
   * **传输层的连接状态** —— 「连接断了」这件事此前在整个界面上**没有一处看得见**。
   *
   * ⚠️ 它同时毁掉三件事:输入框永久死锁(本地轮表收不到 `agent_end`)、
   * 「■ 中断」按下去没反应(命令被静默丢弃)、发出去的消息静默丢失
   * (乐观上屏已经让它看起来发出去了)。
   */
  const socketStatus = useChatStore((s) => s.socketStatus);
  // 036:最近一句「已排队」提示 —— 只在**当前这条线**上显示(别的那线排队的
  // 话,这一行在这里冒出来就是答非所问)。
  const queuedNote = useChatStore((s) => s.queuedNote);
  const contextNotice = useChatStore((s) => s.contextNotice);
  /** 「连接断了所以没发出去」「没收到送达回执」那一类错误 —— 它**不是**回合的错,得单独说。 */
  const transportError = useChatStore((s) => s.error);
  const activity = useMemo(
    () => channelActivityOf(live, ctx, contextKey, sessionId),
    [live, ctx, contextKey, sessionId],
  );
  const surface = surfaceStatusOf(status, activity, remoteRunning);
  /**
   * **甲方通道正在跑** —— 甲方自己那句(乐观上屏那条不在 `inFlight` 里)、
   * `tell_client` 的播报、或**用户触发**的那一轮正文。内部角色在跑**不**进这个
   * 判据 —— 那正是 bug A 的现场。它决定两件事:顶部那盏灯,与**输入框的措辞**。
   *
   * ⚠️ **W2-④ 起判据的成分跟着 `channelOf` 变了**(同一个判据,不是第二处真相):
   * 「业务经理被工件叫醒的那一轮」以前算甲方通道(它按角色 `clientFacing` 判),
   * 现在算内部 —— 因为那一轮**在屏幕上也不显示**。显示与这里的判据必须是同一个答案,
   * 否则会出现「页面上一条甲方消息都没有,而输入框说甲方正在说话」。
   *
   * ⚠️ **2026-11-25(补话)起它不再禁用输入框** —— 此前 `clientBusy` ⇒ 输入框禁用,
   * 甲方在业务经理回答期间**发不出话**。现在回答期间可以继续打字发送:发出去的话由
   * 服务端补进当前这一轮(补不了就排队,两条路都不会丢)。bug A 的纪律原样保留 ——
   * **内部角色在跑不许锁死输入框**,这一条没有变。
   */
  const clientBusy = activity.client.length > 0;
  /** 本上下文里有在飞的轮(内部也算)—— 「有没有东西可以停」的**本地**那一半。 */
  const liveCount = activity.client.length + activity.internal.length;
  /**
   * **「此刻能不能停」** —— 判据在 `lib/data.ts` 的 `interruptAvailableOf`(**唯一一处**)。
   *
   * ⚠️ 它**不等于** `liveCount > 0`:刷新页面 / 切走再切回之后本地轮表是空的
   * (`selectProject` 会清 `inFlight`,WS 也没有回放),而服务端那一轮**真的还在跑**
   * ⇒ 此前那盏灯写着「推演中」、手上却没有任何办法停下来(用户原话:
   * 「和业务经理聊天的时候 没有停止对话的能力」)。
   *
   * ⚠️ **范围 = 甲方通道(2026-11-10 用户裁决)**:`{ scope: "client" }` ——
   * 「停止」停的是**我和业务经理的对话**,不是整个项目:内部角色在跑时**不**给
   * 停止入口(按了也停不掉它们)。`sendInterrupt` 发的指令带 `channel: "client"`,
   * 服务端按同一份判据(`clientForAgent`)只停甲方通道的回合 —— 两头同一格。
   *
   * ⚠️ **第三个参数是连接状态**:连接断了的时候,这条指令**发不出去**
   * (`PlatformSocket.send` 在非 OPEN 时把它丢掉)⇒ **不给入口**
   * (摆一个按下去必然无效的按钮比没有按钮更坏)。
   */
  const interruptible = interruptAvailableOf(activity, remoteRunning, socketStatus, {
    scope: "client",
  });

  /**
   * **服务端那份运行态是快照** —— 它可能已经过期(那一轮早就结束了,而 WS 断了
   * 没送来 `agent_end`)。⇒ 只要它**说「在跑」**,就定期**重问**一次,直到服务端
   * 说「没人跑」。
   *
   * ⚠️ 不轮询的后果:刷新页面之后那盏灯与「■ 中断」按钮会**一直亮着**(快照过期),
   * 而按下去服务端只会幂等忽略(`onInterrupt` 那条日志写着「没有正在跑的回合」)——
   * 用户看到的就是「按了没反应」。
   *
   * ⚠️ 这**不是**新真相:重问的还是服务端同一个读面(`GET /live` / `/api/intake/live`)。
   * ⚠️ `remoteRunning === null`(**读不到**)⇒ 不轮询(见 `remoteClaimsRunning`)。
   */
  const refreshRunning = useChatStore((s) => s.refreshRunning);
  useEffect(() => {
    if (!remoteClaimsRunning(remoteRunning)) return;
    const t = setInterval(() => void refreshRunning(), REMOTE_WATCH_INTERVAL_MS);
    return () => clearInterval(t);
  }, [remoteRunning, refreshRunning]);

  function send(): boolean {
    const text = input.trim();
    // ⚠️ 2026-11-25 起不再因 `clientBusy` 拦:对方在回答时发的话会补进当前这一轮
    // (服务端判;补不了就排队)。这里只拦「没上下文 / 没配 Key / 空句子」。
    if (!text || !hasKey || !hasContext) return false;
    // ⚠️ **返回「有没有发出去」** —— 没发出去时**不清输入框**:
    // 用户的话还在他手里(清掉就是「我说了话,它没了」)。
    return sendMessage(text);
  }

  // `reason` 只剩两档真实的禁用理由(没上下文 / 没配 Key);「甲方通道在跑」
  // 不再禁用输入框,改由下面的 `steerable` 决定措辞。
  const reason: "noContext" | "noKey" | undefined =
    !hasContext ? "noContext" : !hasKey ? "noKey" : undefined;
  /**
   * **甲方亲自触发的回合正在这条线上跑** —— 现在发的话会补进它。
   *
   * ⚠️ 判据与服务端同源(`runtime/steer.ts` 的 `steerBlocker`):只有**甲方触发**
   * (`trigger.kind === "user"`)且**就在这条线上**的回合才补得进去。甲方通道里
   * 另有一类轮是业务经理向甲方**播报**(内部任务叫醒的)—— 往那一轮里补话会被
   * 服务端拒绝、退回排队;对它说「会补进这一轮」就是一句假话。
   * 刷新之后本地轮表是空的 ⇒ 这里为 false,状态行退回「有回合在跑」;
   * 那句话到底走了哪条路,由随后到的 `message_steered` / `message_queued` 如实说。
   */
  const steerable = activity.client.some(
    (t) => t.origin.source === "turn" && t.origin.trigger.kind === "user" && t.sessionId === sessionId,
  );
  const steeredNote = useChatStore((s) => s.steeredNote);

  // ── D2:「项目此刻」一行(v3,2026-11-17)──────────────────────────
  // 说的是**说话对象的那个项目**(看全部对话时它可能只是流里几个项目之一 ⇒ 先点名)。
  // 数据两个来源都**不新增请求路径**:live 走 `useProjectLive` 慢轮询(5s),
  // 计数读左栏同一份 `store.projects`(WS 事件 bump `projectsRevision` 时它会重拉)。
  // 判据在 `lib/data.ts` 的 `projectNowOf`(零态 ⇒ null,整行不渲染;读不到 ⇒ 一行
  // 「运行态读不到」,不渲染成「没人干活」)。
  const liveNow = useProjectLive(scopeProjectId, { pollMs: 5000 });
  const nameOf = useCallback(
    (agentId: string) => agents.data.find((a) => a.id === agentId)?.displayName || agentId,
    [agents.data],
  );
  const nowLine = useMemo(() => {
    if (scopeProjectId === null || scopeProject === null) return null;
    return projectNowOf({
      projectId: scopeProjectId,
      live: liveNow.data,
      liveError: liveNow.error,
      pendingQuestions: scopeProject.counts.pendingQuestions,
      pendingAcceptance: scopeProject.counts.pendingAcceptance,
      openBlockers: scopeProject.counts.openBlockers,
      now: Date.now(),
      nameOf,
    });
  }, [scopeProject, scopeProjectId, liveNow.data, liveNow.error, nameOf]);

  // ── 表态:行动区(未完结)+ 塌缩事实(完结)────────────────────────
  // 一份取数实例(`GET /api/bm/actions`,每个项目一份事实)同时喂两处,不会两处说法漂移。
  // 判据仍是 `entities/streamCards.ts` 那一份;逐个项目过一遍的接线在 `entities/bmStream.ts`。
  const bmActions = useBmActions();
  const actions = useMemo(
    () => bmActionRowsOf(bmActions.data, filterId, bmActions.loading, bmActions.error),
    [bmActions.data, bmActions.loading, bmActions.error, filterId],
  );
  const allFacts = useMemo(
    () => bmStreamFactsOf(bmActions.data, filterId, bmActions.loading, bmActions.error),
    [bmActions.data, bmActions.loading, bmActions.error, filterId],
  );
  // 事实按锚定时刻归并进流,而流是分页的 ⇒ 只留落在**已加载的那段**里的
  // (判据 `factsInWindow`:更早的属于还没加载的历史,不许堆到流的顶上)。
  const facts = useMemo(
    () => factsInWindow(allFacts, { oldestAt: stream.oldest?.at ?? null, more: stream.more }),
    [allFacts, stream.oldest, stream.more],
  );
  const cardsUnavailable = cardsUnavailableOf({
    // 这个判据里的 `null` 只表示「接待会话,没有表态」。这一页的表态范围是**整条流**
    // (全部项目,或地址点名的那个项目)—— 范围恒在,所以恒给一个非 null 的坐标。
    projectId: filterId ?? "all",
    detailError: bmActions.error,
    questionsError: bmActions.error,
  });
  /** 计划确认卡要的上下文,按项目 id 取 —— 只有出了「确认开工」那一行的项目才需要。 */
  const plans = useMemo(() => {
    const out = new Map<string, PlanCardContext>();
    const byId = new Map(bmActions.data.map((p) => [p.projectId, p]));
    for (const row of actions) {
      if (row.item.type !== "confirm" || out.has(row.projectId)) continue;
      const summary = projects.find((p) => p.id === row.projectId);
      const factsOfProject = byId.get(row.projectId);
      // 项目列表还没到 ⇒ 这一行点开暂时没有表单(读不到 ≠ 没有);两份都到了自然会有。
      if (summary === undefined || factsOfProject === undefined) continue;
      out.set(row.projectId, {
        projectId: row.projectId,
        goal: summary.goal,
        acceptanceCriteria: summary.acceptanceCriteria,
        works: { data: factsOfProject.unconfirmedWorks, loading: bmActions.loading, error: bmActions.error },
        // 确认之后:项目列表重拉(计数变了)+ 表态清单重拉(那一行该消失)—— 推一下
        // `projectsRevision`,两个读者都挂在它上面。
        onConfirmed: () =>
          useChatStore.setState((s) => ({ projectsRevision: s.projectsRevision + 1 })),
      });
    }
    return out;
  }, [actions, bmActions.data, bmActions.loading, bmActions.error, projects]);
  return (
    // ⚠️ **必须撑满页卡**(`height: "100%"`)—— V2 外壳把每一页都包在一层整页滚动的容器里
    // (`App.tsx` 的 `page()`),对话页的根节点如果不定高,就会被消息内容撑到几千像素高:
    // 输入区与行动区落到视口之外、页面卡又是 `overflow: hidden` ⇒ **说不了话、表不了态**
    // (2026-12-05 真机走查抓到;master 上选一个有历史的项目同样如此)。撑满之后
    // **只有消息列表自己滚动**。
    <section className="sansheng-card overflow-hidden flex flex-col" style={{ minHeight: 0, height: "100%" }}>
      <div
        className="px-4 py-2 flex items-center justify-between flex-none"
        style={{ borderBottom: "1px solid var(--ink-3)" }}
      >
        <div className="flex items-center gap-2 min-w-0">
          {/* 这条流的**范围**:全部对话,或地址点名的那个项目。 */}
          <span
            className="truncate"
            style={{ fontSize: 13, color: "var(--bone)" }}
            data-role="bm-scope"
          >
            {scopeTitle}
          </span>
          {/* R-B:这里是进「项目详情」的常驻入口 —— 地址自带项目(项目从地址来,不读 store)。 */}
          {scopeProjectId !== null && (
            <a
              href={toHash(projectLocation(scopeProjectId))}
              title="项目详情:最要紧的事 / 工作项 / 工件 / 交付物 / 成员 / 记录"
              style={{
                fontSize: 11, color: "var(--cyan)",
                textDecoration: "underline dotted", flex: "none",
              }}
            >
              详情
            </a>
          )}
          {/* ⚠️ 只要地址点名了项目就有「看全部」—— 包括那个项目找不到 / 读不到的时候:
              那两档的出路正是它,少了它就是一个进得去出不来的地址。 */}
          {filterId !== null && (
            <button
              type="button"
              className="sansheng-button flex-none"
              style={{ padding: "2px 8px", fontSize: 11 }}
              onClick={() => props.onScope(null)}
              data-role="bm-scope-all"
            >
              看全部
            </button>
          )}
          {/* ⚠️ S-G(2026-11-17,减法):项目状态 pill 与「供应商/模型」已从头部移除 ——
              前者与左栏状态点、项目页重复;后者顶栏健康区已有(同一份 WS ready)。 */}
        </div>
        <div className="flex items-center gap-2 flex-none ss-meta">
          {/* ⚠️ S-G:五态里只有 **推演中 / 出错** 上屏 —— 就绪/连接中/内部推进中
              是常态或由别处表达(连接态在 composer 的连接行;内部在跑 V2 的
              「项目此刻」行会接)。常态不上屏,出事才出声。
              ⚠️ 这一盏灯说的是**说话对象那个项目**的甲方通道(见文件头那条纪律)。 */}
          {(surface === "streaming" || surface === "error") && (
            <SurfaceStatusIndicator status={surface} />
          )}
          {/* 中断按钮的可见性跟「**能不能停**」走,不跟输入框的可用性走 ——
              否则「内部在跑」时既解除了输入框禁用、又撤掉了唯一的中断入口
              (Esc 那条路要求输入框处于禁用态,见 ChatComposer)。

              ⚠️ **判据是 `interruptAvailableOf`**(本地在飞 **或** 服务端说在跑),
              不是「本地有没有在飞的轮」—— 后者让刷新之后的中断入口凭空消失。
              ⚠️ **服务端那份是快照**:它可能已经过期(那一轮早就结束了)。所以点下去
              之后服务端会幂等地忽略它(`onInterrupt` 那条日志写着「没有正在跑的回合」),
              而下一轮 `refreshRunning()` 会把灯与按钮一起收回。 */}
          {interruptible && (
            <button
              className="sansheng-button"
              style={{ padding: "2px 8px", fontSize: 11 }}
              onClick={sendInterrupt}
              title={
                liveCount > 0
                  ? "中断这一轮(等价于 Esc)"
                  : "中断服务端还在跑的这一轮(本地没看到它)"
              }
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
            fontSize: 12,
          }}
          data-role="project-now"
        >
          {/* 看全部对话时,这条流里有好几个项目 —— 这一行说的是哪个项目,得先点名。 */}
          {filterId === null && (
            <span className="ss-meta" data-role="project-now-scope">
              {scopeProject?.name}
            </span>
          )}
          {nowLine.unreadable ? (
            <span className="ss-meta">
              运行态读不到
              {scopeProjectId !== null && (
                <>
                  {"　"}
                  <a
                    href={toHash(projectLocation(scopeProjectId))}
                    style={{ color: "var(--cyan)", textDecoration: "underline dotted" }}
                  >
                    看详情
                  </a>
                </>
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

      {/* ⚠️ **上下文刚换过时的那一句解释**(2026-10-06 真机事故的修复)。
          接待会话里立项 → 服务端把消息整体迁进新项目 → 说话的对象切过去。
          迁移是对的,但**切换必须有解释**:否则用户经历的是「我发了句话、
          等了很久、界面变了、我的话不知道去哪了」。
          它不是一条平台记录(库里不该为界面提示多写一行),所以是前端状态。 */}
      {contextNotice !== null && (
        <div
          className="flex-none"
          style={{
            padding: "6px 16px", fontSize: 11, lineHeight: "1.6",
            color: "var(--bone-dim)",
            background: "var(--ink-1)",
            borderBottom: "1px solid var(--ink-3)",
          }}
        >
          {contextNotice}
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
            padding: "6px 16px", fontSize: 11, lineHeight: "1.6",
            background: "var(--ink-1)", borderBottom: "1px solid var(--ink-3)",
          }}
        >
          连接已断开,正在重连… —— 这期间发不出去的消息与停止指令都不会生效
        </RedNote>
      )}
      {/*
        ⚠️ **「没发出去」必须看得见** —— 用户那句话还稳稳地停在屏幕上(除非它压根
        没上屏),而服务端一条也没收到。静默它 = 用户以为消息到了。
        `send_unconfirmed`(2026-12-05):那句话乐观上屏了,但**送达回执一直没来**
        (15 秒)—— 回执丢了之后未必再有重取,不说的话那一句会一直挂在流里,
        看起来像已经发出去了。两种都在这一行说。
      */}
      {transportError !== null &&
        (transportError.code === "socket_disconnected" || transportError.code === "send_unconfirmed") && (
          <RedNote
            className="flex-none"
            style={{
              padding: "6px 16px", fontSize: 11, lineHeight: "1.6",
              background: "var(--ink-1)", borderBottom: "1px solid var(--ink-3)",
            }}
            data-role="send-failed"
          >
            {transportError.message}
          </RedNote>
        )}

      {/*
        036(2026-11-22):「已排队」那一行 —— 甲方在收件人正跑回合时说了话,
        服务端落库排队(不再拒收)。消息本体就在上面那条流里;这一行说的是
        **它之外的另一件事**:「他现在顾不上,这句话会在他下一轮带上」。
        只在当前这条线上显示;那条线的回合收口(agent_end)即过期。
      */}
      {queuedNote !== null && queuedNote.sessionId === sessionId && (
        <div
          className="flex-none"
          style={{
            padding: "4px 16px", fontSize: 11, lineHeight: "1.6",
            color: "var(--bone-dim)",
            borderTop: "1px solid var(--ink-3)",
          }}
        >
          这句话已排队 —— 他这一轮结束就会带上,不会丢。
        </div>
      )}

      {/*
        补话(2026-11-25):「已补进当前这一轮」那一行 —— 与上面「已排队」互斥
        (服务端一句话只报其中一种),过期点相同。它说的是这句话**不用等下一轮**。
      */}
      {steeredNote !== null && steeredNote.sessionId === sessionId && (
        <div
          className="flex-none"
          style={{
            padding: "4px 16px", fontSize: 11, lineHeight: "1.6",
            color: "var(--bone-dim)",
            borderTop: "1px solid var(--ink-3)",
          }}
        >
          这句话已经补进当前这一轮 —— 他做完手上的事就能看到。
        </div>
      )}

      <MessageList facts={facts} filter={filterId} />

      {/* V2 行动区:四个「等你动作」状态点钉在输入区上方 —— 位置恒定,
          不随对话滚动漂移(v5 流内卡的病);零待办整区消失。2026-12-05 起跨项目。 */}
      <ActionRail
        actions={actions}
        unavailable={cardsUnavailable}
        plans={plans}
        showProject={filterId === null}
      />

      {/* 「发给谁」—— 看全部对话时可以选;地址点名了项目时锁定为它(见 chatTargetOf)。 */}
      <div className="flex-none flex items-center gap-2 px-4 ss-meta" data-role="bm-target" data-target-kind={target.kind}>
        <span>发给</span>
        {filterId !== null ? (
          <span className="ss-bm-target-name" style={{ color: "var(--bone)" }}>
            {scopeProject?.name ?? scopeTitle}
          </span>
        ) : (
          <>
            <select
              className="ss-bm-target-select"
              aria-label="发给谁"
              data-role="bm-target-select"
              value={target.kind === "project" ? target.projectId : ""}
              onChange={(e) => {
                const next = e.target.value;
                if (next === "") void startIntake();
                else void selectProject(next);
              }}
            >
              <option value="">不指定项目 · 谈新项目</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            {target.kind === "project" && (
              <button
                type="button"
                className="sansheng-button"
                style={{ padding: "1px 8px", fontSize: 11 }}
                onClick={() => props.onScope(target.projectId)}
                data-role="bm-target-focus"
              >
                只看这个项目
              </button>
            )}
          </>
        )}
      </div>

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
              : !hasContext
                ? targetPlaceholderOf(target)
                : !hasKey
                  ? "请先在「设置」配置 API Key"
                  : steerable
                    ? "他正在回答 —— 现在发的话会补进这一轮…"
                    : intakeActive
                      ? "说说你想做什么 —— 三生会和你对齐,谈拢后立项"
                      : "说点什么…"
        }
      />
    </section>
  );
}

/**
 * 「现在发不了」时输入框里写什么(纯函数,导出给测试)—— 四档各有各的原因,
 * 不许合成一句「先选上下文」:那一档在新形态里已经不存在(缺省就能说)。
 */
export function targetPlaceholderOf(target: ChatTarget): string {
  switch (target.kind) {
    case "undecided":
      return "项目列表还在加载…";
    case "switching":
      return "正在打开这个项目的对话…";
    case "missing":
      return "地址里的项目不在列表里 —— 点「看全部」";
    case "unreadable":
      return "项目列表读不到 —— 左栏里有原因";
    case "intake":
    case "project":
      return "说点什么…";
  }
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
      ? "甲方通道在跑(你发起的那一轮,或对你说的一条播报)—— 输入框先歇一会儿"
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
 * —— 那 3 分 50 秒里屏幕上只有用户自己的乐观上屏气泡,「推演中」四个字不动的。
 * 用户据此判断「被中断了、没人回应」。
 *
 * 而那 3 分 50 秒里系统**确实在干活**(开项目、拆解、读旧项目)。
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
    <span className="sansheng-text-mute" style={{ fontSize: 10 }} title="这一轮已经跑了多久">
      {text}
    </span>
  );
}
