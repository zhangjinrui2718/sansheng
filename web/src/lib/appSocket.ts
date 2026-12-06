/**
 * Sansheng · App 级 WebSocket 单例
 *
 * 存在的理由(沿袭旧实现,机制没变):socket 生命周期必须与 App 相同,不能绑在
 * 某个路由组件的 useEffect 上 —— 否则切到「项目 / 记忆」页即断开,
 * 那些页上的回答按钮会把命令发进 null socket 并**静默 no-op**,流式输出也会中断。
 *
 * ── 2026-12-06(领域模型重构批 4):事件只有一个入口 ────────────────
 * 每一帧交给 `stores/events.ts` 的 `applyEvent`(跨域的那一件事住在那里:
 * 一条事件会同时动连接域 / 项目域 / 对话域),socket 本身交给**连接域**
 * (`stores/connection.ts` 的 `attachSocket` —— 它只记传输层状态;
 * 「从不通到通 ⇒ 对账」由 `stores/events.ts` 订着连接域来做)。
 */
import { PlatformSocket } from "./ws";
import { applyEvent } from "../stores/events";
import { useConnectionStore } from "../stores/connection";

let appSocket: PlatformSocket | null = null;

/** 初始化(幂等)App 级 socket 单例并接线。返回单例本身。 */
export function initAppSocket(): PlatformSocket {
  if (appSocket) return appSocket;
  const sock = new PlatformSocket("/ws");
  appSocket = sock;
  sock.on((e) => applyEvent(e));
  useConnectionStore.getState().attachSocket(sock);
  sock.connect();
  return sock;
}

/** 取当前单例;initAppSocket() 之前调用返回 null。 */
export function getAppSocket(): PlatformSocket | null {
  return appSocket;
}
