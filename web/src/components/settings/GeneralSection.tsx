/**
 * 设置页「通用」那一段(2026-12-07,企业级打磨 P4)—— 显示名、工作目录,末尾是「重置」。
 *
 * ⚠️ 这一段**不持有表单状态**(草稿住在面板外壳 `SettingsPanel.tsx`),只收参数、回报改动。
 *
 * 「工作目录改了要重启服务才生效」在这里如实说(2026-12-07 评审补):工作根在服务启动时取一次,
 * 保存只换设置、不换根;「实际在用的是哪个」只有 `GET /api/config` 知道 —— 两边不一致时常显一行。
 */
import type { ReactNode } from "react";
import { Section } from "@/components/ui/primitives";
import { Field } from "./fields";
import { ResetSection } from "./ResetSection";

const input = "sansheng-input sansheng-input-block";

export function GeneralSection(props: {
  personaName: string;
  cwd: string;
  /** 服务此刻实际在用的工作目录;读不到 = `null`(不猜)。 */
  effectiveCwd: string | null;
  /** 保存过一个新的工作目录,而服务还没重启。 */
  cwdPendingRestart: boolean;
  onPersonaName(value: string): void;
  onCwd(value: string): void;
}): ReactNode {
  return (
    <>
      <Section title="通用">
        <div className="flex flex-col gap-3">
          <Field label="显示名">
            <input className={input} value={props.personaName} onChange={(e) => props.onPersonaName(e.target.value)} />
          </Field>
          <p className="ss-note">显示在左上角。</p>
          <Field label="工作目录" helpId="settings.workdir">
            <input className={input} value={props.cwd} onChange={(e) => props.onCwd(e.target.value)} />
          </Field>
          <p className="ss-note">
            默认 <code>~/sansheng-workspace</code>(自动创建)。换成别的路径,要你先自己建好它。
          </p>
          {/* 如实说:换了工作目录之后,重启之前实际在用的还是旧的那个。 */}
          {props.cwdPendingRestart && (
            <p className="ss-note" style={{ color: "var(--warn)" }} data-role="cwd-pending-restart">
              重启服务后才生效;重启前实际在用的是 <code>{props.effectiveCwd}</code>。
            </p>
          )}
        </div>
      </Section>
      <ResetSection />
    </>
  );
}
