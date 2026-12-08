/**
 * 角色配置的**状态判据**(纯函数,不 import React)—— 2026-11-14 从
 * `components/members/RoleHarness.tsx` 搬出;2026-12-08(企业级打磨 P7b)措辞换成普通话。
 *
 * ── 为什么要单独一份 ─────────────────────────────────────────────
 *
 * 同一批判据现在有**两个读者**:成员页的「角色配置」卡(某角色一块)与
 * 「角色配置」页(`features/harness/HarnessManagePage.tsx`,跨角色一屏)。判据若留在
 * 成员页那边,那一页要么各抄一遍(两份会漂开 —— 「同一个状态两种说法」正是
 * 本项目反复清的病),要么根本没得抄。
 *
 * 所以事实的**来源**只有一个:`GET /api/harness`(`HarnessView`);**读法**只有
 * 这一份。两个页面都从这里拿,谁也不许另写一套「已加载 / 缺失 / 算不出来 / 读不出来」。
 *
 * 从 `RoleHarness.tsx` 逐字搬来的(判据没动;屏上的话 2026-12-08 换了说法,
 * 旧词是「单元 / 实得工具 / 集合文件 / 求解不了(组织未播种)」):
 *   - `OpState` / `failureOf` —— 一次保存 / 恢复的失败读数;
 *   - `sharedUnitOwners` —— 每份提示词被哪些角色声明(「共用于 N 个角色」);
 *   - `roleIssueCount` —— 四类「需要注意」的和(页签/列表的告警角标);
 *   - `toolSetStateLabel` / `toolSetStateDetail` / `harnessStatusText` /
 *     `toolCountText` —— 卡片头与「可用工具」那一段的状态措辞(只有一处)。
 *
 * 角色配置页专用的几个(同样是纯函数):
 *   - `harnessGlobalIssues` —— 顶部全局状态:提示词找不到文件 / 工具清单读不出来 / 文件名写错的清单;
 *   - `strayToolFilesFact` —— 上一句里第三类的那句话(成员页那张卡也用);
 *   - `toolSetNote` —— 「可用工具」那一段下面该说的出路;
 *   - `resolveSelectedRole` —— 深链接 `?role=` 的读法(地址点名了就精确找,
 *     没点名才退到第一个;**找不到不编**,返回 null 让页面如实说没有这个角色)。
 */
import type {
  HarnessView,
  PromptUnitView,
  RoleHarnessView,
} from "@shared/types/platform";
import { ApiError, errorMessage } from "@/lib/api";

/**
 * 声明了但盘上没有文件的单元(「这条职责从没告诉过 agent」—— 7-B 的守卫)。
 * **唯一**的「缺失」公式:角标(`roleIssueCount`)、全局状态
 * (`harnessGlobalIssues`)与成员页/管理页的告警都从这里拿 —— 别处再写一遍
 * `.filter((u) => !u.loaded)` 就是第二套判据(哨兵在
 * `tests/web/harness-manage.test.ts` ⑥)。
 */
export function missingUnits(role: RoleHarnessView): PromptUnitView[] {
  return role.promptUnits.filter((u) => !u.loaded);
}

/** 一次保存 / 恢复的结果。`failed` 带上 `validIds` —— 后端在 `unknown_unit` 时给。 */
export type OpState =
  | { kind: "idle" }
  | { kind: "busy"; what: "save" | "reset" }
  | { kind: "ok"; text: string }
  | { kind: "failed"; message: string; validIds?: string[] };

export function failureOf(e: unknown): OpState {
  const message = errorMessage(e);
  if (e instanceof ApiError) {
    return {
      kind: "failed",
      message: `${e.code}: ${message}`,
      ...(e.validIds !== undefined ? { validIds: e.validIds } : {}),
    };
  }
  return { kind: "failed", message };
}

/**
 * 每个单元被**哪些角色**声明(显示名)。
 *
 * 为什么要它:同一个文件被多个角色声明是**正常**的(`ROLE_SPECS[].promptUnits`
 * 里 `collaboration.ask` 3 处、`collaboration.convene` 2 处),但页面上它会在
 * 每个角色的面板里各出现一次、长得跟「三份不同的文件」一样。标注出来之后:
 * 「我改的是那个共用文件,会影响这几个角色」是**看得见**的。
 *
 * ⚠️ 它要的是**整份** harness 视图(所有角色),不是当前这一个角色 ——
 * 只拿着一个角色算不出「共用于几个角色」。
 */
export function sharedUnitOwners(
  roles: readonly RoleHarnessView[],
): Map<string, string[]> {
  const owners = new Map<string, string[]>();
  for (const r of roles) {
    for (const u of r.promptUnits) {
      const cur = owners.get(u.id);
      if (cur === undefined) owners.set(u.id, [r.displayName]);
      else if (!cur.includes(r.displayName)) cur.push(r.displayName);
    }
  }
  return owners;
}

