#!/usr/bin/env python3
"""领域模型重构批 1(项目 = 列表 → 点开看详情,2026-12-05)的变异自检。

仓库纪律(AGENTS.md「三类静默失败」第 3 条):**「测试是绿的」在变异实测过之前不算数**。
两条必须同时成立:
  ① 变异要**真的改坏语句**(不是加注释 —— 注释不会让语句失效);
  ② 每次变异后要**断言那一行确实变了**,否则 `str.replace` 不匹配会静默不执行。

这一批的新判据,按文件分组:
  R*  `app/router.ts`         —— 旧地址重定向 / 换项目不带选中态 / 缺省分段不进地址 / 地址归一
  S*  外壳(Sidebar / HistoryRail)—— 导航恒 3 项;项目页左栏换的是详情;左栏不读「当前项目」
  D*  `app/conversationAddress.ts` 等 —— 旧地址只在对话页读(批 4 起坐标机制退场);项目页不碰 store;页面不手拼地址;地址助手先项目
  E*  地址与判据(entityMeta / relations / dashboard)—— 地址里的项目取自实体自己;拿不到不编
  P*  `features/projects/`    —— 三种屏 / 找不到只听 not_found / 列表四态 / 徽标非零才出 / 详情只取一次
  V*  交付物分段的徽标
  W*  深链接不被抹掉 / 实体脊

用法:`python3 .probe/mutation-projects-page.py`
"""
import re
import io
import subprocess
import sys
from pathlib import Path

ROOT = str(Path(__file__).resolve().parent.parent)

R = "web/src/app/router.ts"
SIDEBAR = "web/src/app/Sidebar.tsx"
RAIL = "web/src/components/shell/HistoryRail.tsx"
# (2026-12-06 批 4:`app/deepLink.ts` 那套「项目坐标」已删;地址对齐在
#  `app/conversationAddress.ts`(`useConversationAddress` / `decideConversationAddress`),
#  旧地址 `#/chat?project=X` 只在对话页的路由上读。)
ADDR = "web/src/app/conversationAddress.ts"
META = "web/src/lib/entityMeta.ts"
REL = "web/src/lib/relations.ts"
DASH = "web/src/lib/dashboard.ts"
DATA = "web/src/lib/data.ts"
PROJ = "web/src/features/projects"
APP = "web/src/App.tsx"
DETAIL = f"{PROJ}/ProjectDetailPage.tsx"

T_ROUTE = ["tests/web/app-route.test.ts"]
T_SHELL = ["tests/web/bm-page.test.ts", "tests/web/about-page.test.ts"]
T_DEEP = ["tests/web/deep-link.test.ts"]
T_EMB = ["tests/web/entity-meta.test.ts"]
T_REL = ["tests/web/relations.test.ts"]
T_DASH = ["tests/web/project-dashboard.test.ts"]
T_PAGE = ["tests/web/projects-page.test.ts"]
T_WIRE = ["tests/web/relations-wiring.test.ts", "tests/web/app-route.test.ts"]

