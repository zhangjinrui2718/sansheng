#!/usr/bin/env python3
"""Wave 0b 变异自检 —— 每条变异都**真的改坏**一句,并断言「改后那一行确实变了」。

为什么要这个脚本(AGENTS.md「三类静默失败」第 2/3 条):
  - `python str.replace` 不匹配时**静默不执行**、退出码 0 ⇒ 一条从未生效的变异
    会被当成「测过了」;
  - 「在语句前面加个注释」**不是变异** —— 注释不让语句失效。
所以这里每一步都断言:①原文恰好出现一次;②替换后字节确实变了;③目标测试**变红**
(**红只认 Failed Tests** —— 编译 / 套件级红不算数,2026-12-07 起与现行模板一致)。

用法:`python3 .probe/mutation-wave0b.py`(可带编号:只跑那几条,如 `python3 … M1 M3`)

── 2026-12-07(收尾批)──────────────────────────────────────────
M2 / M4 / M5 / M6 的对象是更早的界面:M2(待答面板)与 M6(待验收面板)所在的
`web/src/components/client/` 整个目录在 v5(2026-11-20)删除,待答与待验收进了对话流与行动区;
M4 / M5 是「关于」还在顶栏页签里的那个形态。**同一条判据换到现在的落点重写**:M2 → 判据层
`entities/questionScope.ts`(按项目筛),M4 → 左栏 `TABS`,M5 → App 的路由分支。
M6 的对象没有独立继任(验收卡不再自己读详情)⇒ 退役,留在 `RETIRED` 表里如实列出,不静默删。
2026-12-07 串行真跑:M1 的点名「还没查过」是 data-state.test.ts 改名前的旧测试名(变异施加了、也红了 1 条,
只是名字对不上)⇒ 点名换成现行的那一条。
"""
import io
import re
import subprocess
import sys

# (编号, 说明, 文件, 原文, 改成, 期望变红的测试)
CASES = [
    (
        "M1", "DataState:去掉「还没查过」那一档(慢请求会被读成空)",
        "web/src/components/ui/DataState.tsx",
        '  if (loading && rows.length === 0) return { kind: "loading" };\n',
        "",
        "首帧(`loading` + 空数组)⇒ loading",
    ),
    (
        "M2", "待答卡:把全局 questions 喂给状态(按项目筛选没接上)",
        "web/src/entities/questionScope.ts",
        "    .filter((q) => q.projectId === projectId)",
        "    .filter(() => true)",
        "别的项目的那条",
    ),
    (
        "M3", "关于页:少渲染一条词汇表(用户永远读不到它)",
        "web/src/features/about/AboutPage.tsx",
        "const GLOSSARY_IDS = Object.keys(GLOSSARY) as GlossaryId[];",
        "const GLOSSARY_IDS = (Object.keys(GLOSSARY) as GlossaryId[]).slice(0, -1);",
        "每一条 `line` 都在页面上",
    ),
    (
        "M4", "左栏:把「关于」塞进 TABS(导航变成 4 项)",
        "web/src/app/Sidebar.tsx",
        '  { route: "memory", label: "记忆", icon: <IconArchive /> },',
        '  { route: "memory", label: "记忆", icon: <IconArchive /> },\n  { route: "about", label: "关于", icon: <IconArchive /> },',
        "左栏导航 `TABS` 恒 3 项",
    ),
    (
        "M5", "App:about 路由不接分支(地址对、页面是别人的)",
        "web/src/App.tsx",
        "        page(<AboutPage />)",
        "        page(<MemoryPage />)",
        "`about` 是一条真的路由",
    ),
]

# 退役的条目(纪律:不许静默删 —— 留在表里如实列出,汇总单列)。
RETIRED: dict[str, str] = {
    "M6": (
        "待验收面板(components/client/AcceptanceDock.tsx)随 v5 删除 —— 验收卡不再自己读详情"
        "(展开才读,正文走共享件 components/deliverable/);四态「读不到 ≠ 没有」的判据仍在:"
        "tests/web/data-state.test.ts(DataState 的 remoteOf)与 tests/web/artifact-view.test.ts ③。"
    ),
}

TESTS = [
    "tests/web/data-state.test.ts",
    "tests/web/about-page.test.ts",
    "tests/web/question-scope.test.ts",
]


def run_tests() -> tuple[set[str], str]:
    """(变红的测试名, 说明)。编译 / 套件级红不算数。"""
    r = subprocess.run(["npx", "vitest", "run", *TESTS, "--reporter=verbose"],
                       capture_output=True, text=True, timeout=600)
    out = r.stdout + r.stderr
    if "Transform failed" in out or "Failed Suites" in out:
        return set(), "编译/套件级红(不算数)"
    failed: set[str] = set()
    for line in out.splitlines():
        s = line.strip()
        if s.startswith(("× ", "✗ ", "✕ ")):
            failed.add(s.split(" > ")[-1])
    m = re.search(r"Tests\s+(\d+) failed", out)
    if m is None:
        return failed, "解析不到测试统计(异常退出)" if re.search(r"Tests\s+\d+ passed", out) is None else "全绿(变异没被抓住)"
    return failed, f"Failed Tests = {len(failed)}"


def main() -> int:
    only = {a for a in sys.argv[1:] if a}
    failed_count = 0
    retired = 0
    for mid, name, path, old, new, expect in CASES:
        if only and mid not in only:
            continue
        if mid in RETIRED:
            retired += 1
            print(f"RETIRED: {mid} —— {RETIRED[mid]}")
            continue
        src = io.open(path, encoding="utf-8").read()
        count = src.count(old)
        if count != 1:
            print(f"✗ {mid} {name}\n    原文出现 {count} 次(要恰好 1 次)—— 变异没施加")
            failed_count += 1
            continue
        mutated = src.replace(old, new, 1)
        assert mutated != src, "替换后字节没有变化"
        io.open(path, "w", encoding="utf-8").write(mutated)
        try:
            changed = io.open(path, encoding="utf-8").read() != src
            assert changed, "写回后文件没变"
            failed, detail = run_tests()
        finally:
            # ⚠️ 按**内存里的原文**复原,不用 `git checkout --`:
            # 未入库的文件 `git checkout` 会报 "did not match any file(s) known to git"
            # 而**把变异留在盘上**。
            io.open(path, "w", encoding="utf-8").write(src)
        restored = io.open(path, encoding="utf-8").read()
        assert restored == src, f"{path} 没能复原"
        if any(expect in t for t in failed):
            print(f"✓ {mid} {name}\n    指定测试变红;{detail}")
        else:
            print(f"✗ {mid} {name}\n    指定测试没红({expect});{detail} ⇒ 这条判据是空断言")
            failed_count += 1
    # 不在 CASES 里的退役条目也要入账(只留在 RETIRED 里的,循环根本走不到 ⇒ 汇总里「退役 0 条」会是假话)
    for mid, why in RETIRED.items():
        if mid not in {c[0] for c in CASES} and (not only or mid in only):
            retired += 1
            print(f"RETIRED: {mid} —— {why}")
    print()
    if failed_count:
        print(f"{failed_count} 条变异没有被抓住")
        return 1
    print(f"全部 {len([c for c in CASES if not only or c[0] in only])} 条在跑的变异都点名变红 —— 判据有效"
          + (f";退役 {retired} 条" if retired else ""))
    return 0


if __name__ == "__main__":
    sys.exit(main())
