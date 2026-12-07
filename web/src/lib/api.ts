/**
 * Sansheng · 前端唯一的后端出口(薄 fetch 封装)
 *
 * ── 为什么必须只有这一个文件认识 `/api/...` ──────────────────────────
 *
 * 改这一层之前,裸 `fetch` 调用散在 12 个文件里(页面、store、hook 各一份),
 * 于是:同一个端点在不同页面用不同的错误解析(有的看 `res.error`、有的只看
 * `res.ok`、有的什么都不看直接 `as T`),路径改名要全仓 grep 一遍还未必找得全。
 * 现在**任何页面/store 都不许再写 fetch**,一律经本文件。
 *
 * ── 路径来自冻结契约,不是这里发明的 ─────────────────────────────
 *
 * `shared/types/platform.ts` 末尾的「HTTP 接口面(冻结于 2026-10-04)」是唯一真相,
 * 本文件逐条照它实现。两条硬约束照抄在这里,免得后来人绕过:
 *   - ⚠️ ~~没有 `/api/conversations*` —— 对话就是项目的~~ **2026-12-05 起作废**:
 *     对话成为一等实体(migration 043,`GET /api/conversations*` 五条读面 / 写面);
 *     仍然成立的是它的后半句的精神 —— 对话**不是**平级的「资源桶」:消息只经对话一跳;
 *   - **没有 `/api/works` / `/api/artifacts` 平级列表** —— 工作项与工件总是属于
 *     某个项目,提供跨项目列表等于邀请调用方绕过「项目」这个组织维度。
 *
 * harness **有写面了**(批次 16):`PUT /units/:id` / `POST /units/:id/reset` /
 * `GET /units/:id/backups`。写面的四条规矩(闭合注册表防路径穿越、备份是写的前置、
 * 报成功 = 真生效、恢复出厂 ≠ 删文件)在后端;前端只负责**如实呈现**:
 *   - 保存成功后用**响应里的 `content`**(后端回读的那份)当新状态,不用入参回显;
 *   - 恢复出厂必须显式二次确认(后端要求 `{ confirm: "reset" }`);
 *   - `ceiling` / `writeKinds` 是代码内常量 —— 界面上要标注「改不了」。
 *
 * 列表类接口一律返回具名键(`{ projects: [...] }`),本文件的返回类型照此声明。
 *
 * ── 错误语义 ────────────────────────────────────────────────────
 *
 * 非 2xx 一律抛 `ApiError`,带 `code` / `message`(契约 `ApiErrorBody`;后端可能
 * 出现的 code 见契约 `错误形状` 那段)。后端返回了无法解析的 body 时退化成
 * `http_<status>`,**不吞错**:调用方永远能拿到一个可判断、可展示的错误对象。
 */
import type {
  AgentConversationsResponse,
  AgentDirectoryResponse,
  AgentNoteView,
  AgentTurnEventsResponse,
  AppConfigResponse,
  ArtifactAcceptanceView,
  ArtifactContentView,
  ArtifactStatus,
  ArtifactView,
  AskView,
  BmProjectActions,
  BlockerView,
  ChangeView,
  ClientQuestionList,
  ClientQuestionView,
  // 对话(一等实体,migration 043)
  ConversationLiveView,
  ConversationMessagesResponse,
  ConversationsResponse,
  ConversationSummaryView,
  DeliveryVerdict,
  // 职责(039)的读面;写面的入参类型在本文件末尾自己声明(它们不是服务端的读面)。
  DutyCadenceView,
  DutyView,
  // 飞书文档(041):设置页那一节的现状;「交付物」那一页的整份数据。
  FeishuStatusView,
  ProjectDeliverablesView,
  HarnessView,
  OwnKitView,
  OwnToolView,
  ProjectRole,
  HealthResponse,
  MemberConversationsResponse,
  MemberView,
  KnowledgeChunkView,
  KnowledgeOverviewView,
  MemoryFragmentView,
  MessagesResponse,
  ProjectDetail,
  ProjectLiveView,
  ProjectStatus,
  ProjectSummary,
  ProjectUsageResponse,
  CodeServiceFileView,
  CodeServiceFilesView,
  RepoCommitsView,
  ProviderFailoverResponse,
  WorkView,
  WorkspaceView,
} from "@shared/types/platform";
import type { ProviderInfo, SettingsPublic } from "@shared/types/settings";

// ── 错误 ────────────────────────────────────────────────────────

/**
 * 带机器可读 code 的接口错误。`code` 取自后端 `ApiErrorBody.error.code`,不是 HTTP status。
 *
 * `validIds` 是 harness 写面特有的**额外**字段:后端在 `unknown_unit` 时把它塞在
 * `error` 里面(`{ error: { code, message, validIds } }`),让调用方知道哪些 id 合法,
 * 而不是去猜。它不属于契约 `ApiErrorBody` 的字段,所以是可选的、按需读取。
 */
export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly detail?: string;
  readonly validIds?: string[];

  constructor(
    code: string,
    message: string,
    status: number,
    detail?: string,
    validIds?: string[],
  ) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
    if (detail !== undefined) this.detail = detail;
    if (validIds !== undefined) this.validIds = validIds;
  }
}

/** 契约 `ApiErrorBody` 的运行时收窄 —— 后端返回怪形状时不崩。 */
function parseErrorBody(
  v: unknown,
): { code: string; message: string; detail?: string; validIds?: string[] } | null {
  if (v === null || typeof v !== "object") return null;
  const err = (v as { error?: unknown }).error;
  if (err === null || typeof err !== "object") return null;
  const code = (err as { code?: unknown }).code;
  const message = (err as { message?: unknown }).message;
  const detail = (err as { detail?: unknown }).detail;
  const rawValid = (err as { validIds?: unknown }).validIds;
  if (typeof code !== "string") return null;
  const validIds = Array.isArray(rawValid)
    ? rawValid.filter((x): x is string => typeof x === "string")
    : undefined;
  return {
    code,
    message: typeof message === "string" ? message : code,
    ...(typeof detail === "string" ? { detail } : {}),
    ...(validIds !== undefined ? { validIds } : {}),
  };
}

