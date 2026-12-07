#!/usr/bin/env python3
# 变异自检:.probe/mutation-bm-page.py
# 「业务经理页 = 对话历史 + 单条对话」(领域模型重构批 4 · 2026-12-06)的判据有没有真的咬合。
#
# 纪律同前(.probe/mutation-stream-cards.py):变异真的改写语句、断言那一行确实变了、
# 红必须是 Failed Tests,而且要**点名**是哪条测试变红。复原后逐字核对。
#
# 2026-12-06(批 4):「一条跨项目的流」退场 —— 业务经理页是「对话历史(左栏)+ 单条对话」,
# entities/bmStream.ts 只剩行动区 / 事实的接线纯函数(bmActionRowsOf / bmStreamFactsOf /
# factsInWindow / actionRowKey);streamGroupLabel / chatTargetOf / turnsInScope 随旧形态退役
# (盯它们的变异标 RETIRED,理由见 RETIRED 表)。左栏现在是 features/chat/ConversationRail。
#
# 被盯的几处:
#   · web/src/entities/bmStream.ts            —— 行动区两段排序 / 事实只取对话挂的项目 / 分页窗口
#   · web/src/lib/data.ts                     —— partitionTurns 按轮选上下文 / useBmActions
#   · web/src/features/chat/MessageList.tsx   —— 在飞轮按 sessionId / 三态 / 往回翻 / 换对话归零
#   · web/src/features/chat/ChatSurface.tsx   —— 行动区全局接线 / 回执 / 事实窗口 / 撑满页卡
#   · web/src/features/chat/ActionRail.tsx    —— 当前项目不标名、其余标名且是真链接
#   · web/src/app/Sidebar.tsx · web/src/App.tsx —— 外壳与地址接线
#   · web/src/stores/events.ts                —— 重连之后表态清单回查
# store 那一半在 .probe/mutation-conversations.py;服务端在 .probe/mutation-bm-read-faces.py。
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
T = "web/src/stores/events.ts"

# ── 点名用的测试标题(子串,对上 tests/web/bm-page.test.ts 现在的用例名)──
ROWS = "两个项目各有在等你 ⇒ 都出,各带自己的项目名"
SORT = "按锚定时刻排:最早等你的在最上"
CONFIRM = "「确认开工」:开关是服务端计数"
KEYS = "行动区的 key 带项目 id"
FACTS_SCOPE = "只出这条对话挂的那个项目的"
FACTS_NO_SCOPE = "不带项目名"
FACTS_NULL = "没挂项目的对话"
BATCH = "「已确认开工」按批次"
WIN_OLD = "比手上最旧那条消息还早的裁掉"
WIN_NEW = "只裁早的那一头"
WIN_END = "翻到头了(整段历史都在手上)"
WIN_NULL = "手上一条已落库的消息都没有"
CTX = "按轮选上下文"
RAIL_LINK = "点它 = 去那个项目的对话"
RAIL_OTHERS = "其余项目的行标项目名"
RAIL_MINE = "不标项目名"
W_FACTS = "塌缩事实只留已加载的那段"
W_MINE_FIRST = "当前对话所属项目排最前"
W_WIRING = "打开哪条对话从地址来"
W_RECEIPT = "「没收到送达回执」与「第一句还在路上」看得见"
W_FILL = "对话页撑满页卡高度"
W_INFLIGHT = "MessageList:在飞的轮只取当前这条对话的"
W_CTX = "MessageList:每一轮按自己的坐标取上下文"
W_TRI = "MessageList:三态"
W_OLDER = "MessageList:往回翻的按钮"
W_RESET = "MessageList:换了一条对话时滚动归零不依赖容器"
W_ANCHOR = "MessageList:往回翻出来的一页插在视口上方"
W_APP = "App:地址与对话 store 怎么对齐全应用只挂一处"
W_SIDEBAR = "Sidebar:导航「对话」改名"
# 2026-12-05(领域模型重构批 1):那条测试改名了 —— 项目页左栏点项目现在是「右侧换成它的详情」;
# 2026-12-06(批 4):业务经理页的左栏换成对话历史(ConversationRail),这条测试把它一起钉住。
W_SIDEBAR_ROUTE = "Sidebar:业务经理页的左栏"
W_RAIL = "HistoryRail:只有一级"
W_RAIL_ERR = "HistoryRail:左栏只报项目列表自己的加载失败"
W_BMACTIONS = "useBmActions 随 projectsRevision 重拉"
W_RESYNC = "重连之后表态清单回查一次"

