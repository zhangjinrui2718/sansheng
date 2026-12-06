/**
 * Sansheng WebSocket client · 单连接、双向 JSON 协议
 *
 * 直接消费契约 `@shared/types/platform` 的 `ClientCommand` / `ServerEvent`。
 *
 * ── 2026-12-06(领域模型重构批 4):按对话发话 ───────────────────────
 * 协议只有一种发话形状:`send { conversationId, content }`(`null` = 新开一条)与
 * `interrupt { conversationId, channel }`。此前这里有两个按项目的便捷方法
 * (`sendToProject` / `interrupt(projectId…)`)—— 那是「对话是项目的附属品」那套模型的
 * 形状,批 3 起由服务端翻译过渡,这一批连同服务端那段翻译一起删。
 * **现在只有 `send(cmd)` 一个入口**,指令怎么拼只在对话域的 store 里写
 * (`stores/conversations.ts` 的 `sendMessage` / `sendInterrupt`)。
 *
 * ── 分派纪律 ────────────────────────────────────────────────────
 *
 * `on()` 的订阅者收**全部**事件(`stores/events.ts` 的 `applyEvent` 是唯一入口 ——
 * 一条连接上跑着**所有对话**的事件,按对话 / 按项目分派在那儿判);
 * `onProject(projectId, h)` 是给「只关心某个项目」的调用方的过滤,不在 store 里再写一遍。
 *
 * 无 `projectId` 的事件(`ready` / `pong` / `client_question` / `error?`)由
 * `eventProjectId()` 返回 null,`onProject` 一律不派发 —— 这是有意的:
 * 项目面板不该被别的项目的事件刷新。
 */
import {
  eventProjectId,
  type ClientCommand,
  type ServerEvent,
} from "@shared/types/platform";

type Handler = (e: ServerEvent) => void;

/**
 * **连接状态** —— 传输层的事实,不是界面状态。
 *
 * ⚠️ **它必须能被读到**,因为「连接断了」这件事此前**在整个界面上没有任何一处
 * 看得见**:WS 断了之后 `PlatformSocket` 只是自己按指数退避重连,而界面:
 *
 *   · 那盏灯照样写着「推演中」(它读的是服务端那份运行态 —— 而那份**可能过期**);
 *   · 输入框照样被禁用(它读的是**本地**那张轮表 —— 断线时那条 `agent_end`
 *     永远等不到,于是本地永远说「他在跑」)⇒ **输入框永久死锁**;
 *   · 「■ 中断」照样在(按下去的命令在非 OPEN 时被**静默丢弃**)⇒ **按了没反应**;
 *   · 发出去的消息照样**乐观上屏**然后被静默丢弃 ⇒ **用户以为消息到了**。
 *
 * ⇒ 「读不到 ≠ 没在跑」这条纪律在传输层也要有:**连接断了就是断了**,
 * 而界面必须**说这件事**(而不是装作一切正常)。
 */
export type SocketStatus = "connecting" | "open" | "closed";

export class PlatformSocket {
  private ws: WebSocket | null = null;
  private handlers = new Set<Handler>();
  private projectHandlers = new Map<string, Set<Handler>>();
  private statusHandlers = new Set<(s: SocketStatus) => void>();
  private status: SocketStatus = "connecting";
  private readonly url: string;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private explicitlyClosed = false;

  constructor(url = "/ws") {
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    this.url = `${proto}//${window.location.host}${url}`;
  }

  connect(): void {
    this.explicitlyClosed = false;
    this.openSocket();
  }

  /** 订阅连接状态。**立刻**回调一次当前状态;返回退订函数。 */
  onStatus(cb: (s: SocketStatus) => void): () => void {
    this.statusHandlers.add(cb);
    cb(this.status);
    return () => {
      this.statusHandlers.delete(cb);
    };
  }

  /** 此刻的连接状态。 */
  getStatus(): SocketStatus {
    return this.status;
  }

  private setStatus(s: SocketStatus): void {
    if (this.status === s) return;
    this.status = s;
    // ⚠️ 一个订阅者抛错**不许**拖垮别的订阅者(状态是给界面看的,不是关键路径)。
    this.statusHandlers.forEach((h) => {
      try {
        h(s);
      } catch {
        /* 忽略 */
      }
    });
  }

  private openSocket(): void {
    const ws = new WebSocket(this.url);
    this.ws = ws;
    this.setStatus("connecting");
    ws.onopen = () => {
      this.reconnectAttempts = 0;
      this.setStatus("open");
    };
    ws.onmessage = (ev) => {
      let data: ServerEvent;
      try {
        data = JSON.parse(String(ev.data)) as ServerEvent;
      } catch {
        return; // 坏帧丢弃,不断连接
      }
      this.handlers.forEach((h) => h(data));
      const pid = eventProjectId(data);
      if (pid !== null) {
        const set = this.projectHandlers.get(pid);
        if (set) set.forEach((h) => h(data));
      }
    };
    ws.onclose = () => {
      // ⚠️ **先报状态,再看是不是主动关的** —— 主动关也是「连接没了」。
      this.setStatus("closed");
      if (this.explicitlyClosed) return;
      const delay = Math.min(1000 * 2 ** this.reconnectAttempts, 8000);
      this.reconnectAttempts++;
      this.reconnectTimer = setTimeout(() => this.openSocket(), delay);
    };
    ws.onerror = () => {
      try {
        ws.close();
      } catch {
        /* 关闭失败无需处理,onclose 会走重连 */
      }
    };
  }

  /**
   * 发一条命令。**返回它到底有没有发出去。**
   *
   * ⚠️ 此前它**静默丢弃**(连接不在 OPEN 时直接返回)⇒ 调用方以为消息到了,
   * 而服务端一条也没收到 —— 而乐观上屏已经让那句话**看起来发出去了**。
   * ⇒ 现在返回 `false`,由调用方**如实说「没发出去」**。
   */
  send(cmd: ClientCommand): boolean {
    const ws = this.ws;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(cmd));
      return true;
    }
    return false;
  }

  /** 经 WS 回答一个等甲方拍板的问题(与 HTTP POST answer 等价,前端统一走 HTTP)。 */
  answerClientQuestion(questionId: string, answer: string): void {
    this.send({ type: "answer_client_question", questionId, answer });
  }

  ping(): void {
    this.send({ type: "ping" });
  }

  /** 订阅全部事件。返回退订函数。 */
  on(h: Handler): () => void {
    this.handlers.add(h);
    return () => this.handlers.delete(h);
  }

  /** 只订阅某个项目的事件。返回退订函数。 */
  onProject(projectId: string, h: Handler): () => void {
    let set = this.projectHandlers.get(projectId);
    if (!set) {
      set = new Set();
      this.projectHandlers.set(projectId, set);
    }
    set.add(h);
    return () => {
      const cur = this.projectHandlers.get(projectId);
      if (!cur) return;
      cur.delete(h);
      if (cur.size === 0) this.projectHandlers.delete(projectId);
    };
  }

  close(): void {
    this.explicitlyClosed = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    try {
      this.ws?.close();
    } catch {
      /* 已关闭 */
    }
  }
}
