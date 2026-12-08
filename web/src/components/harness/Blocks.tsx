/**
 * 角色配置的**告警 / 可用工具 / 权限边界 / 工具清单的勾选**四个段落(2026-11-14 从
 * `components/members/RoleHarness.tsx` 的 `HarnessRolePane` 里搬出;2026-12-08 企业级打磨 P7 重写)。
 *
 * ── 为什么搬 ─────────────────────────────────────────────────────
 *
 * 「角色配置」页(`features/harness/HarnessManagePage.tsx`)的右列两段与成员页那张卡的
 * 折叠块是**同一批事实**:可用工具数 / 工具清单的状态与文件位置 / 清单里写了不该写的东西 /
 * 权限上限·能写的记录·不给用的工具。事实只有一个来源(`GET /api/harness`),
 * 读法与措辞也只有一份 —— 搬到这里让两个页面共用,谁也不许另写一套。
 *
 * 判据(`tests/web/harness-by-role.test.ts` ④⑤⑩ 与 `tests/web/harness-manage.test.ts` ⑤ 钉着):
 *   - 三类问题(找不到提示词文件 / 清单读不出来 / 清单里写了不该写的工具)**一条都不静默**;
 *   - 「算不出来」不许说成「0 个」(`toolCountText`,判据在 judgments.ts);
 *   - 工具表是类型 / 名称 / 作用三列(`ToolTable`);说明缺席时退化回名单,
 *     **不许**显示成「没有工具」;
 *   - 权限上限 / 能写的记录 / 不给用的工具都标着「写死在程序里」—— 不标注用户会去找一个
 *     不存在的开关。
 *
 * ── 2026-12-08(企业级打磨 P7)改了什么 ────────────────────────────
 *
 *   - 措辞换成普通话(此前是「实得工具 / 集合文件 / 代码内常量 / 能力 / 边界拒 / 架构上界」);
 *   - 删掉一句**已经不成立**的提示:「集合文件直接编辑上面这个文件;界面不提供写面。」——
 *     2026-11-15 起这一页就有勾选编辑器了(走查时在屏幕上看到的);
 *   - 工具清单读不出来时,界面上也给得出路:此前那种状态下编辑器整块不画,「恢复出厂」
 *     按钮跟着一起消失,用户只能自己去删文件;
 *   - 逐个工具的说明表默认收起(成员页那张卡);**角色配置页的勾选编辑器就是一张带勾选框的工具表**
 *     (类型 / 名称 / 一句话作用)—— 此前勾选框是一排排英文工具名,说明表却收在另一个折叠块里;
 *   - 逐条说明的长文字不再塞进 `KV` 的 `title`(它是**画出来的第三列**,不是悬停);
 *   - 勾选**不住在编辑器里**,住在页面的工作台上(`useHarnessWorkspace.toolChecks`,按角色存):
 *     换角色不丢;没保存就离开页面由离开守卫拦一下。「改没改过」的判据在 `unsaved.ts`。
 */
import { useState } from "react";
import type { RoleHarnessView } from "@shared/types/platform";
import { Disclosure, Flag, KV, Pill, RedMeta } from "@/components/ui/primitives";
import { Help } from "@/components/ui/Help";
import { ToolTable } from "@/components/members/ToolTable";
import { toolCountText, toolSetNote, toolSetStateDetail } from "@/components/harness/judgments";
import { factoryToolsOf, sameToolSet, toolBaselineOf } from "@/components/harness/unsaved";
import { artifactKindLabel } from "@/lib/vocab";
import { saveToolSet, resetToolSet, errorMessage } from "@/lib/api";

/**
 * 找不到文件的提示词那条告警。**独立成组件**是因为它在两个页面的落点不同
 * (成员页那张卡在告警区,角色配置页在「提示词」段),但事实与措辞必须是同一份。
 */
export function MissingUnitsAlert({ missing }: { missing: RoleHarnessView["promptUnits"] }) {
  if (missing.length === 0) return null;
  return (
    <Flag tone="cinnabar">
      <span className="ss-meta">有 {missing.length} 份提示词找不到文件 —— 这几条职责从没告诉过他:</span>
      <span className="ss-body">{missing.map((u) => u.id).join(" · ")}</span>
    </Flag>
  );
}

