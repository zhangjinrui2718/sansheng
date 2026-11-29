/**
 * 交付物的飞书文档(041 的 `deliverable_publications` / `project_doc_folders`)。
 *
 * ── 它存在的理由:把「这份交付物放到了哪份飞书文档」变成一行事实 ──
 *
 * 用户裁决(2026-11-29):「交付物一定是要飞书文档,不要单独放在本地了」。
 * 在此之前,交付物只有本地一份 —— 甲方在沙箱 iframe 里看,手机上什么都看不到。
 * 发布是工件写完**之后**才发生的另一件事(工件不可原地改),所以它自己的账
 * 是自己的表:谁发的、什么时候、发的哪一份来源、过没过读回核对。
 *
 * ── 三条纪律 ────────────────────────────────────────────────────
 *
 *   ① **append-only**:同一份交付物可以有多份文档(比如一份长成稿按章节分开发),
 *      也可能有一次「不完整」之后再来一次成功的 —— 只追加行、绝不 UPDATE。
 *   ② **「已放到飞书」= 有 `status='ok'` 的行**。`incomplete` 不算(飞书那边建出了
 *      文档但读回核对没过 —— 真机:单张表格超过约 2000 个单元格时,飞书导入会把
 *      那张表连同后面的全部内容丢掉,而命令照样报成功)。这条判据只有
 *      {@link okPublishedArtifactIds} 一份定义:发布规则、交付规则、交付线开线处、
 *      读面都读它。
 *   ③ **本模块只做读写,不做判定**。「这份还该不该发」「这份能不能交付」在
 *      `runtime/dispatcher.ts` 与 `tools/deliverable.ts`,读的是这里的行。
 */
import type Database from "better-sqlite3";

/** 文档服务。闭集 —— 加一家时这里与 `feishu/port.ts` 一起改。 */
export type DocHost = "feishu";
export const DOC_HOSTS: readonly DocHost[] = ["feishu"];

export function isDocHost(v: unknown): v is DocHost {
  return typeof v === "string" && (DOC_HOSTS as readonly string[]).includes(v);
}

/** `ok` = 导入并读回核对通过;`incomplete` = 建出了文档但不完整(不算已放到飞书)。 */
export type PublicationStatus = "ok" | "incomplete";
export const PUBLICATION_STATUSES: readonly PublicationStatus[] = ["ok", "incomplete"];

export function isPublicationStatus(v: unknown): v is PublicationStatus {
  return typeof v === "string" && (PUBLICATION_STATUSES as readonly string[]).includes(v);
}

/** `body` = 交付物自己的正文;`file` = 项目仓里的成稿文件。 */
export type PublicationSource = "body" | "file";
export const PUBLICATION_SOURCES: readonly PublicationSource[] = ["body", "file"];

export function isPublicationSource(v: unknown): v is PublicationSource {
  return typeof v === "string" && (PUBLICATION_SOURCES as readonly string[]).includes(v);
}

export interface DeliverablePublicationRow {
  readonly seq: number;
  readonly projectId: string;
  readonly artifactId: string;
  readonly host: DocHost;
  readonly docToken: string;
  readonly url: string;
  readonly status: PublicationStatus;
  readonly source: PublicationSource;
  /** `file` 来源的仓内相对路径;`body` 来源为 null。 */
  readonly sourcePath: string | null;
  /** 实际发出去那份内容的 sha256。 */
  readonly sourceSha256: string;
  readonly publishedBy: string;
  readonly publishedAt: number;
}

interface RawPublication {
  seq: number;
  project_id: string;
  artifact_id: string;
  host: string;
  doc_token: string;
  url: string;
  status: string;
  source: string;
  source_path: string | null;
  source_sha256: string;
  published_by: string;
  published_at: number;
}

