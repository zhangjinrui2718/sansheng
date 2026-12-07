/**
 * 平台 HTTP / WS 协议(前后端共同契约)
 *
 * ── 与旧 `shared/types/ws.ts` 的关系 ──────────────────────────────
 *
 * 旧协议是**会话为中心**的:`conversationId` 出现在几乎每一条事件里,34 个
 * ServerEvent 覆盖了 MessageBus / executor 回调 / orchestrator plan 这些
 * **在新架构里已经不存在**的机制。
 *
 * 新协议是**项目为中心**的:
 *   - 「项目」是一等实体(设计 1 §0.1 问题三:一切以对话为界 = 项目活不过一轮对话)
 *   - 每个项目**一条连续对话**(2026-10-04 经 jev 校准,p=0.82)——
 *     项目即上下文容器,用户切项目 = 切上下文
 *   - `client_question` 取代旧的 `pending_question`:它是**工件**,不是瞬态消息
 *
 * 事件从 34 个收敛到 12 个。
 *
 * ── 这份文件是单一真相 ──────────────────────────────────────────
 *
 * server 侧**只允许 type-only import** 它(不得 value-import `@shared/*`,
 * 否则会把 shared 拉进 server 的运行时依赖图 —— 见项目 AGENTS.md)。
 * 前端正常 value-import。
 *
 * ⚠️ 与旧 `shared/types/ws.ts` 的一大区别:旧文件头部写着「server 侧真身在
 * agentKernel.ts,两边各自定义,字段必须逐字一致」—— 那是**靠人同步**。
 * 新协议不这么干:两边共用这一份,类型不一致会**编译失败**。
 */

// ── 领域闭集 ────────────────────────────────────────────────────
//
// ⚠️ **这些取值不是我凭印象写的,是从代码里的常量逐个核出来的**
// (authorize.ProjectStatus / BLOCKER_STATUSES / CHANGE_STATUSES /
//  ARTIFACT_STATUSES / ARTIFACT_KINDS)。
//
// ProjectStatus 的真身在 `src/platform/harness/authorize.ts` —— 它同时被
// storage/repo/projects.ts 与 migrations/007 的 CHECK 引用,**平台侧只有这一处
// 定义**。第一版我在这里写成了 `active | paused | closed`,三个里有两个是错的
// (`closed` 根本不存在,真实的是 `done` / `abandoned`)。
// 第一版我把 BlockerStatus 写成了 `open | resolved | wontfix` —— 那三个里
// 有两个根本不存在。前端拿到不存在的取值只会静默显示成未知状态,
// 而这类"契约与实现不符"的缺陷在联调时最难定位。
//
// 改动这里的任何一条之前,先去 src/platform/storage/repo/ 与
// src/platform/identity/role.ts 核对常量。

export type ProjectRole =
  | "business_manager"
  | "project_manager"
  // 2026-10-08:执行角色按**产出形态**一分为二(原 `worker`)。
  // `research_worker` 交信息(文档 / 伪代码 / 架构图 / 汇报材料),
  // `coding_worker` 交能跑的东西(可独立部署到 Docker 的代码服务)。
  | "research_worker"
  | "coding_worker"
  | "quality_reviewer";

export type Specialization = "engineering" | "algorithm" | "data";

export type ProjectStatus = "draft" | "active" | "paused" | "done" | "abandoned";

/**
 * 项目在**读面上**的生命周期状态 = 库里的 5 个取值 + 一个**派生**取值「待收货」。
 *
 * ── 为什么「待收货」不是 `projects.status` 的一个取值(029)────────
 *
 * `projects.status` 的 CHECK 是闭合集,加一个取值要**重建表**,而那张表有
 * **14 张 ON DELETE CASCADE 的子表**(实测 `PRAGMA foreign_key_list`)——
 * 026 的探针已经证明:数据少的时候那种重建**不报错而静默清空子表**。
 * 为一个**完全可以从别的表算出来**的状态去动 14 张表的级联,是把一个查询
 * 换成一次数据风险(完整论证见 `migrations/029_delivery_verdicts.sql` 文件头)。
 *
 * 判据只有一条,落在 `delivery_verdicts` 上:
 * **存在「已交付(有交付会话)且没有甲方裁决」的交付物** ⇒ 显示为 `awaiting_acceptance`。
 * 组织这边项目仍然是 `active`(`projects.status` 不变,排空器照常扫它 ——
 * 甲方拒收要有人返工,球在甲方那边不等于组织停摆)。
 *
 * ⚠️ **它只在读面上出现**:库里的 `status` 列仍取 `ProjectStatus`,
 * `GET /api/projects?status=` 这个筛选参数也仍取 `ProjectStatus`(派生取值
 * 不是一个可以筛的库事实 —— 拿它去筛只会得到空数组,而空数组看起来像
 * 「没有这样的项目」)。
 */
export type ProjectLifecycleStatus = ProjectStatus | "awaiting_acceptance";

/** 甲方对一份交付物的裁决(029)。**只有甲方能写**,任何角色都没有这个能力。 */
export type DeliveryVerdict = "accept" | "reject";

export type WorkStatus =
  | "open"
  | "in_progress"
  | "blocked"
  | "done"
  | "failed"
  | "cancelled";

/**
 * 质检那一半的状态(`works.review_state`,migration 013;D7,2026-11-17 起进读面)。
 * 与 `WorkStatus` 是**两个轴**:status 管「这条活干完没有」,review_state 管
 * 「干完了的那条,质检看过没有」。`pending` = 做完了、质检还没看。
 */
export type WorkReviewState = "none" | "pending" | "done";

export type ArtifactKind =
  | "decision"
  | "note"
  | "evidence"
  | "hypothesis"
  | "project_brief"
  | "work_brief"
  | "meeting_note"
  | "review_finding"
  | "change_record"
  | "client_question"
  // 交付物:项目经理在根工作项上写下的整合产物(设计 1 §2.11.5,C2 新增)。
  // 顺序与 `identity/role.ts` 的 `ARTIFACT_KINDS` / `migrations/016` 的 CHECK 末尾一致。
  | "deliverable";

export type ArtifactStatus = "open" | "accepted" | "rejected" | "superseded";

/**
 * 交付物类型(migration 025 / 026)。**只有真正有写入口的类型才在这里。**
 *
 * 与 `src/platform/storage/repo/artifacts.ts` 的 `DELIVERABLE_TYPES` 逐项相同 ——
 * 由 `tests/platform/deliverable-types.test.ts` 的跨边界对照钉住。
 *
 *   · `html_report`  —— 「凡是只有信息交付的」:技术方案 / 架构图 / 汇报材料 /
 *     评审结论 / 说明书。正文是一份自包含 HTML,读面在禁用脚本的沙箱 iframe 里渲染。
 *   · `code_service` —— **代码服务**(026 新增,用户原话:「一个 git 仓库,
 *     然后这个仓库可以独立部署到 docker 上面」)。交付物的坐标(仓库路径 / 分支 /
 *     HEAD / Dockerfile / 服务名与端口)写在 `metadata`,而**写入口是带校验的**:
 *     平台当场去盘上核对那个仓库真的存在、真的是 git 仓库、HEAD 就是记的那个提交、
 *     根目录真的有 Dockerfile(`src/platform/codeservice/`)。所以「写个字段就算交付」
 *     这条路是不通的。
 *
 * 更远的类型(仓库上的某几个提交、镜像、部署实例)**刻意不在这里**:预留靠的是
 * `artifacts.deliverable_type` 这一列的结构(加一种类型 = 纯加法),
 * 不是提前往闭集里塞一个平台造不出来的值(7-E:`enabledTools` 那四个名字)。
 */
export type DeliverableType = "html_report" | "code_service";

/**
 * 交付物**给谁看**(042,2026-11-30)。
 *
 * ⚠️ 真机现场:一个项目交出 17 份交付物,甲方在验收清单里看到 9 份,飞书里躺着
 * 30 份文档 —— 而**该给的只有一份**(成稿)。其余是「工序记录」(取证摸底 / 某一节的
 * 写作小结 / 返工记录):它们是**证据**,不是成品。
 *
 * 两者在库里原本**完全同形**(kind/status/产出边都一样)⇒ 平台分不出,于是它们
 * 照样被交付、照样进验收、照样进飞书。这一维就是那个「分不出」的解药。
 */
export type DeliverableAudience = "client" | "internal";

export type AskStatus =
  | "open"
  | "answered"
  | "escalated"
  | "cancelled"
  | "expired";

export type BlockerSeverity = "low" | "medium" | "high" | "critical";

export type BlockerStatus =
  | "open"
  | "acknowledged"
  | "resolved"
  | "deferred"
  | "rejected";

export type ChangeStatus =
  | "proposed"
  | "under_review"
  | "accepted"
  | "implemented"
  | "rejected";

// ── 视图对象(前端读到的形状;不是数据库行,字段已解析成人话)──────────

export interface MemberView {
  id: string;
  role: ProjectRole;
  displayName: string;
  specialization: Specialization | null;
}

export interface ProjectSummary {
  id: string;
  /**
   * 这个项目的**项目对话**(`kind='project'`,每个项目恰一条)的 id(migration 043)。
   * ⚠️ **可省**:还没有那条对话时(项目刚建、一个字没说过)与读面没算它时都不出现 ——
   * 不是 `null` 的第三种意思。前端要去那条对话时经 `app/router.ts` 的
   * `toProjectConversation`:带了这个 id 就直接给那条对话的地址;没带才退到按项目的
   * 旧地址 `#/chat?project=<id>`(由地址助手重定向到项目对话)。
   */
  conversationId?: string;
  name: string;
  client: string;
  goal: string;
  /**
   * 结构化验收判据(migration 031;以终为始的工程化)。空数组 = 还没有
   * 结构化判据 —— 判据躺在 goal 文本里。质检逐条审、ask_client 锚点引用
   * 的都是这份数据。
   */
  acceptanceCriteria: string[];
  /**
   * 生命周期状态。**`awaiting_acceptance`(待收货)是派生值**,判据见
   * {@link ProjectLifecycleStatus} —— 库里的 `projects.status` 仍然是 `active`。
   */
  status: ProjectLifecycleStatus;
  /**
   * D1 升级(2026-11-17):此刻占着忙闩的回合数(宿主内存聚合)。
   * ⚠️ **只在宿主装配给了 live 快照时才有** —— 没有它(纯 HTTP 装配 / 测试)
   * 这个字段不出现,而**不是**写成 0(读不到 ≠ 没人跑)。左栏「在跑」组的判据。
   */
  runningTurns?: number;
  /**
   * 这个项目是**某条职责的工作间**(039,2026-11-27)。普通项目**不带**这个字段
   * (不是写成 `null`)—— 左栏据此打「职责」标记;字段不在 = 普通项目。
   */
  duty?: DutySummary;
  createdAt: number;
  /** 该项目的规模概览 —— 列表页直接用,不必再拉详情 */
  counts: {
    works: number;
    openWorks: number;
    /**
     * D3(2026-11-17):**等你确认开工**的工作项数(>0 ⇒ 对话页出现「计划」卡,
     * 确认之前平台不派工、不花用量)。
     */
    unconfirmedWorks: number;
    artifacts: number;
    /** **等甲方答的**问题数。这是左栏徽标的来源。 */
    pendingQuestions: number;
    openBlockers: number;
    /**
     * **等甲方验收的交付物数**(已交付、还没裁决)。
     *
     * 与 `pendingQuestions` 并列,理由相同:它是「有事在等你」的另一半。
     * 少了它,「待收货」只能靠项目名旁边那个状态字看出来,而一个**不带计数**
     * 的标记等于「有事在等你」没人知道 —— 真机第一条 `client_question` 就是
     * 这么被漏掉的(见 `components/client/ClientQuestionDock.tsx` 的文件头)。
     */
    pendingAcceptance: number;
    /**
     * D1 升级(2026-11-17):卡在 `failed` 的工作项数 —— 左栏「停着」组的判据
     * (db 就能算,恒有)。
     */
    failedWorks: number;
  };
}

/**
 * 一份**已经交给甲方、还没有拿到裁决**的交付物(「待收货」清单的一条)。
 *
 * ⚠️ 它只包含**已交付**的:甲方没收到货,谈不上验收。所以这份清单为空
 * **不等于**「没有交付物」—— 可能是「还没交付」(那是 `handover` 回合的活)。
 */
export interface AwaitingAcceptanceView {
  readonly artifactId: string;
  readonly title: string;
  /** 交付那条会话是什么时候开出来的(= 平台把货交出去的时刻) */
  readonly deliveredAt: number;
  /** 交付物类型。`null` = 026 之前的存量交付物(读面必须先看 kind) */
  readonly deliverableType: DeliverableType | null;
  /**
   * 这份交付物在飞书的那份文档(041,2026-11-29)—— 验收那一行不用再发请求就能给出
   * 「在飞书打开」。**可选**:没放到飞书的、041 之前的读面都是「没有这一项」。
   */
  readonly docUrl?: string | null;
}

/**
 * 一个项目的**全部交付物**,一次端出来(041,2026-11-29;`GET /api/projects/:id/deliverables`)。
 *
 * ── 它治的是什么病 ─────────────────────────────────────────────
 *
 * 真机(2026-11-29):9 份交付物在等甲方验收,每一份是一条独立对话线里的验收行,
 * 散在对话页里 —— 用户原话「让我验收的东西,我都找不到在哪里」。
 * 这份读面是「交付物」那一页的全部数据:一份不多、一份不少,计数由服务端算。
 */
export interface ProjectDeliverablesView {
  readonly projectId: string;
  readonly projectName: string;
  readonly projectStatus: ProjectStatus;
  /** 设置里「文档交付物必须先放到飞书」开着没有。 */
  readonly publishRequired: boolean;
  /** 飞书此刻通不通(进程级瞬时状态;读不到就是 `unavailable`,不编)。 */
  readonly feishu: FeishuHealthView;
  readonly items: DeliverableRowView[];
  /** **服务端算的计数** —— 读面不许自己数(会与左栏徽标漂开)。 */
  readonly counts: {
    readonly total: number;
    /** 已交付、甲方还没表态(与 `ProjectSummary.counts.pendingAcceptance` 同一个判据) */
    readonly awaitingAcceptance: number;
    readonly accepted: number;
    readonly rejected: number;
    /** 已定稿、还没交付给甲方 */
    readonly notDelivered: number;
    /** 按设置必须先放到飞书、而还没放成功的 */
    readonly unpublished: number;
    /**
     * **内部记录**有几份(042,2026-11-30):取证摸底 / 某一节的小结 / 返工记录 ——
     * 留档给质检与作者看,**不交给甲方**。它们在列表里,但不占上面任何一个数。
     */
    readonly internal: number;
  };
  /** 这个项目在飞书的文件夹(还没建过就是 null)。 */
  readonly folder: { readonly url: string | null } | null;
}

/** 交付物页的一行:工件本身 + 它的飞书文档 + 交付与裁决的进展。 */
export interface DeliverableRowView {
  readonly artifact: ArtifactView;
  /** 已放到飞书的那些文档(发布先后升序;空数组 = 还没放到飞书)。 */
  readonly docs: readonly DeliverableDocView[];
  /** 这一份按设置是不是「必须先放到飞书」(文档类型 + 开关开着)。 */
  readonly docRequired: boolean;
  /** 交付线(平台把货交出去时开的那条对话);还没交付就是 null。 */
  readonly delivery: { readonly sessionId: string; readonly deliveredAt: number } | null;
  /** 甲方的全部裁决,时间升序(拒收的理由就在这里;改判历史一条不丢)。 */
  readonly verdicts: readonly RecentDeliveryVerdictView[];
  /** 挂在哪条工作项上(标题;没有产出边就是 null)。 */
  readonly workTitle: string | null;
}

/**
 * 一份交付物对应的一份飞书文档(041)。
 *
 * ⚠️ `status='incomplete'` 的那些**不在这里**:飞书那边建出了文档但读回核对没过,
 * 它不算「已放到飞书」—— 列出来会让甲方点开一份缺了尾巴的文档还以为那就是交付物。
 */
export interface DeliverableDocView {
  readonly host: "feishu";
  readonly docToken: string;
  readonly url: string;
  readonly publishedAt: number;
  /** `body` = 发的是交付物自己的正文;`file` = 项目仓里的一份成稿(`sourcePath`)。 */
  readonly source: "body" | "file";
  readonly sourcePath: string | null;
}

/** 飞书此刻通不通(进程级内存状态,重启即清)。`unknown` 是「还没探过」,不是通也不是不通。 */
export interface FeishuHealthView {
  readonly state: "unknown" | "ready" | "unavailable";
  readonly checkedAt: number | null;
  readonly problem: string | null;
  /** 不通时:到什么时候自动再探。 */
  readonly retryAt: number | null;
  readonly userName: string | null;
}

/** 设置页「飞书」那一节的数据(`GET /api/feishu/status`)。读不到就如实是读不到。 */
export interface FeishuStatusView {
  /** 这台机器上有没有 lark-cli。 */
  readonly runtime: "available" | "unavailable";
  readonly cliPath: string | null;
  readonly health: FeishuHealthView;
  readonly requirePublish: boolean;
  readonly rootFolderToken: string;
  readonly rootFolderUrl: string;
}

export interface ProjectDetail extends ProjectSummary {
  members: MemberView[];
  works: WorkView[];
  /** 待甲方答的问题(本项目) */
  pendingQuestions: ClientQuestionView[];
  /** 待甲方**验收**的交付物(本项目)。判据与收口门同源(029) */
  awaitingAcceptance: AwaitingAcceptanceView[];
  /**
   * 本项目**已记录**的甲方裁决,各交付物取最新一条,时间降序(v5,2026-11-20)。
   *
   * 「表态卡进流」的另一半塌缩事实来源:裁决一落,交付物就离开
   * `awaitingAcceptance`(那里只含「还没表态」的),而对话流里那张验收卡
   * 要**原地塌缩成一行事实**,不是凭空消失。事实本身 append-only
   * (`delivery_verdicts`,029);这里每份交付物只给**最新**一条
   * (`latestVerdictsByArtifact` 同源),历史裁决仍在工件卡上(改判可见)。
   */
  recentDeliveryVerdicts: RecentDeliveryVerdictView[];
}

/** 一条已落库的甲方裁决(塌缩事实行)。 */
export interface RecentDeliveryVerdictView {
  readonly artifactId: string;
  readonly title: string;
  readonly verdict: "accept" | "reject";
  /** 甲方写的那句话(拒收理由 / 接受附言);可空 */
  readonly note: string | null;
  /** 裁决落库的时刻(塌缩行在流里的锚) */
  readonly at: number;
}

