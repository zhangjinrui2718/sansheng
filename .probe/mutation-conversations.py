#!/usr/bin/env python3
# 变异自检:.probe/mutation-conversations.py
# 批次「对话成为一等实体(领域模型重构批 2 · migration 043)」的判据有没有真的咬合。
#
# 纪律同前(.probe/mutation-bm-page.py):变异真的改写语句、断言那一行确实变了、
# 红必须是 Failed Tests,而且要**点名**是哪条测试变红。复原后逐字核对。
#
# ⚠️ 运行期间不许改源码 / 测试,也不许同时跑别的变异脚本(它们会把对方的改坏内容复原回去)。
#
# 被盯的几处:
#   · migrations/043_conversations.sql           —— 逐表相等 / 动态外键扫描 / 存量映射 / 约束 / 索引
#   · src/platform/storage/repo/conversations.ts —— 列表数哪些行、怎么排、未读、归档、立项转换
#   · src/platform/storage/repo/sessions.ts      —— 类别缺省与闭集、按对话筛
#   · src/platform/transport/views.ts            —— 标题兜底、预览、conversationId
#   · src/platform/transport/http.ts             —— 四条端点的状态码与开关
#   · src/platform/transport/hub.ts              —— 项目对话按 kind 认
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TESTS = [
    "tests/platform/conversations.test.ts",
    "tests/platform/session-threads.test.ts",
    "tests/platform/main-session-routing.test.ts",
    "tests/platform/deliverable-session.test.ts",
    "tests/platform/project-sessions-http.test.ts",
    "tests/platform/collab.test.ts",
]

SQL = "migrations/043_conversations.sql"
C = "src/platform/storage/repo/conversations.ts"
S = "src/platform/storage/repo/sessions.ts"
V = "src/platform/transport/views.ts"
H = "src/platform/transport/http.ts"
B = "src/platform/transport/hub.ts"

# ── 点名用的测试标题(子串)──
W_COUNT = "★ 每一张表的行数迁移前后相等"
W_FK = "外键扫描是动态的"
W_MAP = "★ 存量行逐条映射"
W_COLS = "除类别之外一列不改"
W_IDX = "索引:009 那个原样重建"
W_CONS = "约束:项目对话每项目恰一条"
W_INSERT = "insertSession:类别缺省按"
W_TOROW = "toSessionRow:没有新列的旧现场"
W_CREATE = "createConversation:一条没挂项目的对话"
W_SORT = "★ 排序按「最新一条可能上甲方屏的消息」"
W_UNREAD = "★ 未读 = 比已读时刻新的"
W_ARCHLIST = "归档的缺省不列"
W_READ = "markConversationRead:已读时刻只往前走"
W_PCOF = "projectConversationOf:只认项目对话"
W_ATTACH = "★ 只改两列(类别、挂在哪)"
W_ATTACH_GUARD = "三种前置条件都响亮失败"
W_HLIST = "★ 列表:按最新一条排序"
W_PREVIEW = "预览只做排版整理"
W_HMSG = "★ 单条对话的消息:只给这一条的"
W_HREAD = "★ 标已读:未读归零"
W_HARCH = "★ 归档 / 取消归档:改的是 archived_at"
W_HBAD = "PATCH 的坏请求"
W_HEMPTY = "一条消息都没有的对话不在列表里"
W_HPROJ = "★ GET /api/projects:每个项目带它项目对话的 id"
W_DELIV_ROW = "建出来的行:`channel='client'`"
W_MAIN_PICK = "项目里已有交付对话 + 甲方另开的线时"
W_MAIN_LAZY = "没有项目对话时惰性建一条"

