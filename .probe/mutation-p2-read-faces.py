#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
变异自检:企业级打磨 P2「读面如实 + 空态 / 错误态」的判据(2026-12-07)

  L · tests/platform/settings-live.test.ts   —— 顶栏读的两个读面 = 此刻生效的;就绪帧不带占位字段
  S · tests/web/setup-state.test.ts           —— 首启四态;设置 store 两个读面的错误分开记
  E · tests/web/empty-states.test.ts          —— 空态:不是加载态、不说开发者口吻、该给动作的地方给真链接
  R · tests/web/error-display.test.ts         —— 供应商故障拆成「一句话 / 下一步 / 原文折叠」
        + tests/platform/provider-failure.test.ts(R6:服务端的结构化说明)
        + tests/platform/workspace-scan.test.ts(R9:上屏的原话里不写 markdown 记号)
  G · tests/web/goal-markdown.test.ts         —— 目标里的 markdown 记号不裸露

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

T_LIVE = "tests/platform/settings-live.test.ts"
T_SETUP = "tests/web/setup-state.test.ts"
T_EMPTY = "tests/web/empty-states.test.ts"
T_ERROR = "tests/web/error-display.test.ts"
T_GOAL = "tests/web/goal-markdown.test.ts"
TESTS = [
    T_LIVE, T_SETUP, T_EMPTY, T_ERROR, T_GOAL,
    "tests/platform/provider-failure.test.ts", "tests/platform/workspace-scan.test.ts",
]

SERVE_EFFECTIVE = """    effective: () => {
      const entry = entryForRole(null);
      return {
        personaName: booted.settingsStore.load().personaName,
        modelId: entry?.modelId ?? null,
        provider: entry?.provider ?? null,
        hasAnyProvider: entry !== null,
      };
    },
"""

