/**
 * 角色的 harness 面板(**可编辑**)—— 某个角色的提示词单元 · 工具面 · 常量
 *
 * ── 这一版合并了什么、为什么(2026-10-06)──────────────────────────
 *
 * 用户的原话(逐字):
 *
 *   「成员中我感觉在做什么事情,这个信息没有实时的同步到成员的这个页面来」
 *     —— 这是同一次改造的另一半,落在 `features/members/MembersSection.tsx` 的「正在做什么」。
 *   「成员的 harness 管理可以放在成员的 tab 下面,可以把「成员」「harness」
 *     这两个 tab 也合并了」
 *
 * 所以这个文件从 `routes/Harness.tsx` **搬进** `components/members/`:
 *
 *   - **删掉那个路由页面** —— 顶层那个 `harness` 路由/页签已从 `App.tsx` 与
 *     `TopBar.tsx` 里去掉。管理员(用户)本来就是在看「这个成员怎么样」的时候
 *     顺手想改它的提示词,而不是先切到一个只有管理员才去的页面。
 *   - **删掉那一行角色页签** —— 它做的事情,成员页的成员页签
 *     已经在做(一个项目里一人一角色,页签主体就是角色名)。两处各有一份页签
 *     正是用户一直在让我清理的重复。「一次只渲染一个角色」这条判据因此**改由
 *     成员页签承担**,断言在 `tests/web/members-activity.test.ts` 里。
 *   - **保留并导出**:`HarnessRolePane`(它现在就是**某个角色的 harness 面板**
 *     本体 —— 一次只画一个角色)、`roleIssueCount`(四类需要注意的处数之和,
 *     现在挂在**成员页签**的告警角标上)、`sharedUnitOwners`(跨角色算「共用于
 *     N 个角色」)、`failureOf` / `OpState`(保存与恢复的失败读数)。
 *   - **新增 `RoleHarnessSection`** —— 自足的、有状态的那一层:它自己取整份
 *     `GET /api/harness`(必须要整份:`sharedUnitOwners` 要跨角色才知道「共用
 *     于几个角色」),再挑出 `roles.find(r => r.role === role)` 那一条画成
 *     一个默认折叠的 `<Disclosure>`。它同时持有 `drafts`(按 unit id)与
 *     `backups`(按 unit id),因为写面(保存 / 恢复出厂)需要它们。
 *   - **`RoleHarnessDisclosure`** 是上面那层的**纯展示内核**(数据从 props 来,
 *     不取数、不持状态)。分出来只有一个理由:`RoleHarnessSection` 在 SSR 下
 *     取数(`useEffect` 不跑)永远停在「加载中」,而「传 A 角色时 B 角色独有的
 *     单元不许出现」这条判据必须能**在带真数据的情况下**被断言 —— 否则那条
 *     负样本是空转的(`renderToStaticMarkup` 里根本没有单元 id,断言恒真)。
 *
 * ── 写面四条规矩(后端定的,前端照做 —— 逐条从旧 `Harness.tsx` 搬来,没有重新发明)──
 *
 *   PUT  /api/harness/units/:unitId          { content }        → { ok, content, backupPath? }
 *   POST /api/harness/units/:unitId/reset    { confirm:"reset" }→ { ok, content }
 *   GET  /api/harness/units/:unitId/backups                     → { backups: [{file,path}] }
 *
 *  1. **保存后用响应里的 `content` 当新状态。** 后端返回的是**回读**到的正文,
 *     不是回显入参(写面规矩③:报成功 = 真生效)。拿入参回显的话,「界面上改了、
 *     盘上没改」这种情况用户永远看不见。所以 `applyContent()` 只吃响应值 ——
 *     textarea 的内容永远等于「盘上真有的那份」,不是「我以为写进去的那份」。
 *
 *  2. **恢复出厂必须二次确认。** 后端要求 `{ confirm:"reset" }`,不传就 400。
 *     界面用**两段式按钮**(点一下变成「确认恢复出厂 / 取消」),不用
 *     `window.confirm` —— 确认态要留在页面上,用户能看着自己要动的东西按下去。
 *     「恢复出厂」≠「删文件」:找不到出厂副本时后端如实报 `no_factory_copy`,
 *     这里就把那句话原样显示,不假装恢复成功。
 *
 *  3. **`ceiling` / `writeKinds` 改不了,而且要说清楚为什么。** 它们是
 *     `ROLE_SPECS` 里的**代码内常量**,不是盘上的文件 —— 改它们要走代码评审
 *     (7-E 的架构裁决:集合文件突破不了上界)。不标注的话用户会以为「界面上
 *     没给编辑框 = 还没做」,然后去找一个不存在的开关。
 *
 *  4. **编辑区默认折叠**,否则一屏里又是十几段长正文(旧 `Harness.tsx` 可读性
 *     那一版修的正是这个)。
 *
 * ── 页面上必须看得见的另外几件事(契约里逐字写明)────────────────
 *
 *   - **`loaded: false` 的提示词单元** —— 「角色声明了这个单元,但盘上没有对应
 *     文件:这条职责从没告诉过 agent」。这是 7-B 那一课的守卫。
 *   - **`blockedByCeiling` 非空必须显示** —— 越权条目对用户可见是纪律。
 *   - **`toolsSolved === false` 不许显示成「0 个工具」** —— 那是「算不出来」
 *     (库里连这个角色的 agent 行都没有),不是「一个都没有」。
 *   - **`strayToolSetFiles` 非空必须显示** —— 文件名写错(如 `workers.json`)
 *     会被安静忽略;它原来是页级的告警,页面删掉后搬进这一层的面板里,否则
 *     等于把一条「落在空处的意图」静默丢掉。
 *   - **取数失败 / 还没取到,不许显示成「这个角色没有单元」** —— 三种「不知道」
 *     与「真的没有」必须在文字上分得开(本项目反复栽的形态)。
 *
 * ── 2026-10-06(同日第三刀):为什么 harness 要**单独成一张卡**──────────
 *
 * 用户的原话(逐字):
 *
 *   「成员中,角色 harness 单独放一个卡片出来,未来角色的 harness 配置就放在
 *     这个地方」
 *
 * 所以这一版把 harness 从 `MemberPane`(一个成员一块大卡片)内部**搬出来**,
 * 在同一个 tab 面板里、成员面板**之下**另起一块。两个理由:
 *
 *   1. **归属**:它描述的是**角色**(能力面 / 提示词单元 / 工具集合文件),
 *      不是某个人此刻在干什么 —— 塞在「他产生了什么对话 / 他产出了什么工件」
 *      中间,会被读成「这个成员的又一项活动」。
 *   2. **去处**:它是**未来角色 harness 配置**的唯一落点(用户原话)。它必须
 *      在自己的卡片头上一眼看出「这个角色的 harness 正不正常」(状态摘要 +
 *      告警处数),而**可编辑的内容默认折叠** —— 一屏里不该又是十几段长正文。
 *
 * 卡片头(折叠状态下也读得到的部分)由本文件的 `RoleHarnessDisclosure` 绘制:
 * 标题「角色 harness」· 角色名(悬停给出「这里改什么、什么改不了」)· `roleIssueCount`
 * 的告警 Pill(仅 > 0)· 一行状态摘要(提示词几份 · 可用工具几个 · 工具清单的状态)。
 * `HarnessRolePane` 只画内容,没有自己的 `Section` 外壳与 aside(否则展开后卡片套卡片、
 * 同一个角色名出现两次)。
 *
 * ── 2026-10-08:提示词单元的呈现 + 工具表(用户点名两处)────────────────
 *
 * 用户的原话(逐字):
 *
 *   「成员tab下面的harness,
 *     1. 提示词单元可以收起,不要展示那么长,我觉得可以截断前500个字,然后两个
 *        按钮,一个按钮展开全部,一个按钮编辑
 *     2. 工具 做一个表格,按照类型、名称、作用来,现在搞一对英文名称的list,
 *        完全不知道都有些啥」
 *
 * 两处都改在这一层,判据在 `tests/web/harness-by-role.test.ts`:
 *
 *   - **`PromptUnitEditor`**:那一版正文默认画前 500 个字(更早是 `Clamp lines={2}`),下面两个按钮。
 *     ⚠️ 2026-12-08(企业级打磨 P7b)起**默认一行一份、正文不铺在页面上**(两个按钮还在:「查看全文」「编辑」)——
 *     五个角色十来份提示词,每份铺 500 个字,一页就是几千字原文;说明在 `harness/PromptUnitEditor.tsx` 文件头。
 *   - **`ToolTable`**(`components/members/ToolTable.tsx`):工具面从「一串英文名」
 *     换成三列表格 —— 类型(能力的中文分组)/ 名称 / 作用(工具注册表里写给模型的
 *     原文说明)。数据来自 `RoleHarnessView.toolBriefs`(`tools/briefs.ts` 转写),
 *     **前端不另写一张中文名表** —— 那会得到第二份会漂开的「这个工具是干嘛的」。
 *
 * ── 2026-11-14:抽出共享层 +「Harness 管理」页回场 ────────────────────
 *
 * 跨角色的「Harness 管理」页(`features/harness/HarnessManagePage.tsx`,**路由有、页签没有**
 * —— 导航恒 6 项)与成员页这张卡要的是**同一批事实与同一个编辑器**。所以可复用件
 * 抽到 `components/harness/` 下,**本文件改为引用同一份**(不是抄一份):
 *
 *   - `harness/judgments.ts` —— 纯判据(`roleIssueCount` / `sharedUnitOwners` /
 *     `harnessStatusText` / `toolCountText` / `toolSetStateDetail` / `OpState` /
 *     `failureOf`),本文件 re-export 它们以保住老 import 路径;
 *   - `harness/PromptUnitEditor.tsx` —— 编辑器(500 字预览 / 编辑区 / 两段式确认);
 *   - `harness/Blocks.tsx` —— 告警(`MissingUnitsAlert` / `ToolSetAlerts`)、
 *     工具面(`ToolSurface`)与代码内常量(`RoleConstants`)三段;
 *   - `harness/useHarnessWorkspace.ts` —— `RoleHarnessSection` 的有状态层
 *     (取整份视图 + 草稿 + 备份数 + 回读值入口)。
 *
 * 本文件留下的只有**这个页面的形状**:卡片头(标题 + 角色名 + 告警 Pill + 状态
 * 摘要 + 默认折叠的配置)—— 那是成员页这张卡的判据,判据在
 * `tests/web/harness-by-role.test.ts`。卡片头新增一个**入口链接**(真 `<a href>`,
 * 带当前角色参数)指向管理页;入口链接是导航,不是数据,所以不取数也在。
 */
