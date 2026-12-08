/**
 * Sansheng · 展示层构件(批次 UI U4)
 *
 * 存在的理由只有一个:**让「屏幕上每个字的字号 = 它该有的语义」成为一件有类型的事**。
 * 改这一层之前,`style={{ fontSize: "var(--text-caption)" }}` 这类行内样式在 7 个页面里被手抄了两百多次,
 * 结果是同一句话在不同页面有三种灰度,读者分不清哪行是标题、哪行是注解。
 *
 * ── 配套的阅读纪律(这一层真正的价值)──────────────────────────────
 *  1. **注解默认不在屏幕上。** 凡是解释「为什么这么算 / 为什么这个字段没接线」的句子,
 *     以前都是整段贴在页面下方(Agents 页四条、Harness 页三处),现在一律:
 *       - 一句话能说清的 → 页面上的 `hint`(≤ 24 字,摆得下就不该藏);
 *       - **出处 / 判据 / 机制** → `<Help id>`(`ui/Help.tsx`,内容全部来自 `lib/glossary.ts`);
 *       - 需要整段看的正文 → `<Disclosure>`(点开);
 *       - 纯开发者自述 → 回到本文件 / 页面文件头的注释里。
 *     ⚠️ **`hintTitle=`(渲染成 `title=` 悬停)已删除,不许再加回** —— 触屏不触发、
 *     不可复制、屏幕阅读器行为不一致,实测攒出过 2465 字「理论上存在、没人读完」的正文。
 *     判据在 `tests/web/annotation-budget.test.ts`。
 *     **反造假纪律没有放松**:数据从哪来、阈值是估算还是实测,仍然要能查到 —— 只是
 *     把它从「必须逐页读」降级为「想知道时点一下」。
 *  2. **正文默认截断。** 长 body 进 `.ss-clamp-*` + `<Disclosure>`,首屏不再被一整段
 *     推走。Agent 角色卡、计划卡、失败原因都适用。
 *  3. **元信息一行化。** kind / status / 角色 / 时间挤在一行,左对齐按重要性排,
 *     次要信息进 `title=`,不再给每张卡挂三行小字。
 *
 * 视觉沿用既有 token(--ink-* / --bone* / --jade / --amber / --cinnabar / --cyan /
 * --bamboo / --ochre),不新增配色、字体、间距体系;UI 标签一律不用 emoji。
 */
import { useState, type CSSProperties, type ReactNode } from "react";
import { Help } from "./Help";
import type { GlossaryId } from "@/lib/glossary";

/** 语气 = 语义色的有限集合(映射在 globals.css 的 `.ss-pill[data-tone]`)。 */
export type Tone = "bone" | "jade" | "amber" | "cinnabar" | "cyan" | "bamboo" | "mute" | "ochre";

/**
 * 元信息小标签。语气走 `data-tone`(样式在 CSS 里),不用行内 style ——
 * 这是这一层刻意收窄的 API:调用点不该再有 `style={{ color: ... }}`。
 */
export function Pill({
  tone = "bone",
  title,
  children,
}: {
  tone?: Tone;
  title?: string;
  children: ReactNode;
}) {
  return (
    <span className="ss-pill" data-tone={tone} title={title}>
      {children}
    </span>
  );
}

/**
 * 分段控件:一组**互斥**的选项 —— 项目详情的页签、工作项的三种视图、记录与交付物的过滤片、
 * 记忆页的三段。全站只有这一个写法(样式 `.ss-seg`,每一项高 28px)。
 *
 * ⚠️ 2026-12-07 之前这六处都是拿 `Pill`(`.ss-pill`:16px 高、10px 字)当按钮用:
 * 状态标签与可点的东西长得一样,而且它是全站最小的点击目标。
 * **`Pill` 只用来标状态**,可点的一律走这里或各自的按钮类(哨兵 `tests/web/ui-floor.test.ts`)。
 *
 * 给 `hrefOf` 就是真链接(每一面有自己的地址:可分享、可后退 —— 与左栏的行同一条理由);
 * 不给就是按钮(只换本页看哪一面,不该进浏览器历史)。
 */