MUTATIONS = [
    # ── migrations/043:存量映射 ──
    ("M1", SQL,
     "WHEN b.deliverable_artifact_id IS NOT NULL THEN 'delivery'",
     "WHEN 1 = 0 THEN 'delivery'",
     [W_MAP],
     "带交付物的不先判 ⇒ 024 之前的交付线(kind='main')被**静默降级**成另开的线:迁移不报任何错、逐表相等也看不出来,只有逐 id 的映射看得见"),
    ("M2", SQL,
     "WHEN b.kind = 'thread' THEN 'open'",
     "WHEN b.kind = 'thread' THEN 'project'",
     [W_MAP, W_COUNT],
     "另开的线被判成项目对话 ⇒ 与真正的项目对话相撞"),
    ("M3", SQL,
     "              AND o.kind = 'main'\n",
     "              AND 1 = 0\n",
     [W_MAP, W_COUNT],
     "「同一个项目多条 main,早的才是项目对话」那条分支失效 ⇒ 后一条也成项目对话,相撞"),
    ("M4", SQL,
     "AND o.id < b.id",
     "AND o.id > b.id",
     [W_MAP],
     "created_at 相同时的决胜写反 ⇒ 是项目对话的换成了另一条(与写入顺序无关这条判据破了)"),
    ("M8", SQL,
     "WHEN b.project_id IS NULL THEN 'open'",
     "WHEN b.project_id IS NULL THEN 'delivery'",
     [W_MAP],
     "没挂项目的存量对话被归错类"),
    ("M9", SQL,
     "       (SELECT MAX(m.created_at) FROM session_messages_b043 m WHERE m.session_id = b.id),",
     "       NULL,",
     [W_COLS],
     "已读时刻不回填 ⇒ 升级后全部旧对话点成未读"),
    # ── migrations/043:备份与灌回 ──
    ("M10", SQL,
     "FROM session_messages_b043;",
     "FROM session_messages_b043 WHERE 1 = 0;",
     [W_COUNT],
     "消息灌回时一条不带 ⇒ 本夹具的排队账指着消息,迁移撞外键失败;库里没有排队账时会静默通过,只剩逐表相等那条看得见"),
    ("M12", SQL,
     "DROP TABLE session_messages_b043;",
     "-- 变异:不删中转表",
     [W_COUNT],
     "中转表残留"),
    # ── migrations/043:约束与索引 ──
    ("M5", SQL,
     "CREATE UNIQUE INDEX idx_session_project_conversation\n  ON project_sessions(project_id) WHERE kind = 'project';",
     "-- 变异:不建「项目对话每项目恰一条」",
     [W_IDX, W_CONS],
     "「项目对话每项目恰一条」没有 schema 兜底 ⇒ 第二条项目对话进得去"),
    ("M6", SQL,
     "--    ③ idx_session_single_intake **有意不重建**(见文件头)。",
     "-- 变异:把「接待会话全局只许一条」建回来\nCREATE UNIQUE INDEX idx_session_single_intake ON project_sessions((project_id IS NULL)) WHERE project_id IS NULL;",
     [W_IDX, W_CONS],
     "「没挂项目的对话可以有很多条」被旧索引拦住 ⇒ 第二条开不出来"),
    ("M7", SQL,
     "  archived_at             INTEGER,\n  CHECK (kind <> 'project' OR project_id IS NOT NULL)\n",
     "  archived_at             INTEGER\n",
     [W_CONS],
     "「项目对话必须挂着项目」不在 schema 层拦 ⇒ 说不通的行进得去"),
    ("M11", SQL,
     "  project_id   TEXT REFERENCES projects(id) ON DELETE CASCADE,",
     "  project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,",
     [W_CONS],
     "排队账的 project_id 没放宽成可空 ⇒ 没挂项目的对话里忙时说的话记不了账"),
    ("M13", SQL,
     "CREATE INDEX idx_project_sessions_project\n  ON project_sessions(project_id, created_at DESC);",
     "-- 变异:不重建 009 的索引",
     [W_IDX],
     "DROP TABLE 带走的 009 索引没有重建"),
    ("M14", SQL,
     "CREATE INDEX idx_queued_client_pending\n  ON queued_client_messages(project_id, session_id, created_at)\n  WHERE consumed_at IS NULL;",
     "-- 变异:不重建 036 的索引",
     [W_IDX],
     "排队表的索引没有跟着表回来"),

    # ── repo/conversations.ts ──
    ("C1", C,
     "WHERE f.session_id = s.id AND f.agent_id IS NOT NULL",
     "WHERE f.session_id = s.id",
     [W_UNREAD],
     "未读把平台通知与甲方自己的话也数进去"),
    ("C2", C,
     "                  AND f.created_at > COALESCE(s.last_read_at, -1)) AS unread",
     "                  ) AS unread",
     [W_READ, W_HREAD],
     "未读不看已读时刻 ⇒ 标了已读也不归零"),
    ("C3", C,
     "        ORDER BY l.created_at DESC, s.id DESC`,",
     "        ORDER BY s.created_at DESC, s.id DESC`,",
     [W_SORT],
     "列表按「对话什么时候建的」排,不按最后一条消息"),
    ("C4", C,
     "         JOIN last l ON l.session_id = s.id",
     "         LEFT JOIN last l ON l.session_id = s.id",
     [W_SORT],
     "一条消息都没有的空对话也进了列表"),
    ("C5", C,
     "        WHERE (? OR s.archived_at IS NULL)",
     "        WHERE (? OR s.archived_at IS NULL OR 1 = 1)",
     [W_ARCHLIST, W_HLIST],
     "归档的对话照常出现在列表里(归档这个动作在界面上看不出效果)"),
    ("C6", C,
     "        WHERE id = ? AND (last_read_at IS NULL OR last_read_at < ?)`",
     "        WHERE id = ? AND (last_read_at IS NULL OR last_read_at > ?)`",
     [W_READ],
     "已读时刻会被后到的旧读拉回去"),
    ("C7", C,
     "  if (conv.kind !== \"open\" || conv.projectId !== null) {",
     "  if (false && (conv.kind !== \"open\" || conv.projectId !== null)) {",
     [W_ATTACH_GUARD],
     "立项转换不校验「是不是没挂项目的对话」⇒ 能把一条已挂在项目上的对话改挂到别的项目"),
    ("C8", C,
     "UPDATE project_sessions SET kind = 'project', project_id = ? WHERE id = ?",
     "UPDATE project_sessions SET kind = 'open', project_id = ? WHERE id = ?",
     [W_ATTACH],
     "立项只改挂哪、不改类别 ⇒ 那个项目的项目对话仍然不存在"),
    ("C9", C,
     "WHERE project_id = ? AND kind = 'project' LIMIT 1",
     "WHERE project_id = ? LIMIT 1",
     [W_PCOF],
     "「某个项目的项目对话」不认类别 ⇒ 把别的线当成项目对话"),
    ("C10", C,
     "    channel: \"internal\",\n    kind: \"open\",",
     "    channel: \"client\",\n    kind: \"open\",",
     [W_CREATE],
     "新开的对话被写成 client 通道(那条通道只属于交付对话)"),
    ("C11", C,
     "          WHERE ${surface.sql}",
     "          WHERE (1 = 1 OR ${surface.sql})",
     [W_SORT],
     "「最后一条 / 未读」数的是全部行 ⇒ 内部回合把对话顶上去"),

    # ── repo/sessions.ts ──
    ("S1", S,
     "    row.kind ?? (row.projectId === null ? \"open\" : \"project\"),",
     "    row.kind ?? \"project\",",
     [W_INSERT],
     "没挂项目的对话缺省被判成项目对话(被 CHECK 拒,或者老调用方静默建错类)"),
    ("S2", S,
     "    row.kind ?? (row.projectId === null ? \"open\" : \"project\"),",
     "    row.kind ?? \"open\",",
     [W_INSERT],
     "挂了项目的对话缺省被判成没挂项目那一类 ⇒ 项目对话永远建不出来"),
    ("S3", S,
     "  const kind = raw.kind === undefined ? (raw.project_id === null ? \"open\" : \"project\") : raw.kind;",
     "  const kind = raw.kind === undefined ? \"open\" : raw.kind;",
     [W_TOROW],
     "旧现场(没有新列)一律兜底成没挂项目的对话"),
    ("S4", S,
     "  return typeof v === \"string\" && (SESSION_KINDS as readonly string[]).includes(v);",
     "  return typeof v === \"string\";",
     [W_TOROW],
     "类别闭集不校验 ⇒ 旧取值 main / thread 被静默当成合法类别"),
    ("S5", S,
     "  if (q.sessionId !== undefined) {\n    where.push(\"s.id = ?\");\n    params.push(q.sessionId);\n  }\n",
     "  if (q.sessionId !== undefined) void 0;\n",
     [W_HMSG],
     "「只看这一条对话」的筛选被拿掉 ⇒ 单条对话的读面交出所有对话的消息"),
    ("S6", S,
     "    kind: \"delivery\",\n",
     "    kind: \"project\",\n",
     [W_DELIV_ROW],
     "新开的交付对话被写成项目对话(撞唯一索引,或与项目对话混成一条)"),

    # ── transport/views.ts ──
    ("V1", V,
     "  if (c.kind === \"project\") return projectName ?? c.title;",
     "  if (c.kind === \"project\") return c.title;",
     [W_HLIST],
     "项目对话的标题不取项目名(`conversationTitleOf` 里 kind='project' 那一支 —— "
     "标题判据在批 4 收进这一个函数)"),
    ("V2", V,
     "    return c.deliverableArtifactId !== null ? (getArtifact(db, c.deliverableArtifactId)?.title ?? c.title) : c.title;",
     "    return c.title;",
     [W_HLIST],
     "交付对话的标题不取交付物(库里那条的 title 是空 ⇒ 列表上一排无名对话;"
     "`conversationTitleOf` 里 kind='delivery' 那一支)"),
    ("V3", V,
     "  return flat.length > CONVERSATION_PREVIEW_CHARS\n    ? `${flat.slice(0, CONVERSATION_PREVIEW_CHARS)}…`\n    : flat;\n",
     "  return flat;\n",
     [W_PREVIEW],
     "预览不截短(整篇交付说明塞进列表的一行)"),
    ("V4", V,
     "    lastMessageAt: c.lastMessageAt ?? c.createdAt,",
     "    lastMessageAt: c.lastMessageAt ?? (null as unknown as number),",
     [W_HEMPTY],
     "空对话的「最后一条」不退回建立时刻 ⇒ 读到一个 null"),
    ("V5", V,
     "    ...(conversation !== null ? { conversationId: conversation.id } : {}),\n",
     "",
     [W_HPROJ],
     "项目列表不带 conversationId(界面找不到那个项目的项目对话)"),
    ("V6", V,
     "    sessionId: conversationId,\n",
     "",
     [W_HMSG],
     "单条对话的读面不把对话 id 交给查询 ⇒ 交出所有对话的消息"),

    # ── transport/http.ts ──
    ("H1", H,
     "    const row = setConversationArchived(db, id, body.archived ? deps.now() : null);",
     "    const row = setConversationArchived(db, id, null);",
     [W_HARCH],
     "归档请求被当成取消归档"),
    ("H2", H,
     "    if (typeof body.archived !== \"boolean\") {",
     "    if (false) {",
     [W_HBAD],
     "坏请求也回 200(参数写错被显示成「已归档」)"),
    ("H3", H,
     "    const row = markConversationRead(db, c.req.param(\"id\"), deps.now());\n    if (row === null) return c.json(err(\"not_found\", \"对话不存在\", 404).body, 404);\n",
     "    const row = markConversationRead(db, c.req.param(\"id\"), deps.now());\n    if (row === null) return c.json({ id: null, lastReadAt: null });\n",
     [W_HREAD],
     "给不存在的对话标已读也回 200"),
    ("H4", H,
     "includeArchived: c.req.query(\"archived\") === \"1\" })",
     "includeArchived: true })",
     [W_HLIST],
     "不带 ?archived=1 也把归档的列出来"),
    ("H5", H,
     "    if (out === null) return c.json(err(\"not_found\", \"对话不存在\", 404).body, 404);\n    return c.json(out);",
     "    if (out === null) return c.json({ conversation: null, messages: [], more: false });\n    return c.json(out);",
     [W_HMSG],
     "对话不存在时回「空列表」⇒ 与「这条对话还没有消息」在界面上长得一样"),
    ("H6", H,
     "    if (getSession(db, id) === null) return c.json(err(\"not_found\", \"对话不存在\", 404).body, 404);\n",
     "    if (getSession(db, id) === null) void 0;\n",
     [W_HBAD],
     "PATCH 的「对话不存在 ⇒ 404」是两道门(入口的 getSession + 仓储返回 null);这是只拆第一道 —— 必须不红"),
    ("H7", H,
     "    if (getSession(db, id) === null) return c.json(err(\"not_found\", \"对话不存在\", 404).body, 404);\n",
     "    if (getSession(db, id) === null) void 0;\n",
     [W_HBAD],
     "PATCH 的「对话不存在 ⇒ 404」是两道门;这是两道一起拆(H6 + 下面那条 row === null 的门)⇒ 必须红"),

    # ── transport/hub.ts ──
    ("B1", B,
     "  const main = listSessions(db, projectId).find((s) => s.kind === \"project\");",
     "  const main = listSessions(db, projectId).find((s) => s.kind === \"open\");",
     [W_MAIN_PICK, W_MAIN_LAZY],
     "项目对话按 open 认 ⇒ 把甲方另开的线当成项目对话(2026-10-07 那起事故的同款)"),
    ("B2", B,
     "  insertSession(db, { id, projectId, createdAt: at, channel: \"internal\", kind: \"project\" });",
     "  insertSession(db, { id, projectId, createdAt: at, channel: \"internal\", kind: \"open\" });",
     [W_MAIN_LAZY],
     "惰性建出来的不是项目对话 ⇒ 下一次调用还会再建一条"),
]

