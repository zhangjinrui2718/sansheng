/**
 * BC3 工具:board_list / board_read / board_write
 *
 * ── 这里为什么还需要一次 kind 校验 ────────────────────────────────
 *
 * 派发器会执行 `WriteKindGate`(「这个**角色**能不能写这种 kind」),那是对的,
 * 但它是**角色相关**的判定。工具自身还要做一次**闭集校验**(「这个 kind 存在吗」)
 * —— 两者的失败语义不同:
 *
 *   不存在的 kind      → 模型把参数名记错了,要回灌合法值全集
 *   存在但本角色不能写  → 模型越权,要回灌**该角色**的合法值
 *
 * 合成一个检查会让错误信息失去区分度,而模型的下一步动作恰恰取决于这个区分。
 */
import { Type } from "@sinclair/typebox";
import {
  insertArtifact, getArtifact, listArtifacts, setArtifactStatus,
  addArtifactLink, listLinks, listBackLinks, countArtifactsByKind,
  ARTIFACT_STATUSES, ARTIFACT_LINK_RELS, DELIVERABLE_TYPES, DELIVERABLE_AUDIENCES,
  isArtifactStatus, isArtifactLinkRel, isDeliverableType, isDeliverableAudience,
  validateDeliverableBody,
  type ArtifactStatus, type ArtifactLinkRel, type DeliverableType, type DeliverableAudience,
} from "../storage/repo/artifacts.js";
import { isArtifactKind, ARTIFACT_KINDS, type ArtifactKind } from "../identity/role.js";
import { latestReviewVerdict } from "../storage/repo/reviewVerdicts.js";
import { latestDeliveryVerdict } from "../storage/repo/deliveryVerdicts.js";
import { needsFeishuDoc, okDocsOfArtifact, publicationsByArtifact } from "../storage/repo/deliverablePublications.js";
import { CODE_SERVICE_REQUIRED_META, type CodeServiceFacts } from "../codeservice/port.js";
import { getWork } from "../storage/repo/works.js";
import {
  WORKSPACE_ASSEMBLY_PROBLEM, artifactBodyPath, readArtifactBody, workspaceAccess,
  writeArtifactBody,
} from "./artifactBody.js";
import {
  fail, ok, requireString, requireProject, readString, readStringArray,
  type PlatformTool, type ToolRunContext, type ToolResult,
} from "./types.js";

/** 工具输出里回显的落点(与真正用的那个算式同源,不是第二份拼法)。 */
function artifactPathForEcho(id: string, title: string, type: DeliverableType | null): string {
  return artifactBodyPath({ id, title, deliverableType: type });
}

