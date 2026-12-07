/**
 * 平台运行时 · 上下文组装(ADR-001 §2 Q3)
 *
 * ── 为什么单独一个模块 ──────────────────────────────────────────
 *
 * 工具需要 `db / agent / project / now / newId / memory / client` 七项。这是
 * **装配职责**,不该散落在每个调用点 —— 散开之后「谁给 projectId」就会有多种
 * 写法,而 scope 门的正确性完全依赖它。
 *
 * ── 为什么 projectId 必须显式传 ─────────────────────────────────
 *
 * 明确不做「当前项目」的隐式全局。一个 agent 可能同时在多个项目里(设计 1
 * §4.3 的 scope 门正是为此存在),隐式全局会让「这个工具调用属于哪个项目」
 * 变得不可判定 —— 而那是授权、留痕、审计三件事的共同前提。
 */
import type Database from "better-sqlite3";
import { getAgent } from "../storage/repo/agents.js";
import { loadProjectForAuthz } from "../storage/repo/projects.js";
import { loadProjectRoster } from "../storage/repo/projects.js";
import { ROLE_SPECS, isProjectRole, type ProjectRole } from "../identity/role.js";
import { solveToolset, type Agent, type Project, type ToolSetFile } from "../harness/authorize.js";
import type { McpGrantFile } from "../mcp/grants.js";
import { solveMcpFor } from "../mcp/solve.js";
import type { SecretStore } from "../mcp/secrets.js";
import type { Capability, ToolName } from "../harness/capability.js";
import type { MemoryPort } from "../memory/port.js";
import type { ClientChannel } from "../client/port.js";
import type { CodeServicePort } from "../codeservice/port.js";
import type { FeishuDocsPort } from "../feishu/port.js";
import type { WorkspacePort } from "../workspace/port.js";
import type { ToolRunContext } from "../tools/types.js";

import type { McpSolution } from "../mcp/solve.js";

