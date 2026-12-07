#!/usr/bin/env python3
# 变异自检:.probe/mutation-conversation-page.py
# 领域模型重构批 4(2026-12-06)—— 「业务经理页 = 对话历史 + 单条对话」在**页面这一半**的判据
# 有没有真的咬合:
#   N*  entities/conversations.ts     —— 分组 / 相对时间 / 「等你 N」/ 裸地址落到哪 / 某个项目的项目对话
#   R*  features/chat/ConversationRail —— 左栏对话历史的渲染(高亮只由地址决定 / 未读点 / 等你 / 归档收起 /
#                                         读不到 ≠ 没有)
#   P*  app/conversationAddress.ts     —— 地址与 store 怎么对齐(草稿落成 / 裸地址 / 旧地址重定向 / 只挂一次)
#   Q*  app/router.ts                  —— 「某个项目的项目对话」的地址(toProjectConversation)
#   G*  lib/dashboard.ts + 概览分段     —— 「等你答」那一档 / 「待答」卡落到这个项目的项目对话
#   L*  features/projects/             —— 项目列表行 / 详情页头的「对话」是真地址
#
# 纪律同前:变异真的改写语句、断言那一行确实变了、红必须是 Failed Tests、而且要**点名**是哪条测试变红。
# 复原后逐字核对。store 与事件那一半在 .probe/mutation-conversation-stream.py / -store.py。
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TESTS = [
    "tests/web/conversation-rail.test.ts",
    "tests/web/conversations-entity.test.ts",
    "tests/web/conversation-address.test.ts",
    "tests/web/project-list-loaded.test.ts",
    "tests/web/deep-link.test.ts",
    "tests/web/project-dashboard.test.ts",
    "tests/web/projects-page.test.ts",
    "tests/web/bm-page.test.ts",
]
ENTITY = "web/src/entities/conversations.ts"
RAIL = "web/src/features/chat/ConversationRail.tsx"
# 2026-12-08(P5):左栏两份列表共用的读面(没查过 / 还在读 / 读失败带旧行 / 真的没有)—— R8 / R9 / R9b 的判据搬到了这里
READ = "web/src/components/shell/RailReadState.tsx"
ADDRESS = "web/src/app/conversationAddress.ts"
STORE = "web/src/stores/projects.ts"
SURFACE = "web/src/features/chat/ChatSurface.tsx"
ROUTER = "web/src/app/router.ts"
DASH = "web/src/lib/dashboard.ts"
OVERVIEW = "web/src/features/projects/ProjectOverview.tsx"
LIST = "web/src/features/projects/ProjectListPage.tsx"
DETAIL = "web/src/features/projects/ProjectDetailPage.tsx"

