/**
 * 「一圈邻居」的**接线** —— 源码级哨兵
 *
 * ── 为什么要有这一份 ──────────────────────────────────────────────
 *
 * `tests/web/relations.test.ts` 测的是判据(`relationsOf`)与排版(`RelationsRail`)。
 * 但**没有读者**的判据等于没有判据 —— 本仓库吃过这个亏:
 * `project_close` 逻辑写得好好的、零自动触发方;`useProjectUsage` 钩子写好了、
 * 零渲染点。
 *
 * ⇒ 这一份钉的是**「谁在用」**:
 *   1. 三个页面都真的挂了关系栏(不是「判据在那儿」而已);
 *   2. 关系词**只在** `lib/relations.ts` 出现一次(别处自己写一遍 = 两个事实来源);
 *   3. 地址参数**真的有人读** —— `?blocker=` / `?project=` 曾经是**指向空气的地址**:
 *      参数写进地址,但没有任何页面读它 ⇒ 点得动、跳得过去、落点没有那条东西;
 *   4. **深链接不许被自己抹掉** —— `#/projects?project=p_1&section=works&work=w_1`
 *      一打开就被清空,而症状是「页面就是没选中」,看着像用户自己点错了。
 *
 * ── 2026-12-05(领域模型重构批 1)──────────────────────────────────
 * 工作项 / 成员 / 阻塞是**项目详情里的分段**(`features/projects/` + `features/works` / `features/members`);
 * 页面不再有「当前项目」(项目从地址来)⇒ 「只有一个当前项目」那一组判据改成
 * 「页面不许自己持有项目」;「深链接不被抹掉」的落点从「项目变了清选中项」的效果
 * 换成「选中项首帧就读地址、没有效果去清它」。
 *
 * ── 2026-12-06(领域模型重构批 4):这次迁移换了什么键 ─────────────
 * `app/deepLink.ts` 那套「项目坐标」随「一条跨项目的流」**退场**:对话页从此
 * 有自己的地址(`#/chat?conversation=…`),地址 ↔ store 的同步是
 * `app/conversationAddress.ts`(`useConversationAddress`,App 只挂一次)。
 * 「`?project=` 只有一处读、页面不许切项目」的那条哨兵改指向它:`?project=` 在
 * 那里降级为**旧地址重定向**(只在对话页读,落到那个项目的项目对话);
 * 「页面不持有当前项目」的负样本从「不读 `useChatStore` 的 projectId」改成
 * 「不读**任何** store 的 projectId」(项目域 store 也不持有「当前」)。
 * 其余哨兵(关系栏挂点 / 关系词只写一次 / `?blocker=` 有人读 / 深链接不被抹掉)
 * 落点没动,逐条核过仍成立。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string): string =>
  readFileSync(join(here, "..", "..", rel), "utf8");

const works = read("web/src/features/works/WorksSection.tsx");
const members = read("web/src/features/members/MembersSection.tsx");
/** 项目详情的「记录」分段 —— 阻塞那一段(连同关系栏)住在 `features/projects/ProjectRecords.tsx`。 */
const projectRecords = read("web/src/features/projects/ProjectRecords.tsx");
const projectsPage = read("web/src/features/projects/ProjectsPage.tsx");
const projectDetailPage = read("web/src/features/projects/ProjectDetailPage.tsx");
const projectsDir = ["ProjectsPage.tsx", "ProjectDetailPage.tsx", "ProjectListPage.tsx", "ProjectOverview.tsx", "ProjectRecords.tsx"]
  .map((f) => read(`web/src/features/projects/${f}`));
const relations = read("web/src/lib/relations.ts");
const rail = read("web/src/components/relations/RelationsRail.tsx");
/** 对话地址(`app/deepLink.ts` 的替代,批 4):地址 ↔ 对话 store 的同步只有这一处。 */
const conversationAddress = read("web/src/app/conversationAddress.ts");
const app = read("web/src/App.tsx");

