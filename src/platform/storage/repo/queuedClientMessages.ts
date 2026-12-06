/**
 * 忙时排队仓储(`queued_client_messages`,migration 036)
 *
 * ── 它记的是什么 ────────────────────────────────────────────────
 *
 * 甲方在业务经理正跑回合时说的话:**消息正文**落在 `session_messages`(它
 * 本来就是一条会话消息,对话页要显示),本表只记「哪一条还没被带上」——
 * `consumed_at IS NULL` 就是排空器 `answer_client_message` 待办的判据。
 *
 * ── 三条纪律(照抄 `repo/clientQuestions.ts` / `repo/usage.ts`)────
 *
 *   ① 消费是 **at-least-once**:回合成功结束才写 `consumed_at`,失败/被中断
 *      就下次重来 —— 宁可多说一次,不能静默丢甲方一句话;
 *   ② **规则的事实只带 id 与时间戳**:`dispatcher.ts` 的 `RuleFacts` 不读正文
 *      (§2.11.3);正文只在 `renderTask` 渲染任务时按 id 取;
 *   ③ 不在这里拼给人看的名字。
 *
 * ── 2026-12-05(批 3):账归**对话**,项目只是它此刻的归属 ─────────────
 *
 * 对话挂了项目 ⇒ 账由排空器那条规则读(`pendingQueuedClientMessages`,按项目);
 * 没挂项目 ⇒ 排空器查不到它,由宿主自己续跑(`host/serve.ts` 的
 * `continueOpenConversation`),「叫了几次还没带上」记在 `attempts`(migration 044)——
 * 项目里那份预算在 `dispatch_attempts`(013,必须挂项目),两边**同一条定性**:限流,不是判据。
 */
import type Database from "better-sqlite3";

/** `queued_client_messages` 的一行(账,不含正文)。 */
export interface QueuedClientMessageRow {
  id: string;
  /**
   * 这条账挂在哪个项目;`null` = 那句话说在一条**没挂项目的对话**里(migration 043)。
   * 待办判据按 `session_id` 分组,项目只是它的归属 —— 不再是「这条账存在的前提」。
   * 对话后来挂上了项目(立项),账的归属跟着改(`repo/conversations.ts` 的
   * `attachConversationToProject`),所以它恒等于那条对话此刻挂的项目。
   */
  projectId: string | null;
  /** 排队的那句话落在哪条对话上(回合将跑在这条对话)。 */
  sessionId: string;
  /** 那条 user 消息(`session_messages.id`);正文在那里。 */
  messageId: string;
  createdAt: number;
  /** null = 还没被业务经理看到。 */
  consumedAt: number | null;
  /**
   * **没挂项目的对话专用**(migration 044):这句话被带着跑过几轮、还没带上。
   * 项目里的账不看它(那边是 `dispatch_attempts`);甲方亲自开口的那一轮也不看它。
   */
  attempts: number;
}

interface RawQueued {
  id: string;
  project_id: string | null;
  session_id: string;
  message_id: string;
  created_at: number;
  consumed_at: number | null;
  attempts: number;
}

function toRow(raw: RawQueued): QueuedClientMessageRow {
  return {
    id: raw.id,
    projectId: raw.project_id,
    sessionId: raw.session_id,
    messageId: raw.message_id,
    createdAt: raw.created_at,
    consumedAt: raw.consumed_at,
    attempts: raw.attempts,
  };
}

/** 落一条账时要给的列(`attempts` 可省 = 0:刚排队的话还没被带着跑过)。 */
export type NewQueuedClientMessage = Omit<QueuedClientMessageRow, "attempts"> & { attempts?: number };

