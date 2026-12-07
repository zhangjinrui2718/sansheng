/**
 * 平台运行时 · 会话工厂(ADR-001 §2 Q1)
 *
 * ── 这是「接线」的落点 ──────────────────────────────────────────
 *
 * 在此之前,`ROLE_SPECS` / `solveToolset` / `dispatch` 都只是**声明** ——
 * 建好但没通电。这个模块把它们接到真实的 Pi session 上:
 *
 *   1. 规划:planAgentSession → 三重门控算出工具面
 *   2. 分道:splitToolset   → SDK 内置进 allowlist,平台工具进 customTools
 *   3. 包壳:toSdkTools     → 平台工具 → SDK ToolDefinition(无逻辑薄壳)
 *   4. 建会话:createAgentSession({ tools, customTools, cwd, agentDir, model })
 *
 * ── 为什么会话建在平台侧而不是改旧 AgentKernel ────────────────────
 *
 * ADR-001 §2 Q1 的决策,用户已确认。理由是**爆炸半径**:改旧 kernel 意味着
 * 新授权模型的第一次真实运行直接发生在旧系统核心链路上 —— 一旦出问题,
 * 分不清是新模型错了还是接线错了,而且旧系统立刻不可用。
 *
 * 代价是过渡期有两套会话创建点。可接受:它们服务两套互不相干的工具与角色
 * 体系,旧的那套会在阶段 8 整体删除。
 *
 * ── DI seam ────────────────────────────────────────────────────
 *
 * `createSession` 可注入。生产走真的 `createAgentSession`;测试注入一个假的,
 * 就能断言「到底把什么交给了 SDK」而**不需要 provider / API key / 网络**。
 * 这是本项目吃过亏的地方(5 个 E2E blocker 至今只有 fakeLlmCall 验证)。
 */
import {
  createAgentSession, createBashToolDefinition, DefaultResourceLoader,
  createMcpExtension, createToolSearchExtension,
  type AgentSession, type AgentSessionEvent, type ExtensionFactory, type LoadedMcpConfig,
  type ResourceLoader,
} from "@earendil-works/pi-coding-agent";
import type { Model } from "@earendil-works/pi-ai";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { ThinkingLevel } from "@shared/types/settings.js";
import type { RuntimeSession, RuntimeSessionEventBase, RuntimeEvent } from "../types.js";
import { normalizeSessionEvent } from "./events.js";
import { resolveBashTimeout, withBashTimeout } from "./bashTimeout.js";
import { DEFAULT_TOOL_TIMEOUT_MS } from "../../turn.js";

/**
 * 平台侧的模型类型别名。**只在这一处定义。**
 *
 * SDK 自己的签名就是 `model?: Model<any>`(`CreateAgentSessionOptions` 原文)——
 * 因为 `Model` 的泛型参数 `constraint Api` 在跨 provider 场景下无法收窄。
 * 这里照抄 SDK 的形状,不自己发明一个更窄的类型。
 *
 * 注意这是**类型参数**,不是类型断言 —— 项目禁止的是后者(那条检查仍为 0)。
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type PlatformModel = Model<any>;
import {
  buildToolContext, planAgentSession,
  type AgentSessionPlan, type RuntimeDeps,
} from "../../assembly.js";
import { classifyToolset, toSdkTools } from "./toolsAdapter.js";
import { composeSystemPrompt } from "../../promptAssembly.js";
import { dispatch } from "../../../tools/registry.js";
import { scopeGateAtCall } from "../../../harness/authorize.js";
import { ROLE_SPECS } from "../../../identity/role.js";
import { callProjectHint, declaresProjectId, resolveCallProject, withCallProjectArg } from "../../callProject.js";
import { toLoadedMcpConfig } from "./mcpConfig.js";
import { armRuntimeApiKey, platformModelRuntime } from "./providers.js";
import { log } from "../../../../shared/log.js";

/**
 * `bindExtensions` 的收窄。
 *
 * ⚠️ 平台**禁止** `as any`、也**不许新增** `as never`(见 AGENTS.md 编码纪律),
 * 而这一段是全项目少数「SDK 类型够用、但调用点必须防御」的地方:
 * `createSession` 是一个**可注入的 seam**(测试会注入假 session),
 * 那个假货不一定有 `bindExtensions`。所以这里用 module-level type guard 收窄,
 * 而不是一次断言 —— 窄化走 guard 是本项目的规矩。
 *
 * **为什么必须绑**(坑 2):`dist/core/sdk.js` 里 `bindExtensions` **零调用**;
 * 它只在 CLI / 交互模式里被调。不显式绑 ⇒ 扩展收不到 `session_start`
 * ⇒ MCP 扩展不去连 server ⇒ 一份写得完全正确的 `servers.json` 静默无效。
 */
