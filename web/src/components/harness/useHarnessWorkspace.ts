/**
 * 「整份 harness 视图 + 两种草稿 + 备份数」这一层**有状态的工作台**
 * (2026-11-14 从 `components/members/RoleHarness.tsx` 的 `RoleHarnessSection`
 * 里搬出;2026-12-08 企业级打磨 P7b 加上工具勾选的草稿与「没保存就走」的守卫)。
 *
 * ── 为什么要搬 ──────────────────────────────────────────────────
 *
 * 「角色配置」页(`features/harness/HarnessManagePage.tsx`)与成员页的「角色配置」卡
 * 需要的是**同一份有状态的东西**:整份 `GET /api/harness`(必须要整份:
 * `sharedUnitOwners` 要跨角色才知道「共用于几个角色」)+ 按 unit id 存的提示词草稿 +
 * 按角色存的工具勾选草稿 + 每个单元的备份份数 + 「保存 / 恢复成功后用**回读值**当新状态」的唯一入口。
 * 两个页面各持一份的话,写面规矩(回读值当状态、备份刷新)必然漂开。
 *
 * ── 没保存的修改(2026-12-08)──────────────────────────────────────
 *
 * 两种草稿都住在这里,不住在各个编辑器里:换角色 / 换成员只是换一批编辑器,草稿还在;
 * **只有离开页面才丢** —— 所以守卫拦的只是换页(`inPage` 说清哪些导航算「还在这一页里」),
 * 判据只有一处(`unsaved.ts`)。此前工具勾选住在编辑器自己的 state 里,换角色就没了;
 * 再往前(修掉之前)更糟 —— 沿用了上一个角色的勾选。
 *
 *   - 它自己取数而不是复用 `lib/data.ts` 的 `useHarnessRoles()`(模块级缓存只给
 *     roles,这里要整份 `HarnessView` —— strayToolSetFiles 也在里面)。**已知代价**
 *     与原来一样:面板自取 ⇒ 成员页页签角标那一份要靠 `onApplied` 推 revision 才跟上。
 *   - `applyContent` 只吃后端**回读**的正文(写面规矩③:报成功 = 真生效);
 *     保存后刷新该单元的备份数。
 *   - `applyContent` 成功后**失效标签页级缓存**(`invalidateHarnessCache`)—— 盘上的正文变了,
 *     成员页页签角标与对话页的「面向甲方」判据下次读取时必须拿到新状态,而不是缓存里的旧响应。
 *     对成员页那条链路无行为变化(`onApplied` 推的 revision 本来就会再失效一次)。
 *   - `enabled`(成员页用):这一页上还没有它的读者时不取数;有了读者再取,每次挂载只取一次 ——
 *     再取一次会把没保存的草稿冲成服务器上的正文。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { HarnessView } from "@shared/types/platform";
import { errorMessage, getHarness, listPromptUnitBackups } from "@/lib/api";
import { invalidateHarnessCache } from "@/lib/data";
import type { AppLocation } from "@/app/router";
import { useLeaveGuard } from "@/app/leaveGuard";
import { hasUnsavedChanges } from "@/components/harness/unsaved";

/** 每份提示词「保存着的那一份」正文 —— 草稿的起点,也是「放弃修改」回到的地方。 */
function draftsOf(view: HarnessView): Record<string, string> {
  return Object.fromEntries(view.roles.flatMap((r) => r.promptUnits.map((u) => [u.id, u.content])));
}

const NEVER_IN_PAGE = (): boolean => false;

export interface HarnessWorkspace {
  /** 整份视图;`null` = 还没拿到(loading / unavailable 由 error 与 loading 区分) */
  view: HarnessView | null;
  loading: boolean;
  /** 取数失败的原文;`null` = 没失败 */
  error: string | null;
  /** 编辑中的正文,**按 unit id 存**(同一个单元被多个角色声明时共用一份草稿) */
  drafts: Record<string, string>;
  /** 工具清单的勾选草稿,**按角色存**;没留草稿的角色 = 现状(没改过) */
  toolChecks: Readonly<Record<string, ReadonlySet<string>>>;
  /** 每个单元的备份份数。`-1` = 查不到(如实显示成「—」,不显示 0)。 */
  backups: Record<string, number>;
  /** git 历史的变更代数 —— 保存 / 回滚成功后 +1,逼 UnitHistoryPanel 重拉 */
  historyRev: number;
  onDraftChange: (unitId: string, next: string) => void;
  onToolCheck: (role: string, next: ReadonlySet<string>) => void;
  /** 保存 / 恢复成功 —— 参数只有 `content`,也就是后端回读的那一份。 */
  applyContent: (unitId: string, content: string) => void;
  /** 有没有没保存的修改(提示词正文或工具勾选,任一) */
  unsaved: boolean;
  /** 放弃全部没保存的修改,回到保存着的那一份 */
  discardAll: () => void;
  /** 刚有一次跳转被拦下了 —— 调用方必须画出来(`LeaveBar`),不说就是静默卡死 */
  blocked: boolean;
  /** 留下继续改 */
  stay: () => void;
  /** 放弃全部修改,并走刚才被拦下的那一次跳转(`navigate` 由调用方递进来:换页用的是它那一份路由) */
  discardAndLeave: (navigate: (loc: AppLocation) => void) => void;
}

