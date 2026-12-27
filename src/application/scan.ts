/**
 * 收录扫描（应用层用例：路径节点 + 条目处理；遍历与文件 IO 仍在同一事务内）。
 *
 * 触发：手动、对单个工作区、整树、幂等 diff（重扫可任意重复）。
 * 产物：
 * - 路径节点：按工作区 × 目录路径确保存在（缺省 included，不改动既有 excluded）；
 *   已消失的 included 节点行删除，excluded 行保留用户排除意图；不可读子树不参与清理。
 * - 条目：file 条目按 sourceUri 全局唯一 upsert——存在则更新文件事实
 *   （哈希/大小/修改时间；缺失后再现恢复 active），缺则创建（title = 文件名）；
 *   新路径若与某条目同 contentHash（且其旧路径确已不在磁盘）→ **认领**：
 *   原条目改写路径并恢复 active（标签/作品成员随条目 id 原样保留，即"移动语义"）。
 *   候选池收快照里**全部**带内容签名的条目（不只 missing）：移动发生在两次扫描之间时
 *   原条目此刻还是 active，若只认 missing，它要等本次消失判定才标 missing，而新路径
 *   那时已建成新条目——缺失与新增并存且不再收敛。认领时逐个验"旧路径确已不在"，
 *   还活着的候选（同内容的另一份拷贝）验不过，天然落到"新建"。
 * - 消失策略（可配置，默认 keep）：文件/目录在磁盘消失 →
 *   keep = 条目标记 missing 保留（标签是用户资产）；discard = 删除条目及全部关联。
 *
 * 容错（D24）：目录不可读 → 产出错误条目并跳过其子树；文件级 IO（stat/hash/readHead）失败
 * → 跳过该文件并计入摘要。两者一律**不参与消失判定**——读不到 ≠ 已消失。
 * 消失判定另有两条纪律：用户排除的目录节点行**保留**（排除意图是用户资产，D27）；
 * 目录重现时其排除状态因此仍在。
 * 判定时刻同规则收口：消失判定逐条 stat 走 FsStat 三态——absent 才算消失，
 * unreadable（walk 之后才变不可读）退出判定计入 `itemsUnjudged`（宁误保留不误删）。
 *
 * 浏览可见性派生所需节点状态即由本用例维护；挂载/卸载来源根也在此（薄封装）。
 */

import type { FileItem, Id, NodeState } from '../domain/index.ts'
import type { FileSystem, FsStat, Store } from '../ports/index.ts'
import type { AppServices } from './services.ts'
import { basename, isUnderDir } from './paths.ts'
import { isImageFile, parseImageCreatedAt, parseImageSize } from './mediaMeta.ts'
import { deleteItemIn } from './cascade.ts'

export type MissingPolicy = 'keep' | 'discard'

/** 最小取消信号接口（AbortSignal 结构子类型，零 DOM 依赖）。 */
export interface ScanCancelSignal {
  readonly aborted: boolean
}

export interface ScanOptions {
  /** 文件/目录消失时的处理；缺省 keep（标记 missing）。 */
  missing?: MissingPolicy
  /** 取消信号：触发后停止继续遍历/采集并跳过消失判定，已提交批次保留。 */
  signal?: ScanCancelSignal
}

export interface ScanSummary {
  scannedRoots: number
  nodesCreated: number
  nodesRemoved: number
  itemsCreated: number
  /** 新路径认领同 contentHash 且旧路径确已消失的条目（可仍为 active）；不计入 created。 */
  itemsRelocated: number
  itemsUpdated: number
  itemsMissing: number
  itemsDiscarded: number
  /** 用户主动取消时置为 true（已提交批次保留，未扫完的目录不作消失判定）。 */
  cancelled?: boolean
  /**
   * 消失判定时读不到（stat → unreadable）而退出判定的条目数：
   * 读不到 ≠ 已消失（D24），这些条目不改状态、不删除，留给下次扫描。
   */
  itemsUnjudged: number
  /**
   * 本次不可读的目录数（权限/IO/根不存在）：其子树被跳过。
   * 这些子树**不参与消失判定**（节点行保留、条目不改状态），故摘要里的 missing/removed 不含它们。
   */
  dirsUnreadable: number
  /**
   * 本次不可读的文件数（遍历见到、但 stat/hash/readHead 失败的单个文件）。
   * 读不到 ≠ 已消失：这些文件既不建/更新条目，也不参与消失判定；下次扫描再说。
   */
  filesUnreadable: number
}