async function readJson<T>(res: Response): Promise<T> {
  const text = await res.text();
  let body: unknown = null;
  if (text.length > 0) {
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      body = null;
    }
  }
  if (!res.ok) {
    const parsed = parseErrorBody(body);
    if (parsed) {
      throw new ApiError(parsed.code, parsed.message, res.status, parsed.detail, parsed.validIds);
    }
    throw new ApiError(`http_${res.status}`, `HTTP ${res.status} ${res.statusText}`.trim(), res.status);
  }
  return body as T;
}

/** 通用请求。所有端点的唯一出口(url 由本文件拼出,调用方只给路径)。 */
async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      headers: init?.body !== undefined ? { "Content-Type": "application/json" } : undefined,
      ...init,
    });
  } catch (e) {
    // 网络层失败(server 没起 / 连接被拒)也要是一个带 code 的错误对象。
    throw new ApiError("network_error", e instanceof Error ? e.message : String(e), 0);
  }
  return readJson<T>(res);
}

// ── 健康 / 配置 / 设置 ──────────────────────────────────────────

/**
 * 唯一一条直接写死字面量路径的调用 —— 它没有参数,且被 App 每 5s 轮询一次,
 * 走通用 helper 只会多一层无意义的拼接。
 */
export function getHealth(): Promise<HealthResponse> {
  return fetch("/api/health").then((r) => readJson<HealthResponse>(r));
}

export function getConfig(): Promise<AppConfigResponse> {
  return request<AppConfigResponse>("/config");
}

export function getSettings(): Promise<SettingsPublic> {
  return request<SettingsPublic>("/settings");
}

export function putSettings(
  next: SettingsPublic,
): Promise<{ ok: boolean; settings: SettingsPublic }> {
  return request<{ ok: boolean; settings: SettingsPublic }>("/settings", {
    method: "PUT",
    body: JSON.stringify(next),
  });
}

export function getProviders(): Promise<{ providers: ProviderInfo[] }> {
  return request<{ providers: ProviderInfo[] }>("/providers");
}

/**
 * 供应商切换 / 刹车的近期历史(`GET /api/diagnostics/provider-failover`,
 * 设置页那个默认折叠的「供应商切换历史」段用它)。
 *
 * ⚠️ **审计聚合,不是结构化遥测** —— 后端把 `session_messages` 里 `⚠️ 供应商`
 * 前缀的平台通知按首行捞出来(至多 20 条,新的在前)。「降级无结构化落库」
 * 在「已知不实之处」里如实记着,这条读面不改变它。
 * ⚠️ 调用方**必须懒加载**(展开折叠段才拉):它是低频诊断信息,
 * 不值得为它常驻一次请求。
 */
export function listProviderFailovers(): Promise<ProviderFailoverResponse> {
  return request<ProviderFailoverResponse>("/diagnostics/provider-failover");
}

// ── 项目 ────────────────────────────────────────────────────────

export function listProjects(status?: ProjectStatus): Promise<{ projects: ProjectSummary[] }> {
  const q = status !== undefined ? `?status=${encodeURIComponent(status)}` : "";
  return request<{ projects: ProjectSummary[] }>(`/projects${q}`);
}

/**
 * ⚠️ **这里刻意没有 `createProject`。**
 *
 * 后端仍有 `POST /api/projects`(契约里注明:API / 维护用途),但**界面不许调它**:
 * 立项是**业务经理**的动作,不是甲方的动作。甲方做的只有一件事 —— 在没挂项目的对话里
 * 与业务经理把诉求谈清楚,谈拢之后由业务经理调 `project_open`,
 * 服务端广播 `project_opened`(见 `@shared/types/platform`)。
 *
 * 上一版界面放了一张 name / client / goal 的表单,用户提交时撞上参数校验报
 * 「goal 不能为空」—— 那正是「让甲方替业务经理立项」的形态。包装函数一并删掉,
 * 免得下一次又有人把它接回界面。
 */
export function getProject(id: string): Promise<{ project: ProjectDetail }> {
  return request<{ project: ProjectDetail }>(`/projects/${encodeURIComponent(id)}`);
}

/**
 * 一个项目**全部对话**的消息,按时间归并(项目详情「记录」段读平台通知与内部记录的全文)。
 *
 * ⚠️ **业务经理页不读这条**:那一页读的是单条对话(`getConversationMessages`)——
 * 这条读面里绝大多数行是内部推演,混进甲方的对话里就是噪音。
 */
export function getProjectMessages(id: string): Promise<MessagesResponse> {
  return request<MessagesResponse>(`/projects/${encodeURIComponent(id)}/messages`);
}

/**
 * 成员页的「他产生了什么对话」清单 —— **按 `agent_id` 在 SQL 里分组**。
 *
 * ⚠️ 它**不是** `getProjectMessages()` 的客户端分组的替代品:那条端点每条会话只取
 * 最早的 200 条,消息一多,客户端数出来的条数就会**静默少数**。这里的 `total` 是
 * `GROUP BY` 的真值,页面要显示条数就必须用它。
 */
export function listMemberConversations(
  id: string,
  opts?: { limit?: number },
): Promise<MemberConversationsResponse> {
  const q = opts?.limit !== undefined ? `?limit=${encodeURIComponent(String(opts.limit))}` : "";
  return request<MemberConversationsResponse>(
    `/projects/${encodeURIComponent(id)}/member-conversations${q}`,
  );
}

/**
 * **某一个成员具体说了什么**(成员页的全文读面)。
 *
 * ⚠️ 与 {@link listMemberConversations} 的分工:那条答「谁说过话、各几条」
 * (每组一页摘要);这条答「**某个人说了什么**」—— 逐条对话线 + 选中那条线的
 * **全文**(旧 → 新)。`sessionId` 不传 = 后端选第一条(主对话优先)。
 */
