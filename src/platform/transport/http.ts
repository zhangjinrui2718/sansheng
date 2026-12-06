/**
 * 传输层 · HTTP 路由
 *
 * ── 这份实现的两条约束 ──────────────────────────────────────────
 *
 * **① harness 只读视图 + 提示词单元写面。**
 * `GET /api/harness` 是只读视图(能力面 / 提示词装载情况 / **L2 集合文件状态**)。
 * 写面目前只有**提示词单元**(`PUT /api/harness/units/:id` 等三条,规矩见
 * `harness/write.ts` 文件头:闭合注册表防路径穿越、备份是写的前置、报成功=真生效、
 * 恢复出厂≠删文件)。
 * **工具集合文件(`harness/tools/{role}.json`)本批不提供写面** —— 用户直接编辑
 * 那个文件即可,它现在是**有读者的**(见 `harness/toolSet.ts`);视图会如实报出
 * 它的状态与它收掉了什么。给它加写面要重新实现同四条规矩,不是顺手做的量。
 *
 * **② 对话归甲方与业务经理,挂在哪个项目可空**(2026-12-05 · 领域模型重构批 2,
 * 迁移 043)。`/api/conversations*` 是对话自己的读面:列表(标题 / 挂的项目 / 最后一条 /
 * 未读 / 归档)、单条对话的消息、归档、标已读;`GET /api/projects` 每项带
 * `conversationId`(那个项目的项目对话)。表名 `project_sessions` 与「项目为中心」的
 * 运行时(回合按 `projectId | null` 跑)留到批 3 / 批 6 再换。
 * ⚠️ 「哪些行可能上甲方屏」的预筛只有一处(`repo/sessions.ts` 的 `clientSurfaceFilter`):
 * `/api/bm/messages`、对话列表、单条对话的消息三个读面共用。
 *
 * ── 与旧 http.ts 的关系 ─────────────────────────────────────────
 *
 * 旧系统 31 条路由,其中一半服务于已删机制(blackboard 多实例、executors 状态、
 * tools/invoke 沙箱调用、facets 写面)。新路由起初 19 条,全部围绕新模型。
 * 旧 `http.ts` 已在阶段 15 清场时删除 —— 这一段只作来历。
 */
import { Hono } from "hono";
import type Database from "better-sqlite3";
import { join } from "node:path";
import { readFileSync, existsSync } from "node:fs";
import {
  listProjects, getProjectRow, insertProject, markCloseConsent, updateProject,
} from "../storage/repo/projects.js";
import {
  listDuties, getDuty, insertDuty, updateDuty, openDutyRunOf, type DutyUpdate,
} from "../storage/repo/duties.js";
import { nextDueAt, validateCadence } from "../runtime/duty.js";
import { confirmWorks, getWork } from "../storage/repo/works.js";
import {
  getArtifact,
  artifactBodyPaths,
  type IndexedBodyPath,
} from "../storage/repo/artifacts.js";
import { agentWorkspaceRoot, projectWorkspaceRoot } from "../workspace/root.js";
import { canRunOwnMcp, ownsRepo, scanOwnTools } from "../harness/ownTools.js";
import { toAgentNoteView, toOwnKitView, toOwnToolView } from "./ownKitView.js";
import {
  countAgentNotesByKind, deleteAgentNote, getAgentNote, listAgentNotes,
} from "../storage/repo/agentNotes.js";
import { listOwnToolDisableRows, setOwnToolDisabled } from "../storage/repo/agentTools.js";
import { scanWorkspace, type WorkspaceScan } from "../workspace/scan.js";
import type { WorkspacePort } from "../workspace/port.js";
import type { CodeServicePort } from "../codeservice/port.js";
import type { FeishuDocsPort } from "../feishu/port.js";
import type { FeishuHealthView, FeishuStatusView } from "@shared/types/platform.js";
import { resolveClientQuestion } from "../tools/client.js";
import { ensureOrg, ensureProjectOrg, orgReady, roleDisplayName } from "../runtime/org.js";
import { loadPromptUnits, unitPath } from "../runtime/promptAssembly.js";
import { solveToolset } from "../harness/authorize.js";
import { commitAll, history as harnessHistory, restoreFrom, showAt } from "../harness/vcs.js";
import { clearToolSetFile, writeToolSetFile } from "../harness/toolSet.js";
import { join as pathJoin } from "node:path";
import { toolBriefs } from "../tools/briefs.js";
import { resolveToolSet, strayToolSetFiles, toolSetDir } from "../harness/toolSet.js";
import { loadProjectForAuthz } from "../storage/repo/projects.js";
import { ROLE_SPECS, PROJECT_ROLES, isProjectRole, type ProjectRole } from "../identity/role.js";
import { getAgent, listAgents } from "../storage/repo/agents.js";
import {
  listAllClientQuestions,
  BM_STREAM_PAGE, listClientFacingMessages,
  conversationMessagesOf, listConversationSummaries, toConversationSummaryView,
  type BmMessagesQuery,
  listBmActions,
  findOpenCloseProposal,
  listProjectArtifacts, listProjectAsks, listProjectBlockers,
  listProjectChanges, toProjectDetail, listProjectMembers,
  isTerminalProjectStatus,
  listProjectMessages, listProjectSummaries, toArtifactView, toProjectLiveView,
  toConversationLiveView, toIntakeLiveView,
  toProjectSummary,
  toProjectDeliverables,
  toMessageView, toProjectUsageView,
  toWorkView,
  toKnowledgeOverview, listKnowledgeChunkViews,
  listProviderFailoverEntries, toDutyView,
  type LiveCollectOptions, type LiveRuntimeSnapshot,
} from "./views.js";
import { buildMatchQuery } from "../knowledge/query.js";
import {
  DELIVERY_VERDICTS, deliveredDeliverables, insertDeliveryVerdict, isDeliveryVerdict,
} from "../storage/repo/deliveryVerdicts.js";

import {
  aggregateProjectUsage, normalizeUsageDayLimit, normalizeUsageDays,
} from "../storage/repo/usage.js";
import { listTurnEventsByAgent } from "../storage/repo/turnEvents.js";
import { ensureMainSession } from "../transport/hub.js";
import {
  getSession, insertSession, listAllSessions, listSessions, listSessionMessages,
  countAgentSessionLines, listAgentSessionMessages,
  isSessionMessageKind, isSessionMessageSource, isSessionMessageTodoKind, isSessionMessageTriggerKind,
} from "../storage/repo/sessions.js";
import type { SessionMessageKind, SessionMessageRow, SessionRow } from "../storage/repo/sessions.js";
import { markConversationRead, setConversationArchived } from "../storage/repo/conversations.js";
import type {
  ArtifactContentView,
  AgentConversationLineView, AgentConversationsResponse,
  AgentTurnEventsResponse, AgentTurnView,
  CodeServiceFileView, CodeServiceFilesView,
  DutyView,
  HarnessView, MemberConversationView, MemberConversationsResponse,
  KnowledgeChunkView,
  PromptUnitView, RepoCommitsView, RoleHarnessView, SessionIndexEntry,
  SessionMessageView, SessionSummaryView, WorkspaceView,
} from "@shared/types/platform.js";
import type { ResetReport } from "../host/reset.js";
import {
  listBackups, promptUnitIds, resetPromptUnit, writePromptUnit, type FactoryDirs,
} from "../harness/write.js";
import {
  resolveMcpCatalog, catalogNames, isValidServerName, parseMcpCatalog, writeMcpCatalog, mcpDir,
  type McpServerDef,
} from "../mcp/config.js";
import {
  readGrantFile, grantedRolesOf, writeGrantFile, listGrantBackups, strayMcpFiles,
} from "../mcp/grants.js";
import {
  readEncryptedSecrets, writeEncryptedSecrets, deleteEncryptedSecrets, hasSecrets,
} from "../mcp/secrets.js";
import type { SecretStore } from "../mcp/secrets.js";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import type {
  McpCatalogView, McpRoleGrantView, McpServerView,
} from "@shared/types/platform.js";

export interface HttpDeps {
  readonly db: Database.Database;
  readonly dataDir: string;
  readonly cwd: string;
  readonly personaName: string;
  readonly version: string;
  /** 当前 provider / model(健康检查与首屏用) */
  readonly modelId: string | null;
  readonly provider: string | null;
  readonly hasAnyProvider: boolean;
  /** 注入时钟 / id(测试可控) */
  readonly now: () => number;
  readonly newId: (prefix: string) => string;
  /**
   * **宿主运行期快照**(忙闩 + 兜底定时器心跳 + 正在排空的项目)—— 只读。
   *
   * 它回答的是**「现在」**,而这件事只有宿主的内存知道:`works` 里没有「正在跑」
   * 这一列,`turn_usage` 是回合**结束**时才落的行。所以这条依赖是**可选**的 ——
   * 只挂 HTTP 的装配(测试、诊断)拿不到它,那时 `GET /api/projects/:id/live`
   * 会如实返回 `runtime: "unavailable"`,而**不是**把「读不到」显示成「没在跑」。
   */
  readonly live?: {
    /** 此刻占着忙闩的回合 */
    readonly turns: () => LiveRuntimeSnapshot["turns"];
    /** 兜底定时器的心跳 */
    readonly dispatch: () => LiveRuntimeSnapshot["dispatch"];
    /** 此刻正在排空的项目 id */
    readonly drainingProjects: () => readonly string[];
    /**
     * `collectTodos` 的旋钮 —— **与宿主排空时用的是同一份**(见
     * `views.ts` 的 `LiveCollectOptions`)。少了这一项,命令行改了合并窗口之后
     * 页面会继续按缺省值说「现在就该跑」。
     */
    readonly collect: LiveCollectOptions;
  };
  /** 清空平台数据(宿主注入 —— 它还要顺带丢掉常驻会话) */
  readonly reset: () => ResetReport;
  /** harness 写面的两个目录(数据目录 + 出厂副本目录) */
  readonly harnessDirs: FactoryDirs;
  /**
   * **secret 存取端口**(MCP;生产由宿主注入,它与 provider 凭据共用同一个
   * `.keyring`)。缺省时 `PUT /api/mcp/servers/:name/secrets` **拒绝**并报装配错误 ——
   * 宁可写不进去,也不把明文写到磁盘上。
   */
  readonly secretStore?: SecretStore;
  /**
   * **代码服务的核对面**(migration 026)。用来读一个代码服务交付物的**最近提交**
   * —— 那是「这一版到底改了什么」的唯一现场,而它只有在盘上才读得到。
   *
   * ⚠️ **可选**:只挂 HTTP 的装配(测试、诊断)拿不到它,那时端点返回
   * `runtime: "unavailable"`,而**不是**把读不到渲染成「没有提交」——
   * 与 `live` 那条同源:读不到不是空。
   */
  readonly codeService?: CodeServicePort;
  /**
   * **工作区端口**(设计 `docs/DESIGN-WORKSPACE.md` §4.3)。用来读工件正文 ——
   * 2026-10-08 起正文是项目仓里的一份文件,只有这个端口能把它读出来
   * (`read` 读 HEAD / `show` 读某一版历史)。
   *
   * ⚠️ **可选**,与 `codeService` 同一条理由:只挂 HTTP 的装配(测试、诊断)
   * 拿不到它,那时 `GET /api/artifacts/:id/content` 返回
   * `runtime: "unavailable"` + 一句说明,**不是**空正文 ——
   * 「读不到盘」与「这份工件本来就没有正文」在屏幕上长得一样,而处置相反。
   */
  readonly workspace?: WorkspacePort;
  /**
   * **飞书文档端口**(041,2026-11-29)。设置页「飞书」那一节读它的现状;交付物页
   * 读「开关开着没有、飞书此刻通不通」。
   *
   * ⚠️ **可选**:只挂 HTTP 的装配(测试、诊断)拿不到它 —— 那时状态如实回
   * 「本次没有装配」,交付物页按「开关关着」显示。**不许**编一个「已就绪」。
   */
  readonly feishuDocs?: FeishuDocsPort;
  /**
   * **立项之后把工作区(目录 + 仓库)建起来**(设计 §2 / §6 第 3 步)。
   *
   * ⚠️ **为什么这条依赖存在**:建仓此前只挂在 `project_open` **工具**那条路上,
   * 于是经 `POST /api/projects` 建出来的项目**没有目录、没有仓** ⇒ 它的
   * `sessionCwd` 指向一个不存在的目录 ⇒ 会话建不出来 ⇒ **它永远跑不起来**,
   * 而唯一的迹象是一条 `session_failed`(T7 真机冒烟现场)。
   * **两个入口造出两种项目**,正是本项目要消灭的分叉。
   *
   * ⚠️ **可选,但缺了不许静默**:`undefined` 时 `POST /api/projects` 的响应里会带
   * `workspaceBootstrapped: false` + `workspaceProblem`(说明了哪个目录没建出来、
   * 后果是什么)—— 「没接上」与「建好了」在屏幕上不能长得一样。
   *
   * 实现那半在宿主(`host/serve.ts` 的 `ensureProjectWorkspace`),由它负责把
   * 建立失败落成一条**可见**通知(`reportWorkspaceProblem`)。
   */
  readonly ensureWorkspace?: (projectId: string) => void;
  /**
   * **工作根**(绝对路径,040)—— 自己的仓库的读面要它来算 `<工作根>/roles/<角色>/`。
   * 可选:没给(只挂 HTTP 的装配)时那半边如实回 `unavailable`,不是「他没有工具」。
   */
  readonly workspaceRoot?: string;
  /**
   * 自己的工具被停用 / 恢复之后的通知(040)—— 宿主用它换掉这个角色的常驻会话
   * (MCP 的工具面是建会话那一刻定下的,不换会话「停用」要等到下次重启才生效)。
   */
  readonly onOwnToolToggled?: (agentId: string) => void;
  /** 设置读写(复用旧 store —— 它是基础设施,不是旧系统的领域逻辑) */
  readonly settings: {
    read: () => unknown;
    write: (body: unknown) => Promise<{ ok: true; settings: unknown } | { ok: false; error: string }>;
    providers: () => unknown;
  };
}

const err = (code: string, message: string, status: 400 | 404 | 409 | 500 = 400) => ({
  body: { error: { code, message } },
  status,
});

// ── 飞书那一环的两个小读法(041)────────────────────────────────

/** 没接线时的健康状态:「还没探过」—— **不是**通,也**不是**不通。 */
const UNKNOWN_FEISHU_HEALTH: FeishuHealthView = {
  state: "unknown", checkedAt: null, problem: null, retryAt: null, userName: null,
};

/** 交付物页要的两格:开关 + 健康状态。没接线 ⇒ 开关按关着、健康按未知(不编「已就绪」)。 */
function feishuOf(deps: HttpDeps): { readonly requirePublish: boolean; readonly health: FeishuHealthView } {
  const port = deps.feishuDocs;
  if (port === undefined) return { requirePublish: false, health: UNKNOWN_FEISHU_HEALTH };
  const s = port.status();
  return { requirePublish: s.policy.requirePublish, health: s.health };
}

interface SettingsFeishuSlice {
  readonly requirePublish?: boolean;
  readonly rootFolderToken?: string;
  readonly rootFolderUrl?: string;
}

/** 设置里的飞书那一节。`deps.settings.read()` 的类型是 `unknown`,所以宽容读取。 */
function settingsFeishu(deps: HttpDeps): SettingsFeishuSlice | undefined {
  const s: unknown = deps.settings.read();
  if (s === null || typeof s !== "object") return undefined;
  const f = (s as Record<string, unknown>)["feishu"];
  return f !== null && typeof f === "object" ? (f as SettingsFeishuSlice) : undefined;
}

/** 职责工作间项目的 `client` 字段:职责不是某次委托的一次性活,这一栏如实写「职责」。 */
const DUTY_PROJECT_CLIENT = "职责";

/**
 * 同上,但带一个**补充清单**(合法 server 名 / 合法角色 / 仍然授权着的角色)。
 *
 * 8-F 的教训:拒绝必须让调用方能据此自纠,所以「不知道有哪些」时要把清单给出去,
 * 而不是让它去猜。字段名与平台既有形状一致(`validIds` / 各自专用名)。
 */
const errWith = (
  code: string,
  message: string,
  extra: Readonly<Record<string, unknown>>,
  status: 400 | 404 | 409 | 500 = 400,
) => ({ body: { error: { code, message, ...extra } }, status });

/**
 * 把「一次扫描 + 索引侧状态」装配成 `WorkspaceView`(设计 §4.4)。
 *
 * 抽成**纯函数**而不是写在路由里:三件容易做错的事都发生在这几行 ——
 *   ① `indexed` 标记必须来自**这次扫描**的对账结果,不是「索引里有这条路径」
 *      (索引里有、盘上无的那种是 `missing`,不是 `indexed`);
 *   ② `counts` 与三个数组必须同源(各算一遍迟早会出现「计数说 3、列表两条」);
 *   ③ `missing` 要带回工件身份(只给路径的话,用户还得自己去库里找是哪件工件)。
 *
 * ⚠️ **`missing` 的判据在 `scanWorkspace` 里,是逐条 `stat`**(设计 §4.4 那条纪律):
 * 遍历有深度 3 层 / 500 条上限,拿「本次有没有列到它」当判据会把一个真实存在的
 * 文件报成「库里有、盘上无」—— 一句**自信的假话**。所以这里只负责把索引路径
 * 喂进去、把回来的路径贴回工件身份,不自己重算一遍。
 *
 * ⚠️ `index` 现在只剩 `{ paths: number }`(索引里正文路径的总条数)。分期方案里
 * 那个 `runtime: "not_migrated"` 兜底**已随「不做迁移」作废**(027 一次到终态,
 * `body_path` 列一定在);库真跑到一半时,该让 SQL 响亮报错,而不是回一个
 * 「索引还没落地」把「机制缺一半」与「项目还没产出」说成同一件事。
 */
/**
 * 一行会话 → 读面摘要。**两个端点共用这一份** ——
 * `GET /api/projects/:id/sessions`(对话页)与 `GET /api/sessions`(左栏二级目录)。
 *
 * ⚠️ 共用是刻意的:这两处的 `title` 兜底**必须**是同一个答案 —— 交付会话的名字
 * 来自它交付的那份工件(`deliverableArtifactId` → 工件标题)。写成两处,它们
 * 就会在工件被改名 / 某天少写一个字段时**当场漂开**,而左栏与对话页显示不同的
 * 线程名,看起来像「有两个同名的东西」。
 *
 * 次序也在这里定(主对话在前,其余按最近活跃度)—— 前端不重排,免得两处读面
 * 对同一条线给出不同的位置。
 */
