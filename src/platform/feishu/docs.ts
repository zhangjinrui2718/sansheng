/**
 * 飞书文档端口的**真实现**(`lark-cli` 驱动)
 *
 * ── 发布一条文档走四步 ─────────────────────────────────────────
 *
 *   1. **准备**:Markdown 先拆掉过大的表(见 `markdown.ts` 文件头 ①);
 *      内容写进一个**私有的临时目录**(`lark-cli` 只肯读 cwd、/tmp、~/files 之下的
 *      文件 —— 项目仓不在这三处里,所以不直接指过去,也不在项目仓里起子进程)。
 *   2. **导入**:`drive +import --type docx` —— 交给飞书自己的导入服务,`.md` 与
 *      `.html` 都认(真机:两种都完整保住了标题 / 表格 / 列表 / 粗体 / 行内代码)。
 *   3. **读回核对**:`docs +fetch` 读回来,比对结尾指纹(`markdown.ts` 文件头 ②)。
 *      导入结果里带代码 `1001` 也是「不完整」的信号(真机:每次截断都带它)。
 *   4. **收尾**:核对过了才算发布成功;没过就把那份文档改名成「…(导入不完整)」,
 *      免得它在文件夹里冒充成品 —— 平台**不删**任何飞书文档(删除是高风险操作,
 *      只能由人来做)。
 *
 * ── 健康探测与退避 ─────────────────────────────────────────────
 *
 * 飞书不通的时候(没装 CLI / 没登录 / 断网 / 限流 / 超时)项目要**停下来等**,而不是
 * 每 10 秒把项目经理叫起来撞一次墙、把「叫醒三次」的额度烧光。做法与 provider
 * 刹车同一条思路:探一次记 5 分钟;不通就按 5 → 15 → 60 分钟退避,到期自动再探,
 * 探通即恢复 —— 不需要人来重启(用户裁决 2026-11-14:「有一个周期性检查的机制,
 * 能够恢复起来,而不是等我来再启动任务」)。
 *
 * ⚠️ 状态是**进程级内存**,重启即清 —— 它是瞬时状态,不是项目状态,不入库。
 */
import { mkdtempSync, rmSync, writeFileSync, accessSync, constants } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  FEISHU_ROOT_FOLDER_NAME, MAX_DOC_TITLE_CHARS, isInfraFailure,
  type DeliveryNotice, type FeishuDocsPort, type FeishuFailure, type FeishuFailureKind, type FeishuHealth,
  type FeishuPolicy, type FeishuResult, type FeishuStatusView, type FolderCreated,
  type PublishInput, type PublishResult,
} from "./port.js";
import { createLarkCliRunner, type LarkRunner } from "./larkCli.js";
import { docLooksComplete, splitLargeTables } from "./markdown.js";

/** 探通之后这个结论管多久。 */
export const FEISHU_PROBE_TTL_MS = 5 * 60_000;
/** 不通之后的退避档位(封顶 60 分钟)。 */
export const FEISHU_BACKOFF_MS: readonly number[] = [5 * 60_000, 15 * 60_000, 60 * 60_000];

/** 导入结果里的「不完整」代码(真机:每一次截断都带着它,完整时没有)。 */
const INCOMPLETE_CODE = "1001";
/** 读回核对没过的文档改成的后缀 —— 让它在文件夹里一眼看得出不是成品。 */
export const INCOMPLETE_SUFFIX = "(导入不完整)";

/**
 * 临时目录的父目录 —— **必须是字面的 `/tmp`**,不能是 `os.tmpdir()`。
 *
 * ⚠️ **真机实测(2026-11-29)**:macOS 上 `os.tmpdir()` 返回 `/var/folders/rm/…`
 * (它指向 /tmp,但**不是**字面的 /tmp),而 `lark-cli` 的允许根判断是**字面**的
 * 「当前工作目录、/tmp、~/files」⇒ 放在 `os.tmpdir()` 里的文件一律被拒:
 * `unsafe file path: --file "/var/folders/…/doc.html" is outside the built-in allowlist`。
 * 而 `drive +import` **没有** `--content`(它要上传文件),所以只能给它一个路径。
 *
 * Windows 没有 /tmp ⇒ 那边退回 `os.tmpdir()`(CLI 在 Windows 上的允许根另有安排)。
 */
