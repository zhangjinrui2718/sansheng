#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
变异自检:企业级打磨 · 按钮只有两档,几何由档位给(2026-12-08)

  B · styles/globals.css + tokens.css —— 两档的数值写在共用规则的一处;主按钮 / 危险动作 / 清单行只管颜色;
                                     按下不放(data-active)、输入框同高、勾选框、画布上的节点有底有边、文件树缩进
  V · styles/globals.css                —— 用到的样式变量都有定义(工件图的节点引用过两个从没定义的变量)
  C · 调用点(TSX)                     —— 行内几何 / 样式常量 / 改几何的工具类 / 单挂修饰类 / 行内写样子 / 裸勾选框
                                        都被底线哨兵按语法树抓到;左栏「新对话」的按下状态有渲染测试

纪律(AGENTS.md「测试判据:变异自检要真的改坏一遍」):
- 每条变异必须真的改写语句(不是加注释),并在改后断言「那一行确实变了」;
- **先核对完全部锚点再跑第一条**(哪一条锚点不唯一 / 变异没生效,一条都还没写盘就退出);
- 每条**点名**它该弄红哪份测试里的哪几条用例(只跑那一份;点名的那几条没红 = 没咬合);
- 另有**负对照**(只往注释里写旧写法)必须保持全绿;
- 只认 Failed Tests(Transform failed / Failed Suites 不算数);
- 用内存里的原文写回复原,断言逐字相同(不用 git checkout)。

用法:python3 .probe/mutation-button-scale.py            # 全部
     python3 .probe/mutation-button-scale.py B1 C2     # 只跑点名的几条