function sessionSummariesOf(db: Database.Database, rows: SessionRow[]): SessionSummaryView[] {
  return rows
    .map((s) => {
      const last = listSessionMessages(db, s.id, 1);
      const lastAt = last.length > 0 ? last[0]!.createdAt : s.createdAt;
      // ⚠️ **交付会话的名字来自它交付的那份工件**(`handover` 开出来的那条)。
      //
      // 真机实测:一个跑完的项目底下有 **8 条**会话 —— 7 场交付各一条 + 1 条
      // 项目内部会话(C4 的设计:交付一条线,不让「哪条对话是哪场交付开的」
      // 变成猜的)。024 之后它们都叫 `main` 且没有 title,于是页签上会是
      // **8 个一模一样的「主对话」** —— 那不是信息,是噪音。
      //
      // 这里**不重写库里的 title**,只在读面兜底:工件的标题是**真数据**
      // (不是编的),而存量行改写 title 属于「为了好看去改事实」。
      const deliverable = s.deliverableArtifactId === null
        ? null
        : getArtifact(db, s.deliverableArtifactId);
      return {
        id: s.id,
        kind: s.kind,
        title: s.title ?? deliverable?.title ?? null,
        channel: s.channel,
        deliverableArtifactId: s.deliverableArtifactId,
        createdAt: s.createdAt,
        lastMessageAt: lastAt,
      };
    })
    .sort((a, b) =>
      (a.kind === "project" ? 0 : 1) - (b.kind === "project" ? 0 : 1) || b.lastMessageAt - a.lastMessageAt,
    );
}

function toWorkspaceView(opts: {
  projectId: string;
  root: string;
  scan: WorkspaceScan;
  index: readonly IndexedBodyPath[];
}): WorkspaceView {
  const { projectId, root, scan, index } = opts;
  const indexedPaths = new Set(scan.indexed.map((e) => e.path));
  const byPath = new Map(index.map((p) => [p.path, p]));
  return {
    projectId,
    root,
    runtime: scan.runtime,
    problem: scan.problem,
    entries: scan.entries.map((e) => ({
      path: e.path,
      kind: e.kind,
      bytes: e.bytes,
      mtimeMs: e.mtimeMs,
      indexed: indexedPaths.has(e.path),
    })),
    truncated: scan.truncated,
    counts: {
      entries: scan.entries.length,
      indexed: scan.indexed.length,
      orphanFile: scan.orphanFile.length,
    },
    missing: scan.missing.map((path) => {
      const hit = byPath.get(path);
      // `scan.missing` 是按索引路径算出来的,所以这里必然命中;命中不了说明两处
      // 对账用的是两份输入 —— 那时**照实报空 title**,不编一个(7-D)。
      return { path, artifactId: hit?.artifactId ?? "", title: hit?.title ?? "" };
    }),
    index: { paths: index.length },
  };
}

// ── 语料分级(migration 030)· 只服务 `GET /api/knowledge/chunks` ──────────
//
// tier 在**这一层**补上,而不是加进 `views.ts` 的 `KnowledgeChunkView`:
//   · `views.ts` 那一条链是"块 → 视图",它读的是 `KnowledgeChunkRow`;
//     tier 是**这一行自己的列**,在 handler 里一次批量查出来最直接;
//   · `shared/types/**` 是跨端协议的冻结面,加字段要前后端同步评审 ——
//     这里是纯加法,web 端不读它也不会坏(读面少一个字段比协议漂移便宜)。
//
// ⚠️ **`null` 如实给,不许渲染成 `material`。** 它是"这一行平台还没算过"
// (030 之前索引的行,本次没被重扫到),不是"这一行的取值是低权重"。
// 这个项目反复栽在"读不到 ≠ 那个值"上(`ProjectLiveView.runtime: "unavailable"`、
// 工件正文三态、`pendingQuestions`),语料分级没有理由例外。
// 自愈路径是**重扫**(回合边界 / 宿主启动),不是回填。

