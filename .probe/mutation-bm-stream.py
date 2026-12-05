#!/usr/bin/env python3
# 变异自检:.probe/mutation-bm-stream.py
# 批次「业务经理跨项目的那条流(1.2 · store 这一半)」的判据有没有真的咬合。
#
# 纪律同前:变异真的改写语句、断言那一行确实变了、红必须是 Failed Tests、
# 而且要**点名**是哪条测试变红。复原后逐字核对。
#
# 被盯的两处:
#   · web/src/stores/chat.ts   —— 两层怎么合、第一页 / 增量、回执、收口、翻页、重连对账
#   · web/src/lib/data.ts      —— turnMayReachClient(channelOf 的超集)
# 服务端那一半(预筛 / 两个方向的游标)在 .probe/mutation-bm-read-faces.py。
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TESTS = ["tests/web/bm-stream.test.ts"]
STORE = "web/src/stores/chat.ts"
DATA = "web/src/lib/data.ts"

T_MERGE = "按 id 归并:incoming 覆盖同一条"
T_ORDER = "本地轮排在已落库那些之后"
T_OPT = "乐观轮永远不丢"
T_PRUNE = "增量全覆盖:请求发出之前就收口"
T_SCOPE = "不是全覆盖(只取最新一页"
T_MAIN = "mainSessionIdOf:某个项目的主对话"
T_FIRST = "第一次是最新一页"
T_INCREMENTAL = "第二次起是增量"
T_LOOP = "增量攒得比一页还多"
T_OVERLAP = "两次重取交叠"
T_RESET = "reset 之后手上什么都没有"
T_OLDER = "加载更早:游标是"
T_ECHO = "乐观上屏的是本地轮(排在最后)"
T_ECHO_DUP = "增量取回抢在回显前面把那一句带回来了"
T_TTL = "回执超时:过了 TTL 回显还没到"
T_TTL_DONE = "回执到过之后再过 TTL"
T_FLUSH = "只有**可能上甲方通道**的轮落进流"
T_FLUSH_DUP = "收口时流里已经有同一条 id"
T_UNKNOWN_LINE = "一条没见过的线开始说话"
T_OPENED = "立项:接待的消息被搬进了新项目"
T_RESYNC = "重连对账:说话对象那个上下文"
T_RESYNC_NULL = "说话对象那个上下文的运行态读不到"
T_MATRIX = "channelOf 判 client 的每一轮"
T_NEG = "纯内部的轮一眼判掉"

