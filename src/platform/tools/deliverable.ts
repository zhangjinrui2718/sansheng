/**
 * 交付物放到飞书(041,2026-11-29):`deliverable_publish`
 * (能力 `deliverable.publish`,只给项目经理)
 *
 * ── 为什么是工具而不是约定 ────────────────────────────────────────
 *
 * 用户裁决:「交付物一定是要飞书文档,不要单独放在本地了,我在手机上也能看到……
 * 我想项目经理来操作」。项目经理的 ceiling 里没有 `code.*` —— 它跑不了 `lark-cli`。
 * 所以「他操作」的机械形态是:他调这一个工具,平台替他发、读回核对、把地址记账。
 * 「发出去」于是是一行事实(`deliverable_publications`),不是说过就忘的一句话;
 * 交付那一环读的正是那行事实(没放到飞书的文档交付物不交付)。
 *
 * ── 发的是什么 ──────────────────────────────────────────────────
 *
 *   · 缺省发**交付物自己的正文**(`html_report` ⇒ 项目仓里那份 `.html`);
 *   · `file` 发**项目仓里的一份 Markdown 成稿** —— 正文只是一页导读、真正的成稿
 *     是单独的文件时用它(真机:GMSR 攻略的成稿是 `docs/GMSR-Q-Corsair-Guide.md`,
 *     516 KB,而交付物正文只是一页交付说明)。路径限定在项目根之内、只认 `.md`。
 *
 * 一份交付物可以对应多份文档(比如一份长成稿按章节分开发);**同一份内容**不重复发。
 *
 * ⚠️ 「这份该不该发」的判据不在工具里,在规则(`dispatcher.ts` 的 `publish_deliverables`)。
 * 这里只做**状态冲突**的拒收(没定稿 / 不是文档 / 同一份内容已经发过)。
 */
import { Type } from "@sinclair/typebox";
import { getArtifact } from "../storage/repo/artifacts.js";
import { getProjectRow } from "../storage/repo/projects.js";
import {
  getProjectDocFolder, insertDeliverablePublication, listDeliverablePublications,
  needsFeishuDoc, upsertProjectDocFolder,
  type PublicationSource,
} from "../storage/repo/deliverablePublications.js";
import { isInfraFailure, type FeishuFailure, type PublishResult } from "../feishu/port.js";
import { readArtifactBody, workspaceAccess, WORKSPACE_ASSEMBLY_PROBLEM } from "./artifactBody.js";
import { fail, ok, readString, requireProject, type PlatformTool, type ToolResult } from "./types.js";

/** 一份文档的内容上限(飞书导入服务对大文件有自己的限制,这里先挡住明显离谱的)。 */
export const MAX_PUBLISH_BYTES = 20 * 1024 * 1024;

const ASSEMBLY_PROBLEM =
  "本次装配没有接上**飞书文档端口**(`ToolRunContext.feishuDocs`),所以平台不能替你把交付物放到飞书。" +
  "这是**装配错误**,不是你的参数问题 —— 请用 `blocker_open` 登记成阻塞让平台修,不要反复重试同一次调用。";

type SourceFile = { readonly ok: true; readonly path: string } | { readonly ok: false; readonly result: ToolResult };

/**
 * `file` 参数的形状校验:项目根之内的相对路径、只认 `.md`。
 * 真正的包含性校验(符号链接也算)由 `WorkspacePort.read` 做 —— 这里只挡住
 * 「一看就不对」的,好让拒绝话说得具体。
 */
export function readSourceFileArg(raw: string): SourceFile {
  const p = raw.trim();
  if (p === "" || p.includes("\0") || p.startsWith("/") || p.startsWith("~") || /^[A-Za-z]:[\\/]/.test(p)) {
    return {
      ok: false,
      result: fail("invalid_args", `file 要是项目仓里的**相对路径**(例如 docs/GMSR-Q-Corsair-Guide.md),不是绝对路径:${raw}`),
    };
  }
  const segments = p.split(/[\\/]/);
  if (segments.some((s) => s === "..")) {
    return { ok: false, result: fail("invalid_args", `file 不能含「..」—— 只能发项目仓之内的文件:${raw}`) };
  }
  if (!/\.md$/i.test(p)) {
    return { ok: false, result: fail("invalid_args", `file 只认 Markdown 成稿(.md):${raw} —— HTML 交付物不用给 file,直接发正文`) };
  }
  return { ok: true, path: segments.filter((s) => s !== "" && s !== ".").join("/") };
}

/** 文件夹名:项目名里的路径分隔符换成下划线,限长。 */
export function folderNameOf(projectName: string): string {
  const name = projectName.replace(/[\\/]/g, "_").replace(/\s+/g, " ").trim();
  const chars = Array.from(name === "" ? "未命名项目" : name);
  return chars.length > 100 ? `${chars.slice(0, 100).join("")}…` : chars.join("");
}

