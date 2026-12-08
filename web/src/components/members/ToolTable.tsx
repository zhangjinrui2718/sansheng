/**
 * 工具表:类型 · 名称 · 作用。
 *
 * 用户的原话(2026-10-08):
 *
 *   「工具 做一个表格,按照类型、名称、作用来,现在搞一对英文名称的 list,
 *     完全不知道都有些啥」
 *
 * 所以这里把 `RoleHarnessView.tools` 那一串英文名换掉 —— 三列各回答一个问题:
 *
 *   类型  这个工具属于哪一类组织动作(项目 / 工作项 / 协作 / 工件 / …)。
 *         它**不是**授权单位,授权单位是能力 id(`blackboard.read`),悬停给出。
 *   名称  工具名本身 —— 模型调的就是它,所以它必须原样出现(不能只给中文译名)。
 *         另有「系统自带」pill 标出那不是三生实现的工具(读文件 / 跑 shell 那一类)。
 *   作用  工具注册表里**写给模型的那段说明原文**(`PlatformTool.description`)。
 *         刻意不重写成一句更好读的话:改写等于在这里造第二份真相,而两份漂开时
 *         「界面说的」与「模型拿到的」不一样,屏幕上完全看不出来(见 `tools/briefs.ts`)。
 *
 * ⚠️ **一份说明都没有时不许画空表**。`briefs` 为空 = 这一份读面没带说明
 * (旧后端,字段缺席),调用方要退化回「一串英文名」的老形状 —— 由调用方决定,
 * 本组件只负责画有内容的那张表(`length === 0` 返回 `null`)。
 *
 * 2026-12-08(企业级打磨 P7b):多了两种摆法 ——
 *   · `compact`:作用只留说明原文的**第一句**(`toolOneLine`),一个工具一行;
 *   · `picking`:最左多一列勾选框 —— 角色配置页「可用工具」的编辑器。此前勾选框是一排排英文工具名
 *     (`ask_client` / `conversation_list` …),「完全不知道都是些啥」正是这张表要回答的问题,
 *     它却收在另一个折叠块里。现在勾选与说明在**同一张表**上;完整说明另起一个折叠块。
 */
import type { ToolBriefView } from "@shared/types/platform";
import { Markdown } from "@/features/chat/Markdown";

/** 一句话作用最长留这么多字,超出截断(这一列一行一个工具,不许被一段话撑开)。 */
export const TOOL_LINE_MAX = 60;

/**
 * 说明原文的**第一句**(纯函数):去掉 markdown 的小标题与记号,取到第一个句号;没有句号就取到第一个分号或换行。
 * 只是**截取**,不改写 —— 改写就是第二份真相。两处收拾(都只在截取的那一段上):
 * 括号没闭合的半句不要(「读一条对话的来回(甲方说的、你说的、平台通知;」⇒「读一条对话的来回」);
 * 句号留着,分号不带进这一行。
 */
export function toolOneLine(purpose: string): string {
  const plain = purpose.replace(/^#+.*$/gm, "").replace(/\*\*/g, "").replace(/`/g, "").trim();
  const end = plain.search(/[。;;\n]/);
  let first = end === -1 ? plain : plain.slice(0, end + 1);
  if ((first.match(/\(/g) ?? []).length > (first.match(/\)/g) ?? []).length) first = first.slice(0, first.indexOf("("));
  if (!first.endsWith("。")) first = first.replace(/[;;\s]+$/, "");
  first = first.trim();
  return first.length > TOOL_LINE_MAX ? `${first.slice(0, TOOL_LINE_MAX)}…` : first;
}

export interface ToolPicking {
  /** 勾上的工具名 */
  checked: ReadonlySet<string>;
  onToggle: (name: string) => void;
  disabled: boolean;
}

export function ToolTable({
  briefs,
  compact = false,
  picking,
}: {
  briefs: readonly ToolBriefView[];
  /** 紧凑:作用只留第一句,一个工具一行 */
  compact?: boolean;
  /** 给了就是「勾选表」:最左多一列勾选框(角色配置页的可用工具编辑器) */
  picking?: ToolPicking;
}) {
  if (briefs.length === 0) return null;
  return (
    <table className={picking === undefined ? "ss-table" : "ss-table ss-table-pick"}>
      <thead>
        <tr>
          {picking !== undefined && <th className="ss-table-check" />}
          <th>类型</th>
          <th>名称</th>
          <th className={compact ? "ss-table-line" : undefined}>作用</th>
        </tr>
      </thead>
      <tbody>
        {briefs.map((b) => {
          const off = picking !== undefined && !picking.checked.has(b.name);
          const checkId = picking === undefined ? undefined : `tool-pick-${b.name}`;
          return (
            <tr key={b.name} className={off ? "ss-row-off" : undefined}>
              {picking !== undefined && checkId !== undefined && (
                <td className="ss-table-check">
                  <input
                    id={checkId}
                    type="checkbox"
                    className="ss-entry-check"
                    checked={!off}
                    disabled={picking.disabled}
                    onChange={() => picking.onToggle(b.name)}
                    aria-label={`${b.name} 可用`}
                  />
                </td>
              )}
              <td
                className="ss-table-group"
                title={`授权判定用的是能力编号(${b.capability});「类型」只是界面上的归类`}
              >
                {b.group}
              </td>
              <td className="ss-table-name" title={b.source === "sdk"
                ? "系统自带:三生只决定给不给这个角色用"
                : "三生自己的工具"}
              >
                {checkId === undefined ? b.name : <label htmlFor={checkId}>{b.name}</label>}
                {b.source === "sdk" && (
                  <span className="ss-pill" data-tone="mute" style={{ marginLeft: 4 }}>
                    系统自带
                  </span>
                )}
              </td>
              <td className="ss-table-purpose">
                {compact ? toolOneLine(b.purpose) : <Markdown text={b.purpose} />}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
