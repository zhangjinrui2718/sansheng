/**
 * 设置页(2026-12-07,企业级打磨 P4)—— 分段、没保存的修改、普通话的标签
 *
 * ── 它盯的是什么 ────────────────────────────────────────────────
 *
 * 此前设置页的失败都是「看起来正常」的那种:保存按钮永远亮着(没改过也能保存);
 * 改到一半去别的页,东西静默消失;新建一条、勾它做默认、保存,默认其实落回第一条;
 * 保存失败只说「保存失败」;表单上的字是 Provider / Model / API Key / off。
 *
 * 判据分三层:
 *
 *   ① **纯函数**(`components/settings/settingsForm.ts`):改没改过是比出来的;
 *      发给服务端的那一份(新建的条目带 id)、保存之前的拦阻原因;
 *   ② **真渲染**(只收参数的那几个面):一行一条、默认是单选、展开才有字段、保存条的三种样子;
 *   ③ **源码哨兵**(外壳从 store 取数,静态渲染拿不到 —— 纪律见 message-list.test.ts 文件头):
 *      分段在地址里、离开守卫真的接在导航的三处上、重置不与保存挨着、没有一个英文标签。
 *
 * ⚠️ 服务端那一侧的对应判据在 `tests/platform/settings-save-inflight.test.ts`:
 * 保存设置**不打断正在跑的那一轮**。
 */
import { describe, expect, it } from "vitest";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  THINKING_LABEL, THINKING_LEVELS, entryLine, formOf, formProblem, isDirty, modelAfterProviderChange,
  newDraft, newEntryId, payloadOf, toDrafts, withoutDraft, type DraftProvider, type SettingsForm,
} from "../../web/src/components/settings/settingsForm";
import { ModelEntry, ModelEntryList, ModelSectionBody, RoleModelRows } from "../../web/src/components/settings/ModelSection";
import { remoteListOf } from "../../web/src/components/ui/DataState";
import { saveReceipt } from "../../web/src/components/settings/SettingsPanel";
// 保存条 2026-12-08(P7b)挪成了通用件(`components/ui/SaveBar.tsx`):角色配置页与成员卡也用它。
import { SaveBar, saveBarState } from "../../web/src/components/ui/SaveBar";
import {
  SETTINGS_SECTIONS, isSettingsSection, parseHash, settingsSectionOf, toHash, toSettingsSection,
} from "../../web/src/app/router";
import { leaveAllowed, setLeaveGuard } from "../../web/src/app/leaveGuard";
import { Seg } from "../../web/src/components/ui/primitives";
import type { ProviderInfo, SettingsPublic } from "@shared/types/settings";

const WEB_SRC = join(process.cwd(), "web/src");
/**
 * 这一批里不许再上屏的写法(英文标签、取值名、旧叫法)。按**整个词**匹配:`ProviderInfo` / `ModelEntry`
 * 是标识符,不算;`label="Model"`、`>Model<` 都算。
 */
const ENGLISH: RegExp[] = [/添加 provider/, /\bProvider\b/, /\bModel\b/, /API Key/, /Base URL/, /备注名/, /设为当前/, /"跟随默认"/, />\s*\{lv\}\s*</];
const read = (rel: string): string => readFileSync(join(WEB_SRC, rel), "utf8");
/** 与 annotation-budget 同一条剥法:判据本身写在注释里,不剥等于判据把自己判红了。 */
const source = (rel: string): string =>
  read(rel).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const visible = (html: string): string => html.replace(/<!-- -->/g, "").replace(/<[^>]*>/g, "");
const noop = (): void => undefined;

const CATALOG: ProviderInfo[] = [
  { id: "zai", name: "Z.AI Coding CN", models: [{ id: "glm", name: "GLM-5.4", provider: "zai", contextWindow: "1000K", reasoning: true }] },
  { id: "mm", name: "MiniMax", models: [{ id: "m3", name: "MiniMax-M3", provider: "mm", reasoning: false }] },
];

const entry = (over: Partial<DraftProvider> = {}): DraftProvider => ({
  id: "prov_a", label: "主力", provider: "zai", modelId: "glm", apiKey: "", hasApiKey: true, baseUrl: "", thinkingLevel: "off",
  ...over,
});

