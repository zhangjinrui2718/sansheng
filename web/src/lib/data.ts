/**
 * Sansheng · 页面读取层的共享 hooks(项目为中心)
 *
 * ── 这个文件取代了旧的 `lib/artifacts.ts` ──────────────────────────
 *
 * 旧文件是「会话为中心」的:一个 `useArtifacts()` 读
 * `GET /api/artifacts?conversationId=` + limit=200,外加 intent/todo/orphanTodos
 * 这套**计划时代**的词表(计划已删)。现在:
 *
 *   - 读取按**项目**分组(每个 hook 都吃 `projectId`);
 *   - 词表(中文读法 + 语义色)搬到 `lib/vocab.ts` —— 它是纯映射,不该和
 *     「怎么取数」混在一个文件里;
 *   - 每个 hook 的 `loading` **初值都是 `true`**。
 *
 * ── 为什么 loading 初值必须是 true(旧文件用一整段注释守过这条)────────
 *
 * 初值 `false` 会让页面首帧拿到 `{loading:false, data:[]}` —— 此时请求还没发出去,
 * 页面已经替用户断言「这个项目没有工件」。于是每次切页必然依次闪:
 * 「还没有工件」→「加载中…」→ 真实结果。**「还没查过」不等于「查过了,是空」。**
 * 这是说假话,不是风格问题。
 *
 * ── 一条纪律:刷新靠 store 的 revision,不靠轮询 ────────────────────
 *
 * WS 事件只递增 `projectRevision` / `projectsRevision`(见 `stores/events.ts`),
 * 页面依赖它重新回查后端拿权威数据 —— 前端不留第二份会漂移的真相。
 * `pollMs` 只给右侧摘要栏做**慢速兜底**(WS 断流时它要能收敛),页面一律不轮询。
 */
import { useCallback, useEffect, useState } from "react";
import { todoKindReachesClient } from "@shared/types/platform";
import type {
  AgentConversationsResponse,
  AgentTurnEventsResponse,
  AnsweredClientQuestionView,
  ArtifactContentView,
  ArtifactView,
  AskView,
  BlockerView,
  // 跨项目的表态事实(批 1.2):对话页行动区与塌缩事实的来源
  BmProjectActions,
  ChangeView,
  ClientQuestionView,
  DutyView,
  // 飞书文档(041):设置页那一节的现状;「交付物」那一页的整份数据。
  FeishuStatusView,
  ProjectDeliverablesView,
  HarnessView,
  MemberConversationView,
  AgentDirectoryEntry,
  MemberView,
  MessagesResponse,
  ProjectDetail,
  ProjectLiveView,
  ProjectRole,
  ProjectUsageResponse,
  ProjectUsageView,
  RoleHarnessView,
  SessionMessageView,
  WorkView,
  WorkspaceView,
} from "@shared/types/platform";
import * as api from "./api";
import { errorMessage } from "./api";
import { memberLocation, projectLocation } from "./entityMeta";
import { toHash, toProjectSection } from "../app/router";
// 四个「去查一下」的 revision 住在项目域;`ChatStatus` / `Turn` 是对话域的类型
// (2026-12-06 起原来的 `stores/chat.ts` 拆成三个域)。
import { useProjectsStore } from "../stores/projects";
import type { ChatStatus } from "../stores/conversations";
import type { Turn } from "../entities/turn";
// ⚠️ **type-only**:只要「连接状态」这个类型,不要传输层本身
// (`lib/ws.ts` 会在浏览器里 new WebSocket,而 `lib/data.ts` 被 node 里的测试直接引用)。
import type { SocketStatus } from "./ws";

/** 客户端请求的页大小。后端有上限时由后端截断,这里不假装知道它的上限。 */
export const ARTIFACT_LIMIT = 200;

interface Loaded<T> {
  data: T;
  loading: boolean;
  error: string | null;
}

/** 通用只读加载器:依赖变化 / revision 变化时重跑。 */
function useLoad<T>(
  fetcher: () => Promise<T>,
  deps: ReadonlyArray<unknown>,
  pollMs = 0,
): Loaded<T | null> {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // eslint-disable-next-line react-hooks/exhaustive-deps -- deps 由调用方声明,见各 hook
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const next = await fetcher();
      setData(next);
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, deps);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (pollMs <= 0) return;
    const id = setInterval(() => void load(), pollMs);
    return () => clearInterval(id);
  }, [load, pollMs]);

  return { data, loading, error };
}

export function useArtifacts(options?: {
  projectId?: string | null;
  pollMs?: number;
}): Loaded<ArtifactView[]> {
  const projectId = options?.projectId ?? null;
  const revision = useProjectsStore((s) => s.projectRevision);
  const r = useLoad(
    // 工件**总是属于某个项目** —— 没有项目时返回空,不去打一个不存在的平级接口。
    // (契约里刻意没有 `/api/artifacts`:跨项目的同类列表等于邀请调用方绕过
    //  项目这个组织维度。)
    () =>
      projectId === null
        ? Promise.resolve({ artifacts: [] as ArtifactView[] })
        : api.listArtifacts(projectId, { limit: ARTIFACT_LIMIT }),
    [projectId, revision],
    options?.pollMs ?? 0,
  );
  return { data: r.data?.artifacts ?? [], loading: r.loading, error: r.error };
}

/**
 * 一件工件的**正文**(现读,`GET /api/artifacts/:id/content`,设计 §4.2)。
 *
 * ⚠️ 正文不在列表里了 —— 它是项目仓里的一份文件(`ArtifactView.bodyPath` 只是
 * 落点)。所以这条 hook 是正文**唯一**的入口;列表拿落点与字节数,正文按 id 现读。
 *
 * ⚠️ **「读不到」不是 `null`。** `data === null` 是「还没拿到过」;而文件被删 /
 * 被回滚读不出来时,拿到的是一份真视图:`runtime: "unavailable"` + `problem`。
 * 渲染方**必须**把那一行印出来 —— 空 `<pre>` / 空 iframe 看起来像「这份工件本来
 * 就没有正文」,而那是假的(同 `useProjectWorkspace` 那条纪律)。
 */
export function useArtifactContent(
  artifactId: string | null,
  at?: string | null,
): Loaded<ArtifactContentView | null> {
  const revision = useProjectsStore((s) => s.projectRevision);
  const r = useLoad<ArtifactContentView | null>(
    () =>
      artifactId === null
        ? Promise.resolve(null)
        : api.fetchArtifactContent(artifactId, at ?? undefined),
    [artifactId, at ?? null, revision],
  );
  return { data: r.data, loading: r.loading, error: r.error };
}

/**
 * 一个项目的**全部交付物**(041)—— 「交付物」那一页唯一的数据入口。
 *
 * revision 变化(裁决一落 / 项目列表刷新)就重拉;再带一个慢轮询 ——
 * 「放到飞书」是项目经理在自己的回合里做的,那件事前端收不到事件,只能回查。
 */
export function useProjectDeliverables(
  projectId: string | null,
  options?: { pollMs?: number },
): Loaded<ProjectDeliverablesView | null> {
  const revision = useProjectsStore((s) => s.projectRevision);
  const projectsRevision = useProjectsStore((s) => s.projectsRevision);
  return useLoad<ProjectDeliverablesView | null>(
    () =>
      projectId === null
        ? Promise.resolve(null)
        : api.getProjectDeliverables(projectId).then((r) => r.deliverables),
    [projectId, revision, projectsRevision],
    options?.pollMs ?? 0,
  );
}

/** 飞书文档的现状(041)—— 设置页那一节。没有项目维度,只随设置重拉。 */
export function useFeishuStatus(): Loaded<FeishuStatusView | null> {
  const settingsRevision = useProjectsStore((s) => s.projectsRevision);
  return useLoad<FeishuStatusView | null>(
    () => api.getFeishuStatus().then((r) => r.feishu),
    [settingsRevision],
  );
}

export function useWorks(projectId?: string | null): Loaded<WorkView[]> {
  const revision = useProjectsStore((s) => s.projectRevision);
  const r = useLoad(
    () =>
      projectId
        ? api.listWorks(projectId)
        : Promise.resolve({ works: [] as WorkView[] }),
    [projectId, revision],
  );
  return { data: r.data?.works ?? [], loading: r.loading, error: r.error };
}

/**
 * 本项目的**阻塞**(哪件事被卡住了)。
 *
 * ⚠️ **独立取,不搭 `useProjectDetail` 的车** —— 那个 hook 会连项目详情一起拉,
 * 而「工作项页要显示卡住它的阻塞」只需要这一份。
 *
 * ⚠️ **它返回的是 `Loaded<BlockerView[]>`** —— `data` 在没加载时是**空数组**,
 * 而「空数组」与「没有阻塞」长得一样。所以**用它的页面要拿 `loading`/`error`
 * 一起判**(关系栏就是这么做的:`loading` ⇒ 「加载中…」,`error` ⇒ 「读不到」,
 * 两者都**不是**「没有」)。
 */
