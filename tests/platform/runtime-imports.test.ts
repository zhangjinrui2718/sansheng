/**
 * 哨兵:server 侧发出去的 JS 里不许出现 `@shared/*`。
 *
 * ── 治的是什么病 ────────────────────────────────────────────────
 *
 * `@shared/*` 是 tsconfig `paths` 里的**别名**,只在编译期解析。`tsc` 不会把它改写回相对路径 ⇒
 * 一条**值**导入(`import { x } from "@shared/types/platform.js"`,而 `x` 在运行期被用到)
 * 发到 `dist/` 里还是裸的包名,Node 启动直接
 * `ERR_MODULE_NOT_FOUND: Cannot find package '@shared/types'`。
 *
 * 这件事**撞过两次**:
 *   · 2026-10-06(`host/serve.ts` 顶上那段注释)—— 当时写了一条纪律「server 侧禁 value import
 *     `@shared/*`」,可是**没有任何检查会红**;
 *   · 2026-12-06(领域模型重构批 5)—— `tools/conversations.ts` 与 `runtime/projectContext.ts`
 *     各写了一条,`tsc` 全对、`vitest` 全绿(vite 认得这个别名)、`npm run build` 也绿,
 *     而**用 master 的源码构建出来的服务起不来**,直到 2026-12-07 在沙箱里真的启动才撞见。
 *
 * 「代码里写了纪律」不等于「它有读者」—— 这份文件就是那个读者。
 *
 * ── 判据 ────────────────────────────────────────────────────────
 *
 * 逐个文件 `ts.transpileModule`(与构建同一份 compilerOptions):type-only 的导入整条被擦掉,
 * 值导入原样留下。所以「转译产物里还有 `from "@shared/…"`」⇔「构建出来的服务起不来」。
 * 不读源码正则 —— 那会把合法的 `import type` 也判红,判据就成了假的。
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import ts from "typescript";

const ROOT = process.cwd();

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.mts$|\.ts$/.test(name) && !/\.d\.ts$/.test(name)) out.push(full);
  }
  return out;
}

function serverCompilerOptions(): ts.CompilerOptions {
  const config = ts.readConfigFile(join(ROOT, "tsconfig.server.json"), ts.sys.readFile);
  if (config.error) throw new Error(flatten(config.error));
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, ROOT);
  return {
    ...parsed.options,
    noEmit: false,
    declaration: false,
    sourceMap: false,
    inlineSourceMap: false,
    declarationMap: false,
  };
}

function flatten(diag: ts.Diagnostic): string {
  return ts.flattenDiagnosticMessageText(diag.messageText, "\n");
}

/**
 * 转译产物里残留的 `@shared/*` 模块说明符(去重、保持出现次序)。
 * ⚠️ **按语法树找,不按正则**:产物里留着注释,而 `host/serve.ts` 顶上那段注释恰好引用了
 * 当年出错的那一行 —— 按正则扫会把一句「别这么写」的提醒判成违规(第一版就这么红过)。
 */
function aliasImportsInEmittedJs(source: string, fileName: string, options: ts.CompilerOptions): string[] {
  const emitted = ts.transpileModule(source, { compilerOptions: options, fileName }).outputText;
  const sf = ts.createSourceFile(`${fileName}.js`, emitted, ts.ScriptTarget.ESNext, false, ts.ScriptKind.JS);
  const hits: string[] = [];
  const note = (spec: string) => {
    if (spec.startsWith("@shared/") && !hits.includes(spec)) hits.push(spec);
  };
  const visit = (node: ts.Node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier !== undefined
      && ts.isStringLiteral(node.moduleSpecifier)) note(node.moduleSpecifier.text);
    if (ts.isCallExpression(node) && node.arguments.length > 0) {
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === "require";
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword || isRequire) {
        const arg = node.arguments[0];
        if (arg !== undefined && ts.isStringLiteral(arg)) note(arg.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
}

describe("server 侧的转译产物里不许有 @shared/*(别名只在编译期解析)", () => {
  const options = serverCompilerOptions();
  const files = walk(join(ROOT, "src"));

  it("扫到了源码(目录搬走 / 改名时这条先红,不然下面那条是空转)", () => {
    expect(files.length).toBeGreaterThan(100);
  });

  it("src/**/*.ts 逐个转译:没有一条值导入走 @shared/*", () => {
    const offenders = files
      .map((f) => ({ f: relative(ROOT, f), hits: aliasImportsInEmittedJs(readFileSync(f, "utf8"), f, options) }))
      .filter((x) => x.hits.length > 0);
    // 逐条点名(文件 + 它导入了哪个别名),改法只有一种:换成相对路径。
    expect(offenders, offenders.map((x) => `${x.f} → ${x.hits.join(", ")}`).join("\n")).toEqual([]);
  });

  it("自检:值导入 @shared/* 会被抓到;type-only 不会(两条判据都不是恒真)", () => {
    const bad = 'import { CLIENT_FACING_TODO_KINDS } from "@shared/types/platform.js";\nconsole.log(CLIENT_FACING_TODO_KINDS);\n';
    const okTypeOnly = 'import type { ServerEvent } from "@shared/types/platform.js";\nexport type S = ServerEvent;\n';
    const okMixed = 'import { type ServerEvent, todoKindReachesClient } from "../../shared/types/platform.js";\nexport const f = todoKindReachesClient;\n';
    expect(aliasImportsInEmittedJs(bad, "x.ts", options)).toEqual(["@shared/types/platform.js"]);
    expect(aliasImportsInEmittedJs(okTypeOnly, "x.ts", options)).toEqual([]);
    expect(aliasImportsInEmittedJs(okMixed, "x.ts", options)).toEqual([]);
  });

  it("自检:构建配置没变到让上面那条失效(paths 里仍有 @shared/*,且没有把它改成运行期可解析的东西)", () => {
    const config = ts.readConfigFile(join(ROOT, "tsconfig.server.json"), ts.sys.readFile);
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, ROOT);
    const paths = parsed.options.paths ?? {};
    expect(Object.keys(paths)).toContain("@shared/*");
    // tsc 从不改写 paths 别名;哪天构建换成会改写别名的打包器,这份哨兵的前提就变了 —— 这里先红。
    expect(parsed.options.pathsBasePath).toBe(ROOT);
  });
});