import { useMemo } from "react";
import type { HarnessView, ProjectRole, RoleHarnessView } from "@shared/types/platform";
import { Disclosure, EmptyState, Flag, Pill, Section } from "@/components/ui/primitives";
import { DataState, remoteOf } from "@/components/ui/DataState";
import {
  MissingUnitsAlert,
  RoleConstants,
  ToolSetAlerts,
  ToolSurface,
} from "@/components/harness/Blocks";
import { PromptUnitEditor, unitIsRoleOwn } from "@/components/harness/PromptUnitEditor";
import {
  harnessStatusText,
  missingUnits,
  roleIssueCount,
  sharedUnitOwners,
  strayToolFilesFact,
} from "@/components/harness/judgments";
import type { HarnessWorkspace } from "@/components/harness/useHarnessWorkspace";
import { OwnKitSection, ownKitSummarySuffix } from "@/components/harness/OwnKitSection";
import { useOwnKit } from "@/components/harness/useOwnKit";
import { Help } from "@/components/ui/Help";
import { ROLE_LABEL } from "@/lib/vocab";
import { toHash, toRoute } from "@/app/router";

// ── 兼容再导出:老 import 路径(`@/components/members/RoleHarness`)继续成立 ──
// 判据的实现搬去了 `components/harness/`,但成员页与两份既有测试仍从这里 import
// —— re-export 是**同一份实现**的另一个门牌,不是第二份事实。
export {
  failureOf,
  harnessStatusText,
  roleIssueCount,
  sharedUnitOwners,
} from "@/components/harness/judgments";
export type { OpState } from "@/components/harness/judgments";
export {
  PromptUnitEditor,
  PromptUnitEditForm,
  unitIsRoleOwn,
  unitTitle,
} from "@/components/harness/PromptUnitEditor";