const saved = (over: Partial<SettingsPublic> = {}): SettingsPublic => ({
  providers: [
    { id: "prov_a", label: "主力", provider: "zai", modelId: "glm", apiKey: "sk-****", hasApiKey: true, thinkingLevel: "off" },
    { id: "prov_b", label: "备用", provider: "mm", modelId: "m3", apiKey: "sk-****", hasApiKey: true, thinkingLevel: "high" },
  ],
  activeProviderId: "prov_a",
  roleModels: { coding_worker: "prov_b" },
  cwd: "/w",
  personaName: "三生",
  feishu: { requirePublish: true, rootFolderToken: "", rootFolderUrl: "" },
  ...over,
});

const form = (): SettingsForm => formOf(saved());
const withForm = (patch: Partial<SettingsForm>): SettingsForm => ({ ...form(), ...patch });

// ── ① 纯函数 ────────────────────────────────────────────────────────

describe("设置页 · 改没改过是比出来的", () => {
  it("没动 ⇒ 没改;设置还没读到 ⇒ 谈不上改", () => {
    expect(isDirty(saved(), form())).toBe(false);
    expect(isDirty(null, form())).toBe(false);
  });

  it("每一种改动都算改:名字 / 模型 / 思考 / 接口地址 / 新密钥 / 默认 / 按角色 / 工作目录 / 显示名 / 增删条目", () => {
    const edits: Array<[string, SettingsForm]> = [
      ["名字", withForm({ drafts: [entry({ label: "主" }), entry({ id: "prov_b", label: "备用", provider: "mm", modelId: "m3", thinkingLevel: "high" })] })],
      ["模型", withForm({ drafts: [entry({ modelId: "m3" }), form().drafts[1]] })],
      ["思考", withForm({ drafts: [entry({ thinkingLevel: "low" }), form().drafts[1]] })],
      ["接口地址", withForm({ drafts: [entry({ baseUrl: "https://x" }), form().drafts[1]] })],
      ["新密钥", withForm({ drafts: [entry({ apiKey: "sk-new" }), form().drafts[1]] })],
      ["默认", withForm({ activeId: "prov_b" })],
      ["按角色", withForm({ roleModels: { coding_worker: "prov_a" } })],
      ["工作目录", withForm({ cwd: "/other" })],
      ["显示名", withForm({ personaName: "三儿" })],
      ["删一条", withForm({ drafts: [entry()] })],
      ["加一条", withForm({ drafts: [...form().drafts, newDraft(CATALOG)] })],
    ];
    for (const [name, f] of edits) expect(isDirty(saved(), f), name).toBe(true);
  });

  it("改回原样 ⇒ 又是没改;「已保存过密钥」这个事实本身不算改动", () => {
    const f = form();
    const back = { ...f, drafts: f.drafts.map((d) => ({ ...d, label: d.label === "主力" ? "主" : d.label })) };
    expect(isDirty(saved(), back)).toBe(true);
    expect(isDirty(saved(), { ...back, drafts: f.drafts })).toBe(false);
    expect(toDrafts(saved())[0]?.apiKey, "草稿里不回显密钥(空 = 不改)").toBe("");
  });

  it("飞书那一节的改动不算这张表单的改动(它自己即时保存)", () => {
    const toggled = saved({ feishu: { requirePublish: false, rootFolderToken: "", rootFolderUrl: "" } });
    expect(isDirty(toggled, form())).toBe(false);
  });

  it("指向已经删掉的条目 / 不认识的角色的映射,两边同一种写法 ⇒ 不因为它们算改", () => {
    const dangling = saved({ roleModels: { coding_worker: "prov_gone", ghost_role: "prov_a" } as SettingsPublic["roleModels"] });
    expect(isDirty(dangling, form())).toBe(true); // 角色映射确实变了(工程师从 B 改成 A)
    expect(isDirty(saved(), withForm({ roleModels: { coding_worker: "prov_b", ghost: "prov_a" } as SettingsForm["roleModels"] }))).toBe(false);
  });
});

