/**
 * 平台宿主 · `sansheng platform serve`
 *
 * ── 它补的是设计里漏掉的那个阶段 ──────────────────────────────
 *
 * 前 12 个批次把机制建扎实了,但平台**没有长驻进程** —— `bootPlatform` 只有
 * CLI 一个调用方,`src/platform/` 内没有任何 daemon。后果是三件事同时被卡:
 *
 *   1. 界面用不了(只能命令行驱动)
 *   2. `client.*` 不闭环(`ClientChannel` 只有日志实现,问题到不了用户)
 *   3. 调度器没地方待(写出来就是死代码)
 *
 * 这个文件是那三件事的公共前置。
 *
 * ── 会话生命周期 ────────────────────────────────────────────────
 *
 * 每个项目一条连续对话(经校准的裁决),所以每个项目**常驻一个 Pi 会话**。
 * 每条用户消息都重建会话会丢掉 `toolLoop` 的历史,而历史正是「它已经查过
 * 什么」的来源(7-N:每轮重拼 transcript 导致模型原地打转)。
 *
 * ── 事件桥 ──────────────────────────────────────────────────────
 *
 * `runTurn` 给的是 SDK 的 `AgentSessionEvent`,前端要的是 `ServerEvent`。
 * 桥接在这里做,而且**text 与 thinking 分两条流**(7-I 的现场:判据写错导致
 * 1853 字符内部推理被当成正式回复展示给用户)。
 */
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Server } from "node:http";
import type Database from "better-sqlite3";
import { notifyDesktop } from "./notify.js";
import { commitAll as commitHarnessSnapshot } from "../harness/vcs.js";
import type { RuntimeEvent, RuntimeSession } from "../runtime/agentRuntime/types.js";
import { bootPlatform, type BootedPlatform } from "../runtime/boot.js";
import { createPlatformSession, type CreateSessionFn } from "../runtime/agentRuntime/pi/session.js";
import { runTurn, type TurnResult, type ToolCallRecord } from "../runtime/turn.js";
import { runWorkItem } from "../runtime/execution.js";
import { ORG, ensureOrg, orgReady, roleDisplayName, syncOrgForExistingProjects } from "../runtime/org.js";
import {
  describeReport,
  reindexAllKnowledge,
  reindexProjectKnowledge,
  type KnowledgeIndexDeps,
} from "../knowledge/reindex.js";
import {
  DEFAULT_MAX_ATTEMPTS, DEFAULT_MAX_ROUNDS,
  drainProject,
  formatIdleTrail,
  type DrainResult, type DrainTurnReport, type DrainWorkReport,
} from "../runtime/dispatcher.js";
import {
  renderQueuedClientMessagesTask, renderUserTurnWithQueued,
} from "../runtime/queuedTask.js";
import { scopeKey, scopeOf, turnInScope, type TurnScope } from "../runtime/turnScope.js";
import { createPlatformApp } from "../transport/http.js";
import {
  attachHub, clientFacingAgentId, ensureMainSession, PlatformHub, type InterruptTarget,
} from "../transport/hub.js";
import { startFixedDelay, startScheduler, type FixedDelayLoop, type Scheduler } from "./scheduler.js";
import { resetPlatformData } from "./reset.js";
import {
  appendSessionMessage, getSession, type SessionChannel, type SessionRow,
} from "../storage/repo/sessions.js";
import {
  bumpQueuedAttempts, consumeQueuedClientMessages, exhaustQueuedClientMessages,
  insertQueuedClientMessage, openConversationsWithQueued, pendingQueuedClientMessagesOfConversation,
  type QueuedClientMessageRow,
} from "../storage/repo/queuedClientMessages.js";
import {
  attachConversationToProject, setConversationArchived,
} from "../storage/repo/conversations.js";
import {
  describeSteerBlocked, isSteerReceipt, MAX_STEERS_PER_TURN, steerBlocker, steerTargetOf,
  type SteerAttempt,
} from "../runtime/steer.js";
import { cancelExhaustedWakeups } from "../storage/repo/wakeups.js";
import { settleExhaustedDuty } from "../storage/repo/duties.js";
import { ROLE_SPECS, PROJECT_ROLES, isProjectRole, type ProjectRole } from "../identity/role.js";
import { resolveClientQuestion } from "../tools/client.js";
import { listProjectSummaries, type LiveCollectOptions } from "../transport/views.js";
import { seedPromptUnits, type FactoryDirs } from "../harness/write.js";
import { getProjectRow, listProjects } from "../storage/repo/projects.js";
import { getWork, updateWorkStatus, isTerminalWorkStatus } from "../storage/repo/works.js";
import { getAgent, listAgentsByRole } from "../storage/repo/agents.js";
import {
  artifactBodyPaths, getArtifact, setArtifactCommitSha, updateArtifactBody,
} from "../storage/repo/artifacts.js";
import { agentWorkspaceRoot, projectWorkspaceRoot } from "../workspace/root.js";
import { unavailableWorkspace } from "../workspace/git.js";
import type { WorkspacePort } from "../workspace/port.js";
import { OWN_REPO_ROLES, canRunOwnMcp, ownMcpFingerprint, ownsRepo } from "../harness/ownTools.js";
import { log } from "../../shared/log.js";
import { applySettingsPatch, toPublicSettings } from "../infra/settingsApply.js";
import type { ProviderConfig } from "../infra/settings.js";
import {
  listProviders,
  providerEnvKey,
  resolveModel,
} from "../runtime/agentRuntime/pi/providers.js";
import {
  classifyProviderFailure,
  describeProviderFailure,
  providerFailureLabel,
  type ProviderFailure,
} from "../runtime/providerFailure.js";
// provider 全局刹车(批次 31):别名引入 —— 调用点一眼看出这是平台级开关,
// 不是本次故障的分类判据(分类只在 providerFailure.ts)。
import {
  clear as clearProviderBrake,
  configureProviderBrake,
  NO_ENTRY_BRAKE_KEY,
  isBraked as providerBrakeIsBraked,
  noteProviderFailure as noteProviderBrake,
} from "../runtime/providerBrake.js";
import { listPendingDispatchEvents } from "../storage/repo/dispatch.js";
import { unpublishedDocCount, okDocsOfArtifact } from "../storage/repo/deliverablePublications.js";
import { createLarkCliRunner, type LarkRunner } from "../feishu/larkCli.js";
import type { FeishuHealth } from "../feishu/port.js";
// ⚠️ **`todoKindReachesClient` 是**值**导入,所以走相对路径而不是 `@shared/*`** ——
// 2026-10-06 撞过一次:`import { todoKindReachesClient } from "@shared/types/platform.js"`
// 在 `tsc` 下类型全对、`npm test` 全绿、`npm run build` 也绿,而**真机启动直接
// `ERR_MODULE_NOT_FOUND`**:tsc 的 `paths` 只在编译期解析,发到 dist 的 JS 里留下的是
// 裸包名 `@shared/types`,Node 解析不了。type-only import 不会暴露这个问题(整条被擦除),
// 所以平时看不出来 —— 而 AGENTS.md 那条「server 侧禁 value import `@shared/*`」正是
// 在说它,只是没写清「改成相对路径就行」。
//
// 相对路径是**有先例**的,而且不止一处:`shared/log.js` 的 `log` 同样是函数,
// `src/platform/infra/*.ts` 与 `runtime/*.ts` 全都这么引(`dist/shared/` 里确实
// 编译出了 `log.js`)。⇒ **规则禁的是那个别名,不是「server 不能用 shared 的值」。**
// 同一份定义因此仍然是**唯一真相**,读写两侧不会漂。
import { todoKindReachesClient } from "../../../shared/types/platform.js";
import type {
  ServerEvent, TriggerTodoKind, TurnTrigger,
} from "@shared/types/platform.js";

// ══ 检测器:工件触发的回合没留工作记录(W2-③)══════════════════════════
//
// ── 为什么需要它(真机证据,不是假想)────────────────────────────
//
// 提示词要求(`harness/system_prompts/business_manager.core.md`「每个回合的正文
// 都以一行工作记录开头」):**平台把你叫醒的回合,没调 `tell_client` 的,正文第一行
// 就必须是 `[未播报] …`**。理由是 7-N —— 少了这一行,「**判断过**」与「**漏了**」
// 在会话记录里长得一模一样,而这一行是它们唯一的分界。
//
// 真机复核:`[未播报]` 在**全库 0 条**。⇒ 提示词可能压不住,而提示词是软的。
// 所以这里加一条**平台侧检测**,命中就落一条**平台自己的**告警 ——
// ⚠️ **绝不替模型补那一行日志**:平台上补的字会被后来的读者当成
// 「业务经理当时判断过了」,那是**编造现场**,比没有现场更坏。
//
// ── 判据的四个条件:哪几个真能拿到 ───────────────────────────────
//
//   ① **工件触发** —— **真值**。`trigger` 由 `drainProject` 经
//      `DrainDeps.runAgentTurn` 的 `todoKind` 形参传进来(那里是唯一同时持有
//      「待办」与「回合」的地方);本文件不再从 `agentId` 反推。
//   ② **本回合 ≥1 条未消费事件** —— ⚠️ **回合级的形式拿不到**。
//      `dispatch_events` 的未消费行是**项目级**的,而叫醒业务经理的那条
//      `report_downstream` 待办**不携带事件身份**(`refs: []`,key 只有
//      `report_downstream:{maxSeq}`)⇒「**这一回合属于哪几条事件**」这个绑定
//      **库里根本不存在**,平台也读不出来。所以它**不进判据**,改成:
//      **真读一次项目级未消费条数**(`listPendingDispatchEvents`),作为**现场**
//      记进告警(见 `UnannouncedTurn.pendingEventCount`)—— 它是现场,不是闸门。
//      ⚠️ 把它当闸门的两个坏处都是实的:(a) 在非 `report_downstream` 的回合上
//      它是**别的事件**的读数(相邻噪音);(b) 判据会从「平台叫醒的回合」
//      缩到「下游事件叫醒的回合」,而提示词那条规矩覆盖的是**前者**。
//   ③ **未调 `tell_client`** —— **真值**(`turn.toolCalls`)。只认**成功**的调用:
//      调用失败 = 没播出去 = 仍然要留痕。
//   ④ **正文无行首 `[未播报]`** —— **真值**。判据是 `WORK_LOG_LINE`,
//      与前端 `web/src/components/chat/MessageList.tsx` 的 `splitWorkLog`
//      **逐字同形**(重复一份的理由:契约面 `shared/` 与 `web/` 都不归本批改;
//      漂了的表现是「平台认、界面不认」或反过来 —— 见报告里的 open question)。
//
// ── 只在「回合成功结束」这一支调用它 ─────────────────────────────
//
// 失败 / 被中断的回合**不**算:那时 `dispatch_events` 不会被消费
// (`dispatcher.ts` 的 `if (!aborted && !failed)`),证据还在,下一轮还会重来
// —— 在那一支上报警是**误报**。反过来,成功的 `report_downstream` 回合
// **紧接着**就会把它们标成已交代(`consumePendingDispatchEvents`),那一行
// 正文是它们**唯一**的现场。

/**
 * 工作记录的**行首**判据。
 *
 * `^` 是**行首**(不是包含):正文中段引述 `"[未播报]"` 不算 —— 那是**对甲方说的话**。
 * `[ \t]*` 允许行首的水平空白(提示词示例写在代码块里);破折号开头的列表项
 * (`- [未播报] …`)因此**不**匹配 —— 那已经是一条正文。
 *
 * ⚠️ 与 `web/src/components/chat/MessageList.tsx` 的 `WORK_LOG_LINE` 必须一致:
 * 平台按它判「留没留痕」,界面按它判「分不分流」。两处不一致 = 平台报「合规」
 * 而甲方在气泡里看到那行字(或反过来)。
 */
const WORK_LOG_LINE = /^[ \t]*\[未播报\]/;

/** 告警里带的**正文前若干字** —— 够定位「它当时写了什么」,不把正文整段抄进告警。 */
export const UNANNOUNCED_TEXT_HEAD_CHARS = 120;

/** 检测命中时的现场(平台自己的产物,不含任何补写的正文)。 */
export interface UnannouncedTurn {
  /** 平台是因为哪一类待办把它叫醒的(`trigger.todoKind`) */
  readonly todoKind: TriggerTodoKind;
  /** 正文前若干字(截断)—— 7-N:事后要能看出当时它写了什么 */
  readonly textHead: string;
  /** 本回合调了 `tell_client` 几次(全是失败时也 >0 —— 见 `tellClientDelivered` 的判据) */
  readonly tellClientCalls: number;
  /** 收尾时**项目级**未消费事件的条数(真读;不是回合级的读数 —— 见文件头) */
  readonly pendingEventCount: number;
}

/** 这一回合**有没有把播报发出去**:只认**成功**的 `tell_client`。 */
function tellClientDelivered(toolCalls: readonly ToolCallRecord[]): boolean {
  return toolCalls.some((t) => t.name === "tell_client" && !t.isError);
}

/**
 * 判据本体(**纯函数**,导出给测试)。
 *
 * 返回 `null` = 不命中(不是工件触发的回合 / 调过 `tell_client` / 正文留了痕)。
 * 返回对象 = 命中,调用方落一条平台告警(见 `host/serve.ts` 的
 * `reportUnannouncedTurn`)。
 *
 * ⚠️ **它不产出任何正文**:`textHead` 是从**模型自己写的**正文里截出来的原样
 * 片段,`[未播报]` 那一行**永远不会**由平台补写。
 */
export function detectUnannouncedTurn(input: {
  readonly trigger: TurnTrigger;
  /**
   * 这个回合的正文**会不会进甲方通道**(`channelForAgent`:只有 `clientFacing`
   * 的角色是 `client`,今天 = 业务经理一个人)。
   *
   * ⚠️ 这不是一条可有可无的加严:那条「没播就得留一行 `[未播报]`」的规矩
   * **只写给业务经理**(`business_manager.core.md`)。项目经理拆解、质检审查
   * 这些**平台叫醒的内部回合**同样满足「工件触发 + 没调 `tell_client`」,
   * 但它们**根本没有对甲方的通道** —— 提示词从没要求过它们留痕。
   * 把它们也算命中 = 每个项目一开张就连着几条假告警,而假告警会把这条计数
   * 变成噪音(那时它就不再是「提示词压不住」的证据了)。
   */
  readonly channel: SessionChannel;
  readonly text: string;
  readonly toolCalls: readonly ToolCallRecord[];
  readonly pendingEventCount: number;
}): UnannouncedTurn | null {
  // ⓪ 只有**对甲方说话**的那个角色有这条规矩(今天 = 业务经理)
  //
  // ⚠️ **2026-10-06 真机修的一处**:这三类待办的正文**自动进甲方通道**了
  // (`CLIENT_FACING_TODO_KINDS`,读面 `web/src/lib/data.ts` 的 `channelOf`
  // 第 4 步按同一个闭合集判定)。所以对它们再要求「必须调 `tell_client`
  // 才算已播报」,就是**要求他在已经是甲方通道的地方再广播一次** ——
  // 而那会把告警从「真信号」变成每 tick 一条的噪音,比没有告警更糟。
  //
  // 真机依据:同一个项目里业务经理 `tell_client` 调用 0 次 / 24 次 todo 回合,
  // 而 `resume_client` 那一条里他写着「一个关键张力我必须当面说清」——
  // 那条正文此前被读面整条滤掉,甲方从头到尾不知道自己的两个拍板互相打架。
  // 判据这一侧改完之后,这类正文**不需要他做任何事**就到甲方眼前了。
  if (input.channel !== "client") return null;
  // ① 工件触发 = 平台叫醒的回合。甲方亲口触发的那一轮(`{ kind: "user" }`)
  //    不在提示词那条规矩的作用域里:它的正文**本来就是**对甲方说的话,
  //    不必再挂一个「我没播」的标记(见 `business_manager.core` 那处例外)。
  if (input.trigger.kind !== "todo") return null;
  // ①-bis 正文已经自动进甲方通道的那三类 → 没有「没播报」这回事。
  if (todoKindReachesClient(input.trigger.todoKind)) return null;
  // ③ 没把播报发出去
  if (tellClientDelivered(input.toolCalls)) return null;
  // ④ 正文留了行首标记
  if (input.text.split("\n").some((line) => WORK_LOG_LINE.test(line))) return null;
  return {
    todoKind: input.trigger.todoKind,
    textHead: input.text.slice(0, UNANNOUNCED_TEXT_HEAD_CHARS),
    tellClientCalls: input.toolCalls.filter((t) => t.name === "tell_client").length,
    pendingEventCount: input.pendingEventCount,
  };
}

export interface ServeOptions {
  readonly dataDir: string;
  readonly host: string;
  readonly port: number;
  readonly cwd?: string;
  readonly version: string;
  /** 打开浏览器 */
  readonly open?: boolean;
  /**
   * **单次级联最多跑几个 agent 回合**。默认 8。
   *
   * 这是烧 token 的硬上界(见 `runtime/driver.ts` 的 ③)。单用户本地服务里
   * 「一次用户消息引爆 20 个回合」既贵又难排查,所以默认值刻意保守,而它**可配**:
   * 项目大、链子长时把它调大,而不是把上界从代码里拿掉。
   */
  readonly maxCascadeRounds?: number;
  /**
   * 调度器扫描间隔(毫秒)。默认 60 秒。
   *
   * 它是**超时提问**那条周期的间隔,与排空器无关(排空的兜底有自己的
   * `dispatchIntervalMs`)。测试里调小它,就能在合理时间内观察到超时提示。
   */
  readonly schedulerIntervalMs?: number;
  /**
   * **排空器兜底定时器的间隔(毫秒)**。默认 10 秒,fixed-delay 语义
   * (上一轮排空跑完再等这么久,所以两轮永不重叠)。
   *
   * 它的职责是兜底:重启恢复、事件 nudge 漏掉的、以及外部直接改库的场合。
   * 调小它 = 兜底更及时、空转更频繁;调大它 = 更省,但状态迁移后要等更久。
   */
  readonly dispatchIntervalMs?: number;
  /**
   * **执行类回合**的超时上限(毫秒)。缺省交给 `runTurn` 自己的默认值(5 分钟)。
   *
   * 执行一个工作项会真的读代码 / 跑命令,所以它与「聊天回合」的合理上限不是
   * 同一个数 —— 这里给它一个独立的旋钮,而不是让两件事共用一个默认。
   */
  readonly turnTimeoutMs?: number;
  /**
   * **一个 agent 回合的总时长上界(毫秒)**。缺省交给 `runTurn` 的
   * `DEFAULT_WALL_CLOCK_TIMEOUT_MS`(**不设**,2026-11-25 起 —— 默认由看门狗兜底,
   * 见下面三个旋钮;显式给正值才生效,想给成本设硬顶的项目用它)。
   *
   * 与 `turnTimeoutMs` **不是同一个东西**,这也是它必须单独有一个旋钮的理由:
   *   - `turnTimeoutMs` 护的是「`prompt()` resolve 之后等 `agent_settled` 那段」,
   *     **不打断** `prompt()` 自己;
   *   - `turnWallClockMs` 到点会真的调 `RuntimeSession<RuntimeEvent>.abort()` 打断这个回合。
   *
   * Wave 1 把判定与打断做完了,但**运行期只能吃默认值** —— 宿主没有把它接出去,
   * 于是「调了上界」与「它根本没生效」在真机上长得一样。这里补上那条线。
   */
  readonly turnWallClockMs?: number;
  /**
   * **看门狗三道闸**(毫秒 / 次,2026-11-25;缺省取 `runtime/turn.ts` 的默认值):
   * `turnIdleMs` 无进展窗口(默认 10 分钟)、`turnToolMs` 单工具窗口(默认 10 分钟,
   * 也是内置 `bash` 的默认超时与封顶)、`turnMaxToolCalls` 每回合工具调用次数上限
   * (默认 200)。判的是「还在不在动」,不是「跑了多久」—— 总时长上界回答不了这个。
   */
  readonly turnIdleMs?: number;
  readonly turnToolMs?: number;
  readonly turnMaxToolCalls?: number;
  /**
   * **provider 全局刹车**的第一档冷却(毫秒)。默认 30 秒,第二档 2 分钟,
   * 封顶 8 分钟(序列见 `runtime/providerBrake.ts`,常量集中在那一个文件)。
   *
   * 连续遇到可重试的 provider 故障(限流/断网/5xx)且降不了级时,自动派发
   * 暂停这么久,而不是每 10 秒把「叫醒 3 次」的尝试预算烧一遍(三次全打在
   * 同一个限流窗口里)。⚠️ 只对**可重试**的 kind 生效:quota / auth 是
   * 账号/配置问题,等不好,照旧烧预算 → 升级 → 交代甲方。测试用它把
   * 冷却调到几十毫秒观察「到期自动恢复」。
   */
  readonly providerBrakeBaseCooldownMs?: number;
  /** **provider 全局刹车**的封顶冷却(毫秒)。默认 8 分钟;必须 ≥ base。 */
  readonly providerBrakeMaxCooldownMs?: number;
  /** **quota 长轴**的第一档冷却(毫秒)。默认 30 分钟(额度恢复的最小单位是充值/周期滚动,分钟级探测无意义)。 */
  readonly providerQuotaBrakeBaseCooldownMs?: number;
  /** **quota 长轴**的封顶冷却(毫秒)。默认 24 小时;必须 ≥ base。 */
  readonly providerQuotaBrakeMaxCooldownMs?: number;
  /**
   * **合并唤醒**的两个旋钮(见 `runtime/dispatcher.ts` 的 `collectTodos`)。
   *
   * 下游事件不再「有一条就生成一次汇报待办」,而是:
   *   - `reportBatchSize`(缺省 3):攒够这么多条就叫醒业务经理一次;
   *   - `reportMaxDelayMs`(缺省 5 分钟):最老的那条等了这么久就叫醒一次
   *     —— 它是**延迟上界**,保证事件不可能永远等不到叫醒。
   *
   * `work_failed` 与 severity ≥ high 的阻塞**绕过这两个条件,立刻叫醒**。
   */
  readonly reportBatchSize?: number;
  readonly reportMaxDelayMs?: number;
  /**
   * **同时排空几个项目**(默认 3)。
   *
   * ⚠️ 这是**唯一**限制「全局同时在烧多少 token」的东西。并发之后
   * `maxCascadeRounds` / `dispatch_attempts` / `turnWallClockMs` **全都按项目记**,
   * 没有任何一条是按进程记的 —— 所以项目的并发数就是全局花费的代理指标,
   * 它必须是一个硬上界,而不是「尽力而为」。
   *
   * 并行**不止在项目之间**:同一个项目内部**甲方那条路 ⊥ 排空那条路**也会并行
   * (忙闩的键是 `(项目, agent)`,不是项目 —— 见 `PlatformHub.busy` 的注视)。
   * 项目内那一路的串行分别由上界与忙闩管:排空**内部**逐回合串行(`drainProject`
   * 一条一条 `await`),而「同一个角色不许两条流打进同一条常驻会话」由忙闩管。
   */
  readonly maxConcurrentProjects?: number;
  /**
   * 测试 seam:替换真实的 `createAgentSession`(与 `session.ts` 的 DI 同一条理由 ——
   * 「到底把什么交给了 SDK」/「中断有没有到达会话」这类断言不该需要 provider 与网络)。
   * 生产不传。
   */
  readonly createSession?: CreateSessionFn;
  /**
   * 飞书文档的进程层(041,2026-11-29)。**缺省不接** —— `createPlatformHost` 被大量
   * 宿主级测试直接调用,它们不该摸到这台机器上真的 `lark-cli`。生产在
   * {@link runPlatformServe} 里装配真实现;测试要这一环就注入一个假的。
   */
  readonly feishuRunner?: LarkRunner;
  /** 探通之后结论管多久 / 不通之后怎么退避(测试把它们调到几十毫秒观察「停住 → 自动恢复」)。 */
  readonly feishuProbeTtlMs?: number;
  readonly feishuBackoffMs?: readonly number[];
}

const HERE = fileURLToPath(new URL(".", import.meta.url));

/**
 * 出厂副本目录(`dist/harness/system_prompts`)。
 *
 * HERE = `dist/src/platform/host/` → 上三级是 `dist/` → 再进 `harness/system_prompts/`
 * (构建时由 `scripts/copy-harness.mjs` 从仓库 `harness/` 拷过去)。
 *
 * **单独一个函数而不是两处 `resolve`** —— 启动 seed 和「恢复出厂」必须指向
 * 同一个目录:分两处写的话,改错其中一处得到的症状是「启动时说出厂副本缺失,
 * 而界面上「恢复出厂」按钮一切正常」,极难归因。
 */
function platformFactoryDir(): string {
  return resolve(HERE, "../../../harness/system_prompts");
}

export interface PlatformHost {
  readonly app: Hono;
  readonly hub: PlatformHub;
  readonly booted: BootedPlatform;
  readonly scheduler: Scheduler;
  /** 排空器的兜底触发(fixed-delay) */
  readonly dispatchTimer: FixedDelayLoop;
  /** 关掉所有常驻会话与库 */
  close(): void;
  /** 当前常驻会话数(诊断用) */
  sessionCount(): number;
}

/**
 * **降级判据的纯函数形态**(2026-10-22)。
 *
 * ⚠️ **为什么把它抽出来**:这条判据有**六条**独立的要求(可重试 / 本回合没干过活 /
 * 没超时 / 没被中断 / 有备用 provider / 没有别的回合在跑),它们会被聊天路径与
 * 工作路径两处调用 —— 两处各写一遍,迟早在「多一条少一条」上漂开,而漂开的
 * 表现是「**看起来正常的错误答案**」(例如额度故障被当成限流,于是白换一家)。
 * 抽成纯函数之后:①**判据只有一处**;②测试能直接对它做正负样本与变异自检,
 * 不必起整个宿主。
 *
 * ⚠️ **分类判据仍然只有一处**(`runtime/providerFailure.ts`):这里读它的
 * `retryable`,**不自己**再判一次「是不是限流」。
 */
export interface FailoverInput {
  readonly failure: ProviderFailure;
  /** 本回合已经跑过的工具调用数 —— 大于 0 就可能已有副作用。 */
  readonly toolCalls: number;
  readonly timedOut: boolean;
  readonly aborted: boolean;
  /** 有没有可用的备用条目(判据在 `failoverCandidatesFor(agentId)` 里)。 */
  readonly hasBackup: boolean;
  /** 还有**别的**回合在跑吗(换 provider 要改进程级 env)。 */
  readonly otherTurnRunning: boolean;
  /**
   * 候选里有没有**与故障那家不同凭据**的 provider(`hasDifferentCredentialOf`)。
   * 缺省 `false`(保守 = 现状):额度/鉴权故障不降级。
   */
  readonly hasDifferentCredential?: boolean;
}

export interface FailoverDecision {
  readonly degrade: boolean;
  /** 不降级的原因 —— 进日志与平台通知(失败必须留现场,7-N)。 */
  readonly reason: string;
}

/**
 * 候选里有没有「与故障那家**不同凭据**」的 provider(2026-11-13,归属判断)。
 *
 * 凭据就是 `apiKey` 字符串(env 通道灌进去的正是它)—— 两家 provider 配了同一个
 * key = 同一个账号,额度故障切过去照样撞墙;不同 key = 不同账号,切过去是有效的。
 */
export function hasDifferentCredentialOf(
  candidates: readonly ProviderConfig[],
  failed: ProviderConfig | undefined,
): boolean {
  if (failed === undefined) return candidates.length > 0;
  return candidates.some((p) => p.apiKey !== failed.apiKey);
}

/**
 * 该不该降级。
 *
 * 六条纪律,每条都有理由:
 * ① `failure.retryable` —— **`quota` / `auth` 是账号/配置级的**,换一家治不了
 *    (额度与凭据不是 provider 的问题,是**你的**账号的问题)。
 *    ⚠️ **例外(2026-11-13,归属判断)**:如果候选里有**不同凭据**的 provider
 *    (另一家账号),额度故障换过去是有效的 —— 此时 quota/auth 照常走后面的门。
 *    备用与故障那家**同一份凭据**时维持不降级(换了也没用)。
 * ② `toolCalls === 0` —— 有工具调用就可能已有副作用(写文件 / 发消息 / 提交),
 *    **重跑不安全**;
 * ③ 没超时 —— 「自动重跑只是把同一段卡死行为再买一遍」;
 * ④ 没被中断 —— 中断是**用户**的决定,不是故障;
 * ⑤ 有备用 provider —— 没得换就只是把「失败」写得啰嗦一点;
 * ⑥ 没有别的回合在跑 —— 换 provider 要改**进程级环境变量**,在别的回合正跑时改
 *    会把它们打到 ⇒ **宁可这次失败,不要误伤别的回合**。
 */
export function decideFailover(input: FailoverInput): FailoverDecision {
  const quotaLike = input.failure.kind === "quota" || input.failure.kind === "auth";
  if (!input.failure.retryable && !(quotaLike && input.hasDifferentCredential === true)) {
    return {
      degrade: false,
      reason: quotaLike
        ? "额度/鉴权故障(quota/auth),且备用 provider 没有不同凭据 —— 换了也没用"
        : `故障不可重试(${input.failure.kind})`,
    };
  }
  if (input.toolCalls > 0) {
    return { degrade: false, reason: "本回合已经干过活,重跑不安全" };
  }
  if (input.timedOut) {
    return { degrade: false, reason: "回合超时(重跑只是再买一遍卡死行为)" };
  }
  if (input.aborted) {
    return { degrade: false, reason: "回合被中断(那是用户的决定,不是故障)" };
  }
  if (!input.hasBackup) {
    return { degrade: false, reason: "没有可用的备用 provider" };
  }
  if (input.otherTurnRunning) {
    return { degrade: false, reason: "还有别的回合在跑(换 provider 会打到它们)" };
  }
  return { degrade: true, reason: `provider 故障(${input.failure.kind})` };
}

/**
 * 降级候选 —— **纯函数**(2026-10-22 复核时从宿主里抽出来的)。
 *
 * ⚠️ **为什么必须是纯函数**:这五条判据每一条都决定「这一轮会不会被降级」,
 * 也就是「一条活会不会死」⇒ 它们必须**能被单独断言**,而不是只能从宿主里
 * 绕一圈(起 HTTP + 假会话 + 轮询)才看得出。抽出来之后,「一个没有凭据
 * 通道的 provider 不会被选中」这条有了**一条纯断言**。
 *
 * 五条判据:
 * ① **不是当前那家** —— 换到自己等于没换;
 * ② **不是刚故障过的那家**(`failedProviderIds`)—— 否则两家来回打;
 * ③ **有 apiKey**;
 * ④ **有凭据通道**(`providerEnvKey` 有映射)——
 *    ⚠️ **这一条是 2026-10-22 复核补上的**:当时三生的凭据**只**经 env 通道进 SDK
 *    (`syncActiveProviderApiKeyEnv`),`agentDir/auth.json` 三生从不写
 *    ⇒ 没有 env 映射的 provider 切过去**必然也拿不到 key** ⇒ 那次降级是白降:
 *    故障照旧,而且这一家被记进 `failedProviderIds` ⇒ 后面**再也不会**选它。
 *    **2026-11-28 起凭据走运行期内存**(`ModelRuntime.setRuntimeApiKey`),这条过滤
 *    在机制上已不是必需;**保留**是因为没有 env 映射的那几家(amazon-bedrock /
 *    azure / github-copilot / huggingface / openai-codex / typesafe)本来就不靠
 *    「一个简单 key」—— 降级过去多半也用不了,放开它要单独验证。
 * ⑤ **模型解析得出来**(`resolveModel` 非 null)—— 模型不认识,切过去只是换个错。
 */
