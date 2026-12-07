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
 *   `#/chat`                                 业务经理的对话(对话历史 + 单条对话):裸地址 = 最近的一条
 *   `#/chat?conversation=c_1                 打开那一条对话;`conversation=new` = 新对话(发出第一句才建行)
 *   `#/projects`                             项目**列表**
 *   `#/projects?project=X&section=works       项目 X 的详情里的某个分段
 *   `#/projects?project=X&section=works&work=w_123   分段里的选中态(工作项 / 成员 / 工件)
 *   `#/memory`                               记忆
 *
 * ⚠️ **界面里没有「当前项目」**(2026-12-05,领域模型重构批 1)。用户原话:
 * 「项目是有列表的,项目详情展开才会看到各个工件 交付物啥的」—— 此前
 * project / works / artifacts / deliverables / members 五个一级路由的范围来自
 * store 里的一个全局选择,于是「一条地址只在你正好看着那个项目时才指对」。
 * 现在项目内的地址**一律自带项目**(`?project=`),页面不读 store 里的选择。
 *
 * ⚠️ **对话同样从地址来**(2026-12-06,领域模型重构批 4):打开哪一条对话 =
 * `#/chat?conversation=<id | new>`;界面里**没有「当前项目」**(`app/deepLink.ts` 那套项目坐标
 * 与它一起退场)。地址与 store 怎么对齐只有一处:`app/conversationAddress.ts`。
 *
 * ⚠️ **旧地址重定向**:`#/works?work=w_1&project=p_2` ⇒ `#/projects?project=p_2&section=works&work=w_1`
 * (`LEGACY_ROUTES`,本文件);`#/chat?project=X`(2026-12-05 到 12-06 之间的过渡形态)
 * ⇒ 项目 X 的项目对话(`decideConversationAddress` —— 它要等项目与对话两份列表,所以不在本文件)。
 * 消息里、文档里的深链不断;落地时地址栏改写成规范形状。
 *
 * ⚠️ **未知路由 ⇒ `chat`**,不是白屏。地址栏是外来的(用户手打、旧收藏、别人发的),
 * 而白屏在屏幕上与「应用坏了」一模一样;`chat` 至少是可用的,且不会谎称到达了某个页面。
 */
import { useCallback, useEffect, useRef, useState } from "react";
// 「新对话」在地址里的那个取值只有一处定义(对话这一层的判据层);这里只拿它拼地址。
import { NEW_CONVERSATION_PARAM } from "@/entities/conversations";
// 「这一页有没保存的修改」时拦一下导航(设置页的表单登记;判据在 leaveGuard.ts)。
import { leaveAllowed } from "./leaveGuard";

export type Route =
  | "chat"
  /* 「项目」(2026-12-05,领域模型重构批 1):项目是**一份列表**,点开一个才看到它的详情 ——
     概览 / 工作项 / 工件 / 交付物 / 成员 / 记录六个分段住在同一个路由的 `?section=` 里。 */
  | "projects"
  | "memory"
  | "settings"
  /* 「关于」不是页签(导航恒 3 项,见 `Sidebar` 的 `TABS`)—— 它由顶栏末尾
     那个 `?` 打开:一块说明书不该和三个工作区抢位置。 */
  | "about"
  /* 「Harness 管理」同样**没有页签**(2026-11-14 回场,不是翻 2026-10-06 那笔账:
     那一笔删的是「顶层平级的一站 + 一行角色页签」,用户裁决仍然成立)。它是一个
     跨角色的管理一屏(`features/harness/HarnessManagePage.tsx`),入口在成员面板的 harness 卡上,
     深链接 `#/harness?role=…` 可分享。 */
  | "harness";

/** 闭合集合 —— 解析与序列化共用,写错一个值 tsc 会报。 */
export const ROUTES: readonly Route[] = [
  "chat",
  "projects",
  "memory",
  "settings",
  "about",
  "harness",
];

/** 项目详情里的六个分段,顺序即页签顺序。 */
export type ProjectSection =
  | "overview"
  | "works"
  | "artifacts"
  | "deliverables"
  | "members"
  | "records";

