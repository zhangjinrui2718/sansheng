#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
变异自检:企业级打磨 P6「项目页:列表只画一遍、页头是位置行、已结项只说成果、说的是普通话」(2026-12-08)

  S · app/Sidebar                          —— 项目列表屏不再左右各画一份(点开了某个项目才挂左栏)
  H · ProjectDetailPage / ProjectListPage   —— 页头的位置行是真链接;「对话」两处靠类带齐 24px,不靠行内内边距
  X · styles/globals.css                    —— 次要按钮的类自带下限 / 位置行的可点区域 / 分段的竖向节奏
  O · features/projects/ProjectOverview     —— 已结项:不取运行态、不出「最要紧」、卡片交给判据层、没有右浮统计
  D · lib/dashboard.ts + DashboardCards     —— 成果卡(选组 / 交付物数 / 已验收数 / 普通话 / 那张卡可以不出)
  F · entities/projectGroups.ts             —— 「已结项」只有一处判据(放弃也算)
  R · features/projects/ProjectRecords      —— 「此刻」只为没结项的项目渲染;现场收进「技术细节」;悬停里不放编号
  G · lib/orgState.ts                       —— 五档的判据顺序 / 指路 / 读不到不等于空闲
  N · lib/platformNotices.ts                —— 记录卡上的两个类名
  C · features/projects/Cost.tsx            —— 成本汇总的空窗口说法