describe("设置页 · 新建条目由浏览器发 id(「把它设为默认」才真的生效)", () => {
  it("id 与服务端同形:prov_ + 8 位十六进制;两次不一样", () => {
    const a = newEntryId();
    expect(a).toMatch(/^prov_[0-9a-f]{8}$/);
    expect(newEntryId()).not.toBe(a);
  });

  it("新建的条目:供应商与模型落到目录里的第一家;保存时带着自己的 id,默认那一条就是它", () => {
    const d = newDraft(CATALOG);
    expect(d).toMatchObject({ provider: "zai", modelId: "glm", apiKey: "", hasApiKey: false, thinkingLevel: "medium" });
    const f: SettingsForm = { ...form(), drafts: [entry()], activeId: "" };
    const added: SettingsForm = { ...f, drafts: [...f.drafts, d], activeId: d.id };
    const payload = payloadOf(added);
    expect(payload.providers[1]?.id).toBe(d.id);
    expect(payload.activeProviderId, "默认指向新建的那一条(不是留空让服务端取第一个)").toBe(d.id);
  });

  it("没有目录时新建的条目是空的,由保存前的判据拦住", () => {
    expect(newDraft([])).toMatchObject({ provider: "", modelId: "", label: "" });
    expect(formProblem({ ...form(), drafts: [newDraft([])] })).toBe("「新条目」还没选供应商");
  });
});

describe("设置页 · 发给服务端的那一份", () => {
  it("密钥空串原样带(= 不改动),输入了新密钥就带着它走;接口地址清空时不带这个键(= 删掉)", () => {
    const payload = payloadOf(withForm({ drafts: [entry({ baseUrl: "https://relay" }), form().drafts[1]!] }));
    expect(payload.providers[0]).toMatchObject({ id: "prov_a", apiKey: "", baseUrl: "https://relay" });
    expect("baseUrl" in (payloadOf(form()).providers[0] ?? {})).toBe(false);
    expect(payloadOf(form()).providers[0]?.apiKey).toBe("");
    // 新密钥丢了的话,保存「成功」而模型还是旧的 —— 屏上什么异常都没有。
    expect(payloadOf(withForm({ drafts: [entry({ apiKey: "sk-new" })] })).providers[0]?.apiKey).toBe("sk-new");
  });

  it("按角色的映射只带回:认识的角色 + 仍然存在的条目", () => {
    const f = withForm({ roleModels: { coding_worker: "prov_b", research_worker: "prov_gone", ghost_role: "prov_a" } as SettingsForm["roleModels"] });
    expect(payloadOf(f).roleModels).toEqual({ coding_worker: "prov_b" });
    expect(payloadOf(withForm({ roleModels: {} })).roleModels).toEqual({});
  });
});

describe("设置页 · 删一条与保存之前的拦阻", () => {
  it("删的正好是默认那条 ⇒ 默认落到剩下的第一条;删别的 ⇒ 默认不动;删到最后一条 ⇒ 空", () => {
    const f = form();
    expect(withoutDraft(f, "prov_a")).toMatchObject({ activeId: "prov_b" });
    expect(withoutDraft(f, "prov_b")).toMatchObject({ activeId: "prov_a" });
    expect(withoutDraft(withoutDraft(f, "prov_b"), "prov_a")).toEqual({ drafts: [], activeId: "" });
  });

  it("能保存的时候什么都不说;不能的时候原因是一句给人读的话", () => {
    expect(formProblem(form())).toBeNull();
    expect(formProblem({ ...form(), drafts: [] }), "一条都没有也可以保存(回到「还没接上模型」)").toBeNull();
    expect(formProblem(withForm({ drafts: [entry({ provider: "", label: "新的" })] }))).toBe("「新的」还没选供应商");
    expect(formProblem(withForm({ drafts: [entry({ modelId: "", label: "" })] }))).toBe("「新条目」还没选模型");
    expect(formProblem(withForm({ activeId: "prov_gone" }))).toBe("还没选默认那一条");
    expect(formProblem(withForm({ cwd: "   " }))).toBe("工作目录不能是空的");
    expect(formProblem(withForm({ personaName: "" }))).toBe("显示名不能是空的");
  });
});

