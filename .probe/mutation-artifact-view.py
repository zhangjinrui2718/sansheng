#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
变异自检:tests/web/artifact-view.test.ts(v5 Wave B 工件视图,2026-11-20)

纪律同 .probe/mutation-stream-cards.py:真改坏语句 + 断言「原文恰好一次、改动生效」 +
**点名**期望变红的测试 + 红只认 Failed Tests(编译 / 套件级红不算数)+ 每条跑完立刻复原
(内存原文写回且逐字一致)。

用法:python3 .probe/mutation-artifact-view.py            # 全部
      python3 .probe/mutation-artifact-view.py M1 M4    # 只跑指定编号

── 2026-12-07(收尾批)──────────────────────────────────────────
  · M1 的对象换了:懒加载那一行原来在 `components/chat/StreamCards.tsx`(已不存在),V2 把验收操作
    搬进**行动区**,收起态 / 展开态在共享件 `components/deliverable/AcceptancePanel.tsx` 里
    (`showBody`)—— 同一条判据(「没收起就不挂正文」)换到现在的落点。
  · 判红从「进程退出码」改成「Failed Tests + 点名」;此前编译错也算红。
"""
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TESTS = ["tests/web/artifact-view.test.ts"]

PANEL = "web/src/components/deliverable/AcceptancePanel.tsx"
TEXT = "web/src/components/deliverable/ArtifactTextBody.tsx"
INLINE = "web/src/components/deliverable/InlineDeliverableBody.tsx"
CODE = "web/src/components/deliverable/CodeService.tsx"

# (编号, 文件, 原文, 变异文, 必须变红的测试名, 说明)
MUTATIONS = [
    (
        "M1", PANEL,
        "  const [showBody, setShowBody] = useState(false);",
        "  const [showBody, setShowBody] = useState(true);",
        ["行动区收起态:只有按钮,不挂正文"],
        "懒加载拆掉 —— 收起态也挂正文(流背常驻请求)",
    ),
    (
        "M2", TEXT,
        "<Markdown text={data.content} />",
        "{data.content}",
        ["ArtifactTextBody 用对话同款渲染器"],
        "markdown 退场 —— 正文回到裸字面量",
    ),
    (
        "M3", INLINE,
        'switch (bodyMode(artifact)) {',
        'switch ("text" as const) {',
        ["展开的分发只走 bodyMode"],
        "分发不再走 bodyMode(第二份类型判据)",
    ),
    (
        "M4", CODE,
        "<FileTree artifactId={artifactId} />",
        "null",
        ["文件树真的挂在 CodeService 上"],
        "文件树挂载点拆掉 —— 交付物回到「一级条目读不到」的形态",
    ),
    (
        "M5", CODE,
        '  if (data.runtime !== "ok") {\n    return (\n      <RedMeta as="div" color={RED_FALLBACK} data-files-runtime={data.runtime}>',
        '  if (false) {\n    return (\n      <RedMeta as="div" color={RED_FALLBACK} data-files-runtime={data.runtime}>',
        ["unavailable ⇒ 带 runtime 标记 + problem"],
        "四态塌掉 —— unavailable 渲染成空列表(「读不到」说成「没有文件」)",
    ),
]


def run_vitest() -> tuple[set[str], str]:
    cmd = ["npx", "vitest", "run", *TESTS, "--reporter=verbose"]
    p = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, timeout=600)
    out = p.stdout + p.stderr
    if "Transform failed" in out or "Failed Suites" in out:
        return set(), "编译/套件级红(不算数 —— 判据根本没被问到)\n" + out[-1200:]
    failed: set[str] = set()
    for line in out.splitlines():
        s = line.strip()
        if s.startswith(("× ", "✗ ", "✕ ")):
            failed.add(s.split(" > ")[-1])
    if not re.search(r"Tests\s+\d+ failed", out):
        if re.search(r"Tests\s+\d+ passed", out):
            return failed, "全绿(变异没被抓住 —— 没有一条测试红)"
        return failed, "解析不到测试统计(异常退出)\n" + out[-1200:]
    return failed, f"Failed Tests = {len(failed)}"


def main() -> int:
    only = {a for a in sys.argv[1:] if a}
    originals: dict[str, bytes] = {}
    results: list[tuple[str, bool, str]] = []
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
            assert mutated != src, f"{num}: 替换后与原文相同(变异没发生)"
            f.write_text(mutated, encoding="utf-8")
            try:
                failed, detail = run_vitest()
            finally:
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
        for rel, data in originals.items():
            (ROOT / rel).write_bytes(data)
            assert (ROOT / rel).read_bytes() == data, f"复原失败:{rel}"
    print("=" * 72)
    all_ok = bool(results)
    for num, ok, detail in results:
        mark = "RED ✓" if ok else "NOT-RED ✗"
        if not ok:
            all_ok = False
        print(f"{num}: {mark}  {detail.splitlines()[0]}")
        if not ok:
            print("\n".join("    " + line for line in detail.splitlines()[1:16]))
    print("=" * 72)
    print(f"{len(results)} 条:{sum(1 for r in results if r[1])} 条 RED ✓;"
          + ("全部变异已复原并逐字核对 ✓" if all_ok else "⚠️ 有变异未被抓住 —— 见上"))
    return 0 if all_ok else 1


if __name__ == "__main__":
    sys.exit(main())