export function createPlatformApp(deps: HttpDeps): Hono {
  const app = new Hono();
  const { db } = deps;

  /**
   * 用量视图的装配(两条端点共用)。
   *
   * ── `days` / `limit` 的边界(定清楚,不留「看情况」)──────────────
   *
   *   `days`  窗口长度,**含今日**共 `days` 个**本地日历日**。
   *           默认 7、上界 365;**非有限值 / ≤ 0 一律取默认**
   *           (与 `runTurn.wallClockTimeoutMs` 同一条规矩:坏值取默认,
   *            而不是「0 = 不设上界」—— 那等于把唯一的上界悄悄拆掉)。
   *   `limit` **只截 `byDay` 的天数**,默认 = `days`。它**绝不截** `totals` /
   *           `allTime` / `byAgent` —— 拿行数上限去截合计会让数字**静默变小**
   *           (历史一长,「今日花了多少」就开始撒谎),而那种数字看起来完全正常。
   *           截断时响应里 `byDayTruncated: true`,不静默。
   *
   * `now` 取 `deps.now()`(注入的时钟)—— 窗口与「今日」都以它为准,所以
   * 测试能穷举跨零点这类边界,而不必等真实的午夜。
   */
  function usageView(projectId: string | null, daysRaw: string | undefined, limitRaw: string | undefined) {
    const days = normalizeUsageDays(Number(daysRaw));
    const dayLimit = normalizeUsageDayLimit(Number(limitRaw), days);
    const agg = aggregateProjectUsage(db, projectId, { now: deps.now(), days, dayLimit });
    return toProjectUsageView(db, agg);
  }

  // ── 基础 ──────────────────────────────────────────────────────

  app.get("/api/health", (c) =>
    c.json({
      ok: true,
      version: deps.version,
      modelId: deps.modelId,
      provider: deps.provider,
      cwd: deps.cwd,
      dataDir: deps.dataDir,
    }),
  );

  app.get("/api/config", (c) =>
    c.json({ cwd: deps.cwd, personaName: deps.personaName, hasAnyProvider: deps.hasAnyProvider }),
  );

  app.get("/api/settings", (c) => c.json(deps.settings.read()));

  app.put("/api/settings", async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    if (body === null) return c.json(err("invalid_body", "请求体不是合法 JSON").body, 400);
    const r = await deps.settings.write(body);
    return r.ok ? c.json(r) : c.json(err("settings_write_failed", r.error).body, 400);
  });

  app.get("/api/providers", (c) => c.json({ providers: deps.settings.providers() }));

  /**
   * 业务经理的跨项目对话流(2026-12-04 · 批 1.1;2026-12-05 改成全局窗口 + 游标):
   *
   *   `?project=<id>`                  只看这个项目(缺省 = 全部,含接待会话)
   *   `?limit=<n>`                     这一页多少条(全局窗口;缺省 200)
   *   `?beforeAt=<ms>&beforeId=<id>`   游标:只取比它更早的(手上最旧那条的坐标)
   *   `?afterAt=<ms>&afterId=<id>`     游标的另一个方向:只取比它更新的
   *                                    (手上最新那条的坐标 —— 前端增量取回新落库的行)
   *
   * ⚠️ **解析不了的值一律退回缺省,不退回「0 条」**:参数写错被显示成「一条消息都
   * 没有」,而两者在屏幕上长得一样。游标只给一半同理(不是一个有效坐标)⇒ 当第一页。
   */
  app.get("/api/bm/messages", (c) => {
    return c.json(listClientFacingMessages(db, streamQueryOf(c.req.query())));
  });

  /** 跨项目的表态事实(行动区 / 塌缩事实的数据源;判据仍在前端 `entities/streamCards.ts`)。 */
  app.get("/api/bm/actions", (c) => c.json({ projects: listBmActions(db) }));

  // ── 对话(一等实体,migration 043 · 2026-12-05 领域模型重构批 2)──────────
  //
  // 这一批**只加不改**:运行时还按 `projectId | null` 说话(批 3 才换成按对话),
  // 所以这几条读面此刻没有前端读者 —— 批 4 的业务经理页(对话历史 + 单条对话)读它们。
  // 先立读面是为了让「对话」这一层的判据(列表数哪些行 / 未读怎么算 / 归档改哪一列)
  // 在运行时换键**之前**就有一组可变异的测试钉着。

  function intParam(raw: string | undefined, fallback: number): number {
    // ⚠️ 空串要单独挡:`Number("")` 是 **0**。
    if (raw === undefined || raw.trim() === "") return fallback;
    const n = Number(raw);
    return Number.isFinite(n) ? n : fallback;
  }
  const cursorHalf = (raw: string | undefined): string | null =>
    raw !== undefined && raw !== "" ? raw : null;
  /**
   * `?limit / beforeAt / beforeId / afterAt / afterId` → 查询参数。
   * ⚠️ **解析不了的值一律退回缺省,不退回「0 条」**:参数写错被显示成「一条消息都没有」,
   * 而两者在屏幕上长得一样。游标只给一半同理(不是一个有效坐标)⇒ 当第一页。
   * `/api/bm/messages` 与 `/api/conversations/:id/messages` 共用这一份解析。
   */
  function streamQueryOf(q: Record<string, string | undefined>): BmMessagesQuery {
    const beforeAt = intParam(q["beforeAt"], Number.NaN);
    const afterAt = intParam(q["afterAt"], Number.NaN);
    return {
      projectId: q["project"] ?? null,
      limit: intParam(q["limit"], BM_STREAM_PAGE),
      beforeAt: Number.isFinite(beforeAt) ? beforeAt : null,
      beforeId: cursorHalf(q["beforeId"]),
      afterAt: Number.isFinite(afterAt) ? afterAt : null,
      afterId: cursorHalf(q["afterId"]),
    };
  }

  /**
   * 宿主运行态快照(三条 `/live` 共用):没接宿主 ⇒ `null`,读面据此如实报
   * `runtime: "unavailable"` —— **读不到,不是「没在跑」**。
   */
  const liveRuntimeOf = (): LiveRuntimeSnapshot | null =>
    deps.live === undefined
      ? null
      : {
          turns: deps.live.turns(),
          dispatch: deps.live.dispatch(),
          drainingProjects: deps.live.drainingProjects(),
        };

  /**
   * 对话列表(`?archived=1` 连归档的一起给;缺省不带)。
   * ⚠️ 一条消息都没有的对话不在列表里(判据在 `repo/conversations.ts` 的 `listConversations`)。
   */
  app.get("/api/conversations", (c) =>
    c.json({ conversations: listConversationSummaries(db, { includeArchived: c.req.query("archived") === "1" }) }));

  /** 一条对话的消息(游标同 `/api/bm/messages`)。对话不存在 ⇒ 404,**不是空列表**。 */
  app.get("/api/conversations/:id/messages", (c) => {
    const out = conversationMessagesOf(db, c.req.param("id"), streamQueryOf(c.req.query()));
    if (out === null) return c.json(err("not_found", "对话不存在", 404).body, 404);
    return c.json(out);
  });

  /**
   * 改一条对话。这一批只有一件事可改:**归档 / 取消归档**(`{ archived: boolean }`)。
   * 对话**不提供删除** —— 记录一条不丢,归档是它唯一的「收起来」。
   */
  app.patch("/api/conversations/:id", async (c) => {
    const id = c.req.param("id");
    if (getSession(db, id) === null) return c.json(err("not_found", "对话不存在", 404).body, 404);
    let body: { archived?: unknown } = {};
    try {
      body = (await c.req.json()) as { archived?: unknown };
    } catch {
      body = {};
    }
    if (typeof body.archived !== "boolean") {
      return c.json(err("invalid_args", "这一批只认 { archived: boolean }", 400).body, 400);
    }
    const row = setConversationArchived(db, id, body.archived ? deps.now() : null);
    if (row === null) return c.json(err("not_found", "对话不存在", 404).body, 404);
    const card = listConversationSummaries(db, { includeArchived: true }).find((v) => v.id === id);
    // 对话一条消息都没有时它不在列表里 ⇒ 现读一份卡(标题兜底同一条判据),不编一个空壳。
    return c.json(card ?? toConversationSummaryView(db, {
      id: row.id, kind: row.kind, projectId: row.projectId, title: row.title,
      deliverableArtifactId: row.deliverableArtifactId, createdAt: row.createdAt,
      archivedAt: row.archivedAt, lastReadAt: row.lastReadAt,
      lastMessageAt: null, preview: null, unread: 0,
    }, new Map(listProjects(db).map((p) => [p.id, p.name] as const))));
  });

  /** 标已读:已读时刻只往前走(判据在仓储)。对话不存在 ⇒ 404。 */
  app.post("/api/conversations/:id/read", (c) => {
    const row = markConversationRead(db, c.req.param("id"), deps.now());
    if (row === null) return c.json(err("not_found", "对话不存在", 404).body, 404);
    return c.json({ id: row.id, lastReadAt: row.lastReadAt });
  });

  /**
   * 一条对话的运行态(批 3,2026-12-05):此刻有没有人在这个上下文里跑。
   * 「哪些回合算这条对话的」与「忙」是**同一个键**(`runtime/turnScope.ts`:挂了项目 =
   * 那个项目,没挂项目 = 这条对话自己)—— 界面说「能发」与这里说「没人跑」必须同源。
   * 对话不存在 ⇒ 404;宿主没接上 ⇒ `runtime: "unavailable"`。
   */
  app.get("/api/conversations/:id/live", (c) => {
    const conv = getSession(db, c.req.param("id"));
    if (conv === null) return c.json(err("not_found", "对话不存在", 404).body, 404);
    return c.json({ live: toConversationLiveView(conv, deps.now(), liveRuntimeOf()) });
  });

  /**
   * 全局 agent 目录(2026-12-04 · 批 1.0):id → 角色 / 显示名。
   *
   * 前端判「谁面向甲方」读它(此前读**项目成员表**,跨项目对话里没有那个前提)。
   * 组织就五个人,一次全给;不按项目过滤 —— 角色是全局的。
   */
  app.get("/api/agents", (c) =>
    c.json({
      agents: listAgents(db).map((a) => ({ id: a.id, role: a.role, displayName: a.displayName })),
    }),
  );

  // ── 项目 ──────────────────────────────────────────────────────

  app.get("/api/projects", (c) => {
    const status = c.req.query("status");
    const allowed = ["draft", "active", "paused", "done", "abandoned"] as const;
    const filter = allowed.find((s) => s === status);
    // D1 升级:宿主忙闩聚合出「每项目在跑回合数」—— 左栏「在跑」组的判据。
    // live 未装配(测试 / 纯 HTTP)⇒ 空表 ⇒ 读面不带这个字段(不是 0)。
    const running: Record<string, number> = {};
    for (const t of deps.live?.turns() ?? []) {
      if (t.projectId !== null) running[t.projectId] = (running[t.projectId] ?? 0) + 1;
    }
    return c.json({ projects: listProjectSummaries(db, filter, running) });
  });

  /**
   * 建一个项目:项目行 + 整个组织进项目 + 工作区(目录 + 仓库)。
   *
   * **两个入口共用这一份**:`POST /api/projects` 与 `POST /api/duties`(职责的工作间)。
   * 「两个入口造出两种项目」是这个项目要消灭的分叉 —— 下面那两段注释记的正是
   * 上一次分叉的事故。
   */
  function createProjectRecord(input: {
    readonly name: string;
    readonly client: string;
    readonly goal: string;
    readonly criteria: readonly string[];
  }): {
    readonly id: string;
    readonly row: ReturnType<typeof getProjectRow>;
    readonly createdOrg: string[];
    readonly workspaceBootstrapped: boolean;
    readonly workspaceProblem: string | null;
  } {
    const at = deps.now();
    // 组织不在就建 —— 用户第一次打开界面时不该先去命令行跑一遍
    const createdOrg = ensureOrg(db, at);
    const id = deps.newId("pj");
    insertProject(db, {
      id,
      name: input.name,
      client: input.client,
      goal: input.goal,
      acceptanceCriteria: [...input.criteria],
      status: "active",
      createdAt: at,
    });
    // 整个组织一起进来 —— 单一落点,与 project_open 走同一个 helper
    ensureProjectOrg(db, id, at);

    // ── 立项之后**立刻把工作区建起来**(目录 + git 仓,设计 §2 / §6 第 3 步)──
    //
    // ⚠️ 建仓此前只挂在 `project_open` **工具**那条路上,于是经这条 API 建出来的
    // 项目没有目录、没有仓 ⇒ `sessionCwd` 指向不存在的目录 ⇒ 会话建不出来 ⇒
    // **它永远跑不起来**,而唯一迹象是一条 `session_failed`(T7 真机冒烟现场)。
    // 两个入口造出两种项目,正是本项目要消灭的分叉。
    //
    // ⚠️ **「没接上」不许静默**,也**不许把「调了个 void 函数」当成「建好了」**:
    // 先调,再核对目录到底在不在,两个事实都进响应(见 `workspaceBootstrapped` /
    // `workspaceProblem`)。宿主那半负责把建立失败落成可见通知。
    const ensureWorkspace = deps.ensureWorkspace;
    let bootstrapError: string | null = null;
    if (ensureWorkspace !== undefined) {
      try {
        ensureWorkspace(id);
      } catch (e) {
        // 抛出来就当「建不起来」处理:项目行**已经进了库**,收不回来 ——
        // 能做的只有把现场说出来;不让它变成一个没有上下文的 500。
        bootstrapError = e instanceof Error ? e.message : String(e);
      }
    }
    const workspaceRoot = projectWorkspaceRoot(deps.cwd, id);
    const workspaceBootstrapped = existsSync(workspaceRoot);
    const workspaceProblem = workspaceBootstrapped
      ? null
      : ensureWorkspace === undefined
        ? `本次装配没有接上 ensureWorkspace,所以项目 ${id} 没有工作区(${workspaceRoot} 不存在)—— ` +
          `它的会话 cwd 会指向一个不存在的目录,这个项目**永远跑不起来**。` +
          `请走 project_open 立项(那条路会建仓),或把工作区接进 HTTP 装配。`
        : bootstrapError !== null
          ? `建工作区时抛出异常,工作区根目录 ${workspaceRoot} 仍不存在:${bootstrapError}`
          : `ensureWorkspace 跑完了,但工作区根目录 ${workspaceRoot} 仍然不存在 —— 目录没建出来。`;
    return { id, row: getProjectRow(db, id), createdOrg, workspaceBootstrapped, workspaceProblem };
  }

  app.post("/api/projects", async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      name?: unknown; client?: unknown; goal?: unknown; criteria?: unknown;
    } | null;
    if (body === null) return c.json(err("invalid_body", "请求体不是合法 JSON").body, 400);
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const goal = typeof body.goal === "string" ? body.goal.trim() : "";
    // 验收判据(2026-11-15,结构化):HTTP 立项不强制(网页表的演进另批),
    // 缺省把 goal 整体作为单条判据 —— 空判据比没有判据更糟(伪结构)。
    const criteria: string[] = Array.isArray(body.criteria)
      ? body.criteria.filter((x: unknown): x is string => typeof x === "string" && x.trim() !== "").map((x: string) => x.trim())
      : goal !== "" ? [goal] : [];
    if (goal === "") {
      // 立项而不写目标 = 下游所有人都会做出一堆自感觉良好但甲方不要的东西。
      // 这不是格式校验,是设计 1 §1「收敛诉求」那条规矩的接口面落点。
      return c.json(err("invalid_args", "goal 不能为空 —— 立项必须说清做成什么样算成").body, 400);
    }

    const r = createProjectRecord({
      name,
      client: typeof body.client === "string" && body.client.trim() !== "" ? body.client.trim() : "(未指定)",
      goal,
      criteria,
    });
    if (r.row === null) return c.json(err("internal", "项目刚建好却读不到", 500).body, 500);
    return c.json(
      {
        project: toProjectSummary(db, r.row),
        createdOrg: r.createdOrg,
        // ⚠️ `true` = 工作区根目录**真的在盘上**(不是「调用过了」)。
        // `false` 的项目**永远跑不起来**,所以它必须能从响应里看出来,而不是等到
        // 某次 `session_failed` 才发现 —— 同时 `workspaceProblem` 说明为什么。
        workspaceBootstrapped: r.workspaceBootstrapped,
        ...(r.workspaceProblem !== null ? { workspaceProblem: r.workspaceProblem } : {}),
      },
      201,
    );
  });

  // ── 职责(039,2026-11-27)────────────────────────────────────────
  //
  // 一条职责 = 一个长期项目(工作间)+ 一条职责记录。**职责只有人能建、能改**
  // (这一组端点就是它的全部写面):设一条职责 = 预先授权这个职责范围内的活
  // 自动开工,而预先授权必须出自甲方本人,不能由某个模型替他做。
  // 模型那一侧只写「每一轮的功课与自省」(工具 `duty_run_open` / `duty_run_close`)。

  app.get("/api/duties", (c) => {
    const duties: DutyView[] = [];
    for (const d of listDuties(db)) {
      const view = toDutyView(db, d);
      // 工作间项目那一行不在的职责读不出来(`toDutyView` 不编状态)—— 跳过,
      // 不让一行坏数据把整张列表变成 500。
      if (view !== null) duties.push(view);
    }
    return c.json({ duties });
  });

  app.post("/api/duties", async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      name?: unknown; goal?: unknown; boundaries?: unknown;
      cadence?: unknown; formal?: unknown; startPaused?: unknown;
    } | null;
    if (body === null) return c.json(err("invalid_body", "请求体不是合法 JSON").body, 400);
    // **先校验,后落库**:任何一项不合法时一个字节都不写(建到一半的职责项目
    // 是一个永远没人开工的空项目)。
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (name === "") return c.json(err("invalid_args", "名称不能为空").body, 400);
    const goal = typeof body.goal === "string" ? body.goal.trim() : "";
    if (goal === "") {
      return c.json(err("invalid_args", "目标不能为空 —— 说清什么算做好了").body, 400);
    }
    const cadence = validateCadence(body.cadence);
    if (!cadence.ok) return c.json(err("invalid_args", cadence.message).body, 400);
    const boundaries = typeof body.boundaries === "string" ? body.boundaries.trim() : "";
    const startPaused = body.startPaused === true;

    const at = deps.now();
    const r = createProjectRecord({
      name, client: DUTY_PROJECT_CLIENT, goal,
      // 职责项目没有另写判据的入口:目标整体作为单条判据(与 HTTP 立项同一个缺省)。
      criteria: [goal],
    });
    const id = deps.newId("du");
    insertDuty(db, {
      id, projectId: r.id, name, goal, boundaries,
      cadence: cadence.cadence, formal: body.formal === true,
      status: startPaused ? "paused" : "active",
      // 第一轮排在 `at` 之后最近的那个排定点:今天的点已经过了就是明天 ——
      // **不**因为「建的时候已经过了今天的点」而立刻开工(那是「现在做一次」按钮的事)。
      nextDueAt: startPaused ? null : nextDueAt(cadence.cadence, at),
      lastRunAt: null, createdAt: at, updatedAt: at,
    });
    // 「先建着、暂不启用」:职责与工作间项目一起停在 paused(与 PUT 的暂停同一个语义)。
    if (startPaused) updateProject(db, r.id, { status: "paused" });
    const duty = getDuty(db, id);
    const view = duty === null ? null : toDutyView(db, duty);
    if (view === null) return c.json(err("internal", "职责刚建好却读不到它的工作间", 500).body, 500);
    return c.json(
      {
        duty: view,
        // 与 `POST /api/projects` 同一组字段、同一个理由:工作区没建出来的项目永远跑不起来。
        workspaceBootstrapped: r.workspaceBootstrapped,
        ...(r.workspaceProblem !== null ? { workspaceProblem: r.workspaceProblem } : {}),
      },
      201,
    );
  });

  app.put("/api/duties/:id", async (c) => {
    const duty = getDuty(db, c.req.param("id"));
    if (duty === null) return c.json(err("not_found", "职责不存在", 404).body, 404);
    const body = (await c.req.json().catch(() => null)) as {
      name?: unknown; goal?: unknown; boundaries?: unknown;
      cadence?: unknown; formal?: unknown; status?: unknown;
    } | null;
    if (body === null) return c.json(err("invalid_body", "请求体不是合法 JSON").body, 400);

    // ── 先校验 ──
    const fields: DutyUpdate = {};
    if (body.name !== undefined) {
      const name = typeof body.name === "string" ? body.name.trim() : "";
      if (name === "") return c.json(err("invalid_args", "名称不能为空").body, 400);
      fields.name = name;
    }
    if (body.goal !== undefined) {
      const goal = typeof body.goal === "string" ? body.goal.trim() : "";
      if (goal === "") return c.json(err("invalid_args", "目标不能为空 —— 说清什么算做好了").body, 400);
      fields.goal = goal;
    }
    if (body.boundaries !== undefined) {
      fields.boundaries = typeof body.boundaries === "string" ? body.boundaries.trim() : "";
    }
    let cadence: DutyUpdate["cadence"];
    if (body.cadence !== undefined) {
      const checked = validateCadence(body.cadence);
      if (!checked.ok) return c.json(err("invalid_args", checked.message).body, 400);
      cadence = checked.cadence;
      fields.cadence = checked.cadence;
    }
    if (body.formal !== undefined) {
      if (typeof body.formal !== "boolean") {
        return c.json(err("invalid_args", "产出形态(formal)只能是 true / false").body, 400);
      }
      fields.formal = body.formal;
    }
    let projectStatus: "active" | "paused" | undefined;
    if (body.status !== undefined) {
      if (body.status !== "active" && body.status !== "paused") {
        return c.json(err("invalid_args", "状态只能是 active 或 paused").body, 400);
      }
      if (body.status !== duty.status) {
        const project = getProjectRow(db, duty.projectId);
        if (project === null) return c.json(err("not_found", "职责的工作间项目不存在", 404).body, 404);
        if (isTerminalProjectStatus(project.status)) {
          return c.json(err(
            "conflict",
            `这个职责的工作间项目已经收口(${project.status}),不能再启用;需要的话另建一条职责`,
            409,
          ).body, 409);
        }
        fields.status = body.status;
        // **启用 / 暂停职责 ⇔ 工作间项目 active / paused**:一个开关管两边。
        // 项目一 paused,项目内的工具面与排空一起停 —— 「暂停职责」就是字面意思。
        projectStatus = body.status === "active" ? "active" : "paused";
      }
    }

    // ── 后落库(一个事务:职责行与项目行要么都改、要么都不改)──
    const at = deps.now();
    db.transaction(() => {
      if (projectStatus !== undefined) updateProject(db, duty.projectId, { status: projectStatus });
      // 节奏改了、或者刚从暂停恢复 ⇒ 从此刻重新排下一次;暂停 ⇒ 清空排定。
      const willBeActive = (fields.status ?? duty.status) === "active";
      if (!willBeActive) fields.nextDueAt = null;
      else if (cadence !== undefined || fields.status === "active") fields.nextDueAt = nextDueAt(cadence ?? duty.cadence, at);
      updateDuty(db, duty.id, fields, at);
    })();
    const after = getDuty(db, duty.id);
    const view = after === null ? null : toDutyView(db, after);
    return view === null
      ? c.json(err("internal", "职责刚改好却读不到", 500).body, 500)
      : c.json({ duty: view });
  });

  /**
   * 「现在做一次」:把下一次排定改成此刻,排空器下一趟(≤10s)就开工。
   *
   * 三种拒收都是**状态冲突**(409),不是参数错:已暂停(先启用)、工作间项目不在进行中
   * (被暂停 / 已收口)、上一轮还没收工(同一职责同时只有一轮)。
   */
  app.post("/api/duties/:id/run-now", (c) => {
    const duty = getDuty(db, c.req.param("id"));
    if (duty === null) return c.json(err("not_found", "职责不存在", 404).body, 404);
    if (duty.status !== "active") {
      return c.json(err("conflict", "这条职责已暂停 —— 先启用,再让它现在做一次", 409).body, 409);
    }
    const project = getProjectRow(db, duty.projectId);
    if (project === null || project.status !== "active") {
      return c.json(err(
        "conflict",
        `这个职责的工作间项目此刻不在进行中(${project?.status ?? "不存在"}),开了工也没有人能动手`,
        409,
      ).body, 409);
    }
    if (openDutyRunOf(db, duty.id) !== null) {
      return c.json(err("conflict", "上一轮还没收工 —— 等它收工再排下一轮(同一职责同时只有一轮)", 409).body, 409);
    }
    const at = deps.now();
    updateDuty(db, duty.id, { nextDueAt: at }, at);
    const after = getDuty(db, duty.id);
    const view = after === null ? null : toDutyView(db, after);
    return view === null
      ? c.json(err("internal", "职责刚改好却读不到", 500).body, 500)
      : c.json({ duty: view });
  });

  app.get("/api/projects/:id", (c) => {
    const row = getProjectRow(db, c.req.param("id"));
    if (row === null) return c.json(err("not_found", "项目不存在", 404).body, 404);
    const detail = toProjectDetail(db, row);
    return detail === null
      ? c.json(err("internal", "项目详情装配失败", 500).body, 500)
      : c.json({ project: detail });
  });

  app.get("/api/projects/:id/works", (c) => {
    const row = getProjectRow(db, c.req.param("id"));
    if (row === null) return c.json(err("not_found", "项目不存在", 404).body, 404);
    const detail = toProjectDetail(db, row);
    return c.json({ works: detail?.works ?? [] });
  });

  /**
   * **项目工作区 · 只读观测面**(设计 `docs/DESIGN-WORKSPACE.md` §4.4)。
   *
   * 三块事实一次端出来:盘上有什么(`scanWorkspace` 的 entries)、索引引用了什么
   * (`artifactBodyPaths` 直接查 `body_path` —— 027 起这一列一定在),以及
   * 两边的不一致(`missing` 逐条 stat 算出 / `orphanFile`)。
   *
   * ⚠️ **`root` 与 `sessionCwd()` 无关。** `sessionCwd` 现在**无条件**按项目
   * (`<工作根>/projects/<projectId>`,`--isolate-project-cwd` 那个开关已整个删掉),
   * 而这条读面问的是「这个项目的目录里有什么」—— 两者今天指向同一个路径,但
   * **判据不同**(一个是「会话在哪建」、一个是「观测面看哪里」),所以这里走
   * `projectWorkspaceRoot` 而不是去复用会话那一个。
   * (目录该由**立项**建:`POST /api/projects` 与 `project_open` 都调
   *  `deps.ensureWorkspace` —— 两个入口造出两种项目是要消灭的分叉。)
   *
   * ⚠️ **它不建目录**(`sessionCwd` 会 `mkdirSync`)。一个 GET 不该在盘上留东西
   * —— 目录不存在是**读不到**,由 `runtime: "unavailable"` 如实承载,而不是回一个
   * 空目录列表。
   */
  app.get("/api/projects/:id/workspace", (c) => {
    const id = c.req.param("id");
    if (getProjectRow(db, id) === null) {
      return c.json(err("not_found", "项目不存在", 404).body, 404);
    }
    const root = projectWorkspaceRoot(deps.cwd, id);
    // 索引侧**直接查** `body_path`(migration 027 之后恒可用)。这里**不 stat**:
    // 「盘上有没有」由扫描逐条问盘,两件事各有一个判据。
    const index = artifactBodyPaths(db, id);
    const scan = scanWorkspace({ root, indexedPaths: index.map((p) => p.path) });
    return c.json({ workspace: toWorkspaceView({ projectId: id, root, scan, index }) });
  });

  app.get("/api/projects/:id/artifacts", (c) => {
    const id = c.req.param("id");
    if (getProjectRow(db, id) === null) return c.json(err("not_found", "项目不存在", 404).body, 404);
    const kind = c.req.query("kind");
    const status = c.req.query("status");
    const limitRaw = Number(c.req.query("limit"));
    const artifacts = listProjectArtifacts(db, id, {
      ...(kind !== undefined ? { kind: kind as never } : {}),
      ...(status !== undefined ? { status: status as never } : {}),
      ...(Number.isFinite(limitRaw) && limitRaw > 0 ? { limit: Math.min(limitRaw, 500) } : {}),
    });
    return c.json({ artifacts });
  });

  /**
   * 一个项目的**全部交付物**(041,2026-11-29)—— 「交付物」那一页的整份数据。
   *
   * 一份不多、一份不少:每份带它的飞书文档、交付线、全部裁决;计数由服务端算。
   * ⚠️ 飞书那一环没接线时按「开关关着」渲染(`docRequired` 恒 false)—— 那是
   * 「这个装配里没有这一环」,不是「飞书不通」。
   */
  app.get("/api/projects/:id/deliverables", (c) => {
    const row = getProjectRow(db, c.req.param("id"));
    if (row === null) return c.json(err("not_found", "项目不存在", 404).body, 404);
    return c.json({ deliverables: toProjectDeliverables(db, row, feishuOf(deps)) });
  });

  /**
   * 飞书文档的现状(041)—— 设置页那一节的数据。**先探一次再答**(带有效期与退避,
   * 所以不会每次刷新都去敲飞书):设置页说「已登录」得是刚核对过的。
   */
  app.get("/api/feishu/status", async (c) => {
    const port = deps.feishuDocs;
    if (port === undefined) {
      return c.json({
        feishu: {
          runtime: "unavailable", cliPath: null,
          health: UNKNOWN_FEISHU_HEALTH,
          requirePublish: settingsFeishu(deps)?.requirePublish ?? false,
          rootFolderToken: settingsFeishu(deps)?.rootFolderToken ?? "",
          rootFolderUrl: settingsFeishu(deps)?.rootFolderUrl ?? "",
        } satisfies FeishuStatusView,
      });
    }
    await port.probe();
    const s = port.status();
    return c.json({
      feishu: {
        runtime: s.runtime,
        cliPath: s.cliPath,
        health: {
          state: s.health.state, checkedAt: s.health.checkedAt, problem: s.health.problem,
          retryAt: s.health.retryAt, userName: s.health.userName,
        },
        requirePublish: s.policy.requirePublish,
        rootFolderToken: s.policy.rootFolderToken,
        rootFolderUrl: settingsFeishu(deps)?.rootFolderUrl ?? "",
      } satisfies FeishuStatusView,
    });
  });

  app.get("/api/projects/:id/messages", (c) => {
    const id = c.req.param("id");
    if (getProjectRow(db, id) === null) return c.json(err("not_found", "项目不存在", 404).body, 404);
    // ⚠️ `?sessionId=` —— 对话页**必须**传(migration 024):一个项目下面有多条
    // 对话线,不传就是**归并**(把所有的线混成一条),那在 1:1 的年代是对的。
    // ⚠️ 传了但那条线**不属于这个项目** ⇒ 404 而不是空列表 —— 空列表在界面上
    // 与「这条线还没有消息」**长得一模一样**(7-N:见不到的现场等于没有现场)。
    const sid = c.req.query("sessionId");
    if (sid !== undefined && getSession(db, sid)?.projectId !== id) {
      return c.json(err("not_found", `对话 ${sid} 不属于项目 ${id}`, 404).body, 404);
    }
    return c.json({ projectId: id, messages: listProjectMessages(db, id, 200, sid) });
  });

  /**
   * **这个项目下面有哪几条对话线**(migration 024)。
   *
   * ⚠️ 对话页的「我在看哪条线」是**单指针**,而项目底下现在可以有多条 ——
   * 所以前端必须有地方知道「有哪些」。`kind='project'` 那条排在最前(043 之前写作
   * `main`):它是排空器
   * 触发的回合落的地方(待办是项目级的),也是不指定时的默认落点。
   */
  /**
   * **左栏二级目录的数据源**:一次取齐**所有项目**的对话线,按项目分组由前端做。
   *
   * ⚠️ 为什么不逐个项目问 `GET /api/projects/:id/sessions`:左栏在**所有路由**下
   * 都挂着,那个 N+1 会一直付 —— 而项目数与线数都随使用增长。
   *
   * ⚠️ **不含接待会话**(它是 `project_id IS NULL`,而接待在左栏里是独立入口)。
   * ⚠️ 这里**不** `ensureSession`:那是 `GET /api/projects/:id/sessions` 的语义
   * —— 「至少有主对话这一条」是那条端点的责任(前端拿它决定看哪条线)。本端点
   * 是纯读面:一个**还没说过一句话**的项目在左栏里该显示成「0 条线」,而不是
   * 因为被读了一次就凭空多出一条主对话。
   */
  app.get("/api/sessions", (c) => {
    // 先按项目分组,**再**逐组过摘要函数 —— 次序(主对话在前)在组内定,
    // 而分组依据只存在于 `SessionRow` 上,摘要行里没有 `projectId` 这一列。
    const owner = new Map<string, string>();
    const byProject = new Map<string, SessionRow[]>();
    for (const s of listAllSessions(db)) {
      // `listAllSessions` 已过滤 `project_id IS NULL` —— 这里点破的是**类型**
      // 仍然可空(SQL 的 WHERE 不进类型),不是重复过滤。
      if (s.projectId === null) continue;
      owner.set(s.id, s.projectId);
      const bucket = byProject.get(s.projectId);
      if (bucket === undefined) byProject.set(s.projectId, [s]);
      else bucket.push(s);
    }
    const sessions: SessionIndexEntry[] = [];
    for (const rows of byProject.values()) {
      for (const s of sessionSummariesOf(db, rows)) {
        const projectId = owner.get(s.id);
        if (projectId === undefined) continue;
        sessions.push({ ...s, projectId });
      }
    }
    return c.json({ sessions });
  });

  app.get("/api/projects/:id/sessions", (c) => {
    const id = c.req.param("id");
    if (getProjectRow(db, id) === null) return c.json(err("not_found", "项目不存在", 404).body, 404);
    // ⚠️ **保证项目对话存在**(`ensureMainSession` 的语义,幂等、按 `kind` 认)。不做这一步,
    // 一个**刚立项、还没说过一句话**的项目会返回空列表 —— 而前端的对话页正是靠
    // 这个列表决定「我在看哪条线」的,空列表 ⇒ 没有线可看 ⇒ **既没有历史也
    // 发不出消息**(那条项目看上去像坏了)。
    //
    // 为什么一个 GET 会有副作用:`ensureMainSession` **本来就**是幂等的惰性建对话,
    // 而它的返回值在旧路径里是**必然有**的(前端从不问「有哪些会话」)。
    // 现在前端问了,就得有人回答「至少有项目对话这一条」。
    // ⚠️ 批 3 之前这里是 `ensureSession(…, "client")` —— 取**最新的交付线**(没有就取
    // 最新的内部线),项目里一旦有交付对话,「保证存在」的就不再是项目对话那条。
    ensureMainSession(db, id, deps.now(), deps.newId);
    const rows = listSessions(db, id)
      .map((s) => {
        const last = listSessionMessages(db, s.id, 1);
        const lastAt = last.length > 0 ? last[0]!.createdAt : s.createdAt;
        // ⚠️ **交付会话的名字来自它交付的那份工件**(`handover` 开出来的那条)。
        //
        // 真机实测:一个跑完的项目底下有 **8 条**会话 —— 7 场交付各一条 + 1 条
        // 项目内部会话(C4 的设计:交付一条线,不让「哪条对话是哪场交付开的」
        // 变成猜的)。024 之后它们都叫 `main` 且没有 title,于是页签上会是
        // **8 个一模一样的「主对话」** —— 那不是信息,是噪音。
        //
        // 这里**不重写库里的 title**,只在读面兜底:工件的标题是**真数据**
        // (不是编的),而存量行改写 title 属于「为了好看去改事实」。
        const deliverable = s.deliverableArtifactId === null
          ? null
          : getArtifact(db, s.deliverableArtifactId);
        return {
          id: s.id,
          kind: s.kind,
          title: s.title ?? deliverable?.title ?? null,
          channel: s.channel,
          deliverableArtifactId: s.deliverableArtifactId,
          createdAt: s.createdAt,
          lastMessageAt: lastAt,
        };
      })
      // 主对话在前,其余按最近活跃度
      .sort((a, b) =>
        (a.kind === "project" ? 0 : 1) - (b.kind === "project" ? 0 : 1) || b.lastMessageAt - a.lastMessageAt,
      );
    return c.json({ projectId: id, sessions: rows });
  });

  /**
   * **另开一条对话线**。
   *
   * ⚠️ **谁起名由调用点决定,但平台不猜**:不传 `title` 就是 `null`,读面显示
   * 「对话」—— 编一个「对话 2」出来会让人以为甲方真的这么叫过。
   *
   * ⚠️ 开线是**可逆**的(没有「删线」之前它只增不减),所以这里没有确认门;
   * 而**关项目**不可逆,那一条才需要确认(见 `project_close`)。
   */
  app.post("/api/projects/:id/sessions", async (c) => {
    const id = c.req.param("id");
    if (getProjectRow(db, id) === null) return c.json(err("not_found", "项目不存在", 404).body, 404);
    let body: { title?: unknown } = {};
    try {
      body = (await c.req.json()) as { title?: unknown };
    } catch {
      body = {};
    }
    // ⚠️ **query 也认**(两种传法都试过,body 优先)。写这一行是因为**实测踩过**:
    // 前端 `createProjectSession` 当时把 title 放在 query 上,而这里只读 body ——
    // 开出来的线**永远没有名字**,而界面上它看起来只是「没起名」,不像接线断了。
    // 两种都收的成本是一行,而漏一种的代价是「功能看起来正常、实际不工作」。
    const qTitle = c.req.query("title");
    if (body.title === undefined && qTitle !== undefined) body.title = qTitle;
    if (body.title !== undefined && typeof body.title !== "string") {
      return c.json(err("invalid_args", "title 必须是字符串", 400).body, 400);
    }
    const title = typeof body.title === "string" && body.title.trim() !== ""
      ? body.title.trim()
      : null;
    const sid = deps.newId("s");
    insertSession(db, {
      id: sid,
      projectId: id,
      createdAt: deps.now(),
      // ⚠️ **`channel` 用 `internal`,不是 `client`** —— 与 `ensureSession` 的
      // 惰性建会话同一条纪律:甲方通道的会话只由平台在 `handover` 成功后开。
      // 在这里造一条 `client` 会话,会让「哪条对话是哪场交付开的」重新变成猜的。
      channel: "internal",
      // ⚠️ 043 之后「甲方另开的线」就是一条 `open` 对话(挂着这个项目)—— 与迁移给存量线
      // 做的是同一条判据。这个端点在批 4 退役(「另开一条」由新对话取代)。
      kind: "open",
      title,
    });
    return c.json({ sessionId: sid, projectId: id, kind: "open", title }, 201);
  });

  /**
   * 「谁产生了什么对话」—— 成员页的清单(设计 1 §2.10 / §2.12 的 A3)。
   *
   * ⚠️ **为什么不能让客户端拿 `/messages` 自己分组**:那条读函数是
   * `listProjectMessages`(`views.ts`),它**没有** agent 谓词,而每条会话取的是
   * `ORDER BY created_at LIMIT n` 的**最早** n 条、最后再 `slice(-n)` ——
   * 于是「消息多的项目」会**静默少数**:界面上显示「业务经理 3 条」而库里是 30 条,
   * 两边都长得一样正常。条数只能由 SQL `GROUP BY agent_id` 给出。
   */
  app.get("/api/projects/:id/member-conversations", (c) => {
    const id = c.req.param("id");
    if (getProjectRow(db, id) === null) return c.json(err("not_found", "项目不存在", 404).body, 404);
    const raw = Number(c.req.query("limit"));
    const limit = Number.isFinite(raw) && raw > 0
      ? Math.min(Math.floor(raw), MEMBER_GROUP_LIMIT_MAX)
      : MEMBER_GROUP_LIMIT;
    return c.json(memberConversations(db, id, limit));
  });

  /**
   * 「**某一个成员具体说了什么**」—— 成员页的**全文**读面。
   *
   * ⚠️ **与上面那条 `/member-conversations` 的分工**:那条答「谁说过话、各几条」
   * (清单,每组一页摘要);这条答「**某个人说了什么**」(逐条对话线 + 全文)。
   * 用户要看的是后者 —— 每条 90 字的摘要不是「对话内容」。
   *
   * `?sessionId=` 选哪条线(不传 = 第一条,主对话优先);`?limit=` 调窗口。
   * 选了**他真没有消息的线**时端点不报错 —— 那个 id 对他没意义,端点会退回
   * 第一条线并在 `sessionId` 里说清它选了哪条(界面照着显示,不静默换一个)。
   *
   * ── 坐标与答案的分界(2026-11-13)─────────────────────────────────
   *
   * **404 只给「地址指向空气」**:项目不存在 / agent 这行根本没有。
   * 「**他是成员,但一条发言都没有**」(项目里只有甲方与别的角色说过话、
   * 交付线上只有别人的记录)是**一个真实的答案**,照常 200 + 空的
   * `lines` / `messages` —— 把它报成 404,成员页会把它渲染成「读不到」
   * 的红块,而那是在把「他还没说过话」说成「这一次请求失败了」。
   * (空与读不到的分界与 `/api/intake/messages` 同一条纪律。)
   */
  app.get("/api/projects/:id/agents/:agentId/conversations", (c) => {
    const id = c.req.param("id");
    if (getProjectRow(db, id) === null) return c.json(err("not_found", "项目不存在", 404).body, 404);
    // ⚠️ **agent 坐标必须真实存在** —— `agents` 表里没有这一行,这个地址就是
    // 指向空气的;200 + 空列表会把「查无此人」伪装成「他还没说过话」(两者
    // 在读面上长得一样,但一个是地址错了,一个是真话)。错误必须是**这份
    // JSON 封套**:前端的通用兜底(`HTTP 404 Not Found`)只在响应体不是
    // 协议形状时出现 —— 那正是「路都不存在」的形状,不该由坐标错触发了。
    const agentId = c.req.param("agentId");
    if (getAgent(db, agentId) === null) {
      return c.json(err("not_found", `成员 ${agentId} 不存在`, 404).body, 404);
    }
    const raw = Number(c.req.query("limit"));
    const limit = Number.isFinite(raw) && raw > 0
      ? Math.min(Math.floor(raw), AGENT_CONVERSATION_LIMIT_MAX)
      : AGENT_CONVERSATION_LIMIT;
    const sessionId = c.req.query("sessionId");
    return c.json(
      agentConversations(db, id, agentId, sessionId ?? null, limit),
    );
  });

  /**
   * 「**某一个成员做了什么**」—— 成员页的执行轨迹读面(migration 035)。
   *
   * 与上一条 `/conversations` 的分工:那条是「他说了什么」(全文),这条是
   * 「他做了什么」(工具调用 / provider 故障 / 回合级标记,按回合分组)。
   *
   * 404 的语义与 `/conversations` 同一条:只给「地址指向空气」(项目或成员
   * 不存在);「他是成员、但一个留下过轨迹的回合都没有」是合法答案,
   * 200 + 空 `turns` —— 空与读不到不是一回事。
   */
  app.get("/api/projects/:id/agents/:agentId/turn-events", (c) => {
    const id = c.req.param("id");
    if (getProjectRow(db, id) === null) return c.json(err("not_found", "项目不存在", 404).body, 404);
    const agentId = c.req.param("agentId");
    if (getAgent(db, agentId) === null) {
      return c.json(err("not_found", `成员 ${agentId} 不存在`, 404).body, 404);
    }
    const raw = Number(c.req.query("limit"));
    const limit = Number.isFinite(raw) && raw > 0
      ? Math.min(Math.floor(raw), AGENT_TURNS_LIMIT_MAX)
      : AGENT_TURNS_LIMIT_DEFAULT;
    return c.json(agentTurnEvents(db, id, agentId, limit));
  });

  // ── 接待会话(第一个项目之前)──────────────────────────────────
  //
  // 与 `/api/projects/:id/messages` **同一个读函数**,只是 projectId 传 null。
  // 接待会话没有项目可挂,所以它不能走上面那条带 :id 的路由;但它也不是
  // 「对话可以脱离项目独立存在」的翻案 —— 全局只有一条接待会话,项目一立起来
  // 它就结束(消息迁进新项目)。
  //
  // 没有接待会话时返回空列表而不是 404:那正是「还没聊过」的如实回答,
  // 而 404 会让前端把首屏显示成一次错误。
  app.get("/api/intake/messages", (c) =>
    c.json({ projectId: null, messages: listProjectMessages(db, null) }),
  );

  // ── 用量(回合烧了多少 token;migration 018 的 turn_usage)────────
  //
  // 两条端点,**同一个读函数**:项目 (`:id`) 与接待会话 (`null`)。
  // ⚠️ 接待会话那一条不是对称强迫症 —— 它是**产品里第一个花钱的回合**
  // (新用户第一次与业务经理说话)。只写不读等于「数据在手边却没有读者」,
  // 而那正是 018 文件头记着的那类缺陷。
  //
  // 没有接待会话时返回全零视图而不是 404(与 `/intake/messages` 同一条理由:
  // 404 会让首屏显示成一次错误,而「还没花过钱」是一个正常的答案)。
  app.get("/api/projects/:id/usage", (c) => {
    const id = c.req.param("id");
    if (getProjectRow(db, id) === null) {
      return c.json(err("not_found", "项目不存在", 404).body, 404);
    }
    return c.json({ usage: usageView(id, c.req.query("days"), c.req.query("limit")) });
  });

  app.get("/api/intake/usage", (c) =>
    c.json({ usage: usageView(null, c.req.query("days"), c.req.query("limit")) }),
  );

  app.get("/api/projects/:id/asks", (c) => {
    const id = c.req.param("id");
    if (getProjectRow(db, id) === null) return c.json(err("not_found", "项目不存在", 404).body, 404);
    return c.json({ asks: listProjectAsks(db, id) });
  });

  app.get("/api/projects/:id/blockers", (c) => {
    const id = c.req.param("id");
    if (getProjectRow(db, id) === null) return c.json(err("not_found", "项目不存在", 404).body, 404);
    return c.json({ blockers: listProjectBlockers(db, id) });
  });

  app.get("/api/projects/:id/changes", (c) => {
    const id = c.req.param("id");
    if (getProjectRow(db, id) === null) return c.json(err("not_found", "项目不存在", 404).body, 404);
    return c.json({ changes: listProjectChanges(db, id) });
  });

  app.get("/api/projects/:id/members", (c) => {
    const id = c.req.param("id");
    if (getProjectRow(db, id) === null) return c.json(err("not_found", "项目不存在", 404).body, 404);
    return c.json({ members: listProjectMembers(db, id) });
  });

  /**
   * 「**此刻**在做什么」—— 成员页的「正在做什么」区 + 工件页 DAG 的在跑标记。
   *
   * ── 为什么它是新的一条端点,而不是并进 `/members` ──────────────────
   *
   * 两个读者、两种代价:`/members` 是**身份**(四个角色,几乎不变,缓存友好),
   * 这一条是**运行态**(每次都在变,而且它读宿主内存 ⇒ 天然不可缓存)。并在一起
   * 会让「谁是这个项目的成员」这个稳定问题的答案每次都被重新算一遍。
   *
   * ── 三个来源,以及「读不到」为什么不等于「没在跑」────────────────
   *
   * 库(工作项 / 最近消息 / 待办)+ 宿主内存(忙闩 / 定时器心跳)。`deps.live`
   * 缺失时(只挂 HTTP 的装配)读面返回 `runtime: "unavailable"`,`turn` 与
   * `dispatch.lastRunAgeMs` 为 `null` —— **它不是「空闲」**,前端必须分开显示。
   *
   * ⚠️ 它**不参与任何判定**:没有一条流水线规则读这个视图。判定只有一处
   * (`runtime/dispatcher.ts` 的 `collectTodos`),这里只是把它的结果端出来。
   */
  app.get("/api/projects/:id/live", (c) => {
    const row = getProjectRow(db, c.req.param("id"));
    if (row === null) return c.json(err("not_found", "项目不存在", 404).body, 404);
    const collect: LiveCollectOptions = deps.live?.collect ?? {};
    return c.json({ live: toProjectLiveView(db, row, deps.now(), liveRuntimeOf(), collect) });
  });

  /**
   * ⚠️ **过渡期的旧入口,批 4 删**(对话的运行态按对话读:`/api/conversations/:id/live`)。
   * 旧的接待流把所有没挂项目的对话并成一条,所以这里报的是**全部**没挂项目的对话里在跑的回合。
   *
   * 与 `/api/intake/messages` 同一条理由:**没有这样的对话时返回「读得到但没人跑」,
   * 不是 404** —— 404 会让前端把首屏显示成一次错误。
   */
  app.get("/api/intake/live", (c) =>
    c.json({ live: toIntakeLiveView(deps.now(), liveRuntimeOf()) }));

  // ── 工件 ──────────────────────────────────────────────────────

  app.get("/api/artifacts/:id", (c) => {
    const row = getArtifact(db, c.req.param("id"));
    if (row === null) return c.json(err("not_found", "工件不存在", 404).body, 404);
    // authorName 要**解析**,不能回 agent id —— 同一个工件,列表端点回
    // 「工程师」而详情端点回「wk」,前端只能照实显示一个不像名字的东西。
    // (这个 bug 是并行 subagent 逐字段比对两个端点时发现的。)
    return c.json({
      artifact: toArtifactView(db, row, (id) => getAgent(db, id)?.displayName ?? id),
    });
  });

  /**
   * **一件工件的正文**(设计 `docs/DESIGN-WORKSPACE.md` §4.2)。
   *
   * ── 为什么正文要单独一条端点 ──────────────────────────────────────
   *
   * 2026-10-08 起正文不住库:它是项目仓里的一份文件(`ArtifactRow.bodyPath` 只是
   * **落点**)。于是「列表」与「正文」天然分开 —— 列表不再顺手把每份正文都拉一遍,
   * 而正文**每次现读**,读出来的就是盘上此刻的内容。
   *
   * ── 三态(与 `ProjectLiveView.runtime` 同源:读不到不是空)──────────
   *
   *   · 工件不存在 → **404**(那才是「没有这件东西」);
   *   · 读到 → `runtime: "ok"` + 正文 + 真实字节数 + 真实 sha256;
   *   · 读不到(文件不在 HEAD / `?at=` 不可达 / 没接工作区端口)→
   *     `runtime: "unavailable"` + `problem`,**不是空正文、不是 404**。
   *
   * 回一个空字符串等于把一次读失败说成「这份工件本来就没有正文」,而两者的处置
   * 完全相反:前者要去看盘 / 换 `at=` 重试,后者什么都不用做。
   *
   * ── `sha256` 为什么必须是**盘上那份内容**的哈希 ────────────────────
   *
   * 索引里的 `body_sha256` 是**写入那一刻的快照**。人工改过文件之后两者不同 ——
   * 那正是要被看出来的东西(§3.4:下一次提交会用盘上的内容重建索引)。回快照 =
   * 把「索引说的」当成「盘上是的」,一次人工修改就此隐形。
   */
  app.get("/api/artifacts/:id/content", (c) => {
    const row = getArtifact(db, c.req.param("id"));
    if (row === null) return c.json(err("not_found", "工件不存在", 404).body, 404);

    const atRaw = c.req.query("at");
    const at = atRaw !== undefined && atRaw.trim() !== "" ? atRaw.trim() : null;
    const root = projectWorkspaceRoot(deps.cwd, row.projectId);

    const unavailable = (problem: string) => {
      const body: ArtifactContentView = {
        artifactId: row.id,
        path: row.bodyPath,
        at,
        runtime: "unavailable",
        problem,
        // 读不到就是确定的空 —— 而 `runtime` 才是判据:调用方拿到的内容只有在
        // `runtime === "ok"` 时才是事实(见契约里那句话)。
        content: "",
        bytes: 0,
        sha256: "",
        // ⚠️ 没读到东西 ⇒ **没有可比的两份**:`indexedSha256` 为 `null`、
        // `drifted` 为 `false`。让一次失败读带上索引值,一个只看
        // `sha256 !== indexedSha256` 的消费者会把它读成「人工改过文件」——
        // 那正是这个项目最忌的「把读不到说成别的事」。
        // 不变量:`indexedSha256 !== null` ⟺ 读的是 HEAD **且读到了**。
        indexedSha256: null,
        drifted: false,
      };
      return c.json(body);
    };

    const ws = deps.workspace;
    if (ws === undefined) {
      return unavailable(
        "本次装配没有接上工作区端口(HTTP 侧拿不到磁盘),所以读不到正文 —— " +
          "这不是「这份工件没有正文」。",
      );
    }

    const read =
      at === null
        ? ws.read({ root, path: row.bodyPath })
        : ws.show({ root, sha: at, path: row.bodyPath });
    if (!read.ok) {
      return unavailable(
        at === null
          ? `${read.problem}。正文落点是 ${row.bodyPath}(项目根相对)` +
            (row.commitSha !== null
              ? `;可以试 \`?at=${row.commitSha}\` 读引入它的那一版(索引记了 sha ⇒ 历史版本按 sha 可寻址)。`
              : ";索引里还没记下引入它的提交(commitSha 为 null),所以历史版本现在读不出来。")
          : `${read.problem}。这一版(at=${at})读不出来 —— 提交可能已不可达` +
            `(git reset --hard 之后只剩 reflog),或那个提交里没有 ${row.bodyPath}。`,
      );
    }

    const content = read.value;
    const sha256 = ws.sha256(content);
    const body: ArtifactContentView = {
      artifactId: row.id,
      path: row.bodyPath,
      at,
      runtime: "ok",
      problem: null,
      content,
      // 真实字节数,不是索引里的快照。
      bytes: Buffer.byteLength(content, "utf8"),
      // 盘上这份内容的 sha256(见上面那段:不许回索引快照)。
      sha256,
      // ⚠️ `at != null` 时给 `null`:读的是历史版本,拿 HEAD 的索引值去比它
      // 就是拿两份不同的东西比 —— 那时「漂移」这个概念不适用(见契约)。
      indexedSha256: at === null ? row.bodySha256 : null,
      // 判据是**两份 sha256 不同**(不是跟某个常量比),而且只在读 HEAD 时成立。
      // 这是「还没收口」而不是故障:项目仓是给人用的,手改之后索引旧了,
      // §3.4 的下一次 `commitWorkspace` 会重建索引把它收回一致。
      drifted: at === null && sha256 !== row.bodySha256,
    };
    return c.json(body);
  });

  /**
   * 代码服务交付物的**最近提交**(migration 026 / 设计 §3.2b · §3.2c)。
   *
   * ── 为什么它不是「交付物的一部分」,而是一条**现读**的边 ────────────
   *
   * 写进 `metadata_json` 的坐标是**交付那一刻**的事实(HEAD 是哪个提交)。
   * 而「这个仓库后来越改了什么」是**另一个问题**,它的答案是**现在**去盘上读 ——
   * 存进库就会过期,而过期的快照看起来与新鲜的一模一样。
   *
   * 读面按 `servicePath`(交付物边界)**过滤**:项目仓里还有平台写工件的提交,
   * 不过滤的话「这个服务改了什么」会混进一堆与它无关的提交。
   *
   * ── 四种如实,分界是**「盘读得到吗」**(都对应一种「屏幕上看不出」的错)──
   *
   *   · 工件不存在 → 404;工件不是 `code_service` → 400 并说明(不是回空列表);
   *   · 没接核对面 / 坐标缺 `repoPath` / 缺 `servicePath` / git 读不出来 →
   *     `runtime: "unavailable"` + `problem`(**读不到盘**),不是 `commits: []`;
   *   · 盘读得到,但**这版交付物的提交已不可达**(`git reset --hard` 之后只剩
   *     reflog)→ `runtime: "unreachable"` + `problem`(设计 §3.2c)。
   *     **不许回空列表,也不许假装正常** —— 「仓库里没有这个提交」与「这个提交被
   *     抹掉了」是两句不同的话,后者还要求一次 `git revert` 才能恢复现场;
   *   · 其余 → `runtime: "ok"` + 提交列表。
   *
   * ⚠️ **顺序是判据的一部分**:先读提交(证明盘读得到),再做可达性判断。
   * 反过来的话,仓库整个被移走时 `isReachable` 也会回 false,于是一次
   * 「读不到盘」会被报成「提交被抹掉了」—— 两句错话里更误导的那一句。
   */
  app.get("/api/artifacts/:id/commits", (c) => {
    const row = getArtifact(db, c.req.param("id"));
    if (row === null) return c.json(err("not_found", "工件不存在", 404).body, 404);
    if (row.deliverableType !== "code_service") {
      return c.json(
        err(
          "invalid_args",
          `工件 ${row.id} 的 deliverableType 是 ${row.deliverableType ?? "null"},不是 code_service —— ` +
            `只有代码服务交付物才有仓库提交可读。`,
        ).body,
        400,
      );
    }
    const limitRaw = Number(c.req.query("limit"));
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 100) : 20;
    const cs = deps.codeService;
    const view = toArtifactView(db, row, (id) => getAgent(db, id)?.displayName ?? id);
    const meta = view.codeService;
    /** 非 `ok` 的形状:`commits` 一律 `null`,由 `runtime` + `problem` 说话。 */
    const notOk = (runtime: "unavailable" | "unreachable", problem: string): RepoCommitsView => ({
      runtime,
      commits: null,
      head: meta?.headCommit ?? null,
      branch: meta?.branch ?? null,
      problem,
    });
    if (cs === undefined) {
      return c.json(notOk("unavailable", "本次装配没有接上代码服务核对面(HTTP 侧拿不到磁盘)"));
    }
    if (meta?.repoPath == null) {
      return c.json(notOk("unavailable", "这条交付物的坐标里没有 repoPath,读不到仓库"));
    }
    if (meta.servicePath == null) {
      return c.json(
        notOk(
          "unavailable",
          "这条交付物的坐标里没有 servicePath(交付物边界),所以读不出「这个服务改了什么」—— " +
            "按整个仓库读会把平台写工件的提交一起算进来。",
        ),
      );
    }
    const commits = cs.recentCommits({ repoPath: meta.repoPath, servicePath: meta.servicePath, limit });
    if (commits === null) {
      return c.json(
        notOk(
          "unavailable",
          `读不到仓库 ${meta.repoPath} 的提交(目录被移走 / 删掉,或 git 不可用)`,
        ),
      );
    }
    // 盘读得到 ⇒ 现在才轮到「这版交付物还在不在」。不可达 ≠ 读不到。
    if (meta.deliverableCommit !== null && !cs.isReachable({ repoPath: meta.repoPath, sha: meta.deliverableCommit })) {
      return c.json(
        notOk(
          "unreachable",
          `这版交付物的提交 ${meta.deliverableCommit} 在仓库里已经不可达(git reset --hard 之后只剩 reflog)` +
            ` —— 仓库本身读得到(${commits.length} 条提交),但「这版交付物是什么」已经不是能回答的问题。` +
            `回滚请用 git revert(设计 §3.2c),用 reset --hard 会把索引指着的那个提交抹掉。`,
        ),
      );
    }
    const ok: RepoCommitsView = {
      runtime: "ok",
      commits,
      head: meta.headCommit,
      branch: meta.branch,
    };
    return c.json(ok);
  });

  /** 界面里读源码的预览上限。超限如实说「不支持预览」,不截断 —— 截断的代码看起来是完整的代码。 */
  const FILE_PREVIEW_LIMIT_BYTES = 200 * 1024;

  /**
   * **交付时点的文件树**(v5,2026-11-20)—— 「工程师交的东西」从坐标卡走进
   * 可以逐文件看的树。两条与 `/commits` 同款的纪律:
   *   · 只有 `code_service` 交付物有树(否则 400,同款文案结构);
   *   · 读的是 `deliverableCommit`,不是 HEAD —— 平台每回合提交工件,
   *     按 HEAD 读树会让「交付的东西」随平台活动漂动。
   */
  app.get("/api/artifacts/:id/files", (c) => {
    const row = getArtifact(db, c.req.param("id"));
    if (row === null) return c.json(err("not_found", "工件不存在", 404).body, 404);
    if (row.deliverableType !== "code_service") {
      return c.json(
        err(
          "invalid_args",
          `工件 ${row.id} 的 deliverableType 是 ${row.deliverableType ?? "null"},不是 code_service —— ` +
            `只有代码服务交付物才有文件树可读。`,
        ).body,
        400,
      );
    }
    const cs = deps.codeService;
    const view = toArtifactView(db, row, (id) => getAgent(db, id)?.displayName ?? id);
    const meta = view.codeService;
    const notOk = (problem: string): CodeServiceFilesView => ({
      runtime: "unavailable",
      commit: meta?.deliverableCommit ?? null,
      files: null,
      problem,
    });
    if (cs === undefined) {
      return c.json(notOk("本次装配没有接上代码服务核对面(HTTP 侧拿不到磁盘)"));
    }
    if (meta?.repoPath == null || meta.servicePath == null || meta.deliverableCommit === null) {
      return c.json(notOk("这条交付物的坐标缺项(repoPath / servicePath / 交付版本),读不出文件树"));
    }
    if (!cs.isReachable({ repoPath: meta.repoPath, sha: meta.deliverableCommit })) {
      return c.json(
        notOk(
          `这版交付物的提交 ${meta.deliverableCommit} 在仓库里已经不可达(git reset --hard 之后只剩 reflog)` +
            ` —— 文件树读的是交付时点,那个时点已经不在了。回滚请用 git revert(设计 §3.2c)。`,
        ),
      );
    }
    const files = cs.listFilesAt({
      repoPath: meta.repoPath,
      servicePath: meta.servicePath,
      sha: meta.deliverableCommit,
    });
    if (files === null) {
      return c.json(notOk(`读不到仓库 ${meta.repoPath} 在 ${meta.deliverableCommit} 的文件树(目录被移走 / git 不可用)`));
    }
    const okView: CodeServiceFilesView = {
      runtime: "ok",
      commit: meta.deliverableCommit,
      files,
    };
    return c.json(okView);
  });

  /**
   * **交付时点的单个文件**(v5)—— 文件树的点击落点。
   * `path` 必须是服务目录内的相对路径(绝对路径 / `..` 在这里就拒;
   * 实现层 `readFileAt` 还会再拦一次拼接结果 —— 两道闸,因为这里是拼接点)。
   */
  app.get("/api/artifacts/:id/file", (c) => {
    const row = getArtifact(db, c.req.param("id"));
    if (row === null) return c.json(err("not_found", "工件不存在", 404).body, 404);
    if (row.deliverableType !== "code_service") {
      return c.json(
        err(
          "invalid_args",
          `工件 ${row.id} 的 deliverableType 是 ${row.deliverableType ?? "null"},不是 code_service —— ` +
            `只有代码服务交付物才有文件可读。`,
        ).body,
        400,
      );
    }
    const p = c.req.query("path") ?? "";
    if (p === "" || p.startsWith("/") || p.split("/").includes("..")) {
      return c.json(
        err("invalid_args", `path 必须是服务目录内的相对路径(收到「${p}」—— 绝对路径与 .. 不收)`).body,
        400,
      );
    }
    const cs = deps.codeService;
    const view = toArtifactView(db, row, (id) => getAgent(db, id)?.displayName ?? id);
    const meta = view.codeService;
    const notOk = (problem: string): CodeServiceFileView => ({
      runtime: "unavailable", path: p, content: null, bytes: null, problem,
    });
    if (cs === undefined) {
      return c.json(notOk("本次装配没有接上代码服务核对面(HTTP 侧拿不到磁盘)"));
    }
    if (meta?.repoPath == null || meta.servicePath == null || meta.deliverableCommit === null) {
      return c.json(notOk("这条交付物的坐标缺项,读不出文件内容"));
    }
    const r = cs.readFileAt({
      repoPath: meta.repoPath,
      servicePath: meta.servicePath,
      path: p,
      sha: meta.deliverableCommit,
    });
    if (r === null) {
      return c.json(notOk(`读不到 ${p}(不在这版交付物里,或 git 不可用)—— 这不是空文件,是读不到`));
    }
    if (r.bytes > FILE_PREVIEW_LIMIT_BYTES) {
      return c.json(
        notOk(
          `文件 ${r.bytes} 字节,超过预览上限(${FILE_PREVIEW_LIMIT_BYTES} 字节)—— ` +
            `**不截断**(半份代码看起来是完整的代码);要看全文请在项目仓里用 git 读。`,
        ),
      );
    }
    return c.json({ runtime: "ok", path: p, content: r.content, bytes: r.bytes } satisfies CodeServiceFileView);
  });

  /**
   * **甲方的验收裁决**(029,用户裁决 2026-10-08)。
   *
   * ── 为什么它是 HTTP 端点,而不是一个平台工具 ─────────────────────
   *
   * 「甲方收不收」**不是一个角色能做的事**。把它做成工具就意味着某个角色的
   * ceiling 里有它 —— 而那个角色是模型扮演的,于是「甲方验收」又会退化成
   * 「模型替甲方点头」(这正是这次改动要治的病:`status='accepted'` 从前就是
   * 申请人自己写的)。所以它**不在任何角色的 ceiling 里**,唯一的写入口在这里,
   * 与 `POST /api/client-questions/:id/answer` 同一条纪律。
   *
   * ── 四条拒收(每条都带可执行的处置,不是一句「参数不对」)────────
   *
   *   · 工件不存在 → 404;
   *   · 不是交付物 → 400(验收一份 evidence 是没有意义的);
   *   · 项目已收口 → 409:收口不可逆,之后再验收等于给一个已经生效的结论补签;
   *   · **还没交付给甲方** → 409:没收到货,谈不上验收。这一条是「待收货」
   *     这个词的机器表达 —— 也挡住了「甲方凭 id 给一份还没交出去的草稿盖章」。
   *
   * ── 追加式:可以改判 ────────────────────────────────────────────
   *
   * 不拒绝重复裁决(甲方今天说要改、作者返工后又说可以了)。每次写一行,
   * 读面取 `(created_at, seq)` 最新的那条 —— 改判留痕,与 021 的 `review_verdicts` 同。
   */
  app.post("/api/artifacts/:id/verdict", async (c) => {
    const body = (await c.req.json().catch(() => null)) as
      | { verdict?: unknown; note?: unknown }
      | null;
    if (body === null) return c.json(err("invalid_body", "请求体不是合法 JSON").body, 400);
    if (!isDeliveryVerdict(body.verdict)) {
      return c.json(
        err(
          "invalid_args",
          `verdict 只能是 ${DELIVERY_VERDICTS.join(" 或 ")}(收到「${String(body.verdict)}」)`,
        ).body,
        400,
      );
    }
    const rawNote = typeof body.note === "string" ? body.note.trim() : "";
    // 上界:这句话会**逐字**进返工任务正文(`renderRejectedPacket`),没有上界
    // 就是一条能把整个 context 吃掉的路。2000 字足够说清哪里不行。
    if (rawNote.length > 2000) {
      return c.json(
        err("invalid_args", `note 太长(${rawNote.length} 字,上界 2000)—— 说清哪里不行就够了`).body,
        400,
      );
    }
    const row = getArtifact(db, c.req.param("id"));
    if (row === null) return c.json(err("not_found", "工件不存在", 404).body, 404);
    if (row.kind !== "deliverable") {
      return c.json(
        err(
          "invalid_args",
          `工件 ${row.id} 的 kind 是 ${row.kind},不是 deliverable —— ` +
            `只有交付物才有「甲方验收」这件事。`,
        ).body,
        400,
      );
    }
    const project = getProjectRow(db, row.projectId);
    if (project === null) return c.json(err("not_found", "工件所属项目不存在", 404).body, 404);
    if (isTerminalProjectStatus(project.status)) {
      return c.json(
        err(
          "project_closed",
          `项目 ${project.id} 已经收口(${project.status})—— 收口不可逆,` +
            `之后再验收等于给一个已经生效的结论补签。要接着做,请让业务经理开下一个版本(project_open 的 parentProjectId)。`,
        ).body,
        409,
      );
    }
    const delivered = deliveredDeliverables(db, row.projectId)
      .some((d) => d.artifactId === row.id);
    if (!delivered) {
      return c.json(
        err(
          "not_delivered",
          `这份交付物还没有交付给你(平台里没有它的交付会话)—— ` +
            `「验收」的对象是**已经收到的货**;还没交出去的话,那是业务经理的 handover 回合的事。`,
        ).body,
        409,
      );
    }
    insertDeliveryVerdict(db, {
      projectId: row.projectId,
      artifactId: row.id,
      verdict: body.verdict,
      note: rawNote === "" ? null : rawNote,
      createdAt: deps.now(),
    });
    // 回包直接给**重新算出来**的收货进展(不让前端自己拼一个乐观值)。
    const view = toArtifactView(db, row, (id) => getAgent(db, id)?.displayName ?? id);
    return c.json({ ok: true, acceptance: view.acceptance });
  });

  // ── D3:甲方「确认开工」(2026-11-17)───────────────────────────────
  //
  // 项目经理拆解出的工作项 `confirmed_at` 为 NULL(migration 033)—— 派工门
  // (`execution.ts` 的 `checkRunnable` / `pendingWork.ts` 的 `myOpenWorks`)拒绝它们:
  // **确认之前一个 token 都不花**。甲方在对话页「计划」卡点「确认开工」⇒ 这条端点
  // 把当前所有未确认的工作项一次性写上确认时刻;排空器的下一次兜底轮询自然接手
  // (不在这里敲排空:固定定时器是既有兜底,「答复→resume_client 被定时器接走」同一条路)。
  // ⚠️ 确认的对象是**此刻的全部未确认项**;部分调整(「先不做第 2 项」)走既有对话,
  // 项目经理改完清单后新的工作项同样未确认,甲方再确认一次。
  app.post("/api/projects/:id/works/confirm", (c) => {
    const id = c.req.param("id");
    const project = getProjectRow(db, id);
    if (project === null) return c.json(err("not_found", "项目不存在", 404).body, 404);
    if (isTerminalProjectStatus(project.status)) {
      return c.json(
        err(
          "project_closed",
          `项目 ${id} 已经收口(${project.status})—— 没有可确认的工作项。`,
        ).body,
        409,
      );
    }
    const confirmed = confirmWorks(db, id, deps.now());
    return c.json({ ok: true, confirmed });
  });

  // ── D6:甲方对「收口提议」表态(2026-11-17)────────────────────────
  //
  // accept = 同意收口:写 `close_consented_at`(此后 `project_close(outcome:"done")`
  // 放行)**并**把这条 open 的收口提议答复成 decision 工件(复用答复路径 ——
  // 提议的表态与普通答复一样是库里的审计事实)。decline = 先不收:只答复,不写同意。
  // ⚠️ 表态的靶子是 `findOpenCloseProposal`(open 且 intent="close" 的提问工件):
  // 没有它就没有对象(404 如实说,不静默吞)。
  app.post("/api/projects/:id/close/consent", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { choice?: unknown } | null;
    if (body === null || (body.choice !== "accept" && body.choice !== "decline")) {
      return c.json(
        err("invalid_args", "choice 只能是 accept(同意收口)或 decline(先不收)").body,
        400,
      );
    }
    const id = c.req.param("id");
    const project = getProjectRow(db, id);
    if (project === null) return c.json(err("not_found", "项目不存在", 404).body, 404);
    if (isTerminalProjectStatus(project.status)) {
      return c.json(
        err("project_closed", `项目 ${id} 已经收口 —— 提议已无表态对象。`).body,
        409,
      );
    }
    const proposal = findOpenCloseProposal(db, id);
    if (proposal === null) {
      return c.json(
        err(
          "not_found",
          '没有待表态的收口提议 —— 业务经理还没有用 ask_client(intent:"close") 提议过收口。',
        ).body,
        404,
      );
    }
    const ws = deps.workspace;
    if (ws === undefined) {
      return c.json(
        err(
          "internal",
          "本次装配没有接上工作区 —— 表态要落一条 decision 工件,正文写不出去就等于没有表态。",
          500,
        ).body,
        500,
      );
    }
    const answer = body.choice === "accept" ? "同意收口" : "先不收";
    const r = resolveClientQuestion(db, proposal.id, answer, deps.now(), {
      newId: deps.newId,
      answeredByAgentId: "bm",
      workspace: ws,
      workspaceRoot: deps.cwd,
    });
    if (!r.ok) {
      const map: Record<string, [string, 400 | 404 | 409 | 500]> = {
        not_found: ["not_found", 404],
        not_a_question: ["not_a_question", 400],
        already_resolved: ["already_resolved", 409],
        content_write_failed: ["content_write_failed", 500],
      };
      const [code, status] = map[r.reason ?? "not_found"] ?? ["internal", 500];
      const base = "表态没能落成 decision 工件(没有生效)";
      const text = r.problem !== undefined ? `${base}:${r.problem}` : base;
      return c.json(err(code, text, status).body, status);
    }
    if (body.choice === "accept") {
      markCloseConsent(db, id, deps.now());
    }
    return c.json({
      ok: true,
      choice: body.choice,
      decisionArtifactId: r.decisionArtifactId,
    });
  });

  // ── 等甲方答的问题(全项目)────────────────────────────────────

  // 载荷形状就是 `listAllClientQuestions` 的返回值(含 `fromClosedProjects`)——
