#!/usr/bin/env python3
# 变异自检:.probe/mutation-feishu-deliverables.py
# 「交付物放到飞书」批次(2026-11-29,migration 041:飞书文档 + 交付物页)的回归有没有真的咬合。
#
# 写法与纪律照抄 .probe/mutation-duties.py:
#   每条变异**真的移除/改写语句**(不是加注释),且:
#   ① 断言「改后那一行确实变了」(str.replace 不匹配时静默不执行 —— 本项目第 2 类静默失败);
#   ② 红的原因必须是 Failed Tests —— Transform failed / Failed Suites(语法/编译错)不算数;
#   ③ 复原按内存原文写回 + 断言逐字相同。
#
# ⚠️ 脚本运行期间会临时改写源码 —— 那段时间**不要同时编辑这些文件**。
# 可选参数 = 只跑指定编号的变异(重跑单条时用:`python3 脚本 F3 F7`)。
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# 本批全部判据所在的文件(runner 必须覆盖全 —— 只跑一个文件会把「改坏了却绿」
# 误判成「没改坏」,Wave 2d 的教训)。
TESTS = [
    # 进程层分类 / 拆表 / 读回核对
    "tests/platform/feishu-docs.test.ts",
    # 工具、规则、交付条件、读面
    "tests/platform/feishu-publish.test.ts",
    # 宿主级端到端 + 设置往返
    "tests/platform/feishu-host.test.ts",
    # 界面:交付物页、导航、飞书链接
    "tests/web/deliverables-page.test.ts",
    # 计数哨兵与设计文档一致性(加了一个能力 / 一个工具 / 一条规则 ⇒ 这几处要跟着动)
    "tests/platform/client.test.ts",
    "tests/platform/tool-briefs.test.ts",
    "tests/platform/dispatcher-rules.test.ts",
    "tests/platform/design-conformance.test.ts",
    "tests/platform/reset.test.ts",
    "tests/web/text-budget.test.ts",
    "tests/web/about-page.test.ts",
    "tests/web/app-route.test.ts",
]


def J(*lines: str) -> str:
    """多行锚点:逐行拼,免得转义写错一个空格就静默不匹配。"""
    return "\n".join(lines)


LARK = "src/platform/feishu/larkCli.ts"
MD = "src/platform/feishu/markdown.ts"
DOCS = "src/platform/feishu/docs.ts"
PORT = "src/platform/feishu/port.ts"
REPO = "src/platform/storage/repo/deliverablePublications.ts"
TOOL = "src/platform/tools/deliverable.ts"
DISP = "src/platform/runtime/dispatcher.ts"
VIEWS = "src/platform/transport/views.ts"
HTTP = "src/platform/transport/http.ts"
SETT = "src/platform/infra/settings.ts"
ENTITY = "web/src/entities/deliverables.ts"
BOARD = "web/src/features/deliverables/DeliverableBoard.tsx"
RAIL = "web/src/components/shell/HistoryRail.tsx"

