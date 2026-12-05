#!/usr/bin/env python3
# 变异自检:.probe/mutation-bm-read-faces.py
# 批次「业务经理跨项目读面(1.1 → 1.2 改成全局窗口 + 预筛 + 游标)」的判据有没有真的咬合。
#
# 纪律同前:变异真的改写语句、断言那一行确实变了、红必须是 Failed Tests、
# 而且要**点名**是哪条测试变红。复原后逐字核对。
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TESTS = [
    "tests/platform/bm-read-faces.test.ts",
    "tests/web/bm-stream-surface.test.ts",
]
SESSIONS = "src/platform/storage/repo/sessions.ts"
VIEWS = "src/platform/transport/views.ts"
HTTP = "src/platform/transport/http.ts"

T_ORDER = "同一毫秒的几条按 id 二次排序"
T_PREFILTER = "预筛:内部待办叫醒的回合不进窗口"
T_SUPERSET = "预筛留下的是**超集**"
T_SURFACE = "服务端没交出来的每一行"
T_PAGE = "一页页往回翻"
T_CURSOR_SAME_MS = "同毫秒的现场"
T_CURSOR_HALF = "游标只给一半"
T_WINDOW = "最新 N 条说的是**这条合并时间线**"
T_MERGE = "两个项目 + 接待会话的消息归并成一条"
T_LABEL = "交付线的标签用交付物标题"
T_SPLIT = "每个项目一条;questions / 未确认工作项只含它自己的"
T_CLOSED = "落在 `closedProjectQuestions`"
T_ANSWERED = "已答复的提问(`answered`,塌缩事实的来源)也按项目分家"
T_WORKS_SPLIT = "工作项拆两份"
T_HTTP_MSGS = "/api/bm/messages:不传参数"
T_HTTP_PROJECT = "只看那个项目"
T_HTTP_ACTIONS = "/api/bm/actions:每个项目一条"
T_AFTER = "增量游标(afterAt / afterId):只取严格晚于那个坐标的"
T_AFTER_HUG = "增量游标的窗口贴着游标"
T_AFTER_RULES = "增量游标:同毫秒不漏不重"
T_AFTER_SCOPE = "增量游标同样只看那个项目"
T_HTTP_AFTER = "?afterAt=…&afterId=… :只取比它更新的"