// 那条计数必须**一起**出去,前端才可能显示「为什么不在这队列里」,而不是静默少几条。
app.get("/api/client-questions", (c) => c.json(listAllClientQuestions(db)));

  app.post("/api/client-questions/:id/answer", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { answer?: unknown } | null;
    if (body === null) return c.json(err("invalid_body", "请求体不是合法 JSON").body, 400);
    const answer = typeof body.answer === "string" ? body.answer.trim() : "";
    if (answer === "") return c.json(err("invalid_args", "answer 不能为空").body, 400);

    // 答复由业务经理署名 —— 它是唯一与甲方对话的角色,用户答的话在语义上
    // 就是「业务经理记录下的甲方答复」。
    //
    // ⚠️ **答复要落一条 `decision` 工件,而工件正文住项目仓里的文件**(设计 §4.3,
    // 顺序:先文件后行)⇒ `resolveClientQuestion` 的 `workspace` 是**必填**。
    // 没有工作区就是**没有落点** —— 那只能让这次答复失败,而**不能**插一行指向
    // 不存在文件的记录(「有索引无内容」)。所以这里显式 500,不静默降级。
    const ws = deps.workspace;
    if (ws === undefined) {
      return c.json(
        err(
          "internal",
          "本次装配没有接上工作区(HTTP 侧拿不到磁盘)—— 答复要落一条 decision 工件," +
            "而正文写不出去,所以这次答复没有生效。",
          500,
        ).body,
        500,
      );
    }
    const r = resolveClientQuestion(db, c.req.param("id"), answer, deps.now(), {
      newId: deps.newId,
      answeredByAgentId: "bm",
      workspace: ws,
      // 工作根 = `deps.cwd`(与 workspace 路由的 `projectWorkspaceRoot(deps.cwd, id)`
      // 同一个根,见 `workspace/root.ts`)。
      workspaceRoot: deps.cwd,
    });
    if (!r.ok) {
      const map: Record<string, [string, 400 | 404 | 409 | 500]> = {
        not_found: ["not_found", 404],
        not_a_question: ["not_a_question", 400],
        already_resolved: ["already_resolved", 409],
        // 正文没写成就**没有** decision 行(先文件后行)。这是磁盘 / 装配的问题,
        // 不是「找不到这个问题」—— 用 500 + 把现场带出去,别让用户以为问题不存在。
        content_write_failed: ["content_write_failed", 500],
      };
      const [code, status] = map[r.reason ?? "not_found"] ?? ["internal", 500];
      const msg: Record<string, string> = {
        not_found: "问题不存在",
        not_a_question: "该工件不是一个对甲方的提问",
        already_resolved: "这个问题已经答过了",
        content_write_failed: "答复没能落成 decision 工件(正文写不到项目仓)",
      };
      const base = msg[r.reason ?? "not_found"] ?? "答复失败";
      // `content_write_failed` 带现场(哪条路径 / 为什么写不成)—— 照实透给用户。
      const text = r.problem !== undefined ? `${base}:${r.problem}` : base;
      return c.json(err(code, text, status).body, status);
    }
    return c.json({ ok: true, decisionArtifactId: r.decisionArtifactId });
  });

  // ── harness(只读)────────────────────────────────────────────

  app.get("/api/harness", (c) => c.json(buildHarnessView(db, deps.dataDir, deps.workspaceRoot)));

  // ── 重置(维护端点)────────────────────────────────────────────
  //
  // 按最新的设计实现:**清数据**,不是删文件。旧系统删 .db 文件是因为它的
  // kernel/storage/ws 生命周期纠缠在一起、关连接重开比清表更容易写对;
  // 新架构没有这个理由(仓储是纯函数,schema 由 migration 拥有)。
  // 所以这里不关连接、不重建宿主、WebSocket 不断。
  //
  // `confirm` 约定保留 —— 那是防误触,**不是兼容性**。
  app.post("/api/reset", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { confirm?: unknown } | null;
    if (body?.confirm !== "reset") {
      return c.json(
        err("confirmation_required", '需要确认:请求体传 {"confirm":"reset"}').body,
        400,
      );
    }
    const report = deps.reset();
    return c.json({ ok: true, cleared: report.cleared, totalRows: report.totalRows });
  });

  // ── harness 写面(7-O 的四条规矩见 harness/write.ts 文件头)──────

  app.put("/api/harness/units/:unitId", async (c) => {
    const unitId = c.req.param("unitId");
    const body = (await c.req.json().catch(() => null)) as { content?: unknown } | null;
    if (body === null || typeof body.content !== "string") {
      return c.json(err("invalid_args", "请求体需要 { content: string }").body, 400);
    }
    const r = writePromptUnit(deps.harnessDirs, unitId, body.content, deps.now());
    if (!r.ok) {
      const code = r.reason === "unknown_unit" ? "unknown_unit" : "write_failed";
      const status = r.reason === "unknown_unit" ? 404 : 500;
      return c.json(
        {
          error: {
            code,
            message: r.detail ?? "写入失败",
            // 让调用方知道合法 id 有哪些(而不是去猜)
            ...(r.reason === "unknown_unit" ? { validIds: promptUnitIds() } : {}),
          },
        },
        status,
      );
    }
    // 规矩③:返回的是**回读**到的正文
    // git 化(2026-11-15):写成功即整目录提交一发 —— 历史在 git 里,不在备份列表里
    const vcsRes = commitAll(pathJoin(deps.dataDir, "harness"), `prompt: 保存 ${unitId}`);
    if (!vcsRes.ok) {
      console.warn(`harness: git 提交失败(保存 ${unitId})—— 写入本身已生效:${vcsRes.detail ?? ""}`);
    }
    return c.json({
      ok: true,
      content: r.content,
      ...(r.backupPath !== undefined ? { backupPath: r.backupPath } : {}),
    });
  });

  app.post("/api/harness/units/:unitId/reset", async (c) => {
    const unitId = c.req.param("unitId");
    const body = (await c.req.json().catch(() => null)) as { confirm?: unknown } | null;
    if (body?.confirm !== "reset") {
      return c.json(err("confirmation_required", '需要确认:{"confirm":"reset"}').body, 400);
    }
    const r = resetPromptUnit(deps.harnessDirs, unitId, deps.now());
    if (!r.ok) {
      return c.json(
        { error: { code: r.reason ?? "reset_failed", message: r.detail ?? "恢复出厂失败" } },
        r.reason === "unknown_unit" ? 404 : 500,
      );
    }
    const vcsRes = commitAll(pathJoin(deps.dataDir, "harness"), `prompt: 恢复出厂 ${unitId}`);
    if (!vcsRes.ok) {
      console.warn(`harness: git 提交失败(恢复出厂 ${unitId})—— 恢复本身已生效:${vcsRes.detail ?? ""}`);
    }
    return c.json({ ok: true, content: r.content });
  });

  app.get("/api/harness/units/:unitId/backups", (c) =>
    c.json({ backups: listBackups(deps.dataDir, c.req.param("unitId")) }),
  );

  // ── 自己的仓库与经验库(040,2026-11-28)──────────────────────────
  //
  // 三个端点都是**人**的面:停用 / 恢复一条工具(踩刹车、松刹车)、看与删经验条目。
  // 没有对应的平台工具 —— 用户裁决「自己的 rag 和代码仓库不需要我放行」,所以这里
  // 没有任何「审批」;而「删除经验」只留给人(模型只能退休,不能删)。
  // 工具清单与仓库位置不单开端点:它们在 `GET /api/harness` 的 `roles[].own` 里
  // (成员页那张卡本来就取那一份,再开一个等于让它多一次请求)。
  /** 路由参数指向的角色有没有自己的仓库;有就给出它的 agent id(`null` ⇒ 404)。 */
  const ownRole = (raw: string): { role: ProjectRole; agentId: string } | null => {
    if (!isProjectRole(raw) || !ownsRepo(raw)) return null;
    const agent = listAgents(db).find((a) => a.role === raw);
    return agent === undefined ? null : { role: raw, agentId: agent.id };
  };
  const NO_OWN_REPO = err("not_found", "这个角色没有自己的仓库与经验库");

  // 仓库位置 + 工具清单 + 经验库计数。成员页那张卡的折叠块展开后自己取这一份
  // (整份 `GET /api/harness` 里也有同样的内容,但停用 / 恢复之后要重读 ——
  // 为那一个折叠块重取整份 harness 视图不划算)。
  app.get("/api/harness/own/:role", (c) => {
    const own = ownRole(c.req.param("role"));
    if (own === null) return c.json(NO_OWN_REPO.body, 404);
    return c.json({
      own: toOwnKitView(db, { agentId: own.agentId, role: own.role, workspaceRoot: deps.workspaceRoot }),
    });
  });

  app.get("/api/harness/own/:role/notes", (c) => {
    const own = ownRole(c.req.param("role"));
    if (own === null) return c.json(NO_OWN_REPO.body, 404);
    const q = (c.req.query("q") ?? "").trim();
    const limitRaw = Number(c.req.query("limit") ?? 20);
    const limit = Number.isFinite(limitRaw) ? limitRaw : 20;
    const built = q === "" ? undefined : buildMatchQuery(q);
    if (q !== "" && built === null) {
      return c.json(err("invalid_args", "检索词太短:中文至少 2 个字、英文至少 2 个字符").body, 400);
    }
    const match = built === null ? undefined : built;
    try {
      const notes = listAgentNotes(db, {
        agentId: own.agentId,
        limit,
        // `q` 为空 = 按时间倒序浏览;给了 = 按相关度。人读面连退休的一起列(看得见他退休了什么)。
        ...(match !== undefined ? { matchQuery: match } : {}),
        status: "all",
      }).map(toAgentNoteView);
      const counts = countAgentNotesByKind(db, own.agentId);
      return c.json({ notes, counts: { lesson: counts.lesson, research: counts.research } });
    } catch (e) {
      // 读不到就说读不到(500 + 原因),不回一个空数组 —— 「0 条」是另一件事。
      return c.json(err("internal", `经验库读不到:${e instanceof Error ? e.message : String(e)}`).body, 500);
    }
  });

  app.delete("/api/harness/own/:role/notes/:id", (c) => {
    const own = ownRole(c.req.param("role"));
    if (own === null) return c.json(NO_OWN_REPO.body, 404);
    const id = c.req.param("id");
    // 不是这个角色的条目与不存在的,得到同一种回答(不暴露存在性;与工具面同一道门)
    const n = getAgentNote(db, id);
    if (n === null || n.agentId !== own.agentId) {
      return c.json(err("not_found", `这个角色没有 noteId=${id} 这条经验`).body, 404);
    }
    deleteAgentNote(db, id);
    return c.json({ ok: true });
  });

  app.put("/api/harness/own/:role/tools/:name", async (c) => {
    const own = ownRole(c.req.param("role"));
    if (own === null) return c.json(NO_OWN_REPO.body, 404);
    const body = (await c.req.json().catch(() => null)) as { disabled?: unknown } | null;
    if (typeof body?.disabled !== "boolean") {
      return c.json(err("invalid_args", "请求体要写成 {\"disabled\": true} 或 {\"disabled\": false}").body, 400);
    }
    if (deps.workspaceRoot === undefined) {
      return c.json(err("internal", "这次运行没有装配工作区 —— 读不到他的仓库,没法核对这条工具在不在").body, 500);
    }
    const name = c.req.param("name");
    // 工具必须真的在仓库里(扫一遍):名字拼错不静默生效 —— 否则「停用了一条不存在的
    // 工具」在界面上与「停用成功了」长得一样。
    const tool = scanOwnTools(agentWorkspaceRoot(deps.workspaceRoot, own.role), { canExec: canRunOwnMcp(own.role) })
      .tools.find((t) => t.name === name);
    if (tool === undefined) {
      return c.json(err("not_found", `他的仓库里没有叫「${name}」的工具目录`).body, 404);
    }
    const changed = setOwnToolDisabled(db, {
      id: deps.newId("atd"), agentId: own.agentId, toolName: name, disabled: body.disabled, now: deps.now(),
    });
    // 只在真的改了行时才换会话:没改动却丢会话,是把一个空操作说成了生效。
    if (changed) deps.onOwnToolToggled?.(own.agentId);
    const row = listOwnToolDisableRows(db, own.agentId).find((r) => r.toolName === name);
    return c.json({ tool: toOwnToolView(tool, row?.disabledAt ?? null), changed });
  });

  // ── harness 的 git 历史(A2',2026-11-15)────────────────────────
  //
  // `<dataDir>/harness/` 自 2026-11-15 起是一个 git 仓库:单元保存 / 恢复出厂 /
  // 工具面写面成功后都会整目录 commit 一发。这里的三个端点是它的读面与回滚面:
  //   · history:提交列表(可按 path 过滤到单个单元 / 单个角色的集合文件);
  //   · file-at:读某个提交里的文件原文(「查看此版」);
  //   · restore:把文件回滚到某个提交(「回滚到此版」),回滚本身也会成为一条
  //     新历史 —— 回滚可再回滚。
  //
  // ⚠️ 失败不抛:git 不可用(只读盘 / 没装)时 harness 读写照常工作,
  //    只是没有历史 —— 与 `vcs.ts` 文件头同一条纪律。

  app.get("/api/harness/history", (c) => {
    const path = c.req.query("path");
    const limit = Number(c.req.query("limit") ?? 30);
    const r = harnessHistory(pathJoin(deps.dataDir, "harness"), {
      ...(path !== undefined && path !== "" ? { relPath: path } : {}),
      ...(Number.isFinite(limit) ? { limit } : {}),
    });
    return c.json({ ok: r.ok, entries: r.entries, ...(r.detail !== undefined ? { problem: r.detail } : {}) });
  });

  app.get("/api/harness/file-at", (c) => {
    const sha = c.req.query("sha") ?? "";
    const path = c.req.query("path") ?? "";
    if (sha === "" || path === "") {
      return c.json(err("invalid_args", "需要 sha 与 path 两个查询参数").body, 400);
    }
    const r = showAt(pathJoin(deps.dataDir, "harness"), sha, path);
    if (!r.ok) {
      return c.json({ error: { code: "not_found", message: r.detail ?? "读取失败" } }, 404);
    }
    return c.json({ sha, path, content: r.content });
  });

  app.post("/api/harness/restore", async (c) => {
    const body = (await c.req.json().catch(() => null)) as
      | { sha?: unknown; path?: unknown }
      | null;
    if (body === null || typeof body.sha !== "string" || typeof body.path !== "string") {
      return c.json(err("invalid_args", "请求体需要 { sha: string, path: string }").body, 400);
    }
    const root = pathJoin(deps.dataDir, "harness");
    const r = restoreFrom(root, body.sha, body.path);
    if (!r.ok) {
      return c.json({ error: { code: "restore_failed", message: r.detail ?? "回滚失败" } }, 400);
    }
    const vcsRes = commitAll(root, `回滚 ${body.path} 到 ${body.sha.slice(0, 8)}`);
    if (!vcsRes.ok) {
      console.warn(`harness: 回滚后 git 提交失败 —— 回滚本身已生效:${vcsRes.detail ?? ""}`);
    }
    return c.json({ ok: true, path: body.path, content: r.content });
  });

  // ── toolSet L2 写面(2026-11-15)─────────────────────────────────
  //
  // 「本批不提供写面」到此为止:集合文件现在可以**在界面上**收窄/恢复。
  // 语义与 toolSet.ts 文件头一致:
  //   · 写入合法 ⇒ state 变 `ok`,工具面**当场收窄**(下一回合建立即生效);
  //   · 恢复出厂 = **删文件回到 absent**(ceiling 全集)—— 不是写一个空文件;
  //   · 写成功即整目录 commit(git 历史覆盖工具面改动)。
  // 校验:role 闭合注册表 + parseToolSetFile 形状 + 工具名 ∈ ALL_TOOLS ——
  // 拼写错误在写面拒绝,而不是静默无效。

  app.put("/api/harness/tools/:role", async (c) => {
    const role = c.req.param("role");
    if (!isProjectRole(role)) {
      return c.json({ error: { code: "unknown_role", message: `未知角色「${role}」` } }, 404);
    }
    const body = await c.req.json().catch(() => null);
    const r = writeToolSetFile(deps.dataDir, role, body, deps.now());
    if (!r.ok) {
      const status = r.reason === "unknown_role" ? 404 : r.reason === "unknown_tool" || r.reason === "invalid_shape" ? 400 : 500;
      return c.json({ error: { code: r.reason ?? "write_failed", message: r.detail ?? "写入失败" } }, status);
    }
    const vcsRes = commitAll(pathJoin(deps.dataDir, "harness"), `toolset: 更新 ${role} 工具面`);
    if (!vcsRes.ok) {
      console.warn(`harness: 工具面写入后 git 提交失败(写入本身已生效):${vcsRes.detail ?? ""}`);
    }
    return c.json({ ok: true, content: r.content });
  });

  app.post("/api/harness/tools/:role/reset", async (c) => {
    const role = c.req.param("role");
    if (!isProjectRole(role)) {
      return c.json({ error: { code: "unknown_role", message: `未知角色「${role}」` } }, 404);
    }
    const r = clearToolSetFile(deps.dataDir, role, deps.now());
    if (!r.ok) {
      return c.json({ error: { code: r.reason ?? "reset_failed", message: r.detail ?? "恢复出厂失败" } }, 500);
    }
    const vcsRes = commitAll(pathJoin(deps.dataDir, "harness"), `toolset: ${role} 恢复出厂(回到 ceiling 全集)`);
    if (!vcsRes.ok) {
      console.warn(`harness: 工具面恢复出厂后 git 提交失败:${vcsRes.detail ?? ""}`);
    }
    return c.json({ ok: true });
  });


  // ── MCP(外部工具)· 2026-10-16 ──────────────────────────────────
  //
  // **这一段是 server 定义的**唯一**写面**,而它是人的资产:模型没有对应工具。
  // 与 `POST /api/artifacts/:id/verdict` 同款处置(那是甲方裁决)。
  //
  // ⚠️ **两条纪律**:
  //   ① **secret 的值永不出现** —— 读面只给 `hasSecrets` 与 key 名。
  //   ② **不造「连接状态」端点** —— Wave 1 平台读不到每个会话的 MCP 连接状态
  //      (pi 把它写进 `<agentDir>/mcp.log`)。宁可没有这个字段,也不伪造
  //      「已连接」—— 与 `ProjectLiveView.runtime = "unavailable"` 同源。
  //
  // 写面逐条遵守 `harness/write.ts` 的四条规矩:闭合注册表防路径穿越(server 名
  // 过 `isValidServerName`,role 过 `PROJECT_ROLES`)、备份是写的前置、
  // 报成功 = 回读磁盘上那份、备份保留 10 份。

  /** 一条 server 的读面。⚠️ 不含 secret 值,也不含连接状态。 */
  function toMcpServerView(name: string): McpServerView | null {
    const catalog = resolveMcpCatalog(deps.dataDir);
    const def = catalog.servers.find((s) => s.name === name);
    if (def === undefined) return null;
    return {
      name: def.name,
      transport: def.transport,
      ...(def.command !== undefined ? { command: def.command } : {}),
      ...(def.args !== undefined ? { args: [...def.args] } : {}),
      ...(def.url !== undefined ? { url: def.url } : {}),
      ...(def.description !== undefined ? { description: def.description } : {}),
      // ⚠️ 只给**键名**:`${VAR}` 引用本身可以给,值里可能藏 secret 的那些不给。
      ...(def.env !== undefined ? { envKeys: Object.keys(def.env).sort() } : {}),
      ...(def.headers !== undefined ? { headerKeys: Object.keys(def.headers).sort() } : {}),
      hasSecrets: hasSecrets(deps.dataDir, def.name),
      grantedTo: grantedRolesOf(deps.dataDir, def.name),
    };
  }

  function buildMcpCatalogView(): McpCatalogView {
    const catalog = resolveMcpCatalog(deps.dataDir);
    const views: McpServerView[] = [];
    for (const s of catalog.servers) {
      const v = toMcpServerView(s.name);
      if (v !== null) views.push(v);
    }
    return {
      servers: views,
      ...(catalog.problem !== undefined ? { problem: catalog.problem } : {}),
      path: catalog.path,
    };
  }

  function buildMcpRoleGrantView(role: ProjectRole): McpRoleGrantView {
    const r = readGrantFile(deps.dataDir, role);
    const catalog = resolveMcpCatalog(deps.dataDir);
    const available = catalogNames(catalog);
    const allow = r.file?.allow ?? [];
    const unknownServers = allow.filter((n) => !available.includes(n));
    return {
      role,
      allow: [...allow],
      deny: [...(r.file?.deny ?? [])],
      state: r.state,
      path: r.path,
      ...(r.problem !== undefined ? { problem: r.problem } : {}),
      ...(unknownServers.length > 0 ? { unknownServers } : {}),
      availableServers: available,
    };
  }

  app.get("/api/mcp/servers", (c) => c.json(buildMcpCatalogView()));

  app.post("/api/mcp/servers", async (c) => {
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    if (body === null) {
      return c.json(err("invalid_args", "请求体需要一条 server 定义").body, 400);
    }
    const name = body["name"];
    if (typeof name !== "string" || !isValidServerName(name)) {
      return c.json(
        err("invalid_args", `server 名「${String(name)}」不合法 —— 只允许字母 / 数字 / _ / -(1~64 字符)`).body,
        400,
      );
    }
    // 整体替换这一条:先剔除同名的,再让校验器判定新的一条。
    const current = resolveMcpCatalog(deps.dataDir);
    // 目录坏着时**不能**拿它当基底 —— 那会把别的错误一起写进去。
    // 改成拒绝,并说明原因。⚠️ `absent` 不是「坏」:它是一份空目录,基底就是空。
    let base: readonly McpServerDef[] | null;
    if (current.state === "ok") base = current.servers.filter((s) => s.name !== name);
    else if (current.state === "absent") base = [];
    else base = null;
    if (base === null) {
      return c.json(
        {
          error: {
            code: "catalog_invalid",
            message:
              `server 目录当前读不了(${current.path}),先修好它再改。${current.problem ?? ""}\n` +
              `不接受在坏目录上叠加一条 —— 那会把「一个笔误」变成「目录全部重写」`,
          },
        },
        409,
      );
    }
    const parsed = parseMcpCatalog({ servers: { [name]: body } });
    if (!parsed.ok) {
      return c.json(err("invalid_args", parsed.detail).body, 400);
    }
    const w = writeMcpCatalog(deps.dataDir, { ...current, servers: [...base, ...parsed.servers] }, deps.now());
    if (!w.ok) {
      return c.json({ error: { code: w.reason ?? "write_failed", message: w.detail ?? "写入失败" } }, 500);
    }
    // 规矩③:返回**回读**到的那一条
    const view = toMcpServerView(name);
    return c.json({
      ok: true,
      server: view,
      ...(w.backupPath !== undefined ? { backupPath: w.backupPath } : {}),
    });
  });

  app.put("/api/mcp/servers/:name/secrets", async (c) => {
    const name = c.req.param("name");
    if (!isValidServerName(name)) {
      return c.json(err("invalid_args", `server 名「${name}」不合法`).body, 400);
    }
    const catalog = resolveMcpCatalog(deps.dataDir);
    if (!catalog.servers.some((s) => s.name === name)) {
      const e = errWith("not_found", `目录里没有名为「${name}」的 server`, { validIds: catalogNames(catalog) }, 404);
      return c.json(e.body, e.status);
    }
    const body = (await c.req.json().catch(() => null)) as { env?: unknown; headers?: unknown } | null;
    if (body === null || (body.env === undefined && body.headers === undefined)) {
      return c.json(err("invalid_args", "请求体需要 { env?: {...}, headers?: {...} }").body, 400);
    }
    const clean = (v: unknown, field: string): { ok: true; value: Record<string, string> } | { ok: false; message: string } => {
      if (v === undefined) return { ok: true, value: {} };
      if (typeof v !== "object" || v === null || Array.isArray(v)) {
        return { ok: false, message: `${field} 必须是一个对象` };
      }
      const out: Record<string, string> = {};
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        if (typeof val !== "string") return { ok: false, message: `${field}.${k} 必须是字符串` };
        if (val.startsWith("!")) {
          return {
            ok: false,
            message:
              `${field}.${k} 以 "!" 开头 —— pi 的 "!<命令>" 语法会**执行这条命令**并取它的输出,` +
              `那是任意命令执行通道,平台一律不收。secret 请直接写明文(它会被 Keyring 加密落盘)`,
          };
        }
        out[k] = val;
      }
      return { ok: true, value: out };
    };
    const envR = clean(body.env, "env");
    if (!envR.ok) return c.json(err("invalid_args", envR.message).body, 400);
    const headersR = clean(body.headers, "headers");
    if (!headersR.ok) return c.json(err("invalid_args", headersR.message).body, 400);

    const store = deps.secretStore;
    if (store === undefined) {
      const e = err(
        "internal",
        "装配错误:没有 secret 端口(keyring)—— 拒绝把明文写到磁盘上",
        500,
      );
      return c.json(e.body, e.status);
    }
    const sealedEnv: Record<string, string> = {};
    for (const [k, v] of Object.entries(envR.value)) sealedEnv[k] = store.seal(v);
    const sealedHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(headersR.value)) sealedHeaders[k] = store.seal(v);

    const readBack = writeEncryptedSecrets(
      deps.dataDir,
      name,
      { env: sealedEnv, headers: sealedHeaders },
    );
    // ⚠️ 响应里**只有 hasSecrets**,绝没有回显密文(密文也是凭据材料)。
    return c.json({
      ok: true,
      name,
      hasSecrets: hasSecrets(deps.dataDir, name),
      secretKeys: {
        env: Object.keys(readBack.env).sort(),
        headers: Object.keys(readBack.headers).sort(),
      },
    });
  });

  app.delete("/api/mcp/servers/:name", (c) => {
    const name = c.req.param("name");
    if (!isValidServerName(name)) {
      return c.json(err("invalid_args", `server 名「${name}」不合法`).body, 400);
    }
    const catalog = resolveMcpCatalog(deps.dataDir);
    if (catalog.state !== "ok" || !catalog.servers.some((s) => s.name === name)) {
      return c.json(
        errWith("not_found", `目录里没有名为「${name}」的 server`, { validIds: catalogNames(catalog) }, 404),
        404,
      );
    }
    // ⚠️ 不静默级联删授权:仍被谁授权着,就点名那些人并让调用方自己决定。
    const granted = grantedRolesOf(deps.dataDir, name);
    if (granted.length > 0) {
      return c.json(
        {
          error: {
            code: "still_granted",
            message:
              `「${name}」仍被授权给:${granted.join(", ")} —— 删掉定义不会自动收回授权` +
              `(那些授权会变成 unknownServers,不再生效)。要一起清,请先对每个角色调 PUT /api/mcp/roles/:role`,
            grantedTo: granted,
          },
        },
        409,
      );
    }
    const next = catalog.servers.filter((s) => s.name !== name);
    const w = writeMcpCatalog(deps.dataDir, { ...catalog, servers: next }, deps.now());
    if (!w.ok) {
      return c.json({ error: { code: w.reason ?? "write_failed", message: w.detail ?? "写入失败" } }, 500);
    }
    deleteEncryptedSecrets(deps.dataDir, name);
    return c.json({ ok: true, deleted: name, ...(w.backupPath !== undefined ? { backupPath: w.backupPath } : {}) });
  });

  app.get("/api/mcp/roles/:role", (c) => {
    const role = c.req.param("role");
    if (!(PROJECT_ROLES as readonly string[]).includes(role)) {
      const e = errWith("invalid_args", `未知角色「${role}」`, { validIds: [...PROJECT_ROLES] });
      return c.json(e.body, e.status);
    }
    return c.json(buildMcpRoleGrantView(role as ProjectRole));
  });

  app.put("/api/mcp/roles/:role", async (c) => {
    const role = c.req.param("role");
    if (!(PROJECT_ROLES as readonly string[]).includes(role)) {
      const e = errWith("invalid_args", `未知角色「${role}」`, { validIds: [...PROJECT_ROLES] });
      return c.json(e.body, e.status);
    }
    const body = (await c.req.json().catch(() => null)) as { allow?: unknown; deny?: unknown } | null;
    if (
      body === null ||
      !Array.isArray(body.allow) ||
      body.allow.some((x) => typeof x !== "string") ||
      !Array.isArray(body.deny) ||
      body.deny.some((x) => typeof x !== "string")
    ) {
      return c.json(err("invalid_args", "请求体需要 { allow: string[], deny: string[] }(两个都必须存在)").body, 400);
    }
    const catalog = resolveMcpCatalog(deps.dataDir);
    const available = catalogNames(catalog);
    const allow = body.allow as string[];
    const unknown = [...allow, ...(body.deny as string[])].filter((n) => !available.includes(n));
    if (unknown.length > 0) {
      // 未知名字 → 400 + 列出可用名。**不静默忽略**:那会让用户以为写进去了。
      return c.json(
        {
          error: {
            code: "unknown_server",
            message:
              `这些 server 名不在目录里:${unknown.join(", ")} —— 定义是**人的资产**且只能通过 ` +
              `POST /api/mcp/servers 创建,所以授权不能凭空提一个名字。`,
            availableServers: available,
          },
        },
        400,
      );
    }
    const w = writeGrantFile(
      deps.dataDir,
      role as ProjectRole,
      { allow, deny: body.deny as string[] },
      deps.now(),
    );
    if (!w.ok) {
      return c.json({ error: { code: w.reason ?? "write_failed", message: w.detail ?? "写入失败" } }, 500);
    }
    return c.json({ ...buildMcpRoleGrantView(role as ProjectRole), ...(w.backupPath !== undefined ? { backupPath: w.backupPath } : {}) });
  });

  app.get("/api/mcp/roles/:role/backups", (c) => {
    const role = c.req.param("role");
    if (!(PROJECT_ROLES as readonly string[]).includes(role)) {
      const e = errWith("invalid_args", `未知角色「${role}」`, { validIds: [...PROJECT_ROLES] });
      return c.json(e.body, e.status);
    }
    return c.json({ backups: listGrantBackups(deps.dataDir, role as ProjectRole) });
  });

  app.get("/api/mcp/dir", (c) =>
    c.json({ dir: mcpDir(deps.dataDir), strayFiles: strayMcpFiles(deps.dataDir) }),
  );

  // ── 记忆画像(结构化摘要,与片段互补)──────────────────────────
  //
  // 旧系统有 `/api/profile`(读)与 `/api/profile/:key`(写)。新架构里画像与
  // 片段是**两层**:片段是流水式记录(「用户说过 X」),画像是当前的结构化摘要
  // (「用户是谁」)。两者都在 BC7,都经 MemoryPort 的存储层。
  app.get("/api/profile", (c) => {
    const rows = db
      .prepare(`SELECT id, payload_json, updated_at FROM memory_profile ORDER BY id`)
      .all() as Array<{ id: string; payload_json: string; updated_at: number }>;
    const entries: Record<string, unknown> = {};
    for (const r of rows) {
      try {
        entries[r.id] = JSON.parse(r.payload_json);
      } catch {
        // 坏掉的画像项不该让整个接口 500 —— 如实回一个标记
        entries[r.id] = { __unparsable: true };
      }
    }
    return c.json({ entries });
  });

  app.put("/api/profile/:key", async (c) => {
    const key = c.req.param("key");
    if (key.trim() === "" || key.includes("/")) {
      return c.json(err("invalid_args", "key 不合法").body, 400);
    }
    const body = (await c.req.json().catch(() => null)) as { value?: unknown } | null;
    if (body === null || body.value === undefined) {
      return c.json(err("invalid_args", "请求体需要 { value }").body, 400);
    }
    const at = deps.now();
    db.prepare(
      `INSERT INTO memory_profile (id, payload_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at`,
    ).run(key, JSON.stringify(body.value), at);
    // 回读 —— 「报成功 = 真生效」这条在写面上处处适用
    const row = db.prepare(`SELECT payload_json, updated_at FROM memory_profile WHERE id = ?`)
      .get(key) as { payload_json: string; updated_at: number };
    return c.json({ ok: true, key, value: JSON.parse(row.payload_json), updatedAt: row.updated_at });
  });

  // ── 记忆 ──────────────────────────────────────────────────────

  app.get("/api/memory/fragments", (c) => {
    const limitRaw = Number(c.req.query("limit"));
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 200) : 50;
    const rows = db
      .prepare(
        `SELECT id, kind, content, importance, access_count, created_at
         FROM memory_fragments ORDER BY importance DESC, created_at DESC LIMIT ?`,
      )
      .all(limit) as Array<{
        id: string; kind: string; content: string;
        importance: number; access_count: number; created_at: number;
      }>;
    return c.json({
      fragments: rows.map((r) => ({
        id: r.id, kind: r.kind, content: r.content,
        importance: r.importance, accessCount: r.access_count, createdAt: r.created_at,
      })),
    });
  });

  // ── 知识语料(只读检索语料;设计 `docs/DESIGN-KNOWLEDGE.md`)────────
  //
  // 它不是记忆:记忆关于**用户**(模型写、会淡忘),语料关于**项目 / 组织**
  // (平台写、不淡忘)。记忆页把两者并列展示,但**各自成段**。
  //
  // 这一族端点的用途是「机制有没有在正常运行」的可见面:
  //   · `/api/knowledge`      —— 量级 / 时效 / 行与 FTS 索引对不对得上 / 哪些来源还没进
  //   · `/api/knowledge/chunks` —— 明细:`q` 有值走检索,没值按时间浏览
  // 两个都是**只读**,不写库、不调模型。
  app.get("/api/knowledge", (c) => c.json(toKnowledgeOverview(db, deps.now())));

  app.get("/api/knowledge/chunks", (c) => {
    const q = (c.req.query("q") ?? "").trim();
    const projectIdRaw = c.req.query("projectId");
    const projectId = projectIdRaw !== undefined && projectIdRaw.trim() !== "" ? projectIdRaw.trim() : undefined;
    const limitRaw = Number(c.req.query("limit"));
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), 100) : 20;

    // 与工具层同一条纪律:切不出检索词就**拒收**,不退化成一个"看起来像检索"的东西。
    // 但浏览(不传 q)是合法用法 —— 那条路按时间给最近索引的块。
    if (q !== "" && buildMatchQuery(q) === null) {
      return c.json(
        err(
          "invalid_args",
          `查询词「${q}」太短 —— 中文至少 2 个字、英文至少 2 个字符才切得出检索词` +
            "(语料按相邻两字切词)。要浏览最近索引的块,不传 q 即可。",
        ).body,
        400,
      );
    }

    return c.json({
      // ⚠️ `tier` / `tierNote` 由 `views.ts` 的 `toKnowledgeChunkView` 填
      // (**契约字段**,不是这一层的补丁):分级来自索引行,`null` 表示
      // 「030 之前索引、还没被重扫」—— 读不到不是取值。
      chunks: listKnowledgeChunkViews(
        db,
        { ...(q !== "" ? { q } : {}), ...(projectId !== undefined ? { projectId } : {}), limit },
        {
          ...(deps.workspace !== undefined ? { workspace: deps.workspace } : {}),
          workspaceRoot: deps.cwd,
        },
      ),
    });
  });

  // ── 诊断:供应商切换历史(只读;本地信任模型与其余 GET 相同,无鉴权)──
  //
  // ⚠️ **审计聚合,不是结构化遥测**:数据源是 `session_messages` 里
  // `kind='system'`、首行前缀 `⚠️ 供应商` 的平台通知(生产者是
  // `host/serve.ts` 的 `announceProviderFailover` / `announceProviderBrakePaused`)。
  // 「降级没有结构化落库」在 About 页「已知不实之处」里如实记着,这条读面
  // **不改变**那条事实 —— 它只是给已有痕迹一个读者。
  // 派生判据(`kind` 从正文首行认)在 `views.ts` 的 `providerNoticeKindOf`,
  // 与前端 `platformNotices.ts` 认前缀是同一条纪律。
  app.get("/api/diagnostics/provider-failover", (c) => {
    return c.json({ entries: listProviderFailoverEntries(db) });
  });

  return app;
}

