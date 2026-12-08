/**
 * Sansheng · 平台协议的**共享词表**(中文读法 + 语义色)
 *
 * ── 为什么要有这个文件 ──────────────────────────────────────────
 *
 * 契约里所有状态都是闭合联合(`platform.ts` 头部的「领域闭集」),但**中文读法**
 * 不在契约里。旧前端把同一张表在四个页面各抄一遍,结果同一个状态在两页写成
 * 两种说法(Goals 的 `open` = 进行中,Artifacts 的 `open` = 待处理)。现在只有这一份。
 *
 * ── 纪律 ────────────────────────────────────────────────────────
 *
 *   1. **key 必须与契约的联合逐个对齐**;缺一个,页面上就会出现英文原文
 *      (`statusLabel` 的兜底是原样透出,不猜含义)。
 *   2. 未知取值**不猜**:一律原样显示 —— 「显示英文」比「显示一个编的中文」诚实。
 *   3. 不新增契约里没有的取值。要加状态 = 先改 `shared/types/platform.ts`
 *      (那是后端与契约的事,前端只消费)。
 */
import type {
  ArtifactKind,
  ArtifactStatus,
  AskStatus,
  BlockerSeverity,
  BlockerStatus,
  ChangeStatus,
  DeliverableType,
  DeliveryVerdict,
  ProjectLifecycleStatus,
  ProjectRole,
  ProjectStatus,
  SessionMessageKind,
  WorkStatus,
} from "@shared/types/platform";
import type { Tone } from "@/components/ui/primitives";

// ── 项目 ────────────────────────────────────────────────────────

/**
 * 项目生命周期状态 → 中文。
 *
 * ⚠️ key 是 `ProjectLifecycleStatus`,不是 `ProjectStatus` —— 它比库里的那一列
 * **多一个派生取值 `awaiting_acceptance`(待收货)**。把它写成 `ProjectStatus`
 * 会让新增的那个取值落进 `?? t` 的英文兜底,而那正是本文件第 2 条纪律要挡的
 * 「显示一个没人认识的英文」。
 *
 * ⚠️ `done` 读作**已结项**(不是「已交付」):2026-10-08 起「交付」发生在
 * **待收货之前** —— 货交出去了、甲方还没点头,项目就已经不是「进行中」了。
 * 把 `done` 继续读成「已交付」会让两个不同的时刻共用一个词,而它们的处置
 * 截然不同(一个在等甲方,一个是终局)。
 */
export const PROJECT_STATUS_LABEL: Record<ProjectLifecycleStatus, string> = {
  draft: "立项中",
  active: "进行中",
  awaiting_acceptance: "待收货",
  paused: "已暂停",
  done: "已结项",
  abandoned: "已放弃",
};

export const PROJECT_STATUS_TONE: Record<ProjectLifecycleStatus, Tone> = {
  draft: "mute",
  active: "jade",
  // 琥珀而不是竹子:它是**球在甲方那边** —— 需要有人动手,而不是一个已经完成
  // 的状态。与 `ClientQuestionDock`(等你回答)同色系:两件事都是「等你」。
  awaiting_acceptance: "amber",
  paused: "amber",
  done: "bamboo",
  abandoned: "cinnabar",
};

// ── 甲方验收(029)──────────────────────────────────────────────

/**
 * 甲方对一份交付物的裁决 → 中文。
 *
 * ⚠️ **`null`(还没表态)不在这张表里** —— 它不是一种裁决。读面拿 `null` 时
 * 必须自己说「等你验收」,不许落到这里取一个 `?? t` 的兜底:把「还没表态」
 * 显示成任何一句话,都是在替甲方说他说过的话。
 */
export const DELIVERY_VERDICT_LABEL: Record<DeliveryVerdict, string> = {
  accept: "已接受",
  reject: "要改",
};

export const DELIVERY_VERDICT_TONE: Record<DeliveryVerdict, Tone> = {
  accept: "bamboo",
  reject: "cinnabar",
};

// ── 工作项 ──────────────────────────────────────────────────────

