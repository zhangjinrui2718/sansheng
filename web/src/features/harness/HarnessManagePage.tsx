/**
 * 「角色配置」页 —— 五个角色的提示词、可用工具与权限边界(2026-11-14;2026-12-08 企业级打磨 P7b 重排)
 *
 * ── 它是什么、不是什么 ────────────────────────────────────────────
 *
 * 一屏看清五个角色:左列角色清单(告警角标),右列选中角色的三段(提示词 / 可用工具 / 权限边界),
 * 顶部一行跨角色的问题(找不到的提示词文件 / 读不出来的工具清单 / 文件名写错的清单)。它**没有一级导航**:
 * 入口在成员页「角色配置」卡的链接上,地址可分享(`#/harness?role=…`)。
 *
 * ── 纪律(每一条都有落点)────────────────────────────────────────
 *
 *  1. **事实只来自 `GET /api/harness`,读法只有一份** —— 全部判据复用
 *     `components/harness/judgments.ts`,编辑器与工具面复用 `harness/PromptUnitEditor.tsx` 与
 *     `harness/Blocks.tsx`。本文件**不写任何状态词**(「已加载 / 缺失 / 算不出来 / 读不出来」都不在这里)——
 *     那是哨兵钉住的(`tests/web/harness-manage.test.ts`:第二套状态判据不许出现)。
 *  2. **选中态住在地址里**(`#/harness?role=…`),深链接可分享;读法是 `resolveSelectedRole`:
 *     没点名才退到第一个角色,点名了不存在就如实说,不静默替换。
 *  3. **四态**走 `ui/DataState`:取数失败是「读不到」,不许说成「没有角色」。
 *  4. **写面有两处**:提示词(保存 / 恢复出厂)与工具清单(勾选 / 恢复出厂)—— 都在共享件里,
 *     这里只负责摆。
 *  5. **权限边界只读** —— 标注「写死在程序里」(`RoleConstants`),不让用户去找一个不存在的开关。
 *  6. **没保存的修改不静默丢**(2026-12-08 P7b):草稿都住在工作台里(`useHarnessWorkspace`),
 *     换角色不丢;改了没保存就去别的页,由离开守卫拦一下,底下出一条提示(`LeaveBar`)——
 *     与设置页同一套(`app/leaveGuard.ts`)。
 *
 * ── 2026-12-08(企业级打磨 P7b)改了什么 ────────────────────────────
 *
 *   - 右列从「每份提示词铺前 500 个字 + 每条历史版本占一行」收成**每份一行**(全文与历史版本点了才出);
 *   - 段名与措辞换成普通话(「提示词单元 / 工具面 / 代码内常量」→「提示词 / 可用工具 / 权限边界」);
 *   - 页头不再印角色编号:编号与每份提示词的文件路径收进页尾的「技术细节」;
 *   - 两种「没有」分开说(读到的配置里一个角色都没有 / 地址点名的角色不存在)—— 此前两支写的是同一句话,
 *     注释里却说「分开说」;
 *   - 工具清单读不出来时,页面上给得出路(「恢复出厂」);
 *   - 工具勾选换了角色就丢、草稿离开页面就丢 —— 都补上了(见纪律 6)。
 */
import { useMemo } from "react";
import type { HarnessView, ProjectRole, RoleHarnessView } from "@shared/types/platform";
import { DataState, remoteOf } from "@/components/ui/DataState";
import { Disclosure, EmptyState, Flag, PageHeader, Pill, Section } from "@/components/ui/primitives";
import { LeaveBar } from "@/components/ui/SaveBar";
import { PromptUnitEditor, unitIsRoleOwn } from "@/components/harness/PromptUnitEditor";
import { RoleConstants, ToolSetAlerts, ToolSetEditor, ToolSurface } from "@/components/harness/Blocks";
import { factoryToolsOf, toolBaselineOf } from "@/components/harness/unsaved";
import {
  NO_CONFIG_ISSUES,
  harnessGlobalIssues,
  harnessStatusText,
  resolveSelectedRole,
  roleIssueCount,
  sharedUnitOwners,
  type HarnessGlobalIssue,
} from "@/components/harness/judgments";
import { useHarnessWorkspace } from "@/components/harness/useHarnessWorkspace";
import { paramOf, useAppLocation } from "@/app/router";

/**
 * 顶部一行**全局状态**:哪几类问题现在存在(跨角色聚合,判据 `harnessGlobalIssues`)。
 * 空数组 = 数据已 ready 且真的没有问题 —— 那一行写的是有据的「没有」,不是「没查」。
 */