/** 进程级依赖。会话工厂持有一份,每次工具调用按 agent + project 组装。 */
export interface RuntimeDeps {
  readonly db: Database.Database;
  readonly memory?: MemoryPort;
  readonly client?: ClientChannel;
  /**
   * 代码服务的核对面。缺省 = **没有接线**:那时写 `code_service` 交付物会被
   * 拒绝并说明是装配错误(`tools/types.ts` 的 `codeService` 注释)。
   * 生产由 `bootPlatform` 注入真实现(`codeservice/git.ts`)。
   */
  readonly codeService?: CodeServicePort;
  /**
   * **工作区**(设计 `docs/DESIGN-WORKSPACE.md` §4.3)。
   *
   * 与 `codeService` 同一条理由:工件正文 2026-10-08 起落成项目仓里的文件,
   * 工具层必须有写盘能力。缺省 = 没有接线,那时 `board_write` / `ask_client` /
   * `answer` / `meeting_conclude` 会**拒绝并如实报装配错误**,而不是静默不落盘。
   * 生产由 `bootPlatform` 注入真实现(`workspace/git.ts`)。
   *
   * ⚠️ 它与 {@link workspaceRoot} **成对**:端口提供能力,根提供「相对哪个根」。
   */
  readonly workspace?: WorkspacePort;
  /**
   * **工作根**(绝对路径)。项目根 = `<workspaceRoot>/projects/<projectId>`
   * (`workspace/root.ts` 的 `projectWorkspaceRoot`)。
   *
   * ⚠️ **必须与会话 `cwd` 用同一个根** —— 否则会话在项目目录里跑,
   * 而平台把工件写到了工作根下面另一个地方,两边都"看起来正常"。
   */
  readonly workspaceRoot?: string;
  /** 时钟注入(测试可控) */
  readonly now?: () => number;
  /** id 生成注入(测试可复现) */
  readonly newId?: (prefix: string) => string;
  /** 用户可编辑的工具集合文件内容(缺省 = 出厂行为) */
  readonly toolSetFor?: (role: ProjectRole) => ToolSetFile | undefined;
  /**
   * **数据目录**。MCP 那一层的三个文件(`harness/mcp/{servers,secrets}.json`
   * 与 `{role}.json`)都在它下面。
   *
   * ⚠️ **可选**:只挂 HTTP 的装配与不少单元测试不注入它,那时 MCP 一律解成
   * 「零 server」——而不是去猜一个默认目录(猜错 = 把配置读到了别处)。
   */
  readonly dataDir?: string;
  /**
   * **角色对 MCP server 的授权**(`<dataDir>/harness/mcp/{role}.json` 的内容)。
   *
   * 与 {@link toolSetFor} 同一个理由、同一种实现:生产是 `mcpForDataDir(dataDir)`,
   * **每次建会话现读盘**——缓存正是「用户改了没效果」的来源(7-B)。
   *
   * ⚠️ **方向与 `toolSetFor` 相反**:这里缺省 = **零授权**(不是「全放行」)。
   * 授权文件是增量机制,坏文件/缺文件都退化到更严的一侧,理由见
   * `mcp/grants.ts` 文件头。
   */
  readonly mcpFor?: (role: ProjectRole) => McpGrantFile | undefined;
  /**
   * **secret 存取端口**(MCP 那一层;生产由 `bootPlatform` 用真 `Keyring` 注入)。
   *
   * ⚠️ **缺省 = 不解密** —— 那时 `servers.json` 里写的 `${VAR}` 引用原样交给 pi
   * (它自己从进程环境解析)。这不是「静默降级成空凭据」:`${VAR}` 本来就是
   * 不需要平台参与的引用形式。明文 secret 只能经 Keyring 落盘,没有第二条路。
   *
   * 为什么是端口而不是直接用 `Keyring`:`Keyring` 在 `bootPlatform` 内部 new,
   * **没有挂到 `RuntimeDeps` 上**(它只被 `SettingsStore` 持有);而且这个端口
   * 只有 `seal` / `open` 两个动作,类型层就堵掉了「顺手把明文打出来」。
   */
  readonly secretStore?: SecretStore;
  /**
   * 状态迁移的门铃(排空器的触发点之一)。**不携带状态**,只说「去查一下」。
   *
   * 它由工具派发器在**可能改变流水线状态**的调用成功之后敲一次
   * (清单见 `runtime/dispatcher.ts` 的 `NUDGE_CAPABILITIES`);宿主收到之后
   * 让排空器重新查库。缺省时没有门铃 —— 定时器兜底,功能不受影响,只是慢一点。
   */
  readonly onStateChange?: () => void;
  /**
   * **飞书文档端口**(041,2026-11-29):`deliverable_publish` 与「没放到飞书不交付」
   * 那条判据背后的那一面。缺省 = **没有接线**:那时 `deliverable_publish` 拒绝并如实
   * 报装配错误,排空器的发布规则与交付条件也**不生效**(旧行为)。生产由 CLI 启动
   * 路径注入真实现(`runPlatformServe`),宿主级测试注入假的进程层。
   */
  readonly feishuDocs?: FeishuDocsPort;
}

export type AssemblyFailure =
  | { readonly ok: false; readonly reason: "no_such_agent"; readonly detail: string }
  | { readonly ok: false; readonly reason: "no_such_project"; readonly detail: string }
  | { readonly ok: false; readonly reason: "agent_not_assigned"; readonly detail: string }
  | { readonly ok: false; readonly reason: "role_unknown"; readonly detail: string };

export type AssemblyResult =
  | {
      readonly ok: true;
      readonly ctx: ToolRunContext;
      /** `null` = 没挂项目的对话(第一个项目之前)。见 `projectId` 的说明。 */
      readonly project: Project | null;
    }
  | AssemblyFailure;

/**
 * 把库里的 agent 行转成领域 `Agent`。
 *
 * **仓储层会在遇到未定义角色时抛错**(那是它的边界校验),而装配层要把那个抛错
 * 转成**结构化失败** —— 否则一次数据损坏会以异常形式穿透整个会话建立路径,
 * 而调用方本可以如实报「这个 agent 的角色不认识」。
 */
