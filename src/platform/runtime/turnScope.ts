/**
 * 一个回合的**上下文** —— 忙闩、会话池、在飞登记表、运行态读面共用的键
 * (领域模型重构批 3,2026-12-05):
 *
 *        **对话挂在的项目;没挂项目就是这条对话自己。**
 *
 * ── 为什么是这个键 ────────────────────────────────────────────────
 *
 *   · 挂了项目 ⇒ 项目 id。挂同一个项目的对话(项目对话 / 交付对话 / 存量里「另开的线」)
 *     共用一把按角色的闩:2026-10 定下的粒度 `(项目, 角色)` 原样保留 —— 项目里
 *     业务经理在交付对话上正跑着,甲方切到项目对话也不能再给他开一轮(那是同一条
 *     常驻会话),排空器与甲方那条路也照旧在同一个项目里互相让路;
 *   · 没挂项目 ⇒ 这条对话自己。批 3 之前这类对话全局只有一条(「接待会话」),所有
 *     回合共用一个键;现在可以有很多条 —— **两条对话里业务经理各跑各的,互不算忙**,
 *     一条里的停止也不碰另一条。
 *
 * 本文件只有类型与纯函数,不依赖任何东西(`transport/hub.ts`、`transport/views.ts`、
 * `host/serve.ts` 都引它 —— 放在那三处任何一处都会造出一个反向依赖)。
 * **判据只有这一处**:别处要回答「这条对话归哪个上下文」,一律调 {@link scopeOf}。
 */

/**
 * `string` = 项目 id;`{ conversationId }` = 一条没挂项目的对话。
 * 编码只在平台内部用;对外 API 收对话行 / 项目 id,不引入哨兵字面量。
 */
export type TurnScope = string | { readonly conversationId: string };

/**
 * 上下文的键:项目 id,或没挂项目时那条对话自己的 id。
 *
 * ⚠️ 类型上 `null` 进不来;这里兜的是**绕过类型的调用**(JS 测试、诊断脚本)——
 * 批 3 之前「没挂项目」是用 `null` 表示的,老调用点漏改时会走到这里,给它一句听得懂的报错,
 * 而不是 `Cannot read properties of null`。
 */
export function scopeKey(scope: TurnScope): string {
  if (typeof scope !== "string" && (scope === null || typeof scope !== "object")) {
    throw new Error(
      `scopeKey: 上下文既不是项目 id、也不是 { conversationId }(收到 ${String(scope)})—— ` +
        "批 3 起「没挂项目的对话」用它自己的 id 表示,不再用 null",
    );
  }
  return typeof scope === "string" ? scope : scope.conversationId;
}

/** 一条对话(或一次只按项目的排空)归哪个上下文。 */
export function scopeOf(projectId: string | null, conversationId: string): TurnScope {
  return projectId !== null ? projectId : { conversationId };
}

/** 一个在跑的回合与上下文有关的那两位(与枢纽的 `BusyTurn` 同形)。 */
export interface ScopedTurn {
  readonly projectId: string | null;
  /** 没挂项目的对话上跑的回合:那条对话;按项目记的回合:`null`。 */
  readonly conversationId: string | null;
}

/** 某个在跑的回合是不是在这个上下文里。 */
export function turnInScope(turn: ScopedTurn, scope: TurnScope): boolean {
  return typeof scope === "string"
    ? turn.projectId === scope
    : turn.projectId === null && turn.conversationId === scope.conversationId;
}
