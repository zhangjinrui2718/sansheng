/**
 * 验收面板 —— 一件交付物的验收操作(复用件,V2)
 *
 * 被**两处**消费(动作只有一份实现):
 *   · 对话页行动区(features/chat/ActionRail)的「验收」展开;
 *   · 工件交付序列页(features/artifacts/ArtifactFlow)的行内验收 ——
 *     2026-11-21「工件一等公民」裁决:验收就发生在工件上。
 *
 * ⚠️ 传进来的恒为「已交付、还没表态」的交付物 —— 裁决之后调用方的行动项
 * /行内表单消失,结果由塌缩行(对话流)与序列行的裁决态承载。
 *
 * 041(2026-11-29):`docUrl` = 这份交付物在飞书的那份文档。给了就先摆一个
 * 「在飞书打开」—— 甲方在手机上点开的就是它,验收前该先看的是它而不是沙箱里的正文。
 * **只给外链,不内嵌**(全站不许出现带 `src=` 的 iframe,`tests/web/deliverable-render` 钉着)。
 */
import { useState } from "react";
import { DeliveryVerdictActions } from "./DeliveryVerdictActions";
import { InlineDeliverableBody } from "./InlineDeliverableBody";

export function AcceptancePanel(props: {
  artifactId: string;
  title: string;
  /** 飞书文档的地址;没有(还没放到飞书 / 不是文档)就不出现这一行。 */
  docUrl?: string | null;
}) {
  const [showBody, setShowBody] = useState(false);
  return (
    <div className="flex flex-col gap-2">
      {props.docUrl != null && props.docUrl !== "" && (
        <a
          className="ss-link"
          style={{ fontWeight: 500 }}
          href={props.docUrl}
          target="_blank"
          rel="noopener noreferrer"
          data-role="feishu-doc-link"
        >
          在飞书打开 ↗
        </a>
      )}
      <DeliveryVerdictActions
        artifactId={props.artifactId}
        title={props.title}
        acceptance={{ handedOver: true, verdict: null, note: null, at: null, projectClosed: false }}
      />
      <div>
        <button
          type="button"
          className="sansheng-button"
          style={{ padding: "2px 10px", fontSize: "var(--text-caption)" }}
          onClick={() => setShowBody((v) => !v)}
          data-role="acceptance-toggle"
        >
          {showBody ? "收起正文" : "查看正文"}
        </button>
      </div>
      {showBody && <InlineDeliverableBody artifactId={props.artifactId} title={props.title} />}
    </div>
  );
}
