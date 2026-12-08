#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
变异自检:企业级打磨 P4「设置页:分段、没保存的修改、普通话的标签」(2026-12-07)

  F · settingsForm.ts(纯函数)     —— 改没改是比出来的 / 新条目带 id / 发给服务端的那一份 / 保存前的拦阻
  M · ModelSection.tsx             —— 一条一行、默认是单选、展开才有字段、按角色指定两条以上才有、目录读不到
  P · SaveBar.tsx + SettingsPanel —— 保存条三种样子 / 离开守卫的接线 / 表单的基准 / 飞书那一份原样带回
       (2026-12-08 P7b:保存条挪到 components/ui/SaveBar.tsx;守卫的三段收进 app/leaveGuard.ts 的 useLeaveGuard)
  K · stores/settings.ts           —— 模型目录读到 / 读不到都算「查过了」
  R · app/router.ts · leaveGuard   —— 换页 / 改参数 / 前进后退三处先问守卫
  G · GeneralSection.tsx           —— 工作目录要重启才生效的那一行
  X · styles/globals.css           —— 主按钮自己带齐几何
  H · host/serve.ts                —— 保存设置不打断正在跑的那一轮(宿主级,真 HTTP)
  Z · ResetSection.tsx             —— 清完真的刷新

纪律(AGENTS.md「测试判据:变异自检要真的改坏一遍」):
- 每条变异必须真的改写语句(不是加注释),并在改后断言「那一行确实变了」;
- 每条**点名**它该弄红哪份测试(只跑那一份;点名的那份没红 = 没咬合);
- 另有一条**负对照**(只往注释里写旧写法)必须保持全绿;
- 只认 Failed Tests(Transform failed / Failed Suites 不算数);
- 用内存里的原文写回复原,断言逐字相同(不用 git checkout)。
"""
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

T_PAGE = "tests/web/settings-page.test.ts"
T_CWD = "tests/web/settings-cwd-restart.test.ts"
T_FLOOR = "tests/web/ui-floor.test.ts"
T_INFLIGHT = "tests/platform/settings-save-inflight.test.ts"
TESTS = [T_PAGE, T_CWD, T_FLOOR, T_INFLIGHT]

FORM = "web/src/components/settings/settingsForm.ts"
MODEL = "web/src/components/settings/ModelSection.tsx"
PANEL = "web/src/components/settings/SettingsPanel.tsx"
# 2026-12-08 锚点随迁(企业级打磨 P7b):保存条挪成通用件 `components/ui/SaveBar.tsx` ——
# 角色配置页与成员卡「没保存就走」也用它。P1–P6 钉的那几行原文不变,只是换了文件。
BAR = "web/src/components/ui/SaveBar.tsx"
GENERAL = "web/src/components/settings/GeneralSection.tsx"
RESET = "web/src/components/settings/ResetSection.tsx"
STORE = "web/src/stores/settings.ts"
ROUTER = "web/src/app/router.ts"
GUARD = "web/src/app/leaveGuard.ts"
CSS = "web/src/styles/globals.css"
SERVE = "src/platform/host/serve.ts"

SNAPSHOT = "[d.id, d.label, d.provider, d.modelId, d.baseUrl, d.thinkingLevel, d.apiKey]"
SNAPSHOT_NO_KEY = "[d.id, d.label, d.provider, d.modelId, d.baseUrl, d.thinkingLevel]"
DIRTY = "return saved === null ? false : snapshotOf(formOf(saved)) !== snapshotOf(form);"
INFLIGHT_BLOCK = (
    "      if (inflight.has(key)) {\n"
    "        deferredDisposes.add(key);\n"
    "        deferred += 1;\n"
    "        continue;\n"
    "      }\n"
)
# 2026-12-08 锚点随迁(按钮档位):主按钮的几何不再写在它自己的块里,而是与次要按钮共用的那一条规则
# (`.sansheng-button, .sansheng-button-primary`)—— 那一次收拢之前的原文见 git log。两条变异的意思不变:
# 「几何必须在样式表里」—— 去掉内边距 / 去掉边框,底线哨兵都要红。
PRIMARY_BLOCK = (
    "  .sansheng-button-primary {\n"
    "    border: 1px solid var(--jade);\n"
)
PRIMARY_GEOMETRY = (
    "    gap: var(--button-gap);\n"
    "    min-height: var(--button-height-sm);\n"
    "    padding: 4px var(--button-padding-x);\n"
)
# 去掉内边距 / 去掉边框的两种写法(写字面量,不用 `.replace` —— 静态审计只认常量)
PRIMARY_NO_PADDING = (
    "    gap: var(--button-gap);\n"
    "    min-height: var(--button-height-sm);\n"
)
PRIMARY_NO_BORDER = (
    "  .sansheng-button-primary {\n"
)

# (编号, 文件, 原文, 变异后, 期望变红?)
MUTATIONS = [
    # ── F · 纯函数 ──
    ("F1", FORM, SNAPSHOT, SNAPSHOT_NO_KEY, True),
    ("F2", FORM, DIRTY, "return saved === null ? false : snapshotOf(form) !== snapshotOf(form);", True),
    ("F3", FORM,
     'return `prov_${[...bytes].map((b) => b.toString(16).padStart(2, "0")).join("")}`;',
     'return `p_${[...bytes].map((b) => b.toString(16).padStart(2, "0")).join("")}`;', True),
    ("F4", FORM, "globalThis.crypto.getRandomValues(bytes);", "bytes.fill(0);", True),
    ("F5", FORM, "apiKey: d.apiKey,", 'apiKey: "",', True),
    ("F6", FORM, '...(d.baseUrl !== "" ? { baseUrl: d.baseUrl } : {}),', "baseUrl: d.baseUrl,", True),
    ("F7", FORM,
     'if (id !== undefined && id !== "" && ids.has(id)) out[role as ProjectRole] = id;',
     'if (id !== undefined && id !== "") out[role as ProjectRole] = id;', True),
    ("F8", FORM,
     'activeId: form.activeId === id ? (drafts[0]?.id ?? "") : form.activeId',
     "activeId: form.activeId", True),
    ("F9", FORM, '  if (form.cwd.trim() === "") return "工作目录不能是空的";\n', "", True),
    ("F10", FORM,
     '  if (form.drafts.length > 0 && !form.drafts.some((d) => d.id === form.activeId)) return "还没选默认那一条";\n',
     "", True),
    ("F11", FORM, " · 思考:${THINKING_LABEL[d.thinkingLevel]}", " · 思考:${d.thinkingLevel}", True),
    ("F12", FORM, 'minimal: "最低",', 'minimal: "minimal",', True),
    ("F13", FORM, 'return catalog.find((p) => p.id === providerId)?.models[0]?.id ?? "";', 'return "";', True),
    ("F14", FORM, '    thinkingLevel: "medium",', '    thinkingLevel: "high",', True),
    ("F15", FORM,
     "return saved === null ? false : snapshotOf(formOf(saved)) !== snapshotOf(form);",
     "return saved === null ? true : snapshotOf(formOf(saved)) !== snapshotOf(form);", True),
    # ── M · 「模型」那一段 ──
    ("M1", MODEL, 'name="default-entry"', "name={`default-${d.id}`}", True),
    ("M2", MODEL, "isDefault={d.id === props.activeId}", "isDefault", True),
    ("M3", MODEL,
     '{props.open && (\n        <div className="ss-entry-fields"',
     '{true && (\n        <div className="ss-entry-fields"', True),
    ("M4", MODEL, '<Field label="供应商">', '<Field label="Provider">', True),
    ("M5", MODEL, "{THINKING_LABEL[lv]}", "{lv}", True),
    ("M6", MODEL, 'value={ids.has(picked) ? picked : ""}', "value={picked}", True),
    ("M7", MODEL,
     "onRemove={(id) => props.onChange(withoutDraft(form, id))}",
     "onRemove={(id) => props.onChange({ drafts: form.drafts.filter((d) => d.id !== id) })}", True),
    ("M8", MODEL, "{form.drafts.length >= 2 ? (", "{form.drafts.length >= 1 ? (", True),
    ("M9", MODEL, "      onRetry={props.onCatalogRetry}\n", "", True),
    ("M10", MODEL, "errorLabel={CATALOG_UNREAD}", 'errorLabel=""', True),
    # ── P · 外壳:保存条 / 离开守卫 / 表单的基准 ──
    ("P1", BAR, 'if (blocked) return { kind: "blocked", problem };\n', "", True),
    ("P2", BAR, 'if (state.kind === "hidden") return null;\n', "", True),
    ("P3", BAR, "disabled={state.problem !== null || props.saving}", "disabled={false}", True),
    ("P4", BAR, 'className="sansheng-button sansheng-button-primary"', 'className="sansheng-button"', True),
    ("P5", BAR,
     'const lead = state.kind === "blocked" ? "刚才没有跳转 —— 这里有未保存的修改" : "有未保存的修改";',
     'const lead = "有未保存的修改";', True),
    ("P6", BAR, "          没保存上:{props.error}\n", "", True),
    ("P7", GUARD,
     "if (!dirty) {\n      setLeaveGuard(null);\n      setBlocked(false);",
     "if (true) {\n      setLeaveGuard(null);\n      setBlocked(false);", True),
    ("P8", PANEL, "baseRef.current = saved;\n", "", True),
    ("P9a", PANEL,
     "      setReceipt(saveReceipt(saved, effectiveCwd));\n      if (target !== null) navigate(target);\n",
     "      setReceipt(saveReceipt(saved, effectiveCwd));\n", True),
    ("P9b", PANEL,
     "    discard();\n    if (target !== null) navigate(target);\n",
     "    discard();\n", True),
    ("P10", PANEL, "  useEffect(() => {\n    void loadProviders();\n  }, [loadProviders]);\n", "", True),
    ("P11", PANEL,
     "remoteListOf(catalog, !providersLoaded, providersError)",
     "remoteOf(catalog, providersError, !providersLoaded)", True),
    ("P12", GUARD, '    window.addEventListener("beforeunload", ask);\n', "", True),
    ("P13", PANEL, 'inPage: (target) => target.route === "settings"', "inPage: () => true", True),
    ("P14", PANEL, "feishu: storeSettings?.feishu ?? FEISHU_FALLBACK,", "feishu: FEISHU_FALLBACK,", True),
    # ── K · 模型目录读到了 / 读不到 ──
    ("K1", STORE,
     "set({ providers: [], providersError: errorMessage(e), providersLoaded: true });",
     "set({ providers: [], providersError: errorMessage(e) });", True),
    ("K2", STORE,
     "set({ providers: [], providersError: errorMessage(e), providersLoaded: true });",
     "set({ providers: [], providersLoaded: true });", True),
    # ── R · 路由与守卫 ──
    ("R1", ROUTER, "    if (!leaveAllowed(next)) return;\n    locRef.current = next;", "    locRef.current = next;", True),
    ("R2", ROUTER, "!leaveAllowed(parsed) && ", "", True),
    ("R3", ROUTER, "        if (!leaveAllowed(next)) return prev;\n", "", True),
    ("R4", ROUTER, "      locRef.current = parsed;\n", "", True),
    # 拦下之后改写历史条目(每按一次后退吃掉一条历史)而不是压一条新的
    ("R6", ROUTER,
     'window.history.pushState(null, "", toHash(locRef.current));',
     'window.history.replaceState(null, "", toHash(locRef.current));', True),
    ("R5", GUARD, "return guard === null || guard(target);", "return true;", True),
    # ── G · 工作目录要重启才生效 ──
    ("G1", PANEL, "effectiveCwd !== null && saved.cwd !== effectiveCwd", "effectiveCwd !== null && saved.cwd === effectiveCwd", True),
    ("G2", GENERAL, "{props.cwdPendingRestart && (", "{false && (", True),
    # ── X · 主按钮的几何 ──
    ("X1", CSS, PRIMARY_GEOMETRY, PRIMARY_NO_PADDING, True),
    ("X2", CSS, PRIMARY_BLOCK, PRIMARY_NO_BORDER, True),
    # ── H · 保存设置不打断正在跑的那一轮 ──
    ("H1", SERVE,
     'disposeAllSessionsDeferred("设置变更 —— 工作目录 / 显示名变了");',
     'disposeAllSessions("设置变更 —— 工作目录 / 显示名变了");', True),
    ("H2", SERVE, INFLIGHT_BLOCK, "      deferredDisposes.add(key);\n", True),
    # ── Z · 清完真的刷新 ──
    ("Z1", RESET, "window.setTimeout(() => window.location.reload(), 900);", "window.setTimeout(() => undefined, 900);", True),
    # ── 负对照:只往注释里写旧写法 —— 判据读的是行为 / 渲染结果 / 语句,必须保持全绿 ──
    ("N1", FORM,
     "export function isDirty(saved: SettingsPublic | null, form: SettingsForm): boolean {",
     "// 以前这里写的是「改过 = 表单摸过」,任何一个输入框动过就算。\n"
     "export function isDirty(saved: SettingsPublic | null, form: SettingsForm): boolean {", False),
]

TESTS_OF = {
    "H1": [T_INFLIGHT], "H2": [T_INFLIGHT],
    "G1": [T_CWD], "G2": [T_CWD],
    "X1": [T_FLOOR], "X2": [T_FLOOR],
    "N1": TESTS,
}


def tests_of(mid: str) -> list[str]:
    return TESTS_OF.get(mid, [T_PAGE])


def run_failed_tests(tests: list[str]) -> int:
    """Failed Tests 的条数。编译 / 套件级红不算数 —— 那是判据根本没被问到。"""
    r = subprocess.run(["npx", "vitest", "--run", *tests], capture_output=True, text=True, cwd=ROOT, timeout=900)
    out = r.stdout + r.stderr
    if "Transform failed" in out or "Failed Suites" in out:
        return 0
    m = re.search(r"Tests\s+(\d+) failed", out)
    return int(m.group(1)) if m else 0


def main() -> int:
    ok = True
    red = 0
    for mid, rel, old, new, expect_red in MUTATIONS:
        path = ROOT / rel
        orig = path.read_text(encoding="utf-8")
        assert orig.count(old) == 1, f"{mid}: 锚点应恰有一处,实得 {orig.count(old)}: {rel} :: {old[:50]!r}"
        mutated = orig.replace(old, new, 1)
        assert mutated != orig, f"{mid}: 变异未生效: {rel}"
        path.write_text(mutated, encoding="utf-8")
        assert path.read_text(encoding="utf-8") == mutated, f"{mid}: 写盘后读回来不一样"
        n = run_failed_tests(tests_of(mid))
        # 立刻复原(下一条从干净的树出发),并逐字核对。
        path.write_text(orig, encoding="utf-8")
        assert path.read_text(encoding="utf-8") == orig, f"{mid}: 还原失败"
        caught = (n > 0) if expect_red else (n == 0)
        ok = ok and caught
        red += 1 if (expect_red and n > 0) else 0
        tag = "OK " if caught else "MISS"
        print(f"{tag} {mid} ({rel})  指定测试 {'变红' if n > 0 else '全绿'}(Failed Tests = {n})  期望{'变红' if expect_red else '全绿'}")
    final = run_failed_tests(TESTS)
    total_red = sum(1 for m in MUTATIONS if m[4])
    if ok and final == 0:
        print(f"\n全部 {len(MUTATIONS)} 条变异符合预期({red} 条实测变红 / 应红 {total_red}、1 条负对照全绿),还原后全绿。")
        return 0
    if final != 0:
        print("\n还原后没有回到全绿 —— 先查这个。")
    return 1


if __name__ == "__main__":
    sys.exit(main())