/**
 * 一个角色的配置内容(**纯 props**,一次只画传进来的那一个角色)。顺序刻意是
 * **「出了什么问题 → 我能改什么 → 改不了的是什么」**:
 *
 *   1. 告警 —— 找不到提示词文件 / 工具清单读不出来 / 清单里写了不该写的工具(红的在前,一条都不静默);
 *   2. 提示词 —— **每份一行**,点「编辑」才出编辑框,点「查看全文」才出正文与历史版本;
 *   3. 可用工具与权限边界 —— 折起来:日常不改的东西不该占首屏。
 *
 * ⚠️ 它**不画状态摘要行**:卡片头(`RoleHarnessDisclosure`)那一行与它是同一批数
 * (`harnessStatusText`)。2026-10-06 到 2026-12-08 之间两处各画一遍(卡片头一句、展开后
 * 带悬停的又一句)—— 同一个事实两处画,迟早一处漂。企业级打磨 P7b 起只留卡片头那一份。
 * 同批删掉了 `embedded` 开关:独立外壳(自己的 `Section` + 卡片)在产品里没有读者,只有测试在用。
 */
export function HarnessRolePane({
  role,
  owners,
  drafts,
  backups,
  historyRev,
  onDraftChange,
  onApplied,
}: {
  role: RoleHarnessView;
  /** unit id → 声明它的角色显示名(`sharedUnitOwners`) */
  owners: ReadonlyMap<string, string[]>;
  drafts: Readonly<Record<string, string>>;
  backups: Readonly<Record<string, number>>;
  /** 提示词历史版本的变更代数;不给就不画历史版本 */
  historyRev?: number;
  onDraftChange: (unitId: string, next: string) => void;
  /** 保存 / 恢复成功 —— 参数是后端**回读**到的正文 */
  onApplied: (unitId: string, content: string) => void;
}) {
  return (
    <div className="flex flex-col gap-3">
      {/* 告警:红的在前。两条告警组件在 `harness/Blocks.tsx`,成员卡与角色配置页共用同一份措辞。 */}
      <MissingUnitsAlert missing={missingUnits(role)} />
      <ToolSetAlerts role={role} />

      {/* 提示词:这一块才是用户在找的东西,所以它排在改不了的东西前面。 */}
      <div className="flex flex-col">
        {role.promptUnits.length === 0 ? (
          <div className="ss-note">这个角色一份提示词都没有。</div>
        ) : (
          role.promptUnits.map((u) => (
            <PromptUnitEditor
              key={u.id}
              unit={u}
              scoped={unitIsRoleOwn(u.id, role.role)}
              value={drafts[u.id] ?? u.content}
              backups={backups[u.id]}
              sharedWith={owners.get(u.id) ?? []}
              historyRev={historyRev}
              onChange={(v) => onDraftChange(u.id, v)}
              onApplied={(content) => onApplied(u.id, content)}
            />
          ))
        )}
      </div>

      {/* 改不了的东西折起来 —— 它们重要,但不该占首屏。
          两段共用 `harness/Blocks.tsx`:角色配置页把它们摊开成两节,这里折起来。 */}
      <Disclosure summary="可用工具与权限边界">
        <ToolSurface role={role} />
        <RoleConstants role={role} />
      </Disclosure>
    </div>
  );
}

