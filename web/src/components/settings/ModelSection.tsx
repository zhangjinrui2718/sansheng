/**
 * 设置页「模型」那一段(2026-12-07,企业级打磨 P4)—— 一条模型服务一行,点开才编辑。
 *
 * ── 之前是什么 ────────────────────────────────────────────────────
 *
 * 每一条是一张摊开的六格表单(备注名 / Provider / Model / 思考 / API Key / Base URL),
 * 思考档显示的是取值名(off / minimal / …),只有一条的时候「各角色用哪个模型」
 * 仍然摆着五行一模一样的下拉。三条就是三屏表单,想找「哪一条是默认」要逐张卡看边框。
 *
 * ── 现在 ────────────────────────────────────────────────────────
 *
 *   · 列表 = 一行一条:**默认**(单选)· 名字 · 供应商 · 模型 · 思考深度;点行展开才编辑;
 *   · 「删除」只在展开的那一条里(它改的是草稿,没保存之前「放弃修改」能要回来);
 *   · 「按角色指定」只在有两条以上时出现 —— 一条的时候五个角色都用它,没什么可指定;
 *   · 文字全是普通话:供应商 / 模型 / 思考深度 / 密钥 / 接口地址。
 *
 * ⚠️ 这一段**不持有表单状态**(草稿、默认那一条、按角色指定都住在面板外壳里):
 * 切到别的分段再切回来,改到一半的东西还在。这里只有「哪一条展开着」是自己的。
 */
import { useState, type ReactNode } from "react";
import { DataState, type RemoteState } from "@/components/ui/DataState";
import { EmptyState, Section } from "@/components/ui/primitives";
import { ROLE_LABEL } from "@/lib/vocab";
import {
  THINKING_LABEL, THINKING_LEVELS, entryLine, isRole, modelAfterProviderChange, withoutDraft,
  type DraftProvider, type SettingsForm,
} from "./settingsForm";
import { Field } from "./fields";
import { ProviderFailoverHistory } from "./ProviderFailoverHistory";
import type { ProviderInfo } from "@shared/types/settings";

const input = "sansheng-input sansheng-input-block";

/**
 * 读失败那一支的前缀。不给的话红壳里只有服务端原话(「500」)+ 重试,没有一个字说是什么没读到。
 * 「查完了读不到」那一支不会出现在这里(列表读面没有那一档),缺省说法本来就与这一句相同。
 */
const CATALOG_UNREAD = "读不到模型目录";

/** 目录里这一家的模型(找不到就是空 —— 下拉只剩「先选供应商」)。 */
const modelsOf = (catalog: readonly ProviderInfo[], providerId: string): ProviderInfo["models"] =>
  catalog.find((p) => p.id === providerId)?.models ?? [];

/** 目录里这一家、这个模型的名字(找不到原样显示 id,不猜)。 */
const modelName = (catalog: readonly ProviderInfo[], d: DraftProvider): string =>
  modelsOf(catalog, d.provider).find((m) => m.id === d.modelId)?.name ?? d.modelId;

/**
 * 一条模型服务(只收参数):收着是一行,点开是编辑区。
 * 「默认」是一个真的单选框(与别的条目同名互斥),放在展开按钮的**外面** —— 按钮里不许嵌可点的东西。
 */
