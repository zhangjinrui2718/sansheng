/**
 * 设置页(2026-12-07,企业级打磨 P4 重排)—— 四个分段 + 一条「有未保存的修改」。
 *
 * ── 之前是什么 ────────────────────────────────────────────────────
 *
 * 一张长表:三条模型各一张摊开的卡、五行一模一样的「跟随默认」、切换历史、职责、飞书、
 * 「全局」、一个永远可点的「保存」、紧挨着的「危险区」。四样东西四种存法(模型与全局靠那一个
 * 保存按钮,职责与飞书各自即时生效),却排成一列 —— 改「显示名」的人得知道上面那个保存按钮管它,
 * 而飞书那一节不用保存。保存失败只说「✗ 保存失败」;改了一半去别的页,改动静默消失。
 *
 * ── 现在 ────────────────────────────────────────────────────────
 *
 *   · **分段**(地址里的 `?section=`):模型 / 职责 / 飞书 / 通用 —— 一屏只面对一类设置;
 *   · 「有没有改过」是比出来的(`settingsForm.ts` 的 `isDirty`):保存条只在改过之后出现,
 *     没改过就没有东西可保存;不能保存的原因(哪一条还没选模型)就写在条上;
 *   · **离开守卫**:改过之后换页会被拦一下,条上说清为什么没跳、给出「放弃修改并离开」;
 *   · 保存失败把服务端的原话摆出来;
 *   · 「重置」在「通用」的最末尾,不与保存挨着。
 *
 * ── 表单状态住在哪 ──────────────────────────────────────────────
 *
 * 「模型」与「通用」共用一份草稿(都在这里),所以切分段不丢;职责与飞书**各自即时保存**
 * (那是它们原本的存法,没动)。⚠️ 草稿依据的是**这一份**已保存的设置(`baseRef`),不是 store 里
 * 实时那份 —— 飞书开关一拨,store 里的 settings 就换了一个新对象,拿它当基准会把改到一半的
 * 模型草稿冲掉(旧实现的 `useEffect(() => setDrafts(settings.providers), [settings])` 正是如此)。
 *
 * ⚠️ 保存设置会按角色重算常驻会话(模型变了的角色,下一轮换新会话);正在跑的那一轮不打断
 * (2026-12-07 起服务端对在飞的会话延迟丢弃,`tests/platform/settings-save-inflight.test.ts`)。
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { PageHeader, Seg } from "@/components/ui/primitives";
import { remoteListOf, type RemoteState } from "@/components/ui/DataState";
import { useSettingsStore } from "@/stores/settings";
import { errorMessage, getConfig } from "@/lib/api";
import { setLeaveGuard } from "@/app/leaveGuard";
import {
  SETTINGS_SECTIONS, toHash, toSettingsSection,
  type AppLocation, type SettingsSection,
} from "@/app/router";
import { formOf, formProblem, isDirty, newDraft, payloadOf, type SettingsForm } from "./settingsForm";
import { ModelSection } from "./ModelSection";
import { GeneralSection } from "./GeneralSection";
import { DutySection } from "./DutySection";
import { FeishuSection } from "./FeishuSection";
import type { FeishuSettings, SettingsPublic } from "@shared/types/settings";
import type { ProviderInfo } from "@shared/types/settings";

/** 分段的名字(顺序在 `SETTINGS_SECTIONS`)。 */
export const SETTINGS_SECTION_LABEL: Record<SettingsSection, string> = {
  models: "模型",
  duties: "职责",
  feishu: "飞书",
  general: "通用",
};

const SEG_ITEMS = SETTINGS_SECTIONS.map((key) => ({ key, label: SETTINGS_SECTION_LABEL[key] }));

/** 设置还没读到的极短窗口里保存时用:与 `FeishuSection` 的缺省、服务端的出厂缺省逐项相同。 */
const FEISHU_FALLBACK: FeishuSettings = { requirePublish: true, rootFolderToken: "", rootFolderUrl: "" };

/**
 * 保存之后那句话怎么说。
 * 工作目录是例外:它在服务启动时取一次,保存了也要重启才换(`tests/platform/settings-cwd.test.ts`
 * 钉服务端那一侧)—— 保存的与实际在用的不一致时如实说;别的设置下一轮就生效。
 */
export function saveReceipt(saved: { readonly cwd: string }, effectiveCwd: string | null): string {
  return effectiveCwd !== null && saved.cwd !== effectiveCwd
    ? "已保存 —— 工作目录重启服务后生效"
    : "已保存 —— 新设置从下一轮开始用";
}

/** 保存条此刻是哪一种:不显示 / 改过 / 改过且刚才有一次跳转被拦下了。 */
export type SaveBarState =
  | { readonly kind: "hidden" }
  | { readonly kind: "dirty"; readonly problem: string | null }
  | { readonly kind: "blocked"; readonly problem: string | null };

