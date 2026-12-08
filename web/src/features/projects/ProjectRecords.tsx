/**
 * 项目详情 · **记录**分段 —— 「组织还动不动、跑得规不规矩、在盘上留下了什么」。
 *
 * (2026-12-05,领域模型重构批 1:原「项目详情」一整页拆成「概览」与「记录」两个分段。)
 *
 * 六块,按「要不要你管」排:
 *   平台记录   排空异常停下 / 回合漏留工作记录 / 其他平台通知(三段合一,带过滤片)
 *   内部协作   **角色之间**的提问(`asks`)—— 收件人不是甲方,标成「不用你处理」
 *   变更记录   提议 → 评审 → 接受/实施
 *   阻塞       哪件事被卡住了(身份条与关系栏都带地址,点了到得了)
 *   成本详单   谁花的 · 哪个模型 · 花在哪件活上(汇总在「概览」)
 *   文件系统   项目目录的只读观测面(取证用,放在最后)
 *
 * ── 「平台记录」为什么在这一段 ────────────────────────────────────
 * 两条平台通知(排空异常停下 / 回合漏留工作记录)原先只出现在**对话页**的系统带里。
 * 但它们的主体是**项目**:一条回答「组织还动不动」,一条回答「这个项目跑得规不规矩」。
 * 对话页是「甲方与业务经理的对话」,机器记录横在那里既不是发言、也没有该看它的人。
 * 所以全文落在这里,对话页只留一行摘要并指回来。判据在 `lib/platformNotices.ts`(纯函数)。
 *
 * ── asks 与 client-questions 在界面上怎么分开 ─────────────────────
 * 两者都叫「提问」,但**收件人完全不同**:
 *   - `AskView`(本段「内部协作」区)= 角色问角色。甲方不是对话的一方,看了也插不上手
 *     ⇒ 区块标成「内部协作」,理由是「不用你处理」;
 *   - `ClientQuestionView`(「概览」分段的「待你回答」)= 等甲方拍板,有输入框。
 * 契约原话:「甲方看不到横向沟通,只看发给自己那部分」。所以内部提问**不放进待办队列**,
 * 只在这里作为进度信息展示 —— 否则用户会以为自己欠了二十个回答。
 *
 * 反造假纪律:没有就显示空态,不摆 0 占位、不造示例行;每个计数都来自本次真实数组的
 * length。关联目标只显示 id —— 契约里只有 id,不编一个标题出来。
 */
import { useCallback, useMemo, useState } from "react";
import { Disclosure, EmptyState, Flag, Pill, Section, Seg } from "@/components/ui/primitives";
import { DataState, remoteListOf, remoteOf } from "@/components/ui/DataState";
import {
  useProjectAsks, useProjectChanges, useProjectLive, useProjectMessages,
  useProjectUsage, useProjectWorkspace,
  type ProjectDetailState,
} from "@/lib/data";
import { platformNoticeLabel, type PlatformNotice, type PlatformNoticeKind } from "@/lib/platformNotices";
import { liveHeadline, needsAttention, orgRuntime, type StopState } from "@/lib/orgState";
import {
  askStatusLabel,
  askStatusTone,
  changeStatusLabel,
  changeStatusTone,
  excerpt,
  fmtTime,
} from "@/lib/vocab";
import { blockerMeta } from "@/lib/entityMeta";
import { MetadataStrip } from "@/components/ui/MetadataStrip";
import { RelationsRail } from "@/components/relations/RelationsRail";
import type { RelationContext } from "@/lib/relations";
import { isProjectFinished } from "@/entities/projectGroups";
import { CostBreakdown } from "./Cost";

/**
 * 悬停时补一句「这一类意味着什么」。类名本身只有一处
 * (`platformNotices.ts` 的 `platformNoticeLabel`)—— 这里不重复名字,只解释后果。
 */
