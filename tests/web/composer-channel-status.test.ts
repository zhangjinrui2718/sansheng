/**
 * bug A · **「推演中」把输入框永久锁死**(真机,2026-10-05)
 *
 * ── 现场(逐行,git 211825a)─────────────────────────────────────
 *
 *     stores/chat.ts:540   status: "streaming"   ← message_start,无条件
 *     stores/chat.ts:560   status: "streaming"   ← delta,也无条件
 *     ChatSurface.tsx:90   ● {status === "streaming" ? "推演中" : …}
 *     ChatSurface.tsx:112  disabled={status === "streaming" || !hasKey || !hasContext}
 *
 * `status` 是**传输级**的「有没有人在跑」,从不按通道过滤。而排空器会让四个角色
 * 在**同一个项目**里背靠背地跑(真机 2026-10-05 01:11–01:29 的 8 个回合 =
 * `pm → bm → pm → wk → wk → wk → qa → bm`),那些内部回合的发言在对话页**看不见**
 * (A3 的 `partitionTurns` 把它们滤掉了)——⇒ 用户看到的是一个「推演中」、
 * **永远发不出话**的输入框,而他只是在等 worker 干活。
 *
 * ── 修法(判据)─────────────────────────────────────────────────
 *
 *     「甲方通道在本上下文里有在飞的轮」⟺ 对方正在回答
 *     内部角色在跑 ⟹ 显示「内部推进中」+ 保留中断按钮,**输入框可用**
 *
 * ⚠️ **2026-11-25(补话)起「对方正在回答」不再禁用输入框**:回答期间可以继续
 * 打字,发出去的话由服务端补进当前这一轮(补不了就排队,两条路都不会丢)。
 * 这条判据原样保留,只是读者从「输入框禁用」换成了「顶部状态灯 + 输入框措辞」
 * (「正在回答 · 现在发的话会补进这一轮」)。bug A 的纪律 —— **内部角色在跑不许
 * 锁输入框** —— 一个字没变,下面每条断言也没变;只是标题里的「禁用」改说「在回答」。
 *
 * 判据落在 `lib/data.ts` 的 `channelActivityOf` / `surfaceStatusOf`,复用 A3 已有的
 * `channelOf`。**W2-④(2026-10-06)把 `channelOf` 的主判据从「角色是不是
 * `clientFacing`」换成了「这一轮为什么存在 / 这个封套是谁发的」**(甲方消息 /
 * `source:"broadcast"` 的播报 / `trigger.kind === "user"` 的回合正文),所以本文件
 * 的夹具都补上了 `source` / `trigger`,**判据本身一个字没改** —— 输入框与显示
 * 仍然是同一条 `channelOf`。
 *
 * ── 2026-12-06(领域模型重构批 4):这次迁移换了什么键 ────────────────
 *
 * `stores/chat.ts` 拆成三域,本文件换的是键,判据一条没动:
 *   - 事件夹具补 `sessionId`(消息类事件必填,= 对话 id);
 *   - 「当前上下文」从单一的「当前项目指针」换成 **(对话挂的项目,打开的那条对话)**
 *     两个键 —— `channelActivityOf` 的调用随之带上对话 id 作线过滤(与 ChatSurface
 *     同形);「别的项目」的样本同时换了项目与对话,两个方向的恒等比较都还在;
 *   - 「接待会话」现场换成**没挂项目的对话**(`openFixtureConversation({ id, projectId: null })`);
 *   - store 换域:`applyEvent` 在 `stores/events.ts`,轮表与 `status` 在
 *     `useConversationsStore`(头部现场里那条 `stores/chat.ts` 是历史现场,原样保留)。
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { MemberView, ProjectRole } from "@shared/types/platform";
import {
  channelActivityOf,
  channelContextOf,
  surfaceStatusOf,
  type ChannelContext,
} from "@/lib/data";
import { applyEvent } from "../../web/src/stores/events.js";
import { inFlightTurns, useConversationsStore, type Turn } from "../../web/src/stores/conversations.js";
import { openFixtureConversation, resetStores } from "./_store";
import { SurfaceStatusIndicator } from "@/features/chat/ChatSurface";

const PA = "p-alpha";
const PB = "p-beta";
/** 打开的对话(挂在 PA 上)。 */
const C_A = "c-alpha";
/** PB 的项目对话 —— 「PB 自己那一边」的样本用它。 */
const C_B = "c-beta";
/** 没挂项目的对话(旧「接待会话」现场的对应物)。 */
const C_OPEN = "c-open";