export function defaultTmpRoot(): string {
  if (process.platform !== "win32") {
    try {
      accessSync("/tmp", constants.W_OK);
      return "/tmp";
    } catch {
      // /tmp 不可写(少见):退回系统临时目录
    }
  }
  return tmpdir();
}

export interface FeishuDocsOptions {
  /** 进程层(测试里换成假的)。缺省是真 `lark-cli`。 */
  readonly runner?: LarkRunner;
  /** 设置的读写口(端口不认识设置存储,只认这两个动作)。 */
  readonly settings: {
    read(): FeishuPolicy;
    saveRoot(folderToken: string, url: string | null): void;
  };
  readonly now?: () => number;
  readonly probeTtlMs?: number;
  readonly backoffMs?: readonly number[];
  /** 临时目录的父目录(测试用;缺省系统临时目录)。 */
  readonly tmpDir?: string;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null;
}

/** 标题规整:压掉多余空白、截到上限。空标题给一个名字,不传空的。 */
export function sanitizeDocTitle(raw: string): string {
  const t = raw.replace(/\s+/g, " ").trim();
  if (t === "") return "未命名文档";
  const chars = Array.from(t);
  return chars.length > MAX_DOC_TITLE_CHARS ? `${chars.slice(0, MAX_DOC_TITLE_CHARS).join("")}…` : t;
}

function failure(kind: FeishuFailureKind, reason: string): FeishuFailure {
  return { ok: false, kind, reason };
}

function freshHealth(): FeishuHealth {
  return { state: "unknown", checkedAt: null, problem: null, retryAt: null, userName: null, episode: 0 };
}

