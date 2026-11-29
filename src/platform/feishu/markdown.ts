/**
 * 发往飞书之前 / 读回之后的两段纯文本处理(无 I/O)
 *
 * ── 为什么需要它们:真机测出来的两条飞书事实(2026-11-29)──────────
 *
 *   ① **单张表格有约 2000 个单元格的上限**。拿 GMSR 成稿(516 KB)实测:正文七节
 *      完整,到附录那张 415 行 × 6 列的汇总表就断了 —— 那张表**连同后面的全部内容**
 *      一起消失,而 `lark-cli` 报的是 `job_status: success`。合成样本把界钉在
 *      1956 个单元格能进、2002 个进不了(与行数无关:2 列 700 行能进,2 列 1000 行不能)。
 *      ⇒ 发送前把过大的表拆成几张续表(重复表头),每张不超过 {@link MAX_TABLE_CELLS}。
 *   ② **「建出来了」不等于「发好了」**。所以导入之后必须读回来核对结尾 ——
 *      截断只会丢尾巴,文档最后一段正文还在,就说明后面没丢。
 *
 * 两段都是纯函数:给定字符串,返回字符串 / 判断,不碰飞书、不碰库。
 */

/**
 * 一张表最多多少个单元格(行 × 列,含表头)。飞书的界在 1956–2002 之间;
 * 取 1800 留余量 —— 判错的代价是整份文档的尾巴静默消失,余量比省一张表贵。
 */
export const MAX_TABLE_CELLS = 1800;

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const TABLE_ROW = /^ {0,3}\|/;
const TABLE_SEP = /^ {0,3}\|[\s:|-]+\|?[\s|]*$/;

function isSeparator(line: string): boolean {
  // 分隔行至少要有一个 `-`,且除 `|` `:` `-` 与空白之外没有别的字符。
  return TABLE_SEP.test(line) && line.includes("-");
}

/** 一行里没被转义的竖线数(`\|` 是单元格里的字面竖线,不算分隔符)。 */
function unescapedPipes(line: string): number {
  return (line.replace(/\\\|/g, "").match(/\|/g) ?? []).length;
}

export interface SplitResult {
  readonly markdown: string;
  /** 拆了几张表(0 = 原样返回)。 */
  readonly splitTables: number;
}

/**
 * 把过大的 Markdown 表格拆成几张续表。
 *
 * 只认 GFM 表格(以 `|` 开头的行 + 第二行是分隔行);代码块里的内容一个字不动。
 * 每张续表都带原表头,续表之间插一行「(续表 i/n)」—— 读的人知道它是接上的。
 */
export function splitLargeTables(md: string, maxCells: number = MAX_TABLE_CELLS): SplitResult {
  const lines = md.split("\n");
  const out: string[] = [];
  let inFence = false;
  let fenceChar = "";
  let splitTables = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const fence = line.match(FENCE);
    if (fence !== null) {
      if (!inFence) {
        inFence = true;
        fenceChar = fence[1]!.charAt(0);
      } else if (fence[1]!.charAt(0) === fenceChar) {
        inFence = false;
      }
      out.push(line);
      continue;
    }
    if (inFence) {
      out.push(line);
      continue;
    }
    const next = lines[i + 1];
    if (TABLE_ROW.test(line) && next !== undefined && isSeparator(next)) {
      let j = i + 2;
      while (j < lines.length && TABLE_ROW.test(lines[j]!)) j++;
      const header = line;
      const separator = next;
      const rows = lines.slice(i + 2, j);
      const cols = Math.max(1, unescapedPipes(header) - 1);
      // 每张续表的**数据行**数:上限按「数据行 × 列」算(表头是重复的那一行,
      // 不占额度 —— 算它是为了留余量,不是为了让上限变成 1794)。
      const rowsPerChunk = Math.max(1, Math.floor(maxCells / cols) - 1);
      if (rows.length > rowsPerChunk && rowsPerChunk >= 1) {
        const chunks: string[][] = [];
        for (let k = 0; k < rows.length; k += rowsPerChunk) {
          chunks.push(rows.slice(k, k + rowsPerChunk));
        }
        chunks.forEach((chunk, idx) => {
          if (idx > 0) out.push("", `*(续表 ${idx + 1}/${chunks.length})*`, "");
          out.push(header, separator, ...chunk);
        });
        splitTables++;
      } else {
        out.push(header, separator, ...rows);
      }
      i = j - 1;
      continue;
    }
    out.push(line);
  }
  return { markdown: out.join("\n"), splitTables };
}