// ── harness 只读视图 ────────────────────────────────────────────

/**
 * 拼出四个角色的 harness 视图。
 *
 * 三件事必须如实呈现,它们是这个项目反复栽过的地方:
 *
 *  - `loaded: false` 的提示词单元 = **这条职责从没告诉过 agent**。
 *    它会照常工作,只是不知道那条规矩 —— 用户必须看得见(7-B 那一课的守卫)。
 *  - `ceiling` 是**代码内常量**,不是可编辑文件。前端要标注这一点,
 *    否则用户会以为改界面就能放开权限(7-E 的架构裁决:集合文件突破不了上界)。
 *  - `toolSet` 是 **L2 集合文件的真实状态**,`removedByToolSet` 是它生效的**证据**。
 *    在此之前这个视图只显示 ceiling,于是「用户改了 `harness/tools/*.json` 却看不到
 *    任何变化」在界面上无法与「已经生效」区分 —— 又一个「声称有、实际没有」。
 */
export function buildHarnessView(
  db: Database.Database,
  dataDir: string,
  /**
   * 工作根(040):给了才算得出 `<工作根>/roles/<角色>/` 并扫他的工具。
   * 没给(只挂 HTTP 的装配 / 部分测试)⇒ 有仓库的角色那半边如实回 `unavailable`。
   */
  workspaceRoot?: string,
): HarnessView {
  const roles: RoleHarnessView[] = [];

  for (const role of PROJECT_ROLES) {
    const spec = ROLE_SPECS[role];
    const units = loadPromptUnits(dataDir, spec.promptUnits);
    const loadedSet = new Set(units.loaded);

    const promptUnits: PromptUnitView[] = spec.promptUnits.map((unitId) => {
      const path = unitPath(dataDir, unitId);
      const isLoaded = loadedSet.has(unitId);
      // 只读已装载的那些 —— 读失败就当没装载,不让整个接口 500
      const content = isLoaded ? unitContent(dataDir, unitId) : "";
      return { id: unitId, loaded: isLoaded, chars: content.length, content, path };
    });

    // ── 有效工具面 = L1 上界 ∩ scope ∩ L2 集合文件 ────────────────
    //
    // 有项目就取第一个项目求解(展示 ceiling 在项目内的效果);
    // **一个项目都没有时按接待模式求解**(project = null),而不是报一个空工具面 ——
    // 那时候业务经理确实拿得到 `project_open` 与记忆工具(见
    // harness/authorize.ts 的 INTAKE_CAPABILITIES),报 0 个工具会让用户以为
    // 它在第一个项目之前什么都做不了。
    const anyProject = listProjects(db)[0];
    const project = anyProject !== undefined ? loadProjectForAuthz(db, anyProject.id) : null;
    const agent = listAgents(db).find((a) => a.role === role);
    const authzAgent =
      agent !== undefined
        ? {
            id: agent.id,
            role,
            displayName: agent.displayName,
            ...(agent.specialization !== null ? { specialization: agent.specialization } : {}),
          }
        : null;

    const toolSet = resolveToolSet(dataDir, role);

    // 两个解:**出厂面**(不过集合文件)与**有效面**(过集合文件)。
    // 两者之差就是「这份 JSON 收掉了什么」—— 用户看得见自己改动的效果。
    const factorySolved = authzAgent !== null ? solveToolset(authzAgent, project) : null;
    const solved = authzAgent !== null ? solveToolset(authzAgent, project, toolSet.file) : null;

    const effective = new Set(solved?.tools ?? []);
    const removedByToolSet =
      factorySolved !== null
        ? factorySolved.tools.filter((t) => !effective.has(t))
        : [];

    roles.push({
      role,
      displayName: displayNameOf(role),
      clientFacing: spec.clientFacing,
      ceiling: [...spec.ceiling],
      writeKinds: [...spec.writeKinds],
      boundaryDeny: [...spec.boundaryDeny],
      promptUnits,
      tools: solved !== null ? [...solved.tools] : [],
      // 「这堆英文名都是些啥」的读面:类型(能力的中文分组)/ 名称 / 作用。
      // 作用取自 `tools/*.ts` 里 `PlatformTool.description` 的**原文** —— 见
      // `tools/briefs.ts` 文件头(前端再抄一份中文说明会得到两份会漂开的真相)。
      // ⚠️ 与 `tools` **同序同长**:求解不了时两边都空,不留下一个「有名字没说明」的悬空。
      toolBriefs: solved !== null ? toolBriefs(solved.tools) : [],
      // 「这一栏求解过了没有」——没有 agent 行时 `tools: []` **不是「0 个」,是
      // 「算不出来」**。两者在界面上必须分开,否则成员页会显示一个看起来很正常的
      // 「实得工具 0 个」(2026-10-05 真机现场)。
      toolsSolved: solved !== null,
      blockedByCeiling: solved !== null ? solved.blockedByCeiling.map((d) => d.subject) : [],
      unknownTools: solved !== null ? solved.unknownTools.map((d) => d.subject) : [],
      toolSet: {
        path: toolSet.path,
        state: toolSet.state,
        allow: toolSet.file !== undefined ? [...toolSet.file.allow] : [],
        deny: toolSet.file !== undefined ? [...toolSet.file.deny] : [],
        removedByToolSet: [...removedByToolSet].sort(),
        ...(toolSet.problem !== undefined ? { problem: toolSet.problem.detail } : {}),
      },
      // 自己的仓库与经验库(040):三个执行角色才有;没有的角色不带这个字段。
      ...(ownsRepo(role) && agent !== undefined
        ? { own: toOwnKitView(db, { agentId: agent.id, role, workspaceRoot }) }
        : {}),
    });
  }

  return {
    roles,
    promptDir: join(dataDir, "harness", "system_prompts"),
    toolsDir: toolSetDir(dataDir),
    strayToolSetFiles: [...strayToolSetFiles(dataDir)],
    writable: true,
  };
}