interface BindableSession {
  bindExtensions(bindings: Record<string, unknown>): Promise<unknown>;
}

/** module-level type guard(项目纪律:窄化写 guard,不用断言糊过去)。 */
function isBindableSession(s: unknown): s is AgentSession & BindableSession {
  return (
    typeof s === "object" && s !== null && typeof (s as { bindExtensions?: unknown }).bindExtensions === "function"
  );
}

/** `createAgentSession` 的最小结构类型 —— 只声明我们用到的字段,便于注入假货。 */
/**
 * 把 pi 的裸会话包成端口的 `RuntimeSession<RuntimeEvent>`(A2):subscribe 在
 * **边界上翻译**事件方言(`normalizeSessionEvent`),平台侧从此只见 RuntimeEvent。
 * `getActiveToolNames` 是 pi 特有的诊断面(冒烟命令的声明面/激活面对账用),
 * 作为可选旁路暴露 —— 不进端口。
 */
export function wrapPiSession(pi: AgentSession): RuntimeSession<RuntimeEvent> {
  return {
    subscribe(fn: (ev: RuntimeEvent) => void): () => void {
      return pi.subscribe((ev: AgentSessionEvent) => {
        const r = normalizeSessionEvent(ev);
        if (r !== null) fn(r);
      });
    },
    prompt: (input: unknown) => pi.prompt(input as never),
    abort: () => pi.abort(),
    dispose: () => pi.dispose(),
    getActiveToolNames: () => pi.getActiveToolNames(),
    // 补话(2026-11-25):**有才暴露** —— 测试注入的假会话多半没有 `steer`,
    // 端口上没有它时宿主自动退回排队(036),不需要每个假会话都补一个空实现。
    ...(isSteerableSession(pi)
      ? {
          steer: (text: string) => pi.steer(text),
          clearQueue: () => {
            pi.clearQueue();
          },
        }
      : {}),
  };
}

/** 假会话多半没有补话接口 —— 有 `steer` 才算能补(module-level guard,不用断言)。 */
function isSteerableSession(s: unknown): s is AgentSession & { steer: AgentSession["steer"] } {
  return typeof s === "object" && s !== null && typeof (s as { steer?: unknown }).steer === "function";
}

export interface CreateSessionFn {
  (opts: {
    cwd?: string;
    agentDir?: string;
    model?: PlatformModel;
    /**
     * 思考档位(settings 里 active provider 的 `thinkingLevel`,2026-11-16 接线)。
     *
     * SDK 侧证据(pi 1.2.0):`CreateAgentSessionOptions.thinkingLevel?: ThinkingLevel`
     * (`pi-coding-agent/dist/core/sdk.d.ts`),类型是
     * `"off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"` ——
     * 三生的 `ThinkingLevel`(`off|minimal|low|medium|high`)是它的**子集**,
     * 原样可赋,无需换型。
     *
     * ⚠️ **`"off"` 必须原样传,不能「不传」**:不传会掉进 SDK 的默认链
     * (恢复会话存档 → 读 pi 的 settings.json → 缺省 `"medium"`)—— 那不是关闭。
     * 而 SDK 自己把 `"off"` 翻译成请求里不带 reasoning
     * (`pi-agent-core/dist/agent.js`:`reasoning: thinkingLevel === "off" ? undefined : thinkingLevel`)。
     * SDK 还会按模型能力收窄(`clampThinkingLevel`),平台不做能力判断。
     */
    thinkingLevel?: ThinkingLevel;
    tools?: string[];
    customTools?: ReturnType<typeof toSdkTools>;
    /**
     * **单工具窗口**(毫秒,2026-11-25):内置 `bash` 的默认超时与封顶用的就是它
     * (见 `./bashTimeout.ts`)。它必须与看门狗第二道闸(`runTurn.toolTimeoutMs`)
     * **是同一个数** —— 由宿主从同一份选项带进来。缺省取 `turn.ts` 的默认值。
     */
    toolTimeoutMs?: number;
    /**
     * 2026-10-16:内置扩展工厂(MCP / tool_search)。
     *
     * ⚠️ **不传就没有 MCP**(坑 1)—— `DefaultResourceLoader` 默认不装内置扩展,
     * 而 SDK 自己从不代为安装。这个参数是那一把开关,所以它**必须**在类型上被
     * 声明出来(否则测试注入的假 `createSession` 会把它悄悄丢掉,
     * 而那正是「声称已接线但实际未接线」的形态)。
     */
    extensionFactories?: readonly ExtensionFactory[];
    /**
     * 平台自建的 `ModelRuntime`(2026-11-28):凭据经 `setRuntimeApiKey` 进它的内存,
     * `process.env` 里不再有 provider 的明文 key。给了 `apiKey` 才会有它。
     */
    modelRuntime?: ModelRuntime;
  }): Promise<{ session: AgentSession }>;
}

