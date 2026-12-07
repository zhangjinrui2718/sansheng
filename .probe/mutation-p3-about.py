#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
变异自检:企业级打磨 P3「关于页与「?」弹层给甲方看」(2026-12-07)

  A · tests/web/about-page.test.ts        —— 使用指南六段、真链接、四件事与四种读法的顺序、全页没有代码标识符、
                                             词语与限制逐条渲染、弹层三行、本机信息
  V · tests/web/ui-vocabulary.test.ts     —— 词语表不再欠账(词表哨兵直接管它)
  T · tests/web/text-budget.test.ts       —— 上屏的字一律计数(不再豁免词语表与关于页)
  E · tests/web/empty-states.test.ts      —— 「重试」入口只在读失败 / 读不到时出现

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

T_ABOUT = "tests/web/about-page.test.ts"
T_VOCAB = "tests/web/ui-vocabulary.test.ts"
T_BUDGET = "tests/web/text-budget.test.ts"
T_EMPTY = "tests/web/empty-states.test.ts"
TESTS = [T_ABOUT, T_VOCAB, T_BUDGET, T_EMPTY]

ABOUT = "web/src/features/about/AboutPage.tsx"
GLOSSARY = "web/src/lib/glossary.ts"

# (编号, 文件, 原文, 变异后, 期望变红?)
MUTATIONS = [
    # ── A · 使用指南 ──
    ("A1", ABOUT,
     "const ids = GLOSSARY_IDS.filter((id) => GLOSSARY[id].area === area);",
     "const ids = GLOSSARY_IDS.filter((id) => GLOSSARY[id].area !== area);", True),
    ("A2", ABOUT,
     'link: { label: "去设置", href: toHash(toRoute("settings")) },',
     'link: { label: "去设置", href: "#" },', True),
    ("A3", ABOUT,
     ' left={<span style={{ color: "var(--text-1)", fontWeight: 500 }}>{a.label}</span>}>',
     ' left={<span style={{ color: "var(--text-1)", fontWeight: 500 }}>{a.where}</span>}>', True),
    # 词语的「多说的那一句」里又写上代码标识符
    ("A4", GLOSSARY,
     '    detail: "取值是固定的几种,不会出现别的说法;标签见工作项页。",',
     '    detail: "取值是固定的几种(契约 WorkStatus 闭集,见 GET /api/projects/:id/works)。",', True),
    # 弹层里又把判据接回来
    ("A5", "web/src/components/ui/Help.tsx",
     '<span className="ss-help-detail">{entry.detail}</span>',
     '<span className="ss-help-detail">{entry.detail} · {entry.basis}</span>', True),
    # 本机信息:没接上模型时编一个「未知」
    ("A6", "web/src/features/about/localInfo.ts",
     'const model = health.modelId === null ? "还没接上"',
     'const model = health.modelId === null ? "未知"', True),
    # 本机信息的读面不给重试
    ("A7", ABOUT, ' onRetry={retry}>', ">", True),
    # ── V · 词表哨兵直接管词语表 ──
    ("V1", GLOSSARY,
     '    line: "项目结项后,没答的问题不再等你",',
     '    line: "项目已收口,没答的问题不再等你",', True),
    ("V2", T_VOCAB,
     "const NOT_YET: ReadonlyMap<string, string> = new Map([]);",
     'const NOT_YET: ReadonlyMap<string, string> = new Map([["lib/glossary.ts", "变异用"]]);', True),
    # ── T · 上屏的字一律计数 ──
    ("T1", T_BUDGET,
     "const EXEMPT = new Set<string>();",
     'const EXEMPT = new Set<string>(["lib/glossary.ts"]);', True),
    # ── E · 重试入口 ──
    ("E1", "web/src/components/ui/DataState.tsx",
     'if (state.kind === "error" || state.kind === "unavailable") {',
     'if (state.kind === "error" || state.kind === "unavailable" || state.kind === "loading") {', True),
    # ── 负对照:只往注释里写旧写法 —— 判据读的是行为 / 渲染结果,必须保持全绿 ──
    ("N1", GLOSSARY,
     "    line: \"项目结项后,没答的问题不再等你\",",
     "    // 以前这一条写着「已收口项目的提问,不再等」,还带着 basis / source 两栏。\n"
     "    line: \"项目结项后,没答的问题不再等你\",", False),
]

TESTS_OF = {
    "A1": [T_ABOUT], "A2": [T_ABOUT], "A3": [T_ABOUT], "A4": [T_ABOUT], "A5": [T_ABOUT], "A6": [T_ABOUT], "A7": [T_ABOUT],
    "V1": [T_VOCAB], "V2": [T_VOCAB],
    "T1": [T_BUDGET],
    "E1": [T_EMPTY],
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
