#!/usr/bin/env python3
# 变异自检:.probe/mutation-bm-cross-project.py
# 领域模型重构批 5(2026-12-06)—— 「业务经理能办任何一个项目的事 + 翻得到自己的历史」的判据
# 有没有真的咬合:
#   W*  runtime/callProject.ts                 —— 纯函数:工具定义怎么包 / 这次调用挂哪个项目 / 拒绝后的下一步
#   S*  runtime/agentRuntime/pi/session.ts     —— 会话包装层的接线(按解出来的项目组装 ctx / 调用期重过 scope 门)
#   A*  harness/authorize.ts                   —— 规则 0(没挂项目时业务经理不收窄)/ 不用项目的工具名单 / scopeGateAtCall
#   R*  tools/registry.ts                      —— 派发器第 2.5 步(没有项目时谁能调什么、拒绝怎么说)
#   C*  tools/conversations.ts                 —— 两个新工具(行级判据 / 分页 / 筛选 / 截断)
#   P*  runtime/projectContext.ts + turn.ts    —— 没挂项目的对话里列最近谈过的对话(脚下这条不列)
#   K*  identity/role.ts / harness/capability.ts / registry —— 登记与计数
#   M*  harness/system_prompts/business_manager.* —— 提示词单元与新规则对得上
#
# 纪律同前:变异真的改写语句、断言那一行确实变了、红必须是 Failed Tests、而且要**点名**是哪条测试变红。
# 每条变异跑完**立刻复原**;跑的期间仓库里一个字都不改(连 AGENTS.md —— 有十几份测试读它)。
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TESTS = [
    "tests/platform/call-project.test.ts",
    "tests/platform/bm-cross-project.test.ts",
    "tests/platform/session.test.ts",
    "tests/platform/authorize.test.ts",
    "tests/platform/tools.test.ts",
    "tests/platform/design-conformance.test.ts",
    "tests/platform/tool-briefs.test.ts",
    "tests/platform/client.test.ts",
]
CALL = "src/platform/runtime/callProject.ts"
SESSION = "src/platform/runtime/agentRuntime/pi/session.ts"
AUTH = "src/platform/harness/authorize.ts"
REG = "src/platform/tools/registry.ts"
CONV = "src/platform/tools/conversations.ts"
PCTX = "src/platform/runtime/projectContext.ts"
TURN = "src/platform/runtime/turn.ts"
ROLE = "src/platform/identity/role.ts"
CAP = "src/platform/harness/capability.ts"
ALIGN = "harness/system_prompts/business_manager.align.md"
CORE = "harness/system_prompts/business_manager.core.md"
PROTO = "harness/system_prompts/business_manager.protocol.md"

