/**
 * 设置页「飞书」那一节(041,2026-11-29)—— 开关 + 根文件夹 + 此刻通不通
 *
 * 用户裁决:「交付物一定是要飞书文档,不要单独放在本地了……我想项目经理来操作」。
 * 这一节是那条要求的**唯一开关口**:飞书长期不可用时,甲方在这里关掉
 * 「必须先放到飞书」,交付就回到本地预览的老行为 —— 不用改代码、不用重启。
 *
 * ⚠️ 自己取数、自己保存(与「职责」一节同一种做法):它不是上面 provider 那张表单的一部分,
 * 开关一拨就该立刻生效(排空器每次都现读设置)。保存后让交付物页重拉
 * (`projectsRevision` +1)—— 那一页读的是「开关开着没有」。
 * ⚠️ 状态那一行**读不到就说读不到**,不编「已连接」。
 */
import { useState } from "react";
import { Help } from "@/components/ui/Help";
import { RedInline } from "@/components/ui/primitives";
import { DataState, remoteOf } from "@/components/ui/DataState";
import { useSettingsStore } from "@/stores/settings";
import { useProjectsStore } from "@/stores/projects";
import { useFeishuStatus } from "@/lib/data";
import { errorMessage } from "@/lib/api";
import { fmtTime } from "@/lib/vocab";
import type { FeishuSettings } from "@shared/types/settings";
import type { FeishuStatusView } from "@shared/types/platform";

/** 没有设置时先用出厂缺省(与 `infra/settings.ts` 的 `defaultFeishuSettings` 逐项相同)。 */
const DEFAULTS: FeishuSettings = { requirePublish: true, rootFolderToken: "", rootFolderUrl: "" };

/**
 * 状态那一行说什么 —— 四种事实各说各的,一种都不冒充另一种。
 * 导出给测试:这一行是「飞书到底通没通」在界面上唯一的落点。
 */
export function feishuStatusLine(s: FeishuStatusView, now: number): string {
  if (s.runtime === "unavailable") {
    return "这台机器上没找到 lark-cli —— 装好并登录之后,「放到飞书」这一步才会工作";
  }
  if (s.health.state === "ready") {
    return `已连接,登录身份:${s.health.userName ?? "(读不到)"} · 核对于 ${fmtTime(s.health.checkedAt ?? now)}`;
  }
  if (s.health.state === "unavailable") {
    const wait = s.health.retryAt !== null ? Math.max(0, s.health.retryAt - now) : 0;
    const waitText = wait >= 3_600_000
      ? `${Math.round(wait / 3_600_000)} 小时`
      : `${Math.max(1, Math.round(wait / 60_000))} 分钟`;
    return `连不上:${s.health.problem ?? "原因未知"} · 约 ${waitText}后自动重试`;
  }
  return "还没核对过";
}

export function FeishuSection() {
  const settings = useSettingsStore((s) => s.settings);
  const saveSettings = useSettingsStore((s) => s.saveSettings);
  const status = useFeishuStatus();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [folderDraft, setFolderDraft] = useState<string | null>(null);
  const feishu: FeishuSettings = settings?.feishu ?? DEFAULTS;

  async function save(next: FeishuSettings): Promise<void> {
    if (settings === null) return;
    setBusy(true);
    setProblem(null);
    try {
      await saveSettings({ ...settings, feishu: next });
      setFolderDraft(null);
      // 交付物页读「开关开着没有」与「飞书通不通」—— 让它重拉。
      useProjectsStore.setState((s) => ({ projectsRevision: s.projectsRevision + 1 }));
    } catch (e) {
      setProblem(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const disabled = busy || settings === null;
  const folderValue = folderDraft ?? feishu.rootFolderToken;

  return (
    <section className="sansheng-card-elevated p-4" data-role="feishu-section">
      <h2 className="font-serif mb-3" style={{ color: "var(--bone)", fontSize: "var(--text-body)", letterSpacing: ".04em" }}>
        飞书 <Help id="settings.feishu" />
      </h2>

      <DataState
        what="飞书的状态"
        state={remoteOf(status.data, status.error, status.loading)}
        variant="inline"
        unavailable="读不到飞书的状态。"
      >
        {(s) => (
          <p className="ss-note" data-role="feishu-status" data-feishu={s.health.state}>
            {feishuStatusLine(s, Date.now())}
          </p>
        )}
      </DataState>

      <label className="flex items-center gap-2" style={{ fontSize: "var(--text-label)" }}>
        <input
          type="checkbox"
          className="ss-entry-check"
          data-role="feishu-require"
          checked={feishu.requirePublish}
          disabled={disabled}
          onChange={(e) => void save({ ...feishu, requirePublish: e.target.checked })}
        />
        文档交付物必须先放到飞书
      </label>
      <p className="ss-note">
        开着:没放到飞书的文档交付物不会交付,放在「我的空间 / 三生交付物 / 项目名」里;
        关掉:按本地预览交付。
      </p>

      <div className="flex items-center gap-2" style={{ marginTop: 8 }}>
        <input
          className="sansheng-input sansheng-input-block"
          data-role="feishu-folder"
          aria-label="根文件夹"
          placeholder="根文件夹的链接或 token(留空 = 自动建「三生交付物」)"
          value={folderValue}
          disabled={disabled}
          onChange={(e) => setFolderDraft(e.target.value)}
        />
        <button
          type="button"
          className="sansheng-button"
          disabled={disabled || folderDraft === null}
          onClick={() => void save({ ...feishu, rootFolderToken: folderDraft ?? "", rootFolderUrl: "" })}
        >
          使用这个文件夹
        </button>
      </div>
      {feishu.rootFolderUrl !== "" && folderDraft === null && (
        <p className="ss-note">
          当前文件夹:<a className="ss-link" href={feishu.rootFolderUrl} target="_blank" rel="noopener noreferrer">{feishu.rootFolderUrl}</a>
        </p>
      )}

      {problem !== null && <RedInline className="mt-2">{problem}</RedInline>}
    </section>
  );
}