export function failoverCandidatesOf(
  providers: readonly ProviderConfig[],
  currentId: string | undefined,
  failedProviderIds: ReadonlySet<string>,
): ProviderConfig[] {
  const out: ProviderConfig[] = [];
  for (const p of providers) {
    if (currentId !== undefined && p.id === currentId) continue;
    if (failedProviderIds.has(p.id)) continue;
    if (p.apiKey === "") continue;
    if (providerEnvKey(p.provider) === undefined) continue;
    if (
      resolveModel({
        provider: p.provider,
        modelId: p.modelId,
        apiKey: p.apiKey,
        baseUrl: p.baseUrl ?? null,
      }) === null
    ) {
      continue;
    }
    out.push(p);
  }
  return out;
}

/**
 * 宿主的四个回合上限 → `runTurn` / `runWorkItem` 的选项(2026-11-25)。
 *
 * **不给默认值**:缺省由 `runTurn` 自己那份常量兜底 —— 两个地方各写一个默认值,
 * 迟早会漂,而漂的表现是「文档说 10 分钟、实际是另一个数」。
 * **两条执行路径共用这一份**(聊天 `runAgentTurn` / 工作 `runWorkInSession`):
 * 只接一条等于没接 —— 这正是 `turnWallClockMs` 当年那个「调了上界但没生效」的形状。
 */
function turnLimits(opts: ServeOptions): {
  wallClockTimeoutMs?: number;
  idleTimeoutMs?: number;
  toolTimeoutMs?: number;
  maxToolCalls?: number;
} {
  return {
    ...(opts.turnWallClockMs !== undefined ? { wallClockTimeoutMs: opts.turnWallClockMs } : {}),
    ...(opts.turnIdleMs !== undefined ? { idleTimeoutMs: opts.turnIdleMs } : {}),
    ...(opts.turnToolMs !== undefined ? { toolTimeoutMs: opts.turnToolMs } : {}),
    ...(opts.turnMaxToolCalls !== undefined ? { maxToolCalls: opts.turnMaxToolCalls } : {}),
  };
}

/**
 * 装配宿主(不监听)。测试可以直接拿 `app` 打请求,不必占端口。
 */
