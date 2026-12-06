#!/usr/bin/env python3
# 变异自检:.probe/mutation-conversation-runtime.py
# 批次「回合按对话跑(领域模型重构批 3 · 2026-12-05)」的判据有没有真的咬合。
#
# 纪律同前(.probe/mutation-conversations.py):变异真的改写语句、断言那一行确实变了、
# 红必须是 Failed Tests,而且要**点名**是哪条测试变红。复原后逐字核对。
#
# ⚠️ 运行期间不许改源码 / 测试,也不许同时跑别的变异脚本(它们会把对方的改坏内容复原回去)。
#
# 被盯的几处:
#   · src/platform/runtime/turnScope.ts              —— 上下文的键(忙 / 中断 / 丢弃会话 / 运行态读面共用)
#   · src/platform/transport/hub.ts                  —— 发到哪条对话(批 4 只认 `{ conversationId, content }`,
#                                                       旧形状一律 `bad_command`)、忙判据、停止停哪里
#   · src/platform/transport/views.ts / http.ts      —— 按对话的运行态读面
#   · src/platform/host/serve.ts                     —— 立项转换、没挂项目的对话里排队 / 补话 / 续跑 / 预算 / 停止 / 刹车
#   · src/platform/storage/repo/queuedClientMessages.ts / conversations.ts —— 预算的读面与写面、挂上项目时账跟着走
#   · src/platform/runtime/dispatcher.ts             —— 排队的任务正文只有一份
#   · migrations/044_queued_attempts.sql             —— 纯加列
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TESTS = [
    "tests/platform/conversation-runtime.test.ts",
    "tests/platform/busy-latch-granularity.test.ts",
    "tests/platform/session-threads.test.ts",
    "tests/platform/main-session-routing.test.ts",
    "tests/platform/busy-queue.test.ts",
    "tests/platform/dispatch-trigger.test.ts",
    "tests/platform/interrupt.test.ts",
    "tests/platform/interrupt-before-session.test.ts",
]

TS = "src/platform/runtime/turnScope.ts"
B = "src/platform/transport/hub.ts"
V = "src/platform/transport/views.ts"
I = "src/platform/transport/http.ts"
S = "src/platform/host/serve.ts"
Q = "src/platform/storage/repo/queuedClientMessages.ts"
C = "src/platform/storage/repo/conversations.ts"
D = "src/platform/runtime/dispatcher.ts"
SQL = "migrations/044_queued_attempts.sql"

# ── 点名用的测试标题(子串)──
W_UNIT_KEY = "挂了项目 ⇒ 就是项目 id;没挂"
W_UNIT_ISOLATE = "两条没挂项目的对话是**两个键**"
W_UNIT_NULL = "老调用点的 `null` 响亮失败"
W_UNIT_INSCOPE = "`turnInScope`"
W_HUB_NEW = "新形状 `conversationId: null` = **新开一条**"
W_HUB_MISSING = "对话不存在 ⇒ `not_found` 并带上"
W_HUB_BOTH = "新形状与旧形状同时给"
# 2026-12-06 批 4:按项目的过渡形状整段删除,原来钉它的两条用例
# (「过渡形状:sessionId 给了就是那条」/「过渡形状:projectId: null(旧「接待」)」)
# 被「旧形状一律 bad_command」与「旧形状的 interrupt ⇒ bad_command」取代 —— B4/B5/B8 换锚到新判据。
W_HUB_INTERRUPT_LEGACY = "旧形状的 `interrupt`"
W_HUB_MISSING_ARG = "缺 `conversationId`、或它不是对话 id"
W_HUB_ISOLATE = "没挂项目的对话 A 上业务经理忙"
W_HUB_UNWIRED = "没接排队那条的宿主"
W_HUB_INTERRUPT = "`interrupt` 按对话"
W_POOL_SHAPE = "键里**必须**有 `sessionId` 这一段"
W_E2E_OPEN = "没挂项目的对话里立项 ⇒"
W_E2E_OPEN2 = "已经挂在项目里的对话里又立了一个项目"
W_E2E_STEER = "能补进去就补进这一轮"
W_E2E_QUEUE = "补不进去(这一轮先结束了)⇒ 排队"
W_E2E_TICK = "兜底:那一趟没续上"
W_E2E_BUDGET = "预算:连续 3 轮没带上"
W_E2E_STOP = "甲方按了停止 ⇒ 排下的话**不自动续跑**"
# 下面四条是 2026-12-06 首轮变异(35/41)之后补的用例 —— 首轮漏网的不是变异不够坏,是没有用例走到那条路:
W_E2E_STEER_RACE = "补话没赶上一轮结束(回执没来)"
W_E2E_RENUDGE = "续跑那一轮里甲方又排了一句"
W_E2E_BUDGET_BODY = "预算烧穿之后:甲方亲自开口的那一轮**也失败**"
W_E2E_STOP_BODY = "甲方按过停止之后:他的下一句那一轮**也失败**"
W_E2E_BRAKE = "刹车期内不续跑"
W_E2E_ISOLATE = "A 上业务经理正跑着,B 照样能跑"
W_E2E_LIVE = "运行态读面 `GET /api/conversations/:id/live`"
W_E2E_UNARCHIVE = "在归档的对话里开口"
W_VIEW_UNIT = '读不到运行态 ⇒ `runtime: "unavailable"`'
W_UNIT_REPO = "`openConversationsWithQueued` 只挑"
W_UNIT_ATTACH = "挂上项目时,排队账跟着走"
W_MIG_OLD = "库停在 043、账上已有行"
W_MIG_FRESH = "全新的库:这一列在"
W_SENTINEL_TASK = "排队的任务正文只有一份"
W_LATCH_QUEUE = "第二条排队(没挂项目的对话同一条规矩)"
W_BQ = "忙时发第二句:不拒收"
W_TRIGGER = "立项之后没有任何人被唤醒"