export interface PlatformSessionOptions {
  /** 会话工作目录(代码工具的根) */
  readonly cwd: string;
  /** Pi 全局配置目录 */
  readonly agentDir: string;
  /** 已解析的模型 */
  readonly model?: PlatformModel;
  /**
   * 思考档位(2026-11-16 接线)。
   *
   * 来源 = settings 里 **active provider** 的 `thinkingLevel`(它是 per-provider
   * 字段:`shared/types/settings.ts` 的 `ProviderConfig`)。缺省 = **不传**
   * ⇒ SDK 走自己的默认链(见 {@link CreateSessionFn} 的注释)。
   *
   * ⚠️ 接线余下一公里在宿主:`host/serve.ts` 的 `getOrCreateSession` 组装这里
   * 的 opts —— 它把 active provider 的 `thinkingLevel` 带进来,本工厂才收得到。
   */
  readonly thinkingLevel?: ThinkingLevel;
  /** 测试 seam:替换真实 SDK 调用 */
  readonly createSession?: CreateSessionFn;
  /**
   * **单工具窗口**(毫秒,2026-11-25):内置 `bash` 的默认超时与封顶。
   * 宿主从 `turnToolMs` 带进来(见 `CreateSessionFn.toolTimeoutMs`);缺省取默认值。
   */
  readonly toolTimeoutMs?: number;
  /**
   * 数据目录 —— 提示词单元从这里读(`harness/system_prompts/{unitId}.md`)。
   * 缺省不注入提示词,并把「未注入」如实报进 wiring。
   */
  readonly dataDir?: string;
  /** 测试 seam:替换 resourceLoader 构造(避免真读盘 + reload) */
  readonly makeResourceLoader?: (systemPrompt: string) => Promise<ResourceLoader>;
  /**
   * **active provider 的明文 key**(2026-11-28)。给了它 ⇒ 建会话前交给平台自建的
   * `ModelRuntime`(`setRuntimeApiKey`,只进内存),并把那份 runtime 交给 SDK;
   * **`process.env` 一个字节都不写** ⇒ 会话里 spawn 的子进程(bash / 自己的 MCP 服务 /
   * docker)继承不到 key。不给 ⇒ 交给 SDK 自己的来源(`agentDir/auth.json`、用户 shell
   * 里的 env)—— 注入假会话的测试多半走这条。
   */
  readonly apiKey?: string;
}

export type PlatformSessionFailure =
  | { readonly ok: false; readonly reason: "assembly"; readonly detail: string }
  | { readonly ok: false; readonly reason: "unplaceable_tools"; readonly detail: string; readonly tools: readonly string[] };

