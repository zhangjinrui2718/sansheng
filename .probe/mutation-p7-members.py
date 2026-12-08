#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
变异自检:企业级打磨 P7a —— 成员页(2026-12-08)

覆盖 tests/web/{members-board,members-activity,members-conversations,entity-meta,time-format,
role-names,turn-log-refresh,relations}.test.ts 里这一批新加的判据:

  · 卡 = 角色 + 状态 + 一行话;已结项的项目不说「此刻」(卡上 / 面板 / 连运行态都不取);
  · 卡里只有一个按钮(整卡是按钮,里面不许再嵌一个「?」按钮 —— 早已存在的缺陷);
  · 五个人排成一行(排布跟着容器宽度走:容器那一层 + 三个换档点 + 每档卡片不窄于 170px);
  · 板按组织里的上下先后排(不按角色编号的字母序);
  · 「试了几次都没推进」只有一种写法,面板里只说一遍;空的摘要行不占位;「正在读取」不说两遍;
  · 时长与时刻的写法不随系统语言变(「1 分 5 秒」「10/07 17:14」);身份条的悬停不写内部叫法;
  · 内部编号退进「技术细节」;措词与项目页同源;不替用户展开第一个成员。

纪律同 .probe/mutation-button-scale.py:每条 **(编号, 路径, 原文, 变异, 测试文件, 期望变红的用例名)**,
原文恰好一处、变异真的改了东西、红只认「Failed Tests 里名字对得上的用例」、每条跑完立刻复原并逐字核对。
用法:python3 .probe/mutation-p7-members.py            # 全部
      python3 .probe/mutation-p7-members.py N1 R4     # 只跑这几条
