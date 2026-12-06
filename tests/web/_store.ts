/**
 * web 测试里「把三域摆到某个现场」的公共夹具(领域模型重构批 4 · 2026-12-06)
 *
 * `stores/chat.ts` 拆成三域(`connection` / `projects` / `conversations`)之后,原来一句
 * `useChatStore.setState({ projectId: "p1" })` 摆的现场现在横跨三个 store:
 *
 *   · **「当前项目」没有了** —— 一条事件说的是不是「当前上下文」,由**打开的那条对话**决定
 *     (`conversationId` + 它挂的项目 `meta.projectId`);消息类事件按对话(`sessionId`)认;
 *   · 四个 revision 在项目域(`stores/projects.ts`);用量在连接域(`stores/connection.ts`)。
 *
 * 这里一次摆好。**直接 `setState`,不走动作** —— 动作(`openConversation`)会顺手取数
 * (消息 / 运行态 / 标已读),而直测 `applyEvent` 的用例要的是一个不依赖 fetch 的现场
 * (与旧测试同一个办法)。
 *
 * 文件名不带 `.test.ts` ⇒ vitest 不收它(`include` 只收以 `.test.ts` 结尾的文件)。
 */
import type {
  ClientCommand,
  ConversationKind,
  ConversationLiveView,
  ConversationSummaryView,
  TurnTrigger,
} from "@shared/types/platform";
import type { PlatformSocket } from "../../web/src/lib/ws.js";
import { useConnectionStore } from "../../web/src/stores/connection.js";
import { INITIAL_STREAM, useConversationsStore } from "../../web/src/stores/conversations.js";
import { useProjectsStore } from "../../web/src/stores/projects.js";

/**
 * 三个域全部回到初值(每个用例开头调)。
 * ⚠️ `socketStatus` 回到 `"connecting"`(连接域的初值)而不是 `"open"` ——
 * 「从不通到通 ⇒ 对账」那条订阅只在**变成** open 的那一下触发,这里不能把它踩响。
 */
export function resetStores(): void {
  useConversationsStore.getState().reset();
  // 历史重拉的 revision 是只增的计数(`reset()` 不清它)—— 用例按「推了几格」断言,这里归零。
  useConversationsStore.setState({ conversationsRevision: 0 });
  useProjectsStore.setState({
    projects: [],
    projectsLoading: false,
    projectsFetched: false,
    error: null,
    projectRevision: 0,
    projectsRevision: 0,
    activityRevision: 0,
    turnLogRevision: 0,
  });
  // 退掉上一个用例挂的假 socket 的状态订阅(资源账,见 `attachSocket` 的注释)。
  useConnectionStore.getState().attachSocket(null);
  useConnectionStore.setState({
    modelId: null,
    provider: null,
    currentUsage: { input: 0, output: 0 },
    totalUsage: { input: 0, output: 0 },
  });
}

export interface FixtureConversation {
  /** 打开的那条对话;`null` = 新对话草稿(发出第一句才建行)。 */
  readonly id: string | null;
  /** 它挂的项目;省略 / `null` = 没挂项目。 */
  readonly projectId?: string | null;
  /**
   * 省略时按「挂了项目就是项目对话,没挂就是没挂项目的对话」推 ——
   * 这是夹具的省写,不是判据(判据在库里那一行的 `kind`)。
   */
  readonly kind?: ConversationKind;
  /** 服务端算好的标题;省略 = 还没读到(`undefined`),`null` = 如实说没有。 */
  readonly title?: string | null;
}

/**
 * 「此刻打开的是这条对话」—— 消息、在飞的轮、错误、提示全部清空(与 `openConversation`
 * 换一条对话时清的是同一组字段)。
 */
export function openFixtureConversation(c: FixtureConversation): void {
  const projectId = c.projectId ?? null;
  const kind: ConversationKind = c.kind ?? (projectId === null ? "open" : "project");
  const meta: NonNullable<ReturnType<typeof useConversationsStore.getState>["meta"]> =
    c.id === null
      ? { kind: "open", projectId: null, archivedAt: null }
      : { kind, projectId, archivedAt: null, ...(c.title === undefined ? {} : { title: c.title }) };
  useConversationsStore.setState({
    conversationId: c.id,
    draft: c.id === null,
    awaitingId: false,
    draftAdoptedId: null,
    contextDecided: true,
    meta,
    contextNotice: null,
    turns: [],
    // 草稿没有可取的东西:直接算「取回过、是空的」(与 `openConversation(null)` 同一个理由)
    stream: c.id === null ? { ...INITIAL_STREAM, loaded: true } : INITIAL_STREAM,
    inFlight: {},
    inFlightOrder: [],
    currentTurn: null,
    lastUserEchoId: null,
    lastUserSend: null,
    remoteRunning: null,
    status: "idle",
    error: null,
    queuedNote: null,
    steeredNote: null,
  });
}

/** 历史列表里的一行(左栏读它;`markActiveRead` / `openConversation` 按 id 找当前这条)。 */
export function fixtureConversationRow(
  o: {
    readonly id: string;
    readonly projectId?: string | null;
    readonly kind?: ConversationKind;
    readonly title?: string | null;
    readonly lastMessageAt?: number;
    readonly unread?: number;
    readonly archivedAt?: number | null;
  },
): ConversationSummaryView {
  const projectId = o.projectId ?? null;
  return {
    id: o.id,
    kind: o.kind ?? (projectId === null ? "open" : "project"),
    projectId,
    projectName: null,
    title: o.title === undefined ? `对话 ${o.id}` : o.title,
    deliverableArtifactId: null,
    createdAt: 1,
    archivedAt: o.archivedAt ?? null,
    lastMessageAt: o.lastMessageAt ?? 1,
    preview: null,
    unread: o.unread ?? 0,
  };
}

/** 假 socket:`send` 把命令记进 `sent` 并按 `delivered` 回话;不发真帧。 */
export interface FakeSocket extends PlatformSocket {
  /** 经 `send` 发出去的命令(按顺序)—— 断言发送形状用。 */
  readonly sent: ClientCommand[];
}

/**
 * 挂一个假 socket 到连接域(发命令只看 socket 在不在、`send` 的返回值)。
 * ⚠️ 它报的连接态是 `"connecting"`(连接域的初值),**不是** `"open"` —— 报 `open` 会踩响
 * 「从不通到通 ⇒ 对账」那条订阅(`stores/events.ts` 文件末尾),它会去取数,把调用次数的
 * 断言搅乱。要测连接态本身的用例自己摆 `socketStatus`(并自己承担那次对账的取数)。
 */
export function attachFakeSocket(delivered = true): FakeSocket {
  const sent: ClientCommand[] = [];
  const socket = {
    sent,
    send: (cmd: ClientCommand) => {
      sent.push(cmd);
      return delivered;
    },
    getStatus: () => "connecting",
    onStatus: () => () => undefined,
  } as unknown as FakeSocket;
  useConnectionStore.getState().attachSocket(socket);
  return socket;
}

export type LiveTurnFixture = {
  readonly agentId: string;
  readonly trigger: TurnTrigger;
};

/** `GET /api/conversations/:id/live` 的答话。`runtime: "unavailable"` = 读不到(不是「没人在跑」)。 */
export function conversationLive(
  turns: readonly LiveTurnFixture[],
  runtime: "host" | "unavailable" = "host",
): { live: ConversationLiveView } {
  return {
    live: {
      at: 1,
      runtime,
      runningTurns: turns.length,
      turns: turns.map((t) => ({ ...t, elapsedMs: 0 })),
    },
  };
}
