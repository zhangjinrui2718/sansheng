/**
 * BC1 工具:project_* / work_* / report
 *
 * 每个工具都是**纯函数**:依赖全部从 `ctx` 取,不读模块级单例、不直接调时钟。
 * 参数校验失败返回结构化 `ToolResult` 而不是抛异常 —— 抛出去会把整轮对话打崩。
 */
import { Type } from "@sinclair/typebox";
import {
  insertProject, getProjectRow, listProjects, updateProject, closeProject,
  addMember, loadProjectRoster, isProjectStatus,
} from "../storage/repo/projects.js";
import {
  insertWork, getWork, listWorks, updateWorkStatus, assignWork, setWorkPriority,
  setWorkDeps, checkWorkTransition, listDeps, listDependents, depState, isWorkStatus,
  isTerminalWorkStatus, updateWorkAcceptance,
  clampWorkPriority, DEFAULT_WORK_PRIORITY, WORK_PRIORITY_MAX, WORK_PRIORITY_MIN,
  WORK_STATUSES, type WorkStatus, type WorkStatusChange,
} from "../storage/repo/works.js";
import { getAgent } from "../storage/repo/agents.js";
import { dutyOfProject } from "../storage/repo/duties.js";
import { insertArtifact, listArtifacts } from "../storage/repo/artifacts.js";
import { deliveryAcceptance } from "../storage/repo/deliveryVerdicts.js";
import { ensureProjectOrg } from "../runtime/org.js";
import { EXECUTOR_ROLES, isExecutorRole } from "../identity/role.js";
import { resolveAssignee } from "./resolve.js";
import {
  fail, ok, requireProject, requireString, readString, readNumber,
  type PlatformTool, type ToolRunContext, type ToolResult,
} from "./types.js";
import {
  workspaceAccess, writeArtifactBody, WORKSPACE_ASSEMBLY_PROBLEM,
} from "./artifactBody.js";

// ── 小工具 ──────────────────────────────────────────────────────

/** 校验 workId 存在,不存在时给可读错误(而不是让 FK 抛 SQLite 原文)。 */
function loadWorkOrFail(ctx: ToolRunContext, workId: string): { id: string } | ToolResult {
  const w = getWork(ctx.db, workId);
  if (w === null) return fail("not_found", `找不到工作项 ${workId}`);
  return { id: w.id };
}

function isToolResult(v: unknown): v is ToolResult {
  return typeof v === "object" && v !== null && "ok" in v;
}

/**
 * priority 入参的**严格**读法(migration 032)。
 *
 * 与 `readDepsArg` 同一条纪律:`readNumber` 会把「提供了但不是数」静默折成
 * `undefined` = 「没提供」,于是「改优先级」的调用会静默变成「什么都不改」——
 * 模型以为改好了,库里没动。这里区分三件事:**没提供**(`undefined`)/
 * **提供了但不是有限数**(结构化拒绝,回灌取值域,8-F)/
 * **合法**(clamp 到 0–9 交给写口 —— 越界收进边界,非整数取最近的整数)。
 */
type PriorityArg =
  | { readonly ok: true; readonly value: number | undefined }
  | { readonly ok: false; readonly result: ToolResult };

function readPriorityArg(args: Readonly<Record<string, unknown>>): PriorityArg {
  const raw = args["priority"];
  if (raw === undefined) return { ok: true, value: undefined };
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return {
      ok: false,
      result: fail(
        "invalid_args",
        `priority 必须是数字(收到 ${JSON.stringify(raw)})。取值 ` +
          `${WORK_PRIORITY_MIN}–${WORK_PRIORITY_MAX}:0 = 最紧急,${WORK_PRIORITY_MAX} = 最低,` +
          `缺省 ${DEFAULT_WORK_PRIORITY}。越界的值会被收进边界,非整数取最近的整数`,
        [
          `${WORK_PRIORITY_MIN}–${WORK_PRIORITY_MAX}(0 = 最紧急)`,
          `缺省 ${DEFAULT_WORK_PRIORITY}`,
        ],
      ),
    };
  }
  return { ok: true, value: clampWorkPriority(raw) };
}

type AcceptanceArg =
  | { ok: true; value: string[] | undefined }
  | { ok: false; result: ToolResult };

/**
 * `acceptanceCriteria` 入参的**严格**读法(037)。
 *
 * 与 `readPriorityArg` 同一条纪律:区分「没提供」(`undefined` = 不动)与
 * 「提供了但不是字符串数组」(拒收并说清形状)—— 用 `readString` 类的宽松读法
 * 会把类型错的调用静默折成「没提供」,模型以为写了判据、库里没有。
 */
function readAcceptanceArg(args: Readonly<Record<string, unknown>>): AcceptanceArg {
  const raw = args["acceptanceCriteria"];
  if (raw === undefined) return { ok: true, value: undefined };
  if (
    !Array.isArray(raw) ||
    !raw.every((x): x is string => typeof x === "string" && x.trim() !== "")
  ) {
    return {
      ok: false,
      result: fail(
        "invalid_args",
        "acceptanceCriteria 必须是字符串数组(收到 " +
          JSON.stringify(raw).slice(0, 120) +
          ")。每条一个可检验的判据句子;给 [] = 清空这条工作项的结构化判据",
      ),
    };
  }
  // 与 HTTP 立项那条路同一道清洗:条内去空白,空条不进库(空判据比没有更糟)。
  return { ok: true, value: raw.map((x) => x.trim()) };
}

/** 工作项摘要行 —— 列表与详情统一格式,避免两处漂移。
 *  `db` 显式传入而不是藏在模块级变量里:模块级可变状态既并发不安全,
 *  也正是这套设计要消灭的隐式耦合。 */
function renderWork(db: ToolRunContext["db"], w: {
  id: string; title: string; status: string; assigneeAgentId: string; parentWorkId: string | null;
}): string {
  const a = getAgent(db, w.assigneeAgentId);
  const who = a
    ? `${a.displayName}(${a.role}${a.specialization ? "/" + a.specialization : ""})`
    : w.assigneeAgentId;
  const parent = w.parentWorkId !== null ? ` ← ${w.parentWorkId}` : "";
  return `[${w.status}] ${w.id} · ${w.title}(负责 ${who})${parent}`;
}

// ── project_* ───────────────────────────────────────────────────