MUTATIONS = [
    (
        "M1", SESSIONS,
        "       ORDER BY m.created_at ${order}, m.id ${order}\n       LIMIT ?`,",
        "       ORDER BY m.created_at ${order}\n       LIMIT ?`,",
        [T_ORDER],
        "同毫秒的第二键(id)去掉 ⇒ 次序跟着扫描顺序漂 ⇒ 「按 id 二次排序」那条红",
    ),
    (
        "M2", SESSIONS,
        '  const where = [`(${surface.join(" OR ")})`];\n',
        '  const where = ["1 = 1"];\n',
        [T_PREFILTER, T_SUPERSET],
        "预筛整个拿掉(内部推演回到窗口里)⇒ 预筛与超集两条红",
    ),
    (
        "M3", SESSIONS,
        '    "m.agent_id IS NULL",\n',
        "",
        [T_SURFACE],
        "预筛比前端判据更严(说话人为空的行被排除)⇒ 跨边界哨兵红",
    ),
    (
        "M4", SESSIONS,
        '    where.push("(m.created_at < ? OR (m.created_at = ? AND m.id < ?))");\n'
        "    params.push(q.beforeAt, q.beforeAt, q.beforeId);\n",
        '    where.push("1 = 1");\n',
        [T_PAGE, T_CURSOR_SAME_MS],
        "游标被无视(每一页都是第一页)⇒ 翻页两条红",
    ),
    (
        "M5", SESSIONS,
        "    .all(...params, q.limit + 1) as Array<\n",
        "    .all(...params, q.limit) as Array<\n",
        [T_WINDOW, T_PAGE],
        "不多取一条探底 ⇒ `more` 永远为假 ⇒ 窗口与翻页两条红",
    ),
    (
        "M6", SESSIONS,
        "  const more = fetched.length > q.limit;\n",
        "  const more = false;\n",
        [T_WINDOW],
        "`more` 写死为假(更早的翻不到)⇒ 窗口那条红",
    ),
    (
        "M7", VIEWS,
        "    projectName: r.projectId === null ? null : (projectNames.get(r.projectId) ?? null),\n",
        "    projectName: null,\n",
        [T_MERGE, T_HTTP_MSGS],
        "项目名不解析(每句都看不出说的是哪个项目)⇒ 归并与 HTTP 面两条红",
    ),
    (
        "M8", VIEWS,
        '    return getArtifact(db, s.deliverableArtifactId)?.title ?? "交付说明";\n',
        '    return "交付说明";\n',
        [T_LABEL],
        "交付线不查交付物标题 ⇒ 「标签用交付物标题」那条红",
    ),
    (
        "M9", VIEWS,
        "      questions: all.questions.filter((q) => q.projectId === p.id),\n",
        "      questions: all.questions,\n",
        [T_SPLIT],
        "待答提问不按项目分家(乙的问题显示在甲名下)⇒ 「只含它自己的」那条红",
    ),
    (
        "M10", VIEWS,
        "      closedProjectQuestions: all.closedProjectQuestions.filter((q) => q.projectId === p.id),\n",
        "      closedProjectQuestions: all.closedProjectQuestions,\n",
        [T_CLOSED],
        "收口项目的提问串到别的项目名下 ⇒ 「closedProjectQuestions」那条红",
    ),
    (
        "M11", VIEWS,
        "      answered: all.answered.filter((q) => q.projectId === p.id),\n",
        "      answered: all.answered,\n",
        [T_ANSWERED],
        "已答复提问(塌缩事实)串项目 ⇒ 「answered 也按项目分家」那条红",
    ),
    (
        "M12", VIEWS,
        "      if (w.confirmedAt == null) unconfirmedWorks.push(w);\n",
        "      if (w.confirmedAt != null) unconfirmedWorks.push(w);\n",
        [T_WORKS_SPLIT, T_SPLIT],
        "已确认 / 未确认分反了(确认开工那张卡列的是干完的活)⇒ 两条红",
    ),
    (
        "M13", SESSIONS,
        "  const backward = q.beforeAt !== null && q.beforeId !== null;\n",
        "  const backward = q.beforeAt !== null;\n",
        [T_CURSOR_HALF],
        "游标只给一半也当有效坐标(另一半是 NULL ⇒ 既不是第一页、也翻不出东西)⇒ 「游标只给一半」那条红",
    ),
    (
        "M14", SESSIONS,
        "  const page = forward ? fetched.slice(0, q.limit) : fetched.slice(0, q.limit).reverse();\n",
        "  const page = forward ? fetched.slice(0, q.limit) : fetched.slice(0, q.limit);\n",
        [T_MERGE],
        "交出去的是倒序(新的在前)⇒ 归并那条红",
    ),
    (
        "M15", HTTP,
        '      if (raw === undefined || raw.trim() === "") return fallback;\n',
        "      if (raw === undefined) return fallback;\n",
        [T_HTTP_MSGS],
        "空串不挡(`?limit=` ⇒ `Number(\"\")` 是 0 ⇒ 空窗口)⇒ HTTP 面那条红",
    ),
    (
        "M16", HTTP,
        "      limit: intParam(c.req.query(\"limit\"), BM_STREAM_PAGE),\n",
        '      limit: intParam(c.req.query("limit"), 0),\n',
        [T_HTTP_MSGS],
        "解析不了的值退回 0(「参数写错」显示成「一条消息都没有」)⇒ HTTP 面那条红",
    ),
    (
        "M17", HTTP,
        '      projectId: c.req.query("project") ?? null,\n',
        "      projectId: null,\n",
        [T_HTTP_PROJECT],
        "`?project=` 被无视(「只看这个项目」看到的是全部)⇒ HTTP 面那条红",
    ),
    (
        "M18", SESSIONS,
        '    where.push("(m.created_at > ? OR (m.created_at = ? AND m.id > ?))");\n'
        "    params.push(q.afterAt, q.afterAt, q.afterId);\n",
        '    where.push("1 = 1");\n',
        [T_AFTER, T_AFTER_SCOPE],
        "增量游标被无视(「手上最新那条之后」交出来的是全部)⇒ 增量两条红",
    ),
    (
        "M19", SESSIONS,
        '  const order = forward ? "ASC" : "DESC";\n',
        '  const order = "DESC";\n',
        [T_AFTER, T_AFTER_HUG],
        "往前取却仍按倒序取(窗口落到离游标最远的那一头、交出去的还是倒序)⇒ 增量两条红",
    ),
    (
        "M20", SESSIONS,
        "  const forward = !backward && q.afterAt !== null && q.afterId !== null;\n",
        "  const forward = q.afterAt !== null && q.afterId !== null;\n",
        [T_AFTER_RULES],
        "两个方向同时给时不再让往回翻优先(两段条件叠在一起 ⇒ 「往回翻优先」那条红)",
    ),
    (
        "M21", SESSIONS,
        "  const forward = !backward && q.afterAt !== null && q.afterId !== null;\n",
        "  const forward = !backward && q.afterAt !== null;\n",
        [T_AFTER_RULES, T_HTTP_AFTER],
        "增量游标只给一半也当有效坐标(另一半拿空串顶)⇒ 「只给一半」两条红",
    ),
    (
        "M22", HTTP,
        "      afterAt: Number.isFinite(afterAt) ? afterAt : null,\n",
        "      afterAt: null,\n",
        [T_HTTP_AFTER],
        "`?afterAt=` 被丢掉(成对的游标只剩一半 ⇒ 永远当第一页)⇒ HTTP 增量那条红",
    ),
    (
        "M23", HTTP,
        '      afterId: cursorHalf(c.req.query("afterId")),\n',
        '      afterId: c.req.query("afterId") ?? null,\n',
        [T_HTTP_AFTER],
        "游标 id 的空串不挡(`?afterAt=1700000000001&afterId=` 被当成坐标 (…, \"\") ⇒ 同毫秒的行错位)⇒ HTTP 增量那条红",
    ),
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