export function GlobalStatusBar({ view }: { view: HarnessView }) {
  const issues = harnessGlobalIssues(view);
  if (issues.length === 0) {
    return (
      <div className="ss-meta" style={{ color: "var(--bone-dim)" }}>
        {NO_CONFIG_ISSUES}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1">
      {issues.map((i: HarnessGlobalIssue) => (
        <Flag key={i.kind} tone="cinnabar">
          <span className="ss-meta">{i.headline}</span>
          <span className="ss-body">{i.detail}</span>
        </Flag>
      ))}
    </div>
  );
}

/**
 * 左列角色清单:一行一角色(角色名 + 告警角标)。角标数字来自 `roleIssueCount`
 * —— 与成员页那张卡**同一个判据**;0 处时**不渲染**(把「没问题」刷成一条要读的字,
 * 与成员页的负样本同一条纪律)。
 *
 * 选中态写进地址(`onSelect` → `?role=`),所以 F5 / 分享链接都落回同一角色。
 */
export function RoleListNav({
  roles,
  active,
  onSelect,
}: {
  roles: readonly RoleHarnessView[];
  /** 当前选中的角色 id;`null` = 还没选(视图里没有角色时) */
  active: ProjectRole | null;
  onSelect: (role: ProjectRole) => void;
}) {
  return (
    <nav className="flex flex-col gap-1" aria-label="角色清单">
      {roles.map((r) => {
        const issues = roleIssueCount(r);
        const activeHere = r.role === active;
        return (
          <button
            key={r.role}
            type="button"
            className="sansheng-button sansheng-button-quiet w-full justify-between"
            data-active={activeHere ? "true" : undefined}
            aria-current={activeHere ? "true" : undefined}
            onClick={() => onSelect(r.role)}
          >
            <span>{r.displayName}</span>
            {issues > 0 && (
              <Pill tone="cinnabar" title={`角色配置有 ${issues} 处需要注意`}>
                {issues}
              </Pill>
            )}
          </button>
        );
      })}
    </nav>
  );
}

/**
 * 右列:选中角色的三段 + 页尾的技术细节。事实与措辞全部来自共享件
 * (`PromptUnitEditor` / `Blocks` / `judgments`),本文件不另写一套。
 */
export function RoleDetailPane({
  role,
  view,
  requested,
  drafts,
  toolChecks,
  backups,
  historyRev,
  onDraftChange,
  onToolCheck,
  onApplied,
  onToolSetSaved,
}: {
  /** 选中角色;`null` = 视图里没有角色 / 地址点名了不存在的角色(两种情况在下面分开说) */
  role: RoleHarnessView | null;
  view: HarnessView;
  /** 地址里点名的角色(`?role=`);`null` = 没点名(默认第一个) */
  requested: string | null;
  drafts: Readonly<Record<string, string>>;
  /** 工具清单的勾选草稿,按角色存;没留草稿的角色显示现状 */
  toolChecks: Readonly<Record<string, ReadonlySet<string>>>;
  backups: Readonly<Record<string, number>>;
  /** 提示词历史版本的变更代数 —— 保存 / 恢复后 +1,逼着重新拉 */
  historyRev: number;
  onDraftChange: (unitId: string, next: string) => void;
  onToolCheck: (role: string, next: ReadonlySet<string>) => void;
  /** 保存 / 恢复成功 —— 参数是服务端**回读**到的正文 */
  onApplied: (unitId: string, content: string) => void;
  /** 工具清单保存 / 恢复出厂成功(父级刷新角色配置视图) */
  onToolSetSaved?: () => void;
}) {
  const owners = useMemo(() => sharedUnitOwners(view.roles), [view]);

  if (role === null) {
    // 两种「没有」分开说:读到的配置里一个角色都没有(不该发生,如实说)vs 地址点名了不存在的角色
    // (那是链接指错了地方,**不许**静默退到第一个角色装成功)。
    return view.roles.length === 0 ? (
      <EmptyState>读到的配置里一个角色都没有 —— 组织还没建好。</EmptyState>
    ) : (
      <EmptyState>
        没有「{requested}」这个角色。地址可能写错了 —— 从左边的清单里选一个。
      </EmptyState>
    );
  }

  const factoryTools = factoryToolsOf(role);
  /** 工具清单下面跟的是什么:读不出来时只有「恢复出厂」;算得出出厂上限才是勾选编辑器;否则这一块只读。 */
  const editor: "edit" | "reset" | undefined =
    role.toolSet.state === "invalid"
      ? "reset"
      : role.toolsSolved !== false && factoryTools.length > 0
        ? "edit"
        : undefined;

  return (
    <article className="sansheng-card p-3 flex flex-col gap-3">
      <header className="flex items-baseline gap-2 flex-wrap">
        <h2 className="ss-title" style={{ fontSize: "var(--text-body-lg)" }}>
          {role.displayName}
        </h2>
        {role.clientFacing && (
          <Pill tone="jade" title="只有这个角色与甲方对话">
            对接甲方
          </Pill>
        )}
        <span
          className="ss-meta ml-auto"
          style={{ color: roleIssueCount(role) > 0 ? "var(--cinnabar)" : "var(--bone-dim)" }}
        >
          {harnessStatusText(role)}
        </span>
      </header>

      {/* ① 提示词:每份一行(状态 · 标题 · 几个事实 · 查看全文 / 编辑)。编辑器与成员页那张卡共用同一份 ——
          写面规矩(回读值当状态 / 两段式确认)只在那一处实现。 */}
      <Section title="提示词" count={role.promptUnits.length}>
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
      </Section>

      {/* ② 可用工具:现状 + 问题 + 写面(勾选编辑器,或者读不出来时的「恢复出厂」)。 */}
      <Section title="可用工具" helpId="harness.toolset">
        <div className="flex flex-col gap-2">
          <ToolSurface role={role} editor={editor} />
          <ToolSetAlerts role={role} />
          {editor !== undefined && (
            <ToolSetEditor
              role={role}
              checked={toolChecks[role.role] ?? toolBaselineOf(role)}
              onCheckedChange={(next) => onToolCheck(role.role, next)}
              onSaved={() => onToolSetSaved?.()}
            />
          )}
        </div>
      </Section>

      {/* ③ 权限边界:只读。 */}
      <Section title="权限边界" helpId="harness.gates">
        <RoleConstants role={role} />
      </Section>

      {/* 编号与路径:排查时才用得到,日常不看。 */}
      <Disclosure summary="技术细节">
        <div className="ss-meta font-mono">角色编号 = {role.role}</div>
        {role.promptUnits.map((u) => (
          <div key={u.id} className="ss-meta font-mono truncate" title={u.path}>
            {u.id} → {u.path}
          </div>
        ))}
      </Disclosure>
    </article>
  );
}

export function HarnessManagePage({ onToolSetSaved }: { onToolSetSaved?: () => void } = {}) {
  // 草稿(提示词正文 / 工具勾选)都住在这个工作台里;换角色只是换一批编辑器 ⇒ 同一页里的导航放行。
  const ws = useHarnessWorkspace({ inPage: (target) => target.route === "harness" });
  const { loc, setParam, navigate } = useAppLocation();
  /** 深链接 `#/harness?role=…` —— 选中态住在地址里,不在组件 state。 */
  const requested = paramOf(loc, "role");

  return (
    <div className="ss-page">
      <PageHeader title="角色配置" helpId="harness.card" />
      <DataState
        what="角色配置"
        state={remoteOf(ws.view, ws.error, ws.loading && ws.view === null)}
        loadingLabel="正在读取角色配置…"
        unavailable="读不到角色配置。"
        errorNote=" —— 这是「读不到角色配置」,不是「角色没有提示词」。"
      >
        {(view) => {
          const selected = resolveSelectedRole(requested, view.roles);
          return (
            <>
              <GlobalStatusBar view={view} />
              <div
                className="grid gap-3"
                style={{ gridTemplateColumns: "minmax(150px, 190px) minmax(0, 1fr)", alignItems: "start" }}
              >
                {/* 左列跟着滚:右列一个角色可以很长(工程师 18 个工具),往下看的时候还得点得到别的角色。 */}
                <div className="sticky top-4">
                  <RoleListNav
                    roles={view.roles}
                    active={selected?.role ?? null}
                    onSelect={(r) => setParam("role", r)}
                  />
                </div>
                <RoleDetailPane
                  role={selected}
                  view={view}
                  requested={requested}
                  drafts={ws.drafts}
                  toolChecks={ws.toolChecks}
                  backups={ws.backups}
                  historyRev={ws.historyRev}
                  onDraftChange={ws.onDraftChange}
                  onToolCheck={ws.onToolCheck}
                  onApplied={ws.applyContent}
                  onToolSetSaved={onToolSetSaved}
                />
              </div>
            </>
          );
        }}
      </DataState>
      {/* 没保存就去别的页:守卫拦下之后出这一条。它必须是这一页的最后一个子元素(贴着底边跟着滚动)。 */}
      <LeaveBar
        blocked={ws.blocked}
        stay={ws.stay}
        discard={ws.discardAll}
        discardAndLeave={() => ws.discardAndLeave(navigate)}
      />
    </div>
  );
}
