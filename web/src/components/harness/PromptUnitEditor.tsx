/**
 * 提示词的**编辑器**(2026-11-14 从 `components/members/RoleHarness.tsx` 搬出;2026-12-08 企业级打磨 P7 重排)。
 *
 * ── 为什么搬 ─────────────────────────────────────────────────────
 *
 * 「角色配置」页(`features/harness/HarnessManagePage.tsx`)与成员页的「角色配置」卡
 * 用的是**同一个写面、同一个编辑器** —— 写面规矩(保存用服务端回读的正文、恢复出厂
 * 二次确认、失败原样显示)只在这一处实现。编辑器只有这一份:两个页面各画一份的话,
 * 改一处忘另一处,写面规矩就漂了。
 *
 * ── 一份提示词在页面上长什么样(2026-12-08)────────────────────────
 *
 * **默认一行**:状态 · 标题 · 几个事实 · 两个按钮(「查看全文」「编辑」)。正文不铺在页面上。
 * 此前的默认是「前 500 个字 + 展开全部」(2026-10-08 用户点名,当时的对比项是「每个单元
 * 一个完整的编辑框」)。五个角色十来份提示词,每份铺 500 个字,一页就是几千字的原文 ——
 * 与「不要大块大块文字」相悖,所以收成一行;想看全文点一下,两个按钮都还在。
 *
 * 标题取正文第一行大标题(`# …`):出厂的提示词文件都以它开头,用户改了标题页面跟着变。
 * 角色自有的单元(`角色编号.名字`)标题里带着角色名(「业务经理 · 对齐规约」)——
 * 它在哪个角色的页面下是确定的,名字是重复的,只留后半句。
 *
 * 历史版本挂在「查看全文」下面,展开才取数:此前这一页一打开就为每份提示词各发一次
 * 历史请求,并把每条版本(编号 + 时间 + 两个按钮)铺在页面上。
 */
import { useState } from "react";
import type { PromptUnitView } from "@shared/types/platform";
import { Pill, RedInline } from "@/components/ui/primitives";
import { resetPromptUnit, updatePromptUnit } from "@/lib/api";
import { failureOf, type OpState } from "@/components/harness/judgments";
import { UnitHistoryPanel } from "@/components/harness/HistoryPanel";

/** 标题最长留这么多字,超出截断(用户把第一行写成整段话时,清单那一行不会被撑开)。 */
export const UNIT_TITLE_MAX = 40;

/**
 * 一份提示词在清单那一行上的**标题**(纯函数)。
 *
 *   - 正文以 `# 标题` 开头 ⇒ 标题;
 *   - 没有大标题 ⇒ 第一行非空文字(截到 {@link UNIT_TITLE_MAX} 个字);
 *   - 正文是空的(找不到文件)⇒ 报它的编号 —— 那是此时唯一知道的名字;
 *   - `scoped`(这份提示词只属于当前这个角色)⇒ 标题里「角色名 · 」那一段去掉。
 */