/** 真机库的四个 agent(`runtime/org.ts` 的 ORG,跨项目共用同一组 id)。 */
const MEMBERS: MemberView[] = [
  { id: "bm", role: "business_manager", displayName: "业务经理", specialization: null },
  { id: "pm", role: "project_manager", displayName: "项目经理", specialization: null },
  { id: "wk", role: "coding_worker", displayName: "工程师", specialization: "engineering" },
  { id: "qa", role: "quality_reviewer", displayName: "质检", specialization: null },
];

/** 与 `ROLE_SPECS` 同形:`clientFacing` 只有业务经理为 true(代码内常量)。 */
const ROLES: Array<{ role: ProjectRole; clientFacing: boolean }> = [
  { role: "business_manager", clientFacing: true },
  { role: "project_manager", clientFacing: false },
  { role: "coding_worker", clientFacing: false },
  { role: "quality_reviewer", clientFacing: false },
];

function ctx(over?: Partial<{ agents: MemberView[]; intake: boolean }>): ChannelContext {
  return channelContextOf({
    agents: over?.agents ?? MEMBERS,
    roles: ROLES,
    ready: true,
    intake: over?.intake ?? false,
  });
}

/**
 * 手搓的轮(`Turn` 的必填字段一个都不能少;`tests/` 不在 tsconfig 的 include 里)。
 *
 * ⚠️ **W2-④ 起 `origin` 也是必填**(`TurnOrigin`)。这里默认给
 * `{source:"turn", trigger:{kind:"user"}}` —— 它代表「**用户触发**的那一轮」,
 * 是甲方通道那三支里最常被手搓的一种(另一支 `broadcast` 由 `source` 单独给,
 * 第三支 `unknown` 只该由 REST 回填 / `tool_start` 产生)。
 */
function turn(
  id: string,
  role: Turn["role"],
  agentId: string | null,
  projectId: string | null,
  sessionId: string = C_A,
): Turn {
  return {
    id, projectId, sessionId, role, agentId,
    blocks: [{ kind: "text", text: "x" }],
    startedAt: 0,
    origin: { source: "turn", trigger: { kind: "user" } },
  };
}

/** 现在在飞的轮(渲染层拿到的就是这一个列表)。 */
const live = (): Turn[] => inFlightTurns(useConversationsStore.getState());

/** 顶层判据:原始 status + 在飞的轮 → 顶部状态。两个键与 ChatSurface 同形。 */
function surface(contextKey: string | null, sessionKey: string, context: ChannelContext = ctx()) {
  return surfaceStatusOf(
    useConversationsStore.getState().status,
    channelActivityOf(live(), context, contextKey, sessionKey),
  );
}

/** 「甲方通道正在回答」那一半判据(2026-11-25 起不再禁用输入框,只决定措辞)。 */
function clientBusy(contextKey: string | null, sessionKey: string, context: ChannelContext = ctx()): boolean {
  return channelActivityOf(live(), context, contextKey, sessionKey).client.length > 0;
}

beforeEach(() => {
  resetStores();
  openFixtureConversation({ id: C_A, projectId: PA });
});

