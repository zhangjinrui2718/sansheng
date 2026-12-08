/**
 * 词语表 —— 全站**唯一一份**「这个词是什么意思」
 *
 * ── 它给谁看(2026-12-07,企业级打磨 P3 重写)────────────────────────
 *
 * 读者是**甲方**,不是读代码的人。此前每一条是「一行话 + 判据落在哪个文件 + 数据来自哪个端点」,
 * 关于页再把 34 条连同 id、文件路径、端点全文铺开 —— 那是一份写给自己的工程备注,6690 字。
 * 现在每条是三样,**没有一个代码标识符**:
 *
 *   · `term`   这是在说哪个词(弹层与关于页的小标题);
 *   · `line`   一句话(≤ 24 字)—— 屏上先读到的这一句;
 *   · `detail` 再多说一句:**跟甲方有关的后果**(所以你该怎么做 / 为什么会这样)。
 *
 * 「判据落在哪、数据从哪来」没有丢,挪进了每条上方的注释(给读代码的人;不上屏、不进产物)。
 *
 * ── 三条纪律(没变)──────────────────────────────────────────────────
 *
 *  1. **一条一行话**(`line` ≤ 24 字),摆在 `?` 里;`detail` 只许一句。
 *  2. **这里只装「解释」,不装「命名」。** 角色中文名只有一处(`ORG`),前端兜底
 *     是 `lib/vocab.ts` 的 `ROLE_LABEL`(由 `tests/web/role-names.test.ts` 逐字对照)。
 *     在词语表里再写一张名字表 = 造第二个真相源。
 *  3. **每条都必须有读者**:`tests/web/annotation-budget.test.ts` 会断言每个 id
 *     都在某个 `helpId=` 上被用到。声明了没人用的条目 = 本项目的 7-E 复发。
 *
 * ⚠️ **这里的话要过界面词表**(`UI_TERM_RULES`):不说「收口 / 排空器 / 忙闩 / 回合 / 环节」,
 * 不出现角色标识符。2026-12-07 之前这两个文件是词表哨兵的欠账(`NOT_YET`),P3 还清。
 * ⚠️ **`line` 是给人看的一句话,不是判据本身。** 判据永远在注释指向的那个函数里。
 */

/** 词语表 id —— 闭合联合,新增一项就要同时在某个页面上给它一个读者。 */
export type GlossaryId =
  // notice.stop / notice.compliance / notice.other 三条随项目页「平台记录」三段合一而
  // **合并成一条**(`notice.record`)—— 三段同源,2026-11-17。
  | "notice.record"
  | "client-question"
  | "ask"
  | "change"
  | "blocker"
  | "work.status"
  | "memory.sections"
  | "artifact.no-work"
  | "artifact.dangling"
  | "timeline"
  | "usage.cost"
  | "workspace.read"
  | "artifact.graph"
  | "work.deps"
  | "knowledge.corpus"
  | "harness.card"
  // 成员页 / 交付物 / 设置那几处(2026-10-26):悬停里压短的解释搬进点得开的 `?`
  | "member.runtime"
  | "member.todos"
  | "member.conversations"
  | "member.turn-events"
  | "agent.busy"
  | "artifact.body-index"
  | "artifact.drift"
  | "work.artifacts"
  | "harness.gates"
  | "harness.toolset"
  | "client-question.closed"
  | "settings.workdir"
  | "code-service.ignored"
  | "artifact.detail"
  // 2026-11-27(职责,039):设置页「职责」那一段。
  | "settings.duties"
  // 2026-11-28(自己的仓库与经验库,040):成员页角色配置卡的第二个折叠块。
  | "harness.own"
  // 2026-11-29(交付物放到飞书,041):「交付物」页的页头;设置页「飞书」那一节。
  | "deliverables.page"
  | "settings.feishu"
  // 2026-12-07(企业级打磨 P4):设置页「模型」那一段与思考深度;「通用」末尾的「重置」。
  | "settings.models"
  | "settings.thinking"
  | "settings.reset";

/** 这个词出现在哪一页 —— 关于页的「词语」按它分组。 */
export type GlossaryArea = "对话" | "项目" | "成员" | "记忆" | "设置";

