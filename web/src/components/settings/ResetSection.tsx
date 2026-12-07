/**
 * 「重置」(2026-12-07,企业级打磨 P4 从设置页底部的「危险区」搬来)—— 清空数据,保留配置。
 *
 * 位置:设置页「通用」那一段的**最末尾**,与「保存」那条浮条不在一处 ——
 * 此前它紧挨在保存按钮下面(保存 ▸ 危险区 ▸ 重置),一个常点的按钮底下就是一个不可逆的按钮。
 *
 * ⚠️ **这里的文案必须与实现对齐**(2026-10-05 改过一次,此前是夸大的)。
 * 实现只有两步(`src/platform/host/serve.ts` 的 `reset`):
 *   ① 丢掉进程里的常驻会话;② 一个事务删掉 `PLATFORM_DATA_TABLES` 里那些表的行
 *   (`src/platform/host/reset.ts`:项目及其下属各表、对话与消息、记忆、知识语料、组织、职责、
 *   经验库、用量与轨迹记录)。
 * **不碰任何文件**:settings.json、密钥环、提示词单元与备份、日志、数据库文件本身、工作目录;
 * `schema_version` 也不清(重置数据 ≠ 回退 schema)。
 * 旧文案声称会删「配置 / API key」(按钮 tooltip 更声称删「数据库、密钥环、设置与
 * Pi 会话目录」)—— 两处都与实现对不上,而方向是**让人以为破坏更大**:想清干净的人
 * 会以为 key 也没了,想保留 key 的人会不敢点。危险操作上的文案不许夸大。
 *
 * ⚠️ confirm 只留一句核心;完整清单在页面上那个默认折叠的 Disclosure 里
 * (点按钮之前能查,不必把几行字顶在一个弹窗里)。
 */
import { useState, type ReactNode } from "react";
import { Help } from "@/components/ui/Help";
import { Disclosure, RedInline } from "@/components/ui/primitives";
import { resetData } from "@/lib/api";
import { invalidateHarnessCache } from "@/lib/data";

export function ResetSection(): ReactNode {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<null | "ok" | "err">(null);
  const [info, setInfo] = useState<string>("");

  async function onReset(): Promise<void> {
    if (busy) return;
    // ⚠️ 这一句必须与实现对齐(见文件头)。清掉的东西找不回来 —— 这一句要让人看清。
    const ok = window.confirm("确认重置?所有项目、对话和记忆都会被清空,找不回来。");
    if (!ok) return;
    setDone(null);
    setInfo("");
    setBusy(true);
    try {
      // 经 lib/api.ts 的 resetData() —— 页面不许散落裸 fetch(项目纪律)。
      // ⚠️ 该端点不在平台冻结契约的接口面里,见 api.ts 里的说明。
      const data = await resetData();
      setDone("ok");
      setInfo(`已清空 ${data.cleared.length} 张表,页面马上刷新。`);
      // ⚠️ **这句提示以前是假的** —— 它说「页面即将刷新」,而这里**没有**任何
      // 刷新调用(全文件 `location.reload` 零命中)。后果不是「少了一次刷新」而已:
      // 重置把库里清空了,而这个标签页还攥着重置**之前**拉到的数据 —— 项目列表、
      // 会话、`GET /api/harness`(它有一份标签页级的模块缓存)全是旧的,而它们
      // **看起来完全正常**。真机上已经踩到过它的一个具体形态:成员页显示
      // 「实得工具 0 个」,而那一刻组织还没播种(2026-10-05)。
      // ⇒ 文案承诺了刷新,那就真的刷新。留 900ms 让上面那行结果看得见。
      invalidateHarnessCache();
      window.setTimeout(() => window.location.reload(), 900);
    } catch (err) {
      setDone("err");
      setInfo(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      className="sansheng-card-elevated"
      style={{ padding: 16, marginTop: 24, borderColor: "var(--danger)", flex: "0 0 auto" }}
      data-role="reset-section"
    >
      <h2 className="ss-section" style={{ color: "var(--danger)", marginBottom: 6 }}>
        重置 <Help id="settings.reset" />
      </h2>
      <p className="ss-note" style={{ color: "var(--text-2)" }}>
        清空所有项目、对话和记忆;设置、密钥与角色的配置保留。
      </p>
      <div style={{ margin: "8px 0 10px" }}>
        <Disclosure summary="具体清什么、留什么">
          <div style={{ color: "var(--text-2)", lineHeight: 1.7 }}>
            <div>清空:所有项目(连同工作项、工件、交付物与记录)、对话与消息、记忆、知识语料、职责、角色攒下的经验、用量记录。</div>
            <div>保留:设置与密钥、角色的配置与备份、日志,以及磁盘上的文件(工作目录、角色自己的仓库)。</div>
            <div>重置后组织会自动重建,不用重启服务。</div>
          </div>
        </Disclosure>
      </div>
      <button
        type="button"
        onClick={() => void onReset()}
        disabled={busy}
        className="sansheng-button"
        style={{ color: "var(--danger)", borderColor: "var(--danger)" }}
        data-role="reset-button"
      >
        {busy ? "重置中…" : "重置"}
      </button>
      {done === "ok" && (
        <span className="ss-note" style={{ marginLeft: 10, color: "var(--ok)" }}>
          ✓ {info}
        </span>
      )}
      {done === "err" && (
        <RedInline className="ss-note" style={{ marginTop: 8 }}>
          没重置成:{info}
        </RedInline>
      )}
    </section>
  );
}