MUTATIONS = [
    # ── mergeStreamTurns ──
    ("S1", STORE,
     "    if (incomingIds.has(t.id)) return false;\n",
     "    if (incomingIds.has(t.id)) return true;\n",
     [T_MERGE],
     "同一条 id 不用 incoming 覆盖(两条同 id 并存)⇒ 「按 id 归并」那条红"),
    ("S2", STORE,
     "    if (coverage === undefined || t.localAt === undefined || t.optimistic === true) return true;\n",
     "    if (coverage === undefined || t.localAt === undefined) return true;\n",
     [T_OPT],
     "乐观轮也按「请求发出前就收口」丢 ⇒ 「乐观轮永远不丢」那条红"),
    ("S3", STORE,
     "    return !(coverage.exhaustive && inScope && t.localAt <= coverage.issuedAt);\n",
     "    return !(coverage.exhaustive && inScope && t.localAt < coverage.issuedAt);\n",
     [T_PRUNE],
     "恰好在请求发出那一毫秒收口的轮不丢(落库其实早于快照)⇒ 「增量全覆盖」那条红"),
    ("S4", STORE,
     "    return !(coverage.exhaustive && inScope && t.localAt <= coverage.issuedAt);\n",
     "    return !(coverage.exhaustive && t.localAt <= coverage.issuedAt);\n",
     [T_SCOPE],
     "不看这一页覆盖哪个项目(过滤之下把别的项目的本地轮也丢了)⇒ 「范围外的项目也不丢」那条红"),
    ("S5", STORE,
     "  return layerOf(a) - layerOf(b) || byStartedAt(a, b);\n",
     "  return byStartedAt(a, b);\n",
     [T_ORDER],
     "两层按时间混排(浏览器时钟慢的那句被排进历史中间)⇒ 「本地轮排在已落库那些之后」那条红"),
    ("S6", STORE,
     '    if (m.projectId === projectId && m.kind === "project") return sessionId;\n',
     "    if (m.projectId === projectId) return sessionId;\n",
     [T_MAIN],
     "不认线种类(把交付线当成主对话)⇒ mainSessionIdOf 那条红"),
    # ── 取回 ──
    ("S7", STORE,
     "            oldest: first === undefined ? s.stream.oldest : cursorOf(first),\n",
     "            oldest: s.stream.oldest,\n",
     [T_FIRST],
     "最旧那一端的游标永远不落地(「加载更早」没有起点)⇒ 「第一次是最新一页」那条红"),
    ("S8", STORE,
     "      newest: edge === \"older\" || last === undefined ? s.stream.newest : cursorOf(last),\n",
     "      newest: last === undefined ? s.stream.newest : cursorOf(last),\n",
     [T_OLDER],
     "往回翻的一页把「最新」游标也拖回去(之后增量从错的地方起)⇒ 「加载更早」那条红"),
    ("S9", STORE,
     "    const full = opts?.full === true || filterChanged || held.newest === null;\n",
     "    const full = true;\n",
     [T_INCREMENTAL],
     "每次都重取第一页(没有增量这回事)⇒ 「第二次起是增量」那条红"),
    ("S10", STORE,
     "            exhaustive: !full && r.more !== true,\n",
     "            exhaustive: !full,\n",
     [T_LOOP],
     "那一页之后还有更新的也当成全覆盖(本地轮被提前丢掉)⇒ 「增量攒得比一页还多」那条红"),
    ("S11", STORE,
     "        // 期间又发了一次重取 ⇒ 那一份数据更新,这一份作废;换了过滤同理。\n"
     "        if (seq !== streamReqSeq || get().stream.filterProjectId !== projectId) return;\n",
     "        // 期间又发了一次重取 ⇒ 那一份数据更新,这一份作废;换了过滤同理。\n"
     "        void seq;\n",
     [T_OVERLAP],
     "晚到的旧响应照样写盘 ⇒ 「两次重取交叠」那条红"),
    ("S12", STORE,
     "    if (st.loadingMore || !st.more || before === null) return;\n",
     "    if (st.loadingMore) return;\n",
     [T_OLDER],
     "翻到头了还接着发请求 ⇒ 「加载更早」那条红"),
    ("S13", STORE,
     "      turns: [],\n      sessionMeta: {},\n      stream: INITIAL_STREAM,\n      inFlight: {},\n",
     "      turns: [],\n      sessionMeta: {},\n      inFlight: {},\n",
     [T_RESET],
     "reset 不归零取数状态(带着旧游标去增量,手上却什么都没有)⇒ 「reset 之后」那条红"),
    # ── 回执 ──
    ("S14", STORE,
     "        optimistic: true,\n        localAt: Date.now(),\n",
     "        optimistic: true,\n",
     [T_ECHO],
     "乐观轮不标成「本地轮」(会被增量取回当成已落库的丢掉)⇒ 回显那条红"),
    ("S15", STORE,
     "                  : mergeStreamTurns(\n"
     "                      [{ ...pending, id: e.messageId, sessionId: e.sessionId, optimistic: undefined }], rest,\n"
     "                    ),\n",
     "                  : rest,\n",
     [T_ECHO],
     "回显到了只去掉乐观轮、不换成真 id(那句话凭空消失)⇒ 回显那条红"),
    ("S16", STORE,
     "                turns: rest.some((t) => t.id === e.messageId)\n",
     "                turns: false\n",
     [T_ECHO_DUP],
     "流里已有真 id 时还再挂一条(同一句出现两遍)⇒ 「增量取回抢在回显前面」那条红"),
    ("S17", STORE,
     "      armReceiptTimer(localId);\n",
     "      void localId;\n",
     [T_TTL],
     "不起回执超时(回执丢了的那句永远挂在流里)⇒ 「回执超时」那条红"),
    ("S18", STORE,
     "              clearReceiptTimer(pending.id);\n",
     "              void 0;\n",
     [T_TTL_DONE],
     "回显到了不清回执超时(到点时撤不掉东西,却报一句「可能没发出去」)⇒ 「回执到过之后再过 TTL」那条红"),
    # ── 收口 ──
    ("S19", STORE,
     "            .filter((t) => turnMayReachClient(t) && !s.turns.some((x) => x.id === t.id))\n",
     "            .filter(() => true)\n",
     [T_FLUSH, T_FLUSH_DUP],
     "收口时什么轮都落进流(内部回合、重复的那条)⇒ 收口两条红"),
    ("S20", STORE,
     "          turnMayReachClient(turn) && get().sessionMeta[e.sessionId] === undefined &&\n",
     "          get().sessionMeta[e.sessionId] === undefined &&\n",
     [T_UNKNOWN_LINE],
     "纯内部的线开始说话也去重取(每个内部回合一次白请求)⇒ 「纯内部的线不触发」那条红"),
    # ── 立项 / 重连 ──
    ("S21", STORE,
     "        // 它们的坐标已经不对。增量取回只看「比最新那条更新的」,看不见这种改动 ⇒ 整页重取。\n"
     "        void get().loadBmStream(get().stream.filterProjectId, { full: true });\n",
     "        // 它们的坐标已经不对。增量取回只看「比最新那条更新的」,看不见这种改动 ⇒ 整页重取。\n"
     "        void get().loadBmStream(get().stream.filterProjectId, { full: false });\n",
     [T_OPENED],
     "立项之后只增量(被搬进新项目的那些行坐标一直是旧的)⇒ 「立项」那条红"),
    ("S22", STORE,
     "    const others = [...new Set(inFlightOrder.map((id) => inFlight[id]?.projectId))].filter(\n",
     "    const others: Array<string | null> = [null].filter(\n",
     [T_RESYNC],
     "重连对账只看说话对象那个上下文(别的项目里在飞的轮永远挂着「推演中」)⇒ 「重连对账」那条红"),
    ("S23", STORE,
     "    if (runningAgentIds !== null) {\n",
     "    if (runningAgentIds === null) {\n",
     [T_RESYNC],
     "读得到时反而不进对账(说话对象那个上下文的过期轮收不掉)⇒ 「重连对账」那条红。"
     "读不到的那一半另有 `staleTurnIds` 自己的 null 判据兜着,所以这条不指望它红"),
    ("S24", STORE,
     "    // ③ 整页重取那条流:断线期间落库的行、以及被改过坐标的行(立项时从接待搬进项目的)。\n"
     "    void get().loadBmStream(get().stream.filterProjectId, { full: true });\n",
     "    // ③ 整页重取那条流:断线期间落库的行、以及被改过坐标的行(立项时从接待搬进项目的)。\n"
     "    void get().loadBmStream(get().stream.filterProjectId, { full: false });\n",
     [T_RESYNC],
     "重连之后只增量不整页(被改过坐标的行找不回来)⇒ 「重连对账」那条红"),
    ("S25", STORE,
     '  if (live.runtime !== "host") return null;\n',
     "  void live.runtime;\n",
     [T_RESYNC_NULL],
     "运行态没接上(`runtime !== host`)也当成「没人在跑」(把读不到说成空闲)⇒ 「读不到 ⇒ 一条都不清」那条红"),
    # ── turnMayReachClient ──
    ("S26", DATA,
     '  if (origin.source === "broadcast") return true;\n',
     '  if (origin.source === "broadcast") return false;\n',
     [T_MATRIX],
     "播报被判「不可能上屏」(收口即出表 ⇒ tell_client 的话丢失)⇒ 全组合矩阵那条红"),
    ("S27", DATA,
     "    if (turnIsWorkLog(turn)) return false;\n",
     "    if (turnIsWorkLog(turn) && false) return false;\n",
     [T_NEG],
     "行首 `[未播报]` 的工作记录不再一眼判掉(内部工作记录跟着落进流)。"
     "它只会让结果更宽,所以超集矩阵那抓不到它 —— 由「一眼判掉」那条抓"),
    ("S28", DATA,
     "    return todoKindReachesClient(origin.trigger.todoKind);\n",
     "    return true;\n",
     [T_NEG],
     "内部类别的待办回合也判「有可能」(纯内部的轮全落进流)⇒ 「纯内部的轮一眼判掉」那条红"),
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
            if f.read_text(encoding="utf-8") == src:
                results.append((num, False, "写盘后读回仍是原文 —— 写盘失败"))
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