function rowToPublication(raw: RawPublication): DeliverablePublicationRow {
  // 闭集**硬抛**而不是回落成默认值:一个读不出来的 status 被当成 `ok`,
  // 就是「把一次没核对过的导入说成已经放到飞书了」(与 029 的 `rowToVerdict` 同一条理由)。
  if (!isDocHost(raw.host)) {
    throw new Error(`deliverable_publications 里出现未定义 host「${raw.host}」(seq=${raw.seq})`);
  }
  if (!isPublicationStatus(raw.status)) {
    throw new Error(
      `deliverable_publications 里出现未定义 status「${raw.status}」(seq=${raw.seq})—— ` +
        `闭集是 ${PUBLICATION_STATUSES.join(" | ")}`,
    );
  }
  if (!isPublicationSource(raw.source)) {
    throw new Error(
      `deliverable_publications 里出现未定义 source「${raw.source}」(seq=${raw.seq})—— ` +
        `闭集是 ${PUBLICATION_SOURCES.join(" | ")}`,
    );
  }
  return {
    seq: raw.seq,
    projectId: raw.project_id,
    artifactId: raw.artifact_id,
    host: raw.host,
    docToken: raw.doc_token,
    url: raw.url,
    status: raw.status,
    source: raw.source,
    sourcePath: raw.source_path,
    sourceSha256: raw.source_sha256,
    publishedBy: raw.published_by,
    publishedAt: raw.published_at,
  };
}

/** 追加一条发布记录。**不改已有的行**(见文件头 ①)。 */
export function insertDeliverablePublication(
  db: Database.Database,
  row: {
    projectId: string;
    artifactId: string;
    host: DocHost;
    docToken: string;
    url: string;
    status: PublicationStatus;
    source: PublicationSource;
    sourcePath: string | null;
    sourceSha256: string;
    publishedBy: string;
    publishedAt: number;
  },
): void {
  db.prepare(
    `INSERT INTO deliverable_publications
       (project_id, artifact_id, host, doc_token, url, status, source, source_path,
        source_sha256, published_by, published_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    row.projectId, row.artifactId, row.host, row.docToken, row.url, row.status, row.source,
    row.sourcePath, row.sourceSha256, row.publishedBy, row.publishedAt,
  );
}

const SELECT = `SELECT seq, project_id, artifact_id, host, doc_token, url, status, source,
  source_path, source_sha256, published_by, published_at FROM deliverable_publications`;

/** 这个项目里的**全部**发布记录,发布先后升序。读面用。 */
export function listDeliverablePublications(
  db: Database.Database,
  projectId: string,
): DeliverablePublicationRow[] {
  const rows = db
    .prepare(`${SELECT} WHERE project_id = ? ORDER BY published_at, seq`)
    .all(projectId) as RawPublication[];
  return rows.map(rowToPublication);
}

/** 每份交付物的发布记录(按 artifact_id 分组,组内发布先后升序)。 */
export function publicationsByArtifact(
  db: Database.Database,
  projectId: string,
): Map<string, DeliverablePublicationRow[]> {
  const out = new Map<string, DeliverablePublicationRow[]>();
  for (const p of listDeliverablePublications(db, projectId)) {
    const list = out.get(p.artifactId);
    if (list === undefined) out.set(p.artifactId, [p]);
    else list.push(p);
  }
  return out;
}

/**
 * **已经放到飞书的**交付物 id —— 有 `status='ok'` 的行才算(文件头 ②)。
 *
 * ⚠️ 这条判据只有这一份定义。四类消费者读的是同一个答案:
 *   · `runtime/dispatcher.ts` 的发布规则(还差哪些没发)与交付规则(哪些可以交付);
 *   · `runtime/dispatcher.ts` 开交付线那处(再判一次);
 *   · `transport/views.ts` 的读面;
 *   · `tools/deliverable.ts` 的重复发布判断。
 */
export function okPublishedArtifactIds(
  db: Database.Database,
  projectId: string,
): ReadonlySet<string> {
  const rows = db
    .prepare(
      `SELECT DISTINCT artifact_id FROM deliverable_publications
       WHERE project_id = ? AND status = 'ok'`,
    )
    .all(projectId) as ReadonlyArray<{ artifact_id: string }>;
  return new Set(rows.map((r) => r.artifact_id));
}

/**
 * 这个项目里**还等着放到飞书**的文档交付物有几份(定稿、是文档、没有 ok 的发布记录)。
 *
 * 宿主用它决定「这一趟排空要不要去探一下飞书」—— 没有东西等着发就不探,
 * 别的项目、别的时刻一次飞书调用都不发。口径与 `publish_deliverables` 规则逐字相同。
 */
export function unpublishedDocCount(db: Database.Database, projectId: string): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n FROM artifacts a
       WHERE a.project_id = ? AND a.kind = 'deliverable' AND a.status = 'accepted'
         AND a.deliverable_type = 'html_report'
         AND NOT EXISTS (
           SELECT 1 FROM deliverable_publications p
           WHERE p.artifact_id = a.id AND p.status = 'ok')`,
    )
    .get(projectId) as { n: number };
  return row.n;
}

