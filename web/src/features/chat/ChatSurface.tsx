/**
 * 对话面板(旧 `ChatSurface`)
 *
 * ── 相对旧版改了什么 ────────────────────────────────────────────
 *
 *  1. **没有 kernel 了**:旧版头部有「内核卡住了 → ↻ 重置 Kernel」,打的是
 *     `POST /api/kernel/reset` —— 新契约里**没有这条路径**(平台没有 kernel 会话)。
 *     那个按钮已删除;头部改为显示**当前上下文**。
 *  2. **`/plan` 快捷指令删除**:计划概念已删(换成项目经理拆 works),再留一个
 *     `/plan` 前缀就是让用户去发一个不存在的命令。
 *  3. **没有项目也能说话了**(本批次):`ClientCommand.send.projectId` 可为 `null`,
 *     那表示**接待会话** —— 第一个项目之前那段,与你说话的是业务经理。
 *     上一版这里在「没选项目」时禁用输入区并提示「先在左栏选一个项目」,
 *     而用户当时**根本建不了项目**(只能撞上表单校验),于是整个系统在第一个项目
 *     之前是哑的。现在头部显示「接待 · 业务经理」,输入区照常可用。
 *  4. socket 仍由 App 级单例持有(lib/appSocket.ts),本组件只经 store 发命令。
 *  5. **「推演中」不再等于「输入框禁用」(bug A,2026-10-05)**:传输级的
 *     `ChatState.status` 是「有没有人在跑」——四个角色在同一个项目里背靠背地跑时
 *     (真机 01:11–01:29:pm → bm → pm → wk → wk → wk → qa → bm),内部角色的回合
 *     把它一直置成 `streaming`,而它们的发言在对话页**看不见**(A3 滤掉了),
 *     于是用户看到的是一个「推演中」且**永远发不出话**的输入框。
 *     现在运行态按**通道**派生(`lib/data.ts` 的 `channelActivityOf` /
 *     `surfaceStatusOf`):只有**甲方通道**(你发起的那一轮 / 播报)才禁用输入框;
 *     内部在跑只显示「内部推进中」+ 保留中断按钮。
 *  6. **W2-④(2026-10-06):判据的成分跟着 `channelOf` 变了,组件本身没换**。
 *     「甲方通道」不再是「面向甲方的角色」,而是「由用户触发在页面上展示的那条
 *     通道」——输入框禁用与屏幕上显示的东西因此仍然是**同一个判据**
 *     (`channelOf`),这正是 bug A 那次修好的一半,不许在这里另立一份。
 */
import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { inFlightTurns, useChatStore } from "@/stores/chat";
import { useSettingsStore, activeProviderOf } from "@/stores/settings";
import { MessageList } from "./MessageList";
import { ChatComposer } from "./ChatComposer";
import { Pill, RedNote } from "@/components/ui/primitives";
import { projectLocation } from "@/lib/entityMeta";
import { toHash } from "@/app/router";
import { actionItemsOf, cardsUnavailableOf, streamFactsOf } from "@/entities/streamCards";
import { ActionRail } from "./ActionRail";
import {
  channelActivityOf,
  channelContextOf,
  interruptAvailableOf,
  projectNowOf,
  remoteClaimsRunning,
  REMOTE_WATCH_INTERVAL_MS,
  surfaceStatusOf,
  useClientQuestions,
  useHarnessRoles,
  useProjectDetail,
  useProjectLive,
  useAgentsDirectory,
  useProjectMembers,
  useWorks,
  type SurfaceStatus,
} from "@/lib/data";