CASES = [
    # ── R · 路由 ───────────────────────────────────────────────
    ("R1 旧地址 `#/works` 不再重定向(消息里的旧深链落回对话页)", R,
     '  works: { section: "works", keep: ["project", "work", "view", "artifact"] },\n', "", T_ROUTE),
    ("R2 重定向丢了项目(落到了工作项分段、却不知道是哪个项目)", R,
     '  works: { section: "works", keep: ["project", "work", "view", "artifact"] },',
     '  works: { section: "works", keep: ["work", "view", "artifact"] },', T_ROUTE),
    ("R3 旧项目页点名的阻塞不再落到「记录」分段", R,
     '  const section = next.blocker !== undefined ? "records" : legacy.section;',
     '  const section = legacy.section;', T_ROUTE),
    ("R4 换项目把上一个项目里的选中态也带过去(点得动、跳得过去、就是找不到)", R,
     '  if (view !== null) params.view = view;\n  return { route: "projects", params };',
     '  if (view !== null) params.view = view;\n  for (const k of ["work", "artifact", "member", "blocker"]) {\n    const v = paramOf(loc, k);\n    if (v !== null) params[k] = v;\n  }\n  return { route: "projects", params };', T_ROUTE),
    ("R5 缺省分段被写进地址(`#/projects?project=X` 与 `…&section=overview` 两种写法)", R,
     '    params: section === PROJECT_SECTION_DEFAULT ? { project: projectId } : { project: projectId, section },',
     '    params: { project: projectId, section },', T_ROUTE),
    ("R6 认不得的分段不再回落概览(页面渲染一个不存在的分段)", R,
     '  return isProjectSection(v) ? v : PROJECT_SECTION_DEFAULT;',
     '  return (v ?? PROJECT_SECTION_DEFAULT) as ProjectSection;', T_ROUTE),
    ("R7 地址归一改用 location.hash(再触发一次 hashchange、把过渡形状塞进历史)", R,
     '        window.history.replaceState(null, "", canonical);',
     '        window.location.hash = canonical;', T_ROUTE),
    ("R8 退役的分段又回到路由闭集(两个闭集各管各的破了)", R,
     '  "projects",\n  "memory",\n  "settings",',
     '  "projects",\n  "deliverables",\n  "memory",\n  "settings",', T_ROUTE),
    # ── S · 外壳 ───────────────────────────────────────────────
    ("S1 导航又多一项(交付物回到一级)", SIDEBAR,
     '  { route: "memory", label: "记忆", icon: <IconArchive /> },',
     '  { route: "memory", label: "记忆", icon: <IconArchive /> },\n  { route: "deliverables", label: "交付物", icon: <IconDashboard /> },', T_SHELL),
    ("S2 项目页左栏点项目 = 去对话(而不是换右侧详情)", SIDEBAR,
     '<HistoryRail activeProjectId={props.projectInAddress} onPick={props.onPickProject} />',
     '<HistoryRail activeProjectId={props.projectInAddress} onPick={props.onOpenChat} />', T_SHELL),
    ("S3 左栏自己读 store 的指针来高亮(地址与 store 会来回抢)", RAIL,
     # (2026-12-06 批 4 重定锚:「当前项目」的指针已经没有了;左栏不许读 store 的
     #  「当前对话」来高亮 —— 高亮与点行都只认 props(地址来的),哨兵在 bm-page。)
     # (2026-12-08 P5 随迁:分组判据早就不在这一份里了 —— 锚点落在「读 store」那两行之间)
     '  const error = useProjectsStore((s) => s.error);\n  const loadProjects',
     '  const error = useProjectsStore((s) => s.error);\n  const storeProjectId = useConversationsStore((s) => s.conversationId);\n  const loadProjects', T_SHELL),
    # ── D · 地址对齐 / 不碰 store / 不手拼地址 ────────────────────
    ("D1 旧的 `#/chat?project=X` 不再只在对话页读(项目页的 `?project=` 被当成坐标)", ADDR,
     # (2026-12-06 批 4 重定锚:`deepLink.ts` 已删;「只在对话页读」的那道闸在
     #  `useConversationAddress` 的 `legacyProject` 上 —— 去掉闸就是原来那一句,deep-link 红。)
     '  const legacyProject = onChat ? paramOf(loc, "project") : null;',
     '  const legacyProject = paramOf(loc, "project");', T_DEEP),
    ("D2 项目页又去切 store 的「当前项目」", f"{PROJ}/ProjectsPage.tsx",
     '  const detailState = useProjectDetail(projectId);',
     '  const detailState = useProjectDetail(projectId);\n  const selectProject = useChatStore((s) => s.selectProject);', T_PAGE),
    ("D3 页面手拼带 `?` 的对话地址(id 不经编码、绕过地址助手)", f"{PROJ}/ProjectListPage.tsx",
     # (2026-12-06 批 4 重定锚:行尾「对话」经 `toHash(toProjectConversation(p))` ——
     #  知道项目对话 id 时直接给那一条;手拼就是退回按项目的重定向地址,两处哨兵都红。)
     '          href={toHash(toProjectConversation(p))}',
     '          href={"#/chat?project=" + p.id}', T_DEEP),
    ("D4 地址助手的参数顺序换了(先实体后项目 ⇒ 调用方全错位)", META,
     'export const memberLocation = (projectId: string, agentId: string): AppLocation => ({',
     'export const memberLocation = (agentId: string, projectId: string): AppLocation => ({', T_EMB),
    ("D5 工件的「作者」地址把项目写死(别的项目的工件都指到同一个项目)", META,
     '      links: [{ label: authorLabelOf(a), to: memberLocation(a.projectId, a.authorAgentId) }],',
     '      links: [{ label: authorLabelOf(a), to: memberLocation("p_1", a.authorAgentId) }],', T_EMB),
    # ── E · 判据 ───────────────────────────────────────────────
    ("E1 关系栏的地址改听上下文里的项目(不再是实体自己的)", REL,
     '  if (subject.kind === "work") return subject.work.projectId;',
     '  if (subject.kind === "work") return data.projectId ?? null;', T_REL),
    ("E2 拿不到项目也编一个地址(空串项目 = 半个地址)", REL,
     '  return projectId === null ? null : build(projectId);',
     '  return build(projectId ?? "");', T_REL),
    ("E3 工件 → 它所属环节的阻塞:地址丢了项目", REL,
     # (2026-12-06 重定锚:带上 `filter` 那一行,分清这是「工件 → 它所属环节的阻塞」那一条 ——
     #  「工作项 → 阻塞」那一条同形状,单看 `to:` 数出来是 2。)
     '          .filter((b) => b.blockedWorkIds.includes(subject.work.id))\n'
     '          .map((b) => ({\n'
     '            rel: "",\n'
     '            label: b.title || b.id,\n'
     '            to: located(pid, (p) => blockerLocation(p, b.id)),',
     '          .filter((b) => b.blockedWorkIds.includes(subject.work.id))\n'
     '          .map((b) => ({\n'
     '            rel: "",\n'
     '            label: b.title || b.id,\n'
     '            to: located(pid, (p) => blockerLocation("", b.id)),', T_REL),
    ("E4 「工件」那张卡指到工作项分段", DASH,
     '      to: toProjectSection(projectId, "artifacts"),',
     '      to: toProjectSection(projectId, "works"),', T_DASH),
    ("E5 「待验收」那一档的地址不带项目", DASH,
     '      to: toProjectSection(facts.projectId, "deliverables"),',
     '      to: { route: "projects", params: { section: "deliverables" } },', T_DASH),
    ("E6 计数卡把项目写死(所有项目的卡都指到 p_1)", DASH,
     '      to: toProjectSection(projectId, "artifacts"),',
     '      to: toProjectSection("p_1", "artifacts"),', T_DASH),
    # ── P · 项目页 ─────────────────────────────────────────────
    ("P1 项目明说不存在也不说「找不到」", f"{PROJ}/screen.ts",
     '  if (input.notFound) return "missing";',
     '  if (input.projectId === "never") return "missing";', T_PAGE),
    ("P1b 判反了:读到了才说「找不到」", f"{PROJ}/screen.ts",
     '  if (input.notFound) return "missing";',
     '  if (!input.notFound) return "missing";', T_PAGE),
    ("P2 空串的项目名被当成「点名了一个项目」", f"{PROJ}/screen.ts",
     '  if (input.projectId === null || input.projectId === "") return "list";',
     '  if (input.projectId === null) return "list";', T_PAGE),
    ("P3 「不存在」改认文案(文案会改;读不到会被说成没有)", DATA,
     '  return e instanceof api.ApiError && e.code === "not_found";',
     '  return e instanceof Error && /不存在/.test(e.message);', T_PAGE),
    ("P4 任何错误都算「项目列表加载失败」(发不出去也被说成列表没加载出来)", f"{PROJ}/screen.ts",
     '  return error !== null && error.code.endsWith("_load_failed") ? error.message : null;',
     '  return error !== null ? error.message : null;', T_PAGE),
    ("P5 列表还在加载就说「还没有项目」(列表没到 ≠ 没有)", f"{PROJ}/ProjectListPage.tsx",
     '        state={remoteListOf(projects, loading, listErrorOf(error))}',
     '        state={remoteListOf(projects, false, listErrorOf(error))}', T_PAGE),
    ("P6 列表读失败被吞掉(渲染成「还没有项目」)", f"{PROJ}/ProjectListPage.tsx",
     '        state={remoteListOf(projects, loading, listErrorOf(error))}',
     '        state={remoteListOf(projects, loading, null)}', T_PAGE),
    ("P7 有数据也不渲染行", f"{PROJ}/ProjectListPage.tsx",
     '          rows.length === 0 ? (', '          rows.length >= 0 ? (', T_PAGE),
    ("P8 「待验收」徽标恒出(没有也写一个 0)", f"{PROJ}/ProjectListPage.tsx",
     '            {p.counts.pendingAcceptance > 0 && (',
     '            {p.counts.pendingAcceptance >= 0 && (', T_PAGE),
    ("P8b 「待答」徽标恒出", f"{PROJ}/ProjectListPage.tsx",
     '            {p.counts.pendingQuestions > 0 && (',
     '            {p.counts.pendingQuestions >= 0 && (', T_PAGE),
    ("P9 外壳少接一个分段(成员分支被摘掉)", DETAIL,
     '      {section === "members" && <MembersSection projectId={projectId} detailState={detailState} />}\n', '', T_PAGE),
    ("P10 概览分段自己再取一次详情(两个实例 = 两份 loading)", f"{PROJ}/ProjectOverview.tsx",
     '  const { detail, blockers, loading, error } = detailState;',
     '  const { detail, blockers, loading, error } = useProjectDetail(projectId);', T_PAGE),
    ("P11 页头改读 store 的列表行(与分段里的事实两个来源)", DETAIL,
     '  const project = detailState.detail;',
     '  const project = useChatStore((s) => s.projects.find((p) => p.id === projectId));', T_PAGE),
    ("P12 换项目手写地址(上一个项目的选中态留在地址里)", APP,
     '          onPickProject={(id) => navigate(switchProjectIn(loc, id))}',
     '          onPickProject={(id) => navigate(toRoute("projects", { project: id }))}', T_PAGE),
    # (2026-12-07 随迁锚点:页签改成分段控件 Seg 的链接形态 —— 每一项仍是真链接)
    ("P13 分段页签的地址丢了项目", DETAIL,
     '        hrefOf={(s) => toHash(toProjectSection(projectId, s))}',
     '        hrefOf={(s) => "#/projects?section=" + s}', T_PAGE),
    # ── V · 交付物分段的徽标 ───────────────────────────────────
    # (2026-12-07 随迁锚点:同上 —— 角标与「只有非零才给」的条件一起写进 Seg 的 items)
    ("V1 分段页签上的「待验收」计数恒出", DETAIL,
     '          badge: s === "deliverables" && awaiting > 0 ? awaiting : undefined,',
     '          badge: s === "deliverables" ? awaiting || 99 : undefined,', ["tests/web/deliverables-page.test.ts"]),
    # ── W · 深链接 / 实体脊 ────────────────────────────────────
    ("W1 工作项分段的选中项不读地址(深链一打开就没了)", "web/src/features/works/WorksSection.tsx",
     '  const picked: string | null | undefined = paramOf(loc, "work") ?? undefined;',
     '  const picked: string | null | undefined = undefined;', T_WIRE),
    ("W2 记录分段自己造了一份身份条(第二个事实来源)", f"{PROJ}/ProjectRecords.tsx",
     '                      <MetadataStrip items={blockerMeta(b, workTitles)} className="mt-1" />',
     '                      <MetadataStrip items={[{ label: "严重度", value: "高" }]} className="mt-1" />',
     ["tests/web/entity-spine-wiring.test.ts"]),
]


