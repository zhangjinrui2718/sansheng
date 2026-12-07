/**
 * 对话历史的判据(领域模型重构批 4 · 2026-12-06)—— 回归
 *
 * 业务经理页 = **对话历史 + 单条对话**。左栏那份历史要回答四件事:按什么分组、这一行显示成
 * 什么、「等你 N」读哪里、多久以前;另有「打开哪一条」的两条判据。全部是纯函数
 * (`entities/conversations.ts`),这一份钉住:
 *
 *   1. 分组按**日历天**(今天不是「过去 24 小时」);归档最优先;空组不出现;组内不另排;
 *   2. 未来时刻(两边的时钟差几分钟)不说「-N 分钟前」、不落进「更早」;
 *   3. 「等你 N」读项目列表已有的计数 —— 同一个状态不许有两种说法;项目读不到 ⇒ `null`(不是 0);
 *   4. 裸地址落到最近的一条**没归档的**;一条都没有 ⇒ 新对话;
 *   5. 地址 ↔ 参数来回不改义。
 */
import { describe, expect, it } from "vitest";
import {
  conversationAddressOf,
  conversationGroupOf,
  conversationHeadingOf,
  conversationParamOf,
  conversationTitleOf,
  groupConversations,
  initialConversationOf,
  projectConversationIdOf,
  railGroupsOf,
  relativeTimeOf,
  waitingOf,
} from "@/entities/conversations";
import type { ConversationSummaryView, ProjectSummary } from "@shared/types/platform";

const T = (y: number, m: number, d: number, hh = 0, mm = 0): number => new Date(y, m - 1, d, hh, mm, 0, 0).getTime();
const DAY = 24 * 60 * 60 * 1000;

function conv(
  id: string,
  o: Partial<ConversationSummaryView> = {},
): ConversationSummaryView {
  return {
    id,
    kind: "open",
    projectId: null,
    projectName: null,
    title: `标题 ${id}`,
    deliverableArtifactId: null,
    createdAt: T(2026, 12, 1),
    archivedAt: null,
    lastMessageAt: T(2026, 12, 6, 9),
    preview: null,
    unread: 0,
    ...o,
  };
}

// ── 分组 ────────────────────────────────────────────────────────

describe("对话历史 · 分组(conversationGroupOf / groupConversations)", () => {
  const now = T(2026, 12, 6, 14, 0);

  it("「今天」按日历天算:今天 00:00 那条也算今天,不是「过去 24 小时」", () => {
    expect(conversationGroupOf(conv("a", { lastMessageAt: T(2026, 12, 6, 0, 0) }), now)).toBe("today");
    expect(conversationGroupOf(conv("a", { lastMessageAt: T(2026, 12, 6, 13, 59) }), now)).toBe("today");
  });

  it("昨天 23:59(才过了 14 小时)不在「今天」—— 在「7 天内」", () => {
    expect(conversationGroupOf(conv("a", { lastMessageAt: T(2026, 12, 5, 23, 59) }), now)).toBe("week");
    // 刚过午夜更明显:40 分钟前说的话属于「昨天」
    const justAfterMidnight = T(2026, 12, 6, 0, 30);
    expect(conversationGroupOf(conv("a", { lastMessageAt: T(2026, 12, 5, 23, 50) }), justAfterMidnight)).toBe("week");
  });

  it("7 天的边界:差一毫秒在「7 天内」,整 7 天在「更早」", () => {
    expect(conversationGroupOf(conv("a", { lastMessageAt: now - 7 * DAY + 1 }), now)).toBe("week");
    expect(conversationGroupOf(conv("a", { lastMessageAt: now - 7 * DAY }), now)).toBe("earlier");
    expect(conversationGroupOf(conv("a", { lastMessageAt: now - 6 * DAY }), now)).toBe("week");
  });

  it("未来时刻(时钟漂移)落「今天」,不落「更早」", () => {
    expect(conversationGroupOf(conv("a", { lastMessageAt: now + 5 * 60_000 }), now)).toBe("today");
  });

  it("归档最优先:今天说过话的归档对话也不在「今天」那一组", () => {
    expect(conversationGroupOf(conv("a", { archivedAt: now - 1000 }), now)).toBe("archived");
  });

  it("空组不出现;组序固定 今天 → 7 天内 → 更早 → 已归档;组内保持服务端给的顺序", () => {
    expect(groupConversations([], now)).toEqual([]);
    const todayNewest = conv("t2", { lastMessageAt: T(2026, 12, 6, 13) });
    const todayOlder = conv("t1", { lastMessageAt: T(2026, 12, 6, 8) });
    const week = conv("w", { lastMessageAt: T(2026, 12, 2, 8) });
    const archived = conv("z", { archivedAt: now - 1000, lastMessageAt: T(2026, 12, 6, 12) });
    const groups = groupConversations([todayNewest, archived, week, todayOlder], now);
    expect(groups.map((g) => [g.key, g.label])).toEqual([
      ["today", "今天"],
      ["week", "7 天内"],
      ["archived", "已归档"],
    ]);
    expect(groups[0]!.items.map((c) => c.id)).toEqual(["t2", "t1"]);
    expect(groups[2]!.items.map((c) => c.id)).toEqual(["z"]);
  });

  it("只有归档的 ⇒ 只有一组「已归档」(不渲染「今天 0 条」)", () => {
    const groups = groupConversations([conv("z", { archivedAt: now })], now);
    expect(groups.map((g) => g.key)).toEqual(["archived"]);
  });
});