const boardList: PlatformTool = {
  name: "board_list",
  capability: "blackboard.read",
  description:
    "列项目黑板上的工件(decision / evidence / hypothesis / note / 各类简报)。**这是你了解「别人已经做了什么」的主要途径** —— 同项目里其他人的产出都在这里。作用域是项目,不是当前对话。要问「某条工作项产出了什么」就传 workId。",
  parameters: Type.Object({
    projectId: Type.Optional(Type.String({ description: "缺省 = 当前项目" })),
    kind: Type.Optional(Type.String({ description: ARTIFACT_KINDS.join(" | ") })),
    status: Type.Optional(Type.String({ description: ARTIFACT_STATUSES.join(" | ") })),
    authorAgentId: Type.Optional(Type.String()),
    workId: Type.Optional(
      Type.String({
        description: "只要这条工作项产出的工件(产出边,见 board_write 的 workId)",
      }),
    ),
    limit: Type.Optional(Type.Number()),
  }),
  run(args, ctx): ToolResult {
    const proj = requireProject(ctx, "board_list");
    if (!proj.ok) return proj.result;
    const pid = readString(args, "projectId") ?? proj.project.id;
    // **跨项目写要拦**。首跑真机实测:模型对着一个可选参数**自己猜了一个
    // projectId**,撞上 project_id 外键,报出来的却是一句裸的
    // "FOREIGN KEY constraint failed" —— 既没说哪条外键,也没说猜错了。
    //
    // 一次会话属于一个项目(ctx.project),往别的项目写几乎总是错的:
    // 要么是猜的(本例),要么是拿错了 id。真需要跨项目时那该是另一个会话。
    if (pid !== proj.project.id) {
      // 拒绝而不是「查一下你够不够格」:一次会话属于一个项目,往别的项目写
      // 几乎总是拿错了 id。真需要跨项目时那该是另一个会话 —— 让这条约束
      // 简单到不需要解释,比给它开一个需要判断的例外更安全。
      return fail(
        "denied",
        `本次会话属于项目 ${proj.project.id},不能往 ${pid} 写。` +
          `要写当前项目就别传 projectId(它是可选的,缺省即当前项目)。`,
      );
    }
    const kind = readString(args, "kind");
    if (kind !== undefined && !isArtifactKind(kind)) {
      return fail("invalid_args", `未知工件 kind「${kind}」`, ARTIFACT_KINDS);
    }
    const status = readString(args, "status");
    if (status !== undefined && !isArtifactStatus(status)) {
      return fail("invalid_args", `未知工件状态「${status}」`, ARTIFACT_STATUSES);
    }
    const rows = listArtifacts(ctx.db, pid, {
      ...(kind !== undefined ? { kind: kind as ArtifactKind } : {}),
      ...(status !== undefined ? { status: status as ArtifactStatus } : {}),
      ...(readString(args, "authorAgentId") !== undefined
        ? { authorAgentId: readString(args, "authorAgentId")! }
        : {}),
      ...(readString(args, "workId") !== undefined
        ? { workId: readString(args, "workId")! }
        : {}),
      ...(typeof args["limit"] === "number" ? { limit: args["limit"] } : {}),
    });
    if (rows.length === 0) return ok(`项目 ${pid} 的黑板上没有匹配的工件`);

    const counts = countArtifactsByKind(ctx.db, pid);
    const summary = Object.entries(counts).map(([k, n]) => `${k}:${n}`).join(" · ");
    // 交付物那条行**额外标出类型** —— 甲方的技术方案与一份代码仓库在 kind 上
// 完全一样,`board_read` 之前拿不到区分(读 `body` 开头是不是 `<html` 是猜测)。
//
// 041:已放到飞书的交付物**额外标出地址** —— 业务经理交付时要把它原样给甲方,
// 而他了解「有什么交付物」的主要途径就是这一张清单(一次查全,不逐条问)。
const docUrls = new Map<string, string>();
for (const [artifactId, pubs] of publicationsByArtifact(ctx.db, pid)) {
  const first = pubs.find((p) => p.status === "ok");
  if (first !== undefined) docUrls.set(artifactId, first.url);
}
const lines = rows.map((a) =>
      `[${a.status}] ${a.kind} ${a.id} · ${a.title}(作者 ${a.authorAgentId}` +
      `${a.deliverableType !== null ? ` · 类型:${a.deliverableType}` : ""}` +
      `${docUrls.has(a.id) ? ` · 飞书:${docUrls.get(a.id)}` : ""})`,
    );
    return ok(
      `项目 ${pid} 工件共 ${Object.values(counts).reduce((x, y) => x + y, 0)} 条(${summary})\n` +
        `显示 ${rows.length} 条:\n${lines.join("\n")}\n\n要读正文用 board_read 传 id。`,
    );
  },
};

const boardRead: PlatformTool = {
  name: "board_read",
  capability: "blackboard.read",
  description:
    "按 id 读一条工件的完整正文。**写结论前先读同题的已有结论** —— 复述别人的结论远好过凭空再写一份。",
  parameters: Type.Object({ artifactId: Type.String() }),
  run(args, ctx): ToolResult {
    const id = requireString(args, "artifactId");
    if (!id.ok) return id.result;
    const a = getArtifact(ctx.db, id.value);
    // ⚠️ **项目隔离(2026-11-28)**:`artifactId` 是「地址」,而地址可能是别的项目的 ——
    // 与 `knowledge_read` 同一道门:不属于调用者所在项目的工件,对调用者来说与「没有」
    // 长得一样(不暴露存在性)。此前这里只按 id 取行,项目 A 的甲方原文(写成工件之后)
    // 项目 B 的角色读得到 —— 那是跨项目可见性门上的一个洞(语料那扇门 2026-11-14 关了,
    // 这扇一直没关)。没挂项目的对话(`ctx.project === null`)拿不到 `blackboard.read`,这里是纵深防御。
    if (a === null || ctx.project === null || a.projectId !== ctx.project.id) {
      return fail("not_found", `找不到属于你所在项目的工件 ${id.value}(可能已被清理,或 id 属于别的项目)`);
    }
    const out = listLinks(ctx.db, id.value);
    const inb = listBackLinks(ctx.db, id.value);
    // ── 正文**现读**(设计 §4.3)─────────────────────────────────────
    //
    // 库里的 `body_path` 只是**落点**:文件被删、被移走、被回滚之后它照样在。
    // 所以这里必须真去盘上读,而且**读不到要如实说读不到** ——
    // 回一句空正文等于把「这一页丢了」说成「这条工件本来就是空的」,
    // 而空白看起来像「平台坏了」(与 `runtime: "unavailable"` 同一条纪律)。
    const access = workspaceAccess(ctx);
    const body = (() => {
      if (access === null) return { ok: false as const, problem: WORKSPACE_ASSEMBLY_PROBLEM };
      const r = readArtifactBody(access, a.bodyPath);
      return r.ok ? { ok: true as const, value: r.value } : { ok: false as const, problem: r.problem };
    })();
    return ok(
      [
        `# ${a.title}`,
        `- id:${a.id}`,
        `- kind:${a.kind} · status:${a.status}`,
        ...(a.kind === "deliverable"
          ? [`- 交付物类型:${a.deliverableType ?? "(存量 · 未声明类型,正文按 markdown 读)"}`]
          : []),
        // 041:放到飞书的地址(只认 ok 的);该放而没放的也如实说 —— 业务经理据此
        // 知道「这份还不能交付」,而不是去催一个不存在的地址。
        ...(a.kind === "deliverable"
          ? (() => {
              const docs = okDocsOfArtifact(ctx.db, a.id);
              if (docs.length > 0) return [`- 飞书文档:${docs.map((d) => d.url).join(" ; ")}`];
              return needsFeishuDoc(a) ? ["- 飞书文档:(还没放到飞书)"] : [];
            })()
          : []),
        `- 项目:${a.projectId}`,
        `- 作者:${a.authorAgentId}`,
        `- 创建:${new Date(a.createdAt).toISOString()}`,
        `- 正文落点:${a.bodyPath}(${a.bodyBytes} 字节 · sha256 ${a.bodySha256.slice(0, 12)}…)`,
        ...(a.commitSha !== null ? [`- 引入提交:${a.commitSha}`] : ["- 引入提交:(还未提交)"]),
        ...(a.workId !== null ? [`- 产出工作项:${a.workId}`] : []),
        ...(out.length > 0 ? [`- 指向:${out.join(", ")}`] : []),
        ...(inb.length > 0 ? [`- 被指向:${inb.join(", ")}`] : []),
        ...(a.metadataJson !== null ? [`- metadata:${a.metadataJson}`] : []),
        "",
        body.ok
          ? body.value
          : `⚠️ **读不到正文**(落点 ${a.bodyPath}):${body.problem}\n` +
            `这是「读不到」,不是「正文是空的」—— 索引在、内容不在。` +
            `处置:到项目页的「文件系统」段对账(索引有、盘上无 = missing),` +
            `或用 \`?at=<引入提交>\` 去读历史版本。`,
      ].join("\n"),
    );
  },
};

