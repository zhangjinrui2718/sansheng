/**
 * Sansheng 平台 · BC0 Identity · 全局角色与角色规格
 *
 * 来源:`docs/DESIGN-AGENTS.md` §2–§5(四个角色的 ceiling / writeKinds / 出厂集合)
 * 与 `docs/DESIGN-PLATFORM.md` §7.1(`RoleSpec` 形状)。
 *
 * **核心事实:角色是「全局的人」,不随项目变化。** 因此 `clientFacing` 这类属性
 * 定义在这里(代码内常量),而不是运行时数据 —— 它因此在结构上不存在被篡改的
 * 路径。这是「甲方只与业务经理交互」能被机械保证的前提(设计 1 §4.3)。
 */
import {
  CAPABILITY_TOOLS,
  expandCapabilities,
  CAPABILITIES,
  type Capability,
  type ToolName,
} from "../harness/capability.js";

/**
 * 五个全局角色。增删角色 = 改这个联合 + `ROLE_SPECS`,一次显式代码评审。
 *
 * ── 2026-10-08:执行角色按**产出形态**一分为二 ────────────────────
 *
 * 用户原话:「新增一种 worker 类型叫做 coding worker,专门来写代码,现在的那个
 * worker 改名叫做 research worker,专门用来产出文档、伪代码、架构图、汇报材料
 * 等等」。
 *
 * 为什么是**两个角色**而不是给 `worker` 加一个「产出形态」字段:角色是
 * **权限面的最小单位**(ceiling / writeKinds / promptUnits 都挂在它上面),
 * 而这两件事的权限面真的不同 —— 编码工要动代码(`code.write`),
 * 研究工交的是**信息**(html_report 交付物);它们要的提示词、能写的交付物类型
 * 也各自不同。挂在角色上,「谁被叫醒来做这件事」在 `dispatch_events` /
 * `pendingWork` / `checkRunnable` 三处都是**同一份事实**,不需要到处传一个
 * 额外的枚举参数(那正是「两个真相源迟早漂」的形态)。
 *
 * ⚠️ **改名不是加别名**:`worker` 这个字符串在**代码与库里都不再存在**
 * (migration 026 把存量行一并改掉)。留一类别名会让「我到底是什么角色」有两个
 * 答案,而这个项目已经为「同一个角色三个名字」付过一次账(见 `runtime/org.ts`)。
 */
export type ProjectRole =
  | "business_manager" // 业务经理(唯一 clientFacing)
  | "project_manager" // 项目经理
  | "research_worker" // 研究工:产出文档 / 伪代码 / 架构图 / 汇报材料
  | "coding_worker" // 编码工:写代码,交付可独立部署的代码服务
  | "quality_reviewer"; // 质检审查员

export const PROJECT_ROLES = [
  "business_manager",
  "project_manager",
  "research_worker",
  "coding_worker",
  "quality_reviewer",
] as const satisfies readonly ProjectRole[];

/**
 * **执行角色** —— 平台会为它们唤醒「执行一个工作项」的回合
 * (`runtime/execution.ts` 的 `checkRunnable`),`work_assign` 的负责人也只能是
 * 它们。
 *
 * 抽成一个常量而不是在两处各写一次 `=== "research_worker" || === "coding_worker"`:
 * 判据必须只有一处 —— 真机上「派给非执行角色的工作项永远停在原地、而谁也不被
 * 叫醒」已经发生过一次(`fix_stranded_assignment` 规则就是为它加的)。
 * 多一个执行角色时,漏改任何一处都会重新长出那类孤儿工作项。
 */
export const EXECUTOR_ROLES = [
  "research_worker",
  "coding_worker",
] as const satisfies readonly ProjectRole[];

/** 执行角色的领域细分。枚举而非自由文本 —— 自由文本会让「算法/工程/数据」的
 *  一致性无法校验,而这三个值直接参与 work 分派与歧义检查(设计 1 §3.3)。
 *
 *  ⚠️ 它与「研究 / 编码」那条轴**正交**:角色说的是**产出形态**,
 *  细分说的是**领域**。两个执行角色都可以带细分(它们都是「干具体活的人」),
 *  这是 007 那个触发器在 026 里被放宽判据的原因。 */
export type Specialization = "engineering" | "algorithm" | "data";