// ── 多久以前 ────────────────────────────────────────────────────

describe("左栏的条目(railGroupsOf,2026-12-08 企业级打磨 P5):同一项目的交付对话折成一组", () => {
  const now = T(2026, 12, 6, 14, 0);
  const delivery = (id: string, projectId: string | null, at = T(2026, 12, 6, 9)): ConversationSummaryView =>
    conv(id, { kind: "delivery", projectId, projectName: projectId === "p_1" ? "项目甲" : "项目乙", title: `交付物 ${id}`, lastMessageAt: at });

  it("两条以上折成一个条目:位置 = 其中最新那条的位置,组里保持服务端给的顺序,时刻取最新那条", () => {
    const groups = railGroupsOf(
      [
        conv("c_free", { lastMessageAt: T(2026, 12, 6, 13) }),
        delivery("d_1", "p_1", T(2026, 12, 6, 12)),
        conv("c_p1", { kind: "project", projectId: "p_1", projectName: "项目甲", title: "项目甲", lastMessageAt: T(2026, 12, 6, 11) }),
        delivery("d_2", "p_1", T(2026, 12, 6, 10)),
        delivery("d_3", "p_1", T(2026, 12, 6, 9)),
      ],
      now,
    );
    expect(groups.map((g) => g.key)).toEqual(["today"]);
    const items = groups[0]!.items;
    expect(items.map((i) => i.kind)).toEqual(["conversation", "deliveries", "conversation"]);
    const cluster = items[1];
    expect(cluster).toMatchObject({ kind: "deliveries", projectId: "p_1", projectName: "项目甲", lastMessageAt: T(2026, 12, 6, 12) });
    expect((cluster as { conversations: readonly string[] }).conversations.map((c) => c.id)).toEqual(["d_1", "d_2", "d_3"]);
  });

  it("只有一条的不折(为一条东西多点一下展开不划算);没挂项目的交付对话也不折", () => {
    const items = railGroupsOf([delivery("d_1", "p_1"), delivery("d_x", null)], now)[0]!.items;
    expect(items.map((i) => i.kind)).toEqual(["conversation", "conversation"]);
  });

  it("不同项目的不混进同一组;组只在它所在的时间组里折(跨时间组的各归各)", () => {
    const groups = railGroupsOf(
      [
        delivery("a_1", "p_1", T(2026, 12, 6, 12)),
        delivery("b_1", "p_2", T(2026, 12, 6, 12)),
        delivery("b_2", "p_2", T(2026, 12, 6, 11)),
        delivery("a_2", "p_1", T(2026, 11, 20)),
        delivery("a_3", "p_1", T(2026, 11, 19)),
      ],
      now,
    );
    // 「今天」里项目甲只有一条(a_1)⇒ 它单独成行;它的另外两条在「更早」里,在那边折成一组
    expect(groups.map((g) => [g.key, g.items.map((i) => (i.kind === "deliveries" ? `D:${i.projectId}` : "c"))])).toEqual([
      ["today", ["c", "D:p_2"]],
      ["earlier", ["D:p_1"]],
    ]);
  });

  it("归档的组不折(那一组本来就看个数,每行都能单独取回)", () => {
    const groups = railGroupsOf(
      [delivery("d_1", "p_1"), delivery("d_2", "p_1")].map((c) => ({ ...c, archivedAt: T(2026, 12, 5) })),
      now,
    );
    expect(groups.map((g) => g.key)).toEqual(["archived"]);
    expect(groups[0]!.items.map((i) => i.kind)).toEqual(["conversation", "conversation"]);
  });
});