export interface WorkView {
  id: string;
  projectId: string;
  parentWorkId: string | null;
  title: string;
  goal: string;
  status: WorkStatus;
  /**
   * 质检那一半的状态(D7,2026-11-17)。后端**必给**(读面从 `works.review_state`
   * 原样透出);类型上可选只为存量测试夹具不必逐个补字段 —— 缺省按 `none` 解释
   * (缺字段 ≠ 待质检,不把「没带字段」说成「在等质检」)。
   */
  reviewState?: WorkReviewState;
  assigneeAgentId: string;
  /** 解析后的负责人名(前端不再自己拼 agent id → 名字) */
  assigneeName: string;
  /**
   * 显式优先级(migration 032):0 = 最紧急 … 9 = 最低,缺省 3。
   * 排空器同种待办内数字小的先派(`runtime/dispatcher.ts` 的 `collectTodos`);
   * 存量行恒为 3(DEFAULT,不回填)。
   */
  priority: number;
  /**
   * 工作项级验收判据(migration 037,与项目级 031 同形):每条一个可检验的句子。
   * 空数组 = 还没有结构化判据(读面如实显示「未给」,质检退回 goal 口径)。
   * 类型可选与 `reviewState` 同一条先例:后端必给,存量测试夹具不必逐个补字段。
   */
  acceptanceCriteria?: string[];
  createdAt: number;
  updatedAt: number;
  /**
   * 甲方确认开工的时刻(migration 033;`null` = 还没确认 —— 派工门拒收的那种)。
   *
   * v5(2026-11-20)透出的理由:对话流的「计划」卡确认之后要塌缩成一行事实
   * (「已确认开工 · N 条」),锚就是这一列。类型可选与 `reviewState` 同一条
   * 先例:后端必给,存量测试夹具不必逐个补字段。
   */
  confirmedAt?: number | null;
  /** 被哪些工作项依赖(用于画 DAG 的入边) */
  dependsOn: string[];
}

export interface ArtifactView {
  id: string;
  projectId: string;
  kind: ArtifactKind;
  status: ArtifactStatus;
  title: string;
  /**
   * **工件正文的落点**(2026-10-08 起正文不再住库)。
   *
   * 项目根相对路径,如 `artifacts/art_x-report.html`,由平台生成
   * (`artifacts/<artifactId>-<slug>.<ext>`)—— **不让模型编路径**。
   * 正文本身走 `GET /api/artifacts/:id/content` 现读。
   *
   * ⚠️ **它是落点不是内容**:这一列非空**不代表文件还在盘上**。
   * 「文件读不到」由那条端点的 `runtime: "unavailable"` 表达,不是靠这里。
   */
  bodyPath: string;
  /** 写入时的字节数。**快照**,不是现值(现值要 stat,那是读面的活)。 */
  bodyBytes: number;
  /**
   * 引入这份正文的提交 sha(平台提交后回填;还没提交时 `null`)。
   *
   * 有了它,正文就是**按 sha 可寻址**的:`?at=<sha>` 能读出被改过、被删过、
   * 被回滚掉的那一版。这也是「`git revert` 回滚安全」的全部依据 ——
   * 回滚不会让索引说谎。
   */
  commitSha: string | null;
  authorAgentId: string;
  authorName: string;
  createdAt: number;
  updatedAt: number;
  /** 出边:本工件 → 别的工件 */
  links: Array<{ rel: "parent" | "depends_on" | "answers"; targetId: string }>;
  /**
   * **产出这条工件的工作项**(provenance,migration 014 的 `artifacts.work_id`)。
   *
   * 工件页的 DAG 靠这条边把「工件」挂回「产出它的那个环节」——没有它,页面只能
   * 按 kind 平铺,读者看不出这些工件其实是同一条流水线上不同步骤的产物。
   *
   * ⚠️ **`null` 是合法状态,不是缺参数**:立项书 / 会议纪要 / 变更记录 /
   * 甲方问答(**决策工件**)不是任何工作项的执行产出。它们**不挂在任何环节上**,
   * 页面必须把它们**另立一处列出**,而不是丢进某个节点假装是自己产的。
   *
   * ⚠️ 这条边**一条边两个语义**(生产 ∩ 关于):worker 写 `evidence` 是产出,
   * 质检把 `review_finding` 挂到被审的那条上表达的是「审的是哪一条」。两者都该
   * 显示在同一个节点上 —— 节点的语义是「这一步上留下了什么」,不是「谁生产的」。
   * 判据与取舍见 `docs/DESIGN-PLATFORM.md` 与 `runtime/execution.ts`。
   */
  workId: string | null;
  /**
   * **这条交付物是哪种类型**(migration 025 的 `artifacts.deliverable_type`)。
   *
   * ⚠️ **`null` 覆盖两种不同的情形,读面必须分开处理**:
   *   · `kind !== 'deliverable'` → 非交付物没有类型,这是**唯一合法取值**;
   *   · `kind === 'deliverable'` 且为 `null` → **存量交付物**(真机 23 条,
   *     全部是 016 之后写的 markdown 正文),正文按**普通正文**呈现。
   *
   * ⚠️ 把它当 `html_report` 渲染那 23 条会得到 23 片空白 —— 页面必须先看
   * `kind` 再看类型,不能只按类型分支。
   */
  deliverableType: DeliverableType | null;
  /**
   * **这份交付物给谁看**(042,2026-11-30)。
   *
   *   · `'client'`   —— 交给甲方的正式交付物(会被交付、会被验收、会被发到飞书);
   *   · `'internal'` —— 内部记录(取证摸底 / 某一节的小结 / 返工记录):留档,
   *     **不进验收清单、不进飞书**;
   *   · `null`      —— 没声明,**按 `'client'` 处理**(旧行为)。
   */
  audience?: DeliverableAudience | null;
  /**
   * **代码服务的坐标**(`deliverableType === 'code_service'` 时非 null)。
   *
   * ⚠️ 这几个值是**平台在现场核实过的事实**,不是模型写的字符串 ——
   * 写入那一刻 `codeservice` 端口去盘上读过一遍(存在 / 是 git / HEAD 一致 /
   * 分支顶端 / 有 Dockerfile,见 `src/platform/codeservice/git.ts`)。
   *
   * ⚠️ **仍然可空**:`metadata_json` 里可能缺项(老行、手改的行)。缺的那一项
   * 在 `CodeServiceView` 里是 `null`,读面如实写「读不到」—— **不猜、不编默认值**。
   * 把它们都塞进字符串并拼上一句「大概是这样」,正是本项目反复拒绝的那种做法。
   */
  codeService: CodeServiceView | null;
  /**
   * **甲方收货这件事,进展到哪了**(029)。`kind !== 'deliverable'` 时恒为 `null`
   * —— 非交付物没有「收货」可言,给它一个空对象会让读面以为「有一份在等验收」。
   *
   * ⚠️ **`verdict: null` 不是「通过了」**:它精确地表示**甲方还没表态**。
   * 把「没表态」渲染成「已接受」,正是这次改动要去掉的那种假话
   * (`status='accepted'` 从前的语义就是这个)。
   */
  acceptance: ArtifactAcceptanceView | null;
  /**
   * 这份交付物在飞书的**第一份**文档(041,2026-11-29);没放到飞书 / 不是文档交付物
   * 为 `null`。完整的清单在 `GET /api/projects/:id/deliverables`(一份交付物可以
   * 对应多份文档)。**可选字段**:041 之前的读面与夹具没有它,前端按 `null` 读。
   */
  readonly doc?: DeliverableDocView | null;
}

/**
 * 一份交付物的**收货**进展(029)。
 *
 * 两个字段各答一个问题,缺一个读面就会猜:
 *   · `handedOver` —— 「平台把货交出去了没有」。没有它,「还没交付」与
 *     「交付了但甲方没表态」在界面上长得一模一样,而处置完全不同
 *     (前者是等业务经理,后者是等甲方)。
 *   · `verdict` —— 「甲方收不收」。`null` = 还没表态(**不是**通过)。
 */
export interface ArtifactAcceptanceView {
  /** 平台是否已经把它开成一条交付线(`handover` 回合成功结束) */
  readonly handedOver: boolean;
  /** 甲方最近一次的裁决。`null` = 还没验 */
  readonly verdict: DeliveryVerdict | null;
  /** 甲方写的那句话(拒收时「哪里不行」) */
  readonly note: string | null;
  /** 裁决时间。`verdict === null` 时也是 `null` */
  readonly at: number | null;
  /**
   * **项目已经收口**(`done` / `abandoned`)⇒ 验收入口是关的。
   *
   * ⚠️ 少了这一格,读面会在**收口项目**上显示「等你验收」和一排按钮,而服务端
   * 一定会回 `409 project_closed`(收口不可逆,之后再验收等于给已经生效的结论补签)
   * —— 一个**兑现不了的按钮**,与「待答队列里那些收口项目的提问」是同一款问题
   * (2026-10-07 的处置:不进队列,但把事实显示出来)。
   *
   * 所以这一格不是「权限」,是**能不能动**:`true` 时读面必须说
   * 「这一版没有被验收过,而项目已经收口」而**不是**给按钮。
   * 存量库上这是常态(真机那个项目 2026-10-07 就 `done` 了,而 029 是 10-08 才有的)。
   */
  readonly projectClosed: boolean;
}

/**
 * 代码服务的坐标(读面用的形状)。每个字段都可空 —— 见 `ArtifactView.codeService`。
 */
export interface CodeServiceView {
  readonly repoPath: string | null;
  readonly repoName: string | null;
  /**
   * **服务目录**(仓库内相对路径)—— 交付物的**边界**与构建上下文。
   *
   * ⚠️ 2026-10-08 起代码服务复用**项目仓**,`repoPath` 因此是项目根 ——
   * 没有这一项,交付物会把 `artifacts/` / `work/` 一起算进去,而且一个项目交
   * 两个服务时两条交付物在 `repoPath` 上完全相同,读面分不出谁是谁。
   */
  readonly servicePath: string | null;
  readonly branch: string | null;
  readonly headCommit: string | null;
  readonly headSubject: string | null;
  /**
   * **这个交付物的版本** = 最后触及 `servicePath` 的提交。
   *
   * ⚠️ 与 `headCommit` **不是一回事**:平台每回合都写工件正文并提交,HEAD 一直在动,
   * 而交付物可能根本没变。读面说「这版交付物是什么」要用**这个**。
   */
  readonly deliverableCommit: string | null;
  /** `deliverableCommit` 的提交标题 */
  readonly deliverableSubject: string | null;
  readonly commitCount: number | null;
  readonly dockerfile: string | null;
  readonly service: string | null;
  readonly port: number | null;
  readonly files: readonly string[];
  /**
   * `servicePath` 下被 `.gitignore` 忽略的条目 —— **交付物会缺这些**。
   *
   * 交付物的内容 = 被 git 跟踪的文件,所以忽略掉的东西甲方 clone 不到。
   * 而 `node_modules` / 构建产物本来就该被忽略 ⇒ 是**告警不是拒绝**,
   * 读面要如实列出来(空数组 = 没有,不是「读不到」;读不到由 `codeService`
   * 整体为 `null` 表达)。
   */
  readonly ignoredFiles: readonly string[];
}

/**
 * 代码服务交付物的**最近提交**(`GET /api/artifacts/:id/commits`)。
 *
 * ⚠️ **这是现读的,不是交付物的一部分**:写进 `metadata_json` 的 HEAD 是**交付
 * 那一刻**的事实,而「这个仓库后来改了什么」只能现在去盘上读 —— 存进库就会过期,
 * 而过期的快照看起来与新鲜的一模一样。
 *
 * ⚠️ **两种「不是 ok」必须分开**,它们处置相反:
 *   · `"unavailable"` = **读不到盘**(目录被移走 / git 不可用 / 没接上核对面);
 *   · `"unreachable"` = **提交没了** —— `deliverableCommit` 在仓库里已不可达
 *     (一次 `git reset --hard` 就能造成:交付物与工作区同仓)。仓库好好的,
 *     但那条交付记录的版本被抹掉了 ⇒ 用户该做的是翻 reflog / 别再 reset,
 *     而不是去查磁盘。
 * 两者都**必须**如实渲染,渲染成空列表 = 把一次读失败说成「这个仓库没有提交」。
 * (与 `ProjectLiveView.runtime` 同一条纪律。)
 */
export interface RepoCommitsView {
  readonly runtime: "ok" | "unavailable" | "unreachable";
  readonly commits: readonly {
    readonly sha: string;
    readonly shortSha: string;
    readonly subject: string;
    readonly committedAt: number;
    readonly author: string;
  }[] | null;
  /** 交付物记下的 HEAD(不是当前 HEAD —— 那是**交付那一刻**的事实) */
  readonly head: string | null;
  readonly branch: string | null;
  /** 不是 `ok` 时说明为什么(可执行:用户能据此决定下一步) */
  readonly problem?: string;
}

/**
 * 代码服务在**交付时点**的文件树(v5,2026-11-20;`GET /api/artifacts/:id/files`)。
 *
 * ⚠️ 读的是 `deliverableCommit`(交付那一个提交),不是 HEAD —— 界面上看到的就是
 * 甲方 clone 到的东西,平台提交工件不会让它动。
 */
export interface CodeServiceFilesView {
  readonly runtime: "ok" | "unavailable";
  /** 文件树读的那个提交(= 交付版本);非 ok 时也可能带出坐标(便于说清读的是哪个 sha) */
  readonly commit: string | null;
  /** 相对 `servicePath` 的路径,升序;非 ok 时 `null`(读不到不是空列表) */
  readonly files: readonly string[] | null;
  readonly problem?: string;
}

/** 交付时点的单个文件内容(`GET /api/artifacts/:id/file?path=…`)。 */
export interface CodeServiceFileView {
  readonly runtime: "ok" | "unavailable";
  /** 服务目录相对路径(原样回显) */
  readonly path: string;
  readonly content: string | null;
  readonly bytes: number | null;
  readonly problem?: string;
}

/**
 * 会话消息的种类(与 `session_messages.kind` 的 CHECK 闭集逐个对齐)。
 *
 * ⚠️ **它与 `agent_id` 一起才定得住「谁在说话」**:`agent_id IS NULL` 有**两个**
 * 作者 —— `kind='user'` 是甲方,`kind='system'` 是平台通知(`host/serve.ts` 的
 * `announceDrain` 在排空器异常停下时落的那条)。**只看 `agentId` 会把平台通知
 * 算成甲方说的话**(设计 1 §2.10)。
 */
export type SessionMessageKind = "user" | "assistant" | "thinking" | "tool" | "system";

/**
 * 一个封套的**来源闭集** —— 与 `message_start` 那两条契约的判别键逐个对齐
 * (`TurnMessageStart.source: "turn"` / `BroadcastMessageStart.source: "broadcast"`,
 * 由本文件末尾的 `_MessageStartHasExactlyTwoSources` 钉住「只有这两种」)。
 *
 * 不加第三种是刻意的:每一条新封套都必须**显式**表态「它进哪条通道」,
 * 不许有东西静默落进「既不是回合、也不是播报」的缝隙里。
 */
export type MessageOriginSource = "turn" | "broadcast";

/**
 * 一条消息 / 一轮**从哪个封套来** —— WS 封套、落库行、前端轮**共用的同一个形状**。
 *
 * ── 为什么它同时出现在三处(而不是各写一份)──────────────────────
 *
 * 这个类型是为了闭合 W3-① 那个缺口而抽出来的:显示判据是
 * `source === "broadcast"` ∨ `trigger.kind === "user"`(见
 * `web/src/lib/data.ts` 的 `channelOf`),而这两维此前**只在 WS 封套上**
 * (内存里),库里一条都没有 ⇒ **一刷新,判据就没了**:
 *
 *   - 流式那一路:封套到了 ⇒ 判据成立;
 *   - REST 回填那一路(`messageToTurn`):`SessionMessageView` 上读不到任何一维
 *     ⇒ 只能给 `"unknown"` ⇒ 回退到「按角色的两跳」判据;
 *   - 而回退判据把**业务经理**判进甲方通道(它是 `clientFacing`)⇒ 它被工件/待办
 *     叫醒的那一轮正文,**刷新之后又出现在对话页上**。
 *
 * 现在封套落库了(`session_messages.origin_source` / `trigger_kind`,
 * migration 019),`SessionMessageView.origin` 就是它的读侧形状;前端那条
 * `TurnOrigin` 直接复用本类型 ⇒ **同一条判据只有一个形状**,
 * 「REST 回填拿不到判据」在类型上不再可能。
 *
 * ── 三个取值 ────────────────────────────────────────────────────
 *
 *   - `turn`      —— 回合封套。带 `trigger.kind`:`user` 的正文进甲方通道,
 *     `todo`(排空器按待办叫醒)的正文**不进**(甲方要看的是成员页那份工作记录)。
 *   - `broadcast` —— 播报封套(`tell_client`)。**无条件**进甲方通道,所以它
 *     **结构上没有** `trigger` 这一维 —— 与契约里的 `_BroadcastMustNotCarryTrigger`
 *     同一条纪律:「顺手用 trigger 判一下播报」这个错误在类型上写不出来。
 *   - `unknown`   —— **判据缺失**,不是「内部」。两个来源:① REST 回填一条
 *     **019 之前写入的存量行**(那两列当时没被记录,回填就是编造 ——
 *     `migrations/019_message_origin.sql` 记着为什么不回填);② 前端 `tool_start`
 *     抢在 `message_start` 前面建轮。**折成 `null` 会让一个 `??` 把它静默当成
 *     某一侧**,所以显式留第三个取值,逼每个读者表态。
 *
 * ⚠️ `unknown` 的处置**不是**「fail-closed 一律隐藏」:隐藏会让甲方刷新一次就
 * 失去与业务经理的整段对话。前端的选择是**回退到有据可依的最好判据**(按角色
 * 两跳,fail-open),并把这条路写在 `channelOf` 的注释里 —— 见设计 1 §2.10。
 */
export type MessageOrigin =
  /**
   * 回合封套。
   *
   * ⚠️ **`todoKind` 是可选的**(2026-10-06,migration 022)。它此前**不在这个类型
   * 里**,而它的缺席不是「还没有读者」那么简单 —— 它让通道判据第二次出现「刷新之后
   * 判据消失」:流式那一路从 WS 封套拿得到完整 `TurnTrigger`,刷新那一路只拿得到
   * `trigger_kind='todo'` 分不清是哪一类。019 的文件头已经把这个坑写成教训了
   * (「落库的是输入,判据怎么改都只是读侧的事」)。
   *
   * 可选而不是必填:`session_messages.todo_kind` 是**可空列**,022 之前的存量行
   * 永远是 `null`。必填就等于逼读侧**编造**一个值(`migrations/022_todo_kind.sql`
   * 记了为什么不能回填)。缺失时 `todoKindReachesClient` 返回 `false`,
   * 方向是 fail-closed —— 那条消息留在内部通道,而不是本该给甲方的正文上屏。
   */
  | { source: "turn"; trigger: { kind: TurnTriggerKind; todoKind?: TriggerTodoKind } }
  | { source: "broadcast" }
  | { source: "unknown" };

export interface SessionMessageView {
  id: string;
  /**
   * 这条消息所属的对话挂在哪个项目;**`null` = 没挂项目的对话**(谈新项目、随口聊;
   * 043 之前叫「接待会话」、全局只许一条,现在可以有很多条)。它不是「没有项目的消息」,
   * 而是一条**有身份**的对话 —— 身份在 `sessionId` 上,只是它的身份不是项目。
   */
  projectId: string | null;
  /**
   * 这条消息落在**哪条对话**上(就是 `project_sessions.id`;migration 024 起必填)。
   *
   * ⚠️ **前端必须按它过滤**:一个项目下面可以有多条对话(项目对话 + 每份交付物一条),
   * 而按 `projectId` 过滤会把**所有对话**混进同一个面板 —— 那在「一个项目一条对话」的
   * 年代是对的。业务经理页主区显示的是「打开的那一条」。
   */
  sessionId: string;
  /** null = 甲方说的话 */
  agentId: string | null;
  agentName: string | null;
  kind: SessionMessageKind;
  content: string;
  createdAt: number;
  /**
   * 这条消息**从哪个封套来**(migration 019 落库的两列)。
   *
   * **必填,不是可选** —— 与 `message_start` 的 `source` / `trigger` 同一条纪律:
   * 可选 = 漏填也编译得过,而漏填的表现是**这条消息悄悄走回退判据**(W3-① 那个
   * bug 原样复发),界面上看不出来。
   *
   * 019 之前的存量行是 `{ source: "unknown" }`(那两列当时没被记录)——
   * 前端的回退判据对它们继续有效,这是有意的处置,不是遗漏。
   */
  origin: MessageOrigin;
}