export const SPECIALIZATIONS = [
  "engineering",
  "algorithm",
  "data",
] as const satisfies readonly Specialization[];

/**
 * 工件 kind 闭合联合。转录自设计 1 §6.1。
 *
 * 其中 `client_question` / `meeting_note` / `change_record` 是**协议工具的必然
 * 产物**,不由模型手写,因此**不在任何角色的 writeKinds 里**(设计 1 §6.2)。
 * `decision` 是唯一例外 —— 问答流程会原子创建它,业务经理与项目经理也可以
 * 独立手写一条不来自问答的决策。
 *
 * `deliverable`(C2 新增,设计 1 §2.11.5)是**项目经理**在**根工作项**上写下的
 * 整合产物 —— 它表达「这份交付已经整合完了」这个**结构化事实**,是 `integrate`
 * 规则的终止判据(不是项目的终态,也不是执行角色的产出;设计 1 §2.11.5 明写
 * 「交付物」有四个所指,不许单独写这三个字)。
 *
 * ⚠️ **本闭集与 `migrations/016` 的 `artifacts.kind` CHECK 必须恰好相等。**
 * schema 侧先开、代码侧后跟的那段窗口里,读面是**关**的:`repo/artifacts.ts` 的
 * `rowToArtifact` 用下面这个 `isArtifactKind` 对未定义 kind **硬抛** —— 一条
 * schema 认、代码不认的行会让整个项目的 `getArtifact` / `listArtifacts` 全挂。
 */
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
  | "deliverable";

export const ARTIFACT_KINDS = [
  "decision",
  "note",
  "evidence",
  "hypothesis",
  "project_brief",
  "work_brief",
  "meeting_note",
  "review_finding",
  "change_record",
  "client_question",
  "deliverable",
] as const satisfies readonly ArtifactKind[];

/**
 * **只表达「关于某条工作项」、不表达「这条工作项产出了什么」的 kind。**
 *
 * 判据来自 migration 014:`artifacts.work_id` 一条边承载**两个语义** ——
 * 「产出」(执行者把 evidence / deliverable 挂在它干的那条上)∪「关于」
 * (质检把 `review_finding` 挂在**被审的那条**上)。所以「这条工作项交付了什么」
 * **不能**直接拿 `work_id` 反查作者:那样会把质检自己的审查意见算成这条工作项的产出,
 * 于是「返工该退给谁」会答成**质检自己**。
 *
 * ⚠️ **它是「产出」这个词唯一的机器判据**,消费者必须用同一个答案:
 *   - `runtime/execution.ts` 算「这一回合交付了什么」(产出边 + 作者 + 本集合)
 *   - `runtime/rework.ts` 算「该为这条产出负责的人」(返工目的地)
 * 各写一份 `kind !== "review_finding"` 就是本项目付过多次代价的「两份定义迟早漂」。
 */
export const ABOUT_ONLY_ARTIFACT_KINDS: readonly ArtifactKind[] = ["review_finding"];

/** 这条工件算不算「某条工作项的产出」—— `work_id` 那条边的**产出侧**判据。 */
export function isProducedArtifactKind(kind: ArtifactKind): boolean {
  return !ABOUT_ONLY_ARTIFACT_KINDS.includes(kind);
}

/**
 * 由协议工具创建、模型不能手写的 kind。转录自设计 1 §6.2。
 *
 * 注意含 `decision`:它确实会被 `answer` / `escalate` 流程原子创建。
 * 「能不能由模型**手写**」是另一个问题,见下面的 `WRITEKIND_EXEMPT_KINDS`。
 */
export const PROTOCOL_CREATED_KINDS = [
  "client_question",
  "decision",
  "meeting_note",
  "change_record",
] as const satisfies readonly ArtifactKind[];

/**
 * 「即便由协议工具创建,模型也可以手写」的例外。目前只有 `decision`。
 *
 * 为什么它是例外:业务经理或项目经理可能需要记录一条**不来自问答**的决策
 * (例如看完立项书后自主拍板的事)。其余三个协议 kind 没有这种正当场景 ——
 * 会议纪要只能由 `meeting_conclude` 产出,变更记录只能由 `change_review` 裁定产出。
 *
 * 因此判定规则是:`PROTOCOL_CREATED_KINDS \ WRITEKIND_EXEMPT_KINDS` 里的 kind
 * 不得出现在任何角色的 `writeKinds` 中。
 */
