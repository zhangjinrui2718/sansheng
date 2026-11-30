/**
 * 给一条**已有**的交付物改分类(042,2026-11-30):`deliverable_classify`
 *
 * ── 为什么需要它 ────────────────────────────────────────────────
 *
 * `board_write` **不能改已有的行**(工件不可原地改:正文一改,产出边的含义就变了)。
 * 于是当项目经理发现「这份交付物其实是工序小结、不是给甲方的成品」时,
 * 它**没有别的办法** —— 只能**重写一份** `audience: internal` 的新交付物。
 *
 * 真机现场(2026-11-30):平台叫醒它去收敛,它于是**新建了 15 份「内部留档」** ——
 * 内容与原来那 14 份几乎逐字相同。库里多出 15 行重复的证据行,读面上「内部记录」
 * 的数字也翻了倍。
 *
 * ⚠️ **「给谁看」是分类标签,不是正文** —— 改它不违反「工件不可原地改」那条原则
 * (那条原则守的是**正文与它的哈希/产出边**,不是分类)。所以这里给它一个专��写口。
 *
 * ⚠️ **它只能把 client 改成 internal,不能反过来**:
 * 「把一份内部记录升级成给甲方的成品」= 一次**交付决定**,那是甲方的权限
 * (只有甲方能说收不收)。这一侧只做**收敛**(把不该给甲方的收回去),
 * 反方向要么走重新定稿(新写一份 client 的),要么由人决定。
 */
import { Type } from "@sinclair/typebox";
import { getArtifact, isDeliverableAudience, DELIVERABLE_AUDIENCES } from "../storage/repo/artifacts.js";
import { fail, ok, readString, requireProject, type PlatformTool, type ToolResult } from "./types.js";

const deliverableClassify: PlatformTool = {
  name: "deliverable_classify",
  capability: "deliverable.publish",
  description:
    "把一条**已有**的交付物标成「内部记录」(或改回「交给甲方」)。" +
    "**发现某份交付物其实是工序小结(取证摸底 / 某一节的小结 / 返工记录)、不该进甲方的验收清单时用它** —— " +
    "不要用 board_write 重写一份(那会在黑板上多出一份重复的留档)。" +
    "内部记录仍然留在黑板上、仍然可读,只是不交付、不进验收清单、不发飞书。",
  parameters: Type.Object({
    artifactId: Type.String({ description: "要改分类的交付物 id" }),
    audience: Type.String({
      description: `新分类:${DELIVERABLE_AUDIENCES.join(" | ")}(client = 交给甲方;internal = 内部留档)`,
    }),
  }),
  run(args, ctx): ToolResult {
    const proj = requireProject(ctx, "deliverable_classify");
    if (!proj.ok) return proj.result;
    const id = readString(args, "artifactId");
    if (id === undefined) return fail("invalid_args", "缺少必填参数 artifactId");
    const audienceRaw = readString(args, "audience");
    if (audienceRaw === undefined) return fail("invalid_args", "缺少必填参数 audience");
    if (!isDeliverableAudience(audienceRaw)) {
      return fail("invalid_args", `未知分类「${audienceRaw}」。合法值:${DELIVERABLE_AUDIENCES.join(" | ")}。`, DELIVERABLE_AUDIENCES);
    }
    const a = getArtifact(ctx.db, id);
    // ⚠️ 项目隔离与 `board_read` 同一道门:别的项目的工件对调用者来说与「没有」长得一样。
    if (a === null || a.projectId !== proj.project.id) {
      return fail("not_found", `找不到属于你所在项目的交付物 ${id}(可能已被清理,或 id 属于别的项目)`);
    }
    if (a.kind !== "deliverable") {
      return fail("invalid_args", `${id} 是一条 ${a.kind},不是交付物 —— 只有交付物有「给谁看」这一说`);
    }
    if (a.audience === audienceRaw) {
      return ok(`「${a.title}」本来就是 ${audienceRaw},没有改动。`);
    }
    // ⚠️ **只允许收敛(client → internal)**:反方向是「把一份东西交给甲方」,
    // 那是甲方的权限(只有他能说收不收),模型不能替他决定。
    if (audienceRaw === "client" && a.audience === "internal") {
      return fail(
        "conflict",
        `${id} 已经标成 internal(内部留档)了,不能由你改成 client。` +
          "「把一份东西交给甲方」是甲方的权限(只有他能说收不收);" +
          "要交新的一版,请重新 board_write 一份 client 的定稿。",
        ["board_write"],
      );
    }
    ctx.db
      .prepare(`UPDATE artifacts SET audience = ? WHERE id = ?`)
      .run(audienceRaw, id);
    return ok(
      `已把「${a.title}」标成 ${audienceRaw}` +
        (audienceRaw === "internal"
          ? " —— 它仍然留在黑板上、仍然可读(证据不丢),但不再交付、不进甲方的验收清单、不进飞书。"
          : " —— 它会重新进入交付与验收的流水线。"),
      { artifactId: id, audience: audienceRaw },
    );
  },
};

export const DELIVERABLE_CLASSIFY_TOOLS: readonly PlatformTool[] = [deliverableClassify];
