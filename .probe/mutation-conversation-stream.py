#!/usr/bin/env python3
# 变异自检:.probe/mutation-conversation-stream.py
# 领域模型重构批 4(2026-12-06)—— 「对话域 store + 事件分派」的判据有没有真的咬合。
# 前身是 .probe/mutation-bm-stream.py(批 1.2「业务经理跨项目的那条流」,那一形态已被取代:
# `stores/chat.ts` 删除,判据一条条迁进下面两个文件)。
#
# 纪律同前:变异真的改写语句、断言那一行确实变了、红必须是 Failed Tests、
# 而且要**点名**是哪条测试变红。复原后逐字核对。
#
# 被盯的两处:
#   · web/src/stores/conversations.ts —— 两层怎么合、第一页 / 增量 / 翻页、回执、运行态、换对话
#   · web/src/stores/events.ts        —— 收口按对话、别的对话的事件不碰这一条的屏幕、重连对账
#   · web/src/lib/data.ts             —— turnMayReachClient(channelOf 的超集;这一段没动,原样保留)
# 新模型下**新出现**的判据(批 3 起没挂项目的对话各跑各的 ⇒ 不能再按项目收):
#   · 收口与状态只认对话(`sessionId`);轮表(`inFlight`)才是全部对话的。
# 页面那一半(左栏对话历史 / 地址对齐 / 「某个项目的项目对话」地址)在 .probe/mutation-conversation-page.py;
# store 的动作(标已读 / 归档 / 历史列表 / 发送的闸)与草稿那条路在 .probe/mutation-conversation-store.py。
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TESTS = [
    "tests/web/conversation-stream.test.ts",
    "tests/web/conversation-store.test.ts",
    "tests/web/cross-project-flush.test.ts",
    "tests/web/offline-recovery.test.ts",
]
STORE = "web/src/stores/conversations.ts"
EVENTS = "web/src/stores/events.ts"
DATA = "web/src/lib/data.ts"

T_MERGE = "按 id 归并:incoming 覆盖同一条"
T_ORDER = "本地轮排在已落库那些之后"
T_OPT = "乐观轮永远不丢"
T_PRUNE = "增量全覆盖:请求发出之前就收口"
T_SCOPE = "不是全覆盖(只取最新一页"
T_FIRST = "第一次是最新一页"
T_INCREMENTAL = "第二次起是增量"
T_LOOP = "增量攒得比一页还多"
T_OVERLAP = "两次重取交叠"
T_STALE = "换了一条对话之后,上一条那次在途的取回回来"
T_RESET = "reset 之后手上什么都没有"
T_OLDER = "加载更早:游标是"
T_FETCH_FAIL = "取回失败 ⇒ 手上那一份照常显示"
T_ECHO = "乐观上屏的是本地轮(排在最后)"
T_ECHO_DUP = "增量取回抢在回显前面把那一句带回来了"
T_TTL = "回执超时:过了 TTL 回显还没到"
T_TTL_DONE = "回执到过之后再过 TTL"
T_FLUSH = "只有**可能上甲方通道**的轮落进流"
T_FLUSH_DUP = "收口时流里已经有同一条 id"
T_UNKNOWN = "一条本页签没见过的对话开始说话"
T_RESYNC = "各按各的运行态收掉过期的"
T_RESYNC_NULL = "当前这条对话的运行态读不到"
T_RESYNC_FREE = "没挂项目的对话:运行态读它自己的读面"
T_MATRIX = "channelOf 判 client 的每一轮"
T_NEG = "纯内部的轮一眼判掉"
# 新模型下的判据(tests/web/conversation-store.test.ts / cross-project-flush.test.ts)
T_OTHER_END = "它的轮出表、**不落进这一条的消息**"
T_OTHER_KEEP = "另一条对话收口,不许把这一条**正在流的轮**收掉"
T_OTHER_START = "同一个项目里的另一条对话开始说话"
T_ERROR_GATE = "`error` 按对话认"
T_QUEUE_GATE = "排队 / 补话提示只记当前这条对话的"
T_PROJECT_GATE = "项目级事件按**这条对话挂的项目**认"
T_LIVE_PATH = "挂了项目 ⇒ 问项目的 /live"
T_LIVE_LATE = "晚到的运行态不许覆盖已经换过的对话"