export const WRITEKIND_EXEMPT_KINDS = ["decision"] as const satisfies readonly ArtifactKind[];

/** 提示词单元 id。闭合集,**与 Capability 分属两个命名空间** ——
 *  早期设计里 `client.align` 与能力 `client.ask` 撞名,已改为 `business_manager.align`。 */
export type PromptUnitId =
  | "business_manager.core"
  | "business_manager.protocol"
  | "business_manager.align"
  /** 039(2026-11-27):职责到点的那一轮 —— 开工列功课、派活、收工写自省。 */
  | "business_manager.duty"
  | "project_manager.core"
  | "project_manager.protocol"
  | "research_worker.core"
  | "research_worker.protocol"
  | "coding_worker.core"
  | "coding_worker.protocol"
  | "quality_reviewer.core"
  | "quality_reviewer.protocol"
  | "collaboration.ask"
  | "collaboration.convene"
  | "change.propose"
  | "methodology.core"
  /** 040(2026-11-28):自己的仓库与经验库 —— 三个执行角色共用的一个单元。 */
  | "own_kit.core";

/**
 * 一个角色的完整规格 = 架构上界 + 写面白名单 + 客户可见性 + 边界可见性。
 *
 * **`allow` 不在这里** —— 出厂工具集由 `ceiling` 推导(`factoryToolset`),
 * 不另存一份。少一个真相源就少一处漂移(旧 `enabledTools` 字段就是这么烂掉的:
 * 它是一份独立名单,于是可以声称有而实际没有)。
 */
export interface RoleSpec {
  readonly role: ProjectRole;
  /** 是否客户接口。**只有业务经理为 true**,这是 R1 的全部实现。 */
  readonly clientFacing: boolean;
  /** 架构上界。集合文件永远突破不了它。 */
  readonly ceiling: readonly Capability[];
  /** `blackboard.write` 能写的 kind 白名单。 */
  readonly writeKinds: readonly ArtifactKind[];
  /** 该角色装载的提示词单元。 */
  readonly promptUnits: readonly PromptUnitId[];
  /**
   * 仅供 UI 展示「本角色拿不到哪些工具」——**不参与授权判定**。
   * 写在这里而不是让它们「不存在」,是为了让边界在界面上看得见:
   * 「Worker 不能跟甲方说话」应该是一条明示,而不是一排没有的绿 chip。
   */
  readonly boundaryDeny: readonly ToolName[];
}