export function ModelEntry(props: {
  draft: DraftProvider;
  open: boolean;
  isDefault: boolean;
  catalog: readonly ProviderInfo[];
  onToggle(): void;
  onSetDefault(): void;
  onChange(patch: Partial<DraftProvider>): void;
  onRemove(): void;
}): ReactNode {
  const { draft: d, catalog } = props;
  const models = modelsOf(catalog, d.provider);
  return (
    <div className="ss-entry" data-open={props.open} data-role="model-entry">
      <div className="ss-entry-row">
        <input
          type="radio"
          name="default-entry"
          className="ss-entry-radio"
          checked={props.isDefault}
          onChange={() => props.onSetDefault()}
          aria-label={`把「${d.label || "未命名"}」设为默认`}
          data-role="model-default"
        />
        <button type="button" className="ss-entry-main" aria-expanded={props.open} onClick={props.onToggle}>
          <span className="ss-entry-name">{d.label || "未命名"}</span>
          <span className="ss-entry-line">{entryLine(d, catalog)}</span>
        </button>
        <span className="ss-entry-caret" aria-hidden="true">
          ›
        </span>
      </div>
      {props.open && (
        <div className="ss-entry-fields" data-role="model-fields">
          <div className="grid grid-cols-2 gap-3">
            <Field label="名字">
              <input
                className={input}
                value={d.label}
                onChange={(e) => props.onChange({ label: e.target.value })}
                placeholder="如:主力、备用"
              />
            </Field>
            <Field label="供应商">
              <select
                className={input}
                value={d.provider}
                onChange={(e) => {
                  const provider = e.target.value;
                  props.onChange({ provider, modelId: modelAfterProviderChange(catalog, provider) });
                }}
              >
                <option value="">选择供应商</option>
                {catalog.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
                {/* 目录里没有的这一家(目录更新过、或手填过):如实列出来,不让下拉显示成「选择供应商」 */}
                {d.provider !== "" && !catalog.some((p) => p.id === d.provider) && (
                  <option value={d.provider}>{d.provider}(目录里没有)</option>
                )}
              </select>
            </Field>
            <Field label="模型">
              <select
                className={input}
                value={d.modelId}
                onChange={(e) => props.onChange({ modelId: e.target.value })}
                disabled={models.length === 0 && d.modelId === ""}
              >
                {models.length === 0 && d.modelId === "" && <option value="">先选供应商</option>}
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.contextWindow ? `${m.name} · ${m.contextWindow}` : m.name}
                  </option>
                ))}
                {d.modelId !== "" && !models.some((m) => m.id === d.modelId) && (
                  <option value={d.modelId}>{d.modelId}(目录里没有)</option>
                )}
              </select>
            </Field>
            <Field label="思考深度" helpId="settings.thinking">
              <select
                className={input}
                value={d.thinkingLevel}
                onChange={(e) => props.onChange({ thinkingLevel: e.target.value as DraftProvider["thinkingLevel"] })}
              >
                {THINKING_LEVELS.map((lv) => (
                  <option key={lv} value={lv}>
                    {THINKING_LABEL[lv]}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="密钥" full>
              <input
                type="password"
                className={input}
                value={d.apiKey}
                onChange={(e) => props.onChange({ apiKey: e.target.value })}
                placeholder={d.hasApiKey ? "已保存 —— 留空就不改" : "粘贴这一家的密钥"}
                autoComplete="off"
              />
            </Field>
            <Field label="接口地址" full>
              <input
                className={input}
                value={d.baseUrl}
                onChange={(e) => props.onChange({ baseUrl: e.target.value })}
                placeholder="可选:自己搭了中转才填,如 https://…"
              />
            </Field>
          </div>
          <button type="button" className="ss-entry-remove" onClick={props.onRemove}>
            删除这一条
          </button>
        </div>
      )}
    </div>
  );
}

/** 列表(只收参数):表头一行 + 每条一行,同一套三栏网格(默认 / 主体 / 箭头)。 */
export function ModelEntryList(props: {
  drafts: readonly DraftProvider[];
  openId: string | null;
  activeId: string;
  catalog: readonly ProviderInfo[];
  onToggle(id: string): void;
  onSetDefault(id: string): void;
  onChange(id: string, patch: Partial<DraftProvider>): void;
  onRemove(id: string): void;
}): ReactNode {
  return (
    <div className="flex flex-col gap-2" data-role="model-list">
      <div className="ss-entry-row ss-entry-head">
        <span className="ss-meta">默认</span>
        <span className="ss-meta">模型服务</span>
        <span />
      </div>
      {props.drafts.map((d) => (
        <ModelEntry
          key={d.id}
          draft={d}
          open={props.openId === d.id}
          isDefault={d.id === props.activeId}
          catalog={props.catalog}
          onToggle={() => props.onToggle(d.id)}
          onSetDefault={() => props.onSetDefault(d.id)}
          onChange={(patch) => props.onChange(d.id, patch)}
          onRemove={() => props.onRemove(d.id)}
        />
      ))}
    </div>
  );
}

/**
 * 按角色指定模型(只收参数)。**两条以上才出现** —— 调用方判;这里只管渲染五行。
 * 没选的角色跟随默认那一条,所以「跟随默认」后面带着它的名字。
 */
export function RoleModelRows(props: {
  drafts: readonly DraftProvider[];
  activeId: string;
  roleModels: SettingsForm["roleModels"];
  catalog: readonly ProviderInfo[];
  onPick(role: string, id: string): void;
}): ReactNode {
  const ids = new Set(props.drafts.map((d) => d.id));
  const fallback = props.drafts.find((d) => d.id === props.activeId);
  return (
    <div className="flex flex-col gap-2" data-role="role-models">
      {Object.entries(ROLE_LABEL).map(([role, label]) => {
        const picked = isRole(role) ? (props.roleModels[role] ?? "") : "";
        return (
          <label key={role} className="flex items-center gap-3">
            <span className="ss-meta" style={{ width: 64, flex: "0 0 auto" }}>
              {label}
            </span>
            <select
              className="sansheng-input"
              style={{ flex: 1 }}
              value={ids.has(picked) ? picked : ""}
              onChange={(e) => props.onPick(role, e.target.value)}
            >
              <option value="">
                跟随默认({fallback ? `${fallback.label || "未命名"} · ${modelName(props.catalog, fallback)}` : "还没选"})
              </option>
              {props.drafts.map((d) => (
                <option key={d.id} value={d.id}>
                  {`${d.label || "未命名"} · ${modelName(props.catalog, d)}`}
                </option>
              ))}
            </select>
          </label>
        );
      })}
    </div>
  );
}