MUTATIONS = [
    # ── mergeStreamTurns ──
    ("C1", STORE,
     "    if (incomingIds.has(t.id)) return false;\n",
     "    if (incomingIds.has(t.id)) return true;\n",
     [T_MERGE],
     "同一条 id 不用 incoming 覆盖(两条同 id 并存)⇒ 「按 id 归并」那条红"),
    ("C2", STORE,
     "    if (coverage === undefined || t.localAt === undefined || t.optimistic === true) return true;\n",
     "    if (coverage === undefined || t.localAt === undefined) return true;\n",
     [T_OPT],
     "乐观轮也按「请求发出前就收口」丢 ⇒ 「乐观轮永远不丢」那条红"),
    ("C3", STORE,
     "    return !(coverage.exhaustive && t.localAt <= coverage.issuedAt);\n",
     "    return !(coverage.exhaustive && t.localAt < coverage.issuedAt);\n",
     [T_PRUNE],
     "恰好在请求发出那一毫秒收口的轮不丢(落库其实早于快照)⇒ 「增量全覆盖」那条红"),
    ("C4", STORE,
     "    return !(coverage.exhaustive && t.localAt <= coverage.issuedAt);\n",
     "    return true;\n",
     [T_PRUNE],
     "增量全覆盖也不丢已收口的本地轮(它们不在窗口里 ⇒ 永远挂着)⇒ 「增量全覆盖」那条红"),
    ("C5", STORE,
     "    return !(coverage.exhaustive && t.localAt <= coverage.issuedAt);\n",
     "    return !(t.localAt <= coverage.issuedAt);\n",
     [T_SCOPE, T_LOOP],
     "只取最新一页的也当成全覆盖(过滤之下把别的本地轮也丢了)⇒ 「不是全覆盖什么都不丢」「增量攒得比一页还多」红"),
    ("C6", STORE,
     "  return layerOf(a) - layerOf(b) || byStartedAt(a, b);\n",
     "  return byStartedAt(a, b);\n",
     [T_ORDER],
     "两层按时间混排(浏览器时钟慢的那句被排进历史中间)⇒ 「本地轮排在已落库那些之后」那条红"),
    # ── 取回 ──
    ("C7", STORE,
     "            oldest: first === undefined ? s.stream.oldest : cursorOf(first),\n",
     "            oldest: s.stream.oldest,\n",
     [T_FIRST],
     "最旧那一端的游标永远不落地(「加载更早」没有起点)⇒ 「第一次是最新一页」那条红"),
    ("C8", STORE,
     "      newest: edge === \"older\" || last === undefined ? s.stream.newest : cursorOf(last),\n",
     "      newest: last === undefined ? s.stream.newest : cursorOf(last),\n",
     [T_OLDER],
     "往回翻的一页把「最新」游标也拖回去(之后增量从错的地方起)⇒ 「加载更早」那条红"),
    ("C9", STORE,
     "    const full = opts?.full === true || held.newest === null;\n",
     "    const full = true;\n",
     [T_INCREMENTAL],
     "每次都重取第一页(没有增量这回事)⇒ 「第二次起是增量」那条红"),
    ("C10", STORE,
     "            { issuedAt, exhaustive: !full && r.more !== true },\n",
     "            { issuedAt, exhaustive: !full },\n",
     [T_LOOP],
     "那一页之后还有更新的也当成全覆盖(本地轮被提前丢掉)⇒ 「增量攒得比一页还多」那条红"),
    ("C11", STORE,
     "        if (seq !== convReqSeq || get().conversationId !== id) return;\n"
     "        const msgs = Array.isArray(r.messages) ? r.messages : [];\n",
     "        if (get().conversationId !== id) return;\n"
     "        const msgs = Array.isArray(r.messages) ? r.messages : [];\n",
     [T_OVERLAP],
     "晚到的旧响应照样写盘 ⇒ 「两次重取交叠」那条红"),
    ("C12", STORE,
     "        if (seq !== convReqSeq || get().conversationId !== id) return;\n"
     "        const msgs = Array.isArray(r.messages) ? r.messages : [];\n",
     "        if (seq !== convReqSeq) return;\n"
     "        const msgs = Array.isArray(r.messages) ? r.messages : [];\n",
     [T_STALE, "切到的是「新对话」草稿"],
     "换了一条对话之后,上一条那次在途的取回回来照样写盘(写进这一条;切到草稿那条路没有新的请求序号,只靠这一句挡)⇒ 两条「上一条那次在途的取回回来」都红"),
    ("C13", STORE,
     "      // 读不到 ⇒ 手上那一份照常显示,只记一句失败\n"
     "      set((x) => ({ stream: { ...x.stream, loading: false, error: errorMessage(e) } }));\n",
     "      // 读不到 ⇒ 手上那一份照常显示,只记一句失败\n"
     "      set((x) => ({ stream: { ...x.stream, loading: false, error: null } }));\n",
     [T_FETCH_FAIL],
     "取回失败不记那一句(「读不到」被说成「没有」)⇒ 「取回失败」那条红"),
    ("C14", STORE,
     "    if (id === null || st.loadingMore || !st.more || before === null) return;\n",
     "    if (id === null || st.loadingMore || before === null) return;\n",
     [T_OLDER],
     "翻到头了还接着发请求 ⇒ 「加载更早」那条红"),
    ("C15", STORE,
     "      turns: [],\n      stream: INITIAL_STREAM,\n      inFlight: {},\n",
     "      turns: [],\n      inFlight: {},\n",
     [T_RESET],
     "reset 不归零取数状态(带着旧游标去增量,手上却什么都没有)⇒ 「reset 之后」那条红"),
    # ── 回执 ──
    ("C16", STORE,
     "        optimistic: true,\n        localAt: Date.now(),\n      };\n",
     "        optimistic: true,\n      };\n",
     [T_ECHO],
     "乐观轮不标成「本地轮」(会被增量取回当成已落库的丢掉)⇒ 回显那条红"),
    ("C17", STORE,
     "      set((s) => ({ turns: mergeStreamTurns([optimisticTurn as Turn], s.turns) }));\n"
     "      armReceiptTimer(localId);\n",
     "      set((s) => ({ turns: mergeStreamTurns([optimisticTurn as Turn], s.turns) }));\n"
     "      void localId;\n",
     [T_TTL],
     "不起回执超时(回执丢了的那句永远挂在流里)⇒ 「回执超时」那条红"),
    ("E1", EVENTS,
     "              : mergeStreamTurns(\n"
     "                  [{ ...pending, id: e.messageId, sessionId: session, optimistic: undefined }], rest,\n"
     "                ),\n",
     "              : rest,\n",
     [T_ECHO],
     "回显到了只去掉乐观轮、不换成真 id(那句话凭空消失)⇒ 回显那条红"),
    ("E2", EVENTS,
     "            turns: rest.some((x) => x.id === e.messageId)\n              ? rest\n",
     "            turns: rest.some((x) => x.id === e.messageId)\n"
     "              ? [...rest, { ...pending, id: e.messageId, sessionId: session, optimistic: undefined }]\n",
     [T_ECHO_DUP],
     "流里已有真 id 时还再挂一条(同一句出现两遍)⇒ 「增量取回抢在回显前面」那条红"),
    ("E3", EVENTS,
     "        clearReceiptTimer(pending.id);\n",
     "        void pending.id;\n",
     [T_TTL_DONE],
     "回显到了不清回执超时(到点时撤不掉东西,却报一句「可能没发出去」)⇒ 「回执到过之后再过 TTL」那条红"),
    # ── 收口:按对话 ──
    ("E4", EVENTS,
     "        .filter((t) => session === active && turnMayReachClient(t) && !st.turns.some((x) => x.id === t.id))\n",
     "        .filter((t) => session === active && !st.turns.some((x) => x.id === t.id))\n",
     [T_FLUSH],
     "收口时什么轮都落进流(内部回合也落)⇒ 「只有可能上甲方通道的轮落进流」那条红"),
    ("E5", EVENTS,
     "        .filter((t) => session === active && turnMayReachClient(t) && !st.turns.some((x) => x.id === t.id))\n",
     "        .filter((t) => session === active && turnMayReachClient(t))\n",
     [T_FLUSH_DUP],
     "收口时不看流里有没有同一条(增量取回抢在前面 ⇒ 同一条两份)⇒ 「收口时流里已经有同一条 id」那条红"),
    ("E6", EVENTS,
     "        .filter((t) => session === active && turnMayReachClient(t) && !st.turns.some((x) => x.id === t.id))\n",
     "        .filter((t) => turnMayReachClient(t) && !st.turns.some((x) => x.id === t.id))\n",
     [T_OTHER_END],
     "收口不看是不是当前这条对话(别的对话收口的轮落进这一条的消息)⇒ 「它的轮出表、不落进这一条的消息」那条红"),
    ("E7", EVENTS,
     "      const mine = inFlightTurns(st).filter((t) => t.sessionId === session);\n",
     "      const mine = inFlightTurns(st);\n",
     [T_OTHER_KEEP, "两条没挂项目的对话"],
     "一条对话收口把**所有**对话的在飞轮都收掉(旧版按项目收的那起跨项目截断换了件衣服)⇒ "
     "「不许把这一条正在流的轮收掉」「两条没挂项目的对话」两条红"),
    ("E8", EVENTS,
     "        turnMayReachClient(turn) &&\n"
     "        !useConversationsStore.getState().conversations.some((c) => c.id === session)\n",
     "        !useConversationsStore.getState().conversations.some((c) => c.id === session)\n",
     [T_UNKNOWN],
     "纯内部的对话开始说话也去重拉(每个内部回合一次白请求)⇒ 「纯内部的不触发」那条红"),
    ("E9", EVENTS,
     "        turnMayReachClient(turn) &&\n"
     "        !useConversationsStore.getState().conversations.some((c) => c.id === session)\n",
     "        turnMayReachClient(turn) &&\n        true\n",
     [T_UNKNOWN],
     "已认识的对话开始说话也重拉(一场请求风暴)⇒ 「已认识的不触发」那条红"),
    # ── 别的对话的事件不碰这一条的屏幕 ──
    ("E10", EVENTS,
     "        ...(active ? { status: \"streaming\", error: null } : {}),\n",
     "        status: \"streaming\", error: null,\n",
     [T_OTHER_START],
     "别的对话开始说话也把这一条刷成「推演中」并清掉它的错误 ⇒ 「同一个项目里的另一条对话开始说话」那条红"),
    ("E11", EVENTS,
     "        ...(active ? { status: \"streaming\" } : {}),\n"
     "      }));\n      return;\n    }\n    case \"thinking_delta\": {\n",
     "        status: \"streaming\",\n"
     "      }));\n      return;\n    }\n    case \"thinking_delta\": {\n",
     [T_OTHER_START],
     "别的对话的 delta 也把这一条刷成「推演中」⇒ 「同一个项目里的另一条对话开始说话」那条红"),
    # (E12 挪到 .probe/mutation-conversation-store.py 的 S27:它点名的测试在 conversation-draft.test.ts,
    #  那一份脚本才跑它 —— 放在这里永远是「没红」。)
    ("E13", EVENTS,
     "      if (\n"
     "        e.conversationId != null\n"
     "          ? e.conversationId !== st.conversationId\n"
     "          : e.projectId !== undefined && e.projectId !== activeProjectIdOf(st)\n"
     "      ) {\n"
     "        return;\n"
     "      }\n",
     "      if (false) {\n        return;\n      }\n",
     [T_ERROR_GATE],
     "别的对话 / 别的项目的错误也把这一条刷成错误态 ⇒ 「`error` 按对话认」那条红"),
    ("E14", EVENTS,
     "      if (st.conversationId === null || session !== st.conversationId) return;\n",
     "      if (st.conversationId === null) return;\n",
     [T_QUEUE_GATE],
     "别的对话的排队 / 补话提示也在这里冒一行 ⇒ 「排队 / 补话提示只记当前这条对话的」那条红"),
    ("E15", EVENTS,
     "        projectRevision: s.projectRevision + (pid === null || projectIsActive(pid) ? 1 : 0),\n"
     "        // `work_changed` 会改变",
     "        projectRevision: s.projectRevision + 1,\n"
     "        // `work_changed` 会改变",
     [T_PROJECT_GATE],
     "别的项目的事也推当前项目的详情 ⇒ 「项目级事件按这条对话挂的项目认」那条红"),
    ("E16", EVENTS,
     "        // `work_changed` 会改变「他手上正在做的事」,所以运行态也要刷\n"
     "        activityRevision: pid === null || projectIsActive(pid) ? s.activityRevision + 1 : s.activityRevision,\n",
     "        // `work_changed` 会改变「他手上正在做的事」,所以运行态也要刷\n"
     "        activityRevision: s.activityRevision + 1,\n",
     [T_PROJECT_GATE],
     "别的项目的事也推这一屏的运行态 ⇒ 「项目级事件按这条对话挂的项目认」那条红"),
    # ── 重连对账 ──
    ("E17", EVENTS,
     "    if (t.sessionId !== conversationId && !others.has(t.sessionId)) {\n",
     "    if (false) {\n",
     [T_RESYNC],
     "重连对账只看当前这条对话(别的对话里在飞的轮永远挂着「推演中」)⇒ 「各按各的运行态收掉过期的」那条红"),
    ("E18", EVENTS,
     "  if (runningAgentIds !== null) {\n",
     "  if (runningAgentIds === null) {\n",
     [T_RESYNC, "服务端说那一轮**不在跑**"],
     "读得到时反而不进对账 ⇒ 过期的轮收不掉(输入框死锁);读不到那一半另有 `staleTurnIds(…, null)` 兜着(两层,所以负样本照样绿)⇒ 红的是正样本那两条"),
    ("E19", EVENTS,
     "  if (conversationId !== null) void conv.loadConversation({ full: true });\n",
     "  if (conversationId !== null) void conv.loadConversation({ full: false });\n",
     [T_RESYNC],
     "重连之后只增量不整页(断线期间落库的行找不回来)⇒ 「各按各的运行态收掉过期的」那条红"),
    ("C18", STORE,
     "  const live = (await api.getProjectLive(target.projectId)).live;\n"
     "  if (live.runtime !== \"host\") return null;\n",
     "  const live = (await api.getProjectLive(target.projectId)).live;\n",
     [T_RESYNC_NULL],
     "项目的运行态没接上(`runtime !== host`)也当成「没人在跑」⇒ 「当前这条对话的运行态读不到」那条红"),
    ("C19", STORE,
     "    return live.runtime === \"host\" ? live.turns : null;\n",
     "    return live.turns;\n",
     [T_RESYNC_FREE],
     "没挂项目的对话:运行态读不到也交出一个空集(「读不到」被说成「没人在跑」⇒ 对账时把它在飞的轮全收掉)⇒ 「读不到同样一条都不清」那条红"),
    ("C20", STORE,
     "  if (target.projectId === null) {\n    const live = (await api.getConversationLive(target.id)).live;\n",
     "  if (true) {\n    const live = (await api.getConversationLive(target.id)).live;\n",
     [T_LIVE_PATH],
     "挂了项目的对话也去读它自己的读面(与服务端忙闩不是同一个键)⇒ 「挂了项目 ⇒ 问项目的 /live」那条红"),
    ("C21", STORE,
     "      // 迟到的响应不许覆盖已经换过的对话\n"
     "      if (get().conversationId !== conversationId) return null;\n",
     "      // 迟到的响应不许覆盖已经换过的对话\n"
     "      void 0;\n",
     [T_LIVE_LATE],
     "上一条对话的运行态盖到已经换过的这一条上 ⇒ 「晚到的运行态不许覆盖已经换过的对话」那条红"),
    # ── turnMayReachClient(这一段批 4 没动,原样保留)──
    ("D1", DATA,
     "  if (origin.source === \"broadcast\") return true;\n",
     "  if (origin.source === \"broadcast\") return false;\n",
     [T_MATRIX],
     "播报被判「不可能上屏」(收口即出表 ⇒ tell_client 的话丢失)⇒ 全组合矩阵那条红"),
    ("D2", DATA,
     "    if (turnIsWorkLog(turn)) return false;\n",
     "    if (turnIsWorkLog(turn) && false) return false;\n",
     [T_NEG],
     "行首 `[未播报]` 的工作记录不再一眼判掉(内部工作记录跟着落进流)。"
     "它只会让结果更宽,所以超集矩阵那抓不到它 —— 由「一眼判掉」那条抓"),
    ("D3", DATA,
     "    return todoKindReachesClient(origin.trigger.todoKind);\n",
     "    return true;\n",
     [T_NEG],
     "内部类别的待办回合也判「有可能」(纯内部的轮全落进流)⇒ 「纯内部的轮一眼判掉」那条红"),
]


# 判据被取代 / 等价变异的条目(纪律:不许静默删 —— 留在表里,输出里如实列出,汇总单列)。
RETIRED: dict[str, str] = {}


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