export const ROLE_SPECS: Readonly<Record<ProjectRole, RoleSpec>> = {
  // ── 业务经理:唯一客户接口 ──────────────────────────────────────
  business_manager: {
    role: "business_manager",
    clientFacing: true,
    ceiling: [
      "project.open", "project.read", "project.update", "project.close",
      "collab.ask", "collab.answer", "collab.read", "collab.convene",
      "collab.meeting.read", "collab.meeting.respond", "collab.meeting.conclude",
      "blackboard.read", "blackboard.write",
      "change.propose", "change.read",
      "blocker.open", "blocker.update", "blocker.read",
      "memory.read", "memory.write", "knowledge.read",
      "client.ask", "client.message",
      // MCP(2026-10-16):只有「读」,没有「授权」。业务经理看得见有哪些外部
      // server、谁开着,但**开不开由人(HTTP)决定** —— 它是甲方接口,不该
      // 替甲方扩权。
      "mcp.read",
      // 038(2026-11-22):结构化唤醒 —— 排「到点再叫醒我」(早报/稍后再查)。
      // 只给业务经理:排的是他对甲方与项目的自查节奏,不是执行角色的第二套排空器。
      "schedule.manage",
      // 039(2026-11-27):职责的功课 —— 到点开工时列功课、收工时写自省。
      // ⚠️ 职责的**建与改**不在这里:那是甲方在设置页做的事(HTTP `/api/duties`),
      // 做成工具就等于让模型替甲方预先授权。
      "duty.run",
      // 领域模型重构批 5(2026-12-06):翻自己与甲方的对话历史 —— 对话归业务经理,
      // 新开一条对话的它得知道以前谈过什么。只给业务经理(别的角色没有「翻它」这件事)。
      "conversation.read",
    ],
    writeKinds: ["project_brief", "decision", "note"],
    promptUnits: [
      "business_manager.core", "business_manager.protocol",
      "business_manager.align", "collaboration.convene",
      "business_manager.duty",
    ],
    // 业务经理不持有 work.* 与 code.* —— 它收敛诉求,不拆解、不干活
    boundaryDeny: [
      "work_create", "work_update", "work_assign", "work_list", "work_read", "report",
      "read", "grep", "find", "ls", "edit", "write", "bash",
    ],
  },

  // ── 项目经理:拆解与推进,不见甲方 ────────────────────────────────
  project_manager: {
    role: "project_manager",
    clientFacing: false,
    ceiling: [
      "project.read",
      "work.create", "work.update", "work.assign", "work.read", "work.list",
      "collab.ask", "collab.escalate", "collab.answer", "collab.read",
      "collab.convene", "collab.meeting.read", "collab.meeting.respond",
      "collab.meeting.conclude",
      "blackboard.read", "blackboard.write",
      "change.propose", "change.review", "change.read",
      "blocker.open", "blocker.update", "blocker.read",
      "memory.read", "knowledge.read", "work.report",
      // MCP(2026-10-16):项目经理是**唯一**能改 MCP 授权的角色。
      // 它不持有 `code.*`、不执行外部工具,只是替人把授权开关按需求落地 ——
      // 「谁授权」与「谁能用」是分开的(见 `mcp/grants.ts` 文件头)。
      "mcp.read", "mcp.grant",
      // 041(2026-11-29):把文档交付物放到飞书。用户裁决「我想项目经理来操作」——
      // 它仍然没有 `code.*`(跑不了 lark-cli),是平台替它调、读回核对之后记账;
      // 发的只能是**一条已定稿的交付物**,不是任意文件。
      "deliverable.publish",
    ],
    // `deliverable` = **整合的产物**(把子项产出收成一份交付)。
    // ⚠️ 2026-10-08 起它不再是项目经理独有:两个执行角色都持有它,因为它们
    // 各自是「一份 HTML 报告 / 一个代码服务」的**产出的那个人**。
    // 质检仍然只写 `review_finding`,执行角色的 `evidence` 仍然是「执行产出」。
    writeKinds: ["work_brief", "decision", "note", "deliverable"],
    promptUnits: [  "methodology.core",

      "project_manager.core", "project_manager.protocol",
      "collaboration.ask", "collaboration.convene",
    ],
    // 边界:不能见甲方,也不能直接改项目范围(要改必须走 change.propose)
    boundaryDeny: ["ask_client", "tell_client", "project_update", "project_close"],
  },

  // ── 研究工:产出**信息**,交付物是文档 ─────────────────────────────
  //
  // 用户原话(2026-10-08):「专门用来产出文档、伪代码、架构图、汇报材料等等」。
  // 这条职责的**落点**是 `board_write(kind='deliverable',
  // deliverableType='html_report')` —— 一份自包含的 HTML 文档,甲方在沙箱
  // iframe 里看的就是它。所以它拿 `blackboard.write` 与 `deliverable` 写权。
  //
  // ⚠️ **它持 `code.read` 与 `code.exec`,不持 `code.write`。** 这条边界是
  // **表达意图**的,不是沙箱:`code.exec` 里的 `bash` 当然也能改文件。
  // 之所以仍然这么划:研究工要写的是**说明性材料**(读代码才能画架构图、
  // 写伪代码;跑命令才能取到资料),而「产出产品代码」是编码工的活。
  // 真正带牙齿的机械区分在**交付物类型**上 —— `code_service` 必须指向一个
  // 真的 git 仓库 + Dockerfile,由平台当场核对(见 `codeservice/port.ts`);
  // 不是「写个 type 字段」就成立。
  research_worker: {
    role: "research_worker",
    clientFacing: false,
    ceiling: [
      "project.read",
      "work.create", "work.update", "work.read", "work.list",
      "collab.ask", "collab.escalate", "collab.answer", "collab.read",
      "collab.meeting.read", "collab.meeting.respond",
      "blackboard.read", "blackboard.write",
      "change.propose", "change.review", "change.read",
      "blocker.open", "blocker.update", "blocker.read",
      "memory.read", "knowledge.read",
      "code.read", "code.exec",
      "work.report",
      // 040(2026-11-28):自己的仓库 + 经验库。`own_write` 只够得着
      // `<工作目录>/roles/research_worker/` —— 「不产出产品代码」(无 `code.write`)
      // 这条边界原样成立,它只是不必再靠 shell 重定向往自己仓库里写文件。
      "own.read", "own.write", "experience.read", "experience.write",
    ],
    // `deliverable` 从 2026-10-08 起**三个角色都持有**(研究工交 HTML 报告、
    // 编码工交代码服务、项目经理做整合交付)。这不是「放松了」——
    // `deliverable` 一直是「整合完了」这个结构化事实的载体,而**执行者自己
    // 就是产出它的那个人**:一份报告是研究工写出来的,不是项目经理替它写的。
    writeKinds: ["evidence", "hypothesis", "work_brief", "note", "deliverable"],
    promptUnits: [  "methodology.core",

      "research_worker.core", "research_worker.protocol",
      "collaboration.ask", "change.propose",
      "own_kit.core",
    ],
    // 边界:不能见甲方、不能主持或收尾会议、不能改项目范围、不产出产品代码
    boundaryDeny: [
      "ask_client", "tell_client",
      "convene", "meeting_conclude",
      "project_update", "project_close",
      "edit", "write",
    ],
  },

  // ── 编码工:产出**可运行的东西**,交付物是 git 仓库 ────────────────
  //
  // 用户原话:「专门来写代码」。与研究的唯一 ceiling 差别是 **`code.write`**
  // (edit / write 两个工具),外加提示词里那条「交付物是 `code_service`」的规矩。
  coding_worker: {
    role: "coding_worker",
    clientFacing: false,
    ceiling: [
      "project.read",
      "work.create", "work.update", "work.read", "work.list",
      "collab.ask", "collab.escalate", "collab.answer", "collab.read",
      "collab.meeting.read", "collab.meeting.respond",
      "blackboard.read", "blackboard.write",
      "change.propose", "change.review", "change.read",
      "blocker.open", "blocker.update", "blocker.read",
      "memory.read", "knowledge.read",
      "code.read", "code.write", "code.exec",
      "work.report",
      // 040(2026-11-28):自己的仓库 + 经验库。
      "own.read", "own.write", "experience.read", "experience.write",
    ],
    writeKinds: ["evidence", "hypothesis", "work_brief", "note", "deliverable"],
    promptUnits: [  "methodology.core",

      "coding_worker.core", "coding_worker.protocol",
      "collaboration.ask", "change.propose",
      "own_kit.core",
    ],
    // 边界:与研究工相同 —— 不见甲方、不主持或收尾会议、不改项目范围
    boundaryDeny: [
      "ask_client", "tell_client",
      "convene", "meeting_conclude",
      "project_update", "project_close",
    ],
  },

  // ── 质检审查员:工具面最窄,只写 review_finding ──────────────────
  quality_reviewer: {
    role: "quality_reviewer",
    clientFacing: false,
    ceiling: [
      "project.read",
      "work.read", "work.list",
      "collab.ask", "collab.escalate", "collab.answer", "collab.read",
      "collab.meeting.read", "collab.meeting.respond",
      "blackboard.read", "blackboard.write",
      "change.review", "change.read",
      "blocker.open", "blocker.read",
      "memory.read", "knowledge.read",
      // 021:`review_verdict` 让「审出了什么」成为一行结构化事实,
      // 而不是只躺在 review_finding 的正文里(事故 2026-10-06 08:57:
      // 质检判了不通过,而平台把这条工作项标成了已审 —— 不通过没人读)。
      //
      // ⚠️ **它仍然不持 `work.update`** —— 边界没松:质检能「说它不合格」,
      // 不能「自己去改它」。重开工作项是**平台**读到 fail 之后做的
      // (走 `works.status` 唯一写口),不是质检自己改状态。
      "work.review_verdict",
      // 040(2026-11-28):自己的仓库 + 经验库。**「不碰代码」这条边界只开一个口子**:
      // `own_write` 被 `resolveInside` 限定在 `<工作目录>/roles/quality_reviewer/`
      // 之内 —— 它读不到、更改不了被审的产出;它仍然没有 `code.*`(读不了源码、
      // 跑不了命令),独立性照旧是机制保证的。它能往里放的只有说明类工具
      // (审查清单、做法),`mcp.json` 对它不生效(没法试跑,见 `harness/ownTools.ts`)。
      "own.read", "own.write", "experience.read", "experience.write",
    ],
    writeKinds: ["review_finding"],
    promptUnits: [
      "quality_reviewer.core", "quality_reviewer.protocol", "collaboration.ask",
      "own_kit.core",
    ],
    // 边界:不碰代码、不发起也不收尾会议、不改项目范围、不创建或改派工作
    boundaryDeny: [
      "convene", "meeting_conclude",
      "read", "grep", "find", "ls", "edit", "write", "bash",
      "ask_client", "tell_client",
      "project_update", "project_close",
      "work_create", "work_update", "work_assign",
    ],
  },
};