export const WORK_STATUS_LABEL: Record<WorkStatus, string> = {
  open: "待接手",
  in_progress: "进行中",
  blocked: "被卡住",
  done: "已完成",
  failed: "失败",
  cancelled: "已取消",
};

export const WORK_STATUS_TONE: Record<WorkStatus, Tone> = {
  open: "mute",
  in_progress: "jade",
  blocked: "cinnabar",
  done: "bamboo",
  failed: "cinnabar",
  cancelled: "mute",
};

/** 「还活着」= 还没进终态。工作项列表的默认排序用它。 */
export const WORK_ALIVE: ReadonlySet<WorkStatus> = new Set<WorkStatus>([
  "open",
  "in_progress",
  "blocked",
]);

// ── 工件 ────────────────────────────────────────────────────────

export const ARTIFACT_KIND_LABEL: Record<ArtifactKind, string> = {
  decision: "决策",
  note: "笔记",
  evidence: "证据",
  hypothesis: "假设",
  project_brief: "项目简报",
  work_brief: "工作简报",
  meeting_note: "会议记录",
  review_finding: "评审发现",
  change_record: "变更记录",
  client_question: "甲方提问",
  // 「交付物」有四个所指(设计 1 §2.11.5):这里专指 deliverable **工件** ——
  // 不是 worker 产出、不是根工作项、也不是 projects.status='done'(那个读作「已交付」)。
  deliverable: "交付物",
};

export const ARTIFACT_KIND_TONE: Record<ArtifactKind, Tone> = {
  decision: "bamboo",
  note: "bone",
  evidence: "bone",
  hypothesis: "amber",
  project_brief: "jade",
  work_brief: "jade",
  meeting_note: "cyan",
  review_finding: "ochre",
  change_record: "ochre",
  client_question: "amber",
  deliverable: "bamboo",
};

export const ARTIFACT_STATUS_LABEL: Record<ArtifactStatus, string> = {
  open: "有效",
  accepted: "已定稿",
  rejected: "已否决",
  superseded: "被取代",
};

// ── 交付物类型(migration 025)───────────────────────────────────
//
// key 必须与契约的 `DeliverableType` 逐个对齐(纪律 1)。**不加契约里没有的
// 取值** —— 与其在这里写「代码仓库」让人以为平台能产出,不如让它落进
// `?? t` 的兜底(原样显示英文),那是诚实的。

export const DELIVERABLE_TYPE_LABEL: Record<DeliverableType, string> = {
  html_report: "HTML 报告",
  code_service: "代码服务",
};

export const DELIVERABLE_TYPE_TONE: Record<DeliverableType, Tone> = {
  html_report: "jade",
  // 与 html_report 的 jade 分开:**扫一眼列表就能分出「哪些是报告、哪些是仓库」**,
  // 而它们点进去要做的事完全不同(读网页 vs 克隆/部署)。
  code_service: "bamboo",
};

export const ARTIFACT_STATUS_TONE: Record<ArtifactStatus, Tone> = {
  open: "jade",
  accepted: "bamboo",
  rejected: "cinnabar",
  superseded: "mute",
};

// ── 会话消息 ────────────────────────────────────────────────────

/**
 * `session_messages.kind` 的中文读法 —— 它标的是「**这条是什么**」。
 *
 * ⚠️ **2026-10-26 从 `features/members/MembersSection.tsx` 搬到这里**:那一处原先写着
 * 「只在这一屏用」,而现在「成员页的对话全文」也要用它 —— 两处各写一张表,
 * 它们就会当场漂开(与本文件开头的理由同源)。
 *
 * ⚠️ `system` 读作「系统」而不是「平台通知」:它落的是**平台的记录**
 * (排空停下、工作区告警、供应商降级),不是任何角色说的话。
 */
export const MESSAGE_KIND_LABEL: Record<SessionMessageKind, string> = {
  user: "甲方",
  assistant: "发言",
  thinking: "思考",
  tool: "工具",
  system: "系统",
};

// ── 提问 / 阻塞 / 变更 ──────────────────────────────────────────

export const ASK_STATUS_LABEL: Record<AskStatus, string> = {
  open: "等回答",
  answered: "已回答",
  escalated: "已升级",
  cancelled: "已取消",
  expired: "已超时",
};

