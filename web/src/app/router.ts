/**
 * 路由 —— **UI 状态住在地址里**
 *
 * ── 它治的是什么病 ────────────────────────────────────────────────
 *
 * 2026-10-26 的盘点:`App.tsx:64` 的路由是 `useState<Route>("chat")`,
 * `Members.tsx:915` 选中的成员是 `useState<string | null>(null)`,
 * `Works.tsx:1767` 选中的工作项也是页面私有的 useState —— 而 `react-router-dom`
 * 明明装了,零引用。
 *
 * 三件事因此做不到,而它们正是用户说的「系统性关联」:
 *   - **不可分享**:把「这个成员的对话」发给别人,对方打开只能到首页;
 *   - **刷新即失忆**:F5 之后回到第一个成员 / 第一条工作项,用户得重新找;
 *   - **不能互相指**:工作项里提到一个 agent、交付物里提到一条工作项,都没法变成链接。
 *
 * ⇒ 所以每个「可以被指的东西」得先**有地址**。这一层就是地址语法本身。
 *
 * ── 语法 ──────────────────────────────────────────────────────────
 *
 *   `#/works?work=w_123`     工作项页,选中了某条工作项
 *   `#/members?member=a_9`   成员页,选中了某个成员
 *   `#/project`              项目页(默认)
 *   `#/chat`                 业务经理的对话(全部项目);`?project=X` = 只看项目 X
 *
 * ⚠️ **「当前项目」仍然不住在路由参数里**:它是一个跨页面的选择(项目 / 工作项 /
 * 成员 / 记忆都看它),把它钉在某一条路由的查询串里,会让「切到工作项页换了个项目」
 * 这件事丢失。`#/chat?project=X` 里的 `project` 是**那条流的范围**(看哪个项目的对话),
 * 与别处一样是一枚「项目坐标」—— 落到 store 上只由 `useProjectCoordinate` 一处做。
 * (2026-12-05 之前 `chat` 不带任何参数:那时对话页 = 当前项目那一段。)
 *
 * ⚠️ **未知路由 ⇒ `chat`**,不是白屏。地址栏是外来的(用户手打、旧收藏、别人发的),
 * 而白屏在屏幕上与「应用坏了」一模一样;`chat` 至少是可用的,且不会谎称到达了某个页面。
 */
import { useCallback, useEffect, useState } from "react";

export type Route =
  | "chat"
  | "project"
  | "artifacts"
  /* 「交付物」(2026-11-29,041):一个项目的全部交付物在一处,带飞书地址与验收。
     用户原话「让我验收的东西,我都找不到在哪里……应该有一个专门的页面来展示项目
     交付物」。左栏第 5 项;`?view=`(待你验收 / 全部)与 `?artifact=` 进地址。 */
  | "deliverables"
  | "works"
  | "members"
  | "memory"
  | "settings"
  /* 「关于」不是第七个页签(导航恒 6 项,见 `TopBar` 的 `TABS`)—— 它由顶栏末尾
     那个 `?` 打开:一块说明书不该和六个工作区抢位置。 */
  | "about"
  /* 「Harness 管理」同样**没有页签**(2026-11-14 回场,不是翻 2026-10-06 那笔账:
     那一笔删的是「顶层平级的一站 + 一行角色页签」,用户裁决仍然成立)。它是一个
     跨角色的管理一屏(`routes/HarnessManage.tsx`),入口在成员页的 harness 卡上
     (`RoleHarnessDisclosure` 的 aside 链接),深链接 `#/harness?role=…` 可分享。 */
  | "harness";

/** 闭合集合 —— 解析与序列化共用,写错一个值 tsc 会报。 */
export const ROUTES: readonly Route[] = [
  "chat",
  "project",
  "artifacts",
  "deliverables",
  "works",
  "members",
  "memory",
  "settings",
  "about",
  "harness",
];

export interface AppLocation {
  route: Route;
  /** 查询串里的键值(已 decode)。**只有该页面认得的键**会被解读,其余原样保留。 */
  params: Readonly<Record<string, string>>;
}

export const HOME: AppLocation = { route: "chat", params: {} };

const isRoute = (s: string): s is Route => (ROUTES as readonly string[]).includes(s);

/** `decodeURIComponent` 会把 `%` 当成转义前缀 —— 手打一个裸 `%` 会让它抛错。 */
function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/**
 * 解析 `window.location.hash`(也接受不带 `#` 的、或者整条 URL 的尾巴)。
 * 未知路由 ⇒ `chat` 且**丢弃参数**(参数属于那条不存在的路由,留着只会误导)。
 */
export function parseHash(hash: string): AppLocation {
  let s = (hash ?? "").trim();
  const at = s.indexOf("#");
  if (at >= 0) s = s.slice(at + 1);
  if (s.startsWith("/")) s = s.slice(1);
  const q = s.indexOf("?");
  const rawRoute = q >= 0 ? s.slice(0, q) : s;
  const rawQuery = q >= 0 ? s.slice(q + 1) : "";
  const route = rawRoute === "" ? "chat" : safeDecode(rawRoute);
  if (!isRoute(route)) return HOME;

  const params: Record<string, string> = {};
  for (const part of rawQuery.split("&")) {
    if (part === "") continue;
    const eq = part.indexOf("=");
    const key = safeDecode(eq >= 0 ? part.slice(0, eq) : part);
    const value = safeDecode(eq >= 0 ? part.slice(eq + 1) : "");
    if (key === "") continue;
    params[key] = value;
  }
  return { route, params };
}

