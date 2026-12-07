/**
 * 跨边界哨兵:服务端的预筛**不许**比前端那份通道判据更严(2026-12-05 · 批 1.2;
 * 2026-12-06 领域模型重构批 4 起窗口 = **单条对话**)
 *
 * ── 为什么必须是「跨边界对照」─────────────────────────────────────
 *
 * 业务经理页读的那份消息窗口在服务端先筛一遍(`repo/sessions.ts` 的 `listBmStreamRows`,
 * 读面 `transport/views.ts` 的 `conversationMessagesOf`):
 * 内部待办叫醒的回合不进窗口 —— 不然窗口几乎全是内部推演。而「这一轮上不上得了
 * 甲方通道」的**判据只有一处**:前端的 `channelOf`(`web/src/lib/data.ts`)。
 * 两处分处两个编译单元,没有任何类型系统能保证它们一致。
 *
 * 于是这里钉的是那条**单向**的包含关系(预筛是超集):
 *
 *     服务端没交出来的行 ⇒ 前端那份判据对它**必须**也判 `internal`
 *
 * 反过来不要求(也不该要求):预筛交出来的行里仍有前端会滤掉的(工作记录、
 * 非面向甲方角色的待办回合……)—— 那正是「判据只有一处、读面只是切窗口」的意思。
 *
 * ⚠️ 这条一旦红,说明有人改了两份定义里的**一份**:要么前端新增了一类会上屏的
 * 待办而预筛没跟上(那一类消息**静默消失**在窗口外),要么预筛多排除了一类。
 * 两个方向的修法都是回到 `CLIENT_FACING_TODO_KINDS` 那一处真相。
 *
 * 夹具是**全组合矩阵**(说话人 × 消息种类 × 封套 × 待办类别 × 正文形态 × 会话),
 * 并自检「两边都真的有行」—— 一个空矩阵过不了。
 *
 * ⚠️ 矩阵**故意包含现实中写不出来的形状**(说话人为空、种类却是 assistant /
 * thinking / tool):库里没有 CHECK 拦它,而「预筛是超集」这条性质不该押在一个
 * 没有机器保证的约定上。这份哨兵第一次跑就是在这 60 行上红的 —— 预筛漏了
 * 「说话人为空 ⇒ 前端无条件判甲方通道」那一步。
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import type { TriggerTodoKind } from "@shared/types/platform";
import { openPlatformMemoryDb } from "../../src/platform/storage/index.js";
import { insertAgent } from "../../src/platform/storage/repo/agents.js";
import { insertProject, addMember } from "../../src/platform/storage/repo/projects.js";
import { appendSessionMessage, insertSession, toSessionMessageRow } from "../../src/platform/storage/repo/sessions.js";
import {
  conversationMessagesOf, messageOriginOf, toMessageView,
} from "../../src/platform/transport/views.js";
import { channelContextOf, channelOf } from "@/lib/data";
import type { Turn } from "@/stores/conversations";

let db: ReturnType<typeof openPlatformMemoryDb>;
const T = 1_700_000_000_000;
const S_PROJECT = "s_main";
const S_INTAKE = "s_intake";

beforeEach(() => {
  db = openPlatformMemoryDb();
  insertAgent(db, { id: "bm", role: "business_manager", specialization: null, displayName: "业务经理", createdAt: 1 });
  insertAgent(db, { id: "cw", role: "coding_worker", specialization: null, displayName: "工程师", createdAt: 1 });
  insertProject(db, { id: "p1", name: "甲项目", client: "甲方", goal: "g", acceptanceCriteria: [], status: "active", createdAt: 1 });
  addMember(db, "p1", "bm", 1);
  addMember(db, "p1", "cw", 1);
  insertSession(db, { id: S_PROJECT, projectId: "p1", createdAt: T, kind: "project" });
  insertSession(db, { id: S_INTAKE, projectId: null, createdAt: T, kind: "open" });
});
afterEach(() => db.close());

type Kind = "user" | "assistant" | "thinking" | "tool" | "system";
type Envelope = {
  originSource: "turn" | "broadcast" | null;
  triggerKind: "user" | "todo" | null;
  todoKind: TriggerTodoKind | null;
};

/** 写口接受的三类封套(第四类 `(null, +trigger)` 不合法,不列)。 */
const ENVELOPES: readonly Envelope[] = [
  { originSource: null, triggerKind: null, todoKind: null },
  { originSource: "broadcast", triggerKind: null, todoKind: null },
  { originSource: "turn", triggerKind: "user", todoKind: null },
  { originSource: "turn", triggerKind: "todo", todoKind: null },
  { originSource: "turn", triggerKind: "todo", todoKind: "handover" },
  { originSource: "turn", triggerKind: "todo", todoKind: "report_downstream" },
  { originSource: "turn", triggerKind: "todo", todoKind: "resume_client" },
  { originSource: "turn", triggerKind: "todo", todoKind: "answer_client_message" },
  { originSource: "turn", triggerKind: "todo", todoKind: "execute_work" },
  { originSource: "turn", triggerKind: "todo", todoKind: "review_work" },
  { originSource: "turn", triggerKind: "todo", todoKind: "rework" },
  { originSource: "turn", triggerKind: "todo", todoKind: "decompose_project" },
];

