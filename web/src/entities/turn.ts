/**
 * 「一轮」的形状(领域模型重构批 4 · 2026-12-06)—— 纯类型,不 import React。
 *
 * 对话域的 store(`stores/conversations.ts`)、通道判据(`lib/data.ts` 的 `channelOf`)与
 * 表态判据(`entities/streamCards.ts`)都要这个形状。它此前住在 `stores/chat.ts` 里,
 * 于是**判据层为了一个类型去 import store** —— 类型住到判据层来,依赖方向才是单向的
 * (store 引判据,判据不引 store)。store 那边原样 re-export,消费面不用改 import。
 */
import type { MessageOrigin, WsToolInfo } from "@shared/types/platform";

export type Role = "user" | "assistant" | "system";

/** 一个 turn 内的逻辑块(思考 / 正文 / 工具卡)。MessageList / ToolCallCard / ThinkingBlock 只认它。 */
export type Block =
  | { kind: "thinking"; text: string }
  | { kind: "text"; text: string }
  | { kind: "tool"; tool: WsToolInfo };

/**
 * **这一轮是从哪个封套建出来的**(设计 1 §2.10 的通道分离,W2-④)。
 * 它就是契约里的 `MessageOrigin`(`shared/types/platform.ts`)—— 实时流
 * (`originOfMessageStart`)与刷新回填(`SessionMessageView.origin`)两条路产出**同一个形状**,
 * `channelOf` 只认它一个。
 */
export type TurnOrigin = MessageOrigin;

export interface Turn {
  /** = 后端那条消息的 `messageId`(轮表的键)。 */
  id: string;
  /**
   * 这一轮所属对话挂的项目;`null` = 没挂项目。取值域与 `message_start` 信封上的 `projectId`
   * 逐字同义 —— 一条 WS 连接上跑着**所有**对话的事件,轮必须自己记着坐标。
   */
  projectId: string | null;
  /**
   * 这一轮落在**哪条对话**上。**必填** —— 事件上的 `sessionId` 就是对话 id
   * (不是 `null`:null 在这里是「读不到」,不是「没有」)。
   */
  sessionId: string;
  role: Role;
  blocks: Block[];
  startedAt: number;
  endedAt?: number;
  usage?: { input: number; output: number };
  isStreaming?: boolean;
  /** 谁在说话。**`null` = 甲方** —— 与 `message_start.agentId` / `SessionMessageView.agentId` 同义。 */
  agentId: string | null;
  /** 这一轮是从哪个封套建出来的(见 `TurnOrigin`)。**建轮那一刻定盘**。 */
  origin: TurnOrigin;
  /**
   * **这一轮是乐观上屏出来的**。它的 id 是前端自己编的,REST 永远不会按 id 认领它;
   * 去留只由服务端的回显与回执超时决定。重取**不许**碰它 —— 抹掉就是「我说了话,它没了」。
   */
  optimistic?: true;
  /** **这一轮是本地产生的**(乐观上屏 / 回显补出来 / 收口 flush),值 = 产生那一刻的本地时间。 */
  localAt?: number;
}
