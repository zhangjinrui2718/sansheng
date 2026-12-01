/**
 * `lark-cli` 的唯一调用点(飞书文档端口的进程层)
 *
 * ── 六条纪律(每一条都对应 CLI 内置文档里的一条硬事实)────────────
 *
 *   ① **参数用数组、不走 shell**:标题里有引号 / 反引号 / `$` 都不会被解释。
 *   ② **显式 `--as user`**:缺省是 `auto`,「按当前配置挑一个身份」—— 文档必须
 *      建在**甲方自己**的云空间里(他手机上看得到),bot 建的他看不到。
 *   ③ **成功看 `ok === true`,不看 `code == 0`**:成功信封里没有 `code`;
 *      按老格式判会把所有成功调用误判成失败。成功在 **stdout**、错误在 **stderr**,
 *      **两路绝不合流**(stderr 里可能有刷新登录的进度行)。
 *   ④ **退出码即分类**:3 = 没登录 / 缺权限,4 / 5 = 网络,2 = 参数,10 = 高风险
 *      操作要人确认。**10 绝不自动加 `--yes`** —— 平台代码里也不出现任何删除操作。
 *   ⑤ **异步**:这是 `src/platform` 里第一个异步子进程。导入一份 500 KB 的文档
 *      真机要 20–40 秒;同步会卡住整个宿主(WS 心跳、别的项目的回合全停)。
 *   ⑥ **失败是值,不是异常**:每次调用都返回一个结构化的结局,由上层决定怎么说。
 *
 * ⚠️ **它不是端口**(端口在 `port.ts`):这里只认「怎么跑一条命令、怎么读它的结果」,
 * 不知道交付物、不知道规则。
 */