export type PlatformSessionResult =
  | {
      readonly ok: true;
      readonly session: RuntimeSession<RuntimeEvent>;
      /** 规划结果 —— 诊断/审计要它(算出了什么、挡下了什么) */
      readonly plan: AgentSessionPlan;
      /** 实际交给 SDK 的两条通道(测试与诊断断言这个) */
      readonly wiring: {
        readonly allowlist: readonly string[];
        readonly customToolNames: readonly string[];
        /**
         * 内置 `bash` 的默认超时与封顶(秒,2026-11-25)。`null` = 这个角色拿不到
         * `bash`(没有 `code.exec`)⇒ 没有包装。挂进 wiring 是因为「配了上限但没交给
         * 会话」必须看得见 —— 那与 7-B 的「落地了但没人读」是同一种静默。
         */
        readonly bashTimeoutSeconds: number | null;
        /**
         * 交给 SDK 的思考档位(2026-11-16 接线)。
         * `undefined` = 调用方没给 ⇒ SDK 走自己的默认链(恢复存档 → pi settings
         * → `"medium"`)。**这与「off」是两回事**:off 会真的传 `"off"` 进去。
         * 挂进 wiring 是 7-B 那一课的守卫:配置「存了但从未传给会话」必须可见。
         */
        readonly thinkingLevel: ThinkingLevel | undefined;
        /**
         * 真正送进系统提示的提示词单元。
         * **这两个字段是 7-B 那一课的守卫** —— 当时提示词「落地了但没人读」,
         * 而没有任何东西报出这件事。
         */
        readonly loadedPromptUnits: readonly string[];
        readonly missingPromptUnits: readonly string[];
        readonly systemPromptChars: number;
        /**
         * **这一条会话算出来的 MCP server**(2026-10-16)。名字与 `allowlist` 里的
         * `mcp__` 模式必须对得上:`mcpServers` 非空而无对应模式 ⇒ pi 侧 fail-open
         * (坑 3);有模式而 `mcpServers` 空 ⇒ 一个空承诺。
         */
        readonly mcpServers: readonly string[];
        /** 交给 pi 的 `mcp__<server>__*` 模式(与 `allowlist` 同源)。 */
        readonly mcpPatterns: readonly string[];
        /** 授权里有、目录里没有的 server 名。**不静默生效**,必须看得见。 */
        readonly mcpUnknownServers: readonly string[];
        /** 自己仓库里本次连上的 MCP 服务(工具目录名,040);没有就是空。 */
        readonly ownMcpServers: readonly string[];
        /** 解不开的 secret(`enc:` 前缀不对 / keyring 不是同一个)。**只含键名**。 */
        readonly mcpUnresolvedSecrets: readonly string[];
        /**
         * ⚠️ **Wave 1 不提供 MCP 连接状态端点** —— pi 把连接状态写进
         * `<agentDir>/mcp.log`,平台读不到。与 `ProjectLiveView.runtime =
         * "unavailable"` 同一条纪律:**宁可没有,也不伪造一个「已连接」**。
         */
        readonly mcpConnectionState: "unavailable";
        /**
         * 凭据是怎么交给 SDK 的(2026-11-28):`runtime` = 平台自建的 ModelRuntime 的内存
         * (`setRuntimeApiKey`),`process.env` 没有被写;`sdk_default` = 没给 `apiKey`,
         * 走 SDK 自己的来源。挂在 wiring 上是因为「key 给了但没接到」在别处看不出来。
         */
        readonly credentialChannel: "runtime" | "sdk_default";
        /**
         * `bindExtensions` 失败的原因(坑 2)。
         *
         * ⚠️ 绑定失败**不许静默吞掉**,也**不许**让整个建会话失败:失败时这一条
         * 会话一个 MCP 工具都没有(比给多了安全得多),而用户需要知道「为什么我配的
         * server 没生效」—— 不报出来就是「声称有、实际没有」(7-N)。
         */
        readonly mcpBindError?: string;
      };
    }
  | PlatformSessionFailure;

/** `DefaultResourceLoader` 的构造参数 —— SDK 没从包根导出这个名字,从构造器上取。 */
export type SessionResourceLoaderOptions = ConstructorParameters<typeof DefaultResourceLoader>[0];

/**
 * 会话装载策略(2026-11-28)—— **会话里进什么,只由平台决定**。
 *
 * 背景(读 SDK 源码 `dist/core/resource-loader.js` / `package-manager.js` 得出):
 * SDK 默认把会话目录当成「受信任的项目」,于是项目仓里这些文件会**不经任何人点头**
 * 自动进**每一个角色**的会话(含没有任何代码能力的质检):
 *
 *   - `.pi/extensions/*.js` —— **当代码执行**的扩展;
 *   - `.pi/skills`、`.agents/skills`(含各级上级目录)、`~/.agents/skills`、`<agentDir>/skills`;
 *   - `.pi/settings.json` / `.pi/prompts`;
 *   - `AGENTS.md` / `CLAUDE.md` —— 会话目录、**每一级上级目录直到 `/`**、`<agentDir>`。
 *
 * 而会话目录就是项目仓根 —— 角色天天往里写文件。也就是说:项目仓里出现一个
 * `.pi/extensions/x.js`,就等于某个角色(或它从网上抄回来的一段内容)替平台给全体角色
 * 加了工具。三生从没决定过要这条通道;「自己的仓库」(角色给自己写工具的那条路)
 * 上线之后,它更成了绕过「看得见、停得了」的后门。
 *
 * ⇒ 三个 `no*` 关掉磁盘自动发现,**只保留平台显式传进去的东西**(内联的
 * `extensionFactories` —— MCP 与 tool_search —— 与 `noExtensions` 无关:SDK 把
 * 「内联工厂」与「磁盘上的扩展」当两条路,`loadProjectTrustExtensions()` 里
 * `includeInlineFactories: true` 写得很清楚)。
 *
 * ⚠️ **抽成导出的纯函数**是为了让测试拿**真 SDK 的 `DefaultResourceLoader`** 配一份
 * 临时目录来验(「写了个开关但没接到装载上」与「接上了」在假会话里长得一样)。
 */