const projectOpen: PlatformTool = {
  name: "project_open",
  capability: "project.open",
  description:
    "立项。把一个已与甲方对齐的目标落成正式项目,产出项目根工件。**这是甲方诉求进入系统的唯一入口** —— 立项之后的一切都发生在项目内,不再需要甲方在场。**没挂项目的对话里也带着它** —— 与甲方谈拢之后就用它,不要要求甲方去填任何表单。" +
    "\n\n**`parentProjectId` = 同一个交付物的下一个版本**(migration 023):甲方说「上一个那个还要加东西」、" +
    "而你判断**那是同一个交付物的演进**(不是另一件事)时,填上一个版本的 id —— 版本号自动 +1," +
    "库里会记下这条祖先边。**不给它填 = 一个全新的项目**,与以前那些没有任何关系。" +
    "⚠️ 版本链**不是继承**:新版本不会自动带上上一版的工作项与工件,那些东西要用 `project_read` 自己去读。",
  parameters: Type.Object({
    name: Type.String({ description: "项目名(简短可辨识)" }),
    client: Type.String({ description: "甲方标识" }),
    goal: Type.String({ description: "要达成的目标(与甲方对齐后的结论,不是原始诉求)" }),
    criteria: Type.Array(Type.String({ description: "一条可检验的验收判据" }), {
      description:
        "验收判据(每条**可机械检验**:数字 / 动作 / 可打开验证)。以终为始的工程化 —— " +
        "质检逐条审、交付自检逐条对照、甲方的追问都会锚定到判据。至少一条;写不出可检验判据 = 还没跟甲方对齐",
      minItems: 1,
    }),
    parentProjectId: Type.Optional(Type.String({
      description:
        "上一个版本的 project id —— **仅当这次是同一个交付物的演进**。留空 = 一个全新的项目。",
    })),
  }),
  run(args, ctx): ToolResult {
    const name = requireString(args, "name");
    if (!name.ok) return name.result;
    const client = requireString(args, "client");
    if (!client.ok) return client.result;
    const goal = requireString(args, "goal");
    if (!goal.ok) return goal.result;

    // 验收判据(以终为始的工程化):逐条非空、去重;至少一条。
    // 没有判据的项目 = 「做完没做完」只能凭感觉 —— 这个门把那种项目挡在立项外。
    const criteriaRaw = args["criteria"];
    if (!Array.isArray(criteriaRaw) || criteriaRaw.length === 0) {
      return fail("invalid_args", "criteria 必须是至少一条的验收判据数组(每条可检验)", [
        "示例:[\"交付一份自包含 HTML,双击离线可开\"]",
      ]);
    }
    const seenCriteria = new Set<string>();
    const criteria: string[] = [];
    for (const c of criteriaRaw) {
      if (typeof c !== "string" || c.trim() === "") {
        return fail("invalid_args", "验收判据不能是空串");
      }
      const trimmed = c.trim();
      if (seenCriteria.has(trimmed)) continue;
      seenCriteria.add(trimmed);
      criteria.push(trimmed);
    }

    const id = ctx.newId("pj");
    const at = ctx.now();
    // ── 版本链(migration 023)──────────────────────────────────────
    // ⚠️ **上一版必须是已存在的项目,且它自己不是「别人的下一版」时会怎样** ——
    // 这里**刻意不判**。理由:版本链允许分叉(v3 既可以是 v2 的下一版、也可以
    // 直接挂在 v1 下),而「这条边合不合理」是**业务判断**(§2.11.3:平台不做语义
    // 猜测)。平台只保证那条边**指向一个真实存在的项目** —— 那一条是数据完整性。
    const parentId = readString(args, "parentProjectId") ?? null;
    if (parentId !== null && getProjectRow(ctx.db, parentId) === null) {
      return fail("not_found", `parentProjectId「${parentId}」在库里不存在 —— 拿它当上一版会让这条边指向空气`);
    }
    // ⚠️ **自引用**:不能把项目指向自己(它还没建出来,id 是新的,所以结构上不可能)。
    const version = parentId === null ? 1 : (getProjectRow(ctx.db, parentId)?.version ?? 0) + 1;
    insertProject(ctx.db, {
      id, name: name.value, client: client.value, goal: goal.value,
      acceptanceCriteria: criteria,
      status: "active", createdAt: at, version, parentProjectId: parentId,
    });
    // 立项人自动成为项目成员 —— 否则业务经理建完项目反而不在里面。
    addMember(ctx.db, id, ctx.agent.id, at);
    // **整个组织一起进来**,不是只进立项人。
    // 少了这一行,项目经理/worker/质检不是成员 → 他们的会话建不出来
    // (buildToolContext 的 agent_not_assigned)、`work_create` 也解析不出负责人
    // → 「立项之后组织接手」结构上不可能发生(见 runtime/org.ts 的注释)。
    ensureProjectOrg(ctx.db, id, at);
    // ── 结构化 id 走 `data`,不靠解析 `text` ──────────────────────
    //
    // 宿主必须知道「新项目叫什么 id」:它要把没挂项目的对话的消息迁进新项目、让前端
    // 切过去、并**丢掉没挂项目的对话**(否则那条会话还留着没挂项目的上下文的工具面)。
    // 从下面这行文本里正则抠 id 是脆的(文案改一个字就静默失效),所以走
    // `ToolResult.data` → SDK `details` → `runTurn` 的既有结构化通道
    // (判工具成败本来就是读 details,见 runtime/turn.ts)。
    // 文本仍以 id 开头,人读日志时第一眼也能看到它。
    const versionNote = parentId === null
      ? ""
      : `\n这是上一个项目的 **v${version}**(parent = ${parentId})—— ` +
        "⚠️ 新版本**没有**自动继承上一版的工作项与工件,要用 project_read 去读。";
    return ok(
      `已立项 ${id}「${name.value}」(甲方:${client.value})\n目标:${goal.value}${versionNote}`,
      {
        projectId: id,
        name: name.value,
        client: client.value,
        goal: goal.value,
        version,
        parentProjectId: parentId,
      },
    );
  },
};

/**
 * `project_list` —— 业务经理**唯一**一条「库里有哪些项目」的通路。
 *
 * ── 为什么它之前不存在(2026-10-06 补)──────────────────────────────
 *
 * 真机现场:甲方在没挂项目的对话里谈一个新诉求,业务经理**对已经做过的项目一无所知**
 * —— 它问「你想做什么」,而不是「你要的这个和上次那个美股平台方案是什么关系」。
 *
 * 根因不是提示词,是**它没有任何一条路能查**:`project_read` 要一个**已知的**
 * projectId,而那个 id 从哪来? `project_open` 只管新建。所以这不是「它忘了用」,
 * 是**工具面里缺一条腿**。
 *
 * ⚠️ 归属 `project.read` 而不是新开一个能力:`CAPABILITY_TOOLS` 的闭集与
 * `check:design` 的能力↔工具表是一一对应的,为一个「读」的动作新增能力要动
 * 三处设计文档 —— 而 `project.read` 的语义**正是**「读项目」。
 */
const projectList: PlatformTool = {
  name: "project_list",
  capability: "project.read",
  description:
    "列出你已经和甲方做过的所有项目:名字、状态、交付物份数、版本号与上一版是谁。" +
    "**甲方带着新诉求来的时候先用它** —— 你要能说出「你之前做过什么」," +
    "而不是每次都从零问起。要细节用 `project_read`。",
  parameters: Type.Object({
    status: Type.Optional(Type.String({
      description: "只列某个状态:active / paused / done / abandoned。缺省 = 全部",
    })),
  }),
  run(args, ctx): ToolResult {
    const want = readString(args, "status");
    if (want !== undefined && !isProjectStatus(want)) {
      return fail("invalid_args", `status 只能是 active|paused|done|abandoned(收到「${want}」)`, [
        "active", "paused", "done", "abandoned",
      ]);
    }
    const rows = listProjects(ctx.db, want as Parameters<typeof listProjects>[1]);
    if (rows.length === 0) {
      return ok(want === undefined ? "还没有任何项目。" : `没有状态为 ${want} 的项目。`);
    }
    const countOf = (id: string, kind: string): number =>
      (ctx.db.prepare(
        `SELECT COUNT(*) AS n FROM artifacts WHERE project_id = ? AND kind = ?`,
      ).get(id, kind) as { n: number }).n;

    const lines = rows.map((p) => {
      const parts = [
        `- \`${p.id}\`「${p.name}」· v${p.version} · ${p.status}`,
        `    甲方:${p.client} · 交付物 ${countOf(p.id, "deliverable")} 份`,
        `    目标:${p.goal.length > 120 ? `${p.goal.slice(0, 120)}…` : p.goal}`,
      ];
      if (p.parentProjectId !== null) parts.push(`    ↳ 上一版:${p.parentProjectId}`);
      return parts.join("\n");
    });
    return ok(
      `共 ${rows.length} 个项目:\n${lines.join("\n")}\n\n` +
      "**接着做哪一个、要不要开下一个版本,是你的判断** —— " +
      "甲方说的是新诉求,它和上面哪一个有关只有你知道。",
    );
  },
};

