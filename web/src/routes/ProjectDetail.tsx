/**
 * 项目详情屏(新)
 *
 * 一个项目「是什么、谁在做、做到哪、卡在哪、等我答什么」—— 一屏说完。
 * 数据全部来自五个只读端点,由 `lib/data.ts` 的 hooks 统一读取:
 *
 *   GET /api/projects/:id          → ProjectDetail(目标 / 成员 / 工作项 / 待答问题)
 *   GET /api/projects/:id/blockers → 阻塞列表(「哪件事被卡住了」)
 *   GET /api/projects/:id/asks     → **角色之间**的提问(内部协作,不是问用户的)
 *   GET /api/projects/:id/changes  → 变更记录(提议 → 评审 → 接受/实施)
 *   GET /api/projects/:id/messages → 平台通知(`kind = 'system'`)—— 「组织运行态」卡
 *
 * ── 「组织运行态」卡为什么在这一页(本批新增)────────────────────
 *
 * 两条平台通知(排空异常停下 / 回合漏留工作记录)原先只出现在**对话页**的系统带里。
 * 但它们的主体是**项目**:一条回答「组织还动不动」,一条回答「这个项目跑得规不规矩」。
 * 对话页是「甲方与业务经理的对话」,机器记录横在那里既不是发言、也没有该看它的人。
 * 所以全文落在这一屏(挨着「成员」——目标是谁做、他们现在在动吗、做到哪),
 * 对话页只留一行摘要并指回这里。判据在 `lib/platformNotices.ts`(纯函数)。
 *
 * ── asks 与 client-questions 在界面上怎么分开(本次刻意做的一件事)────
 *
 * 两者都叫「提问」,但**收件人完全不同**:
 *
 *   - `AskView`(本页「内部协作」区)= 角色问角色,例如工程师问项目经理。
 *     甲方不是对话的一方,看了也插不上手 → 区块标成「内部协作」,理由是
 *     「不用你处理」;
 *   - `ClientQuestionView`(本页「待你回答」区 + 待办页)= 等甲方拍板,
 *     有输入框、点了会真的落成 decision 工件 → 区块标成「需要你处理」。
 *
 * 契约原话:「甲方看不到横向沟通,只看发给自己那部分」。所以内部提问**不放进
 * 待办队列**(`/api/client-questions`),只在项目详情里作为进度信息展示 ——
 * 否则用户会以为自己欠了二十个回答。两个区块的 hint 也逐字写明这一点。
 *
 * 反造假纪律:没有就显示空态,不摆 0 占位、不造示例行;每个计数都来自本次真实数组
 * 的 length。工作项的 DAG 入边(`dependsOn`)只在存在时标注,不画一张空图。
 * 关联目标只显示 id —— 契约 `ArtifactView.links` / `AskView.parentAskId` 都只有 id,
 * 没有目标标题,不编一个出来。
 */
import { useCallback, useMemo, useState } from "react";
import { PageHeader, Pill, Section, StatStrip, EmptyState, Flag, Disclosure, Clamp } from "@/components/ui/primitives";
import { DataState, remoteListOf, remoteOf } from "@/components/ui/DataState";
import { Help } from "@/components/ui/Help";
import { ClientQuestionCard } from "@/features/chat/ClientQuestionCard";

import {
  useProjectAsks, useProjectChanges, useProjectDetail, useProjectLive, useProjectMessages,
  useProjectUsage, useProjectWorkspace,
} from "@/lib/data";
import { platformNoticeLabel, type PlatformNotice, type PlatformNoticeKind } from "@/lib/platformNotices";
import { liveHeadline, needsAttention, orgRuntime, type StopState } from "@/lib/orgState";
import { useChatStore } from "@/stores/chat";
import {
  askStatusLabel,
  askStatusTone,
  changeStatusLabel,
  changeStatusTone,
  excerpt,
  fmtTokens,
  fmtTime,
  projectStatusLabel,
  projectStatusTone,
} from "@/lib/vocab";
import { blockerMeta } from "@/lib/entityMeta";
import { MetadataStrip } from "@/components/ui/MetadataStrip";
import { RelationsRail } from "@/components/relations/RelationsRail";
import { DashboardCards } from "@/components/dashboard/DashboardCards";
import { countCards, nextThing, costWarning } from "@/lib/dashboard";
import type { RelationContext } from "@/lib/relations";
import { toHash, toRoute, useAppLocation, paramOf } from "@/app/router";

/**
 * 悬停时补一句「这一类意味着什么」。类名本身只有一处
 * (`platformNotices.ts` 的 `platformNoticeLabel`)—— 这里不重复名字,只解释后果。
 */
const NOTICE_TITLE: Record<PlatformNoticeKind, string> = {
  stop: "排空器异常停下(撞上单次回合上限 / 待办预算用尽)—— 平台到界不静默,这条是它的现场",
  compliance:
    "平台叫醒的回合没留工作记录(未调 tell_client,正文也没有行首 [未播报])—— 「判断过」与「漏了」的分界",
  other: "平台自己落的通知:作者不是任何角色,也不是甲方",
};

/** 平台记录三合一(S-C)后的**一条记录**。三类同源(kind='system'),只是分类不同。 */
type PlatformRecord =
  | { kind: "stop"; notice: PlatformNotice; state: StopState }
  | { kind: "compliance"; notice: PlatformNotice }
  | { kind: "other"; notice: PlatformNotice };