export const GLOSSARY_AREAS: readonly GlossaryArea[] = ["对话", "项目", "成员", "记忆", "设置"];

export interface GlossaryEntry {
  /** 这是在说哪个词(2–8 字)。 */
  term: string;
  /** 一句话(≤ 24 字)—— 屏上先读到的这一句。 */
  line: string;
  /** 再多说一句:跟甲方有关的后果。 */
  detail: string;
  area: GlossaryArea;
}

export const GLOSSARY: Record<GlossaryId, GlossaryEntry> = {
  // 判据 lib/orgState.ts 的 needsAttention(停下且不会自己过去的才算需要你动作);
  // 来源 GET /api/projects/:id/messages 里 kind='system' 的行,按正文首行前缀分类。
  "notice.record": {
    term: "平台记录",
    line: "平台自动写下的运行记录",
    detail: "分两类:「需要你动作」是停下来等你处理的,其余只是过程记录。",
    area: "项目",
  },
  // 判据 ProjectDetail.pendingQuestions(持久台账,关掉页面还在);
  // 来源 GET /api/projects/:id(kind='client_question' 的工件)+ client_questions 表。
  "client-question": {
    term: "待你回答",
    line: "向你提的问题,等你答复",
    detail: "答复会存进项目记录,之后做决定以它为准;关掉页面它也还在。",
    area: "对话",
  },
  // 判据 契约裁决「甲方看不到横向沟通」⇒ 这一区只读,不进待答队列;
  // 来源 GET /api/projects/:id/asks(AskView)。
  ask: {
    term: "内部协作",
    line: "角色之间的往来,给你看过程",
    detail: "他们自己商量,不需要你参与,也不会变成要你回答的问题。",
    area: "项目",
  },
  // 判据 契约 ChangeStatus 闭集(proposed|under_review|accepted|implemented|rejected);
  // 来源 GET /api/projects/:id/changes(ChangeView)。
  change: {
    term: "变更",
    line: "对方案的修改提议",
    detail: "每一条都走:提出、评审、接受或拒绝、实施。",
    area: "项目",
  },
  // 判据 契约 BlockerSeverity / BlockerStatus 闭集;
  // 来源 GET /api/projects/:id/blockers。
  blocker: {
    term: "阻塞",
    line: "让活停下来、绕不过去的事",
    detail: "按严重程度分档;严重的会立刻有人向你说明。",
    area: "项目",
  },
  // 判据 契约 WorkStatus(open|in_progress|blocked|done|failed|cancelled);
  // 来源 GET /api/projects/:id/works;状态标签只有一份(lib/vocab.ts 的 WORK_STATUS_LABEL)。
  "work.status": {
    term: "工作项状态",
    line: "每条工作项同一时刻只有一个状态",
    detail: "取值是固定的几种,不会出现别的说法;标签见工作项页。",
    area: "项目",
  },
  // 判据 是「会不会淡忘」:记忆会淡忘,知识语料只读索引 —— 见 docs/DESIGN-KNOWLEDGE.md;
  // 来源 记忆 = GET /api/profile + /api/memory/fragments;语料 = GET /api/knowledge。
  "memory.sections": {
    term: "记忆的三段",
    line: "画像与碎片关于你,语料关于项目",
    detail: "关于你的会随时间淡忘;语料是从对话和产出里自动整理的,只读。",
    area: "记忆",
  },
  // 判据 ArtifactView.workId 可空;决策 / 甲方问答本来就不由某条工作项产出;
  // 来源 GET /api/projects/:id/artifacts。
  "artifact.no-work": {
    term: "不挂工作项的工件",
    line: "有些工件不属于任何一条工作项",
    detail: "比如决定、问答、结项结论 —— 它们是对话里直接产生的。",
    area: "项目",
  },
  // 判据 lib/workGraph.ts 的悬空边处置(如实报出,不静默丢);
  // 来源 GET /api/projects/:id/artifacts + /works。
  "artifact.dangling": {
    term: "找不到所属工作项",
    line: "工件指向了一条已不存在的工作项",
    detail: "多出现在工作项被合并或取消之后;工件本身还在。",
    area: "项目",
  },
  // 判据 lib/timeline.ts(纯函数:x = 时间,不做力导向求解);
  // 来源 works + artifacts + GET /api/projects/:id/live。
  timeline: {
    term: "推进图",
    line: "横轴是时间,每条工作项一道",
    detail: "点一条,下面显示它的产出。",
    area: "项目",
  },
  // 判据 当前没有预算闸门(用户裁决:先只做 observation);
  // 来源 GET /api/projects/:id/usage(窗口 = 含今日共 7 个本地日历日;「平台回合」那桶 = 不挂在任何工作项上的花费)。
  "usage.cost": {
    term: "成本",
    line: "只记录花了多少,不会因花钱停下",
    detail: "数字是模型用量的折算;现在没有预算上限,也不会自动停。",
    area: "项目",
  },
  // 判据 design §4.4 P0 —— 只读,不建目录、不写文件(docs/DESIGN-WORKSPACE.md);
  // 来源 GET /api/projects/:id/workspace(深度上限 3 层 / 500 条,到界 truncated=true)。
  "workspace.read": {
    term: "文件系统",
    line: "项目文件夹里现在有什么",
    detail: "只读:这里不新建、不改动文件;列表不全时会标出来。",
    area: "项目",
  },
  // 判据 lib/artifactGraph.ts(实线依据 / 虚线答复 / 点线拆解;反向边不画、只点名);
  // 来源 GET /api/projects/:id/artifacts(含 workId 为空的决策与问答)。
  "artifact.graph": {
    term: "工件关系图",
    line: "每个点是一份工件,线是先后",
    detail: "从左到右读;实线是依据,虚线是答复。",
    area: "项目",
  },
  // 判据 lib/workGraph.ts —— 子项 → 父项、前置 → 本条;
  // 来源 GET /api/projects/:id/works + project_assignments。
  "work.deps": {
    term: "依赖图",
    line: "谁在等谁:箭头从先做的指向后做的",
    detail: "实线是整体与部分,虚线是先后依赖。",
    area: "项目",
  },
  // 判据 lib/knowledgeState.ts 的 corpusStatus(量级 / 时效 / 行与索引是否一致);
  // 来源 GET /api/knowledge 与 GET /api/knowledge/chunks(q 有值 = 检索,没值 = 按时间浏览)。
  "knowledge.corpus": {
    term: "知识语料",
    line: "从对话和产出里自动整理的资料",
    detail: "角色干活时会查它;你只能看,它随项目里的记录更新。",
    area: "记忆",
  },
  // 判据 ROLE_SPECS.ceiling / writeKinds 是代码内常量;
  // 来源 GET /api/harness(单元读盘状态、集合文件状态、备份数)。
  "harness.card": {
    term: "角色配置",
    line: "说法可以改,能做的事改不了",
    detail: "能调的是每个角色的提示词;权限边界是写死的。",
    area: "成员",
  },
  // 判据 transport/views.ts 的 memberActivity 视图(忙闩与工作项两路合读);
  // 来源 GET /api/projects/:id/live 与 GET /api/projects/:id 的 memberActivity。
  "member.runtime": {
    term: "此刻",
    line: "在跑与欠着活是两回事",
    detail: "在跑是此刻正在执行;欠着活是有活该他做、还没开始。",
    area: "成员",
  },
  // 判据 runtime/pendingWork.ts 与 runtime/dispatcher.ts 的 collectTodos;
  // 来源 GET /api/projects/:id 的 memberActivity.todos 与 exhaustedTodos。
  "member.todos": {
    term: "手上与欠着的活",
    line: "现在能做、要等条件、不再自动重试",
    detail: "「不再自动重试」是连续几次没推进后的停止,需要你过问。",
    area: "成员",
  },
  // 判据 transport/http.ts 的 agentConversations(只取本人发言与甲方的话);
  // 来源 GET /api/projects/:id/agents/:agentId/conversations。
  "member.conversations": {
    term: "他说了什么",
    line: "这个角色说过的全部内容",
    detail: "包括对你的回答和与别的角色的往来;只能看。",
    area: "成员",
  },
  // 判据 runtime/turn.ts 每次工具调用结束就写 turn_events(migration 035);有结束行才算已结束;
  // 来源 GET /api/projects/:id/agents/:agentId/turn-events。
  "member.turn-events": {
    term: "他做了什么",
    line: "这个角色每一步操作的时间线",
    detail: "查资料、写文件、运行命令都记下来;没结束的一轮会标「未结束」。",
    area: "成员",
  },
  // 判据 transport/hub.ts 的 runningTurns(宿主内存,重启清零)对照 works 表;
  // 来源 GET /api/projects/:id/live 的 runningTurns。
  "agent.busy": {
    term: "在跑",
    line: "此刻的实时状态,服务重启会清零",
    detail: "它和工作项的状态是两回事:重启后没有谁在跑,但活还等着被接手。",
    area: "成员",
  },
  // 判据 storage/repo/artifacts.ts 的 body_path / body_sha256 / body_bytes 三列;
  // 来源 GET /api/artifacts/:id/content?at=<sha>(现读)。
  "artifact.body-index": {
    term: "正文存在哪",
    line: "记录里只存位置,正文在项目文件夹里",
    detail: "所以项目文件夹不要手动挪动或改名。",
    area: "项目",
  },
  // 判据 workspace/git.ts 的 housekeepingCommit(回合边界重算 sha 与字节数);
  // 来源 GET /api/artifacts/:id/content 与 artifacts.body_sha256。
  "artifact.drift": {
    term: "被改动过",
    line: "文件在平台记录之后被改动过",
    detail: "多半是有人手动改了文件;记录与文件内容可能不一致。",
    area: "项目",
  },
  // 判据 runtime/execution.ts 的产出判据(work_id + 作者 + kind 不在「关于」那一类里);
  // 来源 artifacts 表按 work_id 关联。
  "work.artifacts": {
    term: "产出",
    line: "这条工作项做出来的东西有几份",
    detail: "决定、问答这类不算,它们不挂在一条工作项上。",
    area: "项目",
  },
  // 判据 harness/authorize.ts 的 solveToolset(求解期)与 authorizeCall(调用期);
  // 来源 ROLE_SPECS[].ceiling ∧ harness/tools/{role}.json ∧ 执行点。
  "harness.gates": {
    term: "权限怎么判",
    line: "每个操作过三道检查才会放行",
    detail: "角色能做的、在这个项目里允许的、这一次调用允许的;越权会被拒绝并记下来。",
    area: "成员",
  },
  // 判据 harness/authorize.ts 的 solveToolset(出厂上限 ∩ 工具清单);写面 PUT /api/harness/tools/:role 与 …/reset
  // (2026-11-15 起页面上可勾选 —— 此前这条还写着「去数据目录里手写文件」);来源 GET /api/harness 的 toolSet。
  "harness.toolset": {
    term: "可用工具",
    line: "每个角色能用哪些工具",
    detail: "想收窄,在「角色配置」页勾选;想放宽只能改程序。",
    area: "成员",
  },
  // 判据 storage/repo/clientQuestions.ts 的 listAllClientQuestions(终态项目被排除);
  // 来源 GET /api/client-questions 的 fromClosedProjects。
  "client-question.closed": {
    term: "已结项项目的提问",
    line: "项目结项后,没答的问题不再等你",
    detail: "问题和记录都还在项目页,只是不再算作待办。",
    area: "对话",
  },
  // 判据 workspace/root.ts 的 sessionCwd(项目根无条件返回);
  // 来源 settings.json 的 workspace 段。
  "settings.workdir": {
    term: "工作目录",
    line: "角色运行命令、读写文件的地方",
    detail: "改了之后要重启服务才生效。",
    area: "设置",
  },
  // 判据 codeservice/git.ts 的现场核对(ignoredFiles 按 servicePath 算);
  // 来源 artifacts.metadata_json 的 ignoredFiles。
  "code-service.ignored": {
    term: "没进版本库的文件",
    line: "有些文件被排除在代码仓库之外",
    detail: "比如依赖包、密钥、临时文件;交付的代码服务里不包含它们。",
    area: "项目",
  },
  // 判据 transport/http.ts 的 GET /api/artifacts/:id(列表字段可能不是全量);
  // 来源 GET /api/artifacts/:id。
  "artifact.detail": {
    term: "工件详情",
    line: "打开时内容是从文件里现读的",
    detail: "列表上只有标题与时间;正文以打开时读到的为准。",
    area: "项目",
  },
  // 判据 runtime/duty.ts 的 dueDutyPhase(到点开工、活落定了收工);
  // 来源 GET /api/duties 读 duties / duty_runs 两张表。
  "settings.duties": {
    term: "职责",
    line: "你安排的常设事务,到点自动开工",
    detail: "到点后他自己开工、做完自己写小结;同一件事同时只跑一轮。",
    area: "设置",
  },
  // 判据 harness/ownTools.ts 扫他的仓库得出(仓库就是真相);停用 = agent_tool_disables 一行,只过滤不改写;
  // 来源 GET /api/harness/own/:role · PUT /api/harness/own/:role/tools/:name。
  "harness.own": {
    term: "他自己的工具",
    line: "角色可以自己写工具,下一轮就能用",
    detail: "不需要你批准;你只有「停用」这一个刹车。",
    area: "成员",
  },
  // 判据 transport/views.ts 的 toProjectDeliverables(待你验收与结项门同一条判据;计数服务端算);
  // 来源 GET /api/projects/:id/deliverables · deliverable_publications 表(只认 ok 的行)。
  "deliverables.page": {
    term: "交付物",
    line: "一个项目交给你的全部东西",
    detail: "文档类的会先放到飞书,带着飞书地址;代码类的给仓库地址。",
    area: "项目",
  },
  // 判据 runtime/dispatcher.ts 的 publish_deliverables 规则与交付规则里的 awaitsFeishuDoc;
  // 来源 settings.json 的 feishu 段 · GET /api/feishu/status。
  "settings.feishu": {
    term: "交付到飞书",
    line: "文档交付物先放到飞书,再交给你",
    detail: "没放上去的不会交付;飞书连不上时会过一会儿再试,并通知你。",
    area: "设置",
  },
  // 判据 infra/settingsApply.ts 的 applySettingsPatch(一条 = 供应商 + 模型 + 密钥;activeProviderId 指默认那条,
  // roleModels 按角色覆盖);host/serve.ts 的 reapplySettings(换模型的角色下一轮换会话)。
  // 来源 settings.json 的 providers / activeProviderId / roleModels · GET /api/providers(可选的供应商与模型)。
  "settings.models": {
    term: "模型服务",
    line: "一条能用的模型:供应商、模型加密钥",
    detail: "五个角色默认都用同一条;加了两条以上可以按角色指定,也可以留一条备用的。",
    area: "设置",
  },
  // 判据 runtime/agentRuntime/pi/session.ts 的 thinkingLevel(原样交给 SDK;"off" 必须显式传,不传不是关闭)。
  // 来源 settings.json 里每一条模型服务的 thinkingLevel。
  "settings.thinking": {
    term: "思考深度",
    line: "模型回答之前想多久",
    detail: "想得越深越周全,也越慢、越贵;日常用「中」就好。",
    area: "设置",
  },
  // 判据 host/reset.ts 的 PLATFORM_DATA_TABLES(只清这些表、不动任何文件);serve.ts 的 reset 先丢常驻会话。
  // 来源 POST /api/reset 的响应(cleared / totalRows)。
  "settings.reset": {
    term: "重置",
    line: "清空所有项目、对话和记忆",
    detail: "设置、密钥与角色的配置会保留;清掉的东西找不回来。",
    area: "设置",
  },
};