type LoadAgentResult =
  | { readonly kind: "ok"; readonly agent: Agent }
  | { readonly kind: "missing" }
  | { readonly kind: "role_unknown"; readonly rawRole: string };

function loadAgent(db: Database.Database, agentId: string): LoadAgentResult {
  let row;
  try {
    row = getAgent(db, agentId);
  } catch (err) {
    // 仓储的闭合集校验失败 —— 把原始角色尽量捞出来放进错误信息
    const m = err instanceof Error ? err.message.match(/「([^」]*)」/) : null;
    return { kind: "role_unknown", rawRole: m?.[1] ?? "(未知)" };
  }
  if (row === null) return { kind: "missing" };
  if (!isProjectRole(row.role)) return { kind: "role_unknown", rawRole: row.role };
  return {
    kind: "ok",
    agent: {
      id: row.id,
      role: row.role,
      displayName: row.displayName,
      ...(row.specialization !== null ? { specialization: row.specialization } : {}),
    },
  };
}

/**
 * 组装一次工具调用所需的上下文。
 *
 * ── `projectId === null` = 没挂项目的上下文(第一个项目之前)────────────────
 *
 * 那条 `project_id IS NULL` 的没挂项目的对话还没有任何项目可校验,所以:
 *   - **只校验 agent 存在**(以及它的角色能认出来);
 *   - 跳过项目校验与成员校验(没有项目,也没有花名册);
 *   - 返回的 ctx 里 `project` 为 `null`。
 *
 * 为什么这样是安全的:没挂项目的上下文下能拿到的工具面由 `solveToolset(agent, null)` 决定,
 * 只有 `project.open` / `memory.read` / `memory.write`(见 harness/authorize.ts 的
 * `INTAKE_CAPABILITIES`);「成员校验」防的是「不属于该项目的 agent 拿到该项目的
 * 工具面」,而没挂项目的上下文根本没有项目可拿。
 *
 * **失败一律显式返回原因,不做兜底**:
 *   - agent 不存在 / 角色未知 → no_such_agent / role_unknown
 *   - 项目不存在 → no_such_project
 *   - **agent 不在项目里 → agent_not_assigned** —— 这一条是关键:
 *     不校验的话,一个不属于该项目的 agent 能拿到该项目的 ctx,于是
 *     `solveToolset` 的 scope 门形同虚设(它只看 project.status)。
 */
export function buildToolContext(
  deps: RuntimeDeps,
  agentId: string,
  projectId: string | null,
): AssemblyResult {
  const loaded = loadAgent(deps.db, agentId);
  if (loaded.kind === "missing") {
    return { ok: false, reason: "no_such_agent", detail: `找不到 agent ${agentId}` };
  }
  if (loaded.kind === "role_unknown") {
    return {
      ok: false,
      reason: "role_unknown",
      detail: `agent ${agentId} 的角色「${loaded.rawRole}」未定义 —— ROLE_SPECS 里没有它,授权无从判定`,
    };
  }
  const agent = loaded.agent;

  const base = {
    db: deps.db,
    agent,
    now: deps.now ?? (() => Date.now()),
    newId: deps.newId ?? defaultNewId,
    ...(deps.memory !== undefined ? { memory: deps.memory } : {}),
    ...(deps.client !== undefined ? { client: deps.client } : {}),
    ...(deps.codeService !== undefined ? { codeService: deps.codeService } : {}),
    ...(deps.workspace !== undefined ? { workspace: deps.workspace } : {}),
    ...(deps.workspaceRoot !== undefined ? { workspaceRoot: deps.workspaceRoot } : {}),
    ...(deps.onStateChange !== undefined ? { nudge: deps.onStateChange } : {}),
    ...(deps.dataDir !== undefined ? { dataDir: deps.dataDir } : {}),
    ...(deps.feishuDocs !== undefined ? { feishuDocs: deps.feishuDocs } : {}),
  } satisfies Omit<ToolRunContext, "project">;

  if (projectId === null) {
    return { ok: true, ctx: { ...base, project: null }, project: null };
  }

  const project = loadProjectForAuthz(deps.db, projectId);
  if (project === null) {
    return { ok: false, reason: "no_such_project", detail: `找不到项目 ${projectId}` };
  }

  const assigned = project.assignments.some(
    (a) => a.agentId === agentId && a.removedAt === undefined,
  );
  if (!assigned) {
    return {
      ok: false,
      reason: "agent_not_assigned",
      detail: `agent ${agentId} 不是项目 ${projectId} 的活跃成员 —— 未参与就没有该项目的工具面`,
    };
  }

  return { ok: true, ctx: { ...base, project }, project };
}