describe("设置页 · 一条在列表行上的一句话", () => {
  it("供应商 · 模型 · 上下文长度 · 思考:档位;目录里没有的原样显示 id,不猜", () => {
    expect(entryLine(entry(), CATALOG)).toBe("Z.AI Coding CN · GLM-5.4 · 1000K · 思考:关闭");
    expect(entryLine(entry({ provider: "nope", modelId: "m-x" }), CATALOG)).toBe("nope · m-x · 思考:关闭");
    expect(entryLine(entry({ provider: "", modelId: "", thinkingLevel: "high" }), CATALOG)).toBe("未选供应商 · 未选模型 · 思考:高");
  });

  it("思考档的五档都有中文说法(闭集逐项对齐,不出现取值名)", () => {
    expect([...THINKING_LEVELS].sort()).toEqual(Object.keys(THINKING_LABEL).sort());
    for (const lv of THINKING_LEVELS) {
      expect(THINKING_LABEL[lv], lv).toMatch(/^[\u4e00-\u9fff]+$/);
    }
    expect(THINKING_LABEL).toEqual({ off: "关闭", minimal: "最低", low: "低", medium: "中", high: "高" });
  });

  it("换供应商之后模型落到那一家的第一个", () => {
    expect(modelAfterProviderChange(CATALOG, "mm")).toBe("m3");
    expect(modelAfterProviderChange(CATALOG, "nope")).toBe("");
  });
});

// ── ② 真渲染 ────────────────────────────────────────────────────────

const listProps = (drafts: readonly DraftProvider[], over: Partial<ComponentProps<typeof ModelEntryList>> = {}): ComponentProps<typeof ModelEntryList> => ({
  drafts, openId: null, activeId: "prov_a", catalog: CATALOG,
  onToggle: noop, onSetDefault: noop, onChange: noop, onRemove: noop, ...over,
});

describe("设置页 · 模型服务一条一行", () => {
  const two = [entry(), entry({ id: "prov_b", label: "备用", provider: "mm", modelId: "m3", thinkingLevel: "high" })];

  it("一条一个 `.ss-entry`,收着的时候只有名字与一句话,没有字段", () => {
    const html = renderToStaticMarkup(createElement(ModelEntryList, listProps(two)));
    expect(html.match(/class="ss-entry"/g)).toHaveLength(2);
    expect(html).toContain("主力");
    expect(html).toContain("Z.AI Coding CN · GLM-5.4 · 1000K · 思考:关闭");
    expect(html).toContain("备用");
    expect(html).not.toContain('data-role="model-fields"');
    expect(html).not.toContain("<select");
  });

  it("「默认」是真的单选:同名互斥,只有默认那条勾着;表头写着「默认」", () => {
    const html = renderToStaticMarkup(createElement(ModelEntryList, listProps(two)));
    expect(html.match(/type="radio"/g)).toHaveLength(2);
    expect(html.match(/type="radio" name="default-entry"[^>]*checked=""/g) ?? []).toHaveLength(1);
    expect(html).toContain('aria-label="把「主力」设为默认"');
    expect(visible(html)).toContain("默认");
  });

  it("点开那一条才有字段,标签全是普通话;思考档是中文档位;「删除这一条」只在点开的那条里", () => {
    const html = renderToStaticMarkup(createElement(ModelEntryList, listProps(two, { openId: "prov_b" })));
    const text = visible(html);
    for (const label of ["名字", "供应商", "模型", "思考深度", "密钥", "接口地址"]) expect(text, label).toContain(label);
    // 输入框里的提示语在 placeholder 里(不在可见正文里)—— 比原始标记
    expect(html).toContain('placeholder="已保存 —— 留空就不改"');
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('aria-expanded="false"');
    expect(html.match(/删除这一条/g)).toHaveLength(1);
    // 展开的那条里:思考档五个中文档位;没有取值名
    const open = html.slice(html.indexOf('data-open="true"'));
    for (const lv of ["关闭", "最低", "低", "中", "高"]) expect(visible(open), lv).toContain(lv);
    expect(open).not.toMatch(/>off<|>minimal<|>medium<|>high</);
  });

  it("单条的面:没存过密钥时提示「粘贴这一家的密钥」;存过就提示留空不改", () => {
    const props = (d: DraftProvider): ComponentProps<typeof ModelEntry> => ({
      draft: d, open: true, isDefault: true, catalog: CATALOG, onToggle: noop, onSetDefault: noop, onChange: noop, onRemove: noop,
    });
    expect(renderToStaticMarkup(createElement(ModelEntry, props(entry({ hasApiKey: false }))))).toContain("粘贴这一家的密钥");
    expect(renderToStaticMarkup(createElement(ModelEntry, props(entry())))).toContain("已保存 —— 留空就不改");
    expect(renderToStaticMarkup(createElement(ModelEntry, props(entry({ apiKey: "sk-typed" }))))).toContain('value="sk-typed"');
  });
});