/**
 * 出厂工具集 = 由 ceiling 推导,不另存名单。
 *
 * 这样「集合文件声称的工具必须在池子里」(8-A 教训)在类型层面就成立 ——
 * allow 不可能包含 ceiling 之外的条目,因为它就是从 ceiling 算出来的。
 */
export function factoryToolset(role: ProjectRole): readonly ToolName[] {
  return expandCapabilities(ROLE_SPECS[role].ceiling);
}

/** 该角色能写的 kind(供 `WriteKindGate` 与 UI 用)。 */
export function writableKinds(role: ProjectRole): readonly ArtifactKind[] {
  return ROLE_SPECS[role].writeKinds;
}

// ── module-level type guards(项目纪律:禁止宽类型断言,窄化一律写 guard)──
export function isProjectRole(v: unknown): v is ProjectRole {
  return typeof v === "string" && (PROJECT_ROLES as readonly string[]).includes(v);
}

/**
 * 这个角色**执行工作项**吗(平台会为它唤醒执行回合)。
 *
 * 判据只有这一处。三处消费者必须用同一个答案:
 *   · `runtime/execution.ts` 的 `checkRunnable`(拒绝非执行角色)
 *   · `runtime/pendingWork.ts` 的 `canExecuteWork`(非执行角色不因工作项被叫醒)
 *   · `runtime/dispatcher.ts` 的 `execute_assigned_work` / `fix_stranded_assignment`
 * 真机上「工作项派给了不执行它的角色 ⇒ 那条工作项永远停在原地、而谁也不被叫醒」
 * 已经发生过一次(`fix_stranded_assignment` 那条规则就是为它加的)。
 */
