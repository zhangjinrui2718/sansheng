#!/usr/bin/env python3
# 变异自检:.probe/mutation-bm-page.py
# 批次「业务经理跨项目的那条流(1.2 · 界面这一半)」的判据有没有真的咬合。
#
# 纪律同前(.probe/mutation-bm-stream.py):变异真的改写语句、断言那一行确实变了、
# 红必须是 Failed Tests,而且要**点名**是哪条测试变红。复原后逐字核对。
#
# 被盯的几处:
#   · web/src/entities/bmStream.ts            —— 跨项目表态 / 事实落在窗口内 / 段小标题 / 发给谁
#   · web/src/lib/data.ts                     —— partitionTurns 按轮选上下文 / useBmActions
#   · web/src/features/chat/MessageList.tsx   —— 两层按范围筛 / 段小标题 / 三态 / 往回翻
#   · web/src/features/chat/ChatSurface.tsx   —— 范围取自地址 / 说话对象锁定 / 看全部 / 回执
#   · web/src/features/chat/ActionRail.tsx    —— 行带项目名
#   · web/src/components/shell/HistoryRail.tsx · Sidebar.tsx · App.tsx —— 外壳接线
#   · web/src/stores/chat.ts                  —— 重连之后表态清单回查
# store 那一半在 .probe/mutation-bm-stream.py;服务端在 .probe/mutation-bm-read-faces.py。
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TESTS = ["tests/web/bm-page.test.ts"]

E = "web/src/entities/bmStream.ts"
D = "web/src/lib/data.ts"
M = "web/src/features/chat/MessageList.tsx"
C = "web/src/features/chat/ChatSurface.tsx"
A = "web/src/features/chat/ActionRail.tsx"
R = "web/src/components/shell/HistoryRail.tsx"
S = "web/src/app/Sidebar.tsx"
P = "web/src/App.tsx"
T = "web/src/stores/chat.ts"

# ── 点名用的测试标题(子串)──
ROWS = "两个项目各有在等你 ⇒ 都出,各带自己的项目名"
SORT = "按锚定时刻排:最早等你的在最上"
SCOPE_ROWS = "只看一个项目 ⇒ 只出那个项目的"
CONFIRM = "「确认开工」:开关是服务端计数"
KEYS = "行动区的 key 带项目 id"
FACTS_ALL = "看全部对话:每条事实带项目名"
FACTS_ONE = "只看一个项目:不带项目名"
BATCH = "「已确认开工」按批次"
WIN_OLD = "比手上最旧那条消息还早的裁掉"
WIN_NEW = "只裁早的那一头"
WIN_END = "翻到头了(整段历史都在手上)"
WIN_NULL = "手上一条已落库的消息都没有"
LABEL_INTAKE = "接待的那一段 ⇒「谈新项目」"
LABEL_ALL = "看全部:主对话标项目名"
LABEL_ONE = "只看一个项目:主对话不标"
LABEL_UNKNOWN = "还不知道是哪条线"
TARGET_LOCK = "而说话对象还不是它"
TARGET_MISSING = "列表读到了、里面没有它"
TARGET_PENDING = "列表还没到 ⇒ 只说「在切」"
TARGET_UNREADABLE = "列表读不到 ⇒ unreadable"
INSCOPE_ONE = "只看一个项目:只留它的"
CTX = "按轮选上下文"
HEAD_CHANGE = "组变了才插一行小标题"
FACT_SCOPE = "带 scope(看全部对话)"
RAIL_ALL = "看全部对话:每行标项目名"
RAIL_ONE = "只看一个项目:不标项目名"
W_LOAD = "进页面 / 换范围就取那条流"
W_FACTS = "事实只留已加载的那段"
W_LOCK = "带地址时不渲染「发给谁」的选择"
W_ALL = "只要地址点名了项目就有「看全部」"
W_FILL = "对话页撑满页卡高度"
W_RECEIPT = "「没收到送达回执」看得见"
W_TITLE = "范围标题:看全部"
W_INSCOPE = "MessageList:两层都按范围筛"
W_CTX = "MessageList:每一轮按自己的坐标取上下文"
W_TRI = "MessageList:三态"
W_OLDER = "MessageList:往回翻的按钮"
W_RESET = "MessageList:换范围时滚动归零不依赖容器"
W_ANCHOR = "MessageList:往回翻出来的一页插在视口上方"
W_APP = "App:范围读地址"
W_SIDEBAR = "Sidebar:导航「对话」改名"
# 2026-12-05(领域模型重构批 1):那条测试改名了 —— 项目页左栏点项目现在是「右侧换成它的详情」,
# 钉它的是下面这条(旧的「只有在对话页,点项目才是」已随旧形态退役)。
W_SIDEBAR_ROUTE = "Sidebar:同一份项目列表"
W_RAIL = "HistoryRail:只有一级"
W_RAIL_ERR = "HistoryRail:左栏只报项目列表自己的加载失败"
W_BMACTIONS = "useBmActions 随 projectsRevision 重拉"
W_RESYNC = "重连之后表态清单回查一次"

