/**
 * 依赖方向哨兵 —— V2 架构的单向分层(设计书 §6.2)
 *
 * 规则:app → features → entities → shared;
 *   · features 不 import app;entities 不 import features/app;
 *   · shared 不 import 任何上层;stores 只被 app/features 消费;
 *   · entities 是纯判据层:无 .tsx、不 import react。
 *
 * 批次 0 时新目录尚未建立(或为空)⇒ 哨兵空转通过;批次 1 起每落一个文件即受管。
 * 仪器自检:合成违规样本必须被抓到(参照 Wave 5「正样本自检」纪律 ——
 * 防止扫描器写坏后「扫描了个寂寞」还返回绿)。
 *
 * ── 2026-12-06(领域模型重构批 4):store 内部的方向 ───────────────
 * `stores/chat.ts`(2000 行)拆成三域:`connection` / `projects` / `conversations`,**互不 import**;
 * 跨域的那一件事(WS 事件分派、断线后的对账)住在 `stores/events.ts` —— 它是**唯一**一个
 * import 三个域的文件,三个域都**不许**反过来引它(否则「只有这一处」就不成立了)。
 * 唯一许可的一条边:对话域 → 连接域(发命令要拿 socket)。项目域、连接域谁都不引。
 * 这一组规则只管这四个文件;`stores/` 下别的 store(如 `settings`)照旧。
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const SRC = join(__dirname, "../../web/src");

/** 上层索引:数值越大越靠上层;规则 = import 的目标层必须 ≤ 自己的层。 */
const LAYERS: Record<string, number> = {
  app: 3,
  features: 2,
  entities: 1,
  shared: 0,
  stores: 2.5, // 与 features 同层:可被 app/features 消费,可 import entities/shared
};

function walkTsFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walkTsFiles(p));
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

function layerOf(file: string): { layer: string; rest: string } | null {
  const rel = file.slice(SRC.length + 1).replace(/\\/g, "/");
  const head = rel.split("/")[0];
  if (!(head in LAYERS)) return null;
  return { layer: head, rest: rel };
}

/** 从源码提取相对 import 的目标路径(忽略 npm 包与 @shared 别名 —— 后者属外部契约)。 */
function relativeImportsOf(src: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(/from\s+"(\.[^"]+)"/g)) out.push(m[1]);
  for (const m of src.matchAll(/import\s*\(\s*"(\.[^"]+)"\s*\)/g)) out.push(m[1]);
  return out;
}

/** 把相对 import 解析到 src 下的一串路径段(步进 ../;最后一段 = 文件名,带扩展名)。 */
function resolvePath(fromFile: string, spec: string): string[] | null {
  const parts = fromFile.slice(SRC.length + 1).split("/");
  parts.pop(); // 去掉文件名
  const steps = spec.split("/");
  let dir = parts;
  for (const s of steps) {
    if (s === "." || s === "") continue;
    else if (s === "..") dir = dir.slice(0, -1);
    else dir = [...dir, s];
  }
  return dir;
}

/** 相对 import 落在 src 下的哪一层(不在受管的层里 ⇒ null)。 */
function resolveLayer(fromFile: string, spec: string): string | null {
  const dir = resolvePath(fromFile, spec);
  const head = dir === null || dir.length === 0 ? "" : dir[0];
  return head in LAYERS ? head : null;
}

/**
 * store 内部的方向(见文件头):受管的四个文件 → 它许可 import 的同目录 store。
 * 不在表里的 store 文件不受这组规则管。
 */
const STORE_DOMAINS = ["connection", "projects", "conversations"] as const;
const STORE_IMPORTS_ALLOWED: Readonly<Record<string, readonly string[]>> = {
  connection: [],
  projects: [],
  conversations: ["connection"],
  events: STORE_DOMAINS,
};

/** 不带扩展名的文件名(`a/b/c.ts` ⇒ `c`)。 */
function baseNameOf(rel: string): string {
  return (rel.split("/").pop() ?? "").replace(/\.(ts|tsx|js)$/, "");
}

/** `stores/<me>.ts` 里的相对 import 指向 `stores/` 下的哪个文件(不带扩展名;不是 ⇒ null)。 */
function storeTargetOf(fromFile: string, spec: string): string | null {
  const dir = resolvePath(fromFile, spec);
  if (dir === null || dir.length < 2 || dir[0] !== "stores") return null;
  return baseNameOf(dir[dir.length - 1]);
}