export function useBlockers(projectId?: string | null): Loaded<BlockerView[]> {
  const revision = useProjectsStore((s) => s.projectRevision);
  const r = useLoad(
    () =>
      projectId
        ? api.listBlockers(projectId)
        : Promise.resolve({ blockers: [] as BlockerView[] }),
    [projectId, revision],
  );
  return { data: r.data?.blockers ?? [], loading: r.loading, error: r.error };
}

/**
 * 全部职责(设置页那一段,039)。
 *
 * 什么时候重拉:① 每一轮开工 / 收工都是一次回合 ⇒ `agent_end` ⇒ `projectRevision` 变;
 * ② 你自己刚建 / 改 / 让它现在做一次之后 —— 调用方把 `extra` 加一,立刻重拉(不等下一个回合)。
 * 「下次几点开工」那一行不靠轮询:它印的是绝对时刻,到没到点每半分钟就地重算一次。
 */
export function useDuties(extra = 0): Loaded<DutyView[]> {
  const revision = useProjectsStore((s) => s.projectRevision);
  const r = useLoad(() => api.listDuties(), [revision, extra]);
  return { data: r.data?.duties ?? [], loading: r.loading, error: r.error };
}

/**
 * 全局 agent 目录(2026-12-04 · 批 1.0)。
 *
 * 判「谁面向甲方」读它 —— **角色是全局的**;此前读项目成员表,而跨项目的业务经理
 * 对话里没有「当前项目」这个前提。组织就五个人,一次拉全。
 */
export function useAgentsDirectory(): Loaded<AgentDirectoryEntry[]> {
  const r = useLoad(() => api.listAgents(), []);
  return { data: r.data?.agents ?? [], loading: r.loading, error: r.error };
}

/** 本项目成员(四个固定职能)。 */
export function useProjectMembers(projectId: string | null): Loaded<MemberView[]> {
  const revision = useProjectsStore((s) => s.projectRevision);
  const r = useLoad(
    () =>
      projectId
        ? api.listMembers(projectId)
        : Promise.resolve({ members: [] as MemberView[] }),
    [projectId, revision],
  );
  return { data: r.data?.members ?? [], loading: r.loading, error: r.error };
}

/**
 * 本项目**此刻**的运行态(成员页「正在做什么」区 + 工件页 DAG 的在跑标记)。
 *
 * ── 为什么这个 hook **破例轮询**(全项目唯一一处)──────────────────
 *
 * 文件头那条纪律是「页面不轮询,刷新靠 revision」,理由是「前端不留第二份会漂的
 * 真相」。这一条不违反它,但必须说清差别:**它问的问题本身就是「现在」**。
 *
 *   - WS 驱动的 revision 只覆盖**状态迁移**(建轮 / 起工具 / 收口)。一个跑了
 *     16 分钟的 worker 回合,在两次工具调用之间可能安静好几分钟 —— 那段时间里
 *     没有事件、界面停在最后一帧,而用户看到的正是他最怕的那件事:
 *     「它是不是挂了」。**心跳只能由定时器给。**
 *   - 更要紧的一条:**WS 断了 REST 还在**。轮询这条路是「系统还活着」的独立证据,
 *     把 liveness 判据只挂在 WS 上,等于把「浏览器没收到消息」显示成「后台死了」。
 *
 * 所以:revision(WS 敲门)+ 2.5s 轮询(心跳)合起来用。`pollMs` 可关(测试与
 * 「只想知道一次」的读者传 0),默认开。
 *
 * ⚠️ **`data === null` 表示「还没有拿到过」,不是「没有运行态」** —— 与
 * `useProjectUsage` 同一条理由:一个凭空造的空白运行态会被读成「一切正常且空闲」。
 * 调用方只在 `error === null && data !== null` 时把里面的字段当事实。
 *
 * ⚠️ **`loading` 在每一次轮询里都会短暂为 `true`** —— 它是「这一刻在查」,不是
 * 「还没有数据」。调用方显示加载态时必须用 `loading && data === null`,
 * 否则整块面板每 2.5 秒闪一次。
 */
export function useProjectLive(
  projectId: string | null,
  options?: { pollMs?: number },
): Loaded<ProjectLiveView | null> & { fetchedAt: number | null } {
  const revision = useProjectsStore((s) => s.activityRevision);
  const pollMs = options?.pollMs ?? LIVE_POLL_MS;
  const [fetchedAt, setFetchedAt] = useState<number | null>(null);

  const load = useCallback(async () => {
    if (projectId === null) return null;
    const r = await api.getProjectLive(projectId);
    setFetchedAt(Date.now());
    return r.live;
  }, [projectId, revision]);

  const r = useLoad<ProjectLiveView | null>(
    () => (projectId === null ? Promise.resolve(null) : load()),
    [load],
    pollMs,
  );
  // 切项目时把上一份的接收时刻清掉 —— 留着它会让新项目的「距今」从旧快照算起。
  useEffect(() => {
    if (projectId === null) setFetchedAt(null);
  }, [projectId]);
  return {
    // ⚠️ **取数失败时不许把上一份快照当成「此刻」用** —— 见 `liveForDisplay`。
    data: liveForDisplay(r.data, r.error),
    loading: r.loading,
    error: r.error,
    fetchedAt,
  };
}

/**
 * 「这一份运行态**还能不能当此刻用**」—— 取数失败时把运行期那几位降级成「读不到」。
 *
 * ── 为什么必须做这一步(它是用户那句担心的镜像)────────────────────
 *
 * 用户担心的是「系统已经挂了,而实际还在运行」。它的镜像同样致命:**系统真的挂了,
 * 而界面还在显示「正在跑」** —— `/live` 一旦失败(宿主被杀、端口断了、HTTP 500),
 * `useLoad` 保留上一份 `data`(这是对的,不能把界面清空成「什么都没有」),
 * 但那份快照里的 `turn` / `dispatch` 是**内存事实**,它们只在**取到的那一刻**成立。
 * 继续显示 ⇒ 屏幕上有一个呼吸的绿点,而它证明的是几秒前的事。
 *
 * 所以:失败时
 *   - `runtime` 降级为 `"unavailable"`(页面据此显示灰点 + 「运行态读不到」);
 *   - 每个 agent 的 `turn` 归零、`dispatch` 的心跳归零;
 *   - **库派生的那几位原样保留**(`currentWorks` / `todos` / `lastMessage` /
 *     项目计数)—— 它们不是「此刻」,失败不会让它们变假。
 *
 * 纯函数、导出给测试:这条降级是**判据**,不该只活在一个 hook 的闭包里。
 */
export function liveForDisplay(
  live: ProjectLiveView | null,
  error: string | null,
): ProjectLiveView | null {
  if (live === null) return null;
  if (error === null) return live;
  return {
    ...live,
    runtime: "unavailable",
    dispatch: { ...live.dispatch, lastRunAgeMs: null, draining: false },
    runningTurns: 0,
    agents: live.agents.map((a) => ({ ...a, turn: null })),
  };
}

/** 运行态的轮询周期。2.5s:足够让「已跑 12s」看起来在走,又不至于打满本机 HTTP。 */
export const LIVE_POLL_MS = 2500;

/**
 * `useProjectDetail` 的返回值**加上 `projectId`**。
 *
 * ⚠️ **为什么要把它整个传下去,而不是各块各自调一次 hook**:两个 hook 实例
 * 会各自 fetch、各自维护 `loading` ⇒ **同一份数据在两块面板里可能一处写
 * 「加载中」、另一份写「没有等你验收的东西」**。这不是理论上的不整齐 ——
 * 它会把「还没查过」渲染成「查过了是空的」,那正是这个项目反复吃亏的那类
 * 静默失败。
 *
 * 详情实例的唯一落点(2026-12-05,领域模型重构批 1)= **项目详情外壳**
 * (`features/projects/ProjectsPage`):它取一次,传给页头与当前分段 ——
 * 切分段不重拉,页头与分段读的也永远是同一份。(此前对话页本体是唯一落点;
 * 那条流跨项目之后它改读 `useBmActions`。)
 *
 * `projectId` 也在里面:「还没选项目」这一档是**共同**的前置条件,
 * 判在持有数据的那一处,不在每一块里各写一遍。
 */
export type ProjectDetailState = {
  projectId: string | null;
  detail: ProjectDetail | null;
  blockers: BlockerView[];
  loading: boolean;
  error: string | null;
  /**
   * 服务端**明说这个项目不存在**(`not_found`,2026-12-05)—— 与别的读失败分开:
   * 「不存在」是一个事实,「读不到」不是。项目页据它说「找不到这个项目」;
   * 别的失败(断连、500)只说「读不到」,不说「没有」。
   */
  notFound: boolean;
};

/**
 * 一次失败是不是**服务端明说这个东西不存在**(`not_found`)。纯函数。
 *
 * ⚠️ 只认机器可读的 `ApiError.code`,**不认文案** —— 文案会改;而把一次读不到
 * 说成「没有这个项目」是一句自信的假话。
 */
export function notFoundOf(e: unknown): boolean {
  return e instanceof api.ApiError && e.code === "not_found";
}

