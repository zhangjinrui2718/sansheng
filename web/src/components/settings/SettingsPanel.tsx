import { useEffect, useMemo, useState } from "react";
import { Help } from "@/components/ui/Help";
import { Disclosure } from "@/components/ui/primitives";
import { DataState, remoteListOf } from "@/components/ui/DataState";
import { useSettingsStore } from "@/stores/settings";
import { errorMessage, getConfig, listProviderFailovers, resetData } from "@/lib/api";
import { DutySection } from "@/components/settings/DutySection";
import { FeishuSection } from "@/components/settings/FeishuSection";
import { invalidateHarnessCache } from "@/lib/data";
import { fmtTime, ROLE_LABEL } from "@/lib/vocab";
import type { FeishuSettings, ProviderConfig, RoleModels, ThinkingLevel } from "@shared/types/settings";
import type { ProjectRole, ProviderFailoverEntryView, ProviderFailoverKind } from "@shared/types/platform";

/** 编辑中的 provider 草稿。apiKey="" 表示「不改动」(服务端会保留旧真值) */
interface DraftProvider {
  id: string; // 已有 id;新建时为空,保存时服务端分配
  label: string;
  provider: string;
  modelId: string;
  apiKey: string; // "" = 未改动
  hasApiKey: boolean; // 服务端来的,仅用于 placeholder
  baseUrl: string;
  thinkingLevel: ThinkingLevel;
}

const THINKING_LEVELS: ThinkingLevel[] = ["off", "minimal", "low", "medium", "high"];

/**
 * 键是不是一个已知角色 —— 角色表只从 `ROLE_LABEL` 来(它由
 * `tests/web/role-names.test.ts` 对着后端 `ORG` 逐项对照),这里不另写一份角色清单。
 */
function isRole(k: string): k is ProjectRole {
  return Object.prototype.hasOwnProperty.call(ROLE_LABEL, k);
}

/** 设置还没读到的极短窗口里保存时用:与 `FeishuSection` 的缺省、服务端的出厂缺省逐项相同。 */
const FEISHU_FALLBACK: FeishuSettings = { requirePublish: true, rootFolderToken: "", rootFolderUrl: "" };

function toDraft(p: ProviderConfig): DraftProvider {
  return {
    id: p.id,
    label: p.label,
    provider: p.provider,
    modelId: p.modelId,
    apiKey: "", // 不回显真值/掩码,留空表示不改
    hasApiKey: p.hasApiKey,
    baseUrl: p.baseUrl ?? "",
    thinkingLevel: p.thinkingLevel,
  };
}

