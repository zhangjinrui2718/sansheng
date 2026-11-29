-- 041 · 交付物的飞书文档(deliverable_publications / project_doc_folders,2026-11-29)
--
-- ── 它补的是什么 ────────────────────────────────────────────────
--
-- 用户裁决(2026-11-29):「交付物一定是要飞书文档,不要单独放在本地了,
-- 我在手机上也能看到……我想项目经理来操作」。在此之前,交付物只有本地一份
-- (`artifacts/<id>.<ext>`,甲方在沙箱 iframe 里看),手机上什么都看不到。
--
-- 本迁移把「这份交付物放到了哪份飞书文档」落成行:
--
--   · `deliverable_publications` —— 每一次发布一条(append-only,与 029 同形);
--   · `project_doc_folders`      —— 每个项目在飞书里的那个文件夹(建一次,记住 token)。
--
-- ── 为什么不写进 `artifacts.metadata_json` ──────────────────────
--
-- 工件**不可原地改**(`board_write` 永远插一行新的,`repo/artifacts.ts` 没有
-- 改 metadata 的函数)。发布是工件写完**之后**才发生的另一件事,它自己的账
-- 就该是自己的表:谁发的、什么时候、发的哪一份来源、过没过读回核对。
--
-- ── 「不完整」也如实记一行 ──────────────────────────────────────
--
-- `status = 'incomplete'` = 飞书那边建出了文档、但读回核对没过(真机:单张表格
-- 超过约 2000 个单元格时,飞书导入会把那张表**连同后面的全部内容**丢掉,
-- 而命令照样报成功)。它不算「已放到飞书」—— 交付那一环不认它;
-- 记下来是为了同一个来源不再被反复导入成一堆不完整的文档。
--
-- ── 取值域不建 CHECK ────────────────────────────────────────────
--
-- `host`(feishu)、`status`(ok | incomplete)、`source`(body | file)
-- 闭集在读写两侧的 TS(`storage/repo/deliverablePublications.ts`)——
-- 与 022 / 030 / 039 同一条先例:将来换一家文档服务不动 schema。
--
-- ── 本迁移只做加法 ──────────────────────────────────────────────
--
-- 两条 `CREATE TABLE` + 两条索引,不写 `IF NOT EXISTS`(撞名响亮报错)。
-- 外键:两张都引 `projects`(CASCADE);`deliverable_publications` 另引
-- `artifacts`(**NO ACTION**:删交付物不抹掉「它被放到过飞书」这件事,与 029
-- 对裁决的处理同一条理由)与 `agents`。⇒ 都排在 `host/reset.ts` 清库清单里
-- 这三张父表之前。

CREATE TABLE deliverable_publications (
  seq            INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id     TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  artifact_id    TEXT NOT NULL REFERENCES artifacts(id),
  -- 放到哪一家文档服务:闭集在 TS(目前只有 feishu)。
  host           TEXT NOT NULL,
  doc_token      TEXT NOT NULL,
  url            TEXT NOT NULL,
  -- ok | incomplete —— 闭集在 TS,含义见文件头「不完整也如实记一行」。
  status         TEXT NOT NULL,
  -- body = 交付物自己的正文;file = 项目仓里的成稿文件(source_path 为仓内相对路径)。
  source         TEXT NOT NULL,
  source_path    TEXT,
  -- 实际发出去那份内容的 sha256(body 的与 `artifacts.body_sha256` 相等)。
  source_sha256  TEXT NOT NULL,
  published_by   TEXT NOT NULL REFERENCES agents(id),
  published_at   INTEGER NOT NULL
);

-- 「这份交付物有没有放到飞书」按 (artifact_id, status) 查;读面按发布先后列。
CREATE INDEX idx_deliverable_publications_artifact
  ON deliverable_publications(artifact_id, status);
CREATE INDEX idx_deliverable_publications_project
  ON deliverable_publications(project_id, published_at, seq);

CREATE TABLE project_doc_folders (
  project_id    TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  host          TEXT NOT NULL,
  folder_token  TEXT NOT NULL,
  url           TEXT,
  created_at    INTEGER NOT NULL
);