/** 去掉注释再找 —— 注释里写着反面教材会让 grep 命中假阳性。 */
const stripComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

describe("接线:三个页面都挂了关系栏", () => {
  it("工作项分段 / 成员分段 / 记录分段都用了 <RelationsRail", () => {
    expect(works).toContain("<RelationsRail");
    expect(members).toContain("<RelationsRail");
    expect(projectRecords).toContain("<RelationsRail");
  });

  it("⚠️ 关系词只能在 lib/relations.ts 里写一次 —— 别处自己写一遍就是第二个事实来源", () => {
    // 「卡住它的阻塞」这一串是关系栏的**组名**,只允许出现在判据里。
    const inWorks = stripComments(works).includes("卡住它的阻塞");
    const inMembers = stripComments(members).includes("卡住它的阻塞");
    const inProject = stripComments(projectRecords).includes("卡住它的阻塞");
    expect([inWorks, inMembers, inProject].filter(Boolean)).toHaveLength(0);
    expect(relations).toContain("卡住它的阻塞");
  });

  it("⚠️ 关系栏不许自己决定事实 —— 判据只从 relationsOf 来", () => {
    // 排版那一半只 import `relationsOf`,不 import 任何判据表。
    expect(rail).toContain("relationsOf");
    expect(rail).not.toContain("ARTIFACT_REL_WORDS");
  });
});

