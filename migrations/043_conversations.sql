-- 043 · 对话成为一等实体(2026-12-05 · 领域模型重构批 2)
--
-- ── 它补的是什么 ────────────────────────────────────────────────
--
-- 用户原话:「1. 业务经理需要有对话历史 2. 项目是有列表的 …… 2. 现在产品的领域模型
-- 需要完全重构一下」。
--
-- 此前的模型里对话是**项目的附属品**:表就叫 `project_sessions`,每条对话必须挂在
-- 一个项目上;第一个项目之前那一段是全局只许一条的「接待会话」(012),一立项就把
-- 它的消息搬进新项目、再把它删掉(`adoptIntakeMessages`)。由此长出四个后果:
-- 没有历史(每项目一条主对话,没有列表)、业务经理离不开项目、立项改写历史、
-- 「当前项目」成了界面里的隐式状态。
--
-- 现在的模型:**对话归甲方与业务经理,挂在哪个项目可空**。
--
--   kind = 'open'      没挂项目的对话(谈新项目、随口聊)。存量里「甲方另开的线」
--                      也归这一类 —— 它原来挂的项目**保留**,历史不改写。
--   kind = 'project'   项目对话:**每个项目恰一条**(下面的部分唯一索引)。
--                      组织主动向甲方交代的话都落这里(排空器触发的回合照旧)。
--   kind = 'delivery'  交付对话:每份交付物一条,同时是「已交付」的凭据。
--                      就是 017 的「交付线」,一个字没改,只是有了自己的名字。
--
-- 外加两列:`last_read_at`(对话列表上的未读点)与 `archived_at`(对话**只归档不删除**)。
--
-- ── 为什么是重建表 ──────────────────────────────────────────────
--
-- 三件事 SQLite 的 ALTER TABLE 都做不到:`kind` 的 CHECK 闭集换不掉(024 写死了
-- `main | thread`),`queued_client_messages.project_id` 的 NOT NULL 放宽不了,
-- DROP COLUMN 在 better-sqlite3 的 SQLite 里虽有(3.35+)但带 CHECK 的列改不了取值域。
-- 与 012 / 015 / 016 / 026 同一条路:**先把内容移出去 → 重建 → 灌回 → 重建索引**。
--
-- ── ⚠️ 这一版比 012 多备份一张表(012 的配方照抄会静默清空排队账)──────
--
-- 012 重建 `project_sessions` 时备份了 `session_messages` —— 那时它是唯一的子表。
-- 036 之后级联链长了一节:
--
--   DROP TABLE project_sessions
--     → 隐式 DELETE → session_messages.session_id ON DELETE CASCADE(消息清空)
--     → queued_client_messages.message_id ON DELETE CASCADE(**排队账也清空**)
--
-- 照 012 的写法(只备份两张),消息灌回来了,`queued_client_messages` 却一行不剩,
-- 而 `PRAGMA foreign_key_check` 一声不响 —— 甲方忙时说的那句排队话就此消失,
-- 且没有任何错误。所以这里备份**三张**表。
-- 判据写在 `tests/platform/conversations.test.ts` 里,而且是**动态的**:
-- `PRAGMA foreign_key_list` 扫出每张(传递的)子表,逐张核对迁移前后行数相等 ——
-- 静态的「我记得有几张子表」就是 025 注释里那份漏了三张的清单。
--
-- ── 存量行的处置(如实写,不猜)──────────────────────────────────
--
-- 判的顺序就是优先级:
--   1. 带交付物的 ⇒ `delivery`。⚠️ **不看它原来的 kind**:024 之前开出来的交付线
--      都是 `kind='main'` + `channel='client'`(024 文件头写着「存量行不重写」)——
--      只看 kind,它们与真正的项目对话分不出来:一律判 `project` 当场撞唯一索引;
--      交给下面第 4 步兜住,则被**静默降级**成「另开的线」,迁移一声不响
--      (`.probe/mutation-conversations.py` 的 M1 实测的是后一种)。两种都是把一场交付
--      从它自己的对话上摘下来。
--   2. 没挂项目 ⇒ `open`(原来的接待会话)。
--   3. `thread` ⇒ `open`(甲方另开的线)。
--   4. 同一个项目里有多条不带交付物的 `main`(旧数据里理论上的形状)⇒ **最早那条**
--      是项目对话,其余按 3 处置成 `open`。让迁移在这里响亮失败并不更好:服务起不来,
--      而那些行每一句都是甲方说过的话。
--   5. 其余 ⇒ `project`。
--
-- `last_read_at` 回填成**那条对话里最新一条消息的时刻**:此前没有「已读」这回事,
-- 升级之后把全部旧对话都点成未读,只是一屏噪音,只会让人从此不看那个点。
-- 这是一次如实的取舍,不是事实 —— 写在这里,免得日后被当成「甲方真的都看过了」。
--
-- `idx_session_single_intake`(「接待会话全局只许一条」)**不再重建**:没挂项目的
-- 对话从此可以有很多条。「项目对话每项目恰一条」由新的部分唯一索引承担;
-- 写法与 012 文件头那条教训一样 —— 表达式必须是**非空列**(`project_id` 本身),
-- WHERE 里再限定 kind,唯一性才真的落在行上。
--
-- ⚠️ 本文件里的 `CREATE TABLE project_sessions` 与 009 / 012 同名、
-- `CREATE TABLE queued_client_messages` 与 036 同名 —— 都是有意的重建,
-- 已在 `tests/platform/migrations.test.ts` 的 `INTENTIONAL_REBUILDS` 里逐表登记。

