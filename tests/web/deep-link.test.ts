/**
 * 深链与地址 —— **地址是唯一真相**(2026-12-06 · 领域模型重构批 4 改写)
 *
 * ── 这一份的来历 ────────────────────────────────────────────────
 * 这个应用里的实体大半是**项目级**的(工件、工作项、成员、阻塞、语料块),指向别的项目的
 * 地址必须带项目,否则它是**半个地址**:「点得动、跳得过去、就是找不到」,而链接**看起来
 * 完全正常」。
 *
 * ⚠️ **这套机制踩过一个坑**:改版前 `routes/ProjectDetail.tsx` 有一份自己的 `?project=`
 * 效果(每次渲染都看地址里的项目就切过去)⇒ **用户从左栏切了项目** ⇒ 那个效果又把他拽
 * 回去 ⇒ 「切项目」这个动作被撤销,症状是「点左栏没反应」。
 *
 * ── 退场的(随「当前项目」这个指针一起)──────────────────────────
 *   · 2026-12-05(批 1):项目页从地址拿项目 —— 那里的 `?project=` 是**页面自己的状态**,
 *     不是坐标;「坐标带来的换项目不许抹掉选中项」随之退场(换项目的地址由
 *     `switchProjectIn` 生成,选中态根本不在里面);
 *   · 2026-12-06(批 4):对话页也从地址来(`#/chat?conversation=<id | new>`)⇒
 *     **store 里没有「当前项目」这个指针了**,`app/deepLink.ts` 那套「坐标落地切项目 /
 *     坐标过期就清 / 首帧不清」整条机制退场 —— 两处打架的土壤(地址与 store 各说各的)
 *     不存在了。它的判据(`shouldApplyProjectCoordinate` / `decideCoordinate`)与决策两组
 *     测试随之退役;「地址与对话 store 怎么对齐」的判据在
 *     `tests/web/conversation-address.test.ts`(`decideConversationAddress`,全量)。
 *
 * ── 今天还钉什么 ─────────────────────────────────────────────────
 * 1. **接线**:地址对齐全应用只挂一处;项目页从地址拿项目、不碰任何 store 指针;
 *    对话页自己不改地址;旧的 `#/chat?project=X` 只在对话页被读(项目页的 `?project=`
 *    是页面状态)。
 * 2. **地址**:跨项目的那几条**真的带项目**(逐字比对 href);语料来源是真链接。
 * 3. **地址构造器**:页面不许手拼带参数的地址 —— 一律走 `router` / `entityMeta` 的助手。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { chunkSourceLabel, chunkSourceLocation } from "../../web/src/lib/entityMeta";
import {
  switchProjectIn,
  toConversation,
  toHash,
  toProjectConversation,
  toProjectSection,
} from "../../web/src/app/router";
import type { KnowledgeChunkView } from "../../shared/types/platform";

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string): string =>
  readFileSync(join(here, "..", "..", rel), "utf8");

const stripComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

const conversationAddress = read("web/src/app/conversationAddress.ts");
const chatSurface = read("web/src/features/chat/ChatSurface.tsx");
const app = read("web/src/App.tsx");
const sidebar = read("web/src/app/Sidebar.tsx");
const memory = read("web/src/features/memory/MemoryPage.tsx");
const entityMeta = read("web/src/lib/entityMeta.ts");
const router = read("web/src/app/router.ts");
/** 项目页的全部文件(列表 + 详情外壳 + 各分段容器)—— 它们都不许碰任何「当前项目」。 */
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