/**
 * 一个**作者**在某个项目里产生的会话消息(成员页「他产生了什么对话」的数据源,
 * 设计 1 §2.10 / §2.12 的 A3)。
 *
 * 分组键是 `session_messages.agent_id`(**身份**),不是 `role`(**属性**)——
 * 与 §2.4.2 的 M:N 基数一致:两个 worker 是两组,不是一组。
 *
 * ⚠️ **`agentId: null` 不等于「甲方」**,它是「没有角色作者」:甲方(`kind='user'`)
 * 与平台通知(`kind='system'`)都落在这里,所以这一组必须靠 `byKind` 把两者分开。
 *
 * ⚠️ **`total` 是 SQL `GROUP BY` 的真值,不是 `messages.length`** ——
 * `messages` 只是这一组最新的一页。拿 `messages.length` 冒充总数会在消息量增长时
 * **静默少数**,而界面上看不出来。
 */
export interface MemberConversationView {
  /** 分组键 = `session_messages.agent_id`;`null` = 没有角色作者(甲方 / 平台通知) */
  agentId: string | null;
  /** `agentId` 非空时解析出来的显示名;`null` 组也为 `null` */
  agentName: string | null;
  /**
   * 该 agent 在 `agents` 表里的角色(**读时解析**,与 `MemberView.role` 同一个真相
   * 来源:`agents.role`)。`agentId === null` 或查不到时为 `null`。
   */
  role: ProjectRole | null;
  /** 这一组的真实条数(SQL `GROUP BY`) */
  total: number;
  /** 按 kind 分列的条数 —— `agentId === null` 那一组靠它区分甲方与平台通知 */
  byKind: Partial<Record<SessionMessageKind, number>>;
  /** 这一组的消息,**新的在前**,最多 `MemberConversationsResponse.limit` 条 */
  messages: SessionMessageView[];
  /** `total > messages.length` —— 截断了就如实说,不许拿返回条数冒充总数 */
  truncated: boolean;
}

/**
 * 一个角色**此刻**在做什么 —— 成员页「正在做什么」这一区的数据源。
 *
 * ── 为什么需要它(这不是「再加一个页面」,是补一条读面)──────────────
 *
 * 在此之前成员页只有「他产生了什么对话」(过去时)。用户的原话是
 * 「现在只有做了些什么,没有正在做什么……我担心系统已经挂了,而实际还在运行」。
 * 过去的记录**结构上**回答不了「现在」:一个正在跑 16 分钟回合的 worker 与一个
 * 已经停了三小时的 worker,在「他产生了什么对话」里长得一模一样。
 *
 * ── 三个来源,刻意分开(它们**不是**同一件事)────────────────────────
 *
 *   ① `turn`      —— 宿主内存的忙闩(`transport/hub.ts` 的 `busy`)。它答的是
 *      「**此刻**有一个回合在它身上跑」。这是唯一能回答「现在」的来源,代价是
 *      **进程重启即清零** —— 所以它单独一个字段,绝不与②混在一起。
 *   ② `currentWorks` / `todos` —— **库里的真状态**:`works.status='in_progress'`
 *      与 `collectTodos` 的待办。重启后照样成立,而且**与排空器看到的是同一个判据**
 *      (不在这里重写一份「谁该跑」)。
 *   ③ `lastMessage` / `lastTool` —— 最近一次的**落库**痕迹,用来回答「它最后一次
 *      动是什么时候」。`ageMs` 由**服务端**算(同一台机器也在同一时钟上,
 *      但由服务端算就不必让前端去担心时钟偏移)。
 *
 * ⚠️ **`turn === null` 不等于「空闲」**:它只说「宿主此刻没有登记这条闩」。
 * 真正该被读成「空闲」的判据是三者合起来(没有回合、没有进行中的工作项、
 * 没有待办)。前端**不许**把 `turn === null` 单独渲染成「空闲」——
 * 那正好是「系统挂了而看起来正常」的镜像形态。
 */
export interface MemberActivityView {
  agentId: string;
  /**
   * 此刻在这个角色身上跑的回合。`null` = 宿主没有登记闩。
   *
   * `elapsedMs` 是**服务端**算的(快照时刻 − 闩的占用时刻);前端要让它继续走,
   * 就把「本地收到这份快照之后经过的时间」加上去(同一台机器,这个加法成立)。
   * `trigger` 是**这一轮为什么存在** —— 用户触发 / 排空器按某条待办叫醒
   * (`TurnTrigger`,与 `message_start.trigger` 同源同形)。
   */
  turn: { elapsedMs: number; trigger: TurnTrigger } | null;
  /** 库里派给它的活:`in_progress` / `blocked`(重启后仍成立的真状态) */
  currentWorks: Array<{ id: string; title: string; status: WorkStatus; ageMs: number }>;
  /**
   * 派给它、前置已满足、还没终态的活 —— `collectPendingWork().myOpenWorks` 的条数
   * (判据是 `open` ∪ `in_progress`,且**容器不算**:有子项的那种工作项由子项推动)
   * 。
   *
   * 与 `todos` 的区别:待办是**排空器现在还愿不愿意叫它**(受尝试预算约束),
   * 这个是**它手上真实欠着多少活**。两个都对,问的是不同的问题。
   */
  readyWorks: number;
  /** 派给它、但前置还没满足的工作项数 —— 「它为什么还没动」的答案 */
  waitingWorks: number;
  /**
   * 平台判定「现在该它跑」的待办 —— 直接来自 `collectTodos` 的 `runnable`,
   * 按 `agentId` 分组。这里是**排空器自己的判据**,不是前端重算的一份。
   *
   * `attempts` 是尝试预算已经用掉的次数(默认上界 3):用满的条目不在
   * `runnable` 里,而在 `exhaustedTodos` 的计数里 —— 「排空器不再叫它了」
   * 必须看得见,否则与「它马上就会跑」长得一样。
   */
  todos: Array<{
    kind: TriggerTodoKind;
    label: string;
    attempts: number;
    maxAttempts: number;
    target: string | null;
  }>;
  /** 预算用尽、**不再被叫醒**的待办数(静默放弃是禁止的,所以它必须显示) */
  exhaustedTodos: number;
  /**
   * 最近一条**落库**的会话消息(任何 kind)。
   *
   * ⚠️ 库里实际会出现的 kind 只有 `user` / `assistant` / `system`(**`tool` 从不
   * 落库** —— 工具调用只走 WS 广播,见 `host/serve.ts` 的 `bridge`)。所以这一格
   * 答的是「它最后一次**留下痕迹**是什么时候」,不是「它最后一次调了什么工具」。
   * 正在调什么工具由**前端**从 WS 的在飞轮里读(`stores/conversations.ts` 的 `inFlight`
   * 里那些 `kind: "tool"` 的块)—— 那是唯一有这个信息的地方。
   *
   * 曾经这里有一个 `lastTool` 字段,在真机库上**恒为 `null`**(没有写入方),
   * 属于「有声明没读者」的反面形态:有声明没**写**方。已删。
   */
  lastMessage: { kind: SessionMessageKind; excerpt: string; ageMs: number } | null;
}

/**
 * 一个项目**此刻**的运行态快照(`GET /api/projects/:id/live`)。
 *
 * ── 它为什么存在,以及它**不是**什么 ──────────────────────────────
 *
 * 它存在的理由只有一个:**回答「现在」**。工件页的 DAG 靠它给正在跑的节点点亮,
 * 成员页靠它显示「正在做什么」,页首靠它显示排空器的心跳 —— 用户要能看出
 * 「系统还活着」而不是「界面停在最后一帧上」。
 *
 * 它**不参与任何判定**:没有一条流水线规则读这个视图,它是纯粹的读面投影。
 * 判定仍然是 `collectTodos` 那一份(见 `runtime/dispatcher.ts`),这里只是把它的
 * 结果**连同**运行期两个内存事实(忙闩、定时器心跳)一起端出来。
 *
 * ⚠️ **它是一次性的快照,不带 revision 语义** —— 调用方按自己的节奏重取
 * (成员页轮询 + WS 事件触发),权威值永远以**这次响应**为准。
 */
export interface ProjectLiveView {
  projectId: string;
  /** 这份快照算出来的时刻(服务端时钟)。所有 `ageMs` 都是相对它算的 */
  at: number;
  /**
   * 运行期数据的来源:
   *   - `host`        —— 宿主把内存快照接上了(`turn` / `dispatch` 都是真值);
   *   - `unavailable` —— **这个进程没接上运行期快照**(例如只挂 HTTP 的测试装配)。
   *     此时 `turn` 一律为 `null` 且 `dispatch.lastRunAgeMs` 为 `null` ——
   *     它**不是**「没在跑」,是「读不到」。两种状态在界面上**必须**分开显示,
   *     否则「读不到」会被读成「空闲」,那正是这次要修的那类谎。
   */
  runtime: "host" | "unavailable";
  /** 排空器兜底定时器的心跳 */
  dispatch: {
    /** 兜底周期(默认 10s) */
    intervalMs: number;
    /** 上一次兜底触发距今多久;`null` = 本进程还没触发过 */
    lastRunAgeMs: number | null;
    /** 此刻正在排空这个项目 */
    draining: boolean;
  };
  /** 此刻在**这个项目**里跑着的回合数(四个角色加起来) */
  runningTurns: number;
  /** 未终态的工作项数(`open` / `in_progress` / `blocked`) */
  openWorks: number;
  /** 等甲方答的问题数(它们是流水线停下来的原因) */
  pendingQuestions: number;
  /** 本项目四个角色,一人一条(`MemberView` 的顺序) */
  agents: MemberActivityView[];
}

/**
 * **一条对话**的运行态(`GET /api/conversations/:id/live`;2026-12-05 领域模型重构批 3 起
 * 按对话读。过渡期的旧入口 `/api/intake/live` 已于批 4 退役)。
 *
 * ── 为什么它必须存在(2026-10-07 真机)────────────────────────────
 *
 * 对话页顶部那盏灯(`surfaceStatusOf`)此前**只**由 WS 实时事件推出来:
 * `message_start` 建轮 ⇒ `delta` 追加 ⇒ `agent_end` 收口。而 WS 是**没有回放**的,
 * 于是「刷新页面」之后(WS 没有回放;2026-10-07 时切走再切回来 `selectProject` 也会清 `inFlight`),
 * 一个**还在跑**的回合在屏幕上变成「就绪」—— 甲方以为它没在动,其实它正在动。
 *
 * 「此刻」的读面因此每个上下文都要有一条:项目有 `GET /projects/:id/live`,
 * 对话有这一条 —— 「哪些回合算这条对话的」与「忙」是同一个键(对话挂的项目;
 * 没挂项目就是这条对话自己)。
 *
 * `runtime: "unavailable"` 照旧是**读不到**,不是「没在跑」—— 前端不许把它渲染成
 * 「就绪」而不加区分(与 `ProjectLiveView.runtime` 同一条纪律)。
 */
export interface ConversationLiveView {
  /** 这份快照算出来的时刻(服务端时钟)。`elapsedMs` 相对它算 */
  at: number;
  runtime: "host" | "unavailable";
  /** 此刻在**这条对话所在上下文**里跑着的回合数 */
  runningTurns: number;
  /** 逐条现场 —— `trigger` 决定该显示「推演中」还是「内部推进中」 */
  turns: Array<{ agentId: string; elapsedMs: number; trigger: TurnTrigger }>;
}

/**
 * **一件工件的正文**(`GET /api/artifacts/:id/content`)。
 *
 * ── 为什么正文要单独一条端点 ──────────────────────────────────────
 *
 * 2026-10-08 起正文不再住数据库:它是项目仓里的一份文件(`ArtifactView.bodyPath`)。
 * 于是「列表」与「正文」天然分开 —— 列表不再顺手把每份正文都拉一遍。
 *
 * ⚠️ **`runtime: "unavailable"` 是读不到,不是空正文。** 两种情形:
 *   · 文件不在 HEAD(被删 / 被移走 / 被回滚);
 *   · `?at=<sha>` 指向的提交不可达(`reset --hard` 之后的 `deliverableCommit`)。
 * 两者都要**如实说**,并让用户知道换个 `at=` 还能不能读到 —— 回一个空字符串
 * 等于把一次读失败说成「这份工件本来就没有正文」。
 */
export interface ArtifactContentView {
  readonly artifactId: string;
  /** 实际读的是哪个路径(项目根相对) */
  readonly path: string;
  /** 实际读的是哪个提交;读 HEAD 时为 null */
  readonly at: string | null;
  readonly runtime: "ok" | "unavailable";
  /** `unavailable` 时非空,写明原因与**下一步**(可执行) */
  readonly problem: string | null;
  readonly content: string;
  readonly bytes: number;
  /** **盘上这一份**的 sha256(真值,不是索引里的快照) */
  readonly sha256: string;
  /**
   * **索引里记的那一份**的 sha256(`artifacts.body_sha256`)。
   *
   * `at != null`(读历史版本)时为 `null` —— 那时「漂移」这个概念不适用:
   * 比的本来就不是同一份东西。
   */
  readonly indexedSha256: string | null;
  /**
   * 盘上这份与索引记的**不是同一份**(人工改过文件 / 被 git 回滚过)。
   *
   * 这不是错误,是**要看得见的状态**:项目仓是给人用的,用户可以手改文件 ——
   * 手改之后索引就旧了,而 §3.4 的 `commitWorkspace` 会在**下一次提交时重建索引**
   * 把它收回一致。所以它是一句「还没收口」的提示,不是故障。
   *
   * ⚠️ 判据是 `sha256 !== indexedSha256`,**不是**「sha256 与某个常量不同」。
   * `at != null` 时恒 `false`(见 `indexedSha256`)。
   */
  readonly drifted: boolean;
}

/**
 * **项目工作区的一条盘上条目**(设计 `docs/DESIGN-WORKSPACE.md` §4.4)。
 *
 * 它是「盘上有什么」的投影,不是一件工件 —— `path` 就足以复现(相对 `root`)。
 * 目录以 `/` 结尾,路径本身携带类型;目录的 `bytes` 恒为 `null`
 * (不做递归求和,那是另一个问题,不是这个读面的义务)。
 */
export interface WorkspaceEntryView {
  /** 相对 `WorkspaceView.root` 的路径;目录以 `/` 结尾 */
  path: string;
  kind: "file" | "dir";
  /** 文件给字节数;目录给 `null` */
  bytes: number | null;
  mtimeMs: number;
  /**
   * 这条**被索引引用**了吗(`artifacts.body_path` 里有它)。
   *
   * `false` 的含义是「**没有一条边指向它**」,不是「它不重要」。
   */
  indexed: boolean;
}

/**
 * **项目工作区的只读观测面**(`GET /api/projects/:id/workspace`)。
 *
 * ── 为什么它必须存在(§4.4 原话)───────────────────────────────────
 *
 * 「盘对整个 UI 是黑盒」。工件正文从库搬到每项目一个仓之后,
 * 「库与盘对不对得上」必须**两端可见** —— 否则一次丢文件、一次孤儿写入,
 * 在界面上都只会表现为「某个工件读不到正文」,而看不出是哪一端出的问题。
 *
 * ── 三条纪律(与整套读面同源)────────────────────────────────────
 *
 *   · `runtime: "unavailable"` 是**读不到**(根目录不存在 / 权限 / 根不是一个
 *     目录),**不是**「这个项目还没有文件」。前端不许把它渲染成空目录 ——
 *     两者在屏幕上长得一模一样,而处置完全相反。
 *   · `problem` 在 `unavailable` 时**必须**非空,且写明**绝对路径**与原因:
 *     用户要能拿着它去磁盘上核对,而不是只知道「读不到」。
 *   · `missing` **必须用逐条存在性检查算出来**(`statSync(root/p)`),不能拿
 *     「本次遍历有没有列到它」当判据 —— 遍历有深度 3 层 / 500 条上限,
 *     到界时一个真实存在的文件会被报成「库里有、盘上无」,那是一句**自信的假话**。
 */
export interface WorkspaceView {
  projectId: string;
  /** 绝对路径:`<工作根>/projects/<projectId>` */
  root: string;
  runtime: "ok" | "unavailable";
  /** `unavailable` 时非空,写明绝对路径与原因(可执行:用户能照着去盘上看) */
  problem: string | null;
  entries: WorkspaceEntryView[];
  /**
   * 列出被**上限**截断(深度 3 层 / 500 条,或有内容读不出来)——
   * 到界不静默:屏幕上必须说明列表不全,否则「少列」看起来像「没有」。
   */
  truncated: boolean;
  counts: {
    /** `entries` 的条数(本次真的列出来的) */
    entries: number;
    /** 被索引引用且在盘上的条数 */
    indexed: number;
    /** 盘上有、索引里没有的文件数 */
    orphanFile: number;
  };
  /** 索引里有、盘上没有(库与盘的**不一致处**,逐条带工件身份) */
  missing: Array<{ path: string; artifactId: string; title: string }>;
  /** 索引里正文路径的总条数 —— 对账的分母 */
  index: { paths: number };
}

/** 项目内的提问(角色之间,或对角色的)。**甲方看不到横向沟通**,只看发给自己那部分。 */
export interface AskView {
  id: string;
  projectId: string;
  fromAgentId: string;
  fromName: string;
  toAgentId: string;
  toName: string;
  question: string;
  hypothesis: string;
  options: string[];
  needs: string | null;
  status: AskStatus;
  parentAskId: string | null;
  createdAt: number;
  resolvedAt: number | null;
  deadlineAt: number | null;
}

/**
 * 等甲方拍板的问题。
 *
 * 它**是一个工件**(kind = `client_question`),不是瞬态消息 —— 所以会话结束
 * 它仍然在,用户下次打开还看得见。这正是旧 `pending_question` 事件做不到的。
 */
export interface ClientQuestionView {
  id: string;
  projectId: string;
  projectName: string;
  question: string;
  options: string[];
  /** 提问者的倾向与理由 —— 「让我只需点个头」的关键 */
  lean: string | null;
  /**
   * D6(2026-11-17):`"close"` = 这是一条**收口提议**(ask_client intent="close")
   * —— 前端渲染成收口提议卡(同意收口 / 先不收 两个固定动作,走
   * `POST /api/projects/:id/close/consent`),不是自由文本提问。null = 普通提问。
   */
  intent: "close" | null;
  askedByAgentId: string;
  askedByName: string;
  createdAt: number;
  status: ArtifactStatus;
}

/**
 * `GET /api/client-questions` 的载荷。
 *
 * ⚠️ `fromClosedProjects` **必须被显示,不许静默丢弃**(2026-10-07 真机事故)。
 *
 * 「待答」承诺的是「你答了会有人处理」。而**已收口项目的提问兑现不了**:
 * `host/serve.ts` 的 `drainAll` 排的是 `listProjects(db, "active")`,终态项目
 * 永远不进排空器 ⇒ 那些提问永远没人被叫醒去处置。真机上有 3 条这样的提问
 * (项目 00:27 收口,提问发生在 09:03/09:13)常驻在队列里。
 *
 * 所以它们不进 `questions`;但**事实一条都不删**(工件与 `client_questions` 行
 * 原样在库里,项目页照常显示,答复接口仍然可用)。前端**必须**把这条计数说出来 ——
 * 悄悄少三条会让用户以为「问题自己消失了」,那正是 7-N。
 */
