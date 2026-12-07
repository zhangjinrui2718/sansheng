#!/usr/bin/env python3
# 变异自检:.probe/mutation-role-models.py
# 批次「按角色配模型(2.1)」的判据有没有真的咬合。
#
# 纪律(AGENTS.md 三类静默失败):
#   ① 变异**真的改写语句**(加注释不算);
#   ② 断言「改后那一行确实变了」(str.replace 不匹配时静默不执行);
#   ③ 红的原因必须是 Failed Tests —— Transform failed / Failed Suites 不算数;
#   ④ **点名**:每条变异要让它该抓住的那条测试变红(「有红」证明不了什么)。
# 复原:按内存里的原文写回 + 断言逐字相同。
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TESTS = [
    "tests/platform/role-models.test.ts",
    "tests/platform/role-model-host.test.ts",
]
SERVE = "src/platform/host/serve.ts"
SETTINGS = "src/platform/infra/settings.ts"
APPLY = "src/platform/infra/settingsApply.ts"

T_DIFFERENT = "工程师用 roleModels 指的那条"
T_ONLY_CW = "正样本:工程师换条目 ⇒ 只丢工程师的"
T_NOOP = "负样本:映射没变(原样回传)⇒ 一个都不丢"
T_ONLY_WK = "负样本:只改一个角色的映射"
T_NO_MODEL = "业务经理被指到一条模型不认识的条目"
T_LOAD_DROP = "悬空 id 与未知角色在读盘时就丢了"
T_PATCH_DROP = "传了 ⇒ 整表替换"
T_PROVIDERS_DROP = "providers 被删 ⇒ 指向它的角色映射跟着丢"
T_ABSENT_KEEP = "没传 roleModels ⇒ 不动它"
T_THINK_LOAD = "thinkingLevel 是脏值 ⇒ 退回 medium"
T_THINK_PATCH = "thinkingLevel 脏值 ⇒ medium(写入侧)"

# (编号, 文件, 原文, 变异文, 必须变红的测试名, 说明)
MUTATIONS = [
    (
        "M1",
        SERVE,
        "        const before = roleFingerprints();",
        "        const before = new Map();",
        [T_NOOP, T_ONLY_CW],
        "指纹在写完之后才取(第一版真 bug 的形状:前后永远相同)—— 这里反过来:空表 ⇒ 每个角色都算变了 ⇒ 全丢",
    ),
    (
        "M2",
        SERVE,
        "      if (before.get(role) === entryFingerprint(entryForRole(role))) continue;",
        "      if (false) continue;",
        [T_NOOP, T_ONLY_WK],
        "不比对指纹、每个角色都丢 ⇒ 「映射没变 ⇒ 一个都不丢」与「只丢那一个」红",
    ),
    (
        "M3",
        SERVE,
        "      const id = roleFailoverEntryId.get(role) ?? s.roleModels[role];",
        "      const id = roleFailoverEntryId.get(role);",
        [T_DIFFERENT],
        "roleModels 不参与解析(全员跟随默认)⇒ 「两个角色拿到不同模型」红",
    ),
    (
        "M4",
        SERVE,
        "        ...(slot.entry.thinkingLevel !== undefined ? { thinkingLevel: slot.entry.thinkingLevel } : {}),",
        "        ...{},",
        [T_DIFFERENT],
        "思考档不再跟着条目走(模型是 B 的、思考档是默认链)⇒ ① 的同源断言红",
    ),
    (
        "M5",
        SERVE,
        "        message: `没有可用的模型 —— ${who} 要用的那条 provider 解析不出来(先在设置里配一个)`,",
        "        message: `没有可用的模型 —— 先在设置里配一个`,",
        [T_NO_MODEL],
        "报错不点名角色 ⇒ ③ 红",
    ),
    (
        "M6",
        SETTINGS,
        "    if (!providerIds.has(id)) continue;",
        "    if (false) continue;",
        [T_LOAD_DROP, T_PATCH_DROP, T_PROVIDERS_DROP],
        "悬空 id 不再被丢(那个角色会「怎么都跑不起来」而界面看不出)⇒ 三条红",
    ),
    (
        "M7",
        SETTINGS,
        "    if (!isProjectRole(role)) continue;",
        "    if (false) continue;",
        [T_LOAD_DROP],
        "未知角色不再被丢 ⇒ 读盘那条红",
    ),
    (
        "M8",
        APPLY,
        "    body.roleModels === undefined ? cur.roleModels : body.roleModels,",
        "    {},",
        [T_ABSENT_KEEP],
        "「没传就是不动」被写成「没传就清空」(与 providers / feishu 同一条纪律)⇒ 红",
    ),
    (
        "M9",
        SETTINGS,
        "  return typeof v === \"string\" && THINKING_LEVELS.includes(v);",
        "  return true;",
        [T_THINK_LOAD, T_THINK_PATCH],
        "思考档位的枚举判据失效(脏值原样进 SDK —— 这正是修之前的行为)⇒ 两条红",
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