const projectRead: PlatformTool = {
  name: "project_read",
  capability: "project.read",
  description:
    "读项目全貌:成员花名册、工作项分布、未解决阻塞、待决变更。**想了解「这个项目现在什么状况」先用它**,比逐个工具问一遍省得多。",
  parameters: Type.Object({
    projectId: Type.Optional(Type.String({ description: "缺省 = 当前项目" })),
  }),
  run(args, ctx): ToolResult {
    const proj = requireProject(ctx, "project_read");
    if (!proj.ok) return proj.result;
    const pid = readString(args, "projectId") ?? proj.project.id;
    const row = getProjectRow(ctx.db, pid);
    if (row === null) return fail("not_found", `找不到项目 ${pid}`);

    const roster = loadProjectRoster(ctx.db, pid);
    const works = listWorks(ctx.db, pid);
    const byStatus = new Map<string, number>();
    for (const w of works) byStatus.set(w.status, (byStatus.get(w.status) ?? 0) + 1);

    const lines = [
      `# ${row.name}(${row.id})`,
      `- 甲方:${row.client}`,
      `- 状态:${row.status}`,
      `- 目标:${row.goal}`,
      ...row.acceptanceCriteria.length > 0
        ? ["- 验收判据(逐条):", ...row.acceptanceCriteria.map((c, i) => `  ${i + 1}. ${c}`)]
        : [],
      "",
      `## 成员(${roster.length})`,
      ...roster.map((m) => `- ${m.displayName} · ${m.role}${m.specialization ? "/" + m.specialization : ""} (${m.id})`),
      "",
      `## 工作项(${works.length})`,
      ...(byStatus.size === 0
        ? ["- (暂无)"]
        : [...byStatus.entries()].map(([s, n]) => `- ${s}: ${n}`)),
    ];
    return ok(lines.join("\n"));
  },
};

const projectUpdate: PlatformTool = {
  name: "project_update",
  capability: "project.update",
  description:
    "改项目名 / 目标 / 状态(active|paused)。**终态要走 project_close**。注意:要改的是**范围**时应走 change_propose —— 变更管理存在的意义就是不让范围被顺手改掉。",
  parameters: Type.Object({
    projectId: Type.Optional(Type.String({ description: "缺省 = 当前项目" })),
    name: Type.Optional(Type.String()),
    goal: Type.Optional(Type.String()),
    status: Type.Optional(
      Type.Union([Type.Literal("active"), Type.Literal("paused")], {
        description: "只能在这两个非终态之间切",
      }),
    ),
  }),
  run(args, ctx): ToolResult {
    const proj = requireProject(ctx, "project_update");
    if (!proj.ok) return proj.result;
    const pid = readString(args, "projectId") ?? proj.project.id;
    if (getProjectRow(ctx.db, pid) === null) return fail("not_found", `找不到项目 ${pid}`);
    const status = readString(args, "status");
    if (status !== undefined && status !== "active" && status !== "paused") {
      return fail("invalid_args", `status 只能是 active 或 paused(收到「${status}」)`, [
        "active", "paused",
      ]);
    }
    // 项目不存在在 repo 层是静默 no-op(updateProject 的 sets 为空就 return),
    // 所以这里必须先确认它存在,否则「改了一个不存在的项目」看起来像成功。
    const fields: { name?: string; goal?: string; status?: "active" | "paused" } = {};
    const n = readString(args, "name");
    if (n !== undefined) fields.name = n;
    const g = readString(args, "goal");
    if (g !== undefined) fields.goal = g;
    if (status !== undefined) fields.status = status;
    updateProject(ctx.db, pid, fields);
    return ok(`已更新项目 ${pid}:${JSON.stringify(fields)}`);
  },
};

// ── 收口复盘工件(不断更新的工程化)─────────────────────────────────
//
// 「复盘」此前只存在于模型的自述里:收口那句话说完,项目就成了终态,而
// 「这个项目做成了什么、放弃了什么、一共花了多久」散在工作项 / 提问 / 工件
// 各处,读者要自己拼。project_close 成功后平台自动落一条 `note` 工件 ——
// 判据全部来自**库里的结构化行**,平台不替模型总结内容,只把计数摆在一起。
//
// ── 失败形态:收口在前,复盘在后 ─────────────────────────────────
//
// 收口**已经**发生(上一句不可回滚),所以复盘写不成**不回滚收口**,
// 只降级成文本告警 —— 与 `meeting_conclude` 同一条纪律;但**绝不插一行
// 指向不存在正文的记录**(先文件后插行,`tools/artifactBody.ts` §4.3):
// 写文件失败 ⇒ 一行都不插,否则得到「有索引无内容」,而那与「文件被删」
// 在读面上不可区分。

const RETRO_DAY_MS = 86_400_000;

/** 复盘的计数字段。**全部来自库里的结构化列**,没有一项来自模型自述。 */
function projectRetroStats(db: ToolRunContext["db"], pid: string) {
  const works = listWorks(db, pid);
  const cancelled = works.filter((w) => w.status === "cancelled");
  const askRows = db
    .prepare(`SELECT status, COUNT(*) AS n FROM asks WHERE project_id = ? GROUP BY status`)
    .all(pid) as Array<{ status: string; n: number }>;
  const askTotal = askRows.reduce((acc, r) => acc + r.n, 0);
  const askAnswered = askRows.find((r) => r.status === "answered")?.n ?? 0;
  // 与 project_list 的交付物计数同一条 SQL(全 kind='deliverable',不分状态):
  // 两处数字漂开是最难查的一类病,所以判据只有一处写法。
  const deliverables = (
    db.prepare(`SELECT COUNT(*) AS n FROM artifacts WHERE project_id = ? AND kind = 'deliverable'`)
      .get(pid) as { n: number }
  ).n;
  return { works, done: works.filter((w) => w.status === "done").length, cancelled, askTotal, askAnswered, deliverables };
}