export function unitTitle(
  unit: Pick<PromptUnitView, "id" | "content">,
  scoped = false,
): string {
  if (unit.content.trim() === "") return unit.id;
  const lines = unit.content.split("\n");
  const heading = lines.find((l) => /^#\s+\S/.test(l));
  let title = (heading ?? lines.find((l) => l.trim() !== "") ?? "").trim();
  if (heading !== undefined) title = title.replace(/^#\s+/, "");
  if (scoped) {
    const at = title.indexOf(" · ");
    if (at > 0) title = title.slice(at + 3).trim();
  }
  return title.length > UNIT_TITLE_MAX ? `${title.slice(0, UNIT_TITLE_MAX)}…` : title;
}

/** 这份提示词是不是当前这个角色自有的(`角色编号.名字`);共用的是否。 */
export function unitIsRoleOwn(unitId: string, role: string): boolean {
  return unitId.startsWith(`${role}.`);
}

export function PromptUnitEditor({
  unit,
  value,
  backups,
  sharedWith,
  scoped = false,
  historyRev,
  onChange,
  onApplied,
}: {
  unit: PromptUnitView;
  /** 当前草稿(父层持有,同一个提示词被多个角色共用时是同一份) */
  value: string;
  /** 留了几个旧版本;undefined = 还没查到,-1 = 查不到 */
  backups: number | undefined;
  /** 声明了这份提示词的**全部**角色显示名(多于一个 = 共用同一个文件) */
  sharedWith: readonly string[];
  /** 这份提示词只属于当前这个角色(标题里的角色名不重复画) */
  scoped?: boolean;
  /** 给了就在「查看全文」下面画历史版本;数字是变更代数,保存 / 恢复之后要重取 */
  historyRev?: number;
  onChange: (next: string) => void;
  /** 保存 / 恢复成功 —— 参数是服务端**回读**到的正文 */
  onApplied: (content: string) => void;
}) {
  const [op, setOp] = useState<OpState>({ kind: "idle" });
  const [confirming, setConfirming] = useState(false);
  /** 「查看全文」:默认不画正文 */
  const [expanded, setExpanded] = useState(false);
  /** 「编辑」:默认不给编辑框 */
  const [editing, setEditing] = useState(false);

  const edited = value !== unit.content;
  const busy = op.kind === "busy";
  const title = unitTitle(unit, scoped);

  async function save() {
    if (busy) return;
    setOp({ kind: "busy", what: "save" });
    try {
      const res = await updatePromptUnit(unit.id, value);
      // 只认响应里的 content(回读值),不认刚才发出去的那份。
      onApplied(res.content);
      setOp({
        kind: "ok",
        text:
          `已保存(${res.content.length} 字)` +
          (res.backupPath !== undefined ? ";旧版本已留底" : ";这是第一次创建,没有旧版本"),
      });
    } catch (e) {
      setOp(failureOf(e));
    }
  }

  async function doReset() {
    if (busy) return;
    setConfirming(false);
    setOp({ kind: "busy", what: "reset" });
    try {
      const res = await resetPromptUnit(unit.id);
      onApplied(res.content);
      setOp({ kind: "ok", text: `已恢复出厂(${res.content.length} 字)` });
    } catch (e) {
      setOp(failureOf(e));
    }
  }

  return (
    <div className="py-1.5" style={{ borderTop: "1px solid var(--ink-3)" }}>
      {/* ── 一行:状态 · 标题 ·(共用 / 未保存)· [字数 · 历史版本 · 两个按钮] ── */}
      <div className="flex items-center gap-2 flex-wrap">
        {/* 找不到文件是最要紧的一个信号:红色,不是灰色。 */}
        {unit.loaded ? (
          <Pill tone="bamboo">已加载</Pill>
        ) : (
          <Pill tone="cinnabar" title="登记了这份提示词,但找不到文件 —— 这条职责从没告诉过他">
            缺失
          </Pill>
        )}
        <span className={unit.loaded ? "ss-body" : "ss-body font-mono"}>{title}</span>
        {/* 共用文件:改了会影响这几个角色 —— 写在用户看得见的地方 */}
        {sharedWith.length > 1 && (
          <Pill
            tone="cyan"
            title={`这是同一个文件,被 ${sharedWith.length} 个角色使用:${sharedWith.join(" · ")}。改它会影响这几个角色。`}
          >
            共用于 {sharedWith.length} 个角色
          </Pill>
        )}
        {edited && <Pill tone="amber" title="编辑框里的内容和保存着的不一样">未保存</Pill>}
        {/* 字数 · 历史版本 · 两个按钮是**一组**(靠右):窗口窄的时候整组换到第二行,还是靠右。
            此前它们各占各的位,换行之后「编辑」一个人掉到第三行(2026-12-08 走查,900 宽)。 */}
        <span className="flex items-center gap-2" style={{ marginLeft: "auto" }}>
          <span className="ss-meta">{unit.chars} 字</span>
          <span className="ss-meta" title="留了几个旧版本 · 最多 10 份">
            历史版本 {backups === undefined ? "…" : backups < 0 ? "—" : `${backups} 份`}
          </span>
          {/* ⚠️ 「查看全文」只在真有正文时出现 —— 没有内容可看的按钮是装饰,不是入口。 */}
          {unit.content.length > 0 && (
            <button
              type="button"
              className="sansheng-button sansheng-button-sm"
              title={expanded ? "收起全文" : "看这份提示词的全文"}
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded ? "收起" : "查看全文"}
            </button>
          )}
          <button
            type="button"
            className="sansheng-button sansheng-button-sm"
            title={
              editing
                ? "收起编辑区(改动会留着)"
                : unit.loaded
                  ? "直接改正文;改完要点保存才生效"
                  : "还没有这份提示词;保存就是第一次创建"
            }
            onClick={() => setEditing((v) => !v)}
          >
            {editing ? "收起编辑" : "编辑"}
          </button>
        </span>
      </div>

      {!editing && !unit.loaded && (
        <div className="ss-note">找不到这份提示词的文件 —— 点「编辑」写下它的第一条正文。</div>
      )}

      {/* ── 全文:点「查看全文」才画。按原文画(等宽 + 保留换行):它是文件里的字节,
          渲染成排版文字会把 `#` / `**` 这些「到底写了什么」的痕迹抹掉。 ── */}
      {expanded && !editing && unit.content.length > 0 && (
        <pre
          className="ss-note"
          style={{
            margin: "6px 0 0",
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
            maxHeight: 420,
            overflowY: "auto",
            fontFamily: "monospace",
          }}
        >
          {unit.content}
        </pre>
      )}

      {/* 历史版本:展开才取数、才画(判据在 tests/web/harness-history.test.ts)。 */}
      {expanded && !editing && historyRev !== undefined && unit.content.length > 0 && (
        <div style={{ marginTop: 6 }}>
          <UnitHistoryPanel unitId={unit.id} rev={historyRev} onRestored={(_id, content) => onApplied(content)} />
        </div>
      )}

      {/* 编辑区**默认不出现**。打开后是完整的行为(回读值当状态、两段式确认、失败原样显示)。 */}
      {editing && (
        <PromptUnitEditForm
          unit={unit}
          value={value}
          busy={busy}
          confirming={confirming}
          op={op}
          edited={edited}
          onChange={onChange}
          onSave={() => void save()}
          onReset={() => void doReset()}
          onConfirmReset={() => setConfirming(true)}
          onCancelConfirm={() => setConfirming(false)}
          onDiscard={() => {
            onChange(unit.content);
            setOp({ kind: "idle" });
          }}
        />
      )}
    </div>
  );
}

/**
 * 编辑区(纯 props:不取数、不持状态、不调接口)。
 *
 * 为什么把它从 `PromptUnitEditor` 里**分出来并导出**:默认态**不该出现编辑框**,
 * 而「不该出现」这条断言在 SSR 里很容易变成空转(整块没渲染也照样通过)。
 * 分出来之后,同一个渲染路径可以被单独喂一份「编辑中」的 props ⇒ 那条负样本
 * 有一个**真会画出编辑框的正样本**作对照。
 *
 * 异步与确认态仍在 `PromptUnitEditor` 里(`op` / `confirming` 作为 props 传进来),
 * 所以「回读值当状态」「两段式确认」「失败原样显示」三条行为一条都没变。
 */
export function PromptUnitEditForm({
  unit,
  value,
  busy,
  confirming,
  op,
  edited,
  onChange,
  onSave,
  onReset,
  onConfirmReset,
  onCancelConfirm,
  onDiscard,
}: {
  unit: PromptUnitView;
  value: string;
  busy: boolean;
  confirming: boolean;
  op: OpState;
  /** 编辑框里的内容与保存着的不一致(「未保存」与「放弃改动」的判据) */
  edited: boolean;
  onChange: (next: string) => void;
  onSave: () => void;
  onReset: () => void;
  onConfirmReset: () => void;
  onCancelConfirm: () => void;
  onDiscard: () => void;
}) {
  return (
    <div className="flex flex-col gap-1.5" style={{ marginTop: 6 }}>
      <div className="ss-meta font-mono truncate" title={unit.path}>
        文件:{unit.path}
      </div>
      <textarea
        value={value}
        rows={12}
        spellCheck={false}
        disabled={busy}
        onChange={(e) => onChange(e.target.value)}
        aria-label={`${unit.id} 正文`}
        placeholder={unit.loaded ? undefined : "还没有这份提示词 —— 保存就是第一次创建(没有旧内容可备份)。"}
        style={{
          background: "var(--ink-1)",
          border: "1px solid var(--ink-3)",
          borderRadius: 6,
          padding: "6px 8px",
          fontFamily: "monospace",
          fontSize: "var(--text-caption)",
          lineHeight: 1.6,
          color: "var(--bone)",
          outline: "none",
          resize: "vertical",
          width: "100%",
          minHeight: 160,
        }}
      />

      <div className="flex items-center gap-2 flex-wrap">
        <button
          type="button"
          className="sansheng-button-primary sansheng-button-sm"
          disabled={busy || !edited}
          title={edited ? "保存后下一轮开始生效;旧版本会留底" : "内容没有变化"}
          onClick={onSave}
        >
          {op.kind === "busy" && op.what === "save" ? "保存中…" : "保存"}
        </button>

        {confirming ? (
          <>
            <button
              type="button"
              className="sansheng-button sansheng-button-danger sansheng-button-sm"
              disabled={busy}
              onClick={onReset}
            >
              {op.kind === "busy" && op.what === "reset" ? "恢复中…" : "确认恢复出厂"}
            </button>
            <button
              type="button"
              className="sansheng-button sansheng-button-sm"
              disabled={busy}
              onClick={onCancelConfirm}
            >
              取消
            </button>
            <RedInline>会丢掉这份提示词的全部改动(现在的版本先留一份备查)</RedInline>
          </>
        ) : (
          <button
            type="button"
            className="sansheng-button sansheng-button-sm"
            disabled={busy}
            title="写回出厂那一版 · 不是删文件"
            onClick={onConfirmReset}
          >
            恢复出厂
          </button>
        )}

        {edited && (
          <button
            type="button"
            className="sansheng-button sansheng-button-sm"
            disabled={busy}
            onClick={onDiscard}
          >
            放弃改动
          </button>
        )}

        <span className="ss-meta ml-auto">改动要点「保存」才会生效,不会自动保存</span>
      </div>

      {op.kind === "ok" && (
        <span className="ss-meta" style={{ color: "var(--jade)" }}>
          {op.text}
        </span>
      )}

      {op.kind === "failed" && (
        // ⚠️ 这里在卡片本体里,不再套第二层卡片(失败提示是红色小字,不是另一张卡)。
        <RedInline>
          <div>操作失败:{op.message}</div>
          {op.validIds !== undefined && op.validIds.length > 0 && (
            <div style={{ marginTop: 4 }}>
              服务不认识这份提示词的编号。可用的编号:{op.validIds.join(" · ")}
            </div>
          )}
        </RedInline>
      )}
    </div>
  );
}