export function listAgentConversations(
  id: string,
  agentId: string,
  opts?: { sessionId?: string; limit?: number },
): Promise<AgentConversationsResponse> {
  const params = new URLSearchParams();
  if (opts?.sessionId !== undefined && opts.sessionId !== "") {
    params.set("sessionId", opts.sessionId);
  }
  if (opts?.limit !== undefined) params.set("limit", String(opts.limit));
  const q = params.toString();
  return request<AgentConversationsResponse>(
    `/projects/${encodeURIComponent(id)}/agents/${encodeURIComponent(agentId)}/conversations${q === "" ? "" : `?${q}`}`,
  );
}

/**
 * 「他做了什么」—— 某个成员的执行轨迹(migration 035 的 `turn_events`)。
 *
 * 与 `listAgentConversations` 的分工:那条答「他说了什么」(对话全文),
 * 这条答「他做了什么」(逐次工具调用 / provider 故障 / 回合级标记,按回合分组)。
 */
export function listAgentTurnEvents(
  id: string,
  agentId: string,
  opts?: { limit?: number },
): Promise<AgentTurnEventsResponse> {
  const params = new URLSearchParams();
  if (opts?.limit !== undefined) params.set("limit", String(opts.limit));
  const q = params.toString();
  return request<AgentTurnEventsResponse>(
    `/projects/${encodeURIComponent(id)}/agents/${encodeURIComponent(agentId)}/turn-events${q === "" ? "" : `?${q}`}`,
  );
}

/**
 * 本项目的工作项。**函数名不带 `Project` 前缀,但参数就是项目** ——
 * 契约里刻意**没有**跨项目的 `/api/works` 平级列表(工作项总是属于某个项目),
 * 所以这里必须给 projectId,没有「全部项目」这个重载。
 */
export function listWorks(projectId: string): Promise<{ works: WorkView[] }> {
  return request<{ works: WorkView[] }>(`/projects/${encodeURIComponent(projectId)}/works`);
}

/** 本项目的工件。同样**没有**跨项目的 `/api/artifacts` 平级列表。 */
export function listArtifacts(
  projectId: string,
  opts?: { kind?: string; status?: ArtifactStatus; limit?: number },
): Promise<{ artifacts: ArtifactView[] }> {
  const params = new URLSearchParams();
  if (opts?.kind !== undefined) params.set("kind", opts.kind);
  if (opts?.status !== undefined) params.set("status", opts.status);
  if (opts?.limit !== undefined) params.set("limit", String(opts.limit));
  const q = params.size > 0 ? `?${params.toString()}` : "";
  return request<{ artifacts: ArtifactView[] }>(
    `/projects/${encodeURIComponent(projectId)}/artifacts${q}`,
  );
}

/**
 * 本项目的阻塞。「哪件事被卡住了」是甲方要的答案,而
 * `ProjectSummary.counts.openBlockers` 只给了个数。
 */
export function listBlockers(projectId: string): Promise<{ blockers: BlockerView[] }> {
  return request<{ blockers: BlockerView[] }>(`/projects/${encodeURIComponent(projectId)}/blockers`);
}

/**
 * 本项目里**角色之间**的提问(worker 问项目经理这类)。
 *
 * ⚠️ 与 `listClientQuestions()` 是**两回事**,不要混在一起展示:
 *   - 这里的 AskView 是**内部协作**——甲方不是对话的一方,看了也插不上手;
 *   - `ClientQuestionView` 才是**等甲方拍板**的问题,那才是用户要动手的队列。
 * 契约原话:「甲方看不到横向沟通,只看发给自己那部分」。
 */
export function listProjectAsks(projectId: string): Promise<{ asks: AskView[] }> {
  return request<{ asks: AskView[] }>(`/projects/${encodeURIComponent(projectId)}/asks`);
}

/** 本项目的变更记录(提议 → 评审 → 接受/实施)。 */
export function listProjectChanges(projectId: string): Promise<{ changes: ChangeView[] }> {
  return request<{ changes: ChangeView[] }>(`/projects/${encodeURIComponent(projectId)}/changes`);
}

/**
 * **本项目的 token 用量**(「这个项目花了多少」)。
 *
 * ── 为什么把 `days` / `limit` 交给调用方,而不是在这里定死 ──────────
 *
 * 窗口是**答什么问题的前提**:「今日」要 `days=1`、「最近 7 天」要 `days=7`、
 * 「总共多少」要看 `allTime`(它不受窗口影响)。本文件只做参数拼接,
 * **不替调用方选窗口** —— 一个写死 7 天的封装会让「总共」在窗口外静默变小,
 * 而那个数字看起来完全正常。
 *
 * 后端边界(契约里写着):`days` 默认 7、上限 365,**坏值取默认**;
 * `limit` 只截 `byDay`(截断时 `byDayTruncated: true`),**绝不截合计**。
 *
 * ⚠️ **只有 token,没有金额** —— 契约里没有 `cost`(用户已定:不显示金额)。
 */
export function getProjectUsage(
  projectId: string,
  opts?: { days?: number; limit?: number },
): Promise<ProjectUsageResponse> {
  return request<ProjectUsageResponse>(
    `/projects/${encodeURIComponent(projectId)}/usage${usageQuery(opts)}`,
  );
}

/** 用量端点的查询串。`undefined` 一律不发(让后端用它的默认值)。 */
function usageQuery(opts?: { days?: number; limit?: number }): string {
  const params = new URLSearchParams();
  if (opts?.days !== undefined) params.set("days", String(opts.days));
  if (opts?.limit !== undefined) params.set("limit", String(opts.limit));
  return params.size > 0 ? `?${params.toString()}` : "";
}

