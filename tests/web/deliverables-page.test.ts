/**
 * 「交付物」(2026-11-29,041)—— 判据层与页面
 *
 * ── 2026-12-05(领域模型重构批 1):从一级页面变成**项目详情的「交付物」分段** ──
 * 用户原话「项目是有列表的,项目详情展开才会看到各个工件 交付物啥的」。
 * ①「一处看全 / 找得到」的落点随之变为三处:项目列表每一行上的「待验收」徽标、
 * 左栏项目行上的同一个徽标、详情页分段页签上的计数;分段本身照旧是交付物的唯一清单。
 * 旧地址 `#/deliverables?project=X` 由 `app/router.ts` 重定向到这个分段。
 *
 * ── 它盯的是三件事 ──────────────────────────────────────────────
 *
 *   ① **一处看全**:用户原话「让我验收的东西,我都找不到在哪里」⇒ 这一页是交付物的
 *      唯一清单:每份一行,先看「待你验收」,主操作是「在飞书打开」。
 *   ② **状态不许有两种说法**:交付物页与工件序列页共用一份判据
 *      (`entities/deliverables.ts`)—— 同一个状态在两个页面各说各话,用户会以为是两件事。
 *   ③ **飞书文档只给外链,不内嵌**:全站不许出现带 `src=` 的 iframe
 *      (`deliverable-render.test.ts` 钉着);飞书文档在甲方手机上打开,不是嵌进来。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHash } from "@/app/router";
import type { ArtifactView, DeliverableRowView, ProjectDeliverablesView } from "@shared/types/platform";
import {
  acceptanceOpen, defaultDeliverablesFilter, deliverableStateOf, deliverableVerdictOf, deliverablesFilterLabel,
  deliverablesHeadline, docNoteOf, filterDeliverables, isDeliverablesView, isInternal,
} from "@/entities/deliverables";

const WEB_SRC = join(process.cwd(), "web/src");
const source = (rel: string): string =>
  readFileSync(join(WEB_SRC, rel), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

// ── 夹具 ────────────────────────────────────────────────────────

function artifact(over: Partial<ArtifactView> = {}): ArtifactView {
  return {
    id: "art_1", projectId: "p1", kind: "deliverable", status: "accepted",
    title: "《GMSR Q区船长攻略》成稿", bodyPath: "artifacts/art_1.html", bodyBytes: 100,
    commitSha: null, authorAgentId: "wk", authorName: "研究员", createdAt: 1, updatedAt: 2,
    links: [], workId: "wk_1", deliverableType: "html_report", codeService: null,
    acceptance: { handedOver: true, verdict: null, note: null, at: null, projectClosed: false },
    ...over,
  } as ArtifactView;
}

function row(over: Partial<DeliverableRowView> = {}): DeliverableRowView {
  return {
    artifact: artifact(),
    docs: [],
    docRequired: false,
    delivery: null,
    verdicts: [],
    workTitle: null,
    ...over,
  };
}

function view(over: Partial<ProjectDeliverablesView> = {}): ProjectDeliverablesView {
  return {
    projectId: "p1", projectName: "GMSR 攻略", projectStatus: "active",
    publishRequired: true,
    feishu: { state: "ready", checkedAt: 1, problem: null, retryAt: null, userName: "Fuyao" },
    items: [],
    counts: { total: 0, awaitingAcceptance: 0, accepted: 0, rejected: 0, notDelivered: 0, unpublished: 0 },
    folder: null,
    ...over,
  } as ProjectDeliverablesView;
}

// ── ① 一处看全 ──────────────────────────────────────────────────

describe("① 判据层:五个状态各说各的,不混", () => {
  it("等你验收 / 已接受 / 要改 / 未交付 / 已被替代", () => {
    expect(deliverableStateOf(artifact())).toBe("awaiting");
    expect(deliverableStateOf(artifact({
      acceptance: { handedOver: true, verdict: "accept", note: null, at: 2, projectClosed: false },
    }))).toBe("accepted");
    expect(deliverableStateOf(artifact({
      acceptance: { handedOver: true, verdict: "reject", note: "不行", at: 2, projectClosed: false },
    }))).toBe("rejected");
    expect(deliverableStateOf(artifact({
      acceptance: { handedOver: false, verdict: null, note: null, at: null, projectClosed: false },
    }))).toBe("undelivered");
    expect(deliverableStateOf(artifact({ status: "superseded" }))).toBe("superseded");
  });

  it("非交付物 / 没声明类型的存量 ⇒ null(调用方照旧显示工件的定稿状态)", () => {
    expect(deliverableStateOf(artifact({ kind: "evidence", deliverableType: null }))).toBeNull();
  });

  it("⚠️ 已收口的项目上「等你验收」是兑现不了的话 ⇒ 不进待验收清单", () => {
    const closed = row({
      artifact: artifact({
        acceptance: { handedOver: true, verdict: null, note: null, at: null, projectClosed: true },
      }),
    });
    expect(filterDeliverables([closed], "awaiting")).toHaveLength(0);
    expect(filterDeliverables([closed], "all")).toHaveLength(1);
  });

  it("筛选:待你验收 / 全部;缺省看「有等你验收的就先看它」", () => {
    const awaiting = row();
    const accepted = row({
      artifact: artifact({
        id: "art_2",
        acceptance: { handedOver: true, verdict: "accept", note: null, at: 2, projectClosed: false },
      }),
    });
    expect(filterDeliverables([awaiting, accepted], "awaiting")).toHaveLength(1);
    expect(filterDeliverables([awaiting, accepted], "all")).toHaveLength(2);
    expect(defaultDeliverablesFilter(view({ counts: { total: 2, awaitingAcceptance: 1, accepted: 1, rejected: 0, notDelivered: 0, unpublished: 0 } }))).toBe("awaiting");
    expect(defaultDeliverablesFilter(view({ counts: { total: 1, awaitingAcceptance: 0, accepted: 1, rejected: 0, notDelivered: 0, unpublished: 0 } }))).toBe("all");
  });

  it("页头那一句只报服务端算好的数(前端不自己数)", () => {
    const headline = deliverablesHeadline(view({
      counts: { total: 9, awaitingAcceptance: 9, accepted: 0, rejected: 0, notDelivered: 1, unpublished: 0 },
    }).counts);
    expect(headline).toContain("共 9 份");
    expect(headline).toContain("待你验收 9");
  });

  it("视图名两个:待你验收 N / 全部 M", () => {
    const counts = view({ counts: { total: 9, awaitingAcceptance: 4, accepted: 3, rejected: 1, notDelivered: 1, unpublished: 0 } }).counts;
    expect(deliverablesFilterLabel("awaiting", counts)).toBe("待你验收 4");
    expect(deliverablesFilterLabel("all", counts)).toBe("全部 9");
    expect(isDeliverablesView("awaiting")).toBe(true);
    expect(isDeliverablesView("nope")).toBe(false);
  });
});

// ── ② 飞书那一栏:四种事实各说各的 ──────────────────────────────

describe("② 飞书那一栏:「还没放」与「放不上去」不是一件事", () => {
  it("已放到飞书 ⇒ 说「已放到」", () => {
    const note = docNoteOf(row({ docs: [{ host: "feishu", docToken: "d1", url: "u", publishedAt: 1, source: "body", sourcePath: null }] }), "ready");
    expect(note).toEqual({ kind: "published" });
  });

  it("按设置必须放、而还没放 ⇒ 「还没放到飞书」", () => {
    const note = docNoteOf(row({ docRequired: true }), "ready");
    expect(note).toEqual({ kind: "unpublished", feishuDown: false });
  });

  it("飞书此刻不通 ⇒ 明说「放不上去」(**不是**「没发」)", () => {
    const note = docNoteOf(row({ docRequired: true }), "unavailable");
    expect(note).toEqual({ kind: "unpublished", feishuDown: true });
  });

  it("不是文档 / 没开这条要求 ⇒ 整栏不出现(不给一句空话)", () => {
    expect(docNoteOf(row({ docRequired: false }), "ready")).toBeNull();
    // 旧版本也不提醒
    expect(docNoteOf(row({ docRequired: true, artifact: artifact({ status: "superseded" }) }), "ready")).toBeNull();
  });

  it("验收按钮只在「等你验收、且项目没收口」时给", () => {
    expect(acceptanceOpen(row())).toBe(true);
    expect(acceptanceOpen(row({
      artifact: artifact({
        acceptance: { handedOver: true, verdict: null, note: null, at: null, projectClosed: true },
      }),
    }))).toBe(false);
    expect(acceptanceOpen(row({
      artifact: artifact({
        acceptance: { handedOver: true, verdict: "accept", note: null, at: 2, projectClosed: false },
      }),
    }))).toBe(false);
  });

  it("内部记录(042):不算交给甲方 —— 不进「待你验收」那一侧、也不进任何计数", () => {
    const internal = row({
      artifact: artifact({ audience: "internal" }),
    });
    expect(isInternal(internal)).toBe(true);
    expect(isInternal(row())).toBe(false);
    // 「待你验收」那一侧不留内部记录
    expect(filterDeliverables([internal], "awaiting")).toHaveLength(0);
    // 「没声明」不是内部记录(旧行为:按交给甲方处理)
    expect(isInternal(row({ artifact: artifact({ audience: null }) }))).toBe(false);
  });

  it("页头那一句把「内部记录」单列出来(它是事实,不该藏)", () => {
    const counts = {
      total: 1, awaitingAcceptance: 1, accepted: 0, rejected: 0,
      notDelivered: 0, unpublished: 0, internal: 14,
    };
    const headline = deliverablesHeadline(counts);
    expect(headline).toContain("共 1 份");
    expect(headline).toContain("内部记录 14");
  });
});

// ── ③ 页面接线 ──────────────────────────────────────────────────

describe("③ 页面:导航、路由、飞书链接", () => {
  it("「交付物」不再是导航项;「待你验收」的数仍来自服务端(业务经理徽标把各项目的加起来)", () => {
    const s = source("app/Sidebar.tsx");
    expect(s).not.toContain('"deliverables"');
    expect(s).toContain("pendingAcceptance");
    expect(s).toContain("ss-nav-badge");
  });

  it("项目列表每一行上有「待验收」徽标(数来自服务端;找得到,是这一页的本分)", () => {
    const s = source("features/projects/ProjectListPage.tsx");
    // ⚠️ 徽标的条件与它的标记绑在一起 —— 只查 "pendingAcceptance" 会命中别处,
    // 徽标被摘掉也照样绿。
    expect(s).toMatch(/p\.counts\.pendingAcceptance > 0 && \(\s*<Pill tone="amber">待验收 \{p\.counts\.pendingAcceptance\}<\/Pill>/);
  });

  it("⚠️ 详情页的分段页签上有「交付物 · N」(只有待验收非零时),页签是真链接", () => {
    const s = source("features/projects/ProjectDetailPage.tsx");
    // 2026-12-07:页签改用分段控件 `Seg`。角标与「只有非零才给」的条件绑在一起写进 items ——
    // 只查 "awaiting" 会命中别处,角标被摘掉也照样绿。渲染层的行为在 tests/web/ui-floor.test.ts ④。
    expect(s).toMatch(/badge: s === "deliverables" && awaiting > 0 \? awaiting : undefined/);
    expect(s).toContain('hrefOf={(s) => toHash(toProjectSection(projectId, s))}');
    expect(s).toContain("{section === \"deliverables\" && <DeliverablesSection projectId={projectId} />}".replace(/\\"/g, '"'));
  });

  it("旧地址 `#/deliverables` 重定向到这个分段;分段在闭集里、详情外壳接了它", () => {
    const router = source("app/router.ts");
    expect(router).toContain('deliverables: { section: "deliverables"');
    // 它在**分段**的闭集里,不在**路由**的闭集里(两个闭集各管各的)
    const at = router.indexOf("export type Route");
    const routeUnion = router.slice(at, router.indexOf(";", at));
    expect(routeUnion).toContain('"projects"');
    expect(routeUnion).not.toContain('"deliverables"');
    expect(parseHash("#/deliverables?project=p1&view=all")).toEqual({
      route: "projects",
      params: { project: "p1", section: "deliverables", view: "all" },
    });
    expect(parseHash("#/deliverables")).toEqual({ route: "projects", params: { section: "deliverables" } });
  });

  it("地址里带 view 与 artifact(可分享)", () => {
    const s = source("features/deliverables/DeliverableBoard.tsx");
    expect(s).toContain('paramOf(loc, "view")');
    expect(s).toContain('paramOf(loc, "artifact")');
    // 项目是外壳给的 prop(地址里的 `project=`),分段自己不切项目、也就没有「项目变了清选中项」
    expect(s).toContain("export function DeliverablesSection({ projectId }: { projectId: string })");
    expect(s).not.toContain("shouldClearSelection");
    expect(s).not.toMatch(/selectProject\(/);
  });

  it("飞书文档是外链(新标签 + noreferrer),**不是** iframe", () => {
    const s = source("features/deliverables/DeliverableBoard.tsx");
    expect(s).toContain("在飞书打开");
    expect(s).toContain('target="_blank"');
    expect(s).toContain('rel="noopener noreferrer"');
    expect(s).not.toMatch(/<iframe/);
    expect(s).not.toMatch(/\bsrc=/);
  });

  it("验收行(对话页行动区)也带飞书链接 —— 甲方在对话里被问到时不必跳页", () => {
    const s = source("components/deliverable/AcceptancePanel.tsx");
    expect(s).toContain("在飞书打开");
    expect(s).toContain("docUrl");
    expect(s).not.toMatch(/<iframe/);
  });

  it("概览的「待验收」指向这个分段(地址自带项目;不再绕回对话页)", () => {
    const s = source("lib/dashboard.ts");
    expect(s).toContain('toProjectSection(facts.projectId, "deliverables")');
    expect(s).not.toContain('route: "deliverables"');
  });

  it("左栏项目行上有「待验收」徽标(此前只影响分组、不出徽标)", () => {
    const s = source("components/shell/HistoryRail.tsx");
    // ⚠️ 判据要够锋利:只查 "pendingAcceptance" 会命中分组那一处(它本来就读这一列),
    // 徽标被摘掉也照样绿 —— **徽标的条件与它的标记要绑在一起**才咬得住。
    expect(s).toContain('data-role="acceptance-badge"');
    expect(s).toContain("pendingAcceptance > 0 && (");
    expect(s).toContain("待验收");
  });

  it("页面上把内部记录标出来(甲方看得见它是留档,不是漏给他)", () => {
    const s = source("features/deliverables/DeliverableBoard.tsx");
    // ⚠️ 判据要**绑定**:只查「内部记录」这几个字不够 —— 把它写死在一个永远不渲染的
    // 分支里,那一行照样在。所以钉的是「这个标记由 internal 这个判断驱动」。
    expect(s).toContain("{internal && (");
    expect(s).toContain("data-internal");
    expect(s).toContain("内部记录");
  });

  it("⚠️ 对话面不许出现角色名(甲方只与「三生」说话)", () => {
    const s = source("features/deliverables/DeliverableBoard.tsx");
    for (const name of ["业务经理", "项目经理", "研究员", "工程师", "质检"]) {
      expect(s.includes(name), `交付物页是甲方看的界面,不该出现「${name}」`).toBe(false);
    }
  });
});

// ── ④ 裁决态那一行:一份判据,两页同调(2026-12-07 评审补)────────────────
//
// 评审实测(已收口的真机库副本):「交付物」页写「未验收 · 项目已结项」、不给按钮;
// 「工件」页对**同一份东西**写「待你验收」并给「验收」,点开是「接受 / 要改」的表单 ——
// 而服务端计数是 0、点了必回 409。根因:两页只共用了 `deliverableStateOf`(它不看
// `projectClosed`),「给不给按钮」各写各的。⇒ 那一行说什么 / 什么颜色 / 能不能表态收成一份。

describe("④ 裁决态那一行:说什么 / 什么颜色 / 能不能表态,只有一份判据", () => {
  const closedAwaiting = artifact({
    acceptance: { handedOver: true, verdict: null, note: null, at: null, projectClosed: true },
  });

  it("已收口 + 没验收 ⇒ 如实说「未验收 · 项目已结项」、中性色、不能表态(不是「待你验收」)", () => {
    const v = deliverableVerdictOf(closedAwaiting);
    expect(v).not.toBeNull();
    expect(v!.label).toBe("未验收 · 项目已结项");
    expect(v!.color).toBe("var(--text-3)");
    expect(v!.open, "验收接口在收口项目上一律 409 ⇒ 入口必须是关的").toBe(false);
  });

  it("没收口 + 没验收 ⇒ 「待你验收」、品牌色、能表态", () => {
    const v = deliverableVerdictOf(artifact());
    expect(v).toEqual({
      state: "awaiting", label: "待你验收", color: "var(--status-wait-acceptance)", open: true,
    });
  });

  it("已接受 / 要改 / 未交付 / 已被替代 ⇒ 照旧,且都不能表态", () => {
    const accepted = deliverableVerdictOf(artifact({
      acceptance: { handedOver: true, verdict: "accept", note: null, at: 2, projectClosed: false },
    }));
    expect(accepted?.label).toBe("已接受");
    expect(accepted?.open).toBe(false);
    const rejected = deliverableVerdictOf(artifact({
      acceptance: { handedOver: true, verdict: "reject", note: "不行", at: 2, projectClosed: false },
    }));
    expect(rejected?.label).toBe("要改");
    expect(rejected?.open).toBe(false);
    const undelivered = deliverableVerdictOf(artifact({
      acceptance: { handedOver: false, verdict: null, note: null, at: null, projectClosed: false },
    }));
    expect(undelivered?.label).toBe("未交付");
    expect(undelivered?.open).toBe(false);
    expect(deliverableVerdictOf(artifact({ status: "superseded" }))?.label).toBe("已被替代");
  });

  it("非交付物 / 没声明类型的存量 ⇒ null(调用方照旧显示工件的定稿状态)", () => {
    expect(deliverableVerdictOf(artifact({ kind: "evidence", deliverableType: null }))).toBeNull();
  });

  it("⚠️ 接线:两页都调这一份;「工件」页的「验收」入口读的是 open,不是标签字面量", () => {
    const flow = source("features/artifacts/ArtifactFlow.tsx");
    const board = source("features/deliverables/DeliverableBoard.tsx");
    expect(flow).toContain("deliverableVerdictOf(a)");
    expect(board).toContain("deliverableVerdictOf(row.artifact)");
    // 「验收」入口与展开态都由 open 驱动(此前是 `verdict?.label === "待你验收"` —— 已收口项目照旧给按钮)。
    expect(flow).toContain("accepting = acceptingId === a.id && verdict !== null && verdict.open;");
    expect(flow).toContain("verdict !== null && verdict.open && (");
    expect(flow).not.toContain('label === "待你验收"');
    // 那句话只许有一处定义(判据层):页面里再写一遍就是第二份说法。
    expect(flow).not.toContain("未验收 · 项目已结项");
    expect(board).not.toContain("未验收 · 项目已结项");
    expect(source("entities/deliverables.ts")).toContain('label: "未验收 · 项目已结项"');
    // 颜色也读这一份(已收口那一档不是「等你做的事」,不该用等验收的品牌色)。
    expect(board).toContain('verdict?.color ?? "var(--text-3)"');
  });

  it("⚠️ 工作项面板里那枚裁决标签(同一个状态的第三处)也读这一份", () => {
    const works = source("features/works/WorksSection.tsx");
    expect(works).toContain("deliverableVerdictOf(a)");
    // 已收口 ⇒ 不说「等你验收」,给的是中性标签(标签文字来自判据层,这里不另写一遍)。
    expect(works).toContain("closedAwaiting ? (");
    expect(works).toContain("{closedVerdict}");
    expect(works).not.toContain("未验收 · 项目已结项");
    // 「等你验收」那一支必须排在 closedAwaiting 之后(否则已收口的项目照旧说「等你验收」)。
    expect(works.indexOf("closedAwaiting ? (")).toBeLessThan(works.indexOf('"待你验收" : "未交付"'));
  });
});
