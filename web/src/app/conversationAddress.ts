/**
 * 对话地址(领域模型重构批 4 · 2026-12-06)—— `#/chat?conversation=<id | new>` 与
 * store 里「打开的是哪一条」之间的同步,**全应用只挂一次**(`App.tsx`)。
 *
 * 它取代 `app/deepLink.ts` 那套「项目坐标」。那时对话页没有自己的地址,范围住在 store 的
 * `projectId` 里,于是要一套「坐标落地切项目 / 过期清 / 首帧不清」的纪律去防两处打架。
 * 现在地址是唯一真相,规则只剩四条:
 *
 *   1. **地址 → store**:地址点名了一条对话(或「新对话」)⇒ 打开它(已经开着就不动)。
 *   2. **store → 地址**,只在一种情形:草稿发出了第一句、服务端把新建的 id 带回来 ——
 *      store 先落定(`applyEvent` 记下 `draftAdoptedId`),地址随即跟上
 *      (`?conversation=new` ⇒ `?conversation=<id>`),跟上了再由这里把那一位清掉。
 *      反过来(地址写 `new` 而 store 开着别的对话)永远以地址为准。
 *   3. **裸地址 `#/chat` 落到哪**:等历史列表回来 —— 最近的一条;一条都没有 ⇒ 新对话。
 *      列表没回来之前什么都不做(那时说「没有对话」是把「还没查过」渲染成「没有」)。
 *   4. **旧地址的重定向**:`#/chat?project=X`(2026-12-05 到 12-06 之间的过渡形态,只看项目 X
 *      的对话)⇒ 项目 X 的项目对话;项目在列表里找不到 ⇒ 项目页(那里有「找不到项目」的出路)。
 *      「读到了」= **真的取到过一次**(`projectsLoadedOf`):还没去取的那一帧不算 ——
 *      不然一个存在的项目也会被判成「不存在」(2026-12-06 走查抓到)。
 *
 * ⚠️ 判据是纯函数 `decideConversationAddress`(可直接单测),hook 只是薄壳 ——
 * 「什么时候改地址、什么时候改 store」每一条都出过事,不写在一串 effect 的隐含顺序里。
 */
import { useEffect, useMemo } from "react";
import {
  conversationInAddress,
  paramOf,
  toConversation,
  toProjectSection,
  type AppLocation,
} from "./router";
import {
  conversationAddressOf,
  initialConversationOf,
  NEW_CONVERSATION_PARAM,
  projectConversationIdOf,
} from "@/entities/conversations";
import type { ConversationSummaryView } from "@shared/types/platform";
import { useConversationsStore } from "@/stores/conversations";
import { useProjectsStore, type ProjectsState } from "@/stores/projects";

export type AddressDecision =
  /** 什么都不做(已经一致 / 还判不了) */
  | { readonly kind: "none" }
  /** 地址点名了一条对话(`id`)或新对话(`null`)⇒ 打开它 */
  | { readonly kind: "open"; readonly id: string | null }
  /** 该改地址了(裸地址落定 / 草稿落成 / 旧地址重定向) */
  | { readonly kind: "navigate"; readonly conversation: string }
  /** 地址已经跟上了草稿落成的那条对话 ⇒ 把 store 里那一位清掉 */
  | { readonly kind: "acknowledge" }
  /** 旧地址点名的项目不存在 ⇒ 去项目页 */
  | { readonly kind: "navigateProject"; readonly projectId: string };

export interface AddressInput {
  /** 此刻在不在对话页(不在的话地址里那两个参数不作数)。 */
  readonly onChat: boolean;
  /** 地址里的 `conversation=`(`null` = 没写)。 */
  readonly param: string | null;
  /** 地址里的 `project=`(旧的过渡形态;`null` = 没有)。 */
  readonly legacyProject: string | null;
  /** store 此刻打开的那条对话(`null` = 草稿或还没定)。 */
  readonly storeId: string | null;
  /** store 此刻是「新对话」草稿。 */
  readonly storeDraft: boolean;
  /** 草稿刚落成的那条对话(地址还没跟上;`null` = 没有这回事)。 */
  readonly draftAdoptedId: string | null;
  /** 历史列表至少成功取回过一次。 */
  readonly conversationsLoaded: boolean;
  /** 历史列表(非归档里最新的那条 = 裸地址的落点)。 */
  readonly conversations: readonly ConversationSummaryView[];
  /** 项目列表读到了过(空列表也算读到;读失败不算)。 */
  readonly projectsLoaded: boolean;
  readonly projects: readonly { readonly id: string; readonly conversationId?: string }[];
}