export function sessionResourceLoaderOptions(opts: {
  cwd: string;
  agentDir: string;
  appendSystemPrompt: (base: readonly string[]) => string[];
  extensionFactories: readonly ExtensionFactory[];
}): SessionResourceLoaderOptions {
  return {
    cwd: opts.cwd,
    agentDir: opts.agentDir,
    // **append 语义**:保留 SDK 默认的 preamble / 工具说明 / 规则段,
    // 只把角色提示追加在其后。整体替换会丢掉 SDK 自己那份工具协议说明,
    // 而 8-F 的教训正是「工具协议段必须渲染参数清单」。
    appendSystemPromptOverride: opts.appendSystemPrompt,
    // ⚠️ 坑 1:不传这一项 ⇒ SDK 会话里**没有 MCP 扩展**。
    extensionFactories: [...opts.extensionFactories],
    noExtensions: true,
    noSkills: true,
    noContextFiles: true,
  };
}

/**
 * 装载资源,并把「项目目录」钉成**不受信任**。
 *
 * `resolveProjectTrust` 是 SDK 自己留的那个口子(`resource-loader.js:356-366`):
 * 它先用「不受信任」跑一遍引导,再按这个回调的返回值决定项目级配置(.pi/settings、
 * 包、技能)读不读。恒 `false` = 项目目录里的东西一样都不读。
 */
export async function reloadSessionResources(loader: ResourceLoader): Promise<void> {
  await loader.reload({ resolveProjectTrust: async () => false });
}

/**
 * 为一个 agent 在某个项目里建立会话。
 *
 * `projectId === null` = **这条对话没有挂项目**(新诉求、随口聊;领域模型重构批 2 起
 * 对话挂的项目可空)。工具面由 `planAgentSession(deps, agentId, null)` 决定:
 *   · 业务经理(唯一面向甲方的角色)**不收窄** —— 它管着很多项目,项目内工具靠调用参数里的
 *     `projectId` 挂到项目上(下面 3.0 那一层;批 5,2026-12-06);
 *   · 其余角色只拿不用项目的那几个(它们今天不会在这种上下文里建会话,留着是纵深防御)。
 *
 * **失败一律显式返回**,不抛异常 —— 会话建立是启动路径,异常会以栈回溯的形式
 * 出现,而调用方本可以给出一句可读的原因。
 */