import { execFile } from "node:child_process";
import { accessSync, constants, existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import { isInfraFailure, type FeishuFailureKind } from "./port.js";

/** 飞书返回的错误信封(`stderr` 里那一段 JSON 的 `error`)。值一律宽容读取。 */
export interface LarkErrorEnvelope {
  readonly type: string;
  readonly subtype: string | null;
  readonly code: number | null;
  readonly message: string;
  readonly hint: string | null;
  readonly missingScopes: readonly string[];
}

export interface LarkRun {
  readonly args: readonly string[];
  readonly cwd?: string;
  readonly timeoutMs?: number;
  /**
   * `envelope` = 标准的 `{ ok, data }`(缺省);`object` = 整个输出就是结果
   * (`whoami` 是这一种 —— 它没有 `data` 那一层)。
   */
  readonly shape?: "envelope" | "object";
}

export interface LarkSuccess {
  readonly ok: true;
  readonly data: unknown;
}

export interface LarkFailure {
  readonly ok: false;
  readonly kind: FeishuFailureKind;
  /** 给模型 / 甲方读的一句话原因(带处置,不是 CLI 原文)。 */
  readonly reason: string;
  readonly exitCode: number | null;
  readonly envelope: LarkErrorEnvelope | null;
}

export type LarkOutcome = LarkSuccess | LarkFailure;

export interface LarkRunner {
  (run: LarkRun): Promise<LarkOutcome>;
  /** 找到的可执行文件;`null` = 这台机器上没有 lark-cli。 */
  readonly cliPath: string | null;
}

/** 缺省超时:导入大文档真机 20–40 秒,留足余量。 */
export const DEFAULT_LARK_TIMEOUT_MS = 180_000;

/** 找不到 CLI 时的那句话(含处置)。 */
export const CLI_MISSING_REASON =
  "这台机器上找不到 lark-cli(没装,或不在 PATH 里)。" +
  "装好并登录后再试:npm install -g @larksuite/cli,然后 lark-cli auth login";

/** `PATH` 之外再找的几个位置(服务不是从终端起的时候 PATH 可能很瘦)。 */
const FALLBACK_PATHS: readonly string[] = ["/opt/homebrew/bin/lark-cli", "/usr/local/bin/lark-cli"];

function isExecutableFile(p: string): boolean {
  try {
    accessSync(p, constants.X_OK);
    return existsSync(p);
  } catch {
    return false;
  }
}

/**
 * 找到 lark-cli:先认 `SANSHENG_LARK_CLI`(显式指定),再扫 `PATH`,最后几个常见位置。
 * 找不到返回 `null` —— **不猜一个路径出来**(猜错的后果是每一次调用都 ENOENT,
 * 而那读起来像「飞书坏了」)。
 */
export function resolveLarkCli(env: NodeJS.ProcessEnv = process.env): string | null {
  const explicit = env["SANSHENG_LARK_CLI"];
  if (typeof explicit === "string" && explicit !== "") {
    // ⚠️ **显式指定是权威的**:它指不到一个能执行的文件 ⇒ 就是「没找到」,
    // 不回退到 PATH 里的另一个 —— 悄悄换一个二进制 = 用了另一个版本、另一份凭据,
    // 而症状读起来像「飞书坏了」。
    return isExecutableFile(explicit) ? explicit : null;
  }
  for (const dir of (env.PATH ?? "").split(delimiter)) {
    if (dir === "") continue;
    const p = join(dir, "lark-cli");
    if (isExecutableFile(p)) return p;
  }
  for (const p of FALLBACK_PATHS) {
    if (isExecutableFile(p)) return p;
  }
  return null;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function asString(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null;
}

function readEnvelope(v: unknown): LarkErrorEnvelope | null {
  const root = asRecord(v);
  if (root === null || root["ok"] !== false) return null;
  const err = asRecord(root["error"]);
  if (err === null) return null;
  const scopes = Array.isArray(err["missing_scopes"])
    ? err["missing_scopes"].filter((s): s is string => typeof s === "string")
    : [];
  const code = typeof err["code"] === "number" ? err["code"] : null;
  return {
    type: asString(err["type"]) ?? "",
    subtype: asString(err["subtype"]),
    code,
    message: asString(err["message"]) ?? "(飞书没有给出原因)",
    hint: asString(err["hint"]),
    missingScopes: scopes,
  };
}

/**
 * 从 stderr 里把错误信封捞出来。进度行可能排在 JSON 前面(`->` / `→` 开头的那种),
 * 所以整段解析不了时,再从**最后一个以 `{` 开头的行**试一次。捞不到返回 `null`
 * —— 调用方照常按退出码分类,只是原因写得笼统一点。
 */
export function parseErrorEnvelope(stderr: string): LarkErrorEnvelope | null {
  const text = stderr.trim();
  if (text === "") return null;
  try {
    return readEnvelope(JSON.parse(text));
  } catch {
    // 继续往下试
  }
  const at = text.lastIndexOf("\n{");
  if (at < 0) return null;
  try {
    return readEnvelope(JSON.parse(text.slice(at + 1).trim()));
  } catch {
    return null;
  }
}

/** 飞书限流的错误码(CLI 文档:renames / deletes 都会撞到它)。 */
const RATE_LIMIT_CODE = 99991400;

/**
 * 把一次失败的调用归到 {@link FeishuFailureKind}(纪律 ④)。
 *
 * 导出给测试:分类是这一层最容易被改坏的东西(把「没登录」归成「参数不对」的后果
 * 是平台去烧模型的额度,而不是停下来等人登录)。
 */
export function classifyFailure(input: {
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly spawnError: string | null;
  readonly envelope: LarkErrorEnvelope | null;
}): { readonly kind: FeishuFailureKind; readonly reason: string } {
  const { exitCode, timedOut, spawnError, envelope } = input;
  if (timedOut) {
    return { kind: "timeout", reason: "调飞书超时了(大文档导入会慢一些)。稍后会自动重试,不需要人做什么。" };
  }
  if (spawnError !== null && /ENOENT/.test(spawnError)) {
    return { kind: "cli_missing", reason: CLI_MISSING_REASON };
  }
  const message = envelope?.message ?? "飞书没有给出原因";
  if (exitCode === 3 || envelope?.type === "authorization") {
    const scopes = envelope?.missingScopes ?? [];
    return {
      kind: "auth",
      reason:
        `飞书这边没登录、登录过期或缺权限(${message})。` +
        (scopes.length > 0 ? `缺的权限:${scopes.join(" ")}。` : "") +
        "请甲方在终端运行 lark-cli auth login 重新登录后再试",
    };
  }
  if (exitCode === 4 || exitCode === 5) {
    return { kind: "network", reason: `连不上飞书(${message})。稍后会自动重试,不需要人做什么。` };
  }
  if (envelope?.code === RATE_LIMIT_CODE) {
    return { kind: "rate_limit", reason: `飞书限流了(${message})。稍后会自动重试。` };
  }
  if (exitCode === 10 || envelope?.type === "confirmation") {
    return {
      kind: "invalid",
      reason: `lark-cli 要求人工确认才肯执行这一步(${message})。平台不会替人确认 —— 这不是发布文档该走的命令。`,
    };
  }
  if (exitCode === 2 || envelope?.type === "validation") {
    return { kind: "invalid", reason: `lark-cli 不接受这次调用的参数(${message})。` };
  }
  return { kind: "api", reason: `飞书返回错误(${message})。` };
}

/**
 * 造一个 runner。
 *
 * `opts.runner` 这一层缝留给测试:注入一个假的 `execFile` 就能在不碰飞书的前提下
 * 把「退出码 → 分类」「stderr → 信封」整条路走一遍。
 */
export function createLarkCliRunner(opts: {
  readonly bin?: string;
  readonly env?: NodeJS.ProcessEnv;
  /** 测试缝:替换真正的进程调用。 */
  readonly exec?: (cliPath: string, run: LarkRun) => Promise<LarkExecResult>;
  readonly defaultTimeoutMs?: number;
} = {}): LarkRunner {
  const cliPath = opts.bin !== undefined ? opts.bin : resolveLarkCli(opts.env);
  return Object.assign(
    async (run: LarkRun): Promise<LarkOutcome> => {
      if (cliPath === null) {
        return { ok: false, kind: "cli_missing", reason: CLI_MISSING_REASON, exitCode: null, envelope: null };
      }
      // ⚠️ **身份在这一层加**(纪律 ②),不在进程层:它属于「这条命令是什么」,
      // 而不是「怎么跑进程」—— 放在这里才能被测试看见(漏掉它 = 文档建到了 bot
      // 名下,甲方在手机上根本看不到)。
      //
      // ⚠️ **调用方显式指定了就不覆盖**(真机实测踩过):通知那条命令要用 **bot**
      // 身份(「三生」在说话;bot 有 `im:message:send_as_bot`),而导入那条要用
      // **user** 身份(文档要建在**甲方自己**的云空间里,他能编辑)。无条件追加
      // `--as user` 会把调用方的 bot 覆盖掉 ⇒ 通知变成「甲方给自己发消息」,
      // 而 user 身份没有发消息的权限 ⇒ 一条通知都发不出去(真机实测)。
      const args = run.args.includes("--as")
        ? [...run.args]
        : [...run.args, "--as", "user"];
      const r = await (opts.exec ?? realExec)(cliPath, {
        ...run,
        args,
      });
      return toOutcome(r, run);
    },
    { cliPath },
  );
}

/** 一次真实进程调用的原始结局(分类之前)。 */
export interface LarkExecResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly timedOut: boolean;
  readonly spawnError: string | null;
}

function childEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  // 非交互调用里关掉「有新版 / 技能包更新」的提示 —— 它们会污染 stdout。
  return {
    ...base,
    LARKSUITE_CLI_NO_UPDATE_NOTIFIER: "1",
    LARKSUITE_CLI_NO_SKILLS_NOTIFIER: "1",
  };
}

