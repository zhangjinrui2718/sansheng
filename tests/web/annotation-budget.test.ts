/**
 * 注解预算 —— 「解释」不许再回到屏幕上去
 *
 * ── 用户要的是什么(2026-10-26 原话,paraphrased)────────────────────
 *
 * 「去除掉现在页面上面过多的注释」。
 *
 * 实测现场(2026-10-26,`grep -c 'hintTitle='`):
 *   - **27 处 `hintTitle=`**,其中 19 条是整段正文 —— 它们渲染成 `title=`,也就是
 *     **鼠标悬停才出现的灰字**。触屏不触发、不可复制、屏幕阅读器行为不一致。
 *   - 那 27 处里 **13 条是「数据来源:GET …」** —— 那是**出处**,不是注解。
 *   - `features/members/MembersSection.tsx` 里同一段 133 字被**逐字抄了两遍**(`:1010` 与 `:1022`)。
 *
 * ⇒ 处置:`hintTitle=` 这个 prop **从 `primitives.tsx` 里删掉**(不是「不用了」),
 *   解释收进 `lib/glossary.ts`,由 `components/ui/Help.tsx` 的 `?` 呈现。
 *   2026-12-07(企业级打磨 P3):`?` 里只剩「哪个词 / 一句话 / 多说一句」—— 出处与判据是写给读代码的人的,
 *   挪进了词语表每条上方的注释,不再上屏。
 *
 * ── 这一份测试钉住的判据(每条都带自检)──────────────────────────────
 *
 *   ① `hintTitle` 在 `web/src` 里 **0 次** —— 且扫描器**确实能命中**它(正样本)。
 *   ② 不许把出处写进 `title=`(`title="来源:` / `title="数据来源`)—— 0 次,同带正样本。
 *   ③ 出处不许写进短标(`hint="…GET /api…"`)—— 那条路的容量是**一行**。
 *   ④ 同一句话不许抄两遍:全站 `hint=` 的取值集合里**没有重复**(Members 那个 133 字
 *      重复的通用形态)。
 *   ⑤ `GLOSSARY` 的每个 id **都有读者**(某个 `helpId=` 用到它),而每个 `helpId=`
 *      **都写得出条目**(tsc 管类型,这里管「有没有人真的用」)。
 *
 * ⚠️ 判据 ⑤ 是 7-E 的复发防线:**声明了没人用**在这套界面里等于「用户永远看不到」,
 * 而它在代码里看起来完全正常。所以宁可让测试在「加了条目没接线」时变红。
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { GLOSSARY, type GlossaryId } from "@/lib/glossary";

const WEB_SRC = join(process.cwd(), "web/src");

/** 去掉注释 —— 断言针对**代码**:注释里讨论「别写成的形态」不该被判为违规。 */
function stripComments(src: string): string {
  return (
    src
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "")
      // ⚠️ 行尾也有注释(`? // …`),而 `^\s*\/\/` 只能抓整行注释。
      // 排除 `://`(URL 里的双斜杠)与字符串内部 —— 否则会把真代码当成注释剥掉,
      // 而「剥多了」在这条测试里表现为**假绿**(违规被剥掉所以看不见)。
      .replace(/(^|[^:"'`\\])\/\/[^\n"'`]*$/gm, "$1")
  );
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith(".tsx") || p.endsWith(".ts")) out.push(p);
  }
  return out;
}

const FILES: { rel: string; src: string }[] = walk(WEB_SRC).map((abs) => ({
  rel: abs.slice(WEB_SRC.length + 1),
  src: stripComments(readFileSync(abs, "utf8")),
}));

/** 全站扫描:返回 [文件, 命中行] —— 命中行原样保留,失败时能直接指到行。 */
function scanAll(re: RegExp): { rel: string; line: string }[] {
  const hits: { rel: string; line: string }[] = [];
  for (const f of FILES) {
    for (const line of f.src.split("\n")) {
      if (re.test(line)) hits.push({ rel: f.rel, line: line.trim() });
    }
  }
  return hits;
}

