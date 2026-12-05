/**
 * 「项目坐标」—— 跨项目的地址带项目、坐标过期就清掉
 *
 * ── 为什么要有这一份 ──────────────────────────────────────────────
 *
 * 这个应用里的实体大半是**项目级**的(工件、工作项、成员、阻塞、语料块),
 * 而「当前项目」是应用里的一处**全局选择**(store 的 `projectId`)。
 * ⇒ 指向别的项目的地址必须带 `?project=`,否则它是**半个地址**:
 * 「点得动、跳得过去、就是找不到」,而链接**看起来完全正常**。
 *
 * ⚠️ **这个机制踩过一个坑**:改版前 `routes/ProjectDetail.tsx` 有一份自己的
 * `?project=` 效果(每次渲染都看地址里的项目就切过去)⇒ **用户从左栏切了项目**
 * ⇒ 那个效果又把他拽回去 ⇒ 「切项目」这个动作被撤销,症状是「点左栏没反应」。
 * ⇒ 现在这件事**只有一处**做(`app/deepLink.ts`),并且**坐标过期就清掉**。
 *
 * ── 2026-12-05(领域模型重构批 1):这套机制退到只剩对话页 ────────────
 *
 * 项目页(`#/projects?project=X&section=…`)**不读 store 的「当前项目」** ——
 * 那里的 `?project=` 是**页面自己的状态**,不是坐标:点左栏换项目 = 改地址,
 * 没有任何东西会被「切回去」,「打架」的土壤在那几页上不存在了。
 * 于是:
 *   · 项目页上的 `?project=` **不许**被坐标机制当成坐标(否则第 ① 条走法会把它清掉,
 *     项目页当场丢掉正在看的项目);
 *   · 「坐标带来的换项目不许抹掉选中项」(`shouldClearSelection`)随之退场 ——
 *     换项目的地址由 `switchProjectIn` 生成,选中态根本不在里面(判据钉在
 *     `tests/web/app-route.test.ts`);
 *   · 项目内地址**一律自带项目**(取自实体自己的 `projectId`),页面不许手拼。
 * 对话页的范围此刻还住在 store 里 —— 上面的判据与决策两组测试照旧有效,
 * 等对话也改成从地址来(后面几批),这一整条机制连同那两组测试一起退场。
 *
 * ── 测什么 ────────────────────────────────────────────────────────
 *
 * 1. **判据**(`shouldApplyProjectCoordinate`,纯函数):五种走法 + 负样本。
 * 2. **接线**(源码级):只有一处判据、项目页不碰「当前项目」、语料来源是真链接。
 * 3. **地址**:跨项目的那几条**真的带坐标**(逐字比对 href)。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  INITIAL_COORDINATE_STATE,
  decideCoordinate,
  shouldApplyProjectCoordinate,
} from "../../web/src/app/deepLink";
import { chunkSourceLabel, chunkSourceLocation } from "../../web/src/lib/entityMeta";
import { toHash } from "../../web/src/app/router";
import type { KnowledgeChunkView } from "../../shared/types/platform";

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string): string =>
  readFileSync(join(here, "..", "..", rel), "utf8");

const stripComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

const deepLink = read("web/src/app/deepLink.ts");
const app = read("web/src/App.tsx");
const sidebar = read("web/src/app/Sidebar.tsx");
const memory = read("web/src/routes/Memory.tsx");
const entityMeta = read("web/src/lib/entityMeta.ts");
/** 项目页的全部文件(列表 + 详情外壳 + 各分段容器)—— 它们都不许碰「当前项目」。 */
const PROJECT_PAGE_FILES = [
  "ProjectsPage.tsx",
  "ProjectDetailPage.tsx",
  "ProjectListPage.tsx",
  "ProjectOverview.tsx",
  "ProjectRecords.tsx",
  "Cost.tsx",
  "sections.ts",
].map((f) => [`web/src/features/projects/${f}`, read(`web/src/features/projects/${f}`)] as const);

const chunk = (over: Partial<KnowledgeChunkView> = {}): KnowledgeChunkView => ({
  id: "chk_1",
  sourceKind: "artifact",
  sourceId: "art_7",
  projectId: "p_2",
  projectName: "第二个项目",
  artifactId: "art_7",
  artifactTitle: "调研结论",
  bodyPath: "artifacts/art_7-x.md",
  commitSha: null,
  messageId: null,
  seq: 0,
  offset: 0,
  length: 120,
  updatedAt: 1_700_000_000_000,
  state: "ok",
  problem: null,
  excerpt: "……",
  text: "……",
  tier: "primary",
  tierNote: null,
  ...over,
});