# (编号, 文件, 原文, 变异后, 期望变红?)
MUTATIONS = [
    # ── L · 读面读当前设置 ──
    ("L1", "src/platform/host/serve.ts", SERVE_EFFECTIVE,
     "    effective: () => ({ personaName: booted.settings.personaName, modelId: booted.provider?.modelId ?? null, "
     "provider: booted.provider?.provider ?? null, hasAnyProvider: booted.provider !== null }),\n", True),
    ("L2", "src/platform/transport/http.ts",
     "      modelId: eff.modelId,\n      provider: eff.provider,\n",
     "      modelId: deps.modelId,\n      provider: deps.provider,\n", True),
    ("L3", "src/platform/transport/http.ts",
     "personaName: eff.personaName, hasAnyProvider: eff.hasAnyProvider });",
     "personaName: deps.personaName, hasAnyProvider: deps.hasAnyProvider });", True),
    ("L4", "src/platform/transport/hub.ts",
     'this.sendTo(ws, { type: "ready" });',
     'this.sendTo(ws, { type: "ready", modelId: null, provider: null, cwd: "" });', True),
    # ── S · 首启四态 ──
    ("S1", "web/src/entities/setup.ts",
     'if (settings === null) return error === null ? "loading" : "unreadable";',
     'if (settings === null) return "unconfigured";', True),
    ("S2", "web/src/entities/setup.ts",
     'if (active === undefined || !active.hasApiKey) return "unconfigured";',
     'if (settings.providers.length === 0) return "unconfigured";', True),
    # 2026-12-07(P4):这一行多了 `providersLoaded: true`(模型目录读到 / 读不到都算「查过了」),锚点随迁。
    ("S3", "web/src/stores/settings.ts",
     "set({ providers: Array.isArray(providers) ? providers : [], providersError: null, providersLoaded: true });",
     "set({ providers: Array.isArray(providers) ? providers : [], settingsError: null, providersLoaded: true });", True),
    ("S4", "web/src/stores/settings.ts",
     "set((s) => ({ settings, settingsError: null, savedRevision: s.savedRevision + 1 }));",
     "set((s) => ({ settings, settingsError: null, savedRevision: s.savedRevision }));", True),
    ("S5", "web/src/App.tsx",
     'const needsSetup = setup === "unconfigured";',
     'const needsSetup = setup !== "ready";', True),
    ("S6", "web/src/components/settings/SetupScreens.tsx",
     'fontSize: "var(--text-body-lg)" }}>还没接上模型</div>',
     'fontSize: "var(--text-body-lg)" }}>未配置 API Key</div>', True),
    # 首启屏的「去设置」少了按钮基类(只剩上色)⇒ 24px 高的一枚小标签
    ("S7", "web/src/components/settings/SetupScreens.tsx",
     'className="sansheng-button sansheng-button-primary" style={{ marginTop: 4 }} onClick={onGo}',
     'className="sansheng-button-primary" style={{ marginTop: 4 }} onClick={onGo}', True),
    # 「重试」退回中性按钮(它是这一屏唯一该点的那个)
    ("S8", "web/src/components/settings/SetupScreens.tsx",
     'className="sansheng-button sansheng-button-primary" style={{ marginTop: 4 }} onClick={onRetry}',
     'className="sansheng-button" style={{ marginTop: 4 }} onClick={onRetry}', True),
    # ── E · 空态 ──
    ("E1", "web/src/features/memory/MemoryPage.tsx",
     '<EmptyState action={<a className="ss-link" href={toHash(toConversation(null))}>去对话</a>}>\n                还没有画像',
     "<EmptyState>\n                还没有画像", True),
    ("E2", "web/src/features/memory/MemoryPage.tsx",
     '<div className="ss-note" data-role="corpus-searching">查询中…</div>',
     "<EmptyState>查询中…</EmptyState>", True),
    ("E3", "web/src/features/projects/ProjectRecords.tsx",
     "<EmptyState>这个目录是空的</EmptyState>",
     "<EmptyState>目录为空(已读到,真没有条目)</EmptyState>", True),
    ("E4", "web/src/components/ui/primitives.tsx",
     '{action ? <div className="ss-empty-action">{action}</div> : null}',
     "{null}", True),
    ("E5", "web/src/features/works/WorksSection.tsx",
     ')?.status === "active");',
     ')?.status !== "done");', True),
    # 底座(读面四态)又拿空态壳装「加载中」(文字对、壳在说「查过了,没有」)
    # 2026-12-07(P3)锚点随迁:读失败 / 读不到两支并成一支、多了一个「重试」入口之后,行文变了,变异不变。
    ("E6", "web/src/components/ui/DataState.tsx",
     '    return <div className="ss-note">{message}</div>;\n  }\n  return <>{children(state.data)}</>;',
     '    return <ReadError error={message} label="" variant="empty" />;\n  }\n  return <>{children(state.data)}</>;', True),
    # 「读不到」不再跟着外观走(card / inline 场合掉回空态卡)
    ("E7", "web/src/components/ui/DataState.tsx",
     '<ReadError error={unavailable ?? `读不到${what}。`} label="" variant={variant} />',
     '<ReadError error={unavailable ?? `读不到${what}。`} label="" variant="note" />', True),
    # ── R · 错误条 ──
    ("R1", "web/src/entities/errorDisplay.ts",
     "if (info.retries > 0) facts.push(`已自动重试 ${info.retries} 次`);",
     "facts.push(`已自动重试 ${info.retries} 次`);", True),
    ("R2", "web/src/entities/errorDisplay.ts",
     "const title = PROVIDER_KIND_TITLE[info.kind] ?? PROVIDER_KIND_TITLE.unknown;",
     'const title = "供应商出了问题";', True),
    ("R3", "web/src/entities/errorDisplay.ts",
     "return { title: known, facts, nextStep: rest.length > 0 ? rest.join(\" \") : null, detail: null };",
     "return { title: known, facts, nextStep: rest.length > 0 ? rest.join(\" \") : null, detail: `错误码:${code}` };", True),
    # 抬头说过的事不再重复:第一段照旧上屏 ⇒ 「这一轮没有答复 / 这一轮没有给出答复」连着两行
    ("R7", "web/src/entities/errorDisplay.ts",
     "const facts = rest.length > 0 || fact === undefined || fact === known ? [] : [fact];",
     "const facts = fact === undefined ? [] : [fact];", True),
    # 「抬头 + 标点」才算可切:去掉标点这一条 ⇒ 「正在处理你上一句,…」被切成「你上一句,…」
    ("R10", "web/src/entities/errorDisplay.ts",
     "if (/^[,,:：;；]/.test(tail)) fact = tail.replace",
     "if (tail !== \"\") fact = tail.replace", True),
    # 文件系统读不到:界面的那一行退回旧写法(一句里套三个引号)
    ("R8", "web/src/features/projects/ProjectRecords.tsx",
     "<div>读不到这个项目的文件夹 —— 有没有文件、有哪些文件,现在都不知道。</div>",
     "<div>读不到这个项目的工作目录(这不是「空目录」,是「没读到」)</div>", True),
    # 服务端那句原话里又写上 markdown 记号(走查里屏幕上露着 `**不是**`)
    ("R9", "src/platform/workspace/scan.ts",
     "return unavailable(`文件夹 ${root} 打不开(系统的原话:${reason(e)})。`);",
     "return unavailable(`文件夹 ${root} 打不开。这**不是**「空目录」(系统的原话:${reason(e)})。`);", True),
    ("R4", "web/src/features/chat/ErrorNotice.tsx",
     'const quiet = error.code === "busy";',
     "const quiet = false;", True),
    ("R5", "web/src/features/chat/MessageList.tsx",
     "<ErrorNotice error={error} />",
     '<div className="font-mono">{error.code}</div>', True),
    ("R6", "src/platform/host/serve.ts",
     "        provider: {\n          kind: failure.kind,\n          ...(failure.status !== undefined ? { status: failure.status } : {}),\n"
     "          retries,\n          origin: failure.message,\n          degradedTo,\n          nextStep,\n        },\n",
     "", True),
    # ── G · 目标里的 markdown ──
    ("G1", "web/src/shared/lib/markdown.ts",
     '    .replace(/\\*\\*(?=\\S)([^*\\n]+?\\S)\\*\\*/g, "$1")\n',
     "", True),
    ("G2", "web/src/features/projects/ProjectListPage.tsx",
     "excerpt(plainGoal, 120)", "excerpt(p.goal, 120)", True),
    ("G3", "web/src/features/projects/ProjectOverview.tsx",
     "                  <div className=\"sansheng-card p-3\">\n                    <Markdown text={detail.goal} />\n                  </div>",
     '                  <div className="sansheng-card p-3 ss-body" style={{ color: "var(--bone)" }}>\n                    {detail.goal}\n                  </div>', True),
    # ── 负对照:只往注释里写旧写法 —— 判据读的是行为 / 语法树,必须保持全绿 ──
    ("N1", "web/src/components/settings/SetupScreens.tsx",
     "      <div style={{ color: \"var(--text-1)\", fontSize: \"var(--text-body-lg)\" }}>还没接上模型</div>",
     "      {/* 以前这里写的是「未配置 API Key」 */}\n      <div style={{ color: \"var(--text-1)\", fontSize: \"var(--text-body-lg)\" }}>还没接上模型</div>", False),
]

TESTS_OF = {
    "L1": [T_LIVE], "L2": [T_LIVE], "L3": [T_LIVE], "L4": [T_LIVE],
    "S1": [T_SETUP], "S2": [T_SETUP], "S3": [T_SETUP], "S4": [T_SETUP], "S5": [T_SETUP], "S6": [T_SETUP],
    "S7": [T_SETUP], "S8": [T_SETUP],
    "E1": [T_EMPTY], "E2": [T_EMPTY], "E3": [T_EMPTY], "E4": [T_EMPTY], "E5": [T_EMPTY],
    "E6": [T_EMPTY], "E7": [T_EMPTY],
    "R1": [T_ERROR], "R2": [T_ERROR], "R3": [T_ERROR], "R4": [T_ERROR], "R5": [T_ERROR],
    "R6": ["tests/platform/provider-failure.test.ts"],
    "R7": [T_ERROR], "R8": [T_ERROR], "R10": [T_ERROR],
    "R9": ["tests/platform/workspace-scan.test.ts"],
    "G1": [T_GOAL], "G2": [T_GOAL], "G3": [T_GOAL],
    "N1": TESTS,
}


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
        n = run_failed_tests(TESTS_OF[mid])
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
