#!/usr/bin/env python3
"""批次 0 变异自检:对比度哨兵必须真的抓得住坏值。

纪律(AGENTS.md「测试判据:变异自检要真的改坏一遍」):
  · 每条变异真的改写语句(不是加注释),并断言「原文恰好出现一次、改后那一行确实变了」;
  · 变异后哨兵必须红,**红只认 Failed Tests**(编译 / 套件级红不算数),还原后必须绿;
  · 每条跑完立刻复原,按内存原文写回 + 断言与原文逐字相同(不用 git checkout ——
    未入库的文件它会报错,于是变异留在盘上)。

⚠️ **2026-12-07 加了 `if __name__ == "__main__"` 守卫**:此前这份脚本的正文写在模块顶层,
谁把它 import / runpy 进来(当天的变异脚本审计就干过一次),它就当场真跑五条变异。
用法:`python3 .probe/mutation-batch0.py`(可带编号:只跑那几条,如 `python3 … M2 M4`)。
"""
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TOKENS = ROOT / "web/src/styles/tokens.css"
THEME = ROOT / "web/src/styles/theme.css"
TEST = "tests/web/theme-contrast.test.ts"

# (编号, 说明, 文件, 原文, 变异文)
MUTATIONS = [
    ("M1", "文本级色降亮度 ⇒ 必须红", TOKENS,
     "--text-2: oklch(0.72 0.008 260);", "--text-2: oklch(0.55 0.008 260);"),
    ("M2", "状态表越界裸色 ⇒ 必须红", THEME,
     "--status-work-done: var(--ok);", "--status-work-done: oklch(0.4 0.18 300);"),
    ("M3", "删兼容别名 --jade ⇒ 必须红", TOKENS,
     "  --jade: var(--brand);\n", ""),
    ("M4", "状态映射删一枚 reject ⇒ 必须红", THEME,
     "  --status-reject: var(--danger);\n", ""),
    ("M5", "危险色亮度压低 ⇒ 必须红", TOKENS,
     "--danger: oklch(0.7 0.16 25);", "--danger: oklch(0.55 0.16 25);"),
]


def run_test() -> tuple[bool, str]:
    """(红没红, 说明)。红 = 输出里有 `Tests  N failed`;编译错 / 解析不到都不算红。"""
    r = subprocess.run(
        ["npx", "vitest", "--run", TEST],
        capture_output=True, text=True, cwd=ROOT, timeout=600,
    )
    out = r.stdout + r.stderr
    if "Transform failed" in out or "Failed Suites" in out:
        return False, "编译/套件级红(不算数)"
    m = re.search(r"Tests\s+(\d+) failed", out)
    if m is None:
        return False, "解析不到测试统计(异常退出)" if "Tests" not in out else "全绿(哨兵没抓住)"
    n = int(m.group(1))
    return n > 0, f"Failed Tests = {n}" if n else "全绿(哨兵没抓住)"


def main() -> int:
    only = {a for a in sys.argv[1:] if a}
    originals = {TOKENS: TOKENS.read_text(), THEME: THEME.read_text()}
    results: list[tuple[str, bool, str]] = []
    try:
        for mid, name, path, old, new in MUTATIONS:
            if only and mid not in only:
                continue
            orig = originals[path]
            count = orig.count(old)
            if count != 1:
                results.append((mid, False, f"{name} —— 原文出现 {count} 次(要恰好 1 次),变异没施加"))
                continue
            mutated = orig.replace(old, new, 1)
            assert mutated != orig, f"{mid}: 变异未生效"
            path.write_text(mutated)
            assert path.read_text() == mutated, f"{mid}: 写盘失败"
            caught, detail = run_test()
            # ⚠️ **立刻复原**:下一条必须从干净的树出发。
            path.write_text(orig)
            assert path.read_text() == orig, f"{mid}: 还原失败"
            results.append((mid, caught, f"{name} —— {detail}"))
    finally:
        for path, orig in originals.items():
            path.write_text(orig)
            assert path.read_text() == orig, f"复原失败:{path}"
    for mid, caught, detail in results:
        print(f"{'✅' if caught else '❌ 漏掉'} {mid} {detail}")
    # 还原后哨兵必须回到绿
    red_after, why = run_test()
    if red_after:
        print(f"⚠️ 还原后哨兵仍是红的({why})—— 先看它是不是本来就红")
    all_ok = bool(results) and all(r[1] for r in results) and not red_after
    print(f"\n{len(results)} 条:{sum(1 for r in results if r[1])} 条 RED ✓ —— " + (
          "全部变异已复原并逐字核对,还原后全绿。" if all_ok else "⚠️ 有变异未被抓住,或还原后不是绿的。"))
    return 0 if all_ok else 1


if __name__ == "__main__":
    sys.exit(main())