/** 单文件事实采集结果：正常 / 采集期间已消失 / 读不到（IO 失败）。 */
type FileFacts =
  | {
      kind: 'ok'
      hash: string
      size: number | null
      modifiedAt: string | null
      fileCreatedAt: string | null
      mediaCreatedAt: string | null
      width: number | null
      height: number | null
    }
  | { kind: 'gone' }
  | { kind: 'unreadable'; message: string }

/**
 * 从同哈希候选组里取出第一个"旧路径确已不在磁盘"的条目（就地出列）。
 * stat 失败按"不可认领"处理——读不到 ≠ 已消失，宁可新建也不让扫描失败（D24 同一保守原则）。
 */
async function takeClaimable(
  candidates: FileItem[] | undefined,
  claimedIds: Set<string>,
  fs: FileSystem
): Promise<FileItem | null> {
  if (candidates == null) return null
  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i]
    if (candidate == null || claimedIds.has(candidate.id)) continue
    let gone = false
    try {
      gone = (await fs.stat(candidate.sourceUri)).status === 'absent'
    } catch {
      gone = false
    }
    if (gone) {
      candidates.splice(i, 1)
      return candidate
    }
  }
  return null
}

const SCAN_IO_CONCURRENCY = 12
const SCAN_COMMIT_BATCH = 200

/** 按受控并发度执行异步映射，输出与输入严格保序。 */
async function mapConcurrent<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return []
  const results = new Array<R>(items.length)
  let cursor = 0
  const workerCount = Math.min(concurrency, items.length)
  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      const index = cursor++
      if (index >= items.length) return
      results[index] = await fn(items[index]!)
    }
  })
  await Promise.all(workers)
  return results
}

/**
 * 采集单文件事实（stat + 内容签名 + 图片固有尺寸）。
 * 单点失败只影响该文件：消失 → gone（交给消失判定按策略处理）；IO 失败 → unreadable。
 */
async function readFileFacts(fs: FileSystem, path: string): Promise<FileFacts> {
  try {
    const stat: FsStat = await fs.stat(path)
    if (stat.status === 'absent') return { kind: 'gone' }
    if (stat.status === 'unreadable') return { kind: 'unreadable', message: stat.message ?? '未知原因' }
    const hash = await fs.hash(path)
    // 图片：读文件头解析固有尺寸与 EXIF 拍摄时间（失败 → null 缺省）
    let width: number | null = null
    let height: number | null = null
    let mediaCreatedAt: string | null = null
    if (isImageFile(basename(path))) {
      const head = await fs.readHead(path, 65536)
      const dims = parseImageSize(head)
      width = dims?.width ?? null
      height = dims?.height ?? null
      mediaCreatedAt = parseImageCreatedAt(head)
    }
    return {
      kind: 'ok',
      hash,
      size: stat.size ?? null,
      modifiedAt: stat.modifiedAt ?? null,
      fileCreatedAt: stat.birthtime ?? null,
      mediaCreatedAt,
      width,
      height,
    }
  } catch (error) {
    return { kind: 'unreadable', message: error instanceof Error ? error.message : String(error) }
  }
}