/** `toSessionMessageRow` 收的原始行(那个类型没有导出 —— 从函数签名上取,不另写一份)。 */
type RawMessage = Parameters<typeof toSessionMessageRow>[0];

function seedMatrix(): string[] {
  const ids: string[] = [];
  let n = 0;
  for (const sessionId of [S_PROJECT, S_INTAKE]) {
    for (const agentId of ["bm", "cw", null] as const) {
      for (const kind of ["user", "assistant", "thinking", "tool", "system"] as Kind[]) {
        for (const env of ENVELOPES) {
          for (const workLog of [false, true]) {
            const id = `m${String(n++).padStart(4, "0")}`;
            appendSessionMessage(db, {
              id, sessionId, agentId, kind,
              content: workLog ? "[未播报] 内部工作记录" : "一段正文",
              createdAt: T + n,
              originSource: env.originSource,
              triggerKind: env.triggerKind,
              todoKind: env.todoKind,
            });
            ids.push(id);
          }
        }
      }
    }
  }
  return ids;
}

/** 一条对话里预筛交出来的**全部**行(按游标翻到头 —— 矩阵比一页大,不许只看最新一页)。 */
function allIncluded(conversationId: string): string[] {
  const out: string[] = [];
  let before: { beforeAt: number; beforeId: string } | undefined;
  for (let guard = 0; guard < 50; guard++) {
    const page = conversationMessagesOf(db, conversationId, { limit: 500, ...(before ?? {}) });
    if (page === null) throw new Error(`夹具里的对话不存在:${conversationId}`);
    out.push(...page.messages.map((m) => m.id));
    if (!page.more || page.messages.length === 0) return out;
    const first = page.messages[0]!;
    before = { beforeAt: first.createdAt, beforeId: first.id };
  }
  throw new Error("翻页没有尽头(游标不动)");
}