export function ChatSurface() {
  const [input, setInput] = useState("");
  const status = useChatStore((s) => s.status);
  // ⚠️ 选择器只取**引用稳定**的字段(与 MessageList 同一条):`inFlightTurns(s)`
  // 每次调用都返回新数组,直接当 selector 会让 useSyncExternalStore 每渲染都
  // 读到「新快照」。
  const inFlight = useChatStore((s) => s.inFlight);
  const inFlightOrder = useChatStore((s) => s.inFlightOrder);
  const projectId = useChatStore((s) => s.projectId);
  const intakeActive = useChatStore((s) => s.intakeActive);
  const projects = useChatStore((s) => s.projects);
  const sendMessage = useChatStore((s) => s.sendMessage);
  const sendInterrupt = useChatStore((s) => s.sendInterrupt);
  const startIntake = useChatStore((s) => s.startIntake);
  const settings = useSettingsStore((s) => s.settings);
  const hasKey = !!activeProviderOf(settings)?.hasApiKey;

  const project = projects.find((p) => p.id === projectId);
  // 有上下文可说话吗:项目内,或接待会话。两者都没有时(有项目但没选)才禁用。
  const hasContext = intakeActive || projectId !== null;

  /** 当前上下文。`null` = 接待会话(与 `Turn.projectId` 逐字同义,不是通配)。 */
  const contextKey = intakeActive ? null : projectId;
  const live = useMemo(
    () => inFlightTurns({ inFlight, inFlightOrder }),
    [inFlight, inFlightOrder],
  );

  // 「谁面向甲方」的两跳输入,与 `MessageList` **同两个来源**(成员表 + 角色能力面)
  // —— 判据是同一条 `channelOf`,不是这里另立一份。代价是一次重复的成员表请求
  // (两个组件各读一次 `/api/projects/:id/members`);`/api/harness` 有模块级缓存。
  //
  // ⚠️ **W2-④ 起它们的地位降级了**:`channelOf` 的主判据换成了
  // `Turn.origin`(这一轮为什么存在 / 这个封套是谁发的),
  // 角色两跳只在 `origin === {source:"unknown"}`(REST 回填出来的历史轮)时
  // 才被读到。**这里仍要传 `ctx`** —— 否则刷新一次,整段历史按 fail-closed
  // 全被滤掉,输入框的判据会与屏幕上的内容对不上(见 `lib/data.ts` 的说明)。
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
  // ⚠️ **两个维度都要给**(migration 024):`contextKey` 是「哪个项目」,
  // `sessionId` 是「这个项目里的哪条线」。只给前一个 ⇒ 一个项目下面所有线的
  // 消息混进同一个面板。
  const sessionId = useChatStore((s) => s.sessionId);
  /**
   * 页头上那个 `› 线名`。
   *
   * ⚠️ 必须**订阅** `sessionsByProject`,不能在 `useMemo` 里 `getState()` ——
   * 那不订阅:索引更新了(比如刚开了一条线)这个值不会重算,页头就停在旧名字上,
   * 而左栏已经变了 —— 两处读面给出不同答案。
   *
   * ⚠️ `null` 的含义要分清:**没选中任何线**(项目刚立项、还没有会话)与
   * 「有它但那条线没名字」—— 后者显示 `s.title ?? "对话"`。前者**什么都不显示**,
   * 而不是显示「对话」:那会把「还没到能选线的时候」说成「有一条线没起名」。
   */
  const sessionsByProject = useChatStore((s) => s.sessionsByProject);
  const currentLine = useMemo(() => {
    if (projectId === null || sessionId === null) return null;
    const hit = (sessionsByProject[projectId] ?? []).find((s) => s.id === sessionId);
    if (hit === undefined) return null;
    // ⚠️ S-G(2026-11-17):主对话不标线名 —— 常态不上屏;只有 thread(交付线 /
    // 自建线)才是真定位信息。
    if (hit.kind === "main") return null;
    return hit.title ?? "对话";
  }, [projectId, sessionId, sessionsByProject]);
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
  /** 「连接断了所以没发出去」那一类错误 —— 它**不是**回合的错,得单独说。 */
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
   * 甲方在业务经理回答期间**发不出话**;忙时排队(036)只有在刷新之后、或从别的
   * 对话线发话时才够得着。现在回答期间可以继续打字发送:发出去的话由服务端补进
   * 当前这一轮(补不了就排队,两条路都不会丢)。bug A 的纪律原样保留 ——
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
  // 数据两个来源都**不新增请求路径**:live 走 `useProjectLive` 慢轮询(5s),
  // 计数读左栏同一份 `store.projects`(WS 事件 bump `projectsRevision` 时它会重拉)。
  // 判据在 `lib/data.ts` 的 `projectNowOf`(零态 ⇒ null,整行不渲染;读不到 ⇒ 一行
  // 「运行态读不到」,不渲染成「没人干活」)。
  const liveNow = useProjectLive(projectId, { pollMs: 5000 });
  const nameOf = useCallback(
    (agentId: string) => agents.data.find((a) => a.id === agentId)?.displayName || agentId,
    [agents.data],
  );
  const nowLine = useMemo(() => {
    if (intakeActive || projectId === null || project === undefined || project === null) return null;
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
  }, [intakeActive, project, projectId, liveNow.data, liveNow.error, nameOf]);

  // ── v5(2026-11-20):表态卡进流 ────────────────────────────────────
  // 详情 + 提问台账 + 工作项清单三份取数实例的**唯一落点**(右栏收件箱退场后,
  // 「同一份数据一处写加载中、另一处写没有」的判据在这里继续成立:卡由
  // streamCardsOf 从这三份实例算出,渲染层不再自己拉)。计划卡的旧挂载点
  // (头部 band)退场 —— 它现在按锚定时刻长在流里,见 MessageList 的 cards。
  const detailState = useProjectDetail(projectId, { pollMs: 5000 });
  const questionsState = useClientQuestions();
  const worksState = useWorks(projectId);
  /** 表态卡只渲染在主对话线(kind='main')—— 判据见 entities/streamCards.ts 文件头。 */
  const isMainSession = useMemo(() => {
    if (intakeActive || projectId === null) return false;
    if (sessionId === null) return true; // 还没选线 ⇒ 还没有流,这个值此时不影响渲染
    const hit = (sessionsByProject[projectId] ?? []).find((s) => s.id === sessionId);
    return hit === undefined ? true : hit.kind === "main";
  }, [intakeActive, projectId, sessionId, sessionsByProject]);
  const streamInput = useMemo(
    () => ({
      projectId: intakeActive ? null : projectId,
      isMainSession,
      detail: {
        detail: detailState.detail,
        loading: detailState.loading,
        error: detailState.error,
      },
      questions: {
        data: questionsState.data,
        closedProjectQuestions: questionsState.closedProjectQuestions,
        answered: questionsState.answered,
        loading: questionsState.loading,
        error: questionsState.error,
      },
      works: { data: worksState.data, loading: worksState.loading, error: worksState.error },
      unconfirmedCount: project?.counts.unconfirmedWorks ?? 0,
    }),
    [intakeActive, projectId, isMainSession, detailState, questionsState, worksState, project],
  );
  // V2(2026-11-21):未完结表态 → 行动区(钉在输入区上方,判据 actionItemsOf);
  // 完结表态 → 流里原地塌缩(streamFactsOf)。同一份输入,不会两处说法漂移。
  const actions = useMemo(() => actionItemsOf(streamInput), [streamInput]);
  const facts = useMemo(() => streamFactsOf(streamInput), [streamInput]);
  const cardsUnavailable = cardsUnavailableOf({
    projectId: intakeActive ? null : projectId,
    detailError: detailState.error,
    questionsError: questionsState.error,
  });
  const planContext = useMemo(
    () =>
      intakeActive || projectId === null || project == null
        ? null
        : {
            projectId,
            goal: project.goal,
            acceptanceCriteria: project.acceptanceCriteria,
            works: { data: worksState.data, loading: worksState.loading, error: worksState.error },
            onConfirmed: () => void useChatStore.getState().loadProjects(),
          },
    [intakeActive, projectId, project, worksState],
  );

  return (
    <section className="sansheng-card overflow-hidden flex flex-col" style={{ minHeight: 0 }}>
      <div
        className="px-4 py-2 flex items-center justify-between flex-none"
        style={{ borderBottom: "1px solid var(--ink-3)" }}
      >
        <div className="flex items-center gap-2 min-w-0">
          <span style={{ fontSize: 13, color: "var(--bone)" }}>
            {intakeActive ? "接待" : project ? project.name : "未选项目"}
          </span>
          {/* R-B:项目页签退场后,这里是进「项目详情」的常驻入口 */}
          {!intakeActive && projectId !== null && (
            <a
              href="#/project"
              title="项目详情:最要紧的事 / 平台记录 / 成本 / 文件系统"
              style={{
                fontSize: 11, color: "var(--cyan)",
                textDecoration: "underline dotted", flex: "none",
              }}
            >
              详情
            </a>
          )}
          {/*
            当前在**哪条线**。⚠️ S-G(2026-11-17,减法):**主对话不再标线名** ——
            主对话是常态,标出来是常驻噪音;只有**交付线/自建线**(thread)才标,
            因为在 A 线和 B 线说的内容长得一样,那是真定位信息。页签删掉之后,
            左栏高亮与这里的线名是同一件事的两处读面,必须来自同一个 store 字段。
            标题可能是一份**交付物**的标题(后端读面兜底),所以不限于甲方起的名。
          */}
          {!intakeActive && currentLine !== null && (
            <>
              <span style={{ fontSize: 11, color: "var(--ink-3)" }}>›</span>
              <span
                className="truncate"
                style={{ fontSize: 12, color: "var(--bone-dim)", maxWidth: 260 }}
                title={currentLine}
              >
                {currentLine}
              </span>
            </>
          )}
          {intakeActive && (
            <>
              <Pill tone="jade" title="第一个项目之前的那段对话:对齐诉求,谈拢后立项">
                谈新项目
              </Pill>
              {/* 「重新谈」= 左栏 + 新建 的头部冗余入口。
                  ⚠️ 不是 /new 字面语义:接待消息已落库,这条按钮只重置前端视图
                  并回到接待入口 —— 不删除已落库的消息。如要真清空接待线,
                  那是后端新能力,需要单独决策。 */}
              <button
                type="button"
                className="sansheng-button flex-none"
                style={{ padding: "2px 8px", fontSize: 11 }}
                onClick={() => void startIntake()}
                title="回到接待入口 · 只重置视图,不删已落库的消息"
              >
                ↻ 重新谈
              </button>
            </>
          )}
          {/* ⚠️ S-G(2026-11-17,减法):项目状态 pill 与「供应商/模型」已从头部移除 ——
              前者与左栏状态点、项目页重复;后者顶栏健康区已有(同一份 WS ready)。 */}
        </div>
        <div className="flex items-center gap-2 flex-none ss-meta">
          {/* ⚠️ S-G:五态里只有 **推演中 / 出错** 上屏 —— 就绪/连接中/内部推进中
              是常态或由别处表达(连接态在 composer 的连接行;内部在跑 V2 的
              「项目此刻」行会接)。常态不上屏,出事才出声。 */}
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

      {/* ── v5:「计划」卡随表态卡一起进了流(按锚定时刻归并,见 MessageList 的
          cards prop);头部 band 挂载点退场。开关判据仍是服务端算好的计数
          (unconfirmedCount > 0 ⇒ streamCardsOf 发卡),确认之前一个 token 不花。 */}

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
          {nowLine.unreadable ? (
            <span className="ss-meta">
              运行态读不到
              {projectId !== null && (
                <>
                  {"　"}
                  <a
                    href={toHash(projectLocation(projectId))}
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

      {/* ⚠️ 原来这里有一整行 `<SessionPicker />`(对话线的横向页签)。它已移到
          左栏做成**二级目录**(见 `HistoryRail.tsx` 的文件头):横向页签在 9 条线
          时被压成「一个字一行」且右边几个按钮点不到,而左栏的纵向列表天然可滚动。
          「我在哪条线」现在由上面页头那个 `› 线名` 承担 —— 页签删掉后,左栏高亮
          与页头标题是同一件事的两处读面,必须来自同一个 store 字段。 */}

      {/* ⚠️ **上下文刚换过时的那一句解释**(2026-10-06 真机事故的修复)。
          接待会话里立项 → 服务端把消息整体迁进新项目 → 界面切过去。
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
      */}
      {transportError !== null && transportError.code === "socket_disconnected" && (
        <RedNote
          className="flex-none"
          style={{
            padding: "6px 16px", fontSize: 11, lineHeight: "1.6",
            background: "var(--ink-1)", borderBottom: "1px solid var(--ink-3)",
          }}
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

      <MessageList facts={facts} />

      {/* V2 行动区:四个「等你动作」状态点钉在输入区上方 —— 位置恒定,
          不随对话滚动漂移(v5 流内卡的病);零待办整区消失。 */}
      <ActionRail actions={actions} unavailable={cardsUnavailable} plan={planContext} />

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
                ? "先在左栏选一个项目,或点「+ 新建」开始聊"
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