/** 已知限制按哪一类分 —— 关于页按它分组。 */
export type GapArea = "安全" | "花费" | "运转";

export const GAP_AREAS: readonly GapArea[] = ["安全", "花费", "运转"];

/**
 * 已知限制 —— 这块界面现在**说不到 / 做不到**的地方,由 `features/about/AboutPage.tsx` 全文列出。
 *
 * ⚠️ 它存在的理由与 `runtime: "unavailable"` 那条纪律同源:**做不到就说做不到**。
 * 写下来,否则下一次读它的人会把缺口当成结论(AGENTS.md「7-E」那一类)。
 *
 * `why` 说清「为什么现在是这样」—— **不是**「以后再说」;证据落点(文件 / 端点)在每条上方的注释里。
 */
export interface KnownGap {
  /** 一句话:什么是缺的 / 什么是会骗人的。 */
  what: string;
  /** 为什么现在是这样。 */
  why: string;
  area: GapArea;
}

export const KNOWN_GAPS: readonly KnownGap[] = [
  // 落点 docs/SECURITY-NOTES.md §4 · runtime/agentRuntime/pi/session.ts 的工具面
  {
    what: "跑命令的工具没有隔离",
    why: "角色运行命令时,用的是你这台电脑的账号权限:读得到项目文件夹、连得了网。要不要隔离、怎么隔离,是一个单独的决定。模型密钥从 2026-11-28 起不会再被它读到。",
    area: "安全",
  },
  // 落点 mcp/solve.ts 的 solveOwnMcp · docs/DESIGN-PLATFORM.md「自己的仓库与经验库」
  {
    what: "角色自己接的外部工具也没有隔离",
    why: "他写进自己仓库的外部工具直接进他自己的会话,同样以你的账号权限运行;你只有「停用」这一个刹车。",
    area: "安全",
  },
  // 落点 tools/experience.ts · runtime/ownKitContext.ts · migrations/040_own_kit.sql
  {
    what: "经验库里的外部资料没有可信度标记",
    why: "调研得来的条目会跟着角色进以后每一个项目。平台只要求「带出处」,判不了内容可不可信。",
    area: "安全",
  },
  // 落点 docs/DESIGN-KNOWLEDGE.md §7.1 · tools/knowledge.ts
  {
    what: "语料不区分来源",
    why: "平台判不出一段文字是不是从外网抓来的。角色检索时已按项目隔离;你在这里可以跨项目看。",
    area: "安全",
  },
  // 落点 GET /api/projects/:id/usage(byAgent / byWork / byDay)
  {
    what: "成本只记录,没有上限",
    why: "不会因为花钱多而拦下、警告或自动停。",
    area: "花费",
  },
  // 落点 src/platform/host/serve.ts 的 decideFailover / failoverCandidatesOf
  {
    what: "换模型供应商是整体切换",
    why: "一家出问题时换到另一家,所有会话一起换,没有按会话单独选的;换过去之后也不会自动换回。",
    area: "运转",
  },
  // 落点 GET /api/diagnostics/provider-failover · src/platform/storage/repo/sessions.ts
  {
    what: "供应商切换的历史只是汇总",
    why: "设置页里能看到最近 20 次;要按项目、按周统计,现在还做不到。",
    area: "运转",
  },
  // 落点 src/platform/mcp/piConfig.ts · GET /api/mcp/servers
  {
    what: "外部工具的连接状态读不到",
    why: "有没有连上,平台现在看不到;连不上的话,只会在角色用到时报错。",
    area: "运转",
  },
  // 落点 src/platform/storage/repo/clientQuestions.ts 的 listAllClientQuestions
  {
    what: "已结项项目里没答的问题不再提醒",
    why: "项目结项后不会再有角色来处理;问题和记录都还在项目页。",
    area: "运转",
  },
  // 落点 components/settings/dutyStatus.ts 的 scheduleLine · runtime/providerBrake.ts
  {
    what: "职责「到点了」不等于马上开工",
    why: "模型供应商限流、当天排满、或连续几次没推进的时候,到点也不会动。有没有真的在做、花了多少,看那条职责自己的项目页。",
    area: "运转",
  },
  // 落点 web/src/stores/conversations.ts 的 inFlight · members/AgentConversations.tsx
  {
    what: "「在跑」只在连着服务时看得见",
    why: "它来自实时连接,不是存下来的记录;断线时这一块会空,重连后恢复。",
    area: "运转",
  },
];