// ── 读回核对 ────────────────────────────────────────────────────

/** 只留字母 / 数字 / 汉字 —— 标点、空白、Markdown 记号、转义反斜杠全都不算。 */
function lettersOf(s: string): string {
  return s.replace(/[^\p{L}\p{N}]/gu, "");
}

/** 文档最后一段正文的「指纹」用了多少个字符。太短会撞(满篇都是「见上」),太长会脆。 */
const TAIL_KEY_CHARS = 16;
/** 比这还短的指纹不拿来判(几个字的文档没有可核对的尾巴)。 */
const TAIL_KEY_MIN = 4;

const HTML_COMMENT = /<!--[\s\S]*?-->/g;
const HTML_SKIP_BLOCK = /<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const HTML_TAG = /<[^>]+>/g;
const HTML_ENTITY = /&[a-zA-Z]+;|&#\d+;/g;
const FETCH_TITLE = /<title>[\s\S]*?<\/title>/;
/** 不渲染成正文的行:HTML 注释、链接引用定义。 */
const NON_RENDERED_LINE = /^\s*(<!--|\[[^\]]+\]:\s)/;

/**
 * 把源文件压成「正文里的字母与数字」。
 *
 * ⚠️ **两边(源文件与读回的内容)都剥标签** —— 飞书读回来的是**带标签的 Markdown**
 * (`docs +fetch --doc-format markdown` 给的是 `<h1>…</h1>`、`<p>…</p>` 这种形态),
 * 只剥源文件那一侧的话,读回那一侧会把标签名里的字母(h1、p、li…)算进正文,
 * 指纹永远对不上 —— 于是每一份文档都被判成「不完整」(真机实测才发现)。
 * 两边剥法必须**逐字一致**,否则源文件里写在行内代码中的 `<id>` 这类字面量
 * 会在两边被处理成不同的样子。
 */
function sourceLetters(source: string, ext: "md" | "html"): string {
  const text = source
    .replace(HTML_SKIP_BLOCK, " ")
    .replace(HTML_COMMENT, " ")
    .replace(HTML_TAG, " ")
    .replace(HTML_ENTITY, " ");
  const lines = ext === "md"
    ? text.split("\n").filter((l) => !NON_RENDERED_LINE.test(l))
    : [text];
  return lettersOf(lines.join("\n"));
}

/**
 * 源文件的「结尾指纹」:最后一段正文里最后 {@link TAIL_KEY_CHARS} 个字母 / 数字 / 汉字。
 * 文档太短(不足 {@link TAIL_KEY_MIN} 个)时返回 `null` —— 那种文档没法核对,也不需要。
 */
export function tailKeyOf(source: string, ext: "md" | "html"): string | null {
  const letters = sourceLetters(source, ext);
  if (letters.length < TAIL_KEY_MIN) return null;
  return letters.slice(-TAIL_KEY_CHARS);
}

/**
 * 读回来的飞书文档是不是**完整的** —— 结尾指纹还在不在。
 *
 * 截断只会丢尾巴,所以「最后一段正文的尾巴还在」等价于「后面没有丢」。
 * 读回的内容是飞书转义过的 Markdown(`\~` `\[` 之类),指纹只取字母数字,不受影响。
 */
export function docLooksComplete(
  source: string,
  ext: "md" | "html",
  fetched: string,
): { readonly complete: boolean; readonly key: string | null } {
  const key = tailKeyOf(source, ext);
  if (key === null) return { complete: true, key: null };
  // ⚠️ **读回的那一侧也要剥标签** —— 飞书给回来的是带标签的 Markdown(见
  // `sourceLetters` 的注释)。不剥的话标签名里的字母混进正文,指纹永远对不上。
  const fetchedLetters = lettersOf(
    fetched.replace(FETCH_TITLE, " ").replace(HTML_TAG, " ").replace(HTML_ENTITY, " "),
  );
  // 飞书转义 / 改写可能动到最后一两个字:长指纹找不到时退到 8 个字符再试一次。
  const short = key.slice(-8);
  return { complete: fetchedLetters.includes(key) || (short.length >= TAIL_KEY_MIN && fetchedLetters.includes(short)), key };
}
