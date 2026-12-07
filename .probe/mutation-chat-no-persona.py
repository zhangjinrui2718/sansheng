#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
变异自检:tests/web/chat-no-persona.test.ts(v5 Wave C 去角色化,2026-11-20)

纪律同 .probe/mutation-stream-cards.py:真改坏语句 + 断言改动生效 + 期望变红 +
内存原文复原且逐字一致。
"""
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TEST = "tests/web/chat-no-persona.test.ts"

MUTATIONS = [
    # M1:人格漏回对话页头的标题(2026-12-06 批 4 之后页头写的是这条对话自己的标题,
    # 服务端算的 —— 变异 = 把角色中文名拼在标题前面)
    ("web/src/features/chat/ChatSurface.tsx",
     '            {heading}\n',
     '            {"业务经理 · "}{heading}\n'),
    # M2:占位符漏回角色名
    ("web/src/features/chat/ChatSurface.tsx",
     '? "说说你想做什么 —— 三生会和你对齐,谈拢后立项"',
     '? "说说你想做什么 —— 业务经理会和你对齐"'),
    # M2b:人格漏回左栏项目列表的标题(左栏是工作台里单列的那一个文件)
    ("web/src/components/shell/HistoryRail.tsx",
     # (2026-12-07 随迁锚点:字号 12 → var(--text-caption),字号下限抬到 12px 那一批)
     '<span style={{ fontSize: "var(--text-caption)", color: "var(--bone-dim)" }}>项目</span>',
     '<span style={{ fontSize: "var(--text-caption)", color: "var(--bone-dim)" }}>业务经理的项目</span>'),
    # M3:工作记录悬停漏回
    ("web/src/features/chat/MessageList.tsx",
     'title="决定「不值得打扰你」时留下的现场"',
     'title="业务经理判断「不值得打扰你」时留下的现场"'),
    # M4:哨兵自缴 —— 扫描器漏一个目录(deliverable 漏扫)
    ("tests/web/chat-no-persona.test.ts",
     '  "components/deliverable",\n',
     ""),
]


def run_tests() -> int:
    r = subprocess.run(
        ["npx", "vitest", "--run", TEST],
        cwd=ROOT, capture_output=True, text=True, timeout=600,
    )
    out = r.stdout + r.stderr
    # 红只认 Failed Tests(2026-12-07 起与现行模板一致):编译错 / 套件级红不算「抓住了」——
    # 那是判据根本没被问到;此前按退出码判,会把它们也算成红。
    if "Transform failed" in out or "Failed Suites" in out:
        return 0
    m = re.search(r"Tests\s+(\d+) failed", out)
    return 0 if m is None else int(m.group(1))


def main() -> int:
    failures = []
    for i, (rel, old, new) in enumerate(MUTATIONS, 1):
        path = ROOT / rel
        original = path.read_text(encoding="utf-8")
        if original.count(old) < 1:
            print(f"M{i} SKIP: 变异点没找到({rel}: {old[:40]!r})—— 判据可能已漂移,先看代码")
            failures.append(f"M{i}-missing")
            continue
        mutated = original.replace(old, new, 1)
        if mutated == original:
            print(f"M{i} SKIP: 替换没有生效(变异是假的)")
            failures.append(f"M{i}-noop")
            continue
        path.write_text(mutated, encoding="utf-8")
        try:
            code = run_tests()
        finally:
            path.write_text(original, encoding="utf-8")
        if path.read_text(encoding="utf-8") != original:
            print(f"M{i} FATAL: 复原后与原文不一致 —— 手工检查 {rel}")
            return 2
        status = "RED(判据抓住了)" if code != 0 else "GREEN(判据没生效!)"
        print(f"M{i} [{rel.split('/')[-1]}] -> {status}")
        if code == 0:
            failures.append(f"M{i}-green")
    if failures:
        print("FAIL:", ", ".join(failures))
        return 1
    print(f"全部 {len(MUTATIONS)} 条变异实测变红,复原逐字一致。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