# H7 是「两道门一起拆」:H6 只拆第一道必须**不红**(纵深防线),H6 + H7 一起才红。
EXTRA_FOR = {"H7": [(H,
                     "    if (row === null) return c.json(err(\"not_found\", \"对话不存在\", 404).body, 404);\n    const card = listConversationSummaries(",
                     "    const card = listConversationSummaries(",
                     )]}
# H6 单独必须**不红**;H7(= H6 + 拆第二道)必须红。
MUST_STAY_GREEN = {"H6"}


def run_vitest() -> tuple[set[str], str]:
    cmd = ["npx", "vitest", "run", *TESTS, "--reporter=verbose"]
    p = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, timeout=600)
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
        return failed, "解析不到「Tests N failed」\n" + out[-1500:]
    return failed, f"Failed Tests = {len(failed)}"


def main() -> int:
    # 可选参数 = 只跑指定编号的变异(重跑单条时用:`python3 脚本 M3 M7`)。
    only = set(sys.argv[1:])
    originals: dict[str, bytes] = {}
    results: list[tuple[str, bool, str]] = []
    try:
        for num, rel, old, new, expect, why in MUTATIONS:
            if only and num not in only:
                continue
            edits = [(rel, old, new)] + EXTRA_FOR.get(num, [])
            for rel_i, old_i, new_i in edits:
                f = ROOT / rel_i
                if rel_i not in originals:
                    originals[rel_i] = f.read_bytes()
            src = {r: originals[r].decode("utf-8") for r, _, _ in edits}
            counts = {r: src[r].count(old_i) for r, old_i, _ in edits}
            if any(c != 1 for c in counts.values()):
                results.append((num, False, f"原文定位失败(count={counts} ≠ 1)—— 变异没施加"))
                continue
            mutated = {r: src[r] for r, _, _ in edits}
            for r, old_i, new_i in edits:
                mutated[r] = mutated[r].replace(old_i, new_i, 1)
            if any(mutated[r] == src[r] for r in mutated):
                results.append((num, False, "replace 后没变 —— 变异没施加"))
                continue
            for r in mutated:
                (ROOT / r).write_text(mutated[r], encoding="utf-8")
                if (ROOT / r).read_text(encoding="utf-8") != mutated[r]:
                    results.append((num, False, "写盘后读回不是变异后的内容 —— 写盘失败"))
            failed, detail = run_vitest()
            if num in MUST_STAY_GREEN:
                if failed:
                    results.append((num, False, f"只拆第一道门就红了(纵深防线其实只有一道);{detail} —— {why}"))
                else:
                    results.append((num, True, f"只拆第一道门仍然全绿(第二道门接住了);{detail} —— {why}"))
                continue
            missing = [name for name in expect if not any(name in t for t in failed)]
            if missing:
                results.append((num, False, f"指定测试没红({', '.join(missing)});{detail} —— {why}"))
            else:
                results.append((num, True, f"指定测试变红;{detail} —— {why}"))
            for r in mutated:  # 立刻复原,下一条从原文出发
                (ROOT / r).write_bytes(originals[r])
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
    print(f"{len(results)} 条,{sum(1 for _, ok, _ in results if ok)} 条符合预期;"
          f"全部变异已复原并逐字核对 ✓" if all_ok else
          f"{len(results)} 条,{sum(1 for _, ok, _ in results if ok)} 条符合预期;⚠️ 有变异未被抓住 —— 见上")
    return 0 if all_ok else 1


if __name__ == "__main__":
    sys.exit(main())
