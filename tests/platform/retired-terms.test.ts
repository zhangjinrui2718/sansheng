/**
 * 现行词汇与目录:退场的名字不许以**现行写法**回来(2026-12-07 收尾批)。
 *
 * ── 为什么要有这一份 ──────────────────────────────────────────
 * 「接待会话」是 2026-12-06 之前对「没挂项目的那条对话」的叫法:全局只有一条、立项时被搬走再删掉。
 * 领域模型重构(批 2–5)之后那个东西不存在了 —— 没挂项目的对话可以有很多条、立项不改写历史、
 * 业务经理在那种对话里也能办任何一个项目的事。可旧词在源码 / 测试里留着近三百处,其中
 * 有几句是**模型读得到的拒绝文案**,还在说「接待阶段只做两件事」—— 那已经是假话。
 *
 * ── 判据 ────────────────────────────────────────────────────
 *   ① `src/` `shared/` `web/src/` 里,**不在「」里的**「接待会话 / 接待模式 / 接待阶段 / 接待能力」
 *      不许出现。「」里的写法是在**点名那个已经退场的旧东西**(前身 / 被取代 / 随之删除),保留 ——
 *      历史要读得出当时的名字。标识符(`INTAKE_CAPABILITIES` / `isIntakeCapability`)不在本判据里:
 *      改名是另一批的事。
 *   ② `web/src/routes/` 这个目录不许回来:页面区块只在 `features/<域>/`(2026-12-07 把最后五个
 *      页面文件搬了过去并删了目录)—— 两处都能放页面,下一个人就会放错。
 *
 * ⚠️ 扫描带着自检:规则真的认得旧写法(把一句旧文案喂给判据,它必须报出来),
 * 而且「」里的写法必须放行 —— 否则一条永远为空的名单也会让这里全绿(仪器对着空气)。
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = process.cwd();
const SCAN_ROOTS = ["src", "shared", "web/src"] as const;

/** 不在「」里的旧词。lookbehind 而不是先剥引号:只看紧挨着的前一个字符,规则一句话说得清。 */
const RETIRED = /(?<!「)接待(会话|模式|阶段|能力)/g;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|mts)$/.test(name)) out.push(p);
  }
  return out;
}

/** 每一处违规:`相对路径:行号  那一行(截断)`。判据只有一个,正样本 / 负样本 / 全量扫描共用。 */
function offendersIn(relPath: string, text: string): string[] {
  const out: string[] = [];
  text.split("\n").forEach((line, i) => {
    RETIRED.lastIndex = 0;
    if (RETIRED.test(line)) out.push(`${relPath}:${i + 1}  ${line.trim().slice(0, 90)}`);
  });
  return out;
}

describe("现行词汇 · 旧词「接待」只剩点名历史的写法", () => {
  it("自检:判据认得旧写法,「」里的放行(仪器没对着空气)", () => {
    expect(offendersIn("x.ts", "// 这次调用发生在接待会话里")).toHaveLength(1);
    expect(offendersIn("x.ts", "return `能力需要项目作用域,而当前是接待会话(还没有项目)。`;")).toHaveLength(1);
    expect(offendersIn("x.ts", "没挂项目的上下文(旧称「接待模式」)")).toHaveLength(0);
    expect(offendersIn("x.ts", "`/api/intake/*`(「接待会话」那一条)")).toHaveLength(0);
    expect(offendersIn("x.ts", "不产生交接待办")).toHaveLength(0);
    // 一次出现两处要点名两次
    expect(offendersIn("x.ts", "接待阶段与接待阶段")).toHaveLength(1); // 同一行只报一次
    expect(offendersIn("x.ts", "接待会话\n接待模式")).toHaveLength(2);
  });

  it("全量:src / shared / web/src 里没有一处不带「」的旧词", () => {
    const scanned: string[] = [];
    const offenders: string[] = [];
    for (const root of SCAN_ROOTS) {
      const abs = join(ROOT, root);
      for (const file of walk(abs)) {
        const rel = relative(ROOT, file);
        scanned.push(rel);
        offenders.push(...offendersIn(rel, readFileSync(file, "utf8")));
      }
    }
    // 正样本自检:扫描范围是真的(三个目录都读到了文件)
    expect(scanned.length).toBeGreaterThan(200);
    expect(scanned.some((f) => f.startsWith("src/platform/harness/"))).toBe(true);
    expect(scanned).toContain("shared/types/platform.ts");
    expect(scanned).toContain("web/src/features/chat/ChatSurface.tsx");
    expect(offenders, "旧词以现行写法回来了 —— 换成「没挂项目的对话 / 没挂项目的上下文」;\n只在点名历史时用「」").toEqual([]);
  });
});

describe("现行目录 · 页面区块只在 features/", () => {
  it("web/src/routes/ 不存在,也没有谁从它 import", () => {
    expect(existsSync(join(ROOT, "web/src/routes"))).toBe(false);
    const bad: string[] = [];
    for (const file of walk(join(ROOT, "web/src"))) {
      const rel = relative(ROOT, file);
      readFileSync(file, "utf8").split("\n").forEach((line, i) => {
        // 只看 import 说明符;注释里提到这个目录的历史不算
        if (/from\s+["'][^"']*\/routes\/[^"']*["']/.test(line)) bad.push(`${rel}:${i + 1}  ${line.trim()}`);
      });
    }
    expect(bad).toEqual([]);
  });

  it("五个搬过去的页面文件都在 features/ 下(少一个 = 有人把它搬回去了)", () => {
    for (const rel of [
      "web/src/features/works/WorksSection.tsx",
      "web/src/features/members/MembersSection.tsx",
      "web/src/features/memory/MemoryPage.tsx",
      "web/src/features/about/AboutPage.tsx",
      "web/src/features/harness/HarnessManagePage.tsx",
    ]) {
      expect(existsSync(join(ROOT, rel)), rel).toBe(true);
    }
  });
});
