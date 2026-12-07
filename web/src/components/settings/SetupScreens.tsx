/**
 * 首启那一屏与「设置读不到」那一屏(2026-12-07,企业级打磨 P2)。
 *
 * 状态由 `entities/setup.ts` 的 `setupStateOf` 判,这里只管长什么样。
 * 两屏都是三件套:**是什么情况 / 一句为什么 / 一个动作** —— 没有第四句。
 */
import type { ReactNode } from "react";
import { Seal } from "@/components/brand/Seal";

function Centered({ children }: { children: ReactNode }) {
  return (
    <div className="h-full flex items-center justify-center p-6">
      <section
        className="rounded-lg overflow-hidden flex flex-col items-center justify-center"
        style={{
          minHeight: 0,
          background: "var(--surface)",
          border: "1px solid var(--surface-border)",
          maxWidth: 440,
          padding: "36px 32px",
        }}
      >
        <div className="flex flex-col items-center gap-3 text-center" style={{ width: "100%" }}>{children}</div>
      </section>
    </div>
  );
}

/** 还没接上模型:一条能用的条目都没有。 */
export function SetupHint({ onGo }: { onGo: () => void }) {
  return (
    <Centered>
      <span style={{ color: "var(--brand)" }}>
        <Seal size={40} />
      </span>
      <div style={{ color: "var(--text-1)", fontSize: "var(--text-body-lg)" }}>还没接上模型</div>
      <p style={{ color: "var(--text-2)", fontSize: "var(--text-body)", lineHeight: 1.7 }}>
        三生靠大模型干活。到设置里填一家的密钥,填好就能开始。
      </p>
      <button className="sansheng-button sansheng-button-primary" style={{ marginTop: 4 }} onClick={onGo}>
        去设置
      </button>
    </Centered>
  );
}

/** 设置读失败:如实说读不到,给一个重试 —— 不许把它说成「没配」。 */
export function SetupUnreadable({ reason, onRetry }: { reason: string; onRetry: () => void }) {
  return (
    <Centered>
      <span style={{ color: "var(--danger)" }}>
        <Seal size={40} />
      </span>
      <div style={{ color: "var(--text-1)", fontSize: "var(--text-body-lg)" }}>设置读不到</div>
      <p style={{ color: "var(--text-2)", fontSize: "var(--text-body)", lineHeight: 1.7 }}>
        读设置文件时出了问题,所以现在还不能开始。
      </p>
      {/* 系统的原话(路径与原因):拿着它才知道去哪儿看 —— 等宽、次要色。 */}
      <p
        className="font-mono"
        style={{
          color: "var(--text-3)",
          fontSize: "var(--text-caption)",
          lineHeight: 1.6,
          wordBreak: "break-all",
          margin: 0,
        }}
      >
        {reason}
      </p>
      <button className="sansheng-button sansheng-button-primary" style={{ marginTop: 4 }} onClick={onRetry}>
        重试
      </button>
    </Centered>
  );
}