/**
 * 项目详情 + 阻塞(「哪件事被卡住了」)。`projectId` 为空时不发请求。
 *
 * `pollMs` 只给右侧摘要栏做慢速兜底(WS 断流时它要能收敛);页面不轮询。
 */
export function useProjectDetail(
  projectId: string | null,
  options?: { pollMs?: number },
): ProjectDetailState {
  const revision = useProjectsStore((s) => s.projectRevision);
  const pollMs = options?.pollMs ?? 0;
  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [blockers, setBlockers] = useState<BlockerView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);

  const load = useCallback(async () => {
    if (!projectId) {
      setDetail(null);
      setBlockers([]);
      setNotFound(false);
      setLoading(false);
      return;
    }
    setLoading(true);
    setNotFound(false);
    try {
      const [d, b] = await Promise.all([
        api.getProject(projectId),
        api.listBlockers(projectId),
      ]);
      setDetail(d.project);
      setBlockers(Array.isArray(b.blockers) ? b.blockers : []);
      setError(null);
    } catch (e) {
      // 只有**项目那一次读**说 `not_found` 才算「不存在」;阻塞列表读失败、网络断、
      // 别的 code 都只是读不到(把读不到说成「没有这个项目」是一句自信的假话)。
      setNotFound(notFoundOf(e));
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, [projectId, revision]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (pollMs <= 0) return;
    const id = setInterval(() => void load(), pollMs);
    return () => clearInterval(id);
  }, [load, pollMs]);

  return { projectId, detail, blockers, loading, error, notFound };
}

/**
 * **跨项目的表态事实**(2026-12-05 · 批 1.2):`GET /api/bm/actions`,每个项目一份
 * (待验收 / 裁决 / 提问台账 / 工作项的确认时刻)。业务经理那条流跨项目之后,
 * 对话页的行动区与塌缩事实从这一份算出来 —— **这里不下判断**,判据仍在
 * `entities/streamCards.ts`,逐个项目过一遍的接线在 `entities/bmStream.ts`。
 *
 * 随 `projectsRevision` 重拉:答问 / 裁决 / 确认开工之后的 WS 事件都推它
 * (与 `useClientQuestions` 同一个敲门砖)。
 */
export function useBmActions(): Loaded<BmProjectActions[]> {
  const revision = useProjectsStore((s) => s.projectsRevision);
  const r = useLoad(() => api.getBmActions(), [revision]);
  return { data: r.data ?? [], loading: r.loading, error: r.error };
}

/** 所有项目里等甲方答的问题(待办 / 评审队列)。 */
export function useClientQuestions(): Loaded<ClientQuestionView[]> & {
  /** 因项目已收口而不在待答队列里的条数。⚠️ 必须被显示,不许静默丢弃(见契约注释)。 */
  fromClosedProjects: number;
  /**
   * 那批被排除的提问,**带项目坐标**(与上面那个全局计数同源)。
   * ⚠️ 面板按当前项目显示之后,全局计数答不对问题(会把别的项目的条数报在当前项目
   * 名下)—— 计数必须从这一份里按项目数出来。
   */
  closedProjectQuestions: ClientQuestionView[];
  /** F3:「已答复、业务经理还没处置」条数,按项目分(projectId → count)。 */
  answeredUnconsumed: Record<string, number>;
  /** 已答复行(v5,塌缩事实来源;含 consumedAt,「整理中 / 已落工件」由它区分)。 */
  answered: AnsweredClientQuestionView[];
} {
  const revision = useProjectsStore((s) => s.projectsRevision);
  const r = useLoad(() => api.listClientQuestions(), [revision]);
  return {
    data: r.data?.questions ?? [],
    loading: r.loading,
    error: r.error,
    fromClosedProjects: r.data?.fromClosedProjects ?? 0,
    closedProjectQuestions: r.data?.closedProjectQuestions ?? [],
    answeredUnconsumed: r.data?.answeredUnconsumed ?? {},
    answered: r.data?.answered ?? [],
  };
}

/**
 * 本项目里**角色之间**的提问(内部协作),不是等甲方答的问题。
 *
 * 与 `useClientQuestions()` 刻意分开:那个是**用户的队列**(要动手答),这个是
 * **团队内部的横向沟通**(看了知道进度,不需要用户插手)。混在一起会让用户
 * 以为自己欠了 20 个回答。
 */
export function useProjectAsks(projectId: string | null): Loaded<AskView[]> {
  const revision = useProjectsStore((s) => s.projectRevision);
  const r = useLoad(
    () => (projectId ? api.listProjectAsks(projectId) : Promise.resolve({ asks: [] as AskView[] })),
    [projectId, revision],
  );
  return { data: r.data?.asks ?? [], loading: r.loading, error: r.error };
}

/**
 * 项目工作区 · 只读观测面(设计 `docs/DESIGN-WORKSPACE.md` §4.4,P0)。
 *
 * ⚠️ `data === null` 是「**还没拿到过**」,不是「工作区是空的」—— 与
 * `useProjectLive` 同一条理由:`WorkspaceView` 自己带 `runtime` 状态字段,
 * 调用方**只有在拿到 data 之后**才有资格判断「有没有文件」。
 * 把 `null` 渲染成空目录,就是把「还没查」说成「查过了,是空的」。
 * (`index` 现在只剩 `{ paths: number }` —— 分期的 `not_migrated` 兜底已作废。)
 */
export function useProjectWorkspace(projectId: string | null): Loaded<WorkspaceView | null> {
  const revision = useProjectsStore((s) => s.projectRevision);
  const r = useLoad<WorkspaceView | null>(
    () =>
      projectId === null
        ? Promise.resolve(null)
        : api.getProjectWorkspace(projectId).then((x) => x.workspace),
    [projectId, revision],
  );
  return { data: r.data, loading: r.loading, error: r.error };
}

/** 本项目的变更记录(提议 → 评审 → 接受/实施)。 */
export function useProjectChanges(projectId: string | null): Loaded<ChangeView[]> {
  const revision = useProjectsStore((s) => s.projectRevision);
  const r = useLoad(
    () =>
      projectId
        ? api.listProjectChanges(projectId)
        : Promise.resolve({ changes: [] as ChangeView[] }),
    [projectId, revision],
  );
  return { data: r.data?.changes ?? [], loading: r.loading, error: r.error };
}

/**
 * 成员页的「他产生了什么对话」清单(`GET /api/projects/:id/member-conversations`)。
 *
 * 条数来自后端的 SQL `GROUP BY agent_id` —— **不要**改成拿 `useProjectMessages` 在
 * 客户端分组:那条读函数每条会话只取最早的 200 条,消息一多,数出来的条数会静默少数。
 */
export function useMemberConversations(projectId: string | null): Loaded<MemberConversationView[]> {
  const revision = useProjectsStore((s) => s.projectRevision);
  const r = useLoad(
    () =>
      projectId
        ? api.listMemberConversations(projectId)
        : Promise.resolve({ groups: [] as MemberConversationView[] }),
    [projectId, revision],
  );
  return { data: r.data?.groups ?? [], loading: r.loading, error: r.error };
}

/**
 * **某一个成员的对话全文**(`GET /api/projects/:id/agents/:agentId/conversations`)。
 *
 * ⚠️ **与 `useMemberConversations()` 不是一回事**:那条给的是「每人一条清单」
 * (每条 90 字的摘要 + 一个总数);这条给的是「**某个人具体说了什么**」——
 * 逐条对话线 + 选中那条线的**全文**。成员页要展示「对话内容」时用这条。
 *
 * ⚠️ **`data` 可能是 `null`**(而不是 `[]`):「还没查过」与「查过了,是空」是
 * 两件事,前者不许渲染成「他一句话都没说过」(与 `useProjectUsage` 的同一条
 * 纪律)。调用方只在 `loading === false && error === null` 时把 `data` 当数据。
 *
 * ⚠️ **刷新靠 `projectRevision`** —— WS 的 `agent_end` / `work_changed` 等事件
 * 递增它,页面据此回查**权威值**。事件会丢(断流),库不会。
 */
export function useAgentConversations(
  projectId: string | null,
  agentId: string | null,
  sessionId?: string | null,
): Loaded<AgentConversationsResponse | null> {
  const revision = useProjectsStore((s) => s.projectRevision);
  const r = useLoad(
    () =>
      projectId !== null && agentId !== null
        ? api.listAgentConversations(projectId, agentId, { sessionId: sessionId ?? undefined })
        : Promise.resolve(null),
    [projectId, agentId, sessionId ?? null, revision],
  );
  return { data: r.data, loading: r.loading, error: r.error };
}

/**
 * 「他做了什么」—— 某个成员的**执行轨迹**(migration 035 的 `turn_events`)。
 *
 * 与 `useAgentConversations` 的分工:那条答「他说了什么」(对话全文,回合的
 * **正文**),这条答「他做了什么」(逐次工具调用 / provider 故障 / 回合级标记,
 * 按回合分组)。真机排查「它到底卡在哪一步」要的是这一面。
 *
 * ⚠️ **进行中的回合也在**(2026-11-25 起工具行逐条落库):每次工具调用结束,
 * 服务端先写行、再广播 `tool_end` —— 前端据此敲 `turnLogRevision` 重拉。
 * 没收口的回合带 `finished: false`,界面标「未结束」,不把半截读成全部。
 * 正文流(说了什么)仍然只在它正在流的时候看得见。
 *
 * `data === null` 的语义与刷新机制同 `useAgentConversations` 一条纪律。
 */