MUTATIONS = [
    # ── runtime/turnScope.ts:上下文的键 ──
    ("T1", TS,
     "  return projectId !== null ? projectId : { conversationId };",
     '  return projectId !== null ? projectId : { conversationId: "every-open-conversation" };',
     [W_UNIT_ISOLATE, W_HUB_ISOLATE, W_E2E_ISOLATE],
     "没挂项目的对话共用一个键 ⇒ 两条对话互相算忙(批 3 之前 `<intake>` 的同款连坐)"),
    ("T2", TS,
     "    : turn.projectId === null && turn.conversationId === scope.conversationId;",
     "    : turn.projectId === null;",
     [W_UNIT_INSCOPE, W_E2E_LIVE],
     "按对话的运行态读面把别的没挂项目的对话里在跑的回合也算进来"),
    ("T3", TS,
     "    ? turn.projectId === scope\n",
     "    ? true\n",
     [W_UNIT_INSCOPE],
     "项目那一支不认项目 ⇒ 别的项目的回合也算进这个上下文"),
    ("T4", TS,
     "  if (typeof scope !== \"string\" && (scope === null || typeof scope !== \"object\")) {",
     "  if (false) {",
     [W_UNIT_NULL],
     "老调用点的 null 不再响亮失败(回到 `Cannot read properties of null`)"),
    ("T5", TS,
     "  return typeof scope === \"string\" ? scope : scope.conversationId;",
     '  return typeof scope === "string" ? scope : "open";',
     [W_UNIT_KEY, W_HUB_ISOLATE],
     "键的编码把所有没挂项目的对话压成同一个串"),

    # ── transport/hub.ts:发到哪条对话(2026-12-06 批 4:resolveSend 只认 `{ conversationId, content }`,
    #    按项目的过渡形状整段删除 —— 原来钉「新旧形状翻译」的 B3/B4/B5 换锚到新形状下的对应判据)──
    ("B1", B,
     "    if (conversationId === null) {\n      return {\n        ok: true,\n        conversation: createConversation(db, { id: this.deps.newId(\"s\"), createdAt: this.deps.now() }),\n      };",
     "    if (conversationId === null) {\n      const reused = listSessions(db, null)[0];\n      return {\n        ok: true,\n        conversation: reused ?? createConversation(db, { id: this.deps.newId(\"s\"), createdAt: this.deps.now() }),\n      };",
     [W_HUB_NEW],
     "`null`(新开一条)复用了最近一条 ⇒ 「新对话」永远开不出来(批 4:`null` 每次都新开一条、"
     "不复用别人的对话;`latestOpenConversation` 随旧形状删了,这里用 `listSessions(db, null)[0]` 表达同一种坏)"),
    ("B2", B,
     "        ok: false, code: \"not_found\", conversationId,\n",
     "        ok: true, conversation: createConversation(db, { id: this.deps.newId(\"s\"), createdAt: this.deps.now() }),\n",
     [W_HUB_MISSING],
     "对话不存在时悄悄新开一条 ⇒ 消息落进一条甲方没在看的对话(批 4:不存在 ⇒ 必须拒 `not_found`,"
     "不许退回别处、更不许替他造一条;这一条锚在 resolveSend,resolveInterrupt 的同款由 B8 盯)"),
    ("B3", B,
     "    const conversationId = conversationIdOf(cmd);\n    if (fieldOf(cmd, \"projectId\") !== undefined) {",
     "    const conversationId = conversationIdOf(cmd);\n    if (false) {",
     [W_HUB_BOTH],
     "两个形状同时给时猜以新形状为准(拆掉 resolveSend 里「带了 projectId ⇒ bad_command」的拒收 —— "
     "批 4:旧形状一律拒收,不猜以哪个为准,猜错的后果是消息落进另一条对话)"),
    ("B4", B,
     "    const conversationId = requiredConversationIdOf(cmd);\n    if (fieldOf(cmd, \"projectId\") !== undefined) {",
     "    const conversationId = requiredConversationIdOf(cmd);\n    if (false) {",
     [W_HUB_INTERRUPT_LEGACY],
     "旧判据「过渡形状按项目校验会话归属」随旧形状退役(批 4 删了按项目的翻译,没有对应物);"
     "换锚成 interrupt 侧的同一条纪律:带旧 `projectId` 的 interrupt 不再一律拒收 ⇒ "
     "带着两个坐标的指令被猜成「停那条对话挂的项目」—— 「停哪里」不许猜"),
    ("B5", B,
     "  return isConversationId(v) || v === null ? v : undefined;",
     "  return v === undefined ? null : isConversationId(v) ? v : undefined;",
     [W_HUB_MISSING_ARG],
     "旧判据「接待入口落到最近那条」被取代(批 4:`null` 就是每次新开一条,不复用);"
     "换锚成同一处的另一半:缺 `conversationId` 被当成 `null` 悄悄新开一条 ⇒ 平台替甲方猜了目标"
     "(指令不完整 ⇒ 必须 `bad_command`,不建行)"),
    ("B6", B,
     "            if (this.handlers.onUserMessageQueued !== undefined) {",
     "            if (false) {",
     [W_E2E_QUEUE, W_LATCH_QUEUE, W_BQ],
     "忙时回到拒收(`code:busy`)⇒ 甲方那句话哪儿都没落"),
    ("B7", B,
     "    return { ok: true, target: { scope: scopeOf(conv.projectId, conv.id) } };",
     "    return { ok: true, target: { scope: { conversationId: conv.id } } };",
     [W_HUB_INTERRUPT],
     "挂在项目里的对话上按停止只停这一条(项目里所有对话共用一把闩,停却不同步)"),
    ("B8", B,
     "    const conv = getSession(this.deps.db, conversationId);\n    if (conv === null) {",
     "    const conv = getSession(this.deps.db, conversationId);\n    if (false) {",
     [W_HUB_INTERRUPT],
     "interrupt 指向不存在的对话不再报 `not_found`(在 `scopeOf` 上炸成 handler_failed)⇒ "
     "「对话不存在」被说成「指令处理失败」(旧判据「旧入口校验 sessionId 必须是没挂项目的对话」随旧形状退役;"
     "新模型里 interrupt 认任何一条对话,挂了项目停整个项目(B7),剩下的校验就是「存在 ⇒ not_found」)"),
    # ── transport/views.ts / http.ts:按对话的运行态 ──
    ("V1", V,
     "  return liveViewOf((t) => turnInScope(t, scope), now, runtime);",
     "  return liveViewOf(() => true, now, runtime);",
     [W_E2E_LIVE],
     "运行态读面不按上下文筛 ⇒ 别的对话在跑也算到这条头上"),
    ("V2", V,
     "    return { at: now, runtime: \"unavailable\", runningTurns: 0, turns: [] };",
     "    return { at: now, runtime: \"host\", runningTurns: 0, turns: [] };",
     [W_VIEW_UNIT],
     "读不到运行态时说成「没人在跑」(读不到 ≠ 没有)"),
    ("I1", I,
     "    if (conv === null) return c.json(err(\"not_found\", \"对话不存在\", 404).body, 404);\n    return c.json({ live: toConversationLiveView(conv, deps.now(), liveRuntimeOf()) });",
     "    const shown = conv ?? { id: c.req.param(\"id\"), projectId: null };\n    return c.json({ live: toConversationLiveView(shown, deps.now(), liveRuntimeOf()) });",
     [W_E2E_LIVE],
     "对话不存在也回 200 的运行态(与「这条对话空闲」长得一样)"),
    ("I2", I,
     "    return c.json({ live: toConversationLiveView(conv, deps.now(), liveRuntimeOf()) });",
     "    return c.json({ live: toConversationLiveView(conv, deps.now(), null) });",
     [W_E2E_LIVE],
     "宿主接上了却说读不到"),

    # ── host/serve.ts:立项转换 ──
    ("S1", S,
     "    attachConversationToProject(db, { conversationId, projectId: newProjectId });\n",
     "    void 0;\n",
     [W_E2E_OPEN],
     "立项不改这条对话的两列 ⇒ 它还是「没挂项目」,而那个项目没有项目对话"),
    ("S2", S,
     "    disposeSessionsFor({ conversationId }, \"立项后这条对话挂上了项目,工具面变了\");\n",
     "    void 0;\n",
     [W_E2E_OPEN],
     "立项后留着旧会话 ⇒ 下一句还用立项前那套工具面"),
    ("S3", S,
     "          const conversationId = projectId === null\n            ? attachOnProjectOpen(sessionId, newProjectId)\n            : ensureMainSession(db, newProjectId, now(), newId);",
     "          const conversationId = ensureMainSession(db, newProjectId, now(), newId);",
     [W_E2E_OPEN],
     "没挂项目的对话里立项也另建一条项目对话 ⇒ 这条对话与那个项目脱钩(历史断成两截)"),
    ("S4", S,
     "      if (projectId !== null) nudgeTarget = projectId;",
     "      nudgeTarget = projectId ?? (openedProjectIds.length > 0 ? openedProjectIds[0]! : null);",
     [W_TRIGGER],
     "没挂项目的对话里那次立项也叫醒组织(用户还没看过目标就花他的 token)"),

    # ── host/serve.ts:没挂项目的对话里排队 / 补话 / 续跑 ──
    ("S5", S,
     "      } else {\n        void continueOpenConversation(sessionId);\n      }",
     "      } else {\n        void 0;\n      }",
     [W_E2E_STEER_RACE],
     "那一轮结束后不续跑 ⇒ 补话没赶上一轮结束的那句只能等 10 秒兜底"
     "(普通排队在排队那一刻已经有一次续跑在等闩,这条调用点只管「补话的回执没来」那种残留)"),
    ("S16", S,
     "    // 那一轮」的情形 —— 不敲的话,这句要等到下一次 10 秒兜底。\n    if (projectId === null) void continueOpenConversation(sessionId);",
     "    // 那一轮」的情形 —— 不敲的话,这句要等到下一次 10 秒兜底。\n    if (false) void continueOpenConversation(sessionId);",
     [W_E2E_RENUDGE],
     "续跑那一轮里又排下的话不敲门铃 ⇒ 那一轮结束后不再紧接着跑,只能等 10 秒兜底"),
    ("S6", S,
     "      if (turnAborted) {\n        exhaustQueuedClientMessages(db, sessionId, queuedMaxAttempts());",
     "      if (false) {\n        exhaustQueuedClientMessages(db, sessionId, queuedMaxAttempts());",
     [W_E2E_STOP],
     "甲方按了停止,平台照样自己再开一轮回答十秒前排队的那句"),
    ("S7", S,
     "        if (providerBrakeIsBraked(brakeKeyOfAgent(bm), now())) {",
     "        if (false) {",
     [W_E2E_BRAKE],
     "刹车期内照样续跑(外面在拒绝,重跑只是再撞一次)"),
    ("S8", S,
     "          const rows = pendingQueuedClientMessagesOfConversation(db, conversationId)\n            .filter((r) => r.attempts < queuedMaxAttempts());",
     "          const rows = pendingQueuedClientMessagesOfConversation(db, conversationId);",
     [W_E2E_BUDGET_BODY, W_E2E_STOP_BODY],
     "续跑不看预算 ⇒ 甲方那一轮失败之后,烧穿的 / 甲方停过的照样被带着跑"
     "(定时器那一趟另有一道筛选 —— 这条变异只能由**不经定时器**的触发路抓到)"),
    ("S9", S,
     "            bumpQueuedAttempts(db, rows.map((r) => r.id));\n",
     "            void 0;\n",
     [W_E2E_BUDGET],
     "没带上不记尝试 ⇒ 预算永远烧不穿(每 10 秒重跑一次、永远不停)"),
    ("S10", S,
     "    if (left.length > 0) return;\n",
     "    if (false) return;\n",
     [W_E2E_BUDGET],
     "每一次失败都告诉甲方(报多了就没人看)"),
    ("S11", S,
     "    const openQueued = openConversationsWithQueued(db, queuedMaxAttempts());\n",
     "    const openQueued: string[] = [];\n",
     [W_E2E_TICK, W_E2E_BUDGET],
     "10 秒兜底不扫没挂项目的对话 ⇒ 重启之后 / 门铃丢了,排下的话永远不带"
     "(「甲方按了停止 ⇒ 兜底也不带」那条用例抓不到这条变异:它的「不带」另有一层 —— 记满 —— 撑着,"
     "两层防御任拆一层它都绿;定时器扫不扫由上面两条抓)"),
    ("S12", S,
     "    // 甲方在一条收起来的对话里开口 ⇒ 这条对话拿回来:对话只归档不删,说话就是「还要用它」。\n    if (conversation.archivedAt !== null) setConversationArchived(db, sessionId, null);\n",
     "    // 甲方在一条收起来的对话里开口 ⇒ 这条对话拿回来:对话只归档不删,说话就是「还要用它」。\n    void 0;\n",
     [W_E2E_UNARCHIVE],
     "在归档的对话里说话不把它拿回来(说了话却还收在「已归档」里)"),
    ("S13", S,
     "    const leftover = projectId === null\n      ? pendingQueuedClientMessagesOfConversation(db, sessionId)\n      : [];",
     "    const leftover: QueuedClientMessageRow[] = [];",
     [W_E2E_BUDGET, W_E2E_STOP],
     "甲方亲自开口的那一轮不带之前没带上的话 ⇒ 那几句从此谁也不带"),
    ("S14", S,
     "          if (scopeKey(turn.scope) !== scopeKey(target.scope)) return false;",
     "          if (false) return false;",
     [W_E2E_ISOLATE],
     "按对话来的停止连坐到别的没挂项目的对话(宿主 onInterrupt 的过滤不再认上下文 —— "
     "与 hub.resolveInterrupt 同一个键,判据读的是登记里的 scope)"),
    ("S15", S,
     "    return `${scopeKey(scope)}::${sessionId}::${agentId}`;",
     "    return `${sessionId}::${agentId}`;",
     [W_POOL_SHAPE],
     "会话池的键丢掉上下文那一段(⚠️ 今天**行为上观测不到**:唯一按前缀丢弃的调用点是按对话丢,"
     "而没挂项目的对话的上下文键恰好就是对话 id —— 去掉这一段前缀照样匹配;只有源码哨兵钉着这一段的形状)"),

    # ── 仓储:预算与账 ──
    ("Q1", Q,
     "            AND q.attempts < ?\n",
     "            AND q.attempts < 999999999\n",
     [W_UNIT_REPO, W_E2E_BUDGET],
     "兜底那一趟不看预算 ⇒ 烧穿的话每 10 秒重跑"
     "(续跑那一趟自己另有一道筛选 —— 「甲方按了停止」那条用例抓不到这条变异,理由同 S11)"),
    ("Q2", Q,
     "            AND s.archived_at IS NULL\n",
     "            AND 1 = 1\n",
     [W_UNIT_REPO],
     "收起来的对话里平台自己开口"),
    ("Q3", Q,
     "        WHERE session_id = ? AND consumed_at IS NULL AND attempts < ?`,",
     "        WHERE 1 = 0`,",
     [W_UNIT_REPO, W_E2E_STOP],
     "甲方按了停止,排队的话没记满 ⇒ 兜底那一趟又把它带上"),
    ("Q4", Q,
     "    `UPDATE queued_client_messages SET attempts = attempts + 1\n     WHERE id = ? AND consumed_at IS NULL`,",
     "    `UPDATE queued_client_messages SET attempts = attempts + 1\n     WHERE 1 = 0`,",
     [W_UNIT_REPO, W_E2E_BUDGET],
     "记一次尝试是空操作"),
    ("C1", C,
     "        WHERE session_id = ? AND project_id IS NULL`,",
     "        WHERE 1 = 0`,",
     [W_UNIT_ATTACH],
     "挂上项目时排队账不跟着走 ⇒ 立项前排下的话从此谁也不读"),

    # ── dispatcher.ts ──
    ("D1", D,
     "      return renderQueuedClientMessagesTask(db, todo.refs);",
     "      return \"# 现在轮到你了(变异)\";",
     [W_SENTINEL_TASK, W_BQ],
     "排空器那一轮的任务正文不带甲方原话(模型答非所问)"),

    # ── migrations/044 ──
    ("M1", SQL,
     "  ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;",
     "  ADD COLUMN attempts INTEGER NOT NULL DEFAULT 1;",
     [W_MIG_OLD, W_MIG_FRESH],
     "存量行的预算不从 0 起"),
    ("M2", SQL,
     "  ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;",
     "  ADD COLUMN attempts INTEGER DEFAULT 0;",
     [W_MIG_FRESH],
     "这一列可为空(读面要处处防 null)"),
    ("M3", SQL,
     "  ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;",
     "  ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;\nUPDATE queued_client_messages SET attempts = 99;",
     [W_MIG_FRESH, W_MIG_OLD],
     "加列之外还动了存量行"),
]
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
        # 三种结局分开报(2026-12-06 首轮实测:全绿时这里原来报「解析不到」—— 读的人会去查一个不存在的崩溃)
        if re.search(r"Tests\s+\d+ passed", out):
            return failed, "全绿(变异没被抓住 —— 没有一条测试红)"
        return failed, "解析不到测试统计(异常退出)\n" + out[-1500:]
    return failed, f"Failed Tests = {len(failed)}"