function renderProjectRetro(
  project: { readonly id: string; readonly name: string; readonly createdAt: number; readonly closedAt: number | null },
  outcome: "done" | "abandoned",
  reason: string | undefined,
  stats: ReturnType<typeof projectRetroStats>,
): string {
  const lines = [
    `# 复盘:${project.name}`,
    "",
    `- 项目:\`${project.id}\` · 结项方式:${outcome === "done" ? "交付完成(done)" : "放弃(abandoned)"}` +
      (reason !== undefined ? ` — ${reason}` : ""),
    `- 工作项:完成 ${stats.done} 条 · 取消 ${stats.cancelled.length} 条(共 ${stats.works.length} 条)`,
    `- 提问(ask):共 ${stats.askTotal} 条,已答复 ${stats.askAnswered} 条`,
    `- 交付物:${stats.deliverables} 份`,
    `- 历时:${project.closedAt === null ? "(closed_at 读不到)" : renderRetroDuration(project.createdAt, project.closedAt)}` +
      `(${new Date(project.createdAt).toISOString()} → ` +
      `${project.closedAt === null ? "?" : new Date(project.closedAt).toISOString()})`,
  ];
  // 「未做 / 已知限制」只从被取消的工作项里找(取消 = 这块范围不要了,§2.8)。
  // 一条都没有 ⇒ 这一节整段不出现 —— 「没有取消」是事实,不是缺一节。
  if (stats.cancelled.length > 0) {
    lines.push(
      "",
      "## 未做 / 已知限制(被取消的工作项)",
      ...stats.cancelled.map((w) => `- ${w.title}(\`${w.id}\`)`),
    );
  }
  return lines.join("\n");
}

/** 历时天数:一位小数以内,整日不带小数点(`3 天`、`2.5 天`)。 */
function renderRetroDuration(createdAt: number, closedAt: number): string {
  const days = (closedAt - createdAt) / RETRO_DAY_MS;
  const rounded = Math.round(days * 10) / 10;
  return `约 ${rounded} 天`;
}

/**
 * 写复盘工件。成功返回工件 id;失败返回 `problem`(调用方翻译成告警文本,
 * **不回滚收口、也不插行**)。
 */
function writeProjectRetro(
  ctx: ToolRunContext,
  pid: string,
  outcome: "done" | "abandoned",
  reason: string | undefined,
): { readonly artifactId: string } | { readonly problem: string } {
  const project = getProjectRow(ctx.db, pid);
  if (project === null) return { problem: `收口后读不到项目行 ${pid}` };
  const at = ctx.now();
  const stats = projectRetroStats(ctx.db, pid);
  const title = `复盘:${project.name}`;
  const body = renderProjectRetro(project, outcome, reason, stats);
  const artifactId = ctx.newId("art");
  const access = workspaceAccess(ctx);
  if (access === null) return { problem: WORKSPACE_ASSEMBLY_PROBLEM };
  // 先写文件、后插行:写不成 ⇒ 一行都不插(「有索引无内容」不可与「被删」区分)。
  const written = writeArtifactBody(access, { id: artifactId, title, deliverableType: null, content: body });
  if (!written.ok) return { problem: written.problem };
  insertArtifact(ctx.db, {
    id: artifactId,
    projectId: pid,
    conversationId: null,
    kind: "note",
    status: "accepted",
    authorAgentId: ctx.agent.id,
    title,
    bodyPath: written.value.bodyPath,
    bodySha256: written.value.bodySha256,
    bodyBytes: written.value.bodyBytes,
    metadataJson: null,
    createdAt: at,
    updatedAt: at,
  });
  return { artifactId };
}

const projectClose: PlatformTool = {
  name: "project_close",
  capability: "project.close",
  description:
    "关闭项目(终态,不可逆)。done = 交付完成;abandoned = 放弃。**关掉之后项目内能力全部失效**,只剩记忆与代码工具可用。",
  parameters: Type.Object({
    projectId: Type.Optional(Type.String({ description: "缺省 = 当前项目" })),
    outcome: Type.Union([Type.Literal("done"), Type.Literal("abandoned")]),
    reason: Type.Optional(Type.String({ description: "放弃原因(abandoned 时应给)" })),
  }),
  run(args, ctx): ToolResult {
    const proj = requireProject(ctx, "project_close");
    if (!proj.ok) return proj.result;
    const pid = readString(args, "projectId") ?? proj.project.id;
    const outcome = readString(args, "outcome");
    if (outcome !== "done" && outcome !== "abandoned") {
      return fail("invalid_args", `outcome 只能是 done 或 abandoned(收到「${String(outcome)}」)`, [
        "done", "abandoned",
      ]);
    }
    if (getProjectRow(ctx.db, pid) === null) return fail("not_found", `找不到项目 ${pid}`);
    // ── 甲方验收门(029,用户裁决 2026-10-08)────────────────────────
    //
    // 「只有甲方认可了之后,项目才算是结项」。这道门是**机器判据**,不是提示词里的
    // 一句话:模型以为自己验过了不算,申请书上写着 `status='accepted'` 也不算 ——
    // 只有 `delivery_verdicts` 里那一行(甲方在界面上点出来的)才算。
    //
    // ⚠️ **只挡 `done`,不挡 `abandoned`**:放弃不需要甲方点头(那是组织的判断,
    // 而且放弃本身就不承诺交付)。把放弃也拦下来会让「这个项目不做了」变成一件
    // 需要甲方先验收才做得到的事 —— 那是荒谬的。
    //
    // 判据与读面、与收口规则**同源**(`deliveryAcceptance`),所以不可能出现
    // 「页面说还有 2 份等你验收、而工具说可以收口」。
    if (outcome === "done") {
      const current = listArtifacts(ctx.db, pid, {
        kind: "deliverable", status: "accepted", limit: 500,
      });
      const currentIds = new Set(current.map((a) => a.id));
      const acceptance = deliveryAcceptance(ctx.db, pid);
      const pending = acceptance.pending.filter((id) => currentIds.has(id));
      const rejected = acceptance.rejected.filter((id) => currentIds.has(id));
      if (pending.length > 0 || rejected.length > 0) {
        const title = (id: string): string => {
          const a = current.find((x) => x.id === id);
          return a === undefined ? id : `「${a.title}」`;
        };
        const parts: string[] = [];
        if (pending.length > 0) {
          parts.push(
            `${pending.length} 份已经交付给甲方、但甲方还没表态:` +
              pending.map(title).join("、"),
          );
        }
        if (rejected.length > 0) {
          parts.push(
            `${rejected.length} 份被甲方拒收、还没重交:` + rejected.map(title).join("、"),
          );
        }
        return fail(
          "conflict",
          `结项被拒:甲方还没认可这个项目(${parts.join(";")})。` +
            `「已验收」不是作者写下的状态,而是甲方在界面上点出来的裁决 —— ` +
            `平台里只有甲方能写它。请先在项目的「待收货」里让甲方验收;` +
            `被拒收的那些走返工,重交之后会重新交付。`,
          [
            "等甲方在界面上验收(接受 / 要改)",
            "被拒收的:按拒收理由重做一份交付物,平台会再交付一次",
            "如果这件事不该继续:outcome 用 abandoned(放弃不需要甲方验收)",
          ],
        );
      }
      // ── 收口同意门(D6,2026-11-17)────────────────────────────────
      //
      // 「同意收口」必须来自甲方点的那一下:一行 `close_consented_at`
      // (甲方在收口提议卡上点「同意收口」时由平台写入)。业务经理自己的判断、
      // 提示词里的措辞、工件上的任何状态都**不算** —— 与上面的验收门同一条纪律
      // (「代码里写了逻辑 ≠ 它有读者」的反面:这里读的是甲方写下的那一格)。
      // ⚠️ 只挡 `done`,不挡 `abandoned`(同上:放弃不需要甲方点头)。
      const consentRow = getProjectRow(ctx.db, pid);
      if (consentRow !== null && consentRow.closeConsentedAt === null) {
        return fail(
          "conflict",
          `结项被拒:结项不可撤销,而甲方还没有对「结项」本身点过头。` +
            `请先用 ask_client(intent:"close") 向甲方提议结项 —— question 写清做成了什么、` +
            `凭什么可以结项,options 给「同意结项 / 先不结项」两个候选;` +
            `甲方点「同意结项」之后重试 project_close。`,
          [
            'ask_client(intent:"close") 提议结项,等甲方在结项提议卡上点「同意结项」',
            "甲方点了「先不结项」:不要重试结项 —— 按他不满意的地方继续做",
            "这件事不该继续:outcome 用 abandoned(放弃不需要甲方同意)",
          ],
        );
      }
    }
    try {
      closeProject(ctx.db, pid, outcome, ctx.now());
    } catch (err) {
      return fail("conflict", err instanceof Error ? err.message : String(err));
    }
    const reason = readString(args, "reason");
    // 收口复盘工件(本文件上方那一节):写不成只降级成告警,不回滚收口。
    const retro = writeProjectRetro(ctx, pid, outcome, reason);
    const retroNote = "artifactId" in retro
      ? `\n复盘工件:${retro.artifactId}`
      : `\n⚠️ 复盘工件未写入(项目已收尾,这次失败不回滚收口):${retro.problem}`;
    return ok(`项目 ${pid} 已关闭(${outcome})${reason ? ` — ${reason}` : ""}${retroNote}`);
  },
};