export function useAgentTurnEvents(
  projectId: string | null,
  agentId: string | null,
): Loaded<AgentTurnEventsResponse | null> {
  const revision = useProjectsStore((s) => s.projectRevision);
  const turnLogRevision = useProjectsStore((s) => s.turnLogRevision);
  const r = useLoad(
    () =>
      projectId !== null && agentId !== null
        ? api.listAgentTurnEvents(projectId, agentId)
        : Promise.resolve(null),
    [projectId, agentId, revision, turnLogRevision],
  );
  return { data: r.data, loading: r.loading, error: r.error };
}

/**
 * 本项目**全部会话**的消息(内部会话 + 交付会话),按时间归并。
 *
 * ── 它是给谁用的(**不是**对话页)──────────────────────────────────
 *
 * 对话页走 store(WS 流式 + 刷新回填),不读这里。这条 hook 的读者是**项目页的
 * 「组织运行态」卡**:平台通知(`kind === "system"`)的全文落点在那里。
 *
 * ── 为什么不必新开端点 ──────────────────────────────────────────
 *
 * `GET /api/projects/:id/messages`(`views.ts` 的 `listProjectMessages`)本来就把
 * 项目下所有会话的消息归并好、并带上契约里的 `kind` —— 平台通知要的字段它全有。
 * 新开一条只读端点等于把同一份数据抄第二遍,还要多养一个「有没有人读」的问题。
 *
 * ⚠️ **与 `useMemberConversations()` 不冲突,但别混用**:那条端点的 `total` 来自
 * SQL `GROUP BY agent_id`,是条数的真值;这条端点是**每条会话最多 N 条**的分页结果。
 * 要显示条数只许用前者(理由见上一段注释),这条只用来取正文。
 */
export function useProjectMessages(projectId: string | null): Loaded<SessionMessageView[]> {
  const revision = useProjectsStore((s) => s.projectRevision);
  const r = useLoad<MessagesResponse | null>(
    () => (projectId ? api.getProjectMessages(projectId) : Promise.resolve(null)),
    [projectId, revision],
  );
  return { data: r.data?.messages ?? [], loading: r.loading, error: r.error };
}

// ── 用量(这个项目花了多少 token)──────────────────────────────────

/**
 * 本项目的 token 用量聚合(契约 `ProjectUsageView`)。
 *
 * ── 三条与这个页面直接相关的决定 ──────────────────────────────────
 *
 *   ① `projectId === null` **交 `null`**(不适用)—— 这一层的读者只有项目详情的
 *      两个分段,它们的项目都从地址来。没挂项目的对话花的钱在顶栏 Σ 里(连接域)。
 *   ② `days` **必须由调用方传**:「今日」与「最近 7 天」是两个不同的问题,
 *      而窗口一旦写死在这一层,页面就再也问不了「总共花了多少」
 *      (那个数在 `allTime` 里,不受窗口影响)。
 *   ③ 刷新靠 `projectRevision` —— WS 的 `usage_recorded` / `agent_end` 等事件
 *      递增它,页面据此回查权威值。**权威值永远以后端为准**:事件会丢(断流),
 *      库不会。`loading` 初值为 `true`(见文件头):「还没查过」不是「查过了,是 0」。
 *
 * ⚠️ 返回的 `data` **可以是 `null`**(与 `useArtifacts` 那些返回 `[]` 的 hook 不同):
 * 数组有一条诚实的空值(「没有工件」),而用量**没有** —— 一个凭空造的 `0`
 * 会在首帧被读成「这个项目一分钱没花」,与「还没查过」长得一模一样
 * (文件头那条 `loading` 初值为 true 的规矩说的就是这件事)。
 * 调用方应当只在 `loading === false && error === null` 时把数字当数字。
 */
export function useProjectUsage(
  projectId: string | null,
  options?: { days?: number; limit?: number },
): Loaded<ProjectUsageView | null> {
  const revision = useProjectsStore((s) => s.projectRevision);
  const days = options?.days;
  const limit = options?.limit;
  const r = useLoad<ProjectUsageResponse | null>(
    () => {
      const opts = {
        ...(days !== undefined ? { days } : {}),
        ...(limit !== undefined ? { limit } : {}),
      };
      // ⚠️ 没有项目就没有「这个项目的用量」这一说 ⇒ 交 `null`(「还没查过 / 不适用」),
      // 不去打没挂项目的对话那条端点(它已随 `/api/intake/*` 一起退役)。
      return projectId !== null ? api.getProjectUsage(projectId, opts) : Promise.resolve(null);
    },
    [projectId, revision, days, limit],
  );
  return { data: r.data?.usage ?? null, loading: r.loading, error: r.error };
}

// ── 角色能力面(全局面;对话页的「谁面向甲方」判据的一半)─────────────

/**
 * 模块级缓存的 `GET /api/harness`。**失败不缓存** —— 一次网络抖动不该把
 * 「读不到角色能力面」钉死到整个会话(那样对话页会一直显示不出业务经理的发言)。
 */
let harnessPromise: Promise<HarnessView> | null = null;

/**
 * 丢掉模块级缓存。**上下文变了就必须调它** —— 这份判据里有一半是**随上下文变**的:
 * 有项目 / 没项目时同一角色的**工具面不同**(scope 门),而缓存是**标签页级**的。
 * 不失效的后果与「0 个工具」是同一类谎:组织刚播种(或被重置)之后,页面还拿着
 * 那一刻的旧响应,而它**看起来完全正常**。
 *
 * 调用点:`project_opened`(这条对话挂上项目,scope 变了)与「重置数据」之后。
 */
export function invalidateHarnessCache(): void {
  harnessPromise = null;
}

export function loadHarnessOnce(): Promise<HarnessView> {
  if (harnessPromise === null) {
    harnessPromise = api.getHarness().catch((e: unknown) => {
      harnessPromise = null;
      throw e;
    });
  }
  return harnessPromise;
}

/**
 * 四个角色的能力面(只读,`clientFacing` 是代码内常量的投影)。
 *
 * `ready === false` 表示**还没有拿到这份判据** —— 调用方不许据此断言
 * 「这个人不面向甲方」(见 `channelOf` 的 fail-closed 分支与其后果说明)。
 */
export function useHarnessRoles(options?: {
  /**
   * 调用方**知道盘上的东西变了**时把它 +1(例:成员页里刚保存了一个提示词单元)。
   *
   * 为什么要这一位:这一份读的是**模块级缓存**(`loadHarnessOnce`),而成员页的
   * 页签角标(`roleIssueCount`)就是拿它算的。面板里保存之后若不重取,角标会
   * **继续显示「N 处需要注意」,而用户刚把它修完** —— 屏幕上说着与事实相反的话,
   * 而且看起来完全正常(2026-10-06 合并 harness 到成员页时把两个读者摆到同一屏才暴露)。
   * `revision > 0` 时先失效缓存再读;**默认 0 = 沿用既有的「一次读、会话级缓存」**。
   */
  revision?: number;
}): {
  roles: RoleHarnessView[];
  ready: boolean;
  error: string | null;
} {
  const revision = options?.revision ?? 0;
  const [roles, setRoles] = useState<RoleHarnessView[]>([]);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (revision > 0) invalidateHarnessCache();
    loadHarnessOnce()
      .then((h) => {
        if (cancelled) return;
        setRoles(h.roles);
        setReady(true);
        setError(null);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setReady(false);
        setError(errorMessage(e));
      });
    return () => {
      cancelled = true;
    };
  }, [revision]);

  return { roles, ready, error };
}

