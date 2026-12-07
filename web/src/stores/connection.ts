/**
 * 连接域(领域模型重构批 4 · 2026-12-06 · store 拆三域之一)
 *
 * `stores/chat.ts` 此前是一个 2000 行的「神经中枢」:连接、项目、对话三样住在同一个 store 里,
 * 任何一个字段动一下,所有订阅它的组件都重渲染。批 4 借业务经理页重做(对话历史 + 单条对话)
 * 把它拆成三份,**各管一域、互不 import**:
 *
 *   · `stores/connection.ts`(本文件):socket、传输层的连接状态、服务端自报的模型、两桶用量;
 *   · `stores/projects.ts`:项目列表 + 四个「去查一下」的 revision + 写动作(回答 / 验收);
 *   · `stores/conversations.ts`:对话历史、此刻打开的那一条、它的消息与在飞的轮、发送 / 停止。
 *
 * 跨域的那一件事(WS 事件分派、断线重连后的对账)不在任何一个域里,在 `stores/events.ts`。
 *
 * ── 这一域里没有的东西(挪去哪了)──────────────────────────────────
 * `status`(就绪 / 推演中 / 出错)说的是**打开的那条对话此刻的状态**,不是连接 ——
 * 它在 `stores/conversations.ts`。这里只有传输层自己的三态(`SocketStatus`)。
 */
import { create } from "zustand";
import type { PlatformSocket, SocketStatus } from "../lib/ws";

export interface ConnectionState {
  socket: PlatformSocket | null;
  /**
   * **传输层的连接状态**(`lib/ws.ts` 的 `SocketStatus`)—— 「连接断了」这件事必须读得到:
   * 它同时毁掉三件事(输入框死锁、中断指令被丢、发出去的话被丢),界面必须照它说话。
   */
  socketStatus: SocketStatus;
  // ⚠️ 这里曾有 `modelId` / `provider` 两个「服务端在 ready 里自报的模型与供应商」——
  // 而 hub 那一帧发的一直是写死的 null(2026-12-07 删掉,连同那一帧里的三个占位字段)。
  // 「此刻用哪个模型」只有一个读面:`GET /api/health`(读当前设置)。
  /** ▸ 这一屏可见的轮的用量反馈(`message_end` 累计)。 */
  currentUsage: { input: number; output: number };
  /** Σ 本次连接以来看到的全部已见笔数(`usage_recorded` 累计;权威值在项目页「成本」段)。 */
  totalUsage: { input: number; output: number };
  attachSocket(socket: PlatformSocket | null): void;
  reset(): void;
}

/**
 * **当前那个 socket 的状态订阅** —— 换 socket 时要退掉上一次的那个。
 *
 * ⚠️ 它是**模块级**的而不是 store 的一个字段:它不是界面要读的事实
 * (界面读的是 `socketStatus`),而是「谁还订着」的资源账。
 */
let socketStatusUnsubscribe: (() => void) | null = null;

export const useConnectionStore = create<ConnectionState>((set) => ({
  socket: null,
  socketStatus: "connecting",
  currentUsage: { input: 0, output: 0 },
  totalUsage: { input: 0, output: 0 },

  attachSocket(socket) {
    // ⚠️ **退订上一次的那个订阅** —— 否则换 socket 时旧订阅还活着,
    // 它的回调会把状态写到已经不该被它写的 store 上。
    socketStatusUnsubscribe?.();
    socketStatusUnsubscribe = null;
    set({ socket });
    if (socket === null) {
      set({ socketStatus: "connecting" });
      return;
    }
    set({ socketStatus: socket.getStatus() });
    // 只把传输层的状态如实记下来。「从不通到通 ⇒ 对账」是跨域的事,住在 `stores/events.ts`
    // (文件末尾订着这一位)—— 这个域不 import 别的域。
    socketStatusUnsubscribe = socket.onStatus((st) => set({ socketStatus: st }));
  },

  reset() {
    set({ currentUsage: { input: 0, output: 0 } });
  },
}));