const NOTICE_TITLE: Record<PlatformNoticeKind, string> = {
  stop: "自动派活停过一次;不会自己过去的才需要你看",
  compliance: "那一轮没留下工作记录;它是记录,不是待办",
  other: "平台自己写下的通知,不来自任何角色",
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
 * 平台记录正文的**唯一渲染口**。全文始终在 DOM 里(分类靠首行前缀,搜索 / 测试不丢)。
 *
 * `technical`(停下过 / 漏了工作记录这两类):正文是平台留给排查用的**现场**(派发了几次、哪条待办、
 * 哪一轮调了什么),不是甲方的阅读材料 —— 停下过的只留上面那三句普通话(状态 / 为什么 / 该怎么办),
 * 全文收进「技术细节」(2026-12-08,企业级打磨 P6:此前首行常显,「7 次派发 · 其中 7 个真回合」
 * 直接摆在甲方眼前)。
 * 其余通知(供应商 / 工作区 / 定时 / 飞书):正文本身就是内容 ⇒ 首行常显,长的全文折叠
 * (阈值 80:超过它就算「长」)。
 */
export function NoticeBody({ content, technical }: { content: string; technical?: boolean }) {
  const body = (
    <div className="ss-body" style={{ color: technical ? "var(--bone-dim)" : "var(--bone)", whiteSpace: "pre-wrap" }}>
      {content}
    </div>
  );
  if (technical) {
    return (
      <div className="mt-1">
        <Disclosure summary="技术细节">{body}</Disclosure>
      </div>
    );
  }
  const long = content.length > 80;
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
          fontSize: "var(--text-caption)",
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
        className="sansheng-button sansheng-button-sm"
        onClick={copy}
        title="复制这个绝对路径"
      >
        {copied ? "已复制" : "复制"}
      </button>
    </div>
  );
}