// ── 通道分离:对话页 = **由用户触发在页面上展示的那条通道**(设计 1 §2.10 / W2-④)──
//
// ── 判据换过一次(W2-④,2026-10-06):角色级 → 封套级 ──────────────────
//
// **旧判据**(A3):`agentId → MemberView.role → HarnessView.clientFacing` 两跳,
// 「谁面向甲方」⇒ 进甲方通道。它答的是**这个人是谁**。
//
// **新判据**(用户的原话):页面上只展示「**由用户触发在页面上展示的通道**」。
// 其实还有由工件触发的(与项目经理的对话)、某个角色触发的(多人会议)等等,
// 而那些不进页面。⇒ 判据是**这一轮为什么存在**,与「谁在说话」「他是不是甲方接口」
// **无关**:
//
//     进甲方通道 ⟺ 用户消息(`agentId === null`)
//                ∨ `source === "broadcast"`(tell_client 的播报,**无条件**显示)
//                ∨ `trigger.kind === "user"` 的回合正文
//     其余一律不进 —— 无论它由谁触发、是哪个角色
//
// **为什么 `clientFacing` 不再是判据**:业务经理**被工件叫醒的那一轮正文也不显示**
// —— 它若真对甲方说了话,那话在 `tell_client` 的**播报**里(那是另一条独立消息,
// 带 `source: "broadcast"`,无条件显示)。
//
// ⚠️ **`ctx` 还在,但它的地位被降级了(只剩回退)**:`origin === {source:"unknown"}`
// 的那些轮是**封套没到**的轮。W3-① 之前它唯一的来源是 REST 回填
// (`chat.ts` 的 `messageToTurn` —— 库里没落那两维);**现在缺口已闭合**
// (`SessionMessageView.origin`,migration 019),`unknown` 只剩两个来源:
//
//   - **019 之前写入的存量行**(那两列当时没被记录,回填就是编造)——
//     本文件第 5 步的回退判据对它们继续有效;
//   - 前端 `tool_start` 抢在 `message_start` 前面建轮(与库无关)。
//
// ⚠️ **不许把第 5 步删掉。** 它今天仍然真的会被读到(存量行 + 抢跑轮),
// 而删掉它就得在「刷新即清空对话」(fail-closed)与「所有 unknown 轮一律显示」
// 之间二选一 —— 两个都错。它现在的定位是**对旧数据的兜底**,不是主判据。
//
// 历史(留着,因为它是这条设计的理由):缺口存在时第 5 步是**刷新后的全部历史**,
// 而回退判据按角色两跳 ⇒ 业务经理(`clientFacing`)被工件/待办叫醒的那一轮,
// 刷新之后又出现在对话页上。两条路(流式 / 刷新)判据不一致 —— 那正是 W3-①。

/** 一轮属于哪条通道。三值而不是布尔:系统提示既不是甲方说的,也不是内部角色的。 */
export type TurnChannel = "client" | "system" | "internal";

export interface ChannelContext {
  /**
   * agentId → role(`GET /api/agents`,**全局**;2026-12-04 起不再读项目成员表)
   * —— 只在 unknown 回退里读。
   */
  readonly rolesByAgentId: ReadonlyMap<string, ProjectRole>;
  /** 面向甲方的角色(`GET /api/harness` 的 `RoleHarnessView.clientFacing`)—— 同左 */
  readonly clientFacingRoles: ReadonlySet<ProjectRole>;
  /** 判据是否已就绪(harness 拿到了没)—— 只影响提示的措辞,不影响分类 */
  readonly ready: boolean;
  /** 当前上下文是**没挂项目的对话**(没有项目 ⇒ 没有成员表) */
  readonly intake: boolean;
}

export function channelContextOf(input: {
  /**
   * 全局 agent 目录(2026-12-04)。**角色不属于任何项目** —— 此前这里收的是
   * `GET /api/projects/:id/members`,跨项目对话里那一份压根不存在。
   */
  agents: readonly Pick<AgentDirectoryEntry, "id" | "role">[];
  /**
   * 只需要「角色 → 是否面向甲方」这一列。**收窄类型是有意的**:判据只依赖
   * `ROLE_SPECS` 的这一个布尔,收窄之后测试能直接喂一张两列的表,
   * 而不必造一份完整的 `RoleHarnessView`。
   */
  roles: ReadonlyArray<Pick<RoleHarnessView, "role" | "clientFacing">>;
  ready: boolean;
  intake: boolean;
}): ChannelContext {
  return {
    rolesByAgentId: new Map(input.agents.map((a) => [a.id, a.role])),
    clientFacingRoles: new Set(
      input.roles.filter((r) => r.clientFacing).map((r) => r.role),
    ),
    ready: input.ready,
    intake: input.intake,
  };
}

/**
 * 这一轮该进哪条通道(设计 1 §2.10 的**新判据**,W2-④)。
 *
 * ── 判据(顺序不能换)────────────────────────────────────────────
 *
 * 1. **平台通知**(`role === "system"`)⇒ `system`:**既不进甲方通道,也不进对话页**。
 *    `agentId === null` **不等于「甲方」** —— 它有**两个**作者:`kind='user'`
 *    (甲方)与 `kind='system'`(平台通知,`host/serve.ts` 的 `announceDrain` /
 *    `reportUnannouncedTurn`)。所以先按 `Turn.role`(kind 的投影)把 system 摘出去;
 *    落点是「项目」页的「组织运行态」,对话页只留条数(`partitionTurns().notices`)。
 * 2. **甲方自己说的话**(`agentId === null`)⇒ `client`。
 * 3. **播报封套**(`origin.source === "broadcast"`,只有 `tell_client` 发它)⇒
 *    `client`,**无条件** —— 它是一条独立落库的消息,不属于任何回合,所以
 *    「工件触发的那一轮」里的播报**不被连坐**(验收判据②的方向)。
 * 4. **回合封套**(`origin.source === "turn"`)⇒ 只有 `trigger.kind === "user"`
 *    的那一轮正文进;`todo`(排空器按待办叫醒的,`todoKind` 说清是哪条)
 *    默认**一律不进** —— 无论说话人是谁、是不是 `clientFacing`。
 *    **⚠️ 一条例外(2026-10-06 真机加的)**:`todoKind` 落在
 *    `CLIENT_FACING_TODO_KINDS`(`handover` / `report_downstream` /
 *    `resume_client`)且说话人 `clientFacing` 时,**正文进甲方通道** ——
 *    事故现场与「为什么这三类不算语义猜测」写在 `shared/types/platform.ts`
 *    那个集合的定义上,那里是**唯一真相**(本步与 `host/serve.ts` 的
 *    `detectUnannouncedTurn` 都从那里取,不各抄一份)。
 * 5. **封套没到**(`origin.source === "unknown"`)⇒ **回退到角色的两跳判据**
 *    (`agentId → role → clientFacing`),映射缺失时 fail-closed。理由与缺口见上面
 *    那段「`ctx` 还在,但它的地位被降级了」。
 *
 * ── 为什么 `ctx` 这个参数还留着(而不是简化签名)──────────────────
 *
 * 第 5 步**真的会读它**:`unknown` 在今天**不是**「刷新后的全部历史」了
 * (W3-① 已闭合),但它仍是**019 之前存量行**的判据 —— 用户库里就有这样一批消息。
 * 把 `ctx` 从签名里删掉,就得在「旧数据一律清空」与「旧数据一律显示」之间二选一
 * —— 两个都错。删掉参数省下的是两个调用点(`MessageList` / `ChatSurface` 经
 * `channelActivityOf`),代价是判据**无声地**倒向一侧。
 */
export function channelOf(turn: Turn, ctx: ChannelContext): TurnChannel {
  if (turn.role === "system") return "system";
  if (turn.agentId === null) return "client";
  const origin = turn.origin;
  if (origin.source === "broadcast") return "client";
  if (origin.source === "turn") {
    if (origin.trigger.kind === "user") return "client";
    if (origin.trigger.kind !== "todo") return "internal";
    // ── ⚠️ 行首 `[未播报]` = 这一回合**自己声明了没对甲方说** ⇒ 留在内部 ────
    //
    // 2026-10-07 真机事故:下面那三类待办的正文**默认进甲方通道**(2026-10-06 修的,
    // 为了别再出现「关键张力没到甲方」),但业务经理的提示词同时要求
    // 「平台叫醒的回合、没调 tell_client ⇒ 正文第一行必须是 `[未播报]`」。
    // **两条规矩在这三类上直接打架**,而模型照着提示词走:
    //
    //   真机现场 `resume_client` 那条 1988 字,`[未播报] 评估 1 条 —— …` 开头,
    //   后面跟着 1744 字的内部工作日志(工件 id、阻塞处置、要通知谁重做)。
    //   它被判成 client ⇒ **甲方在对话页上读到了这段内部记录**。
    //
    // 判据就是那个标记的**字面意思**:`[未播报]` = 本回合没播。写在第 0 个正文块
    // 的行首时,它就是一句机器可判的声明 —— 与 `serve.ts` 的
    // `detectUnannouncedTurn`(④ 认同一个标记)是同一份语义的两端。
    //
    // **fail-closed**:拿不准时留内部(上面那段已经写明了这条方向)。
    // 历史数据一并被这一条救回来 —— 不需要迁移。
    if (turnIsWorkLog(turn)) return "internal";
    // ⚠️ 这三类待办按定义就是冲着甲方去的(交付 / 交代下游 / 处置甲方的答复)。
    // 真机现场:业务经理 24 次 todo 回合、`tell_client` 调用 0 次,而 14:52 那条
    // 「档位与 <$25k Cash account 不匹配」正文被这一步整条滤掉 —— 甲方从头到尾
    // 不知道自己的两个拍板互相打架。
    // **两半都要成立**:todoKind 在那个闭合集里(库内事实)、说话人 clientFacing。
    // 少任何一半都回到 `internal`(fail-closed:宁可晚一拍,不可通道分离失效)。
    if (todoKindReachesClient(origin.trigger.todoKind) && turn.agentId !== null) {
      const role = roleOfTurn(turn, ctx);
      if (role !== undefined && ctx.clientFacingRoles.has(role)) return "client";
    }
    return "internal";
  }
  return fallbackChannelOf(turn, ctx);
}

