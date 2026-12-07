#!/usr/bin/env python3
# 变异自检:.probe/mutation-provider-brake.py
# 批次 31「provider 全局刹车 + 预算恢复」的回归有没有真的咬合 —— 每条变异
# **真的移除/改写语句**(不许加注释糊弄 —— AGENTS.md 三类静默失败),且:
#   ① 断言「原文恰好出现一次、改后那一行确实变了」(str.replace 不匹配时静默不执行);
#   ② 红的原因必须是 Failed Tests —— Transform failed / Failed Suites(语法/编译错)不算数,
#      而且**要点名**是哪条测试变红;
#   ③ 每条跑完**立刻复原**:按内存里的原文写回 + 断言逐字相同(不用 git checkout —— 新增文件
#      不在 git 里时 pathspec 报错会让变异留在盘上)。
#
# 用法:python3 .probe/mutation-provider-brake.py            # 全部
#       python3 .probe/mutation-provider-brake.py M2 M9    # 只跑指定编号
#
# ── 2026-12-07(收尾批)──────────────────────────────────────────
# 这份脚本自 2026-11-14(双轴化)之后就没再跑通过:11 条里 6 条的锚点停在单轴那一版代码上
# (`failureStreak` 还是模块级变量、刹车门还是整个平台一个 `providerBrakeActive`)。当时每次跑
# 都是 6 条「原文定位失败」,没人回来看。这次:
#   · M2 / M9 / M10 / M11 的锚点迁到按条目分桶之后的写法(`s.failureStreak` / `s.quotaFailureStreak`);
#   · M3(排空器那道闸)退役 —— 闸已经是「按条目查退避」,同一条判据由
#     `.probe/mutation-brake-per-entry.py` 的 M4 / M6 / M7 钉着,这里不再写第二份;
#   · M7 的锚点迁到工作路径的成功清零(`clearProviderBrake(brakeKeyOfAgent(agentId))`);
#   · 复原从「finally 里整批」改成每条跑完立刻复原 —— 整批复原时,轮到下一个文件,上一个文件的
#     最后一条变异还留在盘上一起跑(这份脚本四个文件轮着改,正是这种串法)。
#   · 2026-12-07 串行真跑(13 份脚本)的结果回写:M7 的改写文本多带了一个 `}`(编译错 ⇒ 按纪律不算红),
#     已改对;M4 全绿 ⇒ 查出「超时不刹车」两道守卫(聊天 / 工作路径各一份)都没有被问到 —— 老测试的现场是
#     「掐掉之后才到的错」,自 2026-11-28 起那种错不按故障处置;补了夹具的 `hangAfterError` 现场
#     (错在掐掉之前就到、重试挂住)与 ⑦ 三条,M4 的点名换过去,新增 M4b 钉工作路径那一份;
#     M7 全绿 ⇒ 「探测成功 ⇒ 清刹车」原来只断言「此刻不在刹车」,冷却碰巧过期也成立 ⇒ ④ 补了一条读段数的。
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TESTS = [
    "tests/platform/provider-brake.test.ts",
    "tests/platform/provider-failure.test.ts",
    "tests/platform/dispatcher-c3.test.ts",
    "tests/platform/rework.test.ts",
]
BRAKE = "src/platform/runtime/providerBrake.ts"
SERVE = "src/platform/host/serve.ts"
DISPATCH = "src/platform/runtime/dispatcher.ts"