// ── work_* ──────────────────────────────────────────────────────

/**
 * 依赖入参的**严格**读法(刻意不用 `readStringArray`)。
 *
 * 两个坑:
 *   1. `readStringArray` 会把非字符串元素**静默过滤掉** —— 模型传
 *      `dependsOn: [123]` 会得到 `[]`,看起来像「依赖清空了」。
 *   2. `dependsOn: "wk_1"`(忘了包成数组)会退化成 `undefined` = 「**没提供**」,
 *      于是「改依赖」的调用静默变成「只改状态」—— 模型以为改好了,库里没动。
 *
 * 所以这里必须区分三件事:**没提供**(`undefined`)/**提供了但不合法**(结构化拒绝)
 * / **合法**(原样交给 `setWorkDeps`,由它去重)。
 */
type DepsArg =
  | { readonly ok: true; readonly value: readonly string[] | undefined }
  | { readonly ok: false; readonly result: ToolResult };

function readDepsArg(args: Readonly<Record<string, unknown>>): DepsArg {
  const raw = args["dependsOn"];
  if (raw === undefined) return { ok: true, value: undefined };
  if (!Array.isArray(raw)) {
    return {
      ok: false,
      result: fail(
        "invalid_args",
        `dependsOn 必须是字符串数组(收到 ${JSON.stringify(raw)})—— ` +
          `给空数组 [] 表示清空依赖;不要给单个字符串`,
      ),
    };
  }
  const out: string[] = [];
  for (const x of raw) {
    if (typeof x !== "string" || x.length === 0) {
      return {
        ok: false,
        result: fail(
          "invalid_args",
          `dependsOn 的每个元素都必须是非空字符串(收到 ${JSON.stringify(x)})`,
        ),
      };
    }
    out.push(x);
  }
  return { ok: true, value: out };
}

/**
 * 把写口 `updateWorkStatus` 的结构化结果翻译成给模型看的几行。
 *
 * `work_update` 与 `report` **共用**这一段 —— 理由与写口共用一个理由:
 * 两处各写一遍,迟早一处漏掉「迁移被拒」或「事件没落库」,而漏掉的表现是静默的。
 */
function statusNote(r: Extract<WorkStatusChange, { ok: true }>): string[] {
  const lines: string[] = [];
  if (!r.changed) lines.push(`(已经是「${r.to}」,没有变化)`);
  for (const d of r.deferred) {
    lines.push(
      `⚠️ 本应记入「待交代队列」的事件(${d.kind})**没有落库**:${d.detail}` +
        ` —— 代码侧已经写出来了,要等那笔迁移放宽 CHECK`,
    );
  }
  return lines;
}

/** 写口拒绝时的翻译:非法迁移回灌合法下一跳(8-F),其余按原因给码。 */
function statusChangeFailure(r: Extract<WorkStatusChange, { ok: false }>): ToolResult {
  if (r.reason === "not_found") return fail("not_found", r.message);
  return fail("conflict", r.message, r.allowed);
}

/**
 * 「取消一个有后继依赖的工作项」时的**非阻塞警告**(任务 1.2 的落点)。
 *
 * **是警告不是拒绝** —— 拒绝会挡住合法的「这块不要了」(§2.8 的语义就是范围缩掉,
 * 不是失败)。但下游必须被告知:它们的 `depState.cancelled` 会多一条(取消不阻塞
 * 开工,但要可见),而且 —— 如果它们等的其实是**新的那一份** —— 现在可以用
 * `work_update` 的 `dependsOn` 把边指过去。
 *
 * 这最后一句正是真机事故里项目经理当时做不到的事:依赖边改不了,于是只能
 * 「取消旧的 + 新建一份」,而重建时把 `dependsOn` 写成了刚取消的那个旧 id,
 * 留下一条指向 `cancelled` 的悬空边(用户数据已复核)。
 */
function cancelWarning(db: ToolRunContext["db"], workId: string): string[] {
  const dependents = listDependents(db, workId);
  if (dependents.length === 0) return [];
  const lines = [
    "",
    `⚠️ **非阻塞警告**:有 ${dependents.length} 条工作项依赖着它 —— ` +
      `取消**不会**自动改它们(取消照样生效,这里只是告诉你):`,
    ...dependents.map((id) => {
      const w = getWork(db, id);
      return w === null ? `- ${id}(已不存在?)` : `- [${w.status}] ${w.id} · ${w.title}`;
    }),
    "它们的前置从此是「已取消」:不阻塞开工,但下游会看到「前置被取消、输入少了一块」。",
    "**若它们等的其实是另一份工作项**,用 `work_update` 的 `dependsOn` 把边指过去 —— " +
      "依赖边现在可以改了,不需要「取消旧的 + 新建一份」。",
  ];
  return lines;
}