export function createPlatformHost(opts: ServeOptions): PlatformHost {
  const booted = bootPlatform({
    dataDir: opts.dataDir,
    clientLog: (l) => log.muted(l),
    // ⚠️ **必须与下面那个 `const cwd = opts.cwd ?? booted.settings.cwd` 同一个根。**
    // 代码服务的包含性校验(`codeservice/git.ts`)按它算,而会话 cwd 按 `cwd` 算;
    // 两者不一致时,仓库明明在会话的工作目录里,核对却说它在工作根之外。
    ...(opts.cwd !== undefined ? { workspaceRoot: opts.cwd } : {}),
    ...(opts.feishuRunner !== undefined ? { feishuRunner: opts.feishuRunner } : {}),
    ...(opts.feishuProbeTtlMs !== undefined ? { feishuProbeTtlMs: opts.feishuProbeTtlMs } : {}),
    ...(opts.feishuBackoffMs !== undefined ? { feishuBackoffMs: opts.feishuBackoffMs } : {}),
  });
  const db = booted.deps.db;
  const now = booted.now;
  const newId = booted.newId;

  // provider 全局刹车(批次 31 建立短轴;2026-11-14 双轴化):冷却常量的覆盖入口 ——
  // 默认值集中在 `providerBrake.ts`,这里只把 `ServeOptions` 的四个旋钮接过去(缺省 = 不覆盖)。
  configureProviderBrake({
    baseCooldownMs: opts.providerBrakeBaseCooldownMs,
    maxCooldownMs: opts.providerBrakeMaxCooldownMs,
    quotaBaseCooldownMs: opts.providerQuotaBrakeBaseCooldownMs,
    quotaMaxCooldownMs: opts.providerQuotaBrakeMaxCooldownMs,
  });

  /**
   * 启动时把组织补进**每一个已存在的项目**(幂等)。
   *
   * ── 为什么必须在启动时做一次(2026-10-08,加 `coding_worker` 时发现)──
   *
   * `ensureOrg` 只保证「组织里有哪些人」,而**「谁在哪个项目里」**是另一张表
   * (`project_assignments`),它此前只在**立项那一刻**写过一次。于是**新增一个
   * 角色**这件事对存量项目是**结构性不发生**的:
   *
   *   · 老的库里 `cw` 会被 `ensureOrg` 建出来(组织级),但它不是任何已存在项目的成员
   *   · `buildToolContext` 对非成员返回 `agent_not_assigned` ⇒ 它连会话都建不出来
   *   · 项目经理 `work_create(assigneeRole='coding_worker')` 会撞上
   *     「项目里没有这个角色的成员」⇒ 编码工**永远不会被派活**
   *
   * 而屏幕上是**看不出**这件事的:成员页列出的是「这个项目里有谁」,
   * 少的那个角色只是不出现,看起来和「还没派到它」一模一样 —— 又一次 7-E。
   *
   * 放在**启动**而不是每次消息:这是**一次性对齐**(升级完成之后每轮都是空转),
   * 而每条消息都跑一遍会让「谁在项目里」多一条与用户操作竞争写的路径。
   * `ensureProjectOrg` 只补**一行都没有**的人,不复活被移出的成员(见它的注释)。
   */
  {
    // ⚠️ **两步都要**,顺序也不能反:`ensureOrg` 先把「组织里有哪几个人」补齐
    // **并校准显示名**(角色改名之后库里那一行还停在旧名的就是这种情况),
    // `syncOrgForExistingProjects` 再把缺的人补进各个项目。
    // 只做第二步时 `cw` 也能进项目(`ensureProjectOrg` 自己会补种 agent),
    // 但 **`wk` 的显示名会一直是「工程师」** —— 那就是「同一个角色两个名字」
    // 那种看不见的漂移,`tests/web/role-names.test.ts` 的存在就是为了它。
    const org = ensureOrg(db, now());
    for (const c of org) log.muted(`platform: 组织播种/校准 —— ${c}`);
    const lines = syncOrgForExistingProjects(db, now());
    for (const l of lines) log.muted(`platform: 组织对齐 —— ${l}`);
  }

  // ── 知识语料:启动时对所有项目重扫一遍(设计 `docs/DESIGN-KNOWLEDGE.md` §5 的 T5)──
  //
  // 为什么在启动就跑,而不是"等下一个回合边界":语料的读者是**任何一次检索**,
  // 而排空器只处理活跃流水线 —— 存量项目必须在第一次检索之前就被索引到。
  // 与组织对齐同一形状:幂等、每次启动都可以跑、结论落日志(缺哪条、跳过了对账都要说)。
  {
    const reports = reindexAllKnowledge(knowledgeIndexDeps());
    for (const r of reports) log.muted(`platform: 知识语料 ${describeReport(r)}`);
  }

  // ── 自己的仓库(040):启动时把三个执行角色的仓库建出来 ──────────────────
  //
  // 为什么在启动:每轮的任务前要写出仓库的**绝对路径**(`runtime/ownKitContext.ts`),
  // 路径指向一个不存在的目录,模型的第一反应是「先建目录」而不是「往里写」。
  // `initRepo` 幂等(已有仓只补缺的文件);回合收尾还有一道兜底。建不出来只落日志
  // —— 此刻没有项目可以挂系统消息,而卡上会如实显示「目录还没建出来」。
  for (const role of OWN_REPO_ROLES) {
    const problem = ensureOwnRepo(role);
    if (problem !== null) log.error(`platform: ${roleDisplayName(role)}自己的仓库没建出来 —— ${problem}`);
  }

  /**
   * 语料索引的装配 —— 与工具层**同一份依赖**(工作区端口 + 工作根)。
   *
   * 缺工作区时 `makeArtifactTextReader` 回 `null`,索引器会如实把工件记成"读不到"
   * 并**保留旧块**(见 `knowledge/reindex.ts` 文件头 ②):不静默跳过,也不删已有语料。
   */
  function knowledgeIndexDeps(): KnowledgeIndexDeps {
    return {
      db, now, newId,
      ...(booted.deps.workspace !== undefined ? { workspace: booted.deps.workspace } : {}),
      workspaceRoot: workspaceRootOf(),
    };
  }

  const cwd = opts.cwd ?? booted.settings.cwd;

  // ══ 工作区:一个项目 = 一个 git 仓库(设计 `docs/DESIGN-WORKSPACE.md` §2/§3)══
  //
  // 三件事在这里接线,顺序就是它们的依赖顺序:
  //   ① **建仓** —— 立项时与 `POST /api/projects` 时(`ensureWorkspace`,一份实现),
  //      以及回合边界的兜底(`ensureProjectRepo`:库里的项目可能比这次改动更老,
  //      那些项目没有仓);
  //   ② **提交** —— 每个回合边界做一次 housekeeping(成功/失败/超时都做,7-N);
  //   ③ **索引向 git 收敛** —— 提交前重算工件正文的 sha/bytes,提交后回填
  //      `commit_sha`(设计 §3.4 的第 1、4 步)。

  /**
   * 工作区端口。缺省由 `bootPlatform` 注入真实现;这里保证**拿不到时交给调用方的
   * 是一句装配错误**,而不是 `undefined` —— 后者会让工具层在「没接盘」和
   * 「写了但没生效」之间没有任何区别(设计 §4.3 的 fail-closed)。
   */
  function workspacePort(): WorkspacePort {
    return (
      booted.deps.workspace ??
      unavailableWorkspace(
        "本次装配没有工作区端口 —— 工件正文落不了盘,回合边界也没有仓可提交",
      )
    );
  }

  /** **全局工作根**。与会话 cwd 同一个根(见 `BootOptions.workspaceRoot` 的注释)。 */
  function workspaceRootOf(): string {
    return booted.deps.workspaceRoot ?? cwd;
  }

  /** 项目根 = `<工作根>/projects/<projectId>` —— 算式只有一处(`workspace/root.ts`)。 */
  function projectRoot(projectId: string): string {
    return projectWorkspaceRoot(workspaceRootOf(), projectId);
  }

  /**
   * `.gitignore` —— **设计 §3.3 原文那几条**,不加不减。
   *
   * ⚠️ 交付口径是「整仓对甲方可见」(设计 §7),所以这不是内部卫生:第 1 条是
   * **唯一**挡在秘密与甲方之间的机制。要加规则就在项目里改这份文件
   * (`initRepo` 只补缺、不覆盖),**不要**在这里悄悄加宽 —— 加宽会让本该提交的
   * 模板文件也消失,而那种缺失没有任何判据会报。
   */
  const WORKSPACE_GITIGNORE = [
    "# 秘密:永不提交,并在提交时告警",
    ".env",
    "*.key",
    "*.pem",
    "secrets/",
    "",
    "# 平台暂存",
    ".platform-tmp/",
    "",
  ].join("\n");

  /**
   * 项目 README —— 平台写的是**目录约定**,项目名与目标从库里那一行来。
   *
   * 这条通道此前是空的:模型自己编目录名(`wk_*` / `pj_*_output` —— 盘上有这些
   * 名字,而 `grep -rn "wk_\|_output" src/` 零命中)。目录约定写在 README 里,
   * 至少有一个不靠记忆的落点。
   */
  function projectReadme(row: { name: string; goal: string }): string {
    return [
      `# ${row.name}`,
      "",
      "> 三生平台的工作区:一个项目 = 一个 git 仓库。目录约定写在下面,不靠记忆。",
      "",
      "## 目标",
      "",
      row.goal,
      "",
      "## 目录",
      "",
      "- `artifacts/` —— 工件正文(平台写;索引在库里的 `artifacts` 表)",
      "- `work/<workId>/` —— 每个工作项的中间产物 / 临时文件",
      "- `services/<name>/` —— 代码服务交付物(服务目录里要有 `Dockerfile`)",
      "",
      "这个文件只在**缺失时**由平台写入:改过它之后平台不会再覆盖。",
      "",
    ].join("\n");
  }

  /**
   * 某个上下文的会话工作目录(设计 §2)。
   *
   * **无条件按项目**:项目会话的 cwd = `<工作根>/projects/<projectId>`;没挂项目的对话
   * (`projectId === null`)仍在工作根本身、且**不建仓** —— 立项之前没有项目,
   * 给一条空会话建仓等于凭空造出一个仓库。
   *
   * ⚠️ **没有「建不出来就退回工作根」这条兜底了**(原来的 `isolateProjectCwd` 分支
   * 有,那个开关与分支已随「老数据不要」一起删)。退回工作根 = 把项目的相对路径根
   * **静默搬走**,而模型会继续往工作根写 —— 屏幕上与「一切正常」一模一样。
   * 所以建不出来就让会话建不起来(SDK 的 `bash` 会报 `Working directory does not
   * exist`,这是看得见的),同时留一行 error。
   *
   * 目录**必须真的存在**:SDK 的 `bash` 会 `fsAccess(cwd)` 并在缺失时报错
   * (`pi-coding-agent/dist/core/tools/bash.js`),而 SDK 只建会话目录
   * (`SessionManager` 的 `sessionDir`),不建 cwd 本身。
   */
  function sessionCwd(projectId: string | null): string {
    if (projectId === null) return cwd;
    const dir = projectRoot(projectId);
    try {
      mkdirSync(dir, { recursive: true });
    } catch (e) {
      log.error(
        `platform: 建项目 ${projectId} 的工作目录失败(${dir}):` +
          `${e instanceof Error ? e.message : String(e)} —— **不退回工作根**` +
          `(退回会把项目的相对路径根搬走,而模型照旧往工作根写)。`,
      );
    }
    return dir;
  }

  /**
   * 立项时把项目仓建出来(设计 §2 / §6 第 3 步):`mkdir -p <项目根>` +
   * `git init` + 写 `.gitignore` / `README.md` + 首次提交。
   *
   * **幂等**:`initRepo` 只补缺的文件、已有仓时不重置任何东西。
   * 失败**必须可见**(项目行已经进了库,收不回来;能做的只有把现场说出来)。
   *
   * ⚠️ **这是「建工作区」的唯一一份实现,两个调用点共用**:
   *   ① `project_open` 工具那条路(`handleUserMessage` 的回合收口,下面的调用点);
   *   ② `POST /api/projects` 那条路(`createPlatformApp` 的 `ensureWorkspace` 注入)。
   * 真机冒烟抓到过只接 ① 的后果:经 HTTP 建的项目**没有目录也没有仓**,
   * `GET …/workspace` 一直回 `runtime: "unavailable"`(ENOENT)—— 一个死项目。
   * 复制 README / `.gitignore` 文案就是漂移的开始,所以签名统一成**按 id 查行**。
   */
  function ensureWorkspace(projectId: string): void {
    const row = getProjectRow(db, projectId);
    if (row === null) {
      // 项目行不在(被重置 / 删除)⇒ 没有「项目名 / 目标」可以写进 README。
      // 不建一个没人认领的目录:工作区路由会把它列成孤儿,而没有任何人会去收拾。
      log.warn(`platform: 建工作区失败 —— 库里找不到项目 ${projectId}(不建目录)`);
      return;
    }
    const root = projectRoot(projectId);
    try {
      mkdirSync(root, { recursive: true });
    } catch (e) {
      reportWorkspaceProblem(
        projectId,
        "建目录失败",
        `${root}:${e instanceof Error ? e.message : String(e)}`,
      );
      return;
    }
    const r = workspacePort().initRepo({
      root,
      gitignore: WORKSPACE_GITIGNORE,
      readme: projectReadme(row),
    });
    if (!r.ok) {
      reportWorkspaceProblem(projectId, "建仓失败", r.problem);
      return;
    }
    log.muted(
      `platform: 项目 ${projectId} 的工作区${r.value.created ? "已建仓" : "已存在"}` +
        `(${root}${r.value.sha !== null ? ` · HEAD ${r.value.sha.slice(0, 8)}` : ""})`,
    );
  }

  /**
   * 回合边界的兜底建仓:仓**在**就只花一次 `existsSync`。
   *
   * 为什么需要它:仓本该在 `project_open` / `POST /api/projects` 建好,而**库里的项目
   * 可能比这次改动更老**(真实数据目录里的存量项目、测试里直接 INSERT 的项目行)。
   * 那些项目没有仓,于是每个回合边界的提交都会失败 —— 一次 `existsSync` 换掉每回合
   * 一条可见失败。
   */
  function ensureProjectRepo(projectId: string): boolean {
    const root = projectRoot(projectId);
    if (existsSync(join(root, ".git"))) return true;
    ensureWorkspace(projectId);
    return existsSync(join(root, ".git"));
  }

  // ── 自己的仓库(migration 040,2026-11-28)────────────────────────
  //
  // `<工作根>/roles/<角色>/`:三个执行角色各自的工具箱,**不属于任何项目**。
  // 算式只有一处(`workspace/root.ts` 的 `agentWorkspaceRoot`);谁能有仓库也只有
  // 一处判据(`harness/ownTools.ts` 的 `ownsRepo` = ceiling 里有 `own.write`)。
  // 格式、进会话的方式、刹车见 `docs/DESIGN-PLATFORM.md` 末尾那一节。

  /**
   * 自己的仓库的 `.gitignore` —— 项目仓那四条秘密规则**原样**,再加依赖与缓存:
   * 一个 MCP 服务目录里带 `node_modules/` 是常态,那不是「他的工具的内容」。
   */
  // 写成函数而不是模块级常量:启动时(本函数靠前的位置)就会调 `ensureOwnRepo`,
  // 常量声明在后面 ⇒ TDZ(真机上一启动就抛 `Cannot access before initialization`)。
  function ownRepoGitignore(): string {
    return [
    "# 秘密:永不提交,并在提交时告警",
    ".env",
    "*.key",
    "*.pem",
    "secrets/",
    "",
    "# 依赖与缓存(不是工具的内容)",
    "node_modules/",
    ".venv/",
    "__pycache__/",
    "*.pyc",
    "",
    "# 平台暂存",
    ".platform-tmp/",
    "",
    ].join("\n");
  }

  /** 自己的仓库的 README —— 平台写的是「这里放什么、怎么放」,只在缺失时写。 */
  function ownRepoReadme(role: ProjectRole): string {
    return [
      `# ${roleDisplayName(role)}自己的仓库`,
      "",
      "> 不属于任何项目。以后每个项目都用得上的东西放这里:工具、做法、常翻的资料。",
      "> 项目收口了,这个仓库还在。",
      "",
      "## 一个工具一个目录",
      "",
      "```",
      "tools/<名字>/",
      "├── SKILL.md      ← 说明书(必需):开头一段 frontmatter 里必须有 description",
      "├── …            ← 可选:脚本、数据",
      "└── mcp.json     ← 可选:有它 = 这是一个 MCP 服务(本地进程)",
      "```",
      "",
      "- 目录名就是工具的名字(小写字母、数字、连字符)。",
      "- 写完就是你的,下一轮起生效;不需要谁放行。",
      "- 每轮结束平台提交一次这个仓库(密钥文件、依赖目录、超过 10 MB 的单文件不进版本库)。",
      "",
      "这个文件只在**缺失时**由平台写入:改过它之后平台不会再覆盖。",
      "",
    ].join("\n");
  }

  /**
   * 建自己的仓库(幂等):`git init` + 写 `.gitignore` / `README.md` + 首次提交。
   *
   * 启动时对三个有仓库的角色各跑一次;回合收尾时兜底再查一次 `.git` 在不在。
   * 失败返回一句原因(启动时只有日志可落;回合收尾时由调用方落进项目内部会话)。
   */
  function ensureOwnRepo(role: ProjectRole): string | null {
    const root = agentWorkspaceRoot(workspaceRootOf(), role);
    try {
      mkdirSync(root, { recursive: true });
    } catch (e) {
      return `建目录失败 ${root}:${e instanceof Error ? e.message : String(e)}`;
    }
    const r = workspacePort().initRepo({ root, gitignore: ownRepoGitignore(), readme: ownRepoReadme(role) });
    return r.ok ? null : `建仓失败 ${root}:${r.problem}`;
  }

  /**
   * 这个 agent 有没有自己的仓库;有就给出绝对路径。
   *
   * `null` = 没有(业务经理 / 项目经理,或角色未知)—— 调用方据此整段不做,
   * 不猜、不给一个空目录。
   */
  function ownRepoRootOf(agentId: string): ProjectRole | null {
    const a = getAgent(db, agentId);
    return a !== null && isProjectRole(a.role) && ownsRepo(a.role) ? a.role : null;
  }

  /** 这个 agent 自己仓库里与 MCP 有关内容的指纹;没有仓库的角色是 `null`。 */
  function ownMcpFingerprintOf(agentId: string): string | null {
    const role = ownRepoRootOf(agentId);
    return role === null ? null : ownMcpFingerprint(agentWorkspaceRoot(workspaceRootOf(), role));
  }

  /**
   * 回合收尾:提交自己的仓库,并在需要时换掉这个角色的常驻会话。
   *
   * 与 `housekeepingCommit` 并列、互不依赖:那个管项目仓,这个管角色自己的仓库;
   * 项目仓那边提前 return(项目行没了 / 建仓失败)不影响这边。
   *
   * **换会话的判据只有一条**:仓库里与 MCP 有关的内容(`ownMcpFingerprint`)与这条会话
   * **建的时候**不一样 ⇒ 丢掉这个角色的常驻会话。MCP 的配置是在**建会话那一刻**定下的
   * (平台完全接管 `loadConfig`,返回的是一份常量),不换会话,他刚写好 / 刚改过的服务要
   * 等到下次重启才生效 —— 而他下一轮只会看到「工具不在」。说明类工具不换:它们每轮由
   * 上下文现列(`runtime/ownKitContext.ts`),本来就跟得上。
   *
   * ⚠️ 判据**不看「这一轮有没有新提交」**:2026-11-28 真模型实验里工程师写完工具后自己
   * 把仓库提交了,平台没有东西可提 ⇒ 第一版(看新提交)没换会话。谁提交的、提交没提交
   * 都不重要,重要的是仓库现在的内容。
   */
  function housekeepingOwnRepo(agentId: string, outcome: string, projectId: string | null): void {
    const role = ownRepoRootOf(agentId);
    if (role === null) return;
    const root = agentWorkspaceRoot(workspaceRootOf(), role);
    // 仓在就只花一次 `existsSync`(启动时建过;库重置、工作目录改过才需要兜底建)。
    // ⚠️ **不能每次都调 `initRepo`**:它会把工作树里的改动以「三生平台」的身份提交掉
    // (`initRepo` 结尾无条件 commit),下面那次以角色为作者的提交就永远没有东西可提 ——
    // 「归属由 git 承载」这条就静默失效了。第一版正是这么错的,宿主级测试当场抓到。
    if (!existsSync(join(root, ".git"))) {
      const problem0 = ensureOwnRepo(role);
      if (problem0 !== null) {
        reportOwnRepoProblem(projectId, agentId, "自己的仓库建不出来", problem0);
        return;
      }
    }
    const member = ORG.find((m) => m.id === agentId);
    const name = member?.name ?? getAgent(db, agentId)?.displayName ?? agentId;
    const r = workspacePort().commit({
      root,
      author: `${name} <${agentId}@sansheng.local>`,
      message: `housekeeping: ${name} 的回合结束(${outcome})`,
    });
    if (!r.ok) {
      reportOwnRepoProblem(projectId, agentId, "自己的仓库提交失败", `${r.problem}(仓库 ${root})`);
      return;
    }
    if (r.value.excluded.length > 0) {
      const items = r.value.excluded
        .map((e) => `${e.path}(${e.reason === "secret" ? "秘密" : "超大"})`)
        .join("、");
      reportOwnRepoProblem(projectId, agentId, "自己的仓库有文件没有进版本库", `${items}(仓库 ${root})`);
    }
    if (r.value.committed) {
      log.muted(`platform: ${name} 自己的仓库已提交 ${r.value.sha?.slice(0, 8) ?? ""}(${outcome})`);
    }

    // ── 换会话:按「仓库里与 MCP 有关的内容」比对,不按「这次有没有新提交」──────────
    //
    // ⚠️ 第一版的判据是「平台这次提交了新东西 && 里面有 MCP 服务」。2026-11-28 真模型实验
    // 当场戳穿:工程师写完 textstats 后**自己把仓库提交了**,平台收尾没有东西可提 ⇒ 没换
    // 会话 ⇒ 下一轮他的工具面上根本没有那个工具,却被告知它在(他花了三十多次调用到处找)。
    // 谁提交的、有没有提交都不重要 —— 重要的是「仓库现在是什么」对「这条会话建的时候是什么」。
    const now = ownMcpFingerprintOf(agentId);
    const suffix = `::${agentId}`;
    const stale = [...sessions.keys()].filter((k) => k.endsWith(suffix) && ownMcpBuilt.get(k) !== now);
    if (stale.length > 0) {
      disposeAgentSessions(agentId, `自己仓库里与 MCP 有关的内容变了(${stale.length} 条会话的工具面过期)`);
    }
  }

  /**
   * 自己的仓库的问题落进**这个项目**的内部会话(与项目仓的问题同一个落点、同一种
   * 「同一条只播一次」),但去重的键按 `(项目, 角色)` 记 —— 否则会与项目仓那条
   * 互相覆盖:项目仓没问题时会把键清掉,自己仓库的同一条问题就每轮重播一次。
   */
  function reportOwnRepoProblem(projectId: string | null, agentId: string, title: string, detail: string): void {
    if (projectId === null) {
      log.warn(`platform: ${agentId} ${title}:${detail}`);
      return;
    }
    reportWorkspaceProblem(projectId, title, detail, `${projectId}#own:${agentId}`);
  }

  /**
   * 索引**向 git 收敛**(设计 §3.4 第 1 步):对索引里登记的每一条正文路径重算
   * `sha256` / `bytes`,与行里记的不一致就把它拉回事实。
   *
   * ⚠️ 这是 `updateArtifactBody` 的**第一个生产调用方**。没有它,人手工改过一次
   * 工件正文之后库里的 `body_sha256` 会一直停在旧哈希上 —— 而「索引说谎」在读面上
   * 表现为「读面说漂移」,看起来像故障,其实只是没有人做过这一步。读面报漂移与这里
   * 收敛并不矛盾:两次提交之间的漂移照样看得见,下一次回合边界把它收敛掉。
   *
   * 文件**不在**盘上时不改行:`missing` 是读面要如实报的事实,在这里连行一起改掉
   * 等于替它把「文件没了」抹平。
   */
  function reconcileArtifactBodies(projectId: string): Set<string> {
    const touched = new Set<string>();
    const root = projectRoot(projectId);
    const ws = workspacePort();
    for (const p of artifactBodyPaths(db, projectId)) {
      const row = getArtifact(db, p.artifactId);
      if (row === null) continue;
      const rd = ws.read({ root, path: p.path });
      if (!rd.ok) continue;
      const sha = ws.sha256(rd.value);
      const bytes = Buffer.byteLength(rd.value, "utf8");
      if (sha === row.bodySha256 && bytes === row.bodyBytes) continue;
      updateArtifactBody(
        db,
        p.artifactId,
        { bodyPath: p.path, bodySha256: sha, bodyBytes: bytes },
        now(),
      );
      touched.add(p.artifactId);
      log.muted(
        `platform: 项目 ${projectId} 的工件 ${p.artifactId} 正文与索引不一致 —— ` +
          `索引已按盘上的事实收敛(${p.path})`,
      );
    }
    return touched;
  }

  /**
   * 回填「正文是被哪一次提交引入的」(设计 §3.4 第 4 步)。
   *
   * 判据是**两件事都成立**:① 这次提交里有这条路径(`git show` 成功);② 读出来的
   * 字节与库里记的 `body_sha256` 一致。缺一不可 —— 只按路径回填会在「索引与盘不
   * 一致」时记下一个指向**别的**内容的 sha,而那个假 sha 读出来是一份错的正文。
   *
   * 已经记过、且这次没被改过的行**不动**:`commit_sha` 的语义是「引入正文的提交」,
   * 不是「最后一次提交」—— 后者会让平台每写一个工件就把所有工件的版本一起往前推。
   */
  function backfillCommitSha(
    projectId: string,
    sha: string,
    reconciled: ReadonlySet<string>,
  ): number {
    const root = projectRoot(projectId);
    const ws = workspacePort();
    let n = 0;
    for (const p of artifactBodyPaths(db, projectId)) {
      const row = getArtifact(db, p.artifactId);
      if (row === null) continue;
      if (row.commitSha !== null && !reconciled.has(p.artifactId)) continue;
      const at = ws.show({ root, sha, path: p.path });
      if (!at.ok) continue;
      if (ws.sha256(at.value) !== row.bodySha256) continue;
      setArtifactCommitSha(db, p.artifactId, sha);
      n++;
    }
    return n;
  }

  /**
   * 平台级的工作区问题要**看得见**(设计 §3.1:静默吞掉会让「提交了」与「没提交」
   * 在屏幕上长得一样)。
   *
   * 落点 = 一条 `kind='system'` 的**内部会话**消息(`agent_id` 为 NULL,与
   * `announceDrain` / `reportUnannouncedTurn` 同一个形状)。项目页的「组织运行态」
   * 按 `kind === 'system'` 收它们;正文首行前缀不认识时归「平台通知」一档,
   * **正文原样显示** —— 所以这条消息不会因为前端没加一条前缀而消失
   * (`web/src/lib/platformNotices.ts` 的 other 一类)。
   *
   * ⚠️ **同一个问题只播报一次**:提交失败与「有文件没进版本库」会**每个回合**重来
   * (那正是「下次边界重试」的语义),每回合一条 system 消息会把「组织运行态」淹掉,
   * 而报多了就没人看了。日志每回合照留;问题变了或恢复正常之后再来会重新播报。
   */
  const announcedWorkspaceProblems = new Map<string, string>();
  /**
   * @param dedupeKey 去重的键,缺省 = 项目自己。角色自己的仓库的问题按 `(项目, 角色)`
   *   记(`housekeepingOwnRepo`)—— 与项目仓那条互不覆盖。
   */
  function reportWorkspaceProblem(projectId: string, title: string, detail: string, dedupeKey: string = projectId): void {
    const line = `⚠️ 工作区${title}:${detail}`;
    log.warn(`platform: 项目 ${projectId} ${line}`);
    if (announcedWorkspaceProblems.get(dedupeKey) === line) return;
    announcedWorkspaceProblems.set(dedupeKey, line);
    const sessionId = ensureMainSession(db, projectId, now(), newId);
    appendSessionMessage(db, {
      id: newId("m"),
      sessionId,
      agentId: null,
      kind: "system",
      content:
        `${line}\n` +
        "这不影响这一回合已经完成的事,但**盘上的改动没有进版本库** —— " +
        "下一个回合边界还会重试。",
      createdAt: now(),
      // 平台通知不属于任何封套(与 `announceDrain` / `reportUnannouncedTurn` 同)。
      originSource: null,
      triggerKind: null,
    });
  }

  /**
   * 回合边界的 housekeeping 提交(设计 §3.1 / §3.4)。
   *
   * 成功、失败、超时**都做** —— 失败也要留现场(7-N)。次序:
   * ① 索引向盘收敛 ② 提交 ③ 回填 `commit_sha` ④ 把闸门挡下的条目说出来。
   *
   * ⚠️ **它是同步的**(端口实现全是 `execFileSync`),这一点是刻意的:回合结束那一刻
   * 宿主已经广播了 `message_end` / `agent_end`,前端会立刻来拉一次工作区;而 Node 是
   * 单线程 —— 同步提交跑完之前那次刷新请求根本进不来。于是屏幕上看到的就是提交之后
   * 的状态,不需要为它另造一条 WS 事件。
   */
  function housekeepingCommit(projectId: string | null, agentId: string, outcome: string): void {
    if (projectId === null) return; // 没挂项目的对话不建仓(设计 §2)
    const row = getProjectRow(db, projectId);
    if (row === null) return; // 项目已经不在库里(重置/删除):没有仓可提交
    if (!ensureProjectRepo(projectId)) return; // 失败已在 reportWorkspaceProblem 里可见
    const member = ORG.find((m) => m.id === agentId);
    const name = member?.name ?? getAgent(db, agentId)?.displayName ?? agentId;
    const ws = workspacePort();
    const reconciled = reconcileArtifactBodies(projectId);
    const r = ws.commit({
      root: projectRoot(projectId),
      // 归属由 git 承载:author 是**角色中文名**(唯一来源 `ORG`),committer 是平台
      // (设计 §3.1 实测:`author=业务经理 <…> | committer=bot <…>`)。
      author: `${name} <${agentId}@sansheng.local>`,
      message: `housekeeping: ${name} 的回合结束(${outcome})`,
    });
    if (!r.ok) {
      reportWorkspaceProblem(projectId, "提交失败", r.problem);
      return;
    }
    let problemReported = false;
    if (r.value.excluded.length > 0) {
      const items = r.value.excluded
        .map((e) => `${e.path}(${e.reason === "secret" ? "秘密" : "超大"})`)
        .join("、");
      reportWorkspaceProblem(
        projectId,
        "有文件没有进版本库",
        `${items} —— 交付口径是整仓对甲方可见,**没进去的东西甲方也拿不到**。`,
      );
      problemReported = true;
    }
    if (r.value.sha !== null) {
      // ⚠️ **不看 `committed`**:这一次没有新提交时 HEAD 仍然是「正文所在的那次提交」,
      // 而索引里 `commit_sha` 为 NULL 的行同样要收敛 —— 否则一个仓是**懒建**的项目
      // (首次提交由 `initRepo` 做、已经包含这些文件)会永远回填不上。
      const n = backfillCommitSha(projectId, r.value.sha, reconciled);
      if (r.value.committed) {
        log.muted(
          `platform: 项目 ${projectId} 的工作区已提交 ${r.value.sha.slice(0, 8)}` +
            `(author ${name} · ${outcome} · 回填 ${n} 条 commit_sha)`,
        );
      } else if (n > 0) {
        log.muted(
          `platform: 项目 ${projectId} 的工作区无变更(HEAD ${r.value.sha.slice(0, 8)})` +
            `—— 回填了 ${n} 条 commit_sha`,
        );
      }
    }
    // 恢复正常:下次再出问题(哪怕是同一条)会重新播报一次。
    if (!problemReported) announcedWorkspaceProblems.delete(projectId);

    // ── 知识语料:重扫本项目(设计 `docs/DESIGN-KNOWLEDGE.md` §5 的 T3)──
    reindexKnowledgeQuietly(projectId);
  }

  /**
   * 知识语料重扫 —— **不许把回合收尾打挂**:它在 `finally` 里,一次抛错会盖掉
   * 一个已经跑完的回合的真实现场(7-N)。
   *
   * 失败只落 `log.error`,**不走 `reportWorkspaceProblem`** —— 那条通知的前缀写着
   * 「⚠️ 工作区」、尾巴写着"改动没进版本库",拿它报语料等于让通知撒谎。
   * 语料是可重算的(下一个回合边界 / 下次启动会重试),但失败必须留痕。
   */
  function reindexKnowledgeQuietly(projectId: string): void {
    try {
      const report = reindexProjectKnowledge(knowledgeIndexDeps(), projectId);
      if (report.pruned > 0 || report.unreadable.length > 0 || report.pruneSkipped !== null) {
        log.muted(`platform: 知识语料 ${describeReport(report)}`);
      }
    } catch (e) {
      log.error(
        `platform: 知识语料重扫失败(项目 ${projectId}):` +
          `${e instanceof Error ? e.message : String(e)} —— 语料停在上一版,检索结果可能过期`,
      );
    }
  }

  /**
   * 派发一条工作项时建它的工作目录(设计 §2):`<项目根>/work/<workId>/`,返回绝对路径。
   *
   * 建不出来时**不返回 null**:返回路径本身就是「工作目录是这里」这个事实,而
   * 建不出来会由工具层写文件时响亮失败(写不进一个不存在的目录)。这里只把现场
   * 说清楚。
   */
  function ensureWorkDir(projectId: string, workId: string): string {
    const dir = join(projectRoot(projectId), "work", workId);
    try {
      mkdirSync(dir, { recursive: true });
    } catch (e) {
      log.warn(
        `platform: 建工作项 ${workId} 的工作目录失败(${dir}):` +
          `${e instanceof Error ? e.message : String(e)}`,
      );
    }
    return dir;
  }

  // ── 按角色配模型(2026-12-04)─────────────────────────────────────
  //
  // 此前这里是**一个平台级模型槽**(`currentModel` / `currentProvider`):五个角色
  // 共用一个模型,降级也是平台级的(换一家 = 五个角色一起换)。
  // 现在是**每个角色一个条目**,解析顺序:
  //
  //   运行期降级借用的条目 > 设置里 `roleModels[role]` > 默认条目(activeProviderId)
  //
  // ⚠️ **为什么降级必须按角色**:强模型(研究员 / 项目经理 / 质检)一次限流若把
  // 平台级默认条目换掉,工程师那条便宜通道会跟着一起被掀走 —— 而它正是为了省钱
  // 才配成小模型的。所以「故障过谁」与「借用了谁」都按角色分桶,降级只丢**那个
  // 角色**的常驻会话。

  /** 运行期:某角色被降级后**临时借用**的条目 id。用户改设置时清空。 */
  const roleFailoverEntryId = new Map<ProjectRole, string>();

  /**
   * 运行期:某角色**已经故障过**的条目 id(降级之后不再回去)。
   *
   * ⚠️ **为什么**:候选是「除当前条目外的其它条目」—— 降级到 B 之后,A 就重新变成
   * 候选了 ⇒ 下一轮又切回 A ⇒ **两家来回打**(A 刚限流过)。
   * 用户在界面上改设置时(`reapplySettings`)这个集合要清空 —— 那是用户明确表示
   * 「我就是要用 A」。
   */
  const failedEntryIdsByRole = new Map<ProjectRole, Set<string>>();

  function failedEntryIdsOf(role: ProjectRole): Set<string> {
    const existing = failedEntryIdsByRole.get(role);
    if (existing !== undefined) return existing;
    const created = new Set<string>();
    failedEntryIdsByRole.set(role, created);
    return created;
  }

  /**
   * 库里的角色。agent 不存在 / 角色不认识 ⇒ `null` ⇒ **跟随默认条目**。
   *
   * ⚠️ 这里**不报**「角色未定义」:那是装配层(`assembly.ts` 的 `buildToolContext`)
   * 的事,它在建会话时会给出结构化的失败。这里只回答「用哪个模型」。
   */
  function roleOfAgent(agentId: string): ProjectRole | null {
    try {
      const a = getAgent(db, agentId);
      return a !== null && isProjectRole(a.role) ? a.role : null;
    } catch {
      // 仓储的闭合集校验会抛(库里出现了 ROLE_SPECS 里没有的角色)
      return null;
    }
  }

  /** 这个角色**此刻**用哪个条目(降级借用 > 设置映射 > 默认)。 */
  function entryForRole(role: ProjectRole | null): ProviderConfig | null {
    const s = booted.settingsStore.load();
    if (role !== null) {
      const id = roleFailoverEntryId.get(role) ?? s.roleModels[role];
      if (id !== undefined) {
        const p = s.providers.find((x) => x.id === id);
        // 映射指向的条目已不存在(读盘侧已过滤,这里是运行期被删)⇒ 落默认
        if (p !== undefined) return p;
      }
    }
    return s.providers.find((p) => p.id === s.activeProviderId) ?? s.providers[0] ?? null;
  }

  function entryForAgent(agentId: string): ProviderConfig | null {
    return entryForRole(roleOfAgent(agentId));
  }

  /**
   * 这个 agent 用的条目的**刹车桶键**(2026-12-04:刹车按条目分桶)。
   * 没条目时给一个有身份的键(`NO_ENTRY_BRAKE_KEY`),不是空串。
   */
  function brakeKeyOfAgent(agentId: string): string {
    return entryForAgent(agentId)?.id ?? NO_ENTRY_BRAKE_KEY;
  }

  /** 这个 agent 的角色中文名(角色不认识时退回 agent id —— 不编一个名字出来)。 */
  function roleLabelOfAgent(agentId: string): string {
    const role = roleOfAgent(agentId);
    return role === null ? agentId : roleDisplayName(role);
  }

  /** 一个条目的「人能认出来的名字」(日志 / 平台通知里用);没有条目时是 `(无)`。 */
  function entryLabel(entry: ProviderConfig | null): string {
    return entry === null ? "(无)" : `${entry.provider}/${entry.modelId}`;
  }

  /**
   * 一个 agent 的**模型槽** = 条目 + 解析出来的模型。
   *
   * ⚠️ **两者必须同源**(`getOrCreateSession` 把它们一起交给建会话那一层):
   * 模型是 A 家的、key 是 B 家的这种错配,只有在「分开取」时才会发生。
   * 凭据不写 `process.env` —— 它随建会话进 `ModelRuntime` 的内存(2026-11-28)。
   */
  function modelSlotForAgent(
    agentId: string,
  ): { entry: ProviderConfig; model: NonNullable<ReturnType<typeof resolveModel>> } | null {
    const entry = entryForAgent(agentId);
    if (entry === null) return null;
    const model = resolveModel({
      provider: entry.provider,
      modelId: entry.modelId,
      apiKey: entry.apiKey,
      baseUrl: entry.baseUrl ?? null,
    });
    return model === null ? null : { entry, model };
  }

  /**
   * 降级候选的**轮转游标**。
   *
   * ⚠️ 为什么需要它:候选按配置顺序排,不轮转的话每次降级都打**列表里的第一家** ——
   * 而第一家很可能就是刚刚限流的那家的邻居(同一个服务商)。轮转让「下一次降级」
   * 往后挪一位,避免每次都打同一家。
   */
  let failoverCursor = 0;

  /** 一条条目的指纹:同 id 但内容改了(模型 / key / 思考档 / baseUrl)也要换会话。 */
  function entryFingerprint(entry: ProviderConfig | null): string {
    return entry === null
      ? "(无)"
      : [entry.id, entry.provider, entry.modelId, entry.baseUrl ?? "", entry.thinkingLevel, entry.apiKey].join("\u0000");
  }

  /** 此刻每个角色用的条目的指纹(写设置**之前**取 —— 见 `reapplySettings`)。 */
  function roleFingerprints(): Map<ProjectRole, string> {
    const out = new Map<ProjectRole, string>();
    for (const role of PROJECT_ROLES) out.set(role, entryFingerprint(entryForRole(role)));
    return out;
  }

  /**
   * 写设置之后调用:清掉运行期的降级借用与「故障过」记录(用户明确表态优先),
   * 然后**只丢那些模型真的变了的角色**的常驻会话。
   *
   * ⚠️ `before` 必须是**写之前**取的指纹:第一版在写完之后才取,于是前后永远相同
   * ⇒ 谁都不丢,而界面上一切正常(回归 `tests/platform/role-model-host.test.ts` ②)。
   *
   * ⚠️ 此前这里是 `disposeAllSessions` —— 改一下工作目录也会把五个角色正在跑的
   * 回合全部打断。按角色比对指纹之后,「只改了一个角色的模型」就只动那一个角色;
   * 而**工作目录 / 显示名**变了仍然要全丢(会话的 cwd 与系统提示是建那一刻定下的),
   * 由调用方传 `disposeAll` —— 但**正在跑的那一轮等它收尾再丢**(2026-12-07,
   * `disposeAllSessionsDeferred`):新设置对之后新建的会话生效,点「保存」不打断任何活。
   */
  function reapplySettings(before: Map<ProjectRole, string>, disposeAll: boolean): void {
    roleFailoverEntryId.clear();
    failedEntryIdsByRole.clear();
    // 退避也作废(他可能就是刚处理好额度/网络)。刹车是限流不是判据,用户显式动作优先于它。
    clearProviderBrake();
    if (disposeAll) {
      disposeAllSessionsDeferred("设置变更 —— 工作目录 / 显示名变了");
      return;
    }
    for (const role of PROJECT_ROLES) {
      if (before.get(role) === entryFingerprint(entryForRole(role))) continue;
      for (const a of listAgentsByRole(db, role)) {
        disposeAgentSessions(a.id, `设置变更 —— ${roleDisplayName(role)} 用的模型变了`);
      }
    }
  }

  /**
   * **可用的备用条目**(2026-10-22 provider 故障降级;2026-12-04 起按角色)。
   *
   * 候选 = 除**这个角色当前条目**外的其它条目,只留两条硬条件:
   * ① `apiKey !== ""` —— 没凭据的条目连**连接**都建立不了,不是「备用」;
   * ② `resolveModel(...)` 非 null —— 模型不认识的话,切过去也只是换个错。
   *
   * ③ **这个角色已经故障过的那些不算**(见 `failedEntryIdsByRole`)—— 否则来回打。
   *
   * ⚠️ **分类判据不在这里**:「这次故障该不该降级」由
   * `providerFailure.ts` 的 `kind` / `retryable` 决定(单一真相),本函数只回答
   * 「有谁可以换」。
   */
  function failoverCandidatesFor(agentId: string): ProviderConfig[] {
    const role = roleOfAgent(agentId);
    return failoverCandidatesOf(
      booted.settingsStore.load().providers,
      entryForRole(role)?.id,
      role === null ? new Set<string>() : failedEntryIdsOf(role),
    );
  }

  /**
   * **按角色降级**:给这个角色换一条条目继续。
   *
   * ⚠️ **2026-12-04:从平台级改成角色级。** 原注释写「per-session 换 provider 会让
   * 同一项目里的五个角色跑在不同模型上 —— 那不是降级,那是分裂」,那句话在**一个
   * 全局模型槽**的前提下是对的;按角色配模型之后五个角色**本来就**跑在不同模型上,
   * 而一次强模型限流把工程师的小模型通道一起掀走才是真的分裂。
   * 现在:只换这个角色的条目、只丢这个角色的常驻会话。
   *
   * @param reason 降级原因(进日志与平台通知)
   * @param busyGuard 忙闩判据 —— **注入**而不是在函数里读 hub,是为了让测试能
   *        构造「还有别的回合在跑」这一现场(而不是去 mock 整个枢纽)。
   * @returns 降级后的条目;`null` = 没降成(调用方走终态路径)
   */
  function degradeProviderFor(
    agentId: string,
    reason: string,
    busyGuard: () => boolean,
  ): ProviderConfig | null {
    const role = roleOfAgent(agentId);
    // 角色都不认识 ⇒ 不降级:下游的装配层会如实报「角色未定义」,
    // 在这里凭空给它换一条条目只会把一个真问题盖住。
    if (role === null) return null;
    const candidates = failoverCandidatesFor(agentId);
    if (candidates.length === 0) return null;
    // ⚠️ **忙闩检查**:还有别的回合在跑 ⇒ 不换家。
    //
    // 历史理由(2026-10-22):当时凭据经 `syncActiveProviderApiKeyEnv` 写**进程级 env**,
    // 别的回合正跑时换家会把它们打到(拿错 key)。**2026-11-28 起凭据走 ModelRuntime 的
    // 内存**(每家 provider 一个 key,互不覆盖),这个理由在机制上已不成立;
    // 这道闸**保留**是保守起见 —— 放开它会改变降级的时序,要单独验证,不夹带在这里。
    if (busyGuard()) {
      log.warn(
        `platform: provider 降级被拒 —— 还有别的回合在跑(` +
          `保守起见:别的回合正跑时不换家;降级留到它们结束之后)`,
      );
      return null;
    }
    const backup = candidates[failoverCursor % candidates.length];
    // ⚠️ `noUncheckedIndexedAccess` ⇒ 索引出来的是 `| undefined`。这不是「理论上
    // 可能」:上头刚判过 `candidates.length === 0` 就 return 了,所以它**不可能**
    // 是 undefined —— 但类型系统不知道,所以这里给一个**响亮**的失败而不是
    // `as ProviderConfig`(断言糊过去 = 把一个不变量变成一个谎言)。
    if (backup === undefined) return null;
    failoverCursor = (failoverCursor + 1) % Math.max(candidates.length, 1);
    const current = entryForRole(role);
    const from = entryLabel(current);
    // ⚠️ **记下这个角色故障过的那一条**:降过去之后它不再是候选(否则下一轮又切回去,
    // 两家来回打 —— A 刚限流过)。用户在界面上改设置时这个集合会清空。
    if (current !== null) failedEntryIdsOf(role).add(current.id);
    // 凭据随下一次建会话进 ModelRuntime 的内存(见 `getOrCreateSession`)—— 不再写 env。
    roleFailoverEntryId.set(role, backup.id);
    // ⚠️ **旧会话绑的是旧模型**:继续用会把请求发到已经限流的那家。
    // 只丢**这个角色**的 —— 别的角色(尤其是跑在便宜模型上的工程师)不该被一次限流掀走。
    for (const a of listAgentsByRole(db, role)) {
      disposeAgentSessions(a.id, "provider 降级");
    }
    // ⚠️ **2026-12-04:降级不再清任何刹车。** 旧理由是「换了家 ⇒ 退避没意义」,
    // 那在一个全局模型槽的前提下成立;按条目分桶之后,故障那条**可能仍被别的角色
    // 用着**(它们该继续退避),而备用那条若自己也在退避期,`entryBraked` 会让这个
    // 角色的待办先等着 —— 两种情形都不该被一次降级抹掉。

    log.warn(
      `platform: ${roleDisplayName(role)} 的 provider 降级:${from} → ${backup.provider}/${backup.modelId}(原因:${reason})`,
    );
    return backup;
  }

  /**
   * 降级之后给甲方/项目页看的**一句可执行的话**。
   *
   * ⚠️ 措辞只有一处(`describeProviderFailure`),聊天路径与工作路径共用 ——
   * 两处各写一遍就会在「多一个词少一个词」上漂开。
   */
  function providerFailureMessage(
    failure: ProviderFailure,
    retries: number,
    degradedTo: string | null,
    nextStep: string,
  ): string {
    return describeProviderFailure(failure, retries, degradedTo, nextStep);
  }

  /**
   * 供应商故障的广播(2026-12-07):五处出口(对话路径一处、工作路径四处)都走它。
   * `message` 仍是给日志 / 既有测试看的那一整行;**界面读 `provider`**(结构化:
   * 类别 / 状态码 / 重试次数 / 原话 / 换到了哪一条 / 下一步),排成「一句话 + 下一步 + 原文折叠」。
   *
   * ⚠️ `nextStep` 是**上屏的字**:说普通话(「备用模型」「换一家」),不写 provider / 凭据这类行话。
   */
  function broadcastProviderError(
    projectId: string | null,
    failure: ProviderFailure,
    retries: number,
    degradedTo: string | null,
    nextStep: string,
  ): void {
    hub.broadcast({
      type: "error", projectId,
      error: {
        code: "provider_error",
        message: providerFailureMessage(failure, retries, degradedTo, nextStep),
        provider: {
          kind: failure.kind,
          ...(failure.status !== undefined ? { status: failure.status } : {}),
          retries,
          origin: failure.message,
          degradedTo,
          nextStep,
        },
      },
    });
  }

  /**
   * 当前 provider 的一个**人能认出来的名字**(日志 / 平台通知里用)。
   *
   * ⚠️ 没配 provider 时不许写空串 —— 空串在告警里长得像「provider 名字忘了写」,
   * 而真实原因是「压根没配 provider」。`(无)` 把那两种情形分开。
   *
   * 2026-12-04:**按角色取** —— 五个角色可能用不同条目,「当前 provider」这个说法
   * 只有在指某个角色时才有意义。
   */
  function currentProviderLabel(agentId: string): string {
    return entryLabel(entryForAgent(agentId));
  }

  /**
   * 「还有**别的**回合在跑吗」—— 降级的忙闩判据(2026-10-22)。
   *
   * ⚠️ **必须排除自己**:当前这一回合本身就占着闩(`withTurnLatch` /
   * `handleUserMessage` 那一路),不算进去的话,每个 provider 故障都会被当成
   * 「还有别的回合在跑」⇒ **永远不降级**(而降级恰恰是最该做的那一步)。
   *
   * 「自己」= **同一个上下文**的同一个角色(`turnInScope`):没挂项目的对话各是一个
   * 上下文 —— 只按 `projectId === null` 比的话,另一条没挂项目的对话里的回合会被当成
   * 「别的回合在跑」,两条对话互相挡住对方的降级(批 3)。
   */
  function otherTurnRunning(scope: TurnScope, agentId: string): boolean {
    return hub
      .runningTurns()
      .some((t) => !(turnInScope(t, scope) && t.agentId === agentId));
  }

  /**
   * 降级之后落一条**平台通知**。
   *
   * ⚠️ **通道 = `internal`、`agent_id` 为 NULL** —— 与 `announceDrain` /
   * `reportUnannouncedTurn` 同款:平台通知不是任何一个角色对甲方说的话。
   *
   * ⚠️ **首行前缀 `⚠️ 供应商`**:前端 `classifyPlatformNotice` 对不认识的前缀
   * 归 `other` 档、**正文原样渲染** ⇒ 这条会进项目页「组织运行态」。
   * **不要在前端加常量** —— 那会多一个没有读者的声明(前端零改动是这批的设计决定)。
   */
  function announceProviderFailover(
    projectId: string,
    /** 哪个角色降级了(2026-12-04:降级按角色,通知必须点名,否则看不出是谁换了家)。 */
    who: string,
    from: string,
    to: string,
    reason: string,
  ): void {
    const sessionId = ensureMainSession(db, projectId, now(), newId);
    appendSessionMessage(db, {
      id: newId("m"),
      sessionId,
      agentId: null,
      kind: "system",
      content:
        `⚠️ 供应商:${who}已从 ${from} 切到备用 provider ${to}(原因:${reason})。` +
        `这条工作项会被重新派发(不记失败)。`,
      createdAt: now(),
      // 同 `announceDrain`:平台通知不属于任何封套。
      originSource: null, triggerKind: null,
    });
    // 桌面通知:key 挂在「本次切换的两个 provider」上 —— 同一对之间 10 分钟内
    // 不重复弹(三处项目的 internal 会话各播各的,弹一张就够)。
    notifyDesktop(`provider-failover:${who}:${from}->${to}`, "三生 · 供应商已切换",
      `${who}:从 ${from} 切到 ${to}(原因:${reason});受影响的工作项会被重新派发。`,
      (l) => log.muted(l));
  }

  // ── provider 全局刹车:通知(批次 31)─────────────────────────
  //
  // 「暂停」通知在 **episode 第一次**进入刹车时播(「同一条只播一次」——
  // episode 内延长冷却只记日志,每 10 秒一条也是静默)。**解除时不播**:
  // 恢复是常态、暂停才是异常,恢复播报只会把「组织运行态」淹掉;界面上
  // 的证据是暂停通知 + 接下来真的有活儿在跑。

  /**
   * 机制仿 {@link announceProviderFailover}:internal 会话 + agent_id NULL + 「⚠️ 供应商」前缀。
   * 两条轴的文案不同:**短轴** = 限流/断网,窗口自己会好;**长轴(quota)** = 额度用完,
   * 探测式恢复 —— 冷却到期后自动放行一次探测,通了全部续跑,不用人来重启。
   */
  function announceProviderBrakePaused(
    projectId: string,
    brakedUntilAt: number,
    axis: "short" | "quota" = "short",
  ): void {
    const waitSeconds = Math.max(1, Math.round((brakedUntilAt - now()) / 1000));
    const waitHuman =
      waitSeconds >= 3600
        ? `约 ${Math.round(waitSeconds / 3600)} 小时`
        : `约 ${Math.max(1, Math.round(waitSeconds / 60))} 分钟`;
    const sessionId = ensureMainSession(db, projectId, now(), newId);
    const cause = axis === "quota" ? "额度已用完(quota)" : "连续 provider 故障(限流/断网类)";
    const resume =
      axis === "quota"
        ? `将按退避节奏自动探测恢复(最长退避到 24 小时一次);额度一恢复,停着的活会自动续跑,无需人工干预。`
        : `预计${waitHuman}后自动重试(provider 恢复后无需人工干预)。`;
    appendSessionMessage(db, {
      id: newId("m"),
      sessionId,
      agentId: null,
      kind: "system",
      content: `⚠️ 供应商:${cause},自动派发已暂停,${resume}`,
      createdAt: now(),
      originSource: null, triggerKind: null,
    });
    // 桌面通知:key 固定 —— 刹车是进程级的,多个项目各自第一次撞上刹车时
    // 这里会先后被调到,同 key 去重保证只弹一张(10 分钟窗口)。
    notifyDesktop("provider-brake", "三生 · 自动派发已暂停",
      `${cause};${resume}`,
      (l) => log.muted(l));
  }

  // ── 飞书不通:通知(041,2026-11-29)────────────────────────────
  //
  // 文档交付物放不到飞书时交付会**停在那里**(用户裁决:没放到飞书不交付)。停下来
  // 本身是对的,但停下来必须**说得出来** —— 否则甲方只看到项目不动了。与 provider
  // 刹车同一条纪律:**同一轮故障只播一次**(按 (项目, 轮次) 记 —— 退避变长、到期
  // 再探又失败都还是同一轮);恢复时不播(恢复是常态,播报只会淹掉组织运行态)。
  const feishuBlockedAnnounced = new Set<string>();

  function announceFeishuBlocked(projectId: string, h: FeishuHealth): void {
    const key = `${projectId}:${h.episode}`;
    if (feishuBlockedAnnounced.has(key)) return;
    feishuBlockedAnnounced.add(key);
    const waitMs = Math.max(0, (h.retryAt ?? now()) - now());
    const waitHuman = waitMs >= 3_600_000
      ? `约 ${Math.round(waitMs / 3_600_000)} 小时`
      : `约 ${Math.max(1, Math.round(waitMs / 60_000))} 分钟`;
    const sessionId = ensureMainSession(db, projectId, now(), newId);
    appendSessionMessage(db, {
      id: newId("m"),
      sessionId,
      agentId: null,
      kind: "system",
      content:
        `⚠️ 飞书:文档交付物放不上去 —— ${h.problem}。交付先停在这里,${waitHuman}后自动重试;` +
        `飞书恢复后会自动续上,不用人工干预。要现在就按本地预览交付,可到设置页关掉「文档交付物必须先放到飞书」。`,
      createdAt: now(),
      originSource: null, triggerKind: null,
    });
    notifyDesktop(`feishu-blocked:${projectId}`, "三生 · 交付物放不到飞书",
      `${h.problem};交付先停着,${waitHuman}后自动重试`,
      (l) => log.muted(l));
  }

  // ── 常驻会话(键 = 上下文 + agent)────────────────────────────
  //
  // 原先键只是 `string | null`(一个上下文一个会话),因为**只有业务经理**
  // 会跑回合。驱动者循环一接上,同一个项目里项目经理 / worker / 质检**各要
  // 一条自己的会话**(工具面不同、提示词不同),所以键必须落到
  // `(上下文, agent)` 上 —— 否则三个角色会抢同一条会话,而那种错会表现成
  // 「项目经理用 worker 的工具面说话」。
  //
  // 没挂项目的对话:上下文就是这条对话自己(`runtime/turnScope.ts` 的 `scopeOf`),
  // 不引入哨兵值;编码成键只在池子内部用。
  const sessions = new Map<string, RuntimeSession<RuntimeEvent>>();

  /**
   * 该项目的**项目对话**的 id —— 排空器触发的回合与内部角色的工作会话都用它。
   *
   * ⚠️ 它**惰性建出**一条对话:排空器第一次叫醒某个角色时,项目里可能还没有那条
   * 项目对话。建出来的**永远是项目对话**(`kind='project'`,判据只有 `ensureMainSession`
   * 一处)—— 不会凭空造出一条交付对话,那会让「哪条对话是哪场交付开的」重新变成猜的。
   *
   * ⚠️ **为什么待办不落在甲方开的线上**:待办是**项目级**的(「有工作项做完了」
   * 这件事不属于某一条对话),而甲方开的线是**他自己的**。让排空器去动某一条
   * 线,会让那条线里出现一句甲方没问过的话。
   */
  // ⚠️ 只收挂了项目的对话(批 3):没挂项目的对话不经过这里 —— 甲方在那里按对话 id
  // 说话,组织也不会主动往里说话(`ensureMainSession` 同一条边界)。
  function mainSessionOf(projectId: string): string {
    // ⚠️ **这里原来是 `ensureSession(..., channelForAgent(db, agentId))`** —— 看
    // `agentId` 的通道去挑一条会话,而那个函数的判据是 `(project_id, channel)` **取最新**。
    // 对业务经理(通道 `client`)于是拿到**最新一条交付线**;对内部角色(通道 `internal`)
    // 拿到**最新的那条内部线程**(甲方「另开一条」建出来的)。两条都不是主对话 ——
    // 而前端默认展示、甲方发消息默认落的,恰恰是 `kind='main'` 那条。
    // 真机后果:甲方那条对话从 14:35:59 起 3.5 小时没有一个字,而项目其实交付了。
    // 判据现在只有一处(`ensureMainSession`),`agentId` 不再参与选线。
    return ensureMainSession(db, projectId, now(), newId);
  }

  /**
   * 会话池的键。上下文 `null` = 没挂项目的对话。
   *
   * ⚠️ **2026-10-06 加了中间那一段 `sessionId`**(migration 024)。
   *
   * 原来键是 `(项目, 角色)`,于是同一个项目的**所有对话线共用同一个 SDK 会话**
   * —— 那在「一个项目一条对话」的年代是对的,而现在项目下面可以有多条线,
   * 共用的后果是**模型分不清这几条线**:甲方在「v2 的想法」里说的话会出现在
   * 「W1–W7 调研推进」的上下文里。
   *
   * ⚠️ **保留 `projectId` 作为前缀**,而不是把键换成 `(sessionId, 角色)`:
   * `contextPrefix(projectId)` 那一整套(`disposeSessionsFor` 的「丢掉某个上下文
   * 里所有角色」、`onInterrupt` 的「停掉这个上下文里正在跑的每一个回合」)
   * 都靠前缀匹配。键的**形状**是那两处的隐式契约 —— 换形状就要同时改两处语义,
   * 而那两处的正确性不依赖「一条项目一条会话」。三段键让前缀继续成立。
   *
   * 排空器触发的回合一律走**主对话**(`kind='main'`):待办是**项目级**的,
   * 它不属于任何一条甲方开的线。
   *
   * ⚠️ **2026-12-05(批 3)第一段换成了「上下文」**(`TurnScope`:对话挂的项目;没挂项目
   * 就是这条对话自己),`<intake>` 那个字面量退场 —— 没挂项目的对话可以有很多条,
   * 「所有没挂项目的对话共用一个前缀」会让一条对话的停止 / 丢弃会话连坐到另一条。
   * 前缀匹配那两处(`disposeSessionsFor` / `onInterrupt`)照旧靠它。
   */
  function pooledKey(scope: TurnScope, sessionId: string, agentId: string): string {
    return `${scopeKey(scope)}::${sessionId}::${agentId}`;
  }
  function contextPrefix(scope: TurnScope): string {
    return `${scopeKey(scope)}::`;
  }

  /** 日志里怎么称呼一个上下文:项目,或一条没挂项目的对话。 */
  function scopeLabel(scope: TurnScope): string {
    return typeof scope === "string" ? `项目 ${scope}` : `对话 ${scope.conversationId}`;
  }

  /** 丢掉某个上下文里**所有角色**的常驻会话(不存在时静默 —— 幂等调用点用它)。 */
  function disposeSessionsFor(scope: TurnScope, why: string): void {
    const prefix = contextPrefix(scope);
    let n = 0;
    for (const [key, s] of [...sessions]) {
      if (!key.startsWith(prefix)) continue;
      try {
        s.dispose();
      } catch {
        /* dispose 失败不影响「这条会话已经不该再用」这个事实 */
      }
      sessions.delete(key);
      n++;
    }
    if (n > 0) {
      log.muted(`platform: 已丢弃${scopeLabel(scope)}的 ${n} 条常驻会话(${why})`);
    }
  }

  /**
   * 丢掉**一条**常驻会话(精确到 `(上下文, 线, 角色)`)—— 2026-11-22(⑥):
   * context overflow 的处置是「换新会话」,不是「换家」(别的会话没病),
   * 也不是「丢整个上下文」(那会把无辜角色的上下文一起清掉)。
   * 下一次 `getOrCreateSession` 会重建,新会话从库里重放历史
   * (`renderConversationHistory`,2026-10-07 那套)。
   */
  function disposeOneSession(
    scope: TurnScope,
    sessionId: string,
    agentId: string,
    why: string,
  ): void {
    const key = pooledKey(scope, sessionId, agentId);
    const s = sessions.get(key);
    if (s === undefined) return; // 幂等:本来就没有
    try {
      s.dispose();
    } catch {
      /* dispose 失败不影响「这条会话已经不该再用」这个事实 */
    }
    sessions.delete(key);
    log.muted(
      `platform: 已丢弃${scopeLabel(scope)}上 ${agentId} 在会话 ${sessionId} 的常驻会话(${why})`,
    );
  }

  /**
   * 丢掉**某一个角色**在所有项目、所有对话线上的常驻会话(2026-11-28,自己的仓库)。
   *
   * 他的 MCP 工具面是建会话那一刻定下的:自己的仓库里刚有新提交且含 MCP 服务、
   * 或甲方停用 / 恢复了他的某个工具 ⇒ 旧会话的工具面已经不对,必须换一条。
   *
   * ⚠️ **他正在跑的那一轮不打断**:那条会话记进 `deferredDisposes`,等这一轮
   * 收尾时再丢(`flushDeferredDisposes`,两个回合出口都调)。此刻硬丢会把一次
   * 正常的回合变成一次中断 —— 那是「点了一下停用」绝不该带来的后果。
   */
  const deferredDisposes = new Set<string>();
  /**
   * 每条常驻会话**建的时候**自己仓库里与 MCP 有关内容的指纹(键 = 会话池的键)。
   *
   * MCP 的工具面是建会话那一刻定下的;回合收尾拿「现在的指纹」跟这里记的比,不一样
   * 就换会话(`housekeepingOwnRepo`)。它是「这条会话是用哪一版仓库建的」这个事实,
   * 不是跨回合的判定状态 —— 判定永远在收尾那一刻现比。
   */
  const ownMcpBuilt = new Map<string, string | null>();
  function disposeAgentSessions(agentId: string, why: string): void {
    const suffix = `::${agentId}`;
    let n = 0;
    for (const key of [...sessions.keys()]) {
      if (!key.endsWith(suffix)) continue;
      if (inflight.has(key)) {
        deferredDisposes.add(key);
        continue;
      }
      const s = sessions.get(key);
      if (s !== undefined) {
        try {
          s.dispose();
        } catch {
          /* dispose 失败不影响「这条会话已经不该再用」这个事实 */
        }
      }
      sessions.delete(key);
      n += 1;
    }
    if (n > 0) log.muted(`platform: 已丢弃 ${agentId} 的 ${n} 条常驻会话(${why})`);
  }

  /** 回合收尾时把「这一轮跑完再丢」的那几条真丢掉(见 `disposeAgentSessions`)。 */
  function flushDeferredDisposes(): void {
    if (deferredDisposes.size === 0) return;
    const keys = [...deferredDisposes];
    deferredDisposes.clear();
    let n = 0;
    for (const key of keys) {
      if (inflight.has(key)) continue; // 另一轮又开始了:留给那一轮的收尾
      const s = sessions.get(key);
      if (s !== undefined) {
        try {
          s.dispose();
        } catch {
          /* 同上 */
        }
      }
      sessions.delete(key);
      n += 1;
    }
    if (n > 0) log.muted(`platform: 回合收尾后丢弃了 ${n} 条常驻会话`);
  }

  /** 丢掉全部常驻会话(设置变更 / 数据重置 / 关闭)。 */
  function disposeAllSessions(why: string): void {
    const n = sessions.size;
    for (const s of sessions.values()) {
      try {
        s.dispose();
      } catch {
        /* dispose 失败不影响「它们已经不该再用」这个事实 */
      }
    }
    sessions.clear();
    if (n > 0) log.muted(`platform: 已丢弃全部 ${n} 条常驻会话(${why})`);
  }

  /**
   * 丢掉全部常驻会话,但**正在跑的那一轮不打断**(2026-12-07,设置变更专用)。
   *
   * 与 `disposeAllSessions` 的差别只有一条:在飞的会话记进 `deferredDisposes`,等它这一轮
   * 收尾再丢(与 `disposeAgentSessions` 同一套机制)。新设置对**之后新建的**会话生效 ——
   * 此前「改一下工作目录 / 显示名 ⇒ 点保存」会把五个角色正在跑的回合全部硬丢,
   * 那是「点了一下保存」绝不该带来的后果。数据重置 / 关闭仍然走 `disposeAllSessions`。
   */
  function disposeAllSessionsDeferred(why: string): void {
    let n = 0;
    let deferred = 0;
    for (const key of [...sessions.keys()]) {
      if (inflight.has(key)) {
        deferredDisposes.add(key);
        deferred += 1;
        continue;
      }
      const s = sessions.get(key);
      if (s !== undefined) {
        try {
          s.dispose();
        } catch {
          /* dispose 失败不影响「它已经不该再用」这个事实 */
        }
      }
      sessions.delete(key);
      n += 1;
    }
    if (n > 0) log.muted(`platform: 已丢弃全部 ${n} 条常驻会话(${why})`);
    if (deferred > 0) log.muted(`platform: 其中 ${deferred} 条正在跑,等这一轮收尾再丢(${why})`);
  }

  /**
   * **正在跑的回合**的登记表 —— `onInterrupt` 唯一能到达「那个回合」的路径。
   *
   * ⚠️ 这里曾经是一个 `Map<string | null, AbortController>`,而**从来没有人
   * `set` 过它**(只有声明 / `get` / `delete`)。后果是前端的中断按钮与 Esc
   * 一直是 no-op:`get()` 恒 undefined,可选链把整条链路吞得一声不响。
   * 那是「死接线」的教科书形态 —— 代码看起来齐全,功能从来没有过。
   *
   * 修法不是「给 AbortController 加一个 set」:SDK 的取消入口是
   * `RuntimeSession<RuntimeEvent>.abort()`(`AbortController` 根本传不进 `session.prompt`),
   * 所以登记的就是**那个会话自己的 abort**。
   *
   * ⚠️ **键是 `(上下文, agent)`(用 `pooledKey`),不是 `projectId`。**
   * 「同一个项目里两个角色同时在跑」在忙闩按项目记时是**不可达**的,所以按项目
   * 记的键看起来够用;忙闩一改成按 `(上下文, agent)`,它就从不可达变成**可达**,
   * 而按项目记会让**后登记的覆盖前一个** ⇒ 用户的中断只到得了最后一个回合
   * (R1 读出来的雷 (b))。键必须与「一个回合」同粒度。
   *
   * ── 登记的是一条记录,不只是一个 abort(2026-11-25,补话)──────────
   *
   * `trigger`(这一轮是谁发起的)与 `steer`(往这一轮里补话的入口)也挂在这条
   * 记录上:补话要找的是「**甲方触发**的、正在跑的那一轮」,而这张表是唯一按
   * `(上下文, 线, agent)` 记着「哪一轮正在跑」的地方。排空器触发的回合
   * `steer` 为 `null`(不能往内部任务里插话),没有 `steer` 能力的会话也是。
   *
   * ── 2026-12-05(批 3):记录里带 `scope` 与 `sessionId` ──────────────
   *
   * 中断要找的回合从此**按登记里的这两位**判,不再拆键:键的第一段是「对话挂的项目,
   * 没挂项目时是对话自己的 id」(`TurnScope`)—— 光看键分不出那是项目还是对话。
   */
  interface InflightTurn {
    readonly abort: () => void;
    readonly trigger: TurnTrigger | null;
    /** 跑这一轮的角色。 */
    readonly agentId: string;
    /** 这一轮的上下文(与忙闩同键)。 */
    readonly scope: TurnScope;
    /** 这一轮写在哪条对话上(事件上的 `sessionId`)。 */
    readonly sessionId: string;
    /** `rowId` = 这句话在 `queued_client_messages` 里的账行(看到回执才销它)。 */
    readonly steer: ((text: string, rowId: string) => Promise<SteerAttempt>) | null;
    /** 这一轮已经补了几句(入口处粗筛次数上限用)。 */
    readonly steered: () => number;
  }

  /**
   * 一轮里补话的账(2026-11-25;只有甲方触发的回合才有)。
   * 判据与规则见 `runtime/steer.ts`,这里只是这一轮自己的那一份状态。
   */
  interface SteerState {
    /** 这一轮已经补了几句(上限 `MAX_STEERS_PER_TURN`)。 */
    steered: number;
    /** 上一次看到的补话队列快照 —— 算「这次实际排进去的文本」要用。 */
    lastSteering: readonly string[];
    /** 已排进 SDK、**还没看到送达回执**的那几句。 */
    pending: Array<{
      rowId: string;
      text: string;
      /** 实际排进去的文本(可能与原话不同 —— 被展开过);回执按它逐字比。 */
      target: string;
      /** 有没有对过一次队列快照(对过之后就不再被后来的快照改写)。 */
      seenQueue: boolean;
    }>;
    /** 已看到**送达回执**的账行 id(这一轮成功收尾时才销账)。 */
    delivered: string[];
    /** 串行链:一次只有一句在排队途中。 */
    chain: Promise<unknown>;
  }
  const inflight = new Map<string, InflightTurn>();

  const hub = new PlatformHub(
    { db, now, newId },
    {
      onUserMessage: (conversation, content) => handleUserMessage(conversation, content),
      onUserMessageQueued: (conversation, content) => handleUserMessageWhileBusy(conversation, content),
      onAnswerQuestion: async (questionId, answer) => {
        // 「谁面向甲方」只有一处判据(`clientFacingAgentId`)。此前这里写死 `"bm"` ——
        // 组织表换 id 时它会**静默归错人**,而屏幕上一切正常(2026-12-04 收口)。
        const answerer = clientFacingAgentId(db);
        if (answerer === null) {
          hub.broadcast({
            type: "error",
            error: {
              code: "no_client_facing_agent",
              message: "库里没有面向甲方的角色 —— 这次答复没法落库(先检查组织表)",
            },
          });
          return;
        }
        // ⚠️ **答复要落一条 `decision` 工件,而工件正文住项目仓里的文件** ——
        // 所以 `workspace` / `workspaceRoot` 是**必填**(设计 §4.3,先文件后行)。
        // 缺了工作区就是**没有落点**:那只能让这次答复失败,而**不能**插一行指向
        // 不存在文件的记录(「有索引无内容」)。这里不传 `undefined`,而是传一个
        // 明确拒绝的实现 —— 失败信息里能看见「是装配没接上」,不是「问题不存在」。
        const r = resolveClientQuestion(db, questionId, answer, now(), {
          newId,
          answeredByAgentId: answerer,
          workspace: workspacePort(),
          workspaceRoot: workspaceRootOf(),
        });
        if (!r.ok) {
          // `content_write_failed` 是**装配/磁盘**的问题,不是数据问题 —— 现场一起
          // 带出去,别让用户以为「这个问题不存在」(与 HTTP 那条答复路由同一条)。
          const detail = r.problem !== undefined ? `${r.reason}:${r.problem}` : r.reason;
          hub.broadcast({
            type: "error",
            error: { code: r.reason ?? "internal", message: `答复失败:${detail}` },
          });
          return;
        }
        // 项目从提问工件上取 —— 答复事件也要带 projectId,否则前端不知道该
        // 更新哪个项目面板(按项目分组呈现)
        const projectId = getClientQuestionProject(questionId);
        if (projectId !== null) {
          hub.broadcast({
            type: "client_question_answered",
            projectId,
            questionId,
            decisionArtifactId: r.decisionArtifactId ?? "",
          });
        }
      },
      onInterrupt: (target, channel) => {
        // ── 中断这个上下文里正在跑的回合 ─────────────────────────────
        //
        // 不是「随便一个」、更不是「最后一个」。旧键(`projectId`)下,同一个项目
        // 里两个角色并发时后登记的那条会**覆盖**前一条,于是用户的中断只到得了
        // 最后起来的那个回合 —— 那正是 R1 读出来的雷 (b),也正是忙闩改细之后
        // 会变成可达的那条路。
        //
        // ⚠️ **范围(2026-11-10 用户裁决)**:带 `channel: "client"` 时只停
        // **甲方通道**(业务经理)的回合 —— 「我和业务经理的对话要能终止下来,
        // 而不是终止整个项目在做的事情」;要停整个项目走组织路线(告诉业务经理),
        // 不靠一个按钮。判据复用 `channelForAgent`(`ROLE_SPECS[role].clientFacing`,
        // 与会话通道归属同一条判据)。不带 `channel` = 原有超集(协议保留给
        // CLI / 测试):能保证的是**不丢任何一个**。
        //
        // 「这个上下文」与忙闩是同一个键(`TurnScope`):按对话来的中断,挂了项目的
        // 对话停整个项目、没挂项目的只停这一条 —— 判据读的是登记里的 `scope`,不拆键
        // (键的第一段是项目 id 还是对话 id,光看键分不出来)。
        const hit = [...inflight.entries()].filter(([, turn]) => {
          if (scopeKey(turn.scope) !== scopeKey(target.scope)) return false;
          if (channel === undefined) return true;
          return channelForAgent(db, turn.agentId) === channel;
        });
        const where = scopeLabel(target.scope);
        if (hit.length === 0) {
          // 幂等:没有正在跑的回合(用户连点两次、或回合刚好结束、或带了
          // `channel` 而在跑的是别的角色)不是错误。但**必须留一行日志** ——
          // 否则「中断按钮没反应」和「真的没有活可停」在事后完全无法区分
          // (7-N:见不到的现场等于没有现场)。
          log.muted(
            `platform: 收到中断${channel === "client" ? "(只停甲方通道)" : ""},${where}上没有${channel === "client" ? "甲方通道的" : ""}正在跑的回合 —— 忽略`,
          );
          return;
        }
        log.ok(
          `platform: 中断${where}${channel === "client" ? "甲方通道" : "正在跑"}的 ${hit.length} 个回合` +
            `(${hit.map(([, turn]) => `${turn.sessionId}::${turn.agentId}`).join(", ")})`,
        );
        for (const [, turn] of hit) turn.abort();
      },
    },
  );

  function getClientQuestionProject(questionId: string): string | null {
    const row = db
      .prepare(`SELECT project_id AS p FROM artifacts WHERE id = ?`)
      .get(questionId) as { p: string } | undefined;
    return row?.p ?? null;
  }

  /**
   * 甲方在**一条对话**里说了一句话 → 业务经理跑一个回合,全程流式推给前端
   * (领域模型重构批 3,2026-12-05:**回合按对话跑**)。
   *
   * 目标对话由枢纽解出来(`transport/hub.ts` 的 `resolveSend`:新形状按 id、旧形状翻译、
   * `null` 新建)—— 这里不挑线。对话挂了项目,这一轮就是那个项目里的一轮;没挂项目,
   * 业务经理在这里与甲方谈诉求 —— 谈拢之后由**它**调 `project_open`,本函数在回合结束后
   * 收口:这条对话**变成**那个项目的项目对话(只改它这一行的两列,消息一条不搬),广播
   * `project_opened`。**用户从不需要填「创建项目」表单**:立项是业务经理的动作。
   *
   * ── 忙闩占的是 `(上下文, 业务经理)` ────────────────────────────
   *
   * 上下文 = 对话挂的项目,没挂项目就是这条对话自己(`runtime/turnScope.ts`)。受保护的
   * 是业务经理那条常驻会话,不是整个上下文(项目里 worker / 质检在跑不该挡住甲方跟
   * 业务经理说话)。
   * ⚠️ 这一次占用**必须同步**发生(在第一次 `await` 之前):hub 的 `send` 判据与它落在
   * 同一个 tick 里,否则两条挨着到的消息会双双通过判据(WS 的每条消息各自
   * fire-and-forget),那就是「同一个角色两条流打进同一条会话」的入口。
   */
  async function handleUserMessage(conversation: SessionRow, content: string): Promise<void> {
    const projectId = conversation.projectId;
    const sessionId = conversation.id;
    if (projectId !== null) {
      const project = getProjectRow(db, projectId);
      if (project === null) {
        hub.broadcast({
          type: "error", projectId, conversationId: sessionId,
          error: { code: "not_found", message: "项目不存在" },
        });
        return;
      }
      // ⚠️ **这里原来硬拒 `done` / `abandoned`**(`code: "project_closed"`)—— 2026-10-06 删掉。
      //
      // 真机现场:两个项目被业务经理收口之后,甲方在对话页**发不出任何消息**。
      // 而收口要冻结的是「项目内的活」(`work.*` / `blackboard.write` /
      // `project.update`,那条门在 `harness/authorize.ts` 的 `needsActiveProject`),
      // **不是「甲方与业务经理说话」** —— 那条通道一关,项目就成了只读墓碑:
      // 交付物在那里,而验收它唯一的方式被堵死了。
      //
      // 现在:收口项目**照常能聊**。业务经理的 `project.read` / `client.*` /
      // `memory.*` 仍然可用(`DIALOGUE_SURVIVES_CLOSURE`),而 `work.*` 那几族
      // 在**授权层**被拒 —— 用户看到的是「这件事被拒:项目已收口」,
      // 而不是整段对话发不出去。
      //
      // ⚠️ 所以这里**什么都不做**就是正确行为。项目不存在仍然是硬错误 ——
      // 往不存在的项目里写消息会让那条对话永远读不出来(7-N 的现场要留)。
    }

    ensureOrg(db, now());
    const at = now();
    // 甲方在一条收起来的对话里开口 ⇒ 这条对话拿回来:对话只归档不删,说话就是「还要用它」。
    if (conversation.archivedAt !== null) setConversationArchived(db, sessionId, null);

    // ── 没挂项目的对话:还有没处置的排队话 ⇒ 这一轮把它们一起带上 ──────────
    //
    // 「最坏情况也不丢话」的兜底:自动续跑(`continueOpenConversation`)可能因为刹车、
    // 预算用尽、或甲方按过一次停止而没有跑。甲方亲自开口的这一轮**不看尝试次数**。
    // (项目里的对话不走这里:那边的排队照旧由排空器那一轮带 —— 回合按待办跑。)
    const leftover = projectId === null
      ? pendingQueuedClientMessagesOfConversation(db, sessionId)
      : [];
    const task = leftover.length > 0
      ? renderUserTurnWithQueued(db, leftover.map((r) => r.id), content)
      : content;

    // 1. 用户消息先落库 —— 落库和广播的顺序反了会出现「用户看见自己说了话,
    //    刷新后它没了」
    const userMessageId = newId("m");
    appendSessionMessage(db, {
      id: userMessageId, sessionId, agentId: null, kind: "user", content, createdAt: at,
      // **封套:回合 + `user`** —— 甲方亲口发起的那一轮(W3-① 落库)。
      // 它与下面 `hub.emitMessageStart(...)` 那一行是**同一份判据的两个落点**:
      // 一处给实时流,一处给刷新后的 REST 回填 —— 两边必须说同一件事。
      originSource: "turn", triggerKind: "user",
    });
    hub.emitMessageStart(projectId, sessionId, userMessageId, "user", null, { kind: "user" });
    hub.emitDelta(projectId, sessionId, userMessageId, content);
    hub.emitMessageEnd(projectId, sessionId, userMessageId);

    // 2. 拿(或建)业务经理的常驻会话,跑一个回合,事件桥到前端
    const bm = ORG.find((m) => m.role === "business_manager")!;
    let openedProjectIds: readonly string[] = [];
    /** 这一回合结束后要不要敲一下门铃(排空哪个项目)。`null` = 不敲。 */
    let nudgeTarget: string | null = null;
    /** 这一轮是不是被甲方停下来的。 */
    let turnAborted = false;
    /** 这一轮有没有成功收尾(带上的排队话,成功才销账 —— 与排空器同一条纪律)。 */
    let turnOk = false;
    const scope = scopeOf(projectId, sessionId);

    hub.setBusy(scope, bm.id, true, { kind: "user" });
    try {
      // ⚠️ `{ kind: "user" }` 是这一句的**唯一**合法值 —— 这一轮存在的原因就是
      // 甲方自己开了口(见 `runAgentTurn` 的 `trigger` 形参)。
      const out = await runAgentTurn({ projectId, sessionId }, bm.id, task, { kind: "user" }, userMessageId);
      openedProjectIds = out.openedProjectIds;
      turnAborted = out.aborted;
      turnOk = !out.aborted && !out.failed;

      // 带上的排队话:这一轮**成功收尾**才销账(at-least-once)。没成功的留着 ——
      // 下面那一步会续跑(或者,如果是甲方停的,留给他下一句)。
      if (turnOk && leftover.length > 0) {
        consumeQueuedClientMessages(db, leftover.map((r) => r.id), now());
      }

      // 3. 立项 → 收口。**必须在回合结束之后做** —— 回合中途换上下文会让半个
      //    回合的输出落进另一个面板(前端此刻还在原来那条流上)。
      //    ⚠️ 甲方中途按了停止也照做:项目行已经建出来了,这条对话说的就是它。
      if (openedProjectIds.length > 0) {
        // 一个回合里立了多个项目是病态输入;如实记账,这条对话只跟最后一个走
        // (不静默挑一个:事后要能看出当时发生了什么)。
        const newProjectId = openedProjectIds[openedProjectIds.length - 1]!;
        if (openedProjectIds.length > 1) {
          log.warn(
            `platform: 一个回合里立了 ${openedProjectIds.length} 个项目 ` +
              `(${openedProjectIds.join(", ")})—— 这条对话只跟最后一个 ${newProjectId} 走`,
          );
        }
        const row = getProjectRow(db, newProjectId);
        if (row === null) {
          // 工具说立项成功、库里却没有 —— 这是装配/写入事故,必须响亮
          log.error(`platform: project_open 报回 ${newProjectId},但库里读不到它 —— 不切换`);
        } else {
          // ── **立项就建仓**(设计 §2 / §6 第 3 步)──────────────────────────
          //
          // 顺序:建目录 + `git init` + 写 `.gitignore` / `README.md` + 首次提交,
          // **在广播之前**做。放在广播之后的话,前端收到 `project_opened` 就会去
          // 拉工作区与项目页,而那一刻目录可能还不存在 —— 读面会如实报
          // `runtime: "unavailable"`,用户看到的是「这个项目没有工作区」。
          // 建仓失败**不阻止切换**(项目行已经在库里了,收不回来),但必须可见。
          ensureWorkspace(newProjectId);
          // ── 新项目的项目对话是谁,看这条对话此刻挂在哪 ──────────────────────
          //
          //   · 没挂项目 ⇒ **就是这条对话**:它变成项目对话(两列,消息一条不搬)。
          //     批 3 之前是把消息搬进新项目再删掉原对话(`adoptIntakeMessages`)——
          //     那会让一段已经发生的对话换一个归属,「消息 id 不变、对话却没了」。
          //   · 已经挂了项目(在一个项目里又立了一个)⇒ 平台**当场**给新项目建一条
          //     项目对话,事件里带它的 id:界面上那条「去它的对话」才有落点
          //     (方案原文写的是「惰性建」—— 惰性是给排空器第一次叫醒时兜底的,
          //     拿它当链接目标就得再造一个「点了才建」的入口,不值得)。
          const conversationId = projectId === null
            ? attachOnProjectOpen(sessionId, newProjectId)
            : ensureMainSession(db, newProjectId, now(), newId);
          hub.emitProjectOpened(newProjectId, row.name, conversationId);
          log.ok(
            `platform: 已立项 ${newProjectId}「${row.name}」` +
              (projectId === null
                ? `(对话 ${sessionId} 变成了它的项目对话,消息一条没搬)`
                : `(在项目 ${projectId} 的对话 ${sessionId} 里立的;新项目的对话是 ${conversationId})`),
          );
        }
      }

      // 4. 用户消息的回合结束后 → **敲一下门铃**(排空器的触发点之一)。
      //
      // ── 为什么**只在项目内**敲,没挂项目的对话里那次立项不敲 ──────────────
      //
      // 刚立起项目,用户还没看过目标对不对,系统的第一个动作却已经是「项目经理拆解 +
      // worker 开工 + 质检 + 业务经理汇报」—— 那是**在用户确认目标之前就花他的
      // token**。而且 `project_opened` 之后紧接着一串流式输出,前端会在用户还没
      // 读完切换动作时就开始滚屏。
      //
      // 代价是明的:那一次立项之后,项目经理的「还没拆解」要等到用户下一次说话、
      // 或定时器下一次 fire 才被捡起来。这两条路都在,不是漏掉。
      if (projectId !== null) nudgeTarget = projectId;
    } finally {
      // ⚠️ 释放用的是**占用时**那个上下文:上面这一轮里对话可能刚挂上了项目,
      // 但闩是按开工时的键占的,谁在等也是等那一把。
      hub.setBusy(scope, bm.id, false);
      // ⚠️ 这里**不再** `inflight.delete(...)`:那张表按 `(上下文, 对话, agent)` 记,
      // 在上下文这一层删会把**别的对话 / 别的角色**的登记一起抹掉(用户的中断随即
      // 找不到那个回合)。每个回合自己删自己那一条 —— 见 `runAgentTurn` /
      // `runWorkInSession` 的 `finally`。
    }

    // ── 没挂项目的对话:这一轮结束,排下的话怎么办 ───────────────────────
    //
    //   · 甲方按了停止 ⇒ 排队的话**记满**(不再自动续跑),留给他下一句带上。
    //     「停止」的意思是「当前的对话能终止下来」(2026-11-10 裁决)—— 他刚按下去,
    //     平台就自己再开一轮回答十秒前排队的那句,是把「停止」读成「继续」。
    //   · 否则 ⇒ 续跑这一轮期间排下的话(能补话的早已补进去并销账;走到这里的
    //     是没补进去的:补满了、发给了别的对话、或这一轮先结束了)。
    if (projectId === null) {
      if (turnAborted) {
        exhaustQueuedClientMessages(db, sessionId, queuedMaxAttempts());
      } else {
        void continueOpenConversation(sessionId);
      }
    }

    // 门铃**不 await**:排空是平台自己的循环,用户那条消息的回合到这儿就结束了。
    // **按项目敲**:`drainOne` 的 busy 闩只挡得住同一个项目的重叠,而门铃按项目记
    // 才不会让「A 排空期间 B 敲门」被吞掉(见 `nudge` / `drainProjectLoop`)。
    if (nudgeTarget !== null) {
      nudge(nudgeTarget);
      // ── 唯一一次需要**全局**扫的门铃 ──────────────────────────────
      //
      // `project.open` 是**项目无关**能力,业务经理在项目里也持有它 —— 也就是说这个
      // 回合可能立起了**另一个**项目,而那个项目不在 `nudgeTarget` 里。旧实现
      // (门铃一律扫全部活跃项目)会顺手把它捡起来;按项目敲之后必须显式补这一下,
      // 否则它只能等下一个 tick(≤10s,不是错,但没必要丢掉这个信号)。
      //
      // ⚠️ **没挂项目的对话里那次立项仍然不敲**(上面 `if (projectId !== null)` 已经挡住):
      // 那是刻意的 —— 用户还没看过目标,不该在他确认之前花他的 token。
      if (openedProjectIds.length > 0) nudge();
    }
  }

  /**
   * 立项收口:这条没挂项目的对话**变成**新项目的项目对话 —— 只改它这一行的两列
   * (`kind`、`project_id`,判据与前置校验在 `repo/conversations.ts`),**消息一条不搬**。
   * 再把它的常驻会话丢掉:工具面变了(没挂项目的会话只有立项与记忆那几样),
   * 留着它,下一句还会用旧的工具面。返回项目对话的 id —— 就是这条对话自己。
   */
  function attachOnProjectOpen(conversationId: string, newProjectId: string): string {
    attachConversationToProject(db, { conversationId, projectId: newProjectId });
    disposeSessionsFor({ conversationId }, "立项后这条对话挂上了项目,工具面变了");
    return conversationId;
  }

  /**
   * **忙时排队**(036,2026-11-22):收件人正跑回合时甲方又说了话。
   *
   * 消息**照常落库并广播**(它本来就是一条会话消息,对话页要显示),多做的
   * 只有两件事:记一条排队账(`queued_client_messages`)+ 广播 `message_queued`
   * (「他现在顾不上,但这句话没有丢」)。**不跑回合** —— 收件人还占着
   * `(上下文, 业务经理)` 那条闩。之后由谁带上,看这条对话挂没挂项目:
   *   · 挂了 ⇒ 排空器的 `answer_client_message` 待办(下一次 tick,≤10s);
   *   · 没挂 ⇒ 宿主自己续跑这条对话(`continueOpenConversation`;批 3 之前是拒收)。
   *
   * ⚠️ **只可能被 hub 的忙分支叫到**(那里已同步判过忙闩,同 tick 无竞态);
   * 项目存在性校验与 `handleUserMessage` 同一条判据 —— 不存在的话消息无处落,
   * 如实报错而不是悄悄丢。
   */
  async function handleUserMessageWhileBusy(conversation: SessionRow, content: string): Promise<void> {
    const projectId = conversation.projectId;
    const sessionId = conversation.id;
    if (projectId !== null && getProjectRow(db, projectId) === null) {
      hub.broadcast({
        type: "error", projectId, conversationId: sessionId,
        error: { code: "not_found", message: "项目不存在" },
      });
      return;
    }
    ensureOrg(db, now());
    if (conversation.archivedAt !== null) setConversationArchived(db, sessionId, null);
    const at = now();

    const userMessageId = newId("m");
    appendSessionMessage(db, {
      id: userMessageId, sessionId, agentId: null, kind: "user", content, createdAt: at,
      // 与 `handleUserMessage` 同一份封套:排队的那句**也是甲方亲口发起的**,
      // 只是它的回合还没跑 —— 判据写的是「这句话从哪来」,不是「它何时被回应」。
      originSource: "turn", triggerKind: "user",
    });
    hub.emitMessageStart(projectId, sessionId, userMessageId, "user", null, { kind: "user" });
    hub.emitDelta(projectId, sessionId, userMessageId, content);
    hub.emitMessageEnd(projectId, sessionId, userMessageId);

    // 账先记上(与排队同一条路):补话的回执**可能不来**(回合先结束),那时这句话
    // 就是一句普通排队消息 —— 账在,下一轮(`answer_client_message` 或宿主的续跑)就会带上它。
    const rowId = newId("qm");
    insertQueuedClientMessage(db, {
      id: rowId, projectId, sessionId,
      messageId: userMessageId, createdAt: at, consumedAt: null,
    });

    // ── 补话(2026-11-25):在跑的正是甲方触发的业务经理回合、且就在这条对话上
    //    ⇒ 补进当前这一轮(当前这批工具调用跑完后送进去),不排队。
    //    判据在 `runtime/steer.ts` 的 `steerBlocker`;补不了(内部任务 / 补满了 /
    //    会话还没有)⇒ 走下面原来的排队,036 的行为一字不改。
    if (await trySteer(conversation, content, rowId, userMessageId)) return;

    hub.broadcast({ type: "message_queued", projectId, sessionId, messageId: userMessageId });
    log.muted(
      `platform: 甲方在忙时说了话,已排队(${sessionId} · ${userMessageId})—— 收件人下一轮带上`,
    );
    // 没挂项目的对话:在跑的那一轮收尾时自己会敲;这里补一下,是为了「在跑的正是续跑
    // 那一轮」的情形 —— 不敲的话,这句要等到下一次 10 秒兜底。
    if (projectId === null) void continueOpenConversation(sessionId);
  }

  /**
   * 把甲方这句话补进正在跑的那一轮(2026-11-25,补话)。返回 `true` = 补进去了
   * (已广播 `message_steered`);`false` = 没补,调用方照旧排队。
   *
   * 找「哪一轮」靠 `inflight` 登记表:键是 `(上下文, 对话, 业务经理)`。甲方触发的回合
   * 固定跑在**这条对话**上(`handleUserMessage` 传的就是它),所以这里拿的也是它 ——
   * 批 3 之前这里取的是「主对话」,与枢纽解出来的那条线可以是两条。
   */
  async function trySteer(
    conversation: SessionRow,
    content: string,
    rowId: string,
    userMessageId: string,
  ): Promise<boolean> {
    const bm = clientFacingAgentId(db);
    if (bm === null) return false;
    const line = conversation.id;
    const entry = inflight.get(pooledKey(scopeOf(conversation.projectId, line), line, bm)) ?? null;
    const blocker = steerBlocker({
      entry,
      line,
      runningLine: line,
      hasSteer: entry?.steer !== null && entry?.steer !== undefined,
    });
    if (blocker !== null || entry === null || entry.steer === null) {
      // 「那条线上没有在跑的回合」是常态(不记日志);其余几种受阻留一行 ——
      // 「说好的能补话、结果排到了下一轮」事后要查得出是哪一格挡的。
      if (blocker !== null && blocker.reason !== "unavailable") {
        log.muted(
          `platform:${scopeLabel(scopeOf(conversation.projectId, line))}上甲方的话没有补进当前这一轮` +
            `(${describeSteerBlocked(blocker)})—— 退回排队`,
        );
      }
      return false;
    }
    const attempt = await entry.steer(content, rowId);
    if (!attempt.ok) {
      log.muted(
        `platform:${scopeLabel(scopeOf(conversation.projectId, line))}上甲方的话没有补进当前这一轮` +
          `(${describeSteerBlocked(attempt)})—— 退回排队`,
      );
      return false;
    }
    hub.broadcast({ type: "message_steered", projectId: conversation.projectId, sessionId: line, messageId: userMessageId });
    log.muted(
      `platform:${scopeLabel(scopeOf(conversation.projectId, line))}上甲方的话已补进当前这一轮(${line} · ${userMessageId})`,
    );
    return true;
  }

  // ── 没挂项目的对话:续跑排下的话(批 3)──────────────────────────

  /** 正在续跑的对话(一次只跑一个;与 `drainingProjects` 同一个用法)。 */
  const continuingConversations = new Set<string>();
  /** 续跑期间又被敲过门铃的对话(循环判完条件再跑一遍,与 `nudgedProjects` 同形)。 */
  const nudgeAgainConversations = new Set<string>();

  /** 「叫醒几次还没带上就停」—— 与排空器那份预算(`dispatch_attempts`)同一个数。 */
  const queuedMaxAttempts = (): number => DEFAULT_MAX_ATTEMPTS;

  /**
   * 让一条**没挂项目的对话**里排下的话被带上:业务经理再跑一轮,任务正文就是那些话。
   *
   * ── 为什么需要它 ────────────────────────────────────────────────
   *
   * 项目里的对话排队,排空器的 `answer_client_message` 规则会读(`collectTodos` 按项目查);
   * 没挂项目的对话没有项目,排空器看不见它。批 3 之前它在忙时是**直接拒收**的
   * (「排空器按项目查不到它」)—— 而拒收等于甲方那句话哪儿都没落。现在它有了载体:
   * 宿主在那一轮结束后立刻续跑一次,10 秒兜底定时器再扫一遍(重启后、门铃丢了也一样)。
   *
   * ── 四道闸(缺一个都会变成「每 10 秒烧一次钱」)────────────────────
   *
   *   ① **轮数上界**:一趟最多 `maxRounds` 轮(与排空器同一个数);
   *   ② **provider 刹车期内不跑**(外面在拒绝,重跑只是再撞一次;冷却一过 tick 自然重派);
   *   ③ **尝试预算**:每句话被带着跑过 `maxAttempts` 轮还没带上 ⇒ 不再自动续跑,
   *      并**如实告诉甲方一次**(记在 `queued_client_messages.attempts`,重启后还算数);
   *   ④ **甲方停止过**的那些不自动续跑(`handleUserMessage` 已把它们记满)。
   *
   * ⚠️ 判定**永远重新查库**,宿主不持有跨趟的「刚才发生了什么」:两个 Set 只回答
   * 「此刻有没有人在续跑这条对话」「期间有没有人又敲门」—— 与 `drainingProjects` /
   * `nudgedProjects` 同一种性质,不是状态机。
   */
  async function continueOpenConversation(conversationId: string): Promise<void> {
    if (continuingConversations.has(conversationId)) {
      nudgeAgainConversations.add(conversationId);
      return;
    }
    continuingConversations.add(conversationId);
    try {
      let rounds = 0;
      for (;;) {
        nudgeAgainConversations.delete(conversationId);
        const bm = clientFacingAgentId(db);
        if (bm === null) break;
        if (providerBrakeIsBraked(brakeKeyOfAgent(bm), now())) {
          log.muted(
            `platform: 对话 ${conversationId} 里排下的话暂不续跑 —— provider 刹车期内,冷却过后自动接上`,
          );
          break;
        }
        if (rounds >= (opts.maxCascadeRounds ?? DEFAULT_MAX_ROUNDS)) {
          log.warn(
            `platform: 对话 ${conversationId} 的续跑撞上轮数上界(${rounds} 轮)—— 本趟停下,排下的话留着等下一次`,
          );
          break;
        }
        // 闩要**先拿到再看账**:等闩的这段时间里甲方可能亲自说了一句(那一轮会把
        // 排队的话一起带上并销账),或者这条对话刚立了项(挂上项目 ⇒ 归排空器管)。
        const release = await hub.acquireTurn({ conversationId }, bm, {
          kind: "todo", todoKind: "answer_client_message",
        });
        /** 这一轮的结局;`null` = 没跑起来(没账可带 / 对话挂上了项目)。 */
        let failed = false;
        try {
          const conv = getSession(db, conversationId);
          if (conv === null || conv.projectId !== null) break;
          const rows = pendingQueuedClientMessagesOfConversation(db, conversationId)
            .filter((r) => r.attempts < queuedMaxAttempts());
          if (rows.length === 0) break;
          const round = await runAgentTurn(
            { projectId: null, sessionId: conversationId }, bm,
            renderQueuedClientMessagesTask(db, rows.map((r) => r.id)),
            { kind: "todo", todoKind: "answer_client_message" },
          );
          rounds += 1;
          if (round.aborted) {
            // 甲方按了停止:剩下的留给他下一句(不再自动续跑)。
            exhaustQueuedClientMessages(db, conversationId, queuedMaxAttempts());
            break;
          }
          if (round.failed) {
            // 这一轮没带上:记一次尝试,本趟到此为止(连着重跑同一个失败没有意义)——
            // 预算没满的话,下一次 10 秒兜底再来;满了就告诉甲方一次。
            failed = true;
            bumpQueuedAttempts(db, rows.map((r) => r.id));
            announceQueuedExhausted(conversationId);
          } else {
            consumeQueuedClientMessages(db, rows.map((r) => r.id), now());
          }
        } finally {
          release();
        }
        // 成功的回合把带的那几句销了账,再来一轮只可能是期间又排下了话(门铃在 Set 里)。
        if (failed || !nudgeAgainConversations.has(conversationId)) break;
      }
    } finally {
      continuingConversations.delete(conversationId);
      // 与 `drainProjectLoop` 同一条:这里刻意不删 `nudgeAgainConversations` 里的这一项 ——
      // 门铃可能恰好落在「循环判完条件、Set 还没放开」的缝里,删掉 = 那次敲门被吞。
    }
  }

  /**
   * 这条对话里排队的话**全部**烧穿了尝试预算 ⇒ **如实告诉甲方,一次**。
   *
   * 判据是现查的「还有没有一句预算没满」:一句都不剩才说,而且说完之后 tick 不再选中
   * 这条对话(`openConversationsWithQueued`)⇒ 不会重播;之后又排下新的话、又烧穿,
   * 那是另一批,再说一次。
   *
   * 只有 WS 事件与日志,没有落库的 system 消息:没挂项目的对话里没有「组织运行态」那一页,
   * 平台通知落进去前端只会数成「另有 N 条平台通知」而无处可看。证据在库里 ——
   * 就是那几行 `attempts`。
   */
  function announceQueuedExhausted(conversationId: string): void {
    const left = pendingQueuedClientMessagesOfConversation(db, conversationId)
      .filter((r) => r.attempts < queuedMaxAttempts());
    if (left.length > 0) return;
    const stuck = pendingQueuedClientMessagesOfConversation(db, conversationId).length;
    if (stuck === 0) return;
    log.warn(
      `platform: 对话 ${conversationId} 里 ${stuck} 句排队的话连续 ${queuedMaxAttempts()} 轮都没能带上` +
        " —— 不再自动续跑;甲方再说一句会把它们一起带上",
    );
    hub.broadcast({
      type: "error", projectId: null, conversationId,
      error: {
        code: "queued_exhausted",
        message:
          `有 ${stuck} 句你在忙时说的话,连续 ${queuedMaxAttempts()} 轮都没能带上` +
          "(多半是供应商或上下文的问题),不再自动重试。你再说一句话,会把它们一起带上。",
      },
    });
  }

  type SessionAcquire =
    | {
        readonly ok: true;
        readonly session: RuntimeSession<RuntimeEvent>;
        /**
         * **这条会话是刚建出来的**(没命中常驻池)—— 2026-10-07 真机事故补。
         *
         * ⚠️ **只有调用方能靠它判断「要不要把库里的历史重放进去」**:SDK 会话是纯
         * 内存的,建出来就是空的;而服务重启会把常驻池清空(`disposeAllSessions`),
         * 于是重启后的第一条消息必然建一条新的。**库里有历史、模型那一侧没有** ——
         * 对话页读的是库,所以屏幕上看不出任何断裂,只有模型知道它失忆了。
         *
         * 真机现场:甲方 09:53 问 CI/CD 方案,09:56:56 服务重启,09:57 问「然后呢」——
         * 模型**从未见过第一个问题**,于是照着库里三个已完成项目回了「挑一个」。
         */
        readonly fresh: boolean;
      }
    | { readonly ok: false; readonly code: string; readonly message: string };

  /**
   * 取(或建)某个 agent 在某个上下文里的常驻会话。
   *
   * **必须用 hub 的 channel**,不能用 `booted.deps` 里那个日志通道 —— 后者只打
   * 日志,问题到不了用户(真机验证时就是这样:工具跑了、工件建了、投递去了 stdout)。
   *
   * ── 为什么**没挂项目的对话不装门铃**(真机 E2E 抓到的洞)────────────────
   *
   * 门铃挂在工具调用上,而门铃一响排空器就会去查「现在该谁动」。没挂项目的对话里
   * `project_open` 刚把项目建出来的那一刻,新项目就已经是 active —— 于是门铃
   * 会在用户**还没看过项目目标**之前就叫醒项目经理去拆解、worker 去开工。
   * 这正是批次 20 明确定为**不该发生**的事(在他确认之前花他的 token)。
   *
   * (门铃现在是**按项目**记的 —— `nudge(projectId)`。这个洞的判断不因此改变:
   * 没挂项目的对话根本不该有门铃,而不是「门铃扫哪个项目」的问题。)
   *
   * 修法在**装配层**:没挂项目的对话的会话不带门铃(`projectId === null`)。项目内的
   * 迁移照旧敲门 —— 那里用户已经在项目里了。用户被切进新项目之后的第一句话
   * (`handleUserMessage` 末尾的 nudge)才是那条流水线的起点。
   */
  /**
   * ⚠️ **参数用对象,不用位置参数**(2026-10-06)。
   *
   * 上一版是 `getOrCreateSession(projectId, sessionId, agentId)` —— 位置参数,
   * 而我在两个调用点都写成了 `(projectId, agentId, sessionId)`。**TypeScript
   * 没有抓到它**:三个形参都是 `string`,类型完全合法。
   *
   * 后果不是编译失败,是一句让人以为是数据坏了的运行时错误:
   * `wk:assembly:no_such_agent: 找不到 agent s_muwpzsbp5jb3nd4s` —— 那个
   * `s_...` 是**会话 id**,它被当成了 agentId 去 `getAgent` 查。
   *
   * ⇒ 这一层的形状就是「两个都是 string 的位置参数」,所以改成对象。
   * 同纪律:`emitXxx(projectId, sessionId, messageId, ...)` 那一族是**接口**
   * (前端也调),保持位置参数不动,但它们的**类型不同**(`string` vs `string|null`),
   * 编译器能抓 —— 这也是为什么错的那个先炸了。
   */
  async function getOrCreateSession(
    args: { scope: TurnScope; sessionId: string; agentId: string },
  ): Promise<SessionAcquire> {
    const { scope, sessionId, agentId } = args;
    // 工具面 / 门铃 / 工作目录只看「挂没挂项目」:没挂项目的对话一律是立项与记忆那几样
    // (批 5 才放开业务经理带着 projectId 办别的事)。
    const projectId = typeof scope === "string" ? scope : null;
    const key = pooledKey(scope, sessionId, agentId);
    const cached = sessions.get(key);
    if (cached !== undefined) return { ok: true, session: cached, fresh: false };
    // 按角色取模型槽(2026-12-04):模型 / key / 思考档**三者同源**。
    const slot = modelSlotForAgent(agentId);
    if (slot === null) {
      const who = roleLabelOfAgent(agentId);
      return {
        ok: false,
        code: "no_model",
        message: `没有可用的模型 —— ${who} 要用的那条 provider 解析不出来(先在设置里配一个)`,
      };
    }
    const created = await createPlatformSession(
      // `onStateChange` = 门铃:任何**可能改变流水线状态**的工具调用成功后,
      // 平台立刻去查一次「现在该谁动」(见 runtime/dispatcher.ts)。
      // 它不携带状态,判定永远重新查库 —— 回调里那个 `projectId` 只是**去哪查**。
      // **没挂项目的对话不装**(理由见本函数上面那一段):否则立项当场就把组织叫起来了。
      {
        ...booted.deps,
        client: hub.clientChannel,
        // 门铃挂**这个项目** —— 见 `nudge` 的注释:门铃按项目记,这样一个项目的
        // 排空不会吞掉另一个项目的敲门(D3)。
        ...(projectId !== null ? { onStateChange: () => nudge(projectId) } : {}),
      },
      agentId, projectId, {
        cwd: sessionCwd(projectId),
        agentDir: booted.settings.agentDir ?? join(opts.dataDir, "agent"),
        model: slot.model,
        // 这条条目的明文 key:经 ModelRuntime 的内存进 SDK(`setRuntimeApiKey`),
        // **不写 process.env** —— 会话里 spawn 的子进程(bash / 自己的 MCP 服务)继承不到它。
        apiKey: slot.entry.apiKey,
        dataDir: opts.dataDir,
        // 思考档位(2026-11-16 接线):settings 里那条条目的 thinkingLevel
        // 是「存了但从未传给会话」的孤儿字段 —— 从这里进 SDK(off 原样传,SDK 会
        // 按模型能力 clamp;不传会掉进 SDK 默认链,那不是关闭)。
        ...(slot.entry.thinkingLevel !== undefined ? { thinkingLevel: slot.entry.thinkingLevel } : {}),
        // 单工具窗口也要进会话:内置 bash 的默认超时与封顶用的是它 ——
        // 它必须与看门狗第二道闸是同一个数(两处都从 `opts.turnToolMs` 来)。
        ...(opts.turnToolMs !== undefined ? { toolTimeoutMs: opts.turnToolMs } : {}),
        ...(opts.createSession !== undefined ? { createSession: opts.createSession } : {}),
      },
    );
    if (!created.ok) {
      return { ok: false, code: "session_failed", message: `${created.reason}:${created.detail}` };
    }
    sessions.set(key, created.session);
    // 记下「这条会话是用哪一版自己仓库建的」(有仓库的角色才有内容;没有的角色是 null)。
    ownMcpBuilt.set(key, ownMcpFingerprintOf(agentId));
    log.muted(
      `platform: 建了 ${agentId} 在${scopeLabel(scope)}上对话 ${sessionId} 的常驻会话` +
        `(工具面 ${created.plan.tools.length} 个 · 系统提示 ${created.wiring.systemPromptChars} 字符` +
        (created.wiring.missingPromptUnits.length > 0
          ? ` · ⚠️ 未落地单元 ${created.wiring.missingPromptUnits.join(",")}`
          : "") +
        ")",
    );
    return { ok: true, session: created.session, fresh: true };
  }

  /** 一次 agent 回合的返回形态(内部用)。 */
  interface AgentTurnOutcome {
    readonly aborted: boolean;
    readonly timedOut: boolean;
    readonly text: string;
    readonly toolCalls: readonly ToolCallRecord[];
    readonly openedProjectIds: readonly string[];
    /** 会话建不出来 / 抛错 —— 这一回合什么都做不了 */
    readonly failed: boolean;
    /**
     * **这一次没跑起来的一句话现场**(建会话失败的原因 / 抛错信息)。
     *
     * 7-N:排空器那条「N 次派发 · 其中 M 个真回合」的告警要能解释「没跑起来的是什么
     * 状况」,而这句原因只有宿主知道(它握着 `got.message` / 异常)。不带它的话,
     * 告警只能写「有 6 次没跑起来」——那仍然是一个说不清理由的数字。
     */
    readonly failureReason?: string;
    /**
     * 这一轮被 provider 拒绝了(限流 / 断网 / 5xx / 额度)——**看得见的第一半**。
     *
     * ⚠️ **为什么 pi 的这类故障此前什么都不报**:pi 把它们变成一条
     * `stopReason:"error"` 的 assistant 消息(**不抛异常**)⇒ 平台这一侧
     * 「会话建不出来 / 抛错」那两条判据都不成立 ⇒ **静默**。
     */
    readonly providerError?: ProviderFailure;
    /**
     * **有人接手了**:平台已切到备用 provider,这一轮**不算失败**。
     *
     * ⚠️ 它与 `failed` 分开:降级之后活儿原封不动地等着,这一轮**没跑起来**
     * —— 但它**不该烧掉尝试预算**(那个 3 次是**给人用**的限流,
     * 见 `dispatcher.ts` 的 `resetAttempt`)。
     */
    readonly failoverApplied?: boolean;
  }

  /**
   * 跑一个 agent 回合:建(或取)会话 → 流式桥事件 → 落库 → 收尾。
   *
   * **忙闩的占用在调用方**(用户那条路是 `handleUserMessage`,排空那条路是
   * `withTurnLatch`),但粒度已经是 **`(上下文, agent)`** —— 也就是说它挡的是
   * 「同一个角色两条流打进同一条常驻会话」,而不是「这个项目里还有别的回合」。
   *
   * `inflight` 的登记**每回合一次、键是 `(上下文, agent)`**,这是刻意的:中断要能
   * 准确地停住**正在跑的那一个回合**,而不是「这个项目里随便哪个角色」。前者按
   * 项目记时,同项目两角色并发会让后登记的覆盖前一个(R1 的雷 (b))。
   *
   * ── `trigger`:**必填**,不给默认值 ─────────────────────────────
   *
   * 这一轮**为什么存在**要写进 `message_start` 的封套(`shared/types/platform.ts`
   * 的 `TurnTrigger`):`{ kind:"user" }` = 甲方亲口发起(`handleUserMessage`),
   * `{ kind:"todo", todoKind }` = 排空器按待办叫醒 —— 值由 `drainProject` 经
   * `DrainDeps.runAgentTurn` 的 `todoKind` 形参传进来,本文件**不从 `agentId` 反推**
   * (业务经理既会被甲方叫醒、也会被 `answer_ask` / `report_downstream` 叫醒,
   * 反推会得到一个「看起来对、换一个场景就错」的值,而错了的表现是
   * **工件触发的回合正文被当成对甲方说的话**进对话页 —— 静默判错)。
   *
   * ⚠️ **不给默认值是刻意的**(与 `agentId` 同一条纪律):默认值会让漏传的调用点
   * 编译通过,而漏传那一支恰好就是会判错的那一支。
   *
   * ── `target`:这一轮跑在哪(批 3,2026-12-05)────────────────────────
   *
   * 项目里的回合可以不指名对话(= 项目对话,排空器触发的回合走这条);**没挂项目的
   * 对话必须指名** —— 那里没有「哪条是主的」(类型上就不给省:`projectId: null` 的
   * 那一支 `sessionId` 必填)。批 3 之前这里是 `(projectId | null, onSession?)`,而
   * `null` + 省略 = 「最新那条没挂项目的对话」—— 两条这样的对话并存之后,那个取法
   * 会把一轮回答写到另一条对话里。
   */
  type TurnTarget =
    | { readonly projectId: string; readonly sessionId?: string }
    | { readonly projectId: null; readonly sessionId: string };

  async function runAgentTurn(
    target: TurnTarget,
    agentId: string,
    task: string,
    trigger: TurnTrigger,
    /**
     * **本回合对应的甲方那条消息 id**(2026-10-07 历史重放配套)。
     *
     * 只在重放历史时用得上,用途是**把它自己排除掉**:`handleUserMessage` 是先落库
     * 再跑回合的,不排除就会让甲方这句话在 prompt 里出现两遍。
     * 排空器触发的回合没有这条用户消息,所以调用方不传。
     */
    userMessageId?: string,
  ): Promise<AgentTurnOutcome> {
    // ⚠️ **会话 id 与中断登记都必须在第一次 await 之前**。
    //
    // 「停止」可能落在**建会话**这段 await 里(新会话要起 SDK 会话、加载模型,
    // 实测可达数秒)。那时 `session` 还不存在,`abort()` 无从谈起 ⇒ 登记若放在
    // `getOrCreateSession` 之后,那一次「停止」就**落到空气上**:服务端日志写着
    // 「没有正在跑的回合」,而屏幕上那盏灯还亮着 —— 用户看到的就是「按了没反应」。
    //
    // ⇒ 这里登记的是**中断意图**,不是一个 `abort()` 调用:意图先记下来,
    // 会话一建好就兑现(会话还没建好就按下的,那一轮**根本不会跑**)。
    const projectId = target.projectId;
    const sessionId = target.projectId === null
      ? target.sessionId
      : (target.sessionId ?? mainSessionOf(target.projectId));
    const scope = scopeOf(projectId, sessionId);
    const inflightKey = pooledKey(scope, sessionId, agentId);
    /** 用户是否按了中断。区分「用户停的」与「自己炸了」—— 两者呈现完全不同。 */
    let aborted = false;
    /**
     * 会话句柄 —— **建出来之前是 null**。
     *
     * 它存在的理由就是上面那段:`abort()` 需要一个真实的会话,而会话要等 await。
     */
    let sessionRef: RuntimeSession<RuntimeEvent> | null = null;
    const abortThisTurn = (): void => {
      aborted = true;
      const s = sessionRef;
      // 会话还没建出来 ⇒ **意图留着**,兑现点在下面 `if (aborted)` 那一支。
      if (s === null) return;
      // `RuntimeSession<RuntimeEvent>.abort()` 是 async 且会等到 agent 真正 idle。这里**不 await**:
      // WS 的消息处理器不该被一次取消阻塞住。但失败要留现场(7-N),不许静默。
      void s.abort().catch((err: unknown) => {
        log.error(
          `platform: 中断${scopeLabel(scope)}上 ${agentId} 的回合失败:` +
            `${err instanceof Error ? err.message : String(err)}`,
        );
      });
    };
    // ── 补话(2026-11-25):只有**甲方触发**的回合才挂这个入口 ────────────
    //
    // `handleUserMessageWhileBusy` 经 `inflight` 找到这一轮,把甲方的新话交给
    // 下面的 `steer`;回执由 `steerObserve` 认(挂在 `onEvent` 上),收尾时销账或
    // 清队列(`settleSteer`)。判据在 `runtime/steer.ts`,这里只有接线。
    const steerState: SteerState | null =
      trigger.kind === "user"
        ? { steered: 0, lastSteering: [], pending: [], delivered: [], chain: Promise.resolve() }
        : null;
    /**
     * 这一轮已经收尾(账已结清)。收尾之后才到的补话一律拒绝 —— SDK 会把它排进
     * **下一次运行**,而它的账行又留给下一轮 ⇒ 同一句说两遍。
     */
    let turnFinished = false;
    const steer: InflightTurn["steer"] = steerState === null
      ? null
      : (text: string, rowId: string): Promise<SteerAttempt> => {
          // **串行**:一次只有一句在排队途中 —— 这样队列快照到的时候,
          // 还没对上快照的条目只可能是刚发出去的那一句(见 `steerObserve`)。
          const run = async (): Promise<SteerAttempt> => {
            const s = sessionRef;
            if (turnFinished || s === null || s.steer === undefined) {
              return { ok: false, reason: "unavailable" };
            }
            // ⚠️ 次数在这里**同步**递增(第一个 await 之前):两条消息挨着到时,
            // 只在入口处粗筛会让第 4、第 5 句都挤进来。
            if (steerState.steered >= MAX_STEERS_PER_TURN) return { ok: false, reason: "cap" };
            steerState.steered += 1;
            // ⚠️ **先登记,再调 SDK**:SDK 的 `steer()` 在内部**同步**广播一次队列
            // 快照(`_queueSteer` 里先 `_emitQueueUpdate` 再返回),那时这一句必须
            // 已经在账上,`steerObserve` 才能把「实际排进去的文本」对到它身上。
            const item = { rowId, text, target: text, seenQueue: false };
            steerState.pending.push(item);
            let disposition: "queued" | "handled";
            try {
              disposition = await s.steer(text);
            } catch (err: unknown) {
              // 没排进去就撤账、不占名额(多半是回合刚好结束 —— 那这句话退回排队)。
              steerState.pending.splice(steerState.pending.indexOf(item), 1);
              steerState.steered -= 1;
              return {
                ok: false, reason: "error",
                detail: err instanceof Error ? err.message : String(err),
              };
            }
            if (disposition === "handled") {
              steerState.pending.splice(steerState.pending.indexOf(item), 1);
              return { ok: false, reason: "handled" };
            }
            return { ok: true };
          };
          const next = steerState.chain.then(run, run);
          steerState.chain = next.then(() => undefined, () => undefined);
          return next;
        };
    /**
     * 补话的回执与队列快照 —— 这一轮的**每个事件**都过一遍。
     *
     * · `queue_update`:队列快照。还没对过快照的条目(串行之下只可能是刚发出去的
     *   那一句)据此定下「实际排进去的文本」(`steerTargetOf` —— 可能被展开过);
     * · `user_message_start`:**送达回执** —— 一条用户消息开始了,且正文与目标
     *   逐字相等。只认最早的那一条(队列先进先出)。
     */
    const steerObserve = (ev: RuntimeEvent): void => {
      if (steerState === null) return;
      if (ev.type === "queue_update") {
        for (const p of steerState.pending) {
          if (p.seenQueue) continue;
          p.target = steerTargetOf(steerState.lastSteering, ev.steering, p.text);
          p.seenQueue = true;
        }
        steerState.lastSteering = ev.steering;
        return;
      }
      if (ev.type === "user_message_start") {
        const at = steerState.pending.findIndex((p) => isSteerReceipt(ev.text, p.target));
        if (at >= 0) {
          const [p] = steerState.pending.splice(at, 1);
          steerState.delivered.push(p!.rowId);
        }
      }
    };
    /**
     * 回合收尾时把补话的账结清。
     *
     * @param turnOk 这一轮是否**成功收尾**(没被中断、没超时、没有 provider 故障、有答复)
     */
    const settleSteer = (turnOk: boolean): void => {
      turnFinished = true;
      if (steerState === null || steerState.steered === 0) return;
      // 看到**回执**并且这一轮**成功** ⇒ 才销账(at-least-once,与 `answer_client_message`
      // 的消费同一条纪律:回合成功才写 consumed_at)。
      const consumed = turnOk
        ? consumeQueuedClientMessages(db, steerState.delivered, now())
        : 0;
      if (turnOk && consumed < steerState.delivered.length) {
        log.warn(
          `platform:${scopeLabel(scope)}上 ${agentId} 的回合:补话销账 ${consumed}/${steerState.delivered.length} 条` +
            "(其余已消费过或已不存在)",
        );
      }
      // 没看到回执的、或这一轮没收尾成功的:账行**留着**(下一轮 `answer_client_message`
      // 带上),同时丢掉 SDK 里残留的那半句 —— 否则下一次运行开头它会再冒出来,同一句说两遍。
      if (steerState.pending.length > 0 || !turnOk) sessionRef?.clearQueue?.();
      if (steerState.pending.length > 0) {
        log.muted(
          `platform:${scopeLabel(scope)}上 ${agentId} 的回合先结束了,` +
            `${steerState.pending.length} 句补话没送达 —— 留到下一轮带上`,
        );
      }
    };
    // **登记必须发生在第一次 await 之前。** 放在 `await runTurn(...)` 之后等于
    // 永远登记不上:WS 的每一条消息是各自 fire-and-forget 处理的,中断消息会在
    // 这个回合还卡在 await 里的时候就被处理掉。这正是「死接线」得以藏身的缝隙。
    inflight.set(inflightKey, {
      abort: abortThisTurn,
      trigger,
      agentId,
      scope,
      sessionId,
      steer,
      steered: () => steerState?.steered ?? 0,
    });

    const got = await getOrCreateSession({ scope, sessionId, agentId });
    if (!got.ok) {
      turnFinished = true;
      inflight.delete(inflightKey);
      hub.broadcast({
        type: "error", projectId,
        // 这条路上只有业务经理在说话 —— 对话里只有一个声音,不带角色 id(`bm:` 之类)。
        error: { code: got.code, message: got.message },
      });
      return {
        aborted: false, timedOut: false, text: "", toolCalls: [],
        openedProjectIds: [], failed: true,
        failureReason: `${got.code}:${got.message}`,
      };
    }
    const session = got.session;
    sessionRef = session;
    // **通道:按「这个角色是不是甲方接口」定**(调用点显式声明的那一条)。
    //
    // `runAgentTurn` 是本文件里**唯一**服务多个角色的调用点:业务经理
    // (`handleUserMessage`)与排空器叫醒的项目经理 / 质检 / 整合都走它。判据只有
    // 一条、而且是代码内常量:`ROLE_SPECS[role].clientFacing`(只有业务经理为
    // true)。甲方通道 = 甲方说的话 ∪ 面向甲方的角色的回合 —— 两边合起来才是
    // 「甲方看得见的那条对话」。
    //
    // 查不到这个 agent 时**取 `internal`(fail-closed)**:宁可让一条发言留在
    // 内部会话里,也不把可能是内部角色的发言塞进甲方通道 —— 与前端
    // `channelOf`(web/src/lib/data.ts)同一条纪律,连失效方向都一样。
    // ⚠️ **会话建好之前用户就按了「停止」** ⇒ 这一轮**不跑**。
    //
    // 不发一个模型请求、不花 token、不留任何副作用 ——「停止」的意思是「别做了」,
    // 不是「做了再扔掉」。
    //
    // ⚠️ **不发 `message_start`**:屏幕上本来就没有这一轮的气泡(它还没开始),
    // 发一个只会多出一个空气泡。`agent_end` 照发 —— 前端要靠它把「推演中」收回去。
    if (aborted) {
      log.muted(
        `platform: ${scopeLabel(scope)}上 ${agentId} 的回合在会话建好之前就被用户中断 —— 这一轮没有跑`,
      );
      hub.emitAgentEnd(projectId, sessionId);
      turnFinished = true;
      inflight.delete(inflightKey);
      return {
        aborted: true, timedOut: false, text: "", toolCalls: [],
        openedProjectIds: [], failed: false,
      };
    }
    const messageId = newId("msg");
    // 建轮那一刻就把说话人钉住 —— 这一条是**跑这个回合的那个 agent**(参数,不是常量):
    // `handleUserMessage` 传业务经理,排空器传项目经理 / 质检(见 `drainOne` 的回调)。
    // `trigger` 同理,而且是**两个互相独立**的维度(见 `TurnTrigger` 上方那张表)。
    hub.emitMessageStart(projectId, sessionId, messageId, "assistant", agentId, trigger);
    const textBuf: string[] = [];
    const thinkBuf: string[] = [];

    /**
     * 回合**怎么结束的** —— 只用于回合边界那次 housekeeping 提交的说明。
     *
     * 它必须**成功 / 失败 / 超时 / 被中断四条路都写一遍**(7-N:现场要能在事后从
     * 产物里看出来)。缺省写成「结束」是安全的:真失败会在 catch 那一支覆盖它。
     */
    let outcomeLabel = "结束";
    // ⚠️ **登记已经在函数入口就做好了**(见上面 `inflight.set(inflightKey, abortThisTurn)`)
    // —— 放在 `await runTurn(...)` 之后等于永远登记不上:WS 的每一条消息是各自
    // fire-and-forget 处理的,中断消息会在这个回合还卡在 await 里的时候就被处理掉。
    // 这正是「死接线」得以藏身的缝隙。

    // 自己的仓库的路径(040):有仓库的角色才给 —— 业务经理 / 项目经理不给,
    // 他们收到的文本逐字不变(没有这组能力的角色,那一段整段不出)。
    const ownRole = ownRepoRootOf(agentId);
    try {
      const turn = await runTurn({
        session,
        db,
        agentId,
        projectId,
        message: task,
        // 宿主自己的中断(甲方按了停止)要让 `runTurn` 知道(2026-11-28 真机补):被掐掉的回合
        // 不算「没有下文」,被掐掉的那次调用也不按 provider 故障处置 —— 那是平台掐的,不是模型的错。
        aborted: () => aborted,
        ...(ownRole !== null ? { ownRepoRoot: agentWorkspaceRoot(workspaceRootOf(), ownRole) } : {}),
        // ── 用量那两行接线(见 `RunTurnOptions.sessionId` 的已知缺口)───────
        //
        // `sessionId` 就在作用域里(`ensureMainSession` 刚算出来的那条),`runTurn`
        // 自己**不知道也不该猜**它(同一个项目里可以有多条会话,按
        // `(projectId, agentId)` 反推会得到一个「看起来对、换一个场景就错」的值)。
        //
        // `onUsageRecorded` 是实时推送的接缝 —— `runTurn` 不持有 WS 枢纽(它连
        // transport 都不该知道),所以推送必须由宿主接线。**不接的后果不是理论**:
        // `hub.emitUsageRecorded` 此前零调用方(有声明没读者),前端那条
        // `usage_recorded` 一个包都收不到。
        sessionId,
        onUsageRecorded: (row) => hub.emitUsageRecorded(row),
        // ── 历史重放(2026-10-07 真机事故)─────────────────────────────
        //
        // **只在 `got.fresh` 时给**:会话还活着的时候历史本来就在 SDK 那一侧,
        // 再塞一遍等于让模型把同一段对话读两遍。`got.fresh` 是「刚建出来的」
        // 这一事实的**唯一**来源 —— 不在这里用别的方式猜。
        //
        // `userMessageId` 排除的是甲方**这一句**:它先落库、后跑回合,不排除就会
        // 在 prompt 里出现两遍。
        ...(got.fresh
          ? {
              conversationHistory: {
                sessionId,
                ...(userMessageId !== undefined ? { excludeMessageId: userMessageId } : {}),
              },
            }
          : {}),
        // 总时长上界与看门狗三道闸透传。**不给默认值**:缺省由 `runTurn` 自己那份
        // 常量兜底 —— 两个地方各写一个默认值,迟早会漂,而漂的表现是
        // 「文档说 10 分钟、实际是另一个数」。
        ...turnLimits(opts),
        onEvent: (ev) => {
          bridge(ev, projectId, sessionId, messageId, agentId, hub, textBuf, thinkBuf);
          // 补话的送达回执与队列快照 —— 与广播同一个事件流,不多订一份。
          steerObserve(ev);
        },
      });
      // 助手消息落库(项目活过会话)。落的是**真正说话的那个 agent**,不是写死 bm。
      const text = turn.text.trim() !== "" ? turn.text : textBuf.join("");
      // 回合怎么结束的 —— 带进回合边界那次 housekeeping 提交的说明。
      outcomeLabel = aborted ? "被中断" : turn.timedOut ? "超时" : "结束";
      if (text.trim() !== "") {
        appendSessionMessage(db, {
          id: newId("m"), sessionId, agentId, kind: "assistant",
          content: text, createdAt: now(),
          // **封套:回合 + 这一轮的触发维度**(W3-①)。`trigger` 是本函数的
          // 形参、且是**必填**的 —— 它同时喂给 `hub.emitMessageStart`(实时)
          // 与这里(落库),所以「流式判据」与「刷新后的判据」不可能分叉:
          // 业务经理被待办叫醒的那一轮,两处都是 `todo` ⇒ 都不进甲方通道。
          //
          // ⚠️ **`todoKind` 必须一起落**(migration 022)。`CLIENT_FACING_TODO_KINDS`
          // 那三类(handover / report_downstream / resume_client)的正文**要**进甲方
          // 通道,而读面的判据读的就是这一列 —— 不落的后果与 W3-① 同形:流式看得见、
          // 刷新看不见,两条路给出不同答案。
          originSource: "turn", triggerKind: trigger.kind,
          todoKind: trigger.kind === "todo" ? trigger.todoKind : null,
        });
      }
      hub.emitMessageEnd(projectId, sessionId, messageId);
      hub.emitAgentEnd(projectId, sessionId);

      // ── 「甲方那边没有下文」必须响亮(2026-10-07 真机事故)────────────
      //
      // **作用域只有 `trigger.kind === "user"`**:甲方自己开口的那一回合,沉默就是
      // 缺陷 —— 他发了一句问话,屏幕上只多出一句开场白,然后就没有然后了。
      // 而排空器叫醒的回合**以工具收尾是正常的**(那是活干完了,不是没话说),
      // 在那里报「没有下文」会把常态说成故障,报多了就没人看了。
      //
      // **为什么不能只靠日志**:真机那次的对话页上,甲方看到的是一段完全正常的
      // 「他答完了」;`text` 非空、无 error、未超时、未中断 —— 平台这一侧所有
      // 判据都通过了,所以**没有任何东西会响**。这不是记录不够细,是那一层压根
      // 没有这个判据(7-E 的复发:代码里没有能报出这件事的东西)。
      //
      // **不替模型补话**:这里只报事实,不生成任何占位正文 —— 甲方要的是他的答案,
      // 平台编一句「我还需要一些信息」是把一次失败说成一次澄清(7-D)。
      // ⚠️ **provider 故障时**不报「没下文」:那会把限流说成「模型没说话」——
      // 两个故障叠在一起报 = 报多了就没人看了。provider 故障走下面那条
      // `provider_error` 通道。
      if (turn.unanswered != null && trigger.kind === "user" && turn.providerError == null) {
        const u = turn.unanswered;
        log.warn(
          `platform: ${scopeLabel(scope)}上 ${agentId} 的这一回合**没有回答甲方**` +
            `(${u.kind === "no_text" ? "全程无正文" : `${u.toolCalls} 次工具结果之后无正文`}` +
            `,已说 ${u.textChars} 字符,又想了 ${u.thinkingChars} 字符)`,
        );
        hub.broadcast({
          type: "error", projectId,
          error: {
            code: "unanswered_turn",
            message:
              u.kind === "no_text"
                ? "这一轮没有给出答复 —— 可以再说一次,或换个说法问"
                : `这一轮查了 ${u.toolCalls} 次资料之后没有给出答复 —— ` +
                  "可以再说一次,或换个说法问",
          },
        });
      }

      if (aborted) {
        // 用户主动中断,但 SDK 的 prompt() 正常返回了(abort 让回合收敛)。
        // 已经拿到的正文照样落库 —— 中断不是丢弃,是「到此为止」。
        log.muted(
          `platform: ${scopeLabel(scope)}上 ${agentId} 的回合被用户中断` +
            `(已产出 ${text.length} 字符)`,
        );
      }
      // ── provider 故障:看得见(2026-10-22 批次)──────────────────────
      //
      // ⚠️ **为什么必须报**:pi 把 429 / 断网 / 5xx 变成一条
      // `stopReason:"error"` 的 assistant 消息(**不抛异常**)⇒ 平台这一侧
      // 原来**什么都不报** —— 甲方看到的是「他答完了,然后就没有然后了」。
      // 这与 2026-10-07 那次「没下文」是同一个形状的沉默。
      //
      // ⚠️ **聊天路径不自动重发用户那条消息**:历史里已经有它,平台不替甲方
      // 重复发言(与「不替模型补话」同一条纪律)。降级成功后请甲方重发一次。
      let providerDegraded = false;
      /** provider 故障但**没人接手** —— 这一轮真的没成。 */
      let providerRejected = false;
      if (turn.providerError != null) {
        const failure = turn.providerError;
        const retries = turn.providerRetries ?? 0;
        // ⚠️ **降级前的 provider 名字要先拓下来**:`degradeProviderFor` 会把
        // 这个角色的条目换成备用的,事后拓就拓成新那个了(那就把「换到哪儿」
        // 说成了「从哪儿换」—— 一个看着正常的错误答案)。
        const fromLabel = currentProviderLabel(agentId);
        // ⚠️ **降级判据只有一处**(`decideFailover`):聊天路径与工作路径共用,
        // 分类判据在 `providerFailure.ts` —— 这里不自己再判「是不是限流」。
        const candidates = failoverCandidatesFor(agentId);
        const decision = decideFailover({
          failure,
          toolCalls: turn.toolCalls.length,
          timedOut: turn.timedOut,
          aborted,
          hasBackup: candidates.length > 0,
          otherTurnRunning: otherTurnRunning(scope, agentId),

          // 归属判断(2026-11-13):quota/auth 只在候选里有「不同凭据」时才降级
          hasDifferentCredential: hasDifferentCredentialOf(candidates, entryForAgent(agentId) ?? undefined),
        });
        const degraded = decision.degrade
          ? degradeProviderFor(agentId, decision.reason, () => otherTurnRunning(scope, agentId))
          : null;
        providerDegraded = degraded !== null;
        if (degraded === null) {
          // 没人接手 ⇒ 这一轮真的没成(排空器那一条路要靠这个不消费事件、
          // 并让「叫醒三次」的预算真被烧掉一次 —— 外部在拒绝时烧掉那个
          // **给人用**的预算才是对的)。
          providerRejected = true;
          // ── ⑥(2026-11-22):上下文超长 = 病在会话,不在供应商 ──────────
          // 换新会话(dispose 精确到这一条),甲方下一次说话自动从库里重放历史。
          // 不刹车(下面那个 if 按 retryable 判,context_overflow 本就不进任何轴)。
          if (failure.kind === "context_overflow") {
            disposeOneSession(
              scope, sessionId, agentId,
              "context overflow(resume-unsafe,下一轮换新会话)",
            );
            log.warn(
              `platform: ${scopeLabel(scope)}上 ${agentId} 的对话回合撞上上下文超长 —— ` +
                `已丢弃这条常驻会话,下一轮从库里重放历史开新会话`,
            );
          }
          // ── 全局刹车(批次 31 建立短轴;2026-11-14 双轴化)──────────
          // 降不了 ⇒ 进退避,暂停自动派发:限流/断网/5xx 走**短轴**(30s→8min,
          // 窗口自己会好);**quota 走长轴**(30min→24h,探测式恢复:额度这类
          // 账户级故障在充值/周期滚动后会恢复,恢复信号 = 探测回合成功 ⇒ 清刹车
          // 全部续跑。2026-11-13 前的「额度等不好」裁决被用户表述推翻)。
          // auth / unknown **任何轴都不进**(配置问题等不好;烧预算 → 升级 →
          // 业务经理向甲方交代才是对的)。episode 第一次 ⇒ 播一条「已暂停」;
          // episode 内延长冷却只记日志(同一条只播一次)。
          // ⚠️ 超时 / 被中断**不算 provider 故障**(那是自己的纪律在管):
          // 不触发刹车(自动重跑卡死行为 / 用户决定,都不是「等一等」能治的)。
          if ((failure.retryable || failure.kind === "quota") && !turn.timedOut && !aborted) {
            const note = noteProviderBrake(brakeKeyOfAgent(agentId), failure.kind, now());
            if (note.episode && projectId !== null) {
              announceProviderBrakePaused(projectId, note.brakedUntilAt, note.axis ?? "short");
              log.warn(
                `platform: provider 刹车启动 —— 自动派发暂停约 ` +
                  `${Math.max(1, Math.round((note.brakedUntilAt - now()) / 1000))}s` +
                  `(${providerFailureLabel(failure.kind)})`,
              );
            } else if (note.episode) {
              log.warn(`platform: provider 刹车启动(无项目上下文,通知无处落)`);
            } else {
              log.muted(
                `platform: provider 刹车延长 —— 退避至 ` +
                  `${new Date(note.brakedUntilAt).toISOString()}(同一段,不重播)`,
              );
            }
          }
        } else if (projectId !== null) {
          announceProviderFailover(
            projectId,
            roleLabelOfAgent(agentId),
            fromLabel,
            `${degraded.provider}/${degraded.modelId}`,
            providerFailureLabel(failure.kind),
          );
        }
        const nextStep =
          degraded !== null
            ? "已换到备用模型,把刚才那句再发一次就行"
            : failure.kind === "context_overflow"
              ? "这段对话太长了 —— 平台已换了一段新的,再发一次就行(历史会自动带过去)"
              : failure.retryable
                ? "稍等一会儿再试,或到「设置」里换一家"
                : "到「设置」里换一家,或检查这一家的额度 / 密钥";
        broadcastProviderError(
          projectId,
          failure,
          retries,
          degraded === null ? null : `${degraded.provider}/${degraded.modelId}`,
          nextStep,
        );
      }
      // 一次没有 provider 故障的回合正常收尾 ⇒ 刹车清零(provider 恢复了;
      // 下一次故障从 30s 重新退避,而不是接着上次的退避序列)。
      // 清零判据 = **成功收尾**(provider 没出错、没超时、没被打断、有答复);
      // 「没报 provider 错但也没干成」的回合不清零 —— 刹车是限流,等它到期。
      if (turn.providerError == null && !turn.timedOut && turn.unanswered == null) {
        // ⚠️ 2026-12-04:**只清这一轮用的那条条目**。一次成功只证明那条恢复了 ——
        // 工程师那条便宜通道通了,不代表强模型那条的额度也回来了。
        clearProviderBrake(brakeKeyOfAgent(agentId));
      }
      if (turn.timedOut) {
        hub.broadcast({
          type: "error", projectId,
          error: { code: "turn_timeout", message: "这一轮超时了,结果可能不完整" },
        });
      }
      // ── 回合收尾的检测(W2-③)────────────────────────────────────
      //
      // **只在这一支**(成功结束、且没被中断)跑。失败 / 被中断的回合**不消费**
      // `dispatch_events`(见 `dispatcher.ts` 的 `if (!aborted && !failed)`),
      // 证据还在、下一轮还会重来 —— 在那一支报警是**误报**。反过来,成功的
      // `report_downstream` 回合结束后那些事件立刻被标成「已交代」,而
      // 「这一回合留没留工作记录」是它们**唯一**的现场。
      if (!aborted) {
        reportUnannouncedTurn(projectId, agentId, messageId, trigger, text, turn.toolCalls);
      }
      // 补话的账在**成功收尾**这一支结清(「成功」与 `clearProviderBrake` 同一条判据)。
      settleSteer(
        !aborted && turn.providerError == null && !turn.timedOut && turn.unanswered == null,
      );
      return {
        aborted, timedOut: turn.timedOut, text, toolCalls: turn.toolCalls,
        openedProjectIds: turn.openedProjectIds,
        // ⚠️ **provider 故障且没人接手 ⇒ 这一轮算失败**:它没能把待办办了,
        // 消费那一支就不该走(证据还在,下一轮重来)。
        failed: providerRejected,
        ...(turn.providerError !== undefined ? { providerError: turn.providerError } : {}),
        ...(providerDegraded ? { failoverApplied: true } : {}),
      };
    } catch (e) {
      // 这一轮没有成功收尾 ⇒ 补进去的话不算「回应过」:账行留着给下一轮,
      // SDK 里残留的半句丢掉(说两遍比晚一轮更坏)。
      settleSteer(false);
      // **中断不是故障。** 把一次「停止」报成 `turn_failed` 会让用户以为出了错,
      // 而他要的只是停下来。两条路径呈现不同,但都要收尾(前端还挂着流式气泡)。
      if (aborted) {
        log.muted(
          `platform: ${scopeLabel(scope)}上 ${agentId} 的回合被用户中断:` +
            `${e instanceof Error ? e.message : String(e)}`,
        );
        hub.emitMessageEnd(projectId, sessionId, messageId);
        hub.emitAgentEnd(projectId, sessionId);
      } else {
        hub.broadcast({
          type: "error", projectId,
          error: {
            code: "turn_failed",
            message: `${agentId}:${e instanceof Error ? e.message : String(e)}`,
          },
        });
        hub.emitAgentEnd(projectId, sessionId);
      }
      return {
        aborted, timedOut: false, text: textBuf.join(""), toolCalls: [],
        openedProjectIds: [], failed: true,
        failureReason: e instanceof Error ? e.message : String(e),
      };
    } finally {
      // 任何出口都算收尾:之后才到的补话一律不再往这条(已经结束的)回合里排。
      turnFinished = true;
      inflight.delete(inflightKey);
      // ── **回合边界的 housekeeping 提交**(设计 §3.1 / §3.4)────────────
      //
      // 放在 `finally` 里是刻意的:**成功 / 失败 / 超时 / 被中断四条路都做** ——
      // 失败也要留现场(7-N)。只挂在成功那一支的话,一个卡到墙钟被 abort 的回合
      // 产出的东西(它可能已经写了代码,只是没来得及收尾)就永远不进版本库,
      // 而屏幕上「这回合超时了」与「它的产出没被提交」长得完全不一样。
      housekeepingCommit(projectId, agentId, outcomeLabel);
      // 角色自己的仓库(040):同一个边界、同一条理由 —— 他刚写进仓库的东西也要
      // 进版本库;里面有 MCP 服务且刚有新提交 ⇒ 换一条会话。之后再把「这一轮
      // 跑完再丢」的会话真丢掉(见 `disposeAgentSessions`)。
      housekeepingOwnRepo(agentId, outcomeLabel, projectId);
      flushDeferredDisposes();
    }
  }

  /**
   * 跑一个工作项(走现成的 `runWorkItem` —— 它自己拼 `composeWorkPrompt`)。
   *
   * 这条路与 `runAgentTurn` 分开是有意的:**工作项的「任务描述」由 BC6 决定,
   * 不由驱动者循环决定**。驱动循环只负责「谁该动、动哪一个」。
   */
  async function runWorkInSession(
    projectId: string,
    agentId: string,
    workId: string,
    trigger: TurnTrigger,
  ): Promise<DrainWorkReport> {
    const before = getWork(db, workId);
    const title = before?.title ?? workId;
    // 自己的仓库(040):有仓库的角色才把路径交给这一轮(见 `runWorkItem` 的 `ownRepoRoot`)。
    const ownRole = ownRepoRootOf(agentId);
    // ── **派发时就建工作目录**(设计 §2)──────────────────────────────
    //
    // `<项目根>/work/<workId>/` 在派发这条工作项时建好,并把**绝对路径**写进任务
    // 提示词(经 `runWorkItem` 的 `workDir`)。在此之前这条通道是空的 —— 模型只能
    // 自己编目录名,而盘上那些名字(`wk_*` / `pj_*_output`)零平台代码支持。
    const workDir = ensureWorkDir(projectId, workId);
    // ⚠️ **内部角色固定走主对话**:工作项执行是**项目级**的,不是某条甲方开的线。
    const got = await getOrCreateSession({
      scope: projectId, agentId, sessionId: mainSessionOf(projectId),
    });
    if (!got.ok) {
      hub.broadcast({
        type: "error", projectId,
        error: { code: got.code, message: `${roleLabelOfAgent(agentId)}:${got.message}` },
      });
      return {
        workId, title, status: before?.status ?? "open",
        aborted: false, timedOut: false, text: "", toolCalls: [],
        failed: true,
        detail: `${got.code}:${got.message}`,
      };
    }
    const session = got.session;
    // **通道 = `internal`(调用点显式声明)**:工作项执行是**内部**流水线,不是
    // 甲方对话。这一条正是 C4 的回归判据 —— 交付对话建出来之后,worker 的产出
    // **不得**落进那场交付的对话里(设计 1 §2.11.6)。
    const sessionId = ensureMainSession(db, projectId, now(), newId);
    const messageId = newId("msg");
    // 执行那条路的说话人是 `agentId`(worker,或派活的角色)—— 不是写死的 bm:
    // 它由 `drainOne` 的 `runWork` 回调按待办把 agent 传进来。`trigger` 同理:
    // 这一支**只**可能由 `execute_work` 待办触发,而那个值仍然是**从 `todo.kind`
    // 传下来的真值**(不是这里写的字面量)—— 见 `dispatcher.ts` 的 `DrainDeps.runWork`。
    hub.emitMessageStart(projectId, sessionId, messageId, "assistant", agentId, trigger);
    const textBuf: string[] = [];
    const thinkBuf: string[] = [];
    let aborted = false;
    /** 回合怎么结束的 —— 见 `runAgentTurn` 同一处(只喂 housekeeping 提交说明)。 */
    let outcomeLabel = "结束";
    // 登记里 `steer` 为 null:执行工作项的回合是内部任务,不往里面补甲方的活
    // (忙时的话照旧排队,由 `answer_client_message` 带回)。
    inflight.set(pooledKey(projectId, sessionId, agentId), {
      trigger: { kind: "todo", todoKind: "execute_work" },
      agentId,
      scope: projectId,
      sessionId,
      steer: null,
      steered: () => 0,
      abort: () => {
        aborted = true;
        void session.abort().catch((err: unknown) => {
          log.error(
            `platform: 中断${channelLabel(projectId)}上 ${agentId} 的执行失败:` +
              `${err instanceof Error ? err.message : String(err)}`,
          );
        });
      },
    });
    try {
      const execution = await runWorkItem({
        session, db, workId,
        // 工作目录的绝对路径 → 任务提示词(设计 §2)。这一条只在宿主这条路上有:
        // 它手里有项目根,`runWorkItem` 自己不知道项目仓在哪。
        workDir,
        // 与 `runAgentTurn` 那两行同一条理由、同一批接线:执行这条路上的回合
        // 同样要落 `turn_usage.session_id` 并把 `usage_recorded` 推给前端。
        // **两条路都要接** —— 只接聊天那条等于没接(与墙钟上界同一条教训,
        // 真机现场那个跑了 16 分钟的 worker 回合走的正是这里)。
        sessionId,
        onUsageRecorded: (row) => hub.emitUsageRecorded(row),
        // 宿主自己的中断(甲方按了停止 / 整个上下文停掉)要传到 `runTurn`:与聊天那条路同一条接线。
        aborted: () => aborted,
        // 自己的仓库的路径(040):**执行这条路才是工程师干活的地方** —— 只接
        // `runAgentTurn` 那条等于没接(第一版就是这么错的:工程师每一轮都读到
        // 「这一轮没有接到仓库路径」,而聊天 / 评审那条路是好的)。
        ...(ownRole !== null ? { ownRepoRoot: agentWorkspaceRoot(workspaceRootOf(), ownRole) } : {}),
        ...(opts.turnTimeoutMs !== undefined ? { timeoutMs: opts.turnTimeoutMs } : {}),
        // 同一根线也要接在**执行**这条路上:worker 卡在 curl 文档 16 分钟那次
        // 真机现场走的正是这里,只接 `runAgentTurn` 等于没接。
        // 同一根线也要接在**执行**这条路上:worker 卡在 curl 文档 16 分钟那次
        // 真机现场走的正是这里,只接 `runAgentTurn` 等于没接。看门狗同理。
        ...turnLimits(opts),
        // 让 worker 这一回合也流式上屏 —— 否则它在界面上是一段没有反应的等待
        onEvent: (ev) => {
          bridge(ev, projectId, sessionId, messageId, agentId, hub, textBuf, thinkBuf);
        },
      });
      // ⚠️ **这里刻意不读 `execution.producedArtifacts`**(B3 的裁决:它是**报告**,
      // 不是**触发**。完整的证据链在那个字段的注释里,判据的机器形式在
      // `tests/platform/b3-produced-artifacts.test.ts`)。
      //
      // 一句话:产出边只有 `board_write` 会写,而它本就在门铃清单里 —— 本回合的门铃
      // **已经响过**;而 `drainProject` 每一回合都重新查库(`collectTodos` 的输入里
      // 根本没有工件),所以拿它当布尔再敲一次铃查到的是同一份待办。要「被工件推动」,
      // 加的是 `RULES` 的纯查询判据,不是这里的一个布尔。
      const text = execution.turn.text.trim() !== ""
        ? execution.turn.text
        : textBuf.join("");
      if (text.trim() !== "") {
        appendSessionMessage(db, {
          id: newId("m"), sessionId, agentId, kind: "assistant",
          content: text, createdAt: now(),
          // **封套:回合 + 触发维度**(W3-①)。执行这一条路(worker / 质检 /
          // 整合)今天全都是 `todo` 触发的 —— 正文是组织内部在动,不该进对话页;
          // 但它**照实落库**,而不是在这里写死:判据留在读侧一处
          // (`messageOriginOf` + `channelOf`),将来多一条触发维度时不用改这里。
          // ⚠️ `todoKind` 同样落(migration 022),否则读面分不清是哪一类待办 ——
          // 分不清就一律按「内部」处理,那对业务经理的 `close_project` 之类是对的,
          // 但对将来任何「这一类要对甲方说」的待办都是错的。
          originSource: "turn", triggerKind: trigger.kind,
          todoKind: trigger.kind === "todo" ? trigger.todoKind : null,
        });
      }
      hub.emitMessageEnd(projectId, sessionId, messageId);
      hub.emitAgentEnd(projectId, sessionId);
      if (execution.work.status !== before?.status) {
        hub.emitWorkChanged(projectId, workId, execution.work.status);
      }
      if (execution.turn.timedOut) {
        hub.broadcast({
          type: "error", projectId,
          error: { code: "turn_timeout", message: `工作项 ${workId} 的回合超时收尾` },
        });
      }
      // ── provider 故障:看得见 + 降级 / 终态(2026-10-22 批次)─────────
      //
      // ⚠️ **为什么工作路径比聊天路径更重**:聊天回合失败只是甲方没等到一句话;
      // 工作回合失败是一条**没有产出**的工作项 —— 而「没有产出」这件事
      // 在库里看不出来(工作项还挂在 `in_progress` 上,排空器会再叫醒它,
      // 于是它一直装忙)。所以这一支必须给出**终态**或**降级**,
      // 不能什么都不做。
      let providerDegraded = false;
      /** 降不了 ⇒ 平台把工作项记成了终态(failed)。 */
      let providerMarkedFailed = false;
      /** 刹车路径(批次 31):可重试 + 零工具调用 + 降不了 ⇒ 不记 failed,进退避。 */
      let providerBrakePaused = false;
      /** ⑥:上下文超长 ⇒ 换新会话重试(不记 failed、不重置预算,见报告字段)。 */
      let providerSessionReset = false;
      if (execution.turn.providerError != null) {
        const failure = execution.turn.providerError;
        const retries = execution.turn.providerRetries ?? 0;
        const fromLabel = currentProviderLabel(agentId);
        // ⚠️ **降级判据只有一处**(`decideFailover`):聊天路径与工作路径共用。
        // 分类判据在 `providerFailure.ts` —— 这里不自己再判「是不是限流」。
        const candidates = failoverCandidatesFor(agentId);
        const decision = decideFailover({
          failure,
          toolCalls: execution.turn.toolCalls.length,
          timedOut: execution.turn.timedOut,
          aborted,
          hasBackup: candidates.length > 0,
          otherTurnRunning: otherTurnRunning(projectId, agentId),

          // 归属判断(2026-11-13):quota/auth 只在候选里有「不同凭据」时才降级
          hasDifferentCredential: hasDifferentCredentialOf(candidates, entryForAgent(agentId) ?? undefined),
        });
        const degraded = decision.degrade
          ? degradeProviderFor(agentId, decision.reason, () => otherTurnRunning(projectId, agentId))
          : null;
        if (degraded !== null) {
          providerDegraded = true;
          announceProviderFailover(
            projectId,
            roleLabelOfAgent(agentId),
            fromLabel,
            `${degraded.provider}/${degraded.modelId}`,
            providerFailureLabel(failure.kind),
          );
          broadcastProviderError(
            projectId, failure, retries,
            `${degraded.provider}/${degraded.modelId}`,
            "已换到备用模型,这件活会自动重派",
          );
        } else if (failure.kind === "context_overflow") {
          // ── ⑥(2026-11-22):上下文超长 —— 病在会话,不在供应商 ──────────
          //
          // 换家没用(分类器因此 `retryable:false`)、等也没用(窗口不会变大)。
          // 处置 = **换新会话**:dispose 这条 `(项目, 线, 角色)` 的常驻会话,
          // 下一次派发 `getOrCreateSession` 会重建,新会话从库里重放历史
          // (2026-10-07 那套)。工作项**不记 failed**(仍在 `board.runnable`,
          // 下一次 tick 自动重派),**不重置预算**(重试买的是新会话;若历史
          // 本身就超限,新会话一样撞 —— 三次之后升级换人,预算正是那道闸)。
          providerSessionReset = true;
          disposeOneSession(
            projectId, sessionId, agentId,
            "context overflow(resume-unsafe,下一次派发换新会话)",
          );
          log.warn(
            `platform: 工作项 ${workId}「${execution.work.title}」的回合撞上上下文超长 —— ` +
              `已丢弃这条常驻会话,活儿原封不动等下一次派发(新会话重放历史;` +
              `连续 3 次会升级换人)`,
          );
          broadcastProviderError(
            projectId, failure, retries, null,
            "这段会话太长了 —— 平台已换了一段新的重试;历史本身超限的话,三次之后会升级处置",
          );
        } else if (
          (failure.retryable || failure.kind === "quota") &&
          execution.turn.toolCalls.length === 0 &&
          !execution.turn.timedOut &&
          !aborted
        ) {
          // ── 刹车路径(批次 31):可重试 + 零工具调用 + 降不了 ──────────
          //
          // 零工具调用 = 本回合没有副作用 ⇒ **自动重跑是安全的**(与「降级只
          // 发生在本回合没干过活时」同一条纪律,这里把它的结论接到「不降级」
          // 的那一侧);而 provider 是限流/断网类故障 ⇒ 立刻重跑只是把同一个
          // 限流窗口再打一遍。所以:**不记 failed**(工作项留在 `in_progress`,
          // 仍在 `board.runnable` 里)、进全局退避、dispatcher 据此把尝试预算
          // 归零,刹车到期后定时器自动重派。
          //
          // ⚠️ 有工具调用 ⇒ 仍走下面的终态分支(副作用后重跑不安全,不许放宽);
          // auth ⇒ 同样走终态(配置问题,等不好);quota(零工具调用)⇒ 长轴刹车。
          providerBrakePaused = true;
          const note = noteProviderBrake(brakeKeyOfAgent(agentId), failure.kind, now());
          if (note.episode) {
            announceProviderBrakePaused(projectId, note.brakedUntilAt, note.axis ?? "short");
          } else {
            log.muted(
              `platform: provider 刹车延长 —— 退避至 ` +
                `${new Date(note.brakedUntilAt).toISOString()}(同一段,不重播)`,
            );
          }
          const waitSeconds = Math.max(1, Math.round((note.brakedUntilAt - now()) / 1000));
          log.warn(
            `platform: 工作项 ${workId}「${execution.work.title}」被 provider 拒绝` +
              `(${providerFailureLabel(failure.kind)}) —— 零工具调用,不记 failed;` +
              `自动派发暂停约 ${waitSeconds}s 后自动重试`,
          );
          broadcastProviderError(
            projectId, failure, retries, null,
            `自动派工已暂停,约 ${waitSeconds} 秒后自动重试,不用你管`,
          );
        } else {
          // ── 降不了 ⇒ 终态 ─────────────────────────────────────────
          // 判据照抄 `execution.ts` 的 `disposeTimeout`:已是终态
          // (done/cancelled/failed)或 `blocked` 的**不覆盖** ——
          // 那两种状态各有自己的现场,覆盖掉就是把一个已知状态说成另一个。
          const w = getWork(db, workId);
          let markedFailed = false;
          if (w !== null && !isTerminalWorkStatus(w.status) && w.status !== "blocked") {
            const r = updateWorkStatus(db, workId, "failed", now());
            // ⚠️ **「写了一条 work_failed 事件」这句话只有在真的写了时才成立。**
            // `updateWorkStatus` 有两种「没写」:①迁移不合法(根本没改);
            // ②事件 kind 没在 schema 里开(进了 `deferred`)。旧写法把返回值
            // 丢掉,于是日志**每次**都断言「并写一条 work_failed 事件」——
            // 那是一条**自信的假话**(它说业务经理会知道,而业务经理不会)。
            if (!r.ok) {
              log.warn(
                `platform: 工作项 ${workId}「${w.title}」的回合被 provider 拒绝` +
                  `(${providerFailureLabel(failure.kind)}) —— **没能**记成 failed` +
                  `(${r.reason}):${r.message}`,
              );
            } else {
              markedFailed = r.changed;
              providerMarkedFailed = markedFailed;
              if (r.deferred.length > 0) {
                log.warn(
                  `platform: 工作项 ${workId}「${w.title}」的回合被 provider 拒绝` +
                    `(${providerFailureLabel(failure.kind)}) —— 记为 failed:不再自动重跑。` +
                    `⚠️ 但 work_failed 事件**没写出来**` +
                    `(${r.deferred.map((d) => d.kind).join(",")}) —— 业务经理不会自动知道这条活死了`,
                );
              } else {
                log.warn(
                  `platform: 工作项 ${workId}「${w.title}」的回合被 provider 拒绝` +
                    `(${providerFailureLabel(failure.kind)}) —— 记为 failed:不再自动重跑,` +
                    `并写了一条 work_failed 事件让业务经理向甲方交代`,
                );
              }
            }
          }
          if (markedFailed) hub.emitWorkChanged(projectId, workId, "failed");
          broadcastProviderError(
            projectId, failure, retries, null,
            failure.retryable
              ? "可以稍后让它重试,或到「设置」里换一家"
              : "到「设置」里换一家,或检查额度 / 密钥",
          );
        }
      }
      // 一次没有 provider 故障的回合正常收尾 ⇒ 刹车清零(provider 恢复了)。
      // 清零判据 = **真跑过模型且没故障**(refused 根本没调模型;timed_out
      // 不是 provider 故障,也不是成功 —— 都不该解除刹车)。
      if (
        execution.turn.providerError == null && !execution.turn.timedOut &&
        execution.outcome !== "refused" && execution.outcome !== "timed_out"
      ) {
        // 同上:只清这一轮用的那条条目(2026-12-04)。
        clearProviderBrake(brakeKeyOfAgent(agentId));
      }
      // ── 拒绝执行 ≠ 成功(2026-10-05 补)────────────────────────────
      //
      // `runWorkItem` 的 `checkRunnable` 会拒绝三类工作项(已是终态 / 负责人不存在 /
      // 负责人不是 worker),那时它**没调模型**、返回 `outcome: "refused"`。
      // 这个返回值此前被整段忽略 ⇒ 一个什么都没做的派发被 dispatcher 当成
      // **成功**(`failed` 缺席),于是:①它的空转被记进「N 个回合」;②`!aborted &&
      // !failed` 那一支会替它走平台记账(今天 `execute_work` 恰好没有记账动作,
      // 但那是「今天恰好」)。现在如实报 `failed` + `refused`,理由一起带出去。
      const refused = execution.outcome === "refused";
      outcomeLabel = refused
        ? "被拒绝执行"
        : aborted
          ? "被中断"
          : execution.turn.timedOut
            ? "超时"
            : execution.turn.finishedBy !== undefined
              // 活干完即停(2026-11-28):既不是超时也不是中断 —— 是「事办完了,平台不再花钱」
              ? "干完即停"
              : "结束";
      return {
        workId,
        title: execution.work.title,
        status:
          providerDegraded || providerMarkedFailed
            ? (getWork(db, workId)?.status ?? execution.work.status)
            : execution.work.status,
        aborted,
        timedOut: execution.turn.timedOut,
        text,
        toolCalls: execution.turn.toolCalls,
        failed: refused,
        ...(refused ? { refused: true } : {}),
        ...(refused
          ? { detail: execution.refusalReason ?? `工作项 ${workId} 被拒绝执行` }
          : {}),
        // ⚠️ **降级成功这一轮不算失败**:有人接手了(备用 provider)。
        // dispatcher 见到它会重置这条待办的尝试预算 —— provider 故障不该烧掉
        // 「叫醒 3 次」那个**给人用**的限流。
        ...(providerDegraded ? { failoverApplied: true } : {}),
        // ⚠️ **刹车这一轮也不算失败**:工作项留在 in_progress(仍在
        // `board.runnable` 里),dispatcher 见到它同样重置尝试预算 ——
        // 刹车到期后定时器自动重派,不需要任何人动手。
        ...(providerBrakePaused ? { brakePaused: true } : {}),
        ...(providerSessionReset ? { sessionReset: true } : {}),
      };
    } catch (e) {
      outcomeLabel = aborted ? "被中断" : "失败";
      hub.broadcast({
        type: "error", projectId,
        error: {
          code: "work_failed",
          message: `执行 ${workId} 时抛错:${e instanceof Error ? e.message : String(e)}`,
        },
      });
      hub.emitMessageEnd(projectId, sessionId, messageId);
      hub.emitAgentEnd(projectId, sessionId);
      return {
        workId, title, status: getWork(db, workId)?.status ?? before?.status ?? "open",
        aborted, timedOut: false, text: textBuf.join(""), toolCalls: [],
        failed: true,
        detail: e instanceof Error ? e.message : String(e),
      };
    } finally {
      inflight.delete(pooledKey(projectId, sessionId, agentId));
      // 执行那条路**同样**在回合边界提交(与 `runAgentTurn` 的 finally 同一条理由:
      // 成功 / 失败 / 超时 / 被拒绝四条路都做)。worker 写的代码正是这里进的仓 ——
      // 设计 §3.1 的「agent 交代码,平台交其余」两半都由它收尾。
      housekeepingCommit(projectId, agentId, outcomeLabel);
      // 自己的仓库(040):与 `runAgentTurn` 的 finally 同一处收尾。
      housekeepingOwnRepo(agentId, outcomeLabel, projectId);
      flushDeferredDisposes();
    }
  }

  // ── 排空器接线(判定在 runtime/dispatcher.ts)─────────────────
  //
  // 这里**只有接线**:两个触发点(门铃 / 定时器)都不携带状态,判定与排空
  // 全在 `drainProject`。宿主**不再持有任何跨排空的状态** —— 批次 20 的
  // `stallStore` 与 `cascadeStates` 整块消失:它们要挡的两件事(「同一个待办
  // 被反复叫醒」与「撞上界时下游结果不丢」)现在分别由库里的尝试预算
  // (`dispatch_attempts`)与 outbox(`dispatch_events`)承担。
  //
  // ── 并发模型(D1–D3):**并行只在项目之间** ──────────────────────
  //
  //   ① `drainingProjects`(每项目一个闩)—— 取代原先后宿主级的 `draining`。
  //      原来那个闩的唯一理由是防**叠**:「一次排空可能比定时器间隔还长,
  //      不加闩就会叠起来跑(而每一层都在花 token)」。而「叠」这件事的判据是
  //      **(项目, 排空)** 而不是 **(排空)**:同一个项目叠起来才会重复花 token
  //      (`drainOne` 的让路判据 + 忙闩也挡着那一半),不同项目叠起来恰恰是
  //      这次要的效果。
  //      宿主级闩还有一个它自己看不见的副作用:它把「全局同时只有一个项目在跑」
  //      变成了事实上的第二道上界 —— 拆它的时候必须同时把上界**显式**建出来,
  //      那就是 ②。
  //   ② `projectSlots`(全局信号量,上限 `maxConcurrentProjects`,默认 3)——
  //      唯一限制「全局同时在烧多少 token」的东西(**硬上界**,见 ServeOptions)。
  //   ③ `nudgedProjects`(每项目一个打点)—— 取代原先后宿主级的 `nudgedWhileBusy`。
  //
  // ⚠️ 形状上为什么不选「外层留一个 pass 闩 + pass 内并行」:那样**做不到 D3**。
  //    pass 内并行意味着所有项目要在一个 barrier 处汇合,于是「A 排空期间 B 敲门」
  //    只能等 A 那一整次排空跑完才被处理 —— 而 A 的一次排空可以跑几分钟
  //    (真机现场:一个 worker 回合 16 分钟)。要「B 立刻被处理」,B 的排空就必须
  //    是**独立的一条循环**,只受 ② 的上界约束,不等别人。
  //    代价是「两趟 pass 会重复扫一遍项目列表」—— 那不是 token,是几条 SQL:
  //    没有待办的项目在 `drainProject` 里查一次就退,一个回合都不跑。
  //
  // ⚠️⚠️ **项目内部现在真的会并发**(用户找业务经理 ⊥ 排空叫醒 worker / 质检 /
  //    项目经理)—— 忙闩的键从「项目」改成「`(项目, agent)`」之后,这一条从
  //    「不可达」变成「可达」。R1 读出来过两条雷,两条都已处置:
  //
  //    (a) `getOrCreateSession` 是 **check-then-act**(`sessions.get` →
  //        `await createPlatformSession` → `sessions.set`)⇒ 同一个
  //        `(上下文, agent)` 并发进入,两边都读到 `undefined`,于是建出**两条**
  //        会话,后一次 `set` 覆盖前一条;而被覆盖的那条**永远不会被
  //        `disposeSessionsFor` 回收** —— 泄漏一条带订阅的常驻会话。
  //        ✅ **由忙闩本身关掉**:`(上下文, agent)` 的闩在**建会话之前**占用、
  //        在回合收尾之后释放,而两条路(`handleUserMessage` 的同步占用 /
  //        排空的 `withTurnLatch`)都必须先拿到它 ⇒ 同一个键的两个
  //        `getOrCreateSession` 在结构上不可能同时在飞。
  //        **键与池子的键同粒度才是这条性质的来源**(按项目记的闩挡不住
  //        「同项目两个角色各自建会话」—— 那两条本来就该并发)。
  //    (b) `inflight` 的键原来是 `projectId | null`,**不是** `(projectId, agentId)`:
  //        同一个项目里两个角色并发时,后者的中断登记覆盖前者 ⇒ 用户的
  //        「中断」只到得了最后一个回合。
  //        ✅ 已改键(`pooledKey`),`onInterrupt` 也随之改成「停掉这个上下文里
  //        正在跑的**每一个**」(协议里只有 projectId,见那里的注视)。
  //
  //    下面这三条宿主级结构与它们无关(不要顺手一起改):
  //    `drainingProjects` / `nudgedProjects` / `projectSlots` 管的是**排空之间**
  //    的重叠与全局上界,不是「一个回合」。排空**内部**仍然是逐回合串行的
  //    (`drainProject` 一条一条 await),所以「一个项目里同时跑的排空回合数」
  //    永远是 0 或 1。

  /**
   * 合并唤醒的两个旋钮 —— **同一份**给排空(下面的 `drainProject`)与读面
   * (`GET /api/projects/:id/live`)用。
   *
   * 为什么必须共用:读面要如实回答「排空器**现在**会不会叫醒它」,而那个答案
   * 依赖这两个阈值。各写一份的后果是具体的 —— 用户用 `--report-batch-size 10`
   * 起了服务,页面却按缺省的 3 条显示「它现在就该跑」,于是界面开始**自信地
   * 说一个排空器不会做的动作**。
   *
   * 仍然**不给默认值**:缺省在 `collectTodos` 里(`DEFAULT_REPORT_BATCH_SIZE` /
   * `DEFAULT_REPORT_MAX_DELAY_MS`),两处各写一份迟早会漂。
   */
  const collectOptions: LiveCollectOptions = {
    ...(opts.reportBatchSize !== undefined ? { reportBatchSize: opts.reportBatchSize } : {}),
    ...(opts.reportMaxDelayMs !== undefined ? { reportMaxDelayMs: opts.reportMaxDelayMs } : {}),
  };

  /**
   * 排空兜底周期。**算一次,两处用**(建定时器 + 读面报它的 `intervalMs`)——
   * 各写一遍的话,改了命令行参数之后页面显示的还是缺省的 10s。
   */
  const dispatchIntervalMs = opts.dispatchIntervalMs ?? DEFAULT_DISPATCH_INTERVAL_MS;

  /** 每个项目一个排空闩:**同一个项目**的排空永不重叠(不同项目互不阻塞)。 */
  const drainingProjects = new Set<string>();
  /** 每个项目一个打点:排空期间有人敲过门 → 那一趟跑完再查一遍。 */
  const nudgedProjects = new Set<string>();
  /** 全局并发上限(硬上界,见 ServeOptions.maxConcurrentProjects)。 */
  const projectSlots = createSemaphore(
    Math.max(1, opts.maxConcurrentProjects ?? DEFAULT_MAX_CONCURRENT_PROJECTS),
  );

  /**
   * 门铃:状态迁移后敲一下。**不携带任何状态**,只说「现在去查一下」。
   *
   * `projectId` 给了就只排那一个;不给 = **扫全部活跃项目**。
   * 无参那条路今天只有**一个**调用点(见 `handleUserMessage` 末尾):项目内也能
   * 用 `project.open` 立起**别的**项目,那是唯一「一次状态迁移影响到别的项目」的
   * 场合 —— 旧实现(门铃一律扫全部)会顺手把新项目捡起来,按项目敲之后要显式补。
   * 定时器那条路不走这里,它自己调 `drainAll("timer")`。
   *
   * **按项目敲是要紧的**:宿主级那个单一打点(`nudgedWhileBusy`)会让
   * 「A 排空期间 B 敲门」被吞掉 —— 不是因为它记不住,而是因为「故意停下
   * (`max_rounds` / 预算用尽)就不再重跑」这条防叠判据原来是**全局**的:
   * 只要任何一个项目故意停下,B 的敲门就一起被丢掉(B 要等下一个 10s tick)。
   * 现在这条判据随项目走,一个项目停它的,B 照跑。
   */
  function nudge(projectId?: string): void {
    const run =
      projectId !== undefined
        ? drainProjectLoop(projectId)
        : drainAll("nudge");
    void run.catch((err: unknown) => {
      log.error(`platform: 排空失败 —— ${err instanceof Error ? err.message : String(err)}`);
    });
  }

  /**
   * **一个项目**的排空循环:拿到许可 → 查到没有待办为止 → 期间被敲过门再来一遍。
   *
   * 幂等:同一个项目已有排空者在跑时只记一次打点,不排第二条(那才是「叠」)。
   * 已停下(**故意**撞上界 / 预算用尽)的项目**不因门铃重跑** —— 该等下一次
   * 定时器,那是它存在的理由(兜底),而不是把上界让给门铃。这条判据是**按项目**
   * 的(D3 的洞正是它原来为全局)。
   */
  function drainProjectLoop(projectId: string): Promise<DrainResult | null> {
    if (drainingProjects.has(projectId)) {
      nudgedProjects.add(projectId);
      return Promise.resolve(null);
    }
    drainingProjects.add(projectId);
    return runProjectDrain(projectId).finally(() => {
      drainingProjects.delete(projectId);
      // ⚠️ **这里刻意不删 `nudgedProjects` 里的这一项。** 它看起来像一次漏掉的
      // 清理,删了就会重新造出 D3 的洞:门铃可能恰好在「循环判完条件、闩还没放开」
      // 的那个缝里响,而它记下的正是这一项 —— 删掉 = 那次敲门被吞。留着是安全的:
      // 下一次进这个循环的第一件事就是清它。
    });
  }

  async function runProjectDrain(projectId: string): Promise<DrainResult | null> {
    // 许可在**循环外**拿一次:这一整个项目在这段时间里都在烧 token,中途放掉
    // 会让第 4 个项目插进来,而上界就不再是上界。
    const release = await projectSlots.acquire();
    try {
      let last: DrainResult | null = null;
      let deliberateStop = false;
      do {
        // 先清打点再查库:这一趟之后**新**响的门铃才会让循环再跑一遍。
        nudgedProjects.delete(projectId);
        last = await drainOne(projectId);
        if (last !== null && (last.stopReason === "max_rounds" || last.stopReason === "no_progress")) {
          deliberateStop = true;
        }
      } while (!deliberateStop && nudgedProjects.has(projectId));
      return last;
    } finally {
      release();
    }
  }

  /**
   * 扫一遍**全部活跃项目**(定时器兜底,以及判不出来源的门铃)。
   *
   * `source` 只用于**留痕**(门铃 / 定时器)—— 两个触发点的行为完全一样,
   * 判定与排空都不因它改变。没有这一行,事后就无法回答「这一步是谁触发的」,
   * 而「哪条路径在工作」正是这次重构最需要能看见的事(7-N:见不到的现场等于没有现场)。
   *
   * ⚠️ **一条待办都没跑的时候不打日志。** 定时器是 10 秒一次,而绝大多数 tick
   * 都是「没有待办」—— 每次都打一行「排空开始/结束」会在几小时里刷满日志,
   * 把真正有信息量的行淹掉(与超时扫描「只在集合变化时广播」同一条理由)。
   * 有回合数才留痕:`排空收尾(触发=… · N 回合 · 路径 …)`。
   *
   * **它 await 自己启动的那些循环** —— `startFixedDelay` 靠这个保住
   * 「上一轮跑完再等 10s」的语义(它自己也 await `run()`)。已经在跑的
   * (门铃先起的)项目返回 `null`,不由这一趟负责。
   */
  async function drainAll(source: "nudge" | "timer"): Promise<void> {
    const ids = listProjects(db, "active").map((p) => p.id);
    // 一个项目炸了不该拖停这一趟的其它项目 —— 逐项收口,并且**响亮**(7-N)。
    const results = await Promise.all(
      ids.map(async (id) => {
        try {
          return await drainProjectLoop(id);
        } catch (err) {
          log.error(
            `platform: 项目 ${id} 排空失败 —— ${err instanceof Error ? err.message : String(err)}`,
          );
          return null;
        }
      }),
    );
    const ran = results.filter((r): r is DrainResult => r !== null);
    const rounds = ran.reduce((n, r) => n + r.rounds, 0);
    const path = ran.flatMap((r) => r.visited.map((v) => v.agentId));
    if (rounds > 0) {
      log.muted(
        `platform: 排空收尾(触发=${source} · ${ids.length} 个项目 · ${rounds} 回合` +
          (path.length > 0 ? ` · 路径 ${path.join("→")}` : "") +
          ")",
      );
    }
    // ── 没挂项目的对话里排下的话(批 3,2026-12-05)────────────────────
    //
    // 上面那一趟按项目查待办;没挂项目的对话没有项目,排空器看不见它 —— 多扫这一条:
    // 哪些这样的对话里还有「自动续跑还该带」的话(`openConversationsWithQueued`:没处置、
    // 预算没满、没归档)。用户那一轮结束时宿主已经敲过一次,这里是**兜底**:重启之后、
    // 门铃丢了、或者上一趟撞上刹车 / 轮数上界 —— 冷却一过自然接上,不需要人来重启。
    const openQueued = openConversationsWithQueued(db, queuedMaxAttempts());
    await Promise.all(openQueued.map((id) =>
      continueOpenConversation(id).catch((err: unknown) => {
        log.error(`platform: 对话 ${id} 的续跑失败 —— ${err instanceof Error ? err.message : String(err)}`);
      }),
    ));
  }

  /**
   * 排空一个项目。返回它的结果(`null` = 因为甲方正在跟业务经理说话而让开)。
   *
   * ── 闩的粒度(这次改的就是它)──────────────────────────────────
   *
   * 旧写法在**整趟排空**期间占着 `hub.setBusy(projectId)`,于是一次级联
   * (真机 18 分钟、最多 8 个回合)里甲方**发不出话** —— 而排空跑的常常是
   * worker / 质检 / 项目经理,与他要找的业务经理**不是同一条会话**。
   *
   * 现在:① 这里只做一次**让路判据**(甲方正在跟业务经理说话 ⇒ 这一趟让开,
   * 他那边回合结束时会自己敲门);② 每个回合由 `withTurnLatch` **单独**占用
   * 它自己那个角色的会话(排空里不同回合是不同 agent)。
   * `maxConcurrentProjects` 信号量是**另一层**(全局上界),一点都不动。
   */
  async function drainOne(projectId: string): Promise<DrainResult | null> {
    // **重入闩的一半**:甲方正与业务经理对话时,排空让开(那条路结束时会自己
    // 敲门)。判据是**那个角色**,不是整个项目 —— 项目里 worker 在跑不该挡住
    // 甲方找业务经理,反过来也一样。另一半是 `drainingProjects`(按项目)。
    const talker = clientFacingAgentId(db);
    if (talker !== null && hub.isBusy(projectId, talker)) {
      log.muted(`platform: ${channelLabel(projectId)}的业务经理正在跟甲方说话,跳过本次排空`);
      return null;
    }
    // ── 熔断扫描(⑤,038,2026-11-22)────────────────────────────────
    //
    // 预算烧穿的 pending 唤醒不许变僵尸:自动 `cancelled` + 落一条 `⚠️ 定时`
    // 系统消息(multica 的 autopilot 高失败率自动暂停同款)。放在**宿主**这一侧
    // 而不是规则的 `if` 里 —— 规则是纯查询(§11.3 的结构保证),写库的活归宿主。
    // 幂等:cancelled 是终态,扫过就不再命中;**每趟排空前扫一遍**的成本是
    // 一条 SQL(它是 `wakeup_due` 那条待办不再产出的对称面)。
    for (const w of cancelExhaustedWakeups(db, projectId)) {
      log.warn(
        `platform:${channelLabel(projectId)}的定时唤醒 ${w.id} 连续叫不醒(尝试预算到顶)` +
          `—— 已自动取消:${w.note}`,
      );
      // ⚠️ 首行前缀 `⚠️ 定时`:与 `⚠️ 供应商` / `⚠️ 工作区` 同族 —— 前端
      // `platformNotices.ts` 按首行前缀分类,不认识的前缀落「记录」桶,如实渲染。
      const sessionId = ensureMainSession(db, projectId, now(), newId);
      appendSessionMessage(db, {
        id: newId("m"),
        sessionId,
        agentId: null,
        kind: "system",
        content:
          `⚠️ 定时:唤醒已自动取消 —— ${w.id}(「${w.note}」)连续叫醒到尝试预算上限` +
          `仍没有跑成一轮,平台不再重复点火(多半是 provider 或上下文的问题)。` +
          `需要的话让业务经理重排一个。`,
        createdAt: now(),
        // 平台通知不属于任何封套(与 `announceProviderFailover` 同)。
        originSource: null, triggerKind: null,
      });
    }
    // ── 熔断扫描(职责,039,2026-11-27)──────────────────────────────
    //
    // 职责是**没人盯着也会自己跑**的东西:预算烧穿之后如果只是「不再叫醒」,甲方
    // 不会知道它停了 —— 他设了它,就是为了不必盯着。所以两种处置都**主动播报**,
    // 其中「暂停」再弹一张桌面通知(它需要甲方去设置页恢复;「收掉一轮」不需要
    // 他做什么,下一轮照常开工,所以只落系统消息)。
    for (const s of settleExhaustedDuty(db, projectId, now())) {
      const dutySession = ensureMainSession(db, projectId, now(), newId);
      if (s.kind === "paused") {
        log.warn(
          `platform:${channelLabel(projectId)}的职责「${s.duty.name}」连续到点没能开工` +
            "(尝试预算到顶)—— 已自动暂停",
        );
        appendSessionMessage(db, {
          id: newId("m"),
          sessionId: dutySession,
          agentId: null,
          kind: "system",
          content:
            `⚠️ 职责:「${s.duty.name}」已自动暂停 —— 连续三次到点,业务经理都没能开工` +
            `(多半是供应商、上下文或提示词的问题,不是职责本身)。平台不再重复叫它;` +
            `到设置页启用可以恢复,下一次开工会重新排定。`,
          createdAt: now(),
          originSource: null, triggerKind: null,
        });
        notifyDesktop(`duty-paused:${s.duty.id}`, "三生 · 一条职责已自动暂停",
          `「${s.duty.name}」连续三次到点没能开工,平台不再重复叫它;到设置页启用可以恢复`,
          (l) => log.muted(l));
      } else {
        log.warn(
          `platform:${channelLabel(projectId)}的职责「${s.duty.name}」这一轮(${s.run.id})` +
            "连续没能收工(尝试预算到顶)—— 已由平台收掉",
        );
        appendSessionMessage(db, {
          id: newId("m"),
          sessionId: dutySession,
          agentId: null,
          kind: "system",
          content:
            `⚠️ 职责:「${s.duty.name}」的这一轮(${s.run.id})没能收工 —— 平台连续三次叫业务经理` +
            `来收工都没成,这一轮由平台收掉,没有自省。职责没有停:下一轮到点照常开工。`,
          createdAt: now(),
          originSource: null, triggerKind: null,
        });
      }
    }
    /** 这一轮排空被用户中断过 —— 传进 dispatcher 让它立刻停 */
    let cancelled = false;
    // ── 飞书那一环(041,2026-11-29):先探一下通不通 ───────────────────
    //
    // 只在「开关开着、而且这个项目有文档交付物等着放到飞书」时才探:别的项目、
    // 别的时刻一次飞书调用都不发。探不通 ⇒ 这一轮不产出发布待办、交付规则拦住
    // 没放到飞书的文档(都在 `collectTodos` 那一侧读这个门),并**只播一次**通知 ——
    // 退避到期自动再探,探通即续,不需要人来重启。
    const feishuDocs = booted.deps.feishuDocs;
    if (feishuDocs !== undefined && feishuDocs.policy().requirePublish) {
      const waiting = unpublishedDocCount(db, projectId);
      if (waiting > 0) {
        const h = await feishuDocs.probe();
        if (h.state === "unavailable") announceFeishuBlocked(projectId, h);
      }
    }
    // ⚠️ 这里**没有** `hub.setBusy(projectId, …)`,也**没有** `inflight.delete(projectId)`:
    // 整趟排空不再占闩(每个回合的闩由 `withTurnLatch` 自己持/放),而 `inflight`
    // 按 `(上下文, agent)` 记 —— 在上下文这一层删会抹掉别的角色的登记。
    const result = await drainProject({
      db,
      projectId,
      now,
      log: (l) => log.muted(l),
      ...(opts.maxCascadeRounds !== undefined ? { maxRounds: opts.maxCascadeRounds } : {}),
      // 合并唤醒的两个旋钮。**与读面共用同一份 `collectOptions` 对象** ——
      // 各写一份的后果见那里的注释(界面会按缺省阈值说一个排空器不会做的动作)。
      // 也仍然**不给默认值**:缺省在 `collectTodos` 里
      // (`DEFAULT_REPORT_BATCH_SIZE` / `DEFAULT_REPORT_MAX_DELAY_MS`)。
      ...collectOptions,
      isCancelled: () => cancelled,
      // provider 刹车(批次 31 建立;2026-12-04 按**条目**分桶):这个 agent 要用的
      // 那条条目在退避期 ⇒ dispatcher 跳过它的待办(不 bumpAttempt),别的条目照常跑。
      // 定时器 10s 后自然再来,恢复不需要新定时器。
      entryBraked: (agentId) => providerBrakeIsBraked(brakeKeyOfAgent(agentId), now()),
      // 飞书那一环(041):门每一轮现问;「不通」由端口在发布撞墙时自己标记。
      ...(feishuDocs !== undefined
        ? {
            feishu: {
              gate: () => {
                const p = feishuDocs.policy();
                return { required: p.requirePublish, ready: feishuDocs.health().state === "ready" };
              },
              unavailable: () => feishuDocs.health().state === "unavailable",
            },
            // 发布那一轮的任务正文要扫「项目仓里更像成稿的 Markdown」。
            projectRoot: projectRoot(projectId),
          }
        : {}),
      // 043:交付时给甲方发一条飞书消息(他在手机上收到的那个提醒)。
      // 收件人 = 登录 lark-cli 的那个人(= 这台机器的主人 = 甲方);发不出去不阻塞交付。
      ...(feishuDocs !== undefined
        ? {
            notifyDelivery: async (artifactId: string) => {
              const a = getArtifact(db, artifactId);
              if (a === null) return null;
              const docs = okDocsOfArtifact(db, artifactId);
              const r = await feishuDocs.notifyDelivery({
                title: a.title,
                docUrl: docs[0]?.url ?? null,
                note: `《${a.title}》已经交给你了`,
              });
              return r.ok ? { ok: true } : { ok: false, reason: r.reason };
            },
          }
        : {}),
      // `todoKind` 是 `drainProject` 传下来的**真值**(`todo.kind`)。宿主在这里
      // 把它翻成契约的 `trigger` —— 这是「runtime 的待办种类」跨到「回合为什么
      // 存在」的**唯一**一处接缝:`runAgentTurn` 不可能自己知道,因为它拿到的
      // 只是 `(agentId, task)`。
      runAgentTurn: async (agentId, task, todoKind, sessionId): Promise<DrainTurnReport> => {
        return withTurnLatch(projectId, agentId, { kind: "todo", todoKind }, async () => {
          // `sessionId`(036):answer_client_message 的回应落在甲方排队的那条对话;
          // 其余待办不传 ⇒ runAgentTurn 自己取项目对话(缺省行为不变)。
          const r = await runAgentTurn(
            { projectId, ...(sessionId !== undefined ? { sessionId } : {}) },
            agentId, task, { kind: "todo", todoKind },
          );
          if (r.aborted) cancelled = true;
          return {
            aborted: r.aborted, timedOut: r.timedOut, text: r.text, toolCalls: r.toolCalls,
            failed: r.failed,
            ...(r.failureReason !== undefined ? { detail: r.failureReason } : {}),
            // ⚠️ **「有人接手了」要与「失败」分开**:降级之后活儿原封不动地等着,
            // 但这一轮没跑起来 —— 排空器据此**重置尝试预算**(那个 3 次是给人用的
            // 「叫醒三次」限流,provider 故障不该烧它)。
            ...(r.failoverApplied === true ? { failoverApplied: true } : {}),
          };
        });
      },
      runWork: async (agentId, workId, todoKind): Promise<DrainWorkReport> => {
        return withTurnLatch(projectId, agentId, { kind: "todo", todoKind }, async () => {
          const r = await runWorkInSession(projectId, agentId, workId, { kind: "todo", todoKind });
          if (r.aborted) cancelled = true;
          return r;
        });
      },
    });
    announceDrain(projectId, result);
    return result;
  }

  /**
   * **一个回合的闩**:排空器每条回合单独占用它那个角色的常驻会话。
   *
   * ── 为什么是「每回合」而不是「整趟排空占着项目」────────────────────
   *
   * 排空里不同回合是**不同 agent**(项目经理拆解 → worker 执行 → 质检 → 业务
   * 经理汇报),而受保护的资源是**每个角色自己那条常驻会话**。整趟占着项目 =
   * 甲方在整个级联(真机 18 分钟)里发不出话,而他要找的人与正在跑的人不是同一个。
   *
   * ── 为什么是「等」而不是「跳过这一回合」───────────────────────────
   *
   * 排空器**按回合记账**(`dispatch_attempts`,默认 3 次):跳过一回合会被记成
   * 「叫醒过一次却没动」,三次就把那条待办的预算烧光,然后广播一条**假的**
   * `cascade_stopped` + 落一条 system 消息。等它空出来,这一回合就真的跑了 ——
   * 代价只是这一趟排空多花一点墙钟,而它本来就在等回合。
   *
   * ⚠️ 排队**不影响全局上界**:`projectSlots` 是外层信号量,这里等的是**同一个
   * 项目内部**那把闩,不会多占许可(它本来就在这个许可里)。
   *
   * `trigger` 是**这一轮为什么存在**(`{kind:"todo", todoKind}`)。它随闩一起
   * 登记进枢纽(`hub.acquireTurn`)—— 成员页的「正在做什么」要显示「被哪条待办
   * 叫醒」,而那个值只有调用点知道(`todoKind` 是 `drainProject` 传下来的真值,
   * 不是这里猜的)。
   */
  function withTurnLatch<T>(
    projectId: string,
    agentId: string,
    trigger: TurnTrigger,
    fn: () => Promise<T>,
  ): Promise<T> {
    return hub.acquireTurn(projectId, agentId, trigger).then(async (release) => {
      try {
        return await fn();
      } finally {
        release();
      }
    });
  }

  /**
   * **工件触发的回合没留工作记录**时,落一条平台自己的告警(W2-③)。
   *
   * 判据在 `detectUnannouncedTurn`(**纯函数**,导出给测试)。这里只负责**产物**:
   *
   *   ① 平台日志(`log.warn`)—— 可 grep、可计数,运维看得见;
   *   ② 一条 `system` 会话消息(通道 `internal`,**落库**)—— 「计数」的可见形态:
   *      它就是一行可 `SELECT COUNT(*)` 的记录,而且用户在工作记录里看得见。
   *      与 `announceDrain` 的 `cascade_stopped` 同形:平台检测到的异常,
   *      不是任何一个角色对甲方说的话。
   *
   * ⚠️ **产物里没有、也不会有 `[未播报]` 那一行。** 平台**不替模型写工作记录**:
   * 补写的字会被后来的读者当成「业务经理当时判断过了」—— 那是**编造现场**,
   * 比没有现场更坏(7-N 要的是「事后看得出当时发生了什么」,不是「事后看起来
   * 一切都合规」)。
   *
   * ⚠️ 告警正文里刻意**不让任何行以 `[未播报]` 开头**:那行字本身带方括号标记
   * 的语义,一旦落在行首会被前端 `splitWorkLog` 当成工作记录块 —— 平台告警
   * 不该长成一个「业务经理的判断」。
   */
  function reportUnannouncedTurn(
    projectId: string | null,
    agentId: string,
    messageId: string,
    trigger: TurnTrigger,
    text: string,
    toolCalls: readonly ToolCallRecord[],
  ): void {
    // 判据 ② 的**真读**:项目级未消费条数。⚠️ 它**不进判据**,只作为现场 ——
    // 理由(「本回合属于哪条事件」库里不存在)见 `detectUnannouncedTurn` 上方。
    const pendingEventCount =
      projectId === null ? 0 : listPendingDispatchEvents(db, projectId).length;
    // `channel` 用**与建会话同一个判据**(`channelForAgent`):这条规矩只写给
    // 对甲方说话的那个角色(今天 = 业务经理)。见 `detectUnannouncedTurn` 的说明。
    const hit = detectUnannouncedTurn({
      trigger, channel: channelForAgent(db, agentId), text, toolCalls, pendingEventCount,
    });
    if (hit === null) return;
    const where = `${channelLabel(projectId)} · ${agentId} · 回合 ${messageId}`;
    const facts =
      `待办类别 ${hit.todoKind};成功投递的 tell_client 0 次(共调用 ${hit.tellClientCalls} 次);` +
      `收尾时项目级未消费事件 ${hit.pendingEventCount} 条`;
    log.warn(
      `platform: ⚠️ 平台叫醒的回合没留工作记录 —— ${where}(${facts})。` +
        `正文前 ${UNANNOUNCED_TEXT_HEAD_CHARS} 字:${JSON.stringify(hit.textHead)}`,
    );
    if (projectId === null) return;
    const sessionId = ensureMainSession(db, projectId, now(), newId);
    appendSessionMessage(db, {
      id: newId("m"),
      sessionId,
      agentId: null,
      kind: "system",
      content:
        `⚠️ 平台检测:平台叫醒的回合没留工作记录(未调 tell_client,正文也没有行首标记)\n` +
        `${where}\n${facts}\n正文前 ${UNANNOUNCED_TEXT_HEAD_CHARS} 字:${hit.textHead}`,
      createdAt: now(),
      // **不属于任何封套**:平台通知不是回合、不是播报。读侧给
      // `{ source: "unknown" }`,而前端第 1 步就按 `kind='system'` 把它摘进
      // 系统带(与「封套没到」互不影响)。
      originSource: null, triggerKind: null,
    });
  }

  /**
   * 排空停下来之后**如实告诉用户它是怎么停的**。
   *
   * ⚠️ 异常停止(`max_rounds` / 预算用尽)**不能静默** —— 界面会回到 idle,
   * 而用户会以为「还在跑」或「已经做完了」。两种误解都会让他在错误的时刻做决定。
   * 所以做两件事:广播一条 `cascade_stopped`(前端立刻看见)+ 落一条 `system`
   * 会话消息(刷新之后还在)。正常的 `exhausted` / `cancelled` 不打扰他。
   *
   * 「预算用尽」只在**第一次**用尽时播报(`newlyExhausted`)—— 否则每 10 秒一条
   * system 消息,那也是一种静默。
   *
   * ── 2026-10-05:文案里的「N 个回合」是假的,现在报**两个数** ─────────
   *
   * 真机那条写着「已达单次排空上限 8 个 agent 回合」,而 8 次派发里只有 2 个真回合
   * (其余 6 次 33 ms 内返回、没叫醒任何 agent —— 见 `DispatchOutcome`)。
   * 所以:①标题与正文都写「N 次派发 · 其中 M 个真回合」;②把**空转的那几次**
   * 逐条列出来(谁、哪条待办、为什么没跑起来)—— 那是「预算花在哪了」的答案,
   * 而它正是用户看到这条告警时第一个会问的问题。折叠不静默:超出上限的折成一行计数。
   */
  function announceDrain(projectId: string, r: DrainResult): void {
    const who = r.visited.map((v) => v.agentId).join(" → ");
    // `turns` 与 `rounds` 并列出现的地方必须都带上「派发/真回合」这两个词,
    // 否则读者会把 `rounds` 当成回合数(那正是这条告警此前的错)。
    const spread = `${r.rounds} 次派发 · 其中 ${r.turns} 个真回合`;
    const idleLines = formatIdleTrail(r.visited);
    const idleBlock =
      idleLines.length > 0
        ? `\n派发了但没跑起来的 ${r.rounds - r.turns} 次:\n${idleLines.join("\n")}`
        : "";
    const reason = r.stopReason;
    const reportable =
      reason === "max_rounds" || (reason === "no_progress" && r.newlyExhausted.length > 0);
    // 什么都没跑的安静停(没有待办 / 已经报过的预算用尽)不刷日志 ——
    // 每 10 秒一行「排空结束」会把真正有信息量的行淹掉
    if (r.rounds === 0 && !reportable) return;
    log.muted(
      `platform: ${channelLabel(projectId)}排空结束 —— ${spread},` +
        `停止原因 ${reason}(${r.stopDetail})` +
        (who !== "" ? `\n        路径:${who}` : "") +
        idleBlock,
    );
    if (!reportable) return;
    hub.broadcast({
      type: "cascade_stopped",
      projectId,
      rounds: r.rounds,
      turns: r.turns,
      reason,
      detail: r.stopDetail,
    });
    // **通道 = `internal`(调用点显式声明)**:平台通知不是任何一个角色对甲方
    // 说的话 —— 它是机器的记录。前端把它渲染成 `system` 带(`agentId === null`
    // 且 `kind === 'system'`),不落进任何人的气泡。
    const sessionId = ensureMainSession(db, projectId, now(), newId);
    appendSessionMessage(db, {
      id: newId("m"),
      sessionId,
      agentId: null,
      kind: "system",
      content:
        `⚠️ 组织停止推进(${spread}):${r.stopDetail}` +
        (who !== "" ? `\n本轮路径:${who}` : "") +
        idleBlock,
      createdAt: now(),
      // 同上一处:平台通知不属于任何封套(见 `reportUnannouncedTurn`)。
      originSource: null, triggerKind: null,
    });
  }

  // ── HTTP ──────────────────────────────────────────────────────

  const app = createPlatformApp({
    db,
    dataDir: opts.dataDir,
    cwd,
    personaName: booted.settings.personaName,
    version: opts.version,
    modelId: booted.provider?.modelId ?? null,
    provider: booted.provider?.provider ?? null,
    hasAnyProvider: booted.provider !== null,
    // 顶栏读的两个读面:**此刻生效**的名字与默认条目。条目走 `entryForRole(null)` ——
    // 与建会话时解析模型是**同一个函数**(所以「顶栏说的」不可能与「下一轮真用的」是两个来源);
    // 名字读当前设置。
    effective: () => {
      const entry = entryForRole(null);
      return {
        personaName: booted.settingsStore.load().personaName,
        modelId: entry?.modelId ?? null,
        provider: entry?.provider ?? null,
        hasAnyProvider: entry !== null,
      };
    },
    now,
    newId,
    /**
     * 运行期快照(只读)—— 三个**内存**读点,外加排空的旋钮。
     *
     * `dispatchTimer` 在本函数里**声明在后面**:这里的三个 `() => …` 都是
     * 惰性闭包(HTTP 处理器调用时才求值),而那时定时器早已建好。写成直接求值
     * (`dispatch: () => ({ lastRunAt: dispatchTimer.lastRunAt() })` 之外的任何
     * 提前取值)会在启动时撞上 TDZ —— 这正是把它写成函数的原因。
     */
    // 代码服务交付物的**现读**边(最近提交)—— 与工具层同一个端口实例
    // (`booted.deps.codeService` 已按 `workspaceRoot` 建好,这里只是把它交出去)。
    ...(booted.deps.codeService !== undefined ? { codeService: booted.deps.codeService } : {}),
    // 飞书文档端口(041):设置页读它的现状,交付物页读开关与健康状态。
    ...(booted.deps.feishuDocs !== undefined ? { feishuDocs: booted.deps.feishuDocs } : {}),
    // 工作区端口:**正文端点(`GET /api/artifacts/:id/content`)与答复路由都经它**。
    // 不接的话读面会如实回 `unavailable`(不会假装空正文),但正文就都读不出来 ——
    // 所以这里给的是端口本身,拿不到时给一个明确拒绝的实现(不是 `undefined`)。
    workspace: workspacePort(),
    // 建工作区:**`POST /api/projects` 那条路也要建仓**。
    //
    // 真机冒烟抓到的死项目:建仓此前只挂在 `project_open` 那条工具路径上,于是经
    // HTTP 建出来的项目**没有目录也没有仓**,`GET …/workspace` 永远回
    // `runtime: "unavailable"`(ENOENT)—— 而且屏幕上看起来只是「这个项目还没有文件」。
    // ⚠️ 传的是**同一份实现**(`ensureWorkspace`):README / `.gitignore` 文案只有一处,
    // 复制一份就是漂移的开始。
    ensureWorkspace,
    // 自己的仓库(040):读面要工作根(算 `<工作根>/roles/<角色>/`),停用 / 恢复一条
    // 工具后要换掉这个角色的常驻会话(MCP 的工具面是建会话那一刻定下的)。
    workspaceRoot: workspaceRootOf(),
    onOwnToolToggled: (agentId) => disposeAgentSessions(agentId, "自己的工具被停用 / 恢复"),
    live: {
      turns: () => hub.runningTurns(),
      dispatch: () => ({
        intervalMs: dispatchIntervalMs,
        lastRunAt: dispatchTimer.lastRunAt(),
      }),
      drainingProjects: () => [...drainingProjects],
      collect: collectOptions,
    },
    settings: {
      // 每次都重新 load —— store 内部有缓存,但语义上要表达「读的是当前值」
      read: () => toPublicSettings(booted.settingsStore.load()),
      write: async (body) => {
        const beforeSettings = booted.settingsStore.load();
        // ⚠️ 指纹必须在**写之前**取(写完再取就前后一样了 —— 见 `reapplySettings`)。
        const before = roleFingerprints();
        const r = applySettingsPatch(booted.settingsStore, body);
        if (!r.ok) return { ok: false as const, error: r.error };
        // **写成功之后必须重新按角色解析模型** —— 用户改了 provider / 角色映射之后,
        // 下一次建会话要用新的那个;沿用旧的会一直用旧模型。
        //
        // ⚠️ 哪些常驻会话要丢:**模型真的变了的那些角色**(按条目指纹比对);
        // 而工作目录 / 显示名变了要**全丢** —— 会话的 cwd 与系统提示是建那一刻定下的。
        reapplySettings(
          before,
          beforeSettings.cwd !== r.settings.cwd || beforeSettings.personaName !== r.settings.personaName,
        );
        return { ok: true as const, settings: toPublicSettings(r.settings) };
      },
      providers: () => listProviders(),
    },
    harnessDirs: {
      dataDir: opts.dataDir,
      // 出厂副本目录与启动 seed 共用同一个解析函数 —— 另写一份 `resolve` 就会漂,
      // 而漂的表现是「启动时警告出厂副本缺失、界面上「恢复出厂」却好好的」
      factoryDir: platformFactoryDir(),
    },
    // MCP 的 secret 端口。与 provider 凭据**共用同一个 `.keyring`** ——
    // 所以两份密文能互相解开(换 MCP token 不需要重登 provider)。
    secretStore: booted.deps.secretStore,
    reset: () => {
      // 常驻会话必须丢掉:它们绑着已被删掉的项目,继续用会往空项目里写消息
      disposeAllSessions("数据重置");
      // ⚠️ 这里**没有**任何排空器状态要清 —— 那是这次重构的要点:
      // 判定与状态全在库里(works.review_state / dispatch_events /
      // dispatch_attempts 都是平台表,由 `resetPlatformData` 一起清),
      // 进程内存里一份都不留。批次 20 在这里清 `cascadeStates` 与 `stallStore`
      // 的那两行,正是因为当时状态漏进了内存。
      const report = resetPlatformData(db);
      log.ok(`platform: 数据已重置,清空 ${report.totalRows} 行(${report.cleared.length} 张表)`);
      return report;
    },
  });

  // 静态前端:生产构建产物。**放在所有 API 路由之后**注册,
  // 否则 serveStatic 的 `/*` 会把 API 请求也吞掉。
  // HERE = dist/src/platform/host/ → 上三级是 dist/ → 再进 web
  // (第一版写成 "../../../dist/web",算出来是 dist/dist/web,于是前端永远"找不到")
  const webRoot = resolve(HERE, "../../../web");
  if (existsSync(webRoot)) {
    const staticApp = serveStatic({ root: webRoot });
    app.use("/*", staticApp);
    log.muted(`platform: 托管前端 ${webRoot}`);
  } else {
    log.warn(`platform: 没找到前端产物(${webRoot})—— 先跑 npm run build:web`);
  }

  // ── 两个周期入口(职责不同,分开)─────────────────────────────
  //
  //   ① 调度器(60s):扫超时提问并推给前端。**不自动升级** —— 经 jev 校准,
  //      单人本地服务里「人暂时没回」是常态而不是故障(见 scheduler.ts 文件头)。
  //   ② 排空定时器(**fixed-delay,默认 10s**):排空器的兜底触发 ——
  //      重启恢复、事件漏掉的、以及外部直接改库的场合。
  //
  // 为什么分成两条而不是继续挂在调度器上:两条周期的**语义**不同。超时扫描是
  // 「每 60 秒看一眼有没有人没回」,而排空是「有活就干、没活就什么都不做」的
  // 兜底 —— 它们的合理间隔差一个数量级(10s vs 60s),合成一条必然要迁就其中
  // 一个。fixed-delay(上一轮跑完再等 10s)还顺带保证了两轮排空不重叠。
  const scheduler: Scheduler = startScheduler({
    db,
    now,
    broadcast: (ev) => hub.broadcast(ev),
    log: (l) => log.muted(l),
    // 桌面通知(node-notifier 在 package.json 里躺了很久,2026-11-13 接上):
    // 超时提问发生在你不在屏幕前的时候,界面等你看才亮,通知不需要。
    // ⚠️ key 用 now() —— 去重不该发生在这里:调度器自己的「集合签名」门就是
    // 去重(变化才叫到这);如果这里再去重,「新超时接在旧超时 5 分钟后出现」
    // 会被 10 分钟窗口吞掉。
    notify: (title, message) => notifyDesktop(`scheduler:${now()}`, title, message, (l) => log.muted(l)),
    ...(opts.schedulerIntervalMs !== undefined
      ? { intervalMs: opts.schedulerIntervalMs }
      : {}),
  });

  const dispatchTimer: FixedDelayLoop = startFixedDelay({
    intervalMs: dispatchIntervalMs,
    run: () => drainAll("timer"),
    log: (l) => log.error(l),
  });

  return {
    app,
    hub,
    booted,
    scheduler,
    dispatchTimer,
    sessionCount: () => sessions.size,
    close: () => {
      scheduler.stop();
      dispatchTimer.stop();
      disposeAllSessions("服务关闭");
      booted.close();
    },
  };
}