export interface SegItem<K extends string> {
  readonly key: K;
  readonly label: ReactNode;
  /** 角标:这一段里有几件在等你。`0` / 不传不渲染(「0」不是信息)。 */
  readonly badge?: number;
}

export function Seg<K extends string>({
  items,
  value,
  onChange,
  hrefOf,
  ariaLabel,
  mark,
  className,
}: {
  items: readonly SegItem<K>[];
  value: K;
  onChange?: (key: K) => void;
  hrefOf?: (key: K) => string;
  ariaLabel: string;
  /** 容器上的 `data-role`(测试用)。每一项固定带 `data-tab=<key>`。 */
  mark?: string;
  className?: string;
}) {
  const tabs = items.map((it) => {
    const selected = it.key === value;
    const inner = (
      <>
        {it.label}
        {it.badge ? <span className="ss-seg-badge">{it.badge}</span> : null}
      </>
    );
    return hrefOf ? (
      <a
        key={it.key}
        href={hrefOf(it.key)}
        className="ss-seg-tab"
        aria-current={selected ? "page" : undefined}
        data-tab={it.key}
      >
        {inner}
      </a>
    ) : (
      <button
        key={it.key}
        type="button"
        role="tab"
        aria-selected={selected}
        className="ss-seg-tab"
        data-tab={it.key}
        onClick={() => onChange?.(it.key)}
      >
        {inner}
      </button>
    );
  });
  const cls = className ? `ss-seg ${className}` : "ss-seg";
  return hrefOf ? (
    <nav className={cls} aria-label={ariaLabel} data-role={mark}>
      {tabs}
    </nav>
  ) : (
    <div className={cls} role="tablist" aria-label={ariaLabel} data-role={mark}>
      {tabs}
    </div>
  );
}

/**
 * 页面抬头:标题 + 一行 hint(可省略)+ 右侧计数/操作区。
 * hint 是**一行**的短标;出处 / 判据走 `helpId`(点开看),**不再用悬停正文**。
 */
export function PageHeader({
  title,
  hint,
  helpId,
  aside,
}: {
  title: string;
  hint?: string;
  /** 出处 / 判据的词汇表条目 —— 渲染成标题旁一个 `?`。 */
  helpId?: GlossaryId;
  aside?: ReactNode;
}) {
  return (
    <header className="flex items-baseline justify-between gap-3 flex-wrap">
      <div className="flex items-baseline gap-2 min-w-0">
        <h1 className="ss-title">{title}</h1>
        {hint ? (
          <span className="ss-note truncate" title={helpId ? undefined : hint}>
            {hint}
          </span>
        ) : null}
        {helpId ? <Help id={helpId} /> : null}
      </div>
      {aside ? <div className="flex items-center gap-2 flex-wrap">{aside}</div> : null}
    </header>
  );
}

/**
 * 分区:标题 + 右侧计数/操作。**不编号** —— 旧页面的「① 意图头 / ② DAG 区」是产品设计
 * 文档的行号,对读页面的人零信息量,现在只留语义名(「计划」「执行」…)。
 */
export function Section({
  title,
  count,
  hint,
  helpId,
  aside,
  children,
  className,
}: {
  title: string;
  count?: number;
  hint?: string;
  /** 出处 / 判据的词汇表条目 —— 渲染成标题旁一个 `?`。与 `PageHeader` 同一语义。 */
  helpId?: GlossaryId;
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={className}>
      <div className="flex items-baseline justify-between gap-2 mb-2 flex-wrap">
        <div className="flex items-baseline gap-2 min-w-0">
          <h2 className="ss-section">{title}</h2>
          {typeof count === "number" ? <span className="ss-meta">{count}</span> : null}
          {hint ? (
            <span className="ss-note truncate" title={helpId ? undefined : hint}>
              {hint}
            </span>
          ) : null}
          {helpId ? <Help id={helpId} /> : null}
        </div>        {aside ? <div className="flex items-center gap-1.5 flex-wrap">{aside}</div> : null}
      </div>
      {children}
    </section>
  );
}