/** 造一个飞书文档端口。`opts.runner` 是测试缝;生产不传它。 */
export function createFeishuDocs(opts: FeishuDocsOptions): FeishuDocsPort {
  const runner = opts.runner ?? createLarkCliRunner();
  const now = opts.now ?? (() => Date.now());
  const ttl = opts.probeTtlMs ?? FEISHU_PROBE_TTL_MS;
  const backoff = opts.backoffMs ?? FEISHU_BACKOFF_MS;
  const tmpParent = opts.tmpDir ?? defaultTmpRoot();

  let health = freshHealth();
  /** 退避到第几档(一轮故障之内只增不减;探通清零)。 */
  let backoffStep = 0;
  let inflight: Promise<FeishuHealth> | null = null;

  function goDown(reason: string): FeishuHealth {
    const n = now();
    const wasDown = health.state === "unavailable";
    if (!wasDown) backoffStep = 0;
    const wait = backoff[Math.min(backoffStep, backoff.length - 1)] ?? backoff[backoff.length - 1] ?? 0;
    backoffStep++;
    health = {
      state: "unavailable",
      checkedAt: n,
      problem: reason,
      retryAt: n + wait,
      userName: null,
      // 轮次只增不减,且**只在「从通变成不通」时加一**:同一轮故障里退避再长、
      // 到期再探又失败,都还是同一轮 —— 宿主按 (项目, 轮次) 记「这条通知播过没有」,
      // 每次失败都加一会让它每 5–60 分钟重播一遍。
      episode: wasDown ? health.episode : health.episode + 1,
    };
    return health;
  }

  function goUp(userName: string | null): FeishuHealth {
    backoffStep = 0;
    health = {
      state: "ready", checkedAt: now(), problem: null, retryAt: null, userName,
      episode: health.episode,
    };
    return health;
  }

  async function probeOnce(): Promise<FeishuHealth> {
    const o = await runner({ args: ["whoami"], timeoutMs: 15_000, shape: "object" });
    if (!o.ok) return goDown(o.reason);
    const d = asRecord(o.data);
    const available = d?.["available"] === true;
    if (!available) {
      return goDown(`飞书登录不可用(${str(d?.["message"]) ?? str(d?.["tokenStatus"]) ?? "状态未知"})—— 请在终端运行 lark-cli auth login 重新登录`);
    }
    const onBehalf = asRecord(d?.["onBehalfOf"]);
    return goUp(str(onBehalf?.["userName"]) ?? null);
  }

  const port: FeishuDocsPort = {
    host: "feishu",

    policy(): FeishuPolicy {
      return opts.settings.read();
    },

    health(): FeishuHealth {
      return health;
    },

    probe(): Promise<FeishuHealth> {
      if (inflight !== null) return inflight;
      const n = now();
      if (health.state === "ready" && health.checkedAt !== null && n - health.checkedAt < ttl) {
        return Promise.resolve(health);
      }
      if (health.state === "unavailable" && health.retryAt !== null && n < health.retryAt) {
        return Promise.resolve(health);
      }
      inflight = probeOnce().finally(() => {
        inflight = null;
      });
      return inflight;
    },

    markUnavailable(reason: string): FeishuHealth {
      return goDown(reason);
    },

    status(): FeishuStatusView {
      return {
        runtime: runner.cliPath === null ? "unavailable" : "available",
        cliPath: runner.cliPath,
        health,
        policy: opts.settings.read(),
      };
    },

    async createFolder(input): Promise<FeishuResult<FolderCreated>> {
      const args = ["drive", "+create-folder", "--name", input.name];
      if (input.parentToken !== null) args.push("--folder-token", input.parentToken);
      const o = await runner({ args, timeoutMs: 30_000 });
      if (!o.ok) return failure(o.kind, o.reason);
      const d = asRecord(o.data);
      const token = str(d?.["folder_token"]);
      if (token === null) {
        return failure("api", "建文件夹的结果里没有文件夹地址 —— lark-cli 的输出格式可能变了");
      }
      return { ok: true, value: { folderToken: token, url: str(d?.["url"]) } };
    },

    async ensureRootFolder(): Promise<FeishuResult<string>> {
      const configured = opts.settings.read().rootFolderToken.trim();
      if (configured !== "") return { ok: true, value: configured };
      const r = await port.createFolder({ name: FEISHU_ROOT_FOLDER_NAME, parentToken: null });
      if (!r.ok) return r;
      opts.settings.saveRoot(r.value.folderToken, r.value.url);
      return { ok: true, value: r.value.folderToken };
    },

    async publish(input: PublishInput): Promise<PublishResult> {
      const title = sanitizeDocTitle(input.title);
      const prepared = input.ext === "md"
        ? splitLargeTables(input.content)
        : { markdown: input.content, splitTables: 0 };
      const notes = prepared.splitTables > 0
        ? [`发送前把 ${prepared.splitTables} 张过大的表拆成了续表(飞书单张表格约有 2000 个单元格的上限)`]
        : [];
      // 私有临时目录(mkdtemp 建出来就是 0700):发完即删,项目仓里不留副本、也不在里面起子进程。
      const dir = mkdtempSync(join(tmpParent, "sansheng-feishu-"));
      try {
        const file = join(dir, `doc.${input.ext}`);
        writeFileSync(file, prepared.markdown, { mode: 0o600 });
        const args = ["drive", "+import", "--file", file, "--type", "docx", "--name", title];
        if (input.folderToken !== null) args.push("--folder-token", input.folderToken);
        const o = await runner({ args });
        if (!o.ok) {
          if (isInfraFailure(o.kind)) goDown(o.reason);
          return failure(o.kind, o.reason);
        }
        const d = asRecord(o.data);
        const docToken = str(d?.["doc_token"]) ?? str(d?.["token"]);
        const url = str(d?.["url"]);
        if (docToken === null || url === null) {
          return failure("api", "导入结果里没有文档地址 —— lark-cli 的输出格式可能变了(文档可能已经建出,但平台找不到它)");
        }
        const flagged = Array.isArray(d?.["extra"]) && (d["extra"] as unknown[]).includes(INCOMPLETE_CODE);
        if (d?.["job_status"] !== undefined && d["job_status"] !== 0 && !flagged) {
          // 任务没成功又没带「不完整」代码:原因在 job_error_msg 里。
          const msg = str(d["job_error_msg"]) ?? "飞书没有给出原因";
          if (isInfraFailure(classifyJobError(msg))) goDown(msg);
          return failure(classifyJobError(msg), `飞书导入任务没有完成(${msg})。`);
        }
        const doc = { docToken, url };
        const incomplete = async (reason: string, hint: string): Promise<PublishResult> => {
          // 改名是尽力而为:改不成也不影响「这一份不算数」的结论。
          await runner({
            args: ["drive", "+update-title", "--token", docToken, "--type", "docx", "--title", `${title}${INCOMPLETE_SUFFIX}`],
            timeoutMs: 30_000,
          });
          return { ok: false, kind: "incomplete", reason, hint, doc };
        };
        const f = await runner({
          args: ["docs", "+fetch", "--doc", docToken, "--doc-format", "markdown"],
          timeoutMs: 120_000,
        });
        if (!f.ok) {
          if (isInfraFailure(f.kind)) goDown(f.reason);
          return incomplete(
            `文档已经在飞书建出来了,但读回核对没做成(${f.reason})—— 没核对过的文档不算「已放到飞书」。`,
            "稍后重新发布这一份(同样的内容会先被拦下;确认飞书恢复后用 retryIncomplete 重发)",
          );
        }
        const fd = asRecord(f.data);
        const document = asRecord(fd?.["document"]);
        const content = str(document?.["content"]) ?? "";
        if (flagged) {
          return incomplete(
            `飞书导入这份文档时丢了内容(导入结果带「不完整」标记,多半是某一张表或某一个块超出了飞书的上限)。`,
            "把成稿按章节拆成几份更小的文件,分别用 file 发布;或让作者把过大的表拆开",
          );
        }
        const check = docLooksComplete(prepared.markdown, input.ext, content);
        if (!check.complete) {
          return incomplete(
            "读回核对没过:飞书那份文档的结尾与原文件对不上,后面的内容多半没进去。",
            "把成稿按章节拆成几份更小的文件,分别用 file 发布;或让作者检查原文件末尾的写法",
          );
        }
        return { ok: true, doc: { docToken, url, notes } };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    async notifyDelivery(input: DeliveryNotice): Promise<FeishuResult<void>> {
      // ⚠️ **没有飞书文档地址就不发**:一份没放到飞书的交付物,消息里没有他能点开的东西
      // —— 那条消息只会变成又一条「系统在响」的噪音。
      if (input.docUrl === null || input.docUrl === "") {
        return { ok: true, value: undefined };
      }
      const who = await runner({ args: ["whoami"], timeoutMs: 15_000, shape: "object" });
      if (!who.ok) return { ok: false, kind: who.kind, reason: who.reason };
      const w = asRecord(who.data);
      const onBehalf = asRecord(w?.["onBehalfOf"]);
      const openId = typeof onBehalf?.["openId"] === "string" ? (onBehalf["openId"] as string) : "";
      if (openId === "") {
        return { ok: false, kind: "auth", reason: "不知道该发给谁(lark-cli 没报出登录者的 open_id)" };
      }
      const lines = [
        `**三生交付** · ${input.title}`,
        "",
        input.note === null || input.note === "" ? "" : input.note,
        input.note === null || input.note === "" ? "" : "",
        `飞书文档:${input.docUrl}`,
      ];
      const o = await runner({
        args: ["im", "+messages-send", "--as", "bot", "--user-id", openId, "--markdown", lines.join("\n")],
        timeoutMs: 30_000,
      });
      if (!o.ok) return { ok: false, kind: o.kind, reason: o.reason };
      return { ok: true, value: undefined };
    },
  };
  return port;
}

/** 导入任务的错误文案粗分类(只为了决定「要不要让平台停下来等」)。 */
function classifyJobError(message: string): FeishuFailureKind {
  if (/rate|limit|99991400/i.test(message)) return "rate_limit";
  if (/auth|token|scope|permission|unauthorized/i.test(message)) return "auth";
  if (/timeout|network|connect|unreachable|502|503|504/i.test(message)) return "network";
  return "api";
}
