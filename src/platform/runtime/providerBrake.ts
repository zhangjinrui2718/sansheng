/**
 * provider 故障「全局刹车」(批次 31 建立短轴;2026-11-14 双轴化):连续遇到
 * provider 故障时,暂停自动派发一段时间 —— 而不是把「叫醒 3 次」的尝试预算
 * 烧光(45 秒内三次全打在同一个限流窗口里)。
 *
 * ── 两条轴(2026-11-14,用户裁决:「额度用完先停下来;恢复以后继续干活」)──
 *
 * - **短轴**(rate_limit / network / server):这些故障**自己会好**,退避序列
 *   30s → 2min → 8min 封顶 —— 太长的退避没有意义,窗口过了第一枪就通。
 * - **长轴**(quota):额度是**账户级**的,Token Plan 用量上限 / 积分耗尽这类
 *   故障在**计费周期或充值之后会恢复**(2026-11-13 之前的裁决「额度等不好」
 *   被这次用户表述推翻)。它不该把工作项记成 `failed`(终态没人再唤起),
 *   而该**停下来等恢复**。恢复的信号不靠猜时间:冷却到期后自动派发放行
 *   **一次探测回合**,通 ⇒ 清刹车、全部续跑;仍 429 ⇒ 连续故障计数 +1,
 *   冷却沿 30min → 2h → 8h → **24h 封顶**继续退避(探测本身零成本:
 *   立刻被 429 拒掉,不产生任何生成)。**鉴权(auth)不进长轴** —— key 填错
 *   不会自己好,那是配置问题,保持终态 + 业务经理交代。
 *
 * 三条纪律(与 AGENTS.md「provider 故障」一节同源):
 * - 刹车是**限流退避**,不是判据 —— 状态在进程内存里,重启即清
 *   (「无状态排空器」的纪律:判定永远重新查库,这里只是限流);
 * - **auth / unknown 不刹车**(任何一条轴都不):配置问题烧预算 → 升级 →
 *   业务经理向甲方交代是正确行为,等是等不好的;
 * - 每条轴 **episode 内 streak 不清零**(退避单调变长,防「到期立刻再打」的
 *   循环),「过了一段没有故障的时间之后再次失败」算新一段 episode(要播通知);
 * - 冷却常量**集中在这一个文件**,可经 `configureProviderBrake` 覆盖 ——
 *   生产入口是 `ServeOptions` 的四个同名旋钮,测试用它把冷却调到几十毫秒
 *   观察「到期自动恢复」。
 */

import type { ProviderFailureKind } from "./providerFailure.js";

// ── 短轴(限流 / 断网 / 5xx)──────────────────────────────────────

/** 第一档冷却:30 秒(限流窗口的常见长度;太短 = 白打,太长 = 白等)。 */
const DEFAULT_BASE_COOLDOWN_MS = 30_000;
/** 封顶:8 分钟。再长就该人来处理了(设置里换 provider),不是等的问题。 */
const DEFAULT_MAX_COOLDOWN_MS = 480_000;

// ── 长轴(额度)──────────────────────────────────────────────────
//
// 30 分钟起步:额度恢复的最小单位是「充值生效 / 用量窗口滚动」,分钟级探测
// 毫无意义;封顶 24 小时 = 计费周期按天滚动的常见粒度。4 倍退避:
// 30min → 2h → 8h → 24h(三档到顶)。
const DEFAULT_QUOTA_BASE_COOLDOWN_MS = 30 * 60_000;
const DEFAULT_QUOTA_MAX_COOLDOWN_MS = 24 * 60 * 60_000;

/** 每多一次连续故障,冷却翻的倍数:30s → 2min → 8min(三档到顶)。 */
const BACKOFF_FACTOR = 4;

let baseCooldownMs = DEFAULT_BASE_COOLDOWN_MS;
let maxCooldownMs = DEFAULT_MAX_COOLDOWN_MS;
let quotaBaseCooldownMs = DEFAULT_QUOTA_BASE_COOLDOWN_MS;
let quotaMaxCooldownMs = DEFAULT_QUOTA_MAX_COOLDOWN_MS;