X_BOUND = "不是面向甲方的角色:点名了**别的**项目"          # call-project:点名别的项目 ⇒ 拒
X_BOUND_NULL = "不是面向甲方的角色、对话没挂项目"           # call-project:没挂项目时不在这里拒
X_BOUND_SAME = "不是面向甲方的角色:带的恰好是自己这个项目"  # call-project:自己这个项目 / 空串当没带
X_NODEF = "没带 projectId ⇒ 项目 = 对话挂的,参数原样"      # call-project:缺省项目
X_STRIP = "带了、工具自己没声明"                            # call-project:剥参数
X_KEEP = "带了、工具自己声明了"                             # call-project:自己声明的不剥
X_SHAPE = "projectId 形状不对(空串 / 数字 / null"           # call-project:形状不对
X_FREE = "不用项目的工具原样"                               # call-project:不用项目的不包
X_ADD = "自己没声明的(ask_client)"                          # call-project:多一个可选
X_SAME = "说明是**同一句"                                   # call-project:说明统一
X_OPTS = "原对象带的选项"                                   # call-project:选项带走
X_OTHER_HINT = "不是面向甲方的角色 ⇒ 一律不附"              # call-project:其余角色不附提示
X_HINT_404 = "项目不存在 ⇒ 叫它用 project_list 查到正确的 id"
X_HINT_MEMBER = "不是那个项目的成员 ⇒ 说清"
E_READ = "带上 projectId 就读得到别的项目"                  # bm-cross:跨项目读
E_WRITE = "写也落在**点名的那个项目**上"                    # bm-cross:跨项目写
E_NOARG = "不带 projectId 调项目内工具 ⇒ 拒绝"              # bm-cross:没带被拒
E_404 = "点名的项目不存在 ⇒ 拒绝"
E_MEMBER = "点名的项目里它不是成员 ⇒ 拒绝"
E_SHAPE = "⇒ **参数错**"
E_CLOSED = "已收口的项目:读还在"
E_PAUSED = "已暂停的项目:同上"
E_FREE = "不用项目的工具不带 projectId 就能调"
E_OPEN_NOARG = "不用项目的**没有** projectId(有也会让它去编一个 id)"
E_DEF = "不带 ⇒ 落在对话挂的项目"
E_UNTOUCHED = "工具定义里没有被包进 projectId"
E_PM_OTHER_HINT = "会话建好之后被移出项目 ⇒ 逐调用重新校验拦住"
E_PM_WRITE = "项目经理往别的项目写被拦住"
E_ALL_BOUND = "**全量**:其余四个角色工具面上每一个自带 projectId 的工具"   # bm-cross:逐个工具点名别的项目
E_SAME_PM = "带的恰好是自己这个项目 ⇒ 不被这道闸拦"
E_EMPTY_PM = "空串当没带"
E_ROW = "行级判据:过程行、行首 `[未播报]`"
E_ROW_OK = "行级判据(纯函数)"
E_ONLY = "读回来只有来回"
E_PAGE = "分页:取最新的几条"
E_BUSY = "一个忙碌的对话里过程行再多也数得够"
E_HALF = "参数错与找不到"
E_CLIP = "单条消息过长会截断"
E_LIST = "新的在前;三种对话各叫各的"
E_ARCH = "includeArchived 才列归档的"
E_OFPROJECT = "按项目筛"
E_RECENT = "列最近 8 条、新的在前"
E_24 = "没起名的取甲方第一句的前 24 个字"
E_NONE = "一条都没有 ⇒ 这一段整个不出现"
E_WIRE = "接线:真的回合里,脚下这条对话不在"
E_HINT_READ = "项目清单那一句从此是真的"
P_NOWORD = "三份业务经理单元里不再有「接待」"
P_ALIGN = "align:写清了「这条对话没有挂项目」时怎么办"
P_HISTORY = "core / protocol / align 都指了翻历史的那两个工具"
P_TABLE = "protocol 的动词表里"
P_CLOSED = "core 写了已收口的项目只剩"