/**
 * 工具清单的**三条**告警(读不出来 / 写了超出上限的工具 / 写了不存在的工具名)。
 * 只收「出了问题」的;「清单收回了哪些工具」是事实不是问题,画在 `ToolSurface` 里。
 */
export function ToolSetAlerts({ role }: { role: RoleHarnessView }) {
  return (
    <>
      {role.toolSet.state === "invalid" && (
        <Flag tone="cinnabar">
          <span className="ss-meta">工具清单读不出来,现在按出厂默认:</span>
          <span className="ss-body">{role.toolSet.problem}</span>
          <span className="ss-meta font-mono">{role.toolSet.path}</span>
        </Flag>
      )}

      {role.blockedByCeiling.length > 0 && (
        <Flag tone="cinnabar">
          <span className="ss-meta">工具清单里写了超出这个角色上限的工具(没有生效):</span>
          <span className="ss-body">{role.blockedByCeiling.join(" · ")}</span>
        </Flag>
      )}

      {role.unknownTools.length > 0 && (
        <Flag tone="cinnabar">
          <span className="ss-meta">工具清单里有不存在的工具名(没有生效):</span>
          <span className="ss-body">{role.unknownTools.join(" · ")}</span>
        </Flag>
      )}
    </>
  );
}

/**
 * 「可用工具」段落:可用工具数 → 工具清单的状态与文件位置 → 该说的一句话 → 收回了哪些 → 逐个工具的作用。
 * 角色配置页在它下面摆勾选编辑器(或读不出来时的「恢复出厂」),成员页那张卡没有编辑器 ——
 * 同一个组件,两种摆法;`editor` 说的是「这一块下面跟的是什么」,提示语据此各说各的。
 */
export function ToolSurface({
  role,
  editor,
}: {
  role: RoleHarnessView;
  /** `edit` = 下面跟着勾选编辑器;`reset` = 清单读不出来,下面只有「恢复出厂」;不给 = 这里只读 */
  editor?: "edit" | "reset";
}) {
  const removed = role.toolSet.removedByToolSet;
  const note = toolSetNote(role.toolSet.state, editor);
  return (
    <div className="flex flex-col gap-0.5">
      <KV label="可用工具" value={toolCountText(role)}>
        <Help id="harness.gates" />
      </KV>
      <KV label="工具清单" value={toolSetStateDetail(role)} />
      <KV label="文件位置" value={<span className="ss-meta font-mono">{role.toolSet.path}</span>} />
      {note !== null && <div className="ss-note">{note}</div>}
      {role.toolSet.state === "ok" && removed.length > 0 && (
        <KV label="收回" value={removed.join(" · ")} />
      )}
      {/* ⚠️ 说明缺席(服务比界面旧)时**退化回名单**,不许把「这一份读面没带说明」
          显示成「没有工具」—— 那与本项目反复栽的「把不知道显示成 0」是同一种错。
          下面跟着勾选编辑器时这张表不在这里画 —— 编辑器自己就是「带勾选框的工具表」。 */}
      {role.toolBriefs !== undefined && role.toolBriefs.length > 0 ? (
        editor === "edit" ? null : (
          <Disclosure summary={`每个工具是做什么的 · ${role.toolBriefs.length} 个`}>
            <ToolTable briefs={role.toolBriefs} />
          </Disclosure>
        )
      ) : role.tools.length > 0 ? (
        <KV label="工具名单" value={role.tools.join(" · ")} />
      ) : null}
    </div>
  );
}

/**
 * 「权限边界」段落:权限上限(ceiling)/ 能写哪几类记录(writeKinds)/ 不给用哪些工具(boundaryDeny)。
 * 它们是 `ROLE_SPECS` 里的代码内常量,改它们要走代码评审 —— 每一行都标着「写死在程序里」,
 * 不让用户去找一个不存在的编辑框。内部名称(`project.read` 这类)收进折叠块。
 */
