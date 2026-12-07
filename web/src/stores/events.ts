/**
 * 事件分派 + 断线后的对账(领域模型重构批 4 · 2026-12-06)
 *
 * `stores/chat.ts` 拆成三域(连接 / 项目 / 对话)之后,**跨域的那一件事**没有家:
 * 一条 WS 事件会同时动三处(`message_end` 累用量 → 连接域;`agent_end` 推 revision → 项目域、
 * 收轮 → 对话域)。它不属于任何一个域,所以住在这里 —— 三个域**互不 import**,只有本文件 import 它们三个。
 *
 * ── 一条纪律:事件只是「有变更」的信号,真值回查后端 ────────────────
 *
 * `work_changed` / `client_question` 只带增量,store 不自己拼数据,只递增 revision。
 *
 * ── 相对旧 `applyEvent` 换了什么(只换键,判据一条条迁)────────────────
 *
 *   · 「是不是当前上下文」从「项目」换成**两条键**:消息类事件按**对话**(`sessionId`),
 *     项目级事件(提问 / 工作项 / 阻塞 / 停摆)按**当前这条对话挂的项目**。
 *     批 3 起没挂项目的对话各跑各的,按 `projectId === null` 认「都是没挂项目的对话」会把一条对话的
 *     收口算到另一条头上。
 *   · 收口(`agent_end`)只把**当前这条对话**的轮落进 `turns`;别的对话的轮收口即出表
 *     (它们在历史里,打开时由 REST 交出已落库的那一份),只推一下 `conversationsRevision`。
 *
 * ⚠️ **三个域都不许 import 本文件**(`lib/appSocket.ts` 与测试直接调 `applyEvent`)——
 * 否则「只有这一处 import 三个域」就不成立了。
 */
import {
  eventProjectId,
  type ServerEvent,
} from "@shared/types/platform";
import { invalidateHarnessCache, staleTurnIds, turnMayReachClient } from "../lib/data";
import { useConnectionStore } from "./connection";
import { useProjectsStore } from "./projects";
import {
  activeProjectIdOf,
  clearDraftReceipt,
  clearReceiptTimer,
  inFlightTurns,
  liveTurnsOfContext,
  mergeStreamTurns,
  newTurn,
  originOfMessageStart,
  sessionOfEvent,
  withTurn,
  type Turn,
} from "./conversations";
import { useConversationsStore } from "./conversations";

/**
 * 这条事件说的是**哪条对话**。每条消息类事件进门先读一次(`sessionOfEvent`:缺 `sessionId` 就抛)——
 * 后面的判据全靠它,漏填不许静默当成「同一条对话」。
 */
function sessionOf(e: { sessionId?: unknown }): string {
  return sessionOfEvent(e);
}

/** 历史该重拉了(别的对话里来了消息 / 收口 / 立项)。 */
function bumpConversations(): void {
  useConversationsStore.setState((s) => ({ conversationsRevision: s.conversationsRevision + 1 }));
}

/**
 * 这条事件说的是不是**当前打开的这条对话所属的项目** —— 运行态那两位 revision 的闸门。
 * 没挂项目的对话之间分不开(`projectId` 都是 `null`),所以消息类事件不走这里,走 `sessionId`。
 */
function projectIsActive(projectId: string | null): boolean {
  return projectId === activeProjectIdOf(useConversationsStore.getState());
}

/** 运行态「去查一下」:只推当前这条对话所属项目的(别的项目的回合不该让这一屏重拉)。 */
function bumpActivity(projectId: string | null): void {
  useProjectsStore.setState((s) => ({
    activityRevision: projectIsActive(projectId) ? s.activityRevision + 1 : s.activityRevision,
  }));
}