/**
 * 这一轮**有没有可能**进甲方通道 —— `channelOf` 的**超集**判据(2026-12-05)。
 *
 * `channelOf` 答「进不进」;这里只答「有没有可能」,而且**故意不看说话人是谁**:那一跳
 * 要查全局角色目录,而调用它的地方(`stores/events.ts` 在回合收口时决定哪些轮落进
 * 业务经理那条流)手上只有轮本身。它只会**多留**,不会少留 —— 多留下的轮渲染时照样
 * 过 `channelOf`(判据只有一处),被滤掉的照常计入「内部回合 N」。
 *
 * 与服务端那个预筛(`repo/sessions.ts` 的 `listBmStreamRows`)是同一个方向的两端:
 * 已落库那一层在服务端先筛,在飞 / 刚收口的这一层在前端这里先筛。
 * ⚠️ 两处都必须是 `channelOf` 的超集 —— `tests/web/bm-stream-surface.test.ts` 钉服务端那一份,
 * `tests/web/bm-stream.test.ts` 钉这一份(全组合矩阵)。
 */
export function turnMayReachClient(turn: Turn): boolean {
  if (turn.role === "system") return true;
  if (turn.agentId === null) return true;
  const origin = turn.origin;
  if (origin.source === "broadcast") return true;
  if (origin.source === "turn") {
    if (origin.trigger.kind === "user") return true;
    if (origin.trigger.kind !== "todo") return false;
    // 行首 `[未播报]` = 这一回合自己声明了没对甲方说(与 `channelOf` 第 4 步同一条)
    if (turnIsWorkLog(turn)) return false;
    return todoKindReachesClient(origin.trigger.todoKind);
  }
  // 封套没到:回退判据在没挂项目的对话里可能判甲方通道 ⇒ 拿不准就留
  return true;
}

/**
 * 工作记录标记的行首判据 —— **行首**,不是包含(设计 1 §2.10.2c 的 ④)。
 *
 * ⚠️ **`web/src/features/chat/MessageList.tsx` 的 `splitWorkLog` 与本函数共用它**
 * (那条路径按段渲染,这条按通道分流)。`src/platform/host/serve.ts` 里还有一份
 * 逐字相同的 —— 那份**不能**从这里取:server 侧禁 `@shared` 的 value import,
 * 而这条是值不是类型。三处的语义必须一致,改这里就去看那两处。
 */
export const WORK_LOG_LINE = /^[ \t]*\[未播报\]/;

/**
 * 这一回合的正文**是不是一条工作记录** —— 判据是「**第一个正文块**的第一行」。
 *
 * ⚠️ **只认第一个正文块,不认「正文里任意一行」**:`[未播报]` 写在文末或夹在
 * 段落中间时,那一轮可能真有一段话是给甲方的(提示词明确说那样写**不算**)。
 * 认「第一行」与提示词的要求、与 `serve.ts` 的 `detectUnannouncedTurn`
 * (`input.text.split("\n").some(...)`,那份宽松些)**方向一致**:都是在问
 * 「这一轮有没有声明自己没播」。
 */
export function turnIsWorkLog(turn: Turn): boolean {
  const first = turn.blocks.find((b) => b.kind === "text");
  if (first === undefined || first.kind !== "text") return false;
  return WORK_LOG_LINE.test(first.text);
}

/**
 * 这一轮说话人的 role —— 查不到时给 `undefined`(调用方 fail-closed)。
 *
 * 存在的理由:`channelOf` 第 4 步要判「说话人是不是 `clientFacing`」,而
 * `fallbackChannelOf` 里已经有一份逐字同形的代码。**两份写法就是两份定义** ——
 * 本项目为它付过代价,所以这里抽成一个函数,两条路共用。
 */
function roleOfTurn(turn: Turn, ctx: ChannelContext): ProjectRole | undefined {
  return turn.agentId === null ? undefined : ctx.rolesByAgentId.get(turn.agentId);
}

/**
 * `origin === unknown` 时的回退判据 —— **A3 的两跳原样保留**(§2.10.2):
 * `agentId → 成员 role → clientFacing`,映射缺失时 fail-closed。
 *
 * - **没挂项目的对话**(没有项目 ⇒ 没有成员表):`client` —— 那条会话的对象就是业务经理
 *   (界面头部也这么写),而成员表是**按项目**的,没挂项目的对话没有项目 ⇒ 这里拿不到
 *   判据,不该假装拿得到;
 * - **项目里**:`internal`(**fail-closed**)。宁可暂时看不见业务经理的发言,也不把
 *   内部角色的发言放进甲方通道 —— 后者是**通道分离失效**,前者只是晚一拍,而且
 *   被滤掉的**条数**会显示在页面上(见 `partitionTurns().hidden`)。
 */
function fallbackChannelOf(turn: Turn, ctx: ChannelContext): TurnChannel {
  if (turn.agentId === null) return turn.role === "user" ? "client" : "system";
  const role = ctx.rolesByAgentId.get(turn.agentId);
  if (role === undefined) {
    return ctx.intake ? "client" : "internal";
  }
  return ctx.clientFacingRoles.has(role) ? "client" : "internal";
}

/** 一屏里要看的两类轮 + 被滤掉的条数。 */
export interface ConversationPartition {
  /**
   * 按时间正序,**只含甲方通道**的轮。
   *
   * ⚠️ 2026-10-05 起**平台通知不再放进这条时间线**(用户:「这类信息既然已经放到项目页了,
   * 就不要留半截」)。它既不是人说的话,也不是内部推进 —— 它是机器的记录,全文与状态都在
   * 项目页的「组织运行态」卡;对话页只留**条数**(见 `channelNoteText`),所以不是静默丢弃。
   */
  timeline: Array<{ turn: Turn; channel: "client" }>;
  /**
   * 被滤掉的轮**条数**(`channel === "internal"`)。
   *
   * ⚠️ **必须有读者**:看不到就等于平台替甲方删了证据(设计 1 §2.10.4 的同一条
   * 纪律)。调用方把它显示成一行「另有 N 条不在这条通道里」。
   *
   * ⚠️ W2-④ 起这一侧的**成分变了**:从前是「其他角色的回合」,现在既可能是其他
   * 角色,也可能是**被工件 / 待办叫醒的业务经理那几轮**(它的正文不是对甲方说的话)。
   * 所以调用方的措辞不能写死成「其他角色的回合」。
   */
  hidden: number;
  /**
   * 被摘出来的**平台通知**条数(`role === "system"` 的那一类)。它们同样不进时间线,
   * 但**计数必须在**(理由与 `hidden` 逐字相同),并由调用方指向它们真正的落点:
   * 项目页的「组织运行态」卡。
   */
  notices: number;
}

/**
 * 把一屏轮按通道分开。纯函数 —— 判据在这里,渲染层只消费结果。
 *
 * `ctxFor`(2026-12-05,那条流跨项目之后):**按轮选上下文**;缺省 = 全部用 `ctx`。
 * 没挂项目的那一段(`projectId === null`)与项目里的那一段,回退判据不一样
 * (`fallbackChannelOf`:没挂项目的对话里查不到角色时判甲方通道,项目里 fail-closed)——
 * 一条流里两种上下文都有 ⇒ 每一轮按它自己的 `projectId` 取那一份。
 * ⚠️ 判据仍然只有 `channelOf` 一处,这里只是把「哪一份 ctx」交回去。
 */
export function partitionTurns(
  turns: readonly Turn[],
  ctx: ChannelContext,
  ctxFor?: (turn: Turn) => ChannelContext,
): ConversationPartition {
  const timeline: ConversationPartition["timeline"] = [];
  let hidden = 0;
  let notices = 0;
  for (const turn of turns) {
    const channel = channelOf(turn, ctxFor === undefined ? ctx : ctxFor(turn));
    if (channel === "system") {
      notices += 1;
      continue;
    }
    if (channel === "internal") {
      hidden += 1;
      continue;
    }
    timeline.push({ turn, channel });
  }
  return { timeline, hidden, notices };
}

/**
 * 对话页那条提示的**文案**(纯函数,有单测:`MessageList` 在 SSR 下驱动不了,
 * 所以「屏幕上那句话说什么」必须能单独验)。
 *
 * 两条纪律写在文案里:
 *   - **折叠不静默**:被滤掉的内部回合与平台通知都要报出**条数**,并各自给出落点
 *     (内部回合在「成员」页逐人清单;平台通知在「项目」页的「组织运行态」)。
 *   - **读不到 ≠ 空闲**:角色能力面还没读到时,内部回合那一半**不许**按「不是由你触发」
 *     的口径解释 —— 那时判据本身还没就位,如实说「暂时无法归类」。
 */
export function channelNoteText(input: {
  readonly hidden: number;
  readonly notices: number;
  readonly ready: boolean;
  readonly harnessError: string | null;
}): string | null {
  // ⚠️ v3 文案裁决(2026-11-17):界面只留**名称 + 计数**,落点指引改由
  // `HiddenNotice` 的悬停承载(默认不可见)——「另有一段散文」的形态退场。
  const parts: string[] = [];
  if (input.hidden > 0) {
    parts.push(
      input.ready
        ? `内部回合 ${input.hidden}`
        : `消息 ${input.hidden} 条无法归类` +
            (input.harnessError !== null ? `:${input.harnessError}` : ""),
    );
  }
  if (input.notices > 0) {
    parts.push(`平台通知 ${input.notices}`);
  }
  return parts.length === 0 ? null : parts.join(" · ");
}