/**
 * 单个工件的详情。
 *
 * 契约里**没有**跨项目的 `/api/artifacts` 列表,但有 `/:id` 详情 —— 从列表点进一条
 * 时不必把整个项目的工件再拉一遍。
 *
 * ⚠️ **详情不再带正文**(2026-10-08):它只给落点 `bodyPath` / `bodyBytes` /
 * `commitSha`。正文走 `fetchArtifactContent()` 现读 —— 两者的分工见那个函数的注释。
 */
export function getArtifact(id: string): Promise<{ artifact: ArtifactView }> {
  return request<{ artifact: ArtifactView }>(`/artifacts/${encodeURIComponent(id)}`);
}

/**
 * 一个项目的**全部交付物**(041,`GET /api/projects/:id/deliverables`)——
 * 「交付物」那一页的整份数据:每份带它的飞书文档、交付线、全部裁决,计数由服务端算。
 */
export function getProjectDeliverables(projectId: string): Promise<{ deliverables: ProjectDeliverablesView }> {
  return request<{ deliverables: ProjectDeliverablesView }>(
    `/projects/${encodeURIComponent(projectId)}/deliverables`,
  );
}

/** 飞书文档的现状(041,`GET /api/feishu/status`)—— 设置页那一节。读不到就如实是读不到。 */
export function getFeishuStatus(): Promise<{ feishu: FeishuStatusView }> {
  return request<{ feishu: FeishuStatusView }>("/feishu/status");
}

/**
 * **一件工件的正文**(`GET /api/artifacts/:id/content`,设计 §4.2)。
 *
 * ── 为什么正文要单独一条请求 ──────────────────────────────────────
 *
 * 2026-10-08 起正文不再住库:它是项目仓里的一份文件(`ArtifactView.bodyPath`)。
 * 于是列表只给**落点**(`bodyPath` / `bodyBytes` / `commitSha`),正文现读 ——
 * 这正是列表变便宜的全部理由,所以**不要在列表里顺手把每条正文都拉一遍**。
 *
 * ── 两条不许弄错的语义 ───────────────────────────────────────────
 *
 *   · `at` **省略 = 读 HEAD**;给了提交 sha 就读那一版历史(`git show <sha>:<path>`)。
 *     索引记了 `commitSha` ⇒ 正文按 sha 可寻址,`git revert` 回滚之后照样读得出来。
 *   · 文件被删 / 被回滚 / `at` 不可达 ⇒ 后端返回
 *     `runtime: "unavailable"` + `problem`,**不是 404、不是空正文**。
 *     调用方必须把那一行印出来 —— 空 iframe / 空 `<pre>` 看起来像「这份工件本来
 *     就没有正文」,而那是假的。**工件不存在**才是 404。
 */
export function fetchArtifactContent(id: string, at?: string): Promise<ArtifactContentView> {
  const q = at !== undefined && at !== "" ? `?at=${encodeURIComponent(at)}` : "";
  return request<ArtifactContentView>(`/artifacts/${encodeURIComponent(id)}/content${q}`);
}

/**
 * 代码服务交付物的最近提交(migration 026)。
 *
 * 与 `getArtifact` 分开的**另一条边**:详情回答「交付了什么」(那一刻的事实),
 * 这一条回答「这个仓库现在长什么样」—— 后者只有盘上有,所以它可能
 * `runtime: "unavailable"`(读不到盘)或交付提交已不可达,而**两者都不是**
 * 「没有提交」。界面上必须分开渲染:把非 `ok` 渲染成空列表 = 把一次读失败
 * 说成「这个仓库是空的」。
 */
export function getRepoCommits(id: string, limit = 20): Promise<RepoCommitsView> {
  return request<RepoCommitsView>(
    `/artifacts/${encodeURIComponent(id)}/commits?limit=${encodeURIComponent(String(limit))}`,
  );
}

/**
 * 代码服务在**交付时点**的文件树(v5,2026-11-20)。
 *
 * 与提交列表同一条纪律:非 `ok` 是「读不到」(盘被移走 / 提交不可达),
 * **不是**「这个服务没有文件」—— 渲染方必须分开。
 */
export function getArtifactFiles(id: string): Promise<CodeServiceFilesView> {
  return request<CodeServiceFilesView>(`/artifacts/${encodeURIComponent(id)}/files`);
}

/** 交付时点的单个文件内容(`path` = 服务目录相对路径)。 */
export function getArtifactFile(id: string, path: string): Promise<CodeServiceFileView> {
  return request<CodeServiceFileView>(
    `/artifacts/${encodeURIComponent(id)}/file?path=${encodeURIComponent(path)}`,
  );
}

/**
 * **甲方的验收裁决**(029,`POST /api/artifacts/:id/verdict`)。
 *
 * 这是全平台**唯一**能写下「甲方收不收」的调用 —— 它没有对应的平台工具,
 * 任何角色都写不了(模型不能替甲方拍板)。所以这个函数的调用点只应该在
 * **甲方看得到的地方**(交付物卡 / 项目的「待收货」),而不在成员页或端到端脚本里。
 *
 * 四条服务端拒收(400/404/409)都带可执行的说明,直接把它们显示给用户:
 *   · 不是交付物;· 项目已收口(收口之后再验收等于补签);
 *   · **还没交付给你**(没收到货谈不上验收);· 理由太长(>2000 字)。
 *
 * 追加式:重复调用不报错(改判就是再写一条),返回值是**重新算出来**的收货进展。
 */
export function submitDeliveryVerdict(
  artifactId: string,
  verdict: DeliveryVerdict,
  note?: string,
): Promise<{ ok: boolean; acceptance: ArtifactAcceptanceView }> {
  const body: { verdict: DeliveryVerdict; note?: string } = { verdict };
  if (note !== undefined && note.trim() !== "") body.note = note.trim();
  return request<{ ok: boolean; acceptance: ArtifactAcceptanceView }>(
    `/artifacts/${encodeURIComponent(artifactId)}/verdict`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    },
  );
}