function realExec(cliPath: string, run: LarkRun): Promise<LarkExecResult> {
  const timeout = run.timeoutMs ?? DEFAULT_LARK_TIMEOUT_MS;
  return new Promise((resolve) => {
    const child = execFile(
      cliPath,
      [...run.args],
      {
        cwd: run.cwd,
        encoding: "utf8",
        timeout,
        maxBuffer: 32 * 1024 * 1024,
        env: childEnv(process.env),
      },
      (err, stdout, stderr) => {
        const e = err as (Error & { code?: number | string; killed?: boolean; signal?: string }) | null;
        resolve({
          stdout: typeof stdout === "string" ? stdout : "",
          stderr: typeof stderr === "string" ? stderr : "",
          exitCode: typeof e?.code === "number" ? e.code : e === null ? 0 : null,
          signal: e?.signal ?? null,
          timedOut: e?.killed === true || e?.signal === "SIGTERM",
          spawnError: typeof e?.code === "string" ? e.code : null,
        });
      },
    );
    // 子进程不读 stdin(这几条命令都不走标准输入);立刻关掉,免得它挂着等。
    child.stdin?.end();
    child.stdin?.on("error", () => { /* 子进程先退了会 EPIPE,这里无事可做 */ });
  });
}

function toOutcome(r: LarkExecResult, run: LarkRun): LarkOutcome {
  const envelope = parseErrorEnvelope(r.stderr);
  const failed = r.timedOut || r.exitCode !== 0;
  if (failed) {
    const c = classifyFailure({
      exitCode: r.exitCode, timedOut: r.timedOut, spawnError: r.spawnError, envelope,
    });
    return { ok: false, kind: c.kind, reason: c.reason, exitCode: r.exitCode, envelope };
  }
  const parsed = parseSuccess(r.stdout, run.shape ?? "envelope");
  if (parsed === null) {
    return {
      ok: false,
      kind: "api",
      reason: "lark-cli 没有返回可读的结果(输出不是预期的 JSON)—— 可能是版本变了,把 lark-cli 升到最新再试",
      exitCode: r.exitCode,
      envelope: null,
    };
  }
  return { ok: true, data: parsed };
}

function parseSuccess(stdout: string, shape: "envelope" | "object"): unknown {
  let v: unknown;
  try {
    v = JSON.parse(stdout.trim());
  } catch {
    return null;
  }
  const root = asRecord(v);
  if (root === null) return null;
  if (shape === "object") return root;
  return root["ok"] === true ? root["data"] : null;
}

/** 端口那一层用的便捷读法:一次调用要么给出 `data`,要么给出一个端口级失败。 */
export function failureOf(o: LarkOutcome): { readonly ok: false; readonly kind: FeishuFailureKind; readonly reason: string } | null {
  return o.ok ? null : { ok: false, kind: o.kind, reason: o.reason };
}

/** 这次调用该不该让平台「停下来等它恢复」。 */
export function isInfraOutcome(o: LarkOutcome): boolean {
  return !o.ok && isInfraFailure(o.kind);
}