def run(files):
    p = subprocess.run(["npx", "vitest", "run", *files], cwd=ROOT, capture_output=True, text=True)
    out = p.stdout + p.stderr
    # 红只认 Failed Tests(2026-12-07 起与现行模板一致):编译错 / 套件级红不算「抓住了」——
    # 那是判据根本没被问到;此前按退出码判,会把它们也算成红。
    if "Transform failed" in out or "Failed Suites" in out:
        return 0
    m = re.search(r"Tests\s+(\d+) failed", out)
    return 0 if m is None else int(m.group(1))


def main() -> int:
    failures = []
    # 可选参数 = 只跑指定编号的变异(重跑单条时用)。
    only = set(sys.argv[1:])
    for name, rel, old, new, files in CASES:
        if only and name not in only:
            continue
        path = f"{ROOT}/{rel}"
        original = io.open(path, encoding="utf-8").read()
        if old not in original:
            print(f"✗ {name}: 变异点找不到 —— 断言失败(不许跳过)")
            failures.append(name)
            continue
        mutated = original.replace(old, new, 1)
        assert mutated != original, f"{name}: 替换后内容没变"
        io.open(path, "w", encoding="utf-8").write(mutated)
        try:
            code = run(files)
        finally:
            io.open(path, "w", encoding="utf-8").write(original)
        restored = io.open(path, encoding="utf-8").read()
        assert restored == original, f"{name}: 复原失败"
        if code == 0:
            print(f"✗ {name}: 变异后没有 Failed Tests(全绿,或编译 / 套件级红 —— 判据根本没被问到)")
            failures.append(name)
        else:
            print(f"✓ {name}: 变红(Failed Tests = {code})")
    if failures:
        print(f"\n{len(failures)} 条变异没被抓住:{failures}")
        return 1
    print(f"\n{len(CASES)} 条变异全部实测变红")
    return 0


if __name__ == "__main__":
    sys.exit(main())