/** 全局 agent 目录(2026-12-04 · 批 1.0):判「谁面向甲方」读它,不再读项目成员表。 */
export function listAgents(): Promise<AgentDirectoryResponse> {
  return request<AgentDirectoryResponse>("/agents");
}

/**
 * 一条对话的消息一页取多少条(与服务端的 `BM_STREAM_PAGE` 同一个数 —— 前端拿不到服务端
 * 模块,两边各写一份;改一处就去看另一处)。
 */
export const CONVERSATION_PAGE = 200;

/** 一对游标坐标:服务端按 `(createdAt, id)` 全序比较,两半缺一不可。 */
export interface MessageCursor {
  readonly at: number;
  readonly id: string;
}

/**
 * 每个项目的表态事实(行动区 / 塌缩事实的数据源;判据仍在前端 `entities/streamCards.ts`)。
 * 服务端按项目分好,这里原样交出 —— 空数组是合法答案(一个项目都没有)。
 */
export function getBmActions(): Promise<BmProjectActions[]> {
  return request<{ projects: BmProjectActions[] }>("/bm/actions").then((r) =>
    Array.isArray(r.projects) ? r.projects : [],
  );
}

// ── 对话(一等实体,migration 043;批 4 起业务经理页读它们)──────────
//
// 五条读面 / 写面与 `GET /api/projects` 一样是「对话这一层」的全部:列表、单条对话的消息、
// 标已读、归档。**没有删除** —— 对话只归档不删(记录一条不丢)。

/**
 * 对话列表(`GET /api/conversations`)。`includeArchived` ⇒ 连归档的一起给
 * (左栏「已归档」那一组读它;缺省不带)。
 * ⚠️ **一条消息都没有的对话不在列表里**(服务端判)—— 空对话不成历史。
 */
export function listConversations(o: { includeArchived?: boolean } = {}): Promise<ConversationSummaryView[]> {
  const qs = o.includeArchived === true ? "?archived=1" : "";
  return request<ConversationsResponse>(`/conversations${qs}`).then((r) =>
    Array.isArray(r.conversations) ? r.conversations : [],
  );
}

/**
 * 一条对话的消息(`before` 往回翻、`after` 增量;两个方向的游标同一套)。
 * ⚠️ 对话不存在 ⇒ 抛 `ApiError("not_found", 404)` —— **不回空列表**(空列表在界面上
 * 与「这条对话还没有消息」长得一样)。
 */
export function getConversationMessages(
  conversationId: string,
  q: {
    limit?: number;
    before?: MessageCursor | null;
    after?: MessageCursor | null;
  } = {},
): Promise<ConversationMessagesResponse> {
  const p = new URLSearchParams();
  if (q.limit !== undefined) p.set("limit", String(q.limit));
  if (q.before != null) {
    p.set("beforeAt", String(q.before.at));
    p.set("beforeId", q.before.id);
  }
  if (q.after != null) {
    p.set("afterAt", String(q.after.at));
    p.set("afterId", q.after.id);
  }
  const qs = p.toString();
  return request<ConversationMessagesResponse>(
    `/conversations/${encodeURIComponent(conversationId)}/messages${qs === "" ? "" : `?${qs}`}`,
  );
}

/** 标已读(已读时刻只往前走)。返回服务端记下的已读时刻。 */
export function markConversationRead(conversationId: string): Promise<number> {
  return request<{ id: string; lastReadAt: number | null }>(
    `/conversations/${encodeURIComponent(conversationId)}/read`,
    { method: "POST" },
  ).then((r) => r.lastReadAt ?? Date.now());
}

/** 归档 / 取消归档(对话唯一的「收起来」)。返回那一条最新的卡片。 */
export function setConversationArchived(
  conversationId: string,
  archived: boolean,
): Promise<ConversationSummaryView> {
  return request<ConversationSummaryView>(`/conversations/${encodeURIComponent(conversationId)}`, {
    method: "PATCH",
    body: JSON.stringify({ archived }),
  });
}

/**
 * 一条对话的运行态:此刻有没有人在这个上下文里跑(与「忙」同一个键)。
 * ⚠️ `runtime: "unavailable"` = **读不到**,不是「没人在跑」。
 */
export function getConversationLive(conversationId: string): Promise<{ live: ConversationLiveView }> {
  return request<{ live: ConversationLiveView }>(
    `/conversations/${encodeURIComponent(conversationId)}/live`,
  );
}

/** 本项目成员(四个固定职能)。`ProjectDetail` 里也带 members,这一条给成员页单独用。 */
export function listMembers(projectId: string): Promise<{ members: MemberView[] }> {
  return request<{ members: MemberView[] }>(`/projects/${encodeURIComponent(projectId)}/members`);
}

/**
 * **项目工作区 · 只读观测面**(设计 `docs/DESIGN-WORKSPACE.md` §4.4,P0)。
 *
 * 「盘上有什么 + 索引引用了什么 + 两边对不对得上」。三个字段是**状态**,不是
 * 空态,页面必须分开渲染:
 *   - `workspace.runtime === "unavailable"` ⇒ **读不到根目录**(不是「空目录」),
 *     `problem` 里带绝对路径与原因,必须印出来;
 *   - `workspace.truncated === true` ⇒ 列表被深度 / 条数上限截断,**必须说「列表不全」**;
 *   - `workspace.missing` ⇒ 索引里有、盘上没有(逐条 stat 算出来的,不受遍历上限影响),
 *     逐条列出。
 *
 * ⚠️ `index` 现在只剩 `{ paths: number }`(索引里正文路径的总条数,对账的分母)——
 * 分期方案里那个 `index.runtime: "not_migrated"` 兜底**已随「不做迁移」作废**,
 * 别再把它接回来:`body_path` 列由 migration 027 保证存在。
 */
export function getProjectWorkspace(projectId: string): Promise<{ workspace: WorkspaceView }> {
  return request<{ workspace: WorkspaceView }>(
    `/projects/${encodeURIComponent(projectId)}/workspace`,
  );
}