/**
 * 「某个角色的 harness 面板」的**纯展示内核**:数据全从 props 来,不取数、不持状态。
 *
 * 为什么单独一层:`RoleHarnessSection` 自己取数 ⇒ 在 `renderToStaticMarkup`(SSR,
 * `useEffect` 不执行)里它**永远停在「加载中」**,一个单元 id 都不会渲染出来。
 * 于是「传 A 角色时 B 角色独有的单元不许出现」这条负样本会**恒真**(页面里根本
 * 没有那些 id)—— 本项目对「空转的检查」有明确的警惕。把纯的这一层导出,
 * 测试就能拿一份**带完整数据**的 `HarnessView` 走**同一条渲染路径**断言。
 *
 * `role` 是**角色**,不是成员 id:一个项目里一人一角色,成员页把
 * `member.role` 传下来,和旧的角色页签选中的角色是同一个东西。
 *
 * ⚠️ 2026-10-06(第三刀):它现在画的是**整张卡**,不只是那个折叠块 ——
 * `Section`(标题「角色 harness」+ 角色名 + 告警 Pill)+ 卡片头的**状态摘要行**
 * (在 `<details>` 外面,不展开也读得到)+ 默认折叠的配置。卡片本体只能有**一处**
 * 真相,所以标题与角色名在这里(`HarnessRolePane` 本来就只画内容,没有自己的外壳)。
 *
 * ⚠️ 2026-11-14:卡片头的 aside 里多了一个**入口链接**(「打开 Harness 管理 →」,
 * 真 `<a href>` 带当前角色参数)—— 成员页这张卡是管理页的入口之一;链接是导航,
 * 不是数据,所以与告警 Pill 一样在折叠状态下也读得到。
 */