/**
 * AskStatus → 语义色。
 *
 * `escalated` 是**琥珀不是红**:它表示「有人替你判断过、认为这事得往上走」,
 * 不是失败;`expired` 才是红 —— 过了截止还没人答,那是真的没人管。
 * (调度器只如实报超时,不自动升级,见契约 `overdue_asks`。)
 */
export const ASK_STATUS_TONE: Record<AskStatus, Tone> = {
  open: "bone",
  answered: "bamboo",
  escalated: "amber",
  cancelled: "mute",
  expired: "cinnabar",
};

export const BLOCKER_STATUS_LABEL: Record<BlockerStatus, string> = {
  open: "未处理",
  acknowledged: "已知悉",
  resolved: "已解决",
  deferred: "已搁置",
  rejected: "已驳回",
};

export const BLOCKER_STATUS_TONE: Record<BlockerStatus, Tone> = {
  open: "cinnabar",
  acknowledged: "amber",
  resolved: "bamboo",
  deferred: "mute",
  rejected: "mute",
};

export const BLOCKER_SEVERITY_LABEL: Record<BlockerSeverity, string> = {
  low: "轻",
  medium: "中",
  high: "重",
  critical: "致命",
};

export const BLOCKER_SEVERITY_TONE: Record<BlockerSeverity, Tone> = {
  low: "mute",
  medium: "amber",
  high: "ochre",
  critical: "cinnabar",
};

export const CHANGE_STATUS_LABEL: Record<ChangeStatus, string> = {
  proposed: "已提议",
  under_review: "评审中",
  accepted: "已接受",
  implemented: "已实施",
  rejected: "已否决",
};

export const CHANGE_STATUS_TONE: Record<ChangeStatus, Tone> = {
  proposed: "amber",
  under_review: "cyan",
  accepted: "jade",
  implemented: "bamboo",
  rejected: "cinnabar",
};

// ── 角色 ────────────────────────────────────────────────────────

/**
 * 四角色中文名。**兜底表** —— 后端在 `MemberView` / `RoleHarnessView` 里都给了
 * `displayName`,页面优先用那个;这里只在字段缺失时用。
 *
 * ⚠️ **这四个词必须与 `src/platform/runtime/org.ts` 的 `ORG` 逐项相同**(2026-10-06)。
 * 在此之前这里写的是「执行者 / 质检审查员」,而 harness 页写的是
 * 「Worker(执行者)」、成员页读库里的「工程师 / 质检」—— 同一个角色三个名字,
 * 而且其中一个名字里塞着解释。`tests/web/role-names.test.ts` 是一条**跨边界对照**:
 * 这两张表之间再加一层漂移就会红。
 */
export const ROLE_LABEL: Record<ProjectRole, string> = {
  business_manager: "业务经理",
  project_manager: "项目经理",
  research_worker: "研究员",
  coding_worker: "工程师",
  quality_reviewer: "质检",
};

// ── 界面用词(2026-12-07)─────────────────────────────────────────

/**
 * 屏幕上的每个概念**只有一个名字**,而且用普通话。
 *
 * ⚠️ 这张表管的是**界面上的字**(`web/src` 里的 JSX 文本与字符串)。它不管代码里的
 * 标识符、注释、设计文档,也不管服务端对模型说的话 —— 文档里的「收口」「排空器」是
 * 同一批概念的内部叫法。会把词**原样带到甲方眼前**的几个出口已经跟着换成右列的词:
 * 业务经理的提示词、提问卡与结项卡、验收标签、服务端写进决策记录的答复。
 *
 * 读者是 `tests/web/ui-vocabulary.test.ts`:按语法树把界面字符串逐条抽出来比对
 * (注释不上屏,所以不算)—— 改了一处、漏了另一处,它会当场红。
 */
export interface UiTermRule {
  /** 概念 */
  readonly name: string;
  /** 界面上用的词 */
  readonly use: string;
  /** 不许再上屏的写法 */
  readonly never: RegExp;
  /**
   * `any` = 任何界面字符串里都不许出现。
   * `sentence` = 只在**给人读的句子**里不许出现(JSX 文本,或含中文的字符串)——
   * 给拉丁字母的词用:`"GET /api/harness"`、`"nav-bm-badge"` 是代码,不是句子。
   */
  readonly scope: "any" | "sentence";
}

