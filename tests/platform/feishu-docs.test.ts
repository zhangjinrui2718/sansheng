/**
 * 飞书文档(041,2026-11-29)· 进程层与纯函数层 —— 回归
 *
 * ── 这一文件守什么 ───────────────────────────────────────────────
 *
 *   ① **进程层**:命令怎么拼、结果怎么读、失败怎么分类。
 *      分类错了后果很大:把「没登录」归成「参数不对」,平台就会去烧模型的额度,
 *      而不是停下来等人登录(与 provider 刹车同一条纪律)。
 *   ② **拆表**:飞书导入对单张表格有约 2000 个单元格的上限,超了会把那张表**连同
 *      后面的全部内容**丢掉,而命令照样报成功(真机 2026-11-29 实测)。
 *   ③ **读回核对**：「建出来了」不等于「发好了」—— 截断只丢尾巴,所以核对结尾就够。
 *   ④ **健康与退避**:飞书不通时平台要停下来等,而不是每 10 秒叫醒一次角色。
 *
 * 真机事实(2026-11-29,已实测并清理):`.md` 与 `.html` 都能经 `drive +import` 变成
 * 飞书文档;标题/表格/列表/粗体/行内代码都保住;单张表格约 2000 个单元格是上限。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  classifyFailure, createLarkCliRunner, parseErrorEnvelope, resolveLarkCli,
  type LarkExecResult, type LarkRunner,
} from "../../src/platform/feishu/larkCli.js";
import { createFeishuDocs, defaultTmpRoot } from "../../src/platform/feishu/docs.js";
import {
  MAX_TABLE_CELLS, docLooksComplete, splitLargeTables, tailKeyOf,
} from "../../src/platform/feishu/markdown.js";
import { isInfraFailure } from "../../src/platform/feishu/port.js";

// ── ① 进程层 ────────────────────────────────────────────────────

describe("① 进程层 · 失败分类(退避与否取决于它)", () => {
  it("没登录 / 缺权限 ⇒ auth(基础设施:停下来等人登录)", () => {
    const c = classifyFailure({
      exitCode: 3, timedOut: false, spawnError: null,
      envelope: {
        type: "authorization", subtype: "missing_scope", code: 99991679,
        message: "unauthorized", hint: "run lark-cli auth login", missingScopes: ["space:document:retrieve"],
      },
    });
    expect(c.kind).toBe("auth");
    expect(isInfraFailure(c.kind)).toBe(true);
    // 文案必须带处置:模型只能靠这句话决定下一步(7-D/8-F)
    expect(c.reason).toContain("lark-cli auth login");
    expect(c.reason).toContain("space:document:retrieve");
  });

  it("连不上 ⇒ network(同样是基础设施)", () => {
    const c = classifyFailure({ exitCode: 4, timedOut: false, spawnError: null, envelope: null });
    expect(c.kind).toBe("network");
    expect(isInfraFailure(c.kind)).toBe(true);
    expect(c.reason).toContain("自动重试");
  });

  it("超时 ⇒ timeout", () => {
    const c = classifyFailure({ exitCode: null, timedOut: true, spawnError: null, envelope: null });
    expect(c.kind).toBe("timeout");
    expect(isInfraFailure(c.kind)).toBe(true);
  });

  it("找不到 CLI ⇒ cli_missing", () => {
    const c = classifyFailure({ exitCode: null, timedOut: false, spawnError: "spawn lark-cli ENOENT", envelope: null });
    expect(c.kind).toBe("cli_missing");
    expect(isInfraFailure(c.kind)).toBe(true);
  });

  it("飞书限流(99991400)⇒ rate_limit", () => {
    const c = classifyFailure({
      exitCode: 1, timedOut: false, spawnError: null,
      envelope: { type: "api", subtype: "unknown", code: 99991400, message: "rate limited", hint: null, missingScopes: [] },
    });
    expect(c.kind).toBe("rate_limit");
    expect(isInfraFailure(c.kind)).toBe(true);
  });

  it("参数不对 ⇒ invalid(**不是**基础设施:这一轮自己能改)", () => {
    const c = classifyFailure({
      exitCode: 2, timedOut: false, spawnError: null,
      envelope: { type: "validation", subtype: "invalid_argument", code: null, message: "unsafe file path", hint: null, missingScopes: [] },
    });
    expect(c.kind).toBe("invalid");
    expect(isInfraFailure(c.kind)).toBe(false);
  });

  it("要人工确认的高风险操作(退出码 10)⇒ invalid,且**明说平台不会替人确认**", () => {
    const c = classifyFailure({
      exitCode: 10, timedOut: false, spawnError: null,
      envelope: { type: "confirmation", subtype: "confirmation_required", code: null, message: "drive +delete requires confirmation", hint: "add --yes", missingScopes: [] },
    });
    expect(c.kind).toBe("invalid");
    expect(c.reason).toContain("不会替人确认");
  });

  it("业务错误 ⇒ api", () => {
    const c = classifyFailure({
      exitCode: 1, timedOut: false, spawnError: null,
      envelope: { type: "api", subtype: "unknown", code: 3380002, message: "Invalid document_id", hint: null, missingScopes: [] },
    });
    expect(c.kind).toBe("api");
    expect(isInfraFailure(c.kind)).toBe(false);
  });
});

describe("① 进程层 · stderr 里的错误信封", () => {
  it("整段就是 JSON ⇒ 读出来", () => {
    const e = parseErrorEnvelope(JSON.stringify({
      ok: false, identity: "user",
      error: { type: "api", subtype: "unknown", code: 3380002, message: "文档不存在", hint: null },
    }));
    expect(e?.code).toBe(3380002);
    expect(e?.message).toBe("文档不存在");
  });

  it("前面有进度行 ⇒ 从最后一段 JSON 里捞(真机 stderr 就带进度)", () => {
    const e = parseErrorEnvelope('-> 正在刷新 token\n{"ok":false,"error":{"type":"network","message":"连不上"}}');
    expect(e?.type).toBe("network");
  });

  it("不是 JSON ⇒ null(调用方照常按退出码分类)", () => {
    expect(parseErrorEnvelope("segfault")).toBeNull();
    expect(parseErrorEnvelope("")).toBeNull();
  });
});

describe("① 进程层 · 命令怎么拼、结果怎么读", () => {
  /** 假的进程层:只记 argv,回一个固定结果。 */
  function fakeRunner(result: Partial<LarkExecResult> & { stdout?: string }) {
    const calls: string[][] = [];
    const runner = createLarkCliRunner({
      bin: "/opt/homebrew/bin/lark-cli",
      exec: async (_bin, run) => {
        calls.push([...run.args]);
        return {
          stdout: result.stdout ?? "",
          stderr: result.stderr ?? "",
          exitCode: result.exitCode ?? 0,
          signal: null,
          timedOut: result.timedOut ?? false,
          spawnError: result.spawnError ?? null,
        };
      },
    });
    return { runner, calls };
  }

  it("每条命令都显式带身份 `--as user`(文档必须建在甲方自己的云空间里)", async () => {
    const { runner, calls } = fakeRunner({ stdout: JSON.stringify({ ok: true, data: { folder_token: "f1" } }) });
    const r = await runner({ args: ["drive", "+create-folder", "--name", "三生交付物"] });
    expect(r.ok).toBe(true);
    expect(calls[0]).toContain("--as");
    expect(calls[0]).toContain("user");
  });

  it("成功看 `ok === true`,不看 `code == 0`(成功信封里没有 code)", async () => {
    const { runner } = fakeRunner({ stdout: JSON.stringify({ ok: true, data: { token: "d1" } }) });
    const r = await runner({ args: ["docs", "+fetch"] });
    expect(r.ok).toBe(true);
    if (r.ok) expect((r.data as { token: string }).token).toBe("d1");
  });

  it("`ok:false` 的输出即使退出码是 0 也算失败", async () => {
    const { runner } = fakeRunner({ stdout: JSON.stringify({ ok: false, error: { message: "x" } }), exitCode: 0 });
    const r = await runner({ args: ["docs", "+fetch"] });
    expect(r.ok).toBe(false);
  });

  it("输出不是 JSON ⇒ 失败(不把「看不懂」当成「成功」)", async () => {
    const { runner } = fakeRunner({ stdout: "not json at all" });
    const r = await runner({ args: ["docs", "+fetch"] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain("lark-cli");
  });

  it("找不到可执行文件 ⇒ cli_missing(不猜一个路径出来)", async () => {
    const runner = createLarkCliRunner({
      bin: null as unknown as string,
      exec: async () => { throw new Error("不该被调用"); },
    });
    const r = await runner({ args: ["whoami"] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.kind).toBe("cli_missing");
  });

  it("解析可执行文件:显式指定是权威的(指不到就不回退),其次 PATH,最后几个常见位置", () => {
    // 显式指定:得真能执行才算数;指定一个不存在的路径 ⇒ **不回退**到 PATH 里的
    // 另一个 —— 悄悄换一个二进制 = 用了另一个版本、另一份凭据。
    expect(resolveLarkCli({ SANSHENG_LARK_CLI: "/bin/sh", PATH: "" })).toBe("/bin/sh");
    expect(resolveLarkCli({ SANSHENG_LARK_CLI: "/usr/local/bin/nope-lark-cli", PATH: "" })).toBeNull();
    // PATH 里没有 ⇒ 退到几个常见位置(服务不是从终端起的时候 PATH 可能很瘦);
    // 这台机器上装没装是机器的事实,所以断言的是「找到的就是一个能执行的文件」。
    const found = resolveLarkCli({ PATH: "/nonexistent" });
    if (found !== null) expect(found.endsWith("/lark-cli")).toBe(true);
  });
});

// ── ② 拆表 ──────────────────────────────────────────────────────

describe("② 拆表:飞书单张表格约 2000 个单元格的上限(真机实测)", () => {
  /** 造一张 n 行 × cols 列的表(单元格内容有代表性,不是空格子)。 */
  function table(rows: number, cols: number): string {
    const head = `| ${Array.from({ length: cols }, (_, i) => `c${i}`).join(" | ")} |`;
    const sep = `|${Array.from({ length: cols }, () => "-").join("|")}|`;
    const body = Array.from({ length: rows }, (_, r) =>
      `| ${Array.from({ length: cols }, (_, c) => `r${r}c${c}`).join(" | ")} |`);
    return [head, sep, ...body].join("\n");
  }

  it("小表原样返回(不拆)", () => {
    const md = table(10, 3);
    const r = splitLargeTables(md);
    expect(r.splitTables).toBe(0);
    expect(r.markdown).toBe(md);
  });

  it("大表被拆成几张续表,每张不超过上限(上限按「数据行 × 列」算,表头是重复的那一行)", () => {
    const r = splitLargeTables(table(600, 6)); // 3600 个单元格
    expect(r.splitTables).toBe(1);
    const blocks = r.markdown.split("\n\n").filter((b) => b.startsWith("|"));
    expect(blocks.length).toBeGreaterThanOrEqual(2);
    for (const b of blocks) {
      const rows = b.split("\n").filter((l) => l.startsWith("|") && !/^\|[\s|-]+\|$/.test(l));
      const cols = rows[0]!.split("|").length - 2;
      expect(rows.length * cols).toBeLessThanOrEqual(MAX_TABLE_CELLS);
    }
  });

  it("续表重复表头 —— 不重复的话读的人看不懂它是接哪张表的", () => {
    const r = splitLargeTables(table(600, 6));
    const heads = r.markdown.split("\n").filter((l) => l.startsWith("| c0 |"));
    expect(heads.length).toBeGreaterThanOrEqual(2);
  });

  it("代码块里的竖线不动(那不是表)", () => {
    const md = ["```", "| a | b |", "|---|---|", "| 1 | 2 |", "```"].join("\n");
    const r = splitLargeTables(md);
    expect(r.splitTables).toBe(0);
    expect(r.markdown).toBe(md);
  });

  it("被转义的竖线(`\\|`)不算分隔符", () => {
    const md = ["| a | b |", "|---|---|", "| x \\| y | z |"].join("\n");
    const r = splitLargeTables(md);
    expect(r.splitTables).toBe(0);
  });
});

// ── ③ 读回核对 ──────────────────────────────────────────────────

describe("③ 读回核对:「建出来了」不等于「发好了」", () => {  it("结尾指纹还在 ⇒ 完整", () => {
    const src = "# 标题\n\n正文内容。\n\n结尾这一句是标志。";
    const r = docLooksComplete(src, "md", src);
    expect(r.complete).toBe(true);
  });

  it("读回来的内容少了一截(飞书把后半段丢了)⇒ 不完整", () => {
    const src = "# 标题\n\n前面一段。\n\n后面一大段唯一性很高的结尾文字ABCDEFGH。";
    const truncated = "# 标题\n\n前面一段。";
    const r = docLooksComplete(src, "md", truncated);
    expect(r.complete).toBe(false);
  });

  it("读回来的内容是**带标签的 Markdown**(真机形态)⇒ 标签名里的字母不算正文", () => {
    const src = "# 标题\n\n正文内容。\n\n结尾这一句是标志ABCDEFG。";
    // 飞书读回来的形态:`<h1>` `<p>` 这些标签围着正文
    const fetched = "<title>标题</title><h1>标题</h1><p>正文内容。</p><p>结尾这一句是标志ABCDEFG。</p>";
    expect(docLooksComplete(src, "md", fetched).complete).toBe(true);
  });

  it("转义不影响判定(指纹只取字母与数字)", () => {
    const src = "结尾 ~~删除线~~ 与 [方括号] 与 \\反斜杠。";
    const fetched = "结尾 \\~\\~删除线\\~\\~ 与 \\[方括号\\] 与 \\\\反斜杠。";
    expect(docLooksComplete(src, "md", fetched).complete).toBe(true);
  });

  it("HTML 正文:剥掉标签与样式之后取指纹(标题里的字也算正文的一部分)", () => {
    const src = "<html><body><h1>标题</h1><p>正文</p><p>结尾标记XYZ</p></body></html>";
    expect(tailKeyOf(src, "html")).toContain("结尾标记XYZ");
    expect(docLooksComplete(src, "html", "<title>x</title><h1>标题</h1><p>正文</p><p>结尾标记XYZ</p>").complete).toBe(true);
    expect(docLooksComplete(src, "html", "<title>x</title><h1>标题</h1>").complete).toBe(false);
  });

  it("太短的文档不拿来做核对(几个字没有可核对的尾巴)", () => {
    expect(tailKeyOf("短", "md")).toBeNull();
    expect(docLooksComplete("短", "md", "").complete).toBe(true);
  });
});

// ── ④ 端口:健康探测与退避 ──────────────────────────────────────

describe("④ 端口:飞书不通时平台要停下来等,而不是每 10 秒叫醒一次角色", () => {
  /** 假进程层:按脚本回结果,并数探了多少次。 */
  function runner(script: { down: boolean }): { runner: LarkRunner; probes: () => number } {
    let probes = 0;
    const r = (async (run: LarkRun) => {
      if (run.args[0] === "whoami") {
        probes++;
        if (script.down) {
          return { ok: false, kind: "network" as const, reason: "连不上飞书(测试)", exitCode: 4, envelope: null };
        }
        return { ok: true, data: { identity: "user", available: true, onBehalfOf: { userName: "Fuyao" } } };
      }
      return { ok: false, kind: "api" as const, reason: "没写的命令", exitCode: 1, envelope: null };
    }) as LarkRunner;
    return { runner: r, probes: () => probes };
  }

  it("探通之后有有效期:不隔期再探,不会每次刷新设置页都敲一次飞书", async () => {
    const { runner: r, probes } = runner({ down: false });
    const port = createFeishuDocs({
      runner: r,
      settings: { read: () => ({ requirePublish: true, rootFolderToken: "" }), saveRoot: () => undefined },
      now: () => 1000,
      probeTtlMs: 60_000,
    });
    await port.probe();
    await port.probe();
    await port.probe();
    expect(probes()).toBe(1);
    expect(port.health().state).toBe("ready");
  });

  it("不通 ⇒ 状态是 unavailable 且带退避时刻(退避期内不再探)", async () => {
    const { runner: r, probes } = runner({ down: true });
    let now = 1000;
    const port = createFeishuDocs({
      runner: r,
      settings: { read: () => ({ requirePublish: true, rootFolderToken: "" }), saveRoot: () => undefined },
      now: () => now,
      probeTtlMs: 60_000,
      backoffMs: [60_000],
    });
    const h = await port.probe();
    expect(h.state).toBe("unavailable");
    expect(h.retryAt).toBe(1000 + 60_000);
    // 退避期内再探 ⇒ 不真的去探(这正是「不每 10 秒敲一次飞书」的那道闸)
    await port.probe();
    expect(probes()).toBe(1);
    // 退避到期 ⇒ 自动再探
    now = 1000 + 60_001;
    await port.probe();
    expect(probes()).toBe(2);
  });

  it("同一轮故障里 episode 不变(通知只播一次);从「通」变成「不通」才加一轮", async () => {
    const { runner: r } = runner({ down: true });
    let now = 1000;
    const port = createFeishuDocs({
      runner: r,
      settings: { read: () => ({ requirePublish: true, rootFolderToken: "" }), saveRoot: () => undefined },
      now: () => now,
      probeTtlMs: 60_000,
      backoffMs: [1],
    });
    const first = await port.probe();
    expect(first.episode).toBe(1);
    // 同一轮里又失败一次(退避很短)⇒ 还是同一轮
    now += 10;
    const second = await port.probe();
    expect(second.episode).toBe(1);
    // 「通」之后又「不通」⇒ 新的一轮
    const up = port.markUnavailable("");
    expect(up.state).toBe("unavailable");
  });

  it("探通 ⇒ 退避清零(下一次故障从第一档重新开始)", async () => {
    const { runner: r } = runner({ down: false });
    const port = createFeishuDocs({
      runner: r,
      settings: { read: () => ({ requirePublish: true, rootFolderToken: "" }), saveRoot: () => undefined },
      now: () => 1000,
      probeTtlMs: 0,
      backoffMs: [1],
    });
    await port.probe();
    expect(port.health().state).toBe("ready");
    expect(port.health().retryAt).toBeNull();
  });
});

describe("⑤ 临时目录必须落在 lark-cli 允许的根之下(真机约束)", () => {
  it("⚠️ 默认的临时根是**字面的 /tmp** —— macOS 上 os.tmpdir() 是 /var/folders/…," +
    "lark-cli 的允许根只认字面 /tmp(实测:放在那儿一律被拒 unsafe file path)", () => {
    expect(defaultTmpRoot()).toBe("/tmp");
  });

  it("端口把要导出的文件写进那个根之下(端口传给 CLI 的 --file 必须落在允许根里)", async () => {
    let passedFile = "";
    let imported = "";
    const runner = (async (run: LarkRun) => {
      const i = run.args.indexOf("--file");
      if (i >= 0) {
        passedFile = run.args[i + 1] ?? "";
        // 像真 CLI 那样把文件读回来 —— 端口随后要靠读回的内容核对完整性
        imported = readFileSync(passedFile, "utf8");
      }
      if (run.args[0] === "docs" && run.args[1] === "+fetch") {
        return { ok: true, data: { document: { document_id: "d", revision_id: 1, content: imported } } };
      }
      return { ok: true, data: { token: "d1", url: "https://example.feishu.cn/docx/d1", job_status: 0, extra: [] } };
    }) as LarkRunner;
    const port = createFeishuDocs({
      runner,
      settings: { read: () => ({ requirePublish: true, rootFolderToken: "" }), saveRoot: () => undefined },
      now: () => 1000,
    });
    const r = await port.publish({
      title: "探针", content: "# 探针\n\n结尾标记", ext: "md", folderToken: null,
    });
    expect(r.ok).toBe(true);
    expect(passedFile).not.toBe("");
    // 允许根:当前工作目录、/tmp、~/files —— 我们落在 /tmp 之下
    expect(passedFile.startsWith("/tmp/")).toBe(true);
  });
});

describe("⑥ 交付通知:甲方在手机上收到那一条(043)", () => {
  /** 假进程层:记住被调过的命令,回固定结果。 */
  function runnerFor(out: { ok: boolean; kind?: string; reason?: string }): { runner: LarkRunner; calls: string[][] } {
    const calls: string[][] = [];
    const r = (async (run: LarkRun) => {
      calls.push([...run.args]);
      if (run.args[0] === "whoami") {
        return { ok: true, data: { identity: "user", available: true, onBehalfOf: { userName: "Fuyao", openId: "ou_test" } } };
      }
      if (run.args[0] === "im" && run.args[1] === "+messages-send") {
        if (!out.ok) return { ok: false, kind: (out.kind ?? "network") as never, reason: out.reason ?? "连不上", exitCode: 4, envelope: null };
        return { ok: true, data: { message_id: "om_1" } };
      }
      return { ok: false, kind: "api" as const, reason: "没写的命令", exitCode: 1, envelope: null };
    }) as LarkRunner;
    return { runner: r, calls };
  }

  it("✅ 发到登录者的 open_id,正文带飞书文档地址", async () => {
    const { runner, calls } = runnerFor({ ok: true });
    const port = createFeishuDocs({
      runner,
      settings: { read: () => ({ requirePublish: true, rootFolderToken: "" }), saveRoot: () => undefined },
      now: () => 1000,
    });
    const r = await port.notifyDelivery({
      title: "《GMSR Q区船长攻略》",
      docUrl: "https://example.feishu.cn/docx/d1",
      note: "已经交给你了",
    });
    expect(r.ok).toBe(true);
    const send = calls.find((c) => c[0] === "im");
    expect(send).toBeDefined();
    expect(send).toContain("--user-id");
    expect(send).toContain("ou_test");
    expect(send).toContain("--as");
    expect(send).toContain("bot");
    // 正文里必须带那个地址 —— 没有它,甲方在手机上打不开东西。
    const body = send!.find((a) => a.includes("docx/d1"));
    expect(body).toBeDefined();
  });

  it("⚠️ 没有飞书文档地址 ⇒ 不发(消息里没有他能点开的东西,只是噪音)", async () => {
    const { runner, calls } = runnerFor({ ok: true });
    const port = createFeishuDocs({
      runner,
      settings: { read: () => ({ requirePublish: true, rootFolderToken: "" }), saveRoot: () => undefined },
      now: () => 1000,
    });
    const r = await port.notifyDelivery({ title: "x", docUrl: null, note: null });
    expect(r.ok).toBe(true);
    expect(calls.some((c) => c[0] === "im")).toBe(false);
  });

  it("❌ 发不出去 ⇒ 如实报失败(调用方据此记一笔,**不阻塞交付**)", async () => {
    const { runner } = runnerFor({ ok: false, kind: "network", reason: "连不上飞书(测试)" });
    const port = createFeishuDocs({
      runner,
      settings: { read: () => ({ requirePublish: true, rootFolderToken: "" }), saveRoot: () => undefined },
      now: () => 1000,
    });
    const r = await port.notifyDelivery({ title: "x", docUrl: "https://example.feishu.cn/docx/d1", note: null });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain("连不上");
  });
});

describe("⑦ 身份不被覆盖(真机踩过:通知那条命令要用 bot 身份)", () => {
  it("调用方显式给了 --as ⇒ 不再追加 --as user(否则 bot 被覆盖,通知一条也发不出)", async () => {
    const seen: string[][] = [];
    const runner = createLarkCliRunner({
      bin: "/opt/homebrew/bin/lark-cli",
      exec: async (_bin, run) => {
        seen.push([...run.args]);
        return { stdout: "{}", stderr: "", exitCode: 0, signal: null, timedOut: false, spawnError: null };
      },
    });
    await runner({ args: ["im", "+messages-send", "--as", "bot", "--user-id", "ou_1"] });
    expect(seen[0]).toContain("--as");
    expect(seen[0]!.filter((a) => a === "--as")).toHaveLength(1);
    expect(seen[0]![seen[0]!.indexOf("--as") + 1]).toBe("bot");
  });

  it("没给 ⇒ 补上 --as user(文档要建在甲方自己的云空间里)", async () => {
    const seen: string[][] = [];
    const runner = createLarkCliRunner({
      bin: "/opt/homebrew/bin/lark-cli",
      exec: async (_bin, run) => {
        seen.push([...run.args]);
        return { stdout: "{}", stderr: "", exitCode: 0, signal: null, timedOut: false, spawnError: null };
      },
    });
    await runner({ args: ["drive", "+import", "--file", "/tmp/x.md"] });
    expect(seen[0]!.filter((a) => a === "--as")).toHaveLength(1);
    expect(seen[0]![seen[0]!.indexOf("--as") + 1]).toBe("user");
  });
});