/**
 * 负责人只能是**执行角色**(`EXECUTOR_ROLES` = 研究工 / 编码工)。
 *
 * ── 为什么在调用期拒收,而不是让它建出来 ─────────────────────────
 *
 * 真机现场:项目经理把「与甲方对齐业务场景」派给了 `business_manager`,
 * 那条工作项至今 `open` —— 因为平台**只为执行角色跑工作项**
 * (`runWorkItem.checkRunnable` 拒绝别的角色),而它也不会让「项目零工作项」
 * 为真(项目里确实有工作项),于是它谁也不叫醒。
 *
 * `work_create` 的 `assigneeRole` 此前只是一个自由字符串(类型是 `Type.String`,
 * 角色名只是**给模型看的提示**,不是约束),所以这条路是敞开的。
 *
 * ⚠️ **2026-10-08:合法值从「一个」变成「两个」,而判据改成读常量。**
 * 之前是硬编码的 `role === "worker"` —— 那种写法在角色集变化时**不会报错**,
 * 只会让新的执行角色被静默拒收(「编码工怎么派都派不出去」)。现在合法值由
 * `EXECUTOR_ROLES` 推导,`fail` 回灌的也是同一份清单。
 *
 * 结构化拒绝 + 回灌合法值(8-F:拒绝必须让模型能据此自纠)。
 * `work_assign` 走同一条判定 —— 设计 1 §3.3 明写「改派与分派走同一条解析路径」,
 * 只堵创建那条,改派照样能把工作项变成没人能执行的孤儿。
 */
function requireExecutorRole(args: Readonly<Record<string, unknown>>): ToolResult | null {
  const role = args["assigneeRole"];
  if (isExecutorRole(role)) return null;
  return fail(
    "invalid_args",
    `负责人只能是**执行角色**(收到「${String(role)}」)。合法值:` +
      EXECUTOR_ROLES.map((r) => `**${r}**`).join(" / ") +
      `(前者产出文档类交付物,后者产出代码服务)。` +
      `工作项的意义就是被**执行**:business_manager / project_manager / quality_reviewer ` +
      `都不执行工作项,平台也不会为他们唤醒执行(那条工作项会永远停在 open)。` +
      `要请别的角色做一件事,用 ask_role 提问;要调度已有工作项,用 work_assign 改组内分工。`,
    [...EXECUTOR_ROLES],
  );
}

const workCreate: PlatformTool = {
  name: "work_create",
  capability: "work.create",
  description:
    "拆解出一个工作项并**指定负责人与依赖**。负责人必填,而且只能是**执行角色**" +
    `(${EXECUTOR_ROLES.join(" / ")})—— business_manager / project_manager / ` +
    "quality_reviewer 都不执行工作项。开工前先 board_list 查重,重复拆解是最常见也最贵的失败。" +
    `要事第一:priority 给 0(最紧急)– 9(最低)的档位,缺省 ${DEFAULT_WORK_PRIORITY} —— ` +
    "同优先级内保持创建次序,数字小的先被平台派发。",
  parameters: Type.Object({
    projectId: Type.Optional(Type.String({ description: "缺省 = 当前项目" })),
    title: Type.String(),
    goal: Type.String({ description: "要产出什么 + 怎么算做完(可验证的判据)" }),
    assigneeRole: Type.String({
      description:
        `执行角色:${EXECUTOR_ROLES.join(" | ")}。` +
        "`research_worker` = 产出文档 / 伪代码 / 架构图 / 汇报材料(HTML 报告);" +
        "`coding_worker` = 写代码,交付可独立部署到 Docker 的代码服务(git 仓库)。",
    }),
    assigneeSpec: Type.Optional(Type.String({ description: "执行角色的领域细分:engineering | algorithm | data" })),
    dependsOn: Type.Optional(Type.Array(Type.String(), { description: "前置工作项 id" })),
    parentWorkId: Type.Optional(Type.String({ description: "父工作项(做工作分解树时给)" })),
    priority: Type.Optional(Type.Number({
      description:
        `优先级:${WORK_PRIORITY_MIN}(最紧急)– ${WORK_PRIORITY_MAX}(最低),缺省 ${DEFAULT_WORK_PRIORITY}。` +
        "排空器同优先级内保持创建次序、数字小的先派;越界收进边界,非整数取最近的整数",
    })),
    acceptanceCriteria: Type.Optional(Type.Array(Type.String(), {
      description:
        "验收判据(037,逐条):这条工作项**做成什么样算做完**。每条一个可检验的句子" +
        "(质检逐条对照、甲方确认开工时逐条看到)。缺省 = 没有结构化判据,质检只能对照 goal 散文",
    })),
  }),
  run(args, ctx): ToolResult {
    const proj = requireProject(ctx, "work_create");
    if (!proj.ok) return proj.result;
    const pid = readString(args, "projectId") ?? proj.project.id;
    const title = requireString(args, "title");
    if (!title.ok) return title.result;
    const goal = requireString(args, "goal");
    if (!goal.ok) return goal.result;
    const roleError = requireExecutorRole(args);
    if (roleError !== null) return roleError;

    // 参数**先读后建**:形状不对时不该先造出一条没有依赖的工作项。
    const depsArg = readDepsArg(args);
    if (!depsArg.ok) return depsArg.result;
    const deps = depsArg.value ?? [];
    const priorityArg = readPriorityArg(args);
    if (!priorityArg.ok) return priorityArg.result;
    const criteriaArg = readAcceptanceArg(args);
    if (!criteriaArg.ok) return criteriaArg.result;

    const resolved = resolveAssignee(
      ctx.db, pid, args["assigneeRole"], args["assigneeSpec"],
    );
    if (!resolved.ok) {
      return fail("not_found", `无法确定负责人:${resolved.message}`, resolved.alternatives);
    }

    const parentWorkId = readString(args, "parentWorkId");
    if (parentWorkId !== undefined && getWork(ctx.db, parentWorkId) === null) {
      return fail("not_found", `找不到父工作项 ${parentWorkId}`);
    }

    const id = ctx.newId("wk");
    const at = ctx.now();
    // 职责的工作间(039):甲方在设置页设下这条职责,就是**预先授权**了这个范围内的活
    // 自动开工 ⇒ 这里建出来的工作项直接是「已确认」。普通项目里 D3 那道「确认之前
    // 一个 token 都不花」的硬档一个字没动(`confirmed_at` 仍然只有 HTTP 端点能写)。
    const preApproved = dutyOfProject(ctx.db, pid) !== null;
    try {
      insertWork(ctx.db, {
        id, projectId: pid, parentWorkId: parentWorkId ?? null,
        title: title.value, goal: goal.value, status: "open",
        ...(priorityArg.value !== undefined ? { priority: priorityArg.value } : {}),
        ...(criteriaArg.value !== undefined ? { acceptanceCriteria: criteriaArg.value } : {}),
        ...(preApproved ? { confirmedAt: at } : {}),
        assigneeAgentId: resolved.agentId, createdAt: at, updatedAt: at,
      });
    } catch (err) {
      return fail("internal", err instanceof Error ? err.message : String(err));
    }

    // 依赖**与 `work_update` 共用同一段代码**(`setWorkDeps`)—— 环检测、跨项目、
    // 不存在三种拒绝在两处必须是同一套判据,否则创建时拦得住的环,改依赖时放过去。
    // `setWorkDeps` 失败时**一个字节都没写**(先判后写),所以这里只需要删掉工作项本身。
    const depResult = setWorkDeps(ctx.db, id, deps);
    if (!depResult.ok) {
      ctx.db.prepare(`DELETE FROM works WHERE id = ?`).run(id);
      return fail("conflict", `创建工作项失败:${depResult.message}(已回滚)`);
    }

    return ok(
      `已创建 ${id}「${title.value}」→ 负责 ${resolved.agentId}` +
        (priorityArg.value !== undefined ? `\n优先级:${priorityArg.value}` : "") +
        (depResult.added.length > 0 ? `\n前置:${depResult.added.join(", ")}` : "") +
        (preApproved ? "\n(这里是职责的工作间:甲方设职责时已预先授权,这一条不用再等他确认开工)" : ""),
    );
  },
};