describe("接线:地址是唯一真相", () => {
  it("应用外壳挂了一次「地址 ↔ 对话 store」的对齐(多处挂 = 多份「谁先改的」,来回抢)", () => {
    expect(app.match(/useConversationAddress\(loc, navigate\)/g)).toHaveLength(1);
  });

  it("⚠️ 项目页从地址拿项目、不碰任何 store 里的「当前项目」(那个指针已经没有了,也不许回来)", () => {
    const projectsPage = stripComments(read("web/src/features/projects/ProjectsPage.tsx"));
    expect(projectsPage).toContain('paramOf(loc, "project")');
    for (const [rel, src] of PROJECT_PAGE_FILES) {
      const body = stripComments(src);
      expect(body, `${rel} 里不该切「当前项目」`).not.toMatch(/selectProject\(/);
      expect(body, `${rel} 里不该读「当前项目」`).not.toMatch(/\(s\) => s\.projectId\)/);
      expect(body, `${rel} 里不该读「当前对话挂的项目」`).not.toMatch(/s\.meta\??\.projectId/);
    }
    // 变异自检:改版前那两行必须落在禁止的形状里(这两格必须能红)
    expect("selectProject(wantedProject)").toMatch(/selectProject\(/);
    expect("useChatStore((s) => s.projectId)").toMatch(/\(s\) => s\.projectId\)/);
    expect("useConversationsStore((s) => s.meta?.projectId)").toMatch(/s\.meta\??\.projectId/);
  });

  it("⚠️ 对话页自己不改地址:打开哪条对话、去哪条对话,都只转发给 App", () => {
    const body = stripComments(chatSurface);
    expect(body).not.toContain("setParam(");
    expect(body).not.toMatch(/\bnavigate\(/);
    expect(body).toContain("onOpenConversation: (conversationId: string) => void;");
  });

  it("⚠️ 旧的 `#/chat?project=X` 只在对话页被当成坐标读 —— 项目页的 `?project=` 是页面状态,不是坐标", () => {
    expect(stripComments(conversationAddress)).toContain(
      'const legacyProject = onChat ? paramOf(loc, "project") : null;',
    );
    // 变异自检:去掉那一道闸就是原来那一句 —— 它不包含被钉住的写法(这一格必须能红)
    const ungated = 'const legacyProject = paramOf(loc, "project");';
    expect(ungated).not.toContain('onChat ? paramOf(loc, "project") : null');
    expect(ungated).not.toContain('loc.route === "chat"');
  });

  it("地址构造器:对话地址只有一个拼法(`toConversation`;`null` = 新对话)", () => {
    expect(toHash(toConversation("c_1"))).toBe("#/chat?conversation=c_1");
    expect(toHash(toConversation(null))).toBe("#/chat?conversation=new");
    expect(toHash(toProjectSection("p_1", "works"))).toBe("#/projects?project=p_1&section=works");
  });

  it("地址构造器:「某个项目的项目对话」(`toProjectConversation`)—— 知道是哪一条就直接给那一条", () => {
    expect(toHash(toProjectConversation({ id: "p_1", conversationId: "c_1" }))).toBe("#/chat?conversation=c_1");
    // 还没有那条对话(项目刚建、一个字没说过)⇒ 退到按项目的旧地址,由对齐那一处落到项目对话
    expect(toHash(toProjectConversation({ id: "p_1" }))).toBe("#/chat?project=p_1");
    expect(toHash(toProjectConversation({ id: "p_1", conversationId: null }))).toBe("#/chat?project=p_1");
    // 空串不是「知道是哪一条」(否则拼出 `conversation=` 一个空值)
    expect(toHash(toProjectConversation({ id: "p_1", conversationId: "" }))).toBe("#/chat?project=p_1");
  });
});

describe("地址:语料的来源是**真地址**", () => {
  it("工件来源 ⇒ 项目详情的工作项分段 + 工件 + **项目坐标**", () => {
    const to = chunkSourceLocation(chunk());
    expect(to).not.toBeNull();
    // 2026-12-05:落在项目详情的工作项分段,项目取自语料块自己的 `projectId`
    expect(toHash(to!)).toBe("#/projects?artifact=art_7&project=p_2&section=works");
  });

  it("消息来源 ⇒ 那个项目的对话页(语料块只知道自己挂在哪个项目,不知道是哪条对话 ⇒ 走旧的按项目的地址,由对齐那一处落到它的项目对话)", () => {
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
    // 那条重定向的判据(⇒ 项目 p_2 的项目对话;项目不存在 ⇒ 项目页)钉在 conversation-address.test.ts
  });

  it("⚠️ 旧的按项目的对话地址只许有这两个生产者(别处再生成就是在造过渡形状)", () => {
    // · `router.ts` 的 `toProjectConversation`:项目**还没有**项目对话时的退路(项目列表行 / 详情页头 /
    //   概览的「待答」卡都走它 —— 知道对话 id 时它给的是直接地址,不走这个形状);
    // · `entityMeta.ts` 的消息来源:语料块只知道自己挂在哪个项目,不知道是哪条对话。
    // 两处都由 `app/conversationAddress.ts` 对齐到项目对话(重定向判据在 conversation-address.test.ts)。
    const walk = (dir: string): string[] =>
      readdirSync(join(here, "..", "..", dir), { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
      );
    const producers = walk("web/src")
      .filter((rel) => /\.tsx?$/.test(rel))
      .filter((rel) => stripComments(read(rel)).includes('route: "chat", params: { project:'))
      .sort();
    expect(producers).toEqual([join("web/src", "app", "router.ts"), join("web/src", "lib", "entityMeta.ts")]);
    // router 里那一处只许出现在 `toProjectConversation` 里(它是退路,不是随手可用的第二种拼法)
    const body = stripComments(router);
    expect(body.match(/route: "chat", params: \{ project:/g)).toHaveLength(1);
    expect(body).toMatch(/export function toProjectConversation\([\s\S]*?route: "chat", params: \{ project: project\.id \}/);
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
    expect(body).toContain('<a className="ss-link" href={toHash(sourceTo)}');
    // ⚠️ 不许用 onClick 改 hash —— 右键复制 / 中键 / 后退三件全靠真 href。
    expect(body).not.toMatch(/onClick=[^>]*sourceTo/);
  });
});

describe("换项目不带选中态(判据在 `switchProjectIn`,这里钉接线)", () => {
  it("项目页左栏换项目走 `switchProjectIn` —— 工作项 / 工件 / 成员 / 阻塞的选中态留在上一个项目", () => {
    expect(stripComments(app)).toContain("onPickProject={(id) => navigate(switchProjectIn(loc, id))}");
    // 左栏在项目页的那份列表走的是「换详情」(不是「去对话」)
    expect(stripComments(sidebar)).toContain("onPick={props.onPickProject}");
    expect(stripComments(sidebar)).not.toContain("onOpenChat");
  });

  it("⚠️ 工作项 / 成员分段不再自带「项目变了就清选中项」的效果 —— 选中态只在地址里", () => {
    // 此前每个页面有一份 `shouldClearSelection(prev, scope, …)`:项目是 store 里的全局状态、
    // 选中项各页自己记,所以换项目时要各页自己清。现在两者都在地址里,换项目的那条地址
    // 由 `switchProjectIn` 生成、根本不带选中态 —— 没有第二处要清。
    for (const p of ["web/src/features/works/WorksSection.tsx", "web/src/features/members/MembersSection.tsx"]) {
      const body = stripComments(read(p));
      expect(body, `${p} 里不该再有清选中项的效果`).not.toContain("shouldClearSelection");
      expect(body, `${p} 里不该自己切项目`).not.toMatch(/selectProject\(/);
    }
  });
});

describe("地址构造器:带参数的地址只有地址助手会拼", () => {
  it("⚠️ 页面不许手拼带 `?` 的项目内 / 对话地址(id 不经编码、分段名靠记、对话地址会有两种写法)", () => {
    // 允许手写的只有「不带参数的那一页」(如 `#/projects` 回列表);带参数的一律走
    // `entityMeta` 的地址助手或 `router` 的 `toProjectSection` / `toConversation`。
    const walk = (dir: string): string[] =>
      readdirSync(join(here, "..", "..", dir), { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
      );
    for (const rel of walk("web/src")) {
      if (rel === join("web/src", "app", "router.ts") || !/\.tsx?$/.test(rel)) continue;
      expect(stripComments(read(rel)), `${rel} 里手拼了带参数的地址`).not.toMatch(
        /["'`]#\/(projects|project|works|members|artifacts|deliverables|chat)\?/,
      );
    }
    // 仪器自检:一条手拼的地址必须落在禁止的形状里(这一格必须能红)
    expect('href="#/projects?project=" + p.id').toMatch(/["'`]#\/(projects|chat)\?/);
    expect('href="#/chat?conversation=" + c.id').toMatch(/["'`]#\/(projects|chat)\?/);
    // router 自己确实在拼(否则上面那条扫了个寂寞):`toHash` 把任何地址拼成带 `?` 的 hash
    expect(stripComments(router)).toMatch(/`#\/\$\{loc\.route\}\?\$\{query\}`/);
    expect(stripComments(router)).toContain("export function toConversation(");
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
  });
});
