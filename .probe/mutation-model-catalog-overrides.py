#!/usr/bin/env python3
# 变异自检:.probe/mutation-model-catalog-overrides.py
# 批次「模型目录补 glm-5.4(覆盖层)」的判据有没有真的咬合。
#
# ⚠️ 这个测试文件**基线就有 3 条红**(平台目录 vendor 自 pi-ai 1.2.0、装的是 1.4.0,
# amazon-bedrock / minimax-cn 内容漂移 + listProviders 全表)。所以「跑出来有红」
# 什么也证明不了 —— 每条变异必须让**指定名字的新测试**变红,否则算没咬合。
#
# 纪律(AGENTS.md 三类静默失败):
#   ① 变异**真的改写语句**(加注释不算);
#   ② 断言「改后那一行确实变了」(str.replace 不匹配时静默不执行);
#   ③ 红的原因必须是 Failed Tests —— Transform failed / Failed Suites 不算数。
# 复原:按内存里的原文写回 + 断言逐字相同。
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TESTS = ["tests/platform/model-catalog.test.ts"]
CATALOG = "src/platform/runtime/agentRuntime/pi/modelCatalog.ts"

DECLARED = "声明的覆盖清单"
GLM54 = "覆盖层新增的 glm-5.4"

# (编号, 原文, 变异文, 必须变红的测试名, 说明)
MUTATIONS = [
    (
        "M1",
        '  zai: {\n    "glm-5.4": {',
        '  zai: {\n    "chat:glm-5.4": {',
        [DECLARED, GLM54],
        "覆盖层的键写成磁盘形状(带 chat: 前缀)= 运行期静默不生效 ⇒ 清单与解析两条都红",
    ),
    (
        "M2",
        '      provider: "zai-coding-cn",\n      baseUrl: "https://open.bigmodel.cn/api/coding/paas/v4",',
        '      provider: "zai",\n      baseUrl: "https://open.bigmodel.cn/api/coding/paas/v4",',
        [GLM54],
        "国内站那条的 provider 字段写错(两家通道串了)⇒ 解析测试红",
    ),
    (
        "M3",
        '      baseUrl: "https://api.z.ai/api/coding/paas/v4",\n      reasoning: true,\n      input: ["text", "image"],',
        '      baseUrl: "https://api.z.ai/api/coding/paas/v4",\n      reasoning: true,\n      input: ["text"],',
        [GLM54],
        "照 1.2.0 的 glm-5.3 抄(丢掉 1.8.0 声明的图片输入)⇒ 解析测试红",
    ),
    (
        "M4",
        '      baseUrl: "https://open.bigmodel.cn/api/coding/paas/v4",\n      reasoning: true,\n      input: ["text", "image"],\n      cost: { input: 1.4, output: 4.4, cacheRead: 0.26, cacheWrite: 0 },',
        '      baseUrl: "https://open.bigmodel.cn/api/coding/paas/v4",\n      reasoning: true,\n      input: ["text", "image"],\n      cost: { input: 1.5, output: 4.4, cacheRead: 0.26, cacheWrite: 0 },',
        [GLM54],
        "标价写错(1.4 → 1.5)⇒ 解析测试红",
    ),
    (
        "M5",
        "const MODELS = applyCatalogOverrides(PAYLOAD.catalog, CATALOG_OVERRIDES);",
        "const MODELS = applyCatalogOverrides(PAYLOAD.catalog, {});",
        [GLM54],
        "覆盖层没接进 MODELS(数据在、读面看不到)⇒ 解析测试红",
    ),
]


def run_vitest() -> tuple[set[str], str]:
    """返回(变红的测试名集合, 说明)。编译/套件级红不算数。"""
    cmd = ["npx", "vitest", "run", *TESTS, "--reporter=verbose"]
    p = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, timeout=600)
    out = p.stdout + p.stderr
    if "Transform failed" in out or "Failed Suites" in out:
        return set(), "编译/套件级红(不算数 —— 判据根本没被问到)\n" + out[-1500:]
    failed = set()
    for line in out.splitlines():
        s = line.strip()
        # verbose reporter 的失败行形如:`× tests/... > describe > it 名`
        if s.startswith("× ") or s.startswith("✗ ") or s.startswith("✕ "):
            failed.add(s.split(" > ")[-1])
    if not re.search(r"Tests\s+\d+ failed", out):
        return failed, "解析不到「Tests N failed」(异常退出?)\n" + out[-1500:]
    return failed, f"Failed Tests 行数 = {len(failed)}"


def main() -> int:
    f = ROOT / CATALOG
    original = f.read_bytes()
    src = original.decode("utf-8")
    results: list[tuple[str, bool, str]] = []
    try:
        for num, old, new, expect, why in MUTATIONS:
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
        assert f.read_bytes() == original, f"复原失败:{CATALOG}"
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