/**
 * 序列化成 `location.hash` 的形态(`#/` 前缀)。
 * 键按字典序排 —— 同一份状态只该有**一个**地址字符串(否则「地址相等」这件事不可判)。
 */
export function toHash(loc: AppLocation): string {
  const query = Object.entries(loc.params)
    .filter(([, v]) => v !== "")
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join("&");
  return query === "" ? `#/${loc.route}` : `#/${loc.route}?${query}`;
}

/** 读一个参数(`null` = 没有,与「空串」分开 —— 空串是**写了但没值**)。 */
export function paramOf(loc: AppLocation, key: string): string | null {
  const v = loc.params[key];
  return v === undefined ? null : v;
}

/** 「地址里的选中态」是否还成立 —— 页面用它判断**该不该清参数**。 */
export interface ProjectChangeState {
  /** 组件是否已经渲染过至少一次(`false` = 首帧)。 */
  mounted: boolean;
  /** 上一次见到的项目 id。 */
  projectId: string | null;
}

/**
 * 「换项目 ⇒ 地址里那两个指向旧项目的参数要清掉」这条判断。
 *
 * ⚠️ **首帧不清** —— 这是修一个真 bug:改版前页面挂载时就跑一遍
 * `setPicked(undefined)` / `setOpenId(null)`,于是 **`#/works?work=w_1`
 * 一打开就被抹掉**。深链接(发给别人 / F5 回来)是这一整层改动的**目的**,
 * 而症状是「页面就是没选中」—— 看着像用户自己点错了,不像 bug。
 *
 * ⚠️ **项目没变也不清** —— 只有真的换了项目,旧 id 才不再成立。
 *
 * ⚠️ **地址带来的换项目 ⇒ 不清**(2026-10-26,Wave 2e):深链接长这样
 * `#/works?work=w_1&project=p_2` —— **地址里的项目坐标**把应用带到 p_2,
 * 而 `?work=w_1` **本来就是给 p_2 写的**。若这里照「项目变了就清」处理,
 * 深链接落地后选中项会被自己抹掉 —— 症状是「点得动、跳得过去、就是没选中」,
 * 而这正是这一层改动**要修的那个 bug** 换个方向又犯一次。
 * ⇒ `addressProjectId` 就是那个坐标(= 新项目 ⇒ 这次换项目是**地址带来的**)。
 */
export function shouldClearSelection(
  state: ProjectChangeState,
  nextProjectId: string | null,
  addressProjectId?: string | null,
): boolean {
  if (!state.mounted) return false;
  if (state.projectId === nextProjectId) return false;
  // ⚠️ **地址带来的换项目** ⇒ 地址里选中的那一项是**给新项目写的** ⇒ 不清。
  if (addressProjectId !== undefined && addressProjectId === nextProjectId) return false;
  return true;
}

/** 改一个参数(`null` = 删掉它)。返回新对象,不改入参。 */
export function withParam(loc: AppLocation, key: string, value: string | null): AppLocation {
  const params: Record<string, string> = { ...loc.params };
  if (value === null) delete params[key];
  else params[key] = value;
  return { route: loc.route, params };
}

/** 换路由。**默认清空参数** —— 上一个页面的 `work=…` 在成员页上是噪音。 */
export function toRoute(route: Route, params: Record<string, string> = {}): AppLocation {
  return { route, params };
}

const currentHash = (): string =>
  typeof window === "undefined" ? "#/chat" : window.location.hash;

/**
 * 路由 hook。**URL 是唯一真相**:组件不持有自己的副本,只读 `location.hash`。
 *
 * ⚠️ 不用 `react-router-dom`:它在仓库里**零引用**(装了没用),而这一层需要的
 * 只是「hash ↔ 结构」这一件事;引一个路由框架意味着引入它的一整套约定与测试面。
 * 等真需要嵌套路由 / loader 时再换,那时候换的是这个文件,不是 6 个页面。
 */
export function useAppLocation(): {
  loc: AppLocation;
  navigate: (loc: AppLocation) => void;
  setParam: (key: string, value: string | null) => void;
} {
  const [loc, setLoc] = useState<AppLocation>(() => parseHash(currentHash()));

  useEffect(() => {
    const sync = (): void => setLoc(parseHash(currentHash()));
    // 首帧之后补一次:**别的组件**可能已经改过 hash(此时本实例还没挂监听)。
    sync();
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);

  const navigate = useCallback((next: AppLocation) => {
    const hash = toHash(next);
    setLoc(next);
    if (typeof window !== "undefined" && window.location.hash !== hash) {
      window.location.hash = hash;
    }
  }, []);

  const setParam = useCallback(
    (key: string, value: string | null) => {
      setLoc((prev) => {
        const next = withParam(prev, key, value);
        const hash = toHash(next);
        if (typeof window !== "undefined" && window.location.hash !== hash) {
          window.location.hash = hash;
        }
        return next;
      });
    },
    [],
  );

  return { loc, navigate, setParam };
}
