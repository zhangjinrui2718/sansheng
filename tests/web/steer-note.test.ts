/**
 * 补话 · 前端(2026-11-25)· 回归
 *
 * ── 这个机制补的是什么 ──────────────────────────────────────────
 *
 * 后端能往正在跑的回合里补话(见 `tests/platform/steer.test.ts`),但界面上
 * 此前**够不着**:业务经理回答期间输入框是禁用的 —— 忙时排队(036)只有在
 * 刷新之后、或从别的对话线发话时才触发。现在:
 *
 *   ① 回答期间输入框**可发**(内部角色在跑不许锁输入框 —— bug A 的纪律原样保留);
 *   ② 状态行说清「现在发的话会补进这一轮」,且**只在补得进去的那一轮上说**
 *      (甲方亲自触发的回合、就在这条对话上);别的轮不许冒充;
 *   ③ `message_steered` 提示行:与「已排队」互斥、回合收尾即过期、只在当前对话上。
 *
 * ── 2026-12-06(领域模型重构批 4):这次迁移换了什么键 ────────────────
 *
 *   - 「同一项目下的两条线」(MAIN / THREAD)换成两条**独立的对话**(C / OTHER):
 *     「这条线上」的判定键从 `sessionId`(项目下的线)换成对话 id —— 事件上的
 *     `sessionId` 本来就是对话 id,判据的字面没变,变的是「线」的所指;
 *   - 事件夹具补 `sessionId`(消息类事件必填);socket 挂到连接域
 *     (`useConnectionStore.attachSocket`);store 换域(`useConversationsStore`);
 *   - ChatSurface 那条源码级断言里 `t.sessionId === sessionId` 退场:
 *     「就在这条对话上」现在由 `channelActivityOf(live, ctx, projectId, conversationId)`
 *     的线过滤承担(在进 `steerable` 判据**之前**就筛过了);提示行「只在当前对话」
 *     的守卫从页面搬进了 store(`stores/events.ts` 只记当前这条对话的提示)——
 *     两处都在下面按新位置钉住。
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ServerEvent } from "@shared/types/platform";
import { ChatComposer } from "@/features/chat/ChatComposer";
import { useConversationsStore, type Turn } from "../../web/src/stores/conversations.js";
import { useConnectionStore } from "../../web/src/stores/connection.js";
import { applyEvent } from "../../web/src/stores/events.js";
import { openFixtureConversation, resetStores } from "./_store";
import { PlatformSocket } from "@/lib/ws";
import * as api from "@/lib/api";

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  // 批 4:`getIntakeLive` 已随没挂项目的对话读面一起删除;没挂项目的对话读
  // `getConversationLive`,挂了项目的读 `getProjectLive` —— 两个都拦下。
  return { ...actual, getProjectLive: vi.fn(), getConversationLive: vi.fn() };
});

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string): string => readFileSync(join(here, "..", "..", rel), "utf8");

/** 只留**可见正文**:去掉标签(属性跟在一起一起走)与 SSR 插的 `<!-- -->`。 */
const visible = (html: string): string =>
  html.replace(/ title="[^"]*"/g, "").replace(/<!-- -->/g, "").replace(/<[^>]*>/g, "");

const P = "p1";
/** 此刻打开的这条对话 —— 事件上的 `sessionId` 说的是它。 */
const C = "c-main";
/** 别的对话(不打开的那条)—— 负样本用。 */
const OTHER = "c-other";

/** 一条在飞的轮(建轮封套带 `trigger` —— `channelOf` 读它判通道)。 */
function liveTurn(over: Partial<Turn> = {}): Turn {
  return {
    id: "m1",
    projectId: P,
    sessionId: C,
    role: "assistant",
    blocks: [{ kind: "text", text: "我正在查…" }],
    startedAt: 1_700_000_000_000,
    agentId: "bm",
    origin: { source: "turn", trigger: { kind: "user" } },
    ...over,
  } as Turn;
}

const note = (type: "message_steered" | "message_queued", projectId = P, sessionId = C): ServerEvent =>
  ({ type, projectId, sessionId, messageId: "m-steer" });

/** 与 `PlatformSocket` 同形的假 socket(`attachSocket` 要读状态、订状态)。 */
const fakeSocket = {
  send: () => true,
  getStatus: () => "open" as const,
  onStatus: () => () => {},
} as unknown as PlatformSocket;

beforeEach(() => {
  resetStores();
  openFixtureConversation({ id: C, projectId: P });
  useConnectionStore.getState().attachSocket(fakeSocket);
});

// ── ③ store:提示行 ───────────────────────────────────────────────

describe("store · message_steered 提示", () => {
  it("当前对话 ⇒ 记下提示(渲染层据此显示「已补进当前这一轮」)", () => {
    applyEvent(note("message_steered"));
    expect(useConversationsStore.getState().steeredNote).toEqual({
      projectId: P, sessionId: C, messageId: "m-steer",
    });
  });

  it("与「已排队」互斥:同一句先报排队、后报补进 ⇒ 排队提示让位", () => {
    applyEvent(note("message_queued"));
    expect(useConversationsStore.getState().queuedNote).not.toBeNull();
    applyEvent(note("message_steered"));
    expect(useConversationsStore.getState().queuedNote, "补进去了就不该再说「已排队」").toBeNull();
    expect(useConversationsStore.getState().steeredNote).not.toBeNull();
  });

  it("负样本:别的对话的提示不记(别处的提示不该在这里冒一行)", () => {
    applyEvent(note("message_steered", P, OTHER));
    expect(useConversationsStore.getState().steeredNote).toBeNull();
  });

  it("当前对话一次 `agent_end` 即过期;别的对话收口不动它", () => {
    applyEvent(note("message_steered"));
    applyEvent({ type: "agent_end", projectId: P, sessionId: OTHER, ts: 1 });
    expect(useConversationsStore.getState().steeredNote, "别的对话的回合收口与这句话无关").not.toBeNull();
    applyEvent({ type: "agent_end", projectId: P, sessionId: C, ts: 2 });
    expect(useConversationsStore.getState().steeredNote, "这一轮结束了,提示不再描述现在").toBeNull();
  });
});