MUTATIONS = [
    # ── W*:runtime/callProject.ts ─────────────────────────────────────────────
    ("W1", CALL,
     "    if (isProjectFreeTool(tool.name)) return tool;\n",
     "    if (isProjectFreeTool(tool.name) && false) return tool;\n",
     [X_FREE, E_OPEN_NOARG],
     "不用项目的工具(立项 / 列项目 / 记忆 / 翻对话)也被包上 projectId ⇒ 第一个项目都没建的对话里,"
     "模型被告知「没挂项目时必须带」⇒ 两处定义哨兵红"),
    ("W2", CALL,
     "        rest as SchemaOptions,\n",
     "        {} as SchemaOptions,\n",
     [X_OPTS],
     "原对象带的选项(additionalProperties / title)被丢掉 ⇒ 「选项带走」那条红"),
    ("W3", CALL,
     "          [CALL_PROJECT_ARG]: Type.Optional(Type.String({ description: CALL_PROJECT_DESC })),\n",
     "          [CALL_PROJECT_ARG]: Type.Optional(Type.String()),\n",
     [X_ADD, "自己声明了的(board_list)"],
     "参数说明没了 ⇒ 模型不知道不带是什么、没挂项目时该怎么办(「说明是同一句」那条抓不到它:全丢了也相等,"
     "所以不点名它)"),
    ("W4", CALL,
     "  if (raw === undefined) {\n    return { ok: true, projectId: input.conversationProjectId, args: input.args };\n",
     "  if (raw === undefined) {\n    return { ok: true, projectId: null, args: input.args };\n",
     [X_NODEF, E_DEF],
     "没带 projectId 就当「没有项目」⇒ 挂了项目的对话里缺省项目丢了"),
    ("W5", CALL,
     "  delete args[CALL_PROJECT_ARG];\n",
     "",
     [X_STRIP],
     "不剥参数 ⇒ 工具看见自己不认识的 projectId"),
    ("W6", CALL,
     "  if (input.toolDeclaresProjectId) {\n",
     "  if (input.toolDeclaresProjectId && false) {\n",
     [X_KEEP],
     "自己声明了 projectId 的工具也被剥参数 ⇒ 它读不到要查的那个 id"),
    # 2026-12-07:其余四个角色 = 「一次会话属于一个项目」(点名别的项目一律拒)。W7 原来钉的是
    # 「其余角色原样透传」—— 那条规则被换掉了,随规则改准(见 AGENTS.md「收尾批」)。
    ("W7", CALL,
     "  if (!input.clientFacing) {\n    const named = input.args[CALL_PROJECT_ARG];\n",
     "  if (!input.clientFacing) {\n    const named = undefined;\n",
     [X_BOUND, E_ALL_BOUND],
     "其余角色读不到参数里的 projectId ⇒ 点名别的项目也不拒(又回到「参数指向哪个项目就读写哪个」)"),
    ("W13", CALL,
     "      && named !== input.conversationProjectId\n",
     "      && false\n",
     [X_BOUND, E_ALL_BOUND],
     "点名别的项目不拒 ⇒ 项目经理带个 id 就能往别的项目读写"
     "(「项目经理往别的项目写」那条单独仍绿:board_write 自己那道旧闸是纵深防御,这里 purposely 不点名它)"),
    ("W14", CALL,
     "      && named !== input.conversationProjectId\n",
     "      && true\n",
     [X_BOUND_SAME, E_SAME_PM],
     "带的恰好是自己这个项目也被拒(闸拦过头)"),
    ("W15", CALL,
     "      input.conversationProjectId !== null\n      && typeof named === \"string\"\n",
     "      typeof named === \"string\"\n",
     [X_BOUND_NULL],
     "对话没挂项目时也按「点名了别的项目」拒 ⇒ 拒绝里写着「属于项目 null」"),
    ("W16", CALL,
     "        code: \"denied\",\n",
     "        code: \"invalid_args\",\n",
     [X_BOUND, E_ALL_BOUND],
     "点名别的项目报成「参数错」⇒ 模型以为改改参数就行,而不是「这件事不在这个会话里办」"),
    ("W17", CALL,
     "          \"要办当前项目就别带 projectId(它是可选的,缺省即当前项目);\" +\n          \"别的项目的事由那个项目里的会话去办\",\n",
     "          \"\",\n",
     [X_BOUND],
     "拒绝里不说下一步(8-F)"),
    ("W8", CALL,
     "  if (typeof raw !== \"string\" || raw === \"\") {\n",
     "  if (typeof raw !== \"string\") {\n",
     [X_SHAPE, E_SHAPE],
     "空串被当成项目 id ⇒ 报的是「找不到项目」而不是参数错"),
    ("W9", CALL,
     "projectId 必须是项目的 id(非空字符串;有哪些项目用 project_list 查)",
     "projectId 必须是项目的 id(非空字符串)",
     [X_SHAPE],
     "拒绝里不指路(8-F)"),
    ("W10", CALL,
     "  if (!clientFacing) return \"\";\n",
     "",
     [X_OTHER_HINT, E_PM_OTHER_HINT],
     "其余角色的调用也被附上「下一步」⇒ 把它指向一个它不该走的动作"),
    ("W11", CALL,
     "      return \" —— 项目 id 不对:用 project_list 查到正确的 id 再试\";\n",
     "      return \" —— 项目 id 不对\";\n",
     [X_HINT_404, E_404],
     "项目不存在时不告诉它去 project_list 查"),
    ("W12", CALL,
     "      return \" —— 你不是这个项目的成员;这条对话挂的项目不用带 projectId\";\n",
     "      return \" —— 用 project_list 查到正确的 id 再试\";\n",
     [X_HINT_MEMBER, E_MEMBER],
     "不是成员时叫它去查 id(编了一个下一步)"),

    # ── S*:会话包装层的接线 ─────────────────────────────────────────────────
    ("S1", SESSION,
     "  const callTools = clientFacing ? withCallProjectArg(split.platformTools) : split.platformTools;\n",
     "  const callTools = split.platformTools;\n",
     [E_OPEN_NOARG, "交给 SDK 的工具定义统一多了一个可选"],
     "工具定义不包 projectId ⇒ 模型看不到这个参数,不会带"),
    ("S2", SESSION,
     "  const clientFacing = ROLE_SPECS[plan.agent.role].clientFacing;\n",
     "  const clientFacing = true;\n",
     [E_UNTOUCHED, "工具定义里没有被包进 projectId"],
     "其余四个角色也被当成面向甲方的角色 ⇒ 它们的工具定义被包、调用也读 projectId"),
    ("S3", SESSION,
     "      return { ok: false as const, code: call.code, message: call.message };\n",
     "      return { ok: false as const, code: \"denied\" as const, message: call.message };\n",
     [E_SHAPE],
     "参数错报成「被拒」⇒ 模型以为是自己没权限,而不是参数没填对"),
    ("S9", SESSION,
     "      return { ok: false as const, code: call.code, message: call.message };\n",
     "      return { ok: false as const, code: \"invalid_args\" as const, message: call.message };\n",
     [E_ALL_BOUND, E_PM_WRITE],
     "点名别的项目被拒却报成「参数错」⇒ 与上一条同一个坑的另一个方向"),
    ("S4", SESSION,
     "    const c = buildToolContext(deps, agentId, call.projectId);\n",
     "    const c = buildToolContext(deps, agentId, projectId);\n",
     [E_READ, E_WRITE, E_MEMBER],
     "ctx 还是按「对话挂的项目」组装 ⇒ 点名的项目不生效;存在与成员校验落在了错的项目上"),
    ("S5", SESSION,
     "    if (clientFacing) {\n      const gate = scopeGateAtCall(",
     "    if (clientFacing && false) {\n      const gate = scopeGateAtCall(",
     [E_CLOSED, E_PAUSED],
     "调用期不重过 scope 门 ⇒ 从一条进行中的对话能往已收口 / 已暂停的项目里写东西"),
    ("S6", SESSION,
     "        message: `工具调用被拒:${c.detail}${callProjectHint(clientFacing, c.reason)}`,\n",
     "        message: `工具调用被拒:${c.detail}`,\n",
     [E_404, E_MEMBER],
     "被拒时不附下一步 ⇒ 模型不知道该去查 id 还是别带"),
    ("S7", SESSION,
     "      conversationProjectId: projectId,\n",
     "      conversationProjectId: projectId ?? \"p1\",\n",
     [E_NOARG],
     "没挂项目的对话被硬塞一个缺省项目 ⇒ 不带 projectId 的调用落到了一个谁也没点名的项目上"),

    # ── A*:harness/authorize.ts ───────────────────────────────────────────────
    ("A1", AUTH,
     "    if (spec.clientFacing) return { ok: true };\n    if (INTAKE_CAPABILITIES.has(cap)) return { ok: true };\n",
     "    if (INTAKE_CAPABILITIES.has(cap)) return { ok: true };\n",
     ["业务经理拿到**完整**工具面", E_READ],
     "规则 0 的例外拿掉 ⇒ 业务经理在没挂项目的对话里又只剩三项能力"),
    ("A2", AUTH,
     "  \"project_list\",\n  \"conversation_list\",\n",
     "  \"conversation_list\",\n",
     [E_FREE, X_FREE],
     "project_list 被拿出「不用项目的工具」名单 ⇒ 没挂项目的对话里连项目都列不了(先有鸡还是先有蛋)"),
    ("A3", AUTH,
     "  \"project_list\",\n  \"conversation_list\",\n",
     "  \"project_list\",\n  \"tell_client\",\n  \"conversation_list\",\n",
     [E_NOARG],
     "tell_client 被登记成「不用项目」⇒ 没挂项目又没带 projectId 的播报不被拒,而它要往一个项目的对话里落"),
    ("A4", AUTH,
     "  return scopeGateAtSolve(cap, agent, project);\n}\n\nexport interface CallContext {",
     "  return { ok: true };\n}\n\nexport interface CallContext {",
     [E_CLOSED, E_PAUSED],
     "调用期那道门永远放行"),
    ("A5", AUTH,
     "  return [...PROJECT_FREE_TOOLS];\n",
     "  return [\"project_open\"];\n",
     ["业务经理:没挂项目又没带 projectId"],
     "拒绝时回灌的「现在能用的」名单不全 ⇒ 模型被指向一条死路(8-F)"),

    # ── R*:tools/registry.ts 派发器第 2.5 步 ──────────────────────────────────
    ("R1", REG,
     "            `先用 project_list 查到项目 id,再带上 projectId 重试(项目内的工具都收这个参数)`,\n",
     "",
     [E_NOARG, "业务经理:没挂项目又没带 projectId"],
     "拒绝里不说下一步"),
    ("R2", REG,
     "    const free = spec.clientFacing ? isProjectFreeTool(tool.name) : isIntakeCapability(tool.capability);\n",
     "    const free = isProjectFreeTool(tool.name);\n",
     ["「不用项目的工具」那份名单只对业务经理生效"],
     "其余角色也按工具名单判 ⇒ 项目经理在没有项目时拿到了 project_list"),
    ("R3", REG,
     "    const free = spec.clientFacing ? isProjectFreeTool(tool.name) : isIntakeCapability(tool.capability);\n",
     "    const free = isIntakeCapability(tool.capability);\n",
     [E_FREE, "不用项目也用得了的工具,在没有项目时照常可调"],
     "业务经理也按能力判 ⇒ project_list(与 project_read 共用一项能力)在没有项目时被拒"),
    ("R4", REG,
     "  if (ctx.project === null) {\n    const free = spec.clientFacing",
     "  if (ctx.project === null && false) {\n    const free = spec.clientFacing",
     # 2026-12-07:第二条的测试名在旧词清理(「接待会话」退场)里改过,点名同步 —— 取最稳的那一段。
     ["业务经理:没挂项目又没带 projectId", "其余角色一字没动:项目经理在没有项目的上下文里"],
     "派发器自己那一道拿掉 ⇒ 绕过会话包装层的调用带着 ctx.project === null 直接进工具"),

    # ── C*:tools/conversations.ts ─────────────────────────────────────────────
    ("C1", CONV,
     "  if (!EXCHANGE_KINDS.has(row.kind)) return false;\n",
     "",
     [E_ROW, E_ONLY],
     "tool / thinking 过程行被当成「你说的话」⇒ 模型把工具结果读成自己当初跟甲方说的话"),
    ("C2", CONV,
     "  if (WORK_LOG_LINE.test(row.content)) return false;\n",
     "",
     [E_ROW, E_ONLY],
     "行首 `[未播报]` 的工作记录被读成「你说过的话」"),
    ("C3", CONV,
     "        && speakerFacesClient(row.agentId);\n",
     "        ;\n",
     [E_ROW],
     "面向甲方的待办回合里,不面向甲方的角色说的话也被算进来"),
    ("C4", CONV,
     "      return row.todoKind !== null && clientFacingTodoKinds.includes(row.todoKind)\n",
     "      return true\n",
     [E_ROW],
     "内部待办叫醒的回合被算进来(不看 todo_kind)"),
    ("C5", CONV,
     "  return speakerFacesClient(row.agentId);\n}\n",
     "  return true;\n}\n",
     [E_ROW_OK],
     "019 之前没有封套的存量行不看说话人 ⇒ 内部角色的话也算"),
    ("C6", CONV,
     "    picked.sort(\n      (a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),\n    );\n",
     "",
     [E_BUSY],
     "跨页累计的行不按时间排 ⇒ 返回顺序乱"),
    ("C7", CONV,
     "    const rows = picked.slice(Math.max(0, picked.length - wanted));\n",
     "    const rows = picked.slice(0, wanted);\n",
     [E_PAGE, E_BUSY],
     "从头切 ⇒ 返回最旧的几条却写着「还有更早的」(写哨兵时自检抓到的那个 bug 原样重放)"),
    ("C8", CONV,
     "        hasMore = picked.length > wanted || page.more;\n",
     "        hasMore = false;\n",
     [E_PAGE],
     "永远说「到头了」⇒ 更早的读不到,而模型以为读完了"),
    ("C9", CONV,
     "    if ((beforeAt === null) !== (beforeId === null)) {\n",
     "    if (false) {\n",
     [E_HALF],
     "游标只给一半也被接受 ⇒ 猜另一半"),
    ("C10", CONV,
     "const MESSAGE_CHARS_MAX = 1500;",
     "const MESSAGE_CHARS_MAX = 15000;",
     [E_CLIP],
     "单条消息不截断 ⇒ 一条长文档吃光上下文"),
    ("C11", CONV,
     "      includeArchived: args[\"includeArchived\"] === true,\n",
     "      includeArchived: true,\n",
     [E_LIST],
     "归档的缺省也列出来"),
    ("C12", CONV,
     "      .filter((c) => wantProject === undefined || c.projectId === wantProject)\n",
     "      .filter(() => true)\n",
     [E_OFPROJECT],
     "按项目筛不生效"),
    ("C13", CONV,
     "    if (wantProject !== undefined && getProjectRow(ctx.db, wantProject) === null) {\n",
     "    if (false) {\n",
     ["直接派发(不经会话包装层)也拦得住"],
     "项目 id 不对也回「一条都没有」⇒ 把「id 错了」说成「没有」(直接派发那条路)"),

    # ── P*:runtime/projectContext.ts + turn.ts ────────────────────────────────
    ("P1", PCTX,
     "    .filter((c) => c.kind === \"open\" && c.id !== currentConversationId)\n",
     "    .filter((c) => c.kind === \"open\")\n",
     [E_RECENT, E_WIRE],
     "脚下这条对话也列进「你以前谈过的」⇒ 模型白读一遍自己在其中的那条"),
    ("P2", PCTX,
     "    .filter((c) => c.kind === \"open\" && c.id !== currentConversationId)\n",
     "    .filter((c) => c.id !== currentConversationId)\n",
     [E_RECENT],
     "项目对话 / 交付对话也被列进来(那是某个项目里的事,项目清单已经带出了 id)"),
    ("P3", PCTX,
     "const RECENT_CONVERSATIONS = 8;",
     "const RECENT_CONVERSATIONS = 20;",
     [E_RECENT],
     "摆的条数没有上限(正样本自检:夹具里有 10 条)"),
    ("P4", PCTX,
     "  return flat.length > 24 ? `${flat.slice(0, 24)}…` : flat;\n",
     "  return flat.length > 240 ? `${flat.slice(0, 240)}…` : flat;\n",
     [E_24],
     "开头不截短 ⇒ 一条长消息整段摆进任务正文"),
    ("P5", PCTX,
     "  if (rows.length === 0) return \"\";\n  const lines: string[] = [\n    \"## 平台记录:你最近和甲方谈过的(没挂项目的对话)\",\n",
     "  const lines: string[] = [\n    \"## 平台记录:你最近和甲方谈过的(没挂项目的对话)\",\n",
     [E_NONE],
     "一条都没有也摆一个空标题(每回合都出现的废话)"),
    ("P6", PCTX,
     "        renderRecentConversations(db, opts.currentConversationId ?? null),\n",
     "        renderRecentConversations(db, null),\n",
     [E_WIRE],
     "renderProjectContext 不把脚下这条交给它 ⇒ 排除不生效"),
    ("P7", PCTX,
     "    \"要看其中一条的来回用 `conversation_read`(带它的 id);全部对话用 `conversation_list`。\",\n",
     "    \"\",\n",
     [E_RECENT],
     "列了标题却不告诉它怎么读正文"),
    ("P8", PCTX,
     "      `    要细节用 \\`project_read\\`(参数 projectId 填 \\`${p.id}\\`);要接着做就用 \\`project_open\\` 开下一个。`,\n",
     "      `    要细节用 \\`project_read\\`(\\`${p.id}\\`);要接着做就用 \\`project_open\\` 开下一个。`,\n",
     [E_HINT_READ],
     "提示里不写参数名 ⇒ 模型照着旧习惯不带 projectId,被拒一次才知道要带"),
    ("P9", TURN,
     "  const ctx = renderProjectContext(opts.db, opts.agentId, pid, { currentConversationId: opts.sessionId });\n",
     "  const ctx = renderProjectContext(opts.db, opts.agentId, pid);\n",
     [E_WIRE],
     "回合没有把自己跑在哪条对话里交出去(接线断了)⇒ 脚下这条被列进「以前谈过的」"),

    # ── K*:登记与计数 ─────────────────────────────────────────────────────────
    ("K1", ROLE,
     "      \"conversation.read\",\n",
     "",
     ["业务经理 的 ceiling 与设计 2 一致", "conversation.read 只在业务经理的 ceiling 里"],
     "业务经理的 ceiling 里没有 conversation.read ⇒ 两个新工具对谁都不存在"),
    ("K2", CAP,
     "  \"conversation.read\": [\"conversation_list\", \"conversation_read\"],\n",
     "  \"conversation.read\": [\"conversation_list\"],\n",
     ["每条能力的工具列表与文档逐项一致", "conversation.read 只在业务经理的 ceiling 里"],
     "能力 → 工具的展开表里少了 conversation_read"),
    ("K3", REG,
     "  ...CONVERSATION_TOOLS,\n",
     "",
     ["ALL_TOOLS 里除 SDK 内置之外,每一个都在注册表里", "conversation.read 只在业务经理的 ceiling 里"],
     "两个新工具没登记进注册表 ⇒ 能力表声称有、实际没有(7-E 形态)"),

    # ── M*:提示词单元与新规则对得上 ───────────────────────────────────────────
    ("M1", ALIGN,
     "  项目内的工具要在**调用参数里带上 `projectId`**(项目 id 先用 `project_list` 查)。\n",
     "  项目内的工具照常调用。\n",
     [P_ALIGN],
     "align 不告诉它要带 projectId、id 去哪查"),
    ("M2", CORE,
     "- **记不起以前谈过什么**:`conversation_list` / `conversation_read` —— 那是你和甲方的往来。\n",
     "- **记不起以前谈过什么**:直接问甲方。\n",
     [P_HISTORY],
     "core 不再指那两个工具 ⇒ 模型不知道自己翻得到历史,只会从零问起"),
    ("M3", PROTO,
     "| 不带 = 这条对话挂的项目;这条对话没挂项目就必须带 |",
     "| 随意 |",
     [P_TABLE],
     "动词表里不说「不带 = 这条对话挂的项目」"),
    ("M4", CORE,
     "  (已结项的项目里只剩「读」和「开下一个版本」)。\n",
     "",
     [P_CLOSED],
     "core 不说已结项的项目里还剩什么"),
    ("M5", ALIGN,
     "**① 这条对话没有挂项目**",
     "**① 接待会话(这条对话没有挂项目)**",
     [P_NOWORD],
     "旧的「接待会话」说法回到提示词里(那个全局只有一条的会话已经不存在)"),
]