export function saveBarState(dirty: boolean, blocked: boolean, problem: string | null): SaveBarState {
  if (!dirty) return { kind: "hidden" };
  if (blocked) return { kind: "blocked", problem };
  return { kind: "dirty", problem };
}

/**
 * 保存条(只收参数)。**没改过就不渲染** —— 一个永远亮着的「保存」让人以为总有东西没存。
 * 「被拦下」那一款多说一句为什么没跳,并给出路:留下 / 放弃并离开 / 先保存再走。
 */
export function SaveBar(props: {
  state: SaveBarState;
  saving: boolean;
  /** 上一次保存失败的原因(服务端原话);成功或放弃之后清掉。 */
  error: string | null;
  onSave(): void;
  onDiscard(): void;
  onStay(): void;
  onDiscardAndLeave(): void;
}): ReactNode {
  const { state } = props;
  if (state.kind === "hidden") return null;
  const lead = state.kind === "blocked" ? "刚才没有跳转 —— 这里有未保存的修改" : "有未保存的修改";
  return (
    <div className="ss-savebar" data-role="save-bar" data-mode={state.kind} role="status" aria-live="polite">
      <span className="ss-savebar-text">
        {lead}
        {state.problem ? ` —— ${state.problem}` : ""}
      </span>
      {props.error !== null ? (
        <span className="ss-savebar-text" style={{ color: "var(--danger)" }}>
          没保存上:{props.error}
        </span>
      ) : null}
      {state.kind === "blocked" ? (
        <>
          <button type="button" className="sansheng-button" onClick={props.onStay}>
            继续编辑
          </button>
          <button type="button" className="sansheng-button" onClick={props.onDiscardAndLeave}>
            放弃修改并离开
          </button>
        </>
      ) : (
        <button type="button" className="sansheng-button" onClick={props.onDiscard}>
          放弃修改
        </button>
      )}
      <button
        type="button"
        className="sansheng-button sansheng-button-primary"
        disabled={state.problem !== null || props.saving}
        onClick={props.onSave}
      >
        {props.saving ? "保存中…" : "保存"}
      </button>
    </div>
  );
}

const EMPTY_FORM: SettingsForm = { drafts: [], activeId: "", roleModels: {}, cwd: "", personaName: "" };