describe("对话历史 · 相对时间(relativeTimeOf)", () => {
  const now = T(2026, 12, 6, 14, 0);

  it("刚刚 / N 分钟前 / N 小时前", () => {
    expect(relativeTimeOf(now - 30_000, now)).toBe("刚刚");
    expect(relativeTimeOf(now - 5 * 60_000, now)).toBe("5 分钟前");
    expect(relativeTimeOf(now - 59 * 60_000, now)).toBe("59 分钟前");
    expect(relativeTimeOf(now - 3 * 3_600_000, now)).toBe("3 小时前");
  });

  it("同一天但超过 24 小时不可能;跨了午夜的小时数说「昨天」而不是「15 小时前」", () => {
    // 现在 14:00;昨天 23:00 是 15 小时前 —— 按小时读是对的,但「昨天」才是人说的话
    expect(relativeTimeOf(T(2026, 12, 5, 23, 0), now)).toBe("昨天");
    expect(relativeTimeOf(T(2026, 12, 5, 10, 0), now)).toBe("昨天");
  });

  it("更早:今年只写月日,去年带年份", () => {
    expect(relativeTimeOf(T(2026, 12, 4, 13, 0), now)).toBe("12月4日");
    expect(relativeTimeOf(T(2026, 1, 2, 9, 0), now)).toBe("1月2日");
    expect(relativeTimeOf(T(2025, 12, 20, 9, 0), now)).toBe("2025年12月20日");
  });

  it("未来时刻说「刚刚」,不说「-3 分钟前」", () => {
    expect(relativeTimeOf(now + 3 * 60_000, now)).toBe("刚刚");
  });
});

// ── 这一行显示成什么 · 等你 N ────────────────────────────────────

describe("对话历史 · 标题与「等你 N」", () => {
  it("标题只有一处来源(服务端);读面没算出来时如实叫「对话」,不编名字", () => {
    expect(conversationTitleOf(conv("a", { title: "GMSR 攻略" }))).toBe("GMSR 攻略");
    expect(conversationTitleOf(conv("a", { title: null }))).toBe("对话");
  });

  it("没挂项目的对话「等你」恒为 0", () => {
    expect(waitingOf(conv("a", { projectId: null }), [])).toBe(0);
  });

  it("「等你 N」= 项目列表那一行的 待答 + 待验收(不在历史里再算一遍)", () => {
    const projects = [
      { id: "p_1", counts: { pendingQuestions: 2, pendingAcceptance: 1 } } as unknown as ProjectSummary,
    ];
    expect(waitingOf(conv("a", { projectId: "p_1" }), projects)).toBe(3);
    expect(waitingOf(conv("b", { projectId: "p_1" }), [{ id: "p_1", counts: {} } as unknown as ProjectSummary])).toBe(0);
  });

  it("项目列表里找不到那个项目 ⇒ null(读不到 ≠ 0)", () => {
    expect(waitingOf(conv("a", { projectId: "p_x" }), [])).toBeNull();
  });
});

