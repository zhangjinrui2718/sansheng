/**
 * 对话历史工具(领域模型重构批 5,2026-12-06):`conversation_list` / `conversation_read`
 * (能力 `conversation.read`,只给业务经理)
 *
 * ── 为什么需要它 ────────────────────────────────────────────────
 *
 * 对话归业务经理(批 2 / 批 3:对话是一等实体,挂的项目可空)。可是在这之前
 * **它自己翻不到自己的历史**:界面左栏有对话列表,而模型的每条会话只记得自己那一条 ——
 * 甲方新开一条对话说「接着上次那个」,它对「上次」一无所知,只能从零问起。
 * 界面上有历史、模型的记忆里没有,那是同一件事的两半只做了一半。
 *
 * ── 三条纪律 ────────────────────────────────────────────────────
 *
 *   · **列表与正文分开**(与 knowledge / blackboard 同一条粒度纪律):先看有过哪些对话,
 *     再决定读哪一条 —— 列表不该连带把全部正文吃进提示词。
 *   · **读的是「甲方屏上看得到」的那些行**:先用与前端那条流、HTTP 读面
 *     `GET /api/conversations/:id/messages` **同一个预筛**(`repo/sessions.ts` 的 `clientSurfaceFilter`)
 *     取窗口,再逐行过 {@link isExchangeRow} —— 一个项目的项目对话里多数行是组织内部的推演,
 *     不是它与甲方的来回;过程行(`tool` / `thinking`)与行首 `[未播报]` 的工作记录也不算。
 *     ⚠️ 方向是「界面上给甲方看的一条不少」:比界面多给,模型就会把内部记录读成它说过的话。
 *   · **不拼标题**:页头的标题只有服务端视图层一处(`transport/views.ts` 的
 *     `conversationTitleOf`,前端不拼)。工具层 import 视图层是反向依赖,而在这里再写一份
 *     「第一句话的前 24 个字」就是第二份定义 —— 所以这里如实给出它要的原料
 *     (服务端给的标题 / 项目名 / 甲方第一句的开头),不冒充页头的那个名字。
 *
 * 这两个工具**不需要项目**(`ctx.project` 可空):它们读的是对话,不是某个项目里的东西。
 * 挂了项目的对话按 `projectId` 参数筛。
 */
import { Type } from "@sinclair/typebox";
// ⚠️ **值**导入 ⇒ 相对路径,不是 `@shared/*`(别名只在编译期解析,发到 dist 的 JS 里 Node 认不出)。
// 哨兵:`tests/platform/runtime-imports.test.ts`。
import { CLIENT_FACING_TODO_KINDS } from "../../../shared/types/platform.js";
import { ROLE_SPECS } from "../identity/role.js";
import { getAgent } from "../storage/repo/agents.js";
import { firstClientMessageOf, listConversations, type ConversationCard } from "../storage/repo/conversations.js";
import { getProjectRow } from "../storage/repo/projects.js";
import { getSession, listBmStreamRows, type SessionMessageRow } from "../storage/repo/sessions.js";
import {
  fail, ok, readNumber, readString, requireString,
  type PlatformTool, type ToolResult,
} from "./types.js";

const LIST_LIMIT_DEFAULT = 20;
const LIST_LIMIT_MAX = 50;
const READ_LIMIT_DEFAULT = 20;
const READ_LIMIT_MAX = 50;
/** 单条消息在这个工具里的上限:它是帮你记起「谈过什么」的,不是替你读长文档的。 */
const MESSAGE_CHARS_MAX = 1500;
const PREVIEW_CHARS = 80;
const FIRST_WORDS_CHARS = 24;

/** 三种对话的名字 —— 与界面 / AGENTS.md 同一套说法(「没挂项目的对话 / 项目对话 / 交付对话」)。 */
const KIND_NAME: Readonly<Record<ConversationCard["kind"], string>> = {
  open: "没挂项目的对话",
  project: "项目对话",
  delivery: "交付对话",
};

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(Math.max(Math.trunc(n), lo), hi);
}