/**
 * 「这条记录需要你动作吗」—— **判据只有一处**(`orgState.ts` 的 `needsAttention` =
 * stalled / waiting_client),这里只是把它统一到三类上:合规与其他类恒为「记录」。
 */
function recordNeedsYou(r: PlatformRecord): boolean {
  return r.kind === "stop" && needsAttention(r.state);
}

/**
 * 平台记录正文的**唯一渲染口**:全文在 DOM 里(分类靠首行前缀,搜索/测试不丢),
 * 但屏幕上默认只摊开首行 —— 记录的正文是**平台的现场**,不是甲方的阅读材料
 * (阈值 80:首行前缀本来就60–70 字,超过它就算「长」,全文收进 Disclosure)。
 */
function NoticeBody({ content }: { content: string }) {
  const long = content.length > 80;
  const body = (
    <div className="ss-body" style={{ color: "var(--bone)", whiteSpace: "pre-wrap" }}>
      {content}
    </div>
  );
  if (!long) return <div className="mt-1">{body}</div>;
  return (
    <div className="mt-1">
      <div className="ss-body" style={{ color: "var(--bone)" }}>
        {content.slice(0, content.indexOf("\n") > 0 && content.indexOf("\n") < 80 ? content.indexOf("\n") : 80)} …
      </div>
      <Disclosure summary="展开全文">{body}</Disclosure>
    </div>
  );
}

/**
 * 字节数的读法。**没有**引入任何格式化库 —— 这里只需要「一眼看出量级」,
 * 而多一个依赖换来的千分位/单位智能在磁盘观测这件事上零信息量。
 * 目录(`bytes === null`)由调用点渲染成「—」,不走这里(不编一个 0)。
 */