export async function scanWorkspace(
  svc: AppServices,
  fs: FileSystem,
  workspaceId: Id,
  options: ScanOptions = {}
): Promise<ScanSummary> {
  const policy = options.missing ?? 'keep'
  const summary: ScanSummary = {
    scannedRoots: 0,
    nodesCreated: 0,
    nodesRemoved: 0,
    itemsCreated: 0,
    itemsRelocated: 0,
    itemsUpdated: 0,
    itemsMissing: 0,
    itemsDiscarded: 0,
    itemsUnjudged: 0,
    dirsUnreadable: 0,
    filesUnreadable: 0,
  }

  const roots = (await svc.store.listWorkspaceRoots(workspaceId)).map((r) => r.path)
  summary.scannedRoots = roots.length
  if (roots.length === 0) return summary

  // 扫描前快照：既有节点集（含状态：消失判定要跳过用户排除的行） + 各来源根下的既有 file 条目
  const nodesBefore = new Map<string, NodeState>(
    (await svc.store.listPathNodes({ workspaceId })).map((n) => [n.dirPath, n.state])
  )
  const itemByUri = new Map<string, FileItem>()
  for (const root of roots) {
    for (const hit of await svc.store.queryItems({ underDirPath: root })) {
      if (hit.item.kind === 'file') itemByUri.set(hit.item.sourceUri, hit.item)
    }
  }
  // 认领候选：快照中带内容签名的条目按 contentHash 分组（同哈希一组，认领时逐个验旧路径）。
  // 只认 missing 会在"移动后单次扫描"场景失灵（见文件头注释），故 active 也入池——
  // 安全性由认领时的旧路径检查保证：还活着的候选验不过。
  const candidatesByHash = new Map<string, FileItem[]>()
  for (const item of itemByUri.values()) {
    if (item.contentHash == null) continue
    const group = candidatesByHash.get(item.contentHash)
    if (group != null) group.push(item)
    else candidatesByHash.set(item.contentHash, [item])
  }
  const claimedIds = new Set<string>()

  const visitedDirs = new Set<string>()
  /** 本次不可读的目录：其子树不参与消失判定（无法区分"消失"与"读不到"）。 */
  const unreadableDirs: string[] = []
  /** 本次不可读的文件：同样不参与消失判定（D24 的文件级同规则）。 */
  const unreadableFiles = new Set<string>()
  const underUnreadable = (path: string): boolean =>
    unreadableDirs.some((dir) => isUnderDir(dir, path))
  const now = svc.clock.now()

  const signal = options.signal
  const isAborted = (): boolean => signal?.aborted === true

  const ensureDir = async (db: Store, dir: string): Promise<void> => {
    if (!nodesBefore.has(dir)) {
      summary.nodesCreated++
      nodesBefore.set(dir, 'included')
    }
    await db.ensurePathNode(workspaceId, dir)
  }

  for (const root of roots) {
    if (isAborted()) {
      summary.cancelled = true
      return summary
    }

    const dirs: string[] = [root]
    const files: string[] = []
    for await (const entry of fs.walk(root)) {
      if (isAborted()) {
        summary.cancelled = true
        return summary
      }
      if (entry.kind === 'dir') dirs.push(entry.path)
      else if (entry.kind === 'error') {
        // 不可读子树：跳过并在摘要里报数（不影响其余部分，也不参与消失判定）
        unreadableDirs.push(entry.path)
        summary.dirsUnreadable++
        console.warn(`[scan] 目录不可读，已跳过其子树：${entry.path}（${entry.message ?? '未知原因'}）`)
      } else files.push(entry.path)
    }

    // 阶段一：目录节点分批落库（短写事务，不长期锁死并发读写）
    for (let start = 0; start < dirs.length; start += SCAN_COMMIT_BATCH) {
      if (isAborted()) {
        summary.cancelled = true
        return summary
      }
      const dirBatch = dirs.slice(start, start + SCAN_COMMIT_BATCH)
      await svc.store.transaction(async (db) => {
        for (const dir of dirBatch) {
          await ensureDir(db, dir)
          visitedDirs.add(dir)
        }
      })
    }

    // 阶段二：每批并发采集文件事实（事务外 IO），完成后开短写事务落库提交
    for (let start = 0; start < files.length; start += SCAN_COMMIT_BATCH) {
      if (isAborted()) {
        summary.cancelled = true
        return summary
      }
      const batchFiles = files.slice(start, start + SCAN_COMMIT_BATCH)
      const fileFacts = await mapConcurrent(batchFiles, SCAN_IO_CONCURRENCY, (path) =>
        isAborted() ? Promise.resolve<FileFacts>({ kind: 'gone' }) : readFileFacts(fs, path)
      )
      if (isAborted()) {
        summary.cancelled = true
        return summary
      }

      // 认领判定（fs.stat）在事务外完成，避免短写事务内再做同步/异步盘查
      const claimMatches = new Array<FileItem | null>(batchFiles.length).fill(null)
      for (let i = 0; i < batchFiles.length; i++) {
        const path = batchFiles[i]!
        const facts = fileFacts[i]!
        if (facts.kind !== 'ok') continue
        if (!itemByUri.has(path)) {
          claimMatches[i] = await takeClaimable(candidatesByHash.get(facts.hash), claimedIds, fs)
          if (claimMatches[i] != null) claimedIds.add(claimMatches[i]!.id)
        }
      }

      await svc.store.transaction(async (db) => {
        for (let i = 0; i < batchFiles.length; i++) {
          const path = batchFiles[i]!
          const facts = fileFacts[i]!
          if (facts.kind === 'gone') continue
          if (facts.kind === 'unreadable') {
            unreadableFiles.add(path)
            summary.filesUnreadable++
            console.warn(`[scan] 文件不可读，本次跳过：${path}（${facts.message}）`)
            continue
          }
          const { hash, size, modifiedAt, fileCreatedAt, mediaCreatedAt, width, height } = facts
          const existing = itemByUri.get(path)
          if (!existing) {
            const claimable = claimMatches[i]
            if (claimable != null) {
              await db.updateItem(claimable.id, {
                title: basename(path),
                sourceUri: path,
                status: 'active',
                contentHash: hash,
                size,
                fileModifiedAt: modifiedAt,
                fileCreatedAt,
                mediaCreatedAt,
                width,
                height,
              })
              summary.itemsRelocated++
            } else {
              const item: FileItem = {
                kind: 'file',
                id: svc.idGen.newId(),
                title: basename(path),
                sourceUri: path,
                contentHash: hash,
                size,
                fileModifiedAt: modifiedAt,
                fileCreatedAt,
                mediaCreatedAt,
                status: 'active',
                createdAt: now,
                width,
                height,
              }
              await db.createItem(item)
              summary.itemsCreated++
            }
          } else {
            const changed =
              existing.status !== 'active' ||
              existing.contentHash !== hash ||
              existing.size !== size ||
              existing.fileModifiedAt !== modifiedAt ||
              (existing.fileCreatedAt ?? null) !== fileCreatedAt ||
              (existing.mediaCreatedAt ?? null) !== mediaCreatedAt ||
              (existing.width ?? null) !== width ||
              (existing.height ?? null) !== height
            if (changed) {
              await db.updateItem(existing.id, {
                status: 'active',
                contentHash: hash,
                size,
                fileModifiedAt: modifiedAt,
                fileCreatedAt,
                mediaCreatedAt,
                width,
                height,
              })
              summary.itemsUpdated++
            }
          }
        }
      })
    }
  }

  if (isAborted()) {
    summary.cancelled = true
    return summary
  }

  // 阶段三：全量正常扫完后，才执行消失目录与消失条目判定（中途取消绝不误判未扫目录）
  const missingCandidates: Array<[string, FileItem]> = []
  for (const [uri, item] of itemByUri) {
    if (claimedIds.has(item.id)) continue
    if (underUnreadable(uri) || unreadableFiles.has(uri)) continue
    missingCandidates.push([uri, item])
  }
  const missingStats = await mapConcurrent(missingCandidates, SCAN_IO_CONCURRENCY, ([uri]) => fs.stat(uri))

  await svc.store.transaction(async (db) => {
    for (const [dir, state] of nodesBefore) {
      const underRoot = roots.some((root) => isUnderDir(root, dir))
      if (!underRoot || visitedDirs.has(dir) || underUnreadable(dir)) continue
      if (state === 'excluded') continue
      await db.deletePathNode(workspaceId, dir)
      summary.nodesRemoved++
    }

    for (let i = 0; i < missingCandidates.length; i++) {
      const [uri, item] = missingCandidates[i]!
      const stat = missingStats[i]!
      if (stat.status === 'exists') continue
      if (stat.status === 'unreadable') {
        summary.itemsUnjudged++
        console.warn(`[scan] 条目读不到（退出消失判定，不作消失处理）：${uri}（${stat.message ?? '未知原因'}）`)
        continue
      }
      if (policy === 'keep') {
        if (item.status !== 'missing') {
          await db.updateItem(item.id, { status: 'missing' })
          summary.itemsMissing++
        }
      } else {
        summary.itemsDiscarded++
        await deleteItemIn(db, item.id)
      }
    }
  })

  return summary
}
