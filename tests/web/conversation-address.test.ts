/**
 * 对话地址 ↔ store(领域模型重构批 4 · 2026-12-06)—— 回归
 *
 * 对话页的地址是 `#/chat?conversation=<id | new>`,**地址是唯一真相**:打开哪一条对话从地址来,
 * 界面里不再有「当前项目」(`app/deepLink.ts` 那套项目坐标随之退场)。判据是纯函数
 * `decideConversationAddress`(`app/conversationAddress.ts`),hook 只是薄壳。这一份钉住:
 *
 *   1. **地址 → store**:点名了一条就打开它;已经开着就不动(不重取)。
 *   2. **store → 地址只有一种情形**:草稿的第一句发出去、服务端把新建的 id 带回来 ⇒ 地址跟上;
 *      ⚠️ **不能反过来推断** —— 「地址 new + store 开着 X」在「从对话 X 点『新对话』」时也成立,
 *      推断会把人弹回 X(写这一份时抓到的真 bug)。
 *   3. 地址跟上之后要**等地址真的到了**才清那一位:早一步清,下一帧看到「new + 开着 X」又回草稿。
 *   4. **裸地址**等历史列表回来再落定(最近的一条 / 新对话);列表没回来什么都不做
 *      (「还没查过」不是「没有对话」)。
 *   5. **旧地址 `?project=X`** 重定向到项目 X 的项目对话;项目不存在 ⇒ 项目页;还在加载 ⇒ 等。
 *   6. 人离开对话页之后草稿才落成 ⇒ 那一位就地清掉(回来时裸地址自己落到最近的一条)。
 *
 * 另钉一层源码:hook 是薄壳 —— 四种决定各自只做一件事,判据不散落在 effect 里。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { decideConversationAddress, type AddressInput } from "@/app/conversationAddress";
import type { ConversationSummaryView } from "@shared/types/platform";

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string): string => readFileSync(join(here, "..", "..", rel), "utf8");

const NOW = new Date(2026, 11, 6, 14, 0, 0).getTime();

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
    createdAt: NOW - 100_000,
    archivedAt: null,
    lastMessageAt: NOW - 1000,
    preview: null,
    unread: 0,
    ...o,
  };
}

const loadedList = [conv("c_latest"), conv("c_older"), conv("c_arch", { archivedAt: NOW })];

/** 一切已落定的常态:历史与项目都读到了。每个用例只改它要测的那几位。 */
function input(o: Partial<AddressInput> = {}): AddressInput {
  return {
    onChat: true,
    param: null,
    legacyProject: null,
    storeId: null,
    storeDraft: false,
    draftAdoptedId: null,
    conversationsLoaded: true,
    conversations: loadedList,
    projectsLoaded: true,
    projects: [],
    ...o,
  };
}

// ── ① 地址 → store ────────────────────────────────────────────

describe("对话地址 · 地址 → store", () => {
  it("地址点名了一条对话 ⇒ 打开它", () => {
    expect(decideConversationAddress(input({ param: "c_older", storeId: "c_latest" }))).toEqual({
      kind: "open",
      id: "c_older",
    });
  });

  it("已经开着那一条 ⇒ 不动(不重取、不闪一下「加载中」)", () => {
    expect(decideConversationAddress(input({ param: "c_latest", storeId: "c_latest" }))).toEqual({ kind: "none" });
  });

  it("地址写 new、store 开着别的对话 ⇒ 以地址为准:打开草稿", () => {
    expect(decideConversationAddress(input({ param: "new", storeId: "c_latest" }))).toEqual({
      kind: "open",
      id: null,
    });
  });

  it("已经在草稿上 ⇒ 不动", () => {
    expect(decideConversationAddress(input({ param: "new", storeDraft: true }))).toEqual({ kind: "none" });
  });

  it("地址上的 id 在历史里没有(一条消息都还没有 / 已归档)⇒ 照样打开 —— 历史列表不是白名单", () => {
    expect(decideConversationAddress(input({ param: "c_unknown" }))).toEqual({ kind: "open", id: "c_unknown" });
  });

  it("⚠️ 不在对话页 ⇒ 地址里的参数一律不作数(项目页带着 ?project= 不会被拽回对话页,也不会在后台打开一条对话)", () => {
    // 旧地址参数、对话参数、「新对话」各试一次 —— 在别的页上它们只是页面状态
    expect(
      decideConversationAddress(
        input({ onChat: false, legacyProject: "p_1", projects: [{ id: "p_1", conversationId: "c_p1" }] }),
      ),
    ).toEqual({ kind: "none" });
    expect(decideConversationAddress(input({ onChat: false, param: "c_older" }))).toEqual({ kind: "none" });
    expect(decideConversationAddress(input({ onChat: false, param: "new" }))).toEqual({ kind: "none" });
  });
});

