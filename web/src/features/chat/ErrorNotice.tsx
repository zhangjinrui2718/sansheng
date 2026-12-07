/**
 * 对话页的错误条(2026-12-07,企业级打磨 P2):**一句话说是什么事 + 平台做了什么 + 你该做什么**,
 * 一行一句;供应商原话与错误码是排查用的,默认折叠(「技术细节」)。
 *
 * 此前这里是「等宽字体的错误码 + 一整行 message」—— 供应商故障时那一行里夹着原话 JSON
 * 和重复的一句,甲方要读三样他不需要的东西才找到唯一有用的那句。怎么拆由
 * `entities/errorDisplay.ts` 判(纯函数),这里只管长什么样。
 */
import { Disclosure } from "@/components/ui/primitives";
import { errorDisplayOf, type ErrorLike } from "@/entities/errorDisplay";

export function ErrorNotice({ error }: { error: ErrorLike }) {
  // `busy` 不是故障,是「他正在跑,你那句没发出去」—— 用警示色,不用红色。
  const quiet = error.code === "busy";
  const view = errorDisplayOf(error);
  return (
    <div
      role={quiet ? "status" : "alert"}
      data-role="chat-error"
      data-code={error.code}
      className="rounded-md px-3 py-2"
      style={{
        background: quiet ? "var(--warn-soft)" : "var(--danger-soft)",
        border: `1px solid ${quiet ? "var(--warn)" : "var(--danger)"}`,
        fontSize: "var(--text-body)",
        lineHeight: "var(--text-body--line-height)",
      }}
    >
      <div style={{ color: quiet ? "var(--warn)" : "var(--danger)", fontWeight: 600 }}>{view.title}</div>
      {/* 平台做了什么:并成一行、次要色;你该做什么:单独一行、正文色。 */}
      {view.facts.length > 0 ? (
        <div style={{ color: "var(--text-2)", marginTop: 6 }}>
          {view.facts.join(" · ")}
        </div>
      ) : null}
      {view.nextStep !== null ? (
        <div style={{ color: "var(--text-1)", marginTop: 4 }}>{view.nextStep}</div>
      ) : null}
      {view.detail !== null ? (
        <div style={{ marginTop: 8 }}>
          <Disclosure summary="技术细节">
            <pre
              className="font-mono"
              style={{ margin: 0, whiteSpace: "pre-wrap", wordBreak: "break-all", fontSize: "var(--text-caption)", lineHeight: "var(--text-caption--line-height)" }}
            >
              {view.detail}
            </pre>
          </Disclosure>
        </div>
      ) : null}
    </div>
  );
}
