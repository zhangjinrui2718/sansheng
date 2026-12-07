/**
 * 对话(一等实体,2026-12-05 · 领域模型重构批 2)—— `project_sessions` 里**归甲方与业务经理**
 * 的那几件事:列出来、新开一条、标已读、归档、找某个项目的项目对话、立项时把一条没挂项目的
 * 对话变成项目对话。
 *
 * ── 它与 `sessions.ts` 的分工 ────────────────────────────────────
 *
 * 表还是那一张(`project_sessions`,改名排在批 6),行形状与唯一的行写口 `insertSession`
 * 都在 `sessions.ts`;这里只放**对话这一层**才有的判据 —— 它们没有一个属于「某条会话的
 * 消息怎么存」。消息的写口仍然只有 `appendSessionMessage` 一处,这里不碰消息。
 *
 * ── 对话列表上的「最后一条」与「未读」数的是哪些行 ────────────────
 *
 * 只数**可能上甲方屏**的行(预筛判据 `clientSurfaceFilter`,与业务经理那条流同一个函数)。
 * 一个项目的项目对话里多数行是内部推演(执行 / 审查 / 质检的回合都写在同一条会话里);
 * 按「任意一条消息」排,项目经理一拆解这条对话就跳到列表顶上,而甲方那一侧一个字都没多。
 *
 * ⚠️ 预筛是前端 `channelOf` 的**超集**,不是它本身 —— 真正的判据仍只在前端一处
 * (`web/src/lib/data.ts`)。所以「最后一条」可能是一条前端最终没显示的行(例如行首带
 * `[未播报]` 的工作记录):这是已知的近似,方向是「多报一条」,不会把该显示的说成没有。
 *
 * ⚠️ **未读 = 比已读时刻新的、说话人不是甲方的行**(平台通知的说话人也是空,不算)。
 * `last_read_at` 为空表示一条都没看过(迁移 043 给存量对话回填了各自最新一条消息的时刻 ——
 * 升级不该把全部旧对话点成未读)。
 */
import type Database from "better-sqlite3";
import { clientSurfaceFilter, getSession, insertSession, type SessionKind, type SessionRow } from "./sessions.js";

/** `listConversations` 的原始行(列名是库里的蛇形;映射只写一处)。 */
interface RawCard {
  id: string;
  kind: string;
  project_id: string | null;
  title: string | null;
  deliverable_artifact_id: string | null;
  created_at: number;
  archived_at: number | null;
  last_read_at: number | null;
  last_message_at: number | null;
  preview: string | null;
  first_client_content: string | null;
  unread: number;
}

/** 对话列表里的一行。 */
export interface ConversationCard {
  readonly id: string;
  readonly kind: SessionKind;
  /** `null` = 没挂项目。 */
  readonly projectId: string | null;
  readonly title: string | null;
  readonly deliverableArtifactId: string | null;
  readonly createdAt: number;
  /** 非空 = 已归档(列表里收进「已归档」;记录一条不丢)。 */
  readonly archivedAt: number | null;
  /** `null` = 一条都没看过。 */
  readonly lastReadAt: number | null;
  /** 这条对话里最新一条可能上甲方屏的消息的时刻;`null` = 还没有这样的消息。 */
  readonly lastMessageAt: number | null;
  /** 那一条的正文原样(截短是读面的事;`null` 同上)。 */
  readonly preview: string | null;
  /**
   * 这条对话里**甲方说的第一句话**,原样(`null` = 甲方还没说过话)。
   * 没挂项目的对话的标题从这里来(截短是读面的事:`views.ts` 的 `conversationTitleOf`)——
   * 取「第一句」而不是「最后一句」是为了**稳定**:标题不随每一轮对话往后变。
   */
  readonly firstClientContent: string | null;
  readonly unread: number;
}

/**
 * 「甲方说的第一句话」的判据**只有这一处**(SQL 片段;`m` 是 `session_messages` 的别名):
 * 甲方的话 = 说话人为空的 `user` 行。列表那个子查询与 `firstClientMessageOf` 都拼它 ——
 * 两处各写一份谓词,「哪一句算第一句」迟早有两个答案。
 */
const CLIENT_FIRST_WORDS = "m.kind = 'user' AND m.agent_id IS NULL";

export interface ConversationListOptions {
  /** 归档的要不要列出来(缺省不带)。 */
  readonly includeArchived?: boolean;
  /** 面向甲方的待办类别 —— 由调用方从 `CLIENT_FACING_TODO_KINDS` 交进来(不在 server 侧抄一份)。 */
  readonly clientFacingTodoKinds: readonly string[];
}