MUTATIONS = [
    # ── entities/bmStream.ts:跨项目表态 ──
    ("E1", E,
     "  return rows.sort((a, b) => a.item.at - b.item.at);\n",
     "  return rows;\n",
     [SORT],
     "行动区不按锚定时刻排(各项目自己的几件抱团,最早的等你的那件沉底)⇒ 「按锚定时刻排」那条红"),
    ("E2", E,
     "  return filter === null ? list : list.filter((p) => p.projectId === filter);\n",
     "  return list;\n",
     [SCOPE_ROWS, FACTS_ONE],
     "只看一个项目时别的项目的表态照出(行动区与事实都不跟着范围走)⇒ 两条红"),
    ("E3", E,
     "      facts.push(filter === null ? { ...fact, scope: p.projectName } : fact);\n",
     "      facts.push(fact);\n",
     [FACTS_ALL],
     "看全部对话时事实不带项目名(不知道它在说哪个项目)⇒ 「每条事实带项目名」那条红"),
    ("E4", E,
     "      facts.push(filter === null ? { ...fact, scope: p.projectName } : fact);\n",
     "      facts.push({ ...fact, scope: p.projectName });\n",
     [FACTS_ONE],
     "只看一个项目时事实也带项目名(页头已经写着,重复)⇒ 「不带项目名」那条红"),
    ("E5", E,
     "    isMainSession: true,\n    detail: {\n      detail: {\n        awaitingAcceptance: p.awaitingAcceptance,",
     "    isMainSession: false,\n    detail: {\n      detail: {\n        awaitingAcceptance: p.awaitingAcceptance,",
     [ROWS, FACTS_ALL],
     "每个项目的那份输入不落在主对话上 ⇒ 既有判据把它们全判空(行动区与事实一起消失)⇒ 两条红"),
    ("E6", E,
     "    unconfirmedCount: p.unconfirmedCount,\n",
     "    unconfirmedCount: 0,\n",
     [CONFIRM],
     "服务端算好的未确认计数被写成 0(「确认开工」永远不出)⇒ 那条红"),
    ("E8", E,
     "    works: { data: [...p.unconfirmedWorks, ...p.confirmedWorks], loading, error },\n",
     "    works: { data: [...p.unconfirmedWorks], loading, error },\n",
     [BATCH],
     "已确认开工的那份不喂给判据(「已确认开工」塌缩事实永远不出)⇒ 那条红"),
    ("E9", E,
     "  return `${row.projectId}:${actionItemKey(row.item)}`;\n",
     "  return actionItemKey(row.item);\n",
     [KEYS],
     "行动区的 key 不带项目 id(两个项目各一条「确认开工」就撞 key)⇒ 那条红"),
    # ── entities/bmStream.ts:事实落在窗口内 ──
    ("E10", E,
     "  return facts.filter((f) => f.at >= oldestAt);\n",
     "  return [...facts];\n",
     [WIN_OLD],
     "比手上最旧那条消息还早的事实不裁(堆到流的顶上)⇒ 那条红"),
    ("E11", E,
     "  if (!loaded.more) return [...facts];\n",
     "  if (false) return [...facts];\n",
     [WIN_END],
     "翻到头了还按坐标裁(整段历史都在手上却少几条)⇒ 「翻到头了」那条红"),
    ("E12", E,
     "  if (oldestAt === null) return [];\n",
     "  if (oldestAt === null) return [...facts];\n",
     [WIN_NULL],
     "没有可比的坐标也出事实(一条已落库的消息都没有,事实悬空)⇒ 那条红"),
    ("E13", E,
     "  return facts.filter((f) => f.at >= oldestAt);\n",
     "  return facts.filter((f) => f.at >= oldestAt && f.at < oldestAt + 1000);\n",
     [WIN_NEW],
     "把晚的那一头也裁了(刚发生的事实因为比最新消息还晚而不见)⇒ 「只裁早的那一头」那条红"),
    # ── entities/bmStream.ts:段小标题 ──
    ("E14", E,
     '  if (input.projectId === null) return "谈新项目";\n',
     "  if (input.projectId === null) return null;\n",
     [LABEL_INTAKE],
     "接待那一段不标(读的人不知道那几句是在谈新项目)⇒ 那条红"),
    ("E15", E,
     '    return scoped ? null : name ?? "项目";\n',
     '    return name ?? "项目";\n',
     [LABEL_ONE, LABEL_UNKNOWN],
     "只看一个项目时主对话也标项目名(常态上屏,与页头重复)⇒ 两条红"),
    ("E16", E,
     '  return scoped ? meta.label : `${name ?? "项目"} · ${meta.label}`;\n',
     '  return scoped ? null : `${name ?? "项目"} · ${meta.label}`;\n',
     [LABEL_ONE],
     "只看一个项目时交付线不标线名(分不清哪几句是交付线里的)⇒ 那条红"),
    ("E17", E,
     '  return scoped ? meta.label : `${name ?? "项目"} · ${meta.label}`;\n',
     "  return meta.label;\n",
     [LABEL_ALL],
     "看全部时别的线只标线名、不带项目名 ⇒ 那条红"),
    # ── entities/bmStream.ts:发给谁 ──
    ("E19", E,
     "    if (!input.intakeActive && input.projectId === filterId) {\n",
     "    if (true) {\n",
     [TARGET_LOCK],
     "地址点名了项目时,不管说话对象是谁都判「就是它」(看着 A 的对话把话发给 B)⇒ 那条红"),
    ("E20", E,
     '    if (input.filterKnown === false) return { kind: "missing", projectId: filterId };\n',
     '    if (false) return { kind: "missing", projectId: filterId };\n',
     [TARGET_MISSING],
     "指向空气的地址不说「找不到」(永远停在「正在切」)⇒ 那条红"),
    ("E21", E,
     "    if (input.filterKnown === null && input.listUnreadable) {\n",
     "    if (input.filterKnown === null) {\n",
     [TARGET_PENDING],
     "列表还没到就说「读不到」(把「还没查过」说成「查失败」)⇒ 那条红"),
    ("E22", E,
     "    if (input.filterKnown === null && input.listUnreadable) {\n"
     '      return { kind: "unreadable", projectId: filterId };\n'
     "    }\n",
     "",
     [TARGET_UNREADABLE],
     "列表读不到的那一档消失(说成「正在切」)⇒ 那条红"),
    ("E23", E,
     "  return filter === null ? turns : turns.filter((t) => t.projectId === filter);\n",
     "  return turns;\n",
     [INSCOPE_ONE],
     "本地那一层不按范围筛(别的项目的在飞轮混进只看一个项目的视图)⇒ 那条红"),
    # ── lib/data.ts ──
    ("D1", D,
     "    const channel = channelOf(turn, ctxFor === undefined ? ctx : ctxFor(turn));\n",
     "    const channel = channelOf(turn, ctx);\n",
     [CTX],
     "按轮选上下文失效(接待那段按项目里的 fail-closed 判成内部,刷新后整段接待历史被滤掉)⇒ 那条红"),
    ("D2", D,
     "  const r = useLoad(() => api.getBmActions(), [revision]);\n",
     "  const r = useLoad(() => api.getBmActions(), []);\n",
     [W_BMACTIONS],
     "表态清单不随 revision 重拉(答完问那一行不消失)⇒ 那条红"),
    # ── MessageList ──
    ("M1", M,
     "      if (group !== null && group !== lastGroup) {\n",
     "      if (false && group !== null && group !== lastGroup) {\n",
     [HEAD_CHANGE],
     "换组不插小标题(全局流里相邻两句属于哪个项目分不清)⇒ 那条红"),
    ("M2", M,
     "      if (group !== null) lastGroup = group;\n",
     "",
     [HEAD_CHANGE],
     "上一组永远不更新(同组的每一句前面都插一行小标题)⇒ 那条红"),
    ("M3", M,
     "  const turns = useMemo(() => turnsInScope(held, filter), [held, filter]);\n",
     "  const turns = useMemo(() => held, [held, filter]);\n",
     [W_INSCOPE],
     "已落库之外的本地轮不按范围筛(乐观上屏 / 刚收口的那几句串到别的项目视图里)⇒ 那条红"),
    ("M4", M,
     "  const streaming = useMemo(() => turnsInScope(inFlightAll, filter), [inFlightAll, filter]);\n",
     "  const streaming = useMemo(() => inFlightAll, [inFlightAll, filter]);\n",
     [W_INSCOPE],
     "在飞的轮不按范围筛 ⇒ 那条红"),
    ("M5", M,
     "  const history = useMemo(() => partitionTurns(turns, projectCtx, ctxFor), [turns, projectCtx, ctxFor]);\n",
     "  const history = useMemo(() => partitionTurns(turns, projectCtx), [turns, projectCtx, ctxFor]);\n",
     [W_CTX],
     "历史那一段不按轮选上下文 ⇒ 那条红"),
    ("M6", M,
     "  const live = useMemo(() => partitionTurns(streaming, projectCtx, ctxFor), [streaming, projectCtx, ctxFor]);\n",
     "  const live = useMemo(() => partitionTurns(streaming, projectCtx), [streaming, projectCtx, ctxFor]);\n",
     [W_CTX],
     "在飞那一段不按轮选上下文 ⇒ 那条红"),
    ("M7", M,
     "    (turn: Turn) => (turn.projectId === null ? intakeCtx : projectCtx),\n",
     "    (turn: Turn) => projectCtx,\n",
     [W_CTX],
     "接待的轮也拿项目那份上下文 ⇒ 那条红"),
    ("M8", M,
     "  if (nothing && !stream.loaded) {\n    return stream.error === null ? (",
     "  if (nothing && !stream.loaded) {\n    return false ? (",
     [W_TRI],
     "流读不到时不说读不到(那一行永远不出)⇒ 三态那条红"),
    ("M9", M,
     '          {stream.error !== null && (\n            <div className="flex items-center justify-center gap-2 ss-note" data-role="stream-stale">',
     '          {false && (\n            <div className="flex items-center justify-center gap-2 ss-note" data-role="stream-stale">',
     [W_TRI],
     "手上还有东西、但最新一段没取到时静默(读不到渲染成「没有更新的消息」)⇒ 三态那条红"),
    ("M10", M,
     "          {stream.more && (\n            <div className=\"flex justify-center\">",
     "          {true && (\n            <div className=\"flex justify-center\">",
     [W_OLDER],
     "翻到头了还摆着「加载更早」(点下去什么也不发生)⇒ 那条红"),
    ("M11", M,
     "      metrics: el === null ? { scrollTop: 0, clientHeight: 0, scrollHeight: 0 } : metricsOf(el),\n",
     "      metrics: metricsOf(el),\n",
     [W_RESET],
     "换范围时归零又依赖容器了(上滚着切项目会停在顶部且不跟随)⇒ 那条红"),
    ("M12", M,
     "  }, [filter, apply, doScroll]);\n",
     "  }, [apply, doScroll]);\n",
     [W_RESET],
     "换范围不再触发归零 ⇒ 那条红"),
    ("M13", M,
     "      oldest < lastOldestRef.current &&\n",
     "      false &&\n",
     [W_ANCHOR],
     "顺移不看「是不是往回翻出来了」(新消息到达时滚动位置也被挪)⇒ 那条红"),
    ("M14", M,
     '        style={{ minHeight: 0, overflowAnchor: "none" }}\n',
     "        style={{ minHeight: 0 }}\n",
     [W_ANCHOR],
     "浏览器自带的滚动锚定没关(与手写的顺移叠在一起挪两次)⇒ 那条红"),
    ("M15", M,
     "      el.scrollTop += grew;\n",
     "      void grew;\n",
     [W_ANCHOR],
     "往回翻出来的一页不做顺移(用户正在看的那一句被挤出视口)⇒ 那条红"),
    # ── ChatSurface ──
    ("C1", C,
     "    void loadBmStream(filterId);\n  }, [filterId, loadBmStream]);\n",
     "    void loadBmStream(filterId);\n  }, [loadBmStream]);\n",
     [W_LOAD],
     "换范围不再重取那条流(地址换了、屏幕上还是上一个项目的消息)⇒ 那条红"),
    ("C2", C,
     "    () => factsInWindow(allFacts, { oldestAt: stream.oldest?.at ?? null, more: stream.more }),\n",
     "    () => allFacts,\n",
     [W_FACTS],
     "对话页不过窗口判据(旧事实堆到流的顶上)⇒ 那条红"),
    ("C3", C,
     "        showProject={filterId === null}\n",
     "        showProject={true}\n",
     [W_FACTS],
     "只看一个项目时行动区每行还标项目名 ⇒ 那条红"),
    ("C4", C,
     '        {filterId !== null ? (\n          <span className="ss-bm-target-name" style={{ color: "var(--bone)" }}>',
     '        {false ? (\n          <span className="ss-bm-target-name" style={{ color: "var(--bone)" }}>',
     [W_LOCK],
     "地址点名了项目时还能选「发给谁」(看着 A 的对话把话发给 B)⇒ 那条红"),
    ("C5", C,
     "          {filterId !== null && (\n            <button\n              type=\"button\"\n              className=\"sansheng-button flex-none\"\n              style={{ padding: \"2px 8px\", fontSize: 11 }}\n              onClick={() => props.onScope(null)}",
     "          {filterId !== null && filterProject !== null && (\n            <button\n              type=\"button\"\n              className=\"sansheng-button flex-none\"\n              style={{ padding: \"2px 8px\", fontSize: 11 }}\n              onClick={() => props.onScope(null)}",
     [W_ALL],
     "「看全部」只在找得到那个项目时才有(指向空气的地址进得去出不来)⇒ 那条红"),
    ("C6", C,
     '        (transportError.code === "socket_disconnected" || transportError.code === "send_unconfirmed") && (',
     '        transportError.code === "socket_disconnected" && (',
     [W_RECEIPT],
     "「没收到送达回执」那一句不渲染(那句话一直挂在流里冒充发出去了)⇒ 那条红"),
    ("C7", C,
     '      ? "全部对话"\n',
     '      ? "对话"\n',
     [W_TITLE],
     "页头不说这是全部对话(与只看一个项目时分不清)⇒ 那条红"),
    ("C8", C,
     "      <MessageList facts={facts} filter={filterId} />\n",
     "      <MessageList facts={facts} />\n",
     [W_LOAD],
     "范围不交给消息流(左栏点了项目,流里还是全部项目)⇒ 那条红"),
    # 2026-12-05 真机走查抓到:根节点不定高 ⇒ 输入区与行动区被消息挤出视口(master 上就有)。
    ("C9", C,
     'style={{ minHeight: 0, height: "100%" }}>\n',
     'style={{ minHeight: 0 }}>\n',
     [W_FILL],
     "对话页不定高(整页跟着消息长,输入区与行动区落到视口之外)⇒ 「撑满页卡」那条红"),
    # ── ActionRail ──
    ("A1", A,
     '                  href={toHash({ route: "chat", params: { project: row.projectId } })}\n',
     '                  href="#/chat"\n',
     [RAIL_ALL],
     "项目名点了不落到那个项目的对话(回到全部)⇒ 那条红"),
    ("A2", A,
     '              {props.showProject && (\n                <a\n                  className="ss-action-project"',
     '              {false && (\n                <a\n                  className="ss-action-project"',
     [RAIL_ALL],
     "看全部对话时行动区不标项目名 ⇒ 那条红"),
    ("A3", A,
     '              {props.showProject && (\n                <a\n                  className="ss-action-project"',
     '              {true && (\n                <a\n                  className="ss-action-project"',
     [RAIL_ONE],
     "只看一个项目时行动区也标项目名 ⇒ 那条红"),
    # ── HistoryRail / Sidebar / App ──
    ("R1", R,
     "                onSelect={() => props.onPick(p.id)}\n",
     "                onSelect={() => void 0}\n",
     [W_RAIL],
     "对话页上点项目不改地址(只换说话对象,流不跟着变)⇒ 那条红"),
    ("R2", R,
     "        {loadFailed && error !== null && (\n",
     "        {error !== null && (\n",
     [W_RAIL_ERR],
     "左栏把任何错误都说成「加载失败」(「你那条没发出去」被说成列表坏了)⇒ 那条红"),
    ("R3", R,
     '  const loadFailed = error !== null && error.code.endsWith("_load_failed");\n',
     "  const loadFailed = error !== null;\n",
     [W_RAIL_ERR],
     "「加载失败」的判据不再看错误码 ⇒ 那条红"),
    ("S1", S,
     "<HistoryRail activeProjectId={props.projectInAddress} onPick={props.onPickProject} />",
     "<HistoryRail activeProjectId={props.projectInAddress} onPick={props.onOpenChat} />",
     [W_SIDEBAR_ROUTE],
     "项目页左栏点项目被拽去对话页(换不了右侧的详情)⇒ 那条红"),
    ("S2", S,
     "                onNew={() => props.onOpenChat(null)}\n",
     "                onNew={() => undefined}\n",
     [W_SIDEBAR_ROUTE],
     "「谈新项目」按下去没反应 ⇒ 那条红"),
    ("S3", S,
     '  { route: "chat", label: "业务经理", icon: <IconChat /> },\n',
     '  { route: "chat", label: "对话", icon: <IconChat /> },\n',
     [W_SIDEBAR],
     "导航那一项改回「对话」⇒ 那条红"),
    ("S4", S,
     '            {t.route === "chat" && waiting > 0 && (\n',
     "            {false && waiting > 0 && (\n",
     [W_SIDEBAR],
     "业务经理那一项的徽标不出(跨项目有多少事在等你看不见)⇒ 那条红"),
    ("S5", S,
     "      (n, p) => n + (p.counts.pendingQuestions ?? 0) + (p.counts.pendingAcceptance ?? 0),\n",
     "      (n) => n,\n",
     [W_SIDEBAR],
     "徽标不数待答 / 待验收(恒为 0)⇒ 那条红"),
    ("P1", P,
     '    navigate(toRoute("chat", { project: projectId }));\n',
     '    navigate(toRoute("chat"));\n',
     [W_APP],
     "去某个项目的对话时不带项目坐标(落回全部对话)⇒ 那条红"),
    ("P2", P,
     "            filter={chatFilter}\n",
     "            filter={null}\n",
     [W_APP],
     "地址里的范围不交给对话页 ⇒ 那条红"),
    ("P3", P,
     '            onScope={(projectId) => setParam("project", projectId)}\n',
     "            onScope={() => undefined}\n",
     [W_APP],
     "「看全部 / 只看这个项目」不改地址(按下去没反应)⇒ 那条红"),
    ("P4", P,
     "          onOpenChat={openChat}\n",
     "          onOpenChat={() => undefined}\n",
     [W_APP],
     "左栏的意图不接到 App(点项目 / 谈新项目都没反应)⇒ 那条红"),
    # ── store ──
    ("T1", T,
     "    //    不看 `/live` 读不读得到 —— 列表在库里,WS 断了它也还在变。\n"
     "    set((s) => ({ projectsRevision: s.projectsRevision + 1 }));\n",
     "    //    不看 `/live` 读不读得到 —— 列表在库里,WS 断了它也还在变。\n",
     [W_RESYNC],
     "重连之后表态清单不回查(断线期间到的提问一直不出现)⇒ 那条红"),
]