describe("判据:地址里的项目坐标该不该切", () => {
  it("地址里没有坐标 ⇒ 不切", () => {
    expect(shouldApplyProjectCoordinate(null, "p_1", ["p_1", "p_2"], null)).toBe(false);
  });

  it("已经在看它 ⇒ 不切", () => {
    expect(shouldApplyProjectCoordinate("p_1", "p_1", ["p_1"], null)).toBe(false);
  });

  it("⚠️ 这个坐标已经用过了 ⇒ 不切(用户自己切了项目,地址里的坐标过期了)", () => {
    // 这一条是「切项目」与「地址点名」不再互相撤销的关键。
    expect(shouldApplyProjectCoordinate("p_1", "p_2", ["p_1", "p_2"], "p_1")).toBe(false);
  });

  it("地址点名的项目不在列表里 ⇒ 不切(那是**指向空气的地址**)", () => {
    expect(shouldApplyProjectCoordinate("p_9", "p_1", ["p_1", "p_2"], null)).toBe(false);
  });

  it("⚠️ 列表还没读到(空数组)⇒ 仍然切 —— 列表没到 ≠ 项目不存在", () => {
    expect(shouldApplyProjectCoordinate("p_2", "p_1", [], null)).toBe(true);
  });

  it("正常情况 ⇒ 切", () => {
    expect(shouldApplyProjectCoordinate("p_2", "p_1", ["p_1", "p_2"], null)).toBe(true);
  });
});

describe("决策:三条走法(纯函数,可直接测)", () => {
  const base = { applied: null };

  it("地址点名了别的项目 ⇒ 切过去,并记下「这个坐标用过了」", () => {
    const d = decideCoordinate(base, { wanted: "p_2", projectId: "p_1", known: ["p_1", "p_2"] });
    expect(d.switchTo).toBe("p_2");
    expect(d.clear).toBe(false);
    expect(d.state.applied).toBe("p_2");
  });

  it("已经在看它 ⇒ 什么都不做(但记下坐标用过了)", () => {
    const d = decideCoordinate(base, { wanted: "p_1", projectId: "p_1", known: ["p_1"] });
    expect(d.switchTo).toBeNull();
    expect(d.clear).toBe(false);
    expect(d.state.applied).toBe("p_1");
  });

  it("⚠️ 用户自己切了项目 ⇒ **清掉地址里的坐标**(而不是把他拽回去)", () => {
    // 切过去之后状态是 applied=p_2;现在用户把项目换成了 p_3 ⇒ 坐标过期。
    const d = decideCoordinate(
      { applied: "p_2" },
      { wanted: "p_2", projectId: "p_3", known: ["p_1", "p_2", "p_3"] },
    );
    expect(d.switchTo).toBeNull();
    expect(d.clear).toBe(true);
    expect(d.state.applied).toBeNull();
  });

  it("切过去之后的那一轮 ⇒ 不切、不清(否则会把自己刚做的事撤销)", () => {
    const d = decideCoordinate(
      { applied: "p_2" },
      { wanted: "p_2", projectId: "p_2", known: ["p_1", "p_2"] },
    );
    expect(d.switchTo).toBeNull();
    expect(d.clear).toBe(false);
  });

  it("地址里没有坐标 ⇒ 什么都不做,记据也清掉", () => {
    const d = decideCoordinate({ applied: "p_2" }, { wanted: null, projectId: "p_2", known: [] });
    expect(d.switchTo).toBeNull();
    expect(d.clear).toBe(false);
    expect(d.state.applied).toBeNull();
  });

  it("⚠️ 地址点名的项目不存在 ⇒ 不切、不清(指向空气的地址)", () => {
    const d = decideCoordinate(base, { wanted: "p_9", projectId: "p_1", known: ["p_1"] });
    expect(d.switchTo).toBeNull();
    expect(d.clear).toBe(false);
  });
});