export interface ClientQuestionList {
  questions: ClientQuestionView[];
  /** 因项目已收口(`done`/`abandoned`)而没有进入待答队列的条数。 */
  fromClosedProjects: number;
  /**
   * 上面那批被排除的提问,**按项目分**地给出(与 `questions` 同一形状)。
   *
   * ⚠️ 2026-10-12 起「待答」面板**按当前项目显示**(与「待你验收」同口径:切到哪个项目
   * 才看到哪个项目的),所以光有一个**全局**计数答不对问题 —— 它会把别的项目的收口条数
   * 报在当前项目名下。前端从这一份里数出**本项目**的条数。
   *
   * ⚠️ **只许数,不许当待办渲染**:它们不在 `questions` 里正是因为兑现不了(排空器只跑
   * active 项目),给出坐标是为了**按项目如实报数**,不是为了让用户对着一排点了也没人
   * 处理的按钮。
   */
  closedProjectQuestions: ClientQuestionView[];
  /**
   * F3(2026-11-17):「已答复、业务经理还没处置」的条数,**按项目分**
   * (`answered_at IS NOT NULL AND consumed_at IS NULL` —— `resume_client`
   * 规则读的就是同一个谓词)。这一段窗口此前在界面上不可见:甲方答完了,
   * 提问从待答里消失,而在业务经理把它消化掉之前,「我答的话到哪一步了」
   * 没有任何回答。⚠️ 只报数:处置是业务经理的活,这里不渲染可点的卡。
   */
  answeredUnconsumed: Record<string, number>;
  /**
   * 已答复的提问行(v5,2026-11-20)—— 「表态卡进流」的塌缩事实来源。
   *
   * 待答队列(`questions`)只含 open 的:甲方答完,提问从队列里消失,而在旧形态里
   * 「我答的那句话后来怎么样了」在对话面上没有任何回答。这一份把**已答复**的行
   * (含「业务经理还没处置」的 F3 窗口,靠 `consumedAt` 区分)按项目交出来,
   * 让对话流里的提问卡能**原地塌缩成一行事实**,而不是凭空消失。
   *
   * ⚠️ 与 `answeredUnconsumed` 的分工:那个是**计数**(按项目分,给徽标),
   * 这一份是**行**(给塌缩渲染)。谓词同源:`answered_at IS NOT NULL`;
   * `consumedAt` 非空 = 业务经理已处置(`resume_client` 写的那个时刻)。
   */
  answered: AnsweredClientQuestionView[];
}

/** 一条已答复的甲方提问(塌缩事实行)。`question` 与待答卡的 `question` 同源(工件标题)。 */
export interface AnsweredClientQuestionView {
  /** 提问工件 id(与 `ClientQuestionView.id` 同一名字空间) */
  readonly id: string;
  readonly projectId: string;
  readonly question: string;
  readonly answeredAt: number;
  /** 业务经理已处置的时刻;`null` = 还在 F3 窗口里(已答复 · 整理中) */
  readonly consumedAt: number | null;
  /** 答复落成的 decision 工件(审计坐标);理论上非空,`null` 如实透出 */
  readonly decisionArtifactId: string | null;
}

export interface BlockerView {
  id: string;
  projectId: string;
  title: string;
  detail: string;
  severity: BlockerSeverity;
  status: BlockerStatus;
  raisedByName: string;
  createdAt: number;
  /** 它卡住了哪些工作项 —— 「哪件事被卡住了」才是甲方要的答案 */
  blockedWorkIds: string[];
}

export interface ChangeView {
  id: string;
  projectId: string;
  title: string;
  rationale: string;
  status: ChangeStatus;
  createdAt: number;
}

// ── harness(只读视图 + 提示词单元写面)────────────────────────────

/**
 * 一个提示词单元在前端的呈现。
 *
 * `loaded` 为 false 表示:角色声明了这个单元,但盘上没有对应文件 ——
 * **这条职责从没告诉过 agent**。必须让用户看得见,这是 7-B 那一课的守卫。
 */
export interface PromptUnitView {
  id: string;
  loaded: boolean;
  chars: number;
  /** 单元正文(只读展示) */
  content: string;
  /** 文件路径,方便用户直接去改 */
  path: string;
}

/**
 * 用户工具集合文件(L2,`<dataDir>/harness/tools/{role}.json`)在某个角色上的**真实状态**。
 *
 * 为什么要单独一块:在批次 19 之前这个文件**零读者**,而界面上只显示 ceiling ——
 * 用户改了 JSON 却看不到任何变化,只能怀疑自己改错了地方。这一块把
 * 「L1 给了什么 / L2 收掉了什么 / L2 有没有生效」三件事摆在同一张卡上。
 */
export interface ToolSetFileView {
  /** 文件路径(让用户知道去哪编辑) */
  path: string;
  /**
   * `absent`  没有这个文件 → 出厂行为(按 ceiling 全集)
   * `ok`      生效中 —— **只有这一种状态会真的收窄工具面**
   * `invalid` 文件在但坏 → 退化成出厂行为(方向上是**放宽**),`problem` 说明原因
   */
  state: "absent" | "ok" | "invalid";
  /** state==="ok" 时:文件原样声明的名单(便于用户对照自己写了什么) */
  allow: string[];
  deny: string[];
  /**
   * 相对 L1 上界被集合文件**收掉**的工具 —— ceiling + scope 本来会给,文件没要。
   * 这就是「集合文件真的生效了」的可视证据。
   */
  removedByToolSet: string[];
  /** state==="invalid" 时:为什么没生效(必须可见 —— 此时权限回落到 ceiling 全集) */
  problem?: string;
}

/**
 * 工具面上**一个工具**的呈现:类型 / 名称 / 作用。
 *
 * 为什么这一份由**服务端**给,而不是前端自己写一张名字表:工具的「作用」只有一个
 * 真相源 —— `PlatformTool.description`(`src/platform/tools/*.ts` 里,由写这个工具的
 * 人写下的那段)。前端再抄一份中文说明,两处迟早漂开,而漂开的表现是
 * 「界面上写的用途」与「模型实际拿到的说明」不一样 —— 屏幕上完全看不出来。
 *
 * ⚠️ `purpose` 是**给模型看的原文**(里面有 markdown 强调、有「你」),不是为界面
 * 重写过的文案。界面照原样渲染 —— 改写成一句更好读的话就等于在这里造第二份真相。
 * 唯一一处例外是 SDK 内置那 7 个:平台注册表里没有它们,SDK 只给英文描述,
 * 所以由 `src/platform/tools/briefs.ts` 补一句中文(那一句是平台对这一层的说明)。
 */
export interface ToolBriefView {
  name: string;
  /** 谁提供:`platform` = 平台自有工具;`sdk` = Pi SDK 内置(读文件 / 跑 shell 那一类) */
  source: "platform" | "sdk";
  /** 能力 id(求解期授权的单位,`ceiling` 里写的就是它,如 `blackboard.read`) */
  capability: string;
  /** 类型 = 能力所属的中文分组(项目 / 工作项 / 协作 / 工件 …) */
  group: string;
  /** 作用:平台注册表里那段说明;SDK 内置的是平台补的中文一句 */
  purpose: string;
}

export interface RoleHarnessView {
  role: ProjectRole;
  displayName: string;
  clientFacing: boolean;
  /** 代码内常量,不是可编辑文件 —— 前端要如实标注这一点 */
  ceiling: string[];
  writeKinds: string[];
  boundaryDeny: string[];
  promptUnits: PromptUnitView[];
  /** 该角色实际拿到的工具名(已过三重门控,**含 L2 集合文件**) */
  tools: string[];
  /**
   * `tools` 每一项的类型 / 名称 / 作用,**与 `tools` 同序、同长**。
   *
   * ⚠️ **可选**,而且前端必须容忍它缺席(契约只增字段):旧的读面 / 还没重启的进程
   * 不返回它 ⇒ 界面退化回「一串英文名」的老形状,而**不许**把「没有说明」显示成
   * 「没有工具」—— 那与本项目反复栽的「把不知道显示成 0」是同一种错。
   */
  toolBriefs?: ToolBriefView[];
  /**
   * `tools` 这一栏**求解过了没有**。
   *
   * `false` = 库里**连这个角色的 agent 行都没有**(组织还没播种,或刚被重置)⇒
   * `tools` 是空数组,但它**不是「0 个工具」,而是「算不出来」**。
   *
   * ⚠️ 为什么必须单列一个字段(2026-10-05 真机现场):这两种状态在界面上**长得
   * 一模一样** —— 成员页读的是同一个响应,于是显示「能力 22 项 · 可写 3 类 ·
   * 实得工具 **0** 个」。用户看到 0 会以为「这个角色没有工具」,而真相是
   * 「那一刻组织没播种」;更糟的是它**看起来完全正常**(本项目反复栽的形态)。
   * 有了这个字段,界面就能把「0」与「不知道」分开说。
   *
   * ⚠️ 注意 `toolsSolved: true` 而 `tools: []` 是**合法**的:在没有项目的上下文里(其余角色只有三项能力)
   * 有些角色在 scope 门下确实一个工具都拿不到。
   */
  toolsSolved: boolean;
  blockedByCeiling: string[];
  /** 集合文件里**不存在**的工具名(拼写错误不静默生效) */
  unknownTools: string[];
  /** L2 集合文件的真实状态(见 ToolSetFileView) */
  toolSet: ToolSetFileView;
  /**
   * 自己的仓库与经验库(migration 040,2026-11-28)—— 三个执行角色才有。
   *
   * `undefined` = 这个角色没有(业务经理 / 项目经理)⇒ 界面整段不出。
   * 有仓库但读不到时 `repoState: "unavailable"` + `problem`、`notes: null` ——
   * **那是「读不到」,不是「没有工具」**,界面必须分开说。
   */
  own?: OwnKitView;
}

/** 自己的仓库里的一条工具(扫仓库扫出来的,见 `harness/ownTools.ts`)。 */
export interface OwnToolView {
  /** = 工具目录名 */
  name: string;
  /** skill = 说明 + 脚本(平台不启动任何进程);mcp = MCP 服务(平台在他的会话里启动) */
  kind: "skill" | "mcp";
  /** `SKILL.md` 里的 description;读不到时为空串 */
  description: string;
  /** usable = 在用;disabled = 甲方停用了;invalid = 格式不对(看 `problem`) */
  state: "usable" | "disabled" | "invalid";
  /** `invalid` 时是一句可执行的原因;其余为 null */
  problem: string | null;
  /** 甲方按下刹车的时刻;没停用过为 null */
  disabledAt: number | null;
  /** 工具目录下的文件数(不含依赖与缓存目录) */
  fileCount: number;
}

/** 一个角色的「自己的东西」:仓库 + 经验库计数。 */
export interface OwnKitView {
  /** 自己的仓库根的绝对路径;算不出来时为空串 */
  repoDir: string;
  /** ready = 目录在;missing = 目录还没建出来;unavailable = 这次算不出来(没有装配工作区 / 扫描抛错) */
  repoState: "ready" | "missing" | "unavailable";
  /** 读不到的原因(`repoState === "unavailable"` 时有) */
  problem?: string;
  readonly tools: OwnToolView[];
  /** 经验库在用条数(按类型);`null` = 读不到 */
  notes: { lesson: number; research: number } | null;
}

/** 经验库里的一条(人读面;成员页的角色 harness 卡)。 */
export interface AgentNoteView {
  id: string;
  kind: "lesson" | "research";
  title: string;
  content: string;
  /** 出处;`research` 类必有 */
  source: string | null;
  sourceProjectId: string | null;
  status: "active" | "retired";
  retireReason: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface HarnessView {
  roles: RoleHarnessView[];
  /** 提示词单元所在目录(让用户知道去哪编辑) */
  promptDir: string;
  /** 工具集合文件所在目录(让用户知道去哪编辑) */
  toolsDir: string;
  /**
   * 工具目录里存在、但文件名不属于任何角色的 `.json`(例如写成了 `workers.json`)
   * —— 它们不会被读取。必须报出来,否则用户会以为已经生效。
   */
  strayToolSetFiles: string[];
  /**
   * 写面已就位。四条规矩见 `src/platform/harness/write.ts` 文件头:
   * 闭合注册表防路径穿越、备份是写的前置、报成功=真生效、恢复出厂≠删文件。
   *
   * 可以改的是**提示词单元**(`harness/system_prompts/*.md`)与**工具集合文件**
   * (`harness/tools/*.json` —— 直接编辑文件,本批未提供集合文件的写面,见报告)。
   * 不可以改的是 `ceiling` / `writeKinds` —— 它们是 `ROLE_SPECS` 里的**代码内
   * 常量**,改它们要走代码评审(7-E 的架构裁决:集合文件突破不了上界)。
   */
  writable: true;
}

// ── MCP(外部工具)· 2026-10-16 ───────────────────────────────────
//
// ⚠️ **server 定义是人的资产**:只有 HTTP 能写,平台**刻意没有**对应的工具。
// 授权(在已定义的名字里开关)才是 agent 可做的(见 `mcp_grant` / `mcp_revoke`)。
//
// ⚠️ **`McpServerView` 里没有 secret 的值,也没有「连接状态」**:
//   secret 只以 `hasSecrets: boolean` 出现;连接状态平台读不到(pi 写进
//   `<agentDir>/mcp.log`),宁可没有也不伪造 —— 与 `ProjectLiveView.runtime`
//   的纪律同源。

export interface McpServerView {
  name: string;
  transport: "stdio" | "http";
  /** stdio 专用 */
  command?: string;
  args?: readonly string[];
  /** http 专用 */
  url?: string;
  description?: string;
  /**
   * `${VAR}` 引用与 key 名(**不含值**)。
   *
   * ⚠️ 值里出现过 secret 的键不在这里 —— 那些只出现在 `hasSecrets` 里。
   */
  envKeys?: readonly string[];
  headerKeys?: readonly string[];
  /** 有没有配 secret。**永远只是布尔值**。 */
  hasSecrets: boolean;
  /** 哪些角色被授权了这个 server(读的是授权文件本身) */
  grantedTo: readonly string[];
  /** 目录里存在、但**被 `!command` 之类规则拒收**的那一条 —— 读面必须让人看见 */
  problem?: string;
}

export interface McpCatalogView {
  servers: McpServerView[];
  /** server 目录文件坏掉的原因(`state === "invalid"` 时非空) */
  problem?: string;
  /** 目录路径(让用户知道去哪编辑) */
  path: string;
}

export interface McpRoleGrantView {
  role: string;
  allow: readonly string[];
  deny: readonly string[];
  state: "absent" | "ok" | "invalid";
  path: string;
  /** `state === "invalid"` 时非空 —— 方向与工具集合文件相反:退化成**零授权** */
  problem?: string;
  /** 授权文件里写了、目录里没有的名字 —— **不静默生效** */
  unknownServers?: readonly string[];
  /** 可用的 server 名(写面回灌,让调用方自纠而不是去猜) */
  availableServers?: readonly string[];
  backups?: ReadonlyArray<{ file: string; path: string }>;
}

// ── HTTP 响应 ────────────────────────────────────────────────────

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    detail?: string;
    /** 仅 `unknown_unit` 时出现:合法 id 清单(帮调用方自纠,而非去猜) */
    validIds?: readonly string[];
  };
}

/**
 * 供应商故障的**结构化**说明(2026-12-07,企业级打磨 P2):`code: "provider_error"` 的错误事件带上它。
 *
 * 界面按它排成「一句话(类别) / 下一步 / 原文折叠」—— 此前只有一整行 `message`
 * (「供应商故障:额度耗尽(HTTP 429) —— 未重试 —— 原文:{"type":"error",…} —— …」),
 * 原样塞给甲方看。`message` 仍在(日志与既有测试读它),**界面只读这一份**。
 */
export interface ProviderErrorInfo {
  /** 类别(与服务端分类器同一个闭集):限流 / 额度 / 鉴权 / 网络 / 对方服务出错 / 上下文超长 / 未知。 */
  kind: "rate_limit" | "quota" | "auth" | "network" | "server" | "context_overflow" | "unknown";
  /** HTTP 状态码(原话里解析得到才有)。 */
  status?: number;
  /** 平台自己已经重试了几次(SDK 那一层)。 */
  retries: number;
  /** 供应商原话(截断)—— 给排查用,界面上默认折叠。 */
  origin: string;
  /** 已经换到的备用条目(`provider/model`);没换就是 `null`。 */
  degradedTo: string | null;
  /** 下一步该做什么(一句人话)。 */
  nextStep: string;
}

export interface HealthResponse {
  ok: boolean;
  version: string;
  /**
   * **此刻生效**的默认条目(没给角色单独配模型时,下一轮用的就是它)。2026-12-07 起读的是
   * **当前设置** —— 在设置页换条目、保存之后立刻跟着变;此前是启动时的快照,顶栏一直显示旧的,
   * 直到重启(而运行期建会话时读的早就是当前设置:两边说的不是一回事)。
   */
  modelId: string | null;
  provider: string | null;
  /** **实际在用**的工作目录:启动时取的一次(设置里改了要重启才换,`settings-cwd` 钉着现状)。 */
  cwd: string;
  dataDir: string;
}

/** `/api/projects/:id/messages` —— 项目的一条连续对话 */
export interface MessagesResponse {
  projectId: string;
  messages: SessionMessageView[];
}

/**
 * `GET /api/projects/:id/sessions` —— **这个项目下面有哪几条对话线**
 * (migration 024)。
 *
 * ⚠️ 一个项目下面可以有多条对话线,而对话页的「我在看哪条」是**单指针** ——
 * 所以前端必须有一个地方知道「有哪些」。`kind='main'` 那条排在最前:它是
 * 排空器触发的回合落的地方(待办是**项目级**的,不属于任何一条甲方开的线),
 * 也是不指定时的默认落点。
 */
/**
 * 这条对话是哪一种(`project_sessions.kind`,migration 043 · 2026-12-05 领域模型重构批 2)。
 *
 * 对话归**甲方与业务经理**,挂在哪个项目**可空**:
 *   - `open`      没挂项目的对话(谈新项目、随口聊);存量里甲方另开的线也归这一类;
 *   - `project`   项目对话 —— **每个项目恰一条**,组织主动向甲方交代的话都落这里;
 *   - `delivery`  交付对话 —— 每份交付物一条,同时是「已交付」的凭据。
 */
export type ConversationKind = "open" | "project" | "delivery";

export interface SessionSummaryView {
  id: string;
  /** 哪一种对话(见 {@link ConversationKind}) */
  kind: ConversationKind;
  /** 这条线叫什么。**`null` = 甲方没起名** —— 读面显示「对话」,不编一个出来 */
  title: string | null;
  channel: "internal" | "client";
  /** 它是不是某场交付开出来的(`handover` 的终止判据就在这一列) */
  deliverableArtifactId: string | null;
  createdAt: number;
  lastMessageAt: number;
}

export interface ProjectSessionsResponse {
  projectId: string;
  sessions: SessionSummaryView[];
}
// ⚠️ `GET /api/sessions`(全部项目的线,一次取齐)与 `GET /api/intake/messages`、
// `/api/intake/usage`、`/api/intake/live`、`GET /api/bm/messages` 已于 2026-12-06(领域模型重构批 4)
// 退役:对话历史走 `GET /api/conversations`,一条对话的消息走 `/api/conversations/:id/messages`,
// 没挂项目的对话的运行态走 `/api/conversations/:id/live`。它们的类型随端点一起删。

