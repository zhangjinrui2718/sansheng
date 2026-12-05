#!/usr/bin/env python3
# 变异自检:.probe/mutation-bm-read-faces.py
# 批次「业务经理跨项目读面(1.1)」的判据有没有真的咬合。
#
# 纪律同前:变异真的改写语句、断言那一行确实变了、红必须是 Failed Tests、
# 而且要**点名**是哪条测试变红。复原后逐字核对。
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TESTS = ["tests/platform/bm-read-faces.test.ts"]
VIEWS = "src/platform/transport/views.ts"
HTTP = "src/platform/transport/http.ts"

T_MERGE = "两个项目 + 接待会话的消息归并成一条"
T_ORDER = "同一毫秒的两条按 id 二次排序"
T_LIMIT = "limit 是**每条会话**各取最新 N 条"
T_LABEL = "交付线的标签用交付物标题"
T_SPLIT = "每个项目一条;questions / works 只含它自己的"
T_CLOSED = "落在 `closedProjectQuestions`"
T_ANSWERED = "已答复的提问(`answered`,塌缩事实的来源)也按项目分家"
T_HTTP_MSGS = "/api/bm/messages:不传 limit"
T_HTTP_ACTIONS = "/api/bm/actions:每个项目一条"

TAIL = "\n  return out;\n}\n\n/**\n * **跨项目的表态事实**"

MUTATIONS = [
    (
        "M1", VIEWS,
        "  for (const s of [...listSessions(db, null), ...listAllSessions(db)]) {",
        "  for (const s of listAllSessions(db)) {",
        [T_MERGE],
        "接待会话被丢掉(立项前那段对话静默消失)⇒ 「归并成一条」那条红",
    ),
    (
        "M2", VIEWS,
        "  out.sort((a, b) => a.createdAt - b.createdAt || compareId(a.id, b.id));" + TAIL,
        "  out.sort((a, b) => a.createdAt - b.createdAt);" + TAIL,
        [T_ORDER],
        "同毫秒的第二键(id)去掉 ⇒ 顺序跟着迭代顺序漂 ⇒ 「按 id 二次排序」那条红",
    ),
    (
        "M3", VIEWS,
        TAIL,
        "\n  return out.slice(-perSession);\n}\n\n/**\n * **跨项目的表态事实**",
        [T_LIMIT, T_HTTP_MSGS],
        "limit 变成「全体最新 N 条」(吵的那条线把别的项目挤出窗口)⇒ ★ 那条与 HTTP 面都红",
    ),
    (
        "M4", VIEWS,
        "    const projectName = s.projectId === null ? null : (projectNames.get(s.projectId) ?? null);",
        "    const projectName: string | null = null;",
        [T_MERGE],
        "项目名不解析(每句都看不出说的是哪个项目)⇒ 「归并成一条」那条红",
    ),
    (
        "M5", VIEWS,
        '    return getArtifact(db, s.deliverableArtifactId)?.title ?? "交付说明";',
        '    return "交付说明";',
        [T_LABEL],
        "交付线不查交付物标题 ⇒ 「标签用交付物标题」那条红",
    ),
    (
        "M6", VIEWS,
        "      questions: all.questions.filter((q) => q.projectId === p.id),",
        "      questions: all.questions,",
        [T_SPLIT],
        "待答提问不按项目分家(乙的问题显示在甲名下)⇒ 「只含它自己的」那条红",
    ),
    (
        "M7", VIEWS,
        "      closedProjectQuestions: all.closedProjectQuestions.filter((q) => q.projectId === p.id),",
        "      closedProjectQuestions: all.closedProjectQuestions,",
        [T_CLOSED],
        "收口项目的提问串到别的项目名下 ⇒ 「closedProjectQuestions」那条红",
    ),
    (
        "M8", VIEWS,
        "      answered: all.answered.filter((q) => q.projectId === p.id),",
        "      answered: all.answered,",
        [T_ANSWERED],
        "已答复提问(塌缩事实)串项目 ⇒ 「answered 也按项目分家」那条红",
    ),
    (
        "M9", VIEWS,
        "      unconfirmedCount: detail.counts.unconfirmedWorks,",
        "      unconfirmedCount: 0,",
        [T_SPLIT, T_HTTP_ACTIONS],
        "未确认计数写死 0(计划卡永远不出现)⇒ 视图与 HTTP 面两条红",
    ),
    (
        "M10", HTTP,
        '    const limit = limitRaw === undefined || limitRaw.trim() === "" ? Number.NaN : Number(limitRaw);',
        "    const limit = limitRaw === undefined ? Number.NaN : Number(limitRaw);",
        [T_HTTP_MSGS],
        "空串不挡(`?limit=` ⇒ `Number(\"\")` 是 0 ⇒ 空列表)⇒ HTTP 面那条红",
    ),
    (
        "M11", HTTP,
        "    return c.json({ messages: listClientFacingMessages(db, Number.isFinite(limit) ? limit : 200) });",
        "    return c.json({ messages: listClientFacingMessages(db, Number.isFinite(limit) ? limit : 0) });",
        [T_HTTP_MSGS],
        "解析不了的值退回 0(「参数写错」显示成「一条消息都没有」)⇒ HTTP 面那条红",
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
