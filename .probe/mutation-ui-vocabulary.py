#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
变异自检:tests/web/ui-vocabulary.test.ts(界面词表哨兵,2026-12-07 企业级打磨 · 词汇)

纪律(AGENTS.md「测试判据:变异自检要真的改坏一遍」):
- 每条变异必须真的改写语句(不是加注释),并在改后断言「那一行确实变了」;
- 跑针对性测试,期望**变红**;另有一条**负对照**(只往注释里写旧词)必须保持全绿 ——
  它证明判据读的是语法树而不是行 grep,哪天有人图省事改回 grep,这一条先红;
- 只认 Failed Tests(Transform failed / Failed Suites 不算数);
- 用内存里的原文写回复原,断言逐字相同(不用 git checkout)。
"""
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TESTS = ["tests/web/ui-vocabulary.test.ts"]

# (编号, 文件, 原文, 变异后, 期望变红?)
MUTATIONS = [
    # M1:结项卡的按钮退回旧词 —— 界面字符串 ① 与「四处逐字相同」③ 一起红
    ("M1", "web/src/features/chat/ClientQuestionCard.tsx",
     "                同意结项\n", "                同意收口\n", True),
    # M2:成员卡的状态行退回「回合」
    ("M2", "web/src/components/members/TurnStatus.tsx",
     "      此刻没在跑\n", "      此刻没有回合在跑\n", True),
    # M3:成员面板退回「排空器」
    ("M3", "web/src/features/members/MembersSection.tsx",
     '<div className="ss-note">现在没有等它接手的待办</div>',
     '<div className="ss-note">排空器现在没有该它跑的待办</div>', True),
    # M4:sentence 档 —— 带中文的字符串里写 harness(标识符 getHarness 不算,这一条必须算)
    ("M4", "web/src/components/members/RoleHarness.tsx",
     'title="角色配置"', 'title="角色 harness"', True),
    # M5:左栏分组名与状态表漂开 —— 跨模块同名 ②
    ("M5", "web/src/entities/projectGroups.ts",
     'label: "已结项", items:', 'label: "已收口", items:', True),
    # M6:工件定稿退回「已采纳」—— 与验收的「已接受」又只差一个字
    ("M6", "web/src/lib/vocab.ts",
     '  accepted: "已定稿",', '  accepted: "已采纳",', True),
    # M7:服务端写进决策记录的答复退回旧词(界面按钮没动 ⇒ 四处逐字相同 ③ 红)
    ("M7", "src/platform/transport/http.ts",
     'const answer = body.choice === "accept" ? "同意结项" : "先不结项";',
     'const answer = body.choice === "accept" ? "同意收口" : "先不收";', True),
    # M8:结项同意门的拒绝理由退回旧词(模型会照着它对甲方说)
    ("M8", "src/platform/tools/project.ts",
     "`甲方点「同意结项」之后重试 project_close。`,", "`甲方点「同意收口」之后重试 project_close。`,", True),
    # M9:业务经理提示词里对甲方说话用的词退回旧词
    ("M9", "harness/system_prompts/business_manager.core.md",
     "再叫醒你判断结项。所以:", "再叫醒你判断收口。所以:", True),
    # M10(负对照):旧词只写进注释 —— 不上屏,必须保持全绿
    ("M10", "web/src/components/members/TurnStatus.tsx",
     "      此刻没在跑\n", "      此刻没在跑\n      {/* 排空器 / 忙闩 / 兜底 / 收口:内部叫法,不上屏 */}\n", False),
]


def run_failed_tests() -> int:
    """Failed Tests 的条数。编译 / 套件级红不算数 —— 那是判据根本没被问到。"""
    r = subprocess.run(["npx", "vitest", "--run", *TESTS], capture_output=True, text=True, cwd=ROOT)
    out = r.stdout + r.stderr
    if "Transform failed" in out or "Failed Suites" in out:
        return 0
    m = re.search(r"Tests\s+(\d+) failed", out)
    return int(m.group(1)) if m else 0


def main() -> int:
    ok = True
    for mid, rel, old, new, expect_red in MUTATIONS:
        path = ROOT / rel
        orig = path.read_text()
        assert orig.count(old) == 1, f"{mid}: 锚点应恰有一处,实得 {orig.count(old)}: {rel} :: {old[:50]!r}"
        mutated = orig.replace(old, new, 1)
        assert mutated != orig and mutated.count(new) >= 1, f"{mid}: 变异未生效: {rel}"
        path.write_text(mutated)
        assert path.read_text() == mutated, f"{mid}: 写盘后读回来不一样"
        n = run_failed_tests()
        # 立刻复原(下一条从干净的树出发),并逐字核对。
        path.write_text(orig)
        assert path.read_text() == orig, f"{mid}: 还原失败"
        caught = (n > 0) if expect_red else (n == 0)
        ok = ok and caught
        tag = "OK " if caught else "MISS"
        print(f"{tag} {mid} ({rel})  Failed Tests = {n}  期望{'变红' if expect_red else '全绿'}")
    final_green = run_failed_tests() == 0
    if ok and final_green:
        print(f"\n全部 {len(MUTATIONS)} 条变异符合预期({len(MUTATIONS) - 1} 条实测变红、1 条负对照全绿),还原后全绿。")
        return 0
    if not final_green:
        print("\n还原后没有回到全绿 —— 先查这个。")
    return 1


if __name__ == "__main__":
    sys.exit(main())