纪律(AGENTS.md「测试判据:变异自检要真的改坏一遍」):
- 每条变异必须真的改写语句(不是加注释),并在改后断言「那一行确实变了」;
- 每条**点名**它该弄红哪份测试里的哪几条用例(只跑那一份;点名的那几条没红 = 没咬合);
- 另有**负对照**(只往注释里写旧写法)必须保持全绿;
- 只认 Failed Tests(Transform failed / Failed Suites 不算数);
- 用内存里的原文写回复原,断言逐字相同(不用 git checkout)。
"""
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

T_DASH = "tests/web/project-dashboard.test.ts"
T_ORG = "tests/web/org-state.test.ts"
T_NOTICE = "tests/web/platform-notices.test.ts"
T_PROJ = "tests/web/projects-page.test.ts"
T_BM = "tests/web/bm-page.test.ts"
T_FLOOR = "tests/web/ui-floor.test.ts"
T_VOCAB = "tests/web/ui-vocabulary.test.ts"
TESTS = [T_DASH, T_ORG, T_NOTICE, T_PROJ, T_BM, T_FLOOR, T_VOCAB]

SIDEBAR = "web/src/app/Sidebar.tsx"
DETAIL = "web/src/features/projects/ProjectDetailPage.tsx"
LIST = "web/src/features/projects/ProjectListPage.tsx"
CSS = "web/src/styles/globals.css"
OVERVIEW = "web/src/features/projects/ProjectOverview.tsx"
DASH = "web/src/lib/dashboard.ts"
CARDS = "web/src/components/dashboard/DashboardCards.tsx"
GROUPS = "web/src/entities/projectGroups.ts"
RECORDS = "web/src/features/projects/ProjectRecords.tsx"
ORG = "web/src/lib/orgState.ts"
NOTICES = "web/src/lib/platformNotices.ts"
COST = "web/src/features/projects/Cost.tsx"

FINISHED = "  const finished = detail !== null && isProjectFinished(detail.status);\n"
LIVE_LINE = "  const live = useProjectLive(detail === null || finished ? null : projectId, { pollMs: 0 });\n"
CALL_LINE = "        : overviewCardsOf(detail, projectId, conversationId, finished\n"
PICK_GROUP = "  if (isProjectFinished(detail.status)) {\n"

# (编号, 文件, 原文, 变异后, 测试文件, 该红的用例名(子串))
MUTATIONS = [
    # ── S · 项目列表屏 ──
    ("S1", SIDEBAR,
     "  const withRail = props.route === \"chat\" || (props.route === \"projects\" && projectOpen);\n",
     "  const withRail = props.route === \"chat\" || props.route === \"projects\";\n",
     T_BM, ["Sidebar:业务经理页的左栏是**对话历史**"]),
    ("S2", SIDEBAR,
     "  const projectOpen = props.projectInAddress !== null && props.projectInAddress !== \"\";\n",
     "  const projectOpen = props.projectInAddress !== null;\n",
     T_BM, ["Sidebar:业务经理页的左栏是**对话历史**"]),
    # ── H · 页头与行尾的「对话」 ──
    ("H1", DETAIL,
     "          <a href=\"#/projects\" className=\"ss-crumb\" data-role=\"project-back\">\n",
     "          <a href=\"#/projects\" data-role=\"project-back\">\n",
     T_PROJ, ["详情页头是一个位置行"]),
    ("H2", DETAIL,
     "            className=\"sansheng-button\"\n            title=\"去这个项目和业务经理的对话\"\n",
     "            className=\"sansheng-button\"\n            style={{ padding: \"1px 8px\" }}\n            title=\"去这个项目和业务经理的对话\"\n",
     T_PROJ, ["详情页头是一个位置行"]),
    ("H3", LIST,
     "          className=\"ss-link flex-none\"\n",
     "          className=\"ss-link\"\n",
     T_PROJ, ["行尾「对话」是真地址,自带项目"]),
    # ── X · 样式表 ──
    # 2026-12-08 锚点随迁(按钮档位):那条「下限写在这个类上」的声明并进了与主按钮共用的规则
    # (常规档 28px)—— 变异的意思不变:把下限拿掉,「挂在 <a> 上的按钮也够 24」那条要红。
    ("X1", CSS,
     "    min-height: var(--button-height-sm);\n    padding: 4px var(--button-padding-x);\n",
     "    padding: 4px var(--button-padding-x);\n",
     T_FLOOR, ["挂在 <a> 上的按钮也够 24"]),
    ("X2", CSS,
     "  .ss-stack {\n    display: flex;\n    flex-direction: column;\n    gap: 16px;\n  }\n",
     "  .ss-stack {\n    display: flex;\n    flex-direction: column;\n    gap: 0;\n  }\n",
     T_DASH, ["两段的根节点用同一个竖向节奏"]),
    ("X3", CSS,
     "  .ss-crumb {\n    color: var(--text-2);\n    text-decoration: none;\n    padding-top: 4px;\n",
     "  .ss-crumb {\n    color: var(--text-2);\n    text-decoration: none;\n",
     T_FLOOR, ["挂在 <a> 上的按钮也够 24"]),   # 2026-12-08 按钮档位:那条断言并进了「挂在 <a> 上…」这一条
    # ── O · 概览:已结项的项目没有「此刻」 ──
    ("O1", OVERVIEW, LIVE_LINE,
     "  const live = useProjectLive(projectId, { pollMs: 0 });\n",
     T_DASH, ["运行态那一份按「已结项」决定取不取"]),
    # (2026-12-08 走查实测:详情读到之前 `finished` 恒假 ⇒ 已结项的项目第一帧照样打一次 /live ——
    #  要等详情读到再取;只钉 `finished ? null : projectId` 抓不到它。)
    ("O1b", OVERVIEW, LIVE_LINE,
     "  const live = useProjectLive(finished ? null : projectId, { pollMs: 0 });\n",
     T_DASH, ["运行态那一份按「已结项」决定取不取"]),
    ("O2", OVERVIEW,
     "    () => (finished || liveReading ? null : nextThing(dashboardFacts)),\n",
     "    () => (finished ? null : nextThing(dashboardFacts)),\n",
     # (第二轮实测:这一条由「运行态那一份按…」那条哨兵咬住;`liveReading` 的定义与交付物清单那两处
     #  另有 O2b / O7 / O8 —— 点名「还没读到」那条是点名多了。)
     T_DASH, ["运行态那一份按「已结项」决定取不取"]),
    ("O2b", OVERVIEW,
     "  const liveReading = live.loading && live.data === null;\n",
     "  const liveReading = false;\n",
     T_DASH, ["「还没读到」不是「读不到」"]),
    ("O3", OVERVIEW, FINISHED,
     "  const finished = false;\n",
     T_DASH, ["运行态那一份按「已结项」决定取不取"]),
    # (首轮变异 O3 漏网:哨兵只钉了函数名,页面上另有一处也读 `isProjectFinished(detail.status)` ⇒ 全绿。
    #  判据补成钉**定义的那一行**之后才咬合 —— 漏网是判据弱,不是变异弱。)
    ("O4", OVERVIEW, CALL_LINE,
     "        : overviewCardsOf(detail, projectId, finished\n",
     T_DASH, ["概览分段的项目来自外壳"]),
    ("O4b", OVERVIEW, CALL_LINE,
     "        : countCards({ works: detail.counts.works }, projectId, conversationId, finished\n",
     T_DASH, ["计数读服务端算好的 detail.counts"]),
    ("O5", OVERVIEW,
     "    <div data-role=\"project-overview\" className=\"ss-stack\">\n",
     "    <div data-role=\"project-overview\">\n",
     T_DASH, ["两段的根节点用同一个竖向节奏"]),
    ("O6", OVERVIEW,
     "    <div data-role=\"project-overview\" className=\"ss-stack\">\n",
     "    <div data-role=\"project-overview\" className=\"ss-stack\">\n      <StatStrip items={[]} />\n",
     T_DASH, ["页头下面右浮的那一行统计退场"]),
    ("O7", OVERVIEW,
     "  const deliverables = useProjectDeliverables(finished ? projectId : null);\n",
     "  const deliverables = useProjectDeliverables(projectId);\n",
     T_DASH, ["「还没读到」不是「读不到」"]),
    ("O8", OVERVIEW,
     "      detail === null || (finished && deliverables.loading && deliverableCounts === null)\n        ? []\n",
     "      detail === null\n        ? []\n",
     T_DASH, ["「还没读到」不是「读不到」"]),
    # ── D · 判据层:选哪一组卡片、数从哪来 ──
    ("D1", DASH, PICK_GROUP,
     "  if (detail.status === \"done\") {\n",
     T_DASH, ["已结项 / 已放弃的项目出四张成果卡"]),
    ("D2", DASH, PICK_GROUP,
     "  if (false) {\n",
     T_DASH, ["已结项 / 已放弃的项目出四张成果卡"]),
    ("D3", DASH,
     "        deliverables: outcome?.data?.total ?? null,\n",
     "        deliverables: 0,\n",
     T_DASH, ["只认交付物清单的读面", "已结项 / 已放弃的项目出四张成果卡"]),
    ("D4", DASH,
     "        accepted: outcome?.data?.accepted ?? null,\n",
     "        accepted: outcome?.data?.total ?? null,\n",
     T_DASH, ["只认交付物清单的读面"]),
    ("D5", DASH,
     "      to: toProjectSection(facts.projectId, \"members\"),\n",
     "      to: toProjectSection(facts.projectId, \"works\"),\n",
     T_DASH, ["仪器自检:给了 next 就渲染"]),
    ("D6", DASH,
     "标成了「${blockerSeverityLabel(high[0]?.severity ?? \"\")}」",
     "标成了「${high[0]?.severity ?? \"\"}」",
     T_DASH, ["每一档的话都是普通话"]),
    ("D7", CARDS,
     "      {next !== null && <NextThingView next={next} />}\n",
     "      <NextThingView next={next} />\n",
     T_DASH, ["next = null ⇒ 卡片那一排照出"]),
    # (2026-12-08 走查实测:第一版把「有过裁决的 + 还没验收的」当交付物数 —— 一个交付过东西的已结项项目显示「交付物 0」。
    #  数改成只认交付物清单的读面之后,下面两条钉住「读不到就说读不到,不编一个 0」。)
    ("D8", DASH,
     "        deliverables: outcome?.data?.total ?? null,\n",
     "        deliverables: outcome?.data?.total ?? 0,\n",
     T_DASH, ["那两张卡说「读不到」"]),
    ("D9", DASH,
     "        accepted: outcome?.data?.accepted ?? null,\n",
     "        accepted: outcome?.data?.accepted ?? 0,\n",
     T_DASH, ["那两张卡说「读不到」"]),
    # ── F · 「已结项」的判据 ──
    ("F1", GROUPS,
     "  return status === \"done\" || status === \"abandoned\";\n",
     "  return status === \"done\";\n",
     T_DASH, ["已结项 / 已放弃的项目出四张成果卡"]),
    # ── R · 记录分段 ──
    ("R1", RECORDS,
     "                      <NoticeBody content={r.notice.content} technical />\n",
     "                      <NoticeBody content={r.notice.content} />\n",
     T_DASH, ["记录分段:停下过与漏了工作记录两类都走 technical"]),
    ("R2", RECORDS,
     "technical={r.kind === \"compliance\"}",
     "technical={false}",
     T_DASH, ["记录分段:停下过与漏了工作记录两类都走 technical"]),
    ("R3", RECORDS,
     "        {finished ? null : (\n        <div className=\"ss-note mb-1.5\">\n",
     "        {(\n        <div className=\"ss-note mb-1.5\">\n",
     T_DASH, ["记录分段:「此刻」那一行只为没结项的项目渲染"]),
    ("R4", RECORDS, LIVE_LINE,
     "  const live = useProjectLive(projectId, { pollMs: 0 });\n",
     T_DASH, ["记录分段:「此刻」那一行只为没结项的项目渲染"]),
    ("R5", RECORDS, FINISHED,
     "  const finished = false;\n",
     T_DASH, ["记录分段:「此刻」那一行只为没结项的项目渲染"]),
    ("R6", RECORDS,
     "  if (technical) {\n",
     "  if (false) {\n",
     T_DASH, ["全文在 DOM 里,但默认折叠在「技术细节」下面"]),
    ("R7", RECORDS,
     "        <Disclosure summary=\"技术细节\">{body}</Disclosure>\n",
     "        <Disclosure summary=\"技术细节\" defaultOpen>{body}</Disclosure>\n",
     T_DASH, ["全文在 DOM 里,但默认折叠在「技术细节」下面"]),
    ("R8", RECORDS,
     "                      data-stop-state={r.state.key}\n                      data-notice-id={r.notice.id}\n",
     "                      data-stop-state={r.state.key}\n                      data-notice-id={r.notice.id} title={r.notice.id}\n",
     T_DASH, ["悬停里不再放库里的编号与英文取值"]),
    ("R9", RECORDS,
     "  const runtime = orgRuntime({ messages, live: live.data, finished });\n",
     "  const runtime = orgRuntime({ messages, live: live.data });\n",
     T_DASH, ["记录分段:已结项的项目把「停下过」当历史看"]),
    ("R10", RECORDS,
     "{live.data === null && live.loading ? \"此刻的状态加载中…\" : liveHeadline(live.data)}",
     "{liveHeadline(live.data)}",
     T_DASH, ["记录分段:「此刻」那一行只为没结项的项目渲染"]),
    # ── G · 组织运行态的五档 ──
    ("G1", ORG,
     "  if (live === null) {\n    return {\n      key: \"unreadable\",\n",
     "  if (false) {\n    return {\n      key: \"unreadable\",\n",
     T_ORG, ["读不到**优先于一切"]),
    ("G2", ORG,
     "  if (pending > 0) {\n    return {\n      key: \"will_resume\",\n",
     "  if (pending < 0) {\n    return {\n      key: \"will_resume\",\n",
     T_ORG, ["还有活等着做", "待办与「等你答」同时成立"]),
    ("G3", ORG,
     "  if (live.pendingQuestions > 0) {\n    return {\n      key: \"waiting_client\",\n",
     "  if (false) {\n    return {\n      key: \"waiting_client\",\n",
     T_ORG, ["没有能自己开工的活、但有问题等甲方"]),
    ("G4", ORG,
     "  if (exhausted > 0) {\n    return {\n      key: \"stalled\",\n",
     "  if (false) {\n    return {\n      key: \"stalled\",\n",
     T_ORG, ["试了几次都没推进"]),
    ("G5", ORG,
     "      label: \"会自己接着做\",\n",
     "      label: \"会被接回\",\n",
     T_ORG, ["还有活等着做"]),
    ("G6", ORG,
     "  return state.key === \"stalled\" || state.key === \"waiting_client\";\n",
     "  return true;\n",
     T_ORG, ["读不到**优先于一切"]),
    ("G7", ORG,
     "      action: \"到业务经理页回答(输入框上方)\",\n",
     "      action: \"到对话页右栏「待答」回答\",\n",
     T_ORG, ["没有能自己开工的活、但有问题等甲方"]),
    ("G8", ORG,
     "  if (live === null) return \"此刻的运行状态读不到(读不到不等于空闲)\";\n",
     "  if (live === null) return \"此刻空闲\";\n",
     T_ORG, ["读不到时明写读不到"]),
    ("G9", ORG,
     "  label: \"已结项\",\n",
     "  label: \"已完成\",\n",
     T_VOCAB, ["项目的终态:状态表、左栏分组、「组织运行态」三处逐字相同"]),
    ("G10", ORG,
     "  if (input.finished === true) {\n",
     "  if (false) {\n",
     T_ORG, ["不读运行态也不说「读不到」", "结项了就不看「此刻」"]),
    ("G11", ORG,
     "      finished: input.finished,\n",
     "",
     T_ORG, ["不读运行态也不说「读不到」"]),
    # ── N · 记录卡上的类名 ──
    ("N1", NOTICES,
     "      return \"自动派工停过\";\n",
     "      return \"停止推进\";\n",
     T_NOTICE, ["类名不带 emoji"]),
    ("N2", NOTICES,
     "      return \"漏了工作记录\";\n",
     "      return \"自动派工停过\";\n",
     T_NOTICE, ["类名不带 emoji"]),
    # ── C · 成本汇总 ──
    ("C1", COST,
     "                  ? `最近 ${u.window.days} 天没有花费`\n",
     "                  ? \"这个窗口里一笔都没有\"\n",
     T_DASH, ["窗口内没有花费"]),
    ("C2", COST,
     "                  : `最近一次花费 ${fmtTime(u.updatedAt)}`}\n",
     "                  : `最近一笔 ${fmtTime(u.updatedAt)}`}\n",
     T_DASH, ["窗口内有花费"]),
    ("C3", COST,
     "              {(finished\n                ? [{ label: ALL_TIME, b: u.allTime }]\n",
     "              {(false\n                ? [{ label: ALL_TIME, b: u.allTime }]\n",
     T_DASH, ["已结项的项目只说全历史"]),
    ("C4", COST,
     "              {!finished && (\n                <span className=\"ss-meta ml-auto\">\n",
     "              {(\n                <span className=\"ss-meta ml-auto\">\n",
     T_DASH, ["已结项的项目只说全历史"]),
    # ── 负对照:只往注释里写旧写法,什么都不许红 ──
    ("N-1", OVERVIEW, FINISHED,
     "  // const finished = false;(负对照:写在注释里的旧写法不改变任何行为)\n" + FINISHED,
     T_DASH, []),
    ("N-2", ORG,
     "      label: \"会自己接着做\",\n",
     "      // label: \"会被接回\";(负对照)\n      label: \"会自己接着做\",\n",
     T_ORG, []),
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
