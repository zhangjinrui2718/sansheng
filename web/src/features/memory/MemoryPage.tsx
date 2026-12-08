/**
 * 记忆屏(旧 `Memory.tsx` 改接新接口)
 *
 * ── 画像段回来了(批次 16)──────────────────────────────────────
 *
 * 上一轮改造时把「用户画像」段删掉了,理由写在这里:**契约里当时没有画像这一层**
 * —— 领域类型只有记忆碎片,没有对应视图对象,也没有端点。
 *
 * 现在后端补上了(契约「HTTP 接口面」已冻结包含它),所以这一段按原样恢复:
 *
 *   GET /api/memory/fragments[?limit=] → { fragments: MemoryFragmentView[] }
 *   GET /api/profile                   → { entries: Record<string, unknown> }
 *
 * 两者是**两层,不是一个取代另一个**:片段是流水式记录(「用户说过 X」),
 * 画像是当前的结构化摘要(「用户是谁」)。所以它们并列,不合并成一个列表 ——
 * 合并会丢掉「这条是概括还是原话」这个区别。
 *
 * `entries` 的 value 是**任意 JSON**(契约里就是 `unknown`),所以这里不猜结构:
 * 字符串按原文渲染,其余按 JSON 渲染;后端在解析失败时如实回的
 * `{ __unparsable: true }` 标记也照实说明,不装作正常。
 *
 * 碎片按 kind 分组。`FragmentKind` 是闭合联合(fact|preference|project|context|summary)
 * —— 这是项目纪律,不要扩展;未知 kind 原样显示英文,不猜含义。
 *
 * ── 第三段「知识语料」(2026-10-08)────────────────────────────────
 *
 * 用户把**只读检索语料**(设计 `docs/DESIGN-KNOWLEDGE.md`)的读面放在了这里。它**不是记忆**:
 *
 *   记忆  关于**用户**(偏好 / 事实),模型写、**会淡忘**;
 *   语料  关于**项目 / 组织**(工件正文 + 对话正文),**平台索引、agent 只读、不淡忘**。
 *
 * 所以它是**独立的一段**,不并进上面两张列表 —— 并进去会丢掉「这条是用户说的,还是项目里
 * 写过的」这个区别。这一段要回答的问题是**「这个机制有没有在正常运行」**,所以它先给判据
 * (见 `lib/knowledgeState.ts` 的 `corpusStatus`:读不到 > 索引坏了 > 空 > 落后 > 正常),
 * 再给量级与时效,最后才是明细检索。
 */
import { useEffect, useState } from "react";
import {
  Clamp,
  Disclosure,
  EmptyState,
  PageHeader,
  Pill,
  Section,
  Seg,
  StatStrip,
} from "@/components/ui/primitives";
import type { KnowledgeChunkView, KnowledgeOverviewView, MemoryFragmentView } from "@shared/types/platform";
import * as api from "@/lib/api";
import { errorMessage } from "@/lib/api";
import { corpusStatus, corpusTone, fmtSpan, pendingTotal } from "@/lib/knowledgeState";
import { chunkSourceLabel, chunkSourceLocation } from "@/lib/entityMeta";
import { toConversation, toHash } from "@/app/router";
import { fmtTime } from "@/lib/vocab";
import { DataState, ReadError, remoteListOf, remoteOf } from "@/components/ui/DataState";
import { RedNote } from "@/components/ui/primitives";
import { Markdown } from "@/features/chat/Markdown";

const KIND_ORDER = ["fact", "preference", "project", "context", "summary"] as const;
type FragmentKind = (typeof KIND_ORDER)[number];

const KIND_LABEL: Record<FragmentKind, string> = {
  fact: "事实",
  preference: "偏好",
  project: "项目",
  context: "上下文",
  summary: "摘要",
};

/** module-level type guard:把 runtime 的 kind 字符串收窄到闭合 union。 */
function isFragmentKind(value: string): value is FragmentKind {
  return (KIND_ORDER as readonly string[]).includes(value);
}

function kindLabel(kind: string): string {
  return isFragmentKind(kind) ? KIND_LABEL[kind] : kind;
}

function kindOrder(kind: string): number {
  const i = (KIND_ORDER as readonly string[]).indexOf(kind);
  return i === -1 ? KIND_ORDER.length : i;
}

/** 后端解析不了某条画像时回的标记 —— 如实说明,不装作正常。 */
function isUnparsable(v: unknown): boolean {
  return (
    typeof v === "object" &&
    v !== null &&
    !Array.isArray(v) &&
    (v as Record<string, unknown>)["__unparsable"] === true
  );
}