# ── 判据随「一条跨项目的流」一起退役的(不许静默删,如实列出)────────────
RETIRED = {
    "E3": "跨项目流里「事实带项目名」随那条流退场 —— StreamFact.scope 已从类型里删掉,"
          "「其余项目要标名」的对应判据由 A2 钉。",
    "E14": "段小标题(streamGroupLabel)随跨项目流退场;一条对话里不分组,"
           "「谈新项目」成了没挂项目的对话自己的标题(服务端算)。",
    "E15": "同 E14 —— 没有段可标,「scoped 不重复标」的形态判断没有了。",
    "E16": "交付对话是独立一条,页头 / 历史行显示交付物标题(服务端算),流内不再插线名。",
    "E17": "同 E16 —— 「看全部」与线名标签都随跨项目流退场。",
    "E19": "「发给谁」的下拉整个退场 —— 发给谁由打开的是哪条对话决定(sendMessage 发的就是"
           " conversationId);地址与 store 的对齐在 app/conversationAddress.ts。",
    "E20": "同 E19;「指向空气的地址」的判据搬进了 app/conversationAddress.ts(去项目页的出路),"
           "由 tests/web/conversation-address.test.ts 钉,不在本脚本的测试清单。",
    "E21": "同 E20(地址对齐判据搬家,本脚本测试清单里没有对应用例)。",
    "E22": "同 E20。",
    "E23": "turnsInScope 随退场 —— store 的 turns 已经只是当前这条对话的;「不再筛」由 bm-page 的"
           "源码级负判据(not.toContain(\"turnsInScope(\"))钉着,没有可改坏的语句。",
    "M1": "段小标题退场;「一条对话里没有段小标题」是负判据(expect(list).not.toContain(\"groupOf\")),"
          "没有可改坏的语句。",
    "M2": "同 M1。",
    "M3": "已落库的轮不再需要本地筛(store 已按对话收窄,`const turns = held;`);改它只能造出"
          "行为等价的假变异或改坏不存在的筛。",
    "C1": "「进页面取那条流」搬进了 store(openConversation / loadConversation,由 App 的"
          " useConversationAddress 触发)—— 对话页不再自己取流;对齐判据由 P1 / P2 与"
          " conversation-stream 测试钉。",
    "C4": "「发给谁」的目标名显示随下拉一起退场。",
    "C5": "「看全部」随「范围」退场(bm-page 有 not.toContain(\"看全部\") 的负判据)。",
    "C7": "范围标题退场;页头现在只显示这条对话自己的标题(conversationHeadingOf,由"
          "「页头标题只有一个来源」那条钉)。",
    "P3": "onScope / setParam 退场(没有范围了);负判据 not.toContain(\"setParam(\") 钉着。",
}