describe("bug A · 只有内部角色在跑 ⇒ 输入框可用", () => {
  it("**正样本**:只有 wk 的轮在飞 → `status !== \"streaming\"`(输入框可用)", () => {
    applyEvent({ type: "message_start", projectId: PA, sessionId: C_A, messageId: "m-wk", role: "assistant", agentId: "wk" , source: "turn", trigger: { kind: "todo", todoKind: "execute_work" }});
    applyEvent({ type: "delta", projectId: PA, sessionId: C_A, messageId: "m-wk", text: "第 1 项做完了" });

    // ⚠️ 成因还在(这一位是「有人在跑」的真话)—— 但它不再是输入框的判据。
    expect(useConversationsStore.getState().status).toBe("streaming");
    expect(useConversationsStore.getState().status, "传输级那一位仍是 streaming 是**现状**,不是修法").not.toBe("idle");

    // 判据:内部通道不是甲方通道
    expect(surface(PA, C_A)).toBe("internal");
    expect(surface(PA, C_A)).not.toBe("streaming");
    expect(clientBusy(PA, C_A)).toBe(false);
  });

  it("**正样本**:pm 与 qa 在跑同样是 internal(不是只有 wk 特殊)", () => {
    applyEvent({ type: "message_start", projectId: PA, sessionId: C_A, messageId: "m-pm", role: "assistant", agentId: "pm" , source: "turn", trigger: { kind: "todo", todoKind: "decompose_project" }});
    applyEvent({ type: "message_start", projectId: PA, sessionId: C_A, messageId: "m-qa", role: "assistant", agentId: "qa" , source: "turn", trigger: { kind: "todo", todoKind: "review_work" }});
    expect(surface(PA, C_A)).toBe("internal");
    expect(clientBusy(PA, C_A)).toBe(false);
  });

  it("**正样本**:bm 的轮在飞 → `status === \"streaming\"`(对方正在回答)", () => {
    applyEvent({ type: "message_start", projectId: PA, sessionId: C_A, messageId: "m-bm", role: "assistant", agentId: "bm" , source: "turn", trigger: { kind: "user" }});
    expect(surface(PA, C_A)).toBe("streaming");
    expect(clientBusy(PA, C_A)).toBe(true);

    // 收口之后回到 idle(负样本:不许永远停在 streaming)
    applyEvent({ type: "agent_end", projectId: PA, sessionId: C_A, ts: 1 });
    expect(surface(PA, C_A)).toBe("idle");
    expect(clientBusy(PA, C_A)).toBe(false);
  });

  it("**负样本**:一个内部轮 + 一个 client 轮同时在飞 → **仍然算对方在回答**", () => {
    applyEvent({ type: "message_start", projectId: PA, sessionId: C_A, messageId: "m-wk", role: "assistant", agentId: "wk" , source: "turn", trigger: { kind: "todo", todoKind: "execute_work" }});
    applyEvent({ type: "message_start", projectId: PA, sessionId: C_A, messageId: "m-bm", role: "assistant", agentId: "bm" , source: "turn", trigger: { kind: "user" }});

    // 「只要有内部轮就放行」的实现会在这里返回 false —— 那是错的:业务经理正在回你。
    expect(clientBusy(PA, C_A), "client 在飞就是对方在回答,内部轮不改变这一条").toBe(true);
    expect(surface(PA, C_A)).toBe("streaming");
  });

  it("**负样本**:平台通知(`role: \"system\"`)不算任何一侧的活动,不算对方在回答", () => {
    const sys = turn("s1", "system", null, PA);
    const act = channelActivityOf([sys], ctx(), PA, C_A);
    expect(act.client).toEqual([]);
    expect(act.internal).toEqual([]);
    expect(act.system.map((t) => t.id)).toEqual(["s1"]);
    expect(surfaceStatusOf("streaming", act)).toBe("idle");
  });

  it("**负样本**:封套没到的轮(origin=unknown)里,成员表之外的 agent → fail-closed,不算对方在回答", () => {
    // ⚠️ **W2-④ 起这条 fail-closed 只对 `origin === unknown` 的轮生效**
    // (`channelOf` 的第五支)—— 封套带着 `trigger` 的轮按 trigger 判,与成员表无关。
    // `unknown` 有两个来源:① REST 回填(`messageToTurn`),② `tool_start` 抢先建轮。
    // 这里走 ②,因为它能直测 store(① 的样本在 channel-filter.test.ts)。
    applyEvent({
      type: "tool_start", projectId: PA, sessionId: C_A, messageId: "m-ghost", agentId: "ag_ghost",
      tool: { id: "t1", name: "board_write" },
    });
    expect(surface(PA, C_A)).toBe("internal");
    expect(clientBusy(PA, C_A)).toBe(false);
  });
});