/** 冷却常量的覆盖值(缺的键保持现值)。非法值(非正数 / max < base)被忽略 ——
 *  刹车是限流,不是判据,坏参数不该把它变成「永不派发」或「从不退避」。 */
export interface ProviderBrakeOptions {
  readonly baseCooldownMs?: number;
  readonly maxCooldownMs?: number;
  readonly quotaBaseCooldownMs?: number;
  readonly quotaMaxCooldownMs?: number;
}

/**
 * 覆盖冷却常量(进程级,`createPlatformHost` 从 `ServeOptions` 接进来)。
 * 每条轴只在两个数都合法时才整组生效 —— 只改 base 不改 max 可能造出 base > max。
 */
export function configureProviderBrake(opts: ProviderBrakeOptions): void {
  const apply = (
    base: number | undefined,
    max: number | undefined,
    curBase: number,
    curMax: number,
  ): [number, number] | null => {
    const nextBase = base ?? curBase;
    const nextMax = max ?? curMax;
    if (
      !Number.isFinite(nextBase) || nextBase <= 0 ||
      !Number.isFinite(nextMax) || nextMax < nextBase
    ) {
      return null;
    }
    return [nextBase, nextMax];
  };
  const short = apply(opts.baseCooldownMs, opts.maxCooldownMs, baseCooldownMs, maxCooldownMs);
  const quota = apply(
    opts.quotaBaseCooldownMs, opts.quotaMaxCooldownMs, quotaBaseCooldownMs, quotaMaxCooldownMs,
  );
  if (short !== null) [baseCooldownMs, maxCooldownMs] = short;
  if (quota !== null) [quotaBaseCooldownMs, quotaMaxCooldownMs] = quota;
}

/** 视为可重试、值得退避的故障 kind(与 providerFailure.ts 的 retryable 同源)。 */
const BRAKEABLE_KINDS: ReadonlySet<ProviderFailureKind> = new Set([
  "rate_limit",
  "network",
  "server",
]);

/**
 * 进程级状态:**每条 provider 条目一份**(2026-12-04 起按条目分桶)。
 *
 * ⚠️ 此前是四个模块级单例(整个平台一条短轴 + 一条长轴)。按角色配模型之后那会
 * **连坐**:强模型额度耗尽进长轴(30min → 24h)时,工程师那条便宜通道也被一起停住
 * —— 而它正是为了省钱才配成小模型的。所以键是**条目 id**(`settings.providers[].id`),
 * 不是 provider 名:同一家的两个模型 / 两把 key 是两条条目,各自退避。
 *
 * 状态仍然是**进程内存**(重启即清)—— 刹车是限流退避,不是判据。
 */
interface BrakeState {
  /** 短轴:连续第几次可重试故障。 */
  failureStreak: number;
  /** 短轴:刹车截止时刻(0 = 没在刹车)。 */
  brakedUntilAt: number;
  /** 长轴(quota):同一形状,独立的计数与截止时刻。 */
  quotaFailureStreak: number;
  quotaBrakedUntilAt: number;
}

const states = new Map<string, BrakeState>();

/**
 * 没有条目时用的桶键(理论上走不到:没条目 ⇒ 模型解析不出来 ⇒ 建不出会话)。
 * 仍然给一个**有身份**的键,而不是空串 —— 空串在日志与状态里长得像「忘了写」。
 */
export const NO_ENTRY_BRAKE_KEY = "(无条目)";

function stateOf(entryId: string): BrakeState {
  const existing = states.get(entryId);
  if (existing !== undefined) return existing;
  const created: BrakeState = {
    failureStreak: 0, brakedUntilAt: 0, quotaFailureStreak: 0, quotaBrakedUntilAt: 0,
  };
  states.set(entryId, created);
  return created;
}