export async function createPlatformSession(
  deps: RuntimeDeps,
  agentId: string,
  projectId: string | null,
  opts: PlatformSessionOptions,
): Promise<PlatformSessionResult> {
  // 1. 规划
  const planned = planAgentSession(deps, agentId, projectId);
  if (!planned.ok) {
    return { ok: false, reason: "assembly", detail: `${planned.reason}: ${planned.detail}` };
  }
  const plan = planned.plan;

  // 2. 分类 + 拼统一 allowlist
  //    ⚠️ MCP 的 `mcp__<server>__*` 模式**从 plan 里取**,不进 `tools` ——
  //    它们不在闭合 `ToolName` 集里(见 sdkAdapter 的 `mcpPatterns` 注释)。
  const split = classifyToolset(plan.tools, plan.mcp.patterns);
  if (split.unplaceable.length > 0) {
    // 这一条必须硬失败:工具面声称有、但两条通道都放不进去 = 8-A 的形态。
    // 放行的话模型会看到不存在的工具,然后编造。
    return {
      ok: false,
      reason: "unplaceable_tools",
      detail:
        `这些工具在求解结果里,但既不是 SDK 内置、也不在平台注册表:` +
        `${split.unplaceable.join(", ")} —— 交不出去的工具等于声称有而实际没有`,
      tools: split.unplaceable,
    };
  }

  // 3. 包壳。上下文由 dispatchOne 每次调用现取(见上),
  //    所以这一层壳里没有任何逻辑 —— 它只搬元数据;下面 3.0 那一段的判断
  //    也都在纯函数里(`runtime/callProject.ts` / `harness/authorize.ts`),这里只接线。
  //
  // 3.0 领域模型重构批 5(2026-12-06):面向甲方的角色(只有业务经理)的调用可以挂在
  //     **别的项目**上 —— 参数里的 `projectId` 优先,其次这条对话挂的项目。
  //     · 交给 SDK 的那一份工具定义统一多包一个可选 `projectId`(没挂项目的对话里,
  //       模型得看得见这个参数才会带);
  //     · 每次调用按**解出来的那个项目**组装 ctx(项目不存在 / 不是成员 ⇒ `buildToolContext`
  //       如实拒,并附下一步),再按那个项目**重过一遍 scope 门**(`scopeGateAtCall`):
  //       会话的工具面是按「这条对话挂的项目」算的,被点名的那一个项目还在不在进行中,
  //       它没算过 —— 不重过的话,从一条进行中的对话就能往一个已收口的项目里写东西;
  //     · 其余四个角色:项目永远是对话挂的那个;参数里点名了**别的**项目 ⇒ 拒(一次会话属于一个项目,
  //       2026-12-07;判据同在 `resolveCallProject`,不在这里)。
  const clientFacing = ROLE_SPECS[plan.agent.role].clientFacing;
  const callTools = clientFacing ? withCallProjectArg(split.platformTools) : split.platformTools;
  const customTools = toSdkTools(callTools, (tool, args) => {
    const call = resolveCallProject({
      args,
      conversationProjectId: projectId,
      clientFacing,
      toolDeclaresProjectId: declaresProjectId(tool),
    });
    if (!call.ok) {
      return { ok: false as const, code: call.code, message: call.message };
    }
    const c = buildToolContext(deps, agentId, call.projectId);
    if (!c.ok) {
      // 逐调用重新校验 —— 项目可能在会话中途被关闭,或把该 agent 移出;
      // 没挂项目的对话则可能在同一条会话里刚被 project_open 建出了项目;
      // 面向甲方的角色还可能点名了一个不存在、或者不属于自己的项目。
      return {
        ok: false as const,
        code: "denied" as const,
        message: `工具调用被拒:${c.detail}${callProjectHint(clientFacing, c.reason)}`,
      };
    }
    if (clientFacing) {
      const gate = scopeGateAtCall(tool.capability, c.ctx.agent, c.project);
      if (!gate.ok) {
        return {
          ok: false as const,
          code: "denied" as const,
          message:
            `工具调用被拒:${gate.denial.reason}` +
            (gate.denial.alternatives !== undefined && gate.denial.alternatives.length > 0
              ? `\n合法取值:${gate.denial.alternatives.join(" | ")}`
              : ""),
        };
      }
    }
    return dispatch(tool.name, call.args, c.ctx);
  });

  // 3.1 内置 `bash` 的默认超时与封顶(2026-11-25)—— 只有拿得到 `bash` 的角色才包。
  //     ⚠️ 它经 `customTools` 交给 SDK(SDK 里同名自定义工具覆盖内置);但
  //     `customToolNames` 仍只报**平台工具** —— 那份名单的读者按「平台实现了哪些
  //     工具」理解它,混进一个内置名字会让人以为平台自己实现了 bash。
  const toolTimeoutMs = opts.toolTimeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS;
  const bashOverride = split.builtinTools.includes("bash")
    ? withBashTimeout(createBashToolDefinition(opts.cwd), toolTimeoutMs)
    : null;
  const bashLimitSeconds = bashOverride === null ? null : resolveBashTimeout(undefined, toolTimeoutMs);
  const sdkCustomTools = bashOverride === null ? customTools : [...customTools, bashOverride];

  // 3.5 提示词装配 —— **这一步不能省**。
  //     首跑冒烟时业务经理自称「AI 编码助手」,因为单元算出来了却没送达模型;
  //     那正是 7-B 的「死接线」形态。promptUnits 只有在真的拼进系统提示之后
  //     才算数。
  // 3.6 MCP 接线 —— **坑 1 / 3 / 4 的落点**。
  //
  // 顺序很重要:配置先算出来(纯函数,可测),再随 resourceLoader 装进扩展工厂,
  // 最后 `bindExtensions` 触发连接(坑 2)。
  const mcpConfig = toLoadedMcpConfig(plan.mcp, deps.dataDir, deps.secretStore);
  const mcpSource = mcpConfig.config;

  /** 恒等包装:让 `loadConfig` 的返回类型被显式标注(而不是靠推断传出去)。 */
  const loadMcpConfig = (): LoadedMcpConfig => mcpSource;

  let resourceLoader: ResourceLoader | undefined;
  let loadedPromptUnits: string[] = [];
  let missingPromptUnits: string[] = [];
  let systemPromptChars = 0;

  // ⚠️ **扩展工厂与 resourceLoader 无关**:即使提示词单元缺失(不建
  // `DefaultResourceLoader`),MCP 也必须照常装上 —— 否则「盘上缺一个提示词单元」
  // 会连带把外部工具也关掉,那是两个完全无关的故障。
  const extensionFactories: ExtensionFactory[] = [
    createToolSearchExtension(),
    createMcpExtension({
      loadConfig: loadMcpConfig,
      // ⚠️ Wave 1 **不支持 OAuth 登录**(三生没有 TUI,跑不了 `pi mcp login`
      // 的浏览器回调)。pi 的默认实现会去开系统浏览器 —— 那在三生里等于
      // 「静默弹一个窗口,然后没人能完成登录」。所以只记下来。
      openUrl: (url: string) => {
        log.warn(
          `mcp: 某个 server 需要 OAuth 登录,而 Wave 1 不支持(平台没有浏览器回调)。URL=${url}\n` +
            `        处置:该 server 改用 Authorization header,或先用 secret 写一个长期 token` +
            `(PUT /api/mcp/servers/<name>/secrets)`,
        );
      },
    }),
  ];

  /** 角色提示(简报 + 单元);空串 = 没有可注入的(没给 dataDir,或单元全缺)。 */
  let rolePrompt = "";
  if (opts.dataDir !== undefined) {
    const composed = composeSystemPrompt(opts.dataDir, plan.agent.role);
    rolePrompt = composed.text.trim() === "" ? "" : composed.text;
    loadedPromptUnits = [...composed.loadedUnits];
    missingPromptUnits = [...composed.missingUnits];
    systemPromptChars = composed.text.length;
    // 外部注入 resourceLoader(测试 seam)时由测试全权决定装载,**平台不另建一份**。
    if (rolePrompt !== "" && opts.makeResourceLoader !== undefined) {
      resourceLoader = await opts.makeResourceLoader(composed.text);
    }
  }

  if (resourceLoader === undefined && opts.makeResourceLoader === undefined) {
    // ⚠️ **没有测试 seam 就一定自己建** —— 包括「角色提示为空」的时候。
    //    不建 ⇒ 交给 SDK 自建的默认装载器,而那一份按默认策略**信任项目目录**
    //    (`sessionResourceLoaderOptions` 的注释:项目仓里的 `.pi/`、`AGENTS.md`
    //    会自动进会话)。「单元全缺」与「装载策略失效」是两件事,不许绑在一起。
    const loader = new DefaultResourceLoader(
      sessionResourceLoaderOptions({
        cwd: opts.cwd,
        agentDir: opts.agentDir,
        appendSystemPrompt: (base: readonly string[]) => (rolePrompt === "" ? [...base] : [...base, rolePrompt]),
        extensionFactories,
      }),
    );
    // SDK **不代为 reload** 外部传入的 resourceLoader —— 不显式 reload 的话
    // 提示词与扩展都不会生效,又是一个静默死接线。
    // ⚠️ reload 的参数是装载策略的一半(`sessionResourceLoaderOptions` 的注释):
    // 不带 `resolveProjectTrust` ⇒ SDK 默认信任项目目录。
    await reloadSessionResources(loader);
    resourceLoader = loader;
  }

  // 3.7 凭据(2026-11-28):给了 apiKey ⇒ 平台自建的 ModelRuntime + 运行期 key,
  //     **不写 process.env**(以前靠 env,bash / MCP 之类的子进程全都继承得到明文 key)。
  let modelRuntime: ModelRuntime | undefined;
  let credentialChannel: "runtime" | "sdk_default" = "sdk_default";
  if (opts.model !== undefined && opts.apiKey !== undefined) {
    modelRuntime = await platformModelRuntime(opts.agentDir);
    if (await armRuntimeApiKey(modelRuntime, opts.model.provider, opts.apiKey)) {
      credentialChannel = "runtime";
    }
  }

  // 4. 建会话
  const create = opts.createSession ?? createAgentSession;
  const created = await create({
    cwd: opts.cwd,
    agentDir: opts.agentDir,
    ...(resourceLoader !== undefined ? { resourceLoader } : {}),
    ...(opts.model !== undefined ? { model: opts.model } : {}),
    // 思考档位(2026-11-16):settings 的 per-provider thinkingLevel 从这里进
    // SDK。`"off"` 原样传(SDK 把它翻成请求里不带 reasoning);缺省不传 =
    // SDK 自己的默认链 —— 见 CreateSessionFn.thinkingLevel 的注释与证据。
    ...(opts.thinkingLevel !== undefined ? { thinkingLevel: opts.thinkingLevel } : {}),
    // 单工具窗口随会话选项一起交给建会话那一层:包装 bash 用的是它(上面 3.1),
    // 这里再交一次是为了**可断言** —— 宿主有没有把 `turnToolMs` 传到这一层,
    // 只能从「建会话时收到了什么」看出来(thinkingLevel 的同一条教训)。
    toolTimeoutMs,
    // `tools` 是**统一 allowlist**(内置 + 平台 + MCP 模式)。
    // **不能只放内置** —— SDK 的 isAllowedTool 同时对 customTools 过滤,
    // 只放内置等于把平台工具一起关掉(首跑冒烟实测 0 个激活)。
    // ⚠️ 而 `mcp__<server>__*` 模式**必须在这里** —— 它是坑 3 那把开关:
    //    pi 的 allowlist 不含任何 `mcp__` 条目时会**保留全部 MCP 工具注册**。
    tools: [...split.unifiedAllowlist],
    customTools: sdkCustomTools,
    // 外部注入的 resourceLoader(测试 seam)里**不会**有我们算的扩展工厂,
    // 所以它们必须同时交给会话本身 —— 否则 seam 一换,MCP 就静默消失。
    extensionFactories,
    ...(modelRuntime !== undefined ? { modelRuntime } : {}),
  });

  // 5. 坑 2:显式绑定。**失败必须报进 wiring**,不能静默吞掉,也不能让建会话失败。
  let mcpBindError: string | undefined;
  if (!isBindableSession(created.session)) {
    mcpBindError =
      `建出来的 session 没有 bindExtensions —— 扩展(MCP / tool_search)收不到 session_start,` +
      `MCP server 不会被连上。若这是测试注入的假 session,属预期;生产路径不该出现`;
  } else {
    try {
      await created.session.bindExtensions({});
    } catch (err) {
      mcpBindError = err instanceof Error ? err.message : String(err);
      log.warn(`mcp: bindExtensions 失败(${plan.agent.role})—— 这一条会话没有任何外部工具:${mcpBindError}`);
    }
  }

  const grantedServers = plan.mcp.servers.filter((s) => s.granted).map((s) => s.name);

  // 6. 包成端口会话:事件方言在边界上翻译(A2),平台侧只见 RuntimeEvent。
  return {
    ok: true,
    session: wrapPiSession(created.session),
    plan,
    wiring: {
      allowlist: [...split.unifiedAllowlist],
      customToolNames: customTools.map((t) => t.name),
      bashTimeoutSeconds: bashLimitSeconds,
      thinkingLevel: opts.thinkingLevel,
      loadedPromptUnits,
      missingPromptUnits,
      systemPromptChars,
      mcpServers: grantedServers,
      mcpPatterns: [...plan.mcp.patterns],
      mcpUnknownServers: [...plan.mcp.unknownServers],
      /** 自己仓库里本次连上的 MCP 服务(040)—— 「写好了却没连上」必须看得见。 */
      ownMcpServers: [...plan.mcp.ownTools],
      mcpUnresolvedSecrets: [...mcpConfig.unresolved],
      mcpConnectionState: mcpConfig.connectionState,
      credentialChannel,
      ...(mcpBindError !== undefined ? { mcpBindError } : {}),
    },
  };
}

// ── 端口符合性(Wave A1)────────────────────────────────────────
// 编译期证明:pi 的 AgentSession 满足端口的 RuntimeSession 面(事件方言 E =
// AgentSessionEvent)。断言坏掉 ⇒ 换运行时或改 AgentSession 面时这里先红。
export type AgentSessionConformsToRuntimeSession = AgentSession extends RuntimeSession<AgentSessionEvent>
  ? true
  : false;