MUTATIONS = [
    # ── 进程层:失败分类 ───────────────────────────────────────────────
    (
        "F1", LARK,
        J('  if (exitCode === 3 || envelope?.type === "authorization") {'),
        J('  if (false) {'),
        "「没登录 / 缺权限」不再归成 auth(会被当成内容问题去烧模型额度)",
    ),
    (
        "F2", LARK,
        J('  if (exitCode === 4 || exitCode === 5) {'),
        J('  if (false) {'),
        "「连不上」不再归成 network(平台会去重试而不是停下来等)",
    ),
    (
        "F3", LARK,
        J('  if (envelope?.code === RATE_LIMIT_CODE) {'),
        J('  if (false) {'),
        "飞书限流不再归成 rate_limit",
    ),
    (
        "F4", LARK,
        J('  if (exitCode === 10 || envelope?.type === "confirmation") {'),
        J('  if (false) {'),
        "要人工确认的高风险操作(退出码 10)不再单独归类",
    ),
    (
        "F5", LARK,
        J("      const args = run.args.includes(\"--as\")",
          "        ? [...run.args]",
          "        : [...run.args, \"--as\", \"user\"];"),
        J("      const args = run.args.includes(\"--as\")",
          "        ? [...run.args]",
          "        : [...run.args];"),
        "命令不再显式带身份(文档可能建到 bot 名下,甲方在手机上看不到)",
    ),
    (
        "F6", LARK,
        J("  const parsed = parseSuccess(r.stdout, run.shape ?? \"envelope\");",
          "  if (parsed === null) {"),
        J("  const parsed = { ok: true } as unknown as null;",
          "  if (parsed === null) {"),
        "输出不是 JSON 时不再判失败(一次看不懂的输出被当成成功)",
    ),
    # ── 拆表与读回核对 ───────────────────────────────────────────────
    (
        "F7", MD,
        J("      const rowsPerChunk = Math.max(1, Math.floor(maxCells / cols) - 1);"),
        J("      const rowsPerChunk = Math.max(1, rows.length);"),
        "过大的表不再拆(飞书导入会把它连同后面的内容一起丢掉)",
    ),
    (
        "F8", MD,
        J("  const fetchedLetters = lettersOf(",
          "    fetched.replace(FETCH_TITLE, \" \").replace(HTML_TAG, \" \").replace(HTML_ENTITY, \" \"),",
          "  );"),
        J("  const fetchedLetters = lettersOf(fetched);"),
        "读回的那一侧不剥标签(飞书给的是带标签的 Markdown ⇒ 指纹永远对不上)",
    ),
    (
        "F9", MD,
        J("  const letters = sourceLetters(source, ext);",
          "  if (letters.length < TAIL_KEY_MIN) return null;"),
        J("  const letters = sourceLetters(source, ext);",
          "  if (letters.length < 0) return null;"),
        "太短的文档也拿来做核对(指纹会撞)",
    ),
    # ── 端口:健康与退避 ───────────────────────────────────────────────
    (
        "F10", DOCS,
        J('    const wasDown = health.state === "unavailable";'),
        J('    const wasDown = false;'),
        "同一轮故障里每探一次失败就重播一次通知",
    ),
    (
        "F11", DOCS,
        J("      if (health.state === \"ready\" && health.checkedAt !== null && n - health.checkedAt < ttl) {",
          "        return Promise.resolve(health);",
          "      }"),
        J("      if (false) {",
          "        return Promise.resolve(health);",
          "      }"),
        "探通之后不缓存(每次刷新设置页都去敲一次飞书)",
    ),
    # ── 仓储:「已放到飞书」的判据 ─────────────────────────────────────
    (
        "F12", REPO,
        J("       WHERE project_id = ? AND status = 'ok'`,"),
        J("       WHERE project_id = ?`,"),
        "「已放到飞书」把不完整的那次也算进去(残缺的文档会被交付出去)",
    ),
    (
        "F13", REPO,
        J('  return a.kind === "deliverable" && a.deliverableType === "html_report";'),
        J('  return a.kind === "deliverable";'),
        "代码服务也被算成「必须放到飞书的文档」(它的主体是仓库坐标,不是文档)",
    ),
    # ── 工具 ────────────────────────────────────────────────────────
    (
        "F14", TOOL,
        J("    if (a.status !== \"accepted\") {"),
        J("    if (false) {"),
        "没定稿的交付物也能发到飞书",
    ),
    (
        "F15", TOOL,
        J("    if (!needsFeishuDoc(a)) {"),
        J("    if (false) {"),
        "代码服务 / 存量交付物也走「放到飞书」这条路",
    ),
    (
        "F16", TOOL,
        J("    const done = prior.find((p) => p.status === \"ok\");",
          "    if (done !== undefined) {"),
        J("    const done = undefined;",
          "    if (done !== undefined) {"),
        "同一份内容被反复发(飞书里堆出一堆重复文档)",
    ),
    (
        "F17", TOOL,
        J("    const broken = prior.find((p) => p.status === \"incomplete\");",
          "    if (broken !== undefined && args[\"retryIncomplete\"] !== true) {"),
        J("    const broken = undefined;",
          "    if (broken !== undefined && args[\"retryIncomplete\"] !== true) {"),
        "导入不完整之后照样拿同样的内容重发",
    ),
    (
        "F18", TOOL,
        J("    if (port === undefined) return fail(\"internal\", ASSEMBLY_PROBLEM);"),
        J("    if (port === undefined) return ok(\"假装发出去了\");"),
        "没接飞书端口时假装成功(「声明必须有读者」被打破)",
    ),
    (
        "F19", TOOL,
        J("      const r = readArtifactBody(access, a.bodyPath);"),
        J("      const r = { ok: true as const, value: \"\" };"),
        "读不到交付物正文时当成空正文发出去",
    ),
    # ── 规则与交付条件 ───────────────────────────────────────────────
    (
        "F20", DISP,
        J("      if (q.feishu === undefined || !q.feishu.required || !q.feishu.ready) return [];"),
        J("      if (false) return [];"),
        "飞书不通 / 开关关着时也照样叫醒项目经理(每 10 秒撞一次墙)",
    ),
    (
        "F21", DISP,
        J("        if (awaitsFeishuDoc(a, q.feishu, q.publishedDocIds)) continue;"),
        J("        if (false) continue;"),
        "没放到飞书的文档交付物照样被交付给甲方(平台保证被打破)",
    ),
    (
        "F22", DISP,
        J("  if (gate === undefined || !gate.required) return true;",
          "  const row = getArtifact(deps.db, artifactId);",
          "  if (row === null || !needsFeishuDoc(row)) return true;",
          "  if (okPublishedArtifactIds(deps.db, deps.projectId).has(artifactId)) return true;"),
        J("  if (gate === undefined || !gate.required) return true;",
          "  return true;",
          "  const row = getArtifact(deps.db, artifactId);",
          "  if (row === null || !needsFeishuDoc(row)) return true;",
          "  if (okPublishedArtifactIds(deps.db, deps.projectId).has(artifactId)) return true;"),
        "开交付线前不再判「放到飞书没有」(平台保证在那儿被打破)",
    ),
    (
        "F23", DISP,
        J("  return gate !== undefined && gate.required && needsFeishuDoc(a) && !publishedDocIds.has(a.id);"),
        J("  return gate !== undefined && gate.required && needsFeishuDoc(a);"),
        "「已放到飞书」的终止判据失效(发过一次就一直被当成没发)",
    ),
    (
        "F24", DISP,
        J("    ...(docs.length > 0",
          "      ? [`- **飞书文档(交给甲方时把地址原样给他)**:${docs.map((d) => d.url).join(\" ; \")}`]",
          "      : needsFeishuDoc(a)",
          "        ? [\"- ⚠️ 这份文档**没放到飞书**(设置里没开「必须先放到飞书」)—— 甲方只能在三生界面里看正文\"]",
          "        : []),"),
        J("    ...([]),"),
        "交付那一轮的任务正文里不再带飞书地址(业务经理拿不到地址给甲方)",
    ),
    # ── 读面 ────────────────────────────────────────────────────────
    (
        "F25", VIEWS,
        J("    unpublished: items.filter((i) => isCurrent(i) && isClient(i) && i.docRequired && i.docs.length === 0).length,"),
        J("    unpublished: 0,"),
        "「还没放到飞书」的计数恒为 0(页面上看不出有活没发)",
    ),
    (
        "F26", VIEWS,
        J("      awaitingAcceptance: actionableAcceptance(row, acceptance).length,"),
        J("      awaitingAcceptance: 0,"),
        "「待你验收」的计数恒为 0(左栏徽标与页面全空)",
    ),
    (
        "F27", VIEWS,
        J('    const docs = (byArtifact.get(a.id) ?? []).filter((p) => p.status === "ok").map(toDocView);'),
        J('    const docs = (byArtifact.get(a.id) ?? []).map(toDocView);'),
        "不完整的发布也列成文档(甲方点开一份缺了尾巴的)",
    ),
    (
        "F28", HTTP,
        J('  app.get("/api/projects/:id/deliverables", (c) => {'),
        J('  app.get("/api/projects/:id/deliverables_DISABLED", (c) => {'),
        "交付物页的数据接口被摘掉(页面读不到)",
    ),
    # ── 设置 ────────────────────────────────────────────────────────
    (
        "F29", SETT,
        J('    requirePublish: raw === undefined ? d.requirePublish : typeof raw === "boolean" ? raw : d.requirePublish,'),
        J('    requirePublish: false,'),
        "「文档交付物必须先放到飞书」被读成关着(平台保证失效)",
    ),
    # ── 身份不被覆盖(真机踩过)──────────────────────────────────────
    (
        "F38", LARK,
        J("      const args = run.args.includes(\"--as\")",
          "        ? [...run.args]",
          "        : [...run.args, \"--as\", \"user\"];"),
        J("      const args = [...run.args, \"--as\", \"user\"];"),
        "调用方显式指定的身份被覆盖(通知那条命令变成甲方给自己发消息)",
    ),
    # ── 交付通知(043)────────────────────────────────────────────────
    (
        "F35", DOCS,
        J("      if (input.docUrl === null || input.docUrl === \"\") {",
          "        return { ok: true, value: undefined };",
          "      }"),
        J("      if (false) {",
          "        return { ok: true, value: undefined };",
          "      }"),
        "没有飞书文档地址时也发消息(甲方在手机上收到一条打不开的东西)",
    ),
    (
        "F36", DOCS,
        J("        args: [\"im\", \"+messages-send\", \"--as\", \"bot\", \"--user-id\", openId, \"--markdown\", lines.join(\"\\n\")],"),
        J("        args: [\"im\", \"+messages-send\", \"--as\", \"bot\", \"--user-id\", openId],"),
        "消息正文里不再带飞书文档地址(甲方在手机上收到一条没链接的消息)",
    ),
    (
        "F37", DISP,
        J("          const notice = await deps.notifyDelivery?.(todo.target);"),
        J("          const notice = null;"),
        "交付时不再给甲方发飞书通知(手机上的那条提醒没了)",
    ),
    # ── 前端 ────────────────────────────────────────────────────────
    (
        "F30", ENTITY,
        J('  return view.counts.awaitingAcceptance > 0 ? "awaiting" : "all";'),
        J('  return "all";'),
        "默认视图永远是「全部」(有等你验收的也不先给你看)",
    ),
    (
        "F31", ENTITY,
        J('  if (filter === "all") return items;',
          "  return items.filter(",
          "    (i) =>",
          "      !isInternal(i) &&",
          "      deliverableStateOf(i.artifact) === \"awaiting\" &&",
          "      i.artifact.acceptance?.projectClosed === false,",
          "  );"),
        J('  if (filter === "all") return items;',
          "  return items;"),
        "「待你验收」那一侧不再筛选",
    ),
    (
        "F32", ENTITY,
        J('  if (row.docs.length > 0) return { kind: "published" };'),
        J('  if (false) return { kind: "published" };'),
        "已经放到飞书的交付物不再显示「在飞书打开」",
    ),
    (
        "F33", BOARD,
        J("            在飞书打开 ↗"),
        J("            打开"),
        "飞书链接的文案被换掉(界面上一眼看不出那是飞书文档)",
    ),
    (
        "F34", RAIL,
        J('              {p.counts.pendingAcceptance > 0 && ('),
        J('              {false && ('),
        "左栏项目行上的「待验收」徽标不再出现",
    ),
]