export const PROJECT_SECTIONS: readonly ProjectSection[] = [
  "overview",
  "works",
  "artifacts",
  "deliverables",
  "members",
  "records",
];

/** 缺省分段 = 概览。**缺省值不写进地址**(`#/projects?project=X` 就是概览)。 */
export const PROJECT_SECTION_DEFAULT: ProjectSection = "overview";

/** 地址参数 → 分段(认不得的值回落缺省,不抛错 —— 地址是坐标,不是判据)。 */
export const isProjectSection = (v: string | null | undefined): v is ProjectSection =>
  (PROJECT_SECTIONS as readonly string[]).includes(v ?? "");

/** 一条地址落在项目详情的哪个分段。 */
export function sectionOf(loc: AppLocation): ProjectSection {
  const v = paramOf(loc, "section");
  return isProjectSection(v) ? v : PROJECT_SECTION_DEFAULT;
}

/** 「项目 X 的某个分段」的地址。选中态不带 —— 它们属于上一个分段。 */
export function toProjectSection(projectId: string, section: ProjectSection): AppLocation {
  return {
    route: "projects",
    params: section === PROJECT_SECTION_DEFAULT ? { project: projectId } : { project: projectId, section },
  };
}

/**
 * 在项目详情里**换一个项目**:留住「在看哪个分段」与它自己的视图切换(`view`),
 * 选中态(`work` / `artifact` / `member` / `blocker`)一律不带 —— 它们是上一个项目里的 id。
 * ⚠️ 判据只有这一处:左栏列表与「找不到项目」的出路都走它。
 */
export function switchProjectIn(loc: AppLocation, projectId: string): AppLocation {
  const params: Record<string, string> = { project: projectId };
  const section = paramOf(loc, "section");
  if (section !== null) params.section = section;
  const view = paramOf(loc, "view");
  if (view !== null) params.view = view;
  return { route: "projects", params };
}

export interface AppLocation {
  route: Route;
  /** 查询串里的键值(已 decode)。**只有该页面认得的键**会被解读,其余原样保留。 */
  params: Readonly<Record<string, string>>;
}

/**
 * 设置页的四个分段(2026-12-07,企业级打磨 P4),顺序即页签顺序。
 * 缺省 = 模型:第一次用的人被「还没接上模型」引到设置页时,落下的就是该填的那一段。
 */
export type SettingsSection = "models" | "duties" | "feishu" | "general";

export const SETTINGS_SECTIONS: readonly SettingsSection[] = ["models", "duties", "feishu", "general"];

export const SETTINGS_SECTION_DEFAULT: SettingsSection = "models";

export const isSettingsSection = (v: string | null | undefined): v is SettingsSection =>
  (SETTINGS_SECTIONS as readonly string[]).includes(v ?? "");

/** 一条地址落在设置页的哪个分段(认不得的值回落缺省)。 */
export function settingsSectionOf(loc: AppLocation): SettingsSection {
  const v = paramOf(loc, "section");
  return isSettingsSection(v) ? v : SETTINGS_SECTION_DEFAULT;
}