/**
 * 读单元正文。**失败返回空串而不是抛** —— 一个坏掉的提示词文件不该让
 * 整个 harness 页面打不开(用户正是为了排查它才打开那个页面的)。
 */
function unitContent(dataDir: string, unitId: string): string {
  try {
    return readFileSync(unitPath(dataDir, unitId), "utf8");
  } catch {
    return "";
  }
}

/**
 * ⚠️ 这里**不再**有自己的名字表(2026-10-06)。它原来写着
 * `worker: "Worker(执行者)"` —— 同一个角色在 harness 页与成员页各有一个名字,
 * 而且其中一个还带括号解释。用户的原话:「四个角色的命名统一一下,就不要有解释了」。
 *
 * 现在只有一处:`runtime/org.ts` 的 `ORG`(`roleDisplayName`),与组织播种共用
 * 同一张表 —— 界面显示名与 `agents.display_name` 从而**结构上**不会漂。
 */
function displayNameOf(role: ProjectRole): string {
  return roleDisplayName(role);
}

// ── 成员页的「他产生了什么对话」清单 ──────────────────────────────
//
// ⚠️ **这段 SQL 落在 transport 层是 A3 的一处已知层次妥协**:它本该在
// `storage/repo/sessions.ts`(查询)与 `transport/views.ts`(行 → 视图)里,
// 但这两个文件**不在本批次的可碰清单内**。纪律照抄 repo 那层的写法:
//   · 未知 `kind` **抛错**(`isSessionMessageKind`),不静默透出一个没定义的种类;
//   · `agent_id` 的 NULL 用 `IS ?` 匹配(`= NULL` 恒为 unknown,一条也查不出来);
//   · 条数来自 `GROUP BY`,消息只是「每组的最近一页」。