/**
 * `GET /api/projects/:id/member-conversations` —— 成员页的「他产生了什么对话」清单。
 *
 * **为什么需要它(而不是拿 `/messages` 在客户端分组)**:`/messages` 走
 * `listProjectMessages`(`transport/views.ts`),它**没有** agent 谓词,而且每条会话
 * 取的是 `ORDER BY created_at LIMIT n` 的**最早** n 条、再 `slice(-n)` ——
 * 消息一多,按项目整体分出来的组会**静默少数**(界面上看不出来)。
 * 所以条数必须由 SQL `GROUP BY agent_id` 给出,那是这一节唯一能采信的数。
 */
export interface MemberConversationsResponse {
  projectId: string;
  /** 每组最多带回多少条消息(可用 `?limit=` 调,上限 500) */
  limit: number;
  /** 按 agent 分组。**顺序不定** —— 呈现顺序是页面的事(成员页按角色排) */
  groups: MemberConversationView[];
}

/**
 * 一个 agent 在**一条对话线**上的行踪(成员页「他说了什么」的线头)。
 *
 * ⚠️ **`messageCount` 是「他在这条线上说了几条」,不是「这条线上共有几条」** ——
 * 后者含别人的发言与平台通知。两者在界面上长得不一样,所以这一列只数他的。
 */
export interface AgentConversationLineView {
  /** 这条对话线(`project_sessions.id`) */
  sessionId: string;
  /** 这条线叫什么。`null` = 甲方没起名(读面显示「对话」,不编一个出来) */
  title: string | null;
  /** 哪一种对话(见 {@link ConversationKind}) */
  kind: ConversationKind;
  /** `internal` = 项目内部会话;`client` = 交付对话 */
  channel: "internal" | "client";
  /** 他在这条线上的消息条数(SQL `GROUP BY` 的真值) */
  messageCount: number;
  /** 他在这条线上的最后一条消息的时刻 */
  lastMessageAt: number;
}

/**
 * `GET /api/projects/:id/agents/:agentId/conversations` —— **某一个成员的对话全文**。
 *
 * ── 它与 `MemberConversationsResponse` 的分工 ──────────────────────
 *
 * 那一条回答「**这个项目里谁说过话、各说了几条**」(按 agent 分组,每组一页摘要);
 * 这一条回答「**某个人具体说了什么**」(逐条对话线 + 那一线的**全文**)。
 * 成员页要的是后者 —— 前者每条只给 90 字的摘要,那不是「对话内容」。
 *
 * ⚠️ **`messages` 里只有两类**:① 他自己的发言;② **甲方在同一线上的话**
 * (那是他说这些话的上下文)。**别的角色说的话不在这里** —— 那在它们自己的
 * 面板里;**平台通知(`kind='system'`)也不在这里** —— 那在项目页「组织运行态」。
 */
export interface AgentConversationsResponse {
  projectId: string;
  agentId: string;
  /** 他有消息的对话线(主对话在前,其余按最近活跃度) */
  lines: AgentConversationLineView[];
  /** 当前展开的那条线;`null` = 还没选(前端自动选第一条) */
  sessionId: string | null;
  /** 那条线上的消息,**按时间正序**(旧 → 新),全文不截断 */
  messages: SessionMessageView[];
  /** `messages` 被窗口截断了(只看得到最近 N 条) */
  truncated: boolean;
}

// ── 执行日志(一个回合「做了什么」;migration 035 的 `turn_events`)──
//
// 与 `session_messages`(他说了什么)/ `turn_usage`(烧了多少)三种粒度
// 三张表不混装 —— 这一份只回答「他做了什么」:逐次工具调用、provider 故障、
// 回合级标记(墙钟打断 / 无下文)。正文不在这里(在对话),账不在这里(在用量)。
export interface TurnEventItemView {
  /** 回合内单调(1 起)—— 读面按它排序,不按时间戳(同批写入同毫秒) */
  seq: number;
  kind: "tool" | "provider_error" | "marker";
  /** `kind='tool'` 时的工具名;其余 `null` */
  tool: string | null;
  argsSummary: string;
  resultSummary: string;
  isError: boolean;
  /** `kind='tool'` 时的调用时长(毫秒);其余 `null` */
  durationMs: number | null;
}

/**
 * 一个回合的已落库轨迹(同一 `turnId` 的行,按 `seq` 升序)。
 *
 * `finished`:**收口行(`turn_end`)在不在**。工具行是逐条写的,所以正在跑的回合
 * 也会出现(`finished: false`,行还在增加);进程在回合结束前退出过的回合同样没有
 * 收口行 —— 两者在读面上分不开,所以这里是 `false` 而不是「进行中」:
 * 界面只能说「还没结束」,不能替它断言「还在跑」。
 */
export interface AgentTurnView {
  turnId: string;
  sessionId: string | null;
  workId: string | null;
  createdAt: number;
  /** 这一回合有没有收口行 —— `false` = 还在跑,或进程在它结束前退出过。 */
  finished: boolean;
  events: TurnEventItemView[];
}

/**
 * `GET /api/projects/:id/agents/:agentId/turn-events` —— 成员页「他做了什么」。
 *
 * 空的 `turns` 是合法答案(他还没跑过任何留下轨迹的回合),不是读不到。
 */
export interface AgentTurnEventsResponse {
  projectId: string;
  agentId: string;
  /** 最新回合在前 */
  turns: AgentTurnView[];
}

// ── 用量(回合烧了多少 token;migration 018 的 `turn_usage`)────────
//
// ⚠️ **只报 token 数,不报金额** —— SDK 的 `Usage` 上有 `cost`,但用户已定
// 「不显示金额」,所以 `cost` **既不落库、也不进这份契约**。将来要破例必须先
// 解决「单价/汇率会变」这件事:今天存下来的金额不是明天那份钱。
//
// 粒度:**一个回合一行**(`turn_usage` 是回合级的)。一次 LLM 调用结一次账,
// 一个回合可能调 N 次工具 ⇒ N+1 次调用,写入侧求和成一行。

/** 一组用量(合计 / 今日 / 某角色 / 某一天)。 */
export interface UsageBucketView {
  input: number;
  output: number;
  cacheRead: number;
  /** 有花费的回合数(没买到任何 LLM 输出的回合不写账,也不计在这里) */
  turns: number;
}

export interface UsageByAgentView extends UsageBucketView {
  agentId: string;
  /** 显示名 —— 由视图层解析(`agent_id → agents.display_name`) */
  agentName: string;
  role: ProjectRole;
}

/**
 * 按 **(角色, 模型)** 分的一桶(2026-12-04 · 按角色配模型的观测面)。
 *
 * ⚠️ `model === null` = 那一回合**没报模型 / 混用过多个模型 / 老行** ——
 * 读面显示「未知」,不许并进别的模型(并进去就是编造)。
 */
export interface UsageByAgentModelView extends UsageBucketView {
  agentId: string;
  agentName: string;
  role: ProjectRole;
  model: string | null;
}

/**
 * **按工作项**分的一桶(2026-10-08,成本观测面)。
 *
 * ⚠️ `workId === null` = **不挂在任何工作项上的花费**(平台回合:播报、答复处置、
 * 收口判断)。它是**真实的花费**,不是「未分类」—— 读面必须把它显示成
 * 「平台回合」,既不许并进某条工作项(假归属),也不许丢掉(丢掉之后
 * 分项之和与合计对不上,而一个对不上的账本会让人先怀疑数字)。
 */
export interface UsageByWorkView extends UsageBucketView {
  workId: string | null;
  /** 工作项标题;`workId === null` 时为 `null`(读面自己写「平台回合」) */
  workTitle: string | null;
}

export interface UsageByDayView extends UsageBucketView {
  /** 本地日历日 `YYYY-MM-DD` */
  day: string;
}

/**
 * 一个项目的用量聚合 ——「合计 / 今日 / 按角色 / 最近 7 天」都由它支撑。
 *
 * ── 为什么 `totals` 与 `allTime` 是两件事 ─────────────────────────
 *
 * `totals` 是**窗口内**的合计(`window` 那一栏自证窗口在哪),`allTime` 是**全历史**。
 * 只留窗口合计会让「这个项目总共花了多少」在窗口外**静默变小** —— 而那个数字
 * 看起来完全正常。
 *
 * ── `byDayTruncated` 为什么必须存在 ──────────────────────────────
 *
 * `byDay` 可以被 `?limit=` 截短(它只是展示用的日桶),但**截短不许静默**:
 * 少几天与「那几天没花钱」在数组上长得一样,所以截断时这一位为 `true`。
 * ⚠️ `?limit=` **只截 `byDay`**,`totals` / `allTime` / `byAgent` 永远是窗口内/全历史的真值。
 */
export interface ProjectUsageView {
  /**
   * 这笔账记在哪个项目头上;`null` = **没挂项目的对话**花的(它也是真的账)。
   * ⚠️ 2026-12-06 起没有读面给 `null` 那一种(`GET /api/intake/usage` 随 `/api/intake/*`
   * 退役,按对话读用量的端点还没有)—— 已知缺口,记在 `transport/http.ts` 的用量那一段。
   */
  projectId: string | null;
  /** 窗口:含今日共 `days` 个本地日历日,`[since, until]` 闭区间(毫秒) */
  window: { days: number; since: number; until: number };
  /** 窗口内合计 */
  totals: UsageBucketView;
  /** **全历史**合计(不受窗口影响) */
  allTime: UsageBucketView;
  /** 今日(本地日历日) */
  today: UsageBucketView;
  /** 按角色,量的降序(同量按 agentId 字典序 —— 次序固定,两次读可比对) */
  byAgent: UsageByAgentView[];
  /** 按 **(角色, 模型)**,量的降序(次序固定;`model === null` 的桶在最后)。不截断。 */
  byAgentModel: UsageByAgentModelView[];
  /**
   * 按**工作项**,量的降序(同量按 `workId` 字典序;`null` 桶在最后)。
   *
   * `byAgent` 回答「谁在花钱」,这一维回答「**哪件活在花钱**」——
   * 后者才是能让人做决定的那一问(真机那条单回合 109k token 的工作项,
   * 在只有 `byAgent` 的读面上与其它工作项长得一模一样)。
   *
   * **不截断**(理由见契约另一侧 `ProjectUsageAggregate.byWork`);
   * 工作项按 `workId → works.title` 解析标题,解析不到时 `workTitle` 为 `null`
   * —— 不许拿 id 冒充标题,也不许丢这一桶。
   */
  byWork: UsageByWorkView[];
  /** 按本地日历日**升序**(旧的在前),最多 `?limit=` 天 */
  byDay: UsageByDayView[];
  /** `byDay` 是否因为 `?limit=` 被截断(**不许静默少几天**) */
  byDayTruncated: boolean;
  /** 窗口内最近一行的时刻;**窗口内没有任何记录时为 `null`**(不拿「现在」冒充) */
  updatedAt: number | null;
}

/** `GET /api/projects/:id/usage` 的响应。 */
export interface ProjectUsageResponse {
  usage: ProjectUsageView;
}

/**
 * 一个回合的用量行(`turn_usage` 的一行 + 显示名)。
 *
 * 它是 WS `usage_recorded` 事件的载荷 —— 让前端在**不轮询**的前提下当天数字能
 * 立刻动。纪律与 `work_changed` / `blocker_changed` 一致:事件只递增 revision,
 * 权威值仍以 `GET .../usage` 为准(这里带上行只是让首屏不必等下一次回查)。
 */
export interface TurnUsageView {
  id: string;
  projectId: string | null;
  sessionId: string | null;
  agentId: string;
  agentName: string;
  workId: string | null;
  model: string | null;
  input: number;
  output: number;
  cacheRead: number;
  createdAt: number;
}

// ── WS 协议 ─────────────────────────────────────────────────────

/**
 * 客户端 → 服务端。
 *
 * 只有 4 个。旧协议有 10 个,其中 `plan` / `abort_plan` / `bus_replay` /
 * `cancel_question` / `load_conversation` 对应的机制在新架构里都不存在了
 * (计划由项目经理拆成工作项、总线已删、对话就是项目)。
 */
export type ClientCommand =
  /**
   * 对业务经理说一句话 —— 发到**哪条对话**(领域模型重构批 3,2026-12-05)。
   * **协议里只有这一种发话形状**:批 3 到批 4 之间并存过一个按项目的旧形状
   * (`{ projectId, sessionId? }`),2026-12-06 随前端切换一起删 —— 还按旧形状发的
   * 客户端(没刷新的旧页面)收到 `bad_command`,不猜它想发给谁。
   *
   * 对话归甲方与业务经理,挂在哪个项目可空。在没挂项目的对话里与他谈新项目,
   * 谈拢之后**它自己立项**:这条对话随即变成那个项目的项目对话(消息一条不搬),
   * 服务端广播 `project_opened`(带 `conversationId`)。**不需要用户先填一张
   * 「创建项目」表单**:立项是业务经理的动作,不是甲方的动作。
   *
   * `conversationId: null` = **新开一条**:服务端建行,并在回显甲方那句话的
   * `message_start.sessionId` 里把 id 带回来(事件形状不变 —— 事件上的 `sessionId`
   * 就是对话 id,`projectId` = 这条对话挂的项目,没挂就是 `null`)。
   * 行是跟着**第一句话**建的:没有「只建行、不说话」的路径,所以不会留下空对话。
   */
  | {
      type: "send";
      content: string;
      conversationId: string | null;
    }
  /** 回答一个等甲方拍板的问题 —— 走 resolveClientQuestion,落 decision 工件 */
  | { type: "answer_client_question"; questionId: string; answer: string }
  /**
   * 停掉**这条对话所在上下文**里正在跑的回合:对话挂了项目 = 那个项目(与「忙」
   * 同一个键,见 `transport/hub.ts` 的 `TurnScope`);没挂项目 = 只有这条对话自己。
   */
  | {
      type: "interrupt";
      conversationId: string;
      /**
       * 收窄中断的范围(2026-11-10 用户裁决:「我说的停止,是指我和业务经理沟通
       * 的时候,当前的对话能终止下来,而不是终止整个项目在做的事情」):
       * `"client"` = 只停**甲方通道**(业务经理)正在跑的回合,内部角色
       * (项目经理 / 工程师 / 质检)的后台活不受影响 —— 要停整个项目走组织路线。
       * 缺省 = 停这个上下文里所有正在跑的回合(原有超集语义,协议保留给
       * CLI / 测试;前端两个停止入口一律带 `"client"`)。
       */
      channel?: "client";
    }
  | { type: "ping" };

export interface WsToolInfo {
  id: string;
  name: string;
  args?: unknown;
  result?: unknown;
  isError?: boolean;
  durationMs?: number;
}

// ── 一个回合**为什么存在**(`trigger`)与这个封套**是谁发的**(`source`)─────
//
// 「用户要的不只是页面上那条由用户触发的通道」这件事(2026-10-06)在契约上
// 落成两个**互相独立**的维度,加上已有的 `agentId`,一共三个:
//
//   | 维度 | 答的问题 | 取值 |
//   |---|---|---|
//   | `agentId`(已有,§2.10.2) | **谁**在说话 | 角色 id / `null`(= 甲方) |
//   | `trigger`(本节)          | 这一轮**为什么**存在 | 用户发起 / 某条待办发起 |
//   | `source`(本节)           | 这个封套**是谁发的** | 回合驱动流程 / 播报 |
//
// **为什么 `trigger` 不能代替 `agentId`,也不能被 `agentId` 代替**:排空器叫醒
// 业务经理时说话人仍然是业务经理(`agentId` 不变),但那一轮**不是对甲方说的话**
// —— 它是 `report_downstream` / `answer_ask` 这类待办驱动的正文。
// **为什么 `source` 不能并进 `trigger`**:播报是 `tell_client` **无条件**投递的
// 一条独立消息,它不属于任何一个回合;把「显示与否」压在 `trigger` 这一维上,
// 「工件触发的汇报」那一轮里的播报会被连坐判掉(见 `BroadcastMessageStart`)。

/**
 * **待办类**触发的闭合集。
 *
 * ⚠️ **这是 `src/platform/runtime/dispatcher.ts` 的 `TodoKind`(`TODO_KINDS`)的
 * 逐字副本,不是 import。** 理由是一条分层纪律:`shared/` 是**跨端契约面**,
 * web 的 `tsconfig.web.json` 只 include `web/src` 与 `shared/` —— 连 **type-only**
 * import 一条 `src/platform/runtime/dispatcher.js` 都会把 runtime(及其
 * `better-sqlite3` 依赖)拖进 web 的类型程序。契约面**不得**反向依赖 `src/`。
 *
 * 副本的代价是「可能漂」,所以它**不靠人同步**:`src/platform/transport/hub.ts`
 * 有一对**双向互相可赋值**的编译期对账断言(`_TodoKindParity`)——
 * `TODO_KINDS` 增删一个取值时 `tsc -p tsconfig.server.json` 会当场报错。
 *
 * ⚠️ 另一个选项是 `todoKind: string`:那是把闭合集换成「什么都收」,
 * 而漏填 / 拼错的表现会退化成「这条线被判错」而**静默**(与可选字段同一条纪律)。
 */