export const UI_TERM_RULES: readonly UiTermRule[] = [
  { name: "项目结束", use: "结项(同意结项 / 已结项)", never: /收口/, scope: "any" },
  { name: "工件定稿", use: "已定稿(不是验收的「已接受」)", never: /已采纳/, scope: "any" },
  // 标签与短句统一成「待你 X」;左栏的分组名「在等你」与徽标「等你 N」是另一回事,不在此列。
  { name: "待你表态的四类事", use: "待你验收 / 待你回答 / 待你表态 / 待你确认", never: /等你(验收|回答|表态|确认)/, scope: "any" },
  { name: "工作项", use: "工作项", never: /环节/, scope: "any" },
  { name: "一轮工作", use: "轮(一轮 / 3 轮)", never: /回合/, scope: "any" },
  { name: "平台自动派工", use: "平台自动派工 / 自动检查", never: /排空|忙闩|兜底/, scope: "any" },
  // 2026-12-08(企业级打磨 P7):成员页那一套内部说法进词表 —— 与项目页(P6)同一句话。
  { name: "读不到此刻", use: "此刻的状态读不到", never: /运行态/, scope: "any" },
  { name: "试过没推进", use: "平台不再自动重试", never: /叫醒/, scope: "any" },
  { name: "状态有多旧", use: "更新于 / 刚刚更新", never: /快照/, scope: "any" },
  { name: "没做完的工作项", use: "没做完的工作项", never: /未终态/, scope: "any" },
  { name: "角色的配置", use: "角色配置", never: /[Hh]arness/, scope: "sentence" },
  { name: "角色可用的工具", use: "可用工具", never: /工具面/, scope: "any" },
  // 2026-12-08(企业级打磨 P7b):角色配置页那一套内部叫法进词表 —— 文件名、工具名、能力编号是内部名称,
  // 只许出现在「技术细节」与折叠块里,所以这一组都是 `sentence` 档(不含中文的代码串不算)。
  { name: "工具清单", use: "工具清单", never: /集合文件|工具集文件/, scope: "sentence" },
  { name: "工具的个数", use: "可用工具 N 个", never: /实得/, scope: "sentence" },
  { name: "算不出来", use: "算不出来(组织还没建好)", never: /求解|播种/, scope: "sentence" },
  { name: "权限上限", use: "权限上限 · 写死在程序里", never: /ceiling|架构上界|代码内常量|边界拒/i, scope: "sentence" },
  { name: "提示词", use: "提示词(一份提示词)", never: /提示词单元/, scope: "sentence" },
  { name: "回到旧版本", use: "恢复到这一版", never: /回滚/, scope: "sentence" },
  { name: "与甲方对话的角色", use: "对接甲方", never: /甲方接口/, scope: "sentence" },
  { name: "服务程序", use: "服务", never: /宿主/, scope: "any" },
  // 空态说人话:「还没有 X —— 以后怎么才会有」,不说公文腔的「暂无」(2026-12-07 企业级打磨 P2)。
  { name: "空态的说法", use: "还没有 / 没有(说清是什么、以后怎么才会有)", never: /暂无/, scope: "any" },
  {
    name: "角色",
    use: "业务经理 / 项目经理 / 研究员 / 工程师 / 质检(`ROLE_LABEL`)",
    never: /(?<![A-Za-z0-9_])(bm|cw|pm|qa|wk)(?![A-Za-z0-9_])|business_manager|project_manager|research_worker|coding_worker|quality_reviewer/,
    scope: "sentence",
  },
];

// ── 读取器(未知值原样透出,绝不猜)────────────────────────────

export const projectStatusLabel = (s: string): string =>
  (PROJECT_STATUS_LABEL as Record<string, string>)[s] ?? s;
export const projectStatusTone = (s: string): Tone =>
  (PROJECT_STATUS_TONE as Record<string, Tone>)[s] ?? "mute";
export const workStatusLabel = (s: string): string =>
  (WORK_STATUS_LABEL as Record<string, string>)[s] ?? s;