/** 判定函数单独导出,供正自检喂合成样本。 */
export function violationsOf(files: { path: string; src: string }[]): string[] {
  const bad: string[] = [];
  for (const f of files) {
    const mine = layerOf(f.path);
    if (!mine) continue;
    // entities 纯判据:无 .tsx、不 import react
    if (mine.layer === "entities") {
      if (f.path.endsWith(".tsx")) bad.push(`${f.path}: entities 不许有 .tsx`);
      if (/from\s+"react"/.test(f.src) || /from\s+"react-dom/.test(f.src))
        bad.push(`${f.path}: entities 不许 import react`);
    }
    for (const spec of relativeImportsOf(f.src)) {
      const target = resolveLayer(f.path, spec);
      if (target === null) continue;
      if (LAYERS[target] > LAYERS[mine.layer]) {
        bad.push(`${f.path}: ${mine.layer} 不许 import 上层 ${target} (${spec})`);
      }
      // stores 的位置:只许 app/features 引它,它只许引 entities/shared。
      // (store 引 store 由下面那条管 —— 三域与 events 之间有许可的边。)
      if (
        target === "stores" &&
        mine.layer !== "app" && mine.layer !== "features" && mine.layer !== "stores"
      ) {
        bad.push(`${f.path}: stores 只许被 app/features 消费`);
      }
      // store 内部:受管的四个文件只许引它许可的同目录 store(见 STORE_IMPORTS_ALLOWED)
      if (mine.layer === "stores") {
        const me = baseNameOf(mine.rest);
        const allowed = STORE_IMPORTS_ALLOWED[me];
        const storeTarget = storeTargetOf(f.path, spec);
        if (allowed !== undefined && storeTarget !== null && !allowed.includes(storeTarget)) {
          bad.push(`${f.path}: stores/${me} 不许 import stores/${storeTarget}`);
        }
      }
    }
  }
  return bad;
}

function collectRealFiles(): { path: string; src: string }[] {
  return walkTsFiles(SRC)
    .filter((p) => layerOf(p) !== null)
    .map((p) => ({ path: p, src: readFileSync(p, "utf8") }));
}

describe("依赖方向哨兵 · 仪器自检(合成违规样本必须被抓到)", () => {
  it("features import app ⇒ 抓", () => {
    const v = violationsOf([
      { path: `${SRC}/features/chat/x.ts`, src: `import { A } from "../../app/App";` },
    ]);
    expect(v.length).toBeGreaterThan(0);
  });
  it("entities import features ⇒ 抓;entities 带 react ⇒ 抓", () => {
    const v = violationsOf([
      { path: `${SRC}/entities/work.ts`, src: `import { B } from "../features/works/panel";\nimport { useState } from "react";` },
    ]);
    expect(v.length).toBe(2);
  });
  it("受管的下层(entities / shared)引 stores ⇒ 抓(两条规则各报一行;stores 引 stores 不走这条)", () => {
    const v = violationsOf([
      { path: `${SRC}/entities/work.ts`, src: `import { S } from "../stores/projects";` },
    ]);
    expect(v).toEqual([
      `${SRC}/entities/work.ts: entities 不许 import 上层 stores (../stores/projects)`,
      `${SRC}/entities/work.ts: stores 只许被 app/features 消费`,
    ]);
    // 「stores 只许被 app/features 消费」对 store 自己不报(它归上一条「store 内部的方向」管)
    expect(violationsOf([{ path: `${SRC}/stores/conversations.ts`, src: `import { a } from "./projects";` }]))
      .toEqual([`${SRC}/stores/conversations.ts: stores/conversations 不许 import stores/projects`]);
  });
  it("shared import entities ⇒ 抓;entities 内 .tsx ⇒ 抓", () => {
    const v = violationsOf([
      { path: `${SRC}/shared/ui/b.tsx`, src: `import { c } from "../../entities/work";` },
      { path: `${SRC}/entities/bad.tsx`, src: `export const x = 1;` },
    ]);
    expect(v.length).toBe(2);
  });
  it("合法分层 ⇒ 零违规(app→features→entities→shared,features→stores)", () => {
    const v = violationsOf([
      { path: `${SRC}/app/App.tsx`, src: `import { C } from "../features/chat/x"; import { S } from "../stores/chat";` },
      { path: `${SRC}/features/chat/x.ts`, src: `import { E } from "../../entities/work"; import { U } from "../../shared/ui/b";` },
      { path: `${SRC}/entities/work.ts`, src: `export const E = 1;` },
      { path: `${SRC}/shared/ui/b.tsx`, src: `export const U = 2;` },
      { path: `${SRC}/stores/conversations.ts`, src: `import { E } from "../entities/work"; import { U } from "../shared/ui/b";` },
    ]);
    expect(v).toEqual([]);
  });

  it("三个域互不 import:项目域 / 连接域引任何域 ⇒ 抓;对话域引项目域 ⇒ 抓", () => {
    const v = violationsOf([
      { path: `${SRC}/stores/projects.ts`, src: `import { useConversationsStore } from "./conversations";` },
      { path: `${SRC}/stores/connection.ts`, src: `import { useProjectsStore } from "./projects.js";` },
      { path: `${SRC}/stores/conversations.ts`, src: `import { useProjectsStore } from "./projects";` },
    ]);
    expect(v).toEqual([
      `${SRC}/stores/projects.ts: stores/projects 不许 import stores/conversations`,
      `${SRC}/stores/connection.ts: stores/connection 不许 import stores/projects`,
      `${SRC}/stores/conversations.ts: stores/conversations 不许 import stores/projects`,
    ]);
  });

  it("域文件引 events ⇒ 抓(「只有一处 import 三个域」不许被反过来破坏)", () => {
    const v = violationsOf([
      { path: `${SRC}/stores/conversations.ts`, src: `export { applyEvent } from "./events";` },
      { path: `${SRC}/stores/connection.ts`, src: `import { x } from "./events";` },
    ]);
    expect(v.length).toBe(2);
    for (const line of v) expect(line).toMatch(/不许 import stores\/events$/);
  });

  it("许可的两条边不抓:对话域 → 连接域;events → 三个域;表外的 store 不受管", () => {
    const v = violationsOf([
      { path: `${SRC}/stores/conversations.ts`, src: `import { useConnectionStore } from "./connection";` },
      { path: `${SRC}/stores/events.ts`, src: `import { a } from "./connection"; import { b } from "./projects"; import { c } from "./conversations";` },
      // `stores/settings.ts` 不在受管的四个里:这条规则不管它
      { path: `${SRC}/stores/settings.ts`, src: `import { useProjectsStore } from "./projects"; import { x } from "./events";` },
    ]);
    expect(v).toEqual([]);
  });
});

describe("依赖方向哨兵 · 真实源码(web/src 的 V2 新层)", () => {
  it("新层(app/features/entities/shared/stores)当前文件全数合规(目录未建 = 空转绿)", () => {
    const files = collectRealFiles();
    // 仪器健康:目录还没建时 files 可能为 0,但违规必须为 0
    expect(violationsOf(files)).toEqual([]);
    // 非空:四个受管的 store 文件都真的在(少一个 ⇒ 上面那组规则扫了个寂寞)
    const names = files.map((f) => baseNameOf(f.path.slice(SRC.length + 1)));
    for (const n of [...STORE_DOMAINS, "events"]) expect(names).toContain(n);
  });

  it("分层规则文本与设计书 §6.2 一致(五层齐全,防规则被静默改弱)", () => {
    expect(Object.keys(LAYERS).sort()).toEqual([
      "app",
      "entities",
      "features",
      "shared",
      "stores",
    ]);
  });

  it("⚠️ 已删除的 `stores/chat` 没有任何残留的 import(值或类型)—— web/src 与 tests 都不许", () => {
    // 2026-12-06 实测:批 4 删掉 `stores/chat.ts` 之后 web 全套照样绿 —— 七个测试文件里留着
    // `import type { Turn } from "@/stores/chat"`。**只类型的导入在运行期被擦掉**,vitest 看不见;
    // 而 tests 不受 tsc 约束 ⇒ 指着一个不存在的模块,没有任何检查会红。
    // 这一条把「模块删了、还有人在 import 它」变成会红的事。
    const dangling = (src: string): boolean =>
      /from\s+["'][^"']*\/stores\/chat["']/.test(src) || /import\s*\(\s*["'][^"']*\/stores\/chat["']/.test(src);
    const offenders: string[] = [];
    for (const root of [SRC, join(__dirname, "..")]) {
      for (const f of walkTsFiles(root)) {
        if (f === __filename) continue; // 本文件的合成样本必须说出那个形状
        if (dangling(readFileSync(f, "utf8"))) offenders.push(f);
      }
    }
    expect(offenders).toEqual([]);
    // 仪器自检:两个形状(静态 / 动态 import)都必须被认出来,别名与相对路径都算
    for (const bad of [
      'import type { Turn } from "@/stores/chat";',
      'import type { Turn } from "../../web/src/stores/chat";',
      'const m = await import("@/stores/chat");',
    ]) {
      expect(dangling(bad), bad).toBe(true);
    }
    // 负样本:同目录下别的 store、注释里提到的历史名字,都不算
    expect(dangling('import { useProjectsStore } from "@/stores/projects";')).toBe(false);
    expect(dangling('import type { Turn } from "@/entities/turn";')).toBe(false);
  });
});