"""
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

T_FLOOR = "tests/web/ui-floor.test.ts"
T_RAIL = "tests/web/conversation-rail.test.ts"
T_DISABLED = "tests/web/button-disabled.test.ts"
TESTS = [T_FLOOR, T_RAIL, T_DISABLED]

CSS = "web/src/styles/globals.css"
TOKENS = "web/src/styles/tokens.css"
OWN = "web/src/components/harness/OwnKitSection.tsx"
VERDICT = "web/src/components/deliverable/DeliveryVerdictActions.tsx"
RAIL = "web/src/features/chat/ConversationRail.tsx"
DUTY = "web/src/components/settings/DutySection.tsx"
HARNESS = "web/src/features/harness/HarnessManagePage.tsx"
RESET = "web/src/components/settings/ResetSection.tsx"
MESSAGES = "web/src/features/chat/MessageList.tsx"
CODE = "web/src/components/deliverable/CodeService.tsx"

TWO_TIERS = "按钮只有两档"
ON_ANCHOR = "挂在 <a> 上的按钮也够 24"
PRESSED = "按下不放的状态只有一种画法"
INPUT = "单行输入框与常规档的按钮一样高"
CHECK = "勾选框与单选同一个做法"
FILTER = "筛选表单的输入框与下拉"
NODES = "画布上的节点有底有边"
VARS = "没有回退值的"
TREE = "代码服务的文件树"
INLINE_GEO = "的行内样式里没有几何"
UTILITIES = "不再挂改几何的工具类"

MUTATIONS = [
    # ── B · 两档的数值(共用规则的一处)──
    ("B1", CSS,
     "    min-height: var(--button-height-sm);\n    padding: 4px var(--button-padding-x);\n",
     "    min-height: var(--button-height-xs);\n    padding: 4px var(--button-padding-x);\n",
     T_FLOOR, [TWO_TIERS, ON_ANCHOR]),
    ("B2", CSS,
     "    padding: 4px var(--button-padding-x);\n    border-radius: 6px;\n    background: transparent;\n",
     "    padding: 2px var(--button-padding-x);\n    border-radius: 6px;\n    background: transparent;\n",
     T_FLOOR, [TWO_TIERS]),
    ("B3", CSS,
     "    font-size: 13px;\n    line-height: 16px;\n    text-align: center;\n",
     "    font-size: var(--text-caption);\n    line-height: 16px;\n    text-align: center;\n",
     T_FLOOR, [TWO_TIERS]),
    ("B4", CSS,
     "  .sansheng-button-primary.sansheng-button-sm {\n    min-height: var(--button-height-xs);\n",
     "  .sansheng-button-primary.sansheng-button-sm {\n    min-height: var(--button-height-sm);\n",
     T_FLOOR, [TWO_TIERS]),
    ("B5", CSS,
     "    padding: 2px var(--button-padding-x-sm);\n",
     "    padding: 4px var(--button-padding-x);\n",
     T_FLOOR, [TWO_TIERS]),
    ("B6", CSS,
     "    font-size: var(--text-caption);\n    line-height: var(--text-caption--line-height);\n  }\n  .sansheng-button:not([disabled]):hover {\n",
     "    font-size: 13px;\n    line-height: var(--text-caption--line-height);\n  }\n  .sansheng-button:not([disabled]):hover {\n",
     T_FLOOR, [TWO_TIERS]),
    ("B21", TOKENS,
     "  --button-padding-x-sm: 0.5rem;",
     "  --button-padding-x-sm: 0.375rem;",
     T_FLOOR, [TWO_TIERS]),
    ("B22", TOKENS,
     "  --button-padding-x: 0.75rem;",
     "  --button-padding-x: 0.625rem;",
     T_FLOOR, [TWO_TIERS]),
    # ── B · 只管颜色的三类:自己的规则里再写几何就被抓到 ──
    ("B7", CSS,
     "  .sansheng-button-primary {\n    border: 1px solid var(--jade);",
     "  .sansheng-button-primary {\n    padding: 4px 12px;\n    border: 1px solid var(--jade);",
     T_FLOOR, [TWO_TIERS]),
    ("B8", CSS,
     "    border-color: var(--cinnabar);\n  }\n  .sansheng-button.sansheng-button-danger:not([disabled]):hover {\n    background: transparent;",
     "    border-color: var(--cinnabar);\n    min-height: var(--button-height-lg);\n  }\n  .sansheng-button.sansheng-button-danger:not([disabled]):hover {\n    background: transparent;",
     T_FLOOR, [TWO_TIERS]),
    ("B9", CSS,
     "  .sansheng-button.sansheng-button-quiet:not([disabled]):hover {\n    border-color: transparent;\n  }",
     "  .sansheng-button.sansheng-button-quiet:not([disabled]):hover {\n    border-color: transparent;\n    padding: 2px 4px;\n  }",
     T_FLOOR, [TWO_TIERS]),
    ("B23", CSS,
     "  .sansheng-button.sansheng-button-quiet,\n  .sansheng-button.sansheng-button-quiet:not([disabled]):hover {\n    border-color: transparent;\n",
     "  .sansheng-button.sansheng-button-quiet,\n  .sansheng-button.sansheng-button-quiet:not([disabled]):hover {\n    border-color: var(--ink-3);\n",
     T_FLOOR, [PRESSED]),
    ("B24", CSS,
     "  .sansheng-button.sansheng-button-quiet[data-active=\"true\"],\n  .sansheng-button.sansheng-button-quiet[data-active=\"true\"]:not([disabled]):hover {\n    border-color: var(--jade);\n",
     "  .sansheng-button.sansheng-button-quiet[data-active=\"true\"],\n  .sansheng-button.sansheng-button-quiet[data-active=\"true\"]:not([disabled]):hover {\n    border-color: transparent;\n",
     T_FLOOR, [PRESSED]),
    # ── B · 按下不放:悬停时也保持 ──
    ("B10", CSS,
     "  .sansheng-button[data-active=\"true\"],\n  .sansheng-button[data-active=\"true\"]:not([disabled]):hover {\n",
     "  .sansheng-button[data-active=\"true\"] {\n",
     T_FLOOR, [PRESSED]),
    ("B11", CSS,
     "    border-color: var(--jade);\n  }\n  /* 危险动作",
     "    border-color: var(--ink-4);\n  }\n  /* 危险动作",
     T_FLOOR, [PRESSED]),
    # ── B · 输入框 / 勾选框 ──
    ("B12", CSS,
     "  .sansheng-input {\n    min-height: var(--button-height-sm);",
     "  .sansheng-input {\n    min-height: var(--button-height-xs);",
     T_FLOOR, [INPUT]),
    ("B13", CSS,
     "  .ss-entry-check {\n    appearance: none;\n    flex: none;\n    display: grid;\n    place-content: center;\n    width: 24px;\n",
     "  .ss-entry-check {\n    appearance: none;\n    flex: none;\n    display: grid;\n    place-content: center;\n    width: 20px;\n",
     T_FLOOR, [CHECK]),
    ("B14", CSS,
     "  .ss-entry-check::before {\n    width: 16px;\n",
     "  .ss-entry-check::before {\n    width: 13px;\n",
     T_FLOOR, [CHECK]),
    ("B15", CSS,
     "  .ss-filter-input {\n    min-height: var(--button-height-xs);\n",
     "  .ss-filter-input {\n    min-height: var(--button-height-default);\n",
     T_FLOOR, [FILTER]),
    # ── B · 画布上的节点有底有边 / 文件树缩进 ──
    ("B16", CSS,
     "    border: 1px solid var(--ink-3);\n    border-radius: 6px;\n    background: var(--ink-2);\n    text-align: left;\n    cursor: pointer;\n    overflow: hidden;\n  }\n  .ss-artifact-node[data-selected=\"true\"] {",
     "    border: 1px solid var(--ink-3);\n    border-radius: 6px;\n    background: var(--panel);\n    text-align: left;\n    cursor: pointer;\n    overflow: hidden;\n  }\n  .ss-artifact-node[data-selected=\"true\"] {",
     T_FLOOR, [NODES, VARS]),
    ("B17", CSS,
     "    border: 1px solid var(--ink-3);\n    border-radius: 6px;\n    background: var(--ink-2);\n    text-align: left;\n    cursor: pointer;\n    overflow: hidden;\n  }\n  .ss-artifact-node[data-selected=\"true\"] {",
     "    border: 0;\n    border-radius: 6px;\n    background: var(--ink-2);\n    text-align: left;\n    cursor: pointer;\n    overflow: hidden;\n  }\n  .ss-artifact-node[data-selected=\"true\"] {",
     T_FLOOR, [NODES]),
    ("B18", CSS,
     "    padding: 6px 8px;\n    border: 1px solid var(--ink-3);\n    border-radius: 6px;\n    background: var(--ink-2);\n",
     "    padding: 6px 8px;\n    border: 1px solid var(--ink-3);\n    border-radius: 6px;\n    background: var(--panel);\n",
     T_FLOOR, [NODES, VARS]),
    ("B19", CSS,
     "    padding: 0 0 0 calc(12px + var(--depth, 0) * 14px);\n",
     "    padding: 0 0 0 12px;\n",
     T_FLOOR, [TREE]),
    # ── V · 用到的样式变量都有定义 ──
    ("V1", CSS,
     "  .ss-seg-tab {\n    display: inline-flex;\n",
     "  .ss-seg-tab {\n    display: inline-flex;\n    color: var(--seg-text);\n",
     T_FLOOR, [VARS]),
    # ── C · 调用点 ──
    ("C1", OWN,
     "          <button type=\"button\" className=\"sansheng-button sansheng-button-sm\" onClick={onRestore}>恢复</button>\n",
     "          <button type=\"button\" className=\"sansheng-button sansheng-button-sm\" style={{ padding: \"1px 6px\" }} onClick={onRestore}>恢复</button>\n",
     T_FLOOR, [INLINE_GEO]),
    ("C2", OWN,
     "  const waiting = confirming === `tool:${tool.name}`;\n  return (\n"
     "    <li className=\"flex flex-col gap-0.5\">\n"
     "      <div className=\"flex flex-wrap items-center gap-x-2 gap-y-1\">\n"
     "        <span className=\"font-mono ss-body\">{tool.name}</span>\n"
     "        <span className=\"ss-meta\">{KIND_LABEL[tool.kind]}</span>\n"
     "        <Pill tone={label.tone}>{label.text}</Pill>\n"
     "        {tool.state === \"disabled\" ? (\n"
     "          <button type=\"button\" className=\"sansheng-button sansheng-button-sm\" onClick={onRestore}>恢复</button>\n",
     "  const waiting = confirming === `tool:${tool.name}`;\n"
     "  const BTN = { padding: \"1px 6px\", fontSize: \"var(--text-caption)\" } as const;\n"
     "  return (\n"
     "    <li className=\"flex flex-col gap-0.5\">\n"
     "      <div className=\"flex flex-wrap items-center gap-x-2 gap-y-1\">\n"
     "        <span className=\"font-mono ss-body\">{tool.name}</span>\n"
     "        <span className=\"ss-meta\">{KIND_LABEL[tool.kind]}</span>\n"
     "        <Pill tone={label.tone}>{label.text}</Pill>\n"
     "        {tool.state === \"disabled\" ? (\n"
     "          <button type=\"button\" className=\"sansheng-button sansheng-button-sm\" style={BTN} onClick={onRestore}>恢复</button>\n",
     T_FLOOR, [INLINE_GEO]),
    ("C3", VERDICT,
     "            className=\"sansheng-button\"\n            disabled={busy}\n",
     "            className=\"sansheng-button px-3\"\n            disabled={busy}\n",
     T_FLOOR, [UTILITIES]),
    ("C4", RAIL,
     "          className=\"sansheng-button sansheng-button-sm\"\n          onClick={props.onNew}\n",
     "          className=\"sansheng-button-sm\"\n          onClick={props.onNew}\n",
     T_FLOOR, [UTILITIES]),
    ("C5", RAIL,
     "          data-active={props.draftActive ? \"true\" : undefined}\n",
     "",
     T_RAIL, ["草稿态才标成当前"]),
    ("C6", DUTY,
     "        <input type=\"checkbox\" className=\"ss-entry-check\" checked={form.formal}",
     "        <input type=\"checkbox\" checked={form.formal}",
     T_FLOOR, [CHECK]),
    ("C7", HARNESS,
     "            className=\"sansheng-button sansheng-button-quiet w-full justify-between\"\n",
     "            className=\"sansheng-button sansheng-button-quiet w-full justify-between\"\n"
     "            style={{ borderColor: activeHere ? \"var(--ink-4)\" : \"transparent\" }}\n",
     T_FLOOR, [PRESSED]),
    ("C9", RESET,
     "        className=\"sansheng-button sansheng-button-danger\"\n",
     "        className=\"sansheng-button\"\n"
     "        style={{ color: \"var(--danger)\", borderColor: \"var(--danger)\" }}\n",
     T_FLOOR, [PRESSED]),
    ("C10", MESSAGES,
     "          className=\"sansheng-button ss-jump-latest\"\n",
     "          className=\"sansheng-button\"\n"
     "          style={{ position: \"absolute\", bottom: 12, background: \"var(--ink-2)\", boxShadow: \"var(--shadow-ink)\" }}\n",
     T_FLOOR, [PRESSED]),
    ("C11", "web/src/features/works/WorksSection.tsx",
     "                    style={{\n                      left: n.x,\n                      top: n.y,\n                      width: AG_NODE_W,\n                      height: AG_NODE_H,\n                    }}\n",
     "                    style={{\n                      left: n.x,\n                      top: n.y,\n                      width: AG_NODE_W,\n                      height: AG_NODE_H,\n                      padding: 6,\n                    }}\n",
     T_FLOOR, [INLINE_GEO]),
    ("C12", CODE,
     "            style={{ \"--depth\": depth } as CSSProperties}\n",
     "            style={{ \"--depth\": depth, padding: \"0 0 0 12px\" } as CSSProperties}\n",
     T_FLOOR, [INLINE_GEO]),
    # ── 负对照:只往注释里写旧写法,什么都不许红 ──
    ("N-1", CSS,
     "     哨兵:tests/web/ui-floor.test.ts(档位的数值从这张表里读;调用点带行内几何会被抓到)。 */",
     "     哨兵:tests/web/ui-floor.test.ts(档位的数值从这张表里读;调用点带行内几何会被抓到)。\n"
     "     (负对照:注释里写着旧写法 padding: 1px 6px; min-height: 26px; background: var(--panel) —— 什么都不该红) */",
     T_FLOOR, []),
    ("N-2", OWN,
     "  const label = ownToolStateLabel(tool);\n",
     "  const label = ownToolStateLabel(tool);\n"
     "  // 负对照:以前的写法是 <button className=\"sansheng-button px-2\" style={{ padding: \"1px 6px\" }} />,写在注释里不该红\n",
     T_FLOOR, []),
]


def check_anchors() -> list[str]:
    """一条都还没写盘之前,先把每条的锚点核一遍:靶文件在、原文恰好一处、变异真的改了东西。"""
    problems: list[str] = []
    for mid, rel, old, new, _test, _expect in MUTATIONS:
        path = ROOT / rel
        if not path.exists():
            problems.append(f"{mid}: 靶文件不存在:{rel}")
            continue
        orig = path.read_text(encoding="utf-8")
        n = orig.count(old)
        if n != 1:
            problems.append(f"{mid}: 锚点应恰有一处,实得 {n}:{rel} :: {old[:50]!r}")
        elif old == new:
            problems.append(f"{mid}: 变异前后一样:{rel}")
    return problems


def run_failed_names(test: str) -> list[str]:
    """这份测试里变红的用例名(最后一段)。编译 / 套件级红不算数 —— 那是判据根本没被问到。"""
    r = subprocess.run(["npx", "vitest", "--run", test, "--reporter=verbose"], capture_output=True, text=True, cwd=ROOT, timeout=900)
    out = r.stdout + r.stderr
    if "Transform failed" in out or "Failed Suites" in out:
        return []
    names: list[str] = []
    for line in out.splitlines():
        s = line.strip()
        if s.startswith(("× ", "✗ ", "✕ ", "FAIL ")):
            names.append(s.split(" > ")[-1].strip())
    return names


def main() -> int:
    problems = check_anchors()
    if problems:
        print("锚点没核对过,一条都没跑:")
        for p in problems:
            print("  " + p)
        return 1
    only = set(sys.argv[1:])
    todo = [m for m in MUTATIONS if not only or m[0] in only]
    ok = True
    red = 0
    for mid, rel, old, new, test, expect in todo:
        path = ROOT / rel
        orig = path.read_text(encoding="utf-8")
        assert orig.count(old) == 1, f"{mid}: 锚点应恰有一处,实得 {orig.count(old)}: {rel} :: {old[:50]!r}"
        mutated = orig.replace(old, new, 1)
        assert mutated != orig, f"{mid}: 变异未生效: {rel}"
        path.write_text(mutated, encoding="utf-8")
        assert path.read_text(encoding="utf-8") == mutated, f"{mid}: 写盘后读回来不一样"
        try:
            names = run_failed_names(test)
        finally:
            # 立刻复原(下一条从干净的树出发),并逐字核对。
            path.write_text(orig, encoding="utf-8")
            assert path.read_text(encoding="utf-8") == orig, f"{mid}: 还原失败"
        missing = [n for n in expect if not any(n in t for t in names)]
        caught = (not missing) if expect else (len(names) == 0)
        ok = ok and caught
        red += 1 if (expect and not missing) else 0
        tag = "OK " if caught else "MISS"
        detail = f"红了 {len(names)} 条" if names else "全绿"
        suffix = f";没红:{missing}" if missing else ""
        print(f"{tag} {mid} ({rel})  {test} {detail}  期望{'变红' if expect else '全绿'}{suffix}")
    for test in TESTS:
        left = run_failed_names(test)
        if left:
            print(f"\n还原后 {test} 没有回到全绿 —— 先查这个:{left[:5]}")
            return 1
    total_red = sum(1 for m in todo if m[5])
    if ok:
        print(f"\n全部 {len(todo)} 条变异符合预期({red} 条实测变红 / 应红 {total_red}、{len(todo) - total_red} 条负对照全绿),还原后全绿。")
        return 0
    return 1


if __name__ == "__main__":
    sys.exit(main())