// ── 运行态也按通道派生:输入框的禁用判据(bug A,2026-10-05)──────────────
//
// 「有人在跑」不等于「你不能说话」。传输级的 `ChatState.status` 是前者:
// 任何角色的 `message_start` / `delta` 都会把它置成 `"streaming"`
// (`stores/events.ts` 的那两处),而排空器会让四个角色在**同一个项目**里背靠背地跑
// (真机 2026-10-05:01:11–01:29 的 8 个回合 = pm → bm → pm → wk → wk → wk → qa → bm)。
// ⇒ 只要**任一**内部角色在跑,顶部就是「推演中」、输入框就被禁用 ——
// 而用户只是在等 worker 干活,他本来该能随时跟业务经理说话。
//
// 所以运行态在这里**按通道重算**,不读那个全局位:
//
//     输入框禁用 ⟺ **甲方通道**在**本上下文**里有在飞的轮
//     其余在跑 ⟹ 只影响显示(「内部推进中」)+ 中断按钮,**不影响可用性**
//
// ⚠️ **W2-④ 起「甲方通道」的含义跟着 `channelOf` 一起换了**(这是刻意的:
// 输入框与显示**必须**是同一个判据,否则会出现「页面上没有一条甲方消息,而输入框
// 说甲方正在说话」那种两个答案的现场):
//
//   - 原来:甲方说的 ∪ **业务经理**(按角色)正在说的;
//   - 现在:甲方说的 ∪ **播报**(`tell_client`)∪ **用户触发**的那一轮。
//
// 两处刻意的取舍(都有理由,别顺手改回去):
//   ① `status === "streaming"` 这一位**被忽略** —— 它答的是「有没有人在跑」,
//      而这个判据要答的是「**你的**对话在不在跑」(见 `surfaceStatusOf`)。
//   ② 范围是**当前上下文**(`contextKey`):别的项目里的业务经理正在说话,
//      不该锁住你这里的输入框。服务端的「忙」闩也是**按项目**的
//      (`transport/hub.ts` 的 `busy` 集合,键就是 projectId),两者同粒度。

/** 一条在飞轮按通道的三分。 */
export interface ChannelActivity {
  /** 甲方通道:甲方说的 ∪ 播报 ∪ 用户触发的那一轮 —— 只有这一侧禁用输入框 */
  readonly client: readonly Turn[];
  /** 不进甲方通道的轮(其他角色的、被待办叫醒的业务经理的那个回合;含 unknown 回退) */
  readonly internal: readonly Turn[];
  /** 平台通知(`role: "system"`)—— 两边都不算 */
  readonly system: readonly Turn[];
}

/**
 * 把**当前上下文**里在飞的轮按通道分开(纯函数,逐字复用 `channelOf`)。
 *
 * `contextKey` = 当前上下文,**`null` = 没挂项目的对话**(与 `Turn.projectId` /
 * `message_start.projectId` 逐字同义)。它是**恒等比较,不是通配** ——
 * 与 `agent_end` 只收自己那个上下文的轮是同一条纪律:别的项目里在飞的轮
 * 既不该在这里算作活动,也不该被这里收口。
 */
export function channelActivityOf(
  turns: readonly Turn[],
  ctx: ChannelContext,
  contextKey: string | null,
  /**
   * 当前在看**哪条对话线**(migration 024)。`null` = **不按线过滤**。
   *
   * ⚠️ 为什么这里需要它:一个项目下面可以有多条线,而 `contextKey` 只是项目。
   * 只按项目过滤 ⇒ 「模型在 A 线说的话」出现在「B 线的面板」—— 而那看起来
   * 完全就是一段正常的回复(7-N:见不到的现场等于没有现场)。
   *
   * ⚠️ `null` 保留旧行为(不过滤)而不是「一条都不显示」:调用点把它当成
   * 「我还不知道我在看哪条线」,那时显示全部**比显示空白可诊断**。
   */
  sessionKey?: string | null,
): ChannelActivity {
  const client: Turn[] = [];
  const internal: Turn[] = [];
  const system: Turn[] = [];
  for (const turn of turns) {
    if (turn.projectId !== contextKey) continue;
    if (sessionKey != null && turn.sessionId !== sessionKey) continue;
    const channel = channelOf(turn, ctx);
    if (channel === "client") client.push(turn);
    else if (channel === "internal") internal.push(turn);
    else system.push(turn);
  }
  return { client, internal, system };
}

/**
 * 对话页顶部的状态。比传输级的 `ChatStatus` 多一档:
 * **`internal` = 只有内部角色在跑**(输入框照常可用,见上面那段)。
 */
export type SurfaceStatus = "idle" | "streaming" | "internal" | "error" | "connecting";

/**
 * 顶部状态 + 输入框判据的派生。
 *
 * ⚠️ `raw` 只在 `error` / `connecting` 两档被采用 —— **`"streaming"` 那一位刻意
 * 不读**。改成「`raw === "streaming"` 就返回 `streaming`」等于把 bug A 原样复活:
 * 真机上 worker 每跑一轮,顶部就显示「推演中」、输入框永久禁用,而用户看不见
 * 任何一条内部角色的发言(`partitionTurns` 把它们滤掉了)。
 */
export function surfaceStatusOf(
  raw: ChatStatus,
  activity: ChannelActivity,
  /**
   * **服务端说这个上下文有回合在跑**(`GET /live` / `GET /api/conversations/:id/live`)。
   *
   * ── 为什么它是必需的(2026-10-07 真机)────────────────────────
   *
   * 上面那两行只看得见**本地在飞的轮**,而 WS **没有回放**、刷新 / 重置之后手上就没有在飞的轮
   * (2026-10-07 的现场里切走再切回来也会清 —— 那时是 `selectProject`;2026-12-06 起换一条对话
   * **不清**在飞的轮,只按对话 id 认领)⇒ **刷新页面**时,一个还在跑的回合在屏幕上变成
   * 「就绪」。甲方以为它没动,其实它正在动 —— 与 `liveForDisplay` 防的那个方向
   * 相反,但同样是「界面说的不是此刻」。
   *
   * `null` = **读不到 / 还没查**,不是「没在跑」:这一位只在本地确实没有在飞的轮时
   * 才被读到,所以它**永远不会盖过**本地证据。
   */
  remote: { readonly client: boolean; readonly internal: boolean } | null = null,
): SurfaceStatus {
  if (raw === "error") return "error";
  if (raw === "connecting") return "connecting";
  if (activity.client.length > 0) return "streaming";
  if (activity.internal.length > 0) return "internal";
  if (remote !== null && remote.client) return "streaming";
  if (remote !== null && remote.internal) return "internal";
  return "idle";
}

/**
 * **「此刻能不能停」** —— 中断入口的可见性判据(**唯一一处**)。
 *
 * ── 为什么要它(用户原话:「和业务经理聊天的时候 没有停止对话的能力」)──
 *
 * 中断按钮此前的可见性只数**本地在飞的轮**(`liveCount`),而:
 *
 *   · 刷新页面 / 重置之后手上没有在飞的轮(WS 没有回放;2026-10-07 时换项目 `selectProject` 也会清);
 *   · 于是「刷新时正好有一轮在跑」⇒ **按钮不见了**,`ChatComposer` 的 Esc 也不武装
 *     (它的条件是 `disabled && reason === "streaming"`,而输入框此时**没被禁用**),
 *     而顶部那盏灯**照样显示「推演中」**(它读的是服务端那份运行态)。
 *
 * ⇒ 屏幕上写着「推演中」,手上却没有任何办法停下来。
 * 更糟的是:此时再发一条,服务端的忙闩会拒,错误文案是
 * 「与你对话的那位正在跑一个回合,等它结束或**先中断**」——
 * **服务端叫你先中断,而界面上没有中断的入口**。
 *
 * ── 判据(两个来源,本地优先)────────────────────────────────────
 *
 *   ① 本地在飞的轮(这一屏看得见的)⇒ 一定能停;
 *   ② 否则看服务端那份(`GET /live` / `GET /api/conversations/:id/live`)⇒ 它说有 ⇒ 能停。
 *
 * ⚠️ `remote === null` = **读不到**(取数失败 / 运行态没接上)⇒ **不给入口**:
 * 「读不到」既不是「没在跑」也不是「在跑」—— 摆一个按下去必然无效的按钮,
 * 比没有按钮更坏(它是一句**自信的假话**:看起来能停,其实停不了)。
 * 与 `ProjectLiveView.runtime = "unavailable"` 同一条纪律。
 *
 * ⚠️ **连接断了 ⇒ 也不给入口**:中断指令走 WS,而连接不在 OPEN 时
 * `PlatformSocket.send` 会**把它丢掉** ⇒ 那个按钮按下去必然没有反应。
 * 与上一条同源:「按了没反应」比「没有这个按钮」更坏。
 */
