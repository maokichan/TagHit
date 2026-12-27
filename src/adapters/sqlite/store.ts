/**
 * SQLite 适配器：实现 Store 端口（src/ports/store.ts）。
 *
 * - 驱动：同步 SQLite 驱动以最小接口注入（SyncSqlite）。缺省用 Node 内置
 *   `node:sqlite`（DatabaseSync），零第三方依赖；Electron 主进程（Node 20，
 *   无 node:sqlite）由宿主注入 better-sqlite3——两者 API 形状一致，适配层不感知。
 * - 连接可指向文件或 ':memory:'（校准一致性验证用）。
 * - 语义对齐：内存适配器同款端口全局约定——实体写严格（NOT_FOUND/CONFLICT/INVALID）、
 *   关系写幂等、读宽松、行列表按插入序（rowid）返回、名称排序用 JS 与内存适配器一致。
 * - 事务：外显 transaction → BEGIN/COMMIT/ROLLBACK；不支持嵌套；
 *   内部多语句操作（压实位置/重排）在未处于外显事务时自开短事务。
 */

import {
  compareTagName,
  DomainError,
  isPermutationOf,
  isSelfLink,
  normalizeTagProfile,
} from '../../domain/index.ts'
import type {
  Collection,
  CollectionMember,
  Declaration,
  Dimension,
  Group,
  GroupMember,
  Id,
  Item,
  ItemAttach,
  ItemStatus,
  NodeState,
  PathNode,
  RetiredRoot,
  Tag,
  TagLink,
  TagProfile,
  Workspace,
  WorkspaceRoot,
} from '../../domain/index.ts'
import type {
  ItemHit,
  ItemOrderField,
  ItemsQuery,
  ItemWindow,
  ItemWindowQuery,
  NewCollection,
  NewDimension,
  NewGroup,
  NewTag,
  NewWorkspace,
  Store,
  TagPairStat,
  TagStat,
  TagsQuery,
} from '../../ports/store.ts'

type Row = Record<string, unknown>

/**
 * schema 版本（`PRAGMA user_version`）。0 = 无版本位的旧库或新库，
 * 1 = items 三个派生列（width/height/previewUri）齐备，2 = 维度（dimensions 表 + tags.dimensionId 列），
 * 3 = 性能索引（createdAt/kind+status/attachments.tagId），
 * 4 = 核心元数据扩展（fileCreatedAt/mediaCreatedAt/duration + 排序索引）。
 * 加列/改表一律走 migrate() 的版本化步骤，不再靠"构造时吞异常"隐式演进。
 */
const SCHEMA_VERSION = 4

/** 同步 SQLite 驱动最小接口：node:sqlite DatabaseSync 与 better-sqlite3 Database 均满足。 */
export interface SyncSqlite {
  exec(sql: string): unknown
  close(): void
  prepare(sql: string): {
    run(...params: unknown[]): { changes: number | bigint }
    get(...params: unknown[]): unknown
    all(...params: unknown[]): unknown[]
  }
}

function notFound(entity: string, id: Id): DomainError {
  return new DomainError('NOT_FOUND', `${entity} 不存在（${id}）`)
}

function conflict(message: string): DomainError {
  return new DomainError('CONFLICT', message)
}

function invalid(message: string): DomainError {
  return new DomainError('INVALID', message)
}

function toTag(row: Row): Tag {
  return {
    id: row.id as string,
    name: row.name as string,
    description: (row.description as string | null) ?? null,
    dimensionId: (row.dimensionId as string | null) ?? null,
    createdAt: row.createdAt as string,
  }
}

function toDimension(row: Row): Dimension {
  return {
    id: row.id as string,
    name: row.name as string,
    order: Number(row.order),
  }
}

function toWorkspace(row: Row): Workspace {
  return {
    id: row.id as string,
    name: row.name as string,
    createdAt: row.createdAt as string,
  }
}

function toCollection(row: Row): Collection {
  return {
    id: row.id as string,
    name: row.name as string,
    anchorItemId: row.anchorItemId as string,
    createdAt: row.createdAt as string,
  }
}

function toGroup(row: Row): Group {
  return {
    id: row.id as string,
    name: row.name as string,
    createdAt: row.createdAt as string,
  }
}

function toItem(row: Row): Item {
  if (row.kind === 'anchor') {
    return { kind: 'anchor', id: row.id as string, title: row.title as string, createdAt: row.createdAt as string }
  }
  return {
    kind: 'file',
    id: row.id as string,
    title: row.title as string,
    sourceUri: row.sourceUri as string,
    contentHash: (row.contentHash as string | null) ?? null,
    size: row.size == null ? null : Number(row.size),
    fileModifiedAt: (row.fileModifiedAt as string | null) ?? null,
    fileCreatedAt: (row.fileCreatedAt as string | null) ?? null,
    mediaCreatedAt: (row.mediaCreatedAt as string | null) ?? null,
    duration: row.duration == null ? null : Number(row.duration),
    status: (row.status as ItemStatus) ?? 'active',
    createdAt: row.createdAt as string,
    width: row.width == null ? null : Number(row.width),
    height: row.height == null ? null : Number(row.height),
    previewUri: (row.previewUri as string | null) ?? null,
  }
}

function byNameAsc(a: { name: string }, b: { name: string }): number {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
}

/** 单条 SQL 的绑定参数块大小：远离 SQLite 的参数上限（32766），亦不至于退化成逐行查询。 */
const SQL_PARAM_CHUNK = 500

function* chunked<T>(items: readonly T[], size: number): Generator<T[]> {
  for (let i = 0; i < items.length; i += size) yield items.slice(i, i + size)
}