export function isExecutorRole(v: unknown): v is (typeof EXECUTOR_ROLES)[number] {
  return typeof v === "string" && (EXECUTOR_ROLES as readonly string[]).includes(v);
}

export function isSpecialization(v: unknown): v is Specialization {
  return typeof v === "string" && (SPECIALIZATIONS as readonly string[]).includes(v);
}

export function isArtifactKind(v: unknown): v is ArtifactKind {
  return typeof v === "string" && (ARTIFACT_KINDS as readonly string[]).includes(v);
}

/** 开发期自检:ceiling 里的每条能力都必须有工具映射(否则 ceiling 写了等于没写)。
 *  正常路径由 conformance 测试守着;这里留一个运行期兜底,给误改常量的人即时反馈。 */
for (const spec of Object.values(ROLE_SPECS)) {
  for (const cap of spec.ceiling) {
    if (!(cap in CAPABILITY_TOOLS)) {
      throw new Error(
        `ROLE_SPECS.${spec.role}.ceiling 含未映射工具的能力「${cap}」—— ` +
          `该能力在 CAPABILITY_TOOLS 里没有条目,授权时会静默失效`,
      );
    }
  }
  for (const k of spec.writeKinds) {
    if (!(ARTIFACT_KINDS as readonly string[]).includes(k)) {
      throw new Error(`ROLE_SPECS.${spec.role}.writeKinds 含未定义 kind「${k}」`);
    }
  }
}

/** 编译期断言用:确保 ceiling 里的值都是合法 Capability(多余或拼错会在这里报错)。 */
void (CAPABILITIES satisfies readonly Capability[]);