/**
 * 全部对话,按「最新一条可能上甲方屏的消息」新的在前。
 *
 * ⚠️ **一条消息都没有的对话不在列表里**(`JOIN last`):一行空对话摆进历史只会让人点进去
 * 看见一片空白,还占着「最近」的位置。它仍然存在(地址直接指得到),只是不进这份列表。
 */
export function listConversations(
  db: Database.Database,
  opts: ConversationListOptions,
): ConversationCard[] {
  const surface = clientSurfaceFilter(opts.clientFacingTodoKinds);
  const rows = db
    .prepare(
      `WITH surf AS (
         SELECT m.session_id, m.created_at, m.id, m.content, m.agent_id
           FROM session_messages m
          WHERE ${surface.sql}
       ),
       last AS (
         SELECT s.session_id, s.created_at, s.content
           FROM surf s
          WHERE NOT EXISTS (
            SELECT 1 FROM surf t
             WHERE t.session_id = s.session_id
               AND (t.created_at > s.created_at OR (t.created_at = s.created_at AND t.id > s.id))
          )
       )
       SELECT s.id, s.kind, s.project_id, s.title, s.deliverable_artifact_id, s.created_at,
              s.archived_at, s.last_read_at,
              l.created_at AS last_message_at, l.content AS preview,
              (SELECT m.content FROM session_messages m
                WHERE m.session_id = s.id AND ${CLIENT_FIRST_WORDS}
                ORDER BY m.created_at, m.id LIMIT 1) AS first_client_content,
              (SELECT COUNT(*) FROM surf f
                WHERE f.session_id = s.id AND f.agent_id IS NOT NULL
                  AND f.created_at > COALESCE(s.last_read_at, -1)) AS unread
         FROM project_sessions s
         JOIN last l ON l.session_id = s.id
        WHERE (? OR s.archived_at IS NULL)
        ORDER BY l.created_at DESC, s.id DESC`,
    )
    .all(...surface.params, opts.includeArchived === true ? 1 : 0) as RawCard[];
  return rows.map((r) => ({
    id: r.id,
    // `kind` 的闭集由 schema 的 CHECK 守着(读到别的值 INSERT 就进不来);这里不再判一遍 ——
    // 单条对话的读法走 `getSession` → `toSessionRow`,那里有闭集校验。
    kind: r.kind as SessionKind,
    projectId: r.project_id,
    title: r.title,
    deliverableArtifactId: r.deliverable_artifact_id,
    createdAt: r.created_at,
    archivedAt: r.archived_at,
    lastReadAt: r.last_read_at,
    lastMessageAt: r.last_message_at,
    preview: r.preview,
    firstClientContent: r.first_client_content,
    unread: r.unread,
  }));
}

/** 新开一条没挂项目的对话。**不写消息** —— 第一句话由甲方说,写口是 `appendSessionMessage`。 */
export function createConversation(
  db: Database.Database,
  input: { id: string; createdAt: number; title?: string | null },
): SessionRow {
  insertSession(db, {
    id: input.id,
    projectId: null,
    createdAt: input.createdAt,
    // 通道对没挂项目的对话没有意义;`internal` 与原没挂项目的对话、项目对话一致(交付对话才是 `client`)。
    channel: "internal",
    kind: "open",
    title: input.title ?? null,
  });
  const row = getSession(db, input.id);
  if (row === null) throw new Error(`createConversation: 刚插进去的对话 ${input.id} 读不到`);
  return row;
}

/**
 * 标已读:已读时刻只往前走(后到的一次旧读不把它拉回去)。
 * 返回更新后的那一行;`null` = 没有这条对话。
 */
export function markConversationRead(db: Database.Database, id: string, at: number): SessionRow | null {
  const changed = db
    .prepare(
      `UPDATE project_sessions SET last_read_at = ?
        WHERE id = ? AND (last_read_at IS NULL OR last_read_at < ?)`,
    )
    .run(at, id, at).changes;
  // `changed` 不带走:`0` 有两种可能(没有这条对话 / 它本来就更新),分不开 —— 读一次才知道。
  void changed;
  return getSession(db, id);
}