MUTATIONS = [
    # ── entities/bmStream.ts:行动区是全局的 ──
    ("E1", E,
     "  return [...mine.sort(byAnchoredAt), ...others.sort(byAnchoredAt)];\n",
     "  return [...mine, ...others];\n",
     [SORT],
     "行动区不按锚定时刻排(两段内部各项目抱团,最早等你的那件沉底)⇒ 「按锚定时刻排」那条红"),
    # 2026-12-06(批 4):范围筛退场;事实只取这条对话挂的那个项目(bmStreamFactsOf 的筛)。
    ("E2", E,
     "    if (p.projectId !== projectId) continue;\n",
     "    if (false) continue;\n",
     [FACTS_SCOPE],
     "塌缩事实不按对话挂的项目筛(别的项目的事实混进这条对话的流)⇒ 那条红"),
    ("E5", E,
     "    isMainSession: true,\n    detail: {\n      detail: {\n        awaitingAcceptance: p.awaitingAcceptance,",
     "    isMainSession: false,\n    detail: {\n      detail: {\n        awaitingAcceptance: p.awaitingAcceptance,",
     [ROWS, FACTS_SCOPE],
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
    # ── entities/bmStream.ts:2026-12-06(批 4)事实不带项目名(单条对话,页头写着是哪个项目)──
    ("E4", E,
     "    facts.push(...streamFactsOf(streamInputOf(p, loading, error)));\n",
     "    facts.push(...streamFactsOf(streamInputOf(p, loading, error)).map((f) => ({ ...f, scope: p.projectName })));\n",
     [FACTS_NO_SCOPE],
     "塌缩事实又带项目名(单条对话的页头已经写着是哪个项目,重复)⇒ 「不带项目名」那条红"),
    # ── lib/data.ts ──
    ("D1", D,
     "    const channel = channelOf(turn, ctxFor === undefined ? ctx : ctxFor(turn));\n",
     "    const channel = channelOf(turn, ctx);\n",
     [CTX],
     "按轮选上下文失效(没挂项目那一段按项目里的 fail-closed 判成内部,刷新后整段被滤掉)⇒ 那条红"),
    ("D2", D,
     "  const r = useLoad(() => api.getBmActions(), [revision]);\n",
     "  const r = useLoad(() => api.getBmActions(), []);\n",
     [W_BMACTIONS],
     "表态清单不随 revision 重拉(答完问那一行不消失)⇒ 那条红"),
    # ── MessageList ──
    # 2026-12-06(批 4):在飞的轮按 sessionId 只取当前这条对话的(旧「两层按范围筛」的新对应物)。
    ("M4", M,
     "    () => (conversationId === null ? [] : inFlightAll.filter((t) => t.sessionId === conversationId)),\n",
     "    () => (conversationId === null ? [] : inFlightAll),\n",
     [W_INFLIGHT],
     "在飞的轮不按 sessionId 筛(别的对话里正在说的话串进这一屏)⇒ 那条红"),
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
     "没挂项目那段的轮也拿项目那份上下文 ⇒ 那条红"),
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
     "换对话时归零又依赖容器了(上滚着切对话会停在顶部且不跟随)⇒ 那条红"),
    ("M12", M,
     "  }, [conversationId, apply, doScroll]);\n",
     "  }, [apply, doScroll]);\n",
     [W_RESET],
     "换了一条对话不再触发归零 ⇒ 那条红"),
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
    # 2026-12-06(批 4):行动区是全局的,「当前对话所属项目」由 activeProjectId 交给判据层
    # (旧「showProject」prop 的新对应物 —— 交给 null 就每行都当「别的项目」标名)。
    ("C3", C,
     "        { activeProjectId: projectId, conversationIdOf },\n",
     "        { activeProjectId: null, conversationIdOf },\n",
     [W_MINE_FIRST],
     "行动区不知道当前对话挂在哪个项目(每行都当「别的项目」标项目名)⇒ 接线那条红"),
    ("C2", C,
     "    () => factsInWindow(allFacts, { oldestAt: stream.oldest?.at ?? null, more: stream.more }),\n",
     "    () => allFacts,\n",
     [W_FACTS],
     "对话页不过窗口判据(旧事实堆到流的顶上)⇒ 那条红"),
    ("C6", C,
     "          error.code === \"send_unconfirmed\" ||\n",
     "",
     [W_RECEIPT],
     "「没收到送达回执」那一句不渲染(那句话一直挂在流里冒充发出去了)⇒ 那条红"),
    ("C8", C,
     "      <MessageList facts={facts} />\n",
     "      <MessageList />\n",
     [W_WIRING],
     "塌缩事实不交给消息流(完结的表态永远不在流里塌缩)⇒ 接线那条红"),
    # 2026-12-05 真机走查抓到:根节点不定高 ⇒ 输入区与行动区被消息挤出视口(master 上就有)。
    ("C9", C,
     'style={{ minHeight: 0, height: "100%" }}>\n',
     'style={{ minHeight: 0 }}>\n',
     [W_FILL],
     "对话页不定高(整页跟着消息长,输入区与行动区落到视口之外)⇒ 「撑满页卡」那条红"),
    # ── ActionRail ──
    ("A1", A,
     "                  href={props.linkOf(row)}\n",
     "                  href=\"#\"\n",
     [RAIL_LINK],
     "项目名点了不落到那个项目的对话 ⇒ 行动区渲染那条红"),
    ("A2", A,
     "              {!row.active && (\n                <a\n                  className=\"ss-action-project\"",
     "              {false && (\n                <a\n                  className=\"ss-action-project\"",
     [RAIL_OTHERS],
     "其余项目的行不标项目名(不知道那件事在说哪个项目)⇒ 那条红"),
    ("A3", A,
     "              {!row.active && (\n                <a\n                  className=\"ss-action-project\"",
     "              {true && (\n                <a\n                  className=\"ss-action-project\"",
     [RAIL_MINE],
     "当前对话所属项目的行也标项目名(读的人就在它里面,重复)⇒ 那条红"),
    # ── HistoryRail / Sidebar / App ──
    ("R1", R,
     # (2026-12-08 P5 随迁:行搬进纯 props 的 `ProjectListView`,缩进随之变了)
     "        onSelect={() => props.onPick(p.id)}\n",
     "        onSelect={() => void 0}\n",
     [W_RAIL],
     "项目页左栏点项目不改地址(换不了右侧的详情)⇒ 那条红"),
    ("R2", R,
     # (2026-12-08 P5 随迁:错误块的条件现在是挂给 `RailReadState` 的那一个 prop)
     "      error={loadFailed && error !== null ? error.message : null}\n",
     "      error={error !== null ? error.message : null}\n",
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
    # 2026-12-06(批 4):左栏的「+ 新对话」= onOpenConversation(null)(旧「谈新项目」的新对应物)。
    ("S2", S,
     "                onNew={() => props.onOpenConversation(null)}\n",
     "                onNew={() => undefined}\n",
     [W_SIDEBAR_ROUTE],
     "「+ 新对话」按下去没反应 ⇒ 那条红"),
    ("S3", S,
     '  { route: "chat", label: "业务经理", icon: <IconChat /> },\n',
     '  { route: "chat", label: "对话", icon: <IconChat /> },\n',
     [W_SIDEBAR],
     "导航那一项改回「对话」⇒ 那条红"),
    ("S4", S,
     '            {t.route === "chat" && waiting > 0 && (\n',
     "            {false && waiting > 0 && (\n",
     [W_SIDEBAR],
     "业务经理那一项的徽标不出(所有项目里有多少事在等你看不见)⇒ 那条红"),
    ("S5", S,
     "      (n, p) => n + (p.counts.pendingQuestions ?? 0) + (p.counts.pendingAcceptance ?? 0),\n",
     "      (n) => n,\n",
     [W_SIDEBAR],
     "徽标不数待答 / 待验收(恒为 0)⇒ 那条红"),
    # ── App ──(2026-12-06 批 4:地址点名的对话 = toConversation(id),不再有项目坐标)
    ("P1", P,
     "  const openConversation = (conversationId: string | null) => navigate(toConversation(conversationId));\n",
     "  const openConversation = (conversationId: string | null) => navigate(toRoute(\"chat\"));\n",
     [W_APP],
     "打开一条对话不带它的坐标(落回裸地址,而不是那条对话的地址)⇒ 那条红"),
    ("P2", P,
     "  useConversationAddress(loc, navigate);\n",
     "  useConversationAddress(loc, () => undefined);\n",
     [W_APP],
     "地址与 store 对齐的那次挂载不接真 navigate(「该改地址了」判出来也没用)⇒ 那条红"),
    ("P4", P,
     "          onOpenConversation={openConversation}\n",
     "          onOpenConversation={() => undefined}\n",
     [W_APP],
     "左栏的意图不接到 App(点一行对话 / 新对话都没反应)⇒ 那条红"),
    # ── store(2026-12-06 批 4:stores/chat.ts 已删,重连回查在 stores/events.ts)──
    ("T1", T,
     "  void conv.loadConversations();\n"
     "  // 表态清单回查:断线期间的提问 / 裁决 / 工作项变更事件一条都没收到过 ⇒ 敲一下 `projectsRevision`。\n"
     "  useProjectsStore.setState((s) => ({ projectsRevision: s.projectsRevision + 1 }));\n",
     "  void conv.loadConversations();\n",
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
    results: list[tuple[str, bool | None, str]] = []
    try:
        # 退役的先如实列出(判据随「一条跨项目的流」退场,理由见 RETIRED 表),不参与变异。
        for num in sorted(RETIRED, key=lambda n: (n[0], int(n[1:]))):
            results.append((num, None, RETIRED[num]))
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
            # ⚠️ 立刻复原,下一条从干净的树出发(只靠 finally 整批复原的话,下一个文件的
            #    变异会带着这一份「最后一条变异」的残留一起跑 —— 假红 / 假不红都出得来)。
            f.write_bytes(originals[rel])
            assert f.read_bytes() == originals[rel], f"循环内复原失败:{rel}"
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
    n_red = n_retired = 0
    for num, ok, detail in results:
        if ok is None:
            n_retired += 1
            print(f"{num}: RETIRED  {detail}")
        elif ok:
            n_red += 1
            print(f"{num}: RED ✓  {detail.splitlines()[0]}")
        else:
            all_ok = False
            print(f"{num}: NOT-RED ✗  {detail.splitlines()[0]}")
    print("=" * 72)
    print(f"RED {n_red} / RETIRED {n_retired} / NOT-RED {sum(1 for _, ok, _ in results if ok is False)}")
    print("全部变异已复原并逐字核对 ✓" if all_ok else "⚠️ 有变异未被抓住 —— 见上")
    return 0 if all_ok else 1


if __name__ == "__main__":
    sys.exit(main())