/**
 * 核对一份 `code_service` 交付物的坐标,并把它**翻译成平台读到的事实**。
 *
 * 返回的 `metadata` 是「模型给的键 ∪ 平台核实到的键」,而**重叠的键以平台为准**:
 *   · `repoPath`    → 解析 + 包含性校验之后的绝对路径(realpath)
 *   · `servicePath` → 服务目录(仓库内相对路径)= **交付物的边界与构建上下文**
 *   · `branch`      → 已确认存在于 `refs/heads/`
 *   · `headCommit`  → 40 位全 sha(模型给短 sha 也接受,存进去的是全的)
 *   · 另补 `repoName` / `headSubject` / `deliverableCommit` / `deliverableSubject` /
 *     `commitCount` / `dockerfile` / `files` / `ignoredFiles` / `verifiedAt`
 *
 * 模型自己给的其它键(比如 `image` / `env` / 部署备注)**原样保留** ——
 * 平台只覆盖它能核实的那几个,不替模型删它说过的话。
 */
function verifyCodeService(
  ctx: ToolRunContext,
  rawMetadata: unknown,
): { ok: true; metadata: Record<string, unknown> } | { ok: false; result: ToolResult } {
  const md: Record<string, unknown> =
    rawMetadata !== null && typeof rawMetadata === "object" && !Array.isArray(rawMetadata)
      ? { ...(rawMetadata as Record<string, unknown>) }
      : {};

  // ① 坐标键必须齐。缺哪个**点名**哪个(8-F:拒绝必须让模型能据此自纠)。
  const missing = CODE_SERVICE_REQUIRED_META.filter((k) => {
    const v = md[k];
    if (v === undefined || v === null) return true;
    return typeof v === "string" && v.trim() === "";
  });
  if (missing.length > 0) {
    return {
      ok: false,
      result: fail(
        "invalid_args",
        `\`code_service\` 交付物的 metadata 缺这几项:${missing.join(" / ")}。` +
          `一份代码服务必须把坐标写清楚 —— 甲方靠它找到仓库、构建镜像、跑起来:\n` +
          "  · `repoPath`    **项目根**在磁盘上的绝对路径(项目根就是仓库根)\n" +
          "  · `servicePath` 服务目录(仓库内相对路径,如 `services/billing`)—— " +
          "交付物的**边界**与 `docker build` 的构建上下文\n" +
          "  · `branch`      分支名(HEAD 必须是它的顶端)\n" +
          "  · `headCommit`  这次交付的提交 sha(在仓库里跑 \`git rev-parse HEAD\`)\n" +
          "  · `service`     服务名(镜像名 / 容器名,例如 `billing-api`)\n" +
          "  · `port`        容器暴露的端口(数字)\n" +
          "平台会**当场去盘上核对**这几项(服务目录在仓库内 / 是目录 / " +
          "服务目录内有 Dockerfile / 服务目录里已有被提交的文件),核对不过这条交付物写不进去。",
        [...CODE_SERVICE_REQUIRED_META],
      ),
    };
  }

  const port = md["port"];
  if (typeof port !== "number" || !Number.isInteger(port) || port <= 0 || port > 65535) {
    return {
      ok: false,
      result: fail(
        "invalid_args",
        `\`port\` 必须是 1–65535 的整数(收到 ${JSON.stringify(md["port"])})。` +
          "它是容器暴露的端口,甲方 `docker run -p` 要用它。",
      ),
    };
  }

  // ② 没有核对面 = 装配错误。**拒绝,不放行** —— 见上面那段注释。
  const svc = ctx.codeService;
  if (svc === undefined) {
    return {
      ok: false,
      result: fail(
        "internal",
        "本次装配没有接上**代码服务核对面**(`codeService` 端口),所以平台无法核对这份 " +
          "`code_service` 的仓库坐标。这是**装配错误**,不是你的参数问题 —— " +
          "在修好之前不要把交付物写成 `code_service`:若你手上只有信息,写成 " +
          "`html_report`;若确实交了一个仓库,请把这件事登记成阻塞(`blocker_open`)让平台修。",
      ),
    };
  }

  // ③ 去盘上读事实。**`servicePath` 一起交过去** —— 交付物的边界由它定义,
  //    少了它核对得再细也只是在核对「某个仓库」(设计 §3.2a)。
  const inspected = svc.inspect({
    repoPath: String(md["repoPath"]),
    servicePath: String(md["servicePath"]),
    branch: String(md["branch"]),
    headCommit: String(md["headCommit"]),
  });
  if (!inspected.ok) return { ok: false, result: fail("invalid_args", inspected.reason) };

  const facts: CodeServiceFacts = inspected.facts;
  return {
    ok: true,
    metadata: {
      ...md,
      repoPath: facts.repoPath,
      repoName: facts.repoName,
      servicePath: facts.servicePath,
      branch: facts.branch,
      headCommit: facts.headCommit,
      headSubject: facts.headSubject,
      // 交付物的**版本**与仓库 HEAD 是两件事:平台每回合都提交,HEAD 一直在动,
      // 而交付物可能没变(`deliverableCommit` 只按 servicePath 算)。
      deliverableCommit: facts.deliverableCommit,
      deliverableSubject: facts.deliverableSubject,
      commitCount: facts.commitCount,
      dockerfile: facts.dockerfile,
      files: [...facts.files],
      // 忽略文件是**告警不是拒绝**:交付物 = 被 git 跟踪的文件,忽略掉的东西
      // 甲方 clone 不到(node_modules 这类本来就该忽略)—— 列出来让它可见。
      ignoredFiles: [...facts.ignoredFiles],
      verifiedAt: ctx.now(),
    },
  };
}

