#!/usr/bin/env python3
# 变异自检:.probe/mutation-deliverable-audience.py
# 「交付物分两种(交给甲方 / 内部记录)」批次(2026-11-30,migration 042)的回归有没有真的咬合。
#
# 写法与纪律照抄 .probe/mutation-feishu-deliverables.py:
#   每条变异**真的移除/改写语句**(不是加注释),且:
#   ① 断言「改后那一行确实变了」(str.replace 不匹配时静默不执行 —— 本项目第 2 类静默失败);
#   ② 红的原因必须是 Failed Tests —— Transform failed / Failed Suites(语法/编译错)不算数;
#   ③ 复原按内存原文写回 + 断言逐字相同。
#
# ⚠️ 脚本运行期间会临时改写源码 —— 那段时间**不要同时编辑这些文件**。
# 可选参数 = 只跑指定编号的变异(重跑单条时用:`python3 脚本 A3 A7`)。
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# 本批全部判据所在的文件(runner 必须覆盖全 —— 只跑一个文件会把「改坏了却绿」
# 误判成「没改坏」,Wave 2d 的教训)。
TESTS = [
    "tests/platform/deliverable-audience.test.ts",
    # 工具注册与能力映射的一致性(新工具挂在哪条能力下,被谁持有)
    "tests/platform/client.test.ts",
    "tests/platform/tool-briefs.test.ts",
    "tests/platform/design-conformance.test.ts",
    # 交付 / 发布 / 验收三处读的是同一个判据 —— 动任何一处都要被这几份抓到
    "tests/platform/feishu-publish.test.ts",
    "tests/platform/feishu-host.test.ts",
    "tests/platform/delivery-acceptance.test.ts",
    "tests/platform/dispatcher-rules.test.ts",
    "tests/platform/dispatcher.test.ts",
    "tests/web/deliverables-page.test.ts",
]

ART = "src/platform/storage/repo/artifacts.ts"
DEL = "src/platform/storage/repo/deliveryVerdicts.ts"
DISP = "src/platform/runtime/dispatcher.ts"
TOOL = "src/platform/tools/blackboard.ts"
VIEWS = "src/platform/transport/views.ts"
ENT = "web/src/entities/deliverables.ts"
BOARD = "web/src/features/deliverables/DeliverableBoard.tsx"


def J(*lines: str) -> str:
    """多行锚点:逐行拼,免得转义写错一个空格就静默不匹配。"""
    return "\n".join(lines)


MUTATIONS = [
    # ── 判据本体 ────────────────────────────────────────────────────
    (
        "A1", ART,
        J("export function isForClient(a: Pick<ArtifactRow, \"audience\">): boolean {",
          "  return a.audience !== \"internal\";",
          "}"),
        J("export function isForClient(a: Pick<ArtifactRow, \"audience\">): boolean {",
          "  return true;",
          "}"),
        "「内部记录」的判据失效(内部记录被当成交给甲方的)",
    ),
    (
        "A2", DEL,
        J("  const clientDelivered = delivered.filter((id) => clientIds.has(id));"),
        J("  const clientDelivered = delivered;"),
        "验收清单不再排除内部记录(甲方又会收到一屏工序说明)",
    ),
    (
        "A3", DEL,
        J("  const clientIds = new Set(clientDeliverableIds(db, projectId));"),
        J("  const clientIds = new Set(delivered);"),
        "验收清单的「客户端交付物」集合取错(等于没过滤)",
    ),
    (
        "A4", DEL,
        J("         AND (audience IS NULL OR audience != 'internal')`,"),
        J("         AND audience = 'client'`,"),
        "「没声明」不再算交给甲方(存量交付物会从验收清单里消失)",
    ),
    # ── 规则侧 ──────────────────────────────────────────────────────
    (
        "A5", DISP,
        J("    }).filter((a) => isForClient(a)),"),
        J("    }),"),
        "规则侧不再只认「交给甲方」的交付物(内部记录会被交付、会被发布)",
    ),
    (
        "A6", DISP,
        J("      const scattered = q.unintegratedDeliverables;",
          "      if (scattered.length < 3) return [];"),
        J("      const scattered = q.unintegratedDeliverables;",
          "      if (scattered.length < 99) return [];"),
        "「该整合而没整合」的门槛被抬到 99 ⇒ 这条规则永远不会叫醒人",
    ),
    (
        "A7", DISP,
        J("          hit.set(a.workId, (hit.get(a.workId) ?? 0) + 1);"),
        J("          hit.set(a.id, (hit.get(a.id) ?? 0) + 1);"),
        "「各自独占一棵树」的判据失效(按交付物计数 ⇒ 同一棵树上的多份也算「各自」)",
    ),
    (
        "A7b", DISP,
        J("      if (soloWorkIdsHit.length < 2) return [];"),
        J("      if (soloWorkIdsHit.length < 1) return [];"),
        "门槛降到 1 ⇒ 一个项目交一份独立交付物就被叫醒去「整合」",
    ),
    # ── 写入侧 ──────────────────────────────────────────────────────
    (
        "A8", TOOL,
        J("      if (kind !== \"deliverable\") {"),
        J("      if (false) {"),
        "非交付物也能标 audience(参数错被静默接受)",
    ),
    (
        "A9", TOOL,
        J("      audience = audienceRaw;"),
        J("      audience = null;"),
        "声明的 audience 没落库(内部记录被当成交给甲方的)",
    ),
    # ── 读面 ────────────────────────────────────────────────────────
    (
        "A10", VIEWS,
        J("      total: items.filter(isClient).length,"),
        J("      total: items.length,"),
        "页头「共 N 份」把内部记录也算进去(甲方看到的数字还是 17)",
    ),
    (
        "A11", VIEWS,
        J("      unpublished: items.filter((i) => isCurrent(i) && isClient(i) && i.docRequired && i.docs.length === 0).length,"),
        J("      unpublished: items.filter((i) => isCurrent(i) && i.docRequired && i.docs.length === 0).length,"),
        "「还没放到飞书」的计数把内部记录也算进去",
    ),
    # ── 新工具:改已有交付物的分类(042 的第二半)──────────────────────
    (
        "A14", "src/platform/tools/deliverableClassify.ts",
        J("    ctx.db",
          "      .prepare(`UPDATE artifacts SET audience = ? WHERE id = ?`)",
          "      .run(audienceRaw, id);"),
        J("    // 变异:不写库(声明改了、其实没改 —— 分类是会说话的谎话)"),
        "分类改了却没落库(黑板上还是旧分类)",
    ),
    (
        "A15", "src/platform/tools/deliverableClassify.ts",
        J("    if (audienceRaw === \"client\" && a.audience === \"internal\") {"),
        J("    if (false) {"),
        "内部记录能被模型改成 client(模型替甲方决定「交给甲方」)",
    ),
    # ── 前端 ────────────────────────────────────────────────────────
    (
        "A12", ENT,
        J("      !isInternal(i) &&"),
        J("      true &&"),
        "「待你验收」那一侧不再排除内部记录(甲方还是会看到工序说明)",
    ),
    (
        "A13", BOARD,
        J("        {internal && ("),
        J("        {false && ("),
        "内部记录在页面上不再标出来",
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

    print("\n═══ 变异自检 · 交付物分两种(042)═══")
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
    # ⚠️ **一条都没跑不算通过**(第三类静默失败:坏掉的检查返回了一个看起来正常的答案)。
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