/** WS 事件的唯一入口(`lib/appSocket.ts` 把每一条帧交给它;测试直接调)。 */
export function applyEvent(e: ServerEvent): void {
  switch (e.type) {
    case "ready": {
      useConnectionStore.setState({ modelId: e.modelId, provider: e.provider });
      useConversationsStore.setState({ status: "idle", error: null });
      // ⚠️ `ready` 是「刚连上/刚重连上」那一刻 —— WS **没有回放**。不补问一次运行态,
      // 断线期间开始、到现在还在跑的那一轮在屏幕上就是「就绪」(真机:刷新 / 切页)。
      void useConversationsStore.getState().refreshRunning();
      return;
    }
    case "pong":
      return;

    case "message_start": {
      // ── 甲方那条:sendMessage 里已乐观上屏(或草稿的第一句),server 的回显只用来「认领 / 补出轮」──
      if (e.role === "user") {
        const session = sessionOf(e);
        const s = useConversationsStore.getState();
        // 新对话的第一句:服务端**跟着这句话建了行**,把新对话的 id 带回来了 ⇒ 这条草稿落成它。
        // (地址随后由 App 跟上 —— store 是「打开的是哪一条」的唯一真相。)
        if (s.awaitingId && s.conversationId === null) {
          clearDraftReceipt();
          useConversationsStore.setState({
            conversationId: session,
            draft: false,
            awaitingId: false,
            // 地址要跟上来(`?conversation=new` ⇒ `?conversation=<id>`)—— 由 App 那一处同步。
            draftAdoptedId: session,
            meta: { kind: "open", projectId: e.projectId, archivedAt: null },
          });
          void useConversationsStore.getState().refreshRunning();
          void useConversationsStore.getState().loadConversations();
        } else if (session !== s.conversationId) {
          // 别的对话里的一句话(别的页签发的)⇒ 那一条的历史要刷新;这条不动
          bumpConversations();
          return;
        }
        // ⚠️ **必须记住这个 id 再处理正文** —— 否则紧随其后的用户 delta 会被误建成助手轮。
        // **用户消息不建(助手)轮** —— 它不该出现在 `inFlight` 里。
        useConversationsStore.setState({ lastUserEchoId: e.messageId });
        const sent = useConversationsStore.getState().lastUserSend;
        if (sent === null) {
          // 本页签没有这一句的发送记录 ⇒ 是别的页签发的:增量取回把它带进来。
          void useConversationsStore.getState().loadConversation();
          return;
        }
        // `lastUserSend` 用完即清:一句发送对应一条回执(留着会拿上一句的原文去补别的页签那一行)。
        useConversationsStore.setState({ lastUserSend: null });
        const held = useConversationsStore.getState().turns;
        const pending = sent.optimistic ? held.find((t) => t.optimistic === true) : undefined;
        if (pending === undefined) {
          // 没乐观上屏的(草稿的第一句没有 id 可标;或回执超时先一步把乐观轮撤了)
          //   ⇒ 靠这条回显**补出轮来**。正文用发送时记下的原文(回显不带正文),不编一个。
          if (held.some((t) => t.id === e.messageId)) return;
          const t = newTurn(e.messageId, "user", null, e.projectId, originOfMessageStart(e), session);
          useConversationsStore.setState((st) => ({
            turns: mergeStreamTurns(
              [{ ...t, blocks: [{ kind: "text", text: sent.text }], localAt: Date.now() }], st.turns,
            ),
          }));
          return;
        }
        // 乐观上屏过的 ⇒ 把那条轮的 id 换成服务端给的真 id(REST 从此认得它)。
        clearReceiptTimer(pending.id);
        useConversationsStore.setState((st) => {
          const rest = st.turns.filter((x) => x !== pending);
          // 流里已经有这个真 id(增量取回抢在回显前面把它带回来了)⇒ 只去掉乐观那一份。
          return {
            turns: rest.some((x) => x.id === e.messageId)
              ? rest
              : mergeStreamTurns(
                  [{ ...pending, id: e.messageId, sessionId: session, optimistic: undefined }], rest,
                ),
          };
        });
        return;
      }
      // ── 助手那条:建轮的唯一入口之一(另一个是 tool_start)。`agentId` / 坐标 / `origin` 在建轮那一刻定盘 ──
      const origin = originOfMessageStart(e);
      const session = sessionOf(e);
      const turn: Turn = {
        ...newTurn(e.messageId, "assistant", e.agentId, e.projectId, origin, session),
        isStreaming: true,
      };
      const active = session === useConversationsStore.getState().conversationId;
      useConversationsStore.setState((s) => ({
        ...withTurn(s, turn),
        // 「有人在跑」要**立刻**反映到运行态上:建轮这一刻正是它从「空闲」变「在跑」的时刻。
        ...(active ? { status: "streaming", error: null } : {}),
      }));
      // 一条**本页签没见过的对话**正在说话(多半是刚开的交付对话):它的那一行此刻才存在
      // (标题只有服务端算得出)⇒ 让左栏重拉一次把它补上。已认识的对话不重拉(收口时再刷)。
      // ⚠️ 纯内部的轮**不触发**:它不上甲方屏,历史列表里不会有因为它才有的行
      // (一次排空里内部回合连着来,每个都重拉一次列表是一场请求风暴)。
      if (
        turnMayReachClient(turn) &&
        !useConversationsStore.getState().conversations.some((c) => c.id === session)
      ) {
        bumpConversations();
      }
      bumpActivity(e.projectId);
      return;
    }
    case "delta": {
      // ① 已知是 server 对用户消息的回显 —— 乐观上屏时显示过了,不能再建一条。
      if (e.messageId === useConversationsStore.getState().lastUserEchoId) return;
      // ② **按 messageId 认领**。找不到就意味着没人宣布过这条消息 —— 不猜角色,丢一个 delta 最多少几个字。
      const cur = useConversationsStore.getState().inFlight[e.messageId];
      if (!cur) return;
      const blocks = [...cur.blocks];
      const last = blocks[blocks.length - 1];
      if (last && last.kind === "text") blocks[blocks.length - 1] = { kind: "text", text: last.text + e.text };
      else blocks.push({ kind: "text", text: e.text });
      const active = cur.sessionId === useConversationsStore.getState().conversationId;
      // (先验 `sessionId` 在 —— 这条事件的判据全靠它,缺了就抛。)
      sessionOf(e);
      useConversationsStore.setState((s) => ({
        ...withTurn(s, { ...cur, blocks, isStreaming: true }),
        ...(active ? { status: "streaming" } : {}),
      }));
      return;
    }
    case "thinking_delta": {
      // 推理与正文是两条流,永不混流(契约注释里的 7-I 现场)。
      // ⚠️ **与 delta 分支逐字平行、但不合并成一个函数**:两条流的判据一旦被「抽公共」抽错
      // (比如把 kind 当成参数传),7-I 就会回来 —— 那次是 1853 字符内部推理被当成正式回复展示给甲方。
      if (e.messageId === useConversationsStore.getState().lastUserEchoId) return;
      const cur = useConversationsStore.getState().inFlight[e.messageId];
      if (!cur) return;
      const blocks = [...cur.blocks];
      const last = blocks[blocks.length - 1];
      if (last && last.kind === "thinking") {
        blocks[blocks.length - 1] = { kind: "thinking", text: last.text + e.text };
      } else {
        blocks.push({ kind: "thinking", text: e.text });
      }
      const active = cur.sessionId === useConversationsStore.getState().conversationId;
      // (先验 `sessionId` 在 —— 这条事件的判据全靠它,缺了就抛。)
      sessionOf(e);
      useConversationsStore.setState((s) => ({
        ...withTurn(s, { ...cur, blocks, isStreaming: true }),
        ...(active ? { status: "streaming" } : {}),
      }));
      return;
    }
    case "tool_start": {
      // `tool_start` **自己也能建轮**。已有该 messageId 的轮时**不覆盖身份**(身份在建轮那一刻就定了,
      // 坐标与 `origin` 同理)。由它从头建出来的轮只能拿到 `{source:"unknown"}` —— 这个封套上没有那两维。
      const st = useConversationsStore.getState();
      const t =
        st.inFlight[e.messageId] ??
        newTurn(e.messageId, "assistant", e.agentId, e.projectId, { source: "unknown" }, sessionOf(e));
      useConversationsStore.setState((s) => ({
        ...withTurn(s, { ...t, blocks: [...t.blocks, { kind: "tool", tool: e.tool }] }),
      }));
      // 「他最后一次动手是什么工具」在运行态里要显示 —— 工具一开始就刷,不等回合结束。
      bumpActivity(e.projectId);
      return;
    }
    case "tool_end": {
      // ① 轨迹回查的敲门砖 —— **先敲**:下面找不到那一轮就 `return` 了,而「他做了什么」读的是库里的行
      //    (服务端先落库、后广播这一条),它不依赖本地轮表里有没有这一轮。
      // (先验 `sessionId` 在 —— 这条事件的判据全靠它,缺了就抛。)
      sessionOf(e);
      useProjectsStore.setState((s) => ({
        turnLogRevision: projectIsActive(e.projectId) ? s.turnLogRevision + 1 : s.turnLogRevision,
      }));
      // ② 只更新**它自己那个 messageId** 的那一轮里的那张工具卡。找不到就丢。
      const cur = useConversationsStore.getState().inFlight[e.messageId];
      if (!cur) return;
      const blocks = cur.blocks.map((b) =>
        b.kind === "tool" && b.tool.id === e.tool.id ? ({ kind: "tool" as const, tool: e.tool }) : b,
      );
      useConversationsStore.setState((s) => ({ ...withTurn(s, { ...cur, blocks }) }));
      return;
    }
    case "message_end": {
      // **只收口它自己那一轮**。① 找不到 → 丢;② **收口 ≠ 移出轮表** —— 同一回合后面还可能有它的迟到 delta。
      // (先验 `sessionId` 在 —— 这条事件的判据全靠它,缺了就抛。)
      sessionOf(e);
      const cur = useConversationsStore.getState().inFlight[e.messageId];
      if (!cur) return;
      const usage = e.usage;
      useConversationsStore.setState((s) => ({
        ...withTurn(s, { ...cur, isStreaming: false, usage: usage ?? cur.usage }),
      }));
      // ▸ 这一屏可见轮的用量反馈(F1:`message_end` 只累计轮表里还有它的那轮)
      useConnectionStore.setState((s) => ({
        currentUsage: {
          input: s.currentUsage.input + (usage?.input ?? 0),
          output: s.currentUsage.output + (usage?.output ?? 0),
        },
      }));
      return;
    }
    case "agent_end": {
      // 收尾**按对话**:只动这条对话的在飞轮(见文件头)。轮按开始顺序收口。
      const st = useConversationsStore.getState();
      const session = sessionOf(e);
      const active = st.conversationId;
      const mine = inFlightTurns(st).filter((t) => t.sessionId === session);
      const flushed = new Set(mine.map((t) => t.id));
      const rest = {
        inFlight: Object.fromEntries(
          Object.entries(st.inFlight).filter(([id]) => !flushed.has(id)),
        ),
        inFlightOrder: st.inFlightOrder.filter((id) => !flushed.has(id)),
      };
      const stillLive = inFlightTurns(rest);
      // 落进消息的是其中**可能上甲方通道**的那些(超集判据 `turnMayReachClient`;判据仍在 `channelOf` 一处)。
      // 纯内部的轮收口即出表。消息里已经有同一条 id(增量取回抢在收口前面)⇒ 留已落库那一份。
      const settledAt = Date.now();
      const settled = mine
        .map((t) => ({ ...t, endedAt: settledAt, isStreaming: false }))
        .filter((t) => session === active && turnMayReachClient(t) && !st.turns.some((x) => x.id === t.id))
        .map((t) => ({ ...t, localAt: settledAt }));
      const isActive = session === active;
      useConversationsStore.setState((s) => ({
        turns: settled.length > 0 ? mergeStreamTurns(settled, s.turns) : s.turns,
        ...rest,
        ...(isActive
          ? {
              // ⚠️ 「他正忙着」那条拒收在回合收口时过期;别的错误**不许**在这里被清掉(失败现场要留着)。
              error: s.error?.code === "busy" ? null : s.error,
              // 排队 / 补话提示同一条「回合收口时过期」的纪律:那条对话上的回应回合结束了,
              // 「已排队」/「现在发的话会补进这一轮」就不再描述现在。
              queuedNote: s.queuedNote !== null && s.queuedNote.sessionId === session ? null : s.queuedNote,
              steeredNote: s.steeredNote !== null && s.steeredNote.sessionId === session ? null : s.steeredNote,
              status: stillLive.some((t) => t.sessionId === active) ? "streaming" : "idle",
            }
          : {}),
        // 兼容指针只在它指向的轮真的被收口时交接:交接给还活着的那一轮(没有才 null)。
        currentTurn: stillLive.length > 0 ? (stillLive[stillLive.length - 1] ?? null) : null,
      }));
      // 它那一行(最后一条 / 未读)该刷新了 —— 哪条对话都一样;列表由左栏按这一位重拉。
      bumpConversations();
      // 一轮结束 = 工作项 / 工件大概率被改过 —— 让页面回查。(两个 revision 无条件推:排空器改的可能是别的项目)
      useProjectsStore.setState((s) => ({
        projectRevision: s.projectRevision + 1,
        projectsRevision: s.projectsRevision + 1,
      }));
      bumpActivity(e.projectId);
      // ⚠️ 一轮收口之后补问一次运行态:`remoteRunning` 是快照,而排空器可能立刻接上下一个角色 ——
      // 只在入口问一次会让「上一轮开始时问的那份」一直挂着(灯该灭的时候不灭)。**重问而不是清空**。
      if (isActive) void useConversationsStore.getState().refreshRunning();
      return;
    }

    case "project_opened": {
      // ⚠️ **工具面带上下文**:立项阶段与项目内同一角色的工具面不一样,而 harness 缓存是标签页级的 ⇒ 失效。
      invalidateHarnessCache();
      useProjectsStore.setState((s) => ({ projectsRevision: s.projectsRevision + 1 }));
      bumpConversations();
      const st = useConversationsStore.getState();
      // 这条对话**就是**新项目的项目对话(没挂项目的对话里立项 ⇒ 它自己变了类别,消息一条没搬):
      // 界面变了这件事必须有解释(2026-10-06 真机事故的那一半),但人不用被切走。
      if (st.conversationId !== null && e.conversationId === st.conversationId) {
        useConversationsStore.setState({
          meta: { kind: "project", projectId: e.projectId, archivedAt: null },
          remoteRunning: null,
          contextNotice: { text: `已立项「${e.name}」—— 这段对话从现在起是这个项目的对话。`, conversationId: null },
        });
        void useConversationsStore.getState().refreshRunning();
      } else {
        // 在一条已经挂在项目里的对话里又立了一个 ⇒ 新项目另有它自己的对话:给一条去那里的链接,不把人拽走。
        useConversationsStore.setState({
          contextNotice: { text: `已立项「${e.name}」。`, conversationId: e.conversationId },
        });
      }
      return;
    }

    case "usage_recorded": {
      // Σ 本次连接以来看到的合计(F1)。事件会丢,库不会 —— 权威值在项目页「成本」段。
      const u = e.usage;
      useConnectionStore.setState((s) => ({
        totalUsage: { input: s.totalUsage.input + u.input, output: s.totalUsage.output + u.output },
      }));
      return;
    }

    case "client_question":
    case "client_question_answered":
    case "work_changed":
    case "blocker_changed": {
      // 两个戳分开:别的项目来了一个问题 → 左栏徽标该动,但当前项目的详情不该重拉。
      const pid = eventProjectId(e);
      useProjectsStore.setState((s) => ({
        projectsRevision: s.projectsRevision + 1,
        projectRevision: s.projectRevision + (pid === null || projectIsActive(pid) ? 1 : 0),
        // `work_changed` 会改变「他手上正在做的事」,所以运行态也要刷
        activityRevision: pid === null || projectIsActive(pid) ? s.activityRevision + 1 : s.activityRevision,
      }));
      return;
    }

    case "overdue_asks": {
      // 改变的是「内部协作」那份列表,不动运行态 —— 谁在跑与超时无关。
      useProjectsStore.setState((s) => ({
        projectsRevision: s.projectsRevision + 1,
        projectRevision: s.projectRevision + (projectIsActive(e.projectId) ? 1 : 0),
      }));
      return;
    }

    case "message_queued":
    case "message_steered": {
      // 只记**当前这条对话**的(别的对话排队不该在这里冒一行);过期点在 `agent_end`。
      const st = useConversationsStore.getState();
      const session = sessionOf(e);
      if (st.conversationId === null || session !== st.conversationId) return;
      const note = { projectId: e.projectId, sessionId: session, messageId: e.messageId };
      useConversationsStore.setState((s) =>
        e.type === "message_queued"
          ? { queuedNote: note }
          : {
              // 两者互斥:补进去了就不是排队。
              queuedNote: s.queuedNote !== null && s.queuedNote.messageId === e.messageId ? null : s.queuedNote,
              steeredNote: note,
            },
      );
      return;
    }

    case "error": {
      const st = useConversationsStore.getState();
      // 与哪条对话有关:带了 `conversationId` 就按它;只带 `projectId` 的(项目级错误)按当前对话挂的项目对。
      // 别的对话的错误不该把这一条刷成错误态。
      if (
        e.conversationId != null
          ? e.conversationId !== st.conversationId
          : e.projectId !== undefined && e.projectId !== activeProjectIdOf(st)
      ) {
        return;
      }
      // ⚠️ `busy` 不是故障,是「他正在跑」这条事实:顶灯不许变红,走「推演中」那一档;并把它记成运行态证据
      // (界面因此必须真的有那个中断入口)。
      if (e.error.code === "busy") {
        useConversationsStore.setState((s) => ({
          status: "streaming",
          error: e.error,
          remoteRunning: { client: true, internal: s.remoteRunning?.internal ?? false },
        }));
        return;
      }
      useConversationsStore.setState({ status: "error", error: e.error });
      return;
    }

    case "cascade_stopped": {
      // 排空器停下了 —— 不能当成普通 idle。服务端同时落了 system 会话消息;这里只推 revision 让它尽快上屏。
      const pid = eventProjectId(e);
      useProjectsStore.setState((s) => ({
        projectsRevision: s.projectsRevision + 1,
        projectRevision: s.projectRevision + (pid === null || projectIsActive(pid) ? 1 : 0),
        // 排空器**停下了**正是运行态最需要立刻显示的一件事
        activityRevision: pid === null || projectIsActive(pid) ? s.activityRevision + 1 : s.activityRevision,
      }));
      return;
    }
  }
}

