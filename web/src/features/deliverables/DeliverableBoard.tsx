/**
 * 交付物(2026-11-29,041)—— 一个项目的全部交付物在一处,带飞书地址与验收
 *
 * ── 用户原话 ────────────────────────────────────────────────────
 * 「让我验收的东西,我都找不到在哪里……我们应该有一个专门的页面来展示项目交付物,
 * 以及交付物一定是要飞书文档」。
 *
 * ── 它治的是什么病 ─────────────────────────────────────────────
 * 真机:9 份交付物在等验收,每一份是一条独立对话线里的验收行,散在对话页里;
 * 左栏只有「待答」徽标,项目页的「待验收」卡点进去还是回对话页。
 *
 * ⇒ 这一页 = 交付物的**唯一清单**:每份一行,先看「待你验收」;
 *   主操作是「在飞书打开」(甲方在手机上点开的就是它),验收动作就在同一张卡上。
 *
 * ⚠️ 四态纪律照旧:读不到 ≠ 没有;零交付物给空态。
 * ⚠️ 计数读服务端算好的 `counts`,前端不自己数(会与左栏徽标漂开)。
 * ⚠️ 飞书文档只给**外链**,不内嵌(全站不许出现带 `src=` 的 iframe,`deliverable-render` 钉着)。
 * ⚠️ 状态 / 筛选 / 文案的判据全在 `entities/deliverables.ts`;本组件只排版与取数。
 *
 * ── 2026-12-05(领域模型重构批 1)──────────────────────────────────
 * 它从一级页面降为**项目详情的「交付物」分段**(用户原话「项目是有列表的,项目详情
 * 展开才会看到各个工件 交付物啥的」)。范围由外壳给(`projectId`,来自地址),不再读
 * store 的「当前项目」;地址在这里:
 *   `#/projects?project=X&section=deliverables`        有等你验收的就先看它
 *   `…&view=all`                                        看全部(缺省那一侧**不写进地址**)
 *   `…&artifact=art_x`                                  深链接:直接拉开某一份
 * ⚠️ `view` 的缺省**取决于数据**(有等你验收的 ⇒ 待你验收;没有 ⇒ 全部),所以缺省时
 * 地址里什么都不写;点回缺省那一侧时把参数拿掉,地址保持干净。
 * ⚠️ 换项目时清掉 `artifact=` 由地址构造承担(`router.switchProjectIn` 不带选中态)。
 */
import { useMemo } from "react";
import { DataState, remoteOf } from "@/components/ui/DataState";
import { EmptyState, StatStrip } from "@/components/ui/primitives";
import { Help } from "@/components/ui/Help";
import { EntityInspector } from "@/components/shell/EntityInspector";
import { DeliveryVerdictActions } from "@/components/deliverable/DeliveryVerdictActions";
import { InlineDeliverableBody } from "@/components/deliverable/InlineDeliverableBody";
import { artifactMeta } from "@/lib/entityMeta";
import { paramOf, useAppLocation } from "@/app/router";
import { useArtifacts, useProjectDeliverables, useWorks } from "@/lib/data";
import { deliverableTypeLabel, fmtTime } from "@/lib/vocab";
import {
  DELIVERABLE_STATE_COLOR, DELIVERABLE_STATE_LABEL,
  acceptanceOpen, defaultDeliverablesFilter, deliverableStateOf, deliverablesFilterLabel,
  docNoteOf, filterDeliverables, isDeliverablesView, isInternal,
  type DeliverableFilter,
} from "@/entities/deliverables";
import type { DeliverableRowView, ProjectDeliverablesView } from "@shared/types/platform";

/** 两个视图,顺序即控件顺序。 */
const FILTERS: readonly DeliverableFilter[] = ["awaiting", "all"];

/** 分段入口:交互态住在地址里(见文件头)。 */
export function DeliverablesSection({ projectId }: { projectId: string }) {
  const { loc, setParam } = useAppLocation();
  const rawView = paramOf(loc, "view");
  const view: DeliverableFilter | null = isDeliverablesView(rawView) ? rawView : null;
  const openId = paramOf(loc, "artifact");
  return (
    <DeliverableBoard
      projectId={projectId}
      view={view}
      onView={(v) => setParam("view", v)}
      openId={openId}
      onOpen={(id) => setParam("artifact", id)}
    />
  );
}

