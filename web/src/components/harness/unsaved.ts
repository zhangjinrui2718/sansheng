/**
 * 「哪些修改还没保存」—— 角色配置的两种草稿对「保存着的那一份」的判据(纯函数)。
 *
 * 两种草稿都住在页面上(`useHarnessWorkspace`),各按各的 id 存:提示词正文按 unit id,
 * 工具勾选按角色。所以**在同一页里换角色不丢**,只有离开页面才需要问一句。
 * 「有没有没保存的」在这里只有一处判法:编辑器自己的「未保存」、离开守卫
 * (`useLeaveGuard`)、底部那一条提示,都从这里拿 —— 各写一遍就会出现
 * 「条上说着有、编辑器却说不缺」的两套说法。
 *
 * 2026-12-08(企业级打磨 P7b)。`sameToolSet` 与「出厂全部 / 基线」两条是从 `Blocks.tsx`
 * 的勾选编辑器里搬来的:编辑器与页面都要用,留在编辑器里就成了第二处。
 */
import type { HarnessView, RoleHarnessView } from "@shared/types/platform";

/** 这个角色出厂能给的全年工具名:现在生效的 + 被工具清单收回的。 */
export function factoryToolsOf(role: RoleHarnessView): string[] {
  return [...role.tools, ...role.toolSet.removedByToolSet];
}

/**
 * 勾选的基线 —— 「勾成什么样算没改过」:没有清单 = 出厂全部;有清单 = 现在生效的那些。
 * 清单读不出来时编辑器不画(只给「恢复出厂」),这里按出厂全部算,不会被读成「改过」。
 */
export function toolBaselineOf(role: RoleHarnessView): ReadonlySet<string> {
  return new Set(role.toolSet.state === "absent" ? factoryToolsOf(role) : role.tools);
}

/** 两份工具名单是不是同一批(与顺序无关)。 */
export function sameToolSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const x of a) if (!b.has(x)) return false;
  return true;
}

/** 正文改过、还没保存的提示词(unit id;几个角色共用一份时只算一次)。 */
export function unsavedPromptIds(
  view: HarnessView,
  drafts: Readonly<Record<string, string>>,
): string[] {
  const ids: string[] = [];
  for (const role of view.roles) {
    for (const u of role.promptUnits) {
      const draft = drafts[u.id];
      if (draft !== undefined && draft !== u.content && !ids.includes(u.id)) ids.push(u.id);
    }
  }
  return ids;
}

/** 勾选改过、还没保存的角色。没留勾选草稿的角色不算(它就是现状)。 */
export function unsavedToolRoles(
  view: HarnessView,
  checks: Readonly<Record<string, ReadonlySet<string>>>,
): string[] {
  const roles: string[] = [];
  for (const role of view.roles) {
    const checked = checks[role.role];
    if (checked !== undefined && !sameToolSet(checked, toolBaselineOf(role))) roles.push(role.role);
  }
  return roles;
}

/** 有没有没保存的修改 —— 提示词正文或工具勾选,任一改过就算。 */
export function hasUnsavedChanges(
  view: HarnessView,
  drafts: Readonly<Record<string, string>>,
  checks: Readonly<Record<string, ReadonlySet<string>>>,
): boolean {
  return unsavedPromptIds(view, drafts).length > 0 || unsavedToolRoles(view, checks).length > 0;
}