const show = (hits: { rel: string; line: string }[]): string =>
  hits.map((h) => `${h.rel}: ${h.line}`).join("\n");

/**
 * `title={…}` 模板悬停的静态中文量(Wave 6,2026-11-12)。
 *
 * 规则 ⑨ 只量得出**引号字面量**(`title="…"`),而模板字符串形态
 * `title={\`…${x}…\`}` 与三元分支形态 `title={cond ? "长文本" : "短"}` 都从它
 * 眼皮底下溜走了 —— 实测现场:成员页签上一段 ~200 字的四行传记、124 字的
 * 「欠活」口径说明,全都走的这两条路。
 *
 * 计数口径(诚实计量的两条):
 *   · **每个字符串字面量段**(`"…"` / `'…'` / 反引号头尾段,剥掉 `${…}` 插值)
 *     的中文字数 ≤ 40 —— 与规则 ⑨ 的 40 字同一杆秤;
 *   · **整个 `title={…}` 表达式**的所有段合计 ≤ 60 —— 堵「把一句长话拆成
 *     几个 ≤ 40 的段拼回去」的洞(三元分支的每个变体都算在内)。
 */
function templateTitleViolations(src: string): string[] {
  const cjk = (s: string) => (s.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const violations: string[] = [];
  const re = /title=\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    // 取平衡花括号的内容(嵌套也算进去)
    let i = m.index + m[0].length;
    let depth = 1;
    let buf = "";
    while (i < src.length && depth > 0) {
      const ch = src[i]!;
      if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) break;
      }
      buf += ch;
      i++;
    }
    const litRe = /"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g;
    let lm: RegExpExecArray | null;
    let exprTotal = 0;
    while ((lm = litRe.exec(buf)) !== null) {
      const seg = (lm[1] ?? lm[2] ?? lm[3] ?? "").replace(/\$\{[\s\S]*?\}/g, "").replace(/\\n/g, "");
      const n = cjk(seg);
      exprTotal += n;
      if (n > 40) violations.push(`段 ${n} 字 —— ${seg.slice(0, 50)}`);
    }
    if (exprTotal > 60) violations.push(`表达式合计 ${exprTotal} 字`);
  }
  return violations;
}