/**
 * 本项目**此刻**的运行态(成员页「正在做什么」区 + 工件页 DAG 的在跑标记)。
 *
 * 与 `/members` 分成两条端点,理由见契约:那个是**身份**(稳定、可缓存),
 * 这个是**运行态**(每次都在变,而且读宿主内存 ⇒ 天然不可缓存)。
 *
 * ⚠️ 响应里的 `runtime: "unavailable"` 表示**这个进程没接上运行期快照**
 * (`turn` 一律为 `null`)。调用方**不许**把它显示成「空闲」—— 「读不到」与
 * 「没在跑」是两件事,而这个页面的读者正是被这类假象坑过的人。
 */
export function getProjectLive(projectId: string): Promise<{ live: ProjectLiveView }> {
  return request<{ live: ProjectLiveView }>(`/projects/${encodeURIComponent(projectId)}/live`);
}

// ── 待甲方答的问题 ──────────────────────────────────────────────

/** 所有项目里**等甲方答**的问题(待办 / 评审队列的数据源)。 */
export function listClientQuestions(): Promise<ClientQuestionList> {
  return request<ClientQuestionList>("/client-questions");
}

/** 回答一个问题 —— 后端走 resolveClientQuestion,落 decision 工件。 */
export function answerClientQuestion(
  id: string,
  answer: string,
): Promise<{ ok: boolean; decisionArtifactId: string }> {
  return request<{ ok: boolean; decisionArtifactId: string }>(
    `/client-questions/${encodeURIComponent(id)}/answer`,
    { method: "POST", body: JSON.stringify({ answer }) },
  );
}

// ── harness ─────────────────────────────────────────────────────
//
// 读是契约 `HarnessView`(`writable: true`),写面只覆盖**提示词单元**:
// `ceiling` / `writeKinds` 是 `ROLE_SPECS` 里的代码内常量,改它们要走代码评审
// (7-E 的架构裁决:集合文件突破不了上界)。所以这里**没有**改工具集合的函数。

/** 四个角色的能力面 + 提示词单元。 */
export function getHarness(): Promise<HarnessView> {
  return request<HarnessView>("/harness");
}

/**
 * 写一个提示词单元。
 *
 * **返回的 `content` 是后端回读的那份** —— 不是入参回显(写面规矩③:报成功 = 真生效)。
 * 调用方必须拿它当新状态,否则界面显示的是「我以为写进去的」而不是「盘上真有的」。
 *
 * 失败时:404 且 `error.validIds` 带全部合法 id(`ApiError.validIds` 里能读到),
 * 让调用方知道该用哪个 id,而不是去猜。
 */
export function updatePromptUnit(
  unitId: string,
  content: string,
): Promise<{ ok: boolean; content: string; backupPath?: string }> {
  return request<{ ok: boolean; content: string; backupPath?: string }>(
    `/harness/units/${encodeURIComponent(unitId)}`,
    { method: "PUT", body: JSON.stringify({ content }) },
  );
}

/**
 * 恢复出厂。**必须显式二次确认** —— 后端要求 `{ confirm: "reset" }`,
 * 传别的会 400 `confirmation_required`。
 *
 * 「恢复出厂」≠「删文件」:删文件会让单元变成 `loaded: false`(agent 从此不知道
 * 那条规矩),写回出厂字节才是恢复默认。所以这个动作能失败(找不到出厂副本时
 * 如实报 `no_factory_copy`,而不是删文件假装成功)。
 */
export function resetPromptUnit(unitId: string): Promise<{ ok: boolean; content: string }> {
  return request<{ ok: boolean; content: string }>(
    `/harness/units/${encodeURIComponent(unitId)}/reset`,
    { method: "POST", body: JSON.stringify({ confirm: "reset" }) },
  );
}

/** 某个单元的历史备份(新的在前)。前端只展示份数,不做回滚 UI。 */
export function listPromptUnitBackups(
  unitId: string,
): Promise<{ backups: Array<{ file: string; path: string }> }> {
  return request<{ backups: Array<{ file: string; path: string }> }>(
    `/harness/units/${encodeURIComponent(unitId)}/backups`,
  );
}

// ── harness git 历史 + 工具面写面(2026-11-15)───────────────────
//
// `<dataDir>/harness/` 是 git 仓库:单元保存 / 恢复出厂 / 工具面写面成功后
// 整目录 commit 一发。这里的四个函数是它的前端读面与写面。

/** 一条 harness git 提交(sha / 时间 / 消息 / 触碰的文件)。 */
export interface HarnessCommitEntryView {
  sha: string;
  at: number;
  message: string;
  files: string[];
}

/** 提交历史(新的在前)。`path` 可选 —— 只看触到某文件的提交。 */
export function getHarnessHistory(
  path?: string,
): Promise<{ ok: boolean; entries: Array<{ sha: string; at: number; message: string; files: string[] }>; problem?: string }> {
  const q = path !== undefined ? `?path=${encodeURIComponent(path)}` : "";
  return request<{ ok: boolean; entries: Array<{ sha: string; at: number; message: string; files: string[] }> }>(
    `/harness/history${q}`,
  );
}

/** 读某个提交里的一份文件原文(「查看此版」)。 */
export function getHarnessFileAt(
  sha: string,
  path: string,
): Promise<{ sha: string; path: string; content: string }> {
  return request<{ sha: string; path: string; content: string }>(
    `/harness/file-at?sha=${encodeURIComponent(sha)}&path=${encodeURIComponent(path)}`,
  );
}

/** 回滚一份文件到某个提交。回滚本身也会成为一条新历史(可再回滚)。 */
export function restoreHarnessFile(
  sha: string,
  path: string,
): Promise<{ ok: boolean; path: string; content: string }> {
  return request<{ ok: boolean; path: string; content: string }>("/harness/restore", {
    method: "POST",
    body: JSON.stringify({ sha, path }),
  });
}