/** 落一条账(消息正文已由调用方写进 `session_messages`)。 */
export function insertQueuedClientMessage(
  db: Database.Database,
  row: NewQueuedClientMessage,
): void {
  db.prepare(
    `INSERT INTO queued_client_messages (id, project_id, session_id, message_id, created_at, consumed_at, attempts)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(row.id, row.projectId, row.sessionId, row.messageId, row.createdAt, row.consumedAt, row.attempts ?? 0);
}

/**
 * 按 id 取一条排队账(`null` = 没有)。`renderTask` 用它把账行 id 解析成
 * `messageId` 再取正文 —— **refs 里存的是账行 id**(消费用它),正文要两跳。
 */
export function getQueuedClientMessage(
  db: Database.Database,
  id: string,
): QueuedClientMessageRow | null {
  const raw = db
    .prepare(`SELECT * FROM queued_client_messages WHERE id = ?`)
    .get(id) as RawQueued | undefined;
  return raw === undefined ? null : toRow(raw);
}

/**
 * 项目里还没被带上的排队消息(按创建先后)。**只读账上的列,不读正文。**
 *
 * 按 `project_id` 认:这条账所在对话**此刻**挂的项目(立项时账的归属跟着对话改,
 * 见 `attachConversationToProject`)—— 所以它读得到「立项之前排下、还没带上」的话。
 * 没挂项目的对话里的话**不在**这里(那边没有项目可查),见下面三个函数。
 */
export function pendingQueuedClientMessages(
  db: Database.Database,
  projectId: string,
): QueuedClientMessageRow[] {
  const raw = db
    .prepare(
      `SELECT * FROM queued_client_messages
       WHERE project_id = ? AND consumed_at IS NULL
       ORDER BY created_at ASC, id ASC`,
    )
    .all(projectId) as RawQueued[];
  return raw.map(toRow);
}

// ── 没挂项目的对话(批 3):宿主续跑用的三个读面 + 两个写面 ─────────────────

/**
 * **一条对话**里还没被带上的排队消息(按创建先后)。不看 `attempts` ——
 * 甲方亲自开口的那一轮要把它们**全部**带上,不管自动续跑试过几轮。
 */
export function pendingQueuedClientMessagesOfConversation(
  db: Database.Database,
  sessionId: string,
): QueuedClientMessageRow[] {
  const raw = db
    .prepare(
      `SELECT * FROM queued_client_messages
       WHERE session_id = ? AND consumed_at IS NULL
       ORDER BY created_at ASC, id ASC`,
    )
    .all(sessionId) as RawQueued[];
  return raw.map(toRow);
}

/**
 * 哪些**没挂项目的对话**里还有「自动续跑还该带」的话(10 秒兜底定时器多扫的那一条)。
 *
 * 三个条件各管一件事:`project_id IS NULL` = 不归排空器管;`attempts < ?` =
 * 预算没烧穿(烧穿的只剩甲方下一句那条路);`archived_at IS NULL` = 甲方没把它收起来
 * (收起来的对话里平台不自己开口)。
 */
export function openConversationsWithQueued(
  db: Database.Database,
  maxAttempts: number,
): string[] {
  return (
    db
      .prepare(
        `SELECT DISTINCT q.session_id AS id
           FROM queued_client_messages q
           JOIN project_sessions s ON s.id = q.session_id
          WHERE q.consumed_at IS NULL
            AND q.project_id IS NULL
            AND q.attempts < ?
            AND s.archived_at IS NULL
          ORDER BY q.session_id`,
      )
      .all(maxAttempts) as Array<{ id: string }>
  ).map((r) => r.id);
}

/**
 * 这几句话被带着跑了一轮、**没带上** —— 各记一次尝试。返回改了几行
 * (已处置的行不动:那一轮其实带上了)。
 */
export function bumpQueuedAttempts(
  db: Database.Database,
  ids: readonly string[],
): number {
  if (ids.length === 0) return 0;
  const stmt = db.prepare(
    `UPDATE queued_client_messages SET attempts = attempts + 1
     WHERE id = ? AND consumed_at IS NULL`,
  );
  let n = 0;
  db.transaction(() => {
    for (const id of ids) n += stmt.run(id).changes;
  })();
  return n;
}

/**
 * 这条对话里没处置的排队话**记满**(`attempts = maxAttempts`):自动续跑不再带它们,
 * 留给甲方下一句。用在甲方按了停止之后 —— 返回改了几行。
 */
export function exhaustQueuedClientMessages(
  db: Database.Database,
  sessionId: string,
  maxAttempts: number,
): number {
  return db
    .prepare(
      `UPDATE queued_client_messages SET attempts = ?
        WHERE session_id = ? AND consumed_at IS NULL AND attempts < ?`,
    )
    .run(maxAttempts, sessionId, maxAttempts).changes;
}

/**
 * 标记「这些话已经在某一轮带上了」。
 *
 * 与 `consumeClientAnswers` 同一条纪律:只在回合**成功结束**后调
 * (`dispatcher.ts` 的消费点),at-least-once。已消费的行再消费一次是幂等的
 * (`consumed_at` 只在第一次写入时生效)。
 */
export function consumeQueuedClientMessages(
  db: Database.Database,
  ids: readonly string[],
  at: number,
): number {
  if (ids.length === 0) return 0;
  const stmt = db.prepare(
    `UPDATE queued_client_messages SET consumed_at = ?
     WHERE id = ? AND consumed_at IS NULL`,
  );
  let n = 0;
  db.transaction(() => {
    for (const id of ids) n += stmt.run(at, id).changes;
  })();
  return n;
}