const SCHEMA = `
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA temp_store = MEMORY;
PRAGMA cache_size = -16000;

-- 维度（tag 的属性轴）：呈现顺序 order 由用户显式管理（reorder 全序排列）
CREATE TABLE IF NOT EXISTS dimensions (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  "order" INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_dimensions_name ON dimensions (LOWER(TRIM(name)));

CREATE TABLE IF NOT EXISTS tags (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  dimensionId TEXT REFERENCES dimensions(id),
  createdAt TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_tags_name ON tags (LOWER(TRIM(name)));

-- 标签主页文档（有类型文档，只渲染不查询）：独立于 tags 行，列表/查询投影不携带；
-- 生命周期随标签行（deleteTag 显式随行删除）。文档 TEXT = JSON，形状归 normalizeTagProfile。
CREATE TABLE IF NOT EXISTS tag_profiles (
  tagId TEXT PRIMARY KEY REFERENCES tags(id),
  profile TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('file','anchor')),
  title TEXT NOT NULL,
  sourceUri TEXT,
  contentHash TEXT,
  size INTEGER,
  fileModifiedAt TEXT,
  fileCreatedAt TEXT,
  mediaCreatedAt TEXT,
  duration REAL,
  status TEXT CHECK (status IN ('active','missing')),
  createdAt TEXT NOT NULL,
  width INTEGER,
  height INTEGER,
  previewUri TEXT
);

CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  createdAt TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS collections (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  anchorItemId TEXT NOT NULL REFERENCES items(id),
  createdAt TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  createdAt TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workspaceRoots (
  workspaceId TEXT NOT NULL REFERENCES workspaces(id),
  path TEXT NOT NULL,
  PRIMARY KEY (workspaceId, path)
);

CREATE TABLE IF NOT EXISTS pathNodes (
  workspaceId TEXT NOT NULL REFERENCES workspaces(id),
  dirPath TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('included','excluded')),
  PRIMARY KEY (workspaceId, dirPath)
);

-- 退役根（来源根的卸载记录）：条目去留的可寻址凭据
CREATE TABLE IF NOT EXISTS retiredRoots (
  workspaceId TEXT NOT NULL REFERENCES workspaces(id),
  path TEXT NOT NULL,
  retiredAt TEXT NOT NULL,
  PRIMARY KEY (workspaceId, path)
);

CREATE TABLE IF NOT EXISTS attachments (
  itemId TEXT NOT NULL REFERENCES items(id),
  tagId TEXT NOT NULL REFERENCES tags(id),
  PRIMARY KEY (itemId, tagId)
);

CREATE TABLE IF NOT EXISTS taglinks (
  fromId TEXT NOT NULL REFERENCES tags(id),
  toId TEXT NOT NULL REFERENCES tags(id),
  PRIMARY KEY (fromId, toId)
);

CREATE TABLE IF NOT EXISTS declarations (
  workspaceId TEXT NOT NULL REFERENCES workspaces(id),
  tagId TEXT NOT NULL REFERENCES tags(id),
  PRIMARY KEY (workspaceId, tagId)
);

CREATE TABLE IF NOT EXISTS collectionMembers (
  collectionId TEXT NOT NULL REFERENCES collections(id),
  itemId TEXT NOT NULL REFERENCES items(id),
  position INTEGER NOT NULL,
  PRIMARY KEY (collectionId, itemId)
);

CREATE TABLE IF NOT EXISTS groupMembers (
  groupId TEXT NOT NULL REFERENCES groups(id),
  tagId TEXT NOT NULL REFERENCES tags(id),
  PRIMARY KEY (groupId, tagId)
);

-- 按路径取条目（扫描快照/目录范围）与按内容哈希取同内容条目（认领/缩略图共享）
CREATE INDEX IF NOT EXISTS ix_items_sourceUri ON items (sourceUri);
CREATE INDEX IF NOT EXISTS ix_items_contentHash ON items (contentHash);
-- 常用默认排序与过滤索引、标签反查索引（v3/v4 性能补齐）
CREATE INDEX IF NOT EXISTS ix_items_createdAt ON items (createdAt, id);
CREATE INDEX IF NOT EXISTS ix_items_fileModifiedAt ON items (fileModifiedAt, id);
CREATE INDEX IF NOT EXISTS ix_items_fileCreatedAt ON items (fileCreatedAt, id);
CREATE INDEX IF NOT EXISTS ix_items_mediaCreatedAt ON items (mediaCreatedAt, id);
CREATE INDEX IF NOT EXISTS ix_items_size ON items (size, id);
CREATE INDEX IF NOT EXISTS ix_items_kind_status ON items (kind, status);
CREATE INDEX IF NOT EXISTS ix_attachments_tagId ON attachments (tagId, itemId);
`

export class SqliteStore implements Store {
  private db: SyncSqlite
  private depth = 0

  /** 驱动由调用方注入：node:sqlite 见 nodeDriver.ts（校准/测试），better-sqlite3 由宿主注入。 */
  constructor(driver: SyncSqlite) {
    this.db = driver
    this.db.exec(SCHEMA)
    this.migrate()
  }

  /**
   * 显式迁移：按 `PRAGMA user_version` 决定是否要跑步骤，跑完写上版本号。
   * 列存在性用 `pragma table_info` 判定（旧库没有版本位时列可能已齐）——
   * 不再 catch 吞异常：ALTER 的真失败（磁盘满等）就地抛出，且 user_version
   * 只在步骤全部成功后写（失败不写，下次启动重试；吞错 + 无条件写版本位会让
   * 列永久缺失且后续迁移跳过——审计 #5 小项）。
   */
  private migrate(): void {
    const from = this.readSchemaVersion()
    if (from >= SCHEMA_VERSION) return
    if (from < 2) {
      // v1：items 的派生列——v0.2.4 之前无 width/height，v0.2.9 之前无 previewUri
      const present = new Set(
        (this.all('PRAGMA table_info(items)', []) as Row[]).map((r) => String(r.name))
      )
      const wanted: Array<[string, string]> = [
        ['width', 'width INTEGER'],
        ['height', 'height INTEGER'],
        ['previewUri', 'previewUri TEXT'],
      ]
      for (const [name, ddl] of wanted) {
        if (!present.has(name)) this.db.exec(`ALTER TABLE items ADD COLUMN ${ddl}`)
      }
      // v2：维度（tag 的属性轴）——dimensions 表已随 SCHEMA 建齐（IF NOT EXISTS），旧库补 tags 列
      const tagCols = new Set(
        (this.all('PRAGMA table_info(tags)', []) as Row[]).map((r) => String(r.name))
      )
      if (!tagCols.has('dimensionId')) {
        this.db.exec('ALTER TABLE tags ADD COLUMN dimensionId TEXT REFERENCES dimensions(id)')
      }
    }
    if (from < 3) {
      // v3：性能索引补齐（兼容已建 v2 旧库）
      this.db.exec(`
        CREATE INDEX IF NOT EXISTS ix_items_createdAt ON items (createdAt, id);
        CREATE INDEX IF NOT EXISTS ix_items_kind_status ON items (kind, status);
        CREATE INDEX IF NOT EXISTS ix_attachments_tagId ON attachments (tagId, itemId);
      `)
    }
    if (from < 4) {
      // v4：核心元数据扩展（fileCreatedAt / mediaCreatedAt / duration + 排序索引）
      const itemCols = new Set(
        (this.all('PRAGMA table_info(items)', []) as Row[]).map((r) => String(r.name))
      )
      const metaCols: Array<[string, string]> = [
        ['fileCreatedAt', 'fileCreatedAt TEXT'],
        ['mediaCreatedAt', 'mediaCreatedAt TEXT'],
        ['duration', 'duration REAL'],
      ]
      for (const [name, ddl] of metaCols) {
        if (!itemCols.has(name)) this.db.exec(`ALTER TABLE items ADD COLUMN ${ddl}`)
      }
      this.db.exec(`
        CREATE INDEX IF NOT EXISTS ix_items_fileModifiedAt ON items (fileModifiedAt, id);
        CREATE INDEX IF NOT EXISTS ix_items_fileCreatedAt ON items (fileCreatedAt, id);
        CREATE INDEX IF NOT EXISTS ix_items_mediaCreatedAt ON items (mediaCreatedAt, id);
        CREATE INDEX IF NOT EXISTS ix_items_size ON items (size, id);
      `)
    }
    this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
  }

  /** 读版本位；驱动不支持读 PRAGMA 时按"无版本位"（0）处理——迁移步骤本身容忍列已存在。 */
  private readSchemaVersion(): number {
    try {
      return Number((this.get('PRAGMA user_version', []) as Row | null)?.user_version ?? 0)
    } catch {
      return 0
    }
  }