export function interruptAvailableOf(
  activity: ChannelActivity,
  remote: { readonly client: boolean; readonly internal: boolean } | null,
  /**
   * **传输层的连接状态**(`lib/ws.ts` 的 `SocketStatus`)。
   *
   * ⚠️ 缺省是 `"open"` —— 调用方**必须**显式传它(测试里传 `"open"` 表示
   * 「连接正常」)。这一格不看它就会出现那种最坏的样子:界面亮着一个
   * 「■ 中断」,而按下去的命令被**静默丢弃**。
   */
  socket: SocketStatus = "open",
  /**
   * **中断的范围**(2026-11-10 用户裁决:「停止」是停**我和业务经理的对话**,
   * 不是停整个项目)。`scope: "client"` 时只数**甲方通道**那一半 ——
   * 内部角色(项目经理 / 工程师 / 质检)在跑时,**不**给停止入口(按了也停不掉它们;
   * 摆一个必然无效的按钮比没有按钮更坏)。缺省不收窄(两半都算)。
   */
  opts: { scope?: "client" } = {},
): boolean {
  if (socket !== "open") return false;
  const clientOnly = opts.scope === "client";
  if (activity.client.length > 0 || (!clientOnly && activity.internal.length > 0)) return true;
  if (remote === null) return false;
  return clientOnly ? remote.client : remote.client || remote.internal;
}

/**
 * **本地那一格里,哪些轮已经过期了?**
 *
 * ── 为什么需要它(断线那一格)────────────────────────────────────
 *
 * WS **没有回放**:断线期间结束的那一轮,它的 `agent_end` 永远等不到 ⇒
 * 本地那张轮表永远留着它 ⇒ ① 输入框**永久禁用**(它读的是本地那张表),
 * ② 屏幕上挂着一个永远不收口的气泡。
 *
 * ⇒ 重连之后按**服务端那份**(`GET /live` / `GET /api/conversations/:id/live`)对账:
 * 服务端说「这个 agent 现在没在跑」⇒ 本地那条就是**过期**的。
 *
 * ── 判据的粒度 = 服务端忙闩的粒度 ──────────────────────────────
 *
 * 服务端的忙闩是 **`(上下文, agent)`**(`hub.setBusy(projectId, agentId, …)`),
 * 而运行态视图给的也正是「**哪些 agent 现在占着闩**」⇒ 两边同一粒度,
 * 不会把「同一个 agent 在别的线上还在跑」误判成「这一轮过期」。
 *
 * ⚠️ `runningAgentIds === null` = **服务端那份读不到** ⇒ **一条都不动**
 * (读不到的时候「清掉」就是在瞎猜)。
 * ⚠️ `agentId === null` 的轮(甲方自己那句乐观上屏)⇒ **不归它管**,跳过。
 */
export function staleTurnIds(
  turns: ReadonlyArray<{ id: string; agentId: string | null }>,
  runningAgentIds: ReadonlySet<string> | null,
): string[] {
  if (runningAgentIds === null) return [];
  return turns
    .filter((t) => t.agentId !== null && !runningAgentIds.has(t.agentId))
    .map((t) => t.id);
}

/**
 * **服务端那份运行态「说在跑」吗?** —— 决定要不要**补问**。
 *
 * ── 为什么要补问(快照会过期)────────────────────────────────────
 *
 * `remoteRunning` 是一份**快照**(`GET /live` / `GET /api/conversations/:id/live` 那一刻的样子),
 * 而 WS **没有回放**:回合结束时那条 `agent_end` 若因为断线没送来,
 * 这份快照就会**永远**说「在跑」⇒ 那盏灯与「■ 中断」按钮一直亮着,
 * 而按下去服务端只会幂等忽略(`onInterrupt` 的日志写着「没有正在跑的回合」)——
 * 用户看到的就是「按了没反应」。
 *
 * ⇒ 只要它说「在跑」,就**定期重问**一次,直到服务端说「没人跑」。
 *
 * ⚠️ 它**不是**新真相:重问的还是服务端同一个读面。
 * ⚠️ `null`(**读不到**)⇒ **不轮询**:读不到的时候轮询只会得到更多的「读不到」,
 * 而每一次轮询都是一次 HTTP 请求。
 */
export function remoteClaimsRunning(
  remote: { readonly client: boolean; readonly internal: boolean } | null,
): boolean {
  if (remote === null) return false;
  return remote.client || remote.internal;
}

/**
 * **补问运行态的间隔** —— 5 秒。
 *
 * ⚠️ 为什么不是更短:一次 `/live` 是一次 HTTP 请求,而这份快照只用于**纠正过期**,
 * 不用于实时显示(实时显示走 WS 事件)。
 * ⚠️ 为什么不是更长:过期的那份快照会让用户以为「还在跑」,而他随时可能按下停止 ——
 * 按了没反应比多等 5 秒更坏。
 */
export const REMOTE_WATCH_INTERVAL_MS = 5000;

// ── D2:「项目此刻」一行(2026-11-17 v3)────────────────────────────
//
// 对话页头部下的**一行小字**:谁在跑(角色·环节·时长)、有什么在等你、有没有阻塞。
// 判据(纯函数,可单测):
//   · 数据只来自 `GET /live`(`ProjectLiveView`——「此刻」的唯一来源,不造第二真相)
//     与左栏同一份 `ProjectSummary.counts`(不新增请求);
//   · **零态整行不出现**(v3「默认安静」):没人跑、没人在等、没有阻塞 ⇒ `null`
//     —— 这与 dock 的空态不同:dock 说「没有」是一句断言,这里只是不说话;
//   · **读不到 ≠ 没事**:取数失败 / `runtime` 不是 host ⇒ `unreadable`,一行小字
//     如实说,不渲染成「没人干活」;
//   · 每个片段都是**真地址**(半个地址比没有地址更坏):角色 → 成员页,
//     在等你 / 阻塞 → 项目页。

export interface ProjectNowSegment {
  readonly kind: "running" | "waiting" | "blocked";
  readonly label: string;
  readonly href: string;
  readonly title?: string;
}

export interface ProjectNowLine {
  readonly segments: readonly ProjectNowSegment[];
  /** 运行态读不到(取数失败 / runtime 非 host)—— 一行小字,不是「没事」。 */
  readonly unreadable: boolean;
}

/** 甲方通道一行最多点名的角色数;更多的折成一条「+N」,不把头部撑成名单。 */
export const PROJECT_NOW_MAX_RUNNING = 3;

const projectNowElapsed = (ms: number): string => {
  const sec = Math.max(0, Math.round(ms / 1000));
  return sec < 60 ? "刚起步" : `${Math.floor(sec / 60)} 分钟`;
};

export function projectNowOf(input: {
  readonly projectId: string;
  readonly live: ProjectLiveView | null;
  readonly liveError: string | null;
  readonly pendingQuestions: number;
  readonly pendingAcceptance: number;
  readonly openBlockers: number;
  /** 渲染这一刻的本地时钟(入场参数,不是判断依据 —— 与 Works 同一条纪律) */
  readonly now: number;
  /** agentId → 屏上名字(来自成员表;调用方已持有,这里不重复取数) */
  readonly nameOf: (agentId: string) => string;
}): ProjectNowLine | null {
  if (input.liveError !== null) return { segments: [], unreadable: true };
  const live = input.live;
  if (live === null || live.runtime !== "host") return { segments: [], unreadable: true };

  const segments: ProjectNowSegment[] = [];
  const running = live.agents.filter((a) => a.turn !== null);
  for (const a of running.slice(0, PROJECT_NOW_MAX_RUNNING)) {
    const work = a.currentWorks[0]?.title ?? null;
    const name = input.nameOf(a.agentId);
    segments.push({
      kind: "running",
      label: `${name} 在跑「${work ?? "手头的事"}」(${projectNowElapsed(a.turn?.elapsedMs ?? 0)})`,
      href: toHash(memberLocation(input.projectId, a.agentId)),
      title: work !== null ? `${name} 正在推进:${work}` : `${name} 有一个回合正在跑`,
    });
  }
  if (running.length > PROJECT_NOW_MAX_RUNNING) {
    segments.push({
      kind: "running",
      label: `还有 ${running.length - PROJECT_NOW_MAX_RUNNING} 个角色在跑`,
      href: toHash(projectLocation(input.projectId)),
      title: "到项目页 / 成员页看全",
    });
  }

  const waitingYou = input.pendingQuestions + input.pendingAcceptance;
  if (waitingYou > 0) {
    segments.push({
      kind: "waiting",
      label: `在等你 ${waitingYou}`,
      href: toHash(projectLocation(input.projectId)),
      title: "有交付物等你验收 / 有问题等你回答 —— 项目页有入口",
    });
  }
  if (input.openBlockers > 0) {
    segments.push({
      kind: "blocked",
      label: `阻塞 ${input.openBlockers}`,
      href: toHash(toProjectSection(input.projectId, "records")),
      title: "有未解决的阻塞 —— 项目页的「记录」里看是哪件活被卡住",
    });
  }

  if (segments.length === 0) return null;
  return { segments, unreadable: false };
}
