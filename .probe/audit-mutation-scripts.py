#!/usr/bin/env python3
"""变异脚本台账的静态审计(**只读、只做语法解析,绝不执行任何脚本**)。

    python3 .probe/audit-mutation-scripts.py            # 一张表 + 汇总
    python3 .probe/audit-mutation-scripts.py --stale    # 只列失配的锚点(哪一条、哪个文件、出现几次)

对 `.probe/mutation-*.py` 逐份回答:
  · 条数 / 锚点在不在(靶文件存在、`old` 恰好出现 1 次)/ 收不收编号参数(重跑单条用);
  · 红是不是只认 Failed Tests、变异是不是每条跑完立刻复原。
  (「原文恰好一次」的断言这里**不判** —— 它常写在下一行,正则判不准;判不准的事实不印。)

⚠️ **为什么只做语法解析**:2026-12-07 的第一版用 `runpy.run_path` 把脚本当模块加载,
而 `mutation-batch0.py` 没有 `if __name__ == "__main__"` 守卫 —— 「审计」当场真跑了它的 5 条变异
(它自己复原了,但那 5 次里仓库是坏的)。**任何人不许把变异脚本 import / runpy 进来。**

清单的取法:顶层赋值的元组列表(`MUTATIONS` / `CASES` / …),元素里的路径、old、new 用一个小求值器
解析(常量 / 模块级常量名 / 字符串拼接 / f-string 的常量段),**逐个元素求值**——一份清单里有一条
引用了运行期才有的值(先读盘再改的 `orig_x`),其余各条不该跟着「取不出」。解析不了的如实列出,不猜。
「逐条复原」的判法:循环体里(含内层 try/finally)有写盘调用,或调用了**本脚本里会写盘的函数**。
"""
import ast
import glob
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PROBE = os.path.join(ROOT, ".probe")
PATH_RE = re.compile(r"\.(ts|tsx|mts|md|py|mjs|css|sql|json)$")


class _Unresolved:
    pass


_UNRESOLVED = _Unresolved()


def is_path(s: object) -> bool:
    return isinstance(s, str) and "\n" not in s and len(s) < 140 and PATH_RE.search(s) is not None


def literal(node: ast.AST, env: dict[str, object]):
    """小求值器:常量 / 名字 / 拼接 / f-string / 元组 / 列表。解析不了返回 _UNRESOLVED。"""
    if isinstance(node, ast.Constant):
        return node.value
    if isinstance(node, ast.Name):
        return env.get(node.id, _UNRESOLVED)
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add):
        a, b = literal(node.left, env), literal(node.right, env)
        return _UNRESOLVED if a is _UNRESOLVED or b is _UNRESOLVED else a + b
    if isinstance(node, ast.JoinedStr):
        parts = []
        for v in node.values:
            p = literal(v, env) if isinstance(v, ast.Constant) else (
                literal(v.value, env) if isinstance(v, ast.FormattedValue) else _UNRESOLVED)
            if p is _UNRESOLVED:
                return _UNRESOLVED
            parts.append(str(p))
        return "".join(parts)
    if isinstance(node, (ast.Tuple, ast.List)):
        items = [literal(e, env) for e in node.elts]
        return _UNRESOLVED if any(i is _UNRESOLVED for i in items) else tuple(items)
    if isinstance(node, ast.Dict):
        out: dict[object, object] = {}
        for k, v in zip(node.keys, node.values):
            kk, vv = literal(k, env), literal(v, env)
            if kk is _UNRESOLVED or vv is _UNRESOLVED:
                return _UNRESOLVED
            out[kk] = vv
        return out
    return _UNRESOLVED


def retired_ids(tree: ast.Module) -> set[str]:
    """顶层 `RETIRED = {...}` 的键 —— 脚本对这些条目只列不跑(等价变异 / 规则已换),不算锚点失配。"""
    for node in tree.body:
        # `RETIRED = {...}` 与 `RETIRED: dict[str, str] = {...}` 两种写法
        if isinstance(node, (ast.Assign, ast.AnnAssign)) and node.value is not None \
                and getattr(node.targets[0] if isinstance(node, ast.Assign) else node.target, "id", "") == "RETIRED":
            val = literal(node.value, module_constants(tree))
            if isinstance(val, dict):
                return {str(k) for k in val}
    return set()


def module_constants(tree: ast.Module) -> dict[str, object]:
    """顶层 `NAME = <能静态求值的表达式>`。"""
    out: dict[str, object] = {}
    for node in tree.body:
        if isinstance(node, ast.Assign):
            val = literal(node.value, out)
            if val is not _UNRESOLVED:
                for t in node.targets:
                    if isinstance(t, ast.Name):
                        out[t.id] = val
    return out