// ── 打开哪一条 ──────────────────────────────────────────────────

describe("打开哪一条(initialConversationOf / projectConversationIdOf)", () => {
  const at = T(2026, 12, 6, 9);

  it("裸地址落到列表第一行(服务端已按最新在前排);不在前端另排", () => {
    const list = [conv("older", { lastMessageAt: at - 1000 }), conv("newer", { lastMessageAt: at })];
    expect(initialConversationOf(list)).toEqual({ id: "older" });
  });

  it("最新的一条是归档的 ⇒ 落到最近的没归档的那条(收起来的不该被自动打开)", () => {
    const list = [conv("arch", { archivedAt: at, lastMessageAt: at }), conv("live", { lastMessageAt: at - 1000 })];
    expect(initialConversationOf(list)).toEqual({ id: "live" });
  });

  it("一条都没有 / 只有归档的 ⇒ 新对话", () => {
    expect(initialConversationOf([])).toBe("new");
    expect(initialConversationOf([conv("arch", { archivedAt: at })])).toBe("new");
  });

  it("某个项目的项目对话:只认 kind=project 的那条(同项目的交付对话不算)", () => {
    const list = [
      conv("d", { kind: "delivery", projectId: "p_1" }),
      conv("m", { kind: "project", projectId: "p_1" }),
    ];
    expect(projectConversationIdOf(list, "p_1")).toBe("m");
    expect(projectConversationIdOf(list, "p_2")).toBeNull();
  });
});

// ── 地址 ↔ 参数 ────────────────────────────────────────────────

describe("地址里的 conversation=(conversationAddressOf / conversationParamOf)", () => {
  it("new = 新对话;<id> = 那一条;没写 / 空串 = 还没定", () => {
    expect(conversationAddressOf("new")).toEqual({ kind: "new" });
    expect(conversationAddressOf("c_abc")).toEqual({ kind: "id", id: "c_abc" });
    expect(conversationAddressOf(null)).toEqual({ kind: "undecided" });
    expect(conversationAddressOf("")).toEqual({ kind: "undecided" });
  });

  it("来回不改义", () => {
    expect(conversationParamOf(conversationAddressOf("new"))).toBe("new");
    expect(conversationParamOf(conversationAddressOf("c_abc"))).toBe("c_abc");
    expect(conversationParamOf(conversationAddressOf(null))).toBeNull();
  });
});

describe("页头标题 · 读不到的对话不叫「新对话」(2026-12-06 无头浏览器走查抓到)", () => {
  const base = {
    draft: false,
    title: null as string | null,
    projectId: null as string | null,
    projectNameOf: (_id: string): string | null => null,
    known: false,
    unreadable: false,
  };

  it("地址点名了一个此刻读不到的对话(没有哪个读面认识它、消息读面读失败)⇒「对话读不到」", () => {
    // 走查现场:`#/chat?conversation=c_nope` 的页头写着「新对话」,消息区却是「对话读不到:对话不存在」
    expect(conversationHeadingOf({ ...base, draft: false, unreadable: true })).toBe("对话读不到");
    // 对照:读面还在路上(没失败)⇒「正在打开…」;认识它、只是没有名字 ⇒「对话」
    expect(conversationHeadingOf(base)).toBe("正在打开…");
    expect(conversationHeadingOf({ ...base, known: true })).toBe("对话");
  });

  it("草稿期仍叫「新对话」;有标题用标题 —— 这两样不受影响", () => {
    expect(conversationHeadingOf({ ...base, draft: true })).toBe("新对话");
    expect(conversationHeadingOf({ ...base, draft: true, unreadable: true })).toBe("新对话");
    expect(conversationHeadingOf({ ...base, title: "一个标题" })).toBe("一个标题");
  });
});