/** `12-06 17:44`(本机时区)—— 只为让模型分得出先后与远近,不做别的判断。 */
function clock(ms: number): string {
  const d = new Date(ms);
  const p = (n: number): string => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function clip(text: string, max: number): string {
  const flat = text.trim();
  return flat.length > max ? `${flat.slice(0, max)}…(截断,共 ${text.length} 字)` : flat;
}

/** 说话的人:甲方 / 你 / 平台通知 / 组织里的别人(说得出是谁就说)。 */
function speakerOf(db: Parameters<typeof getAgent>[0], m: SessionMessageRow, me: string): string {
  if (m.agentId === null) return m.kind === "user" ? "甲方" : "平台通知";
  if (m.agentId === me) return "你";
  const who = getAgent(db, m.agentId);
  return who === null ? "组织里的一位(已不在组织表里)" : `${who.displayName}(${who.role})`;
}

/** 这个说话人是不是面向甲方的角色(今天只有业务经理)。查不到 ⇒ false(fail-closed)。 */
function facesClient(db: Parameters<typeof getAgent>[0]): (agentId: string) => boolean {
  return (agentId) => {
    const who = getAgent(db, agentId);
    return who !== null && ROLE_SPECS[who.role]?.clientFacing === true;
  };
}

/** `isExchangeRow` 用到的那几列(与 `SessionMessageRow` 兼容;单独列出来是为了判据能脱离库被测)。 */
export interface ExchangeRow {
  readonly kind: string;
  readonly agentId: string | null;
  readonly content: string;
  readonly originSource: string | null;
  readonly triggerKind: string | null;
  readonly todoKind: string | null;
}

/** 「说给对方听的话」只有这三类;`thinking` / `tool` 是过程,不是对话。 */
const EXCHANGE_KINDS: ReadonlySet<string> = new Set(["user", "assistant", "system"]);

/** 与前端 `lib/data.ts` 的 `WORK_LOG_LINE` 同一个字面量:行首 `[未播报]` = 这一回合自己声明了没对甲方说。 */
const WORK_LOG_LINE = /^[ \t]*\[未播报\]/;

/**
 * 这一行算不算「你和甲方的来回」—— `conversation_read` 的行级判据(**纯函数**)。
 *
 * 与前端 `channelOf`(判据只有一处,在那里)是**同一个方向**:界面上甲方看得到的行这里都有;
 * 界面上不给他看的,这里也不给模型看 —— 否则它会把内部的工作记录读成「我当初跟甲方说过的话」。
 * 具体三类不算:
 *   · `thinking` / `tool` 行(预筛放它们过,是因为「甲方触发的回合」整轮都在预筛的范围内);
 *   · 行首 `[未播报]` 的正文(它自己说了没播);
 *   · 内部待办叫醒的回合(`todo_kind` 不在面向甲方那个闭合集里,或说话人不面向甲方)。
 * 019 之前没有封套的存量行:前端走「说话人是不是面向甲方」那一跳,这里同一条。
 */
export function isExchangeRow(
  row: ExchangeRow,
  speakerFacesClient: (agentId: string) => boolean,
  clientFacingTodoKinds: readonly string[],
): boolean {
  if (!EXCHANGE_KINDS.has(row.kind)) return false;
  if (row.kind === "user" || row.kind === "system") return true;
  if (row.agentId === null) return true;
  if (WORK_LOG_LINE.test(row.content)) return false;
  if (row.originSource === "broadcast") return true;
  if (row.originSource === "turn") {
    if (row.triggerKind === "user") return true;
    if (row.triggerKind === "todo") {
      return row.todoKind !== null && clientFacingTodoKinds.includes(row.todoKind)
        && speakerFacesClient(row.agentId);
    }
    return false;
  }
  return speakerFacesClient(row.agentId);
}

const conversationList: PlatformTool = {
  name: "conversation_list",
  capability: "conversation.read",
  description:
    "列出你与甲方的对话:每条的 id、是哪一种(没挂项目的 / 某个项目的项目对话 / 一场交付)、挂的项目、" +
    "最后一句的时间和开头。**新开一条对话、或者甲方提起「上次说的那件事」的时候先用它** —— " +
    "你自己翻得到以前谈过什么,不必每次从零问起。要看某一条的来回用 `conversation_read`。",
  parameters: Type.Object({
    projectId: Type.Optional(Type.String({
      description: "只列挂在这个项目上的对话;缺省 = 全部。项目 id 用 project_list 查",
    })),
    limit: Type.Optional(Type.Number({
      description: `最多列几条(按最后一句的时间,新的在前;缺省 ${LIST_LIMIT_DEFAULT},最多 ${LIST_LIMIT_MAX})`,
    })),
    includeArchived: Type.Optional(Type.Boolean({
      description: "甲方归档过的对话也列出来;缺省不列",
    })),
  }),
  run(args, ctx): ToolResult {
    const wantProject = readString(args, "projectId");
    if (wantProject !== undefined && getProjectRow(ctx.db, wantProject) === null) {
      return fail("not_found", `找不到项目 ${wantProject} —— 项目 id 用 project_list 查`);
    }
    const limit = clamp(readNumber(args, "limit") ?? LIST_LIMIT_DEFAULT, 1, LIST_LIMIT_MAX);
    const rows = listConversations(ctx.db, {
      includeArchived: args["includeArchived"] === true,
      clientFacingTodoKinds: [...CLIENT_FACING_TODO_KINDS],
    })
      .filter((c) => wantProject === undefined || c.projectId === wantProject)
      .slice(0, limit);

    if (rows.length === 0) {
      return ok(wantProject === undefined
        ? "还没有任何有来往的对话。"
        : `挂在项目 ${wantProject} 上的对话一条都没有(或者都已经归档)。`);
    }

    const projectName = new Map<string, string | null>();
    const lines = rows.map((c) => {
      const parts = [`- \`${c.id}\`${c.title !== null ? `「${c.title}」` : ""} · ${KIND_NAME[c.kind]}`];
      if (c.projectId !== null) {
        if (!projectName.has(c.projectId)) {
          projectName.set(c.projectId, getProjectRow(ctx.db, c.projectId)?.name ?? null);
        }
        const name = projectName.get(c.projectId);
        parts.push(`    项目:${name !== null && name !== undefined ? `「${name}」` : "(读不到名字)"}(\`${c.projectId}\`)`);
      }
      if (c.title === null && c.firstClientContent !== null) {
        parts.push(`    开头:${clip(c.firstClientContent, FIRST_WORDS_CHARS)}`);
      }
      if (c.archivedAt !== null) parts.push("    (已归档)");
      if (c.lastMessageAt !== null && c.preview !== null) {
        parts.push(`    最后一句 ${clock(c.lastMessageAt)}:${clip(c.preview, PREVIEW_CHARS)}`);
      }
      return parts.join("\n");
    });
    return ok(
      `${rows.length} 条对话(新的在前):\n${lines.join("\n")}\n\n` +
        "要看哪一条的来回,用 `conversation_read`(带它的 id)。",
    );
  },
};

const conversationRead: PlatformTool = {
  name: "conversation_read",
  capability: "conversation.read",
  description:
    "读一条对话的来回(甲方说的、你说的、平台通知;**组织内部的推演不在里面**)。取的是最新的那几条;" +
    "还有更早的,返回里会给出 `beforeAt` / `beforeId`,原样带上再取一次。单条消息过长会截断。" +
    "先谈了什么、甲方拍过什么板,查这里。",
  parameters: Type.Object({
    conversationId: Type.String({ description: "对话 id(conversation_list 给的)" }),
    limit: Type.Optional(Type.Number({
      description: `最多取几条(缺省 ${READ_LIMIT_DEFAULT},最多 ${READ_LIMIT_MAX})`,
    })),
    beforeAt: Type.Optional(Type.Number({
      description: "翻更早的一页:上一次返回的 beforeAt(毫秒时间戳),与 beforeId 成对",
    })),
    beforeId: Type.Optional(Type.String({
      description: "翻更早的一页:上一次返回的 beforeId,与 beforeAt 成对",
    })),
  }),
  run(args, ctx): ToolResult {
    const id = requireString(args, "conversationId");
    if (!id.ok) return id.result;
    const conv = getSession(ctx.db, id.value);
    if (conv === null) return fail("not_found", `找不到对话 ${id.value} —— 有哪些对话用 conversation_list 查`);

    // 游标两半必须成对(与 HTTP 读面同一条纪律):只给一半不是一个有效的坐标 ⇒ 参数错,不猜另一半。
    const beforeAt = readNumber(args, "beforeAt") ?? null;
    const beforeId = readString(args, "beforeId") ?? null;
    if ((beforeAt === null) !== (beforeId === null)) {
      return fail("invalid_args", "beforeAt 与 beforeId 必须成对给(上一次返回里原样带回)", ["beforeAt + beforeId 一起给", "两个都不给(从最新的取起)"]);
    }

    const wanted = clamp(readNumber(args, "limit") ?? READ_LIMIT_DEFAULT, 1, READ_LIMIT_MAX);
    const picked: SessionMessageRow[] = [];
    let hasMore = false;
    // 预筛(`listBmStreamRows` 的 `clientSurfaceFilter`)是**超集**:一个项目对话里多数行是组织内部的推演。
    // 所以按预筛翻页、逐行再过 {@link isExchangeRow},攒够 `wanted` 条**来回**为止 ——
    // 只取预筛的头一页再滤,会让「最新 20 条」在一个忙碌的项目对话里只剩两三句,甚至一句不剩
    // (那时说「这条对话里还没有能给你看的来回」是一句假话)。
    let cursorAt = beforeAt;
    let cursorId = beforeId;
    for (;;) {
      const page = listBmStreamRows(ctx.db, {
        projectId: null,
        sessionId: conv.id,
        limit: READ_LIMIT_MAX,
        beforeAt: cursorAt,
        beforeId: cursorId,
        afterAt: null,
        afterId: null,
        clientFacingTodoKinds: [...CLIENT_FACING_TODO_KINDS],
      });
      for (const r of page.rows) {
        if (isExchangeRow(r.message, facesClient(ctx.db), [...CLIENT_FACING_TODO_KINDS])) picked.push(r.message);
      }
      if (picked.length > wanted || !page.more) {
        hasMore = picked.length > wanted || page.more;
        break;
      }
      const oldest = page.rows[0]?.message;
      // `more` 为真却一行都没有:读面自相矛盾,如实收尾(不空转)。
      if (oldest === undefined) {
        hasMore = false;
        break;
      }
      cursorAt = oldest.createdAt;
      cursorId = oldest.id;
    }
    // 累计的顺序是「新的一页先取、页内升序」,不是时间序:先排成升序,再取**最新的**那几条
    // (切片自检抓到过:不排就从最旧的那头切,返回「最旧两条」却写着「还有更早的」)。
    picked.sort(
      (a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
    const rows = picked.slice(Math.max(0, picked.length - wanted));

    const project = conv.projectId === null ? null : getProjectRow(ctx.db, conv.projectId);
    const head = [
      `# 对话 \`${conv.id}\` · ${KIND_NAME[conv.kind]}` +
        (conv.projectId === null
          ? " · 没挂项目"
          : ` · 项目:${project !== null ? `「${project.name}」` : "(读不到名字)"}(\`${conv.projectId}\`)`) +
        (conv.archivedAt === null ? "" : " · 已归档"),
    ];
    if (rows.length === 0) {
      return ok(
        `${head.join("\n")}\n\n${beforeAt === null ? "这条对话里还没有能给你看的来回。" : "没有更早的了 —— 这条对话你从头看到尾了。"}`,
      );
    }
    const body = rows.map(
      (r) => `[${clock(r.createdAt)}] ${speakerOf(ctx.db, r, ctx.agent.id)}:${clip(r.content, MESSAGE_CHARS_MAX)}`,
    );
    const first = rows[0]!;
    const tail = hasMore
      ? `\n\n还有更早的:再取一次,带上 beforeAt=${first.createdAt} beforeId=${first.id}`
      : "\n\n(到头了:更早的没有了)";
    return ok(`${head.join("\n")}\n\n${body.join("\n")}${tail}`);
  },
};

export const CONVERSATION_TOOLS: readonly PlatformTool[] = [conversationList, conversationRead];