describe("bug A · 没挂项目的对话与跨上下文(projectId === null 不是通配)", () => {
  it("**没挂项目的对话**:没有成员表也不影响判据(那一轮是用户触发的)⇒ 仍然算对方在回答", () => {
    // 批 4:旧「接待会话」现场(projectId: null + intakeActive)的对应物 =
    // 一条没挂项目的对话 —— 它有自己的 id,消息按 `sessionId` 认。
    openFixtureConversation({ id: C_OPEN });
    applyEvent({ type: "message_start", projectId: null, sessionId: C_OPEN, messageId: "m-i", role: "assistant", agentId: "bm" , source: "turn", trigger: { kind: "user" }});

    // ⚠️ **W2-④**:这一条以前靠「接待会话没有成员表 ⇒ 未知 agent 按 client」那条
    // 回退规则才成立;现在它先由 `trigger.kind === "user"` 那一支判掉,**与成员表
    // 无关**。回退规则(unknown 轮 + 没挂项目的对话)另有样本,见 channel-filter.test.ts。
    expect(surface(null, C_OPEN, ctx({ agents: [], intake: true }))).toBe("streaming");
    expect(clientBusy(null, C_OPEN, ctx({ agents: [], intake: true }))).toBe(true);
  });

  it("**负样本**:别的项目里在飞的轮不算这里的「对方在回答」(服务端的忙闩也是按上下文的)", () => {
    // 用户坐在 PA 的 C_A;排空器在 PB 的项目对话里叫醒了业务经理(汇报待办)
    applyEvent({ type: "message_start", projectId: PB, sessionId: C_B, messageId: "b-bm", role: "assistant", agentId: "bm" , source: "turn", trigger: { kind: "user" }});
    applyEvent({ type: "message_start", projectId: PB, sessionId: C_B, messageId: "b-wk", role: "assistant", agentId: "wk" , source: "turn", trigger: { kind: "todo", todoKind: "execute_work" }});

    expect(clientBusy(PA, C_A)).toBe(false);
    expect(surface(PA, C_A)).toBe("idle");
    // 而 PB 自己那一边该看见 —— 判据是**恒等比较**,两个方向都要有样本
    expect(surface(PB, C_B)).toBe("streaming");
  });

  it("**负样本**:`tool_start` 建出来的内部轮同样不算对方在回答(第二个建轮点)", () => {
    applyEvent({
      type: "tool_start", projectId: PA, sessionId: C_A, messageId: "m-tool", agentId: "wk",
      tool: { id: "t1", name: "board_write" },
    });
    expect(clientBusy(PA, C_A)).toBe(false);
    expect(surface(PA, C_A)).toBe("internal");
  });
});

describe("bug A · 顶部状态措辞(内部在跑要**说**出来,但不能骗用户说「你不能说话」)", () => {
  it("internal 渲染成「内部推进中」,且不出现在甲方通道的「推演中」措辞里", () => {
    const html = renderToStaticMarkup(createElement(SurfaceStatusIndicator, { status: "internal" }));
    expect(html).toContain("内部推进中");
    expect(html).not.toContain("推演中");
    // 提示必须说清「输入框可用」,并且**不许**承诺服务端做不到的事
    // (服务端的「项目忙」闩在整次级联期间持有,发送仍可能被拒 —— 见报告)
    expect(html).toContain("输入框保持可用");
    // 2026-11-20(v5 去角色化):「内部角色(…)在跑」→「组织内部在推进」;
    // 判据不变:说清输入框可用 + 如实说发送可能被拒。
    expect(html).toContain("可能被拒");
  });

  it("streaming 仍然是「推演中」(甲方通道那一条不许被这次改动改掉)", () => {
    const html = renderToStaticMarkup(createElement(SurfaceStatusIndicator, { status: "streaming" }));
    expect(html).toContain("推演中");
    expect(html).not.toContain("内部推进中");
  });
});