/** 排空定时器的默认间隔:**fixed-delay 10 秒**(上一轮跑完再等 10 秒)。 */
const DEFAULT_DISPATCH_INTERVAL_MS = 10_000;

/**
 * **同时排空几个项目**的默认值。
 *
 * 取 3 的理由(用户拍板,这里记下它为什么是个合理的数):并发之后
 * `maxCascadeRounds` / `dispatch_attempts` / `turnWallClockMs` **全部按项目记**,
 * 没有任何一条约束「全局同时在烧多少 token」—— 于是并发项目数就是那个代理指标,
 * 它必须是一个**硬**上界。3 是「大多数机器上真能并行(每个回合都在等网络 I/O)、
 * 又不会让一次用户消息引爆 N 倍花费」的那个数;它可配,而不是从代码里拿掉。
 */
const DEFAULT_MAX_CONCURRENT_PROJECTS = 3;

/**
 * 计数信号量(**FIFO**,释放幂等)。
 *
 * 为什么是信号量而不是「`Promise.all` + 分批」:分批的语义是「每批之间有个
 * barrier」—— 第 4 个项目要等整批跑完才轮到,而一次排空可以跑几分钟。
 * 信号量是「谁先到谁先拿,跑完一个立刻补一个」,既守住上界又不引入 barrier
 * (D3 要的「B 立刻被处理」正是靠没有 barrier)。
 *
 * 公平性是刻意的(FIFO 等待队列):不排队的话,后到的项目可能一直抢在
 * 前面,已经拿闩的那个项目永远轮不到 —— 表现是「某一个项目一直不动」,
 * 而那种故障在日志里几乎看不出来。
 */
