/**
 * 一份提示词的**历史版本**(2026-11-15;2026-12-08 企业级打磨 P7 重排)—— 看旧版 / 恢复到旧版。
 *
 * 数据来自 `GET /api/harness/history?path=system_prompts/{unitId}.md`(只看改过这份文件的提交)。
 * 「恢复」调 `restoreHarnessFile`,成功后把回读的正文交给 `onRestored` —— 由父层当作保存结果处理
 * (回读值当状态,写面规矩③)。
 *
 * 纪律:
 *   · **展开才取数、才画**:此前角色配置页一打开就为每份提示词各发一次历史请求,并把每条版本
 *     (编号 + 时间 + 两个按钮)铺在页面上 —— 十来份提示词就是几十行;
 *   · 读不到历史 / 恢复被拒,在面板里**明说**,不静默收起;
 *   · 「查看」只读不写;「恢复到这一版」必须过一道确认 —— 文件头一直写着要确认,代码里此前没有
 *     (点一下就回滚);
 *   · 屏幕上要认的是「什么时候、做了什么」:提交编号只在悬停里。
 */
import { useEffect, useState } from "react";
import { getHarnessHistory, getHarnessFileAt, restoreHarnessFile, errorMessage } from "@/lib/api";
import { Disclosure, RedNote } from "@/components/ui/primitives";
import { fmtTimeFull } from "@/lib/vocab";

/** 折起来的那一层:展开(`lazy`)才挂里面的清单 —— 也就才发请求。 */
export function UnitHistoryPanel({
  unitId,
  rev,
  onRestored,
}: {
  unitId: string;
  /** 变更代数 —— 保存 / 恢复后 +1,逼着重新拉历史 */
  rev: number;
  /** 恢复成功后回调(参数 = 回读的旧版正文) */
  onRestored?: (unitId: string, content: string) => void;
}) {
  return (
    <Disclosure lazy summary="历史版本">
      <HistoryList unitId={unitId} rev={rev} onRestored={onRestored} />
    </Disclosure>
  );
}

function HistoryList({
  unitId,
  rev,
  onRestored,
}: {
  unitId: string;
  rev: number;
  onRestored?: (unitId: string, content: string) => void;
}) {
  const relPath = `system_prompts/${unitId}.md`;
  const [entries, setEntries] = useState<Array<{ sha: string; at: number; message: string }> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [viewing, setViewing] = useState<{ sha: string; at: number; content: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  /** 正在确认「恢复到这一版」的那一条(提交编号);`null` = 没有在确认的 */
  const [confirming, setConfirming] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setError(null);
    getHarnessHistory(relPath)
      .then((r) => {
        if (alive) setEntries(r.entries);
      })
      .catch((e: unknown) => {
        if (alive) setError(errorMessage(e));
      });
    return () => {
      alive = false;
    };
  }, [unitId, rev]);

  if (entries !== null && entries.length === 0 && error === null) {
    return <div className="ss-note">还没有旧版本 —— 保存一次之后才会有。</div>;
  }

  const viewOld = (e: { sha: string; at: number }) => {
    setBusy(`view:${e.sha}`);
    getHarnessFileAt(e.sha, relPath)
      .then((r) => {
        setViewing({ sha: e.sha, at: e.at, content: r.content });
        setBusy(null);
      })
      .catch((err: unknown) => {
        setBusy(null);
        setError(errorMessage(err));
      });
  };

  const rollback = (sha: string) => {
    setBusy(`rollback:${sha}`);
    restoreHarnessFile(sha, relPath)
      .then((r) => {
        setBusy(null);
        setConfirming(null);
        onRestored?.(unitId, r.content);
      })
      .catch((err: unknown) => {
        setBusy(null);
        setError(errorMessage(err));
      });
  };

  return (
    <div className="flex flex-col gap-1">
      {error !== null && <RedNote>历史版本读不到:{error}</RedNote>}
      {(entries ?? []).map((e) => (
        <div key={e.sha} className="flex items-center gap-2 flex-wrap">
          <span className="ss-meta" style={{ flex: "none" }} title={`提交 ${e.sha.slice(0, 8)}`}>
            {fmtTimeFull(e.at * 1000)}
          </span>
          <span
            className="ss-meta truncate"
            title={e.message}
            style={{ maxWidth: 260, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
          >
            {e.message}
          </span>
          <button
            type="button"
            className="sansheng-button sansheng-button-sm"
            onClick={() => viewOld(e)}
            disabled={busy !== null}
          >
            {busy === `view:${e.sha}` ? "读取中…" : "查看"}
          </button>
          {confirming === e.sha ? (
            <>
              <button
                type="button"
                className="sansheng-button sansheng-button-danger sansheng-button-sm"
                onClick={() => rollback(e.sha)}
                disabled={busy !== null}
              >
                {busy === `rollback:${e.sha}` ? "恢复中…" : "确认恢复"}
              </button>
              <button
                type="button"
                className="sansheng-button sansheng-button-sm"
                onClick={() => setConfirming(null)}
                disabled={busy !== null}
              >
                取消
              </button>
            </>
          ) : (
            <button
              type="button"
              className="sansheng-button sansheng-button-sm"
              onClick={() => setConfirming(e.sha)}
              disabled={busy !== null}
            >
              恢复到这一版
            </button>
          )}
        </div>
      ))}
      {confirming !== null && (
        <div className="ss-note">被替换的那一版留在历史里,还能再恢复。</div>
      )}
      {viewing !== null && (
        <pre
          className="ss-note"
          style={{ margin: 0, whiteSpace: "pre-wrap", maxHeight: 240, overflowY: "auto", fontFamily: "monospace" }}
        >
          {viewing.content}
        </pre>
      )}
    </div>
  );
}