/** 归档 / 取消归档。返回更新后的那一行;`null` = 没有这条对话。 */
export function setConversationArchived(
  db: Database.Database,
  id: string,
  archivedAt: number | null,
): SessionRow | null {
  // 没有这条对话时这条 UPDATE 什么也不改、也不报错 —— 所以照旧读一次来回答「有没有」。
  db.prepare(`UPDATE project_sessions SET archived_at = ? WHERE id = ?`).run(archivedAt, id);
  return getSession(db, id);
}

/**
 * 某个项目的**项目对话**(`kind='project'`);没有就 `null`(**不惰性建** —— 建是
 * `ensureMainSession` 的事,读面不凭空多出一条)。
 */
export function projectConversationOf(db: Database.Database, projectId: string): SessionRow | null {
  // 行形状与闭集校验只走 `getSession` 一处(`toSessionRow`),这里只查 id。
  const row = db
    .prepare(`SELECT id FROM project_sessions WHERE project_id = ? AND kind = 'project' LIMIT 1`)
    .get(projectId) as { id: string } | undefined;
  return row === undefined ? null : getSession(db, row.id);
}

/**
 * 立项时把一条**没挂项目的对话**变成那个项目的项目对话 —— 只改两列(`kind`、`project_id`),
 * **消息一条不搬**(批 3 的宿主在 `project_open` 之后调它,取代原来的 `adoptIntakeMessages`)。
 *
 * 三个前置条件都是**响亮失败**(抛),不静默挑一条路:
 *   · 对话存在、是 `open`、且没挂项目(挂了项目的对话立项 ⇒ 新项目走惰性建对话的老路);
 *   · 项目存在;
 *   · 那个项目还没有项目对话 —— 这一条由 schema 的部分唯一索引
 *     `idx_session_project_conversation` 拦(这里不再查一遍:两处判迟早漂)。
 *
 * ⚠️ 调用方负责丢掉这条对话的常驻会话 —— 工具面变了(没挂项目 ⇒ 挂上了项目),
 * 留着旧会话,下一句还会用旧的工具面。
 *
 * ⚠️ **对话里还没处置的排队账跟着走**(`queued_client_messages.project_id`):
 * 那张表的 `project_id` 是「这句话所在对话挂的项目」,排空器按它查
 * (`pendingQueuedClientMessages`)。不改的话,立项之前排下、还没带上的话从此
 * 谁也不读 —— 排空器按项目查不到它(它写着「没挂项目」),宿主的续跑也只认
 * 没挂项目的对话。两处在同一个事务里:对话挂上了项目、账却还写着没挂,是说不通的中间态。
 */
export function attachConversationToProject(
  db: Database.Database,
  input: { conversationId: string; projectId: string },
): SessionRow {
  const conv = getSession(db, input.conversationId);
  if (conv === null) throw new Error(`attachConversationToProject: 对话 ${input.conversationId} 不存在`);
  if (conv.kind !== "open" || conv.projectId !== null) {
    throw new Error(
      `attachConversationToProject: 对话 ${input.conversationId} 不是一条没挂项目的对话` +
        `(kind=${conv.kind}, project=${String(conv.projectId)})—— 只改没挂项目的对话`,
    );
  }
  db.transaction(() => {
    db.prepare(`UPDATE project_sessions SET kind = 'project', project_id = ? WHERE id = ?`)
      .run(input.projectId, input.conversationId);
    db.prepare(
      `UPDATE queued_client_messages SET project_id = ?
        WHERE session_id = ? AND project_id IS NULL`,
    ).run(input.projectId, input.conversationId);
  })();
  const row = getSession(db, input.conversationId);
  if (row === null) throw new Error(`attachConversationToProject: 改完之后读不到对话 ${input.conversationId}`);
  return row;
}

/**
 * 这条对话里**甲方说的第一句话**(原样;没有 ⇒ `null`)。
 *
 * 单条读面用它(`views.ts` 的 `conversationMessagesOf` 给页头拼标题):页头的名字
 * 不该依赖「这一条恰好在列表里」—— 一条消息都还没有的交付对话不进列表,页头照样
 * 该叫它交付物的名字。谓词与列表那个子查询同一个常量(`CLIENT_FIRST_WORDS`)。
 */
export function firstClientMessageOf(db: Database.Database, conversationId: string): string | null {
  const row = db
    .prepare(
      `SELECT m.content FROM session_messages m
        WHERE m.session_id = ? AND ${CLIENT_FIRST_WORDS}
        ORDER BY m.created_at, m.id LIMIT 1`,
    )
    .get(conversationId) as { content: string } | undefined;
  return row === undefined ? null : row.content;
}