# (编号, 文件, 原文, 变异文, 必须变红的测试名, 说明)
MUTATIONS = [
    (
        "M1", BRAKE,
        "  if (!BRAKEABLE_KINDS.has(kind)) {",
        "  if (false) {",
        ["鉴权(auth)任何轴都不刹车"],
        "auth 也进短轴刹车(配置问题等不好,不该刹)⇒ auth 负样本红"
        "(2026-11-14:quota 已改走长轴,不再是这条变异的对象)",
    ),
    (
        "M2", BRAKE,
        "    baseCooldownMs * BACKOFF_FACTOR ** (s.failureStreak - 1),\n    maxCooldownMs,\n  );",
        "    baseCooldownMs * BACKOFF_FACTOR ** (s.failureStreak - 1),\n    Number.MAX_SAFE_INTEGER,\n  );",
        ["退避封顶:第 3 档起冷却停在 8min"],
        "短轴退避封顶被去掉(streak 一直涨 ⇒ 退避推到小时级)⇒ 封顶测试红",
    ),
    (
        "M4", SERVE,
        "          if ((failure.retryable || failure.kind === \"quota\") && !turn.timedOut && !aborted) {",
        "          if ((failure.retryable || failure.kind === \"quota\") && !aborted) {",
        ["聊天路径:超时的对话回合带着真的限流"],
        "聊天路径:超时也算 provider 故障(自动重跑卡死行为不是等能治的)⇒ ⑦ 的聊天回合红"
        "(⚠️ 2026-12-07 实测:此前这条变异**全绿**——「超时不算 provider 故障」那条老测试的现场是"
        "「掐掉之后才到的错」,而那种错自 2026-11-28 起不按故障处置,守卫根本没被问到;⑦ 是当天补的)",
    ),
    (
        "M4b", SERVE,
        "          execution.turn.toolCalls.length === 0 &&\n          !execution.turn.timedOut &&\n          !aborted",
        "          execution.turn.toolCalls.length === 0 &&\n          !aborted",
        ["工作路径:超时的执行回合带着真的限流"],
        "工作路径:超时也算 provider 故障 ⇒ ⑦ 的工作回合红(两条路径各有一份条件,各钉一次;"
        "⑥ 那条老测试的现场问不到这道守卫 —— 理由见 M4)",
    ),
    (
        "M5", SERVE,
        "          execution.turn.toolCalls.length === 0 &&",
        "          execution.turn.toolCalls.length >= 0 &&",
        ["有副作用的回合(toolCalls>0)不进刹车"],
        "有副作用的回合也进刹车(留在 in_progress 等自动重派 = 重跑不安全)⇒ ⑥-3 红",
    ),
    (
        "M6", DISPATCH,
        "    } else if (brakePaused) {",
        "    } else if (false) {",
        ["attempts 归零"],
        "刹车路径不重置尝试预算(provider 故障烧「叫醒3次」的预算)⇒ ⑥-1 红",
    ),
    (
        "M7", SERVE,
        "        execution.outcome !== \"refused\" && execution.outcome !== \"timed_out\"\n      ) {\n"
        "        // 同上:只清这一轮用的那条条目(2026-12-04)。\n"
        "        clearProviderBrake(brakeKeyOfAgent(agentId));",
        "        execution.outcome !== \"refused\" && execution.outcome !== \"timed_out\"\n      ) {\n"
        "        // 同上:只清这一轮用的那条条目(2026-12-04)。\n",
        ["工作路径的成功回合同样清零"],
        "工作路径的成功回合不清刹车(下一段故障从第二档接着退避)⇒ ④ 的工作路径清零红"
        "(⚠️ 2026-12-07 实测:此前点名的是 ③「探测式恢复」,而它的「成功 ⇒ 刹车解除」在冷却**碰巧过期**时"
        "也成立 —— 拿掉这句清零它照样绿;③ 里另补了一句读段数的断言)",
    ),
    (
        "M8", SERVE,
        "          if (note.episode) {\n            announceProviderBrakePaused(projectId, note.brakedUntilAt, note.axis ?? \"short\");\n          } else {",
        "          if (false) {\n            announceProviderBrakePaused(projectId, note.brakedUntilAt, note.axis ?? \"short\");\n          } else {",
        ["第一次生效播一条;冷却期内再派发被闸住也不重播"],
        "工作路径的刹车通知不落库(⚠️ 供应商 首行没了)⇒ ⑤ 的通知断言红",
    ),
    (
        "M9", BRAKE,
        "    s.quotaFailureStreak += 1;",
        "    s.quotaFailureStreak = 0;",
        ["quota 进**长轴**刹车"],
        "长轴退避不增长(streak 恒 0 ⇒ 永远 30min 一档)⇒ 长轴退避测试红",
    ),
    (
        "M10", BRAKE,
        "    s.quotaBrakedUntilAt = now + cooldownMs;",
        "    s.quotaBrakedUntilAt = 0;",
        ["quota ⇒ 不记 failed、预算清零"],
        "quota 根本不进刹车(旧裁决还魂 ⇒ 工作项又会记 failed)⇒ ③ 红",
    ),
    (
        "M11", BRAKE,
        "  return now < s.brakedUntilAt || now < s.quotaBrakedUntilAt;",
        "  return now < s.brakedUntilAt;",
        ["探测式恢复:到期放行探测"],
        "刹车门无视长轴(quota 退避期内照派)⇒ ③ 探测恢复测试红",
    ),
]

