#!/usr/bin/env python3
# 变异自检:.probe/mutation-usage-by-model.py
# 批次「成本可见性:按(角色, 模型)分桶(2.3)」的判据有没有真的咬合。
#
# 纪律同前:变异真的改写语句、断言那一行确实变了、红必须是 Failed Tests、
# 而且要**点名**是哪条测试变红。复原后逐字核对。
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TESTS = ["tests/platform/usage-repo.test.ts"]
USAGE = "src/platform/storage/repo/usage.ts"

T_GROUP = "按 **(角色, 模型)** 分组"
T_NO_TRUNC = "不受 `dayLimit` 截断"

MUTATIONS = [
    (
        "M1",
        USAGE,
        "        GROUP BY agent_id, model\n",
        "        GROUP BY agent_id\n",
        [T_GROUP],
        "不按模型分组(同一角色的两个模型被并成一桶)⇒ 「两桶」那条红",
    ),
    (
        "M2",
        USAGE,
        "    model: r.model,\n",
        "    model: null,\n",
        [T_GROUP],
        "模型维度读丢了(全变「未知」)⇒ 那条红",
    ),
    (
        "M3",
        USAGE,
        "  const byAgentModel: UsageByAgentModelBucket[] = agentModelRows.map((r) => ({",
        "  const byAgentModel: UsageByAgentModelBucket[] = agentModelRows.filter((r) => r.model !== null).map((r) => ({",
        [T_GROUP],
        "`null` 桶被丢掉(「没报模型 / 混用」那笔真实花费不见了)⇒ 那条红",
    ),
    (
        "M4",
        USAGE,
        "    byAgent,\n    byAgentModel,\n    byWork,",
        "    byAgent,\n    byWork,",
        [T_GROUP, T_NO_TRUNC],
        "聚合结果没把新维度交出去 ⇒ 两条都红",
    ),
]


def run_vitest() -> tuple[set[str], str]:
    cmd = ["npx", "vitest", "run", *TESTS, "--reporter=verbose"]
    p = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, timeout=600)
    out = p.stdout + p.stderr
    if "Transform failed" in out or "Failed Suites" in out:
        return set(), "编译/套件级红(不算数)\n" + out[-1200:]
    failed = set()
    for line in out.splitlines():
        s = line.strip()
        if s.startswith("× ") or s.startswith("✗ ") or s.startswith("✕ "):
            failed.add(s.split(" > ")[-1])
    if not re.search(r"Tests\s+\d+ failed", out):
        return failed, "解析不到「Tests N failed」\n" + out[-1200:]
    return failed, f"Failed Tests = {len(failed)}"


def main() -> int:
    f = ROOT / USAGE
    original = f.read_bytes()
    src = original.decode("utf-8")
    results: list[tuple[str, bool, str]] = []
    try:
        for num, rel, old, new, expect, why in MUTATIONS:
            if src.count(old) != 1:
                results.append((num, False, f"原文定位失败(count={src.count(old)} ≠ 1)—— 变异没施加"))
                continue
            mutated = src.replace(old, new, 1)
            if mutated == src:
                results.append((num, False, "replace 后没变 —— 变异没施加"))
                continue
            f.write_text(mutated, encoding="utf-8")
            if f.read_text(encoding="utf-8") == src:
                results.append((num, False, "写盘后读回仍是原文 —— 写盘失败"))
                continue
            failed, detail = run_vitest()
            # ⚠️ **立刻复原**(2026-12-07 收尾批):下一条必须从干净的树出发(见同目录现行模板)。
            f.write_bytes(original)
            assert f.read_bytes() == original, "复原失败"
            missing = [name for name in expect if not any(name in t for t in failed)]
            if missing:
                results.append((num, False, f"指定测试没红({', '.join(missing)});{detail} —— {why}"))
            else:
                results.append((num, True, f"指定测试变红;{detail} —— {why}"))
    finally:
        f.write_bytes(original)
        assert f.read_bytes() == original, f"复原失败:{USAGE}"
    print("=" * 72)
    all_ok = True
    for num, ok, detail in results:
        mark = "RED ✓" if ok else "NOT-RED ✗"
        if not ok:
            all_ok = False
        print(f"{num}: {mark}  {detail.splitlines()[0]}")
    print("=" * 72)
    print("全部变异已复原并逐字核对 ✓" if all_ok else "⚠️ 有变异未被抓住 —— 见上")
    return 0 if all_ok else 1


if __name__ == "__main__":
    sys.exit(main())