/** 一个角色身上**需要注意**的处数(告警角标)。四类互不重叠,直接相加。 */
export function roleIssueCount(role: RoleHarnessView): number {
  return (
    missingUnits(role).length +
    (role.toolSet.state === "invalid" ? 1 : 0) +
    role.blockedByCeiling.length +
    role.unknownTools.length
  );
}

/** 干净的一句话(顶部全局状态用;空数组是有据的「没有」)。 */
export const NO_CONFIG_ISSUES = "没有需要处理的配置问题。";

/**
 * 工具清单(数据目录里 `harness/tools/<角色>.json` 那份允许 / 收回的名单)状态的三种读法。
 * **卡片头、可用工具那一段共用同一处实现** —— 两个地方各写一份的话,
 * 「读不出来」在某一边被漏掉时不会有任何东西红。
 *
 * 2026-12-08(企业级打磨 P7b):措辞换成普通话 —— 此前是「生效中 / 无文件 · 按 ceiling 全集(出厂行为)/
 * 文件无效 · 已退化成 ceiling 全集」,三个词里两个是内部叫法。
 */
function toolSetStateLabel(state: RoleHarnessView["toolSet"]["state"]): string {
  return state === "ok"
    ? "已单独设置"
    : state === "absent"
      ? "未单独设置(出厂默认)"
      : "读不出来,暂时按出厂默认";
}

/** 「可用工具」那一段的一格:状态词 + (只有设置了清单时)「收回了 N 个工具」。 */
export function toolSetStateDetail(role: RoleHarnessView): string {
  return (
    toolSetStateLabel(role.toolSet.state) +
    (role.toolSet.state === "ok"
      ? ` · 收回了 ${role.toolSet.removedByToolSet.length} 个工具`
      : "")
  );
}

/**
 * 工具清单下面该说的那一句(纯函数):按「清单的状态 × 这一块下面跟的是什么」各说各的。
 * 只说**出路**(怎么改 / 去哪改 / 怎么恢复)—— 「清单读不出来,现在按出厂默认」这件事,
 * 上面「工具清单」那一格与红色告警已经说了,这里不再重复一遍。
 * 下面跟着勾选编辑器时**这里不说**(`null`):怎么勾、保存后什么时候生效,编辑器开头那一行说完了 ——
 * 两行各说一半是走查时看到的(「在下面勾选,保存后下一轮开始时生效。」紧挨着
 * 「勾上 = 这个工具可用,不勾 = 收回。出厂共 …」),同一件事说了两遍。
 * 判据在 `tests/web/harness-by-role.test.ts`。
 */
export function toolSetNote(
  state: RoleHarnessView["toolSet"]["state"],
  editor?: "edit" | "reset",
): string | null {
  if (state === "invalid") {
    return editor === "reset"
      ? "点下面的「恢复出厂」删掉这份清单,或者直接改上面这个文件。"
      : "到「角色配置」页可以恢复出厂。";
  }
  return editor === "edit" ? null : "想调整可用工具,到「角色配置」页勾选。";
}

/** 「可用工具的个数算不出来」的唯一说法(卡片头与「可用工具」那一格共用)。 */
const UNSOLVED = "算不出来(组织还没建好)";

/**
 * 文件名写错的工具清单那句话 —— 角色配置页顶部与成员页那张卡**共用一份**
 * (此前两处各写一遍:一句「工具集合文件名不属于任何角色」,一句「文件名不属于任何角色的 .json」)。
 */
export function strayToolFilesFact(names: readonly string[]): {
  count: number;
  headline: string;
  detail: string;
} {
  return {
    count: names.length,
    headline: `${names.length} 个工具清单文件的文件名不属于任何角色,不会被读取(文件名要写成「角色编号.json」)`,
    detail: names.join(" · "),
  };
}

/**
 * 「角色配置」那张卡**卡片头**上一行状态摘要的正文。
 *
 * 为什么要抽成一个纯函数:它是**折叠状态下唯一能读到的判据**(用户要的正是
 * 「不展开就知道这个角色正不正常」),因此必须能被测试直接断言;抽出来也保证
 * 「算不出来 ≠ 0 个」这条判据只有**一处**实现,不会与别处的摘要分叉。
 *
 * ⚠️ `toolsSolved === false` 的措辞是「算不出来(组织还没建好)」,不是「0 个」——
 * 前者是「算不出来」(库里连这个角色的 agent 行都没有),后者是「一个都没有」。
 * 判据是 `=== false` 而不是 `!toolsSolved`:字段缺失(前端比后端新)必须退化回
 * 显示计数,否则会把「旧后端没这个字段」误报成「组织还没建好」。
 */