def run_vitest() -> tuple[bool, str]:
    cmd = ["npx", "vitest", "run", *TESTS, "--reporter=dot"]
    try:
        p = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, timeout=900)
    except subprocess.TimeoutExpired:
        return False, "vitest 900s 超时(挂死)"
    out = p.stdout + p.stderr
    if "Transform failed" in out or "Failed Suites" in out:
        return False, "编译/套件级红(不算数 —— 判据根本没被问到)\n" + out[-1500:]
    m = re.search(r"Tests\s+(\d+) failed", out)
    if m is not None:
        return True, f"红(Failed Tests = {m.group(1)})"
    if re.search(r"Tests\s+\d+ passed", out):
        return False, "全绿(变异没被抓住)\n" + out[-1200:]
    return False, "解析不到测试统计(异常退出)\n" + out[-1500:]


def main() -> int:
    only = set(sys.argv[1:])
    originals: dict[str, str] = {}
    results: list[tuple[str, str, bool, str]] = []
    for mid, path, old, new, note in MUTATIONS:
        if only and mid not in only:
            continue
        full = ROOT / path
        src = full.read_text()
        if path not in originals:
            originals[path] = src
        if old not in src:
            results.append((mid, note, False, "变异点找不到(判据或实现已漂移 —— 先修脚本)"))
            continue
        mutated = src.replace(old, new, 1)
        assert mutated != src, f"{mid} 替换后与原文相同(变异没发生)"
        full.write_text(mutated)
        try:
            ok, detail = run_vitest()
        finally:
            full.write_text(originals[path])
        results.append((mid, note, ok, detail if not ok else "红 ✔"))

    print("\n═══ 变异自检 · 交付物放到飞书(041)═══")
    bad = 0
    for mid, note, ok, detail in results:
        mark = "🔴 变红" if ok else "🟢 漏网"
        if not ok:
            bad += 1
        tail = "\n       ".join((detail or "").splitlines()[:6])
        print(f"{mark}  {mid}  {note}\n       {tail}")
    for path, src in originals.items():
        now = (ROOT / path).read_text()
        if now != src:
            print(f"⚠️  {path} 复原不完整")
            bad += 1
    # ⚠️ **一条都没跑不算通过**:编号一条都没匹配、脚本却报「0/0 条变异实测变红」——
    # 那���第三类静默失败(坏掉的检查返回了一个看起来正常的答案)。
    if len(results) == 0:
        unknown = sorted(only - {m[0] for m in MUTATIONS}) if only else []
        reason = f"这些编号不存在:{', '.join(unknown)}" if unknown else "变异表是空的"
        print(f"\n⚠️  一条变异都没跑 —— {reason}")
        return 1
    print(f"\n结论:{len(results) - bad}/{len(results)} 条变异实测变红"
          + (" —— 判据有牙 ✅" if bad == 0 else f" —— 有 {bad} 条没咬合 ❌"))
    return 0 if bad == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