/** 每组默认带多少条消息(与 `/messages` 的 200 同量级)—— **不影响 `total`**。 */
const MEMBER_GROUP_LIMIT = 200;
const MEMBER_GROUP_LIMIT_MAX = 500;

interface AgentKindCount {
  total: number;
  byKind: Partial<Record<SessionMessageKind, number>>;
}

/**
 * 按 `agent_id` 分组的会话消息。
 *
 * `total` 与 `byKind` 来自一次 `GROUP BY agent_id, kind`;`messages` 是每组
 * **新的在前**的最多 `limit` 条。两者分开取是有意的:`LIMIT` 是分页,
 * 不是计数 —— 混在一起的那一版会在消息变多时静默少数。
 */
export function memberConversations(
  db: Database.Database,
  projectId: string,
  limit: number,
): MemberConversationsResponse {
  const counts = db
    .prepare(
      `SELECT m.agent_id AS agentId, m.kind AS kind, COUNT(*) AS n
         FROM session_messages m
         JOIN project_sessions s ON s.id = m.session_id
        WHERE s.project_id = ?
        GROUP BY m.agent_id, m.kind`,
    )
    .all(projectId) as Array<{ agentId: string | null; kind: string; n: number }>;

  const agg = new Map<string | null, AgentKindCount>();
  for (const row of counts) {
    if (!isSessionMessageKind(row.kind)) {
      // 与 repo 同一条纪律:表里出现未定义 kind 是数据错误,不是「跳过它」
      throw new Error(`session_messages 表里出现未定义 kind「${row.kind}」`);
    }
    const cur = agg.get(row.agentId) ?? { total: 0, byKind: {} };
    cur.total += row.n;
    cur.byKind[row.kind] = (cur.byKind[row.kind] ?? 0) + row.n;
    agg.set(row.agentId, cur);
  }

  const msgStmt = db.prepare(
    // `IS ?` 而不是 `= ?`:接待/系统那条 agent_id 为 NULL,`= NULL` 永远查不出来
    //
    // ⚠️ 两列封套(`origin_source` / `trigger_kind`,migration 019)**必须显式
    // 列出**:这条 SQL 不是 `SELECT *` —— 漏了它们,成员页拿到的那一页消息就
    // 全是 `unknown`,而这与「存量行」在类型上长得一模一样(见
    // `views.ts` 的 `messageOriginOf`)。
    `SELECT m.id, m.session_id, m.agent_id, m.kind, m.content, m.created_at,
            m.origin_source, m.trigger_kind, m.todo_kind
       FROM session_messages m
       JOIN project_sessions s ON s.id = m.session_id
      WHERE s.project_id = ? AND m.agent_id IS ?
      ORDER BY m.created_at DESC, m.id DESC
      LIMIT ?`,
  );

  const groups: MemberConversationView[] = [];
  // 顺序固定(agentId 字典序、NULL 最后)—— 呈现顺序是页面的事,但接口不能
  // 每次返回不同顺序,否则「同一份数据两次请求不一样」无法比对。
  const agentIds = [...agg.keys()].sort((a, b) => {
    if (a === null) return 1;
    if (b === null) return -1;
    return a < b ? -1 : a > b ? 1 : 0;
  });

  for (const agentId of agentIds) {
    const c = agg.get(agentId);
    if (c === undefined) continue;
    // `agents.role` / 显示名的读时解析(角色只在库里存一处 —— 与 `MemberView.role` 同源;
    // `getAgent` 在角色越界时抛错,所以拿到的已经是 `ProjectRole`)。
    // **每组只查一次**:一组里的每一行都是同一个 agent(`views.ts` 的
    // `agentNameCache` 是为同一件事而存在的),逐条查是把「几十次」变成「几百次」。
    const agent = agentId === null ? null : getAgent(db, agentId);
    // 查不到就回 id —— **不回空串**,空串在界面上看不出是缺失。
    const agentName = agentId === null ? null : (agent?.displayName ?? agentId);
    const nameOfGroup = (): string => agentName ?? "";
    const rows = msgStmt.all(projectId, agentId, limit) as Array<{
      id: string; session_id: string; agent_id: string | null;
      kind: string; content: string; created_at: number;
      origin_source: string | null; trigger_kind: string | null; todo_kind: string | null;
    }>;
    const messages: SessionMessageView[] = rows.map((r) => {
      if (!isSessionMessageKind(r.kind)) {
        throw new Error(`session_messages 表里出现未定义 kind「${r.kind}」(id=${r.id})`);
      }
      // 封套闭集的校验与映射**只有一处**(`repo/sessions.ts` 的
      // `listSessionMessages` + `views.ts` 的 `messageOriginOf`)—— 这里复用同
      // 两个守卫,不复制闭集、也不用断言糊过去。
      if (r.origin_source !== null && !isSessionMessageSource(r.origin_source)) {
        throw new Error(
          `session_messages 表里出现未定义 origin_source「${r.origin_source}」(id=${r.id})`,
        );
      }
      if (r.trigger_kind !== null && !isSessionMessageTriggerKind(r.trigger_kind)) {
        throw new Error(
          `session_messages 表里出现未定义 trigger_kind「${r.trigger_kind}」(id=${r.id})`,
        );
      }
      if (r.todo_kind !== null && !isSessionMessageTodoKind(r.todo_kind)) {
        throw new Error(
          `session_messages 表里出现非法的 todo_kind「${r.todo_kind}」(id=${r.id})`,
        );
      }
      const row: SessionMessageRow = {
        id: r.id, sessionId: r.session_id, agentId: r.agent_id,
        kind: r.kind, content: r.content, createdAt: r.created_at,
        originSource: r.origin_source,
        triggerKind: r.trigger_kind,
        todoKind: r.todo_kind,
      };
      return toMessageView(row, nameOfGroup, projectId);
    });
    groups.push({
      agentId,
      agentName,
      role: agent === null ? null : agent.role,
      total: c.total,
      byKind: c.byKind,
      messages,
      truncated: c.total > messages.length,
    });
  }

  return { projectId, limit, groups };
}