def cases_of(tree: ast.Module) -> tuple[list[tuple[str, str, str, str]], list[str]]:
    """(清单, 解析不了的元素)。清单元素 = (编号, 靶文件, old, new)。"""
    env = module_constants(tree)
    out: list[tuple[str, str, str, str]] = []
    unresolved: list[str] = []
    for node in tree.body:
        if not isinstance(node, ast.Assign) or not isinstance(node.value, (ast.List, ast.Tuple)):
            continue
        name = getattr(node.targets[0], "id", "?")
        for idx, element in enumerate(node.value.elts):
            if not isinstance(element, ast.Tuple):
                continue
            items = [literal(e, env) for e in element.elts]
            if any(i is _UNRESOLVED for i in items):
                unresolved.append(f"{name}[{idx}]")
                continue
            pi = next((i for i, x in enumerate(items) if is_path(x)), None)
            if pi is None or pi + 2 >= len(items):
                continue
            path, old, new = items[pi], items[pi + 1], items[pi + 2]
            if not (isinstance(old, str) and isinstance(new, str)) or old == new:
                continue
            ident = str(items[0]) if pi > 0 and isinstance(items[0], (str, int)) else f"#{len(out) + 1}"
            out.append((ident, path, old, new))
    return out, unresolved


def opened_for_writing(call: ast.AST) -> bool:
    """`open(p, "w"…)` / `io.open(p, "w"…)`。"""
    if not isinstance(call, ast.Call) or len(call.args) < 2:
        return False
    f = call.func
    is_open = (isinstance(f, ast.Name) and f.id == "open") or (
        isinstance(f, ast.Attribute) and f.attr == "open")
    m = call.args[1]
    return is_open and isinstance(m, ast.Constant) and isinstance(m.value, str) and "w" in m.value


def is_disk_write(call: ast.AST) -> bool:
    """`p.write_text(…)` / `p.write_bytes(…)` / `open(p, "w")` / `io.open(p, "w").write(…)`。"""
    if not isinstance(call, ast.Call):
        return False
    f = call.func
    if isinstance(f, ast.Attribute) and f.attr in ("write_text", "write_bytes"):
        return True
    if opened_for_writing(call):
        return True
    return isinstance(f, ast.Attribute) and f.attr == "write" and opened_for_writing(f.value)


RUN_RE = re.compile(r"run|vitest|pytest|check", re.I)
ORIG_RE = re.compile(r"orig|src0|backup|saved|before|raw|text0|base", re.I)


def call_name(call: ast.Call) -> str:
    f = call.func
    return f.id if isinstance(f, ast.Name) else (f.attr if isinstance(f, ast.Attribute) else "")


def is_restore_write(call: ast.AST) -> bool:
    """写盘,**而且写的像是原文**:实参是 `original` / `orig` / `src` / `data` / `bytes` 这类名字,
    或者是 `io.open(p, "w").write(x)` 里的 x。「写变异」(`write_text(mutated)`)不算。"""
    if not isinstance(call, ast.Call):
        return False
    f = call.func
    args: list[ast.AST] = []
    if isinstance(f, ast.Attribute) and f.attr in ("write_text", "write_bytes"):
        args = list(call.args)
    elif isinstance(f, ast.Attribute) and f.attr == "write" and isinstance(f.value, ast.Call) \
            and opened_for_writing(f.value):
        args = list(call.args)
    elif opened_for_writing(call):
        # `with open(p, "w") as fh: fh.write(original)` —— 这次调用本身写不出内容,交给后面的 .write 认
        return False
    else:
        return False
    if not args:
        return False
    a = args[0]
    while isinstance(a, ast.Subscript):      # `originals[rel]` / `orig[path]` —— 看底下的名字
        a = a.value
    name = a.id if isinstance(a, ast.Name) else (call_name(a) if isinstance(a, ast.Call) else "")
    return ORIG_RE.search(name) is not None or name in (
        "data", "bytes", "content", "text", "body", "snapshot", "copy",
        "src", "source", "original",       # `src = 读盘(); … write_text(src)` 这种最朴素的命名(2026-12-07 补)
    )