// ── ① 回答期间输入框可发 ────────────────────────────────────────

describe("回答期间输入框可发(此前被禁用 —— 排队只有刷新之后才够得着)", () => {
  it("store:甲方通道有在飞的轮时 `sendMessage` 照发(它从来没有 busy 闸,钉住这一点)", () => {
    const t = liveTurn();
    useConversationsStore.setState({ inFlight: { m1: t }, inFlightOrder: ["m1"] });
    expect(useConversationsStore.getState().sendMessage("等一下,需求改了")).toBe(true);
    // 那句话乐观上屏了(用户不会觉得它被吞了)。
    expect(useConversationsStore.getState().turns.some((x) => x.id.startsWith("u_"))).toBe(true);
  });

  it("页面:`send()` 不再因 `clientBusy` 拦,输入框的禁用也不再看它", () => {
    const src = read("web/src/features/chat/ChatSurface.tsx");
    // 剥注释后判 —— 判据那句话本身就写在注释里,不剥等于判据把自己判红。
    const stripped = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    expect(stripped, "旧写法:甲方通道在跑就发不出去").not.toContain("!text || clientBusy ||");
    expect(stripped).toContain("if (!text || !hasKey || !hasContext) return false;");
    expect(stripped, "输入框的禁用只剩两档真实理由").toContain("disabled={!hasKey || !hasContext}");
    expect(stripped, "`reason` 里不该再有 streaming 那一档来自甲方通道在跑")
      .not.toMatch(/clientBusy\s*\?\s*"streaming"/);
  });

  it("输入框组件:对方正在回答时发送键可按、写着「发送」,不再是「推演中…」", () => {
    const html = visible(renderToStaticMarkup(createElement(ChatComposer, {
      value: "改需求",
      onChange: () => undefined,
      onSubmit: () => true,
      onInterrupt: () => undefined,
      interruptible: true,
      steerable: true,
    })));
    expect(html).toContain("发送 ⏎");
    expect(html, "输入框可用时不许还写着「推演中」").not.toContain("推演中");
    expect(html, "textarea 不被禁用").not.toMatch(/<textarea[^>]*disabled/);
  });
});

// ── ② 状态行:只在补得进去的那一轮上说 ──────────────────────────

describe("状态行 · 「现在发的话会补进这一轮」", () => {
  function line(props: Record<string, unknown>): string {
    return visible(renderToStaticMarkup(
      createElement(ChatComposer as (p: Record<string, unknown>) => ReactElement, {
        value: "", onChange: () => undefined, onSubmit: () => true, ...props,
      }),
    ));
  }

  it("正样本:对方正在回答、输入框可用 ⇒ 说清这句话会补进这一轮(并保留 Esc 中断)", () => {
    const text = line({ steerable: true, interruptible: true });
    expect(text).toContain("正在回答");
    expect(text).toContain("现在发的话会补进这一轮");
    expect(text).toContain("Esc 中断");
  });

  it("负样本:刷新之后(本地轮表空、服务端还在跑)补不补得进去不知道 ⇒ 不许说「会补进」", () => {
    const text = line({ steerable: false, interruptible: true });
    expect(text, "不知道走哪条路就别说会补进 —— 那是一句假话").not.toContain("会补进");
    expect(text).toContain("有回合在跑");
  });

  it("负样本:连接断着 / 输入框真被禁用时,状态行说那两件事,不说补话", () => {
    expect(line({ steerable: true, connection: "closed" })).not.toContain("会补进");
    expect(line({ steerable: true, disabled: true, reason: "noKey" })).not.toContain("会补进");
  });

  it("页面的判据与服务端同源:只有**甲方触发**且**就在这条对话上**的轮才算补得进去", () => {
    const src = read("web/src/features/chat/ChatSurface.tsx").replace(/\/\*[\s\S]*?\*\//g, "");
    // 「甲方触发」那一半:判据原样(trigger.kind === "user")。
    expect(src).toMatch(
      /activity\.client\.some\(\s*\(t\) =>\s*t\.origin\.source === "turn" && t\.origin\.trigger\.kind === "user",?\s*\)/,
    );
    // 「就在这条对话上」那一半(批 4 起):activity 在进 steerable 判据**之前**就按
    // 打开的那条对话筛过了(`channelActivityOf` 的线过滤),页面不再重复判一次。
    expect(src, "「这条对话上」由 activity 的对话过滤承担").toMatch(
      /channelActivityOf\(live,\s*ctx,\s*projectId,\s*conversationId\)/,
    );
    expect(src).toContain("steerable={steerable}");
    // 占位文案与提示行都要有(不然用户不知道现在发的话走哪一条)。
    expect(src).toContain("现在发的话会补进这一轮…");
    // 提示行:页面按「store 记了才渲染」;「只记当前这条对话」的守卫在 store 侧
    // (`stores/events.ts`),由上面 store 那一组用例钉行为,这里钉守卫的位置。
    expect(src).toMatch(/steeredNote !== null && \(/);
    expect(read("web/src/stores/events.ts")).toMatch(/session !== st\.conversationId/);
  });
});