export type TriggerTodoKind =
  | "answer_ask"
  | "attend_meeting"
  | "review_change"
  | "fix_work_assignment"
  | "resolve_blocked_work"
  /** 有工作项停在 `failed`,项目经理要重新划范围(2026-10-06 静默停摆补) */
  | "recover_failed_work"
  | "decompose_project"
  | "execute_work"
  | "review_work"
  | "integrate"
  /**
   * **该整合而没整合 —— 项目经理去收敛交付物**(042,2026-11-30 +
   * `check_delivery_integration` 规则)。多份交付物各自独占一棵树,平台分不出
   * 哪一份才是交给甲方的正式交付物。
   */
  | "check_integration"
  /**
   * **有已定稿的文档交付物还没放到飞书 —— 项目经理去发**(041,2026-11-29 +
   * `publish_deliverables` 规则)。整合与交付之间多出的一环;正文是工作记录,
   * 不进甲方通道(它不在下面那个集合里)。
   */
  | "publish_docs"
  | "handover"
  | "report_downstream"
  /** 甲方答复了业务经理的提问、而他还没处置(020 + `resume_client` 规则) */
  | "resume_client"
  /**
   * **甲方在业务经理正跑回合时说了话 —— 排队等下一轮带上**(036 +
   * `answer_client_message` 规则)。与 `resume_client` 同族:「有人刚对你说话」,
   * 只是这一条的载体是排队消息(`queued_client_messages`),不是已答复的提问。
   */
  | "answer_client_message"
  /**
   * **定时唤醒到点了**(038 + `wakeup_due` 规则):业务经理自己排的时间锚
   * (`wakeups`,at 一次性 / every 周期)。正文按 note 的意思走 ——
   * 该向甲方说话时业务经理用 `tell_client`(那条通道不受这格影响)。
   */
  | "wakeup_due"
  /**
   * **职责到点了**(039 + `duty_due` 规则):业务经理开工(先列功课再派活)或收工
   * (逐步交代、写自省)。两种形态同一条待办,由库里有没有未收工的一轮决定。
   * **正文直接进甲方通道** —— 开工那轮写这一轮打算做哪几步,收工那轮就是日报。
   */
  | "duty_due"
  /**
   * 质检判了「不通过」,这份产出回到**写它的人**手上返工(2026-10-07 真机事故补)。
   *
   * ⚠️ 它不是「退回」这个动作的别名:fail 只是写下**一行结构化结论**
   * (`review_verdicts`),而这一步是**从那一行推出来的下一步** —— 判据在库里
   * (「最近一次结论是 fail 且那之后这条工作项自己没有新产出」),目的地由
   * **产出边上的作者**决定(没有作者才兜底给项目经理;轮次到界换人)。
   *
   * 事故现场:三次 fail 之间**一个执行回合都没有**,因为原判据把返工退给了
   * **工作项负责人**,而那条工作项是容器 —— 容器不在 `myOpenWorks` 里,
   * 于是没有任何执行者接手,而收口又把它 8 秒内写回 `done`。
   */
  | "rework"
  /**
   * **甲方拒收了一份交付物 —— 退回给写它的那个人返工**(2026-10-08,029)。
   *
   * 与 `rework` 是**同一款**判据(「一行结论 → 推出来的下一步」),只是那一行
   * 从质检的 `review_verdicts` 换成了甲方的 `delivery_verdicts`:
   * 最近一次裁决是 `reject`,且那之后这条工作项上没有比它更新的产出。
   * 目的地同样是**产出的作者**(没有作者才兜底给项目经理;第 3 轮起换人)。
   *
   * ⚠️ **它不是「收口失败」的别名**:甲方拒收**不改变** `projects.status`
   * (组织照常运转),改的是「这条交付物还没被接受」这个事实 ——
   * 于是收口门继续不成立,直到新的一版被接受。
   */
  | "rework_rejected"
  /**
   * **平台已经不再叫醒某条待办了 —— 换个人来处置**(2026-10-07 补)。
   *
   * 判据**不是**「一段时间没人在干活」(墙钟启发式),而是库里那份不用猜的记录:
   * `dispatch_attempts` 到顶那一行。它是**换手**语义 —— 被放弃的待办本来就归项目经理的
   * 那些不算(机械读规则表的 `then.targetRole`),否则只是同一个模型被同一件事叫第四次;
   * 升级链到 PM 为止(升级待办自己不再触发升级)。
   */
  | "escalate_stalled_work"
  /**
   * **所有工作项都真终结了,而项目一份已验收交付物都没有 —— 业务经理判断这是怎么了**
   * (2026-10-07 补)。
   *
   * 这一格此前没有任何规则:`close_finished_project` 要求「已验收交付物 ≥ 1」、
   * `handover` 要求「有一份已验收交付物」,两条在这里**都恰好不成立** ⇒ 无人被叫醒,
   * 项目永远是 `active`。它同时盖住「交付物写成 `open` 之后就永远是 `open`」那种死尾。
   */
  | "review_undelivered_project"
  /**
   * 项目里**没有一件没做完的事**了,该业务经理判断要不要收口了(022 + 规则
   * `close_finished_project`)。
   *
   * ⚠️ 它存在理由是一次**真机观察**(2026-10-06 17:2x,项目「美股自动化交易平台
   * 方案设计」):11 条工作全部 `done` + `review_state='done'`、6 条 `review_verdict`
   * 全部 `pass`、outbox 空、`openWorks=0` —— 而 `projects.status` 永远是 `active`。
   * `project_close` 工具**一直有生产调用方**(`tools/project.ts`),但**没有任何规则
   * 叫醒谁去调它**,于是「组织已经把活干完了」与「这个项目还没结束」在界面上
   * 长得一模一样。
   */
  | "close_project";

/**
 * **这几类待办回合的正文,就是给甲方看的话** —— 与「是不是 `todo` 触发」无关。
 *
 * ── 它补的是什么 ─────────────────────────────────────────────────
 *
 * 真机现场(同一个项目,2026-10-06):业务经理在**24 次**平台叫醒的回合里
 * `tell_client` 调用次数是 **0**。客户通道会话里他一共 33 条消息,按封套拆开是
 * `broadcast 8` / `turn+todo 24` / `turn+user 1` —— 而 `turn+todo` 的那 24 条
 * **甲方一条都没看到**(读面判据见 `web/src/lib/data.ts` 的 `channelOf` 第 4 步)。
 *
 * 后果不是「少了几条消息」。14:52:07 那一条 BM 写着:
 *
 * > 「这里有**一个关键张力**我必须当面说清:**live_aggressive 与 W3-Q2 已定的
 * > Cash account + < $25k 账户不匹配** …… 按业务经理纪律:冲突要当面说清。」
 *
 * 那条正文被第 4 步整条滤掉。甲方从头到尾不知道自己的两个拍板互相打架。
 *
 * ── 为什么改判据而不是改提示词 ─────────────────────────────────────
 *
 * 提示词里**已经**写着「没播报就要留一行 `[未播报]`」,而业务经理 24 次都没留
 * (其中 8 次留了 —— 恰恰说明他知道这条规矩,只是把「要交代」误当成了内部义务)。
 * **靠模型自觉的约定已经被真机证伪过一次**,所以判据这一侧必须自己站得住。
 *
 * ── 为什么这三个取值不算「语义猜测」(§2.11.3)─────────────────────
 *
 * 它是 `TriggerTodoKind` 这个**闭合集**上的一个子集,每个取值的名字本身就是它的
 * 定义:`handover` = 把交付物交付给甲方、`report_downstream` = 向下游/甲方交代、
 * `resume_client` = 处置甲方的答复。**这三件事没有一件是「组织内部在动」** ——
 * 它们按定义就是冲着甲方去的。规则仍然**不读任何正文**,判据全在闭合集上。
 *
 * ⚠️ **唯一真相在这里**:读面(`web/src/lib/data.ts`)与写面
 * (`src/platform/host/serve.ts` 的 `detectUnannouncedTurn`)都从这里取,
 * 两边各抄一份就是本项目付过好几次代价的「两份定义迟早漂」。
 */
export const CLIENT_FACING_TODO_KINDS: ReadonlySet<TriggerTodoKind> = new Set<TriggerTodoKind>([
  "handover",
  "report_downstream",
  "resume_client",
  // 2026-11-22(036):这一轮的存在原因就是「甲方说了话等回应」——
  // 正文按定义就是冲着甲方去的(与 resume_client 同一条推理)。
  "answer_client_message",
  // 2026-11-27(039):职责到点的那一轮 —— 开工那轮是「这一轮打算做哪几步」,
  // 收工那轮就是日报。甲方设了职责就是为了看这些,不进他眼前等于白做。
  "duty_due",
]);

/**
 * 这一类待办叫醒的回合,正文**自动**进甲方通道(说话人是 `clientFacing` 时)。
 *
 * ⚠️ **参数接受 `undefined`** —— 不是一个可以省的细节:`session_messages.todo_kind`
 * 是可空列,migration 022 之前的存量行、以及任何**没落**这一列的行,读到的都是
 * `undefined`。把 `undefined` 收进签名,就让「缺这一维」在**类型上**就是
 * `false`(fail-closed:正文留在内部通道,不上屏),而不是让每个调用点自己写一遍
 * `!== undefined` 判断 —— 漏一处就是一个静默的上屏。
 *
 * 说话人是不是 `clientFacing` **不由这个函数回答** —— 它只回答「这一轮为什么存在」。
 * 两半都成立才进甲方通道,拼装在读面(`web/src/lib/data.ts` 的 `channelOf`)。
 */
export function todoKindReachesClient(kind: TriggerTodoKind | undefined): boolean {
  return kind !== undefined && CLIENT_FACING_TODO_KINDS.has(kind);
}

/**
 * 这一轮**为什么存在**。判据只有两半(设计 1 §2.10 的通道分离):
 *
 *   - `user`  —— 甲方亲口发起的那一轮(以及在对话里回显他自己那句话的封套)。
 *     **这一轮的正文对甲方可见。**
 *   - `todo`  —— 排空器按 `collectTodos` 的待办叫醒的回合(`todoKind` 说清是哪条,
 *     取值域是**闭合集**)。**这一轮的正文不是对甲方说的话** —— 它是组织内部
 *     在动,甲方要看的是成员页里那份「他产生了什么对话」。
 *
 * ⚠️ **它不表达「播报显不显示」** —— 那是 `source` 的事(见下)。
 */
export type TurnTrigger =
  | { kind: "user" }
  | { kind: "todo"; todoKind: TriggerTodoKind };

/**
 * `TurnTrigger` 的**判别那一维**(前端 / 读面只需要它)。
 *
 * 判据只读 `kind`:通道分离问的是「这一轮为什么存在」,而 `todoKind` 是「哪一类
 * 待办」—— 后者既不参与判定,也没有任何一个前端读者(`web/src/stores/conversations.ts` 的
 * `isTurnTrigger` 与 `web/src/lib/data.ts` 的 `channelOf` 都只读 `kind`)。
 * 所以它**不落库**(`migrations/019_message_origin.sql` 只存 `trigger_kind`),
 * 前端那条 `TurnOrigin` 也收窄到这一维 —— 契约上的三段联合(WS 封套 / 落库行 /
 * 前端轮)因此是**同一个形状**,`web/src/entities/turn.ts` 的 `TurnOrigin` 直接
 * 就是下面那个 `MessageOrigin`。
 */
export type TurnTriggerKind = TurnTrigger["kind"];

/**
 * 一个**回合封套**的建轮事件(`source: "turn"`)。
 *
 * 用户消息的回显与某条助手正文都走它 —— 判据是「**它由回合驱动流程发出**」,
 * 与 role / agentId 无关(那两维说的是「谁在说话」)。
 *
 * ⚠️ `trigger` **必填,不是可选** —— 与 `agentId` 同一条纪律(§2.10.2):
 * 可选 = 漏填也编译得过,而漏填的表现是「工件触发的回合正文」被当成「甲方
 * 触发的」照样进对话页(**静默判错**)。必填之后每个构造点都必须显式说清这一轮
 * 为什么存在,TS 会把它们全部点出来。
 *
 * ⚠️ `role: "user"` 的那条**也带** `trigger: { kind: "user" }`,不是冗余:
 * 「谁在说话」与「为什么有这一轮」是两个维度(见本文件 `TurnTrigger` 上方那张
 * 表)。若按 role 把它拆成「assistant 必填 / user 免填」,契约会按 role 分成两半,
 * 而「漏填」在那半边重新变成可能 —— 那正是这条纪律要关掉的门。
 *
 * 形状由下面两条编译期断言守着(`_TriggerMustBeRequired` /
 * `_MessageStartHasExactlyTwoSources`)。
 */
export interface TurnMessageStart {
  type: "message_start";
  projectId: string | null;
  messageId: string;
  role: "user" | "assistant";
  /** 谁在说话。**`null` = 甲方**(与 `SessionMessageView.agentId` 同义) */
  agentId: string | null;
  /** 这个封套是**回合驱动流程**发的(用户消息回显 + 助手正文) */
  source: "turn";
  /** 这一轮为什么存在。**必填** —— 见本接口的说明 */
  trigger: TurnTrigger;
  /** 这一轮发生在**哪条对话线**上(migration 024)。**必填** —— 见 `ServerEvent` 那段说明 */
  sessionId: string;
}

/**
 * 一个**播报封套**的建轮事件(`source: "broadcast"`)。
 *
 * **只有一处发它**:`src/platform/transport/hub.ts` 的 `clientChannel.tell`
 * (即 `tell_client` 工具投递给甲方的那条播报)。它与普通回合的三个信封
 * (`message_start` / `delta` / `message_end`)**长得一模一样**,这里是它们唯一的
 * 可分判之处。
 *
 * ⚠️ **它没有 `trigger`,这是结构性的,不是遗漏。** 播报是**无条件**投递给甲方的
 * 一条**独立消息**(它自己落库、有自己的 `messageId`,见 `hub.ts` 文件头),不属于
 * 任何一个回合。所以:
 *   - 「工件触发的汇报」那一轮里,业务经理的**正文**带
 *     `trigger.todoKind = "report_downstream"`(该被收进内部视图),
 *     而它在同一轮里做的**播报**是**另一条封套** —— 这条无条件显示。
 *   - 显示判据因此只能落在 `source` 上;`trigger` 那一维**根本不参与**播报的判定,
 *     这正是「正交」在类型上的表达:**播报封套上读不到任何 `trigger` 信息**,
 *     想「顺手用 trigger 判一下」的代码在这一支上**编译不过**。
 *
 * ⚠️ 把 `trigger` 抄到这一支上(哪怕只是为了「对称」)会让上面那条推理重新变得
 * 可写错:`_BroadcastMustNotCarryTrigger` 是一条编译期断言,加了就红。
 */
export interface BroadcastMessageStart {
  type: "message_start";
  projectId: string | null;
  messageId: string;
  role: "user" | "assistant";
  agentId: string | null;
  /** 这个封套是**播报**(`tell_client`),不是任何回合的正文 */
  source: "broadcast";
  /** 播报落在**哪条对话线**上(migration 024)。**必填** —— 同上 */
  sessionId: string;
}

/**
 * 服务端 → 客户端。
 *
 * 每条带项目的事件都有 `projectId` —— 前端据此把流分派到正确的项目面板
 * (jev:按项目分组呈现)。
 *
 * ⚠️ **`projectId: null` 的含义是「这条对话没挂项目」,不是「没有项目」** ——
 * 无项目上下文的事件(`ready` / `pong`)根本没有这个字段。
 * 这个区分是刻意的:没挂项目的对话是**一条真的对话**(它的消息落库、它有自己的历史),
 * 只是它不属于任何项目;把它与「没有上下文」混成一个值,前端就再也分不清
 * 「这条流是某条对话的」还是「这条流不属于任何对话」。
 * 消息类事件上还有**必填的 `sessionId`(= 对话 id)**:没挂项目的对话可以有很多条,
 * 光靠 `projectId: null` 分不出是哪一条 —— 前端按它过滤,不靠项目分派。
 * `eventProjectId()` 对它们返回 `null`(与无项目事件一致)。
 *
 * ── 说话者身份(`agentId`)只出现在**能建轮**的两个事件上 ──────────
 *
 * `message_start` 与 `tool_start` 带**必填**的 `agentId`;`delta` /
 * `thinking_delta` / `message_end` / `tool_end` **不带** —— 它们全部追加到
 * 「当前那一轮」,而那一轮是被前两个事件建出来的 ⇒ **身份在建轮那一刻就定了**,
 * 再加一遍没有读者。
 *
 * 语义与取值域**不新造**:`agentId: string | null`,`null` = 甲方 ——
 * 与 `SessionMessageView.agentId`(本文件)以及 `session_messages.agent_id`
 * 的注释逐字同义(`migrations/009_collaboration.sql:45`:「NULL = 甲方(用户)
 * 说的话」)。
 *
 * **类型上必填,不是可选**:可选 = 漏填也编译得过,而漏填的表现是前端把它当成
 * 一个**无名助手**(静默);必填之后每个构造点都必须显式说清是谁,TS 会把它们
 * 全部点出来。为什么不加 `speakerRole` / `channel`、以及 §2.10.3 那条
 * 「回合中途播报吞字」的已知缺陷(与本字段无关,靠它救不了),
 * 见 `docs/DESIGN-PLATFORM.md` §2.10.2 / §2.10.3。
 *
 * ── `message_start` 上的**另外两维**(2026-10-06 新增)─────────────────
 *
 * `message_start` 因此有三个互相独立的维度:`agentId`(谁在说)、`trigger`
 * (这一轮为什么存在)、`source`(这个封套是谁发的)。两条纪律与 `agentId` 同源:
 *
 *   ① **`trigger` 必填**(只在回合封套上)—— `todoKind` 是**闭合集**
 *      (`TriggerTodoKind`,与 `runtime/dispatcher.ts` 的 `TodoKind` 有编译期对账)。
 *   ② **播报封套(`source: "broadcast"`)不带 `trigger`** —— 播报无条件显示,
 *      它不能被任何「回合级」判据连坐。
 *
 * 三条编译期断言把这两条钉在本文件末尾(`_TriggerMustBeRequired` /
 * `_BroadcastMustNotCarryTrigger` / `_MessageStartHasExactlyTwoSources`):
 * 破坏契约的那一次 `tsc` 会红,而不是等到界面上少了一条线才被发现。
 */