  close(): void {
    this.db.close()
  }

  // ---- 事务 ---------------------------------------------------------------

  async transaction<T>(fn: (tx: Store) => Promise<T>): Promise<T> {
    if (this.depth > 0) throw invalid('不支持嵌套事务')
    this.depth = 1
    this.db.exec('BEGIN')
    try {
      const result = await fn(this)
      this.db.exec('COMMIT')
      this.depth = 0
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      this.depth = 0
      throw error
    }
  }

  /** 内部多语句操作：外显事务内直接执行，否则自开短事务保证原子。 */
  private inTx<T>(fn: () => T): T {
    if (this.depth > 0) return fn()
    this.db.exec('BEGIN')
    try {
      const result = fn()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  // ---- 标签 ---------------------------------------------------------------

  async createTag(input: NewTag): Promise<Tag> {
    const name = input.name.trim()
    if (name.length === 0) throw invalid('标签名不能为空')
    if (this.tagNameExists(name)) throw conflict(`标签名已存在：${name}`)
    if (this.idExists('tags', input.id)) throw conflict(`标签 id 重复：${input.id}`)
    const tag: Tag = {
      id: input.id,
      name,
      description: input.description ?? null,
      dimensionId: null,
      createdAt: input.createdAt,
    }
    this.run('INSERT INTO tags (id, name, description, createdAt) VALUES (?,?,?,?)', [
      tag.id,
      tag.name,
      tag.description,
      tag.createdAt,
    ])
    return tag
  }

  async updateTag(id: Id, patch: { description?: string | null }): Promise<void> {
    if (!this.idExists('tags', id)) throw notFound('标签', id)
    if (patch.description !== undefined) {
      this.run('UPDATE tags SET description = ? WHERE id = ?', [patch.description, id])
    }
  }

  async tagStats(): Promise<TagStat[]> {
    const rows = this.all(
      `SELECT t.id AS tagId,
              (SELECT COUNT(*) FROM attachments a WHERE a.tagId = t.id) AS itemCount,
              (SELECT COUNT(*) FROM declarations d WHERE d.tagId = t.id) AS workspaceCount
       FROM tags t`,
      []
    )
    return rows.map((r) => ({ tagId: String(r.tagId), itemCount: Number(r.itemCount), workspaceCount: Number(r.workspaceCount) }))
  }

  /** 成员集 CTE：直接节点 included 的 file 条目（与 memory.memberItemIds 同解，s32 双跑比对）。 */

  async tagPairStats(q: { workspaceId: Id; kind: 'cooccur' | 'mutex'; limit: number }): Promise<TagPairStat[]> {
    const member = `member AS (
      SELECT i.id FROM items i
      WHERE i.kind = 'file' AND EXISTS (
        SELECT 1 FROM pathNodes n WHERE n.workspaceId = ? AND n.state = 'included'
          AND n.dirPath = ${SqliteStore.parentDirExpr('i.sourceUri')})
    )`
    if (q.kind === 'cooccur') {
      const rows = this.all(
        `WITH ${member},
         cnt AS (SELECT a.tagId AS tagId, COUNT(*) AS c FROM attachments a JOIN member m ON m.id = a.itemId GROUP BY a.tagId)
         SELECT a1.tagId AS a, a2.tagId AS b, COUNT(DISTINCT a1.itemId) AS together, c1.c AS aCount, c2.c AS bCount
         FROM attachments a1
         JOIN attachments a2 ON a2.itemId = a1.itemId AND a2.tagId > a1.tagId
         JOIN member m ON m.id = a1.itemId
         JOIN cnt c1 ON c1.tagId = a1.tagId
         JOIN cnt c2 ON c2.tagId = a2.tagId
         GROUP BY a1.tagId, a2.tagId
         ORDER BY together DESC, a ASC, b ASC
         LIMIT ?`,
        [q.workspaceId, q.limit]
      )
      return rows.map((r) => ({
        a: String(r.a), b: String(r.b), together: Number(r.together),
        aCount: Number(r.aCount), bCount: Number(r.bCount),
      }))
    }
    const rows = this.all(
      `WITH ${member},
       present AS (SELECT DISTINCT a.tagId AS tagId FROM attachments a JOIN member m ON m.id = a.itemId),
       cnt AS (SELECT a.tagId AS tagId, COUNT(*) AS c FROM attachments a JOIN member m ON m.id = a.itemId GROUP BY a.tagId)
       SELECT p1.tagId AS a, p2.tagId AS b, 0 AS together, c1.c AS aCount, c2.c AS bCount
       FROM present p1
       JOIN present p2 ON p2.tagId > p1.tagId
       JOIN cnt c1 ON c1.tagId = p1.tagId
       JOIN cnt c2 ON c2.tagId = p2.tagId
       WHERE NOT EXISTS (
         SELECT 1 FROM attachments a1
         JOIN attachments a2 ON a2.itemId = a1.itemId AND a2.tagId = p2.tagId
         JOIN member m ON m.id = a1.itemId
         WHERE a1.tagId = p1.tagId
       )
       ORDER BY MIN(c1.c, c2.c) DESC, a ASC, b ASC
       LIMIT ?`,
      [q.workspaceId, q.limit]
    )
    return rows.map((r) => ({
      a: String(r.a), b: String(r.b), together: Number(r.together),
      aCount: Number(r.aCount), bCount: Number(r.bCount),
    }))
  }

  async getTagProfile(id: Id): Promise<TagProfile | null> {
    if (!this.idExists('tags', id)) throw notFound('标签', id)
    const row = this.get('SELECT profile FROM tag_profiles WHERE tagId = ?', [id])
    if (row == null) return null
    // 读出口同样过领域校验：坏文档（手工改库等）暴露为 INVALID，不渲染进页面
    return normalizeTagProfile(JSON.parse(String(row.profile)))
  }

  async setTagProfile(id: Id, profile: TagProfile | null): Promise<void> {
    if (!this.idExists('tags', id)) throw notFound('标签', id)
    if (profile == null) {
      this.run('DELETE FROM tag_profiles WHERE tagId = ?', [id])
      return
    }
    this.run(
      'INSERT INTO tag_profiles (tagId, profile) VALUES (?,?) ' +
        'ON CONFLICT(tagId) DO UPDATE SET profile = excluded.profile',
      [id, JSON.stringify(profile)]
    )
  }

  async deleteTag(id: Id): Promise<void> {
    // 两语句（主页文档随行 + 实体行）包内部事务：自立原子性（审计 #5 小项）
    this.inTx(() => {
      this.run('DELETE FROM tag_profiles WHERE tagId = ?', [id]) // 主页文档随标签行销毁（对称级联，见 ports/store.ts）
      if (this.run('DELETE FROM tags WHERE id = ?', [id]).changes === 0) throw notFound('标签', id)
    })
  }

  async getTag(id: Id): Promise<Tag | null> {
    const row = this.get('SELECT * FROM tags WHERE id = ?', [id])
    return row ? toTag(row) : null
  }

  async queryTags(q?: TagsQuery): Promise<Tag[]> {
    let rows: Row[]
    if (q?.ids?.length) {
      const marks = q.ids.map(() => '?').join(',')
      rows = this.all(`SELECT * FROM tags WHERE id IN (${marks})`, q.ids)
    } else {
      rows = this.all('SELECT * FROM tags', [])
    }
    const contains = q?.nameContains?.trim().toLowerCase()
    if (contains) rows = rows.filter((r) => String(r.name).toLowerCase().includes(contains))
    return rows.map(toTag).sort(compareTagName)
  }

  // ---- 条目 ---------------------------------------------------------------

  async createItem(item: Item): Promise<Item> {
    if (this.idExists('items', item.id)) throw conflict(`条目 id 重复：${item.id}`)
    if (item.kind === 'file') {
      this.run(
        'INSERT INTO items (id, kind, title, sourceUri, contentHash, size, fileModifiedAt, fileCreatedAt, mediaCreatedAt, duration, status, createdAt, width, height, previewUri) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        [
          item.id,
          'file',
          item.title,
          item.sourceUri,
          item.contentHash,
          item.size,
          item.fileModifiedAt,
          item.fileCreatedAt ?? null,
          item.mediaCreatedAt ?? null,
          item.duration ?? null,
          item.status,
          item.createdAt,
          item.width ?? null,
          item.height ?? null,
          item.previewUri ?? null,
        ]
      )
    } else {
      this.run('INSERT INTO items (id, kind, title, createdAt) VALUES (?,?,?,?)', [
        item.id,
        'anchor',
        item.title,
        item.createdAt,
      ])
    }
    return item
  }

  async updateItem(
    id: Id,
    patch: {
      title?: string
      status?: ItemStatus
      sourceUri?: string
      contentHash?: string | null
      size?: number | null
      fileModifiedAt?: string | null
      fileCreatedAt?: string | null
      mediaCreatedAt?: string | null
      duration?: number | null
      width?: number | null
      height?: number | null
      previewUri?: string | null
    }
  ): Promise<void> {
    // 自立原子性（审计 #5 小项）：patch 至多 11 条 UPDATE，包内部事务——
    // 外显事务内（depth>0）直执行，顶层调用时不再依赖「驱动同步所以天然原子」的隐式前提
    this.inTx(() => {
      const row = this.get('SELECT * FROM items WHERE id = ?', [id])
      if (!row) throw notFound('条目', id)
      if (patch.title !== undefined) this.run('UPDATE items SET title = ? WHERE id = ?', [patch.title, id])
      if (row.kind === 'file') {
        if (patch.sourceUri !== undefined) this.run('UPDATE items SET sourceUri = ? WHERE id = ?', [patch.sourceUri, id])
        if (patch.status !== undefined) this.run('UPDATE items SET status = ? WHERE id = ?', [patch.status, id])
        if (patch.contentHash !== undefined) this.run('UPDATE items SET contentHash = ? WHERE id = ?', [patch.contentHash, id])
        if (patch.size !== undefined) this.run('UPDATE items SET size = ? WHERE id = ?', [patch.size, id])
        if (patch.fileModifiedAt !== undefined) {
          this.run('UPDATE items SET fileModifiedAt = ? WHERE id = ?', [patch.fileModifiedAt, id])
        }
        if (patch.fileCreatedAt !== undefined) {
          this.run('UPDATE items SET fileCreatedAt = ? WHERE id = ?', [patch.fileCreatedAt, id])
        }
        if (patch.mediaCreatedAt !== undefined) {
          this.run('UPDATE items SET mediaCreatedAt = ? WHERE id = ?', [patch.mediaCreatedAt, id])
        }
        if (patch.duration !== undefined) {
          this.run('UPDATE items SET duration = ? WHERE id = ?', [patch.duration, id])
        }
        if (patch.width !== undefined) this.run('UPDATE items SET width = ? WHERE id = ?', [patch.width, id])
        if (patch.height !== undefined) this.run('UPDATE items SET height = ? WHERE id = ?', [patch.height, id])
        if (patch.previewUri !== undefined) this.run('UPDATE items SET previewUri = ? WHERE id = ?', [patch.previewUri, id])
      }
    })
  }

  async deleteItem(id: Id): Promise<void> {
    if (this.run('DELETE FROM items WHERE id = ?', [id]).changes === 0) throw notFound('条目', id)
  }

  async getItem(id: Id): Promise<Item | null> {
    const row = this.get('SELECT * FROM items WHERE id = ?', [id])
    return row ? toItem(row) : null
  }

  // ---- 条目查询（条件构建唯一一份：queryItems 与 countItems 共用，防两处漂移） ----

  /**
   * 直接节点（sourceUri 父目录）的 **SQL 译文**：去掉末段（= 不含 '/' 的尾部字符集）再去掉一个尾 '/'。
   * 与 domain/paths.ts 的 parentDir 逐一致——校准 s35 用全量路径 + 边界样本（盘根/无分隔符/中文/空格/emoji）比对。
   */
  private static parentDirExpr(column: string): string {
    const tail = `rtrim(${column}, replace(${column}, '/', ''))`
    return `substr(${tail}, 1, length(${tail}) - 1)`
  }

  /** ItemsQuery → WHERE 子句与参数（不含排序与分页）。 */
  private itemWhere(q: ItemsQuery): { where: string[]; params: unknown[] } {
    const where: string[] = []
    const params: unknown[] = []

    if (q.ids?.length) {
      where.push(`i.id IN (${q.ids.map(() => '?').join(',')})`)
      params.push(...q.ids)
    }
    if (q.kinds?.length) {
      where.push(`i.kind IN (${q.kinds.map(() => '?').join(',')})`)
      params.push(...q.kinds)
    }
    if (q.status !== undefined) {
      where.push(`i.kind = 'file' AND i.status = ?`)
      params.push(q.status)
    }
    if (q.titleContains?.trim()) {
      where.push('instr(LOWER(i.title), LOWER(?)) > 0')
      params.push(q.titleContains.trim())
    }
    if (q.underDirPath) {
      // 路径段匹配：等于该目录，或紧随分隔符之下（防同前缀兄弟目录误命中）
      where.push(`i.kind = 'file' AND (i.sourceUri = ? OR instr(i.sourceUri, ?) = 1)`)
      params.push(q.underDirPath, `${q.underDirPath}/`)
    }
    if (q.underAnyDir) {
      // 路径段并集（underDirPath 的正向式；嵌套/重叠目录下同一条目只计一次）
      const clauses: string[] = []
      for (const dir of q.underAnyDir) {
        clauses.push('(i.sourceUri = ? OR instr(i.sourceUri, ?) = 1)')
        params.push(dir, `${dir}/`)
      }
      where.push(`i.kind = 'file' AND (${clauses.length ? clauses.join(' OR ') : '0'})`)
    }
    if (q.notUnderAnyDir) {
      // 脱根条目：任何根都不覆盖（路径段匹配的否定式）
      const clauses: string[] = []
      for (const dir of q.notUnderAnyDir) {
        clauses.push('(i.sourceUri = ? OR instr(i.sourceUri, ?) = 1)')
        params.push(dir, `${dir}/`)
      }
      where.push(`i.kind = 'file' AND NOT (${clauses.length ? clauses.join(' OR ') : '0'})`)
    }
    if (q.extensions) {
      // 扩展名命中任一（domain rules.extensionOf 的等价译文，s35 逐一致比对）：
      // 尾段点后缀、大小写不敏感；点在首位（".hidden"）不是扩展名——LIKE 的 '%' 可匹配
      // 空首段，须显式排除首字符为 '.' 的行；末位点/无点自然不命中 `%.ext`。
      // 空数组 = 恒不命中 → `0` 占位（与 underAnyDir 空集同款）。
      const clauses = q.extensions.map(() => 'LOWER(i.title) LIKE ?')
      where.push(
        `i.kind = 'file' AND substr(i.title, 1, 1) <> '.' AND (${clauses.length ? clauses.join(' OR ') : '0'})`
      )
      for (const e of q.extensions) params.push(`%.${e.toLowerCase()}`)
    }
    if (q.directNodeStateIn) {
      // 直接节点状态派生（D18）：条件下沉，LIMIT 因此只作用于结果集
      where.push(
        `i.kind = 'file' AND EXISTS (SELECT 1 FROM pathNodes n WHERE n.workspaceId = ? AND n.state = ?` +
          ` AND n.dirPath = ${SqliteStore.parentDirExpr('i.sourceUri')})`
      )
      params.push(q.directNodeStateIn.workspaceId, q.directNodeStateIn.state)
    }
    if (q.contentHash) {
      where.push(`i.kind = 'file' AND i.contentHash = ?`)
      params.push(q.contentHash)
    }
    if (q.withAnyTag?.length) {
      where.push(`EXISTS (SELECT 1 FROM attachments a WHERE a.itemId = i.id AND a.tagId IN (${q.withAnyTag.map(() => '?').join(',')}))`)
      params.push(...q.withAnyTag)
    }
    if (q.withAllTags?.length) {
      where.push(
        `(SELECT COUNT(DISTINCT a.tagId) FROM attachments a WHERE a.itemId = i.id AND a.tagId IN (${q.withAllTags
          .map(() => '?')
          .join(',')})) = ${q.withAllTags.length}`
      )
      params.push(...q.withAllTags)
    }
    if (q.withoutAnyTag?.length) {
      where.push(
        `NOT EXISTS (SELECT 1 FROM attachments a WHERE a.itemId = i.id AND a.tagId IN (${q.withoutAnyTag
          .map(() => '?')
          .join(',')}))`
      )
      params.push(...q.withoutAnyTag)
    }
    if (q.withoutTags) {
      where.push('NOT EXISTS (SELECT 1 FROM attachments a WHERE a.itemId = i.id)')
    }
    return { where, params }
  }

  /** ORDER BY 表达式（`sourceUri` 对 anchor 取空串参与排序；与 memory 的 orderValue 同解）。 */
  private static orderExpr(order: ItemOrderField): string {
    switch (order) {
      case 'title':
        return 'i.title'
      case 'sourceUri':
        return "CASE WHEN i.kind = 'file' THEN i.sourceUri ELSE '' END"
      case 'fileModifiedAt':
        return "CASE WHEN i.kind = 'file' THEN COALESCE(i.fileModifiedAt, '') ELSE '' END"
      case 'fileCreatedAt':
        return "CASE WHEN i.kind = 'file' THEN COALESCE(i.fileCreatedAt, '') ELSE '' END"
      case 'mediaCreatedAt':
        return "CASE WHEN i.kind = 'file' THEN COALESCE(i.mediaCreatedAt, '') ELSE '' END"
      case 'size':
        return "CASE WHEN i.kind = 'file' THEN COALESCE(i.size, -1) ELSE -1 END"
      case 'resolution':
        return "CASE WHEN i.kind = 'file' THEN (COALESCE(i.width, 0) * COALESCE(i.height, 0)) ELSE -1 END"
      case 'duration':
        return "CASE WHEN i.kind = 'file' THEN COALESCE(i.duration, -1) ELSE -1 END"
      default:
        return 'i.createdAt'
    }
  }

  /** 顺序上下文下的**全部**命中 id（不含分页）——窗口定位（itemWindow）用。 */
  private orderedIds(q: ItemsQuery): string[] {
    const { where, params } = this.itemWhere(q)
    const sql =
      `SELECT i.id FROM items i${where.length ? ` WHERE ${where.join(' AND ')}` : ''}` +
      ` ORDER BY ${SqliteStore.orderExpr(q.order ?? 'createdAt')} ${
        q.orderDir === 'desc' ? 'DESC' : 'ASC'
      }, i.id ASC`
    return this.all(sql, params).map((r) => r.id as string)
  }

  /** id 列表 → 条目 + 标签（保持入参顺序）；分批绑定参数，防大库撞 SQLite 参数上限。 */
  private hydrate(ids: string[]): ItemHit[] {
    const byId = new Map<string, Row>()
    const tagsByItem = new Map<string, Tag[]>()
    for (const chunk of chunked(ids, SQL_PARAM_CHUNK)) {
      const marks = chunk.map(() => '?').join(',')
      for (const r of this.all(`SELECT * FROM items WHERE id IN (${marks})`, chunk)) {
        byId.set(r.id as string, r)
      }
      const tagRows = this.all(
        `SELECT a.itemId AS itemId, t.id AS id, t.name AS name, t.description AS description, t.dimensionId AS dimensionId, t.createdAt AS createdAt
         FROM attachments a JOIN tags t ON t.id = a.tagId
         WHERE a.itemId IN (${marks})`,
        chunk
      )
      for (const r of tagRows) {
        const itemId = r.itemId as string
        const list = tagsByItem.get(itemId) ?? []
        list.push(toTag(r))
        tagsByItem.set(itemId, list)
      }
    }
    return ids.map((id) => {
      const item = toItem(byId.get(id)!)
      const tags = (tagsByItem.get(id) ?? []).sort(compareTagName)
      return { item, tags }
    })
  }

  async queryItems(q: ItemsQuery = {}): Promise<ItemHit[]> {
    const { where, params } = this.itemWhere(q)
    let sql = `SELECT i.id FROM items i`
    if (where.length) sql += ` WHERE ${where.join(' AND ')}`
    sql += ` ORDER BY ${SqliteStore.orderExpr(q.order ?? 'createdAt')} ${
      q.orderDir === 'desc' ? 'DESC' : 'ASC'
    }, i.id ASC`
    if (q.limit !== undefined) {
      sql += ` LIMIT ?`
      params.push(q.limit)
      if (q.offset !== undefined) {
        sql += ` OFFSET ?`
        params.push(q.offset)
      }
    }

    const idRows = this.all(sql, params)
    if (idRows.length === 0) return []
    return this.hydrate(idRows.map((r) => r.id as string))
  }

  async itemWindow(q: ItemWindowQuery): Promise<ItemWindow> {
    // 定位锚条目需要完整 id 序列（只取 id，不取行与标签）；窗口内那几条才 hydrate。
    // 大库下这是 O(命中数) 的 id 扫描；要更省可走 keyset（排序键 + id 的复合游标），等真的卡再说。
    const ids = this.orderedIds(q.scope)
    const index = ids.indexOf(q.anchorId)
    if (index < 0) return { hits: [], index: -1, from: 0, total: ids.length }
    const from = Math.max(0, index - q.radius)
    const to = Math.min(ids.length, index + q.radius + 1)
    return { hits: this.hydrate(ids.slice(from, to)), index, from, total: ids.length }
  }

  async countItems(q: ItemsQuery = {}): Promise<number> {
    const { where, params } = this.itemWhere(q)
    const sql = `SELECT COUNT(*) AS n FROM items i${where.length ? ` WHERE ${where.join(' AND ')}` : ''}`
    const row = this.get(sql, params)
    return Number(row?.n ?? 0)
  }

  // ---- 挂载 ---------------------------------------------------------------

  async attachTag(itemId: Id, tagId: Id): Promise<void> {
    this.requireItem(itemId)
    this.requireTag(tagId)
    this.run('INSERT OR IGNORE INTO attachments (itemId, tagId) VALUES (?,?)', [itemId, tagId])
  }

  async detachTag(itemId: Id, tagId: Id): Promise<void> {
    this.requireItem(itemId)
    this.requireTag(tagId)
    this.run('DELETE FROM attachments WHERE itemId = ? AND tagId = ?', [itemId, tagId])
  }

  async listAttachments(opts?: { itemId?: Id; tagId?: Id }): Promise<ItemAttach[]> {
    const where: string[] = []
    const params: unknown[] = []
    if (opts?.itemId !== undefined) {
      where.push('itemId = ?')
      params.push(opts.itemId)
    }
    if (opts?.tagId !== undefined) {
      where.push('tagId = ?')
      params.push(opts.tagId)
    }
    const sql = `SELECT itemId, tagId FROM attachments${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY rowid`
    return this.all(sql, params).map((r) => ({ itemId: r.itemId as string, tagId: r.tagId as string }))
  }

  // ---- 标签关联 -----------------------------------------------------------

  async linkTag(fromId: Id, toId: Id): Promise<void> {
    if (isSelfLink(fromId, toId)) throw invalid('标签不能自关联')
    this.requireTag(fromId)
    this.requireTag(toId)
    this.run('INSERT OR IGNORE INTO taglinks (fromId, toId) VALUES (?,?)', [fromId, toId])
  }

  async unlinkTag(fromId: Id, toId: Id): Promise<void> {
    this.requireTag(fromId)
    this.requireTag(toId)
    this.run('DELETE FROM taglinks WHERE fromId = ? AND toId = ?', [fromId, toId])
  }

  async listTagLinks(opts?: { from?: Id; to?: Id }): Promise<TagLink[]> {
    const where: string[] = []
    const params: unknown[] = []
    if (opts?.from !== undefined) {
      where.push('fromId = ?')
      params.push(opts.from)
    }
    if (opts?.to !== undefined) {
      where.push('toId = ?')
      params.push(opts.to)
    }
    const sql = `SELECT fromId, toId FROM taglinks${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY rowid`
    return this.all(sql, params).map((r) => ({ from: r.fromId as string, to: r.toId as string }))
  }

  // ---- 声明 ---------------------------------------------------------------

  async declareTag(workspaceId: Id, tagId: Id): Promise<void> {
    this.requireWorkspace(workspaceId)
    this.requireTag(tagId)
    this.run('INSERT OR IGNORE INTO declarations (workspaceId, tagId) VALUES (?,?)', [workspaceId, tagId])
  }

  async undeclareTag(workspaceId: Id, tagId: Id): Promise<void> {
    this.requireWorkspace(workspaceId)
    this.requireTag(tagId)
    this.run('DELETE FROM declarations WHERE workspaceId = ? AND tagId = ?', [workspaceId, tagId])
  }

  async listDeclarations(opts?: { workspaceId?: Id; tagId?: Id }): Promise<Declaration[]> {
    const where: string[] = []
    const params: unknown[] = []
    if (opts?.workspaceId !== undefined) {
      where.push('workspaceId = ?')
      params.push(opts.workspaceId)
    }
    if (opts?.tagId !== undefined) {
      where.push('tagId = ?')
      params.push(opts.tagId)
    }
    const sql = `SELECT workspaceId, tagId FROM declarations${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY rowid`
    return this.all(sql, params).map((r) => ({ workspaceId: r.workspaceId as string, tagId: r.tagId as string }))
  }

  // ---- 工作区 -------------------------------------------------------------

  async createWorkspace(input: NewWorkspace): Promise<Workspace> {
    if (this.idExists('workspaces', input.id)) throw conflict(`工作区 id 重复：${input.id}`)
    const ws: Workspace = { id: input.id, name: input.name, createdAt: input.createdAt }
    this.run('INSERT INTO workspaces (id, name, createdAt) VALUES (?,?,?)', [ws.id, ws.name, ws.createdAt])
    return ws
  }

  async deleteWorkspace(id: Id): Promise<void> {
    if (this.run('DELETE FROM workspaces WHERE id = ?', [id]).changes === 0) throw notFound('工作区', id)
  }

  async getWorkspace(id: Id): Promise<Workspace | null> {
    const row = this.get('SELECT * FROM workspaces WHERE id = ?', [id])
    return row ? toWorkspace(row) : null
  }

  async listWorkspaces(): Promise<Workspace[]> {
    return this.all('SELECT * FROM workspaces', []).map(toWorkspace).sort(byNameAsc)
  }

  // ---- 来源根与路径节点 -----------------------------------------------------

  async addWorkspaceRoot(workspaceId: Id, path: string): Promise<void> {
    this.requireWorkspace(workspaceId)
    this.run('INSERT OR IGNORE INTO workspaceRoots (workspaceId, path) VALUES (?,?)', [workspaceId, path])
  }

  async removeWorkspaceRoot(workspaceId: Id, path: string): Promise<void> {
    // 两语句（根行 + 整棵节点树）包内部事务：自立原子性（审计 #5 小项）
    this.inTx(() => {
      this.requireWorkspace(workspaceId)
      this.run('DELETE FROM workspaceRoots WHERE workspaceId = ? AND path = ?', [workspaceId, path])
      // 删该来源根下的整棵节点树（dirPath == path 或其下）；路径段匹配的 SQL 译文（domain/paths.isUnderDir）
      const prefix = `${path}/`
      this.run('DELETE FROM pathNodes WHERE workspaceId = ? AND (dirPath = ? OR substr(dirPath, 1, ?) = ?)', [
        workspaceId,
        path,
        prefix.length,
        prefix,
      ])
    })
  }

  async listWorkspaceRoots(workspaceId: Id): Promise<WorkspaceRoot[]> {
    const rows = this.all('SELECT workspaceId, path FROM workspaceRoots WHERE workspaceId = ? ORDER BY path ASC', [
      workspaceId,
    ])
    return rows.map((r) => ({ workspaceId: r.workspaceId as string, path: r.path as string }))
  }

  async ensurePathNode(workspaceId: Id, dirPath: string, state: NodeState = 'included'): Promise<void> {
    this.requireWorkspace(workspaceId)
    this.run('INSERT OR IGNORE INTO pathNodes (workspaceId, dirPath, state) VALUES (?,?,?)', [
      workspaceId,
      dirPath,
      state,
    ])
  }

  async deletePathNode(workspaceId: Id, dirPath: string): Promise<void> {
    this.run('DELETE FROM pathNodes WHERE workspaceId = ? AND dirPath = ?', [workspaceId, dirPath])
  }

  async setPathNodeState(workspaceId: Id, dirPath: string, state: NodeState): Promise<void> {
    if (this.run('UPDATE pathNodes SET state = ? WHERE workspaceId = ? AND dirPath = ?', [state, workspaceId, dirPath]).changes === 0) {
      throw notFound('路径节点', dirPath)
    }
  }

  async listPathNodes(opts?: { workspaceId?: Id; dirPrefix?: string }): Promise<PathNode[]> {
    const where: string[] = []
    const params: unknown[] = []
    if (opts?.workspaceId !== undefined) {
      where.push('workspaceId = ?')
      params.push(opts.workspaceId)
    }
    if (opts?.dirPrefix !== undefined) {
      const prefix = `${opts.dirPrefix}/`
      where.push('(dirPath = ? OR substr(dirPath, 1, ?) = ?)')
      params.push(opts.dirPrefix, prefix.length, prefix)
    }
    const sql = `SELECT workspaceId, dirPath, state FROM pathNodes${
      where.length ? ` WHERE ${where.join(' AND ')}` : ''
    } ORDER BY dirPath ASC`
    return this.all(sql, params).map((r) => ({
      workspaceId: r.workspaceId as string,
      dirPath: r.dirPath as string,
      state: r.state as NodeState,
    }))
  }

  // ---- 退役根（来源根的卸载记录） -----------------------------------------

  async addRetiredRoot(row: RetiredRoot): Promise<void> {
    this.requireWorkspace(row.workspaceId)
    this.run(
      `INSERT INTO retiredRoots (workspaceId, path, retiredAt) VALUES (?,?,?)
       ON CONFLICT(workspaceId, path) DO UPDATE SET retiredAt = excluded.retiredAt`,
      [row.workspaceId, row.path, row.retiredAt]
    )
  }

  async listRetiredRoots(opts?: { workspaceId?: Id }): Promise<RetiredRoot[]> {
    const where: string[] = []
    const params: unknown[] = []
    if (opts?.workspaceId !== undefined) {
      where.push('workspaceId = ?')
      params.push(opts.workspaceId)
    }
    const sql = `SELECT workspaceId, path, retiredAt FROM retiredRoots${
      where.length ? ` WHERE ${where.join(' AND ')}` : ''
    } ORDER BY retiredAt ASC, path ASC`
    return this.all(sql, params).map((r) => ({
      workspaceId: r.workspaceId as string,
      path: r.path as string,
      retiredAt: r.retiredAt as string,
    }))
  }

  async removeRetiredRoot(workspaceId: Id, path: string): Promise<void> {
    this.run('DELETE FROM retiredRoots WHERE workspaceId = ? AND path = ?', [workspaceId, path])
  }

  // ---- 作品 ---------------------------------------------------------------

  async createCollection(input: NewCollection): Promise<Collection> {
    this.requireItem(input.anchorItemId)
    if (this.idExists('collections', input.id)) throw conflict(`作品 id 重复：${input.id}`)
    const c: Collection = { id: input.id, name: input.name, anchorItemId: input.anchorItemId, createdAt: input.createdAt }
    this.run('INSERT INTO collections (id, name, anchorItemId, createdAt) VALUES (?,?,?,?)', [
      c.id,
      c.name,
      c.anchorItemId,
      c.createdAt,
    ])
    return c
  }

  async renameCollection(id: Id, name: string): Promise<void> {
    if (this.run('UPDATE collections SET name = ? WHERE id = ?', [name, id]).changes === 0) throw notFound('作品', id)
  }

  async deleteCollection(id: Id): Promise<void> {
    if (this.run('DELETE FROM collections WHERE id = ?', [id]).changes === 0) throw notFound('作品', id)
  }

  async getCollection(id: Id): Promise<Collection | null> {
    const row = this.get('SELECT * FROM collections WHERE id = ?', [id])
    return row ? toCollection(row) : null
  }

  async listCollections(): Promise<Collection[]> {
    return this.all('SELECT * FROM collections', []).map(toCollection).sort(byNameAsc)
  }

  async appendCollectionMember(collectionId: Id, itemId: Id): Promise<void> {
    this.requireCollection(collectionId)
    this.requireItem(itemId)
    const exists = this.get('SELECT 1 AS x FROM collectionMembers WHERE collectionId = ? AND itemId = ?', [
      collectionId,
      itemId,
    ])
    if (exists) return
    const max = this.get('SELECT COALESCE(MAX(position), -1) AS m FROM collectionMembers WHERE collectionId = ?', [
      collectionId,
    ])
    const position = Number(max?.m ?? -1) + 1
    this.run('INSERT INTO collectionMembers (collectionId, itemId, position) VALUES (?,?,?)', [
      collectionId,
      itemId,
      position,
    ])
  }

  async removeCollectionMember(collectionId: Id, itemId: Id): Promise<void> {
    this.requireCollection(collectionId)
    this.requireItem(itemId)
    this.inTx(() => {
      const removed = this.run('DELETE FROM collectionMembers WHERE collectionId = ? AND itemId = ?', [
        collectionId,
        itemId,
      ]).changes
      if (removed === 0) return
      // 压实位置
      const rows = this.all(
        'SELECT itemId, position FROM collectionMembers WHERE collectionId = ? ORDER BY position ASC',
        [collectionId]
      )
      rows.forEach((row, i) => {
        if (Number(row.position) !== i) {
          this.run('UPDATE collectionMembers SET position = ? WHERE collectionId = ? AND itemId = ?', [
            i,
            collectionId,
            row.itemId,
          ])
        }
      })
    })
  }

  async reorderCollectionMembers(collectionId: Id, orderedItemIds: Id[]): Promise<void> {
    this.requireCollection(collectionId)
    const current = this.all(
      'SELECT itemId FROM collectionMembers WHERE collectionId = ? ORDER BY position ASC',
      [collectionId]
    ).map((r) => r.itemId as string)
    if (!isPermutationOf(current, orderedItemIds)) throw invalid('重排必须恰好是当前成员集合的一个排列')
    this.inTx(() => {
      orderedItemIds.forEach((itemId, i) => {
        this.run('UPDATE collectionMembers SET position = ? WHERE collectionId = ? AND itemId = ?', [
          i,
          collectionId,
          itemId,
        ])
      })
    })
  }

  async listCollectionMemberships(opts?: { collectionId?: Id; itemId?: Id }): Promise<CollectionMember[]> {
    const where: string[] = []
    const params: unknown[] = []
    if (opts?.collectionId !== undefined) {
      where.push('collectionId = ?')
      params.push(opts.collectionId)
    }
    if (opts?.itemId !== undefined) {
      where.push('itemId = ?')
      params.push(opts.itemId)
    }
    const sql = `SELECT collectionId, itemId, position FROM collectionMembers${
      where.length ? ` WHERE ${where.join(' AND ')}` : ''
    } ORDER BY position ASC`
    return this.all(sql, params).map((r) => ({
      collectionId: r.collectionId as string,
      itemId: r.itemId as string,
      position: Number(r.position),
    }))
  }

  // ---- 组 ---------------------------------------------------------------

  async createGroup(input: NewGroup): Promise<Group> {
    if (this.idExists('groups', input.id)) throw conflict(`组 id 重复：${input.id}`)
    const g: Group = { id: input.id, name: input.name, createdAt: input.createdAt }
    this.run('INSERT INTO groups (id, name, createdAt) VALUES (?,?,?)', [g.id, g.name, g.createdAt])
    return g
  }

  async renameGroup(id: Id, name: string): Promise<void> {
    if (this.run('UPDATE groups SET name = ? WHERE id = ?', [name, id]).changes === 0) throw notFound('组', id)
  }

  async deleteGroup(id: Id): Promise<void> {
    if (this.run('DELETE FROM groups WHERE id = ?', [id]).changes === 0) throw notFound('组', id)
  }

  async getGroup(id: Id): Promise<Group | null> {
    const row = this.get('SELECT * FROM groups WHERE id = ?', [id])
    return row ? toGroup(row) : null
  }

  async listGroups(): Promise<Group[]> {
    return this.all('SELECT * FROM groups', []).map(toGroup).sort(byNameAsc)
  }

  async addGroupMember(groupId: Id, tagId: Id): Promise<void> {
    this.requireGroup(groupId)
    this.requireTag(tagId)
    this.run('INSERT OR IGNORE INTO groupMembers (groupId, tagId) VALUES (?,?)', [groupId, tagId])
  }

  async removeGroupMember(groupId: Id, tagId: Id): Promise<void> {
    this.requireGroup(groupId)
    this.requireTag(tagId)
    this.run('DELETE FROM groupMembers WHERE groupId = ? AND tagId = ?', [groupId, tagId])
  }

  async listGroupMemberships(opts?: { groupId?: Id; tagId?: Id }): Promise<GroupMember[]> {
    const where: string[] = []
    const params: unknown[] = []
    if (opts?.groupId !== undefined) {
      where.push('groupId = ?')
      params.push(opts.groupId)
    }
    if (opts?.tagId !== undefined) {
      where.push('tagId = ?')
      params.push(opts.tagId)
    }
    const sql = `SELECT groupId, tagId FROM groupMembers${
      where.length ? ` WHERE ${where.join(' AND ')}` : ''
    } ORDER BY rowid`
    return this.all(sql, params).map((r) => ({ groupId: r.groupId as string, tagId: r.tagId as string }))
  }

  // ---- 维度（tag 的属性轴） ----------------------------------------------

  async createDimension(input: NewDimension): Promise<Dimension> {
    if (this.idExists('dimensions', input.id)) throw conflict(`维度 id 重复：${input.id}`)
    if (this.dimensionNameExists(input.name)) throw conflict(`维度名已存在：${input.name}`)
    const d: Dimension = { id: input.id, name: input.name, order: input.order }
    this.run('INSERT INTO dimensions (id, name, "order") VALUES (?,?,?)', [d.id, d.name, d.order])
    return d
  }

  async renameDimension(id: Id, name: string): Promise<void> {
    if (!this.idExists('dimensions', id)) throw notFound('维度', id)
    // 同名冲突（自身除外）：唯一索引 ux_dimensions_name 会拦，这里预检给出干净 CONFLICT
    const taken = this.get(
      'SELECT id FROM dimensions WHERE LOWER(TRIM(name)) = LOWER(?) AND id != ?',
      [name, id]
    )
    if (taken != null) throw conflict(`维度名已存在：${name}`)
    this.run('UPDATE dimensions SET name = ? WHERE id = ?', [name, id])
  }

  async deleteDimension(id: Id): Promise<void> {
    if (this.run('DELETE FROM dimensions WHERE id = ?', [id]).changes === 0) throw notFound('维度', id)
  }

  async listDimensions(): Promise<Dimension[]> {
    return this.all('SELECT * FROM dimensions', [])
      .map(toDimension)
      .sort((a, b) => a.order - b.order || compareTagName(a, b))
  }

  async reorderDimensions(orderedIds: Id[]): Promise<void> {
    const current = this.all('SELECT id FROM dimensions', []).map((r) => r.id as string)
    if (!isPermutationOf(current, orderedIds)) throw invalid('重排必须恰好是当前维度集合的一个排列')
    this.inTx(() => {
      orderedIds.forEach((id, i) => {
        this.run('UPDATE dimensions SET "order" = ? WHERE id = ?', [i, id])
      })
    })
  }

  async clearTagDimension(dimensionId: Id): Promise<void> {
    this.run('UPDATE tags SET dimensionId = NULL WHERE dimensionId = ?', [dimensionId])
  }

  async setTagDimension(tagId: Id, dimensionId: Id | null): Promise<void> {
    this.requireTag(tagId)
    if (dimensionId != null) this.requireDimension(dimensionId)
    this.inTx(() => {
      this.run('UPDATE tags SET dimensionId = ? WHERE id = ?', [dimensionId, tagId])
    })
  }

  // ---- 内部辅助 -----------------------------------------------------------

  private run(sql: string, params: unknown[]) {
    return this.db.prepare(sql).run(...params)
  }

  private get(sql: string, params: unknown[]): Row | null {
    const row = this.db.prepare(sql).get(...params)
    return row ? (row as Row) : null
  }

  private all(sql: string, params: unknown[]): Row[] {
    return this.db.prepare(sql).all(...params) as Row[]
  }

  private idExists(table: string, id: Id): boolean {
    return this.get(`SELECT 1 AS x FROM ${table} WHERE id = ?`, [id]) !== null
  }

  private tagNameExists(name: string): boolean {
    // 等价译文（domain/rules.tagNameTaken）——唯一索引 ux_tags_name 是这条判定的存储侧落点
    return this.get('SELECT 1 AS x FROM tags WHERE LOWER(TRIM(name)) = LOWER(?)', [name]) !== null
  }

  private dimensionNameExists(name: string): boolean {
    // 等价译文（domain/rules.dimensionNameTaken）——唯一索引 ux_dimensions_name 是这条判定的存储侧落点
    return this.get('SELECT 1 AS x FROM dimensions WHERE LOWER(TRIM(name)) = LOWER(?)', [name]) !== null
  }

  private requireDimension(id: Id): void {
    if (!this.idExists('dimensions', id)) throw notFound('维度', id)
  }

  private requireTag(id: Id): void {
    if (!this.idExists('tags', id)) throw notFound('标签', id)
  }

  private requireItem(id: Id): void {
    if (!this.idExists('items', id)) throw notFound('条目', id)
  }

  private requireWorkspace(id: Id): void {
    if (!this.idExists('workspaces', id)) throw notFound('工作区', id)
  }

  private requireCollection(id: Id): void {
    if (!this.idExists('collections', id)) throw notFound('作品', id)
  }

  private requireGroup(id: Id): void {
    if (!this.idExists('groups', id)) throw notFound('组', id)
  }
}

/** 以注入驱动建 Store（node:sqlite 或 better-sqlite3，由调用方决定）。 */
export function createSqliteStoreFromDriver(db: SyncSqlite): Store {
  return new SqliteStore(db)
}