// ── ②③ 草稿落成:store → 地址 ──────────────────────────────────

describe("对话地址 · 草稿落成(store → 地址,只有这一种情形)", () => {
  it("草稿的第一句发出去了、服务端把新 id 带回来 ⇒ 地址从 new 换成那条对话", () => {
    expect(
      decideConversationAddress(
        input({ param: "new", storeId: "c_new", storeDraft: false, draftAdoptedId: "c_new" }),
      ),
    ).toEqual({ kind: "navigate", conversation: "c_new" });
  });

  it("⚠️ 不能拿「store 开着一条对话」推断草稿落成:从对话 X 点「新对话」时长得一模一样 ⇒ 必须打开草稿", () => {
    // 真机形态:地址刚被改成 new,store 还停在 X(draftAdoptedId 是空的 —— 这不是草稿落成)
    expect(decideConversationAddress(input({ param: "new", storeId: "c_latest", draftAdoptedId: null }))).toEqual({
      kind: "open",
      id: null,
    });
  });

  it("草稿落成之后人已经点去了别的对话 ⇒ 那一位过期,不再把地址拽回去", () => {
    expect(
      decideConversationAddress(
        input({ param: "new", storeId: "c_latest", draftAdoptedId: "c_new" }),
      ),
    ).toEqual({ kind: "open", id: null });
  });

  it("地址跟上之后(地址 = 那条对话、store 也开着它)⇒ 清掉那一位", () => {
    expect(
      decideConversationAddress(input({ param: "c_new", storeId: "c_new", draftAdoptedId: "c_new" })),
    ).toEqual({ kind: "acknowledge" });
  });

  it("清掉之后回到常态:同一帧起不再产生任何决定", () => {
    expect(decideConversationAddress(input({ param: "c_new", storeId: "c_new" }))).toEqual({ kind: "none" });
  });

  it("那一位还在、而地址已经点名了别的对话 ⇒ 打开地址点名的那个(地址永远说了算;换一条时 store 自己清掉那一位)", () => {
    expect(
      decideConversationAddress(input({ param: "c_older", storeId: "c_new", draftAdoptedId: "c_new" })),
    ).toEqual({ kind: "open", id: "c_older" });
  });

  it("人离开对话页之后草稿才落成 ⇒ 那一位就地清掉", () => {
    expect(
      decideConversationAddress(
        input({ onChat: false, storeId: "c_new", draftAdoptedId: "c_new" }),
      ),
    ).toEqual({ kind: "acknowledge" });
    expect(decideConversationAddress(input({ onChat: false }))).toEqual({ kind: "none" });
  });
});

// ── ④ 裸地址 ──────────────────────────────────────────────────

describe("对话地址 · 裸地址 #/chat 落到哪", () => {
  it("历史列表回来了 ⇒ 最近的一条", () => {
    expect(decideConversationAddress(input())).toEqual({ kind: "navigate", conversation: "c_latest" });
  });

  it("最近的一条是归档的 ⇒ 落到最近的没归档的那条", () => {
    const list = [conv("c_arch", { archivedAt: NOW }), conv("c_live")];
    expect(decideConversationAddress(input({ conversations: list }))).toEqual({
      kind: "navigate",
      conversation: "c_live",
    });
  });

  it("一条对话都没有 ⇒ 新对话", () => {
    expect(decideConversationAddress(input({ conversations: [] }))).toEqual({
      kind: "navigate",
      conversation: "new",
    });
  });

  it("历史列表还没回来 ⇒ 什么都不做(「还没查过」不是「没有对话」)", () => {
    expect(decideConversationAddress(input({ conversationsLoaded: false, conversations: [] }))).toEqual({
      kind: "none",
    });
  });

  it("store 此刻开着的那条不参与裸地址的落定 —— 落点只看历史(刷新之后回到最近的一条)", () => {
    expect(decideConversationAddress(input({ storeId: "c_older" }))).toEqual({
      kind: "navigate",
      conversation: "c_latest",
    });
  });
});