"""
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

T_BOARD = "tests/web/members-board.test.ts"
T_ACT = "tests/web/members-activity.test.ts"
T_CONV = "tests/web/members-conversations.test.ts"
T_META = "tests/web/entity-meta.test.ts"
T_TIME = "tests/web/time-format.test.ts"
T_ROLE = "tests/web/role-names.test.ts"
T_TURNLOG = "tests/web/turn-log-refresh.test.ts"
T_REL = "tests/web/relations.test.ts"
TESTS = [T_BOARD, T_ACT, T_CONV, T_META, T_TIME, T_ROLE, T_TURNLOG, T_REL]

CARD = "web/src/components/members/MemberCard.tsx"
STATUS = "web/src/components/members/TurnStatus.tsx"
ACTIVITY = "web/src/components/members/activity.ts"
SECTION = "web/src/features/members/MembersSection.tsx"
CONV = "web/src/components/members/AgentConversations.tsx"
TURNLOG = "web/src/components/members/AgentTurnLog.tsx"
RAIL = "web/src/components/relations/RelationsRail.tsx"
META = "web/src/lib/entityMeta.ts"
VOCAB = "web/src/lib/vocab.ts"
CSS = "web/src/styles/globals.css"

# 期望变红的用例名(子串)
ONE_BUTTON = "整卡是一个按钮,里面不许再有一个按钮"
WRAP_PAIR = "容器那一层紧包着网格"
ROW = "排布跟着容器宽度走"
ORDER = "乱序进来"
ROLE_ORDER = "次序也相同"
SAY_ONCE = "清单为空 ⇒ 在「接下来排给他的」下面说一次"
STALLED_NOTE = "待办为空但有试了几次没推进的"
ONE_WRITE = "卡上那一行、事实行"
ONE_LINE = "一行话按要紧程度只挑一件"
SUMMARY_EMPTY = "已结项 + 名字与角色名相同"
SUMMARY_YES = "正样本:有方向"
FINISHED_SILENT = "已结项:没有「正在说什么」那一行"
NO_EMPTY_BLOCK = "没有在说的那一轮时"
PASSES_FINISHED = "面板把「已结项」传给这一块"
READING_ONCE = "还没读到时标题那一格留空"
HOVER = "悬停里不写内部叫法"
TIME_VALUE = "同一个时刻在哪种系统语言下"
TIME_SRC = "两个函数都不问系统语言"
TIME_FULL = "完整时刻带年份与秒"
AGE = "formatAge 的粒度"
OUTSIDE = "不由任何环节产出的工件:明说,不假装有父项"
FIN_CARD = "已结项的项目:卡上不说「此刻」"
FIN_PANE = "不出现「此刻没在跑」「已跑」「手上的活」"
NO_FETCH = "已结项的项目连运行态那一份都不取"
TECH = "「技术细节」之前不出现角色的内部编号与成员编号"
HEADLINE = "成员板上方那一句与概览页同一个函数"
NO_AUTO_OPEN = "进来时只看板"
STALLED_CARD = "停住了的成员卡说「停住了,需要你看」"
UNREADABLE_CARD = "runtime 不是 host ⇒ 给灰点、说「此刻的状态读不到」"
NOT_WRITING = "没有在飞轮 ⇒ 如实说「此刻没有在写」"
OPEN_TURN = "没收口的回合带「未结束」"
UNFINISHED_NOTE = "说明行不许把「未收口」说成「还在跑」"
WORK_TITLE = "查得到标题就写标题"
RAIL_TITLE = "标题给了空串就不画那一行"
WHY_RUNNING = "有在跑的回合 ⇒ 「已跑 <年龄>」+ 为什么在跑"

MUTATIONS = [
    # ── 卡里只有一个按钮 ──
    ("N1", STATUS, "{help && <Help id=\"member.runtime\" />}", "<Help id=\"member.runtime\" />", T_BOARD, [ONE_BUTTON]),
    ("N2", CARD, "age={age} help={false} />", "age={age} help />", T_BOARD, [ONE_BUTTON]),
    # ── 五个人排成一行 ──
    ("R1", CSS, "grid-template-columns: repeat(5, minmax(0, 1fr));", "grid-template-columns: repeat(4, minmax(0, 1fr));", T_BOARD, [ROW]),
    ("R2", CSS, "@container (width < 884px)", "@container (width < 700px)", T_BOARD, [ROW]),
    ("R3", CSS, "@container (width < 560px)", "@container (width < 340px)", T_BOARD, [ROW]),
    ("R4", CSS, ".ss-member-board {\n    display: grid;\n    gap: 8px;", ".ss-member-board {\n    display: grid;\n    gap: 80px;", T_BOARD, [ROW]),
    ("R5", CSS, "    container-type: inline-size;", "    container-type: normal;", T_BOARD, [WRAP_PAIR]),
    ("W1", CARD, "<div className=\"ss-member-board-wrap\">", "<div className=\"ss-member-board-wrap2\">", T_BOARD, [WRAP_PAIR]),
    # ── 板按组织里的上下先后排 ──
    ("O1", CARD, "{membersInOrgOrder(members).map((m) => (", "{members.map((m) => (", T_BOARD, [ORDER]),
    ("O2", ACTIVITY, ".sort((x, y) => x.r - y.r || x.i - y.i)", ".sort((x, y) => y.r - x.r || y.i - x.i)", T_BOARD, [ORDER]),
    ("O3", VOCAB, "  research_worker: \"研究员\",\n  coding_worker: \"工程师\",", "  coding_worker: \"工程师\",\n  research_worker: \"研究员\",", T_ROLE, [ROLE_ORDER]),
    # ── 「试了几次都没推进」只有一种写法,面板里只说一遍 ──
    ("S1", SECTION, "debtFacts(activity, { withExhausted: activity.todos.length > 0 })", "debtFacts(activity)", T_ACT, [SAY_ONCE]),
    ("S2", SECTION, "<span style={{ color: \"var(--cinnabar)\" }}>{exhaustedFact(activity.exhaustedTodos)}</span>", "<span style={{ color: \"var(--cinnabar)\" }}>试过了</span>", T_ACT, [SAY_ONCE, STALLED_NOTE]),
    ("S3", ACTIVITY, "    return exhaustedFact(activity.exhaustedTodos);", "    return `有 ${activity.exhaustedTodos} 件活试了几次都没推进,平台不再自动重试`;", T_ACT, [ONE_WRITE]),
    ("S3b", ACTIVITY, "    return exhaustedFact(activity.exhaustedTodos);", "    return `有 ${activity.exhaustedTodos} 件活试了几次都没推进,平台不再自动重试`;", T_BOARD, [ONE_LINE]),
    ("S4", ACTIVITY, "facts.push(exhaustedFact(activity.exhaustedTodos))", "facts.push(`${activity.exhaustedTodos} 件试了几次都没推进,平台不再自动重试`)", T_ACT, [ONE_WRITE]),
    ("S5", ACTIVITY, "activity.exhaustedTodos > 0 && opts.withExhausted !== false", "activity.exhaustedTodos > 0", T_ACT, [ONE_WRITE]),
    # ── 空的摘要行不占位 ──
    ("M1", SECTION, "    !isFinished || member.displayName !== ROLE_LABEL[member.role] || member.specialization !== null;", "    true;", T_ACT, [SUMMARY_EMPTY]),
    ("M2", SECTION, "    !isFinished || member.displayName !== ROLE_LABEL[member.role] || member.specialization !== null;", "    false;", T_ACT, [SUMMARY_YES]),
    # ── 「他说了什么」:已结项不说「正在说」;不留空块;「正在读取」不说两遍 ──
    ("C1", CONV, "{!finished && (", "{true && (", T_CONV, [FINISHED_SILENT]),
    ("C2", CONV, "const saidTitle = finished ? \"说过的话\" : \"已说完的\";", "const saidTitle = \"已说完的\";", T_CONV, [FINISHED_SILENT]),
    ("C3", CONV, "          {live.map((t) => (\n            <LiveTurn", "          <div className=\"ss-note\"></div>\n          {live.map((t) => (\n            <LiveTurn", T_CONV, [NO_EMPTY_BLOCK]),
    ("C4", SECTION, "finished={isFinished}", "finished={false}", T_CONV, [PASSES_FINISHED]),
    ("C5", CONV, "不说两遍。 */ null}", "不说两遍。 */ \"正在读取…\"}", T_CONV, [READING_ONCE]),
    ("C6", CONV, "? \"此刻没有在写\"", "? \"空闲\"", T_CONV, [NOT_WRITING]),
    # ── 身份条的悬停与「工作项之外」 ──
    ("E1", META, "title: fmtTimeFull(a.createdAt)", "title: \"契约 ArtifactView.createdAt\"", T_META, [HOVER]),
    ("E2", META, "title: fmtTimeFull(b.createdAt)", "title: \"契约 BlockerView.createdAt\"", T_META, [HOVER]),
    ("E3", META, "value: \"工作项之外\",", "value: \"不由工作项产出\",", T_META, [OUTSIDE]),
    # ── 时刻格式写死 ──
    ("V1", VOCAB, "return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;",
     "return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours() % 12)}:${pad2(d.getMinutes())}`;", T_TIME, [TIME_VALUE]),
    ("V2", VOCAB, "return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;",
     "return new Date(ts).toLocaleString(undefined, { month: \"2-digit\", day: \"2-digit\", hour: \"2-digit\", minute: \"2-digit\" });", T_TIME, [TIME_SRC, TIME_VALUE]),
    ("V3", VOCAB, "return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}",
     "return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}", T_TIME, [TIME_FULL]),
    # ── 时长单位说普通话 ──
    ("A1", ACTIVITY, "if (s < 60) return `${s} 秒`;", "if (s < 60) return `${s}s`;", T_ACT, [AGE]),
    ("A2", ACTIVITY, "return s % 60 === 0 ? `${m} 分` : `${m} 分 ${s % 60} 秒`;", "return `${m}分${s % 60}s`;", T_ACT, [AGE]),
    ("A3", ACTIVITY, "return h % 24 === 0 ? `${d} 天` : `${d} 天 ${h % 24} 小时`;", "return `${d}天${h % 24}小时`;", T_ACT, [AGE]),
    # ── 已结项的项目没有「此刻」(卡 / 面板 / 连运行态都不取) ──
    ("F1", SECTION, "{!isFinished && (\n          <div className=\"flex flex-col gap-2\" style={{ borderTop:", "{true && (\n          <div className=\"flex flex-col gap-2\" style={{ borderTop:", T_ACT, [FIN_PANE]),
    ("F2", CARD, "{finished === null && (", "{true && (", T_BOARD, [FIN_CARD]),
    ("F3", SECTION, "useProjectLive(detailState.detail === null || finished ? null : projectId)", "useProjectLive(detailState.detail === null ? null : projectId)", T_ACT, [NO_FETCH]),
    # ── 内部编号退进「技术细节」;措词同源;不替用户展开第一个成员 ──
    ("T1", SECTION, "<Disclosure summary=\"技术细节\">", "<Disclosure summary=\"原始字段\">", T_ACT, [TECH]),
    ("T2", SECTION, "{liveHeadline(live.data)}", "{String(live.data.openWorks)}", T_ACT, [HEADLINE]),
    ("T3", SECTION, "const selected = members.data.find((m) => m.id === activeId) ?? null;", "const selected = members.data.find((m) => m.id === activeId) ?? members.data[0] ?? null;", T_BOARD, [NO_AUTO_OPEN]),
    ("T4", STATUS, "if (memberStalled(runtime, activity)) {", "if (false) {", T_BOARD, [STALLED_CARD]),
    ("T5", STATUS, "此刻的状态读不到", "运行态读不到", T_BOARD, [UNREADABLE_CARD]),
    ("T6", ACTIVITY, "return `平台派活:${todoKindLabel(trigger.todoKind)}`;", "return `内部推进:${todoKindLabel(trigger.todoKind)}`;", T_ACT, [WHY_RUNNING]),
    # ── 操作记录里的工作项标题 / 关系栏的空标题 ──
    ("L1", TURNLOG, "这一轮还没结束,记录会继续增加;长时间停在这里说明服务中途退出过。", "这一轮还在跑。", T_TURNLOG, [OPEN_TURN, UNFINISHED_NOTE]),
    ("L2", TURNLOG, "`工作项:${workTitleOf?.(turn.workId) ?? turn.workId}`", "`工作项:${turn.workId}`", T_TURNLOG, [WORK_TITLE]),
    ("G1", RAIL, "{title !== \"\" && <div className=\"ss-relations-title\">{title}</div>}", "{<div className=\"ss-relations-title\">{title}</div>}", T_REL, [RAIL_TITLE]),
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
    """这份测试里变红的行(整行留着:用例名里可能带「 > 」,按它切会把名字切没)。编译 / 套件级红不算数 —— 那是判据根本没被问到。"""
    r = subprocess.run(["npx", "vitest", "--run", test, "--reporter=verbose"], capture_output=True, text=True, cwd=ROOT, timeout=900)
    out = r.stdout + r.stderr
    if "Transform failed" in out or "Failed Suites" in out:
        return []
    names: list[str] = []
    for line in out.splitlines():
        s = line.strip()
        if s.startswith(("× ", "✗ ", "✕ ", "FAIL ")):
            # 整行保留,不按「 > 」取最后一段 —— 「一行话按要紧程度只挑一件:正在写 > 在做 > …」这样的名字
            # 切完只剩「没有」,一条真红了的用例会被报成「没红」。
            names.append(s)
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
        print(f"\n全部 {len(todo)} 条变异符合预期({red} 条实测变红 / 应红 {total_red}),还原后全绿。")
        return 0
    return 1


if __name__ == "__main__":
    sys.exit(main())