export function SettingsPanel({
  section,
  navigate,
}: {
  section: SettingsSection;
  /** 换页(离开守卫拦下之后,「放弃修改并离开」要从这里走)。 */
  navigate: (loc: AppLocation) => void;
}): ReactNode {
  const storeSettings = useSettingsStore((s) => s.settings);
  const catalog = useSettingsStore((s) => s.providers);
  const providersLoaded = useSettingsStore((s) => s.providersLoaded);
  const providersError = useSettingsStore((s) => s.providersError);
  const loadProviders = useSettingsStore((s) => s.loadProviders);
  const saveSettings = useSettingsStore((s) => s.saveSettings);

  /**
   * 表单依据的那一份已保存的设置 —— 只在**自己保存成功**与**放弃修改**时换(见文件头)。
   * `useRef` 的初值在首帧就取:面板只在设置读到之后才挂载(`App` 的首启判据挡在前面),
   * 所以首帧不会先画一屏空表单再跳成有内容的。
   */
  const baseRef = useRef<SettingsPublic | null>(storeSettings);
  const [form, setForm] = useState<SettingsForm | null>(() =>
    storeSettings === null ? null : formOf(storeSettings),
  );
  useEffect(() => {
    if (baseRef.current !== null || storeSettings === null) return;
    baseRef.current = storeSettings;
    setForm(formOf(storeSettings));
  }, [storeSettings]);
  /** 已保存的那一份(判「改没改」与「工作目录要不要重启」都以它为准,不以草稿为准)。 */
  const settings = baseRef.current;

  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<string | null>(null);
  /** 刚才有一次换页被拦下了(条上多一句、多两个按钮)。 */
  const [blocked, setBlocked] = useState(false);
  /** 被拦下的那一次要去哪。 */
  const pendingRef = useRef<AppLocation | null>(null);

  /**
   * 服务**此刻实际在用**的工作目录(`GET /api/config`:宿主启动那一刻定下的那个)。
   * 读不到 ⇒ `null`(不猜)。
   *
   * ⚠️ 设置里的 `cwd` 保存了不等于生效:工作根在宿主启动时取一次(`host/serve.ts` 的
   * `const cwd = opts.cwd ?? booted.settings.cwd`),保存只会丢掉常驻会话,**要重启服务才换根**。
   */
  const [effectiveCwd, setEffectiveCwd] = useState<string | null>(null);
  useEffect(() => {
    getConfig()
      .then((c) => setEffectiveCwd(c.cwd))
      .catch(() => undefined);
  }, []);
  // 模型目录(可选的供应商与模型)由这一页自己拉:App 只拉设置那一份。
  useEffect(() => {
    void loadProviders();
  }, [loadProviders]);
  /** 保存过一个新的工作目录,而服务还没重启(两边都不是空才知道)。 */
  const cwdPendingRestart =
    effectiveCwd !== null && settings !== null && settings.cwd.trim() !== "" && settings.cwd !== effectiveCwd;

  const dirty = settings !== null && form !== null && isDirty(settings, form);
  const problem = form === null ? null : formProblem(form);

  // 离开守卫:只在改过之后登记;同一页里切分段放行,换页拦下并记下目的地。
  useEffect(() => {
    if (!dirty) {
      setLeaveGuard(null);
      setBlocked(false);
      return;
    }
    setLeaveGuard((target) => {
      if (target.route === "settings") return true;
      pendingRef.current = target;
      setBlocked(true);
      return false;
    });
    return () => setLeaveGuard(null);
  }, [dirty]);

  // 关标签页 / 刷新只有浏览器那一道能问。
  useEffect(() => {
    if (!dirty) return;
    const ask = (e: BeforeUnloadEvent): void => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [dirty]);

  useEffect(() => {
    if (receipt === null) return;
    const id = window.setTimeout(() => setReceipt(null), 4000);
    return () => window.clearTimeout(id);
  }, [receipt]);

  function patch(next: Partial<SettingsForm>): void {
    setForm((f) => (f === null ? f : { ...f, ...next }));
  }

  /** 加一条模型服务;第一条自动成为默认。返回新条目的 id(调用方拿它去展开)。 */
  function addEntry(): string {
    const d = newDraft(catalog);
    setForm((f) => {
      if (f === null) return f;
      const drafts = [...f.drafts, d];
      return { ...f, drafts, activeId: f.activeId === "" ? d.id : f.activeId };
    });
    return d.id;
  }

  function discard(): void {
    if (settings !== null) setForm(formOf(settings));
    setSaveError(null);
  }

  async function save(): Promise<void> {
    if (form === null || saving || formProblem(form) !== null) return;
    setSaving(true);
    setSaveError(null);
    try {
      // 飞书那一节不在这张表单里(它自己保存)—— 带回 store 里此刻的那一份,服务端逐键合并。
      const payload = payloadOf(form);
      const saved = await saveSettings({
        ...payload,
        feishu: storeSettings?.feishu ?? FEISHU_FALLBACK,
      } as SettingsPublic);
      baseRef.current = saved;
      setForm(formOf(saved));
      const target = blocked ? pendingRef.current : null;
      pendingRef.current = null;
      setBlocked(false);
      // 先撤守卫再换页:守卫此刻还登记着(它随下一次渲染才卸),不撤的话这一跳会被自己拦下。
      setLeaveGuard(null);
      setReceipt(saveReceipt(saved, effectiveCwd));
      if (target !== null) navigate(target);
    } catch (e) {
      setSaveError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  function discardAndLeave(): void {
    const target = pendingRef.current;
    pendingRef.current = null;
    setBlocked(false);
    setLeaveGuard(null);
    discard();
    if (target !== null) navigate(target);
  }

  // 列表读面:首帧的空目录是「还没查到」,不是「没有可选的供应商」—— 走 remoteListOf。
  const catalogState: RemoteState<readonly ProviderInfo[]> = remoteListOf(catalog, !providersLoaded, providersError);
  const bar = saveBarState(dirty, blocked, problem);

  return (
    <div className="ss-page" style={{ height: "100%", maxWidth: 860, position: "relative" }}>
      <PageHeader title="设置" />
      <Seg
        ariaLabel="设置的分段"
        mark="settings-tabs"
        value={section}
        hrefOf={(key) => toHash(toSettingsSection(key))}
        items={SEG_ITEMS}
      />
      <div className="overflow-y-auto" style={{ flex: 1, minHeight: 0, paddingBottom: bar.kind === "hidden" ? 0 : 72 }}>
        {section === "models" ? (
          <ModelSection
            form={form ?? EMPTY_FORM}
            catalog={catalog}
            catalogState={catalogState}
            onCatalogRetry={() => void loadProviders()}
            onAdd={addEntry}
            onChange={patch}
          />
        ) : section === "duties" ? (
          <DutySection />
        ) : section === "feishu" ? (
          <FeishuSection />
        ) : (
          <GeneralSection
            personaName={form?.personaName ?? ""}
            cwd={form?.cwd ?? ""}
            effectiveCwd={effectiveCwd}
            cwdPendingRestart={cwdPendingRestart}
            onPersonaName={(v) => patch({ personaName: v })}
            onCwd={(v) => patch({ cwd: v })}
          />
        )}
      </div>
      {receipt !== null ? (
        <div className="ss-receipt" role="status" data-role="save-receipt">
          ✓ {receipt}
        </div>
      ) : null}
      <SaveBar
        state={bar}
        saving={saving}
        error={saveError}
        onSave={() => void save()}
        onDiscard={discard}
        onStay={() => {
          pendingRef.current = null;
          setBlocked(false);
        }}
        onDiscardAndLeave={discardAndLeave}
      />
    </div>
  );
}