export function RoleHarnessDisclosure({
  role,
  view,
  loading,
  error,
  drafts,
  backups,
  defaultOpen = false,
  onDraftChange,
  onApplied,
  onOwnKitChanged,
  historyRev,
}: {
  role: ProjectRole;
  /** 提示词历史版本的变更代数;给了才在「查看全文」下面画历史版本 */
  historyRev?: number;
  /** 整份 harness 视图(所有角色)—— 共用的标注要跨角色算 */
  view: HarnessView | null;
  loading: boolean;
  /** 取数失败的原文;`null` = 没失败 */
  error: string | null;
  drafts: Readonly<Record<string, string>>;
  backups: Readonly<Record<string, number>>;
  defaultOpen?: boolean;
  onDraftChange: (unitId: string, next: string) => void;
  onApplied: (unitId: string, content: string) => void;
  /**
   * 「自己的工具与经验」里做了一次动作(停用 / 恢复 / 删经验)之后的通知 ——
   * 与 `onHarnessSaved` 同一个语义:页面用它推 revision,让卡片头那份快照重取。
   */
  onOwnKitChanged?: () => void;
}) {
  const owners = useMemo(
    () => (view === null ? new Map<string, string[]>() : sharedUnitOwners(view.roles)),
    [view],
  );
  const found = view === null ? null : (view.roles.find((r) => r.role === role) ?? null);
  const issues = found === null ? 0 : roleIssueCount(found);
  /**
   * 自己的工具与经验(040):**三个执行角色才有** —— 视图里带 `own` 的才有;业务经理 /
   * 项目经理(以及比前端旧的后端)整块不出。取数是这一块自己的(停用 / 删除之后要重读,
   * 不为一行重取整份 harness 视图);动作成功后经 `onApplied` 推页面的 revision。
   */
  const hasOwnKit = found?.own !== undefined;
  const ownKit = useOwnKit(role, hasOwnKit, { onChanged: onOwnKitChanged });
  /** 卡片头那一行是不是要示警(缺单元 / 集合文件坏 / 越权 / 未知工具名 / 工具面求解不了)。 */
  const summaryBad = issues > 0 || found?.toolsSolved === false;

  /**
   * 卡片头的状态摘要 —— **三种「不知道」与「真的没有」在这里也必须分得开**。
   * 读不到 / 还在读 / 视图里没有这个角色,三句话各不相同,也都不许长得像
   * 「0 个单元、0 个工具」那种「一切正常」。
   */
  const unknownSummary =
    error !== null
      ? "配置状态读不到(加载失败)"
      : loading && view === null
        ? "正在读取角色配置…"
        : view === null
          ? "读不到角色配置"
          : `角色配置里没有${ROLE_LABEL[role]}`;

  return (
    <Section
      // 卡片头一行 = **标题 + 角色名 + 告警 Pill**。角标数字来自 `roleIssueCount`,
      // **只在 > 0 时**带上 —— 0 处时写一个「0 处需要注意」等于把「没问题」也刷成
      // 一条要读的字。
      title="角色配置"
      hint={ROLE_LABEL[role]}
      // 「未来角色的 harness 配置就放在这里」这件事写在悬停里(用户原话),
      // 连「什么能改、什么改不了」一起说清 —— 否则用户会去找一个不存在的开关。
      helpId="harness.card"
      aside={
        <div className="flex items-center gap-1.5">
          {issues > 0 && (
            <Pill
              tone="cinnabar"
              title={`角色配置有 ${issues} 处要注意 —— 与成员卡角标是同一个数`}
            >
              {issues} 处需要注意
            </Pill>
          )}
          {/* 入口:跨角色的「Harness 管理」页(2026-11-14)。⚠️ 真 `<a href>`(地址由
              `toHash` 序列化,不手拼)—— 右键复制 / 中键开新标签 / 浏览器后退三件
              全靠它;带当前角色参数,过去就落在这个角色上。 */}
          <a
            className="sansheng-button sansheng-button-sm"
            href={toHash(toRoute("harness", { role }))}
          >
            打开角色配置
          </a>
        </div>
      }
    >
      <article className="sansheng-card p-3 flex flex-col gap-3">
        {/* 卡片头的**状态摘要行** —— 刻意放在 `<details>` **外面**:用户不展开
            这张卡就应该知道这个角色的配置正不正常(提示词几份 · 可用工具几个 · 工具清单的状态)。
            这一行是**唯一**的一份摘要(2026-12-08 企业级打磨 P7b:展开后的那一份重复的摘要行删了);
            逐项的数在「可用工具」「权限边界」两段里,都来自同一个 `role` 对象。 */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          {found === null ? (
            <span className="ss-meta" style={{ color: "var(--bone-dim)" }}>
              {unknownSummary}
            </span>
          ) : (
            <span
              className="ss-meta"
              style={{ color: summaryBad ? "var(--cinnabar)" : "var(--bone-dim)" }}
              title="各项的数在下面「展开配置」里"
            >
              {harnessStatusText(found)}
            </span>
          )}
        </div>

        {/* 配置**默认折叠**:提示词(可编辑)/ 可用工具与权限边界(只读)。 */}
        <Disclosure summary="展开配置(提示词 · 可用工具 · 权限边界)" defaultOpen={defaultOpen}>
          {/*
            ⚠️ 三种「不知道」必须与「真的没有」分得开:`getHarness` 失败是**读不到**,
            不能说成「这个角色没有单元」。
            ⚠️ 这里**不套** `sansheng-card`:它已经在卡片本体的 `article` 里了,
            再套一层就是卡片套卡片(这一刀要清掉的正是嵌套的壳)——
            ⇒ `variant="inline"` 就是为这种场合留的。
          */}
          <DataState
            what="角色配置"
            state={remoteOf(view, error, loading && view === null)}
            variant="inline"
            errorLabel="加载失败"
            errorNote=" —— 这是「读不到角色配置」,不是「这个角色没有提示词」。"
            loadingLabel="正在读取角色配置…"
            unavailable="读不到角色配置。"
          >
            {(view) => (
              found === null ? (
                <EmptyState>没有这个角色</EmptyState>
              ) : (
            <>
              {/* 落在空处的意图:文件名写错(如 workers.json)会被安静忽略 —— 必须报出来。
                  它原来是 harness 页页级的告警,页面并进成员页后搬到这里;不搬就等于
                  把一条「有声明没读者」的证据静默丢掉。 */}
              {view.strayToolSetFiles.length > 0 && (
                <Flag tone="cinnabar">
                  <span className="ss-body" style={{ color: "var(--cinnabar)" }}>
                    {strayToolFilesFact(view.strayToolSetFiles).headline} —— {view.strayToolSetFiles.join(" · ")}
                  </span>
                </Flag>
              )}
              <HarnessRolePane
                role={found}
                owners={owners}
                drafts={drafts}
                backups={backups}
                historyRev={historyRev}
                onDraftChange={onDraftChange}
                onApplied={onApplied}
              />
            </>
              )
            )}
        </DataState>
      </Disclosure>

        {/* 自己的工具与经验(040):默认折叠,与上面那块并列(不嵌套)。没有这组能力的
            角色(业务经理 / 项目经理,以及比前端旧的后端)整块不出,而不是画一块空的。 */}
        {hasOwnKit && found?.own !== undefined && (
          <Disclosure summary={`自己的工具与经验${ownKitSummarySuffix(found.own)}`}>
            {/* `?` 与内容并排:单独占一行时,折叠块一展开先看到的是一个孤零零的问号
                (走检时看到的)。 */}
            <div className="flex items-start gap-1">
              <Help id="harness.own" />
              <div className="min-w-0 flex-1">
                <OwnKitSection model={ownKit} />
              </div>
            </div>
          </Disclosure>
        )}
      </article>
    </Section>
  );
}

/**
 * 成员页里**单独一张卡**的「角色配置」—— 只负责把工作台画成一张卡。
 *
 * 2026-10-06(第三刀):它从 `MemberPane` **里面**搬到了**下面**(用户原话:
 * 「成员中,角色 harness 单独放一个卡片出来,未来角色的 harness 配置就放在这个
 * 地方」)。所以它不再是「某个成员面板的第五块」,而是**这个角色**配置面的落点;
 * 调用点见 `features/members/MembersSection.tsx`。
 *
 * ⚠️ 2026-11-14:取数 / 草稿 / 备份份数 / 回读值入口这层**有状态的东西**搬去了
 * `harness/useHarnessWorkspace.ts`(管理页共用同一个 hook);这里只剩组合
 * (hook ⇒ `RoleHarnessDisclosure`)。
 *
 * ⚠️ 2026-12-08(企业级打磨 P7b):**工作台不再由这张卡自己建,由页面建好递进来**(`ws`)——
 * 草稿(提示词正文)必须活在比卡更长寿的那一层:卡随着「点开了哪个成员」换角色,
 * 卡一卸载草稿就没了。递进来之后换成员、把成员收起来都不丢;「没保存就走」也在那一层问,
 * 提示条画在页面根部(`LeaveBar`)—— 与角色配置页、设置页同一套。
 */
export function RoleHarnessSection({
  role,
  ws,
  defaultOpen = false,
  onOwnKitChanged,
}: {
  role: ProjectRole;
  /** 页面持有的那一份工作台(`MembersSection`);草稿按 unit id 存在那一层。 */
  ws: HarnessWorkspace;
  /** 默认折叠 —— 这一块是管理面,不该占成员面板的首屏 */
  defaultOpen?: boolean;
  /**
   * 自己的仓库有增减**之后**通知页面。
   *
   * 页面用它把 `useHarnessRoles({ revision })` 推一格 —— 那一份是页签角标
   * (`roleIssueCount`)的来源,而它读的是模块级缓存 ⇒ 不通知的话,刚补上的缺单元
   * 仍会顶着「N 处需要注意」不放(见 `lib/data.ts` 里 `revision` 的说明)。
   */
  onOwnKitChanged?: () => void;
}) {
  return (
    <RoleHarnessDisclosure
      role={role}
      view={ws.view}
      loading={ws.loading}
      error={ws.error}
      drafts={ws.drafts}
      backups={ws.backups}
      defaultOpen={defaultOpen}
      onDraftChange={ws.onDraftChange}
      onApplied={ws.applyContent}
      onOwnKitChanged={onOwnKitChanged}
      historyRev={ws.historyRev}
    />
  );
}