export function harnessStatusText(role: RoleHarnessView): string {
  const loaded = role.promptUnits.filter((u) => u.loaded).length;
  const prompts =
    role.promptUnits.length === 0
      ? "没有提示词"
      : loaded === role.promptUnits.length
        ? `提示词 ${role.promptUnits.length} 份,全部已加载`
        : `提示词 ${loaded}/${role.promptUnits.length} 份已加载`;
  // 「能力 N 项」2026-12-08 起不进这一行:它是授权模型的内部单位(一条能力可以展开成多个工具),
  // 摆在状态里只会被读成「工具 12 / 能力 27」这种分数;它还在「权限边界」那一段里。
  return (
    prompts +
    " · " +
    (role.toolsSolved !== false ? `可用工具 ${role.tools.length} 个` : `可用工具${UNSOLVED}`) +
    " · 工具清单 " +
    toolSetStateLabel(role.toolSet.state)
  );
}

/**
 * 「可用工具」那一行的正文。三态与摘要行(`harnessStatusText`)**同一套判据**,
 * 不在这里另立一套:
 *
 *   `toolsSolved === false`  = **算不出来**(库里连这个角色的 agent 行都没有);
 *   求解过了且 `tools.length === 0` = **真的是 0 个**(没挂项目的上下文里的合法形状);
 *   其余 = 计数。
 *
 * ⚠️ 前两种在屏幕上**不许长成一个样**:0 是一个事实,「算不出来」是一个缺口。
 * 本项目的真机现场就是这两件事长得一模一样(2026-10-05,见 `harnessStatusText`)。
 */
export function toolCountText(role: RoleHarnessView): string {
  if (role.toolsSolved === false) return UNSOLVED;
  if (role.tools.length === 0) return "0 个(确实一个都没有)";
  return `${role.tools.length} 个`;
}

// ── 角色配置页(2026-11-14)新增的两个判据 ───────────────────────────

/** 顶部全局状态里的一类问题。`headline` 是屏上的一句,`detail` 是逐项点名。 */
export interface HarnessGlobalIssue {
  kind: "missing_units" | "invalid_toolset" | "stray_files";
  headline: string;
  detail: string;
}

/**
 * 跨角色的**全局问题**:哪些提示词找不到文件、哪些角色的工具清单读不出来、哪些清单文件的
 * 文件名写错了。角色配置页顶部一行画的就是它 —— 用户不点开任何角色就该看见
 * 「哪里有问题」。
 *
 * ⚠️ 三类判据与 `roleIssueCount` 的前两类 + `strayToolSetFiles` **同源**
 * (同一个 `HarnessView`),只是换了聚合方向(跨角色)。空数组 = 真的没有问题
 * (数据已 `ready`),不是「没查」。
 */
export function harnessGlobalIssues(view: HarnessView): HarnessGlobalIssue[] {
  const issues: HarnessGlobalIssue[] = [];
  const missing = view.roles.flatMap((r) =>
    missingUnits(r).map((u) => `${r.displayName}·${u.id}`),
  );
  if (missing.length > 0) {
    issues.push({
      kind: "missing_units",
      headline: `${missing.length} 份提示词找不到文件(登记了,但文件不在)`,
      detail: missing.join(" · "),
    });
  }
  const invalid = view.roles.filter((r) => r.toolSet.state === "invalid");
  if (invalid.length > 0) {
    issues.push({
      kind: "invalid_toolset",
      headline: `${invalid.length} 个角色的工具清单读不出来,暂时按出厂默认`,
      detail: invalid
        .map((r) => `${r.displayName}:${r.toolSet.problem ?? "原因未给出"}`)
        .join(" · "),
    });
  }
  if (view.strayToolSetFiles.length > 0) {
    const fact = strayToolFilesFact(view.strayToolSetFiles);
    issues.push({ kind: "stray_files", headline: fact.headline, detail: fact.detail });
  }
  return issues;
}

/**
 * 深链接 `#/harness?role=…` 的读法。
 *
 * ⚠️ **地址点名了就精确找,找不到不编** —— 返回 `null`,让页面如实说
 * 「没有这个角色」(与成员页那张卡同一个处置,两句话各自住在各自的组件里):
 * 静默退到第一个角色会把「指向空气的地址」伪装成「成功打开」。
 * 只有**没点名**(`role=` 缺失)时才默认第一个 —— 那是「没选」,不是「选错了」。
 */
export function resolveSelectedRole(
  requested: string | null,
  roles: readonly RoleHarnessView[],
): RoleHarnessView | null {
  if (roles.length === 0) return null;
  if (requested === null) return roles[0]!;
  return roles.find((r) => r.role === requested) ?? null;
}