export function RoleConstants({ role }: { role: RoleHarnessView }) {
  return (
    <div className="flex flex-col">
      <KV label="权限上限" value={`${role.ceiling.length} 项 · 写死在程序里,这里改不了`} />
      <KV
        label="可写记录"
        value={`${role.writeKinds.map(artifactKindLabel).join(" · ") || "不能写"} · 写死在程序里`}
      />
      <KV label="不给用" value={`${role.boundaryDeny.length} 个工具 · 写死在程序里`} />
      <Disclosure summary="逐项看看(内部名称)">
        <div className="flex flex-wrap gap-1" style={{ marginTop: 6 }}>
          {role.ceiling.map((c) => (
            <span key={c} className="ss-pill" data-tone="bone">
              {c}
            </span>
          ))}
        </div>
        {role.boundaryDeny.length > 0 && (
          <div className="flex flex-wrap gap-1" style={{ marginTop: 6 }}>
            {role.boundaryDeny.map((t) => (
              <span key={t} className="ss-pill" data-tone="mute">
                {t}
              </span>
            ))}
          </div>
        )}
      </Disclosure>
    </div>
  );
}

// ── ToolSetEditor:工具清单的勾选编辑器(2026-11-15;2026-12-08 重写)────
//
// 服务端 PUT /api/harness/tools/:role(写清单,校验后下一轮生效)与
// POST …/reset(删掉清单 = 回到出厂默认)。勾选模型:**勾上 = 这个工具可用**;不勾 = 收回。
// 初始勾选:没有清单 ⇒ 全勾;有清单 ⇒ 按现在生效的来;清单读不出来 ⇒ 不给勾,只给「恢复出厂」。
// 工具名服务端会校验,这里只列出厂上限之内的名字,不会出现编造的工具。

interface ToolSetEditorProps {
  role: RoleHarnessView;
  /** 勾着的工具名 —— 由页面按角色保管(`useHarnessWorkspace.toolChecks`),换角色不丢 */
  checked: ReadonlySet<string>;
  onCheckedChange: (next: ReadonlySet<string>) => void;
  /** 保存 / 恢复出厂成功后回调(父级刷新视图) */
  onSaved: () => void;
}

/**
 * 勾选编辑器。**状态跟着角色走**:换一个角色就是换一份清单 —— 里层按角色重建(`key`),
 * 上一个角色留下的确认态(「确认恢复」)与结果提示(「已保存」)都不会带到下一个角色;
 * 勾选本身不在这里,在页面上(见 `checked`)。
 *
 * ⚠️ 这一层是 2026-12-08 走查抓到的缺陷之后补的(缺陷早已存在,不是那一批引入的):
 * 从业务经理切到研究员,同一个组件实例接着用业务经理那份状态 ⇒ 研究员 16 个工具里几个显示没勾、
 * 亮着「未保存」;那时点「保存」会把**别的角色的清单**写进这个角色。SSR 测试够不着这一类缺陷
 * (钩子在服务端不跑),判据是源码上的那一行 `key` + 评审实例上的真浏览器走查
 * (换角色之后变暗的行必须是 0)。
 */
export function ToolSetEditor(props: ToolSetEditorProps) {
  return <ToolSetEditorBody key={props.role.role} {...props} />;
}