const workUpdate: PlatformTool = {
  name: "work_update",
  capability: "work.update",
  description:
    "改工作项的**状态**、**依赖边**或**优先级**(至少给一个)。" +
    `状态闭集:${WORK_STATUSES.join(" | ")},而且**迁移必须合法**:` +
    "open / in_progress / blocked 三态互通、也都能直接到任一终态;" +
    "done 只能退回 in_progress(审查后打回重做);failed 只能退回 in_progress(重试);" +
    "cancelled 是**终态,没有出边** —— 范围重新需要时新建一条,不要复活旧的。" +
    "`dependsOn` 是**整体替换**(给 [] = 清空依赖),环检测与 work_create 同一套;" +
    "**改依赖不需要「取消旧的 + 新建一份」**。" +
    `priority(${WORK_PRIORITY_MIN}–${WORK_PRIORITY_MAX},数字小 = 更紧急)改的是派发次序 —— ` +
    "要事有变时改它,而不是取消重建。" +
    "**状态变更是 report 的前置** —— 只口头汇报不落库,进度就只存在于对话里。",
  parameters: Type.Object({
    workId: Type.String(),
    status: Type.Optional(Type.String({ description: WORK_STATUSES.join(" | ") })),
    dependsOn: Type.Optional(
      Type.Array(Type.String(), {
        description: "整体替换这条工作项的前置工作项 id 集合(给 [] 清空依赖)",
      }),
    ),
    priority: Type.Optional(Type.Number({
      description:
        `优先级:${WORK_PRIORITY_MIN}(最紧急)– ${WORK_PRIORITY_MAX}(最低)。` +
        "排空器数字小的先派;越界收进边界,非整数取最近的整数",
    })),
    acceptanceCriteria: Type.Optional(Type.Array(Type.String(), {
      description:
        "验收判据(037)的**整体替换**(与 dependsOn 同一条语义,给 [] = 清空)。" +
        "拆解后发现判据给错/给漏时改它,不要靠追加 goal 文本",
    })),
  }),
  run(args, ctx): ToolResult {
    const workId = requireString(args, "workId");
    if (!workId.ok) return workId.result;
    const found = loadWorkOrFail(ctx, workId.value);
    if (isToolResult(found)) return found;

    const statusArg = readString(args, "status");
    if (statusArg !== undefined && !isWorkStatus(statusArg)) {
      return fail("invalid_args", `未知状态「${statusArg}」`, WORK_STATUSES);
    }
    const depsArg = readDepsArg(args);
    if (!depsArg.ok) return depsArg.result;
    const priorityArg = readPriorityArg(args);
    if (!priorityArg.ok) return priorityArg.result;
    const criteriaArg = readAcceptanceArg(args);
    if (!criteriaArg.ok) return criteriaArg.result;
    if (
      statusArg === undefined && depsArg.value === undefined &&
      priorityArg.value === undefined && criteriaArg.value === undefined
    ) {
      return fail(
        "invalid_args",
        "work_update 至少要给 status、dependsOn、priority、acceptanceCriteria 之一 —— 都不给等于什么都不改",
      );
    }

    const before = getWork(ctx.db, workId.value)!;
    const status = statusArg as WorkStatus | undefined;

    // ── 顺序:先判(纯读)→ 再写依赖/优先级 → 最后写状态 ──
    // 先判一次迁移合法性(用写口那同一个 `checkWorkTransition`,规则不复制),
    // 于是「状态非法」时**一个字节都不写** —— 否则会留下「依赖改了、状态没改」
    // 这种事后看不出来的半成品。
    if (status !== undefined) {
      const check = checkWorkTransition(workId.value, before.status, status);
      if (!check.ok) return fail("conflict", check.message, check.allowed);
    }

    const lines: string[] = [];
    if (depsArg.value !== undefined) {
      const r = setWorkDeps(ctx.db, workId.value, depsArg.value);
      if (!r.ok) {
        return fail(
          "conflict",
          `依赖没有改动(一个字节都没写):${r.message}`,
          listDeps(ctx.db, workId.value),
        );
      }
      lines.push(
        `依赖已整体替换:${r.deps.length > 0 ? r.deps.join(", ") : "(无前置)"}` +
          `(新增 ${r.added.length} · 移除 ${r.removed.length})`,
      );
    }

    if (priorityArg.value !== undefined) {
      const r = setWorkPriority(ctx.db, workId.value, priorityArg.value, ctx.now());
      // not_found 在这里理论不可达(loadWorkOrFail 已确认存在),但不许用 `!`
      // 糊过去 —— 写口是结构化的,调用方也结构化接。
      if (!r.ok) return fail("not_found", r.message);
      lines.push(
        r.changed
          ? `优先级:${r.from} → ${r.to}(数字小 = 更紧急,先被派发)`
          : `(优先级已经是「${r.to}」,没有变化)`,
      );
    }

    if (criteriaArg.value !== undefined) {
      // 判据(037):整体替换,与 dependsOn 同一条语义。放在状态写之前 ——
      // 它不是流水线状态迁移,不触发 work_status_changed 语义,失败也留不下
      // 半成品(单列替换,一个 UPDATE)。
      const changed = updateWorkAcceptance(ctx.db, workId.value, criteriaArg.value);
      if (!changed) return fail("not_found", `找不到工作项 ${workId.value}(判据没有写入)`);
      lines.push(
        criteriaArg.value.length > 0
          ? `验收判据已整体替换(${criteriaArg.value.length} 条)`
          : "验收判据已清空(这条工作项没有结构化判据了)",
      );
    }

    if (status !== undefined) {
      const r = updateWorkStatus(ctx.db, workId.value, status, ctx.now());
      if (!r.ok) return statusChangeFailure(r);
      lines.unshift(`工作项 ${workId.value} → ${status}`);
      lines.push(...statusNote(r));
      if (status === "cancelled") lines.push(...cancelWarning(ctx.db, workId.value));
      // 活干完即停(2026-11-28):执行那一轮(`runWorkItem`,任务开头是 `# 工作项 <id>`)里,
      // 状态一变终态,平台就在这一步结束这一轮(`runtime/execution.ts` 的 `workFinishedByCall`)。
      // ⚠️ 工具层**不知道调用者这一轮在干什么** —— 项目经理退役失败项、执行者顺手取消
      // 别的条目,走的都是这里,而那些回合并不会停。所以这句话必须对每种调用者都成立:
      // 只陈述事实 + 写明条件,不许写成「你这一轮到此为止」。
      if (isTerminalWorkStatus(status)) {
        lines.push(
          `**这条工作项已到终态。**如果这一轮就是在执行它(任务开头是 \`# 工作项 ${workId.value}\`),` +
            "平台会在这一步结束这一轮 —— 之后再调的工具不会被执行;该写的工件、该记的经验都应当在之前做完。",
        );
      }
    }
    return ok(lines.join("\n"));
  },
};