function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MiB`;
}

/**
 * 可复制的绝对路径。**复制成功要说出来** —— 静默成功的按钮等于没做
 * (与 `deliverable/CodeService.tsx` 的 `Command` 同一条纪律,只是这里
 * 复制的是一个路径而不是一条命令)。
 */
function CopyPath({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = useCallback(() => {
    void navigator.clipboard?.writeText(text).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      () => setCopied(false),
    );
  }, [text]);
  return (
    <div className="flex items-center gap-2">
      <code
        style={{
          flex: 1,
          fontSize: 12,
          padding: "4px 6px",
          background: "var(--ink-1)",
          border: "1px solid var(--ink-3)",
          borderRadius: 6,
          color: "var(--bone)",
          overflowX: "auto",
          whiteSpace: "nowrap",
        }}
        title={text}
      >
        {text}
      </code>
      <button
        type="button"
        className="sansheng-button"
        style={{ padding: "1px 8px", fontSize: 11 }}
        onClick={copy}
        title="复制这个绝对路径"
      >
        {copied ? "已复制" : "复制"}
      </button>
    </div>
  );
}

export function ProjectDetailPage() {
  const projectId = useChatStore((s) => s.projectId);
  const { detail, blockers, loading, error } = useProjectDetail(projectId);
  /**
   * 地址里选中的那条阻塞(`?blocker=<id>`)。
   *
   * ⚠️ **这个参数以前没人读** —— 而 `blockerLocation()` 一直在产出
   * `#/project?blocker=…`。一个**没有人读的参数** = 一个**指向空气的地址**:
   * 点得动、跳得过去,但落点没有那条阻塞,读者只能自己找。
   * ⇒ 现在这一页真的认它:定位 + 高亮。
   */
  const { loc } = useAppLocation();
  const pickedBlocker = paramOf(loc, "blocker");
  /**
   * 地址里的 `?project=<id>` —— **深链接坐标**。
   *
   * ⚠️ **这一页不再自己切项目**（2026-10-26,Wave 2e）：改版前这里有一个自己的
   * 效果（与当前项目不同时就 `selectProject`），它每次渲染都看地址 ⇒
   * **用户从左栏切了项目**（地址没变）⇒ 那个效果又把他拽回去 ⇒
   * 「切项目」这个动作被撤销，症状是「点左栏没反应」。
   * ⇒ 现在这件事**只有一处**做：`app/deepLink.ts` 的 `useProjectCoordinate`
   * （`App.tsx` 挂一次，且**只切一次** —— 坐标过期之后不再生效）。
   *
   * ⇒ 这一页**不需要读**这个参数：坐标的落地不在页面里，而在应用外壳上。
   * （留着「读到了但不用」的变量就是一处**没有读者的判据**—— 它看着像
   * 「这一页认这个参数」，而实际上这一页对它的态度是「不认」。）
   */
  /**
   * 工作项 id → 标题。⚠️ 只用来把「地址格」里的 id 翻成人能读的标题 ——
   * 一个链接钣着 `w_1a2b3c` 也能点,但没人能读。
   */
  const workTitles = useMemo(
    () => new Map((detail?.works ?? []).map((w) => [w.id, w.title] as const)),
    [detail?.works],
  );
  /**
   * 关系上下文(算「一圈邻居」用,见 `lib/relations.ts`)。
   *
   * ⚠️ **带加载态** —— 「卡住它的阻塞」在数据还没到的时候是**不知道**,不是「没有」。
   */
  const relations: RelationContext = useMemo(
    () => ({
      projectId,
      works: { data: detail?.works ?? [], loading, error },
      blockers: { data: blockers, loading, error },
    }),
    [projectId, detail?.works, blockers, loading, error],
  );
  const { data: asks, loading: asksLoading, error: asksError } = useProjectAsks(projectId);
  const { data: changes, loading: changesLoading, error: changesError } = useProjectChanges(projectId);
  const {
    data: messages,
    loading: noticesLoading,
    error: noticesError,
  } = useProjectMessages(projectId);
  // 「此刻」的唯一读面。`pollMs: 0` = **不轮询**:这一页此前没有任何定时器,状态行要的是
  // 「打开/事件后刷新」而不是每 2.5 秒重画一次(WS 事件会推 `activityRevision`,见
  // `useProjectLive`)。
  const live = useProjectLive(projectId, { pollMs: 0 });
  // 文件系统观测面(设计 §4.4,P0)。与这一页其余读面一样:**不轮询** ——
  // 盘上的形状只在用户主动看时取一次,WS 事件会推 `projectRevision` 让它重查。
  const {
    data: workspace,
    loading: workspaceLoading,
    error: workspaceError,
  } = useProjectWorkspace(projectId);
  // 成本观测面(2026-10-08)。**只读、不设上界** —— 用户裁决是「先只做 observation」,
  // 所以这里没有任何闸门:它只回答「花了多少 / 谁花的 / 花在哪件活上」。
  // `days: 7` = 含今日共 7 个本地日历日(契约窗口),全历史那格不受它影响。
  const {
    data: usage,
    loading: usageLoading,
    error: usageError,
  } = useProjectUsage(projectId, { days: 7 });
  // 两类平台记录的**分类**(platformNotices.ts)与**状态派生**(orgState.ts)都是纯函数 ——
  // 页面只渲染结果,不自己认字符串、也不自己编状态。
  const runtime = orgRuntime({ messages, live: live.data });
  /**
   * 平台记录三合一(S-C,2026-11-17 减法):停止推进 / 合规记录 / 认不出类别的记录
   * 并成**一份列表**(S-C 判据:三类本就同源 —— 都是 `kind='system'` 的平台消息,
   * 只是分类器认出的前缀不同)。每条带 `needsYou`:**停下且不会自己过去**
   * (`orgState.ts` 的 `needsAttention` = stalled / waiting_client)⇒ 需要你动作;
   * 其余(已接回 / 会被接回 / 已收口 / 读不到 / 合规 / 其他)是记录。
   * ⚠️ 过滤不删: chips 只改可见性,记录本体一条不丢(折叠不静默)。
   */
  const platformRecords = useMemo((): PlatformRecord[] => {
    return [
      ...runtime.stops.map((s) => ({ kind: "stop" as const, notice: s.notice, state: s.state })),
      ...runtime.compliance.map((n) => ({ kind: "compliance" as const, notice: n })),
      ...runtime.others.map((n) => ({ kind: "other" as const, notice: n })),
    ];
  }, [runtime, messages]);
  const [recordFilter, setRecordFilter] = useState<"all" | "attention" | "log">("all");
  const shownRecords = useMemo(
    () =>
      recordFilter === "all"
        ? platformRecords
        : platformRecords.filter((r) =>
            recordFilter === "attention" ? recordNeedsYou(r) : !recordNeedsYou(r),
          ),
    [platformRecords, recordFilter],
  );
  /**
   * 仪表盘的事实(判据在 `lib/dashboard.ts`)。
   *
   * ⚠️ **每一份都带自己的加载态** —— 「还没查到」与「查过了是 0」在屏幕上长得一样,
   * 而把一次读失败说成「此刻没有待办」是**自信的假话**。
   */
  const dashboardFacts = useMemo(
    () => ({
      projectId,
      works: { data: detail?.works ?? [], loading, error },
      blockers: { data: blockers, loading, error },
      pendingQuestions: {
        count: detail?.pendingQuestions.length ?? 0,
        loading,
        error,
      },
      pendingAcceptance: {
        count: detail?.awaitingAcceptance.length ?? 0,
        loading,
        error,
      },
      live: live.data,
      liveState: { loading: live.loading, error: live.error },
    }),
    [detail?.works, detail?.pendingQuestions, detail?.awaitingAcceptance, blockers, loading, error, live.data, live.loading, live.error, projectId],
  );
  /** 「现在最要紧的一件事」—— **排序**,不是评价(判据全在 dashboard.ts)。 */
  const next = useMemo(() => nextThing(dashboardFacts), [dashboardFacts]);
  /**
   * 计数卡 —— **数字读服务端算好的 `detail.counts`**(自己数一遍会与左栏徽标漂开),
   * 地址由 `dashboard.countCards` 统一给(页面不许手拼地址)。
   */
  const cards = useMemo(
    () =>
      countCards(
        {
          works: detail?.counts.works ?? 0,
          openWorks: detail?.counts.openWorks ?? 0,
          artifacts: detail?.counts.artifacts ?? 0,
          pendingQuestions: detail?.counts.pendingQuestions ?? 0,
          openBlockers: detail?.counts.openBlockers ?? 0,
          pendingAcceptance: detail?.counts.pendingAcceptance ?? 0,
        },
        projectId,
      ),
    [detail?.counts, projectId],
  );

  if (!projectId) {
    return (
      <div className="ss-page">
        <PageHeader title="项目详情" />
        <EmptyState>未选项目</EmptyState>
      </div>
    );
  }

  return (
    <div className="ss-page">
      <PageHeader
        title="项目详情"
        hint={detail ? (detail.client ? `甲方 ${detail.client}` : undefined) : undefined}
        aside={
          <>
            <a
              href={detail ? toHash(toRoute("chat", { project: detail.id })) : "#/chat"}
              className="sansheng-button"
              style={{ padding: "2px 8px", fontSize: 11, marginRight: 8 }}
              title="回到对话,只看这个项目说过的"
              data-role="project-to-chat"
            >
              ← 对话
            </a>
            {detail ? (
              <StatStrip
                items={[
                  { label: "状态", value: projectStatusLabel(detail.status), tone: projectStatusTone(detail.status) },
                  {
                    label: "内部提问",
                    value: asks.length,
                    title: "角色之间的提问,不是问你的 —— 不需要你处理",
                  },
                  { label: "变更", value: changes.length },
                  { label: "成员", value: detail.members.length },
                ]}
              />
            ) : null}
          </>
        }
      />

      {/*
        仪表盘(2026-10-26)—— **计数卡 + 「现在最要紧的一件事」**。

        ⚠️ **「工作项」那一段从这一页删掉了** —— 它与工作项页**各渲染一遍同一个实体**,
        而两处各渲染一遍的地方,**关联必然丢**(你在 A 处点中它,B 处不知道)。
        工作项现在**只住在工作项页**(那边有图、有依赖、有推进图),
        这一页只留**计数**与**一条要紧的事**。
        ⇒ 「待答」「待验收」「内部提问」「变更」**都留着** —— 它们是**这一页独有的**
        (别处没有「本项目的全部提问」这一面),删掉才是真的丢信息。
      */}
      {detail && <DashboardCards cards={cards} next={next} />}

      <DataState
        what="这个项目"
        state={remoteOf(detail, error, loading)}
        variant="card"
        unavailable="读不到这个项目。"
        loadingLabel="加载中…"
      >
        {(detail) => (
        <>
          {/* ⚠️ **「成员」这一节删掉了**(Wave 8,2026-11-12)—— 名册在这里是
              **第三份重复**(对话右栏「本项目」+ 成员页都在说),而表头 StatStrip
              的「成员 N」保留计数。名册的家在成员页,那边有状态、有对话、有工件。 */}

          <Section title="目标">
            {detail.goal.length > 0 ? (
              detail.goal.length > 120 ? (
                /* 长目标默认夹 4 行(Wave 7):首屏要的是「这是个什么项目」,
                   逐字读全文是点开之后的动作。全文仍在 DOM 里。 */
                <div className="sansheng-card p-3">
                  <Clamp lines={4}>
                    <span className="ss-body" style={{ color: "var(--bone)" }}>
                      {detail.goal}
                    </span>
                  </Clamp>
                  <Disclosure summary="展开全文">
                    <div className="ss-body" style={{ color: "var(--bone)", whiteSpace: "pre-wrap" }}>
                      {detail.goal}
                    </div>
                  </Disclosure>
                </div>
              ) : (
                <div className="sansheng-card p-3 ss-body" style={{ color: "var(--bone)" }}>
                  {detail.goal}
                </div>
              )
            ) : (
              <EmptyState>暂无目标</EmptyState>
            )}
          </Section>

          {/*
            平台记录 —— 三段合一(S-C,2026-11-17 减法)。

            原来这里分三段(2026-10-05 的分家):「组织推进」(停止推进 + 派生状态)、
            「合规记录」(漏留工作记录)、「其他平台记录」(认不出类别)。三段**同源**
            —— 都是 kind='system' 的平台消息,只是分类器认出的前缀不同 —— 分三段
            就是同一屏把「平台写了什么」说三遍。现在合成**一份列表 + 过滤片**:
              · 「需要你动作」= 停下且不会自己过去(`orgState.ts` 的 needsAttention
                = stalled / waiting_client)—— 判据原样,一处没动;
              · 「记录」= 其余(已接回 / 会被接回 / 已收口 / 读不到 / 合规 / 其他)——
                合规那条「记录 · 不需要你动作」的红线措辞逐字保留。
            ⚠️ 过滤只改**可见性**,一条记录都不丢;liveHeadline(组织此刻动不动)仍常显。
          */}
          <Section title="平台记录" count={platformRecords.length} helpId="notice.record">
            <div className="ss-note mb-1.5">
              {liveHeadline(live.data)}
              {runtime.attention > 0 && (
                <span style={{ color: "var(--amber)" }}>
                  {" · "}
                  有 {runtime.attention} 条停下来的原因不是自己会过去的
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5 mb-2" data-role="record-filter">
              {(
                [
                  { key: "all", label: "全部" },
                  { key: "attention", label: "需要你动作" },
                  { key: "log", label: "记录" },
                ] as const
              ).map((f) => (
                <button
                  key={f.key}
                  type="button"
                  aria-pressed={recordFilter === f.key}
                  onClick={() => setRecordFilter(f.key)}
                  className="ss-pill"
                  data-tone={recordFilter === f.key ? "jade" : "bone"}
                  style={{ cursor: "pointer" }}
                >
                  {f.label}
                </button>
              ))}
            </div>
            <DataState
              what="平台记录"
              state={remoteListOf(shownRecords, noticesLoading, noticesError)}
              variant="card"
              loadingLabel="加载中…"
            >
              {() =>
                shownRecords.length === 0 ? (
                  <EmptyState>
                    {recordFilter === "all"
                      ? "暂无平台记录"
                      : recordFilter === "attention"
                        ? "暂无需要你动作的记录"
                        : "暂无记录"}
                  </EmptyState>
                ) : (
                  <div className="grid gap-1.5">
                    {shownRecords.map((r) =>
                      r.kind === "stop" ? (
                        <article
                          key={r.notice.id}
                          className="sansheng-card p-2.5"
                          data-notice-kind="stop"
                          data-stop-state={r.state.key}
                          title={r.notice.id}
                        >
                          <div className="flex items-center gap-2 flex-wrap">
                            <Pill tone="amber" title={NOTICE_TITLE.stop}>
                              {platformNoticeLabel("stop")}
                            </Pill>
                            {/* 状态是重点:同一个类名下的两条,状态可能完全不同。 */}
                            <Pill
                              tone={
                                r.state.key === "stalled"
                                  ? "cinnabar"
                                  : r.state.key === "waiting_client"
                                    ? "amber"
                                    : r.state.key === "unreadable"
                                      ? "mute"
                                      : "bone"
                              }
                            >
                              {r.state.label}
                            </Pill>
                            <span className="ss-meta ml-auto">{fmtTime(r.notice.createdAt)}</span>
                          </div>
                          <div className="ss-note mt-0.5" title="判据(为什么是左边那个状态)">
                            {r.state.why}
                          </div>
                          <div className="ss-meta">该怎么办:{r.state.action}</div>
                          <NoticeBody content={r.notice.content} />
                        </article>
                      ) : (
                        <article
                          key={r.notice.id}
                          className="sansheng-card p-2.5"
                          data-notice-kind={r.kind}
                          title={r.notice.id}
                        >
                          <div className="flex items-center gap-2 flex-wrap">
                            <Pill tone={r.kind === "compliance" ? "cyan" : "bone"} title={NOTICE_TITLE[r.kind]}>
                              {platformNoticeLabel(r.kind)}
                            </Pill>
                            {r.kind === "compliance" && (
                              <Pill tone="mute" title="这一类没有「已解决」—— 它是记录,不是待办">
                                记录 · 不需要你动作
                              </Pill>
                            )}
                            <span className="ss-meta ml-auto">{fmtTime(r.notice.createdAt)}</span>
                          </div>
                          <NoticeBody content={r.notice.content} />
                        </article>
                      ),
                    )}
                  </div>
                )
              }
            </DataState>
          </Section>

          {/* ⚠️ **「工作项」这一段被删掉了**(2026-10-26,仪表盘那一刀)——
              它与工作项页各渲染一遍同一个实体,而两处各渲染一遍的地方,
              **关联必然丢**。工作项现在**只住在工作项页**。
              这里的「计数」在上面的仪表盘卡里,「哪几条」在 `#/works?work=…`。 */}

          {/* ⚠️ **「待你验收」不在这一页了**(2026-10-12,用户裁决)。它原来长在
            「工作项」与「待你回答」之间,现在搬到**对话页右栏的「本项目」下面**
            (`features/chat/AcceptanceDock.tsx`)—— 与「待答」同一类数据:
            球在甲方那边,而甲方 90% 的时间在对话页。
            ⇒ 下面的 `待验收` 计数**留着**:删掉它等于「有事在等你」在这页上
            又变成没人知道(真机第一条 `client_question` 就是这么被漏掉的)。 */}
          {/* 待你回答:**0 时整节不渲染**(Wave 8)—— 计数卡的「待答 0」已经
              如实说了这个 0,一节空卡把同一个 0 再说一遍,一屏多出一块墙。
              >0 时它是甲方真正要动手的地方,整节常显。 */}
          {detail.pendingQuestions.length > 0 && (
            <Section
              title="待你回答"
              count={detail.pendingQuestions.length}
              hint="需要你处理"
              helpId="client-question"
            >
              {/* v5(2026-11-20):收口项目的提问从这里如实说明 —— 右栏收件箱退场后,
                  「这些提问兑现不了」的事实落点回到项目页(判据见 glossary 的
                  client-question.closed:终态项目被待答队列排除,但工件原样在)。 */}
              {(detail.status === "done" || detail.status === "abandoned") && (
                <div className="ss-meta">
                  项目已收口 · 提问不再等答复
                  <Help id="client-question.closed" />
                </div>
              )}
              <div className="grid gap-2">
                {detail.pendingQuestions.map((q) => (
                  <ClientQuestionCard key={q.id} q={q} />
                ))}
              </div>
            </Section>
          )}

          {/*
            内部协作区。**刻意与「待你回答」分开**:这一区里的提问收件人是别的角色,
            用户不是对话的一方。做成同样的可回答卡片会邀请用户去替项目经理拍板,
            而那条链路(角色间问答)有自己的升级机制(judgment 轮 → 必要时才升级到用户)。

            ⚠️ S-C(2026-11-17,减法):**0 条整节不出现** —— 表头 StatStrip 的
            「内部提问 0」已经说了这个 0,一节空卡把同一个 0 再说一遍是重复份;
            详单(>0)保持默认折叠,理由不变(Wave 7:要查时查得到,不是常驻)。
          */}
          {asks.length > 0 && (
            <Section
              title="内部协作"
              count={asks.length}
              hint="不用你处理"
              helpId="ask"
            >
              <Disclosure summary={`展开详单(${asks.length} 条 · 不用你处理)`}>
                <DataState
                  what="内部提问"
                  state={remoteListOf(asks, asksLoading, asksError)}
                  variant="card"
                  loadingLabel="加载中…"
                >
                  {() => (
              <div className="grid gap-1.5">
                {asks.map((a) => (
                  <article key={a.id} className="sansheng-card p-2.5" title={a.id}>
                    <div className="flex items-center gap-2 flex-wrap">
                      <Pill tone={askStatusTone(a.status)} title={`AskStatus.${a.status}`}>
                        {askStatusLabel(a.status)}
                      </Pill>
                      <span className="ss-body" style={{ color: "var(--bone)" }}>
                        {a.fromName || a.fromAgentId}
                        <span className="ss-meta"> 问 </span>
                        {a.toName || a.toAgentId}
                      </span>
                      <span className="ss-meta ml-auto">{fmtTime(a.createdAt)}</span>
                    </div>

                    <div className="ss-body mt-1" style={{ color: "var(--bone)" }}>
                      {a.question}
                    </div>

                    {/* hypothesis = 提问者自己先给一个判断(与 client_question 的 lean 同构)。
                        后端纪律要求它必须有全文,否则接话的人无从判断 —— 所以不折叠。 */}
                    {a.hypothesis.length > 0 && (
                      <Flag tone="cyan">
                        <span className="ss-meta">假设</span>
                        <span className="ss-body" style={{ color: "var(--bone-dim)" }} title={a.hypothesis}>
                          {excerpt(a.hypothesis, 160)}
                        </span>
                      </Flag>
                    )}

                    {a.options.length > 0 && (
                      <div className="mt-1 flex items-center gap-1 flex-wrap">
                        {a.options.map((opt) => (
                          <span key={opt} className="ss-pill" data-tone="bone" title="候选答案(只读)">
                            {opt}
                          </span>
                        ))}
                      </div>
                    )}

                    {a.needs !== null && a.needs.length > 0 && (
                      <div className="ss-note mt-0.5" title={a.needs}>
                        需要:{excerpt(a.needs, 120)}
                      </div>
                    )}

                    <div className="ss-meta mt-0.5">
                      {a.deadlineAt !== null && `截止 ${fmtTime(a.deadlineAt)}`}
                      {a.deadlineAt !== null && a.resolvedAt !== null && " · "}
                      {a.resolvedAt !== null && `答复于 ${fmtTime(a.resolvedAt)}`}
                      {a.parentAskId !== null && ` · 上级提问 ${a.parentAskId}`}
                    </div>
                  </article>
                ))}
              </div>
                  )}
                </DataState>
              </Disclosure>
            </Section>
          )}

          {/* 变更记录:**0 时整节不渲染**(Wave 8)—— 表头 StatStrip 的
              「变更 0」已经在说这件事。 */}
          {changes.length > 0 && (
            <Section title="变更记录" count={changes.length} helpId="change">
              <DataState
                what="变更记录"
                state={remoteListOf(changes, changesLoading, changesError)}
                variant="card"
                loadingLabel="加载中…"
              >
                {() => (
                  <div className="grid gap-1.5">
                    {changes.map((c) => (
                      <article key={c.id} className="sansheng-card p-2.5" title={c.id}>
                        <div className="flex items-center gap-2 flex-wrap">
                          <Pill tone={changeStatusTone(c.status)} title={`ChangeStatus.${c.status}`}>
                            {changeStatusLabel(c.status)}
                          </Pill>
                          <span className="ss-body" style={{ color: "var(--bone)" }}>
                            {c.title || "(无标题)"}
                          </span>
                          <span className="ss-meta ml-auto">{fmtTime(c.createdAt)}</span>
                        </div>
                        {c.rationale.length > 0 && (
                          <div className="ss-note mt-0.5" title={c.rationale}>
                            {excerpt(c.rationale, 140)}
                          </div>
                        )}
                      </article>
                    ))}
                  </div>
                )}
              </DataState>
            </Section>
          )}

          {/* 阻塞:**0 时整节不渲染**(Wave 8,同上 —— 计数卡已说)。 */}
          {blockers.length > 0 && (
            <Section title="阻塞" count={blockers.length} helpId="blocker">
              <div className="grid gap-1.5">
                {blockers.map((b) => (
                  <article
                    key={b.id}
                    className="sansheng-card p-2.5"
                    data-blocker-id={b.id}
                    data-picked={pickedBlocker === b.id ? "true" : undefined}
                    ref={
                      pickedBlocker === b.id
                        ? (el) => {
                            el?.scrollIntoView({ block: "center" });
                          }
                        : undefined
                    }
                  >
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="ss-body" style={{ color: "var(--bone)" }}>
                        {b.title}
                      </span>
                    </div>
                    {/*
                      身份条 —— 「卡住」那一格带**地址**:甲方要的答案是
                      「哪件事被卡住了」,而一个没有地址的答案只能让人自己去搜。
                    */}
                    <MetadataStrip items={blockerMeta(b, workTitles)} className="mt-1" />
                    {/*
                      关系栏 —— **「它卡住的环节」**(带地址)。
                      ⚠️ 身份条上那一格是**计数**「卡住 2 个工作项」,
                      这里是把**是哪两条**列出来 —— 两者不是同一件事,都要。
                      这也是项目页在**删掉工作项列表**之后**唯一**的「活儿」视图:
                      甲方从这里跳到被卡住的那条环节。
                    */}
                    <RelationsRail
                      subject={{ kind: "blocker", blocker: b }}
                      context={relations}
                      compact
                    />
                    {b.detail.length > 0 && (
                      <div className="ss-note mt-0.5" title={b.detail}>
                        {excerpt(b.detail, 90)}
                      </div>
                    )}
                  </article>
                ))}
              </div>
            </Section>
          )}

          {/*
            成本观测面(2026-10-08)。**只读、不设上界** —— 用户裁决:
            「针对『成本没有上界』现在这个阶段可以放松一点,先只做 observation」。

            所以这一段**没有任何闸门**:不拦、不警告、不自动停(那些是「设防」,
            不是这一批的事)。它只把三件已经在库里的事摆出来:
              · 花了多少(全历史 / 窗口 / 今日,窗口必须写出来 —— 一个没有窗口的
                合计数字看起来永远是对的);
              · 谁花的(byAgent);
              · **花在哪件活上**(byWork)—— 这一维是这次新加的,也是唯一能让人
                做决定的那一问(真机那条单回合 109k token 的工作项,在只有
                byAgent 的读面上与别的活长得一模一样)。

            三条反造假纪律:
              · `usage === null` 且还没查完 ⇒ 「加载中」,不是 0(0 会被读成
                「这个项目一分钱没花」);
              · 读失败 ⇒ 把 error 印出来,不渲染成空表;
              · `updatedAt === null`(窗口内一笔都没有)⇒ 如实说,不拿「现在」冒充。
          */}
          <Section
            title="成本"
            helpId="usage.cost"
          >
            <DataState
              what="用量"
              variant="card"
              state={remoteOf(usage, usageError, usageLoading)}
              errorLabel="读不到用量"
              loadingLabel="加载中…"
              unavailable="还没有读到用量。"
            >
              {(u) => (
                <div className="grid gap-2">
                  <div className="sansheng-card p-3">
                    <div className="flex items-center gap-3 flex-wrap">
                      {[
                        { label: "全历史", b: u.allTime },
                        { label: `最近 ${u.window.days} 天`, b: u.totals },
                        { label: "今日", b: u.today },
                      ].map(({ label, b }) => {
                        const total = b.input + b.output;
                        return (
                          <div key={label} className="flex flex-col">
                            <span className="ss-meta">{label}</span>
                            <span
                              className="ss-body"
                              style={{ color: "var(--bone)" }}
                              title={`${total.toLocaleString()} token(输入 ${b.input.toLocaleString()} / 输出 ${b.output.toLocaleString()}),${b.turns} 个有花费的回合`}
                            >
                              {fmtTokens(total)} token · {b.turns} 回合
                            </span>
                          </div>
                        );
                      })}
                      <span className="ss-meta ml-auto">
                        {u.updatedAt === null
                          ? "这个窗口里一笔都没有"
                          : `最近一笔 ${fmtTime(u.updatedAt)}`}
                      </span>
                    </div>
                    {(() => {
                      const warn = costWarning(u.totals.input + u.totals.output);
                      return warn !== null ? (
                        <div className="mt-1.5">
                          <Flag tone="amber">{warn}</Flag>
                        </div>
                      ) : null;
                    })()}
                  </div>

                  {/* S-C(2026-11-17,减法):汇总行(三个总数 + 参考线提醒)常显;
                      「谁花的 / 花在哪件活上」是**详单**,收进折叠 —— 判据与数据一个字没动。 */}
                  {(u.byAgent.length > 0 || u.byAgentModel.length > 0 || u.byWork.length > 0) && (
                    <Disclosure summary="成本详单(谁花的 · 哪个模型 · 花在哪件活上)">
                      <div className="grid gap-2">
                        {u.byAgent.length > 0 && (
                          <div className="sansheng-card p-3">
                            <div className="ss-meta mb-1">谁花的</div>
                            {u.byAgent.map((a) => (
                              <div key={a.agentId} className="flex items-center gap-2">
                                <span className="ss-body" style={{ color: "var(--bone-dim)" }}>
                                  {a.agentName}
                                </span>
                                <span className="ss-meta ml-auto">
                                  {fmtTokens(a.input + a.output)} token · {a.turns} 回合
                                </span>
                              </div>
                            ))}
                          </div>
                        )}

                        {/*
                          谁用哪个模型(2026-12-04 · 按角色配模型的观测面):`byAgent`
                          只说「谁在花钱」,这一格说「谁用哪个模型在花钱」——
                          「研究员用强模型、工程师用小模型」唯一能验证的地方。
                          `model === null` 是**没报 / 混用 / 老行**,显示「未知」,不并进别的模型。
                        */}
                        {u.byAgentModel.length > 0 && (
                          <div className="sansheng-card p-3">
                            <div className="ss-meta mb-1">谁用哪个模型</div>
                            {u.byAgentModel.map((a) => (
                              <div key={`${a.agentId}::${a.model ?? "__unknown__"}`} className="flex items-center gap-2">
                                <span className="ss-body" style={{ color: "var(--bone-dim)" }}>
                                  {a.agentName} · {a.model ?? "未知"}
                                </span>
                                <span className="ss-meta ml-auto">
                                  {fmtTokens(a.input + a.output)} token · {a.turns} 回合
                                </span>
                              </div>
                            ))}
                          </div>
                        )}

                        {u.byWork.length > 0 && (
                          <div className="sansheng-card p-3">
                            <div className="ss-meta mb-1">花在哪件活上</div>
                            {u.byWork.map((w) => (
                              <div key={w.workId ?? "__platform__"} className="flex items-center gap-2">
                                <span className="ss-body" style={{ color: "var(--bone-dim)" }}>
                                  {w.workTitle ?? (w.workId === null ? "平台回合(不挂工作项)" : w.workId)}
                                </span>
                                <span className="ss-meta ml-auto">
                                  {fmtTokens(w.input + w.output)} token · {w.turns} 回合
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </Disclosure>
                  )}
              </div>
              )}
            </DataState>
          </Section>

          {/*
            文件系统:项目目录的**只读观测面**(设计 docs/DESIGN-WORKSPACE.md §4.4,P0)。
            **放在页面最后**(用户 2026-10-08 裁定):这一页前几段回答「组织在不在动、
            动得规不规矩」,这一段回答「它到底在盘上留下了什么」—— 它是**取证**用的
            观测面,不是每次打开都要先看的东西。

            两条反造假纪律在这里的落法(与 ProjectLiveView.runtime 同源):
              · `runtime === "unavailable"` ⇒ 显示 problem 那一行,**绝不**渲染成空目录;
              · `truncated === true` ⇒ 明说「列表不全」,不许让「少列」看起来像「没有」。
                (`index` 现在只剩 `{ paths }` —— 分期的 `not_migrated` 兜底已作废:
                 `body_path` 列由 migration 027 保证存在。)
          */}
          <Section
            title="文件系统"
            count={workspace?.runtime === "ok" ? workspace.counts.entries : undefined}
            helpId="workspace.read"
          >
            <DataState
              what="工作区"
              state={remoteOf(workspace, workspaceError, workspaceLoading)}
              variant="card"
              unavailable="读不到工作区。"
              loadingLabel="加载中…"
            >
              {(workspace) => (
              <div className="grid gap-2">
                {/* root 的绝对路径(可复制)—— 「读不到」时它更要显示:用户要拿着它去盘上核对 */}
                <CopyPath text={workspace.root} />

                {workspace.runtime === "unavailable" ? (
                  // 「读不到」**不是**「空目录」—— 这一行是两者的分界线,不许被空态替代。
                  <Flag tone="cinnabar">
                    读不到这个项目的工作目录(这不是「空目录」,是「没读到」):{workspace.problem}
                  </Flag>
                ) : (
                  <>
                    <div className="flex items-center gap-2 flex-wrap ss-meta">
                      <span>条目 {workspace.counts.entries}</span>
                      <span title="库不存正文,只记落点 · 与知识语料(检索索引)不同">
                        正文已索引 {workspace.counts.indexed}
                      </span>
                      <span>孤儿文件 {workspace.counts.orphanFile}</span>
                      <span>库里有盘上无 {workspace.missing.length}</span>
                      {/* 对账的分母:artifacts.body_path 的行数(它不会被遍历上限影响) */}
                      <span title="落点索引的总条数 · 对账的另一个分母">
                        正文索引行 {workspace.index.paths}
                      </span>
                      {workspace.truncated && (
                        <Pill tone="amber" title="到深度 / 条目上限,或有内容读不出来 —— 下面这份列表不全">
                          已截断 · 列表不全
                        </Pill>
                      )}
                    </div>

                    {workspace.entries.length === 0 ? (
                      <EmptyState>目录为空(已读到,真没有条目)</EmptyState>
                    ) : (
                      /* 文件清单默认折叠(Wave 8):它是**取证**用的详单(注释见本节头),
                         35 条平铺会把「成本」以下的页面全部顶走;上面那行对账计数
                         (条目 / 已索引 / 孤儿 / 缺失)才是每次都该看见的。 */
                      <Disclosure summary={`展开文件清单(${workspace.entries.length} 条)`}>
                        <div className="grid gap-1">
                          {workspace.entries.map((e) => (
                            <div
                              key={e.path}
                              className="sansheng-card p-1.5 flex items-center gap-2 flex-wrap"
                              title={e.path}
                            >
                              <Pill tone={e.kind === "dir" ? "mute" : "bone"}>
                                {e.kind === "dir" ? "目录" : "文件"}
                              </Pill>
                              <code style={{ fontSize: 12, color: "var(--bone)", wordBreak: "break-all" }}>
                                {e.path}
                              </code>
                              {e.indexed && (
                                <Pill
                                  tone="cyan"
                                  title="正文落点索引 · 与知识语料(检索索引)不同"
                                >
                                  正文已索引
                                </Pill>
                              )}
                              <span className="ss-meta ml-auto">
                                {e.bytes === null ? "— 目录" : fmtBytes(e.bytes)} · {fmtTime(e.mtimeMs)}
                              </span>
                            </div>
                          ))}
                        </div>
                      </Disclosure>
                    )}

                    {workspace.missing.length > 0 && (
                      <div className="grid gap-1">
                        <div className="ss-note">库里有、盘上没有(索引指向的文件在盘上找不到):</div>
                        {workspace.missing.map((m) => (
                          <div
                            key={m.path}
                            className="sansheng-card p-1.5 flex items-center gap-2 flex-wrap"
                            style={{ borderLeft: "2px solid var(--cinnabar)" }}
                            title={m.path}
                          >
                            <code style={{ fontSize: 12, color: "var(--bone)", wordBreak: "break-all" }}>
                              {m.path}
                            </code>
                            <span className="ss-meta ml-auto">
                              {m.title || "(无标题)"}
                              {m.artifactId !== "" && ` · ${m.artifactId}`}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
            </DataState>
          </Section>
        </>
      )}
      </DataState>
    </div>
  );
}