/** 画像项的 value 是任意 JSON。字符串按原文,其余按 JSON —— **不猜结构**。 */
function stringifyValue(v: unknown): string {
  if (typeof v === "string") return v;
  try {
    const s = JSON.stringify(v, null, 2);
    return s === undefined ? String(v) : s;
  } catch {
    return String(v);
  }
}

/**
 * 明细区一次取多少块。
 *
 * 一处定义两处用(请求 + 屏幕上那句「最近索引的 N 块」直接读响应长度)——
 * 分开写会得到「请求 10 条、标签说 20 条」这种只有对着看才发现的不一致。
 */
const CHUNK_PAGE_SIZE = 10;

/** S-F:三段的分段控件(画像 / 碎片 / 语料)。量在页头 StatStrip 常显,这里只有名字。 */
type MemoryTab = "profile" | "fragments" | "corpus";

const MEMORY_TABS: ReadonlyArray<{ key: MemoryTab; label: string }> = [
  { key: "profile", label: "画像" },
  { key: "fragments", label: "碎片" },
  { key: "corpus", label: "语料" },
];

export function MemoryPage() {
  const [tab, setTab] = useState<MemoryTab>("profile");
  const [fragments, setFragments] = useState<MemoryFragmentView[]>([]);
  const [entries, setEntries] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
  // 「还没查过」不等于「查过了,是空」—— 初值 true。
  const [loading, setLoading] = useState(true);
  const [profileLoading, setProfileLoading] = useState(true);

  // ── 知识语料(独立于上面两条:它坏了不该让记忆那两段变成空态)──
  const [knowledge, setKnowledge] = useState<KnowledgeOverviewView | null>(null);
  const [knowledgeError, setKnowledgeError] = useState<string | null>(null);
  const [knowledgeLoading, setKnowledgeLoading] = useState(true);
  const [q, setQ] = useState("");
  const [chunkProject, setChunkProject] = useState<string | null>(null);
  const [chunks, setChunks] = useState<KnowledgeChunkView[] | null>(null);
  const [chunksError, setChunksError] = useState<string | null>(null);
  const [chunksLoading, setChunksLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      // 两个端点**各自独立**(一条失败不该把另一条也变成空态):
      // 画像坏了不该让碎片列表消失,反之亦然。
      try {
        const res = await api.listMemoryFragments();
        if (cancelled) return;
        setFragments(Array.isArray(res.fragments) ? res.fragments : []);
        setError(null);
      } catch (e) {
        if (!cancelled) setError(errorMessage(e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    async function loadProfile() {
      try {
        const res = await api.getProfile();
        if (cancelled) return;
        const raw: unknown = res.entries;
        setEntries(
          raw !== null && typeof raw === "object" && !Array.isArray(raw)
            ? (raw as Record<string, unknown>)
            : null,
        );
        setProfileError(null);
      } catch (e) {
        if (!cancelled) setProfileError(errorMessage(e));
      } finally {
        if (!cancelled) setProfileLoading(false);
      }
    }
    async function loadKnowledge() {
      try {
        const res = await api.getKnowledgeOverview();
        if (!cancelled) { setKnowledge(res); setKnowledgeError(null); }
      } catch (e) {
        if (!cancelled) setKnowledgeError(errorMessage(e));
      } finally {
        if (!cancelled) setKnowledgeLoading(false);
      }
    }
    async function loadInitialChunks() {
      setChunksLoading(true);
      try {
        // 不传 q = **按时间浏览**最近索引的块(合法用法,不是"空检索")
        const res = await api.listKnowledgeChunks({ limit: CHUNK_PAGE_SIZE });
        if (!cancelled) { setChunks(res.chunks); setChunksError(null); }
      } catch (e) {
        if (!cancelled) setChunksError(errorMessage(e));
      } finally {
        if (!cancelled) setChunksLoading(false);
      }
    }
    void load();
    void loadProfile();
    void loadKnowledge();
    void loadInitialChunks();
    return () => {
      cancelled = true;
    };
  }, []);

  /** 明细:有 `query` 走检索,没有则按时间浏览。**错误原样显示**,别说成「没有结果」。 */
  async function loadChunks(query: string, projectId: string | null): Promise<void> {
    setChunksLoading(true);
    try {
      const res = await api.listKnowledgeChunks({
        ...(query.trim() !== "" ? { q: query } : {}),
        ...(projectId !== null ? { projectId } : {}),
        limit: CHUNK_PAGE_SIZE,
      });
      setChunks(res.chunks);
      setChunksError(null);
    } catch (e) {
      // ⚠️ 不清空上一次的结果:一次「查询词太短」不该把屏幕上已有的东西抹掉,
      // 那会让「参数错了」看起来像「语料没了」。
      setChunksError(errorMessage(e));
    } finally {
      setChunksLoading(false);
    }
  }

  const profileKeys = entries === null ? [] : Object.keys(entries).sort();
  // ⚠️ **读不到也要有状态** —— 那是这一段最该说清楚的一种情况,所以判据不依赖 corpus 非空。
  const corpus = knowledge === null ? null : corpusStatus(knowledge);

  // 按 kind 分组;组内 createdAt 倒序。分组只依据本次真实返回的 kind 值。
  const groups = new Map<string, MemoryFragmentView[]>();
  for (const f of fragments) {
    const bucket = groups.get(f.kind);
    if (bucket) bucket.push(f);
    else groups.set(f.kind, [f]);
  }
  const grouped = [...groups.entries()]
    .sort((a, b) => kindOrder(a[0]) - kindOrder(b[0]))
    .map(([kind, rows]) => ({
      kind,
      rows: [...rows].sort((a, b) => b.createdAt - a.createdAt),
    }));

  return (
    <div className="ss-page">
      <PageHeader
        title="记忆"
        helpId="memory.sections"
        aside={
          <StatStrip
            items={[
              { label: "画像项", value: profileKeys.length },
              { label: "碎片", value: fragments.length },
              {
                label: "语料块",
                value: knowledge === null ? "—" : knowledge.runtime === "ok" ? knowledge.chunks : "读不到",
                tone: knowledge !== null && knowledge.runtime === "ok" ? "jade" : "mute",
                title: "知识语料的块数;读不到 ≠ 0",
              },
            ]}
          />
        }
      />

      {error !== null ? <ReadError error={error} variant="card" /> : null}

      {/*
        S-F(2026-11-17 减法):三段 → **分段控件**(画像 / 碎片 / 语料),一次看一段。
        三段是两套东西(画像与碎片 = 关于用户;语料 = 关于项目,平台索引、agent 只读),
        平铺在一只屏上互相顶走;计数字段在页头 StatStrip 里**常显**,切到哪段都能看见量。
      */}
      <Seg
        ariaLabel="记忆的三段"
        mark="memory-tabs"
        value={tab}
        onChange={setTab}
        items={MEMORY_TABS}
      />

      {/* 「结构化摘要 · 与碎片互补」删了(2026-10-26):它解释的是**这一页的布局**,
          而两块的标题已经说完了(「用户画像」/「碎片」)。**标题说得清的,不要再解释一遍**。 */}
      {tab === "profile" && (
      <Section title="用户画像" count={profileKeys.length}>
        <DataState
          what="用户画像"
          state={remoteOf(entries ?? {}, profileError, profileLoading)}
          variant="card"
          loadingLabel="加载中…"
        >
          {() => (
            profileKeys.length === 0 ? (
              /* 空态三件套:是什么 / 怎么才会有 / 一个动作(判据在 tests/web/empty-states.test.ts)。 */
              <EmptyState action={<a className="ss-link" href={toHash(toConversation(null))}>去对话</a>}>
                还没有画像 —— 和三生聊过、说过你的偏好之后,它会记下来
              </EmptyState>
            ) : (
              <div className="grid gap-1.5">
            {profileKeys.map((key) => {
              const value = entries?.[key];
              const broken = isUnparsable(value);
              const text = stringifyValue(value);
              const long = text.length > 120;
              return (
                <div key={key} className="sansheng-card p-2">
                  <div className="ss-meta font-mono truncate" title={key}>
                    {key}
                  </div>
                  {broken ? (
                    <RedNote>
                      这一项的 JSON 在库里解析失败 —— 后端如实回了 {"{ __unparsable: true }"},没有原文可显示。
                    </RedNote>
                  ) : long ? (
                    <>
                      <Clamp lines={3}>{text}</Clamp>
                      <Disclosure summary="全文">
                        <pre style={{ whiteSpace: "pre-wrap", wordBreak: "break-word", margin: 0 }}>
                          {text}
                        </pre>
                      </Disclosure>
                    </>
                  ) : (
                    <div className="ss-body" style={{ color: "var(--bone)" }}>
                      {text}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
            )
          )}
        </DataState>
      </Section>
      )}

      {tab === "fragments" && (
      <Section title="碎片" count={fragments.length}>
        <DataState
          what="记忆碎片"
          state={remoteListOf(fragments, loading, error)}
          variant="card"
          loadingLabel="加载中…"
        >
          {() => (
            fragments.length === 0 ? (
              <EmptyState action={<a className="ss-link" href={toHash(toConversation(null))}>去对话</a>}>
                还没有记忆碎片 —— 三生在对话里记下关于你的事之后会出现在这里
              </EmptyState>
            ) : (
              <div className="grid gap-4">
            {grouped.map(({ kind, rows }) => (
              <div key={kind} title={kind}>
                <Section title={kindLabel(kind)} count={rows.length}>
                  <div className="grid gap-1.5">
                    {rows.map((f) => {
                      const meta: string[] = [fmtTime(f.createdAt)];
                      if (typeof f.importance === "number") meta.push(`重要度 ${f.importance}`);
                      if (typeof f.accessCount === "number") meta.push(`访问 ${f.accessCount}`);
                      const long = f.content.length > 80;
                      return (
                        <div key={f.id} className="sansheng-card p-2">
                          <div className="ss-meta" title={meta.join(" · ")}>
                            {meta[0]}
                          </div>
                          {long ? (
                            <>
                              <Clamp lines={3}>{f.content}</Clamp>
                              <Disclosure summary="全文">{f.content}</Disclosure>
                            </>
                          ) : (
                            <div className="ss-body" style={{ color: "var(--bone)" }}>
                              {f.content}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </Section>
              </div>
            ))}
          </div>
            )
          )}
        </DataState>
      </Section>
      )}

      {tab === "corpus" && (
      <Section
        title="知识语料"
        count={knowledge !== null && knowledge.runtime === "ok" ? knowledge.chunks : undefined}
        helpId="knowledge.corpus"
      >
        <DataState
          what="知识语料"
          state={remoteOf(knowledge, knowledgeError, knowledgeLoading)}
          variant="card"
          loadingLabel="加载中…"
          unavailable="读不到知识语料。"
        >
          {(knowledge) => {
            const corpus = corpusStatus(knowledge);
            return (
              <div className="grid gap-3">
            {/* ① 机制状态:一行判据 + 量级 / 时效 */}
            <div className="sansheng-card p-2 grid gap-1.5">
              <div className="flex items-center gap-2 flex-wrap">
                <Pill tone={corpusTone(corpus.level)} title={corpus.detail}>
                  {corpus.label}
                </Pill>
                <span className="ss-note">{corpus.detail}</span>
              </div>
              <StatStrip
                items={[
                  { label: "语料块", value: knowledge.chunks },
                  {
                    label: "来源",
                    value: `${knowledge.sourcesIndexed.artifacts} 工件 + ${knowledge.sourcesIndexed.messages} 消息`,
                    title: "已进语料的来源条数(不是块数:一份工件会被切成多块)",
                  },
                  {
                    label: "待索引",
                    value: pendingTotal(knowledge),
                    tone: pendingTotal(knowledge) > 0 ? "amber" : "jade",
                    title: "库里有、语料里还没有的来源数。它给 0 才说明索引跟得上。",
                  },
                  {
                    label: "全文索引",
                    value: knowledge.ftsRows,
                    tone: knowledge.ftsRows === knowledge.chunks ? "jade" : "cinnabar",
                    title: "与「语料块」必须相等;不等 = 索引损坏",
                  },
                  {
                    label: "覆盖项目",
                    value: `${knowledge.projects.filter((p) => p.chunks > 0).length} / ${knowledge.projects.length}`,
                    title: "有语料的项目数 / 项目总数 —— 只给数,不列项目(这一页是跨项目的面)",
                  },
                  /* 「上次索引 / 落后」两格已删(Wave 7):上面那句状态判据
                     (`corpus.detail`)带着同一组数字 —— 台账只留判据说不到的。 */
                ]}
              />
            </div>

            {/* ② 待索引的是**哪几条**(数字之外要能看到明细,不然只能靠猜) */}
            {knowledge.pending.preview.length > 0 ? (
              <div className="sansheng-card p-2 grid gap-1">
                <div className="ss-meta">还没进语料的来源(最多列 5 条)</div>
                {knowledge.pending.preview.map((r) => (
                  <div key={`${r.sourceKind}:${r.sourceId}`} className="ss-note truncate" title={r.sourceId}>
                    [{r.sourceKind === "artifact" ? "工件" : "消息"}] {r.label}
                  </div>
                ))}
              </div>
            ) : null}

            {/* ③ 明细:检索(有 q)或浏览(没 q)。
                ⚠️ 项目这一维只作为这里的**筛选控件**出现,不在概览里铺开 ——
                这一页是跨项目的面,把某个项目的名字与它的量摆上来会读成"这页在讲那个项目"。 */}
            <div className="sansheng-card p-2 grid gap-2">
              <form
                className="flex items-center gap-2 flex-wrap"
                onSubmit={(e) => {
                  e.preventDefault();
                  void loadChunks(q, chunkProject);
                }}
              >
                <input
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="检索语料(中文至少 2 个字)…"
                  className="ss-filter-input"
                  aria-label="检索知识语料"
                />
                <select
                  value={chunkProject ?? ""}
                  onChange={(e) => {
                    const v = e.target.value === "" ? null : e.target.value;
                    setChunkProject(v);
                    void loadChunks(q, v);
                  }}
                  className="ss-filter-input"
                  aria-label="按项目过滤"
                >
                  <option value="">全部项目</option>
                  {knowledge.projects.map((row) => (
                    <option key={row.projectId} value={row.projectId}>
                      {row.name}
                    </option>
                  ))}
                </select>
                <button type="submit" className="sansheng-button sansheng-button-sm">
                  查询
                </button>
                {q.trim() !== "" ? (
                  <button
                    type="button"
                    className="sansheng-button sansheng-button-sm"
                    onClick={() => {
                      setQ("");
                      void loadChunks("", chunkProject);
                    }}
                  >
                    清空
                  </button>
                ) : null}
              </form>

              {chunksError !== null ? (
                <ReadError error={chunksError} label="" variant="note" />
              ) : null}

              {/* 「查询中」是还在读,不是空态 —— 用空态的壳会把「读不到」渲染成「没有」。 */}
              {chunksLoading ? (
                <div className="ss-note" data-role="corpus-searching">查询中…</div>
              ) : chunks === null ? null : chunks.length === 0 ? (
                <EmptyState>
                  {q.trim() === ""
                    ? "这个范围里还没有语料 —— 它是平台从对话和工件里自动整理出来的"
                    : `没有搜到「${q}」—— 换个词试试;搜不到不等于项目里没有`}
                </EmptyState>
              ) : (
                <div className="grid gap-1.5">
                  <div className="ss-meta">
                    {q.trim() === "" ? `最近索引的 ${chunks.length} 块` : `命中 ${chunks.length} 块`}
                    {chunkProject !== null ? " · 已按项目过滤" : ""}
                  </div>
                  {chunks.map((c) => {
                    /**
                     * 来源的**地址**与**名字**同源(`lib/entityMeta.ts`)——
                     * 语料是全局可读的,所以它的来源几乎总是**别的项目**里的东西:
                     * 不带项目坐标的地址是**半个地址**(点得动、跳得过去、就是找不到)。
                     */
                    const sourceTo = chunkSourceLocation(c);
                    const sourceTitle = chunkSourceLabel(c);
                    const linkLabel = c.sourceKind === "message" ? "查看对应对话" : sourceTitle;
                    return (
                    <div key={c.id} className="sansheng-card p-2 grid gap-1">
                      <div className="ss-meta flex items-center gap-1 flex-wrap" title={`${c.id} · ${sourceTitle}`}>
                        [{c.sourceKind === "artifact" ? "工件" : "消息"}]{" "}
                        {sourceTo === null ? (
                          linkLabel
                        ) : (
                          <a className="ss-link" href={toHash(sourceTo)} title={sourceTitle}>
                            {linkLabel}
                          </a>
                        )}
                        {c.projectName !== null ? ` · ${c.projectName}` : ""}
                        {c.bodyPath !== null
                          ? ` · ${c.bodyPath}${c.commitSha !== null ? `@${c.commitSha.slice(0, 8)}` : ""}`
                          : ""}
                        {` · [${c.offset}, ${c.offset + c.length})`}
                      </div>
                      {/* ⚠️ 三态:不是 ok 就都不是「空正文」 */}
                      {c.state !== "ok" ? (
                        <RedNote>
                          {c.state === "unavailable"
                            ? "读不到正文"
                            : "索引记的那一段与来源现在的内容不一致"}
                          :{c.problem}
                        </RedNote>
                      ) : null}
                      {c.state === "unavailable" ? null : (
                        <>
                          <Clamp lines={3}>
                            <Markdown text={c.excerpt} />
                          </Clamp>
                          <Disclosure summary="全文">
                            <Markdown text={c.text} />
                          </Disclosure>
                        </>
                      )}
                    </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
            );
          }}
        </DataState>
      </Section>
      )}
    </div>
  );
}