function createSemaphore(permits: number): { acquire(): Promise<() => void> } {
  let free = permits;
  const waiters: Array<(release: () => void) => void> = [];

  const makeReleaser = (): (() => void) => {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = waiters.shift();
      if (next !== undefined) next(makeReleaser());
      else free++;
    };
  };

  return {
    acquire(): Promise<() => void> {
      if (free > 0) {
        free--;
        return Promise.resolve(makeReleaser());
      }
      return new Promise<() => void>((resolve) => {
        waiters.push(resolve);
      });
    },
  };
}

// ── 事件桥 ──────────────────────────────────────────────────────

/** 日志里怎么称呼一个上下文通道。`null` = 没挂项目的对话(见 migrations/012)。 */
function channelLabel(projectId: string | null): string {
  return projectId === null ? "没挂项目的对话" : `项目 ${projectId}`;
}

/**
 * 这个 agent 的回合该写进哪条会话通道(C4,设计 1 §2.11.6)。
 *
 * 判据只有一条、而且是**代码内常量**:`ROLE_SPECS[role].clientFacing`
 * (只有业务经理为 true)。它表达的是「甲方通道 = 甲方说的话 ∪ 面向甲方的角色的
 * 回合」—— 两边合起来才是甲方看得见的那条对话。
 *
 * **查不到这个 agent 时取 `internal`(fail-closed)**:宁可让一条发言留在内部
 * 会话里,也不把可能是内部角色的发言塞进甲方通道。这与前端
 * `channelOf`(web/src/lib/data.ts)是同一条纪律 —— 连失效方向都一样
 * (「晚一拍」而不是「通道分离失效」)。
 */
