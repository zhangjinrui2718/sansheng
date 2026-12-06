#!/usr/bin/env python3
# 变异自检:.probe/mutation-conversation-store.py
# 领域模型重构批 4(2026-12-06)—— 「对话域 store 的**动作**」与「新对话草稿那条路」的判据有没有真的咬合。
#
# 纪律同前:变异真的改写语句、断言那一行确实变了、红必须是 Failed Tests、
# 而且要**点名**是哪条测试变红。复原后逐字核对。
#
# 被盯的两处:
#   · web/src/stores/conversations.ts —— 标已读 / 归档 / 历史列表 / 换一条对话 / 发送与中断的闸 / sessionOfEvent
#   · web/src/stores/events.ts        —— 草稿落成 / 立项之后的那句解释
# 消息怎么合、怎么取回、怎么收口在 .probe/mutation-conversation-stream.py;
# 页面那一半在 .probe/mutation-conversation-page.py。
#
# ⚠️ 这一批的判据在旧形态下**不存在**(那时「当前」是一个项目指针、一条流里什么都有),
# 所以没有前身脚本 —— 每一条都是新模型带来的:说话对象只有「此刻打开的那条对话」。
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TESTS = [
    "tests/web/conversation-store.test.ts",
    "tests/web/conversation-draft.test.ts",
    "tests/web/context-pointer-hygiene.test.ts",
]
STORE = "web/src/stores/conversations.ts"
EVENTS = "web/src/stores/events.ts"

T_SESSION = "缺了 / 空串 ⇒ 抛"
T_SWITCH = "切走再切回"
T_META_LIST = "坐标先按历史里那一行算"
T_SWITCH_CLEAR = "换一条 ⇒ 上一条的提示"
T_READ_ZERO = "有未读 ⇒ 本地那一行立刻清零"
T_READ_NONE = "没有未读 / 历史里没有这一行"
T_META_SYNC = "列表回来了"
T_LIST_FAIL = "读失败 ⇒ 手上那一份照常显示"
T_LIST_OVERLAP = "两次重拉交叠"
T_ARCHIVE_OK = "归档成功 ⇒ 历史重拉"
T_ARCHIVE_FAIL = "没归档成 ⇒ 不装成功"
T_UNDECIDED = "首屏还没决定打开哪一条"
T_DRAFT_TWICE = "第一句在路上时再发一句 ⇒ 拒"
T_DRAFT_ADOPT = "地址跟上之后由 App 调 acknowledgeDraftAdopted"
T_DRAFT_LATE = "回执超时**之后**回显才到"
T_DRAFT_TTL = "草稿的回执超时 ⇒ 草稿重新可发"
T_DRAFT_FIRST = "回显到了 ⇒ 那句话出现,对话 id 用回显带来的那个"
T_SEND_NULL = "发出去的 conversationId 是 null"
T_SEND_SHAPE = "发出去的是 `conversationId: null`"
T_INTERRUPT = "中断指令同样只带对话 id"
T_OPENED_SAME = "没挂项目的对话里立项"
T_OPENED_OTHER = "又立了一个 ⇒ 不拽走"
T_NOTICE_CLEAR = "换一条对话 ⇒ 上一条的解释不跟着走"
T_NOTICE_SEND = "发消息后提示消失"
T_OTHER_ECHO = "回显说的是**别的对话**里的一句话"
T_DRAFT_TIMER = "草稿落成之后回执计时器停了"