/**
 * 成员页「**他具体说了什么**」的全文读面 —— `agentConversations`。
 *
 * ── 它与 `memberConversations` 的分工(两条端点,两个问题)─────────
 *
 *   · `memberConversations` 答「**这个项目里谁说过话、各说了几条**」(按 agent
 *     分组,每组一页 200 条摘要)—— 那是**清单**。
 *   · `agentConversations` 答「**某个人具体说了什么**」(逐条对话线 + 选中那条线
 *     的**全文**)—— 那是**内容**。
 *
 * ⚠️ **为什么不能拿 `memberConversations` 的那一页充数**:那一页是
 * `ORDER BY created_at DESC LIMIT n` 的**最近 n 条**,而用户要看的是
 * 「从头到尾说过什么」—— 顺序还必须是**正序**(旧 → 新),不然读起来像倒放。
 *
 * ⚠️ **条数与正文分开取**:线头上的 `messageCount` 来自 SQL `GROUP BY`
 * (真值),`messages` 是一**页**(窗口)。两者混在一起的那一版会在消息一多时
 * **静默少数** —— 而少数的那一版和正确的那一版在屏幕上长得一模一样
 * (与 `memberConversations` 同一条纪律)。
 */
const AGENT_CONVERSATION_LIMIT = 200;
const AGENT_CONVERSATION_LIMIT_MAX = 500;

export function agentConversations(
  db: Database.Database,
  projectId: string,
  agentId: string,
  sessionId: string | null,
  limit: number,
): AgentConversationsResponse {
  // ── ① 线头:哪些线上有他的话、每条线几条(SQL `GROUP BY` 的真值)────
  const counts = countAgentSessionLines(db, projectId, agentId);
  // ── ② 线名:**复用 `sessionSummariesOf`**(与 `/sessions`、`/api/sessions`
  //    同一个来源)—— 线的名字(尤其是交付会话的名字 = 交付物标题)**不许**
  //    在三处各写一份,它们会当场漂开(见那个函数的注释)。
  const summaries = new Map(
    sessionSummariesOf(db, listSessions(db, projectId)).map((s) => [s.id, s] as const),
  );
  const lines: AgentConversationLineView[] = counts
    .map((c) => {
      const s = summaries.get(c.sessionId);
      return {
        sessionId: c.sessionId,
        // `null` = 这条线没有名字 —— 读面显示「对话」,**不编一个出来**。
        title: s?.title ?? null,
        kind: s?.kind ?? "open",
        channel: s?.channel ?? "internal",
        messageCount: c.messageCount,
        lastMessageAt: c.lastMessageAt,
      };
    })
    // 次序与 `sessionSummariesOf` 同一把尺:主对话在前,其余按最近活跃度。
    .sort((a, b) =>
      (a.kind === "project" ? 0 : 1) - (b.kind === "project" ? 0 : 1) || b.lastMessageAt - a.lastMessageAt,
    );

  // ── ③ 选中哪条线 ────────────────────────────────────────────────
  // 显式指定的那条**必须是他真有消息的线** —— 否则会端出一条「他没说过话」的
  // 线(客户端传错 id 与「他没发言」在屏幕上长得一样)。
  const picked =
    sessionId !== null && lines.some((l) => l.sessionId === sessionId)
      ? sessionId
      : (lines[0]?.sessionId ?? null);

  // ── ④ 正文:那条线上「他的话 + 甲方的话」,**正序**(旧 → 新)──────
  const agent = getAgent(db, agentId);
  const nameOf = (): string => (agent !== null ? agent.displayName : agentId);
  // ⚠️ **多取一条**(`limit + 1`)用来判「被截断了」—— 拿 `rows.length === limit`
  //    判会把「**恰好** limit 条」误报成被截断(而那不是截断,是刚好取完)。
  const fetched = picked === null
    ? []
    : listAgentSessionMessages(db, picked, agentId, limit + 1);
  const truncated = fetched.length > limit;
  // ⚠️ **从尾巴切**(不是从头切):`listAgentSessionMessages` 交回来的是
  //    **正序**(旧 → 新),所以「最近 limit 条」是**末尾**那 limit 条 ——
  //    从头切会切掉**最早**的那些(交出去一段旧历史,窗口变成了「最早 N 条」)。
  const rows = truncated ? fetched.slice(fetched.length - limit) : fetched;
  const messages: SessionMessageView[] = rows.map((row) => toMessageView(row, nameOf, projectId));

  // ⚠️ 截断标志**不能**拿 `messages.length` 与线头的 `messageCount` 比大小:
  //    这一页里还含**甲方的话**,而 `messageCount` 只数**他**的话 ⇒ 两个不是
  //    同一个集合,那种比较会把「这一页里有甲方的话」误报成「被截断了」。
  //    `limit + 1` 那一条是**唯一**可靠的判据(它问的是「库里还有没有」)。

  return { projectId, agentId, lines, sessionId: picked, messages, truncated };
}

// ── 执行日志(成员页「他做了什么」;migration 035 的 turn_events)────
//
// 与上面 `agentConversations` 的分工:那条答「他说了什么」(对话全文),
// 这条答「**他做了什么**」(逐次工具调用 / provider 故障 / 回合级标记,
// 按回合分组、组内按 `seq` 排序)。真机上排查「它到底卡在哪一步」
// (unanswered_turn / 墙钟超时 / 空转归因)要的就是这一面 —— 此前它只在
// stdout 日志里。
const AGENT_TURNS_LIMIT_DEFAULT = 50;
const AGENT_TURNS_LIMIT_MAX = 200;

/**
 * 一个成员最近 N 个回合的已落库轨迹。
 *
 * ⚠️ **整回合一起出**(`listTurnEventsByAgent` 的纪律)。工具行是逐条写的
 * (2026-11-25),所以正在跑的回合也在结果里 —— 它与「收口之后一条不少」的
 * 回合靠 `finished` 区分:**有收口行(`turn_end`)才是已结束**;没有的要么还在跑,
 * 要么是进程在它结束前退出过。不标出来,读的人会把「后面没了」读成「它就干到这」。
 * 收口行本身只当凭据,不进 `events`。
 */
export function agentTurnEvents(
  db: Database.Database,
  projectId: string,
  agentId: string,
  maxTurns: number,
): AgentTurnEventsResponse {
  const rows = listTurnEventsByAgent(db, projectId, agentId, maxTurns);
  // 按回合分组(行已按 created_at DESC 排 ⇒ 先见到的回合更新),
  // 组内按 seq 升序重排一次 —— 分组遍历不保证组内顺序。
  const grouped = new Map<string, AgentTurnView>();
  for (const r of rows) {
    let turn = grouped.get(r.turnId);
    if (turn === undefined) {
      turn = {
        turnId: r.turnId, sessionId: r.sessionId, workId: r.workId,
        createdAt: r.createdAt, finished: false, events: [],
      };
      grouped.set(r.turnId, turn);
    }
    // 收口行:只把「已结束」这件事记在回合上,不列进事件。
    if (r.kind === "turn_end") {
      turn.finished = true;
      continue;
    }
    turn.events.push({
      seq: r.seq, kind: r.kind, tool: r.tool,
      argsSummary: r.argsSummary, resultSummary: r.resultSummary,
      isError: r.isError, durationMs: r.durationMs,
    });
  }
  for (const turn of grouped.values()) {
    turn.events.sort((a, b) => a.seq - b.seq);
  }
  return {
    projectId, agentId,
    turns: [...grouped.values()].sort((a, b) => b.createdAt - a.createdAt),
  };
}
