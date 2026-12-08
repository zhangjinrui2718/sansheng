#!/usr/bin/env python3
"""Wave 2e 变异自检 —— 「语料来源有地址」两条判据各改坏一次,必须实测变红。

纪律(AGENTS.md「三类静默失败」):
  - 变异必须**真的改写语句**(删一行、改正则),不是加个注释;
  - `str.replace` 不匹配时**静默不执行** ⇒ 每一步都断言「原文恰好一次、改后与改前不同」;
  - 复原后断言**与原文逐字相同**(不用 `git checkout --`:未入库的新文件它直接报错);
  - **红只认 Failed Tests**(编译 / 套件级红不算数),且要**点名**是哪条测试变红;
  - runner 覆盖**本波所有判据所在的文件** —— 变异脚本自己也会犯「仪器只看一处」的错
    (2026-10-26,Wave 2d 第一版就栽在这上面)。

用法:`python3 .probe/mutation-wave2e.py`(可带编号:只跑那几条,如 `python3 … M5`)

── 2026-12-07(收尾批)──────────────────────────────────────────
M1–M4 改坏的是「项目坐标」那套机制(`app/deepLink.ts` / `useProjectCoordinate`)。那套机制连同
「界面里有当前项目」这个概念在 2026-12-06(领域模型重构批 4)整体删除:项目与对话都从地址来。
对象不存在了的变异**退役**(表在下面,如实列出);对话坐标的判据由
`.probe/mutation-conversation-page.py` 的 P* 钉。在那之前这四条一直是「改不动、脚本整体报红」。
"""
import io
import re
import subprocess
import sys

TEST_FILES = ["tests/web/deep-link.test.ts", "tests/web/relations-wiring.test.ts"]
META = "web/src/lib/entityMeta.ts"

# (编号, 说明, 文件, 原文, 改成, 期望变红的测试)
CASES = [
    (
        "M5", "语料来源的地址不带项目坐标 ⇒ 半个地址",
        META,
        "    return artifactLocation(chunk.projectId, chunk.artifactId);",
        "    return artifactLocation(\"\", chunk.artifactId);",
        "工件来源 ⇒ 项目详情",
    ),
    (
        "M6", "语料来源渲染成纯文本 ⇒ 没有地址",
        "web/src/features/memory/MemoryPage.tsx",
        '                          <a className="ss-link" href={toHash(sourceTo)} title={sourceTitle}>\n                            {linkLabel}\n                          </a>',
        "                          {linkLabel}",
        "页面把来源渲染成真",
    ),
]

# 退役的条目(纪律:不许静默删 —— 留在表里如实列出,汇总单列)。
RETIRED: dict[str, str] = {
    "M1": "「坐标过期就清掉」(app/deepLink.ts)—— 项目坐标机制于 2026-12-06(领域模型重构批 4)删除。",
    "M2": "「指向空气的地址」也切(app/deepLink.ts)—— 同上;「地址点名的项目不存在」现在的出路是去项目页,"
          "由 tests/web/conversation-address.test.ts(项目不在列表里 ⇒ 去项目页)与 "
          ".probe/mutation-projects-page.py 的 P1(项目明说不存在也不说「找不到」)钉。",
    "M3": "「已经在看它也切」(app/deepLink.ts)—— 同上。",
    "M4": "应用外壳不挂坐标落地(App.tsx 的 useProjectCoordinate)—— 同上,那个 hook 已删。",
    "M7": "「地址带来的换项目不许抹掉选中项」—— 2026-12-05(批 1)退场:项目与选中态都住在地址里;"
          "接班的是 .probe/mutation-projects-page.py 的 R4(换项目不带选中态)与 W1(工作项选中项首帧读地址)。",
    "M8": "同 M7。",
}


def run_tests() -> tuple[set[str], str]:
    p = subprocess.run(["npx", "vitest", "run", *TEST_FILES, "--reporter=verbose"],
                       capture_output=True, text=True, timeout=600)
    out = p.stdout + p.stderr
    if "Transform failed" in out or "Failed Suites" in out:
        return set(), "编译/套件级红(不算数)"
    failed: set[str] = set()
    for line in out.splitlines():
        s = line.strip()
        if s.startswith(("× ", "✗ ", "✕ ")):
            failed.add(s.split(" > ")[-1])
    m = re.search(r"Tests\s+(\d+) failed", out)
    if m is None:
        return failed, "解析不到测试统计(异常退出)" if re.search(r"Tests\s+\d+ passed", out) is None else "全绿(变异没被抓住)"
    return failed, f"Failed Tests = {len(failed)}"


def main() -> int:
    only = {a for a in sys.argv[1:] if a}
    base, detail = run_tests()
    if not detail.startswith("全绿"):
        print(f"基线就是红的 —— 先修好再谈变异({detail})")
        return 1
    print("基线:绿")

    failed_count = 0
    live = [c for c in CASES if not only or c[0] in only]
    for mid, name, path, old, new, expect in live:
        src = io.open(path, encoding="utf-8").read()
        count = src.count(old)
        if count != 1:
            print(f"✗ {mid} {name}:原文出现 {count} 次(要恰好 1 次)—— 变异没施加")
            failed_count += 1
            continue
        mutated = src.replace(old, new, 1)
        assert mutated != src, f"变异没有改动任何字节:{path}"
        io.open(path, "w", encoding="utf-8").write(mutated)
        try:
            failed, detail = run_tests()
        finally:
            # ⚠️ **立刻复原**:下一条必须从干净的树出发。
            io.open(path, "w", encoding="utf-8").write(src)
        back = io.open(path, encoding="utf-8").read()
        assert back == src, f"复原失败:{path}"
        if any(expect in t for t in failed):
            print(f"✓ {mid} {name}:指定测试变红;{detail}")
        else:
            print(f"✗ {mid} {name}:改坏了却是绿的(该断言没生效;{detail})")
            failed_count += 1

    for mid in RETIRED:
        if not only or mid in only:
            print(f"RETIRED: {mid} —— {RETIRED[mid]}")
    tail, detail = run_tests()
    print("复原后:", "绿" if detail.startswith("全绿") else f"红({detail})")
    return 1 if failed_count or not detail.startswith("全绿") else 0


if __name__ == "__main__":
    sys.exit(main())