export const workStatusTone = (s: string): Tone =>
  (WORK_STATUS_TONE as Record<string, Tone>)[s] ?? "mute";
export const artifactKindLabel = (k: string): string =>
  (ARTIFACT_KIND_LABEL as Record<string, string>)[k] ?? k;
export const artifactKindTone = (k: string): Tone =>
  (ARTIFACT_KIND_TONE as Record<string, Tone>)[k] ?? "bone";
export const artifactStatusLabel = (s: string): string =>
  (ARTIFACT_STATUS_LABEL as Record<string, string>)[s] ?? s;
export const artifactStatusTone = (s: string): Tone =>
  (ARTIFACT_STATUS_TONE as Record<string, Tone>)[s] ?? "mute";
/** 未知类型原样透出英文 —— 纪律 2:不猜含义。 */
export const deliverableTypeLabel = (t: string): string =>
  (DELIVERABLE_TYPE_LABEL as Record<string, string>)[t] ?? t;
export const deliverableTypeTone = (t: string): Tone =>
  (DELIVERABLE_TYPE_TONE as Record<string, Tone>)[t] ?? "bone";
export const askStatusLabel = (s: string): string =>
  (ASK_STATUS_LABEL as Record<string, string>)[s] ?? s;
export const askStatusTone = (s: string): Tone =>
  (ASK_STATUS_TONE as Record<string, Tone>)[s] ?? "mute";
export const blockerStatusLabel = (s: string): string =>
  (BLOCKER_STATUS_LABEL as Record<string, string>)[s] ?? s;
export const blockerStatusTone = (s: string): Tone =>
  (BLOCKER_STATUS_TONE as Record<string, Tone>)[s] ?? "mute";
export const blockerSeverityLabel = (s: string): string =>
  (BLOCKER_SEVERITY_LABEL as Record<string, string>)[s] ?? s;
export const blockerSeverityTone = (s: string): Tone =>
  (BLOCKER_SEVERITY_TONE as Record<string, Tone>)[s] ?? "mute";
export const changeStatusLabel = (s: string): string =>
  (CHANGE_STATUS_LABEL as Record<string, string>)[s] ?? s;
export const changeStatusTone = (s: string): Tone =>
  (CHANGE_STATUS_TONE as Record<string, Tone>)[s] ?? "mute";

// ── 展示工具 ────────────────────────────────────────────────────

/**
 * token 数的**紧凑读法**(`1_294_099` → `1.29M`)。
 *
 * ⚠️ **它是给人扫一眼的近似值,不是精确数**。所以:
 *   · 任何**合计**那一格都必须把精确值放进 `title`(`toLocaleString()`),
 *     「看起来差不多的数字」在成本这件事上会被当成事实引用;
 *   · 小于 1000 时原样返回(近似一个三位数没有意义,反而丢信息);
 *   · `NaN` / 负数一律 `"—"` —— 编一个 `0` 会让「读不到」看起来像「没花钱」
 *     (与 `ProjectLiveView.runtime: "unavailable"` 同一条纪律)。
 */
export function fmtTokens(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "—";
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(2)}M`;
}

const pad2 = (n: number): string => String(n).padStart(2, "0");

/**
 * 屏上的时刻:**月/日 时:分**,24 小时制 —— 格式写死,不随系统语言变。
 * (2026-12-08,企业级打磨 P7:此前交给 `toLocaleString(undefined, …)`,系统语言是英文时
 * 同一个时刻显示成「07/01, 06:00 AM」,与同一屏上别处的 24 小时制对不上。)
 * 时间戳不是合法时间 ⇒ 「—」(与本文件 `fmtTokens` 对非法数字的处理一致)。
 */
export function fmtTime(ts: number): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "—";
  return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** 完整时刻:**年-月-日 时:分:秒**。身份条上那一格只到分,悬停时看这个(带年份与秒)。 */
export function fmtTimeFull(ts: number): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "—";
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

/** 折成单行并截断 —— 用于卡片摘要行,避免长 body 撑破布局。 */
export function excerpt(text: string, n: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > n ? `${flat.slice(0, n)}…` : flat;
}