export function DeliverableBoard(props: {
  projectId: string;
  /** 地址里的 `?view=`;`null` = 没写,按「有等你验收的就先看它」决定。 */
  view: DeliverableFilter | null;
  /** `null` = 把参数从地址里拿掉(点回了缺省那一侧时地址保持干净)。 */
  onView: (v: DeliverableFilter | null) => void;
  openId: string | null;
  onOpen: (id: string | null) => void;
}) {
  const state = useProjectDeliverables(props.projectId, { pollMs: 5000 });
  const data = state.data;
  const view: DeliverableFilter = props.view ?? (data ? defaultDeliverablesFilter(data) : "awaiting");
  const rows = useMemo(
    () => (data ? filterDeliverables(data.items, view) : []),
    [data, view],
  );
  const opened = data?.items.find((i) => i.artifact.id === props.openId) ?? null;
  // 抽屉的「关系」段要全项目的工件与工作项(实体脊既有判据,这里只喂料)。
  const works = useWorks(props.projectId);
  const artifacts = useArtifacts({ projectId: props.projectId });

  const pickView = (v: DeliverableFilter): void => {
    props.onView(data !== null && v === defaultDeliverablesFilter(data) ? null : v);
  };

  return (
    <div className="ss-page" data-role="deliverables-board">
      {/* 几个数靠右一行(项目名在详情页头,这里不再立页标题);左边一个 `?` ——
          这一段是什么、数从哪来(词汇表 `deliverables.page`,formerly 页头的那个)。 */}
      <div className="flex items-center justify-between gap-2 flex-wrap" style={{ marginBottom: 12 }}>
        <span className="ss-meta">
          交付物 <Help id="deliverables.page" />
        </span>
        {data && <StatStrip items={headlineItems(data)} />}
      </div>

      <div className="flex items-center gap-2" data-role="deliverables-view" style={{ marginBottom: 12 }}>
        {FILTERS.map((f) => (
          <button
            key={f}
            type="button"
            aria-pressed={view === f}
            className="ss-pill"
            data-tone={view === f ? "jade" : "bone"}
            style={{ cursor: "pointer" }}
            onClick={() => pickView(f)}
          >
            {data ? deliverablesFilterLabel(f, data.counts) : f === "awaiting" ? "待你验收" : "全部"}
          </button>
        ))}
      </div>

      {/* 飞书不通:**停住**要说得出来 —— 否则甲方只看到项目不动了。
          「读不到」不在这里出现:那属于下面的四态。 */}
      {data && data.publishRequired && data.feishu.state === "unavailable" && (
        <div className="ss-note" data-role="feishu-down" style={{ marginBottom: 12 }}>
          飞书此刻连不上:{data.feishu.problem ?? "原因未知"}。
          还没放到飞书的文档交付物会先停着,飞书恢复后自动续上,不用人工干预。
        </div>
      )}

      <DataState
        what="交付物"
        state={remoteOf(state.data, state.error, state.loading)}
        unavailable="读不到这个项目的交付物。"
        loadingLabel="交付物加载中…"
      >
        {(d: ProjectDeliverablesView) =>
          rows.length === 0 ? (
            <EmptyState>
              {view === "awaiting"
                ? "没有等你验收的交付物。"
                : "这个项目还没有交付物 —— 组织交出成品时会出现在这里。"}
            </EmptyState>
          ) : (
            <div className="flex flex-col gap-2" data-role="deliverable-list">
              {rows.map((row) => (
                <DeliverableCard
                  key={row.artifact.id}
                  row={row}
                  feishuDown={d.feishu.state === "unavailable"}
                  onOpen={props.onOpen}
                />
              ))}
            </div>
          )
        }
      </DataState>

      {opened !== null && (
        <EntityInspector
          title={opened.artifact.title || opened.artifact.id}
          items={artifactMeta(opened.artifact, { workTitle: opened.workTitle })}
          subject={{ kind: "artifact", artifact: opened.artifact }}
          context={{
            projectId: props.projectId,
            works: { data: works.data, loading: works.loading, error: works.error },
            artifacts: { data: artifacts.data, loading: artifacts.loading, error: artifacts.error },
          }}
          onClose={() => props.onOpen(null)}
        >
          <InlineDeliverableBody artifactId={opened.artifact.id} title={opened.artifact.title} />
        </EntityInspector>
      )}
    </div>
  );
}

