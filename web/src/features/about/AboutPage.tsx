/**
 * 「关于」—— 给甲方的使用指南(2026-12-07,企业级打磨 P3 重写)
 *
 * ── 之前是什么 ────────────────────────────────────────────────────
 *
 * 2026-10-26 用户原话「去除掉现在页面上面过多的注释」之后,解释收进了 `lib/glossary.ts`,
 * 这一页是「想查的时候查得到的地方」。但它长成了一份工程备注:34 条词语连着 id、文件路径、
 * 端点全文铺开,「四态」写的是 `runtime: "unavailable"` 与 `ProjectLiveView`,
 * 已知不实之处带着迁移编号 —— 一页 6690 字,没有一个字是站在甲方角度写的。
 *
 * ── 现在答五个问题 ────────────────────────────────────────────────
 *
 *   ① 怎么开始(三步,前两步给真链接);
 *   ② 该我表态的有哪几件、在哪儿表态;
 *   ③ 屏幕上的几种样子怎么读(还在读 / 读不到 / 真的没有 / 读到了);
 *  ④ 词语(按地方分,默认收起 —— 想查的时候查得到);
 *   ⑤ 已知限制(做不到的就写做不到,默认收起);
 *   ⑥ 本机信息(版本 / 模型 / 数据目录 / 工作目录)。
 *
 * ⚠️ **全页没有一个代码标识符**:文件路径、端点、条目 id、判据原话都不上屏
 * (`tests/web/about-page.test.ts` 逐条钉)。词语与限制的数据只在 `lib/glossary.ts` 一处,
 * 这一页只做渲染。
 */
import type { ReactNode } from "react";
import { PageHeader, Section, Disclosure, KV } from "@/components/ui/primitives";
import { DataState } from "@/components/ui/DataState";
import { GLOSSARY, GLOSSARY_AREAS, GAP_AREAS, KNOWN_GAPS, type GlossaryId } from "@/lib/glossary";
import { ROLE_LABEL } from "@/lib/vocab";
import { toHash, toConversation, toRoute } from "@/app/router";
import { useLocalInfo } from "./localInfo";

const GLOSSARY_IDS = Object.keys(GLOSSARY) as GlossaryId[];

/** 三步开始。前两步是真链接 —— 这一步用户自己就能做,就该点得动。 */
const STEPS: ReadonlyArray<{ title: string; text: string; link?: { label: string; href: string } }> = [
  {
    title: "接上模型",
    text: "到设置里填一家的密钥,填好就能开始。",
    link: { label: "去设置", href: toHash(toRoute("settings")) },
  },
  {
    title: "谈一件事",
    text: "和业务经理聊你想做的事,谈拢就成了第一个项目。",
    link: { label: "去对话", href: toHash(toConversation(null)) },
  },
  {
    title: "看进展",
    text: "项目页看每条工作项;该你表态的事,在业务经理页输入框上方。",
    link: { label: "全部项目", href: toHash(toRoute("projects")) },
  },
];

/** 该甲方表态的四件事。标签用界面上已有的词(不多造一个「待你结项」)。 */
const ACTIONS: ReadonlyArray<{ label: string; what: string; where: string }> = [
  { label: "待你回答", what: "业务经理向你提的问题", where: "业务经理页输入框上方" },
  { label: "待你确认开工", what: "项目经理拆出来的工作计划,确认了才开工", where: "同上" },
  { label: "待你验收", what: "一份交付物做完了", where: "同上,或项目页的「交付物」" },
  { label: "同意结项", what: "全部做完、全部验收之后,业务经理会来问", where: "业务经理页输入框上方" },
];

/** 屏幕上的四种样子 —— 左边是它长什么样(用的就是真样式),右边是什么意思。顺序即判据。 */
const READINGS: ReadonlyArray<{ look: "loading" | "unreadable" | "empty" | "ready"; title: string; mean: string }> = [
  { look: "loading", title: "还在读", mean: "先别下结论,读完会自己换掉。" },
  { look: "unreadable", title: "读不到", mean: "这次没读到,不是「没有」;原因就写在红字里。" },
  { look: "empty", title: "真的没有", mean: "查过了,确实没有;框里会说以后怎么才会有。" },
  { look: "ready", title: "读到了", mean: "正常显示内容。" },
];

function Look({ kind }: { kind: (typeof READINGS)[number]["look"] }): ReactNode {
  if (kind === "loading") return <span className="ss-note">加载中…</span>;
  if (kind === "unreadable") {
    return (
      <span style={{ color: "var(--danger)" }}>
        读不到…
        <br />
        加载失败:…
      </span>
    );
  }
  if (kind === "empty") {
    return (
      <span className="ss-empty" style={{ display: "inline-block", padding: "2px 8px" }}>
        还没有…
      </span>
    );
  }
  return <span style={{ color: "var(--text-1)" }}>内容</span>;
}

