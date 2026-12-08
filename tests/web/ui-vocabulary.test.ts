/**
 * 界面词表哨兵 —— 同一个东西在屏幕上只有一个名字,而且用普通话(2026-12-07)。
 *
 * ── 治的是什么病 ────────────────────────────────────────────────
 *
 * 全仓库走查(2026-12-07)实测,同一个概念在界面上有两三个名字:
 *
 *   | 概念 | 界面上的写法 | 问题 |
 *   |---|---|---|
 *   | 项目结束 | 已收口 / 已结项 | 状态表写「已结项」,分组、提示、按钮全写「收口」 |
 *   | 一条工作项 | 工作项 / 环节 | 页签叫「工作项」,页面上 34 处叫「环节」 |
 *   | 等你表态 | 等你验收 / 待你验收 | 交付物页一个写法,工作项页另一个写法 |
 *   | 工件定稿 | 已采纳 | 与验收裁决的「已接受」只差一个字,意思却不同 |
 *   | 内部机制 | 排空器 / 忙闩 / 兜底 / 回合 / harness | 给甲方看的卡片悬停里也有 |
 *
 * 还有一处更隐蔽:**只改界面不改说话的人**。结项卡上的按钮写「同意结项」,而业务经理的
 * 提示词、提问工具的说明、服务端写进决策记录的答复全是「收口」—— 同一张卡上两个词。
 * 所以这份哨兵同时盯三处:界面字符串(`web/src`)、会把词带到甲方眼前的服务端出口、
 * 以及它们之间必须逐字相同的那几个词。
 *
 * ── 判据 ────────────────────────────────────────────────────────
 *
 * 规则表只有一份:`web/src/lib/vocab.ts` 的 `UI_TERM_RULES`。这里做三件事:
 *
 *   ① **界面字符串**逐条比对:按语法树抽出 JSX 文本、字符串字面量、模板字面量的文字段
 *      —— 注释不上屏所以不算;标识符(`getHarness`)与不含中文的代码串
 *      (`"GET /api/harness"`)对 `sentence` 档的规则不算。
 *      ⚠️ 不按行 grep:行 grep 会把注释里那句「别再写收口」判成违规(第一版就这么红过)。
 *   ② **跨模块同名**:同一个状态在几张表里必须逐字相同(项目的终态、交付物待验收)。
 *   ③ **会带到甲方眼前的服务端出口**里不许再出现旧词;结项卡的两个按钮与服务端写进
 *      决策记录的两句答复逐字相同。
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import ts from "typescript";
import {
  ARTIFACT_STATUS_LABEL,
  DELIVERY_VERDICT_LABEL,
  PROJECT_STATUS_LABEL,
  UI_TERM_RULES,
  type UiTermRule,
} from "@/lib/vocab";
import { DELIVERABLE_STATE_LABEL } from "@/entities/deliverables";
import { groupProjects } from "@/entities/projectGroups";
import { stopState } from "@/lib/orgState";
import type { ProjectLiveView, ProjectSummary } from "@shared/types/platform";

const ROOT = process.cwd();
const WEB_SRC = join(ROOT, "web/src");

/**
 * 还没按词表改完的文件(连同原因)。**每一条都是欠账,不是豁免**:那一批做完就删掉这一行。
 * ⚠️ 列在这里的文件必须真的存在,否则这条豁免就成了没人读者的死条目。
 *
 * 2026-12-07(企业级打磨 P3)**还清**:最后两条是 `lib/glossary.ts` 与 `features/about/AboutPage.tsx`
 * (「?」弹层与关于页的词条里带着文件路径、端点与内部叫法)—— 关于页重写成使用指南之后取消。
 * 现在整份 `web/src` 没有一个文件欠账;要再加一条,先问一句:它是不是就该按词表改。
 */
const NOT_YET: ReadonlyMap<string, string> = new Map([]);

/** 豁免:这一条字符串是拿去和服务端的文字做比对的,不是给人读的。键 = `文件 ⟂ 原文`。 */
const ALLOW: ReadonlyMap<string, string> = new Map([
  // (目前没有。要加先问一句:这句真的是给人读的吗?)
]);

interface UiString {
  readonly file: string;
  readonly line: number;
  readonly text: string;
  /** JSX 文本一定是给人读的;字符串字面量要看有没有中文。 */
  readonly jsx: boolean;
}

const hasCjk = (s: string): boolean => /[\u4e00-\u9fff]/.test(s);

