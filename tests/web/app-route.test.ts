/**
 * `app/router.ts` 的判据 —— 「UI 状态住在地址里」这件事必须可验
 *
 * 四条要钉住的东西:
 *   ① **地址 ↔ 状态是可逆的**(解析 → 序列化 → 解析,得到同一份);
 *   ② **坏地址不白屏**(未知路由 ⇒ `chat`,而不是 undefined 的分支);
 *   ③ **它真的被接上了**(App 不再自己 `useState<Route>`,成员页的选中项读地址)。
 *      ③ 单独写一条源码级断言 —— 一个没人调用的 `app/router.ts` 与本文件描述的
 *      行为在界面上完全一样,而「代码里写了逻辑 ≠ 它有读者」是这仓库的复发性事故。
 *   ④ **旧地址重定向**(2026-12-05,领域模型重构批 1):项目是列表 → 点开看详情,
 *      原来的 project / works / artifacts / deliverables / members 五个一级路由退场;
 *      消息里、文档里的旧深链必须还落得到点上(带着项目与选中态)。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  HOME,
  PROJECT_SECTIONS,
  ROUTES,
  isProjectSection,
  paramOf,
  parseHash,
  sectionOf,
  switchProjectIn,
  toHash,
  toProjectSection,
  toRoute,
  withParam,
} from "../../web/src/app/router";

const source = (rel: string): string =>
  readFileSync(resolve(__dirname, "../../web/src", rel), "utf8");

describe("parseHash — 地址 → 状态", () => {
  it("空地址 ⇒ 对话页(默认),不是白屏", () => {
    expect(parseHash("")).toEqual(HOME);
    expect(parseHash("#")).toEqual({ route: "chat", params: {} });
    expect(parseHash("#/")).toEqual({ route: "chat", params: {} });
  });

  it("三个页签 + 设置 + 关于 + harness 管理都能解析(闭合集合与 ROUTES 同源)", () => {
    for (const r of ROUTES) expect(parseHash(`#/${r}`).route).toBe(r);
    // 2026-12-05(领域模型重构批 1):10 → 6 —— 导航 3 项(业务经理 / 项目 / 记忆);
    // 工作项 / 工件 / 交付物 / 成员成为项目详情里的分段,不再是一级路由。
    expect(ROUTES).toHaveLength(6); // 3 页签 + settings(顶栏图标)+ about(? 打开)+ harness(无页签)
    expect([...ROUTES].slice(0, 3)).toEqual(["chat", "projects", "memory"]);
  });

  it("查询串进 params,且已解码", () => {
    expect(parseHash("#/projects?project=p_123&work=w_123")).toEqual({
      route: "projects",
      params: { project: "p_123", work: "w_123" },
    });
    expect(parseHash("#/projects?section=members&member=a%2F9")).toEqual({
      route: "projects",
      params: { section: "members", member: "a/9" },
    });
  });

  it("整条 URL 也能喂进来(别人贴链接时前面还带着 origin)", () => {
    expect(parseHash("http://127.0.0.1:2718/#/projects?project=p_1&section=members&member=a_9")).toEqual({
      route: "projects",
      params: { project: "p_1", section: "members", member: "a_9" },
    });
  });

  it("未知路由 ⇒ 对话页,且**丢弃**陌生参数(它们属于那条不存在的路由)", () => {
    expect(parseHash("#/nope?x=1")).toEqual(HOME);
    // 变异自检:若把未知路由当成「保留参数」,这里就会变成 { route:"chat", params:{x:"1"} }
    expect(parseHash("#/nope?x=1").params).not.toHaveProperty("x");
  });

  it("裸 `%` 不抛错(手打地址/旧收藏都可能带它)", () => {
    expect(() => parseHash("#/projects?work=100%")).not.toThrow();
    expect(parseHash("#/projects?work=100%").params["work"]).toBe("100%");
  });

  it("空键被跳过(`?=x` 不是一条参数)", () => {
    expect(parseHash("#/projects?=x").params).toEqual({});
  });
});

describe("旧地址重定向 —— 五个退役的项目内路由", () => {
  it("每一条都落到项目详情的对应分段,项目与选中态原样带过去", () => {
    expect(parseHash("#/project?project=p_1")).toEqual({ route: "projects", params: { project: "p_1" } });
    expect(parseHash("#/works?work=w_1&project=p_2")).toEqual({
      route: "projects",
      params: { project: "p_2", section: "works", work: "w_1" },
    });
    expect(parseHash("#/artifacts?project=p_1&artifact=art_7")).toEqual({
      route: "projects",
      params: { project: "p_1", section: "artifacts", artifact: "art_7" },
    });
    expect(parseHash("#/deliverables?view=all&project=p_1")).toEqual({
      route: "projects",
      params: { project: "p_1", section: "deliverables", view: "all" },
    });
    expect(parseHash("#/members?member=a_9&project=p_1")).toEqual({
      route: "projects",
      params: { project: "p_1", section: "members", member: "a_9" },
    });
  });

  it("⚠️ 旧地址不带项目 ⇒ 落到那个分段、但不替它挑项目(界面里没有「当前项目」了)", () => {
    expect(parseHash("#/works?work=w_1")).toEqual({
      route: "projects",
      params: { section: "works", work: "w_1" },
    });
    expect(parseHash("#/project")).toEqual({ route: "projects", params: {} });
    expect(parseHash("#/members")).toEqual({ route: "projects", params: { section: "members" } });
  });

  it("旧项目页点名了某条阻塞 ⇒ 落到「记录」分段(阻塞住在那里)", () => {
    expect(parseHash("#/project?blocker=b_1&project=p_1")).toEqual({
      route: "projects",
      params: { project: "p_1", section: "records", blocker: "b_1" },
    });
  });

  it("不属于那条旧路由的参数被丢弃(留着只会误导)", () => {
    expect(parseHash("#/works?member=a_9&project=p_1")?.params).toEqual({
      project: "p_1",
      section: "works",
    });
    // 变异自检:重定向只认 ROUTES 之外的旧名字,认不得的仍然是 chat
    expect(parseHash("#/work?work=w_1")).toEqual(HOME);
  });

  it("重定向后的地址能被序列化成规范形状,再解析回来不丢东西", () => {
    const redirected = parseHash("#/works?work=w_1&project=p_2");
    expect(toHash(redirected)).toBe("#/projects?project=p_2&section=works&work=w_1");
    expect(parseHash(toHash(redirected))).toEqual(redirected);
  });
});

describe("项目详情的分段(闭集 / 缺省 / 换项目)", () => {
  it("闭集六项,顺序即页签顺序", () => {
    expect(PROJECT_SECTIONS).toEqual(["overview", "works", "artifacts", "deliverables", "members", "records"]);
    expect(isProjectSection("works")).toBe(true);
    expect(isProjectSection("nope")).toBe(false);
    expect(isProjectSection(null)).toBe(false);
  });

  it("分段地址:缺省那一面(概览)不写进地址", () => {
    expect(toProjectSection("p_1", "overview")).toEqual({ route: "projects", params: { project: "p_1" } });
    expect(toProjectSection("p_1", "records")).toEqual({
      route: "projects",
      params: { project: "p_1", section: "records" },
    });
    expect(sectionOf(toProjectSection("p_1", "overview"))).toBe("overview");
    expect(sectionOf({ route: "projects", params: { project: "p_1", section: "nope" } })).toBe("overview");
  });

  it("⚠️ 换项目:留住分段与视图切换,选中态一律不带(它们是上一个项目里的 id)", () => {
    const on = parseHash("#/projects?project=p_1&section=works&work=w_1&artifact=a_1&view=timeline");
    expect(switchProjectIn(on, "p_2")).toEqual({
      route: "projects",
      params: { project: "p_2", section: "works", view: "timeline" },
    });
    // 变异自检:把 `work=` 也带过去就是「点得动、跳得过去、就是找不到」的那条老 bug
    expect(switchProjectIn(on, "p_2").params).not.toHaveProperty("work");
    // 在概览上换项目 ⇒ 还是概览(缺省不写进地址)
    expect(switchProjectIn(parseHash("#/projects?project=p_1"), "p_2")).toEqual({
      route: "projects",
      params: { project: "p_2" },
    });
  });
});

describe("toHash — 状态 → 地址", () => {
  it("键按字典序:同一份状态只有一个地址字符串", () => {
    expect(toHash({ route: "projects", params: { b: "2", a: "1" } })).toBe("#/projects?a=1&b=2");
    expect(toHash(parseHash(toHash({ route: "projects", params: { b: "2", a: "1" } })))).toBe(
      "#/projects?a=1&b=2",
    );
  });

  it("空值参数不写进地址(`member=` 与「没选」应当同形)", () => {
    expect(toHash({ route: "projects", params: { member: "" } })).toBe("#/projects");
  });

  it("往返:解析 → 序列化 → 解析,不丢东西", () => {
    const loc = { route: "projects" as const, params: { work: "w 1", tab: "x&y" } };
    expect(parseHash(toHash(loc))).toEqual(loc);
  });
});

describe("withParam / paramOf / toRoute", () => {
  const loc = { route: "projects" as const, params: { member: "a_1" } };

  it("加参数、删参数都返回新对象(不改入参)", () => {
    const added = withParam(loc, "tab", "chats");
    expect(added.params).toEqual({ member: "a_1", tab: "chats" });
    expect(loc.params).toEqual({ member: "a_1" }); // 入参没被改
    expect(withParam(added, "tab", null).params).toEqual({ member: "a_1" });
  });

  it("paramOf:缺失是 null,空串是空串(两件事)", () => {
    expect(paramOf(loc, "nope")).toBeNull();
    expect(paramOf({ route: "projects", params: { member: "" } }, "member")).toBe("");
  });

  it("toRoute 默认清空参数 —— 上一个页面的 `work=` 在别的页面是噪音", () => {
    expect(toRoute("memory")).toEqual({ route: "memory", params: {} });
  });
});

describe("接线:这一层真的有人在用", () => {
  it("App 的当前页面读地址,不再自己 useState<Route>", () => {
    const app = source("App.tsx");
    expect(app).toContain("useAppLocation()");
    expect(app).toContain("loc.route");
    // ⚠️ 页面的选中态若回到组件 state,刷新即失忆、链接也不能分享 —— 回归 M2
    expect(app).not.toContain("useState<Route>");
  });

  it("成员页选中的成员来自地址里的 `member`", () => {
    const members = source("features/members/MembersSection.tsx");
    expect(members).toContain('paramOf(loc, "member")');
    expect(members).toContain('setParam("member", id)');
    // 变异自检:换回页面私有 state 这一格必须抓到
    expect(members).not.toContain('useState<string | null>(null);\n  const harness');
  });

  it("工作项页的两个交互态也在地址里(`work=` / `artifact=`)", () => {
    const works = source("features/works/WorksSection.tsx");
    expect(works).toContain('paramOf(loc, "work")');
    expect(works).toContain('paramOf(loc, "artifact")');
    // 变异自检:退回页面私有 state ⇒ 刷新即回默认项、工件详情展不开在链接里
    expect(works).not.toContain("const [picked, setPicked] = useState");
    expect(works).not.toContain("const [openId, setOpenId] = useState");
  });

  it("⚠️ 旧地址落地后地址栏被改写成规范形状(地址栏说的必须是它真正落到的那一页)", () => {
    const routes = source("app/router.ts");
    expect(routes).toContain("window.history.replaceState(null, \"\", canonical);");
    // 变异自检:用 `location.hash =` 改写会再触发一次 hashchange、并把过渡形状塞进历史
    expect(routes).not.toMatch(/window\.location\.hash = canonical/);
  });

  it("路由 union 只有一处声明(App re-export,不复制一份)", () => {
    const routes = source("app/router.ts");
    expect(routes).toContain("export type Route =");
    const app = source("App.tsx");
    expect(app).toContain('export type { Route } from "./app/router"');
    expect(app).not.toMatch(/export type Route\s*=/);
  });
});