/** 某份交付物**已经放到飞书的**那些文档(`status='ok'`),发布先后升序。 */
export function okDocsOfArtifact(
  db: Database.Database,
  artifactId: string,
): DeliverablePublicationRow[] {
  const rows = db
    .prepare(`${SELECT} WHERE artifact_id = ? AND status = 'ok' ORDER BY published_at, seq`)
    .all(artifactId) as RawPublication[];
  return rows.map(rowToPublication);
}

/** 某份交付物**最新的那次**发布;从没发过则 `null`。 */
export function latestDeliverablePublication(
  db: Database.Database,
  artifactId: string,
): DeliverablePublicationRow | null {
  const raw = db
    .prepare(`${SELECT} WHERE artifact_id = ? ORDER BY published_at DESC, seq DESC LIMIT 1`)
    .get(artifactId) as RawPublication | undefined;
  return raw === undefined ? null : rowToPublication(raw);
}

// ── 判据(只有这一份)───────────────────────────────────────────

/**
 * 这份工件是不是**必须先放到飞书的文档交付物**。
 *
 * 口径与 `board_write` 的写入口一致:新写入的文档交付物一律是 `html_report`。
 * `code_service` 不是文档(它的主体是仓库坐标,不放飞书);`deliverable_type`
 * 为 NULL 的是 025 之前的存量(「不许为了整齐去改写历史行」)—— 两类都不拦。
 */
export function needsFeishuDoc(a: { readonly kind: string; readonly deliverableType: string | null }): boolean {
  return a.kind === "deliverable" && a.deliverableType === "html_report";
}

// ── 项目在飞书里的文件夹 ────────────────────────────────────────

export interface ProjectDocFolderRow {
  readonly projectId: string;
  readonly host: DocHost;
  readonly folderToken: string;
  readonly url: string | null;
  readonly createdAt: number;
}

interface RawFolder {
  project_id: string;
  host: string;
  folder_token: string;
  url: string | null;
  created_at: number;
}

/** 这个项目的飞书文件夹;还没建过则 `null`。 */
export function getProjectDocFolder(
  db: Database.Database,
  projectId: string,
): ProjectDocFolderRow | null {
  const raw = db
    .prepare(
      `SELECT project_id, host, folder_token, url, created_at FROM project_doc_folders
       WHERE project_id = ?`,
    )
    .get(projectId) as RawFolder | undefined;
  if (raw === undefined) return null;
  if (!isDocHost(raw.host)) {
    throw new Error(`project_doc_folders 里出现未定义 host「${raw.host}」(project=${raw.project_id})`);
  }
  return {
    projectId: raw.project_id,
    host: raw.host,
    folderToken: raw.folder_token,
    url: raw.url,
    createdAt: raw.created_at,
  };
}

/** 记下(或换掉)这个项目的飞书文件夹。一个项目一个文件夹。 */
export function upsertProjectDocFolder(
  db: Database.Database,
  row: { projectId: string; host: DocHost; folderToken: string; url: string | null; createdAt: number },
): void {
  db.prepare(
    `INSERT INTO project_doc_folders (project_id, host, folder_token, url, created_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(project_id) DO UPDATE SET
       host = excluded.host, folder_token = excluded.folder_token,
       url = excluded.url, created_at = excluded.created_at`,
  ).run(row.projectId, row.host, row.folderToken, row.url, row.createdAt);
}