export type ServerEvent =
  /**
   * 连上了(每次连上 / 重连上各一次)。⚠️ 2026-12-07 之前它还带 `modelId` / `provider` / `cwd`
   * 三个字段,值是 hub 写死的 `null` / `null` / `""` —— 这一层拿不到这些值,却让读它的人
   * 以为「服务端自报了模型」。**此刻用哪个模型 / 叫什么名字只有一个读面**:`GET /api/health`
   * 与 `GET /api/config`(读当前设置,见 `HttpDeps.effective`)。
   */
  | { type: "ready" }
  | { type: "pong"; ts: number }
  | TurnMessageStart
  | BroadcastMessageStart

  /**
   * ⚠️ **七条消息类事件都带 `sessionId`**(migration 024)。
   *
   * 一个项目下面现在可以有多条对话线,而前端此前**按 `projectId` 过滤**消息 ——
   * 那在 1:1 的年代是对的,现在它会把**所有线**的消息混进同一个面板。
   *
   * 为什么逐条加而不是「合成一个 message 事件」:这些事件是**流式**的,
   * `delta` / `thinking_delta` 走的是同一条 WS 连接(7-I 的两条流分离不许合并),
   * 而 `tool_start` / `tool_end` 还要带 `agentId`。
   *
   * ⚠️ **`sessionId` 是必填,不是可选** —— 与 `send` 那侧相反。理由:
   * 一个事件**落错会话**的表现是「模型在 A 线说的话出现在 B 线的面板里」,
   * 而那种错在界面上**看不出来**(它就是一段正常的回复)。漏填必须编译失败,
   * 哪怕代价是逐个改所有发射点(那个列表是封闭的:下面这七条)。
   */
  | { type: "delta"; projectId: string | null; sessionId: string; messageId: string; text: string }
  /**
   * 内部推理。**与 delta 是两条流,永不混流** ——
   * 7-I 的现场:判据写成了不存在的 "thinking",1853 字符推理落进 content
   * 被当成正式回复展示给用户。
   */
  | { type: "thinking_delta"; projectId: string | null; sessionId: string; messageId: string; text: string }
  | {
      type: "message_end";
      projectId: string | null;
      sessionId: string;
      messageId: string;
      /**
       * 这一次 LLM 调用的用量。**可选**:调用点不传时整个字段缺席
       * (与「传了一个全零的对象」不是一回事)。
       *
       * ⚠️ **2026-10-05 契约扩展:`cacheRead` 进来了。** 起因是实测:
       *
       *   call#1  input=10063  cacheRead=128
       *   call#2  input=335    cacheRead=10112     ← cacheRead 是 input 的 30 倍
       *
       * 旧契约只有 `{ input, output }`,而前端 `currentUsage` **只累加 input+output**
       * ⇒ **缓存命中的那部分完全不计** —— 而 `cacheRead` 恰恰是省钱的那一块。
       * 字段名以 `pi-ai/dist/types.d.ts` 的 `Usage` 为准:**没有** `inputTokens` /
       * `outputTokens`。
       *
       * ⚠️ **前端要跟着改**(`web/src/stores/connection.ts` 的 `currentUsage` 只累加
       * input+output,`web/src/components/chat/MessageList.tsx` 只显示 in/out)
       * —— 那两个文件不在本次改动的可碰清单里,所以本契约先行、界面在 T5 跟上。
       *
       * `cost` **刻意不在这里**(只显示 token 数,不显示金额,用户已定)。
       */
      usage?: { input: number; output: number; cacheRead: number };
    }
  | {
      type: "tool_start";
      projectId: string | null;
      sessionId: string;
      messageId: string;
      /** 谁在调这个工具。取值域与 `message_start` 同源(`null` = 甲方);实际调用方总是某个角色 */
      agentId: string | null;
      tool: WsToolInfo;
    }
  | { type: "tool_end"; projectId: string | null; sessionId: string; messageId: string; tool: WsToolInfo }
  | { type: "agent_end"; projectId: string | null; sessionId: string; ts: number }
  /**
   * **业务经理立起了项目** —— 前端应刷新项目列表。
   *
   * `conversationId` = 新项目的**项目对话**(每项目恰一条):
   *   · 甲方在一条没挂项目的对话里立的 ⇒ 就是这条对话本身(它变成了项目对话,
   *     消息一条没搬;之前带 `projectId: null` 的那些事件,说的一直是它);
   *   · 在一个已经挂了项目的对话里又立了一个 ⇒ 平台当场给新项目建的那条 ——
   *     界面据此给一条「去它的对话」。
   * 它由**服务端**在回合结束后发出 —— 不是工具直接广播:
   * 中途广播会让前端在一条正在流的回合里换上下文,半个回合的输出会落错面板。
   */
  | { type: "project_opened"; projectId: string; name: string; conversationId: string }
  /** 业务经理向甲方提了一个问题 —— 前端应弹出来让用户答 */
  | { type: "client_question"; question: ClientQuestionView }
  /** 该问题已被回答(可能是本端答的,也可能是别处答的) */
  | { type: "client_question_answered"; projectId: string; questionId: string; decisionArtifactId: string }
  /** 黑板上多了一条工件 */
  | { type: "artifact_created"; artifact: ArtifactView }
  | { type: "work_changed"; projectId: string; workId: string; status: WorkStatus }
  | { type: "blocker_changed"; projectId: string; blockerId: string; status: BlockerView["status"] }
  /**
   * 该有提问已过截止时间仍未答复。
   *
   * **调度器只做这一件事:如实告诉你。** 它**不会**自动升级 —— 2026-10-04 经
   * jev 校准(p=0.81):单人本地服务里「人暂时没回」是常态而不是故障,
   * 自动升级会把组织图变成噪音放大器,而噪音的代价是用户学会忽略通知。
   *
   * 收到它该做的是:前端把该项目的待办标注为超时并置顶。**不自动替用户决定。**
   */
  | { type: "overdue_asks"; projectId: string; askIds: readonly string[]; count: number }
  /**
   * **一个回合的用量刚落库**(`turn_usage` 多了一行)。
   *
   * ── 为什么 `projectId` 是**必填**(这类坑踩过一次)──────────────────
   *
   * 「按项目分组呈现」是这个界面的基本裁决,而一条**不带 `projectId`** 的实时
   * 事件在多项目并行时会被前端按当前上下文累积 —— 于是 A 项目花的 token 会被
   * 记到 B 项目头上(bug② 那一类跨项目污染)。所以这里**必须**带 `projectId`,
   * 而**`null` 是它的一种合法取值**(没挂项目的对话:那笔账不记在任何项目头上,见 018)。
   *
   * 这与 `message_start` / `tool_start` 的 `agentId` 是同一条纪律:
   * **类型上必填,不是可选** —— 可选 = 漏填也编译得过,而漏填的表现是静默的。
   *
   * 收到它该做的是:递增该项目的 revision(或直接把 `usage` 并进首屏数字),
   * **权威值仍以 `GET /api/projects/:id/usage` 为准** —— 事件会丢(断流),
   * 而库不会。
   */
  | { type: "usage_recorded"; projectId: string | null; usage: TurnUsageView }
  /**
   * **甲方那句话排上了队**(036):收件人正跑回合,这句话会在它下一轮带上。
   *
   * 消息本体已照常落库并通过 `message_start` / `delta` / `message_end` 广播
   * (对话页照常显示);这条事件说的是**那句之外的另一件事** —— 「他现在还
   * 顾不上,但这句话没有丢」。前端据此给一句状态提示,不改动消息本身。
   */
  | { type: "message_queued"; projectId: string | null; sessionId: string; messageId: string }
  /**
   * **甲方在业务经理回答时说的话,已经补进当前这一轮**(2026-11-25,补话)。
   *
   * 与 `message_queued` 的区别:那句话不等下一轮 —— 当前这批工具调用跑完后就会
   * 送进模型。与 `message_queued` 同一条纪律:`sessionId` 必填(哪条线上补的),
   * 前端只在**那条线**上显示提示。
   */
  | { type: "message_steered"; projectId: string | null; sessionId: string; messageId: string }
  /**
   * **驱动者循环停在了异常的位置** —— 撞上单次级联上限,或检测到「同一个待办
   * 在项目状态没变的情况下被反复唤醒」。
   *
   * 为什么必须有这条事件:级联到界时**不能静默停** —— 界面会回到 `idle`,而用户
   * 会以为「还在跑」或者「已经做完了」。这两种误解都会让他在错误的时刻做决定。
   *
   * `reason`:
   *   - `max_rounds`:跑得动但没跑完(项目太大,或某个角色原地打转)
   *   - `no_progress`:同一个待办重复出现而项目状态没变 —— 再叫也不会不同
   *
   * 收到它该做的是让用户看见,由他判断继续还是插手。
   * **平台不替他决定再跑一轮。**
   */
  | {
      type: "cascade_stopped";
      projectId: string;
      /**
       * **派发次数**(attempts)。⚠️ 它**不是**「跑了几个 agent 回合」:
       * 拒绝执行(工作项已是终态 / 负责人不是 worker)与建会话失败都算一次派发,
       * 却没有叫醒任何 agent。真回合数见 `turns`。
       *
       * 2026-10-05 真机:一条 `max_rounds` 告警写着「8 个 agent 回合」,而 8 次派发
       * 里只有 2 个真回合 —— 只报一个数就是**假现场**。
       */
      rounds: number;
      /** 其中**真的叫醒了一个 agent** 的次数(`≤ rounds`) */
      turns: number;
      reason: "max_rounds" | "no_progress";
      detail: string;
    }
  /**
   * `projectId` 三态:字符串 = 该项目;**`null` = 没挂项目的对话**;
   * 缺省 = 与任何上下文无关(如 JSON 解析失败)。
   *
   * `conversationId`(可省):错误与**哪一条对话**有关 —— 按对话发来的指令
   * (`send` / `interrupt` 的新形状)失败时带上。没挂项目的对话 `projectId` 都是
   * `null`,只靠它分不出是哪一条。
   */
  | {
      type: "error";
      projectId?: string | null;
      conversationId?: string | null;
      error: { code: string; message: string; provider?: ProviderErrorInfo };
    };

// ── 契约纪律的**编译期**断言(2026-10-06)────────────────────────────
//
// 「必填」与「正交」这两条不能只写在注释里 —— 注释不会红。这里把它们写成
// 类型层面的断言:违反时 `tsc -p tsconfig.server.json` 与
// `tsc -p tsconfig.web.json` **都会在本文件报错**(两份 tsconfig 的 include
// 都含 `shared/**`)。纯类型,不产生任何运行时代码。
//
// 负样本(已实跑,原文见报告):
//   · 把 `TurnMessageStart.trigger` 改成 `trigger?: TurnTrigger`
//     ⇒ `Type 'false' does not satisfy the constraint 'true'.`
//   · 给 `BroadcastMessageStart` 加回 `trigger`
//     ⇒ 同样报错。
// 改回来 ⇒ 两条 typecheck 都是 0 error。

/** `T` 必须**恰好**是 `true`;算出来是 `false` 时**在断言处**编译失败。 */
type AssertTrue<T extends true> = T;

/** ① `trigger` **必填**(不是可选)—— 回合封套漏填必须编译不过。 */
type _TriggerMustBeRequired = AssertTrue<
  undefined extends TurnMessageStart["trigger"] ? false : true
>;

/** ② 播报封套**不得**带 `trigger` —— 播报的显示判据与 `trigger` 那一维正交。 */
type _BroadcastMustNotCarryTrigger = AssertTrue<
  "trigger" extends keyof BroadcastMessageStart ? false : true
>;

/**
 * ③ `message_start` 的 `source` **只有两种**。
 *
 * 加第三种(例如将来某条「系统提示流」)时这一行会红 —— 那是刻意留的门:
 * 每一处「显示与否」的判据都必须显式表态,不许有一条新封套**静默地**
 * 落进「既不是回合、也不是播报」的缝隙里。
 */
type _MessageStartHasExactlyTwoSources = AssertTrue<
  Extract<ServerEvent, { type: "message_start" }>["source"] extends "turn" | "broadcast"
    ? true
    : false
>;

/**
 * 事件属于哪个上下文。返回 `null` = 不属于任何项目
 * (无项目事件,或**没挂项目的对话** —— 见上面 `ServerEvent` 的说明)。
 */
export function eventProjectId(ev: ServerEvent): string | null {
  return "projectId" in ev && typeof ev.projectId === "string" ? ev.projectId : null;
}


// ── HTTP 接口面(冻结于 2026-10-04)────────────────────────────────
//
// 这份表是**前后端的共同约定**:前端照它写 `lib/api.ts`,后端照它实现路由。
// 任何一方要改,改的是这里 —— 然后两边各自编译会立刻报错。
//
// 设计原则:
//   - **对话是一等实体**(2026-12-05 领域模型重构,迁移 043;此前「项目为中心、没有
//     `/api/conversations*`」):对话归甲方与业务经理,挂在哪个项目**可空**——
//     没挂项目的对话(谈新项目、随口聊)、项目对话(每项目恰一条)、交付对话(每份交付物一条)。
//     读面在 `/api/conversations*`;`GET /api/projects/:id/messages` 留给项目「记录」段读内部记录。
//     ⚠️ 2026-12-06(批 4)退役:`GET /api/bm/messages`(2026-12-04 的跨项目流)、
//     `/api/intake/messages|usage|live`(「接待会话」——全局只有一条的那个前提已不成立)、
//     `GET /api/sessions`、`POST /api/projects/:id/sessions`(「另开一条」由新对话取代)。
//   - **对话只归档不删除**(记录一条不丢):`PATCH /api/conversations/:id` 只认 `{ archived }`。
//   - **harness 只读**(scope=readonly,p=0.990):只有 GET,没有 PUT / reset。
//
//   GET    /api/health                        → HealthResponse
//   GET    /api/config                        → AppConfigResponse
//   GET    /api/settings                      → SettingsPublic       (shared/types/settings.ts)
//   PUT    /api/settings                      → { ok, settings }
//   GET    /api/providers                     → { providers: ProviderInfo[] } (shared/types/settings.ts)
//   ── 职责(039,2026-11-27):一条职责 = 一个长期项目 + 一条职责记录 ──
//   GET    /api/duties                        → { duties: DutyView[] }
//   POST   /api/duties                        → { duty: DutyView } [201]
//                                                (+ workspaceBootstrapped / workspaceProblem,
//                                                 与 `POST /api/projects` 同一组字段、同一个理由)
//   PUT    /api/duties/:id                    → { duty: DutyView }
//   POST   /api/duties/:id/run-now            → { duty: DutyView }
//                                                ⚠️ **唯一由人写**的「现在就开工」:把下一次
//                                                排定改成此刻。已暂停 / 有一轮没收工 ⇒ 409 conflict。
//   ── 项目 ──
//   GET    /api/projects                      → { projects: ProjectSummary[] }
//   POST   /api/projects                      → { project: ProjectSummary } [201]
//                                                ⚠️ **不是 UI 的立项路径**。立项的
//                                                正常动作是业务经理在一条没挂项目的
//                                                对话里调 `project_open`(见 WS 的
//                                                project_opened:那条对话随即变成
//                                                这个项目的项目对话,消息一条不搬)。
//                                                这条端点留着供 API/维护用途,前端不调它。
//   GET    /api/projects/:id                  → { project: ProjectDetail }
//   GET    /api/projects/:id/works            → { works: WorkView[] }
//   GET    /api/projects/:id/artifacts        → { artifacts: ArtifactView[] }
//   GET    /api/projects/:id/usage            → ProjectUsageResponse
//                                                「这个项目花了多少 token」——
//                                                合计 / 今日 / 按角色 / 最近 N 天。
//                                                **只有 token,没有金额**(见
//                                                `ProjectUsageView` 那一段)。
//                                                `?days=`(默认 7,上限 365)定窗口,
//                                                `?limit=` 只截 `byDay`(截断时
//                                                `byDayTruncated: true`)。
//   GET    /api/projects/:id/messages         → MessagesResponse
//                                                ⚠️ 读的是这个项目的**全部**记录
//                                                (`?sessionId=` 可收窄到一条对话)——
//                                                项目详情「记录」段用它。业务经理页
//                                                读的是下面 `/api/conversations/:id/messages`。
//   GET    /api/projects/:id/sessions         → ProjectSessionsResponse
//                                                这个项目有哪几条对话(项目对话在前)。
//                                                ⚠️ 前端已无读者(批 4);留给 API / 测试。
//   GET    /api/projects/:id/member-conversations → MemberConversationsResponse
//                                                「谁产生了什么对话」:按 agent_id
//                                                **在 SQL 里** GROUP BY(条数是真值,
//                                                不是「返回了多少条」)。
//   GET    /api/projects/:id/agents/:agentId/conversations → AgentConversationsResponse
//                                                「**某个人具体说了什么**」:逐条对话线
//                                                + 选中那条线的**全文**(旧 → 新)。
//                                                `?sessionId=` 选线;`?limit=` 调窗口。
//                                                `messages` 里只有他自己的话 + 甲方在
//                                                同一线上的话(别人的发言与平台通知
//                                                不在这里)。
//   GET    /api/projects/:id/asks             → { asks: AskView[] }
//   GET    /api/projects/:id/blockers         → { blockers: BlockerView[] }
//   GET    /api/projects/:id/changes          → { changes: ChangeView[] }
//   GET    /api/projects/:id/members          → { members: MemberView[] }
//   GET    /api/projects/:id/live             → { live: ProjectLiveView }
//                                                「**此刻**在做什么」——成员页的
//                                                「正在做什么」区与工件页 DAG 的
//                                                「在跑」标记共用这一条。
//                                                它**不参与判定**:判定仍是
//                                                `collectTodos`(`?` 无查询参数)。
//                                                运行期两项(忙闩 / 定时器心跳)来自
//                                                宿主内存,接不上时 `runtime:
//                                                "unavailable"` —— 那时 `turn`
//                                                一律 null 且**不是**「没在跑」。
//   GET    /api/projects/:id/workspace        → { workspace: WorkspaceView }
//                                                **只读**的「项目文件系统」观测面
//                                                (设计 `docs/DESIGN-WORKSPACE.md`
//                                                §4.4):盘上有什么 + 索引引用了
//                                                什么 + 两边对不对得上。
//                                                `runtime: "unavailable"` 是
//                                                **读不到根目录**,不是「空目录」;
//                                                `missing` 是逐条 stat 出来的,
//                                                不受遍历上限影响。
//                                                项目不存在 → 404。
//   ── 对话(一等实体,migration 043)──
//   GET    /api/conversations                 → ConversationsResponse
//                                                对话历史:`?archived=1` 连归档的一起给。
//                                                标题服务端算好(交付对话 = 交付物标题 /
//                                                项目对话 = 项目名 / 其余 = 甲方第一句话的
//                                                前 24 个字);一条消息都没有的对话不在列表里。
//   GET    /api/conversations/:id/messages    → ConversationMessagesResponse
//                                                一条对话的消息,游标翻页。对话不存在 ⇒ 404,
//                                                **不是空列表**。
//   PATCH  /api/conversations/:id             { archived: boolean } → ConversationSummaryView
//                                                归档 / 取消归档(没有删除)。
//   POST   /api/conversations/:id/read        → { id, lastReadAt }
//   GET    /api/conversations/:id/live        → { live: ConversationLiveView }
//                                                「此刻有没有人在这个上下文里跑」——
//                                                与「忙」是同一个键(`TurnScope`)。
//   ── 工件 ──
//   GET    /api/artifacts/:id                 → { artifact: ArtifactView }
//                                                正文**不再随工件返回**(2026-10-08
//                                                起正文住文件,`ArtifactView.bodyPath`
//                                                是落点),要用下面这条现读。
//   GET    /api/artifacts/:id/content         → ArtifactContentView
//                                                读工件正文。`?at=<sha>` 读**历史
//                                                版本**(`git show <sha>:<path>`)——
//                                                索引记了 `commitSha` ⇒ 正文按 sha
//                                                可寻址,`git revert` 回滚之后照样
//                                                读得出来。
//                                                ⚠️ 文件不在 HEAD / sha 不可达 ⇒
//                                                `runtime: "unavailable"` + `problem`,
//                                                **不是空正文、不是 404**。
//   POST   /api/artifacts/:id/verdict          { verdict:"accept"|"reject", note? }
//                                              → { ok, acceptance: ArtifactAcceptanceView }
//                                                **甲方的验收裁决**(029)。这是全平台
//                                                **唯一**能把「甲方收不收」写成事实的
//                                                入口:任何角色都没有这个能力(模型
//                                                不能替甲方拍板),所以它只有 HTTP 面。
//                                                只对 `kind='deliverable'` 且**已经交付**
//                                                (有交付会话)的工件成立 —— 没收到货
//                                                谈不上验收。追加式:改判再写一条,
//                                                读面取最新那条。
//                                                ⚠️ 终态项目 409:收口之后再验收
//                                                等于给一个已经不可逆的结论补签。
//   ── 待甲方答的问题(跨项目;左栏徽标用它)──
//   GET    /api/client-questions              → { questions: ClientQuestionView[] }
//   POST   /api/client-questions/:id/answer   → { ok, decisionArtifactId }
//   ── harness ──
//   GET    /api/harness                       → HarnessView
//   PUT    /api/harness/units/:unitId         { content }        → { ok, content, backupPath? }
//   POST   /api/harness/units/:unitId/reset   { confirm:"reset" } → { ok, content }
//   GET    /api/harness/units/:unitId/backups → { backups: [{file,path}] }
//   ── 自己的仓库与经验库(migration 040;三个执行角色才有,其余角色 404)──
//   GET    /api/harness/own/:role           → { own: OwnKitView }
//                                                (仓库位置 / 工具清单 / 经验库计数;
//                                                 整份 GET /api/harness 的 roles[].own 里也有同一份)
//   GET    /api/harness/own/:role/notes?q=&limit= → { notes: AgentNoteView[], counts: { lesson, research } }
//   DELETE /api/harness/own/:role/notes/:id  → { ok }         (人删一条经验;模型只能退休)
//   PUT    /api/harness/own/:role/tools/:name { disabled }     → { tool: OwnToolView }
//                                                (踩刹车 / 松刹车;改了就换掉这个角色的常驻会话)
//   ── 记忆画像(结构化摘要;与 fragments 互补)──
//   GET    /api/profile                       → { entries: Record<string, unknown> }
//   PUT    /api/profile/:key                  { value }           → { ok, key, value, updatedAt }
//   ── 记忆 ──
//   GET    /api/memory/fragments              → { fragments: MemoryFragmentView[] }
//   ── 知识语料(只读检索;设计 docs/DESIGN-KNOWLEDGE.md)──
//   GET    /api/knowledge                     → KnowledgeOverviewView
//                                                (量级 / 时效 / 机制状态;记忆页「知识语料」段用它)
//   GET    /api/knowledge/chunks?q=&projectId=&limit=
//                                             → { chunks: KnowledgeChunkView[] }
//                                                q 空 = 最近索引的块(浏览);q 有 = FTS 检索。
//                                                ⚠️ 块可能 `state: "drifted" | "unavailable"`
//                                                —— **不是 ok 就都不是空正文**。
//   ── 诊断(只读;本地信任模型,与其余 GET 同)──
//   GET    /api/diagnostics/provider-failover → ProviderFailoverResponse
//                                                供应商切换 / 刹车的**近 20 条**历史。
//                                                ⚠️ 它是 `session_messages` 里平台通知
//                                                (`⚠️ 供应商` 前缀)的**审计聚合**,
//                                                **不是结构化遥测** —— 「降级无结构化
//                                                落库」在「已知不实之处」里如实记着,
//                                                这条读面不改变它。
//
// 查询参数:
//   /api/projects?status=draft|active|paused|done|abandoned
//   /api/projects/:id/artifacts?kind=&status=&limit=
//   /api/projects/:id/member-conversations?limit=   (每组消息条数,默认 200,上限 500)
//   /api/memory/fragments?limit=
//   /api/knowledge/chunks?q=&projectId=&limit=      (limit 默认 20、上限 100)
//   /api/projects/:id/usage?days=&limit=            (days 默认 7、上限 365;
//                                                    limit 只截 byDay,默认 = days)
//   /api/conversations?archived=1
//   /api/conversations/:id/messages?limit=&beforeAt=&beforeId=&afterAt=&afterId=
//                                                    (limit 默认 200;游标两半必须成对,
//                                                     只给一半 / 解析不了 ⇒ 当第一页)
//
// **没有** `/api/works` 与 `/api/artifacts`(不带项目)这两个平级列表 ——
// 工作项与工件**总是属于某个项目**,跨项目的同类列表没有使用场景,而提供
// 一个就等于邀请调用方绕过项目这个组织维度。
//
// 列表类接口**一律返回具名键**(`{ projects: [...] }`)而不是裸数组:
// 裸数组以后加不了分页元数据,只能破坏性改接口。
//
// 错误形状(所有非 2xx):`{ error: { code, message } }`
//   code: invalid_body | invalid_args | not_found | already_resolved |
//         not_a_question | settings_write_failed | internal |
//         unknown_unit | confirmation_required | write_failed | no_factory_copy |
//         conflict(409:职责「现在做一次」时已暂停或有一轮没收工;恢复一条工作间已收口的职责)
//
// `unknown_unit` 的响应里**额外带 `validIds`**(在 `error` 对象**里面**,
// 不是 body 顶层)—— 让调用方知道合法 id 有哪些,而不是去猜。