describe("设置页 · 按角色指定", () => {
  const two = [entry(), entry({ id: "prov_b", label: "备用", provider: "mm", modelId: "m3" })];

  it("五个角色各一行;「跟随默认」后面带着默认那条的名字;指到已删条目的选择回落成跟随默认", () => {
    const html = renderToStaticMarkup(
      createElement(RoleModelRows, { drafts: two, activeId: "prov_a", roleModels: { coding_worker: "prov_gone", research_worker: "prov_b" }, catalog: CATALOG, onPick: noop }),
    );
    const text = visible(html);
    for (const role of ["业务经理", "项目经理", "研究员", "工程师", "质检"]) expect(text, role).toContain(role);
    expect(text).toContain("跟随默认(主力 · GLM-5.4)");
    expect(text).toContain("备用 · MiniMax-M3");
    expect(html.match(/<select/g)).toHaveLength(5);
    // 工程师那条指向的条目已经不在了 ⇒ 选中的是「跟随默认」,不是空选中
    const cw = html.slice(html.indexOf("工程师"), html.indexOf("质检"));
    expect(cw).toMatch(/<option value="" selected="">/);
  });
});

describe("设置页 · 「模型」整段(真渲染)", () => {
  const body = (drafts: readonly DraftProvider[], catalogState = remoteListOf(CATALOG, false, null)): string =>
    renderToStaticMarkup(
      createElement(ModelSectionBody, {
        form: { ...form(), drafts, activeId: drafts[0]?.id ?? "" },
        catalog: CATALOG,
        catalogState,
        onCatalogRetry: noop,
        openId: null,
        onToggle: noop,
        onAdd: () => "",
        onChange: noop,
      }),
    );
  const two = [entry(), entry({ id: "prov_b", label: "备用", provider: "mm", modelId: "m3" })];

  it("一条都没有 ⇒ 空态 + 添加;一条 ⇒ 没有「按角色指定」;两条 ⇒ 有", () => {
    const none = body([]);
    expect(visible(none)).toContain("还没有接上模型");
    expect(none).toContain("添加");
    expect(none).not.toContain('data-role="role-models-block"');
    const one = body([entry()]);
    expect(one).not.toContain('data-role="role-models-block"');
    expect(visible(one)).toContain("五个角色都用这一条");
    const both = body(two);
    expect(both).toContain('data-role="role-models-block"');
    expect(visible(both)).toContain("没指定的角色跟随默认那一条");
  });

  it("模型目录还在读 / 读不到 ⇒ 整段如实说,不给任何输入(下拉是空的,渲染出来像「没有可选的供应商」)", () => {
    const loading = body(two, remoteListOf([], true, null));
    expect(visible(loading)).toContain("读取中");
    expect(loading).not.toContain("<select");
    const failed = body(two, remoteListOf([], false, "500"));
    expect(visible(failed)).toContain("读不到模型目录:500");
    expect(failed).toContain("重试");
    expect(failed).not.toContain("<select");
  });
});