/** 读面四态只有一条写法(`<DataState>`);读失败时给一个「重试」。 */
function LocalInfo(): ReactNode {
  const [state, retry] = useLocalInfo();
  return (
    <DataState what="本机信息" state={state} variant="note" errorLabel="" unavailable="读不到本机信息。" loadingLabel="读取中…" onRetry={retry}>
      {(rows) => (
        <div>
          {rows.map((r) => (
            <KV
              key={r.label}
              label={r.label}
              value={<span className={r.label === "版本" || r.label === "模型" ? "" : "font-mono break-all"}>{r.value}</span>}
            />
          ))}
        </div>
      )}
    </DataState>
  );
}

/** 一行两栏:左边窄栏(标签 / 样子),右边是说明。 */
function Row({ left, children }: { left: ReactNode; children: ReactNode }): ReactNode {
  return (
    <div className="flex gap-4 py-2" style={{ borderBottom: "1px solid var(--surface-border)" }}>
      <div className="flex-none" style={{ width: 148 }}>
        {left}
      </div>
      <div className="ss-body min-w-0">{children}</div>
    </div>
  );
}

export function AboutPage(): ReactNode {
  return (
    <div className="ss-page" style={{ maxWidth: 860 }}>
      <PageHeader title="关于" />

      <p className="ss-body" style={{ color: "var(--text-1)", fontSize: "var(--text-body-lg)" }}>
        三生是一个由五个角色组成的小组:你只和{ROLE_LABEL.business_manager}说话,他带着{ROLE_LABEL.project_manager}、
        {ROLE_LABEL.research_worker}、{ROLE_LABEL.coding_worker}、{ROLE_LABEL.quality_reviewer}把事做完。
      </p>

      <Section title="怎么开始">
        <div>
          {STEPS.map((s, i) => (
            <Row key={s.title} left={<span style={{ color: "var(--text-1)" }}>{i + 1}. {s.title}</span>}>
              {s.text}
              {s.link ? (
                <>
                  {" "}
                  <a className="ss-link" href={s.link.href}>
                    {s.link.label}
                  </a>
                </>
              ) : null}
            </Row>
          ))}
        </div>
      </Section>

      <Section title="该你表态的四件事">
        <div>
          {ACTIONS.map((a) => (
            <Row key={a.label} left={<span style={{ color: "var(--text-1)", fontWeight: 500 }}>{a.label}</span>}>
              {a.what}
              <span style={{ color: "var(--text-3)" }}> —— {a.where}</span>
            </Row>
          ))}
        </div>
      </Section>

      <Section title="怎么读屏幕">
        <div>
          {READINGS.map((r) => (
            <Row key={r.title} left={<Look kind={r.look} />}>
              <span style={{ color: "var(--text-1)" }}>{r.title}</span> —— {r.mean}
            </Row>
          ))}
        </div>
        <div className="ss-note" style={{ marginTop: 8 }}>
          项目列表上的分组:在等你(有事等你)/ 在跑(有人在做)/ 停着(有活没做成,要你看一眼)/ 进行中 / 已结项。
        </div>
      </Section>

      <Section title="词语" count={GLOSSARY_IDS.length}>
        <div className="flex flex-col gap-2">
          {GLOSSARY_AREAS.map((area) => {
            const ids = GLOSSARY_IDS.filter((id) => GLOSSARY[id].area === area);
            return (
              <Disclosure key={area} summary={`${area} · ${ids.length} 个词`}>
                <div className="flex flex-col gap-3" style={{ padding: "4px 0 6px" }}>
                  {ids.map((id) => (
                    <div key={id}>
                      <div style={{ color: "var(--text-1)" }}>
                        {GLOSSARY[id].term} —— {GLOSSARY[id].line}
                      </div>
                      <div className="ss-note">{GLOSSARY[id].detail}</div>
                    </div>
                  ))}
                </div>
              </Disclosure>
            );
          })}
        </div>
      </Section>

      <Section title="已知限制" count={KNOWN_GAPS.length}>
        <Disclosure summary={`展开全部 ${KNOWN_GAPS.length} 条`}>
          <div className="flex flex-col gap-4" style={{ padding: "6px 0" }}>
            {GAP_AREAS.map((area) => (
              <div key={area}>
                <div className="ss-meta" style={{ marginBottom: 4 }}>
                  {area}
                </div>
                <div className="flex flex-col gap-3">
                  {KNOWN_GAPS.filter((g) => g.area === area).map((g) => (
                    <div key={g.what}>
                      <div style={{ color: "var(--ochre)" }}>{g.what}</div>
                      <div className="ss-note">{g.why}</div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </Disclosure>
      </Section>

      <Section title="本机信息">
        <LocalInfo />
      </Section>
    </div>
  );
}