MUTATIONS = [
    # ── entities:分组 / 相对时间 / 等你 / 打开哪一条 ──
    ("N1", ENTITY,
     "  if (at >= startOfDay(now)) return \"today\";\n",
     "  if (at >= startOfPreviousDay(now)) return \"today\";\n",
     ["昨天 23:59(才过了 14 小时)不在「今天」"],
     "「今天」不按日历天算(昨天深夜的也进了今天)⇒ 「昨天 23:59 不在今天」那条红"),
    ("N2", ENTITY,
     "  if (c.archivedAt !== null) return \"archived\";\n",
     "  if (c.archivedAt !== null && false) return \"archived\";\n",
     ["归档最优先"],
     "归档的不单独成组(今天说过话的归档对话混进「今天」)⇒ 「归档最优先」那条红"),
    ("N3", ENTITY,
     "  return now - at < 7 * DAY_MS ? \"week\" : \"earlier\";\n",
     "  return now - at <= 7 * DAY_MS ? \"week\" : \"earlier\";\n",
     ["7 天的边界"],
     "整 7 天那一条落在「7 天内」(边界差一天)⇒ 「7 天的边界」那条红"),
    ("N4", ENTITY,
     "  const elapsed = Math.max(0, now - at);\n",
     "  const elapsed = now - at;\n",
     ["未来时刻说「刚刚」"],
     "未来时刻不算「刚刚」(说成「-3 分钟前」)⇒ 「未来时刻说刚刚」那条红"),
    ("N5", ENTITY,
     "  if (p === undefined) return null;\n",
     "  if (p === undefined) return 0;\n",
     ["项目列表里找不到那个项目 ⇒ null"],
     "项目列表里找不到那个项目也说「等你 0」(读不到被说成没有)⇒ 实体那条红(左栏那条分不出 null 与 0 —— 徽标只在大于 0 时才有,两种都不出,这是对的;首轮把它也点上了,是点名写错)"),
    ("N6", ENTITY,
     "  if (c.projectId === null) return 0;\n",
     "  if (c.projectId === null) return 1;\n",
     ["没挂项目的对话「等你」恒为 0", "★ 「等你 N」= 这条对话挂的项目的"],
     "没挂项目的对话也出「等你」(凭空一个数)⇒ 两条红"),
    ("N7", ENTITY,
     "  return (p.counts.pendingQuestions ?? 0) + (p.counts.pendingAcceptance ?? 0);\n",
     "  return (p.counts.pendingQuestions ?? 0);\n",
     ["「等你 N」= 项目列表那一行的", "★ 「等你 N」= 这条对话挂的项目的"],
     "「等你」漏了待验收那一半(与项目列表徽标两个数)⇒ 两条红"),
    ("N8", ENTITY,
     "  const first = list.find((c) => c.archivedAt === null);\n"
     "  return first === undefined ? \"new\" : { id: first.id };\n",
     "  const first = list.find((c) => c.archivedAt === null);\n"
     "  return first === undefined ? \"new\" : { id: list[0]!.id };\n",
     ["最新的一条是归档的 ⇒ 落到最近的没归档的那条"],
     "裸地址落到列表第一行(哪怕它是归档的)⇒ 「最新的一条是归档的」那条红"),
    ("N9", ENTITY,
     "  return list.find((c) => c.kind === \"project\" && c.projectId === projectId)?.id ?? null;\n",
     "  return list.find((c) => c.projectId === projectId)?.id ?? null;\n",
     ["只认 kind=project 的那条"],
     "同项目的交付对话也被当成项目对话(旧地址重定向落到一场交付上)⇒ 「只认 kind=project」那条红"),
    ("N10", ENTITY,
     "    .filter((g) => g.items.length > 0);\n",
     "    .filter((g) => true);\n",
     ["空组不出现"],
     "空组也渲染(「更早 0 条」)⇒ 「空组不出现」那条红"),

    # ── 读不到的对话有它自己的说法(2026-12-06 走查抓到:页头叫「新对话」)──
    ("N13", ENTITY,
     "  if (input.unreadable) return \"对话读不到\";\n",
     "  if (input.unreadable && false) return \"对话读不到\";\n",
     ["地址点名了一个此刻读不到的对话"],
     "读不到的对话落到「正在打开…」(页头永远说在打开,消息区却在说读不到)⇒ 那条红"),

    # ── 左栏对话历史的渲染 ──
    # (2026-12-08 P5 随迁:在列的 / 已归档的 / 折在交付组里的三处行收成同一个 `rowOf`,未读点与「等你」
    #  各收成一个小部件,读面搬进 components/shell/RailReadState.tsx —— 判据不变,锚点跟着搬到唯一的那一处。)
    ("R1", RAIL,
     "      isActive={c.id === props.activeId}\n",
     "      isActive={true}\n",
     ["只有 `activeId` 那一行标着「当前」"],
     "每一行都标成当前(高亮不再由地址决定)⇒ 「只有 activeId 那一行」那条红"),
    ("R2", RAIL,
     "          data-active={props.draftActive ? \"true\" : undefined}\n",
     "          data-active=\"true\"\n",
     ["「+ 新对话」:草稿态才标成当前"],
     "「+ 新对话」永远标成当前 ⇒ 「草稿态才标成当前」那条红"),
    ("R3", RAIL,
     "  if (unread <= 0) return null;\n",
     "  if (unread < 0) return null;\n",
     ["未读点只在 `unread > 0` 时出现"],
     "没有未读也画未读点(「没看过」永远消不掉)⇒ 「未读点只在 unread > 0」那条红"),
    ("R4", RAIL,
     "  if ((waiting ?? 0) <= 0) return null;\n",
     "  if ((waiting ?? 1) <= 0) return null;\n",
     ["挂的项目在项目列表里找不到"],
     "项目列表还没回来也出「等你」徽标(读不到被说成一个数)⇒ 「挂的项目在项目列表里找不到」那条红"),
    ("R5", RAIL,
     "      onArchive={() => props.onArchive(c.id, !opts.archived)}\n",
     "      onArchive={() => props.onArchive(c.id, false)}\n",
     ["ConversationRail:高亮哪一行由地址决定"],
     "在列的行点「归档」变成取回(两个方向接反)⇒ 源码哨兵红"),
    ("R6", RAIL,
     "      onArchive={() => props.onArchive(c.id, !opts.archived)}\n",
     "      onArchive={() => props.onArchive(c.id, true)}\n",
     ["ConversationRail:高亮哪一行由地址决定"],
     "归档的行点「取回」变成再归档一次(收起来的再也取不回)⇒ 源码哨兵红"),
    ("R7", RAIL,
     "  const [showArchived, setShowArchived] = useState(false);\n",
     "  const [showArchived, setShowArchived] = useState(true);\n",
     ["归档的收进「已归档」、默认收起"],
     "已归档默认展开(收起来的对话铺在屏幕上)⇒ 「默认收起」那条红"),
    ("R8", READ,
     "          state={remoteListOf(props.rows, stale ? false : props.loading, stale ? null : props.error)}\n",
     "          state={remoteListOf(props.rows, stale ? false : props.loading, null)}\n",
     ["读失败且手上是空的 ⇒ 仍然只说读不到"],
     "读失败且手上是空的也说「还没有对话」(一次读失败被说成「你还没有对话」)⇒ 那条红"),
    ("R9", READ,
     "          state={remoteListOf(props.rows, stale ? false : props.loading, stale ? null : props.error)}\n",
     "          state={props.loading ? remoteListOf([], true, null) : remoteListOf(props.rows, false, stale ? null : props.error)}\n",
     ["重新拉取中(手上还有上一次那一份)"],
     "重新拉取时把手上那一份藏起来、闪「加载中」⇒ 「不闪加载中」那条红(P5 起另一半(重新拉取中、手上是空的要说加载中)由 `remoteListOf` 自己判,这条变异不碰它 —— 点名只剩一条)"),
    ("R9b", READ,
     "          state={remoteListOf(props.rows, stale ? false : props.loading, stale ? null : props.error)}\n",
     "          state={remoteListOf(props.rows, false, stale ? null : props.error)}\n",
     # (2026-12-08 P5:读面换了底座,这条用例改名成「… ⇒ 说「加载中…」,不说「还没有对话」」——
     #  加载中那半句改由 remoteListOf 给;首轮实测红了 6 条,但没有一条叫旧名,是点名写错)
     ["重新拉取中、手上是空的"],
     "重新拉取中、手上是空的就说「还没有对话」(上一轮的空被说成现在)⇒ 那条红"),
    ("R10", RAIL,
     "      ? \"项目\"\n",
     "      ? `项目${attached}`\n",
     # (2026-12-08 P5:原先两条用例并成「单独一条交付对话:…项目对话只标「项目」」这一条)
     ["单独一条交付对话"],
     "项目对话的行也再写一遍项目名(同一行出现两次)⇒ 「单独一条交付对话:…项目对话只标「项目」」那条红"),
    ("R11", RAIL,
     "  const groups = useMemo(() => railGroupsOf(conversations, props.now), [conversations, props.now]);\n",
     "  const groups = useMemo(() => railGroupsOf(conversations, 0), [conversations, props.now]);\n",
     ["按最后一条消息的时刻分组"],
     "分组不看「现在」(相对时间基准丢了)⇒ 分组那条红"),
    ("R12", RAIL,
     "          <span className=\"ss-rail-title\">{conversationTitleOf(c)}</span>\n",
     "          <span className=\"ss-rail-title\">{c.title ?? c.id}</span>\n",
     ["标题是服务端算好的那个"],
     "读面没算出标题时拿 id 顶上(编一个名字)⇒ 「每一行:标题是服务端算的那个」里标题为 null 的那一行红(首轮全绿:那条用例里没有标题为 null 的行,已补)"),

    # ── 地址与 store 怎么对齐 ──
    ("P1", ADDRESS,
     "    return input.storeDraft && input.storeId === null ? { kind: \"none\" } : { kind: \"open\", id: null };\n",
     "    return input.storeId !== null ? { kind: \"none\" } : { kind: \"open\", id: null };\n",
     ["地址写 new、store 开着别的对话 ⇒ 以地址为准", "不能拿「store 开着一条对话」推断草稿落成"],
     "地址写 new 而 store 开着别的对话时不动(点「新对话」没反应 / 被弹回上一条)⇒ 两条红"),
    ("P2", ADDRESS,
     "      return input.draftAdoptedId === address.id ? { kind: \"acknowledge\" } : { kind: \"none\" };\n",
     "      return true ? { kind: \"acknowledge\" } : { kind: \"none\" };\n",
     ["清掉之后回到常态"],
     "地址跟上之后每一帧都还要「清掉那一位」(不再回到常态)⇒ 「清掉之后回到常态」那条红"),
    ("P3", ADDRESS,
     "    if (!input.conversationsLoaded) return { kind: \"none\" };\n",
     "    void 0;\n",
     ["历史列表还没回来 ⇒ 什么都不做"],
     "历史列表还没回来就把裸地址落成「新对话」(「还没查过」被说成「没有对话」)⇒ 那条红"),
    ("P4", ADDRESS,
     "    const latest = initialConversationOf(input.conversations.filter((c) => c.archivedAt === null));\n",
     "    const latest = initialConversationOf(input.conversations);\n",
     ["最近的一条是归档的 ⇒ 落到最近的没归档的那条"],
     "裸地址会落到归档的那条(收起来的被自动打开)⇒ 「最近的一条是归档的」那条红"),
    ("P5", ADDRESS,
     "      if (input.projectsLoaded && !input.projects.some((p) => p.id === legacyProject)) {\n",
     "      if (!input.projects.some((p) => p.id === legacyProject)) {\n",
     ["项目列表还没读到 ⇒ 等一下"],
     "项目列表还没回来就把旧地址判成「项目不存在」(列表没到 ≠ 项目不存在)⇒ 「项目列表还没读到」那条红"),
    ("P6", ADDRESS,
     "      const target = direct ?? viaProject;\n",
     "      const target = direct;\n",
     ["历史还没回来、但项目列表带了 conversationId"],
     "只认历史列表那一处(历史没回来时旧地址落不了)⇒ 「项目列表带了 conversationId」那条红"),
    ("P7", ADDRESS,
     "    if (input.draftAdoptedId !== null && input.draftAdoptedId === input.storeId) {\n",
     "    if (input.storeId !== null) {\n",
     ["不能拿「store 开着一条对话」推断草稿落成"],
     "拿「store 开着一条对话」推断草稿落成(从对话 X 点新对话被弹回 X)⇒ 「不能拿 store 开着一条对话推断」红"),
    ("P8", ADDRESS,
     "  const legacyProject = onChat ? paramOf(loc, \"project\") : null;\n",
     "  const legacyProject = paramOf(loc, \"project\");\n",
     ["只在对话页被当成坐标读"],
     "不在对话页时也读地址里的 `?project=`(别的页带着这个参数会被拽回对话页)⇒ 深链哨兵红(首轮点名写错)"),
    ("P9", ADDRESS,
     "    else if (decision.kind === \"acknowledge\") acknowledgeDraftAdopted();\n",
     "    else if (decision.kind === \"acknowledge\") void 0;\n",
     ["hook 只按决定分派四种动作"],
     "hook 不执行「清掉那一位」(地址跟上之后那一位永远留着)⇒ 薄壳哨兵红"),
    ("P10", ADDRESS,
     "    if (decision.kind === \"open\") void openConversation(decision.id);\n",
     "    if (decision.kind === \"open\" && false) void openConversation(decision.id);\n",
     ["hook 只按决定分派四种动作"],
     "hook 不执行「打开它」(地址点名了对话却什么都不发生)⇒ 薄壳哨兵红"),
    ("P11", ADDRESS,
     "  if (!input.onChat) {\n",
     "  if (false as boolean) {\n",
     ["不在对话页 ⇒ 地址里的参数一律不作数"],
     "不在对话页也照地址参数办事(项目页带着 `?project=` 会被拽回对话页 / 在后台打开一条对话)⇒ 「不在对话页」那条红"),
    # ── 「项目列表读到了过」= 真的取到过一次(2026-12-06 走查抓到:整页加载 #/chat?project=X 被拽去项目页)──
    ("P12", ADDRESS,
     "  return state.projectsFetched && state.error?.code !== \"projects_load_failed\";\n",
     "  return state.error?.code !== \"projects_load_failed\";\n",
     ["刚打开页面、还没去取", "「项目列表读到了过」只从"],
     "「读到了过」不看「取到过一次」(退回「没读失败就算读到了」⇒ 刚打开那一帧就被当成读到了一个空列表)⇒ 第一帧那条与薄壳哨兵红"),
    ("P13", ADDRESS,
     "  const projectsLoaded = useProjectsStore((s) => projectsLoadedOf(s));\n",
     "  const projectsLoaded = useProjectsStore(() => true);\n",
     ["「项目列表读到了过」只从"],
     "hook 不走纯函数、永远说「读到了」(整页加载 #/chat?project=X 又会被拽去项目页)⇒ 薄壳哨兵红"),
    ("P14", STORE,
     "  projects: [],\n  projectsLoading: false,\n  projectsFetched: false,\n",
     "  projects: [],\n  projectsLoading: false,\n  projectsFetched: true,\n",
     ["刚打开页面、还没去取"],
     "初值就是「取到过」(页面刚打开被当成读到了一个空列表)⇒ 第一帧那条红(用全新模块取初值,复位帮不上忙)"),
    ("P15", STORE,
     "projectsLoading: false, error: null, projectsFetched: true });\n",
     "projectsLoading: false, error: null });\n",
     ["取成功了(空列表也算)"],
     "取成功了也不记「取到过」(读到了却永远说没读到 ⇒ 旧地址永远落不了地)⇒ 「取成功了」那条红"),
    ("P16", STORE,
     "message: errorMessage(e) }, projectsFetched: true });\n",
     "message: errorMessage(e) } });\n",
     ["取到过、但读失败"],
     "取失败不记「取到过」(「取过就是取过」这条事实丢了)⇒ 「取到过、但读失败」那条红"),
    # ── 对话页把这一位接到判据上(读不到的对话不叫「新对话」)──
    ("P17", SURFACE,
     "    draft: draft || (meta?.title === undefined && !unreadable),\n",
     "    draft: draft || meta?.title === undefined,\n",
     ["页头标题只有一个来源"],
     "「还没有标题」又被当成草稿期(地址点名了一个库里没有的对话 ⇒ 页头叫「新对话」)⇒ 薄壳哨兵红"),
    ("P18", SURFACE,
     "    known: meta !== null || row !== null,\n    unreadable,\n",
     "    known: meta !== null || row !== null,\n    unreadable: false,\n",
     ["页头标题只有一个来源"],
     "对话页算出了这一位却不传(判据永远收不到「读不到」)⇒ 薄壳哨兵红"),

    # ── 「某个项目的项目对话」的地址 ──
    ("Q1", ROUTER,
     "    ? toConversation(cid)\n    : { route: \"chat\", params: { project: project.id } };\n",
     "    ? { route: \"chat\", params: { project: project.id } }\n    : toConversation(cid);\n",
     ["「某个项目的项目对话」(`toProjectConversation`)", "知道这个项目的项目对话是哪一条",
      "行尾「对话」:列表带着这个项目的项目对话 id"],
     "知道是哪一条时反而绕旧地址、不知道时拼一个空的(两边对调)⇒ 三条红"),
    ("Q2", ROUTER,
     "  return cid !== undefined && cid !== null && cid !== \"\"\n",
     "  return cid !== undefined && cid !== null\n",
     ["「某个项目的项目对话」(`toProjectConversation`)", "行尾「对话」:列表带着这个项目的项目对话 id"],
     "空串也被当成「知道是哪一条」(拼出 `conversation=` 一个空值)⇒ 两条红"),

    # ── 概览的「等你答」那一档 / 「待答」卡 ──
    ("G1", DASH,
     "      to: toProjectConversation({ id: facts.projectId, conversationId: facts.conversationId }),\n",
     "      to: toProjectConversation({ id: facts.projectId }),\n",
     ["知道这个项目的项目对话是哪一条"],
     "知道是哪一条也不直接给(绕旧地址)⇒ 「直接给那一条的地址」那条红"),
    ("G2", DASH,
     "      to: toProjectConversation({ id: projectId, conversationId }),\n",
     "      to: toProjectConversation({ id: projectId }),\n",
     ["计数卡(「待答」)知道是哪一条"],
     "「待答」那张计数卡知道是哪一条也不直接给 ⇒ 「计数卡(待答)知道是哪一条」那条红(首轮点名写错,且当时还没有这条用例)"),
    # (2026-12-08 P6 随迁:概览的卡片由 `overviewCardsOf` 选组,项目对话照旧从这一处传进去。)
    ("G3", OVERVIEW,
     "        : overviewCardsOf(detail, projectId, conversationId, finished\n",
     "        : overviewCardsOf(detail, projectId, finished\n",
     ["概览分段的项目来自外壳"],
     "概览的计数卡不传这条项目对话(「待答」卡永远绕旧地址)⇒ 接线哨兵红"),
    ("G4", OVERVIEW,
     "      projectId,\n      conversationId,\n      works: { data: detail?.works ?? [], loading, error },\n",
     "      projectId,\n      works: { data: detail?.works ?? [], loading, error },\n",
     ["概览分段的项目来自外壳"],
     "仪表盘的事实里不带这条项目对话(「等你答」那一档永远绕旧地址)⇒ 接线哨兵红"),

    # ── 项目页的「对话」是真地址 ──
    ("L1", LIST,
     "          href={toHash(toProjectConversation(p))}\n",
     "          href={toHash({ route: \"chat\", params: { project: p.id } })}\n",
     ["行尾「对话」:列表带着这个项目的项目对话 id"],
     "列表行永远绕旧地址(知道是哪一条也不直接给)⇒ 「直接是那一条对话的地址」那条红"),
    ("L2", DETAIL,
     "            href={toHash(toProjectConversation({ id: projectId, conversationId }))}\n",
     "            href={toHash(toProjectConversation({ id: projectId }))}\n",
     ["详情页头的「对话」"],
     "详情页头不带上这条项目对话(永远绕旧地址)⇒ 「详情页头的对话」哨兵红"),
]