/** 默认 id 生成。nanoid 的替代 —— 避免为一次 id 引入依赖,且格式可控。 */
function defaultNewId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}${rand}`;
}

// ── 会话级装配 ──────────────────────────────────────────────────

export interface AgentSessionPlan {
  readonly agent: Agent;
  /** `null` = 没挂项目的对话(第一个项目之前) */
  readonly project: Project | null;
  /** 该会话可用的工具名(已过三重门控) */
  readonly tools: readonly ToolName[];
  /** 该会话的能力面(报告用) */
  readonly capabilities: readonly Capability[];
  readonly blockedByCeiling: readonly string[];
  readonly blockedByScope: readonly string[];
  readonly unknownTools: readonly string[];
  /** 该角色装载的提示词单元 id */
  readonly promptUnits: readonly string[];
  /** 项目花名册(工具解析 {role,spec} 时用)。没挂项目的上下文下为空 —— 还没有项目 */
  readonly roster: ReadonlyArray<{ id: string; role: string; displayName: string }>;
  /**
   * MCP 求解结果(2026-10-16)。**它在 `tools` 之外** —— MCP 的工具名
   * (`mcp__<server>__<tool>`)由外部 server 在运行时才决定,平台在求解期
   * 不知道它们叫什么,所以只能交一份 server 配置 + 一组 allowlist 模式。
   */
  readonly mcp: McpSolution;
}

export type PlanResult =
  | { readonly ok: true; readonly plan: AgentSessionPlan }
  | AssemblyFailure;

/**
 * 规划一个 agent 在某个项目里的会话:算工具面、取提示词单元、取花名册。
 *
 * **这是「接线」的核心一步** —— `solveToolset` 在这里第一次被真实调用。
 * 它与 `buildToolContext` 分开:规划是会话建立时做一次,ctx 组装是每次调用做。
 *
 * `projectId === null` = 没挂项目的对话:工具面由 `solveToolset(agent, null)` 决定,
 * 花名册为空。技能上它与项目会话走**同一条**代码路径 —— 差别只在 project 是 null。
 */
export function planAgentSession(
  deps: RuntimeDeps,
  agentId: string,
  projectId: string | null,
): PlanResult {
  const assembled = buildToolContext(deps, agentId, projectId);
  if (!assembled.ok) return assembled;

  const { ctx, project } = assembled;
  const solved = solveToolset(ctx.agent, project, deps.toolSetFor?.(ctx.agent.role));
  const mcp = solveMcpFor(deps, ctx.agent, project);

  return {
    ok: true,
    plan: {
      agent: ctx.agent,
      project,
      tools: solved.tools,
      capabilities: solved.capabilities,
      blockedByCeiling: solved.blockedByCeiling.map((d) => d.subject),
      blockedByScope: solved.blockedByScope.map((d) => d.subject),
      unknownTools: solved.unknownTools.map((d) => d.subject),
      promptUnits: ROLE_SPECS[ctx.agent.role].promptUnits,
      mcp,
      roster:
        projectId === null
          ? []
          : loadProjectRoster(deps.db, projectId).map((m) => ({
              id: m.id,
              role: m.role,
              displayName: m.displayName,
            })),
    },
  };
}