const deliverablePublish: PlatformTool = {
  name: "deliverable_publish",
  capability: "deliverable.publish",
  description:
    "把一份**已定稿**的文档交付物放到飞书,变成甲方在手机上也能打开的飞书文档。" +
    "平台替你导入、读回核对是否完整、再把地址记账 —— 没放到飞书的文档交付物不会被交付给甲方。" +
    "正文只是一页导读、真正的成稿是项目仓里单独的 Markdown 文件时,用 file 指向那份成稿。" +
    "⚠️ 这是平台保证的一环:文档交付物定稿之后,这一步是必经的。",
  parameters: Type.Object({
    artifactId: Type.String({
      description: "要放到飞书的那条交付物工件的 id(必须是 deliverable、status=accepted、类型 html_report)",
    }),
    file: Type.Optional(Type.String({
      description: "项目仓里一份 Markdown 成稿的相对路径(如 docs/GMSR-Q-Corsair-Guide.md)。不给就发交付物自己的正文",
    })),
    retryIncomplete: Type.Optional(Type.Boolean({
      description: "上一次导入不完整、已经改过之后重发。同样的内容默认会被拦下,免得堆出一堆不完整的文档",
    })),
  }),
  async run(args, ctx): Promise<ToolResult> {
    const proj = requireProject(ctx, "deliverable_publish");
    if (!proj.ok) return proj.result;
    const port = ctx.feishuDocs;
    if (port === undefined) return fail("internal", ASSEMBLY_PROBLEM);

    const id = readString(args, "artifactId");
    if (id === undefined) return fail("invalid_args", "缺少必填参数 artifactId");
    // ⚠️ 项目隔离与 `board_read` 同一道门:别的项目的工件对调用者来说与「没有」长得一样。
    const a = getArtifact(ctx.db, id);
    if (a === null || a.projectId !== proj.project.id) {
      return fail("not_found", `找不到属于你所在项目的交付物 ${id}(可能已被清理,或 id 属于别的项目)`);
    }
    if (a.kind !== "deliverable") {
      return fail("invalid_args", `${id} 是一条 ${a.kind},不是交付物 —— 这个工具只发交付物(kind=deliverable)`);
    }
    if (!needsFeishuDoc(a)) {
      return fail(
        "invalid_args",
        a.deliverableType === "code_service"
          ? `${id} 是代码服务 —— 它的主体是仓库坐标,不是文档,不放飞书(直接交给业务经理交付即可)`
          : `${id} 没有声明交付物类型(025 之前的存量)—— 平台不替存量补类型;需要放飞书就重新写一份带类型的定稿`,
      );
    }
    if (a.status !== "accepted") {
      return fail(
        "conflict",
        `${id} 还没定稿(status=${a.status})—— 放到飞书的是**定稿**:先用 board_write 写出 status=accepted 的那一份,再发它`,
      );
    }

    // ── 发什么:交付物正文,或项目仓里的一份 Markdown 成稿 ───────────
    const fileRaw = readString(args, "file");
    let source: PublicationSource = "body";
    let sourcePath: string | null = null;
    let content: string;
    let sha: string;
    const access = workspaceAccess(ctx);
    if (fileRaw !== undefined) {
      const f = readSourceFileArg(fileRaw);
      if (!f.ok) return f.result;
      if (access === null) return fail("internal", WORKSPACE_ASSEMBLY_PROBLEM);
      const r = access.workspace.read({ root: access.projectRoot, path: f.path });
      if (!r.ok) {
        return fail("not_found", `读不到项目仓里的 ${f.path}:${r.problem} —— 先 board_read 看成稿到底落在哪(路径以工作项证据里写的为准)`);
      }
      source = "file";
      sourcePath = f.path;
      content = r.value;
      sha = access.workspace.sha256(content);
    } else {
      if (access === null) return fail("internal", WORKSPACE_ASSEMBLY_PROBLEM);
      const r = readArtifactBody(access, a.bodyPath);
      if (!r.ok) {
        return fail(
          "conflict",
          `读不到这份交付物的正文(落点 ${a.bodyPath}):${r.problem} —— 这是「读不到」不是「空的」;` +
            "处置:到项目页的「文件系统」段对账,或用 file 指向项目仓里的成稿",
        );
      }
      content = r.value;
      sha = a.bodySha256;
    }
    if (Buffer.byteLength(content, "utf8") > MAX_PUBLISH_BYTES) {
      return fail("invalid_args", `这份内容超过 ${MAX_PUBLISH_BYTES / 1024 / 1024} MB,飞书导不进去 —— 按章节拆成几份,分别用 file 发`);
    }

    // ── 同一份内容不重复发 ────────────────────────────────────────
    const prior = listDeliverablePublications(ctx.db, proj.project.id).filter(
      (p) => p.artifactId === a.id && p.source === source && p.sourcePath === sourcePath && p.sourceSha256 === sha,
    );
    const done = prior.find((p) => p.status === "ok");
    if (done !== undefined) {
      return ok(
        `这份内容已经在飞书了,不重复发:${done.url}\n(「${a.title}」· ${new Date(done.publishedAt).toISOString()} 发的)` +
          (prior.length > 1 ? `\n这一份交付物一共发了 ${new Set(prior.filter((p) => p.status === "ok").map((p) => p.docToken)).size} 份文档。` : ""),
        { artifactId: a.id, url: done.url, docToken: done.docToken, reused: true },
      );
    }
    const broken = prior.find((p) => p.status === "incomplete");
    if (broken !== undefined && args["retryIncomplete"] !== true) {
      return fail(
        "conflict",
        `这一份内容上一次导入**不完整**,平台不再拿同样的内容重发(免得堆出一堆残缺的文档)。` +
          `那一份在:${broken.url}(标题带「(导入不完整)」)。\n处置:按提示改过之后带 retryIncomplete:true 重发;` +
          `或换一份 file(比如按章节拆开的小文件)`,
      );
    }

    // ── 文件夹:三生交付物 / <项目名>/ ────────────────────────────
    const root = await port.ensureRootFolder();
    if (!root.ok) return portFailure(root);
    let folder = getProjectDocFolder(ctx.db, proj.project.id);
    if (folder === null) {
      const projectName = getProjectRow(ctx.db, proj.project.id)?.name ?? proj.project.id;
      const made = await port.createFolder({ name: folderNameOf(projectName), parentToken: root.value });
      if (!made.ok) return portFailure(made);
      folder = {
        projectId: proj.project.id, host: port.host, folderToken: made.value.folderToken,
        url: made.value.url, createdAt: ctx.now(),
      };
      upsertProjectDocFolder(ctx.db, folder);
    }

    // ── 发 + 读回核对 ─────────────────────────────────────────────
    const r: PublishResult = await port.publish({
      title: a.title, content, ext: source === "file" ? "md" : "html", folderToken: folder.folderToken,
    });
    if (!r.ok && r.kind === "incomplete") {
      insertDeliverablePublication(ctx.db, {
        projectId: proj.project.id, artifactId: a.id, host: port.host,
        docToken: r.doc.docToken, url: r.doc.url, status: "incomplete",
        source, sourcePath, sourceSha256: sha, publishedBy: ctx.agent.id, publishedAt: ctx.now(),
      });
      return fail(
        "conflict",
        `导入不完整 —— 这份**不算**「已放到飞书」。${r.reason}\n那一份在:${r.doc.url}\n处置:${r.hint}`,
        ["file", "retryIncomplete"],
      );
    }
    if (!r.ok) return portFailure(r);

    insertDeliverablePublication(ctx.db, {
      projectId: proj.project.id, artifactId: a.id, host: port.host,
      docToken: r.doc.docToken, url: r.doc.url, status: "ok",
      source, sourcePath, sourceSha256: sha, publishedBy: ctx.agent.id, publishedAt: ctx.now(),
    });
    return ok(
      `已放到飞书:「${a.title}」\n地址:${r.doc.url}\n` +
        (r.doc.notes.length > 0 ? `${r.doc.notes.map((n) => `· ${n}`).join("\n")}\n` : "") +
        `平台读回核对过:文档是完整的。\n` +
        `发的是:${source === "file" ? `项目仓里的成稿 ${sourcePath}` : "交付物自己的正文"}。\n` +
        `接下来由业务经理交付给甲方(带着这个地址),你不用催;还有别的没发的就继续发。`,
      { artifactId: a.id, url: r.doc.url, docToken: r.doc.docToken, source, sourcePath },
    );
  },
};

/** 端口级失败翻成工具结果。基础设施类(没装 / 没登录 / 断网 / 限流 / 超时)由端口自己标记了不通。 */
function portFailure(r: FeishuFailure): ToolResult {
  const infra = isInfraFailure(r.kind);
  return fail(
    r.kind === "invalid" ? "invalid_args" : "conflict",
    `没放到飞书:${r.reason}` +
      (infra
        ? "\n平台已暂停「放到飞书」这一步,飞书恢复后会自动接着发、并再叫你 —— **不要反复重试**。" +
          "请用 blocker_open(severity: high)登记这一条,业务经理会告诉甲方。"
        : ""),
  );
}

export const DELIVERABLE_PUBLISH_TOOLS: readonly PlatformTool[] = [deliverablePublish];