describe("接线:地址参数真的有人读", () => {
  it("`?blocker=` 被项目详情的「记录」分段读 —— 曾经是**指向空气的地址**", () => {
    // 读在详情外壳里(`ProjectDetailPage`),再交给「记录」分段定位 + 高亮。
    expect(projectDetailPage).toContain('paramOf(loc, "blocker")');
    expect(stripComments(projectRecords)).toContain("pickedBlocker");
    // 而产出这个地址的地方必须带项目 id(阻塞只存在于某一个项目里)——
    // 取自**阻塞自己的** `projectId`(界面里没有「当前项目」,2026-12-05)。
    expect(relations).toContain("blockerLocation(p, b.id)");
    expect(relations).toContain('if (subject.kind === "blocker") return subject.blocker.projectId;');
  });

  it("`?project=` 被两处读,各管各的 —— 对话地址的旧重定向 / 项目页自己的状态", () => {
    // ⚠️ 对话侧:落点在 `app/conversationAddress.ts`（**只有一处**），由 `App.tsx` 挂一次
    //    （批 3 前是 `deepLink.ts` 的 `useProjectCoordinate`,已随「一条跨项目的流」退场）。
    //    改版前这一条判据落在页面里（那一页自己读 `?project=` 并切项目）⇒
    //    **用户从左栏切了项目**（地址没变）⇒ 那个效果又把他拽回去 ⇒ 「点左栏没反应」。
    //    「只挂一处」的纪律原样保留 —— 挂多处就会有多份「谁先改的」,地址与 store 来回抢。
    expect(app.match(/useConversationAddress\(loc, navigate\)/g)).toHaveLength(1);
    // `?project=` 在对话地址里降级为**旧地址重定向**,且只在对话页读（别的路由不作数 ——
    //   旧坐标机制「在项目页停用」的那一判,今天写成 `onChat ? … : null`）。
    expect(conversationAddress).toContain('paramOf(loc, "project")');
    expect(conversationAddress).toContain('onChat ? paramOf(loc, "project") : null');
    // 项目页:那一页**自己**读地址里的项目(不读 store)。
    expect(projectsPage).toContain('paramOf(loc, "project")');
    // ⚠️ 而项目页**不许**切「当前项目」—— 两处判断互相撤销。
    for (const src of projectsDir) {
      expect(stripComments(src)).not.toMatch(/selectProject\(/);
    }
  });

  it("⚠️ 产出 `?blocker=` 的地方必须带项目 id,否则那是一条半个地址", () => {
    // `blockerLocation(b.id)` 不带 project ⇒ 只能在「正好看着那个项目」时成立。
    expect(relations).not.toContain("blockerLocation(b.id)");
  });
});

describe("接线:深链接不许被自己抹掉", () => {
  // 此前每个页面有一份「项目变了就清选中项」的效果(项目是 store 里的全局状态、选中项各页
  // 自己记)。现在两者都在地址里:项目是外壳给的 prop,选中项首帧就读地址 —— 没有 effect
  // 在清它,也就没有「首帧清空」这条路可走。
  it("工作项分段的选中项首帧就读地址(不是先空着、等某个效果再补)", () => {
    const body = stripComments(works);
    expect(body).toContain('const picked: string | null | undefined = paramOf(loc, "work") ?? undefined;');
    expect(body).toContain("const openId = paramOf(loc, \"artifact\");".replace(/\\"/g, '"'));
    // 变异自检:若改成 effect 里读地址,这两行就不在了(这一格必须能红)
    const mutated = body.replace('paramOf(loc, "work") ?? undefined', 'undefined');
    expect(mutated).not.toContain('paramOf(loc, "work") ?? undefined');
  });

  it("成员分段的选中项同理", () => {
    expect(stripComments(members)).toContain('const activeId = paramOf(loc, "member");');
  });

  it("⚠️ 没有任何效果在清选中项(改地址的只有用户的点击回调)", () => {
    for (const [rel, src] of [["features/works/WorksSection.tsx", works], ["features/members/MembersSection.tsx", members]] as const) {
      const body = stripComments(src);
      expect(body, `${rel} 里不该再有清选中项的判据`).not.toContain("shouldClearSelection");
      // effect 里不许出现清参数:逐个 effect 块里找 `setParam("work"|"artifact"|"member", null)`
      for (const effect of body.match(/useEffect\(\(\) => \{[\s\S]*?\n\s*\}, \[[^\]]*\]\);/g) ?? []) {
        expect(effect, `${rel} 的某个 effect 在清选中项`).not.toMatch(
          /setParam\("(work|artifact|member)", null\)/,
        );
      }
    }
  });
});

describe("接线:页面不持有项目(没有「当前项目」)", () => {
  // ⚠️ 负样本写**两个** store 的名字:批 4 起 `useChatStore` 已不存在(它有多少个
  //    projectId 都无所谓了),但项目域 store 同样不持有「当前」—— 哪一个都不许被
  //    分段页面拿来当项目来源。
  it("⚠️ 工作项分段的项目是外壳给的 prop —— 两个「当前项目」会让链接落在别的项目里", () => {
    const body = stripComments(works);
    expect(body).not.toMatch(/const \[scope, setScope\] = useState/);
    expect(body).toContain("export function WorksSection({ projectId }: { projectId: string })");
    expect(body).not.toMatch(/useChatStore\(\(s\) => s\.projectId\)/);
    expect(body).not.toMatch(/useProjectsStore\(\(s\) => s\.projectId\)/);
    expect(body).not.toContain("selectProject(next)");
  });

  it("成员分段同理;分段内部改地址只改**选中态**(项目归外壳)", () => {
    const body = stripComments(members);
    // 2026-12-08(企业级打磨 P7):分段多接一个外壳给好的 `detailState`(只为知道结没结项——已结项的项目不取运行态);
    // 项目仍然只来自 `projectId` 这个 prop。
    expect(body).toMatch(/export function MembersSection\(\{\s*projectId,/);
    expect(body).toContain("detailState: ProjectDetailState;");
    expect(body).not.toMatch(/useChatStore\(\(s\) => s\.projectId\)/);
    expect(body).not.toMatch(/useProjectsStore\(\(s\) => s\.projectId\)/);
    for (const [rel, src] of [["Works", works], ["Members", members]] as const) {
      for (const call of stripComments(src).match(/setParam\("[a-z]+"/g) ?? []) {
        expect(call, `${rel} 在改项目`).not.toMatch(/setParam\("project"/);
      }
    }
  });
});