/** 抽出一份源码里所有可能上屏的字符串。注释、标识符、属性名都不在返回值里。 */
export function extractUiStrings(fileName: string, source: string): UiString[] {
  const sf = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const out: UiString[] = [];
  const at = (node: ts.Node): number => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const push = (node: ts.Node, text: string, jsx: boolean): void => {
    const flat = jsx ? text.replace(/\s+/g, " ").trim() : text;
    if (flat !== "") out.push({ file: fileName, line: at(node), text: flat, jsx });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isJsxText(node)) push(node, node.text, true);
    else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) push(node, node.text, false);
    else if (ts.isTemplateExpression(node)) {
      push(node.head, node.head.text, false);
      for (const span of node.templateSpans) push(span.literal, span.literal.text, false);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

function breaks(rule: UiTermRule, s: UiString): boolean {
  if (rule.scope === "sentence" && !s.jsx && !hasCjk(s.text)) return false;
  return rule.never.test(s.text);
}

/** 一份源码里的违规:逐条点名(文件:行 + 原文 + 该用哪个词)。`allow` 只为自检留口子,平时就是 ALLOW。 */
export function violationsIn(fileName: string, source: string, allow: ReadonlyMap<string, string> = ALLOW): string[] {
  const out: string[] = [];
  for (const s of extractUiStrings(fileName, source)) {
    for (const rule of UI_TERM_RULES) {
      if (!breaks(rule, s)) continue;
      if (allow.has(`${s.file}⟂${s.text}`)) continue;
      out.push(`${s.file}:${s.line}  「${s.text.slice(0, 60)}」  应作:${rule.use}`);
    }
  }
  return out;
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}

describe("界面词表 · 规则表自身", () => {
  it("规则表不是空的,而且每条都真的会咬人(正则拿自己的旧写法试一遍)", () => {
    expect(UI_TERM_RULES.length).toBeGreaterThanOrEqual(10);
    for (const rule of UI_TERM_RULES) {
      expect(rule.use.length, `${rule.name}:没写该用哪个词`).toBeGreaterThan(0);
      expect(rule.use, `${rule.name}:「该用的词」自己撞上了禁用写法`).not.toMatch(rule.never);
    }
    // 每条规则至少被下面任何一个样本触发过 —— 写错了正则的规则等于不存在。
    const samples: Record<string, string> = {
      项目结束: "同意收口",
      工件定稿: "已采纳",
      待你表态的四类事: "等你验收",
      工作项: "这条环节",
      一轮工作: "有回合在跑",
      平台自动派工: "排空器 / 忙闩 / 兜底 / 正在排空这个项目",
      读不到此刻: "运行态读不到",
      试过没推进: "预算用尽,不再叫醒",
      状态有多旧: "快照 3 秒前收到",
      没做完的工作项: "未终态工作项 3",
      角色的配置: "读不到 harness 视图",
      角色可用的工具: "工具面",
      工具清单: "集合文件无效",
      工具的个数: "实得工具 3 个",
      算不出来: "求解不了(组织未播种)",
      权限上限: "代码内常量 · 架构上界 · 边界拒",
      提示词: "提示词单元 · 可编辑",
      回到旧版本: "回滚到此版",
      与甲方对话的角色: "甲方接口",
      服务程序: "宿主内存",
      角色: "由 cw 负责",
      空态的说法: "暂无用户画像",
    };
    // 反向:每条自检样本都要对应一条还在表里的规矩 —— 规矩被删掉时,它的样本不许变成没人读的孤儿。
    expect(Object.keys(samples).sort()).toEqual(UI_TERM_RULES.map((r) => r.name).sort());
    for (const rule of UI_TERM_RULES) {
      const sample = samples[rule.name];
      expect(sample, `${rule.name}:没有自检样本`).toBeDefined();
      expect(breaks(rule, { file: "x.tsx", line: 1, text: sample, jsx: false }), `${rule.name} 抓不到旧写法`).toBe(true);
    }
  });
});

describe("界面词表 · 仪器自检(判据不是恒真,也不是恒假)", () => {
  const v = (source: string, file = "x.tsx"): string[] => violationsIn(file, source);

  it("JSX 文本 / 字符串 / 模板字面量里的旧写法都会被点名", () => {
    expect(v("<p>同意收口</p>")).toHaveLength(1);
    expect(v('const a = "排空器现在没有待办";', "x.ts")).toHaveLength(1);
    expect(v("const a = `有 ${n} 个回合在跑`;", "x.ts")).toHaveLength(1);
    expect(v('title="读不到 harness 视图"')).toHaveLength(1);
    expect(v('const a = "由 cw 负责";', "x.ts")).toHaveLength(1);
  });

  it("注释里提到旧词不算(它们不上屏)—— 行 grep 会把它们判红", () => {
    expect(v("// 收口只是内部叫法\nconst a = 1;", "x.ts")).toEqual([]);
    expect(v("/* 环节 */\nconst a = 1;", "x.ts")).toEqual([]);
    expect(v("const a = 1; // 兜底\n")).toEqual([]);
    expect(v("{/* 排空器 */}\n<p>结项</p>")).toEqual([]);
  });

  it("标识符与不含中文的代码串不算句子", () => {
    expect(v("const view = getHarness(); const url = \"/api/harness\";", "x.ts")).toEqual([]);
    expect(v('const id = "nav-bm-badge"; const api = "/bm/actions";', "x.ts")).toEqual([]);
    expect(v('const pkg = "npm run build";', "x.ts")).toEqual([]);
  });

  it("豁免只认「文件 ⟂ 原文」都逐字相同的那一条,别的照旧点名", () => {
    const source = 'const a = "排空器现在没有待办";\nconst b = "排空器还有待办";';
    expect(violationsIn("x.ts", source)).toHaveLength(2);
    const one = new Map([["x.ts⟂排空器现在没有待办", "自检用"]]);
    expect(violationsIn("x.ts", source, one)).toEqual(["x.ts:2  「排空器还有待办」  应作:平台自动派工 / 自动检查"]);
    const wrongFile = new Map([["y.ts⟂排空器现在没有待办", "自检用"]]);
    expect(violationsIn("x.ts", source, wrongFile)).toHaveLength(2);
  });
});

describe("界面词表 · ① 界面字符串里没有旧写法", () => {
  const files = walk(WEB_SRC).map((abs) => ({ abs, rel: relative(WEB_SRC, abs) }));
  const scanned = files.filter((f) => !NOT_YET.has(f.rel));

  it("扫到了源码(目录搬走 / 改名时这条先红,不然下面那条是空转)", () => {
    expect(files.length).toBeGreaterThan(80);
    const strings = scanned.reduce((n, f) => n + extractUiStrings(f.rel, readFileSync(f.abs, "utf8")).length, 0);
    expect(strings, "抽出来的界面字符串数量异常 —— 语法树那一层可能坏了").toBeGreaterThan(6000);
  });

  it("每个文件逐条比对 UI_TERM_RULES", () => {
    const offenders = scanned.flatMap((f) => violationsIn(f.rel, readFileSync(f.abs, "utf8")));
    expect(offenders, offenders.join("\n")).toEqual([]);
  });

  it("豁免表里没有死条目(每一条都真的对着一句写在源码里的原文)", () => {
    const live = new Set(scanned.flatMap((f) => extractUiStrings(f.rel, readFileSync(f.abs, "utf8")).map((s) => `${s.file}⟂${s.text}`)));
    const stale = [...ALLOW.keys()].filter((k) => !live.has(k));
    expect(stale, "这些豁免已经没有对应的原文了,删掉它们").toEqual([]);
  });

  it("欠账清单里的文件都还在;还清了的条目要删掉,不许留着当永久豁免", () => {
    const rels = new Set(files.map((f) => f.rel));
    for (const rel of NOT_YET.keys()) {
      expect(rels.has(rel), `NOT_YET 里的 ${rel} 已经不存在了 —— 把这一条删掉`).toBe(true);
    }
    // 2026-12-07(P3)还清最后两条:欠账清单为空。再加欠账之前先问一句:它是不是就该按词表改。
    expect([...NOT_YET.keys()].sort()).toEqual([]);
  });
});

describe("界面词表 · ② 跨模块同名(同一个状态不许有两种说法)", () => {
  it("项目的终态:状态表、左栏分组、「组织运行态」三处逐字相同", () => {
    const done = PROJECT_STATUS_LABEL.done;
    expect(done).toBe("已结项");
    const p = {
      id: "p1",
      name: "甲",
      status: "done",
      createdAt: 1,
      counts: { pendingQuestions: 0, pendingAcceptance: 0, failedWorks: 0 },
    } as unknown as ProjectSummary;
    const groups = groupProjects([p]);
    expect(groups.map((g) => g.key)).toEqual(["closed"]);
    expect(groups[0]!.label, "左栏分组名与状态表不是同一个词").toBe(done);
    // 未终态工作项 0、没有在跑的、没有待办 —— 五个条件同时成立才落到「已结项」那一档。
    const live = {
      runtime: "host",
      runningTurns: 0,
      openWorks: 0,
      pendingQuestions: 0,
      agents: [],
      dispatch: { draining: false, intervalMs: 10_000, lastRunAgeMs: 5 },
    } as unknown as ProjectLiveView;
    const state = stopState({ createdAt: 1, live, turnsAfter: 0 });
    expect(state.key, "夹具没落到「已结项」那一档,下面那句是空转").toBe("done");
    expect(state.label, "「组织运行态」的档位名与状态表不是同一个词").toBe(done);
  });

  it("「定稿」与「验收通过」是两件事,用词必须分得开", () => {
    expect(ARTIFACT_STATUS_LABEL.accepted).toBe("已定稿");
    expect(DELIVERY_VERDICT_LABEL.accept).toBe("已接受");
    expect(ARTIFACT_STATUS_LABEL.accepted).not.toBe(DELIVERY_VERDICT_LABEL.accept);
  });

  it("交付物待验收的标签只有一个写法,而且不含「等你」", () => {
    expect(DELIVERABLE_STATE_LABEL.awaiting).toBe("待你验收");
    expect(DELIVERABLE_STATE_LABEL.awaiting).not.toMatch(/等你/);
  });
});

describe("界面词表 · ③ 会带到甲方眼前的服务端出口", () => {
  // 这些文字会被模型照着说、或被平台原样写进提问 / 决策记录:
  //   · 业务经理的提示词(他对甲方说话用的词从这里来);
  //   · ask_client 的说明与 project_close 的拒绝理由(模型会转述给甲方);
  //   · 验收与结项两个接口的错误与答复(界面会显示 / 落库)。
  const EXITS = [
    "harness/system_prompts/business_manager.core.md",
    "harness/system_prompts/business_manager.align.md",
    "harness/system_prompts/business_manager.protocol.md",
    "harness/system_prompts/business_manager.duty.md",
    "src/platform/tools/client.ts",
    "src/platform/tools/project.ts",
    "src/platform/transport/http.ts",
  ].map((rel) => ({ rel, text: readFileSync(join(ROOT, rel), "utf8") }));
  // 「先不收工」是职责那一套的话(这一轮先别收工),与结项无关 —— 所以「先不收」后面排除「工」。
  const OLD_CLOSE_WORDS = /同意收口|先不收(?!工)|收口提议|提议收口|已收口|已经收口|收口被拒|收口不可逆/;
  /** 业务经理的提示词里「收口」只许剩一处:那句与项目结束无关的比喻(「你是收口,不是出口」)。 */
  const BM_PROMPT_IDIOM = "## 你是收口,不是出口";
  // 这两个候选词必须同时出现在:提问工具的说明、结项同意门的拒绝理由、接口写进决策记录的答复、界面上的按钮。
  const CLOSE_CHOICE_SOURCES = [
    "src/platform/tools/client.ts",
    "src/platform/tools/project.ts",
    "src/platform/transport/http.ts",
  ];

  /**
   * `.md` 没有注释可剥,按行看:业务经理对甲方说话用的词从这几份来,所以整份不许再出现「收口」
   * (唯一例外是那句比喻)。`.ts` 只看字符串(注释里的内部叫法不管),只盯会被转述的那几个短语。
   */
  const oldWordsIn = (rel: string, text: string): string[] =>
    rel.endsWith(".md")
      ? text.split("\n").map((l, i) => ({ l, n: i + 1 })).filter((x) => /收口/.test(x.l) && x.l.trim() !== BM_PROMPT_IDIOM).map((x) => `${rel}:${x.n}  ${x.l.trim().slice(0, 60)}`)
      : extractUiStrings(rel, text).filter((s) => OLD_CLOSE_WORDS.test(s.text)).map((s) => `${rel}:${s.line} 「${s.text.slice(0, 50)}」`);

  it("七个出口都读到了(文件搬走时这条先红)", () => {
    for (const x of EXITS) expect(x.text.length, x.rel).toBeGreaterThan(200);
  });

  it("那句被放行的比喻还在(不在了就把放行删掉,别留一条没人用的例外)", () => {
    expect(EXITS.find((x) => x.rel.endsWith("business_manager.core.md"))!.text).toContain(BM_PROMPT_IDIOM);
  });

  it("出口里不再出现「收口」那一套旧词", () => {
    const offenders = EXITS.flatMap((x) => oldWordsIn(x.rel, x.text));
    expect(offenders, offenders.join("\n")).toEqual([]);
  });

  it("结项提议的两个候选在工具说明、拒绝理由、接口答复、界面按钮四处逐字相同", () => {
    for (const phrase of ["同意结项", "先不结项"]) {
      for (const rel of CLOSE_CHOICE_SOURCES) {
        const text = readFileSync(join(ROOT, rel), "utf8");
        expect(text, `${rel} 里没有「${phrase}」`).toContain(phrase);
      }
      const card = readFileSync(join(WEB_SRC, "features/chat/ClientQuestionCard.tsx"), "utf8");
      expect(card, `结项卡上没有「${phrase}」`).toContain(phrase);
    }
  });
});