# 等价变异(纪律:不许静默删 —— 留在表里如实列出,汇总单列)。
RETIRED: dict[str, str] = {
    "S8": (
        "等价变异:`toolDeclaresProjectId: declaresProjectId(tool)` 改成恒 false —— 对自己声明 projectId 的工具,"
        "参数被剥掉之后它们回落到 `ctx.project.id`,而会话包装层已经把 ctx 换成点名的那个项目 ⇒ 结果相同。"
        "剥不剥的判据在纯函数那一层由 W6 钉着(那里能单独观察参数),这一层没有可观察的差别。"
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
    # 可选参数 = 只跑指定编号的变异(重跑单条时用:`python3 脚本 W1 C7`)。
    only = {a for a in sys.argv[1:] if a}
    originals: dict[str, bytes] = {}
    results: list[tuple[str, bool | None, str]] = []  # ok: True=RED / False=NOT-RED / None=RETIRED
    # 退役的条目要先入账:只留在 RETIRED、不在 MUTATIONS 里的那几条,循环根本走不到
    # ⇒ 汇总里「退役 0 条」会是一句假话(批 4 复核旧脚本时发现)。
    listed = {row[0] for row in MUTATIONS}
    for num, why in RETIRED.items():
        if num not in listed:
            results.append((num, None, why[0] if isinstance(why, tuple) else why))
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
            # 带着前面文件「最后一条变异」一起跑的 —— 假红与假不红两头都有(批 4 首轮实测)。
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
