#!/usr/bin/env python3
# 变异自检:.probe/mutation-brake-per-entry.py
# 批次「刹车按 provider 条目分桶(2.2)」的判据有没有真的咬合。
#
# 纪律(AGENTS.md 三类静默失败):
#   ① 变异**真的改写语句**(加注释不算);
#   ② 断言「改后那一行确实变了」(str.replace 不匹配时静默不执行);
#   ③ 红的原因必须是 Failed Tests —— Transform failed / Failed Suites 不算数;
#   ④ **点名**:每条变异要让它该抓住的那条测试变红。
# 复原:按内存里的原文写回 + 断言逐字相同。
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TESTS = [
    "tests/platform/provider-brake.test.ts",
    "tests/platform/role-model-host.test.ts",
]
BRAKE = "src/platform/runtime/providerBrake.ts"
SERVE = "src/platform/host/serve.ts"
DISPATCH = "src/platform/runtime/dispatcher.ts"

T_ISOLATION = "A 在退避期 ⇒ 用 A 的角色不派发"
T_NO_COLLATERAL = "两条条目互不连坐"
T_CLEAR_ONE = "成功只清那一条"
T_HOST_CLEAR_ONE = "业务经理在 B 上成功一轮"
T_BRAKE_START = "第一次 tick 派发并刹车"

# (编号, 文件, 原文, 变异文, 必须变红的测试名, 说明)
MUTATIONS = [
    (
        "M1",
        BRAKE,
        "  const s = states.get(entryId);\n  if (s === undefined) return false;\n  return now < s.brakedUntilAt || now < s.quotaBrakedUntilAt;",
        "  return false;",
        [T_BRAKE_START],
        "刹车判据恒假(退避期内照派)⇒ 宿主级「冷却期内不再派发」红",
    ),
    (
        "M2",
        BRAKE,
        "  if (entryId === undefined) {\n    states.clear();\n    return;\n  }\n  states.delete(entryId);",
        "  states.clear();",
        [T_CLEAR_ONE],
        "clear(条目) 变成清全部(成功一轮把别的条目的退避一起抹掉)⇒ 「成功只清那一条」红",
    ),
    (
        "M3",
        SERVE,
        "        clearProviderBrake(brakeKeyOfAgent(agentId));\n      }\n      if (turn.timedOut) {",
        "        clearProviderBrake();\n      }\n      if (turn.timedOut) {",
        [T_HOST_CLEAR_ONE],
        "聊天路径的成功清零不带条目(清全部)⇒ 宿主级「B 成功不清 A」红",
    ),
    (
        "M4",
        SERVE,
        "      entryBraked: (agentId) => providerBrakeIsBraked(brakeKeyOfAgent(agentId), now()),",
        "      entryBraked: () => false,",
        [T_ISOLATION, T_BRAKE_START],
        "排空器那道闸恒不刹(按条目查退避的接线断了)⇒ 隔离与刹车启动两条红",
    ),
    (
        "M5",
        SERVE,
        "          providerBrakePaused = true;\n          const note = noteProviderBrake(brakeKeyOfAgent(agentId), failure.kind, now());",
        "          providerBrakePaused = true;\n          const note = noteProviderBrake(NO_ENTRY_BRAKE_KEY, failure.kind, now());",
        [T_BRAKE_START],
        "故障记到错的桶里(条目 id 没接上)⇒ 宿主级刹车启动红",
    ),
    (
        "M6",
        DISPATCH,
        "    const brakedTodos = board.runnable.filter((t) => entryBraked?.(t.agentId) === true);",
        "    const brakedTodos: typeof board.runnable = [];",
        [T_ISOLATION],
        "不按条目过滤待办(被刹住的角色照派)⇒ 「A 退避时 A 的角色不派发」红",
    ),
    (
        "M7",
        DISPATCH,
        "    const runnable = brakedTodos.length === 0\n      ? board.runnable\n      : board.runnable.filter((t) => entryBraked?.(t.agentId) !== true);",
        "    const runnable = board.runnable;",
        [T_ISOLATION],
        "过滤结果没被用上(同 M6 的另一种错法)⇒ 隔离那条红",
    ),
]


def run_vitest() -> tuple[set[str], str]:
    cmd = ["npx", "vitest", "run", *TESTS, "--reporter=verbose"]
    p = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, timeout=900)
    out = p.stdout + p.stderr
    if "Transform failed" in out or "Failed Suites" in out:
        return set(), "编译/套件级红(不算数 —— 判据根本没被问到)\n" + out[-1500:]
    failed = set()
    for line in out.splitlines():
        s = line.strip()
        if s.startswith("× ") or s.startswith("✗ ") or s.startswith("✕ "):
            failed.add(s.split(" > ")[-1])
    if not re.search(r"Tests\s+\d+ failed", out):
        return failed, "解析不到「Tests N failed」(异常退出?)\n" + out[-1500:]
    return failed, f"Failed Tests = {len(failed)}"


def main() -> int:
    originals: dict[str, bytes] = {}
    results: list[tuple[str, bool, str]] = []
    try:
        for num, rel, old, new, expect, why in MUTATIONS:
            f = ROOT / rel
            if rel not in originals:
                originals[rel] = f.read_bytes()
            src = originals[rel].decode("utf-8")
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
            # ⚠️ **立刻复原**(2026-12-07 收尾批):下一条必须从干净的树出发。只在 finally 里整批复原的话,
            # 轮到下一个文件时上一个文件的「最后一条变异」还留在盘上一起跑 —— 假红与假不红两头都有。
            f.write_bytes(originals[rel])
            assert f.read_bytes() == originals[rel], f"复原失败:{rel}"
            missing = [name for name in expect if not any(name in t for t in failed)]
            if missing:
                results.append((num, False, f"指定测试没红({', '.join(missing)});{detail} —— {why}"))
            else:
                results.append((num, True, f"指定测试变红;{detail} —— {why}"))
    finally:
        for rel, data in originals.items():
            (ROOT / rel).write_bytes(data)
            assert (ROOT / rel).read_bytes() == data, f"复原失败:{rel}"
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