/** 页头那几个数:全部读服务端的 `counts`,自己不数。 */
function headlineItems(d: ProjectDeliverablesView) {
  return [
    {
      label: "待你验收",
      value: d.counts.awaitingAcceptance,
      ...(d.counts.awaitingAcceptance > 0 ? { tone: "amber" as const } : {}),
    },
    { label: "共", value: `${d.counts.total} 份` },
    ...(d.counts.unpublished > 0 ? [{ label: "还没放到飞书", value: d.counts.unpublished }] : []),
  ];
}

/** 一份交付物一张卡:状态 · 标题 · 飞书地址 · 验收动作 · 裁决历史。 */
function DeliverableCard(props: {
  row: DeliverableRowView;
  feishuDown: boolean;
  onOpen: (id: string) => void;
}) {
  const { row } = props;
  const st = deliverableStateOf(row.artifact);
  const acceptance = row.artifact.acceptance;
  const closed = acceptance?.projectClosed === true;
  // 已收口的项目上「待你验收」是一句兑现不了的话 —— 如实说「这一版没有被验收过」。
  const label =
    st === null
      ? null
      : closed && st === "awaiting"
        ? "未验收 · 项目已收口"
        : DELIVERABLE_STATE_LABEL[st];
  const note = docNoteOf(row, props.feishuDown ? "unavailable" : "ready");
  // ⚠️ 内部记录(042):留档给质检与作者看,**不交给甲方** —— 它不占验收清单、
  // 不进飞书,页面上标出来就是了。
  const internal = isInternal(row);
  const when = row.delivery ? `交付于 ${fmtTime(row.delivery.deliveredAt)}` : `定稿于 ${fmtTime(row.artifact.createdAt)}`;
  return (
    <div
      className="ss-deliverable"
      data-role="deliverable"
      data-state={st ?? "none"}
      data-superseded={st === "superseded" ? "true" : undefined}
      data-internal={internal ? "true" : undefined}
    >
      <div className="ss-deliverable-head">
        {label !== null && st !== null && (
          <span className="ss-deliverable-state" style={{ color: DELIVERABLE_STATE_COLOR[st] }}>
            {label}
          </span>
        )}
        {internal && (
          <span className="ss-deliverable-state" style={{ color: "var(--text-3)" }}>
            内部记录
          </span>
        )}
        <span className="ss-deliverable-title">{row.artifact.title || row.artifact.id}</span>
        <span className="ss-meta">
          {/* 025 之前的存量交付物没有类型 —— 说「交付物」,不编一个类型出来。 */}
          {row.artifact.deliverableType === null
            ? "交付物"
            : deliverableTypeLabel(row.artifact.deliverableType)}
          {row.workTitle ? ` · ${row.workTitle}` : ""} · {when}
        </span>
      </div>

      <div className="ss-deliverable-actions">
        {row.docs[0] !== undefined && (
          <a
            className="ss-link ss-deliverable-doc"
            href={row.docs[0].url}
            target="_blank"
            rel="noopener noreferrer"
            data-role="feishu-doc-link"
          >
            在飞书打开 ↗
          </a>
        )}
        {note?.kind === "unpublished" && (
          <span className="ss-note" data-role="doc-unpublished">
            {note.feishuDown ? "还没放到飞书(飞书此刻连不上,恢复后自动续上)" : "还没放到飞书"}
          </span>
        )}
        <button
          type="button"
          className="sansheng-button"
          style={{ padding: "2px 10px", fontSize: 11 }}
          onClick={() => props.onOpen(row.artifact.id)}
        >
          查看正文
        </button>
      </div>

      {row.docs.length > 1 && (
        <div className="ss-note">
          另有 {row.docs.length - 1} 份:
          {row.docs.slice(1).map((d) => (
            <a key={d.docToken} className="ss-link" href={d.url} target="_blank" rel="noopener noreferrer">
              {d.sourcePath ?? "飞书文档"}
            </a>
          ))}
        </div>
      )}

      {acceptance !== null && acceptanceOpen(row) && (
        <DeliveryVerdictActions
          artifactId={row.artifact.id}
          title={row.artifact.title}
          acceptance={acceptance}
          compact
        />
      )}

      {row.verdicts.length > 0 && (
        <ul className="ss-deliverable-verdicts" data-role="verdict-history">
          {row.verdicts.map((v) => (
            <li key={`${v.artifactId}:${v.at}`}>
              {v.verdict === "accept" ? "已接受" : "要改"} · {fmtTime(v.at)}
              {v.note ? `:${v.note}` : ":(没写理由)"}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
