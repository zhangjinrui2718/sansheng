#!/usr/bin/env python3
"""Wave 2b 变异自检 —— 四条新判据各改坏一次,必须实测变红。

纪律(AGENTS.md「三类静默失败」):
  - 变异必须**真的改写语句**,不是加个注释;
  - `str.replace` 不匹配时**静默不执行** ⇒ 每一步都断言「改后与改前不同」;
  - 复原后断言**与原文逐字相同**(不用 `git checkout --`:未入库的新文件它会直接报错)。
"""
import io
import re
import subprocess
import sys

WEB = "web/src"
CASES = [
    (
        # 2026-12-07(企业级打磨 P3)锚点随迁:关于页重写成使用指南,这一条改盯它的开头那一句。
        "⑧ 屏上裸 **",
        f"{WEB}/features/about/AboutPage.tsx",
        "三生是一个由五个角色组成的小组",
        "三生是一个由五个角色组成的小组**现在**",
    ),
    (
        "⑥ hint 预算(Works 第 3 条 hint)",
        f"{WEB}/features/works/WorksSection.tsx",
        '      helpId="artifact.no-work"',
        '      hint="第 3 条"\n      helpId="artifact.no-work"',
    ),
    (
        # 2026-12-07(企业级打磨 P3)锚点随迁:关于页的页头不再带 hint —— 换一个还在用短标的页面当宿主。
        "⑦ hint 长度",
        f"{WEB}/features/projects/ProjectOverview.tsx",
        'hint="需要你处理"',
        'hint="这一行说的是这条记录需要你自己处理一下平台不会替你把它做完所以看到它的时候请点开看一眼再决定要不要现在做"',
    ),
    (
        # 同批:顶栏那个「?」的悬停(关于页自己的页头没有 title 了)。
        "⑨ 悬停不许长篇(> 40 字)",
        f"{WEB}/components/shell/TopBar.tsx",
        '        title="关于"',
        '        title="关于这一页:它是这块界面的说明书,回答四态含义与词语,而不是设置面板,所以别把它当设置用"',
    ),
]

CMD = [sys.executable, "-m", "pytest"]  # 占位,见下方 run()


def run_tests() -> int:
    """Failed Tests 的条数(0 = 没有测试红)。⚠️ 2026-12-07 之前返回的是进程退出码 ——
    编译错 / 套件级红(判据根本没被问到)也会被数成「如期变红」;与现行模板同一口径。"""
    p = subprocess.run(
        ["npx", "vitest", "run", "tests/web/annotation-budget.test.ts"],
        capture_output=True,
        text=True,
    )
    out = p.stdout + p.stderr
    if "Transform failed" in out or "Failed Suites" in out:
        return 0
    m = re.search(r"Tests\s+(\d+) failed", out)
    return int(m.group(1)) if m else 0


def main() -> int:
    base = run_tests()
    if base != 0:
        print("基线就是红的 —— 先修好再谈变异")
        return 1
    print("基线:绿")

    failed = 0
    for name, path, old, new in CASES:
        src = io.open(path, encoding="utf-8").read()
        if old not in src:
            print(f"✗ {name}:变异点找不到 —— {path} 里没有 {old[:40]!r}")
            failed += 1
            continue
        mutated = src.replace(old, new, 1)
        assert mutated != src, "变异没有改动任何字节"
        io.open(path, "w", encoding="utf-8").write(mutated)
        try:
            code = run_tests()
        finally:
            io.open(path, "w", encoding="utf-8").write(src)
        back = io.open(path, encoding="utf-8").read()
        assert back == src, f"复原失败:{path}"
        if code == 0:
            print(f"✗ {name}:改坏了却是绿的(该断言没生效)")
            failed += 1
        else:
            print(f"✓ {name}:如期变红(Failed Tests = {code})")

    tail = run_tests()
    print("复原后:", "绿" if tail == 0 else "红")
    return 1 if failed or tail != 0 else 0


if __name__ == "__main__":
    raise SystemExit(main())