function channelForAgent(db: Database.Database, agentId: string): SessionChannel {
  const agent = getAgent(db, agentId);
  return agent !== null && ROLE_SPECS[agent.role].clientFacing ? "client" : "internal";
}

function bridge(
  ev: RuntimeEvent,
  projectId: string | null,
  sessionId: string,
  messageId: string,
  agentId: string,
  hub: PlatformHub,
  textBuf: string[],
  thinkBuf: string[],
): void {
  if (ev.type === "message_update") {
    // **两条流永不混流** —— 7-I 的现场是判据写成了不存在的 "thinking",
    // 于是内部推理落进了正文被展示给用户
    if (ev.deltaKind === "text" && typeof ev.delta === "string") {
      textBuf.push(ev.delta);
      hub.emitDelta(projectId, sessionId, messageId, ev.delta);
    } else if (ev.deltaKind === "thinking" && typeof ev.delta === "string") {
      thinkBuf.push(ev.delta);
      hub.emitThinking(projectId, sessionId, messageId, ev.delta);
    }
    return;
  }
  if (ev.type === "tool_start") {
    // `tool_start` 也能建轮(前端),所以它同样要带说话人 —— 与 `bridge` 的
    // `message_start` 用的是同一个 agent(见 §2.10.2)
    hub.emitToolStart(projectId, sessionId, messageId, {
      id: ev.toolCallId, name: ev.toolName, args: ev.args,
    }, agentId);
    return;
  }
  if (ev.type === "tool_end") {
    hub.emitToolEnd(projectId, sessionId, messageId, {
      id: ev.toolCallId, name: ev.toolName, result: ev.result, isError: ev.isError === true,
    });
  }
}