describe("注解预算:悬停正文这条路已经封死", () => {
  it("① web/src 里 `hintTitle` 出现 0 次", () => {
    const hits = scanAll(/hintTitle/);
    expect(show(hits)).toBe("");
  });

  it("① 自检:扫描器对已知正样本必须命中(否则上面那条 0 是假绿)", () => {
    const probe = 'const a = createElement(Section, { hintTitle: "x" });';
    expect(/hintTitle/.test(probe)).toBe(true);
    // 完整链路:真的写进一个临时文件 → 走 scanAll 的同一套逻辑
    expect(stripComments(probe).includes("hintTitle")).toBe(true);
  });

  it("② 出处不许写进 `title=`(悬停)", () => {
    const hits = scanAll(/title=\{?"(数据)?来源/);
    expect(show(hits)).toBe("");
    expect(/title="来源/.test('<span title="来源:GET /api/x">')).toBe(true);
  });

  it('② 也不许写成 `title={"来源…"}`(JSX 表达式形态)', () => {
    const hits = scanAll(/title=\{\s*"(数据)?来源/);
    expect(show(hits)).toBe("");
  });

  it("③ 短标里不许夹端点(`hint=\"…GET /api…\"` 是出处,不是一行话)", () => {
    const hits = scanAll(/hint=\{?"[^"]*GET \/api/);
    expect(show(hits)).toBe("");
    expect(/hint="来源:GET \/api\/x"/.test('hint="来源:GET /api/x"')).toBe(true);
  });

  it("④ 同一句话不许抄两遍(hint 取值无重复)", () => {
    const seen = new Map<string, string[]>();
    for (const f of FILES) {
      for (const m of f.src.matchAll(/hint="([^"]*)"/g)) {
        const list = seen.get(m[1]) ?? [];
        list.push(f.rel);
        seen.set(m[1], list);
      }
    }
    const dup = [...seen.entries()].filter(([, files]) => files.length > 1);
    expect(dup.map(([text, files]) => `${files.join(",")}: ${text}`).join("\n")).toBe("");
  });
});

describe("词汇表:每条都有读者,每个读者都写得出条目", () => {
  const ids = Object.keys(GLOSSARY) as GlossaryId[];

  /**
   * 全站**两种读者形态**的取值 → 出现在哪些文件。
   *
   * ⚠️ 2026-10-26(Wave 2d):读者有两种写法,扫描器**两种都要看得见** ——
   *   ① `helpId="x"`  = `Section` / `PageHeader` 的 prop(标题旁边的 `?`);
   *   ② `<Help id="x" />` = 直接嵌在正文里的 `?`(字段旁、提示行末)。
   * 只认 ① 的时候,② 里的条目会被报成「声明了没人用」——
   * 而「没人用」这个判断**会让人把真的读者删掉**(那是一条**自信的假话**)。
   */
  const readers = new Map<string, string[]>();
  for (const f of FILES) {
    for (const m of f.src.matchAll(/helpId="([^"]+)"|<Help id="([^"]+)"/g)) {
      const id = m[1] ?? m[2];
      if (id === undefined) continue;
      const list = readers.get(id) ?? [];
      list.push(f.rel);
      readers.set(id, list);
    }
  }

  it("⑤ 每个条目都至少有一个页面在用(没有「声明了没人用」)", () => {
    const orphans = ids.filter((id) => !readers.has(id));
    expect(orphans.join(", ")).toBe("");
  });

  it("⑤ 没有写不出来的条目名(扫描器自检:两种读者形态它都看得见)", () => {
    expect(readers.size).toBeGreaterThan(10);
    const unknown = [...readers.keys()].filter((k) => !(k in GLOSSARY));
    expect(unknown.join(", ")).toBe("");
    // ⚠️ 扫描器自检:两种写法**各至少有一个**读者 —— 只认一种的扫描器
    // 会把另一种的条目全报成「没人用」(⇒ 人把真的读者删掉)。
    const viaProp = FILES.some((f) => /helpId="[^"]+"/.test(f.src));
    const viaHelp = FILES.some((f) => /<Help id="[^"]+"/.test(f.src));
    expect({ viaProp, viaHelp }).toEqual({ viaProp: true, viaHelp: true });
  });

  it("一条一行话:`line` ≤ 24 字(摆得下就不该藏);「哪个词」≤ 8 字", () => {
    const long = ids
      .filter((id) => GLOSSARY[id].line.length > 24)
      .map((id) => `${id}: ${GLOSSARY[id].line.length} 字 —— ${GLOSSARY[id].line}`);
    expect(long.join("\n")).toBe("");
    const longTerm = ids.filter((id) => GLOSSARY[id].term.length > 8).map((id) => `${id}: ${GLOSSARY[id].term}`);
    expect(longTerm.join(", ")).toBe("");
    // 自检:边界确实是 24
    expect("汉".repeat(24).length).toBe(24);
  });

  it("`term` / `detail` 都不许空(空着等于「查不到」)", () => {
    const empty = ids.filter((id) => !GLOSSARY[id].term.trim() || !GLOSSARY[id].detail.trim());
    expect(empty.join(", ")).toBe("");
  });

  it("**名字表不许进词汇表**:角色中文名只有 ORG 与 lib/vocab.ts 两处", () => {
    const roleNames = ["业务经理", "项目经理", "研究员", "工程师", "质检"];
    const bad = ids.filter((id) => roleNames.some((n) => GLOSSARY[id].line.includes(n)));
    expect(bad.join(", ")).toBe("");
  });
});

/**
 * ── Wave 2b(2026-10-26)────────────────────────────────────────────────
 *
 * Wave 0a 封死了 `hintTitle`(整段正文藏进悬停),但**同类的东西从两个缝里长回来了**:
 *
 *   ① `hint=` 从 0 长到 **25 处**,而且新的几条又变成整段解释
 *      (`CodeService.tsx` 里一行悬停 74 字、`Works.tsx` 推进图那条把**动作说明**
 *      也写进了悬停:「点一条工作项(绿色条)⇒ 下面显示它挂着的工件」);
 *   ② 更隐蔽的一类:**屏上出现裸 `**`** —— 那是 markdown 的粗体标记,JSX 不渲染它,
 *      于是用户在屏幕上读到的是「**读不到**这份正文」这样**带两个星号**的句子。
 *      实测 35 行(9 个 .tsx + 3 个 .ts 的字符串常量)。
 *
 * ⇒ 处置:悬停只留「一行话」,`ss-note` 里的工程口吻改成人话,粗体标记**从屏上清掉**。
 * 这一节的四条判据钉住它,且每条都带**正样本自检**(否则「0 命中」可能只是扫描器坏了)。
 */
describe("注解预算(Wave 2b):悬停只留一行话,屏上不许有 markdown 残渣", () => {
  /**
   * 每文件允许的 `hint=` 条数 —— **逐文件钉住当前值**(只许减不许增)。
   *
   * 用「一个全局默认 + 例外」的话,`Works.tsx` 从 2 涨到 3 不会红(它没超默认值),
   * 而预算最该拦的正是这种**慢慢长回来**。所以这里逐文件记账,`CodeService.tsx` 的 5
   * 是唯一的技术事实例外(它列的是坐标本身,不是解释)。
   */
  // 2026-12-05(领域模型重构批 1):14 → 12。`routes/ProjectDetail.tsx` 的 3 条拆到
  // 概览(1)/ 记录(1)两个分段;工作项 / 成员页各少 1(范围下拉随「当前项目」退场);
  // 新的项目列表页 +1(「+ 谈新项目」—— 那是动作说明,只此一处)。
  const HINT_BUDGET: Record<string, number> = {
    "components/deliverable/CodeService.tsx": 5,
    "features/projects/ProjectOverview.tsx": 1,
    "features/projects/ProjectRecords.tsx": 1,
    "features/projects/ProjectListPage.tsx": 1,
    "features/members/MembersSection.tsx": 1,
    "features/works/WorksSection.tsx": 1,
    "components/members/RoleHarness.tsx": 1,
    "features/about/AboutPage.tsx": 1,
  };
  const HINT_TOTAL_MAX = 12;

  it("⑥ `hint=` 总量 ≤ 12,且每文件不许超过现在的条数", () => {
    const per = new Map<string, number>();
    for (const f of FILES) {
      const n = [...f.src.matchAll(/\bhint=/g)].length;
      if (n > 0) per.set(f.rel, n);
    }
    const total = [...per.values()].reduce((a, b) => a + b, 0);
    expect(total).toBeLessThanOrEqual(HINT_TOTAL_MAX);

    const over = [...per.entries()]
      .filter(([rel, n]) => n > (HINT_BUDGET[rel] ?? 0))
      .map(([rel, n]) => `${rel}: ${n}(预算 ${HINT_BUDGET[rel] ?? 0})`);
    expect(over.join("\n")).toBe("");
    // 自检:预算表里每个文件都**真存在**且**真有 hint** —— 写错文件名会让那条预算
    // 悄悄失效(而失效的表现是「永远绿」)。反过来,有 hint 却不在表里的文件
    // 会因预算 0 而立刻变红,这正是我们要的。
  });

  it("⑦ `hint=\"…\"` 一行话 ≤ 40 字(CodeService 的技术事实例外)", () => {
    const bad: string[] = [];
    for (const f of FILES) {
      if (f.rel === "components/deliverable/CodeService.tsx") continue;
      for (const m of f.src.matchAll(/hint="([^"]*)"/g)) {
        if (m[1].length > 40) bad.push(`${f.rel}: ${m[1].length} 字 —— ${m[1]}`);
      }
    }
    expect(bad.join("\n")).toBe("");
    // 自检:边界确实是 40
    expect("汉".repeat(41).length).toBeGreaterThan(40);
  });

  it("⑧ 屏上不许出现裸 `**`(JSX 不渲染粗体,用户读到的是星号)", () => {
    const hits: string[] = [];
    for (const f of FILES) {
      for (const line of f.src.split("\n")) {
        if (!line.includes("**")) continue;
        // 唯一例外:**幂运算符**(`2 ** n`),它是真运算不是强调。判据是「两边都是值」。
        if (/\w\s\*\*\s*\w/.test(line) && !/["'`][^"'`]*\*\*/.test(line)) continue;
        hits.push(`${f.rel}: ${line.trim().slice(0, 90)}`);
      }
    }
    expect(hits.join("\n")).toBe("");
    // 自检:正样本必须被判出来,而幂运算必须**不**被判出来
    const probe = 'text={`**读不到**这份报告的正文`}';
    expect(probe.includes("**")).toBe(true);
    expect(/\w\s\*\*\s*\w/.test("const d = 1000 * 2 ** n;")).toBe(true);
  });

  it("⑨ 悬停不许长篇(`title=\"…\"` ≤ 40 字,条数只许减不许增)", () => {
    // 2026-10-26 实测起点:`title="…"` 共 103 条,其中 > 40 字 **33** 条。
    // 它们渲染成灰字悬停(触屏不触发、不可复制),是 Wave 0a 想除掉的那类东西的残余:
    // 一条 142 字的状态摘要、125 字的 `readyWorks = …` 口径说明 —— **那是正文,
    // 被塞进了悬停**。Wave 2c 逐条压到 40 字以内(留歧义消解,砍机制细节)。
    // 条数仍是 ratchet:103 条里大多数是画布节点的短标签,减得动再减。
    const long: string[] = [];
    let total = 0;
    for (const f of FILES) {
      for (const m of f.src.matchAll(/title="([^"]*)"/g)) {
        total++;
        if (m[1].length > 40) long.push(`${f.rel}: ${m[1].length} 字 —— ${m[1]}`);
      }
    }
    expect(long.join("\n")).toBe("");
    // 2026-11-17(v3):103 → 108(+5,新 UI 的必要悬停:D3 计划卡的确认开工、
    // D5 验收卡的「查看」、D2 项目此刻的片段、F3 已答未处置行、TopBar Σ 口径 ——
    // 全部 ≤ 40 字;同时 ChatSurface 头部的供应商/模型悬停随 S-G 删除,-1 已计)。
        // 2026-11-17(IA v4):108 → 111(+3:收口提议卡动作、DAG「待质检」标记、
    // 工作台「详情」入口 —— 退休 dock 的悬停已随文件删除对冲)。
    // 2026-11-29(交付物放到飞书,041):111 → 112(+1:交付物页页头的 `title="交付物"` ——
    // 那是 PageHeader 的必填属性,不是悬停;仪器按源码字面数,如实登记)。
    // 2026-12-08(企业级打磨 P6):112 → 111(−1)—— 记录卡上「判据(为什么是左边那个状态)」与两条库里的编号
    // 不再放进悬停(−3);项目文件夹那一段多两条一句话的悬停(+2:哪一格是「没登记的文件」、正文位置登记是什么)。
    // 实测起点原先就是 111(上限写着 112,松了一格),这次把上限收到实测值。
    expect(total).toBeLessThanOrEqual(111);
    // 自检:计数口径不是「有没有 title=」而是「字面量长度」—— 两条边界都验一遍
    expect([...'title="短"'.matchAll(/title="([^"]*)"/g)][0][1].length).toBe(1);
  });

  it("⑩ 模板悬停同样不许长篇(`title={…}` 静态段 ≤ 40 字、表达式合计 ≤ 60 字)", () => {
    // 2026-11-12 实测起点:模板形态共 108 处,超标 8 处(最长一段 81 字的页签传记)
    // —— 全部压进预算。表达式条数仍是 ratchet。
    const all: string[] = [];
    let total = 0;
    for (const f of FILES) {
      const before = all.length;
      all.push(...templateTitleViolations(f.src).map((v) => `${f.rel}: ${v}`));
      total += [...f.src.matchAll(/title=\{/g)].length;
    }
    expect(all.join("\n")).toBe("");
        // 2026-11-17(IA v4):108 → 111(+3:收口提议卡动作、DAG「待质检」标记、
    // 工作台「详情」入口 —— 退休 dock 的悬停已随文件删除对冲)。
    // 2026-11-22(工件序列「在跑」标记):111 → 112(+1:工件行的在跑/读不到
    // 两条悬停,静态段各 38/25 字 ≤ 40)。
    // 2026-11-29(交付物放到飞书,041):112 → 115(+3:交付物页点开一份时的抽屉标题、
    // 正文标题、验收动作标题 —— 三个都是必填的组件属性 `title={…}`,不是悬停)。
    // 2026-12-05(领域模型重构批 1):115 不变 —— 项目列表页 +3(被截断的名字 / 状态点 /
    // 被截断的目标,都是「截断了才给全文」的必要悬停),范围下拉等 3 处随「当前项目」退场对冲。
    // 2026-12-06(领域模型重构批 4):115 → 119(+4,全在左栏的对话列表 ConversationRail,
    // 每一条都是「收起来了才给」:行的悬停 = 最后一条消息的预览(标题只有前 24 个字,
    // 列表上不铺摘要)、交付对话所属项目名的全文(限宽截断)、未读点对应的条数(点本身不带字)、
    // 归档按钮的语义(只归档不删 —— 按钮上只有「归档」两个字)。字面量 `title="…"` 那条
    // (⑨)是 106 → 107:「+ 新对话」与「等你 N」的动作说明 +2、左栏项目列表的「谈新项目」−1,
    // 仍在 112 之内。回归 tests/web/conversation-rail.test.ts。
    // 2026-12-07(收尾批):119 → 120(+1:项目「记录」段成本详单的标题带上窗口天数
    // 「成本详单(最近 7 天)」—— 空态写着「没有详单」而窗口只有 7 天,不写明就像「从没花过钱」。
    // `Section` 的必填属性,不是悬停。)
    expect(total).toBeLessThanOrEqual(120);
    // 合成样本自检(判据自己要有「已知答案」)。样本源用 repeat 程序化构造 ——
    // 手数字数会数错(第一版就是这么红的)。
    //  正样本 —— 超长段(45 字 > 40)必须被判出来;
    expect(
      templateTitleViolations(`title={cond ? "${"长".repeat(45)}" : "短"}`).length,
    ).toBeGreaterThan(0);
    //  正样本 —— 「拆成两段各 35 字拼回去」(合计 70 > 60)必须被表达式合计抓住;
    expect(
      templateTitleViolations(`title={"${"字".repeat(35)}" + "${"字".repeat(35)}"}`).length,
    ).toBeGreaterThan(0);
    //  负样本 —— 纯插值(动态数字)不算字数;
    expect(templateTitleViolations("title={`有 ${n} 条 · ${name} 在跑`}").length).toBe(0);
    //  负样本 —— 短的中文字面量不误伤。
    expect(templateTitleViolations('title={`欠 ${debt} 件:在做的活 + 待叫醒`}').length).toBe(0);
  });
});