describe("接线:只有一处判据", () => {
  it("应用外壳挂了一次坐标落地", () => {
    expect(app).toContain("useProjectCoordinate()");
  });

  it("⚠️ 项目页从地址拿项目、不碰 store 的「当前项目」(两处判断会互相撤销)", () => {
    const projectsPage = stripComments(read("web/src/features/projects/ProjectsPage.tsx"));
    expect(projectsPage).toContain('paramOf(loc, "project")');
    for (const [rel, src] of PROJECT_PAGE_FILES) {
      const body = stripComments(src);
      expect(body, `${rel} 里不该切「当前项目」`).not.toMatch(/selectProject\(/);
      expect(body, `${rel} 里不该读「当前项目」`).not.toMatch(/useChatStore\(\(s\) => s\.projectId\)/);
    }
    // 变异自检:改版前那一行(`selectProject(wantedProject)`)必须落在禁止的形状里
    expect("selectProject(wantedProject)").toMatch(/selectProject\(/);
    expect("useChatStore((s) => s.projectId)").toMatch(/useChatStore\(\(s\) => s\.projectId\)/);
  });

  it("⚠️ 坐标机制在项目页停用 —— 那里的 `?project=` 是页面状态,不是坐标", () => {
    expect(stripComments(deepLink)).toContain(
      'const wanted = loc.route === "projects" ? null : paramOf(loc, "project");',
    );
    // 变异自检:去掉那一道闸就是原来那一句 —— 它不包含被钉住的写法(这一格必须能红)
    const ungated = 'const wanted = paramOf(loc, "project");';
    expect(ungated).not.toContain('loc.route === "projects" ? null');
  });

  it("坐标过期就清掉(而不是让它把用户拽回去)", () => {
    expect(stripComments(deepLink)).toContain('setParam("project", null)');
  });
});

describe("地址:语料的来源是**真地址**", () => {
  it("工件来源 ⇒ 工作项页 + 工件 + **项目坐标**", () => {
    const to = chunkSourceLocation(chunk());
    expect(to).not.toBeNull();
    // 2026-12-05:落在项目详情的工作项分段,项目取自语料块自己的 `projectId`
    expect(toHash(to!)).toBe("#/projects?artifact=art_7&project=p_2&section=works");
  });

  it("消息来源 ⇒ 那个项目的对话页 + **项目坐标**", () => {
    const to = chunkSourceLocation(
      chunk({
        sourceKind: "message",
        sourceId: "msg_3",
        artifactId: null,
        artifactTitle: null,
        messageId: "msg_3",
      }),
    );
    expect(to).not.toBeNull();
    expect(toHash(to!)).toBe("#/chat?project=p_2");
  });

  it("⚠️ 拿不到项目 ⇒ 不编地址(半个地址比没有地址更坏)", () => {
    expect(chunkSourceLocation(chunk({ projectId: null }))).toBeNull();
  });

  it("标签与地址同源(不许各说各的)", () => {
    expect(chunkSourceLabel(chunk())).toBe("调研结论");
    expect(chunkSourceLabel(chunk({ artifactTitle: null }))).toBe("art_7");
  });

  it("页面把来源渲染成真 `<a href>`", () => {
    const body = stripComments(memory);
    expect(body).toContain("<a href={toHash(sourceTo)}>");
    // ⚠️ 不许用 onClick 改 hash —— 右键复制 / 中键 / 后退三件全靠真 href。
    expect(body).not.toMatch(/onClick=[^>]*sourceTo/);
  });
});

describe("换项目不带选中态(判据在 `switchProjectIn`,这里钉接线)", () => {
  it("项目页左栏换项目走 `switchProjectIn` —— 工作项 / 工件 / 成员 / 阻塞的选中态留在上一个项目", () => {
    expect(stripComments(app)).toContain("onPickProject={(id) => navigate(switchProjectIn(loc, id))}");
    // 左栏在项目页的那份列表走的是「换详情」(不是「去对话」)
    expect(stripComments(sidebar)).toContain("onPick={props.onPickProject}");
  });

  it("⚠️ 工作项 / 成员分段不再自带「项目变了就清选中项」的效果 —— 选中态只在地址里", () => {
    // 此前每个页面有一份 `shouldClearSelection(prev, scope, …)`:项目是 store 里的全局状态、
    // 选中项各页自己记,所以换项目时要各页自己清。现在两者都在地址里,换项目的那条地址
    // 由 `switchProjectIn` 生成、根本不带选中态 —— 没有第二处要清。
    for (const p of ["web/src/routes/Works.tsx", "web/src/routes/Members.tsx"]) {
      const body = stripComments(read(p));
      expect(body, `${p} 里不该再有清选中项的效果`).not.toContain("shouldClearSelection");
      expect(body, `${p} 里不该自己切项目`).not.toMatch(/selectProject\(/);
    }
  });
});

describe("地址构造器:项目内的地址只有地址助手会加 project", () => {
  it("⚠️ 页面不许手拼带 `?` 的项目内地址(id 不经编码、分段名靠记)", () => {
    // 允许手写的只有「不带参数的那一页」(如 `#/projects` 回列表);带参数的一律走
    // `entityMeta` 的地址助手或 `router` 的 `toProjectSection`。
    const walk = (dir: string): string[] =>
      readdirSync(join(here, "..", "..", dir), { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
      );
    const allowed = ["web/src/app/router.ts", "web/src/app/deepLink.ts"];
    for (const rel of walk("web/src")) {
      if (allowed.includes(rel) || !/\.tsx?$/.test(rel)) continue;
      expect(stripComments(read(rel)), `${rel} 里手拼了项目内地址`).not.toMatch(
        /["'`]#\/(projects|project|works|members|artifacts|deliverables)\?/,
      );
    }
  });

  it("地址助手都在(成员 / 工作项 / 工件 / 阻塞 / 项目),且参数顺序统一是「先项目」", () => {
    for (const name of [
      "memberLocation",
      "workLocation",
      "artifactLocation",
      "blockerLocation",
      "projectLocation",
    ]) {
      expect(entityMeta, `entityMeta 里缺 ${name}`).toContain(`export const ${name}`);
    }
    expect(entityMeta).toMatch(/export const memberLocation = \(projectId: string, agentId: string\)/);
    expect(entityMeta).toMatch(/export const workLocation = \(projectId: string, workId: string\)/);
    // 变异自检:一条手拼的地址必须落在禁止的形状里(这一格必须能红)
    expect('href="#/projects?project=" + p.id').toMatch(/["'`]#\/projects\?/);
  });
});
