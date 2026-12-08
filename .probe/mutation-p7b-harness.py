#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""变异自检:tests/web/harness-by-role.test.ts · harness-manage.test.ts · disclosure-lazy.test.ts ·
harness-unsaved.test.ts · ui-vocabulary.test.ts · text-budget.test.ts(2026-12-08 企业级打磨 P7b · 角色配置页)

U 系列是同批后补的「没保存的修改」(2026-12-08):草稿住在工作台里、离开守卫只有一处
(`app/leaveGuard.ts` 的 `useLeaveGuard`)、角色配置页 / 成员页 / 设置页都接在它上面。

每一条**真的改坏**一条判据(不是加注释),跑点名的那份测试,点名的那几条用例必须变红;
跑完逐字还原,并核对还原后的文件。锚点在动工之前先全部核一遍(原文恰有一处、变异真的改了东西)。

用法:
    python3 .probe/mutation-p7b-harness.py            # 全部
    python3 .probe/mutation-p7b-harness.py J1 B9      # 只跑点名的几条

⚠️ 运行期间仓库一个字不许改,也不许读(Read / git diff / rsync 都可能读到正被改坏的那一行)。
"""
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

T_ROLE = "tests/web/harness-by-role.test.ts"
T_PAGE = "tests/web/harness-manage.test.ts"
T_LAZY = "tests/web/disclosure-lazy.test.ts"
T_UNSAVED = "tests/web/harness-unsaved.test.ts"
T_VOCAB = "tests/web/ui-vocabulary.test.ts"
T_BUDGET = "tests/web/text-budget.test.ts"
TESTS = [T_ROLE, T_PAGE, T_LAZY, T_UNSAVED, T_VOCAB, T_BUDGET]

JUDG = "web/src/components/harness/judgments.ts"
BLOCKS = "web/src/components/harness/Blocks.tsx"
EDITOR = "web/src/components/harness/PromptUnitEditor.tsx"
HIST = "web/src/components/harness/HistoryPanel.tsx"
PAGE = "web/src/features/harness/HarnessManagePage.tsx"
CARD = "web/src/components/members/RoleHarness.tsx"
PRIM = "web/src/components/ui/primitives.tsx"
VOCAB = "web/src/lib/vocab.ts"
TABLE = "web/src/components/members/ToolTable.tsx"
UNSAVED = "web/src/components/harness/unsaved.ts"
WS = "web/src/components/harness/useHarnessWorkspace.ts"
GUARD = "web/src/app/leaveGuard.ts"
BARFILE = "web/src/components/ui/SaveBar.tsx"
MEMBERS = "web/src/features/members/MembersSection.tsx"
SETTINGS = "web/src/components/settings/SettingsPanel.tsx"

# ── 点名的用例(整行失败输出里找这段文字;名字里带「 > 」的也整行比)──
ROLE_HEAD = "研究工(1/2 份提示词、工具 3 个、工具清单读不出来)"
ALL_LOADED = "全部加载时不说分数"
UNSOLVED_HEAD = "卡片头是「算不出来(组织还没建好)」"
COUNT_TEXT = "`toolCountText`:算不出来 / 确实 0 个 / 计数"
UNSOLVED_ROW = "toolsSolved=false ⇒ 显示「算不出来」"
NOTE = "`toolSetNote`:清单的状态"
TS_BLOCK = "工具清单那一块:三行事实"
EDITOR_TEST = "勾选编辑器:算得出出厂上限才是勾选"
SAME = "`sameToolSet`:与顺序无关"
STRAY_SAME = "文件名写错的工具清单只有一种说法"
FOUR = "四类告警都在研究工面板里出现"
CLEAN = "干净的角色:一条红告警都没有"
ISSUES = "`roleIssueCount` = 四类之和"
NO_SECOND = "面板里**不再有第二份**状态摘要"
CONSTS = "权限边界:三项都标着"
CONSTS_PANE = "越界项与权限上限的条目都如实显示"
TITLE = "`unitTitle`:取第一行大标题"
OWN = "`unitIsRoleOwn`"
DEFAULT_ROW = "默认态:正文一个字都不在屏幕上"
TWO_BUTTONS = "两个按钮都在"
NO_VIEW = "负样本:找不到文件的提示词"
NO_TEXTAREA = "默认态没有 textarea"
HISTORY = "历史版本默认不取数、不画"
SDK_PILL = "三列表头都在"
STRAY_CARD = "文件名写错的工具清单必须报出来"

M_MISSING = "缺单元:点名到"
M_CLEAN = "干净视图 ⇒ 空数组"
M_INVALID = "集合文件无效:点名到角色与原因"
M_NOPE = "点名了不存在的角色"
M_EMPTY = "视图里没有任何角色"
M_BADGE = "有问题的角色带角标"
M_THREE = "三段标题齐全"
M_HEADER = "页头不印角色编号"
M_SCOPED = "标题里的角色名只在这个角色自己的页面上去掉"
M_CLIENT = "只有业务经理带「对接甲方」"
M_TOOLS = "可用工具段:文件位置原样给出"
M_RESET = "工具清单读不出来:页面上给得出路"
M_CONSTS = "权限边界段:标注"
M_UNSOLVED = "「算不出来」不许在这一页被显示成"
M_HISTORY = "历史版本不在这一页自己画"
M_SENTINEL = "状态词不许在本页出现"
M_ENTRY = "链接的地址逐字等于"
M_PICK_TABLE = "可用工具的勾选就是那张工具表"
STICKY = "左列角色清单跟着滚"
PICK_TABLE = "勾选编辑器就是一张带勾选框的工具表"
KEYED = "勾选编辑器的状态跟着角色走"
GROUP = "两个按钮是**一组**"
ONE_LINE = "`toolOneLine`:只截取、不改写"

L_CLOSED = "① 默认不画子内容"
L_TOGGLE = "③ 展开与否跟着原生开关走"
L_LAZY = "收着的时候页面上没有「恢复到这一版」"
L_CONFIRM = "「恢复到这一版」要过一道确认"
L_NOCALL = "「查看全文」收着时,提示词编辑器不画历史面板"

V_SELF = "规则表不是空的,而且每条都真的会咬人"
V_SCAN = "每个文件逐条比对 UI_TERM_RULES"
B_PERFILE = "① 每个文件 ≤ 基线"

# ── 没保存的修改(点名的用例在 harness-unsaved.test.ts)──
U_FACTORY = "出厂全部 = 现在生效的"
U_SAME = "`sameToolSet`:与顺序无关"
U_PROMPT = "提示词:没留草稿"
U_TOOLS = "工具勾选:没留草稿"
U_ANY = "有没有没保存的:提示词或工具勾选"
U_HIDDEN = "没被拦下 ⇒ 什么都不画"
U_BAR = "被拦下 ⇒ 说清为什么没跳"
U_ONLY = "登记守卫 / 关标签页那一问"
U_HOOK = "钩子:只在改过之后登记"
U_WS = "工作台:给了 `inPage` 才登记守卫"
U_FETCH = "工作台:每次挂载只取一次数"
U_PAGE = "角色配置页:换角色放行"
U_MEMBERS = "成员页:工作台由页面持有"
U_SETTINGS = "设置页也迁到了同一个钩子上"

MUTATIONS = [
    # ── judgments.ts:状态措辞只有一处 ──
    ("J1", JUDG, '    ? "已单独设置"', '    ? "生效中"', T_ROLE, [TS_BLOCK]),
    ("J2", JUDG, '      : "读不出来,暂时按出厂默认";', '      : "文件无效";', T_ROLE, [ROLE_HEAD]),
    ("J2b", JUDG, '      : "读不出来,暂时按出厂默认";', '      : "文件无效";', T_PAGE, [M_THREE]),
    ("J3", JUDG, '      ? "未单独设置(出厂默认)"', '      ? "无文件"', T_ROLE, [ALL_LOADED]),
    ("J4", JUDG, "`可用工具${UNSOLVED}`", "`可用工具 0 个`", T_ROLE, [UNSOLVED_HEAD]),
    ("J5", JUDG, "  if (role.toolsSolved === false) return UNSOLVED;",
     '  if (role.toolsSolved === false) return "0 个";', T_ROLE, [COUNT_TEXT, UNSOLVED_ROW]),
    ("J5b", JUDG, "  if (role.toolsSolved === false) return UNSOLVED;",
     '  if (role.toolsSolved === false) return "0 个";', T_PAGE, [M_UNSOLVED]),
    ("J6", JUDG, '  if (role.tools.length === 0) return "0 个(确实一个都没有)";',
     "  if (role.tools.length === 0) return UNSOLVED;", T_ROLE, [COUNT_TEXT]),
    ("J7", JUDG, '      ? "点下面的「恢复出厂」删掉这份清单,或者直接改上面这个文件。"',
     '      ? "到「角色配置」页可以恢复出厂。"', T_ROLE, [NOTE]),
    ("J7b", JUDG, '      ? "点下面的「恢复出厂」删掉这份清单,或者直接改上面这个文件。"',
     '      ? "到「角色配置」页可以恢复出厂。"', T_PAGE, [M_RESET]),
    # J8(2026-12-08 走查后改准):下面跟着勾选编辑器时这一块不再说(编辑器开头那一行说全了)
    ("J8a", JUDG, '  return editor === "edit" ? null : "想调整可用工具,到「角色配置」页勾选。";',
     '  return "想调整可用工具,到「角色配置」页勾选。";', T_ROLE, [NOTE, TS_BLOCK]),
    ("J8b", JUDG, '  return editor === "edit" ? null : "想调整可用工具,到「角色配置」页勾选。";',
     "  return null;", T_ROLE, [NOTE]),
    ("J9", JUDG, "      headline: `${missing.length} 份提示词找不到文件(登记了,但文件不在)`,",
     "      headline: `${missing.length} 个单元缺失`,", T_PAGE, [M_MISSING]),
    ("J10", JUDG, 'export const NO_CONFIG_ISSUES = "没有需要处理的配置问题。";',
     'export const NO_CONFIG_ISSUES = "无缺失单元。";', T_PAGE, [M_CLEAN]),
    ("J11", JUDG, "    headline: `${names.length} 个工具清单文件的文件名不属于任何角色,不会被读取(文件名要写成「角色编号.json」)`,",
     "    headline: `${names.length} 个工具集合文件名不属于任何角色`,", T_ROLE, [STRAY_CARD]),
    ("J11b", JUDG, "    headline: `${names.length} 个工具清单文件的文件名不属于任何角色,不会被读取(文件名要写成「角色编号.json」)`,",
     "    headline: `${names.length} 个工具集合文件名不属于任何角色`,", T_PAGE, [M_INVALID]),
    ("J12", JUDG, "    role.blockedByCeiling.length +\n    role.unknownTools.length",
     "    role.unknownTools.length", T_ROLE, [ISSUES]),
    ("J12b", JUDG, "    role.blockedByCeiling.length +\n    role.unknownTools.length",
     "    role.unknownTools.length", T_PAGE, [M_BADGE]),
    ("J13", JUDG, "      : loaded === role.promptUnits.length", "      : loaded > 0", T_ROLE, [ROLE_HEAD]),
    ("J14", JUDG, '    (role.toolSet.state === "invalid" ? 1 : 0) +', "    0 +", T_ROLE, [ISSUES]),
    ("J15", JUDG, "  return roles.find((r) => r.role === requested) ?? null;",
     "  return roles.find((r) => r.role === requested) ?? roles[0]!;", T_PAGE, [M_NOPE]),
    # ── Blocks.tsx:四类告警一条都不静默;权限边界标「写死在程序里」 ──
    ("B1", BLOCKS, '      {role.toolSet.state === "invalid" && (', "      {false && (", T_ROLE, [FOUR]),
    ("B2", BLOCKS, "      {role.blockedByCeiling.length > 0 && (", "      {false && (", T_ROLE, [FOUR]),
    ("B2b", BLOCKS, "      {role.blockedByCeiling.length > 0 && (", "      {false && (", T_PAGE, [M_TOOLS]),
    ("B3", BLOCKS, "      {role.unknownTools.length > 0 && (", "      {false && (", T_ROLE, [FOUR]),
    ("B3b", BLOCKS, "      {role.unknownTools.length > 0 && (", "      {false && (", T_PAGE, [M_TOOLS]),
    ("B4a", BLOCKS, "  if (missing.length === 0) return null;", "  if (missing.length < 0) return null;", T_ROLE, [CLEAN]),
    ("B4b", BLOCKS, "  if (missing.length === 0) return null;", "  if (missing.length >= 0) return null;", T_ROLE, [FOUR]),
    ("B5", BLOCKS, "<KV label=\"权限上限\" value={`${role.ceiling.length} 项 · 写死在程序里,这里改不了`} />",
     "<KV label=\"权限上限\" value={`${role.ceiling.length} 项 · 改不了`} />", T_ROLE, [CONSTS]),
    ("B5b", BLOCKS, "<KV label=\"权限上限\" value={`${role.ceiling.length} 项 · 写死在程序里,这里改不了`} />",
     "<KV label=\"权限上限\" value={`${role.ceiling.length} 项 · 改不了`} />", T_PAGE, [M_CONSTS]),
    ("B6", BLOCKS, '      <KV label="文件位置" value={<span className="ss-meta font-mono">{role.toolSet.path}</span>} />\n',
     "", T_ROLE, [TS_BLOCK]),
    ("B6b", BLOCKS, '      <KV label="文件位置" value={<span className="ss-meta font-mono">{role.toolSet.path}</span>} />\n',
     "", T_PAGE, [M_TOOLS]),
    ("B7", BLOCKS, "  const note = toolSetNote(role.toolSet.state, editor);",
     "  const note = toolSetNote(role.toolSet.state);", T_PAGE, [M_RESET]),
    # B7b(走查后改准):跟着编辑器时不留说明行 —— 空的也不留
    ("B7b", BLOCKS, "      {note !== null && <div className=\"ss-note\">{note}</div>}",
     "      <div className=\"ss-note\">{note}</div>", T_ROLE, [TS_BLOCK]),
    ("B18", BLOCKS, "个。保存后下一轮开始时生效。", "个。", T_ROLE, [EDITOR_TEST]),
    ("B8a", BLOCKS, "        <Disclosure summary={`每个工具是做什么的 · ${role.toolBriefs.length} 个`}>",
     "        <Disclosure summary={`工具说明 · ${role.toolBriefs.length} 个`}>", T_ROLE, [TS_BLOCK]),
    ("B8b", BLOCKS, "        <Disclosure summary={`每个工具是做什么的 · ${role.toolBriefs.length} 个`}>",
     "        <Disclosure defaultOpen summary={`每个工具是做什么的 · ${role.toolBriefs.length} 个`}>", T_ROLE, [TS_BLOCK]),
    ("B9", BLOCKS, "  if (invalid) {", "  if (false) {", T_ROLE, [EDITOR_TEST]),
    ("B9b", BLOCKS, "  if (invalid) {", "  if (false) {", T_PAGE, [M_RESET]),
    ("B10", BLOCKS, "  if (factoryTools.length === 0) return null;",
     "  if (factoryTools.length < 0) return null;", T_ROLE, [EDITOR_TEST]),
    ("B11", BLOCKS, "          disabled={busy !== null || !dirty}", "          disabled={busy !== null}", T_ROLE, [EDITOR_TEST]),
    # B12 / B13(`sameToolSet`)2026-12-08 随同「没保存的修改」搬去了 unsaved.ts —— 编辑器与页面都要用它。
    ("B12", UNSAVED, "  if (a.size !== b.size) return false;", "  if (a.size < 0) return false;", T_UNSAVED, [U_SAME]),
    ("B13", UNSAVED, "  for (const x of a) if (!b.has(x)) return false;",
     "  for (const x of a) if (!b.has(x) && false) return false;", T_UNSAVED, [U_SAME]),
    ("B14", BLOCKS, '      <Disclosure summary="逐项看看(内部名称)">', '      <Disclosure summary="逐项看看">', T_ROLE, [CONSTS]),
    ("B15", BLOCKS, "<span className=\"ss-meta\">有 {missing.length} 份提示词找不到文件 —— 这几条职责从没告诉过他:</span>",
     "<span className=\"ss-meta\">有 {missing.length} 个单元缺失:</span>", T_ROLE, [FOUR]),
    ("B17", BLOCKS, '      {role.toolSet.state === "ok" && removed.length > 0 && (', "      {false && (", T_ROLE, [TS_BLOCK]),
    # ── PromptUnitEditor.tsx:默认一行一份,两个按钮 ──
    ("P13", EDITOR, '<span className="flex items-center gap-2" style={{ marginLeft: "auto" }}>',
     '<span className="contents" style={{ marginLeft: "auto" }}>', T_ROLE, [GROUP]),
    ("P1", EDITOR, '  if (unit.content.trim() === "") return unit.id;', '  if (unit.content.trim() === "") return "";', T_ROLE, [TITLE]),
    ("P2", EDITOR, r"  const heading = lines.find((l) => /^#\s+\S/.test(l));",
     r"  const heading = lines.find((l) => /^##\s+\S/.test(l));", T_ROLE, [TITLE]),
    ("P3", EDITOR, "    if (at > 0) title = title.slice(at + 3).trim();", "    if (at > 0) title = title;", T_ROLE, [TITLE]),
    ("P4", EDITOR, "export const UNIT_TITLE_MAX = 40;", "export const UNIT_TITLE_MAX = 400;", T_ROLE, [TITLE]),
    ("P5", EDITOR, "  return unitId.startsWith(`${role}.`);", "  return unitId.startsWith(role);", T_ROLE, [OWN]),
    ("P6", EDITOR, "        {unit.content.length > 0 && (", "        {true && (", T_ROLE, [NO_VIEW]),
    ("P7", EDITOR, '            {expanded ? "收起" : "查看全文"}', '            {expanded ? "收起" : "更多"}', T_ROLE, [TWO_BUTTONS, NO_VIEW]),
    ("P8", EDITOR, '          {editing ? "收起编辑" : "编辑"}', '          {editing ? "收起编辑" : "改"}', T_ROLE, [TWO_BUTTONS, NO_VIEW]),
    ("P9", EDITOR, "  const [expanded, setExpanded] = useState(false);", "  const [expanded, setExpanded] = useState(true);",
     T_ROLE, [DEFAULT_ROW, HISTORY]),
    ("P10", EDITOR, "  const [editing, setEditing] = useState(false);", "  const [editing, setEditing] = useState(true);",
     T_ROLE, [NO_TEXTAREA]),
    ("P11", EDITOR, "      {expanded && !editing && historyRev !== undefined && unit.content.length > 0 && (",
     "      {historyRev !== undefined && (", T_ROLE, [HISTORY]),
    ("P11b", EDITOR, "      {expanded && !editing && historyRev !== undefined && unit.content.length > 0 && (",
     "      {historyRev !== undefined && (", T_LAZY, [L_NOCALL]),
    ("P12", EDITOR, "      {expanded && !editing && unit.content.length > 0 && (\n        <pre",
     "      {!editing && unit.content.length > 0 && (\n        <pre", T_ROLE, [DEFAULT_ROW]),
    # ── HistoryPanel.tsx:展开才取数;恢复要过确认 ──
    ("H1", HIST, '    <Disclosure lazy summary="历史版本">', '    <Disclosure summary="历史版本">', T_LAZY, [L_LAZY]),
    ("H2", HIST, "          {confirming === e.sha ? (", "          {true ? (", T_LAZY, [L_CONFIRM]),
    ("H3", HIST, "              onClick={() => setConfirming(e.sha)}", "              onClick={() => rollback(e.sha)}", T_LAZY, [L_CONFIRM]),
    # ── primitives.tsx:lazy ──
    ("D1", PRIM, "      {open ? body : null}", "      {body}", T_LAZY, [L_CLOSED]),
    ("D2", PRIM, '<details className="ss-disclosure" open={open} onToggle=',
     '<details className="ss-disclosure" onToggle=', T_LAZY, [L_CLOSED]),
    ("D3", PRIM, "onToggle={(e) => setOpen(e.currentTarget.open)}", "onToggle={() => {}}", T_LAZY, [L_TOGGLE]),
    ("D4", PRIM, '<details className="ss-disclosure" open={open} onToggle=',
     '<details className="ss-disclosure" open onToggle=', T_LAZY, [L_CLOSED]),
    # ── HarnessManagePage.tsx ──
    ("M1", PAGE, '    role.toolSet.state === "invalid"\n      ? "reset"\n      : role.toolsSolved !== false && factoryTools.length > 0\n        ? "edit"\n        : undefined;',
     '    role.toolsSolved !== false && factoryTools.length > 0\n      ? "edit"\n      : undefined;', T_PAGE, [M_RESET]),
    ("M2", PAGE, '      <Section title="权限边界" helpId="harness.gates">', '      <Section title="代码内常量" helpId="harness.gates">',
     T_PAGE, [M_THREE]),
    ("M3", PAGE, '      <Section title="可用工具" helpId="harness.toolset">', '      <Section title="工具面" helpId="harness.toolset">',
     T_PAGE, [M_THREE]),
    ("M3b", PAGE, '      <Section title="可用工具" helpId="harness.toolset">', '      <Section title="工具面" helpId="harness.toolset">',
     T_VOCAB, [V_SCAN]),
    ("M4", PAGE, '      <Disclosure summary="技术细节">', '      <Disclosure summary="原始字段">', T_PAGE, [M_HEADER]),
    ("M5", PAGE, '        <div className="ss-meta font-mono">角色编号 = {role.role}</div>\n', "", T_PAGE, [M_HEADER]),
    ("M6", PAGE, "        {role.clientFacing && (", "        {false && (", T_PAGE, [M_CLIENT]),
    ("M7", PAGE, "    return view.roles.length === 0 ? (", "    return view.roles.length > 0 ? (", T_PAGE, [M_NOPE, M_EMPTY]),
    ("M8", PAGE, "              historyRev={historyRev}", "              historyRev={undefined}", T_PAGE, [M_HISTORY]),
    ("M9", PAGE, "          <ToolSetAlerts role={role} />\n", "", T_PAGE, [M_TOOLS]),
    ("M10", PAGE, "        <RoleConstants role={role} />\n", "", T_PAGE, [M_CONSTS]),
    ("M11", PAGE, "          {harnessStatusText(role)}", '          {"提示词 0 份"}', T_PAGE, [M_THREE]),
    ("M12", PAGE, "              scoped={unitIsRoleOwn(u.id, role.role)}", "              scoped={false}", T_PAGE, [M_SCOPED]),
    ("M13", PAGE, '          <ToolSurface role={role} editor={editor} />', '          <ToolSurface role={role} />', T_PAGE, [M_RESET]),
    ("M15", PAGE, '<Section title="提示词" count={role.promptUnits.length}>',
     '<Section title="提示词单元" count={role.promptUnits.length}>', T_PAGE, [M_SENTINEL]),
    ("M15b", PAGE, '<Section title="提示词" count={role.promptUnits.length}>',
     '<Section title="提示词单元" count={role.promptUnits.length}>', T_VOCAB, [V_SCAN]),
    # ── RoleHarness.tsx(成员页那张卡)──
    ("R1", CARD, "      <ToolSetAlerts role={role} />\n", "", T_ROLE, [FOUR]),
    ("R2", CARD, "      <MissingUnitsAlert missing={missingUnits(role)} />\n", "", T_ROLE, [FOUR]),
    ("R3", CARD, '      <Disclosure summary="可用工具与权限边界">', '      <Disclosure summary="可用工具">', T_ROLE, [NO_SECOND]),
    ("R4", CARD, "              {view.strayToolSetFiles.length > 0 && (", "              {false && (", T_ROLE, [STRAY_CARD]),
    ("R5", CARD, '{strayToolFilesFact(view.strayToolSetFiles).headline} —— {view.strayToolSetFiles.join(" · ")}',
     '{"工具集合文件名不属于任何角色"} —— {view.strayToolSetFiles.join(" · ")}', T_ROLE, [STRAY_CARD]),
    ("R6", CARD, '            href={toHash(toRoute("harness", { role }))}', '            href="#"', T_PAGE, [M_ENTRY]),
    ("R7", CARD, "      historyRev={ws.historyRev}", "      historyRev={undefined}", T_ROLE, [HISTORY]),
    ("R8", CARD, "              scoped={unitIsRoleOwn(u.id, role.role)}", "              scoped={false}", T_ROLE, [TITLE]),
    ("R9", CARD, "      <RoleConstants role={role} />\n", "", T_ROLE, [CONSTS_PANE]),
    # ── vocab.ts:词表规矩 ──
    ("V1", VOCAB, '  { name: "工具清单", use: "工具清单", never: /集合文件|工具集文件/, scope: "sentence" },\n', "", T_VOCAB, [V_SELF]),
    ("V2", VOCAB, "never: /集合文件|工具集文件/", "never: /工具集文件/", T_VOCAB, [V_SELF]),
    ("V3", VOCAB, "never: /甲方接口/", "never: /甲方接口X/", T_VOCAB, [V_SELF]),
    ("V4", VOCAB, "never: /回滚/", "never: /回滚了/", T_VOCAB, [V_SELF]),
    ("V5", VOCAB, 'use: "可用工具 N 个", never: /实得/', 'use: "实得工具", never: /实得X/', T_VOCAB, [V_SELF]),
    # ── ToolTable.tsx ──
    ("T1", TABLE, "                    系统自带\n                  </span>", "                    SDK 内置\n                  </span>", T_ROLE, [SDK_PILL]),
    ("T2", TABLE, '{b.source === "sdk" && (', "{false && (", T_ROLE, [SDK_PILL]),
    # ── 带勾选框的工具表(勾选编辑器并进工具表;用户 10-08:「一对英文名称的 list,完全不知道都有些啥」)──
    ("K1", TABLE, "{compact ? toolOneLine(b.purpose) : <Markdown text={b.purpose} />}", "{<Markdown text={b.purpose} />}",
     T_ROLE, [PICK_TABLE]),
    ("K2", TABLE, 'className={off ? "ss-row-off" : undefined}', "className={undefined}", T_ROLE, [PICK_TABLE]),
    ("K3", TABLE, "const end = plain.search(/[。;;\\n]/);", "const end = -1;", T_ROLE, [ONE_LINE]),
    ("K4", TABLE, "return first.length > TOOL_LINE_MAX ? `${first.slice(0, TOOL_LINE_MAX)}…` : first;", "return first;", T_ROLE, [ONE_LINE]),
    ("K5", TABLE, "checked={!off}", "checked={true}", T_ROLE, [PICK_TABLE]),
    ("K6", TABLE, "{checkId === undefined ? b.name : <label htmlFor={checkId}>{b.name}</label>}", "{b.name}", T_ROLE, [PICK_TABLE]),
    ("K7", BLOCKS, "picking={{ checked, onToggle: toggle, disabled: busy !== null }}", "", T_ROLE, [EDITOR_TEST]),
    ("K8", BLOCKS, "      {briefs !== undefined && briefs.length > 0 ? (\n        <ToolTable",
     "      {false ? (\n        <ToolTable", T_ROLE, [EDITOR_TEST]),
    ("K9", BLOCKS, '        editor === "edit" ? null : (', '        editor === "never" ? null : (', T_ROLE, [TS_BLOCK]),
    ("K10", BLOCKS, "<Disclosure summary={`完整说明 · ${briefs.length} 个`}>",
     "<Disclosure defaultOpen summary={`完整说明 · ${briefs.length} 个`}>", T_ROLE, [EDITOR_TEST]),
    # M16:说明随角色视图一起递给编辑器(2026-12-08 起编辑器收整个角色)—— 拿掉说明,页面上的勾选就退回只有名字的勾选框
    ("M16", PAGE, "              role={role}\n              checked={toolChecks[role.role] ?? toolBaselineOf(role)}",
     "              role={{ ...role, toolBriefs: undefined }}\n              checked={toolChecks[role.role] ?? toolBaselineOf(role)}",
     T_PAGE, [M_PICK_TABLE]),
    ("M17", PAGE, '<div className="sticky top-4">', "<div>", T_PAGE, [STICKY]),
    ("K11", TABLE, '  if ((first.match(/\\(/g) ?? []).length > (first.match(/\\)/g) ?? []).length) first = first.slice(0, first.indexOf("("));',
     "", T_ROLE, [ONE_LINE]),
    ("K12", TABLE, '  if (!first.endsWith("。")) first = first.replace(/[;;\\s]+$/, "");', "", T_ROLE, [ONE_LINE]),
    ("K13", BLOCKS, "return <ToolSetEditorBody key={props.role.role} {...props} />;", "return <ToolSetEditorBody {...props} />;",
     T_ROLE, [KEYED]),
    ("K14", BLOCKS, "function ToolSetEditorBody({", "export function ToolSetEditorBody({", T_ROLE, [KEYED]),
    # ── U · 没保存的修改(2026-12-08 后补):草稿住在工作台里、守卫只有一处 ──
    ("U1", UNSAVED, "  return [...role.tools, ...role.toolSet.removedByToolSet];", "  return [...role.tools];",
     T_UNSAVED, [U_FACTORY]),
    ("U2", UNSAVED, '  return new Set(role.toolSet.state === "absent" ? factoryToolsOf(role) : role.tools);',
     "  return new Set(factoryToolsOf(role));", T_UNSAVED, [U_FACTORY, U_TOOLS]),
    ("U5", UNSAVED, "      if (draft !== undefined && draft !== u.content && !ids.includes(u.id)) ids.push(u.id);",
     "      if (draft !== undefined && !ids.includes(u.id)) ids.push(u.id);", T_UNSAVED, [U_PROMPT, U_ANY]),
    ("U6", UNSAVED, "    if (checked !== undefined && !sameToolSet(checked, toolBaselineOf(role))) roles.push(role.role);",
     "    if (checked !== undefined) roles.push(role.role);", T_UNSAVED, [U_TOOLS, U_ANY]),
    ("U7", UNSAVED, "  return unsavedPromptIds(view, drafts).length > 0 || unsavedToolRoles(view, checks).length > 0;",
     "  return unsavedPromptIds(view, drafts).length > 0;", T_UNSAVED, [U_ANY]),
    ("U8", BARFILE, "      state={props.blocked ? { kind: \"blocked\", problem: null } : { kind: \"hidden\" }}",
     '      state={{ kind: "hidden" }}', T_UNSAVED, [U_BAR]),
    ("U9", BARFILE, "      state={props.blocked ? { kind: \"blocked\", problem: null } : { kind: \"hidden\" }}",
     '      state={{ kind: "blocked", problem: null }}', T_UNSAVED, [U_HIDDEN]),
    ("U10", BARFILE, "    <SaveBar\n      sticky\n      state=", "    <SaveBar\n      state=", T_UNSAVED, [U_BAR]),
    ("U11", BARFILE, "      {props.onSave !== undefined && (", "      {true && (", T_UNSAVED, [U_BAR]),
    ("U12", GUARD, "      if (inPageRef.current(target)) return true;", "      if (inPageRef.current(target) && false) return true;",
     T_UNSAVED, [U_HOOK]),
    ("U13", GUARD, "  inPageRef.current = inPage;", "  inPageRef.current = () => false;", T_UNSAVED, [U_HOOK]),
    ("U14", GUARD, "      pendingRef.current = target;\n      setBlocked(true);\n      return false;",
     "      setBlocked(true);\n      return false;", T_UNSAVED, [U_HOOK]),
    ("U15", GUARD, "    if (!dirty) return;\n    const ask = (e: BeforeUnloadEvent): void => {",
     "    if (true) return;\n    const ask = (e: BeforeUnloadEvent): void => {", T_UNSAVED, [U_HOOK]),
    ("U16", GUARD, "    setLeaveGuard(null);\n    return target;", "    return target;", T_UNSAVED, [U_HOOK]),
    ("U17", GUARD, "  const stay = useCallback((): void => {\n    pendingRef.current = null;",
     "  const stay = useCallback((): void => {\n    if (false) pendingRef.current = null;", T_UNSAVED, [U_HOOK]),
    ("U18", WS, "    dirty: unsaved && inPage !== undefined,", "    dirty: unsaved,", T_UNSAVED, [U_WS]),
    ("U19", WS, "    if (!enabled || loadedRef.current) return;", "    if (!enabled) return;", T_UNSAVED, [U_FETCH]),
    ("U20", WS, "        loadedRef.current = true;\n        setView(v);", "        setView(v);", T_UNSAVED, [U_FETCH]),
    ("U21", WS, "    setToolChecks({});\n    const v = viewRef.current;", "    const v = viewRef.current;", T_UNSAVED, [U_WS]),
    ("U22", WS, "    if (target !== null) navigate(target);", "", T_UNSAVED, [U_WS]),
    # 工作台不自己建路由(每多一份,后退被拦下时就多压一条历史)
    ("U38", WS, "  const enabled = options?.enabled ?? true;\n", "  const enabled = options?.enabled ?? true;\n  useAppLocation();\n",
     T_UNSAVED, [U_WS]),
    ("U23", PAGE, 'useHarnessWorkspace({ inPage: (target) => target.route === "harness" })',
     "useHarnessWorkspace({ inPage: () => false })", T_UNSAVED, [U_PAGE]),
    ("U24", PAGE, "checked={toolChecks[role.role] ?? toolBaselineOf(role)}", "checked={toolBaselineOf(role)}", T_UNSAVED, [U_PAGE]),
    ("U25", PAGE, "onCheckedChange={(next) => onToolCheck(role.role, next)}", "onCheckedChange={() => undefined}",
     T_UNSAVED, [U_PAGE]),
    ("U26", PAGE, "blocked={ws.blocked}", "blocked={false}", T_UNSAVED, [U_PAGE]),
    ("U27", PAGE, "        discardAndLeave={() => ws.discardAndLeave(navigate)}\n      />\n    </div>\n  );\n}",
     "        discardAndLeave={() => ws.discardAndLeave(navigate)}\n      />\n      <span />\n    </div>\n  );\n}",
     T_UNSAVED, [U_PAGE]),
    ("U28", MEMBERS, "    enabled: selected !== null,", "    enabled: true,", T_UNSAVED, [U_MEMBERS]),
    ("U29", MEMBERS, '      paramOf(t, "section") === "members" &&\n', "", T_UNSAVED, [U_MEMBERS]),
    ("U30", MEMBERS, 'members.data.some((m) => m.id === paramOf(t, "member")),', "true,", T_UNSAVED, [U_MEMBERS]),
    ("U31", MEMBERS, "ws={harnessWs}", "ws={{ ...harnessWs, drafts: {} }}", T_UNSAVED, [U_MEMBERS]),
    ("U32", MEMBERS, "blocked={harnessWs.blocked}", "blocked={false}", T_UNSAVED, [U_MEMBERS]),
    ("U33", MEMBERS, "onApplied: () => setHarnessRevision((r) => r + 1),", "onApplied: undefined,", T_UNSAVED, [U_MEMBERS]),
    ("U34", CARD, "drafts={ws.drafts}", "drafts={{}}", T_UNSAVED, [U_MEMBERS]),
    ("U35", MEMBERS, "        discardAndLeave={() => harnessWs.discardAndLeave(navigate)}\n      />\n    </div>\n  );\n}",
     "        discardAndLeave={() => harnessWs.discardAndLeave(navigate)}\n      />\n      <span />\n    </div>\n  );\n}",
     T_UNSAVED, [U_MEMBERS]),
    ("U36", SETTINGS, "useLeaveGuard({ dirty, inPage: (target) => target.route === \"settings\" })",
     "useLeaveGuard({ dirty: false, inPage: (target) => target.route === \"settings\" })", T_UNSAVED, [U_SETTINGS]),
    ("U37", SETTINGS, "onStay={guard.stay}", "onStay={() => undefined}", T_UNSAVED, [U_SETTINGS]),
    # ── 负对照:只往注释里写旧的写法(守卫的登记语句 / beforeunload)—— 判据读的是剥掉注释之后的语句,必须保持全绿 ──
    ("N2", WS, "const NEVER_IN_PAGE = (): boolean => false;",
     "// 以前这里写过 setLeaveGuard((target) => target.route === \"harness\"); 与 window.addEventListener(\"beforeunload\", ask);\n"
     "const NEVER_IN_PAGE = (): boolean => false;", T_UNSAVED, []),
    # ── 文字预算 ──
    ("X1", CARD, '              title="各项的数在下面「展开配置」里"',
     '              title="各项的数在下面「展开配置」里,这里逐项列出提示词几份可用工具几个工具清单的状态权限上限几项能写哪些记录不给用哪些工具每一项都来自同一份角色配置读面"',
     T_BUDGET, [B_PERFILE]),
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
        red += 1 if (expect and not missing) else caught and not expect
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
