/**
 * 设置页的字段外壳(2026-12-07,企业级打磨 P4)——「模型」「通用」两段共用。
 *
 * 一个字段 = 一行小标 + 控件,整块是一个 `<label>`(点小标也聚焦控件;读屏软件读得出「名字,输入框」)。
 * 「职责」那一段有自己的字段外壳(`DutySection.tsx` 的 `Field`),这一批没动它。
 */
import type { ReactNode } from "react";
import { Help } from "@/components/ui/Help";
import type { GlossaryId } from "@/lib/glossary";

export function Field({
  label,
  helpId,
  full,
  children,
}: {
  label: string;
  /** 解释的词汇表条目 —— 渲染成小标旁一个 `?`。 */
  helpId?: GlossaryId;
  /** 占满整行(两栏网格里跨两栏)。 */
  full?: boolean;
  children: ReactNode;
}): ReactNode {
  return (
    <label className={`flex flex-col gap-1${full ? " col-span-2" : ""}`}>
      <span className="flex items-center gap-1" style={{ fontSize: "var(--text-caption)", color: "var(--text-2)" }}>
        {label}
        {helpId ? <Help id={helpId} /> : null}
      </span>
      {children}
    </label>
  );
}