/**
 * **重连之后对账** —— 断线期间发生的事,本地一条事件都没收到过(WS 没有回放)。
 *
 * 四件事:
 *   ① 重新问一次服务端那份运行态(灯与中断入口按事实收回);
 *   ② 把本地过期的那几轮收掉 —— 断线期间结束的那一轮,它的 `agent_end` 永远等不到 ⇒
 *      输入框**永久死锁**(它读的是本地那张表);
 *   ③ 那一轮的**最终正文**在库里 ⇒ 整页重取这条对话;历史也重拉(别的对话在断线期间动过);
 *   ④ 执行轨迹补齐:断线期间落库的轨迹行,本地一条 `tool_end` 都没收到过 ⇒ 敲一下 `turnLogRevision`。
 *
 * ⚠️ 判据在 `lib/data.ts` 的 `staleTurnIds`(纯函数),粒度与服务端忙闩一致:`(上下文, agent)`。
 * ⚠️ 读不到(`null`)⇒ 什么都不清(读不到的时候「清掉」就是在瞎猜)。
 */
export async function resyncAfterReconnect(): Promise<void> {
  // ④ 轨迹:排在最前面、不看 `/live` 读不读得到 —— 轨迹是库里的行,与运行态无关。
  useProjectsStore.setState((s) => ({ turnLogRevision: s.turnLogRevision + 1 }));
  const { inFlight, inFlightOrder, conversationId } = useConversationsStore.getState();
  const stale = new Set<string>();
  const runningAgentIds = await useConversationsStore.getState().refreshRunning();
  if (runningAgentIds !== null) {
    const local = inFlightTurns({ inFlight, inFlightOrder }).filter((t) => t.sessionId === conversationId);
    for (const id of staleTurnIds(local, runningAgentIds)) stale.add(id);
  }
  // 别的对话:轮表里也记着它们的在飞轮(切过去要能接上)⇒ 各问各的运行态;答不了的不清。
  const others = new Map<string, { id: string; projectId: string | null }>();
  for (const t of inFlightTurns({ inFlight, inFlightOrder })) {
    if (t.sessionId !== conversationId && !others.has(t.sessionId)) {
      others.set(t.sessionId, { id: t.sessionId, projectId: t.projectId });
    }
  }
  for (const target of others.values()) {
    try {
      const running = await liveTurnsOfContext(target);
      if (running === null) continue;
      const local = inFlightTurns({ inFlight, inFlightOrder }).filter((t) => t.sessionId === target.id);
      for (const id of staleTurnIds(local, new Set(running.map((t) => t.agentId)))) stale.add(id);
    } catch {
      // 读不到 ≠ 没在跑 —— 这一段不动
    }
  }
  if (stale.size > 0) {
    useConversationsStore.setState((s) => {
      const rest = {
        inFlight: Object.fromEntries(Object.entries(s.inFlight).filter(([id]) => !stale.has(id))),
        inFlightOrder: s.inFlightOrder.filter((id) => !stale.has(id)),
      };
      const stillLive = inFlightTurns(rest);
      const active = s.conversationId;
      return {
        ...rest,
        // 兼容指针只在它指向的轮真的被收掉时交接(与 `agent_end` 同一条纪律)
        currentTurn:
          s.currentTurn !== null && stale.has(s.currentTurn.id)
            ? (stillLive[stillLive.length - 1] ?? null)
            : s.currentTurn,
        status: stillLive.some((t) => t.sessionId === active)
          ? "streaming"
          : s.status === "streaming" ? "idle" : s.status,
      };
    });
  }
  const conv = useConversationsStore.getState();
  // ③ 整页重取:断线期间落库的行。
  if (conversationId !== null) void conv.loadConversation({ full: true });
  void conv.loadConversations();
  // 表态清单回查:断线期间的提问 / 裁决 / 工作项变更事件一条都没收到过 ⇒ 敲一下 `projectsRevision`。
  useProjectsStore.setState((s) => ({ projectsRevision: s.projectsRevision + 1 }));
}

/**
 * 「从不通到通」的那一下 ⇒ 对账。连接域只如实记传输层的状态(它不 import 别的域),
 * 这条跨域的规则住在这里:订着连接域的 `socketStatus`。
 */
useConnectionStore.subscribe((s, prev) => {
  if (s.socketStatus === "open" && prev.socketStatus !== "open") void resyncAfterReconnect();
});