export function decideConversationAddress(input: AddressInput): AddressDecision {
  // ④ 草稿落成之后人已经离开对话页:那一位没人跟了 ⇒ 就地清掉(回来时裸地址自己会落到最近的一条)。
  if (!input.onChat) {
    return input.draftAdoptedId !== null ? { kind: "acknowledge" } : { kind: "none" };
  }
  const { param, legacyProject } = input;
  // ③④ 裸地址(与旧地址重定向)
  if (param === null || param === "") {
    if (legacyProject !== null) {
      const direct = projectConversationIdOf(input.conversations, legacyProject);
      const viaProject = input.projects.find((p) => p.id === legacyProject)?.conversationId ?? null;
      const target = direct ?? viaProject;
      if (target !== null) return { kind: "navigate", conversation: target };
      // 项目列表读到了、而那个项目不在里面 ⇒ 指向空气的地址:去项目页(「找不到项目」的出路在那儿)。
      // 还没读到 ⇒ 等一下(列表没到 ≠ 项目不存在)。
      if (input.projectsLoaded && !input.projects.some((p) => p.id === legacyProject)) {
        return { kind: "navigateProject", projectId: legacyProject };
      }
      // 项目在不在还不知道 ⇒ 等一下(「项目在、它还没有对话」要等项目列表证实它真的在)
      if (!input.projectsLoaded) return { kind: "none" };
      // 项目在、它还没有对话(一个字没说过)⇒ 等历史列表回来再定;历史也回来了还没有 ⇒ 新对话
      if (input.conversationsLoaded) return { kind: "navigate", conversation: NEW_CONVERSATION_PARAM };
      return { kind: "none" };
    }
    if (!input.conversationsLoaded) return { kind: "none" };
    // 归档的不算 —— 「只看没归档的」判据在 `initialConversationOf` 自己那里,这里不再写第二遍
    const latest = initialConversationOf(input.conversations);
    return latest === "new"
      ? { kind: "navigate", conversation: NEW_CONVERSATION_PARAM }
      : { kind: "navigate", conversation: latest.id };
  }
  const address = conversationAddressOf(param);
  // ② 地址写「新对话」
  if (address.kind === "new") {
    // 草稿刚落成(store 记着那一位、而且开着的就是它)⇒ 地址跟上。
    if (input.draftAdoptedId !== null && input.draftAdoptedId === input.storeId) {
      return { kind: "navigate", conversation: input.draftAdoptedId };
    }
    // 已经在草稿上 ⇒ 不动。其余一律以地址为准:store 开着别的对话 ⇒ 打开草稿
    // (⚠️ 不能反过来看「store 开着一条」就当地址该跟它走 —— 那会把「从对话 X 点新对话」弹回 X)。
    return input.storeDraft && input.storeId === null ? { kind: "none" } : { kind: "open", id: null };
  }
  if (address.kind === "id") {
    // 地址刚跟上草稿落成的那条 ⇒ 清掉那一位(这一步必须等地址真的到了再做的理由:
    //   早一步清,下一次渲染看到「地址 new + store 开着 X」就会把人带回草稿)。
    if (input.storeId === address.id) {
      return input.draftAdoptedId === address.id ? { kind: "acknowledge" } : { kind: "none" };
    }
    return { kind: "open", id: address.id };
  }
  return { kind: "none" };
}

/**
 * 项目列表**「读到了过」**= 真的取到过一次(`projectsFetched`)、而且没读失败(空列表也算读到)。
 * ⚠️ 不能拿「没在加载」顶替:页面刚打开、还没开始取的那一帧它也是真的 ——
 * 那会把一个存在的项目判成「不存在」(`#/chat?project=X` 整页加载时人被拽去项目页)。
 */
export function projectsLoadedOf(
  state: Pick<ProjectsState, "projectsFetched" | "error">,
): boolean {
  return state.projectsFetched && state.error?.code !== "projects_load_failed";
}

/**
 * 把地址与 store 对齐。**整个应用只挂一次**(`App.tsx`)—— 多处挂就会有多份「谁先改的」,
 * 地址与 store 来回抢。
 */
export function useConversationAddress(
  loc: AppLocation,
  navigate: (next: AppLocation) => void,
): void {
  const storeId = useConversationsStore((s) => s.conversationId);
  const storeDraft = useConversationsStore((s) => s.draft);
  const draftAdoptedId = useConversationsStore((s) => s.draftAdoptedId);
  const conversationsLoaded = useConversationsStore((s) => s.conversationsLoaded);
  const conversations = useConversationsStore((s) => s.conversations);
  const openConversation = useConversationsStore((s) => s.openConversation);
  const acknowledgeDraftAdopted = useConversationsStore((s) => s.acknowledgeDraftAdopted);
  const projects = useProjectsStore((s) => s.projects);
  const projectsLoaded = useProjectsStore((s) => projectsLoadedOf(s));
  const onChat = loc.route === "chat";
  const param = conversationInAddress(loc);
  const legacyProject = onChat ? paramOf(loc, "project") : null;
  const decision = useMemo(
    () =>
      decideConversationAddress({
        onChat, param, legacyProject, storeId, storeDraft, draftAdoptedId, conversationsLoaded,
        conversations, projectsLoaded, projects,
      }),
    [onChat, param, legacyProject, storeId, storeDraft, draftAdoptedId, conversationsLoaded, conversations, projectsLoaded, projects],
  );
  useEffect(() => {
    if (decision.kind === "open") void openConversation(decision.id);
    else if (decision.kind === "navigate") {
      navigate(toConversation(decision.conversation === NEW_CONVERSATION_PARAM ? null : decision.conversation));
    }
    else if (decision.kind === "acknowledge") acknowledgeDraftAdopted();
    else if (decision.kind === "navigateProject") navigate(toProjectSection(decision.projectId, "overview"));
  }, [decision, openConversation, acknowledgeDraftAdopted, navigate]);
}