describe("服务端预筛 ⊆ 前端通道判据(单条对话的消息窗口)", () => {
  it("★ 服务端没交出来的每一行,前端 channelOf 对它也必须判 internal", () => {
    const all = seedMatrix();
    // 窗口按对话切:两条对话(项目对话 / 没挂项目的对话)各读各的,合起来才是「服务端交出来的全部」
    const included = new Set([...allIncluded(S_PROJECT), ...allIncluded(S_INTAKE)]);
    const raws = db
      .prepare(`SELECT * FROM session_messages ORDER BY created_at, id`)
      .all() as RawMessage[];
    expect(raws, "矩阵真的落了库").toHaveLength(all.length);

    /** 最宽松的那份上下文:说话人就是面向甲方的角色、能力面已就绪。 */
    const projectCtx = channelContextOf({
      agents: [
        { id: "bm", role: "business_manager" },
        { id: "cw", role: "coding_worker" },
      ],
      roles: [{ role: "business_manager", clientFacing: true }],
      ready: true,
      intake: false,
    });
    const intakeCtx = channelContextOf({
      agents: [], roles: [], ready: true, intake: true,
    });

    const leaks: string[] = [];
    let excluded = 0;
    for (const raw of raws) {
      const row = toSessionMessageRow(raw);
      const projectId = raw.session_id === S_INTAKE ? null : "p1";
      if (included.has(row.id)) continue;
      excluded += 1;
      const view = toMessageView(row, (id) => id, projectId);
      const turn: Turn = {
        id: view.id, projectId, sessionId: view.sessionId,
        role: view.kind === "user" ? "user" : view.kind === "system" ? "system" : "assistant",
        blocks: [{ kind: "text", text: view.content }],
        startedAt: view.createdAt, endedAt: view.createdAt, isStreaming: false,
        agentId: view.agentId,
        origin: messageOriginOf(row),
      };
      // 没挂项目的对话里的行走没挂项目那份上下文(回退判据按「这条会话有没有项目」分)
      if (channelOf(turn, projectId === null ? intakeCtx : projectCtx) !== "internal") {
        leaks.push(
          `${row.id}(kind=${row.kind} agent=${String(row.agentId)} origin=${String(row.originSource)} ` +
            `trigger=${String(row.triggerKind)} todo=${String(row.todoKind)})`,
        );
      }
    }

    // 自检:两边都真的有行 —— 一个「全被排除」或「全被交出」的矩阵什么都证明不了
    expect(excluded, "被预筛排除的行").toBeGreaterThan(50);
    expect(included.size, "预筛交出来的行").toBeGreaterThan(50);

    expect(leaks, "预筛比前端判据更严 —— 这些行上得了甲方通道,却进不了窗口").toEqual([]);
  });

  it("预筛交出来的是超集,不是恰好相等:面向甲方的待办回合交出来了,前端仍按说话人 / 工作记录滤", () => {
    // 工程师的「交付那一轮」:待办类别在闭合集里 ⇒ 预筛交出来;但说话人不是面向甲方的角色 ⇒ 前端判内部
    appendSessionMessage(db, {
      id: "cw_handover", sessionId: S_PROJECT, agentId: "cw", kind: "assistant",
      content: "交付说明", createdAt: T + 1,
      originSource: "turn", triggerKind: "todo", todoKind: "handover",
    });
    // 面向甲方角色的「交付那一轮」但行首是工作记录 ⇒ 交出来;前端判内部
    appendSessionMessage(db, {
      id: "bm_worklog", sessionId: S_PROJECT, agentId: "bm", kind: "assistant",
      content: "[未播报] 判断过,不值得打扰", createdAt: T + 2,
      originSource: "turn", triggerKind: "todo", todoKind: "handover",
    });
    const included = conversationMessagesOf(db, S_PROJECT)!.messages.map((m) => m.id);
    expect(included).toEqual(["cw_handover", "bm_worklog"]);
    // 窗口按对话切:这两行只在项目对话的窗口里,别的对话读不到它们
    expect(conversationMessagesOf(db, S_INTAKE)!.messages).toEqual([]);

    const ctx = channelContextOf({
      agents: [{ id: "bm", role: "business_manager" }, { id: "cw", role: "coding_worker" }],
      roles: [{ role: "business_manager", clientFacing: true }],
      ready: true, intake: false,
    });
    const turnOf = (id: string): Turn => {
      const raw = db.prepare(`SELECT * FROM session_messages WHERE id = ?`).get(id) as RawMessage;
      const row = toSessionMessageRow(raw);
      return {
        id, projectId: "p1", sessionId: S_PROJECT, role: "assistant",
        blocks: [{ kind: "text", text: row.content }],
        startedAt: row.createdAt, endedAt: row.createdAt, isStreaming: false,
        agentId: row.agentId, origin: messageOriginOf(row),
      };
    };
    expect(channelOf(turnOf("cw_handover"), ctx), "说话人不面向甲方").toBe("internal");
    expect(channelOf(turnOf("bm_worklog"), ctx), "行首是工作记录").toBe("internal");
  });
});