/**
 * 空态:**一句话说清是什么情况、为什么现在没有**(以后怎么才会有),再加**一个动作** ——
 * 用户在这儿真能做点什么的时候才给(去对话 / 谈新项目);平台自己会补上的(项目经理拆解、
 * 质检审完)就不给动作,只说「之后会出现在这里」。
 *
 * ⚠️ 「加载中」不是空态:还在读的时候用它,等于把「读不到」渲染成「没有」。
 */
export function EmptyState({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="ss-empty">
      <div>{children}</div>
      {action ? <div className="ss-empty-action">{action}</div> : null}
    </div>
  );
}

/**
 * 四种**红字外壳** —— 只有这一处定义。
 *
 * ⚠️ **为什么单独抽出来**:「这一处出错了 / 这一项不对」原先在十几个地方各写一遍
 * `style={{ color: "var(--cinnabar)" }}` ⇒ 改一次颜色要改十几处,而漏掉的那几处
 * **看起来完全一样**(都是红字)⇒ **没有任何检查会红**。
 * ⇒ 「红的壳」是**表现原语**,归 `primitives`;
 * **读槽的四态**归 `ui/DataState.tsx`(判据在那里,壳在这里)。
 */
/** 红字的**唯一颜色字面量**:改颜色只许改这一处。 */
const RED = "var(--cinnabar)";

/**
 * 红壳原语的公共入参。
 *
 * ⚠️ **`className` 是追加不是替换** —— 调用点常常还要带 `mt-1` 之类;
 * **`style` 里的 `color` 会被壳的颜色盖住**(除非显式传 `color`),
 * 这样「壳是红的」这条判据不会因为某次顺手加样式而失效。
 */
type RedShellProps = {
  children: ReactNode;
  title?: string;
  /** 追加的 class(壳自己的 class 保留)。 */
  className?: string;
  /** 覆盖颜色(默认 `var(--cinnabar)`)—— 只给「带兜底色」的旧调用点。 */
  color?: string;
} & React.HTMLAttributes<HTMLElement>;

function redShellClass(shell: string, extra: string | undefined): string {
  return extra ? `${shell} ${extra}` : shell;
}

export function RedNote({ children, title, className, color, style, ...rest }: RedShellProps) {
  return (
    <div
      className={redShellClass("ss-note", className)}
      style={{ ...style, color: color ?? RED }}
      title={title}
      {...rest}
    >
      {children}
    </div>
  );
}

/** 红字 + **等宽小字**:页首 / 侧栏那一行(行内,不能换块)。 */
export function RedMeta({
  children,
  title,
  className,
  color,
  style,
  as = "span",
  ...rest
}: RedShellProps & { as?: "span" | "div" }) {
  const cls = redShellClass("ss-meta", className);
  const st = { ...style, color: color ?? RED };
  return as === "div" ? (
    <div className={cls} style={st} title={title} {...rest}>
      {children}
    </div>
  ) : (
    <span className={cls} style={st} title={title} {...rest}>
      {children}
    </span>
  );
}

/** 红字 + **卡片**:主区里的错误块。 */
export function RedCard({ children, title, className, color, style, ...rest }: RedShellProps) {
  return (
    <div
      className={redShellClass("sansheng-card p-3 text-xs", className)}
      style={{ ...style, color: color ?? RED }}
      title={title}
      {...rest}
    >
      {children}
    </div>
  );
}

/** 红字 + **空态壳**:「这里本来该有东西,现在读不到」。 */
export function RedEmpty({ children, title, className, color, style, ...rest }: RedShellProps) {
  return (
    <div
      className={redShellClass("ss-empty", className)}
      style={{ ...style, color: color ?? RED }}
      title={title}
      {...rest}
    >
      {children}
    </div>
  );
}

/**
 * 红字 + **无壳小字**:已经在卡片里的时候用 ——
 * 再套一层卡片就是卡片套卡片(那一层要清掉的正是嵌套的壳)。
 */
export function RedInline({ children, title, className, color, style, ...rest }: RedShellProps) {
  return (
    <div
      className={redShellClass("p-2 text-xs", className)}
      style={{ ...style, color: color ?? RED }}
      title={title}
      {...rest}
    >
      {children}
    </div>
  );
}

/**
 * 「点开看细节」容器(原生 <details>)。默认收起,标题是**一个词**级别的动作提示。
 * 用来装:失败原因全文、估算口径说明、id / 依赖等原始字段。
 */
