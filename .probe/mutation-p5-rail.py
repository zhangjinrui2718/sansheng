#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
变异自检:企业级打磨 P5「业务经理左栏:交付对话折成一组、行尾动作只在悬停时出现、读面如实」(2026-12-08)

  E · entities/conversations.ts       —— 同一个项目的交付对话折成一组(阈值 / 位置 / 时刻 / 归档不折 / 只折交付)
  C · features/chat/ConversationRail   —— 交付组(默认收起 / 打开的在里面才展开 / 「等你」整组一次 / 第二行)
  D · components/shell/RailReadState   —— 两份左栏共用的读面(没查过 / 还在读 / 读失败带旧行 / 真的没有)
  H · components/shell/HistoryRail     —— 项目左栏(查过了 / 空态 / 高亮 / 徽标 / 分组走判据层)
  X · styles/globals.css               —— 文字链接的点击区域 / 行尾动作悬停才出现 / 单选 24×24
  Z · features/chat/ChatComposer       —— 输入框自身不低于 24px

纪律(AGENTS.md「测试判据:变异自检要真的改坏一遍」):
- 每条变异必须真的改写语句(不是加注释),并在改后断言「那一行确实变了」;
- 每条**点名**它该弄红哪份测试里的哪几条用例(只跑那一份;点名的那几条没红 = 没咬合);
- 另有**负对照**(只往注释里写旧写法)必须保持全绿;
- 只认 Failed Tests(Transform failed / Failed Suites 不算数);
- 用内存里的原文写回复原,断言逐字相同(不用 git checkout)。
"""
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

T_RAIL = "tests/web/conversation-rail.test.ts"
T_ENTITY = "tests/web/conversations-entity.test.ts"
T_PROJ = "tests/web/project-rail.test.ts"
T_BM = "tests/web/bm-page.test.ts"
T_FLOOR = "tests/web/ui-floor.test.ts"
TESTS = [T_RAIL, T_ENTITY, T_PROJ, T_BM, T_FLOOR]

ENTITY = "web/src/entities/conversations.ts"
RAIL = "web/src/features/chat/ConversationRail.tsx"
READ = "web/src/components/shell/RailReadState.tsx"
HRAIL = "web/src/components/shell/HistoryRail.tsx"
CSS = "web/src/styles/globals.css"
COMPOSER = "web/src/features/chat/ChatComposer.tsx"

OPEN_LINE = "      open={toggled[item.projectId] ?? item.conversations.some((c) => c.id === props.activeId)}\n"
STATE_LINE = "          state={remoteListOf(props.rows, stale ? false : props.loading, stale ? null : props.error)}\n"
THRESHOLD = "(perProject.get(c.projectId) ?? 0) < 2) {"
PUSH_LINE = "    if (first !== undefined) first.conversations.push(c);\n"

# (编号, 文件, 原文, 变异后, 测试文件, 该红的用例名(子串))
MUTATIONS = [
    # ── E · 折成一组(判据层) ──
    ("E1", ENTITY, THRESHOLD, "(perProject.get(c.projectId) ?? 0) < 1) {",
     T_ENTITY, ["只有一条的不折"]),
    # (首轮点名写错:实体的「两条以上折成一个条目」那条用的是**三条**,阈值抬到 3 它照样折 —— 该红的是恰好两条的用例)
    ("E2", ENTITY, THRESHOLD, "(perProject.get(c.projectId) ?? 0) < 3) {",
     T_RAIL, ["两条以上折成一行"]),
    ("E3", ENTITY,
     "    items: g.key === \"archived\" ? g.items.map((conversation) => ({ kind: \"conversation\" as const, conversation })) : foldDeliveries(g.items),\n",
     "    items: foldDeliveries(g.items),\n",
     T_ENTITY, ["归档的组不折"]),
    ("E4", ENTITY, PUSH_LINE,
     "    if (first !== undefined) {\n"
     "      out.splice(out.indexOf(first), 1);\n"
     "      out.push(first);\n"
     "      first.conversations.push(c);\n"
     "    }\n",
     T_ENTITY, ["两条以上折成一个条目"]),
    ("E5", ENTITY,
     "conversations: [c], lastMessageAt: c.lastMessageAt };",
     "conversations: [c], lastMessageAt: 0 };",
     T_RAIL, ["组上标一次「等你 N」与未读点"]),
    ("E6", ENTITY,
     "    if (c.kind !== \"delivery\" || c.projectId === null || (perProject",
     "    if (c.projectId === null || (perProject",
     T_ENTITY, ["两条以上折成一个条目"]),
    # ── C · 交付组怎么摆 ──
    ("C1", RAIL, OPEN_LINE, "      open={toggled[item.projectId] ?? false}\n",
     T_RAIL, ["打开的对话在组里"]),
    ("C2", RAIL, OPEN_LINE, "      open={toggled[item.projectId] ?? true}\n",
     T_RAIL, ["两条以上折成一行"]),
    ("C3", RAIL,
     "      waiting={opts.inCluster ? null : waitingOf(c, projects)}\n",
     "      waiting={waitingOf(c, projects)}\n",
     T_RAIL, ["组展开着的时候"]),
    ("C4", RAIL,
     "              {props.projectName !== null ? `交付 · ${props.projectName}` : \"交付\"}\n",
     "              {\"交付\"}\n",
     T_RAIL, ["两条以上折成一行"]),
    ("C5", RAIL,
     "      waiting={waitingOf(item.conversations[0]!, projects)}\n",
     "      waiting={null}\n",
     T_RAIL, ["组上标一次「等你 N」与未读点"]),
    ("C6", RAIL,
     "  const unread = item.conversations.reduce((n, c) => n + c.unread, 0);\n",
     "  const unread = 0;\n",
     T_RAIL, ["组上标一次「等你 N」与未读点"]),
    ("C7", RAIL,
     "      : c.kind === \"delivery\" && !props.inCluster\n",
     "      : c.kind === \"delivery\"\n",
     T_RAIL, ["打开的对话在组里"]),
    ("C8", RAIL,
     "          {item.conversations.map((c) => props.rowOf(c, { inCluster: true }))}\n",
     "          {item.conversations.map((c) => props.rowOf(c))}\n",
     T_RAIL, ["打开的对话在组里"]),
    ("C9", RAIL,
     "          asked={props.loaded || props.loading}\n",
     "          asked={props.loaded}\n",
     T_RAIL, ["还在加载 ⇒"]),
    ("C10", RAIL,
     "          asked={props.loaded || props.loading}\n",
     "          asked={true}\n",
     T_RAIL, ["还没查过"]),
    ("C11", RAIL, '          errorRole="conversation-list-error"\n', '          errorRole="list-error"\n',
     T_RAIL, ["读失败 ⇒ 说读不到并带"]),
    # ── D · 共用的读面 ──
    ("D1", READ,
     "  if (!props.asked && props.rows.length === 0 && props.error === null) return null;\n",
     "  if (false) return null;\n",
     T_PROJ, ["还没查过"]),
    # (首轮写错过:只把 state 的入参换成 [],行照画 —— children 回调读的是 `props.rows`;真正让旧行消失的是这一句)
    ("D2", READ,
     "          {() => (props.rows.length === 0 ? props.empty : props.children(props.rows))}\n",
     "          {() => (props.rows.length === 0 || stale ? props.empty : props.children(props.rows))}\n",
     T_PROJ, ["读失败、手上有上一次那一份"]),
    ("D3", READ, "      {stale && (\n", "      {false && (\n",
     T_RAIL, ["读失败 ⇒ 说读不到并带"]),
    ("D5", READ,
     "          {() => (props.rows.length === 0 ? props.empty : props.children(props.rows))}\n",
     "          {() => (props.rows.length === 0 || props.loading ? props.empty : props.children(props.rows))}\n",
     T_RAIL, ["重新拉取中(手上还有上一次那一份)"]),
    ("D6", READ,
     "          errorLabel={`${props.what}读不到`}\n          loadingLabel=\"加载中…\"\n",
     "          errorLabel=\"读不到\"\n          loadingLabel=\"加载中…\"\n",
     T_PROJ, ["读失败、手上是空的"]),
    ("D7", READ, '          loadingLabel="加载中…"\n', '          loadingLabel="请稍候"\n',
     T_RAIL, ["还在加载 ⇒"]),
    ("D8", READ,
     "          loadingLabel=\"加载中…\"\n          onRetry={props.onRetry}\n",
     "          loadingLabel=\"加载中…\"\n          onRetry={undefined}\n",
     T_PROJ, ["读失败、手上是空的"]),
    # ── H · 项目左栏 ──
    ("H1", HRAIL, "          asked={props.fetched || props.loading}\n", "          asked={props.fetched}\n",
     T_PROJ, ["还在读 ⇒"]),
    ("H2", HRAIL, "          asked={props.fetched || props.loading}\n", "          asked={true}\n",
     T_PROJ, ["还没查过"]),
    ("H3", HRAIL,
     "          empty={<div className=\"ss-empty\">还没有项目</div>}\n",
     "          empty={null}\n",
     T_PROJ, ["取到过、确实是空的"]),
    ("H5", HRAIL, "                      pending={p.counts.pendingQuestions}\n", "                      pending={0}\n",
     T_PROJ, ["徽标只在非零时出现"]),
    ("H6", HRAIL, "            {p.counts.pendingAcceptance > 0 && (\n", "            {false && (\n",
     T_PROJ, ["徽标只在非零时出现"]),
    ("H7", HRAIL, "                      isActive={p.id === props.activeProjectId}\n", "                      isActive={true}\n",
     T_PROJ, ["高亮只由"]),
    ("H9", HRAIL,
     "            {p.duty !== undefined && <Pill tone=\"mute\">职责</Pill>}\n",
     "",
     T_PROJ, ["职责的工作间带"]),
    ("H10", HRAIL, "              {groupProjects(rows).map((group) => (\n", "              {groupProjects([]).map((group) => (\n",
     T_PROJ, ["分组与组内顺序走判据层"]),
    # ── X · 样式:点击区域与悬停 ──
    ("X1", CSS,
     "  a.ss-link {\n    padding-top: 4px;\n    padding-bottom: 4px;\n",
     "  a.ss-link {\n",
     T_FLOOR, ["文字链接的可点区域"]),
    ("X2", CSS,
     "    text-decoration-color: var(--cyan-soft);\n    text-underline-offset: 3px;\n",
     "    text-decoration-color: var(--cyan-soft);\n",
     T_FLOOR, ["文字链接的可点区域"]),
    ("X4", CSS,
     "    align-self: flex-end;\n    min-height: var(--button-height-xs);\n",
     "    align-self: flex-end;\n",
     T_FLOOR, ["左栏行尾的动作"]),
    ("X5", CSS,
     "    cursor: pointer;\n    opacity: 0;\n",
     "    cursor: pointer;\n    opacity: 1;\n",
     T_FLOOR, ["左栏行尾的动作"]),
    ("X6", CSS,
     "  .ss-rail-row:hover .ss-rail-action,\n  .ss-rail-row:focus-within .ss-rail-action {\n    opacity: 1;\n  }\n",
     "  .ss-rail-row:hover .ss-rail-action {\n    opacity: 1;\n  }\n",
     T_FLOOR, ["左栏行尾的动作"]),
    ("X7", CSS,
     "  @media (hover: none) {\n    .ss-rail-action {\n      opacity: 1;\n    }\n  }\n",
     "",
     T_FLOOR, ["左栏行尾的动作"]),
    # 2026-12-08 锚点随迁(按钮档位):勾选框 `.ss-entry-check` 与单选同一个做法,那三行出现了两次 ——
    # 锚点带上选择器本身,仍然只改单选那一条。
    ("X8", CSS,
     "  .ss-entry-radio {\n    appearance: none;\n    flex: none;\n    display: grid;\n    place-content: center;\n    width: 24px;\n    height: 24px;\n",
     "  .ss-entry-radio {\n    appearance: none;\n    flex: none;\n    display: grid;\n    place-content: center;\n    width: 16px;\n    height: 16px;\n",
     T_FLOOR, ["「默认」的单选"]),
    # ── Z · 输入框 ──
    ("Z1", COMPOSER, "            minHeight: 24,\n", "            minHeight: 22,\n",
     T_FLOOR, ["输入框(textarea)行内写死"]),
    # ── 负对照:只往注释里写旧写法 —— 判据读的是行为 / 渲染结果 / 语句,必须保持全绿 ──
    ("N1", READ,
     "export function RailReadState<T>(props: {\n",
     "// 以前这里写的是 `asked={props.fetched}`(第一次读的时候一个字都不说)。\n"
     "export function RailReadState<T>(props: {\n",
     T_PROJ, []),
    ("N2", CSS,
     "  .ss-rail-action {\n    flex: none;\n",
     "  /* 以前 .ss-rail-action { opacity: 1; min-height: 0; } */\n  .ss-rail-action {\n    flex: none;\n",
     T_FLOOR, []),
]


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
    ok = True
    red = 0
    for mid, rel, old, new, test, expect in MUTATIONS:
        path = ROOT / rel
        orig = path.read_text(encoding="utf-8")
        assert orig.count(old) == 1, f"{mid}: 锚点应恰有一处,实得 {orig.count(old)}: {rel} :: {old[:50]!r}"
        mutated = orig.replace(old, new, 1)
        assert mutated != orig, f"{mid}: 变异未生效: {rel}"
        path.write_text(mutated, encoding="utf-8")
        assert path.read_text(encoding="utf-8") == mutated, f"{mid}: 写盘后读回来不一样"
        names = run_failed_names(test)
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
    total_red = sum(1 for m in MUTATIONS if m[5])
    if ok:
        print(f"\n全部 {len(MUTATIONS)} 条变异符合预期({red} 条实测变红 / 应红 {total_red}、{len(MUTATIONS) - total_red} 条负对照全绿),还原后全绿。")
        return 0
    return 1


if __name__ == "__main__":
    sys.exit(main())