/** 「设置页的某个分段」的地址。与项目详情同一条规矩:**缺省值不写进地址**。 */
export function toSettingsSection(section: SettingsSection): AppLocation {
  return {
    route: "settings",
    params: section === SETTINGS_SECTION_DEFAULT ? {} : { section },
  };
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
 * 已退役的五个项目内路由(2026-12-05 起 `#/projects?section=` 的分段)。
 * `keep` = 沿用的参数;其余丢弃(它们属于那条不存在的路由,留着只会误导)。
 */
const LEGACY_ROUTES: Readonly<
  Record<string, { readonly section: ProjectSection; readonly keep: readonly string[] } | undefined>
> = {
  project: { section: "overview", keep: ["project", "blocker"] },
  works: { section: "works", keep: ["project", "work", "view", "artifact"] },
  artifacts: { section: "artifacts", keep: ["project", "artifact"] },
  deliverables: { section: "deliverables", keep: ["project", "view", "artifact"] },
  members: { section: "members", keep: ["project", "member"] },
};

function legacyLocation(
  legacy: { readonly section: ProjectSection; readonly keep: readonly string[] },
  params: Readonly<Record<string, string>>,
): AppLocation {
  const next: Record<string, string> = {};
  for (const key of legacy.keep) {
    const v = params[key];
    if (v !== undefined && v !== "") next[key] = v;
  }
  // 旧项目页是一整页;点名了某条阻塞的地址,在新结构里落在「记录」分段(阻塞住在那里)。
  const section = next.blocker !== undefined ? "records" : legacy.section;
  return section === PROJECT_SECTION_DEFAULT
    ? { route: "projects", params: next }
    : { route: "projects", params: { ...next, section } };
}

/**
 * 解析 `window.location.hash`(也接受不带 `#` 的、或者整条 URL 的尾巴)。
 * 未知路由 ⇒ `chat` 且**丢弃参数**(参数属于那条不存在的路由,留着只会误导)。
 * 旧的项目内路由 ⇒ 重定向到 `projects` 的对应分段(**纯函数** —— 测试直接比地址)。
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
  if (!isRoute(route)) {
    const legacy = LEGACY_ROUTES[route];
    if (legacy === undefined) return HOME;
    return legacyLocation(legacy, parseQuery(rawQuery));
  }

  return { route, params: parseQuery(rawQuery) };
}

function parseQuery(rawQuery: string): Record<string, string> {
  const params: Record<string, string> = {};
  for (const part of rawQuery.split("&")) {
    if (part === "") continue;
    const eq = part.indexOf("=");
    const key = safeDecode(eq >= 0 ? part.slice(0, eq) : part);
    const value = safeDecode(eq >= 0 ? part.slice(eq + 1) : "");
    if (key === "") continue;
    params[key] = value;
  }
  return params;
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

/**
 * 「某个项目的项目对话」的地址(领域模型重构批 4 · 2026-12-06)—— 项目页 / 概览的卡片
 * 「去这个项目和业务经理的对话」都走它。
 *
 * 知道那条对话的 id(`GET /api/projects` 每项带 `conversationId`)⇒ 直接给那一条;
 * 还没有那条对话(项目刚建、一个字没说过)⇒ 退到**旧的按项目的地址**(`#/chat?project=X`),
 * 由地址对齐那一处(`app/conversationAddress.ts`)落到它的项目对话或新对话。
 * ⚠️ 旧的按项目的地址**只从这里出**(另一处是语料来源 —— 它只知道自己挂在哪个项目)。
 */
export function toProjectConversation(project: {
  readonly id: string;
  readonly conversationId?: string | null;
}): AppLocation {
  const cid = project.conversationId;
  return cid !== undefined && cid !== null && cid !== ""
    ? toConversation(cid)
    : { route: "chat", params: { project: project.id } };
}

/** 读一个参数(`null` = 没有,与「空串」分开 —— 空串是**写了但没值**)。 */
export function paramOf(loc: AppLocation, key: string): string | null {
  const v = loc.params[key];
  return v === undefined ? null : v;
}

/** 改一个参数(`null` = 删掉它)。返回新对象,不改入参。 */
export function withParam(loc: AppLocation, key: string, value: string | null): AppLocation {
  const params: Record<string, string> = { ...loc.params };
  if (value === null) delete params[key];
  else params[key] = value;
  return { route: loc.route, params };
}

/** 换路由。**默认清空参数** —— 上一个页面的 `work=…` 在记忆页上是噪音。 */
export function toRoute(route: Route, params: Record<string, string> = {}): AppLocation {
  return { route, params };
}

/**
 * 「某一条对话」的地址。**对话页的地址只从这里写**(左栏点一行、行动区点项目名、
 * 「新对话」、别处「去它的对话」都走它)—— `conversation` 这个键名与 `new` 那个取值
 * 只在这里出现一次。
 *
 * `conversation` 这个键名只在这里(与下面的 `conversationInAddress`)出现;
 * 「新对话」那一个取值 `new` 在 `entities/conversations.ts`(`NEW_CONVERSATION_PARAM`)。
 *
 * @param conversationId `null` = 新对话(发出第一句才建行);裸 `#/chat` **不从这里出**
 *   (它表示「还没定,落到最近的一条」,只有导航项会落到那里)。
 */
export function toConversation(conversationId: string | null): AppLocation {
  return {
    route: "chat",
    params: { conversation: conversationId ?? NEW_CONVERSATION_PARAM },
  };
}

/** 地址点名的对话:`<id>` / `NEW_CONVERSATION_PARAM` / `null`(裸地址,还没定)。 */
export function conversationInAddress(loc: AppLocation): string | null {
  return loc.route === "chat" ? paramOf(loc, "conversation") : null;
}

const currentHash = (): string =>
  typeof window === "undefined" ? "#/chat" : window.location.hash;

/**
 * 路由 hook。**URL 是唯一真相**:组件不持有自己的副本,只读 `location.hash`。
 *
 * ⚠️ 不用 `react-router-dom`:它在仓库里**零引用**(装了没用),而这一层需要的
 * 只是「hash ↔ 结构」这一件事;引一个路由框架意味着引入它的一整套约定与测试面。
 * 等真需要嵌套路由 / loader 时再换,那时候换的是这个文件,不是几个页面。
 */
export function useAppLocation(): {
  loc: AppLocation;
  navigate: (loc: AppLocation) => void;
  setParam: (key: string, value: string | null) => void;
} {
  const [loc, setLoc] = useState<AppLocation>(() => parseHash(currentHash()));
  /**
   * 此刻已经落定的地址(与 `loc` 同值,但读得到**最新**的那一份)。
   * 两处用它:离开守卫要把地址改回去;`hashchange` 里认出「这次变更是 `navigate` 自己发起的」
   * (`navigate` 先过守卫、再改地址,所以到这里时目标与它相同 —— 不必再问一遍,
   * 否则守卫会把自己刚放行的那一次导航再拦下来)。
   */
  const locRef = useRef<AppLocation>(loc);
  locRef.current = loc;

  useEffect(() => {
    const sync = (): void => {
      const raw = currentHash();
      const parsed = parseHash(raw);
      const canonical = toHash(parsed);
      // **地址归一**:旧路由名(与非规范的参数顺序)落地即改写成规范地址 ——
      // 地址栏说的必须是它真正落到的那一页。用 `replaceState`:这是「同一个地址的
      // 另一种写法」,不是一次导航(不产生 hashchange、不往历史里塞一条)。
      if (raw !== canonical && typeof window !== "undefined") {
        window.history.replaceState(null, "", canonical);
      }
      // 离开守卫:浏览器的前进 / 后退、手改地址不经过 `navigate`,在这里问。
      // 拦下之后把地址改回当前这一页(`pushState` 不触发 hashchange,不会再来一遍),
      // `loc` 不动 ⇒ 页面不卸载,草稿还在。
      // ⚠️ 是 `pushState` 不是 `replaceState`:后退落到的那个条目就是要去的页,`replaceState`
      // 会把它**改写成当前页的地址** —— 每按一次后退就吃掉一条历史条目(按几下,之前去过的页
      // 就都回不去了)。压一条新的,原来的条目一个不动。
      if (canonical !== toHash(locRef.current) && !leaveAllowed(parsed) && typeof window !== "undefined") {
        window.history.pushState(null, "", toHash(locRef.current));
        return;
      }
      locRef.current = parsed;
      setLoc(parsed);
    };
    // 首帧之后补一次:**别的组件**可能已经改过 hash(此时本实例还没挂监听)。
    sync();
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);

  const navigate = useCallback((next: AppLocation) => {
    // 守卫说不走就不走(它自己会告诉用户为什么,并记下用户本来要去哪)。
    if (!leaveAllowed(next)) return;
    locRef.current = next;
    setLoc(next);
    if (typeof window !== "undefined" && window.location.hash !== toHash(next)) {
      window.location.hash = toHash(next);
    }
  }, []);

  const setParam = useCallback(
    (key: string, value: string | null) => {
      setLoc((prev) => {
        const next = withParam(prev, key, value);
        if (!leaveAllowed(next)) return prev;
        locRef.current = next;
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