const workAssign: PlatformTool = {
  name: "work_assign",
  capability: "work.assign",
  description:
    "改派工作项。与 work_create 走同一套负责人解析与同一条约束:目标必须是**执行角色**" +
    `(${EXECUTOR_ROLES.join(" / ")})—— 改派给不执行工作项的角色,等于把它变成没人能跑的孤儿。`,
  parameters: Type.Object({
    workId: Type.String(),
    assigneeRole: Type.String({ description: `执行角色:${EXECUTOR_ROLES.join(" | ")}` }),
    assigneeSpec: Type.Optional(Type.String()),
    reason: Type.Optional(Type.String()),
  }),
  run(args, ctx): ToolResult {
    const workId = requireString(args, "workId");
    if (!workId.ok) return workId.result;
    const found = loadWorkOrFail(ctx, workId.value);
    if (isToolResult(found)) return found;
    const w = getWork(ctx.db, workId.value)!;
    const roleError = requireExecutorRole(args);
    if (roleError !== null) return roleError;

    const resolved = resolveAssignee(ctx.db, w.projectId, args["assigneeRole"], args["assigneeSpec"]);
    if (!resolved.ok) {
      return fail("not_found", `无法确定改派目标:${resolved.message}`, resolved.alternatives);
    }
    assignWork(ctx.db, workId.value, resolved.agentId, ctx.now());
    const reason = readString(args, "reason");
    return ok(`工作项 ${workId.value} 已改派给 ${resolved.agentId}${reason ? `(${reason})` : ""}`);
  },
};

const workList: PlatformTool = {
  name: "work_list",
  capability: "work.list",
  description: "列工作项,可按状态与负责人过滤。开工前查重用它。",
  parameters: Type.Object({
    projectId: Type.Optional(Type.String({ description: "缺省 = 当前项目" })),
    status: Type.Optional(Type.String({ description: WORK_STATUSES.join(" | ") })),
    assigneeRole: Type.Optional(Type.String()),
    assigneeSpec: Type.Optional(Type.String()),
    rootsOnly: Type.Optional(Type.Boolean({ description: "只要顶层工作项" })),
    limit: Type.Optional(Type.Number()),
  }),
  run(args, ctx): ToolResult {
    const proj = requireProject(ctx, "work_list");
    if (!proj.ok) return proj.result;
    {
      const pid = readString(args, "projectId") ?? proj.project.id;
      const status = readString(args, "status");
      if (status !== undefined && !isWorkStatus(status)) {
        return fail("invalid_args", `未知状态「${status}」`, WORK_STATUSES);
      }
      let assigneeAgentId: string | undefined;
      if (args["assigneeRole"] !== undefined) {
        const r = resolveAssignee(ctx.db, pid, args["assigneeRole"], args["assigneeSpec"]);
        if (!r.ok) return fail("not_found", r.message, r.alternatives);
        assigneeAgentId = r.agentId;
      }
      const rows = listWorks(ctx.db, pid, {
        ...(status !== undefined ? { status: status as WorkStatus } : {}),
        ...(assigneeAgentId !== undefined ? { assigneeAgentId } : {}),
        ...(args["rootsOnly"] === true ? { rootsOnly: true } : {}),
      });
      const limit = readNumber(args, "limit") ?? 50;
      const shown = rows.slice(0, Math.min(Math.max(limit, 1), 200));
      if (shown.length === 0) return ok(`项目 ${pid} 没有匹配的工作项`);
      return ok(
        `共 ${rows.length} 条(显示 ${shown.length}):\n` +
          shown.map((w) => renderWork(ctx.db, w)).join("\n"),
      );
    }
  },
};

const workRead: PlatformTool = {
  name: "work_read",
  capability: "work.read",
  description: "读工作项详情:目标、负责人、前置依赖的三种状态(满足/失败/仍在跑)。",
  parameters: Type.Object({ workId: Type.String() }),
  run(args, ctx): ToolResult {
    {
      const workId = requireString(args, "workId");
      if (!workId.ok) return workId.result;
      const found = loadWorkOrFail(ctx, workId.value);
      if (isToolResult(found)) return found;
      const w = getWork(ctx.db, workId.value)!;
      const deps = listDeps(ctx.db, workId.value);
      const st = depState(ctx.db, workId.value);
      return ok(
        [
          `# ${w.title}(${w.id})`,
          `- 状态:${w.status}`,
          `- 项目:${w.projectId}`,
          `- 负责:${w.assigneeAgentId}`,
          `- 父项:${w.parentWorkId ?? "(顶层)"}`,
          `- 优先级:${w.priority}(0=最紧急 … 9=最低;数字小的先被派发)`,
          `- 目标:${w.goal}`,
          "",
          `## 前置依赖(${deps.length})`,
          `- 已满足:${st.satisfied.join(", ") || "(无)"}`,
          `- **已失败(永远等不到)**:${st.failed.join(", ") || "(无)"}`,
          `- **已取消(不阻塞,但你该知道)**:${st.cancelled.join(", ") || "(无)"}`,
          `- 仍在跑:${st.pending.join(", ") || "(无)"}`,
          ...(st.missing.length > 0 ? [`- ⚠️ 依赖的目标不存在:${st.missing.join(", ")}`] : []),
        ].join("\n"),
      );
    }
  },
};

const report: PlatformTool = {
  name: "report",
  capability: "work.report",
  description:
    "汇报进度。**这是向上同步的标准动作** —— 它把状态写进库里,而口头汇报只存在于对话中。",
  parameters: Type.Object({
    workId: Type.String(),
    summary: Type.String({ description: "进展摘要(要能被事后读懂)" }),
    status: Type.Optional(Type.String({ description: WORK_STATUSES.join(" | ") })),
  }),
  run(args, ctx): ToolResult {
    const workId = requireString(args, "workId");
    if (!workId.ok) return workId.result;
    const found = loadWorkOrFail(ctx, workId.value);
    if (isToolResult(found)) return found;
    const summary = requireString(args, "summary");
    if (!summary.ok) return summary.result;

    const status = readString(args, "status");
    const lines = [`已记录 ${workId.value} 的进度报告:${summary.value}`];
    if (status !== undefined) {
      if (!isWorkStatus(status)) return fail("invalid_args", `未知状态「${status}」`, WORK_STATUSES);
      // 走**同一个写口** —— 于是 report 与 work_update 受同一张迁移表约束
      // (设计 §2.7:状态机此前只是「一个闭集 + 一个写口」,两个工具都能绕过限制)。
      const r = updateWorkStatus(ctx.db, workId.value, status, ctx.now());
      if (!r.ok) return statusChangeFailure(r);
      lines.push(`工作项 ${workId.value} → ${status}`, ...statusNote(r));
      if (status === "cancelled") lines.push(...cancelWarning(ctx.db, workId.value));
    }
    return ok(lines.join("\n"));
  },
};

export const PROJECT_WORK_TOOLS: readonly PlatformTool[] = [
  projectOpen, projectList, projectRead, projectUpdate, projectClose,
  workCreate, workUpdate, workAssign, workList, workRead, report,
];