def restore_each(tree: ast.Module) -> bool:
    """循环体里**跑完测试之后**还有一处写盘(直接写,或调了一个会写盘的函数)。

    ⚠️ 这是启发式,两种已知误判:① 把「循环里跑完测试后写日志 / 写结果文件」认成复原;
    ② 复原写的是别的名字。所以汇总里这一列叫「没查到…(要人工看)」,不叫「没有」——
    判不准就说判不准。但第一种方向的错(把整批复原认成逐条)不会再犯:写变异的那次写盘在跑测试**之前**。
    """
    parents: dict[ast.AST, ast.AST] = {}
    for n in ast.walk(tree):
        for child in ast.iter_child_nodes(n):
            parents[child] = n

    def inside_loop(node: ast.AST) -> bool:
        cur = node
        while cur in parents:
            cur = parents[cur]
            if isinstance(cur, (ast.For, ast.While)):
                return True
        return False

    # 会写盘、且自己不跑测试的函数(复原用的辅助函数)
    writer_fns = set()
    for n in ast.walk(tree):
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) and not RUN_RE.search(n.name):
            if any(isinstance(c, ast.Call) and is_disk_write(c) for c in ast.walk(n)):
                writer_fns.add(n.name)

    def restores_inside(fn) -> bool:
        """这个函数的身体里:跑测试**之后**有一处写回原文(`is_restore_write`,不是随便一次写盘)。"""
        calls = sorted(
            (c for c in ast.walk(fn) if isinstance(c, ast.Call)),
            key=lambda c: (c.lineno, c.col_offset),
        )
        run_at = next((i for i, c in enumerate(calls) if RUN_RE.search(call_name(c))), None)
        return run_at is not None and any(is_restore_write(c) for c in calls[run_at + 1:])

    for loop in (n for n in ast.walk(tree) if isinstance(n, (ast.For, ast.While))):
        calls = sorted(
            (c for c in ast.walk(loop) if isinstance(c, ast.Call)),
            key=lambda c: (c.lineno, c.col_offset),
        )
        run_at = next((i for i, c in enumerate(calls) if RUN_RE.search(call_name(c))), None)
        if run_at is None:
            continue
        for c in calls[run_at + 1:]:
            if is_disk_write(c) or (call_name(c) in writer_fns and not RUN_RE.search(call_name(c))):
                return True
        # 「变异 → 跑测试 → 写回原文」整个写在一个方法里、循环只调它(`for m in MUTATIONS: m.run()`,
        # `mutation-text-budget.py` 就是这种):循环节点本身看不到写盘,进那个方法的身体里看。
        fn = next((n for n in ast.walk(tree)
                   if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))
                   and n.name == call_name(calls[run_at])), None)
        if fn is not None and restores_inside(fn):
            return True
    return False


def main() -> int:
    only_stale = "--stale" in sys.argv
    verbose = "-v" in sys.argv
    rows = []
    for path in sorted(glob.glob(os.path.join(PROBE, "mutation-*.py"))):
        name = os.path.basename(path)[len("mutation-"):-3]
        src = open(path, encoding="utf-8").read()
        try:
            tree = ast.parse(src)
        except SyntaxError as e:
            rows.append((name, None, f"语法错误:{e.msg}(第 {e.lineno} 行)", []))
            continue
        feats = {
            "ids": "sys.argv" in src,
            "failed_only": ("Failed Tests" in src or "Failed Suites" in src or "Transform failed" in src
                            or "failed_tests" in src or "red_for_the_right_reason" in src),
            "guard": "__main__" in src,
            "restore_each": restore_each(tree),
        }
        cases, unresolved = cases_of(tree)
        retired = retired_ids(tree)
        n_retired = sum(1 for c in cases if c[0] in retired)
        stale = []
        for ident, rel, old, _new in cases:
            if ident in retired:
                continue
            fp = os.path.join(ROOT, rel)
            if not os.path.isfile(fp):
                stale.append((ident, rel, "文件不存在", ""))
                continue
            c = open(fp, encoding="utf-8").read().count(old)
            if c != 1:
                stale.append((ident, rel, f"出现 {c} 次", old[:60].replace("\n", "⏎")))
        rows.append((name, feats, unresolved and f"解析不了:{' '.join(unresolved[:6])}" or "", stale))
        if not only_stale:
            n = len(cases)
            mark = "" if n > 0 and not stale and not unresolved else (
                "  ← 锚点失配" if stale else ("  ← 取不出清单" if n == 0 else "  ← 有解析不了的元素"))
            f = feats
            print(f"{name:26s} {n:4d} 条  锚点在 {n - len(stale) - n_retired:4d}(另退役 {n_retired})  "
                  f"ids {'✓' if f['ids'] else '·'}  "
                  f"只认Failed {'✓' if f['failed_only'] else '·'}  逐条复原 {'✓' if f['restore_each'] else '·'}  "
                  f"main守卫 {'✓' if f['guard'] else '✗'}{mark}")
    parsed = [r for r in rows if r[1] is not None]
    clean = [r[0] for r in parsed if r[3] == [] and r[2] == ""]
    stale_any = [r[0] for r in parsed if r[3]]
    print("=" * 104)
    print(f"共 {len(rows)} 份;锚点全部在位 {len(clean)} 份;有失配 {len(stale_any)} 份: {' '.join(stale_any)}")
    weak = [r[0] for r in parsed if not r[1]["restore_each"]]
    print("没查到「逐条复原」写法的(要人工看):", " ".join(weak) or "(无)")
    nog = [r[0] for r in parsed if not r[1]["guard"]]
    print("没有 __main__ 守卫的(不许 import / runpy):", " ".join(nog) or "(无)")
    if only_stale or verbose:
        print("-" * 104)
        for name, f, note, stale in rows:
            if note:
                print(f"{name:24s} {note}")
            for ident, rel, why, head in stale:
                print(f"{name:24s} {ident:8s} {rel:50s} {why}  「{head}」")
    return 0


if __name__ == "__main__":
    sys.exit(main())