export function ProjectRecords({
  projectId,
  /** 外壳取好的那一份(取数实例唯一,见 `useProjectDetail` 的注释)。 */
  detailState,
  /** 地址里点名的那条阻塞(`…&blocker=<id>`):定位 + 高亮。 */
  pickedBlocker,
}: {
  projectId: string;
  detailState: ProjectDetailState;
  pickedBlocker: string | null;
}) {
  const { detail, blockers, loading, error } = detailState;
  /** 已结项的项目没有「此刻」:「此刻」那一行不出(停下来的记录照旧列出,它们是历史)。 */
  const finished = detail !== null && isProjectFinished(detail.status);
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
  // 「此刻」的唯一读面。`pollMs: 0` = **不轮询**(WS 事件会推 `activityRevision`)。
  // ⚠️ 详情读到之前不知道结没结项 ⇒ 先不取(传 `null` = 不发请求)。
  const live = useProjectLive(detail === null || finished ? null : projectId, { pollMs: 0 });
  // 文件系统观测面:**不轮询** —— 盘上的形状只在用户主动看时取一次。
  const {
    data: workspace,
    loading: workspaceLoading,
    error: workspaceError,
  } = useProjectWorkspace(projectId);
  const usage = useProjectUsage(projectId, { days: 7 });

  // 两类平台记录的**分类**(platformNotices.ts)与**状态派生**(orgState.ts)都是纯函数 ——
  // 页面只渲染结果,不自己认字符串、也不自己编状态。
  // 已结项的项目:记录是历史 —— 状态只看「这条之后有没有再做」,不读运行态,更不说「读不到」。
  const runtime = orgRuntime({ messages, live: live.data, finished });
  /**
   * 平台记录三合一(S-C,2026-11-17 减法):停止推进 / 合规记录 / 认不出类别的记录
   * 并成**一份列表**(三类本就同源 —— 都是 `kind='system'` 的平台消息,只是分类器
   * 认出的前缀不同)。每条带 `needsYou`:**停下且不会自己过去** ⇒ 需要你动作;
   * 其余是记录。⚠️ 过滤不删: chips 只改可见性,记录本体一条不丢(折叠不静默)。
   */
  const platformRecords = useMemo((): PlatformRecord[] => {
    return [
      ...runtime.stops.map((s) => ({ kind: "stop" as const, notice: s.notice, state: s.state })),
      ...runtime.compliance.map((n) => ({ kind: "compliance" as const, notice: n })),
      ...runtime.others.map((n) => ({ kind: "other" as const, notice: n })),
    ];
  }, [runtime]);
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

  return (
    <div data-role="project-records" className="ss-stack">
      <Section title="平台记录" count={platformRecords.length} helpId="notice.record">
        {/* 「此刻」那一行:已结项的项目没有此刻(结项之后不会再有轮次)—— 那时不出这一行 */}
        {finished ? null : (
        <div className="ss-note mb-1.5">
          {/* 第一次读还在路上:**「还没读到」不是「读不到」** —— 那一小会儿说正在读,不说读不到。 */}
          {live.data === null && live.loading ? "此刻的状态加载中…" : liveHeadline(live.data)}
          {runtime.attention > 0 && (
            <span style={{ color: "var(--amber)" }}>
              {" · "}
              其中 {runtime.attention} 条不会自己恢复,需要你看
            </span>
          )}
        </div>
        )}
        <Seg
          ariaLabel="平台记录的筛选"
          mark="record-filter"
          className="mb-2"
          value={recordFilter}
          onChange={setRecordFilter}
          items={[
            { key: "all", label: "全部" },
            { key: "attention", label: "需要你动作" },
            { key: "log", label: "记录" },
          ]}
        />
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
                  ? "没有平台记录"
                  : recordFilter === "attention"
                    ? "现在没有需要你动作的记录"
                    : "没有记录"}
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
                      data-notice-id={r.notice.id}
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
                      <div className="ss-note mt-0.5">{r.state.why}</div>
                      <div className="ss-meta">该怎么办:{r.state.action}</div>
                      <NoticeBody content={r.notice.content} technical />
                    </article>
                  ) : (
                    <article
                      key={r.notice.id}
                      className="sansheng-card p-2.5"
                      data-notice-kind={r.kind}
                      data-notice-id={r.notice.id}
                    >
                      <div className="flex items-center gap-2 flex-wrap">
                        <Pill tone={r.kind === "compliance" ? "cyan" : "bone"} title={NOTICE_TITLE[r.kind]}>
                          {platformNoticeLabel(r.kind)}
                        </Pill>
                        {r.kind === "compliance" && (
                          <Pill tone="mute" title="这类记录没有「已解决」一说:它是记录,不是待办">
                            记录 · 不需要你动作
                          </Pill>
                        )}
                        <span className="ss-meta ml-auto">{fmtTime(r.notice.createdAt)}</span>
                      </div>
                      {/* 合规记录的正文也是平台的现场(哪一轮、调了哪些工具)⇒ 同样收进「技术细节」 */}
                      <NoticeBody content={r.notice.content} technical={r.kind === "compliance"} />
                    </article>
                  ),
                )}
              </div>
            )
          }
        </DataState>
      </Section>

      <DataState
        what="这个项目"
        state={remoteOf(detail, error, loading)}
        variant="card"
        unavailable="读不到这个项目。"
        loadingLabel="加载中…"
      >
        {() => (
          <>
            {/*
              内部协作区。**刻意与「待你回答」分开**(那一节在「概览」):这一区里的提问
              收件人是别的角色,用户不是对话的一方。做成同样的可回答卡片会邀请用户去替
              项目经理拍板,而那条链路(角色间问答)有自己的升级机制。
              ⚠️ S-C(2026-11-17,减法):**0 条整节不出现** —— 表头 StatStrip 的
              「内部提问 0」已经说了这个 0;详单(>0)保持默认折叠(Wave 7:要查时查得到)。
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
                          <article key={a.id} className="sansheng-card p-2.5" data-ask-id={a.id}>
                            <div className="flex items-center gap-2 flex-wrap">
                              <Pill tone={askStatusTone(a.status)}>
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
                              {/* 是对上一条提问的追问 —— 库里的编号对读的人没有用,不印 */}
                              {a.parentAskId !== null && " · 追问"}
                            </div>
                          </article>
                        ))}
                      </div>
                    )}
                  </DataState>
                </Disclosure>
              </Section>
            )}

            {/* 变更记录:**0 时整节不渲染**(Wave 8)—— 表头 StatStrip 的「变更 0」已经在说这件事。 */}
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
                        <article key={c.id} className="sansheng-card p-2.5" data-change-id={c.id}>
                          <div className="flex items-center gap-2 flex-wrap">
                            <Pill tone={changeStatusTone(c.status)}>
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

            {/* 阻塞:**0 时整节不渲染**(计数卡已说)。 */}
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

            <CostBreakdown load={usage} finished={detail !== null && detail.status !== "active"} />

            {/*
              文件系统:项目目录的**只读观测面**。**放在最后**(用户 2026-10-08 裁定):
              前面几段回答「组织在不在动、动得规不规矩」,这一段回答「它到底在盘上留下了
              什么」—— 它是**取证**用的观测面,不是每次打开都要先看的东西。

              两条反造假纪律(与 ProjectLiveView.runtime 同源):
                · `runtime === "unavailable"` ⇒ 显示 problem 那一行,**绝不**渲染成空目录;
                · `truncated === true` ⇒ 明说「列表不全」,不许让「少列」看起来像「没有」。
            */}
            <Section
              title="项目文件夹"
              count={workspace?.runtime === "ok" ? workspace.counts.entries : undefined}
              helpId="workspace.read"
            >
              <DataState
                what="项目文件夹"
                state={remoteOf(workspace, workspaceError, workspaceLoading)}
                variant="card"
                unavailable="读不到项目文件夹。"
                loadingLabel="加载中…"
              >
                {(workspace) => (
                <div className="grid gap-2">
                  {/* root 的绝对路径(可复制)—— 「读不到」时它更要显示:用户要拿着它去盘上核对 */}
                  <CopyPath text={workspace.root} />

                  {workspace.runtime === "unavailable" ? (
                    // 「读不到」**不是**「空目录」—— 这一行是两者的分界线,不许被空态替代。
                    // 第一行说清是什么情况(界面的字);第二行是哪个文件夹、系统怎么说(服务端给的原话)。
                    <Flag tone="cinnabar">
                      <div>读不到这个项目的文件夹 —— 有没有文件、有哪些文件,现在都不知道。</div>
                      <div
                        className="font-mono"
                        style={{
                          marginTop: 4,
                          color: "var(--text-3)",
                          fontSize: "var(--text-caption)",
                          lineHeight: "var(--text-caption--line-height)",
                          wordBreak: "break-all",
                        }}
                      >
                        {workspace.problem}
                      </div>
                    </Flag>
                  ) : (
                    <>
                      <div className="flex items-center gap-2 flex-wrap ss-meta">
                        <span>条目 {workspace.counts.entries}</span>
                        <span title="正文在盘上哪个文件里,登记了多少份(与知识语料的检索索引不是一回事)">
                          已登记正文位置 {workspace.counts.indexed}
                        </span>
                        <span title="文件夹里有、平台没登记过的文件">没登记的文件 {workspace.counts.orphanFile}</span>
                        <span>登记过但文件不在 {workspace.missing.length}</span>
                        {/* 对账的分母:artifacts.body_path 的行数(它不会被遍历上限影响) */}
                        <span title="正文位置一共登记了多少条(核对用)">
                          正文位置登记共 {workspace.index.paths} 条
                        </span>
                        {workspace.truncated && (
                          <Pill tone="amber" title="到深度 / 条目上限,或有内容读不出来 —— 下面这份列表不全">
                            已截断 · 列表不全
                          </Pill>
                        )}
                      </div>

                      {workspace.entries.length === 0 ? (
                        <EmptyState>这个目录是空的</EmptyState>
                      ) : (
                        /* 文件清单默认折叠(Wave 8):它是**取证**用的详单,
                           35 条平铺会把后面的页面全部顶走。 */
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
                                <code style={{ fontSize: "var(--text-caption)", color: "var(--bone)", wordBreak: "break-all" }}>
                                  {e.path}
                                </code>
                                {e.indexed && (
                                  <Pill
                                    tone="cyan"
                                    title="平台登记过这份文件的正文在盘上哪里"
                                  >
                                    已登记正文位置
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
                          <div className="ss-note">登记过、但文件夹里找不到的:</div>
                          {workspace.missing.map((m) => (
                            <div
                              key={m.path}
                              className="sansheng-card p-1.5 flex items-center gap-2 flex-wrap"
                              style={{ borderLeft: "2px solid var(--cinnabar)" }}
                              title={m.path}
                            >
                              <code style={{ fontSize: "var(--text-caption)", color: "var(--bone)", wordBreak: "break-all" }}>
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