export interface ProviderBrakeNote {
  /** 刹车截止时刻(epoch ms)。没触发刹车时为当前值(0)。 */
  brakedUntilAt: number;
  /**
   * true = 这是**新一段**刹车的第一次失败(通知该播了);
   * false = 刹车期内再次失败/延长冷却(只记日志,不重播 ——「同一条只播一次」)。
   */
  episode: boolean;
  /** 本次生效的冷却时长(ms)。 */
  cooldownMs: number;
  /** 哪条轴生效(quota = 长轴;其余 = 短轴)。没触发刹车时为 null。 */
  axis: "short" | "quota" | null;
}

/**
 * 记一次 provider 故障(**按条目**)。`auth` / `unknown` 不计数、不刹车 —— 返回原状态。
 * `quota` 进长轴;`rate_limit` / `network` / `server` 进短轴;两条轴相互独立。
 *
 * ⚠️ 不该刹车的 kind **不建桶**(不往 `states` 里塞空状态)。
 */
export function noteProviderFailure(
  entryId: string,
  kind: ProviderFailureKind,
  now: number,
): ProviderBrakeNote {
  const idle: ProviderBrakeNote = { brakedUntilAt: 0, episode: false, cooldownMs: 0, axis: null };
  if (kind === "quota") {
    const s = stateOf(entryId);
    const wasBraked = now < s.quotaBrakedUntilAt;
    s.quotaFailureStreak += 1;
    const cooldownMs = Math.min(
      quotaBaseCooldownMs * BACKOFF_FACTOR ** (s.quotaFailureStreak - 1),
      quotaMaxCooldownMs,
    );
    s.quotaBrakedUntilAt = now + cooldownMs;
    return { brakedUntilAt: s.quotaBrakedUntilAt, episode: !wasBraked, cooldownMs, axis: "quota" };
  }
  if (!BRAKEABLE_KINDS.has(kind)) {
    return idle;
  }
  const s = stateOf(entryId);
  // 判据:进函数那一刻是否已经在刹车窗内。在 ⇒ 同一段(episode 不重播);
  // 不在(含从未刹车/刹车已过期)⇒ 新一段,要播通知。
  const wasBraked = now < s.brakedUntilAt;
  s.failureStreak += 1;
  // episode 内 streak 只增不减 ⇒ 冷却单调变长 ⇒ now + cooldown 恒晚于旧截止,
  // 截止时刻只会被往后推(不会因为重复记同一窗口里的失败而缩短)。
  const cooldownMs = Math.min(
    baseCooldownMs * BACKOFF_FACTOR ** (s.failureStreak - 1),
    maxCooldownMs,
  );
  s.brakedUntilAt = now + cooldownMs;
  return { brakedUntilAt: s.brakedUntilAt, episode: !wasBraked, cooldownMs, axis: "short" };
}

/** 这条条目此刻是否在刹车期内(任一条轴在 ⇒ 用它的自动派发应暂停)。 */
export function isBraked(entryId: string, now: number): boolean {
  const s = states.get(entryId);
  if (s === undefined) return false;
  return now < s.brakedUntilAt || now < s.quotaBrakedUntilAt;
}

/**
 * 清零。**传条目 id = 只清那一条**(一次成功收尾的回合只证明**它用的那条**恢复了);
 * **不传 = 全清**(用户在界面上改设置 / 数据重置 —— 他明确表态了)。
 *
 * 调用点负责判「成功」:超时 / 中断 / 拒执行不算 —— 它们既不是 provider 故障,也不是成功。
 */
export function clear(entryId?: string): void {
  if (entryId === undefined) {
    states.clear();
    return;
  }
  states.delete(entryId);
}

/** 测试专用:暴露某条条目的内部状态(生产代码不要读它,判据只有 isBraked)。 */
export function brakeStateForTest(entryId: string): BrakeState {
  const s = states.get(entryId);
  return s === undefined
    ? { failureStreak: 0, brakedUntilAt: 0, quotaFailureStreak: 0, quotaBrakedUntilAt: 0 }
    : { ...s };
}
