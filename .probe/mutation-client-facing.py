#!/usr/bin/env python3
# 变异自检:.probe/mutation-client-facing.py
# 批次「判据收口:谁面向甲方(1.0)」的判据有没有真的咬合。
#
# 纪律同前:真的改写语句、断言那一行确实变了、红必须是 Failed Tests、并且**点名**。
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TESTS = [
    "tests/platform/client-facing-judgment.test.ts",
    "tests/web/channel-filter.test.ts",
    "tests/web/composer-channel-status.test.ts",
]
SERVE = "src/platform/host/serve.ts"
DATA = "web/src/lib/data.ts"

T_NO_LITERAL = "不出现写死的 agent id"
T_READS_JUDGMENT = "答复那一处读的是 clientFacingAgentId"
T_TWO_READERS = "只有两处读"
T_CHANNEL = "A3 · 对话页的通道判据"

MUTATIONS = [
    (
        "M1",
        SERVE,
        "          answeredByAgentId: answerer,",
        '          answeredByAgentId: "bm",',
        [T_NO_LITERAL, T_READS_JUDGMENT],
        "答复人退回写死的 \"bm\"(组织表换 id 时静默归错人)⇒ 哨兵两条红",
    ),
    (
        "M2",
        SERVE,
        "        const answerer = clientFacingAgentId(db);",
        '        const answerer = "bm";',
        [T_READS_JUDGMENT],
        "答复那一处不再走判据(读的是常量 id)⇒ 哨兵红",
    ),
    (
        "M3",
        DATA,
        "    rolesByAgentId: new Map(input.agents.map((a) => [a.id, a.role])),",
        "    rolesByAgentId: new Map(),",
        [T_CHANNEL],
        "前端不再读全局目录(角色映射恒空 ⇒ fail-closed 全判内部)⇒ 通道测试红",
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
            # 整行(describe > it)与末段(it 名)都记:有的判据点名的是 describe
            failed.add(s)
            failed.add(s.split(" > ")[-1])
    if not re.search(r"Tests\s+\d+ failed", out):
        return failed, "解析不到「Tests N failed」\n" + out[-1200:]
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
