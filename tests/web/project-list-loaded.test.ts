/**
 * 项目列表「读到了过」(领域模型重构批 4 · 2026-12-06,无头浏览器走查抓到的缺陷)
 *
 * 现象:整页打开 `#/chat?project=X`(项目 X 存在、有项目对话)⇒ 人被拽到了项目页。
 * 原因:地址对齐那一处拿「没在加载」当「项目列表读到了」;而页面刚打开、还没开始取的那一帧
 * 「没在加载」恰好为真 ⇒ 一个空列表被当成「读到了、里面没有这个项目」。
 * 判据:**真的取到过一次**(`projectsFetched`)才算读到了;正在加载、读失败、还没去取都不算;
 * 读成功了(空列表也算)才能说「项目不在」。整页加载的第一帧在这里按真实 store 的状态摆。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "@/lib/api";
import { decideConversationAddress, projectsLoadedOf } from "@/app/conversationAddress";
import { useProjectsStore } from "@/stores/projects";
import { resetStores } from "./_store";

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, listProjects: vi.fn() };
});

const mocked = vi.mocked(api.listProjects);

/** 只要那一个 store(全新导入的模块与静态导入的同形)。 */
type ProjectsModule = { useProjectsStore: typeof useProjectsStore };

/** 整页加载 `#/chat?project=X` 的第一帧:历史与项目都还没回来,store 什么都没开。 */
function firstFrame(store: ProjectsModule, legacyProject: string) {
  const s = store.useProjectsStore.getState();
  return decideConversationAddress({
    onChat: true,
    param: null,
    legacyProject,
    storeId: null,
    storeDraft: false,
    draftAdoptedId: null,
    conversationsLoaded: false,
    conversations: [],
    projectsLoaded: projectsLoadedOf(s),
    projects: s.projects,
  });
}

describe("项目列表「读到了过」", () => {
  beforeEach(() => {
    resetStores();
    mocked.mockReset();
  });

  it("⚠️ 刚打开页面、还没去取 ⇒ 不算读到了:旧地址等着,不把一个存在的项目判成「不存在」", async () => {
    // 全新的模块 = 谁都没动过的初值(不复位:复位会把这一位写回去,那就测不到初值本身了)
    vi.resetModules();
    const fresh = await import("@/stores/projects");
    expect(fresh.useProjectsStore.getState().projectsFetched, "初值是 false(还没取到过)").toBe(false);
    expect(projectsLoadedOf(fresh.useProjectsStore.getState()), "「没在加载」不是「读到了」").toBe(false);
    expect(firstFrame(fresh, "p_1"), "走查现场:整页加载 #/chat?project=X 被拽去了项目页").toEqual({ kind: "none" });
  });

  it("正在加载 ⇒ 仍然不算读到了(列表没到 ≠ 项目不存在)", async () => {
    let release!: (v: { projects: [] }) => void;
    mocked.mockReturnValueOnce(new Promise<{ projects: [] }>((resolve) => { release = resolve; }));
    const loading = useProjectsStore.getState().loadProjects();
    expect(useProjectsStore.getState().projectsLoading).toBe(true);
    expect(projectsLoadedOf(useProjectsStore.getState())).toBe(false);
    expect(firstFrame({ useProjectsStore }, "p_1")).toEqual({ kind: "none" });
    release({ projects: [] });
    await loading;
  });

  it("取成功了(空列表也算)⇒ 读到了:这时才能说项目不在、去项目页", async () => {
    mocked.mockResolvedValueOnce({ projects: [] });
    await useProjectsStore.getState().loadProjects();
    expect(useProjectsStore.getState().projectsFetched).toBe(true);
    expect(projectsLoadedOf(useProjectsStore.getState())).toBe(true);
    expect(firstFrame({ useProjectsStore }, "p_x")).toEqual({ kind: "navigateProject", projectId: "p_x" });
  });

  it("取到过、但读失败 ⇒ 不算读到了(「读不到」不是「不存在」);下一次读成功就好了", async () => {
    mocked.mockRejectedValueOnce(new Error("boom"));
    await useProjectsStore.getState().loadProjects();
    expect(useProjectsStore.getState().projectsFetched, "取过就是取过(失败也算)").toBe(true);
    expect(projectsLoadedOf(useProjectsStore.getState())).toBe(false);
    expect(firstFrame({ useProjectsStore }, "p_x")).toEqual({ kind: "none" });
    mocked.mockResolvedValueOnce({ projects: [] });
    await useProjectsStore.getState().loadProjects();
    expect(projectsLoadedOf(useProjectsStore.getState())).toBe(true);
  });
});