MUTATIONS = [
    # ── 事件属于哪条对话 ──
    ("S1", STORE,
     "  if (typeof e.sessionId === \"string\" && e.sessionId !== \"\") return e.sessionId;\n",
     "  if (typeof e.sessionId === \"string\") return e.sessionId;\n",
     [T_SESSION],
     "空串也被当成一条对话的 id(于是所有漏填空串的事件被当成同一条对话的)⇒ 「缺了 / 空串 ⇒ 抛」那条红"),
    # ── 换一条对话 ──
    ("S2", STORE,
     "      status: liveCount > 0 ? \"streaming\" : \"idle\",\n",
     "      status: \"idle\",\n",
     [T_SWITCH],
     "切回来时不看那条对话有没有在飞的轮(正在回答的那一轮显示成空闲)⇒ 「切走再切回」那条红"),
    ("S3", STORE,
     "      : inFlightTurns(cur).filter((t) => t.sessionId === id).length;\n",
     "      : inFlightTurns(cur).length;\n",
     [T_SWITCH],
     "数的是**所有**对话的在飞轮(切到一条没有在跑的对话也显示「在回答」)⇒ 「切走再切回」那条红"),
    ("S4", STORE,
     "    const same = cur.conversationId === id && (id !== null || cur.draft);\n",
     "    const same = false;\n",
     [T_SWITCH_CLEAR],
     "同一条再打开也当成换了一条(手上那一份被清掉重取)⇒ 「同一条再打开 ⇒ 手上那一份留着」那条红"),
    ("S5", STORE,
     "              : (fromList === undefined ? null : metaOf(fromList)),\n",
     "              : null,\n",
     [T_META_LIST],
     "坐标不按历史那一行先算(消息读面回来之前这一条没有坐标)⇒ 「坐标先按历史里那一行算」那条红"),
    ("S6", STORE,
     "  return id === null ? [] : inFlightTurns(s).filter((t) => t.sessionId === id);\n",
     "  return id === null ? [] : inFlightTurns(s);\n",
     [T_SWITCH],
     "「当前这条对话的在飞轮」不按对话筛(别的对话的轮也渲染进这一条)⇒ 「切走再切回」那条红"),
    ("S7", STORE,
     "            contextNotice: null,\n            error: null,\n            queuedNote: null,\n",
     "            contextNotice: get().contextNotice,\n            error: null,\n            queuedNote: null,\n",
     [T_NOTICE_CLEAR, T_SWITCH_CLEAR],
     "换一条对话时上一条的那句解释跟着过来 ⇒ 「换一条对话 ⇒ 上一条的解释不跟着走」红"),
    ("S8", STORE,
     "    // 提示已经显示过了,用户开始说话 ⇒ 它不该一直挂着。\n    set({ contextNotice: null });\n",
     "    // 提示已经显示过了,用户开始说话 ⇒ 它不该一直挂着。\n    void 0;\n",
     [T_NOTICE_SEND],
     "发消息之后那句解释还挂着 ⇒ 「发消息后提示消失」那条红"),
    # ── 标已读 ──
    ("S9", STORE,
     "    if (row === undefined || row.unread === 0) return;\n",
     "    if (row === undefined) return;\n",
     [T_READ_NONE],
     "没有未读也发请求(每一次回合收口都会走到这里)⇒ 「没有未读 ⇒ 不发请求」那条红"),
    ("S10", STORE,
     "      conversations: s.conversations.map((c) => (c.id === conversationId ? { ...c, unread: 0 } : c)),\n",
     "      conversations: s.conversations,\n",
     [T_READ_ZERO],
     "本地那一行不先清零(列表上的「没看过」要等一个往返)⇒ 「本地那一行立刻清零」那条红"),
    # ── 历史列表 ──
    ("S11", STORE,
     "          meta: row === undefined ? s.meta : metaOf(row),\n",
     "          meta: s.meta,\n",
     [T_META_SYNC],
     "列表回来了也不以它为准(立项之后类别一直是旧的)⇒ 「列表回来了 ⇒ 坐标以它为准」那条红"),
    ("S12", STORE,
     "      set({ conversationsLoading: false, conversationsError: errorMessage(e) });\n",
     "      set({ conversationsLoading: false, conversationsError: null });\n",
     [T_LIST_FAIL],
     "读失败不记那一句(「读不到」被说成「没有」)⇒ 「读失败 ⇒ 只记一句失败」那条红"),
    ("S13", STORE,
     "      const list = await api.listConversations({ includeArchived: true });\n"
     "      if (seq !== listReqSeq) return;\n",
     "      const list = await api.listConversations({ includeArchived: true });\n",
     [T_LIST_OVERLAP],
     "晚到的旧那一份照样写盘 ⇒ 「两次重拉交叠」那条红"),
    # ── 归档 / 取回 ──
    ("S14", STORE,
     "      set((s) => ({ conversationsRevision: s.conversationsRevision + 1 }));\n"
     "      void get().loadConversations();\n",
     "      void get().loadConversations();\n",
     [T_ARCHIVE_OK],
     "归档成功不推历史重拉(那一行留在原处)⇒ 「归档成功 ⇒ 历史重拉」那条红"),
    ("S15", STORE,
     "      set({ error: { code: \"archive_failed\", message: errorMessage(e) } });\n",
     "      set({ error: null });\n",
     [T_ARCHIVE_FAIL],
     "归档没成也不说(点了没反应)⇒ 「没归档成 ⇒ 不装成功」那条红"),
    # ── 发送与中断的闸 ──
    ("S16", STORE,
     "    if (conversationId === null && !draft) return false;\n",
     "    void 0;\n",
     [T_UNDECIDED],
     "首屏还没决定打开哪一条也发(发进 void)⇒ 「首屏还没决定打开哪一条」那条红"),
    ("S17", STORE,
     "    if (!socket || conversationId === null) return false;\n",
     "    if (!socket) return false;\n",
     [T_INTERRUPT],
     "新对话草稿里也发中断(没有可停的东西)⇒ 「新对话草稿里没有可停的东西 ⇒ 不发」那条红"),
    ("S18", STORE,
     "    const delivered = socket.send({ type: \"send\", conversationId, content: text });\n",
     "    const delivered = socket.send({ type: \"send\", conversationId: conversationId ?? \"\", content: text });\n",
     [T_SEND_NULL, T_SEND_SHAPE],
     "草稿那一句不带 `null` 而带一个空串(服务端不会跟着这句话建行)⇒ 「发出去的 conversationId 是 null」红"),
    ("S19", STORE,
     "    const delivered = socket.send({ type: \"interrupt\", conversationId, channel: \"client\" });\n",
     "    const delivered = socket.send({ type: \"interrupt\", conversationId } as never);\n",
     [T_INTERRUPT],
     "中断指令丢了范围(到了服务端会停全部)⇒ 「中断指令同样只带对话 id」那条红"),
    # ── 草稿那条路 ──
    ("S20", STORE,
     "      set({ awaitingId: true });\n",
     "      void 0;\n",
     [T_DRAFT_TWICE],
     "草稿第一句在路上时不锁(再发一句 `null` 会被服务端当成再新开一条)⇒ 「第一句在路上时再发一句 ⇒ 拒」红"),
    ("S21", STORE,
     "        awaitingId: false,\n        error: s.error ?? {\n",
     "        awaitingId: true,\n        error: s.error ?? {\n",
     [T_DRAFT_TTL],
     "回执超时之后草稿还锁着(人一直卡在这儿)⇒ 「草稿的回执超时 ⇒ 草稿重新可发」那条红"),
    ("S22", EVENTS,
     "            draftAdoptedId: session,\n",
     "            draftAdoptedId: null,\n",
     [T_DRAFT_ADOPT, T_DRAFT_FIRST],
     "草稿落成不记那一位(地址永远跟不上来)⇒ 「地址跟上之后…」「对话 id 用回显带来的那个」红"),
    ("S23", EVENTS,
     "        if (s.awaitingId && s.conversationId === null) {\n          clearDraftReceipt();\n",
     "        if (s.conversationId === null) {\n          clearDraftReceipt();\n",
     [T_DRAFT_LATE],
     "回执超时之后才到的回显也把草稿拽过去(人可能已经重发 / 换了地方)⇒ 「回执超时之后回显才到」那条红"),
    ("S24", EVENTS,
     "          useConversationsStore.setState({\n            conversationId: session,\n            draft: false,\n",
     "          useConversationsStore.setState({\n            conversationId: null,\n            draft: false,\n",
     [T_DRAFT_FIRST],
     "草稿落成后打开的不是服务端建的那一条(第二句又带着 `null` 发出去)⇒ 「对话 id 用回显带来的那个」红"),
    # ── 立项之后 ──
    ("S25", EVENTS,
     "      if (st.conversationId !== null && e.conversationId === st.conversationId) {\n",
     "      if (st.conversationId !== null) {\n",
     [T_OPENED_OTHER],
     "在别的对话里立了项也当成「这条对话自己变成了项目对话」(把当前这条的坐标改成新项目)⇒ 「又立了一个 ⇒ 不拽走」红"),
    ("S26", EVENTS,
     "          contextNotice: { text: `已立项「${e.name}」—— 这段对话从现在起是这个项目的对话。`, conversationId: null },\n",
     "          contextNotice: null,\n",
     [T_OPENED_SAME],
     "这条对话变成了项目对话却不解释(静默换掉界面 —— 2026-10-06 那起「没人回应」的来源)⇒ 「没挂项目的对话里立项」红"),
    # ── 别的对话的回显 / 草稿落成后的计时器 ──
    ("S27", EVENTS,
     "          bumpConversations();\n          return;\n        }\n        // ⚠️ **必须记住这个 id 再处理正文**",
     "          bumpConversations();\n        }\n        // ⚠️ **必须记住这个 id 再处理正文**",
     [T_OTHER_ECHO],
     "别的对话里那句回显不返回,接着当成本对话的(把这一条的乐观轮改成别的对话的)⇒ 「回显说的是别的对话里的一句话」那条红"),
    ("S28", EVENTS,
     "          clearDraftReceipt();\n",
     "          void 0;\n",
     [T_DRAFT_TIMER],
     "草稿落成之后回执计时器没停(15 秒后冒出一句「可能没发出去」)⇒ 「草稿落成之后回执计时器停了」那条红"),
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