def run_vitest() -> tuple[set[str], str]:
    cmd = ["npx", "vitest", "run", *TESTS, "--reporter=verbose"]
    p = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, timeout=600)
    out = p.stdout + p.stderr
    if "Transform failed" in out or "Failed Suites" in out:
        return set(), "编译/套件级红(不算数)\n" + out[-1200:]
    failed = set()
    for line in out.splitlines():
        s = line.strip()
        if s.startswith("× ") or s.startswith("✗ ") or s.startswith("✕ "):
            failed.add(s)
            failed.add(s.split(" > ")[-1])
    if not re.search(r"Tests\s+\d+ failed", out):
        return failed, "解析不到「Tests N failed」\n" + out[-1200:]
    return failed, f"Failed Tests = {len(failed)}"


def main() -> int:
    originals: dict[str, bytes] = {}
    results: list[tuple[str, bool, str]] = []
    try:
        for num, rel, old, new, expect, why in MUTATIONS:
            f = ROOT / rel
            if rel not in originals:
                originals[rel] = f.read_bytes()
            src = originals[rel].decode("utf-8")
            if src.count(old) != 1:
                results.append((num, False, f"原文定位失败(count={src.count(old)} ≠ 1)—— 变异没施加"))
                continue
            mutated = src.replace(old, new, 1)
            if mutated == src:
                results.append((num, False, "replace 后没变 —— 变异没施加"))
                continue
            f.write_text(mutated, encoding="utf-8")
            if f.read_text(encoding="utf-8") != mutated:
                results.append((num, False, "写盘后读回不是变异后的内容 —— 写盘失败"))
                continue
            failed, detail = run_vitest()
            missing = [name for name in expect if not any(name in t for t in failed)]
            if missing:
                results.append((num, False, f"指定测试没红({', '.join(missing)});{detail} —— {why}"))
            else:
                results.append((num, True, f"指定测试变红;{detail} —— {why}"))
    finally:
        for rel, data in originals.items():
            (ROOT / rel).write_bytes(data)
            assert (ROOT / rel).read_bytes() == data, f"复原失败:{rel}"
    print("=" * 72)
    all_ok = True
    for num, ok, detail in results:
        mark = "RED ✓" if ok else "NOT-RED ✗"
        if not ok:
            all_ok = False
        print(f"{num}: {mark}  {detail.splitlines()[0]}")
    print("=" * 72)
    print("全部变异已复原并逐字核对 ✓" if all_ok else "⚠️ 有变异未被抓住 —— 见上")
    return 0 if all_ok else 1


if __name__ == "__main__":
    sys.exit(main())