const boardWrite: PlatformTool = {
  name: "board_write",
  capability: "blackboard.write",
  description:
    "写一条工件。**结论必须落这里才算数** —— 只在对话里说是不可审计的。能写哪些 kind 取决于你的角色(例如质检审查员只能写 review_finding)。",
  parameters: Type.Object({
    projectId: Type.Optional(Type.String({ description: "缺省 = 当前项目" })),
    kind: Type.String({ description: ARTIFACT_KINDS.join(" | ") }),
    deliverableType: Type.Optional(
      Type.String({
        description:
          `**kind='deliverable' 时必填**,其余 kind 不许传。` +
          `合法值:${DELIVERABLE_TYPES.join(" | ")}。` +
          "`html_report` = 只有信息交付的东西(技术方案 / 架构图 / 汇报材料 / " +
          "评审结论 / 说明书):正文写**一份自包含的 HTML 文档**(内联 <style>," +
          "架构图用内联 SVG),平台在禁用脚本的沙箱里把它渲染成给甲方看的网页。" +
          "`code_service` = **代码服务**:一个真的 git 仓库,能独立部署到 Docker。" +
          "正文写 markdown 说明(怎么构建/怎么跑/端口),并在 `metadata` 里给齐坐标 —— " +
          "`repoPath`(项目根)/ `servicePath`(服务目录,如 `services/billing`)/ " +
          "`branch` / `headCommit` / `service` / `port`。" +
          "⚠️ 项目根**已经是**一个 git 仓库,**不要再 `git init`**;服务写到 " +
          "`services/<名字>/`,`Dockerfile` 放在**服务目录里面**。" +
          "平台会**当场去盘上核对**(服务目录在仓库内吗 / 是目录吗 / 服务目录内有 " +
          "Dockerfile 吗 / HEAD 与记的一致吗 / 分支顶端就是它吗 / 服务目录里已经有被" +
          "提交的文件吗),核对不过写不进去 —— " +
          "所以先把服务写好、提交好,再来写这条交付物。",
      }),
    ),
    title: Type.String(),
    body: Type.String({      description:
        "正文。要能被事后独立读懂 —— 见不到现场等于没有现场。" +
        "`html_report` 时它是一份 HTML 文档;`code_service` 时它是一份 markdown " +
        "说明(这个服务是什么 / 怎么构建 / 怎么部署到 Docker / 端口与外部依赖)。",
    }),
    status: Type.Optional(Type.String({ description: `${ARTIFACT_STATUSES.join(" | ")}(默认 open)` })),
    audience: Type.Optional(
      Type.String({
        description:
          `**kind='deliverable' 时可选**:这份交付物给谁看。合法值:${DELIVERABLE_AUDIENCES.join(" | ")}。` +
          "`client` = **交给甲方的正式交付物**(会被交付、会被验收、会被发到飞书);" +
          "`internal` = **内部记录**(取证摸底 / 某一节的写作小结 / 返工记录):留档、给质检看," +
          "**不进甲方的验收清单、不进飞书**。" +
          "⚠️ 不传 = 按 `client` 处理(没声明不等于内部)。" +
          "⚠️ **别把每条工作项的产出都当成交付物**:同一个交付物的各节产出应挂在**一条根工作项**下," +
          "只在根上写一份 `client` 交付物;各节的小结写成 `internal`。",
      }),
    ),
    metadata: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
    workId: Type.Optional(
      Type.String({
        description:
          "产出这条工件的工作项 id(产出边)。**每次调用自己显式给** —— 平台不提供" +
          "「当前工作项」默认值:一次会话会连跑多个工作项,那个默认值会过期。" +
          "不传 = 这条工件不是任何工作项的执行产出(立项书 / 纪要 / 变更记录 /" +
          "甲方问答 / 质检意见),这是合法状态。必须与本次会话同项目。",
      }),
    ),
    links: Type.Optional(
      Type.Array(
        Type.Object({
          rel: Type.String({ description: ARTIFACT_LINK_RELS.join(" | ") }),
          targetId: Type.String(),
        }),
      ),
    ),
  }),
  run(args, ctx): ToolResult {
    const proj = requireProject(ctx, "board_write");
    if (!proj.ok) return proj.result;
    const pid = readString(args, "projectId") ?? proj.project.id;
    // **跨项目写要拦**。首跑真机实测:模型对着一个可选参数**自己猜了一个
    // projectId**,撞上 project_id 外键,报出来的却是一句裸的
    // "FOREIGN KEY constraint failed" —— 既没说哪条外键,也没说猜错了。
    //
    // 一次会话属于一个项目(ctx.project),往别的项目写几乎总是错的:
    // 要么是猜的(本例),要么是拿错了 id。真需要跨项目时那该是另一个会话。
    if (pid !== proj.project.id) {
      // 拒绝而不是「查一下你够不够格」:一次会话属于一个项目,往别的项目写
      // 几乎总是拿错了 id。真需要跨项目时那该是另一个会话 —— 让这条约束
      // 简单到不需要解释,比给它开一个需要判断的例外更安全。
      return fail(
        "denied",
        `本次会话属于项目 ${proj.project.id},不能往 ${pid} 写。` +
          `要写当前项目就别传 projectId(它是可选的,缺省即当前项目)。`,
      );
    }
    const kind = readString(args, "kind");
    if (kind === undefined || !isArtifactKind(kind)) {
      return fail("invalid_args", `未知工件 kind「${String(kind)}」`, ARTIFACT_KINDS);
    }
    const title = requireString(args, "title");
    if (!title.ok) return title.result;
    const body = requireString(args, "body");
    if (!body.ok) return body.result;

    // ── 交付物类型(migration 025)───────────────────────────────────
    //
    // 两条纪律,方向相反:
    //
    //   ① `kind='deliverable'` **必须**给类型 —— 交付物没有类型,读面就只能靠
    //      `body` 开头是不是 `<html` 去猜(本项目反复拒绝的启发式代理)。存量
    //      那 23 条 NULL 是历史事实,不该让**新**写入继续欠账。
    //   ② 非交付物工件**不许**给类型 —— 静默丢掉一个参数就是「不携带错误信息
    //      的偏差」被平台替模型抹平(7-D):模型会以为类型落库了,而库里没有。
    const deliverableTypeRaw = readString(args, "deliverableType");
    let deliverableType: DeliverableType | null = null;
    if (kind === "deliverable") {
      if (deliverableTypeRaw === undefined) {
        return fail(
          "invalid_args",
          `写交付物必须给 deliverableType(合法值:${DELIVERABLE_TYPES.join(" | ")})。` +
            "现在只有 html_report —— 凡是只有信息交付的东西(技术方案 / 架构图 / " +
            "汇报材料 / 评审结论 / 说明书)都写成一份自包含的 HTML 文档," +
            "平台会把它渲染成给甲方看的网页。",
          DELIVERABLE_TYPES,
        );
      }
      if (!isDeliverableType(deliverableTypeRaw)) {
        return fail(
          "invalid_args",
          `未知交付物类型「${deliverableTypeRaw}」。合法值:${DELIVERABLE_TYPES.join(" | ")}。`,
          DELIVERABLE_TYPES,
        );
      }
      deliverableType = deliverableTypeRaw;
      const bad = validateDeliverableBody(deliverableType, body.value);
      if (bad !== null) return fail("invalid_args", bad, DELIVERABLE_TYPES);
    } else if (deliverableTypeRaw !== undefined) {
      return fail(
        "invalid_args",
        `只有 kind='deliverable' 的工件能带 deliverableType,你写的是 kind='${kind}'。` +
          "不要传 —— 平台不会静默丢掉它(那样你会以为类型落库了)。",
      );
    }

    // ── `code_service`:**去盘上把坐标核对一遍**(migration 026)────────
    //
    // 这是「交付物类型」这件事第一次长出**牙齿**:`html_report` 的判据只能看
    // 正文本身(是不是 HTML),而一份代码服务的真假只有磁盘知道。
    //
    // 三条判据,缺一条这条交付物就是假的:
    //   ① `metadata` 必须带齐坐标(repoPath / branch / headCommit / service / port);
    //   ② 端口去核对仓库**真的存在、真的是 git、HEAD 与记的一致、分支顶端就是它、
    //      根目录有 Dockerfile**;
    //   ③ 核对通过之后,写进库的坐标是**平台读到的值**,不是模型写的值 ——
    //      模型把 headCommit 写成短 sha,库里就存全 sha;模型写错路径,
    //      压根进不来。
    //
    // ⚠️ **没有注入端口时拒绝,不放行。** 缺省放行等于「在这台机器上写一条
    // 假交付物是合法的」,而那种环境差异不会有人发现。
    let metadata = args["metadata"];
    if (deliverableType === "code_service") {
      const verified = verifyCodeService(ctx, metadata);
      if (!verified.ok) return verified.result;
      metadata = verified.metadata;
    }

    const statusRaw = readString(args, "status") ?? "open";
    if (!isArtifactStatus(statusRaw)) {
      return fail("invalid_args", `未知状态「${statusRaw}」`, ARTIFACT_STATUSES);
    }

    // ── 这份交付物给谁看(migration 042)──────────────────────────
    //
    // ⚠️ **只对交付物有意义**:非交付物工件传它是参数错(拒收,不做「静默忽略」——
    // 静默忽略参数就是替模型把它没做的事抹平了,7-D)。
    const audienceRaw = readString(args, "audience");
    let audience: DeliverableAudience | null = null;
    if (audienceRaw !== undefined) {
      if (kind !== "deliverable") {
        return fail(
          "invalid_args",
          `audience 只对交付物有意义,而这次写的是 ${kind} —— 非交付物没有「给谁看」这一说。`,
          DELIVERABLE_AUDIENCES,
        );
      }
      if (!isDeliverableAudience(audienceRaw)) {
        return fail(
          "invalid_args",
          `未知 audience「${audienceRaw}」。合法值:${DELIVERABLE_AUDIENCES.join(" | ")}。`,
          DELIVERABLE_AUDIENCES,
        );
      }
      audience = audienceRaw;
    }

    // ── 产出边(migration 014)─────────────────────────────────────
    //
    // **每次调用显式指名**。不用会话级的「当前工作项」默认值:一条会话会连跑
    // 多个工作项(`runtime/execution.ts` 的注释),而 `ToolRunContext` 是建会话时
    // 构造一次的 —— 放了默认值它会过期,于是产出边会记到**上一条**工作项头上。
    // 一条填错的边比一条空边糟得多:空边是「不知道」,错边是「知道错了」。
    //
    // 平台校验两件事:存在、且同项目 —— 写进去的外键只保证前者(`works(id)`),
    // 而跨项目引用在库里完全合法,只能在这里拦。
    const workIdRaw = readString(args, "workId");
    let workId: string | null = null;
    if (workIdRaw !== undefined) {
      const w = getWork(ctx.db, workIdRaw);
      if (w === null) {
        return fail(
          "not_found",
          `找不到工作项 ${workIdRaw} —— 产出边不能指向不存在的工作项。` +
            `要么改成正确的工作项 id,要么不传 workId(表示这条工件不是任何工作项的执行产出)。`,
        );
      }
      if (w.projectId !== pid) {
        return fail(
          "not_found",
          `工作项 ${workIdRaw} 属于项目 ${w.projectId},不是本次会话的项目 ${pid}。` +
            `产出边只记同一项目内的工作项;不传 workId 表示这条工件不是任何工作项的执行产出。`,
        );
      }
      workId = workIdRaw;
    }

    // ── 先写文件、后插行(设计 §4.3,**顺序不能反**)─────────────────
    //
    //   先文件后行:最坏留一个**孤儿文件**(盘上有、索引里没有)—— 可检测、可回收;
    //   先行后文件:写失败就得到「**有索引无内容**」—— 行在库里、正文永远读不回来,
    //   而且它与「文件被人工删了」在读面上长得一模一样。
    //
    // 所以写文件失败 ⇒ 这次调用**失败**,并且一行都不插。
    const access = workspaceAccess(ctx);
    if (access === null) return fail("internal", WORKSPACE_ASSEMBLY_PROBLEM);
    const id = ctx.newId("art");
    const written = writeArtifactBody(access, {
      id,
      title: title.value,
      deliverableType,
      content: body.value,
    });
    if (!written.ok) {
      return fail(
        "internal",
        `正文写盘失败,这次 board_write **没有落库**(先文件后行:写不成文件就不留行):` +
          `${written.problem}\n路径:${artifactPathForEcho(id, title.value, deliverableType)}`,
      );
    }

    const at = ctx.now();
    try {
      insertArtifact(ctx.db, {
        id,
        projectId: pid,
        conversationId: null,
        kind: kind as ArtifactKind,
        status: statusRaw as ArtifactStatus,
        authorAgentId: ctx.agent.id,
        title: title.value,
        // **落点 + 写入快照**,不是正文内容 —— 正文已经在盘上了。
        bodyPath: written.value.bodyPath,
        bodySha256: written.value.bodySha256,
        bodyBytes: written.value.bodyBytes,
        metadataJson: metadata !== undefined ? JSON.stringify(metadata) : null,
        createdAt: at,
        updatedAt: at,
        workId,
        deliverableType,
        audience,
      });
    } catch (err) {
      // 外键失败必须**指名道姓** —— 裸的 "FOREIGN KEY constraint failed" 不说是哪条,
      // 事后无从判断是项目不存在还是作者不存在(首跑实测就撞上这条,只能靠猜)。
      //
      // ⚠️ 这一支**必然留下一个孤儿文件**(正文已经写进盘里、行没插进去)。
      // 那是这条顺序纪律**选定的**最坏情况:可检测(`GET /api/projects/:id/workspace`
      // 的 `orphanFile`)、可回收 —— 反过来(先行后文件)是「有索引无内容」,
      // 谁都发现不了,正文永远读不回来。所以这里不瞒着,把落点写出来。
      return fail(
        "internal",
        `${err instanceof Error ? err.message : String(err)}` +
          `(写入上下文:project_id=${pid} · author_agent_id=${ctx.agent.id} · kind=${kind})` +
          `\n⚠️ 正文已写到 ${written.value.bodyPath}(项目根相对)—— 这次查询失败留下了一个` +
          `**孤儿文件**,workspace 对账会把它列为 orphanFile。`,
      );
    }

    // ── 返工之后:**被退回的那一版**标成「已被取代」 ──────────────────
    //
    // 用户裁决(2026-10-08)里的「原角色者拿到原因 + 原工件,进行再次更新」。
    // 工件**不可原地改**(`board_write` 永远插一行新的;`updateArtifactBody` 的唯一
    // 生产调用方是工作区索引对账,不是模型),所以「更新」在这里的正确形态是
    // **新写一份 + 把旧的那份退休** —— 这样「当前是哪一版」在库里始终只有一个答案。
    //
    // 前置(两条,全是结构化列):
    //   ① 这次写的是 `deliverable` 且挂到了某条工作项上(`workId`);
    //   ② 它是一份**定稿**(`status='accepted'`)—— 见下面那段 ⚠️。
    //
    // 「旧的那份该退休吗」有**两条独立的判据**(任一成立即退休),见循环里那一段:
    //   ① 质检判过不通过(2026-10-07,`review_verdicts`);
    //   ② **甲方拒收过那一版**(2026-10-08,029 的 `delivery_verdicts`)。
    //
    // ⚠️ **只在新交付物是 `accepted` 时做**。若作者交的是一份 `open` 草稿就把旧的
    // `accepted` 退休,这条工作项会**一份已验收交付物都不剩**,而平台今天**没有任何
    // 地方会把 `open` 的交付物改成 `accepted`**(`applyArtifactStatus` 全仓零生产调用方)
    // ⇒ `handover` 与 `close_finished_project` 都会永远不成立 —— 那是一个我刚修掉
    // 的那个死锁的同款。宁可「旧版多留一会儿」,也不要造一个没人能推的终局。
    const supersededIds: string[] = [];
    if (kind === "deliverable" && workId !== null && statusRaw === "accepted") {
      const lastFail = latestReviewVerdict(ctx.db, workId);
      for (const prev of listArtifacts(ctx.db, pid, { workId, kind: "deliverable", limit: 500 })) {
        if (prev.id === id || prev.status !== "accepted") continue;
        // 两条**独立的**「该退休了」判据(任一成立即退休):
        //
        // ① 质检判过不通过(2026-10-07):那之后作者重新交了一份;
        // ② **甲方拒收过这一版**(029,2026-10-08):甲方在界面上点了「要改」,
        //    作者重交了一份。
        //
        // ⚠️ ② 是**按被拒的那一份**判的(不是按工作项):拒收天然是「针对某一版」
        // 说的话。少了它,被拒的那一版会永远留在 `status='accepted'` 里 ⇒
        // 收口门(它要求当前每一版都被甲方接受)会读到一个**永远消不掉的拒收**
        // ⇒ 项目永远收不了口,而作者明明已经改完重交了。
        const failedReview =
          lastFail !== null && lastFail.verdict === "fail" && prev.createdAt < lastFail.createdAt;
        const rejectedByClient =
          latestDeliveryVerdict(ctx.db, prev.id)?.verdict === "reject";
        if (!failedReview && !rejectedByClient) continue;
        setArtifactStatus(ctx.db, prev.id, "superseded", at);
        supersededIds.push(prev.id);
      }
    }

    // 关联边逐条加。失败不回滚工件 —— 工件本身已经写成了,边是可选的补充;
    // 但必须把哪条边没加成如实报出来,不许静默忽略。
    const warnings: string[] = [];
    const links = Array.isArray(args["links"]) ? args["links"] : [];
    for (const raw of links) {
      if (typeof raw !== "object" || raw === null) continue;
      const rel = (raw as { rel?: unknown }).rel;
      const target = (raw as { targetId?: unknown }).targetId;
      if (typeof rel !== "string" || !isArtifactLinkRel(rel)) {
        warnings.push(`未知 rel「${String(rel)}」`);
        continue;
      }
      if (typeof target !== "string") {
        warnings.push(`rel=${rel} 缺少 targetId`);
        continue;
      }
      const r = addArtifactLink(ctx.db, id, rel as ArtifactLinkRel, target);
      if (!r.ok) warnings.push(`rel=${rel}→${target} 未建立(${r.reason})`);
    }

    // 代码服务的坐标**如实回灌**:模型看不到自己写进去的是什么的话,它无法确认
    // 「平台核实到的 HEAD」是哪一个 —— 而下一轮它可能照着记忆再写一遍(7-D)。
    const csEcho = (() => {
      if (deliverableType !== "code_service" || metadata === null || typeof metadata !== "object") return "";
      const m = metadata as Record<string, unknown>;
      const ignored = Array.isArray(m["ignoredFiles"]) ? (m["ignoredFiles"] as unknown[]) : [];
      return (
        `\n· 仓库:${String(m["repoPath"] ?? "?")}(分支 ${String(m["branch"] ?? "?")})` +
        `\n· 服务目录:${String(m["servicePath"] ?? "?")} · 构建上下文:\`docker build ` +
        `${String(m["servicePath"] ?? "?")}\`` +
        `\n· HEAD:${String(m["headCommit"] ?? "?")} · ${String(m["headSubject"] ?? "")}` +
        `\n· 这版交付物:${String(m["deliverableCommit"] ?? "?")} · ` +
        `${String(m["deliverableSubject"] ?? "")}` +
        `\n· 提交数(按服务目录算):${String(m["commitCount"] ?? "?")} · ` +
        `Dockerfile:${String(m["dockerfile"] ?? "?")}` +
        `\n· 服务名/端口:${String(m["service"] ?? "?")}:${String(m["port"] ?? "?")}` +
        (ignored.length > 0
          ? `\n⚠️ 服务目录里有 ${ignored.length} 个**被忽略**的条目(甲方 clone 不到它们):` +
            `${ignored.map((x) => String(x)).join(", ")}`
          : "") +
        `\n(以上是平台去盘上**核实过**的值,不是你写进来的原话)`
      );
    })();
    return ok(
      `已写工件 ${id}(${kind} · ${statusRaw})「${title.value}」` +
        (deliverableType !== null ? ` · 交付物类型:${deliverableType}` : "") +
        // 正文落点如实回灌 —— 「正文去哪了」现在是模型必须知道的事实:
        // 它不再住库里,而模型可能想用 `read` / `bash` 去看同一个文件。
        `\n正文落点:${written.value.bodyPath}(${written.value.bodyBytes} 字节)` +
        csEcho +
        (warnings.length > 0 ? `\n⚠️ 部分关联未建立:${warnings.join(";")}` : "") +
        // 把产出边如实回灌给模型 —— 否则它无法从工具输出里确认自己填对了,
        // 而下一次「这条工作项产出了什么」正是靠这行字。
        (workId !== null ? `\n产出工作项:${workId}` : "") +
        // 「旧的那一版退休了」必须说出来:否则模型下一轮看板上会少一条它写过的
        // 交付物,而它无从知道那是平台按返工语义退休的(与 `ignoredFiles` 同一条纪律:
        // 没进去的与进去了的必须长得不一样)。
        (supersededIds.length > 0
          ? `\n被退回的旧版本已标成 superseded(已被取代):${supersededIds.join("、")}` +
            ` —— 这条工作项上「当前版本」从此只有 ${id}`
          : ""),
    );
  },
};

/** 供派发器与测试引用:把工件状态改掉(带闭集校验)。 */
export function applyArtifactStatus(
  ctx: { db: Parameters<typeof setArtifactStatus>[0]; now: () => number },
  artifactId: string,
  status: unknown,
): ToolResult {
  if (!isArtifactStatus(status)) {
    return fail("invalid_args", `未知状态「${String(status)}」`, ARTIFACT_STATUSES);
  }
  setArtifactStatus(ctx.db, artifactId, status, ctx.now());
  return ok(`工件 ${artifactId} → ${status}`);
}

export const BLACKBOARD_TOOLS: readonly PlatformTool[] = [boardList, boardRead, boardWrite];