# 等价变异(纪律:不许静默删 —— 留在表里如实列出,汇总单列)。
# 2026-12-06 首轮变异实测才发现:下面两条都是「同一条判据写了两处」,去掉其中一处没有任何测试变红
# ⇒ 那一处本来就不起作用 ⇒ 已从源码去掉(判据只有一处);真正起作用的那一处各有一条变异钉着。
RETIRED: dict[str, str] = {
    "N4": (
        "等价变异:未来时刻的 `elapsed` 是负数,照样小于一分钟 ⇒「刚刚」;`Math.max(0, …)` 在这条函数里"
        "不起作用。首轮实测去掉它全绿 ⇒ 已从 `relativeTimeOf` 去掉这一句;「未来时刻说刚刚」仍由 "
        "tests/web/conversations-entity.test.ts 那条用例直接钉着(这句话现在只有一处可改)。"
    ),
    "P4": (
        "与 N8 盯同一件事:`initialConversationOf` 自己只看没归档的,地址层那道 `.filter(archivedAt === null)` "
        "是重复的第二处。首轮实测去掉它全绿 ⇒ 已从 `decideConversationAddress` 去掉;「收起来的不被自动打开」由 N8 钉。"
    ),
}


def run_vitest() -> tuple[set[str], str]:
    cmd = ["npx", "vitest", "run", *TESTS, "--reporter=verbose"]
    p = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, timeout=900)
    out = p.stdout + p.stderr
    if "Transform failed" in out or "Failed Suites" in out:
        return set(), "编译/套件级红(不算数)\n" + out[-1500:]
    failed = set()
    for line in out.splitlines():
        s = line.strip()
        if s.startswith("× ") or s.startswith("✗ ") or s.startswith("✕ "):
            failed.add(s)
            failed.add(s.split(" > ")[-1])
    if not re.search(r"Tests\s+\d+ failed", out):
        # 三种结局分开报(全绿时说「全绿」——「解析不到」会让读的人去查一个不存在的崩溃)
        if re.search(r"Tests\s+\d+ passed", out):
            return failed, "全绿(变异没被抓住 —— 没有一条测试红)"
        return failed, "解析不到测试统计(异常退出)\n" + out[-1500:]
    return failed, f"Failed Tests = {len(failed)}"