function ToolSetEditorBody({ role, checked, onCheckedChange, onSaved }: ToolSetEditorProps) {
  const roleId = role.role;
  const briefs = role.toolBriefs;
  const invalid = role.toolSet.state === "invalid";
  /** 出厂上限展开后的全部工具名 —— 勾选的对象;恢复出厂之后回到的就是这一批。 */
  const factoryTools = factoryToolsOf(role);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);

  /** 勾选与现状不一样 —— 「保存」这时才可按;一个按了没反应的保存按钮是装饰。 */
  const dirty = !sameToolSet(checked, toolBaselineOf(role));

  const toggle = (name: string): void => {
    const next = new Set(checked);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    onCheckedChange(next);
  };

  const save = (): void => {
    setBusy("save");
    setErr(null);
    saveToolSet(roleId, [...checked].sort())
      .then(() => {
        setBusy(null);
        setNote("已保存,下一轮开始时生效。");
        onSaved();
      })
      .catch((e: unknown) => {
        setBusy(null);
        setErr(errorMessage(e));
      });
  };

  const factoryReset = (): void => {
    setConfirming(false);
    setBusy("reset");
    setErr(null);
    resetToolSet(roleId)
      .then(() => {
        setBusy(null);
        setNote("已恢复出厂。");
        // 勾选回到出厂全部 —— 写到页面上那份草稿里(不在这里另存一份状态)。
        onCheckedChange(new Set(factoryTools));
        onSaved();
      })
      .catch((e: unknown) => {
        setBusy(null);
        setErr(errorMessage(e));
      });
  };

  /** 「恢复出厂」要过一道确认 —— 它会删掉用户写过的清单。 */
  const resetButtons = confirming ? (
    <>
      <button
        type="button"
        className="sansheng-button sansheng-button-danger"
        disabled={busy !== null}
        onClick={factoryReset}
      >
        {busy === "reset" ? "恢复中…" : "确认恢复"}
      </button>
      <button type="button" className="sansheng-button" disabled={busy !== null} onClick={() => setConfirming(false)}>
        取消
      </button>
    </>
  ) : (
    <button type="button" className="sansheng-button" disabled={busy !== null} onClick={() => setConfirming(true)}>
      恢复出厂
    </button>
  );

  const outcome = (
    <>
      {err !== null && <RedMeta>{err}</RedMeta>}
      {note !== null && (
        <span className="ss-meta" style={{ color: "var(--ok)" }}>
          {note}
        </span>
      )}
    </>
  );

  // 清单读不出来:不给勾,只留一条出路。
  if (invalid) {
    return (
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center gap-2 flex-wrap">
          {resetButtons}
          {outcome}
        </div>
      </div>
    );
  }

  // 算不出出厂上限(组织还没建好),或者这个角色出厂就没有工具:没有可勾的东西。
  if (factoryTools.length === 0) return null;

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2 flex-wrap">
        <span className="ss-note" style={{ padding: 0 }}>
          勾上 = 这个工具可用,不勾 = 收回。出厂共 {factoryTools.length} 个,现在勾了 {checked.size} 个。保存后下一轮开始时生效。
        </span>
        {dirty && (
          <Pill tone="amber" title="勾选改过了,还没保存">
            未保存
          </Pill>
        )}
      </div>
      {briefs !== undefined && briefs.length > 0 ? (
        <ToolTable briefs={briefs} compact picking={{ checked, onToggle: toggle, disabled: busy !== null }} />
      ) : (
        // 说明缺席:只有名字的勾选框(老形状,不画空表)。
        <div className="grid gap-1" style={{ gridTemplateColumns: "repeat(2, minmax(0, 1fr))" }}>
          {factoryTools.map((t) => (
            <label key={t} className="ss-body flex items-center gap-1.5" style={{ cursor: "pointer" }}>
              <input
                type="checkbox"
                className="ss-entry-check"
                checked={checked.has(t)}
                onChange={() => toggle(t)}
                disabled={busy !== null}
              />
              {t}
            </label>
          ))}
        </div>
      )}
      <div className="flex items-center gap-2 flex-wrap">
        <button
          type="button"
          className="sansheng-button sansheng-button-primary"
          onClick={save}
          disabled={busy !== null || !dirty}
        >
          {busy === "save" ? "保存中…" : "保存"}
        </button>
        {resetButtons}
        {dirty && (
          <button
            type="button"
            className="sansheng-button sansheng-button-quiet"
            disabled={busy !== null}
            onClick={() => {
              onCheckedChange(toolBaselineOf(role));
              setNote(null);
            }}
          >
            放弃改动
          </button>
        )}
        {outcome}
      </div>
      {/* 表里每个工具只写了第一句;写给模型的完整原文收在这里,默认不展开。 */}
      {briefs !== undefined && briefs.length > 0 && (
        <Disclosure summary={`完整说明 · ${briefs.length} 个`}>
          <ToolTable briefs={briefs} />
        </Disclosure>
      )}
    </div>
  );
}
