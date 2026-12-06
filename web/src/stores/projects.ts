/**
 * 项目域(领域模型重构批 4 · 2026-12-06 · store 拆三域之一)
 *
 * 管的是**项目列表**与「哪个页面该回查了」的四个 revision,外加两个改项目事实的写动作
 * (回答提问 / 验收交付物)。三域的分工见 `stores/connection.ts` 的文件头。
 *
 * ── 一条纪律:事件只是「有变更」的信号,真值回查后端 ────────────────
 *
 * WS 推来的 `work_changed` / `client_question` 只带增量(一句 status / 一个 id),不带完整视图。
 * store 因此**不自己拼数据**,只递增 revision,让页面按需回查 `GET /api/...` 拿权威数据。
 * 这样前后端不会有两份会漂移的真相。四个 revision 各有各的读者,不许合并:
 *
 *   · `projectRevision` —— 当前项目的工作项 / 工件 / 提问变了(详情页据此回查,粗信号);
 *   · `projectsRevision` —— 项目列表本身变了(新建 / 状态 / 待答数);它还是「表态清单该重拉了」
 *     的那一位(对话页的行动区、左栏都靠它);
 *   · `activityRevision` —— **运行态**:谁在跑 / 最后活动 / 待办,要立刻跟着
 *     `message_start` / `tool_start` / `agent_end` 动;挂在 `projectRevision` 上等于让每个工具
 *     调用触发一次全项目重拉;
 *   · `turnLogRevision` —— **执行轨迹**(`turn_events`):工具调用**结束**那一刻才落行
 *     (服务端先落库、后广播 `tool_end`),所以它单独一位。
 *
 * ⚠️ 这四位都**不是真相**,只是『去查一下』的敲门砖:真相永远来自各自的 `GET /api/...`。
 *
 * ── 这里没有「当前项目」────────────────────────────────────────────
 * 2026-12-05(批 1)起项目页从地址拿项目;批 4 起对话页也从地址拿对话。
 * 「这条事件说的是不是**打开的那条对话所属的项目**」由 `stores/events.ts` 问对话域要,
 * 这个域不持有任何「当前」。
 */
import { create } from "zustand";
import type { ArtifactAcceptanceView, DeliveryVerdict, ProjectSummary } from "@shared/types/platform";
import * as api from "../lib/api";
import { errorMessage } from "../lib/api";

export interface ProjectsState {
  projects: ProjectSummary[];
  projectsLoading: boolean;
  /**
   * **项目列表取到过一次**(成功、失败都算取过;空列表也算读到)。初始是 `false` ——
   * 「还没去取」不是「读到了一个空列表」。拿「没在加载」顶替它的那一版,页面刚打开的第一帧
   * 把一个存在的项目判成「不存在」:旧地址 `#/chat?project=X` 整页加载,人被拽去了项目页
   * (2026-12-06 无头浏览器走查抓到;单测喂的是现成的 `projectsLoaded`,所以一直是绿的)。
   * 判「项目在不在」的读面是 `app/conversationAddress.ts` 的 `projectsLoadedOf`。
   */
  projectsFetched: boolean;
  /**
   * **项目域自己的失败**:`projects_load_failed`(列表读不到)/ `answer_failed` / `verdict_failed`
   * (两个写动作被服务端拒了,原文在这里 —— 那是给用户看的处置,不能吞)。
   * 与对话域的 `error` 分开:那一格是对话页的错误态,列表读失败不该把正在看的对话顶掉。
   */
  error: { code: string; message: string } | null;
  projectRevision: number;
  projectsRevision: number;
  activityRevision: number;
  turnLogRevision: number;

  /** 拉项目列表。App 唯一负责调用(所有路由都挂着),WS 事件经 `projectsRevision` 触发重拉。 */
  loadProjects(): Promise<void>;
  /** 回答问题(HTTP POST;WS 也有等价命令,前端统一走 HTTP 有回执)。 */
  answerQuestion(questionId: string, answer: string): Promise<boolean>;
  /**
   * **甲方的验收裁决**(029,HTTP POST)。返回服务端重新算出来的收货进展;失败返回 `null`
   * (message 已进 `error`,就地显示 —— 四条拒收都是可执行的处置,不能吞)。
   */
  submitVerdict(
    artifactId: string,
    verdict: DeliveryVerdict,
    note?: string,
  ): Promise<ArtifactAcceptanceView | null>;
}

export const useProjectsStore = create<ProjectsState>((set) => ({
  projects: [],
  projectsLoading: false,
  projectsFetched: false,
  error: null,
  projectRevision: 0,
  projectsRevision: 0,
  activityRevision: 0,
  turnLogRevision: 0,

  async loadProjects() {
    set({ projectsLoading: true });
    try {
      const { projects } = await api.listProjects();
      set({ projects: Array.isArray(projects) ? projects : [], projectsLoading: false, error: null, projectsFetched: true });
    } catch (e) {
      set({ projectsLoading: false, error: { code: "projects_load_failed", message: errorMessage(e) }, projectsFetched: true });
    }
  },

  async answerQuestion(questionId, answer) {
    try {
      await api.answerClientQuestion(questionId, answer);
      // 答完 → 问题从队列消失、落一条 decision 工件:两个列表都该重拉。
      set((s) => ({
        projectRevision: s.projectRevision + 1,
        projectsRevision: s.projectsRevision + 1,
      }));
      return true;
    } catch (e) {
      set({ error: { code: "answer_failed", message: errorMessage(e) } });
      return false;
    }
  },

  /**
   * 与 `answerQuestion` 逐字同形,理由也同:两条都改「有事在等你」的计数 ——
   * 验收掉一份,项目可能从**待收货**回到**进行中**(甚至立刻可以收口),
   * 所以三个 revision 全推一格,让项目列表的徽标、项目页与工作项页一起重拉。
   */
  async submitVerdict(artifactId, verdict, note) {
    try {
      const r = await api.submitDeliveryVerdict(artifactId, verdict, note);
      set((s) => ({
        projectRevision: s.projectRevision + 1,
        projectsRevision: s.projectsRevision + 1,
        activityRevision: s.activityRevision + 1,
      }));
      return r.acceptance;
    } catch (e) {
      set({ error: { code: "verdict_failed", message: errorMessage(e) } });
      return null;
    }
  },
}));

/** 供组件按 id 找项目(左栏 / 详情页共用,避免各自 find)。 */
export function projectById(
  projects: ProjectSummary[],
  id: string | null,
): ProjectSummary | undefined {
  if (id === null) return undefined;
  return projects.find((p) => p.id === id);
}