describe("设置页 · 保存条", () => {
  const bar = (over: Partial<ComponentProps<typeof SaveBar>> = {}): string =>
    renderToStaticMarkup(createElement(SaveBar, {
      state: { kind: "dirty", problem: null }, saving: false, error: null,
      onSave: noop, onDiscard: noop, onStay: noop, onDiscardAndLeave: noop, ...over,
    }));

  it("没改过 ⇒ 什么都不渲染(没有永远亮着的保存)", () => {
    expect(saveBarState(false, false, null)).toEqual({ kind: "hidden" });
    expect(bar({ state: { kind: "hidden" } })).toBe("");
  });

  it("改过 ⇒ 一句话 + 放弃修改 + 保存(可点)", () => {
    const html = bar();
    expect(visible(html)).toContain("有未保存的修改");
    expect(html).toContain("放弃修改");
    // 主按钮要带基类:只挂 `-primary` 那个类没有内边距(走查量到 26×24,字贴着边)。
    expect(html).toMatch(/<button type="button" class="sansheng-button sansheng-button-primary">保存<\/button>/);
    expect(html).not.toContain("放弃修改并离开");
  });

  it("不能保存的原因写在条上,保存是灰的(原因不清掉就存不了)", () => {
    const html = bar({ state: { kind: "dirty", problem: "「新的」还没选模型" } });
    expect(visible(html)).toContain("有未保存的修改 —— 「新的」还没选模型");
    expect(html).toMatch(/sansheng-button-primary" disabled="">保存/);
  });

  it("被拦下的那一款:说清为什么没跳,给出留下 / 放弃并离开", () => {
    expect(saveBarState(true, true, null)).toEqual({ kind: "blocked", problem: null });
    const html = bar({ state: { kind: "blocked", problem: null } });
    expect(visible(html)).toContain("刚才没有跳转 —— 这里有未保存的修改");
    expect(html).toContain("继续编辑");
    expect(html).toContain("放弃修改并离开");
  });

  it("保存失败:服务端的原话在条上(不是一句「保存失败」)", () => {
    expect(visible(bar({ error: "providers 必须是数组" }))).toContain("没保存上:providers 必须是数组");
  });
});

// ── ③ 源码哨兵 ──────────────────────────────────────────────────────

describe("设置页 · 分段在地址里", () => {
  it("四段,顺序固定:模型 / 职责 / 飞书 / 通用;缺省是模型且不写进地址", () => {
    expect(SETTINGS_SECTIONS).toEqual(["models", "duties", "feishu", "general"]);
    expect(settingsSectionOf(parseHash("#/settings"))).toBe("models");
    expect(settingsSectionOf(parseHash("#/settings?section=general"))).toBe("general");
    expect(settingsSectionOf(parseHash("#/settings?section=nope"))).toBe("models");
    expect(toHash(toSettingsSection("models"))).toBe("#/settings");
    expect(toHash(toSettingsSection("feishu"))).toBe("#/settings?section=feishu");
    expect(isSettingsSection("duties")).toBe(true);
    expect(isSettingsSection("overview")).toBe(false);
  });

  it("外壳:页签是真链接(`hrefOf`),四段各渲染自己的那一段;职责与飞书各挂一次", () => {
    const panel = source("components/settings/SettingsPanel.tsx");
    expect(panel).toContain("hrefOf={(key) => toHash(toSettingsSection(key))}");
    expect(panel.match(/<DutySection \/>/g)).toHaveLength(1);
    expect(panel.match(/<FeishuSection \/>/g)).toHaveLength(1);
    expect(panel.match(/<ModelSection\b/g)).toHaveLength(1);
    expect(panel.match(/<GeneralSection\b/g)).toHaveLength(1);
    expect(source("App.tsx")).toContain("<SettingsPanel section={settingsSectionOf(loc)} navigate={navigate} />");
  });

  it("四段的名字都在,且与分段一一对应", () => {
    const panel = source("components/settings/SettingsPanel.tsx");
    for (const label of ["模型", "职责", "飞书", "通用"]) expect(panel, label).toContain(`${label}"`);
    const text = visible(
      renderToStaticMarkup(
        createElement(Seg, {
          ariaLabel: "设置的分段", value: "models",
          hrefOf: (k: string) => toHash(toSettingsSection(k as "models" | "duties" | "feishu" | "general")),
          items: SETTINGS_SECTIONS.map((key) => ({ key, label: key })),
        }),
      ),
    );
    expect(text).toBe("modelsdutiesfeishugeneral");
  });
});

describe("设置页 · 离开守卫真的接在导航上", () => {
  it("没登记守卫 ⇒ 哪都能去;登记了 ⇒ 由它说了算;撤下之后又是哪都能去", () => {
    const chat = parseHash("#/chat");
    expect(leaveAllowed(chat)).toBe(true);
    setLeaveGuard((target) => target.route === "settings");
    expect(leaveAllowed(chat), "换页被拦").toBe(false);
    expect(leaveAllowed(parseHash("#/settings?section=general")), "同一页里切分段放行").toBe(true);
    setLeaveGuard(null);
    expect(leaveAllowed(chat)).toBe(true);
  });

  it("路由的三处(换页 / 改参数 / 浏览器的前进后退)都先问守卫", () => {
    const router = source("app/router.ts");
    expect(router.match(/leaveAllowed\(/g)).toHaveLength(3);
    expect(router).toMatch(/const navigate = useCallback\(\(next: AppLocation\) => \{\s*if \(!leaveAllowed\(next\)\) return;/);
    // 浏览器的前进后退不经过 navigate ⇒ 在 hashchange 那里问,拦下后把地址改回去。
    // 压一条新的(pushState)而不是改写后退落到的那个条目(replaceState)—— 后者每按一次后退就吃掉一条历史
    expect(router).toContain('window.history.pushState(null, "", toHash(locRef.current))');
    expect(router).not.toMatch(/replaceState\(null, "", toHash\(locRef\.current\)\)/);
    // 拦下之后要把地址改回「用户以为自己在的那一页」—— 它随每一次地址变化更新(真链接 / 前进后退不走 navigate)
    expect(router).toContain("locRef.current = parsed;");
  });

  it("面板只在改过之后登记守卫;同一页里切分段放行;关标签页 / 刷新那一道也只在改过之后问", () => {
    // 2026-12-08(P7b):这三段收进了 `useLeaveGuard`(角色配置页与成员卡也调它)——
    // 面板只负责说「改没改过」与「哪些导航算还在这一页里」。
    const panel = source("components/settings/SettingsPanel.tsx");
    expect(panel).toContain('useLeaveGuard({ dirty, inPage: (target) => target.route === "settings" })');
    const hook = source("app/leaveGuard.ts");
    expect(hook).toMatch(/if \(!dirty\) \{\s*setLeaveGuard\(null\);/);
    expect(hook).toContain("if (inPageRef.current(target)) return true;");
    expect(hook).toMatch(/if \(!dirty\) return;\s*const ask = \(e: BeforeUnloadEvent\)/);
    expect(hook).toContain('window.addEventListener("beforeunload", ask)');
    // 被拦下的那一次:保存成功之后替用户走 / 放弃并离开 —— 两处都从钩子拿去处
    expect(panel.match(/const target = guard\.release\(\);/g)).toHaveLength(2);
    expect(panel).toContain("if (target !== null) navigate(target);");
    // 仪器自检:守卫的登记语句确实不在面板里了
    expect(panel).not.toMatch(/setLeaveGuard\(/);
  });
});

describe("设置页 · 表单的基准与读面", () => {
  it("草稿依据的是「自己保存过的那一份」,不是 store 里实时那份(飞书开关一拨不会冲掉改到一半的模型)", () => {
    const panel = source("components/settings/SettingsPanel.tsx");
    expect(panel).toContain("useRef<SettingsPublic | null>(storeSettings)");
    expect(panel).toContain("const settings = baseRef.current;");
    expect(panel).toContain("isDirty(settings, form)");
    // 那个只在「设置第一次读到」时跑一次的 effect 是唯一一处订阅它的地方
    expect(panel.match(/\[storeSettings\]/g)).toHaveLength(1);
    // 保存成功 / 放弃并离开 / 先存再走:基准换成服务端存下的那一份,被拦下的那一跳真的走
    expect(panel).toContain("baseRef.current = saved;");
    expect(panel.match(/if \(target !== null\) navigate\(target\);/g)).toHaveLength(2);
    // 飞书那一节不在表单里:保存时原样带回 store 里那一份 —— 带丢了,一次保存就把飞书的设置清回默认
    expect(panel).toContain("feishu: storeSettings?.feishu ?? FEISHU_FALLBACK,");
  });

  it("模型目录:还在读 / 读不到 / 读到了是三种(读不到给重试);没有 providersLoaded 不算读到", () => {
    const panel = source("components/settings/SettingsPanel.tsx");
    expect(panel).toContain("remoteListOf(catalog, !providersLoaded, providersError)");
    expect(panel).toContain("onCatalogRetry={() => void loadProviders()}");
    // 目录由这一页自己拉(进页面一次 + 点重试一次)—— 不拉的话下拉里永远是空的
    expect(panel.match(/void loadProviders\(\)/g)).toHaveLength(2);
    const body = source("components/settings/ModelSection.tsx");
    // 读失败 / 读不到时那一句怎么说,由上面「模型整段(真渲染)」那两条直接比渲染结果
    expect(body).toContain("onRetry={props.onCatalogRetry}");
    // 列表上的删除走 withoutDraft:删的正好是默认那条时,默认跟着落到剩下的第一条
    expect(body).toContain("onRemove={(id) => props.onChange(withoutDraft(form, id))}");
    const store = source("stores/settings.ts");
    expect(store.match(/providersLoaded: true/g)).toHaveLength(2);
    // 读失败也要留下原因(否则首帧的空目录会被读面当成「读到了,是没有」)
    expect(store).toContain("providersError: errorMessage(e), providersLoaded: true");
  });
});

describe("设置页 · 没有一个英文标签,重置不与保存挨着", () => {
  it("模型与通用两段里没有 Provider / Model / API Key / Base URL / 取值名", () => {
    const files = ["components/settings/ModelSection.tsx", "components/settings/GeneralSection.tsx", "components/settings/SettingsPanel.tsx", "components/settings/settingsForm.ts"];
    for (const rel of files) {
      for (const bad of ENGLISH) expect(source(rel), `${rel} 里还有 ${bad}`).not.toMatch(bad);
    }
  });

  it("仪器自检:旧写法会被上面那条抓到(标签 / 占位 / 直接渲染取值名)", () => {
    const good = source("components/settings/ModelSection.tsx");
    for (const [from, to] of [
      ['label="供应商"', 'label="Provider"'],
      ['label="模型"', 'label="Model"'],
      ['label="密钥"', 'label="API Key"'],
      ['{THINKING_LABEL[lv]}', '{lv}'],
    ]) {
      expect(good).toContain(from);
      const bad = good.replace(from, to);
      expect(ENGLISH.some((rx) => rx.test(bad)), `${to} 没被抓到`).toBe(true);
    }
    // 「ProviderInfo」「ModelEntry」这种标识符不算(词边界)
    expect(/\bProvider\b/.test("type ProviderInfo")).toBe(false);
    expect(/\bModel\b/.test("import { ModelEntry }")).toBe(false);
  });

  it("重置在「通用」的最末尾;保存条里没有它;确认语里写着「找不回来」", () => {
    const general = source("components/settings/GeneralSection.tsx");
    expect(general.trim().endsWith("<ResetSection />\n    </>\n  );\n}")).toBe(true);
    const panel = source("components/settings/SettingsPanel.tsx");
    expect(panel).not.toContain("resetData");
    expect(panel).not.toContain("window.confirm");
    const reset = source("components/settings/ResetSection.tsx");
    expect(reset).toContain("找不回来");
    expect(reset).toContain("设置、密钥与角色的配置保留");
    // 文案与实现对齐:只清表、不动文件(判据在 host/reset.ts 的 PLATFORM_DATA_TABLES)
    expect(reset).toContain("保留:设置与密钥、角色的配置与备份、日志,以及磁盘上的文件");
    // 清完真的刷新:这个标签页还攥着重置之前拉到的项目 / 对话,而它们看起来完全正常
    expect(reset).toContain("window.location.reload()");
  });
});