def main() -> int:
    # 可选参数 = 只跑指定编号的变异(重跑单条时用:`python3 脚本 C12 E3`)。
    only = {a for a in sys.argv[1:] if a}
    originals: dict[str, bytes] = {}
    results: list[tuple[str, bool | None, str]] = []  # ok: True=RED / False=NOT-RED / None=RETIRED
    try:
        for num, rel, old, new, expect, why in MUTATIONS:
            if only and num not in only:
                continue
            if num in RETIRED:
                results.append((num, None, RETIRED[num]))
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
            if mutated == src:
                results.append((num, False, "replace 后没变 —— 变异没施加"))
                continue
            f.write_text(mutated, encoding="utf-8")
            if f.read_text(encoding="utf-8") != mutated:
                results.append((num, False, "写盘后读回不是变异后的内容 —— 写盘失败"))
            failed, detail = run_vitest()
            # ⚠️ **立刻复原**:下一轮必须从干净的树出发。只在 finally 里整批复原的话,后面文件的变异是
            # 带着前面文件「最后一条变异」一起跑的 —— 假红(点名的测试是被残留弄红的)与假不红(残留把
            # 这条变异盖住)两头都有。2026-12-06 首轮实测:E3 被前一条「不起回执计时器」盖住;R11
            # 「分组那条红」其实是实体文件里「空组也渲染」那条残留弄红的。
            f.write_bytes(originals[rel])
            missing = [name for name in expect if not any(name in t for t in failed)]
            if missing:
                # 「指定测试没红」先看**实际红的是哪些** —— 是点名写错了,还是判据真的没走到那条路
                actually = "\n".join(f"      · {t}" for t in sorted(t for t in failed if " > " not in t)[:12])
                results.append((num, False,
                                f"指定测试没红({', '.join(missing)});{detail}\n    实际红了的测试:\n{actually}"
                                f"\n    —— {why}"))
            else:
                results.append((num, True, f"指定测试变红;{detail} —— {why}"))
    finally:
        for rel, data in originals.items():
            (ROOT / rel).write_bytes(data)
            assert (ROOT / rel).read_bytes() == data, f"复原失败:{rel}"
    print("=" * 72)
    all_ok = True
    for num, ok, detail in results:
        if ok is None:
            print(f"RETIRED: {num} —— {detail.splitlines()[0]}")
            continue
        mark = "RED ✓" if ok else "NOT-RED ✗"
        if not ok:
            all_ok = False
        print(f"{num}: {mark}  {detail.splitlines()[0]}")
        if not ok:
            print("\n".join("    " + line for line in detail.splitlines()[1:41]))
    print("=" * 72)
    retired = sum(1 for _, ok, _ in results if ok is None)
    red = sum(1 for _, ok, _ in results if ok is True)
    tail = "全部变异已复原并逐字核对 ✓" if all_ok else "⚠️ 有变异未被抓住 —— 见上"
    print(f"{len(results)} 条:{red} 条 RED ✓,退役 {retired} 条;{tail}")
    return 0 if all_ok else 1


if __name__ == "__main__":
    sys.exit(main())