/**
 * 写某角色的工具集合文件(L2)。`allow` 是白名单(未勾选 = 不在工具面);
 * `deny` 传 `[]`(UI 的勾选模型用 allow 表达一切)。
 * 写成功 ⇒ state 变 ok、工具面当场收窄(下一回合建立即生效)。
 */
export function saveToolSet(
  role: string,
  allow: string[],
): Promise<{ ok: boolean; content: string }> {
  return request<{ ok: boolean; content: string }>(
    `/harness/tools/${encodeURIComponent(role)}`,
    { method: "PUT", body: JSON.stringify({ allow, deny: [] }) },
  );
}

/** 恢复出厂 = 删文件回到 absent(ceiling 全集),不是写空文件。 */
export function resetToolSet(role: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(`/harness/tools/${encodeURIComponent(role)}/reset`, {
    method: "POST",
    body: JSON.stringify({ confirm: "reset" }),
  });
}

// ── 记忆画像(结构化摘要,与 fragments 互补)──────────────────────
//
// 两层:**片段**是流水式记录(「用户说过 X」),**画像**是当前的结构化摘要
// (「用户是谁」)。两者都在 BC7,都经 MemoryPort 的存储层 —— 所以它们并列展示,
// 不是一个取代另一个。

/** 结构化画像。`entries` 的 key 是画像项 id,value 是任意 JSON。 */
export function getProfile(): Promise<{ entries: Record<string, unknown> }> {
  return request<{ entries: Record<string, unknown> }>("/profile");
}

/** 写一项画像。回读后的 `value` / `updatedAt` 是权威值(写面规矩③)。 */
export function putProfile(
  key: string,
  value: unknown,
): Promise<{ ok: boolean; key: string; value: unknown; updatedAt: number }> {
  return request<{ ok: boolean; key: string; value: unknown; updatedAt: number }>(
    `/profile/${encodeURIComponent(key)}`,
    { method: "PUT", body: JSON.stringify({ value }) },
  );
}

// ── 记忆 ────────────────────────────────────────────────────────

/**
 * 长期记忆片段。
 *
 * **没有 projectId 参数** —— 记忆记的是**用户**,不是项目(设计与工件刻意分开:
 * 记忆关于用户、会淡忘;工件关于项目、不淡忘)。按项目过滤它没有语义。
 */
export function listMemoryFragments(limit?: number): Promise<{ fragments: MemoryFragmentView[] }> {
  const q = limit !== undefined ? `?limit=${limit}` : "";
  return request<{ fragments: MemoryFragmentView[] }>(`/memory/fragments${q}`);
}

// ── 知识语料(只读检索语料;设计 `docs/DESIGN-KNOWLEDGE.md`)──────────
//
// ⚠️ **它不是记忆**:记忆关于**用户**(模型写、会淡忘),语料关于**项目 / 组织**
// (平台索引、agent 只读、不淡忘)。记忆页把两者并列,但各自成段 —— 这里也分开两个函数。

/**
 * 语料概览 —— 记忆页「知识语料」段的第一屏就是它。
 *
 * 这几个数字是**判据**不是装饰:`chunks` vs `ftsRows`(索引坏没坏)、
 * `pending`(有没有来源还没进)、`lagMs`(时效落后多少)、
 * `runtime`(读不到 ≠ 空语料 —— 那条要如实渲染)。
 */
export function getKnowledgeOverview(): Promise<KnowledgeOverviewView> {
  return request<KnowledgeOverviewView>("/knowledge");
}

/**
 * 语料明细。
 *
 * `q` 空 = 按时间浏览最近索引的块;`q` 有值 = FTS 检索(切不出检索词时后端 400,
 * 调用方要如实显示那句话,别把它说成「没有结果」)。
 * 每条块都带 `state`(`ok` / `drifted` / `unavailable`)与 `problem` —— 三态不许被抹平。
 */
export function listKnowledgeChunks(
  opts: { q?: string; projectId?: string; limit?: number } = {},
): Promise<{ chunks: KnowledgeChunkView[] }> {
  const p = new URLSearchParams();
  if (opts.q !== undefined && opts.q.trim() !== "") p.set("q", opts.q.trim());
  if (opts.projectId !== undefined && opts.projectId !== "") p.set("projectId", opts.projectId);
  if (opts.limit !== undefined) p.set("limit", String(opts.limit));
  const qs = p.toString();
  return request<{ chunks: KnowledgeChunkView[] }>(`/knowledge/chunks${qs === "" ? "" : `?${qs}`}`);
}

// ── 维护动作(不在平台的接口面里)────────────────────────────────

/**
 * 重置本地数据(危险区按钮)。
 *
 * ⚠️ **这条路径不在冻结契约的「HTTP 接口面」表里** —— 它属于旧 server 的维护
 * 端点(`src/server/http.ts` 的 `POST /api/reset`,至今仍在),不是平台业务接口。
 * 之所以放在这里而不是让页面自己 `fetch`:项目纪律要求**任何页面都不许散落裸
 * fetch**(否则错误解析会各写一份)。它是有意为之的例外,已在报告里如实列出:
 * 若平台决定不再提供这个动作,删掉本函数与设置页的危险区即可。
 */
/**
 * `POST /api/reset` 的响应。
 *
 * ⚠️ 这里原本是 `{ok, removed, failed}` —— 那是**旧系统**删 .db 文件的形状。
 * 新设计改成「清平台表的行」后返回 `{ok, cleared, totalRows}`,而前端类型没跟上,
 * 于是 `SettingsPanel` 读 `data.removed.length` **运行时必崩**。
 * 是并行 subagent 逐接口比对时发现的 —— 类型对不上的地方,编译器不会报,
 * 因为两边各自都自洽。
 */
export interface ResetResult {
  ok: boolean;
  /** 每张表清了多少行 */
  cleared: Array<{ table: string; rows: number }>;
  totalRows: number;
}