// ── CLI 入口 ────────────────────────────────────────────────────

/** 起服务并阻塞。返回一个 close 句柄(SIGTERM 时调)。 */
export async function runPlatformServe(opts: ServeOptions): Promise<{ close: () => void }> {
  // 飞书文档(041):**真实现只在这条 CLI 启动路径上装配**。`createPlatformHost` 缺省不接
  // (宿主级测试直接调它,不该摸到这台机器上真的 `lark-cli`);这里不传 runner 就用真的。
  const feishuRunner = opts.feishuRunner ?? createLarkCliRunner();
  const host = createPlatformHost({ ...opts, feishuRunner });

  log.ok(`Sansheng 平台服务`);
  log.muted(`  数据目录: ${opts.dataDir}`);

  // ── 启动 seed:把缺失的提示词单元从出厂副本补齐 ──────────────────
  // 不做这一步,全新 dataDir 里的每个单元都是 `loaded: false`,agent 从第一条
  // 消息起就不知道那些规矩 —— 而用户在界面上看不出任何异常,只能逐个 agent
  // 手点「恢复出厂」。那是启动期最没必要的一段手工劳动。
  //
  // **只补缺失、不覆盖**(语义分界见 `seedPromptUnits` 的注释):用户改过的
  // 单元一个字节都不动。「恢复出厂」是用户点的,seed 是系统做的。
  const seed = seedPromptUnits({ dataDir: opts.dataDir, factoryDir: platformFactoryDir() });
  log.ok(
    `  提示词单元:已落盘 ${seed.seeded.length} / 已在位 ${seed.alreadyPresent.length} / 出厂副本缺失 ${seed.factoryMissing.length}`,
  );
  // 飞书文档(041):开机时把 CLI 在不在说出来 —— 不说的话,「没装 lark-cli」与
  // 「交付都发出去了」在日志里长得一模一样,而前者会让每个项目停在「放到飞书」那一步。
  {
    const feishu = host.booted.deps.feishuDocs;
    if (feishu === undefined) log.muted("  飞书文档:本次启动没有装配(文档交付物不会放到飞书)");
    else if (feishu.status().runtime === "unavailable") {
      log.warn(
        "  飞书文档:找不到 lark-cli —— 文档交付物放不到飞书,交付会停在「放到飞书」这一步。" +
          "装好并登录(npm install -g @larksuite/cli && lark-cli auth login)后自动续上;" +
          "或到设置页关掉「文档交付物必须先放到飞书」",
      );
    } else log.muted(`  飞书文档:lark-cli 在 ${feishu.status().cliPath}`);
  }
  // harness 目录 git 化(2026-11-15):seed 落盘后把初始状态提交一发 ——
  // 历史/回滚的前置。失败不抛(harness 读写照常,只是没有历史)。
  if (seed.seeded.length > 0) {
    const vcsRes = commitHarnessSnapshot(join(opts.dataDir, "harness"), `seed: 补齐 ${seed.seeded.length} 个提示词单元`);
    if (!vcsRes.ok) console.warn(`  ⚠ harness git 初始化失败:${vcsRes.detail ?? ""}`);
  }
  // 出厂副本缺失要**说出来**:少拷一个单元时除了这行,没有任何别的地方会提到它,
  // 而它的后果是某个 agent 静默地少一条规矩。不警告 = 把构建期的疏忽
  // 推迟成运行期无法归因的「它怎么不知道这条」。
  for (const unitId of seed.factoryMissing) {
    log.warn(`  ⚠ 提示词单元「${unitId}」出厂副本缺失 —— 该单元保持未装载(其余单元已正常落盘)`);
  }
  for (const f of seed.failed) {
    log.warn(`  ⚠ 提示词单元落盘失败 ${f} —— 该单元保持未装载`);
  }
  if (!orgReady(host.booted.deps.db)) {
    log.muted(`  组织未就绪 —— 第一次收到消息或建项目时会自动播种`);
  }
  const projects = listProjectSummaries(host.booted.deps.db);
  log.muted(`  项目: ${projects.length} 个`);

  const server = serve(
    { fetch: host.app.fetch, port: opts.port, hostname: opts.host },
    (info) => {
      log.ok(`listening on http://${info.address}:${info.port}`);
      if (opts.open === true) {
        void import("open")
          .then(({ default: opener }) => opener(`http://${opts.host}:${info.port}`))
          .catch(() => {});
      }
    },
  ) as unknown as Server;

  const wss = attachHub(server, host.hub);

  /**
   * 优雅关闭。
   *
   * ── 为什么这段曾经关不掉(真机:用户连按 8 次 Ctrl-C 无反应)────────
   *
   * 原实现只有三行:`打印 → host.close() → server.close()`。三个问题叠在一起:
   *
   * ① **`server.close()` 不关闭已建立的连接** —— 它只停止接受新连接,然后等现有
   *    连接结束。而浏览器那条 **WebSocket 是长连接**,永远不结束,于是它永远等下去。
   * ② **没有 `process.exit()`** —— 所以「正在关闭」打完就卡在那儿。
   * ③ **没有幂等保护** —— 每按一次 Ctrl-C 就重跑一遍,于是同一句话打印 8 次,
   *    而观感上「它在响应」,实际什么也没推进。
   *
   * 现在:主动 terminate WS → 关宿主与 HTTP → **兜底超时自己退** →
   * 第二次信号**立刻退**(连按 Ctrl-C 就是标准的「别等了」表达)。
   */
  let closing = false;
  const shutdown = (signal: string) => {
    if (closing) {
      // 第二次信号 = 「别优雅了」。这条必须存在,否则一旦兜底也失效,
      // 用户就只剩 kill -9 一条路。
      log.muted(`再收到一次 ${signal} —— 直接退出`);
      process.exit(130);
    }
    closing = true;
    log.muted("平台服务收到退出信号,正在关闭");

    // ① 主动断开所有 WS。不做这一步,server.close() 的回调永远不会触发。
    for (const ws of wss.clients) ws.terminate();

    host.close();
    server.close();

    // ② 兜底:优雅关闭仍可能被别的东西撑着(三方库自己的句柄等)。
    //    到点自己退 —— 不把「能不能关掉」这件事交回给用户。
    setTimeout(() => {
      log.muted("优雅关闭超时(3s),直接退出");
      process.exit(130);
    }, 3000).unref();

    // ③ 关干净了也显式退。让「关掉了」与「卡住了」在观感上可区分 ——
    //    两者都只打印一行 muted 日志的话,用户分不出来。
    server.on("close", () => process.exit(0));
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));

  return { close: () => shutdown("close()") };
}

// 让 `ServerEvent` 的 import 不被 tree-shake 掉(类型只在编译期存在,
// 这里显式引用一次以免 lint 报未使用)
export type { ServerEvent };