/**
 * 「模型」那一段的正文(只收参数)。读不到模型目录时整段由 `DataState` 如实说(红字 + 重试)——
 * 目录读不到,下拉里就是空的,渲染出来只会像「没有可选的供应商」。
 */
export function ModelSectionBody(props: {
  form: SettingsForm;
  catalog: readonly ProviderInfo[];
  catalogState: RemoteState<readonly ProviderInfo[]>;
  onCatalogRetry(): void;
  openId: string | null;
  onToggle(id: string): void;
  /** 加一条,返回新条目的 id。 */
  onAdd(): string;
  onChange(next: Partial<SettingsForm>): void;
}): ReactNode {
  const { form } = props;
  const patchDraft = (id: string, patch: Partial<DraftProvider>): void =>
    props.onChange({ drafts: form.drafts.map((d) => (d.id === id ? { ...d, ...patch } : d)) });
  return (
    <DataState
      what="模型目录"
      state={props.catalogState}
      variant="card"
      errorLabel={CATALOG_UNREAD}
      loadingLabel="读取中…"
      onRetry={props.onCatalogRetry}
    >
      {() => (
        <div className="flex flex-col gap-4">
          {form.drafts.length === 0 ? (
            <EmptyState
              action={
                <button type="button" className="sansheng-button" onClick={() => props.onAdd()}>
                  添加
                </button>
              }
            >
              还没有接上模型 —— 添加一条、填上密钥就能开始
            </EmptyState>
          ) : (
            <>
              <p className="ss-note">
                {form.drafts.length === 1
                  ? "五个角色都用这一条;再加一条,就能按角色指定。"
                  : "没指定的角色跟随默认那一条。"}
              </p>
              <ModelEntryList
                drafts={form.drafts}
                openId={props.openId}
                activeId={form.activeId}
                catalog={props.catalog}
                onToggle={props.onToggle}
                onSetDefault={(id) => props.onChange({ activeId: id })}
                onChange={patchDraft}
                onRemove={(id) => props.onChange(withoutDraft(form, id))}
              />
            </>
          )}
          {form.drafts.length >= 2 ? (
            <div data-role="role-models-block">
              <h3 className="ss-section" style={{ marginBottom: 6 }}>
                按角色指定
              </h3>
              <RoleModelRows
                drafts={form.drafts}
                activeId={form.activeId}
                roleModels={form.roleModels}
                catalog={props.catalog}
                onPick={(role, id) =>
                  props.onChange({ roleModels: isRole(role) ? { ...form.roleModels, [role]: id } : form.roleModels })
                }
              />
            </div>
          ) : null}
          <ProviderFailoverHistory />
        </div>
      )}
    </DataState>
  );
}

/** 「模型」那一段:标题 + 右侧「添加一条」;正文在 `ModelSectionBody`。 */
export function ModelSection(props: {
  form: SettingsForm;
  catalog: readonly ProviderInfo[];
  catalogState: RemoteState<readonly ProviderInfo[]>;
  onCatalogRetry(): void;
  /** 加一条,返回新条目的 id。 */
  onAdd(): string;
  onChange(next: Partial<SettingsForm>): void;
}): ReactNode {
  const [openId, setOpenId] = useState<string | null>(null);
  return (
    <Section
      title="模型"
      helpId="settings.models"
      count={props.form.drafts.length}
      aside={
        <button type="button" className="sansheng-button" onClick={() => setOpenId(props.onAdd())}>
          添加一条
        </button>
      }
    >
      <ModelSectionBody
        form={props.form}
        catalog={props.catalog}
        catalogState={props.catalogState}
        onCatalogRetry={props.onCatalogRetry}
        openId={openId}
        onToggle={(id) => setOpenId((cur) => (cur === id ? null : id))}
        onAdd={() => {
          const id = props.onAdd();
          // 新加的那一条直接展开:添加之后要做的事就是填它。
          setOpenId(id);
          return id;
        }}
        onChange={props.onChange}
      />
    </Section>
  );
}
