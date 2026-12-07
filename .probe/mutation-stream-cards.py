#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
变异自检:tests/web/stream-cards.test.ts + tests/web/bm-page.test.ts(V2 行动区 + 流内塌缩,2026-11-21;
挂载接线随 2026-12-06 领域模型重构批 4 的「对话历史 + 单条对话」一起核)

纪律(AGENTS.md「测试判据:变异自检要真的改坏一遍」):
- 每条变异必须真的改写语句(不是加注释),并在改后断言「那一行确实变了」;
- 跑针对性测试,期望**变红**;
- 用内存里的原文写回复原,断言逐字相同(不用 git checkout)。
"""
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
# 2026-12-06(领域模型重构批 4):ActionRail 的挂载判据一半在 bm-page.test.ts(「行动区是
# 全局的」接线)—— 两个文件一起跑。
TESTS = ["tests/web/stream-cards.test.ts", "tests/web/bm-page.test.ts"]

MUTATIONS = [
    # M1:行动项的主对话线限定去掉 —— 表态会漏进交付线/自建线
    ("web/src/entities/streamCards.ts",
     "export function actionItemsOf(input: StreamCardsInput): ActionItem[] {\n  if (input.projectId === null) return [];\n  if (!input.isMainSession) return [];",
     "export function actionItemsOf(input: StreamCardsInput): ActionItem[] {"),
    # M2:事实行的接待防线拆掉 —— 接待会话也出塌缩行(接待没有表态)
    ("web/src/entities/streamCards.ts",
     "export function streamFactsOf(input: StreamCardsInput): StreamFact[] {\n  if (input.projectId === null) return [];\n  if (!input.isMainSession) return [];",
     "export function streamFactsOf(input: StreamCardsInput): StreamFact[] {"),
    # M3:「行在不在手」判据去掉 —— 一行没拿到也发确认开工项(编锚)
    ("web/src/entities/streamCards.ts",
     "    if (pending.length > 0) {\n      items.push({ type: \"confirm\", at: Math.max(...pending.map((w) => w.createdAt)), count: pending.length });\n    }",
     "    items.push({ type: \"confirm\", at: 0, count: pending.length });"),
    # M4:归并排序倒置 —— 事实跑到整段历史前面
    ("web/src/entities/streamCards.ts",
     "  items.sort((a, b) => a.at - b.at);\n  return items;\n}",
     "  items.sort((a, b) => b.at - a.at);\n  return items;\n}"),
    # M5:F3 窗口塌掉 —— 「已答复 · 整理中」永远显示成「已落 decision 工件」
    ("web/src/entities/streamCards.ts",
     "      consumed: row.consumedAt !== null,",
     "      consumed: true,"),
    # M6:行动区挂载点拆掉 —— 判据全在、界面没有读者(「代码里写了 ≠ 有读者」)
    # (2026-12-06 批 4:挂载点全局,props 是 actions / unavailable / plans / linkOf。)
    ("web/src/features/chat/ChatSurface.tsx",
     "      <ActionRail\n        actions={actions}\n        unavailable={cardsUnavailable}\n        plans={plans}\n        linkOf={(r) => linkOf(r.projectId)}\n      />",
     ""),
    # M7:读不到静默 —— 行动区把读失败吞成「没有」
    ("web/src/features/chat/ActionRail.tsx",
     "if (props.actions.length === 0 && props.unavailable === null) return null;",
     "if (props.actions.length === 0) return null;"),
    # M8:close 不再独立分类 —— 收口提议混成普通提问(动词与表单全错)
    ("web/src/entities/streamCards.ts",
     "    items.push(\n      q.intent === \"close\"\n        ? { type: \"close\", at: q.createdAt, q }\n        : { type: \"question\", at: q.createdAt, q },\n    );",
     "    items.push({ type: \"question\", at: q.createdAt, q });"),
]

def run_failed_tests() -> int:
    """Failed Tests 的条数。编译 / 套件级红不算数 —— 那是判据根本没被问到。

    ⚠️ 2026-12-07 之前这里是 `"failed" in 输出`:套件级红(Transform failed / Failed Suites)、
    甚至一条名字里带 failed 的**通过**的测试,都会被数成「抓到了」。与现行模板同一口径。
    """
    r = subprocess.run(["npx", "vitest", "--run", *TESTS], capture_output=True, text=True, cwd=ROOT)
    out = r.stdout + r.stderr
    if "Transform failed" in out or "Failed Suites" in out:
        return 0
    m = re.search(r"Tests\s+(\d+) failed", out)
    return int(m.group(1)) if m else 0

def main() -> int:
    results = []
    for i, (rel, old, new) in enumerate(MUTATIONS, 1):
        path = ROOT / rel
        orig = path.read_text()
        mutated = orig.replace(old, new, 1)
        assert mutated != orig, f"M{i}: 变异未生效(找不到目标段): {rel} :: {old[:60]!r}"
        path.write_text(mutated)
        n = run_failed_tests()
        caught = n > 0
        # ⚠️ 立刻复原(下一条从干净的树出发),并逐字核对。
        path.write_text(orig)
        assert path.read_text() == orig, f"M{i}: 还原失败"
        results.append(caught)
        print(f"{'OK ' if caught else 'MISS'} M{i} ({rel})" + (f"  Failed Tests = {n}" if caught else ""))

    final_green = run_failed_tests() == 0
    if all(results) and final_green:
        print(f"\n全部 {len(results)} 条变异实测变红,还原后全绿。")
        return 0
    return 1

if __name__ == "__main__":
    sys.exit(main())