// ── ⑤ 旧地址重定向 ────────────────────────────────────────────

describe("对话地址 · 旧地址 #/chat?project=X", () => {
  const projectList = [
    conv("c_p1", { kind: "project", projectId: "p_1" }),
    conv("c_latest"),
  ];

  it("⇒ 项目 X 的项目对话", () => {
    expect(
      decideConversationAddress(input({ legacyProject: "p_1", conversations: projectList })),
    ).toEqual({ kind: "navigate", conversation: "c_p1" });
  });

  it("历史还没回来、但项目列表带了 conversationId ⇒ 也能落定(两个读面给的是同一个 id)", () => {
    expect(
      decideConversationAddress(
        input({
          legacyProject: "p_1",
          conversationsLoaded: false,
          conversations: [],
          projects: [{ id: "p_1", conversationId: "c_p1" }],
        }),
      ),
    ).toEqual({ kind: "navigate", conversation: "c_p1" });
  });

  it("项目列表读到了、那个项目不在里面 ⇒ 去项目页(「找不到项目」的出路在那儿)", () => {
    expect(decideConversationAddress(input({ legacyProject: "p_x", projectsLoaded: true }))).toEqual({
      kind: "navigateProject",
      projectId: "p_x",
    });
  });

  it("项目列表还没读到 ⇒ 等一下(列表没到 ≠ 项目不存在)", () => {
    expect(decideConversationAddress(input({ legacyProject: "p_x", projectsLoaded: false }))).toEqual({
      kind: "none",
    });
  });

  it("项目在、它还没有对话(一个字没说过)⇒ 新对话", () => {
    expect(
      decideConversationAddress(
        input({ legacyProject: "p_2", conversations: [], projects: [{ id: "p_2" }] }),
      ),
    ).toEqual({ kind: "navigate", conversation: "new" });
  });

  it("项目在、历史还没回来 ⇒ 等历史回来再定", () => {
    expect(
      decideConversationAddress(
        input({ legacyProject: "p_2", conversationsLoaded: false, projects: [{ id: "p_2" }] }),
      ),
    ).toEqual({ kind: "none" });
  });
});

// ── 源码:hook 是薄壳 ──────────────────────────────────────────

describe("对话地址 · hook 只是薄壳", () => {
  const src = read("web/src/app/conversationAddress.ts");

  it("判据在纯函数里,hook 只按决定分派四种动作(各做一件事)", () => {
    const hook = src.slice(src.indexOf("export function useConversationAddress("));
    expect(hook).toContain('if (decision.kind === "open") void openConversation(decision.id);');
    expect(hook).toContain("navigate(toConversation(decision.conversation === NEW_CONVERSATION_PARAM ? null : decision.conversation));");
    expect(hook).toContain('else if (decision.kind === "acknowledge") acknowledgeDraftAdopted();');
    expect(hook).toContain('else if (decision.kind === "navigateProject") navigate(toProjectSection(decision.projectId, "overview"));');
    // 薄壳里不许再出现任何判据(「什么时候改地址」只住在纯函数里):整段只有分派那一个 if 链
    expect(hook.match(/\n\s+if \(/g)?.length).toBe(1);
  });

  it("草稿落成那一位是 store 显式记的,不是从「开着一条对话」推断的", () => {
    expect(src).toContain("if (input.draftAdoptedId !== null && input.draftAdoptedId === input.storeId) {");
    expect(src).toContain("if (!input.onChat) {");
  });

  it("「项目列表读到了过」只从 `projectsLoadedOf` 来(真的取到过一次才算)—— hook 里不拿「没在加载」顶替", () => {
    // 2026-12-06 走查抓到:拿「没在加载」顶替的那一版,整页加载 `#/chat?project=X` 时人被拽去项目页。
    expect(src).toContain("export function projectsLoadedOf(");
    expect(src).toContain('return state.projectsFetched && state.error?.code !== "projects_load_failed";');
    const hook = src.slice(src.indexOf("export function useConversationAddress("));
    expect(hook).toContain("const projectsLoaded = useProjectsStore((s) => projectsLoadedOf(s));");
    expect(hook).not.toContain("projectsLoading");
  });
});