def main() -> int:
    # 可选参数 = 只跑指定编号的变异(重跑单条时用:`python3 脚本 S5 S8`)。
    # 没咬合的条目**总是**把「实际红了的测试」打出来 —— 点名写错与判据没走到那条路,长得不一样。
    only = set(sys.argv[1:])
    originals: dict[str, bytes] = {}
    results: list[tuple[str, bool, str]] = []
    try:
        for num, rel, old, new, expect, why in MUTATIONS:
            if only and num not in only:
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
            missing = [name for name in expect if not any(name in t for t in failed)]
            if missing:
                # 「指定测试没红」先看**实际红的是哪些** —— 是点名写错了,还是判据真的没走到那条路
                actually = "\n".join(f"      · {t}" for t in sorted(t for t in failed if " > " not in t)[:12])
                results.append((num, False,
                                f"指定测试没红({', '.join(missing)});{detail}\n    实际红了的测试:\n{actually}"
                                f"\n    —— {why}"))
            else:
                results.append((num, True, f"指定测试变红;{detail} —— {why}"))
            f.write_bytes(originals[rel])  # 立刻复原,下一条从原文出发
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
        if not ok:
            print("\n".join("    " + line for line in detail.splitlines()[1:41]))
    print("=" * 72)
    good = sum(1 for _, ok, _ in results if ok)
    tail = "全部变异已复原并逐字核对 ✓" if all_ok else "⚠️ 有变异未被抓住 —— 见上"
    print(f"{len(results)} 条,{good} 条符合预期;{tail}")
    return 0 if all_ok else 1


if __name__ == "__main__":
    sys.exit(main())