# 退役的条目(纪律:不许静默删 —— 留在表里如实列出,汇总单列)。
RETIRED: dict[str, str] = {
    "M3": (
        "排空器的刹车门(`deps.providerBrakeActive`)—— 2026-12-04 起闸改成「按条目查退避」"
        "(dispatcher 的 `entryBraked`),同一条判据由 .probe/mutation-brake-per-entry.py 的 "
        "M4(闸恒不刹)/ M6 / M7(过滤没接上)钉着,这里不再写第二份。"
    ),
}


def run_vitest() -> tuple[set[str], str]:
    """(变红的测试名, 说明)。编译 / 套件级红不算数。"""
    cmd = ["npx", "vitest", "run", *TESTS, "--reporter=verbose"]
    p = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, timeout=900)
    out = p.stdout + p.stderr
    if "Transform failed" in out or "Failed Suites" in out:
        return set(), "编译/套件级红(不算数 —— 判据根本没被问到)\n" + out[-1500:]
    failed: set[str] = set()
    for line in out.splitlines():
        s = line.strip()
        if s.startswith(("× ", "✗ ", "✕ ")):
            failed.add(s.split(" > ")[-1])
    m = re.search(r"Tests\s+(\d+) failed", out)
    if m is None:
        if re.search(r"Tests\s+\d+ passed", out):
            return failed, "全绿(变异没被抓住 —— 没有一条测试红)"
        return failed, "解析不到测试统计(异常退出)\n" + out[-1500:]
    return failed, f"Failed Tests = {len(failed)}"


def main() -> int:
    only = {a for a in sys.argv[1:] if a}
    originals: dict[str, bytes] = {}
    results: list[tuple[str, bool | None, str]] = []  # True=RED / False=NOT-RED / None=RETIRED
    listed = {m[0] for m in MUTATIONS}
    for num, why in RETIRED.items():
        if num not in listed and (not only or num in only):
            results.append((num, None, why))
    try:
        for num, rel, old, new, expect, why in MUTATIONS:
            if only and num not in only:
                continue
            f = ROOT / rel
            if rel not in originals:
                originals[rel] = f.read_bytes()
            src = originals[rel].decode("utf-8")
            count = src.count(old)
            if count != 1:
                results.append((num, False, f"原文定位失败(count={count} ≠ 1)—— 变异没施加"))
                continue
            mutated = src.replace(old, new, 1)
            if mutated == src:
                results.append((num, False, "replace 后没变 —— 变异没施加"))
                continue
            f.write_text(mutated, encoding="utf-8")
            if f.read_text(encoding="utf-8") != mutated:
                results.append((num, False, "写盘后读回不是变异版 —— 写盘失败"))
                continue
            failed, detail = run_vitest()
            # ⚠️ **立刻复原**:下一条必须从干净的树出发。
            f.write_bytes(originals[rel])
            missing = [name for name in expect if not any(name in t for t in failed)]
            if missing:
                actually = "\n".join(f"      · {t}" for t in sorted(t for t in failed if " > " not in t)[:10])
                results.append((num, False, f"指定测试没红({', '.join(missing)});{detail}\n"
                                            f"    实际红了的测试:\n{actually or '      (没有)'}\n    —— {why}"))
            else:
                results.append((num, True, f"指定测试变红;{detail} —— {why}"))
    finally:
        # 兜底:上面每条已即时复原;这里再整批写回一次,防的是中途抛错 / 超时。
        for rel, data in originals.items():
            (ROOT / rel).write_bytes(data)
            assert (ROOT / rel).read_bytes() == data, f"复原失败:{rel}"
    print("=" * 72)
    all_ok = True
    for num, ok, detail in results:
        if ok is None:
            print(f"RETIRED: {num} —— {detail.splitlines()[0]}")
            continue
        mark = "RED ✓" if ok else "NOT-RED ✗"
        if not ok:
            all_ok = False
        print(f"{num}: {mark}  {detail.splitlines()[0]}")
        if not ok:
            print("\n".join("    " + line for line in detail.splitlines()[1:16]))
    print("=" * 72)
    ran = [r for r in results if r[1] is not None]
    print(f"{len(results)} 条:{sum(1 for r in ran if r[1])} 条 RED ✓,退役 {len(results) - len(ran)} 条;"
          + ("全部变异已复原并逐字核对 ✓" if all_ok else "⚠️ 有变异未被抓住 —— 见上"))
    return 0 if all_ok and ran else 1


if __name__ == "__main__":
    sys.exit(main())