export interface AppConfigResponse {
  /** 实际在用的工作目录(启动时取的一次;与设置里的不一致 = 要重启才生效)。 */
  cwd: string;
  /** 当前设置里的显示名(2026-12-07 起读当前设置;此前是启动时的快照)。 */
  personaName: string;
  /** 此刻有没有一条能用的默认条目(2026-12-07 起读当前设置)。 */
  hasAnyProvider: boolean;
}

export interface MemoryFragmentView {
  id: string;
  kind: "fact" | "preference" | "project" | "context" | "summary";
  content: string;
  importance: number;
  accessCount: number;
  createdAt: number;
}

/**
 * 知识语料(只读检索语料)· 概览
 *
 * ⚠️ 它**不是记忆**:记忆关于**用户**(偏好 / 事实,会淡忘、模型写);
 * 语料关于**项目 / 组织**(对话正文 + 工件正文,不淡忘、**平台写、agent 只读**)。
 * 记忆页把两者并列展示,但必须各自成段 —— 混成一张列表会丢掉这个区别。
 *
 * 这几个数字就是「机制有没有在正常运行」的判据:
 *   · `chunks` vs `ftsRows` 不等  ⇒ 行与 FTS 索引对不上(索引坏了)
 *   · `pending` 非 0              ⇒ 有来源还没进语料(落后,下一个回合边界/下次启动补)
 *   · `lagMs`                     ⇒ 最新来源 与 上次索引 之间差多久(时效性)
 *   · `runtime: "unavailable"`    ⇒ **读不到**,不是「空语料」(迁移没跑 / 库坏了)
 */
export interface KnowledgeOverviewView {
  runtime: "ok" | "unavailable";
  /** 只在 `runtime === "unavailable"` 时有值 —— 必须显示出来,不许渲染成空 */
  problem: string | null;
  at: number;
  chunks: number;
  /** FTS5 索引里的条目数;与 `chunks` 不等 = 索引与行不一致 */
  ftsRows: number;
  sourcesIndexed: { artifacts: number; messages: number };
  pending: {
    artifacts: number;
    messages: number;
    /** 最多 5 条,让「哪几条没进语料」可见(不然那两个数字只能靠猜) */
    preview: KnowledgePendingSourceView[];
  };
  lastIndexedAt: number | null;
  newestSourceAt: number | null;
  /** `max(0, newestSourceAt - lastIndexedAt)`;两边都没有来源时为 `null` */
  lagMs: number | null;
  projects: KnowledgeProjectStatsView[];
}

/** 一条「来源在库里、语料里还没有」的明细(概览的 `pending.preview`)。 */
export interface KnowledgePendingSourceView {
  sourceKind: "artifact" | "message";
  sourceId: string;
  projectId: string | null;
  /** 工件标题 / 消息开头 —— 给人看的,不是 id */
  label: string;
}

/** 一个项目的语料量与时效(概览按项目分行)。 */
export interface KnowledgeProjectStatsView {
  projectId: string;
  name: string;
  status: ProjectStatus;
  chunks: number;
  sourcesIndexed: { artifacts: number; messages: number };
  pending: { artifacts: number; messages: number };
  lastIndexedAt: number | null;
}

/**
 * 一条语料块(明细)。正文**不随列表返回**的老规矩在这里**不适用**:
 * 块本身就是切片,`text` 被索引时的切块上限(`CHUNK_MAX = 1200` 字符)约束着,
 * 所以它是 bounded 的 —— 给出来才能「查明细」。而 agent 走的工具口仍然只给 200 字摘录
 * (那是**提示词预算**,与人看的读面是两件事)。
 */
export interface KnowledgeChunkView {
  id: string;
  sourceKind: "artifact" | "message";
  sourceId: string;
  projectId: string | null;
  projectName: string | null;
  artifactId: string | null;
  artifactTitle: string | null;
  bodyPath: string | null;
  commitSha: string | null;
  messageId: string | null;
  seq: number;
  offset: number;
  length: number;
  updatedAt: number;
  /** 现读三态 —— **不是 ok 就都不是空正文** */
  state: "ok" | "drifted" | "unavailable";
  problem: string | null;
  /** 展示用摘录(折叠空白 + 截断到 200 字) */
  excerpt: string;
  /** 该块正文(≤ 1200 字);`state === "unavailable"` 时是空串 */
  text: string;
  /**
   * **语料分级**(030)。检索时 `primary` 优先于 `material`
   * —— 判据见 `storage/repo/knowledge.ts` 的 `artifactTier` / `messageTier`。
   *
   * ⚠️ **它是「这份来源是定稿还是原始材料」,不是「内容从哪来」**:
   * 平台**没有能力**判定一段文字是不是从外网抓来的(语料只收工件正文与
   * `user`/`assistant` 消息,工具结果根本不进语料)。所以读面不许把它
   * 说成「外部内容已标记」—— 那是编造一个平台没有的事实。
   *
   * ⚠️ **`null` = 这一行还没算过**(030 之前索引、且本次没被重扫),
   * **不是** `material`。读不到不是取值 —— 与 `runtime: "unavailable"`
   * 同一条纪律。重扫(回合边界 / 宿主启动)会自愈。
   */
  tier: "primary" | "material" | null;
  /** `tier === null` 时那一句人话说明;有值时是 `null` */
  tierNote: string | null;
}

// ── 诊断:供应商切换历史(GET /api/diagnostics/provider-failover)──
//
// ⚠️ **这是审计聚合,不是结构化遥测。** 数据源是 `session_messages` 里
// `kind='system'`、首行前缀 `⚠️ 供应商` 的平台通知(生产者:`host/serve.ts`
// 的 `announceProviderFailover` / `announceProviderBrakePaused`)。平台
// **没有**结构化的降级表,「已知不实之处」里那条「降级没有结构化落库」
// 在这条读面存在之后**仍然为真** —— 读面只是把已有痕迹按前缀捞出来。
//
// `kind` 从**正文首行**派生(与前端 `platformNotices.ts` 认前缀同一条判据):
//   · 「已从 … 切到 …」  ⇒ `failover`(批次 30 的降级播报)
//   · 「已暂停」          ⇒ `brake`(批次 31 的限流全局刹车)
//   · 都不是              ⇒ `other` —— ⚠️ **不丢行**:将来若有第三种
//     `⚠️ 供应商` 通知,静默滤掉它等于把一条真实发生的故障藏起来;
//     如实标 `other` 并原样给出首行。
export type ProviderFailoverKind = "failover" | "brake" | "other";

/** 一条供应商通知(设置页「供应商切换历史」折叠段的一行)。 */
/**
 * 全局 agent 目录(2026-12-04 · 批 1.0)。
 *
 * **角色是全局的**(`agents` 表不属于任何项目),而前端判「谁面向甲方」此前走的是
 * **项目成员表**(`GET /api/projects/:id/members`)—— 跨项目的业务经理对话里
 * 根本没有「当前项目」这个前提。判据改为读这份全局目录。
 */
/**
 * 一条对话里的一条消息(`GET /api/conversations/:id/messages`)。
 *
 * 在 `SessionMessageView` 上补两个**给人看的坐标**:`projectName`(这条对话挂在哪个
 * 项目;`null` = 没挂项目)与 `sessionLabel`(这条对话叫什么)。
 * (2026-12-04 的跨项目流退役之后,这两个坐标留在单条对话的读面上。)
 */
export interface BmMessageView extends SessionMessageView {
  projectName: string | null;
  sessionLabel: string;
  /** 哪一种对话 */
  sessionKind: ConversationKind;
}

/**
 * 对话列表里的一行(`GET /api/conversations`,migration 043)。
 *
 * ⚠️ **「最后一条」与「未读」只数可能上甲方屏的消息**:项目对话里多数行是内部推演
 * (执行 / 审查 / 质检的回合写在同一条会话里),按任意一条消息排,组织一动这条对话就
 * 跳到列表顶上,而甲方那一侧一个字都没多。预筛是前端 `channelOf` 的**超集** ——
 * 真正的判据仍只在前端一处。
 * ⚠️ **一条消息都没有的对话不在列表里**(它仍然存在,只是不进这份历史)。
 */
export interface ConversationSummaryView {
  id: string;
  kind: ConversationKind;
  /** `null` = 没挂项目 */
  projectId: string | null;
  projectName: string | null;
  /**
   * 这条对话显示成什么(**服务端算好,前端不再拼**):交付对话 = 交付物标题;
   * 项目对话 = 项目名;没挂项目的对话 = 自己的标题,没有就是**甲方说的第一句话的前
   * 24 个字**;一句话都还没说 ⇒ `null`(前端如实叫「对话」,不编名字)。
   * 单条读面(`ConversationMessagesResponse.conversation.title`)走同一个判据。
   */
  title: string | null;
  deliverableArtifactId: string | null;
  createdAt: number;
  /** 非空 = 已归档(列表收进「已归档」;对话只归档不删除) */
  archivedAt: number | null;
  /** 这条对话里最新一条可能上甲方屏的消息的时刻 */
  lastMessageAt: number;
  /** 那一条的正文(已截短、空白已折叠;**内部推演不会被当成最后一条**) */
  preview: string | null;
  /** 比已读时刻新的、说话人不是甲方的消息条数(0 = 没有未读) */
  unread: number;
}

export interface ConversationsResponse {
  conversations: ConversationSummaryView[];
}

/**
 * 一条对话的消息的一页(`GET /api/conversations/:id/messages`):按 `(createdAt, id)` 升序的
 * 消息 + 这个窗口之前还有没有更早的(`more` 为真时可以用最旧那条当游标再取一页)。
 * `conversation.title` 与列表同一个判据 —— 页头的名字不依赖「这一条在列表里」。
 */
export interface ConversationMessagesResponse {
  conversation: {
    id: string;
    kind: ConversationKind;
    projectId: string | null;
    archivedAt: number | null;
    /** 与列表同一个判据(`ConversationSummaryView.title`)—— 页头的名字不依赖「这一条在列表里」。 */
    title: string | null;
  };
  messages: BmMessageView[];
  more: boolean;
}

/**
 * 已确认开工的工作项**只留确认时刻**—— 塌缩事实「已确认开工 · N 条」只读这一列。
 * 整份 `WorkView` 不随跨项目的表态事实下发:那是「每个项目、每次回合收口都重拉
 * 全部工作项」,项目一多就是白白变大的载荷。
 */
export interface WorkConfirmedFact {
  id: string;
  confirmedAt: number;
  createdAt: number;
  status: WorkStatus;
}

/**
 * 一个项目的表态事实(2026-12-04 · 批 1.1)—— 字段与前端
 * `entities/streamCards.ts` 的 `StreamCardsInput` 一一对应,**服务端不下判断**。
 */
export interface BmProjectActions {
  projectId: string;
  projectName: string;
  status: ProjectStatus;
  /** 服务端算好的「未确认工作项」计数(① 确认开工的总开关) */
  unconfirmedCount: number;
  awaitingAcceptance: AwaitingAcceptanceView[];
  recentDeliveryVerdicts: RecentDeliveryVerdictView[];
  /** 本项目待答的提问(已收口项目的那份在 `closedProjectQuestions`,只数不渲染) */
  questions: ClientQuestionView[];
  closedProjectQuestions: ClientQuestionView[];
  /** 已答复的(塌缩事实来源) */
  answered: AnsweredClientQuestionView[];
  /** **还没确认**的工作项(确认开工那张卡的清单);已确认的见下面那一份 */
  unconfirmedWorks: WorkView[];
  /** 已确认开工的,只留确认时刻(塌缩事实的来源) */
  confirmedWorks: WorkConfirmedFact[];
}

export interface AgentDirectoryEntry {
  id: string;
  role: ProjectRole;
  displayName: string;
}

export interface AgentDirectoryResponse {
  agents: AgentDirectoryEntry[];
}

export interface ProviderFailoverEntryView {
  /** 通知落在哪个项目的内部会话;`null` = 理论上可能,读面不编造 */
  projectId: string | null;
  sessionId: string;
  createdAt: number;
  /** 从正文首行派生(见上);派生判据与 `platformNotices.ts` 同源 */
  kind: ProviderFailoverKind;
  /**
   * 正文**首行**(到第一个 `\n` 为止,含 `⚠️ 供应商:` 前缀)。
   * 首行之后的续行不在这里 —— 那是给项目页「组织运行态」的正文,不是摘要。
   */
  summary: string;
}

/** `GET /api/diagnostics/provider-failover` 的响应。新的在前;至多 20 条。 */
export interface ProviderFailoverResponse {
  entries: ProviderFailoverEntryView[];
}

// ── 职责(migration 039,2026-11-27)───────────────────────────────
//
// 一条职责 = 一个长期项目(工作间)+ 一条职责记录。读写两侧的闭集在
// `src/platform/storage/repo/duties.ts`;这里只是给界面看的形状。

/** 职责在项目列表里的那一眼(左栏标记用;详情见 `DutyView`)。 */
export interface DutySummary {
  /** 节奏的一行说法(「每天 09:00」) */
  readonly cadence: string;
  readonly status: "active" | "paused";
  /** 下一次该开工的时刻;`null` = 没排(已暂停) */
  readonly nextDueAt: number | null;
}

/** 节奏。三选一,其余两格为 `null`。 */
export interface DutyCadenceView {
  /** `daily`=每天 `at`;`weekly`=每周 `weekday` 的 `at`(0 = 周日 … 6 = 周六);`hourly`=每隔 `hours` 小时 */
  readonly kind: "daily" | "weekly" | "hourly";
  /** 本地时刻 "HH:MM";`hourly` 时为 `null` */
  readonly at: string | null;
  readonly weekday: number | null;
  readonly hours: number | null;
}

/** 功课里的一步。`done` 为 `null` = 还没交代。 */
export interface DutyRunStepView {
  readonly title: string;
  /** 可检验的标准:做到什么算这一步成了 */
  readonly criterion: string;
  readonly done: boolean | null;
  readonly note: string | null;
}

/** 这一轮窗口内平台查到的一条失败(`kind`:work_failed / review_fail / rejected)。 */
export interface DutyFailureView {
  readonly kind: string;
  readonly id: string;
  readonly title: string;
}

/** 一轮功课的记录:开工时列的功课 + 收工时写的自省。 */
export interface DutyRunView {
  readonly id: string;
  readonly dutyId: string;
  /** 这一轮服务的是哪个排定点(晚开工时与 `startedAt` 不同) */
  readonly scheduledFor: number;
  readonly startedAt: number;
  readonly finishedAt: number | null;
  /**
   * `open` = 还没收工;`done` = 模型自己收的(有自省);`abandoned` = **平台收掉的**
   * (连续三次没能收工,没有自省)。后两种都是终态 —— 界面要把它们分开说。
   */
  readonly status: "open" | "done" | "abandoned";
  readonly steps: readonly DutyRunStepView[];
  readonly doneSummary: string | null;
  readonly notDone: string | null;
  /** 原因在自己哪一步(这一轮有失败时必填) */
  readonly cause: string | null;
  readonly nextChange: string | null;
  /** 没做到 / 缺口 / 存疑(收工必填;没有也要写「无」) */
  readonly gaps: string | null;
  readonly learned: string | null;
  readonly failures: readonly DutyFailureView[];
}

export interface DutyView {
  readonly id: string;
  /** 工作间项目(长期保持 active;与职责一对一) */
  readonly projectId: string;
  readonly name: string;
  readonly goal: string;
  /** 必须先问甲方的事(原样带给每一轮的任务正文) */
  readonly boundaries: string;
  readonly cadence: DutyCadenceView;
  /**
   * 节奏的一行说法(「每天 09:00」)—— **服务端算的**(`runtime/duty.ts` 的 `cadenceText`,
   * 与项目摘要 `duty.cadence` 同一个函数)。界面不自己拼:两处各拼一份,迟早说法不一样。
   */
  readonly cadenceLabel: string;
  /** `false` = 例行产出(日报,不走交付物);`true` = 正式交付物(要走验收) */
  readonly formal: boolean;
  readonly status: "active" | "paused";
  /**
   * 工作间项目在库里的状态。项目不是 `active`(被暂停 / 已收口)时职责**不会开工**
   * —— 哪怕 `status` 还是 `active`。界面要照这两个数的组合说话,不替它圆。
   */
  readonly projectStatus: ProjectStatus;
  /** 下一次该开工的时刻;`null` = 没排(已暂停) */
  readonly nextDueAt: number | null;
  readonly lastRunAt: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  /** 最近的一轮(不论收没收工);从没开过工为 `null` */
  readonly lastRun: DutyRunView | null;
}

// 注意:`SettingsPublic` / `ProviderInfo` **不在这里重定义** —— 它们在
// `shared/types/settings.ts`,平台沿用同一份。
//
// 第一版我确实在本文件里又写了一遍(而且那次追加还因为 shell `&&` 短路
// **根本没落盘**,却在下一行打印了「API 表已冻结」)—— 两份定义迟早会漂,
// 而且漂了不会有任何编译错误提醒。需要时:
//   import type { SettingsPublic, ProviderInfo } from "./settings.js";