export function resetData(): Promise<ResetResult> {
  return request<ResetResult>("/reset", {
    method: "POST",
    body: JSON.stringify({ confirm: "reset" }),
  });
}

// ── 给 UI 用的小工具(不碰网络)────────────────────────────────

/** 统一把 unknown 异常转成可展示文案。 */
export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  return e instanceof Error ? e.message : String(e);
}

/**
 * D3(2026-11-17):甲方「确认开工」—— 把项目里当前所有未确认的工作项一次性
 * 写上确认时刻;排空器的下一次兜底轮询接手派工。返回确认了几条。
 */
export function confirmWorks(projectId: string): Promise<{ ok: boolean; confirmed: number }> {
  return request<{ ok: boolean; confirmed: number }>(
    `/projects/${encodeURIComponent(projectId)}/works/confirm`,
    { method: "POST", body: JSON.stringify({}) },
  );
}

/**
 * D6(2026-11-17):甲方对「收口提议」表态 —— accept = 同意收口(写
 * `close_consented_at`,此后 project_close 放行;同时把提议答复成 decision 工件);
 * decline = 先不收(只答复,不写同意)。
 */
export function closeConsent(
  projectId: string,
  choice: "accept" | "decline",
): Promise<{ ok: boolean; choice: "accept" | "decline"; decisionArtifactId: string | null }> {
  return request<{ ok: boolean; choice: "accept" | "decline"; decisionArtifactId: string | null }>(
    `/projects/${encodeURIComponent(projectId)}/close/consent`,
    { method: "POST", body: JSON.stringify({ choice }) },
  );
}

// ── 职责(039,2026-11-27)────────────────────────────────────────
//
// **职责只有人能建、能改** —— 这四个函数是它在前端的全部写面。模型那一侧只写
// 「每一轮怎么做、做得怎么样」(两个工具),碰不到这里。

/** 建一条职责时给的节奏:三选一,其余两格不给(服务端 `validateCadence` 说了算)。 */
export interface DutyCadenceInput {
  kind: "daily" | "weekly" | "hourly";
  /** 每天 / 每周的本地时刻 "HH:MM" */
  at?: string;
  /** 每周:星期几(0 = 周日 … 6 = 周六) */
  weekday?: number;
  /** 每隔几小时 */
  hours?: number;
}

export interface DutyCreateInput {
  name: string;
  goal: string;
  boundaries: string;
  cadence: DutyCadenceInput;
  formal: boolean;
  /** 先建着、暂不启用 */
  startPaused?: boolean;
}

export interface DutyUpdateInput {
  name?: string;
  goal?: string;
  boundaries?: string;
  cadence?: DutyCadenceInput;
  formal?: boolean;
  status?: "active" | "paused";
}

export function listDuties(): Promise<{ duties: DutyView[] }> {
  return request("/duties");
}

/** 建一条职责 —— 服务端会连带建好它的工作间项目(目录 + 仓库)。 */
export function createDuty(
  body: DutyCreateInput,
): Promise<{ duty: DutyView; workspaceBootstrapped: boolean; workspaceProblem?: string }> {
  return request("/duties", { method: "POST", body: JSON.stringify(body) });
}

export function updateDuty(id: string, body: DutyUpdateInput): Promise<{ duty: DutyView }> {
  return request(`/duties/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(body) });
}

/**
 * 「现在做一次」:把下一次排定改成此刻。已暂停 / 工作间不在进行中 / 上一轮没收工 ⇒
 * 服务端回 409 `conflict`,`message` 里说了是哪一种(原样给用户看,不在这里改写)。
 */
export function runDutyNow(id: string): Promise<{ duty: DutyView }> {
  return request(`/duties/${encodeURIComponent(id)}/run-now`, {
    method: "POST", body: JSON.stringify({}),
  });
}

// ── 自己的仓库与经验库(migration 040)────────────────────────────
//
// 三个执行角色各自的东西;业务经理与项目经理没有(服务端 404,界面整段不出)。
// 这里**没有审批** —— 用户裁决「自己的 rag 和代码仓库不需要我放行」;
// 人能做的只有踩刹车(停用 / 恢复一条工具)与删一条经验。

/** 仓库位置、工具清单(在用 / 已停用 / 格式不对)、经验库计数。 */
export function getOwnKit(role: ProjectRole): Promise<{ own: OwnKitView }> {
  return request(`/harness/own/${encodeURIComponent(role)}`);
}

/**
 * 经验条目。`q` 空 = 最近条目(连退休的一起列);`q` 有值 = 按相关度。
 * 检索词太短时后端 400 —— 调用方要如实显示那句话,别说成「没有结果」。
 */
export function listOwnNotes(role: ProjectRole, q = ""): Promise<{ notes: AgentNoteView[]; counts: { lesson: number; research: number } }> {
  const p = new URLSearchParams();
  if (q.trim() !== "") p.set("q", q.trim());
  const qs = p.toString();
  return request(`/harness/own/${encodeURIComponent(role)}/notes${qs === "" ? "" : `?${qs}`}`);
}

/** 删一条经验(只有人能删;模型只能退休)。不是这个角色的条目与不存在同样回 404。 */
export function deleteOwnNote(role: ProjectRole, id: string): Promise<{ ok: true }> {
  return request(`/harness/own/${encodeURIComponent(role)}/notes/${encodeURIComponent(id)}`, { method: "DELETE" });
}

/**
 * 停用 / 恢复一条自己的工具。返回的 `tool` 是服务端回读的那一份;
 * `changed` 为 false = 这次没改动行(重复停用),服务端不会为此换会话。
 */
export function setOwnToolDisabled(
  role: ProjectRole,
  name: string,
  disabled: boolean,
): Promise<{ tool: OwnToolView; changed: boolean }> {
  return request(`/harness/own/${encodeURIComponent(role)}/tools/${encodeURIComponent(name)}`, {
    method: "PUT", body: JSON.stringify({ disabled }),
  });
}