export function Disclosure({
  summary,
  defaultOpen = false,
  lazy = false,
  children,
}: {
  summary: string;
  defaultOpen?: boolean;
  /**
   * 子内容**等展开才画** —— 里面要取数、或者内容很长时用它:收着的时候不发请求、不占位置。
   * (2026-12-08 企业级打磨 P7b;此前历史版本一打开页面就为每份提示词各发一次请求。)
   */
  lazy?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const body = (
    <div className="ss-note" style={{ paddingTop: 6 }}>
      {children}
    </div>
  );
  if (!lazy) {
    return (
      <details className="ss-disclosure" open={defaultOpen}>
        <summary>{summary}</summary>
        {body}
      </details>
    );
  }
  return (
    <details className="ss-disclosure" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{summary}</summary>
      {open ? body : null}
    </details>
  );
}

/** 左侧色条:一条就说明「这条要人管」(等决策 / 失败),比整块染色安静得多。 */
export function Flag({ tone = "bone", children }: { tone?: Tone; children: ReactNode }) {
  return (
    <div className="ss-flag" data-tone={tone}>
      {children}
    </div>
  );
}

/** 键值行:左标签右值。用于「提示词 3766 字符 / 读盘注入」这类事实陈述。 */
export function KV({
  label,
  value,
  title,
  children,
}: {
  label: string;
  value?: ReactNode;
  title?: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex items-baseline gap-2 py-0.5" style={{ fontSize: "var(--text-caption)", lineHeight: "var(--text-caption--line-height)" }}>
      <span className="ss-meta flex-none" style={{ minWidth: 52 }}>
        {label}
      </span>
      <span className="flex items-center gap-1.5 flex-wrap min-w-0" style={{ color: "var(--bone-dim)" }}>
        {value}
        {children}
      </span>
      {title ? <span className="ss-meta truncate">{title}</span> : null}
    </div>
  );
}

/**
 * 统计条:一串「标签 + 数字」。**所有数字必须来自真实数组的 length**,
 * 调用方负责保证这一点(见各页面的反造假注释),本组件不造数。
 */
export function StatStrip({
  items,
  separator = "·",
}: {
  items: Array<{ label: string; value: ReactNode; tone?: Tone; title?: string }>;
  separator?: string;
}) {
  return (
    <div className="flex items-center gap-1.5 flex-wrap ss-meta">
      {items.map((it, i) => (
        <span key={it.label} className="flex items-center gap-1.5" title={it.title}>
          {i > 0 ? <span>{separator}</span> : null}
          <span>{it.label}</span>
          <span style={{ color: toneColor(it.tone) }}>{it.value}</span>
        </span>
      ))}
    </div>
  );
}

/** 进度条(Goals 页的唯一可视化):高度 3px,右侧跟百分比。 */
export function Progress({ pct, tone = "jade" }: { pct: number; tone?: Tone }) {
  return (
    <div
      style={{ flex: 1, height: 3, background: "var(--ink-3)", borderRadius: 2, overflow: "hidden" }}
    >
      <div style={{ width: `${pct}%`, height: "100%", background: toneColor(tone) }} />
    </div>
  );
}

/** 多行截断容器,配合 `<Disclosure>` 的「展开」使用。 */
export function Clamp({
  lines = 3,
  children,
  style,
}: {
  lines?: 2 | 3 | 4;
  children: ReactNode;
  style?: CSSProperties;
}) {
  return (
    <div className={`ss-body ss-clamp-${lines}`} style={style}>
      {children}
    </div>
  );
}

/** tone → CSS 变量。放在一处,避免每个组件各写一遍 switch。 */
export function toneColor(tone: Tone | undefined): string {
  switch (tone) {
    case "jade":
      return "var(--jade)";
    case "amber":
      return "var(--amber)";
    case "cinnabar":
      return RED;
    case "cyan":
      return "var(--cyan)";
    case "bamboo":
      return "var(--bamboo)";
    case "ochre":
      return "var(--ochre)";
    case "mute":
      return "var(--bone-mute)";
    default:
      return "var(--bone-dim)";
  }
}