export function SettingsPanel() {
  const settings = useSettingsStore((s) => s.settings);
  const catalog = useSettingsStore((s) => s.providers);
  const loadSettings = useSettingsStore((s) => s.loadSettings);
  const loadProviders = useSettingsStore((s) => s.loadProviders);
  const saveSettings = useSettingsStore((s) => s.saveSettings);

  const [drafts, setDrafts] = useState<DraftProvider[]>([]);
  const [activeId, setActiveId] = useState("");
  /** 角色 → 条目 id 的草稿(2026-12-04)。键是角色,值是**草稿里的条目 id**。 */
  const [roleModels, setRoleModels] = useState<RoleModels>({});
  const [cwd, setCwd] = useState("");
  const [personaName, setPersonaName] = useState("三生");
  const [saved, setSaved] = useState<null | "ok" | "err">(null);
  const [saving, setSaving] = useState(false);
  /**
   * 服务**此刻实际在用**的工作目录(`GET /api/config`:宿主启动那一刻定下的那个)。
   * 读不到 ⇒ `null`(不猜)。
   *
   * ⚠️ 设置里的 `cwd` 保存了不等于生效:工作根在宿主启动时取一次(`host/serve.ts` 的
   * `const cwd = opts.cwd ?? booted.settings.cwd`),保存只会丢掉常驻会话,**要重启服务才换根**。
   * 2026-12-07 评审实测:改了工作目录、保存,回执写「已保存,下次发消息生效」—— 对这一项是假话;
   * 而「实际在用哪个」只有健康面在如实报,界面上两处说法对不上。
   */
  const [effectiveCwd, setEffectiveCwd] = useState<string | null>(null);
  useEffect(() => {
    getConfig()
      .then((c) => setEffectiveCwd(c.cwd))
      .catch(() => undefined);
  }, []);
  /** 保存过一个新的工作目录,而服务还没重启。 */
  const cwdPendingRestart =
    effectiveCwd !== null && settings !== null && settings.cwd.trim() !== "" && settings.cwd !== effectiveCwd;

  useEffect(() => {
    loadSettings();
    loadProviders();
  }, [loadSettings, loadProviders]);

  // settings 到位后初始化草稿
  useEffect(() => {
    if (!settings) return;
    setDrafts(settings.providers.map(toDraft));
    setActiveId(settings.activeProviderId);
    setRoleModels(settings.roleModels);
    setCwd(settings.cwd);
    setPersonaName(settings.personaName);
  }, [settings]);

  const catalogById = useMemo(() => new Map(catalog.map((p) => [p.id, p])), [catalog]);
  /** 草稿里还存在的条目 id —— 角色选中的条目被删掉时,下拉回落到「跟随默认」。 */
  const keptIds = useMemo(() => new Set(drafts.map((d) => d.id)), [drafts]);

  function updateDraft(id: string, patch: Partial<DraftProvider>) {
    setDrafts((ds) => ds.map((d) => (d.id === id ? { ...d, ...patch } : d)));
  }

  function addProvider() {
    const first = catalog[0];
    const tempId = `new_${Date.now().toString(36)}`;
    setDrafts((ds) => [
      ...ds,
      {
        id: tempId,
        label: first?.name ?? "新 provider",
        provider: first?.id ?? "",
        modelId: first?.models[0]?.id ?? "",
        apiKey: "",
        hasApiKey: false,
        baseUrl: "",
        thinkingLevel: "medium",
      },
    ]);
    if (!activeId) setActiveId(tempId);
  }

  function removeProvider(id: string) {
    setDrafts((ds) => {
      const next = ds.filter((d) => d.id !== id);
      if (activeId === id) setActiveId(next[0]?.id ?? "");
      return next;
    });
  }

  async function save() {
    setSaving(true);
    setSaved(null);
    try {
      // 新建的(id 以 new_ 开头)不带 id,让服务端分配
      const providers = drafts.map((d) => ({
        ...(d.id.startsWith("new_") ? {} : { id: d.id }),
        label: d.label,
        provider: d.provider,
        modelId: d.modelId,
        apiKey: d.apiKey, // "" → 服务端保留旧值
        baseUrl: d.baseUrl || undefined,
        thinkingLevel: d.thinkingLevel,
      }));
      let activeProviderId = activeId;
      if (activeProviderId.startsWith("new_")) {
        // 新建的 active:保存后服务端会重新分配 id,这里先留空让服务端取第一个
        activeProviderId = "";
      }
      // 角色 → 条目(2026-12-04):只带回**仍然存在**的条目 id。
      // 新建的条目(`new_`)保存后服务端会重新分配 id,这里没法预先对上 ⇒ 那个角色
      // 先跟随默认(保存完再选一次)。服务端还会再过滤一遍(未知角色 / 悬空 id)。
      const keptIds = new Set(drafts.map((d) => d.id));
      const nextRoleModels: RoleModels = {};
      for (const [role, id] of Object.entries(roleModels)) {
        if (!isRole(role)) continue;
        if (id !== undefined && id !== "" && keptIds.has(id) && !id.startsWith("new_")) {
          nextRoleModels[role] = id;
        }
      }
      await saveSettings({
        providers: providers as ProviderConfig[],
        activeProviderId,
        roleModels: nextRoleModels,
        cwd,
        personaName,
        // 飞书那一节(041)不在这张表单里(它自己保存);这里原样带回,服务端逐键合并 ——
        // 不带它的话类型上就说不通「整份设置」。
        feishu: settings?.feishu ?? FEISHU_FALLBACK,
      });
      setSaved("ok");
      // 清空 apiKey 输入(已保存)
      setDrafts((ds) => ds.map((d) => ({ ...d, apiKey: "", hasApiKey: d.hasApiKey || !!d.apiKey })));
      setTimeout(() => setSaved(null), 1800);
    } catch {
      setSaved("err");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-col gap-6 max-w-2xl">
      <div className="flex items-end justify-between">
        <div>
          <h1 className="font-serif text-2xl" style={{ color: "var(--bone)", letterSpacing: ".06em" }}>
            设置
          </h1>
          <p className="sansheng-text-mute mt-1" style={{ fontSize: "var(--text-label)" }}>
          </p>
        </div>
        <button className="sansheng-button" onClick={addProvider} style={{ padding: "6px 12px" }}>
          + 添加 provider
        </button>
      </div>

      {drafts.length === 0 && (
        <div
          className="rounded-md p-6 text-center sansheng-text-mute"
          style={{ background: "var(--ink-2)", border: "1px dashed var(--ink-3)", fontSize: "var(--text-label)" }}
        >
          还没有配置任何 provider。点右上角「+ 添加 provider」开始。
        </div>
      )}

      <div className="flex flex-col gap-4">
        {drafts.map((d) => {
          const isActive = d.id === activeId;
          const cat = catalogById.get(d.provider);
          const models = cat?.models ?? [];
          return (
            <section
              key={d.id}
              className="sansheng-card-elevated p-4"
              style={{
                borderColor: isActive ? "var(--jade)" : "var(--ink-3)",
                boxShadow: isActive ? "var(--shadow-jade-glow)" : undefined,
              }}
            >
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2">
                  {isActive ? (
                    <span
                      className="font-mono sansheng-text-jade"
                      style={{ fontSize: "var(--text-caption)", border: "1px solid var(--jade)", borderRadius: 4, padding: "1px 6px" }}
                    >
                      ● 当前
                    </span>
                  ) : (
                    <button
                      className="sansheng-button"
                      style={{ padding: "2px 8px", fontSize: "var(--text-caption)" }}
                      onClick={() => setActiveId(d.id)}
                    >
                      设为当前
                    </button>
                  )}
                </div>
                <button
                  className="sansheng-button sansheng-text-cinnabar"
                  style={{ padding: "2px 8px", fontSize: "var(--text-caption)" }}
                  onClick={() => removeProvider(d.id)}
                >
                  删除
                </button>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <Field label="备注名">
                  <input
                    className="sansheng-input sansheng-input-block"
                    value={d.label}
                    onChange={(e) => updateDraft(d.id, { label: e.target.value })}
                    placeholder="如:MiniMax 主力"
                  />
                </Field>
                <Field label="Provider">
                  <select
                    className="sansheng-input sansheng-input-block"
                    value={d.provider}
                    onChange={(e) => {
                      const pid = e.target.value;
                      const firstModel = catalogById.get(pid)?.models[0]?.id ?? "";
                      updateDraft(d.id, { provider: pid, modelId: firstModel });
                    }}
                  >
                    <option value="">— 选择 —</option>
                    {catalog.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.models.length})
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Model">
                  <select
                    className="sansheng-input sansheng-input-block"
                    value={d.modelId}
                    onChange={(e) => updateDraft(d.id, { modelId: e.target.value })}
                    disabled={models.length === 0}
                  >
                    {models.length === 0 && <option value="">(先选 provider)</option>}
                    {models.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                        {m.contextWindow ? ` · ${m.contextWindow}` : ""}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="思考">
                  <select
                    className="sansheng-input sansheng-input-block"
                    value={d.thinkingLevel}
                    onChange={(e) => updateDraft(d.id, { thinkingLevel: e.target.value as ThinkingLevel })}
                  >
                    {THINKING_LEVELS.map((lv) => (
                      <option key={lv} value={lv}>
                        {lv}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="API Key" full>
                  <input
                    type="password"
                    className="sansheng-input sansheng-input-block"
                    value={d.apiKey}
                    onChange={(e) => updateDraft(d.id, { apiKey: e.target.value })}
                    placeholder={d.hasApiKey ? "(已保存,留空保持不变)" : "粘贴 API Key"}
                    autoComplete="off"
                  />
                </Field>
                <Field label="Base URL" full>
                  <input
                    className="sansheng-input sansheng-input-block"
                    value={d.baseUrl}
                    onChange={(e) => updateDraft(d.id, { baseUrl: e.target.value })}
                    placeholder="(可选)自定义 gateway,如 https://api.minimax.cn/anthropic"
                  />
                </Field>
              </div>
            </section>
          );
        })}
      </div>

      {/*
        各角色用哪个模型(2026-12-04):判断类角色用强模型、工程师用小模型。
        没选的角色跟随「当前」那条 —— 角色表只从 `ROLE_LABEL` 来(见 `isRole`)。
      */}
      <section className="sansheng-card-elevated p-4">
        <h2 className="font-serif mb-1" style={{ color: "var(--bone)", fontSize: "var(--text-body)", letterSpacing: ".04em" }}>
          各角色用哪个模型
        </h2>
        <p className="sansheng-text-mute mb-3" style={{ fontSize: "var(--text-caption)" }}>
          没选的角色跟随「当前」。
        </p>
        <div className="flex flex-col gap-2">
          {Object.entries(ROLE_LABEL).map(([role, label]) => {
            const picked = isRole(role) ? roleModels[role] ?? "" : "";
            return (
              <div key={role} className="flex items-center gap-3">
                <span className="sansheng-text-mute" style={{ fontSize: "var(--text-caption)", width: 56 }}>
                  {label}
                </span>
                <select
                  className="sansheng-input"
                  style={{ flex: 1 }}
                  value={keptIds.has(picked) ? picked : ""}
                  onChange={(e) => {
                    if (!isRole(role)) return;
                    const v = e.target.value;
                    setRoleModels((m) => {
                      const next = { ...m };
                      if (v === "") delete next[role];
                      else next[role] = v;
                      return next;
                    });
                  }}
                >
                  <option value="">跟随默认</option>
                  {drafts.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.label} · {d.modelId}
                    </option>
                  ))}
                </select>
              </div>
            );
          })}
        </div>
      </section>

      <ProviderFailoverHistory />

      {/* 职责(039):它自己取数、自己保存 —— 与上面 provider 的「一个保存按钮」不是一张表单 */}
      <DutySection />

      {/* 飞书(041,2026-11-29):同样自己保存 —— 开关一拨立刻生效 */}
      <FeishuSection />

      <section className="sansheng-card-elevated p-4">
        <h2 className="font-serif mb-3" style={{ color: "var(--bone)", fontSize: "var(--text-body)", letterSpacing: ".04em" }}>
          全局
        </h2>
        <div className="flex flex-col gap-3">
          <Field label="显示名">
            <input className="sansheng-input sansheng-input-block" value={personaName} onChange={(e) => setPersonaName(e.target.value)} />
          </Field>
          <Field label="工作目录">
            <input className="sansheng-input sansheng-input-block" value={cwd} onChange={(e) => setCwd(e.target.value)} />
          </Field>
          {/* 批次 UI U4:这里原本是**两段**说明("工作目录 = 三生跑命令 / 读写文件的根…"
              与"默认工作目录是 ~/sansheng-workspace…")。合并成一句;细节靠 title。
              出厂默认见 store.ts defaultWorkspaceDir(批次 6 起从 $HOME 改为
              ~/sansheng-workspace,且只对出厂默认自动建目录)。 */}
          <p
            className="sansheng-text-mute"
            style={{ fontSize: "var(--text-caption)" }}
            title="命令与文件的根 · 换成新路径要你先自己建好它"
          >
            默认 <code>~/sansheng-workspace</code>(自动创建)。
            <Help id="settings.workdir" />
          </p>
          {/* 如实说:换了工作目录之后,重启之前实际在用的还是旧的那个。 */}
          {cwdPendingRestart && (
            <p className="sansheng-text-ochre" style={{ fontSize: "var(--text-caption)" }} data-role="cwd-pending-restart">
              重启服务后才生效;重启前实际在用的是 <code>{effectiveCwd}</code>。
            </p>
          )}
        </div>
      </section>

      <div className="flex items-center gap-3">
        <button className="sansheng-button-primary" onClick={save} disabled={saving} style={{ padding: "8px 16px" }}>
          {saving ? "保存中…" : "保存"}
        </button>
        {saved === "ok" && (
          <span className="sansheng-text-jade" style={{ fontSize: "var(--text-caption)" }}>
            {cwdPendingRestart ? "✓ 已保存 —— 工作目录重启服务后生效" : "✓ 已保存,下次发消息生效"}
          </span>
        )}
        {saved === "err" && <span className="sansheng-text-cinnabar" style={{ fontSize: "var(--text-caption)" }}>✗ 保存失败</span>}
      </div>

      {/* —— 危险区:M2 重置按钮 —— */}
      <ResetSection />
    </div>
  );
}

// ── 供应商切换历史(只读诊断;默认折叠 + 懒加载)──────────────────
//
// 数据源是 `session_messages` 里 `⚠️ 供应商` 前缀的平台通知(批次 30 的
// provider 降级与批次 31 的限流刹车写进去的),**没有**结构化的降级表 ——
// 「降级无结构化落库」在 About 页「已知不实之处」里如实记着,这一段
// 不改变它,它只是给已有审计痕迹一个读者。

/** kind 的一行话。`other` 不猜:前缀认识、短语不认识的通知,如实说「其他」。 */
export function providerFailoverKindLabel(kind: ProviderFailoverKind): string {
  if (kind === "failover") return "已切换";
  if (kind === "brake") return "已暂停";
  return "其他";
}

/**
 * 懒加载判据(收成一处,测试钉这里):**展开了、且还没拉到过**。
 * `loaded` 把成功与失败都算「拉过」—— 失败后自动重试只会反复打一个
 * 刚刚故障过的端点;要看更新,刷新页面即可(这是审计记录,不是运行态)。
 */
export function providerFailoverShouldFetch(expanded: boolean, loaded: boolean): boolean {
  return expanded && !loaded;
}

/** 列表本体(纯展示,导出给测试):一行 = 时间 · 类别 · 通知首行原文。 */
export function ProviderFailoverEntries({
  entries,
}: {
  entries: readonly ProviderFailoverEntryView[];
}) {
  if (entries.length === 0) {
    return <div className="ss-note">还没有切换记录 —— 供应商一直在好好干活。</div>;
  }
  return (
    <div className="flex flex-col gap-1">
      {entries.map((e, i) => (
        <div
          key={`${e.sessionId}-${e.createdAt}-${i}`}
          style={{ fontSize: "var(--text-caption)", lineHeight: "20px", color: "var(--bone-dim)" }}
        >
          <span style={{ color: "var(--bone)" }}>{fmtTime(e.createdAt)}</span>
          {" · "}
          {providerFailoverKindLabel(e.kind)}
          {" · "}
          {e.summary}
        </div>
      ))}
    </div>
  );
}

function ProviderFailoverHistory() {
  const [expanded, setExpanded] = useState(false);
  const [entries, setEntries] = useState<readonly ProviderFailoverEntryView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // 懒加载:第一次展开才发请求(设置页不值得为一段低频诊断信息常驻一次请求)。
  // 收起再展开**不**重复拉 —— 「还没拉到过」这个判据挡住了它。
  useEffect(() => {
    if (!providerFailoverShouldFetch(expanded, entries !== null || error !== null)) return;
    let cancelled = false;
    setLoading(true);
    listProviderFailovers()
      .then((res) => {
        if (!cancelled) setEntries(res.entries);
      })
      .catch((e) => {
        if (!cancelled) setError(errorMessage(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [expanded, entries, error]);

  const fetched = entries !== null || error !== null;
  // 展开了但 effect 还没跑的这一帧也算「加载中」—— 否则会闪一帧空态,
  // 而「还没查」被渲染成「查过了,没有」正是 DataState 要治的那个病。
  const state = remoteListOf(entries ?? [], loading || (expanded && !fetched), error);

  return (
    <section className="sansheng-card-elevated p-4">
      {/* ⚠️ 判据挂 **click**,不挂原生 toggle:React 18 的 toggle 监听只直接挂
          在真正带 onToggle 的那个元素上(nonDelegatedEvents,不委托到根),
          包装层永远接不到。click 从 <summary> 一路冒泡到这里,鼠标与键盘
          (Enter 的激活行为也派发 click)都走它。handler 里读到的 `open` 是
          点击**前**的值 —— 所以「还是 false」的这次 click 就是「正要展开」
          的那一次;点开之后再点(收起)与点正文都不置位。 */}
      <div
        onClick={(e) => {
          const d = (e.target as HTMLElement).closest("details");
          if (d !== null && !d.open) setExpanded(true);
        }}
      >
        <Disclosure summary="供应商切换历史(近 20 条)">
          <DataState what="切换记录" state={state} variant="note">
            {(rows) => <ProviderFailoverEntries entries={rows} />}
          </DataState>
          <p className="ss-note" style={{ marginTop: 6 }}>
            平台通知的审计聚合,不是结构化遥测。
          </p>
        </Disclosure>
      </div>
    </section>
  );
}

/** 危险区:重置 Sansheng */
function ResetSection() {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<null | "ok" | "err">(null);
  const [info, setInfo] = useState<string>("");

  async function onReset() {
    if (busy) return;
    // ⚠️ **这两段文案必须与实现对齐**(2026-10-05 改过一次,此前是夸大的)。
    // 实现只有两步(`src/platform/host/serve.ts` 的 `reset`):
    //   ① 丢掉进程里的常驻会话;② 一个事务删掉 `PLATFORM_DATA_TABLES` 里那些表的行。
    // **不碰**任何文件:settings.json、密钥环、提示词单元与备份、日志、数据库文件本身;
    // `schema_version` 也不清(重置数据 ≠ 回退 schema)。
    // 旧文案声称会删「配置 / API key」(按钮 tooltip 更声称删「数据库、密钥环、设置与
    // Pi 会话目录」)—— 两处都与实现对不上,而方向是**让人以为破坏更大**:想清干净的人
    // 会以为 key 也没了,想保留 key 的人会不敢点。危险区里的文案不许夸大。
    // ⚠️ confirm 只留一句核心;完整清单在页面上那个默认折叠的 Disclosure 里
    // (点按钮之前能查,不必把六行字顶在一个弹窗里)。两段文案仍须与实现对齐:
    // 实现只有两步(`src/platform/host/serve.ts` 的 `reset`)—— ① 丢掉进程里的
    // 常驻会话;② 一个事务删掉 `PLATFORM_DATA_TABLES` 里那些表的行。不碰任何文件。
    const ok = window.confirm(
      "确认重置 Sansheng?平台数据表会被清空(项目 / 工件 / 会话 / 记忆等);" +
        "设置与 API key、提示词与备份、日志都不动。详见页面上的完整清单。",
    );
    if (!ok) return;
    setDone(null);
    setInfo("");
    setBusy(true);
    try {
      // 经 lib/api.ts 的 resetData() —— 页面不许散落裸 fetch(项目纪律)。
      // ⚠️ 该端点不在平台冻结契约的接口面里,见 api.ts 里的说明。
      const data = await resetData();
      setDone("ok");
      setInfo(
        `已清空 ${data.totalRows} 行数据(${data.cleared.length} 张表)。页面即将刷新。`,
      );
      // ⚠️ **这句提示以前是假的** —— 它说「页面即将刷新」,而这里**没有**任何
      // 刷新调用(全文件 `location.reload` 零命中)。后果不是「少了一次刷新」而已:
      // 重置把库里清空了,而这个标签页还攥着重置**之前**拉到的数据 —— 项目列表、
      // 会话、`GET /api/harness`(它有一份标签页级的模块缓存)全是旧的,而它们
      // **看起来完全正常**。真机上已经踩到过它的一个具体形态:成员页显示
      // 「实得工具 0 个」,而那一刻组织还没播种(2026-10-05)。
      // ⇒ 文案承诺了刷新,那就真的刷新。留 900ms 让上面那行结果看得见。
      invalidateHarnessCache();
      window.setTimeout(() => window.location.reload(), 900);
    } catch (err) {
      setDone("err");
      setInfo(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      className="sansheng-card-elevated p-4"
      style={{ border: "1px solid var(--cinnabar)", borderColor: "rgba(199, 107, 74, 0.35)" }}
    >
      <h2
        className="font-serif mb-2"
        style={{ color: "var(--cinnabar)", fontSize: "var(--text-body)", letterSpacing: ".04em" }}
      >
        危险区
      </h2>
      {/* 完整清单默认收起:危险区只需要「一句核心 + 能查到细节」。文案与实现对齐
          (见 onReset 里的注释),不夸大、也不缩水。 */}
      <Disclosure summary="重置会清什么 / 不动什么(完整清单)">
        <div>清空:项目 / 工作项及其依赖 / 工件 / 阻塞 / 变更 / 提问 / 会议 / 对话与消息 / 记忆 / 组织 / 调度状态 / 用量记录。</div>
        <div>不动:设置与 API key(settings.json / 密钥环)、提示词单元与备份、日志、数据库文件本身;schema 版本也不回退。</div>
        <div>重置后组织会在你下一条消息(或建项目)时自动重新播种,不需要重启 server。</div>
      </Disclosure>
      <div className="flex items-center gap-3 mt-2">
        <button
          onClick={onReset}
          disabled={busy}
          className="sansheng-button"
          title="只清数据表 · 设置 / key / 提示词 / 备份都留着"
          style={{
            padding: "8px 16px",
            color: "var(--cinnabar)",
            borderColor: "var(--cinnabar)",
          }}
        >
          {busy ? "重置中…" : "重置 Sansheng"}
        </button>
        {done === "ok" && (
          <span className="sansheng-text-jade" style={{ fontSize: "var(--text-caption)" }}>
            ✓ {info}
          </span>
        )}
        {done === "err" && (
          <span className="sansheng-text-cinnabar" style={{ fontSize: "var(--text-caption)" }}>
            ✗ {info}
          </span>
        )}
      </div>
    </section>
  );
}

function Field({ label, children, full }: { label: string; children: React.ReactNode; full?: boolean }) {
  return (
    <label className={`flex flex-col gap-1 ${full ? "col-span-2" : ""}`}>
      <span className="sansheng-text-mute" style={{ fontSize: "var(--text-caption)" }}>
        {label}
      </span>
      {children}
    </label>
  );
}