-- 1. 内容移出。⚠️ 三张,一张都不能少(见上)。中转表名带 `_b043`:
--    012 用过 `_backup`,重名会撞上「表名不得被两个迁移重复创建」那条守卫。
CREATE TABLE project_sessions_b043 AS SELECT * FROM project_sessions;
CREATE TABLE session_messages_b043 AS SELECT * FROM session_messages;
CREATE TABLE queued_client_messages_b043 AS SELECT * FROM queued_client_messages;

-- 2. 丢掉旧表。排队表先走(它自己没有子表);随后丢 project_sessions,
--    级联会清空 session_messages —— 此时清空是**预期的**,内容已在第 1 步。
DROP TABLE queued_client_messages;
DROP TABLE project_sessions;

-- 3. 新表。列与前身逐一对应(含 017 的两条外键),新加的两列在最后。
--    `kind='project'` 却没有项目是一种说不通的行 —— 那条唯一索引也就没了意义,
--    所以在 schema 层拦住。
CREATE TABLE project_sessions (
  id                      TEXT PRIMARY KEY,
  project_id              TEXT REFERENCES projects(id) ON DELETE CASCADE,
  created_at              INTEGER NOT NULL,
  deliverable_artifact_id TEXT REFERENCES artifacts(id),
  channel                 TEXT NOT NULL DEFAULT 'internal'
                            CHECK (channel IN ('internal','client')),
  kind                    TEXT NOT NULL
                            CHECK (kind IN ('open','project','delivery')),
  title                   TEXT,
  -- 对话列表上的「未读」= 比它新的、业务经理说的话。NULL = 一条都没看过。
  last_read_at            INTEGER,
  -- 对话只归档不删除:非空 = 已归档(列表里收进「已归档」,记录一条不丢)。
  archived_at             INTEGER,
  CHECK (kind <> 'project' OR project_id IS NOT NULL)
);

-- 4. 灌回会话(带上面那份映射)。
INSERT INTO project_sessions
  (id, project_id, created_at, deliverable_artifact_id, channel, kind, title, last_read_at, archived_at)
SELECT b.id, b.project_id, b.created_at, b.deliverable_artifact_id, b.channel,
       CASE
         WHEN b.deliverable_artifact_id IS NOT NULL THEN 'delivery'
         WHEN b.project_id IS NULL THEN 'open'
         WHEN b.kind = 'thread' THEN 'open'
         WHEN EXISTS (
           SELECT 1 FROM project_sessions_b043 o
            WHERE o.project_id = b.project_id
              AND o.deliverable_artifact_id IS NULL
              AND o.kind = 'main'
              AND (o.created_at < b.created_at OR (o.created_at = b.created_at AND o.id < b.id))
         ) THEN 'open'
         ELSE 'project'
       END,
       b.title,
       (SELECT MAX(m.created_at) FROM session_messages_b043 m WHERE m.session_id = b.id),
       NULL
FROM project_sessions_b043 b;

-- 5. 灌回消息(先于排队表:排队表的 message_id 外键指着它)。
INSERT INTO session_messages
  (id, session_id, agent_id, kind, content, created_at, origin_source, trigger_kind, todo_kind)
SELECT id, session_id, agent_id, kind, content, created_at, origin_source, trigger_kind, todo_kind
FROM session_messages_b043;

-- 6. 排队表:project_id 放宽为可空(没挂项目的对话里,甲方忙时说的话也要有账)。
--    其余列、索引与 036 一字不差。
CREATE TABLE queued_client_messages (
  id           TEXT PRIMARY KEY,
  project_id   TEXT REFERENCES projects(id) ON DELETE CASCADE,
  session_id   TEXT NOT NULL,
  message_id   TEXT NOT NULL REFERENCES session_messages(id) ON DELETE CASCADE,
  created_at   INTEGER NOT NULL,
  consumed_at  INTEGER
);
INSERT INTO queued_client_messages (id, project_id, session_id, message_id, created_at, consumed_at)
SELECT id, project_id, session_id, message_id, created_at, consumed_at
FROM queued_client_messages_b043;
CREATE INDEX idx_queued_client_pending
  ON queued_client_messages(project_id, session_id, created_at)
  WHERE consumed_at IS NULL;

-- 7. 重建索引。
--    ① 009 建过的那个:随 DROP TABLE 一起丢了,必须原样重建。
CREATE INDEX idx_project_sessions_project
  ON project_sessions(project_id, created_at DESC);
--    ② 项目对话每项目恰一条(部分唯一索引:只收 kind='project' 的行,
--       所以同一项目下可以有任意多条交付对话与没挂项目的对话)。
CREATE UNIQUE INDEX idx_session_project_conversation
  ON project_sessions(project_id) WHERE kind = 'project';
--    ③ idx_session_single_intake **有意不重建**(见文件头)。

-- 8. 收尾:中转表不残留(迁移在事务里,中途失败整体回滚)。
DROP TABLE project_sessions_b043;
DROP TABLE session_messages_b043;
DROP TABLE queued_client_messages_b043;