export function useHarnessWorkspace(options?: {
  /** 一次保存 / 恢复**成功之后**通知调用方(成员页用它推页签角标的 revision)。 */
  onApplied?: () => void;
  /**
   * 哪些导航算「还在这一页里」(换角色 / 换成员 —— 草稿都在这一层,不丢)。
   * **给了才登记离开守卫**:没人画那条提示的调用方不许登记。
   */
  inPage?: (target: AppLocation) => boolean;
  /** 现在要不要取数;缺省取。见文件头 `enabled` 那一条。 */
  enabled?: boolean;
}): HarnessWorkspace {
  const onApplied = options?.onApplied;
  const inPage = options?.inPage;
  const enabled = options?.enabled ?? true;
  const [view, setView] = useState<HarnessView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [toolChecks, setToolChecks] = useState<Record<string, ReadonlySet<string>>>({});
  const [backups, setBackups] = useState<Record<string, number>>({});
  /** git 历史的变更代数 —— 保存 / 回滚成功后 +1,逼 UnitHistoryPanel 重拉 */
  const [historyRev, setHistoryRev] = useState(0);
  /** 最新的一份视图(给不依赖渲染时机的回调用:放弃修改要回到它)。 */
  const viewRef = useRef<HarnessView | null>(null);
  viewRef.current = view;
  /** 这一次挂载里取到过没有 —— 取到过就不再取(见文件头)。 */
  const loadedRef = useRef(false);

  const refreshBackups = useCallback((unitId: string) => {
    listPromptUnitBackups(unitId)
      .then((r) => setBackups((b) => ({ ...b, [unitId]: r.backups.length })))
      .catch(() => setBackups((b) => ({ ...b, [unitId]: -1 })));
  }, []);

  useEffect(() => {
    if (!enabled || loadedRef.current) return;
    let cancelled = false;
    getHarness()
      .then((v) => {
        if (cancelled) return;
        loadedRef.current = true;
        setView(v);
        setError(null);
        setDrafts(draftsOf(v));
        const ids = [...new Set(v.roles.flatMap((r) => r.promptUnits.map((u) => u.id)))];
        for (const id of ids) refreshBackups(id);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(errorMessage(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, refreshBackups]);

  /**
   * 保存 / 恢复成功后**唯一的**状态入口。参数只有 `content` —— 也就是后端回读的
   * 那一份。这里刻意不接受「入参正文」,从类型上就堵住「界面显示入参」的可能。
   */
  const applyContent = useCallback(
    (unitId: string, content: string) => {
      setDrafts((d) => ({ ...d, [unitId]: content }));
      setView((v) =>
        v === null
          ? v
          : {
              ...v,
              roles: v.roles.map((r) => ({
                ...r,
                promptUnits: r.promptUnits.map((u) =>
                  u.id === unitId ? { ...u, content, chars: content.length, loaded: true } : u,
                ),
              })),
            },
      );
      refreshBackups(unitId);
      setHistoryRev((r) => r + 1);
      // 盘上的正文变了 ⇒ 丢掉标签页级缓存,别的读者(成员页页签角标、对话页的
      // clientFacing 判据)下次挂载时才会重取。
      invalidateHarnessCache();
      onApplied?.();
    },
    [refreshBackups, onApplied],
  );

  const onDraftChange = useCallback((unitId: string, next: string) => {
    setDrafts((d) => ({ ...d, [unitId]: next }));
  }, []);

  const onToolCheck = useCallback((role: string, next: ReadonlySet<string>) => {
    setToolChecks((c) => ({ ...c, [role]: next }));
  }, []);

  const unsaved = view !== null && hasUnsavedChanges(view, drafts, toolChecks);

  const discardAll = useCallback((): void => {
    setToolChecks({});
    const v = viewRef.current;
    if (v !== null) setDrafts(draftsOf(v));
  }, []);

  // 没保存就走:只拦换页。没给 `inPage` 的调用方不登记(它没有人画那条提示)。
  const { blocked, stay, release } = useLeaveGuard({
    dirty: unsaved && inPage !== undefined,
    inPage: inPage ?? NEVER_IN_PAGE,
  });

  // ⚠️ 换页用的 `navigate` 由调用方递进来,这里不自己再建一份路由(`useAppLocation`):路由每多一份,
  // 浏览器后退被拦下时就多压一条当前页的历史(每个实例各压一条)。
  const discardAndLeave = useCallback(
    (navigate: (loc: AppLocation) => void): void => {
      const target = release();
      discardAll();
      if (target !== null) navigate(target);
    },
    [release, discardAll],
  );

  return {
    view,
    loading,
    error,
    drafts,
    toolChecks,
    backups,
    historyRev,
    onDraftChange,
    onToolCheck,
    applyContent,
    unsaved,
    discardAll,
    blocked,
    stay,
    discardAndLeave,
  };
}
