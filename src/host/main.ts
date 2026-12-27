/**
 * Electron 主进程：宿主的装配点（唯一允许接触 SQLite 驱动 / node:fs / electron 的地方）。
 *
 * 职责：
 * - 组装 AppServices：SqliteStore（better-sqlite3 真实库文件）+ 真时钟 + UUID；
 * - 用「用例窄桥」注册 IPC 端点（契约见 ipc.ts），统一结果信封与 D9 错误转译；
 * - 创建隔离窗口（contextIsolation，渲染层无 Node；preload 仅暴露 window.taghit）。
 *
 * 开发态：TAGHIT_RENDERER_URL（缺省 http://localhost:5173）指向渲染 dev server；
 * 打包态改 loadFile 本地产物。真实 node:fs 由扫描端点按需注入（NodeFileSystem 已就绪）。
 */

import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync, writeSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from 'electron'
import { DomainError } from '../domain/index.ts'
import { createSqliteStoreFromDriver } from '../adapters/sqlite/store.ts'
import { createNodeFileSystem } from '../adapters/node/index.ts'
import { openSqlite } from './sqliteDriver.ts'
import { registerPrivilegedSchemes, registerTaghitFileProtocol } from './protocol.ts'
import { invalidateAllowedRoots, isPathAllowed } from './pathGate.ts'
import { startFileDrag } from './drag.ts'
import { applyZipUpdate } from './appUpdater.ts'
import { isAudioExt, readAudioMeta } from './media/audioMeta.ts'
import { extractVideoThumbnail } from './media/videoThumb.ts'
import { buildSnapshot, DiagnosticsEventLog, staticFacts } from './diagnostics.ts'
import { TEXT_MAX_BYTES } from '../application/content.ts'
import {
  appendCollectionMember,
  browseWorkspace,
  createCollection,
  createDimension,
  createGroup,
  createTag,
  createWorkspace,
  declareTag,
  declaredTagIds,
  getTagProfile,
  setTagProfile,
  tagPairStats,
  tagStats,
  updateTagDescription,
  deleteCollectionCascade,
  deleteDimensionCascade,
  deleteGroupCascade,
  deleteItemCascade,
  deleteTagCascade,
  deleteWorkspaceCascade,
  addGroupMember,
  listDimensions,
  listGroupMemberships,
  listGroups,
  getWorkspace,
  itemWindow,
  listWorkspaceNodes,
  listWorkspaceRoots,
  listWorkspaces,
  mountWorkspaceRoot,
  moveFsEntry,
  readItemText,
  recordThumbnail,
  removeCollectionMember,
  removeGroupMember,
  renameCollection,
  renameDimension,
  renameGroup,
  reorderCollectionMembers,
  reorderDimensions,
  scanWorkspace,
  searchTags,
  setNodeState,
  setSubtreeState,
  setTagDimension,
  tagItem,
  tagItems,
  trashFsEntry,
  undeclareTag,
  unmountWorkspaceRoot,
  visibilitySummary,
  untagItem,
  untagItems,
  queryItems,
  rootManagement,
  cleanupDetachedItems,
  repairLegacyPaths,
} from '../application/index.ts'
import type { AppServices, ItemContext, ScanOptions } from '../application/index.ts'
import type { Id, TagProfile } from '../domain/index.ts'
import type { ItemsQuery } from '../ports/index.ts'
import type { DomainErrorCode } from '../domain/index.ts'
import { installZip, listInstalls, peekZip, uninstallPlugin } from './plugins.ts'
import type { InstallForm } from './ipc.ts'
import { registerTaghitPluginProtocol } from './pluginProtocol.ts'

function dbPath(): string {
  return process.env.TAGHIT_DB ?? `${app.getPath('userData')}/taghit.db`
}

/** 版本单一事实源 = package.json（ping 端点与诊断快照共用；字面量会随迭代过期）。 */
const HOST_VERSION: string = JSON.parse(readFileSync(`${app.getAppPath()}/package.json`, 'utf8')).version

// 开发态 userData 按库文件隔离：两个实例共用 userData 时 GPU/磁盘缓存锁冲突
// （cache_util_win 拒绝访问 0x5），后启动者渲染层直接黑屏。按 TAGHIT_DB 派生
// 目录键，不同库的多实例互不争锁；缩略图目录随实例走，与库内 previewUri 自洽。
if (process.env.TAGHIT_RENDERER_URL != null) {
  const key = createHash('sha1').update(dbPath()).digest('hex').slice(0, 8)
  app.setPath('userData', `${app.getPath('userData')}-dev-${key}`)
}

// ---- --diagnose（D45）：打印自诊断快照即退。必须在单实例锁之前判定——
// 应用运行中/锁被占时同样可用；无快照（从未跑起来过）给静态事实兜底。
// 输出走 fs.writeSync(1)（同步落 stdout，防提前退出截断管道输出）。
if (process.argv.includes('--diagnose')) {
  const file = join(app.getPath('userData'), 'diagnostics.json')
  let payload: string
  try {
    payload = readFileSync(file, 'utf8')
  } catch {
    payload = JSON.stringify(
      staticFacts({
        appVersion: HOST_VERSION,
        electronVersion: process.versions.electron ?? '',
        platform: process.platform,
        isPackaged: app.isPackaged,
        userData: app.getPath('userData'),
        dbPath: dbPath(),
      }),
      null,
      2
    )
  }
  try {
    writeSync(1, payload + '\n')
  } catch {
    /* stdout 不可写（EPIPE 等）→ 无能为力 */
  }
  console.error(`[host] 诊断快照来源：${file}`)
  app.exit(0)
}

// 单实例锁（按 userData = 按库）：同库双开必撞缓存锁 → 后者干净退出并提示，
// 而不是黑屏；不同库实例各自持锁，互不影响。
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  // 静默退出最容易造成"我明明重启了却还是旧的"——用原生错误框把原因摆到眼前
  const msg =
    '已有同库实例在运行：本次启动将退出。\n\n' +
    '同一个库文件只允许一个实例（避免缓存锁冲突）。\n' +
    '请先关掉已打开的 TagHit 窗口（或在任务管理器结束 electron 进程）后重试；' +
    '想同时开两个库，用不同的 TAGHIT_DB。'
  console.error(`[host] ${msg.replace(/\n+/g, ' ')}`)
  try {
    dialog.showErrorBox('TagHit 已在运行', msg)
  } catch {
    /* 对话框不可用（无 GUI 会话）→ 只留日志 */
  }
  app.quit()
}

// ---- 自诊断快照（D45）：黑屏时外部 agent 可读的唯一事实源 ----
// 形状与环形缓冲在 ./diagnostics.ts（纯模块，可直验）；这里只采集 electron 事实并节流落盘。
const diagEvents = new DiagnosticsEventLog(() => new Date().toISOString())
const diag = {
  load: {
    mode: app.isPackaged ? ('packaged' as const) : ('dev' as const),
    target: '',
    ok: false,
    failCount: 0,
    lastError: null as string | null,
  },
}

const diagnosticsFile = (): string => join(app.getPath('userData'), 'diagnostics.json')

function writeDiagnostics(): void {
  try {
    const target = diag.load.target
    writeFileSync(
      diagnosticsFile(),
      JSON.stringify(
        buildSnapshot({
          appVersion: HOST_VERSION,
          electronVersion: process.versions.electron ?? '',
          platform: process.platform,
          isPackaged: app.isPackaged,
          paths: {
            appPath: app.getAppPath(),
            hostDir: __dirname,
            userData: app.getPath('userData'),
            dbPath: dbPath(),
            rendererTarget: target,
            rendererTargetExists: app.isPackaged && target !== '' ? existsSync(target) : null,
            pluginRoots: pluginRoots().map((r) => r.root),
          },
          load: { ...diag.load },
          events: diagEvents.list(),
        }),
        null,
        2
      )
    )
  } catch (error) {
    console.error('[host] 诊断快照写入失败', error)
  }
}

let writeTimer: ReturnType<typeof setTimeout> | null = null
/** 事件入环 + 500ms 节流落盘（事件风暴合并为一次写；终态事件直接调 writeDiagnostics）。 */
function recordEvent(kind: string, detail: string): void {
  diagEvents.push(kind, detail)
  if (writeTimer != null) return
  writeTimer = setTimeout(() => {
    writeTimer = null
    writeDiagnostics()
  }, 500)
}

/** 首次主帧加载失败的错误框只弹一次（重载风暴不刷屏；每次 app 运行重置）。 */
let loadFailReported = false

const services: AppServices = {
  store: createSqliteStoreFromDriver(openSqlite(dbPath())),
  clock: { now: () => new Date().toISOString() },
  idGen: { newId: () => randomUUID() },
}

function toErrorCode(error: unknown): { code: DomainErrorCode | 'UNKNOWN'; message: string } {
  if (error instanceof DomainError) return { code: error.code, message: error.message }
  return { code: 'UNKNOWN', message: error instanceof Error ? error.message : String(error) }
}

/** 统一信封：成功 { ok:true, data } / 失败 { ok:false, error }（D9）。 */
async function envelope<T>(work: Promise<T>): Promise<{ ok: boolean; data?: T; error?: { code: string; message: string } }> {
  try {
    return { ok: true, data: await work }
  } catch (error) {
    return { ok: false, error: toErrorCode(error) }
  }
}

/** 真实文件系统：仅主进程持有，扫描端点按需使用。 */
const nodeFs = createNodeFileSystem()

// ---- 插件安装位（D48）：bundle 落 {userData}/plugins；dev 态额外暴露仓库开发目录 ----
// 开发目录缺省 = 仓库 plugins/（appPath），TAGHIT_PLUGINS_DIR 可指别处；打包态无此根。
function userDataPluginsDir(): string {
  return join(app.getPath('userData'), 'plugins')
}
function pluginRoots(): Array<{ root: string; form: InstallForm }> {
  const roots: Array<{ root: string; form: InstallForm }> = []
  if (!app.isPackaged) {
    roots.push({ root: process.env.TAGHIT_PLUGINS_DIR ?? join(app.getAppPath(), 'plugins'), form: 'dev-source' })
  }
  roots.push({ root: userDataPluginsDir(), form: 'bundle' })
  return roots
}

function registerHandlers(): void {
  ipcMain.handle('ping', () => envelope(Promise.resolve({ version: HOST_VERSION })))

  // ---- 标签 ----
  ipcMain.handle('tags.search', (_event, text: string) => envelope(searchTags(services, text)))
  ipcMain.handle('tags.create', (_event, input: { name: string; description?: string | null }) =>
    envelope(createTag(services, input))
  )
  ipcMain.handle('tags.delete', (_event, tagId: Id) =>
    envelope(deleteTagCascade(services, tagId).then(() => null))
  )
  ipcMain.handle('tags.declare', (_event, input: { workspaceId: Id; tagId: Id }) =>
    envelope(declareTag(services, input.workspaceId, input.tagId).then(() => null))
  )
  ipcMain.handle('tags.undeclare', (_event, input: { workspaceId: Id; tagId: Id }) =>
    envelope(undeclareTag(services, input.workspaceId, input.tagId).then(() => null))
  )
  ipcMain.handle('tags.update', (_event, tagId: Id, patch: { description?: string | null }) =>
    envelope(updateTagDescription(services, tagId, patch.description ?? null).then(() => null))
  )
  ipcMain.handle('tags.getProfile', (_event, tagId: Id) => envelope(getTagProfile(services, tagId)))
  ipcMain.handle('tags.setProfile', (_event, tagId: Id, profile: TagProfile | null) =>
    envelope(setTagProfile(services, tagId, profile).then(() => null))
  )
  ipcMain.handle('tags.stats', () => envelope(tagStats(services)))
  ipcMain.handle('tags.pairStats', (_event, q: { workspaceId: Id; kind: 'cooccur' | 'mutex'; limit: number }) =>
    envelope(tagPairStats(services, q))
  )

  // ---- 条目 ----
  ipcMain.handle('items.query', (_event, query: ItemsQuery) =>
    envelope(queryItems(services, query))
  )
  ipcMain.handle('item.window', (_event, input: { anchorId: Id; context: ItemContext }) =>
    envelope(itemWindow(services, input.anchorId, input.context))
  )
  ipcMain.handle('item.tag', (_event, input: { itemId: Id; tagIds: Id[] }) =>
    envelope(tagItem(services, input.itemId, input.tagIds).then(() => null))
  )
  ipcMain.handle('item.untag', (_event, input: { itemId: Id; tagIds: Id[] }) =>
    envelope(untagItem(services, input.itemId, input.tagIds).then(() => null))
  )
  ipcMain.handle('items.tag', (_event, input: { itemIds: Id[]; tagIds: Id[] }) =>
    envelope(tagItems(services, input.itemIds, input.tagIds).then(() => null))
  )
  ipcMain.handle('items.untag', (_event, input: { itemIds: Id[]; tagIds: Id[] }) =>
    envelope(untagItems(services, input.itemIds, input.tagIds).then(() => null))
  )
  ipcMain.handle('items.delete', (_event, itemId: Id) =>
    envelope(deleteItemCascade(services, itemId).then(() => null))
  )
  ipcMain.handle('item.readText', (_event, itemId: Id, maxBytes?: number) =>
    envelope(readItemText(services, nodeFs, itemId, maxBytes))
  )

  // ---- 音频元数据（宿主原生媒体能力，与视频抓帧同族）：标签 + 内嵌封面走缩略图通道 + 歌词 ----
  // 封面落盘镜像 thumbnail.save 的闸门纪律（十六进制 contentHash、2MiB 上限）；幂等 =
  // 该内容已有 previewUri 即跳过落盘（recordThumbnail 按哈希回写，同内容全部条目共享）。
  ipcMain.handle('item.readAudioMeta', (_event, itemId: Id) =>
    envelope(
      (async () => {
        const item = await services.store.getItem(itemId)
        if (!item || item.kind !== 'file') throw new DomainError('NOT_FOUND', `文件条目不存在（${itemId}）`)
        if (!isAudioExt(item.title)) return null
        const stat = await nodeFs.stat(item.sourceUri)
        if (stat.status !== 'exists' || stat.kind !== 'file') {
          throw new DomainError('NOT_FOUND', `文件已不在磁盘上（${item.sourceUri}）`)
        }
        const meta = await readAudioMeta(item.sourceUri)
        if (meta == null) return null

        // 歌词（只读文件事实）：同名 .lrc 伴生优先（常带时间轴），内嵌标签次之。
        // .lrc 与音频同目录派生（同属来源根白名单），走 readHead 不进 TEXT_EXTS。
        let lyrics = meta.lyrics
        try {
          const lrcPath = join(dirname(item.sourceUri), `${item.title.replace(/\.[^.]+$/, '')}.lrc`)
          const lrcStat = await nodeFs.stat(lrcPath)
          if (lrcStat.status === 'exists' && lrcStat.kind === 'file') {
            const text = new TextDecoder('utf-8').decode(await nodeFs.readHead(lrcPath, TEXT_MAX_BYTES))
            if (text !== '') lyrics = text
          }
        } catch {
          // 无伴生词/不可读 → 保持内嵌（或 null）
        }

        let previewUri = item.previewUri ?? null
        if (previewUri == null && meta.cover != null && item.contentHash != null &&
            /^[0-9a-f]{64}$/.test(item.contentHash) &&
            meta.cover.bytes.byteLength <= 2 * 1024 * 1024) {
          const dir = join(app.getPath('userData'), 'thumbnails')
          mkdirSync(dir, { recursive: true })
          previewUri = join(dir, `${item.contentHash}.${meta.cover.ext}`)
          writeFileSync(previewUri, meta.cover.bytes)
          // 封面尺寸**不回写**：width/height 是媒体文件固有尺寸语义（图片/视频才落），
          // 内嵌封面尺寸不属于音频条目本身（审计 #5 小项；旧版曾把封面尺寸写进这两列）
          await recordThumbnail(services, { contentHash: item.contentHash, previewUri })
        } else if (previewUri != null && item.contentHash != null &&
                   /^[0-9a-f]{64}$/.test(item.contentHash) &&
                   (item.width != null || item.height != null)) {
          // 存量清洗：旧版写进的封面尺寸一次性清零（幂等——清过即不再进本分支）
          await recordThumbnail(services, { contentHash: item.contentHash, previewUri })
        }
        return { tags: meta.tags, previewUri, lyrics }
      })()
    )
  )

  // ---- 缩略图：base64 落盘 {userData}/thumbnails/{contentHash}.jpg + 按哈希回写 ----
  // 写入键 = contentHash，**拼文件名前先过格式闸**（sha256 十六进制 64 位）：相对段/分隔符
  // 不可达，渲染层给什么都不能把文件写到缩略图目录之外（D15/D18 闸门纪律的同款教训：
  // 闸门按文本拼接近行时相对段可穿透）。base64 尺寸上限与转换一并收进信封（D9）。
  ipcMain.handle(
    'thumbnail.save',
    (_event, input: { contentHash: string; base64: string; width?: number | null; height?: number | null }) =>
      envelope(
        (async () => {
          if (!/^[0-9a-f]{64}$/.test(input?.contentHash ?? '')) {
            throw new DomainError('INVALID', '缩略图回写：contentHash 必须是 64 位十六进制内容签名')
          }
          if (typeof input.base64 !== 'string') {
            throw new DomainError('INVALID', '缩略图回写：base64 缺失')
          }
          const buf = Buffer.from(input.base64, 'base64')
          if (buf.byteLength > 2 * 1024 * 1024) {
            throw new DomainError('INVALID', '缩略图数据超过 2MiB 上限')
          }
          const dir = join(app.getPath('userData'), 'thumbnails')
          mkdirSync(dir, { recursive: true })
          const previewUri = join(dir, `${input.contentHash}.jpg`)
          writeFileSync(previewUri, buf)
          await recordThumbnail(services, {
            contentHash: input.contentHash,
            previewUri,
            width: input.width,
            height: input.height,
          })
          return { previewUri }
        })()
      )
  )

  ipcMain.handle('thumbnail.extractVideo', (_event, itemId: Id) =>
    envelope(
      (async () => {
        const item = await services.store.getItem(itemId)
        if (
          item?.kind !== 'file' ||
          item.sourceUri == null ||
          item.contentHash == null ||
          !/^[0-9a-f]{64}$/.test(item.contentHash)
        ) {
          return null
        }
        if (!(await isPathAllowed(services, item.sourceUri))) return null
        if (item.previewUri != null && existsSync(item.previewUri)) {
          return { previewUri: item.previewUri }
        }
        const dir = join(app.getPath('userData'), 'thumbnails')
        mkdirSync(dir, { recursive: true })
        const previewUri = join(dir, `${item.contentHash}.jpg`)
        const ok = await extractVideoThumbnail(item.sourceUri, previewUri)
        if (!ok) return null
        await recordThumbnail(services, { contentHash: item.contentHash, previewUri })
        return { previewUri }
      })()
    )
  )

  ipcMain.handle('item.openExternal', (_event, itemId: Id) =>
    envelope(
      (async () => {
        const item = await services.store.getItem(itemId)
        if (item?.kind !== 'file' || item.sourceUri == null) {
          throw new DomainError('NOT_FOUND', '条目不存在或无关联文件')
        }
        if (!(await isPathAllowed(services, item.sourceUri))) {
          throw new DomainError('INVALID', '文件路径不在允许的工作区来源根内')
        }
        const errMsg = await shell.openPath(item.sourceUri)
        if (errMsg) throw new DomainError('INVALID', `无法用系统应用打开：${errMsg}`)
        return null
      })()
    )
  )

  // ---- 工作区 ----
  ipcMain.handle('workspace.create', (_event, name: string) =>
    envelope(
      createWorkspace(services, name).then((ws) => {
        invalidateAllowedRoots() // 新工作区尚无来源根，失效只为保持"集合变了就失效"的单一口径
        return ws
      })
    )
  )
  ipcMain.handle('workspace.list', () => envelope(listWorkspaces(services)))
  ipcMain.handle('workspace.get', (_event, workspaceId: Id) => envelope(getWorkspace(services, workspaceId)))
  ipcMain.handle('workspace.browse', (_event, workspaceId: Id, query?: ItemsQuery) =>
    envelope(browseWorkspace(services, workspaceId, query))
  )
  ipcMain.handle('workspace.visibility', (_event, workspaceId: Id) =>
    envelope(visibilitySummary(services, workspaceId))
  )
  ipcMain.handle('workspace.declaredTags', (_event, workspaceId: Id) =>
    envelope(declaredTagIds(services, workspaceId))
  )
  ipcMain.handle('workspace.mountRoot', (_event, input: { workspaceId: Id; path: string }) =>
    envelope(
      mountWorkspaceRoot(services, input.workspaceId, input.path).then(() => {
        invalidateAllowedRoots() // 白名单 = 工作区来源根集合，挂载后失效
        return null
      })
    )
  )
  ipcMain.handle('workspace.unmountRoot', (_event, input: { workspaceId: Id; path: string }) =>
    envelope(
      unmountWorkspaceRoot(services, input.workspaceId, input.path).then(() => {
        invalidateAllowedRoots() // 卸载后该根不再放行
        return null
      })
    )
  )
  ipcMain.handle('workspace.listRoots', (_event, workspaceId: Id) =>
    envelope(listWorkspaceRoots(services, workspaceId))
  )
  ipcMain.handle('workspace.rootManagement', (_event, workspaceId: Id) =>
    envelope(rootManagement(services, workspaceId))
  )
  ipcMain.handle('workspace.cleanupDetached', (_event, input: { workspaceId: Id; dirPath?: string | null }) =>
    envelope(cleanupDetachedItems(services, input.workspaceId, input.dirPath))
  )
  ipcMain.handle('workspace.delete', (_event, workspaceId: Id) =>
    envelope(
      deleteWorkspaceCascade(services, workspaceId).then(() => {
        invalidateAllowedRoots() // 工作区没了，其来源根随之退出白名单
        return null
      })
    )
  )

  // ---- 扫描（真实文件系统在此注入，渲染层拿不到 fs） ----
  const activeScans = new Map<Id, AbortController>()
  ipcMain.handle('scan.run', (_event, workspaceId: Id, options?: ScanOptions) =>
    envelope(
      (async () => {
        if (activeScans.has(workspaceId)) {
          throw new DomainError('INVALID', '当前工作区正在扫描中')
        }
        const controller = new AbortController()
        activeScans.set(workspaceId, controller)
        try {
          return await scanWorkspace(services, nodeFs, workspaceId, {
            ...options,
            signal: controller.signal,
          })
        } finally {
          activeScans.delete(workspaceId)
        }
      })()
    )
  )
  ipcMain.handle('scan.cancel', (_event, workspaceId: Id) =>
    envelope(
      Promise.resolve((() => {
        const ctrl = activeScans.get(workspaceId)
        if (!ctrl) return { cancelled: false }
        ctrl.abort()
        return { cancelled: true }
      })())
    )
  )

  // ---- 路径节点（来源根树）----
  ipcMain.handle('nodes.list', (_event, workspaceId: Id) =>
    envelope(listWorkspaceNodes(services, workspaceId))
  )
  ipcMain.handle('node.setState', (_event, input: { workspaceId: Id; dirPath: string; state: 'included' | 'excluded' }) =>
    envelope(setNodeState(services, input.workspaceId, input.dirPath, input.state).then(() => null))
  )
  ipcMain.handle('node.setSubtreeState', (_event, input: { workspaceId: Id; dirPath: string; state: 'included' | 'excluded' }) =>
    envelope(setSubtreeState(services, input.workspaceId, input.dirPath, input.state).then(() => null))
  )

  // ---- 文件操作（真实文件增删改；回收站经 shell，路径闸门在用例内） ----
  ipcMain.handle('fs.move', (_event, input: { workspaceId: Id; from: string; toDir: string; newName?: string | null }) =>
    envelope(moveFsEntry(services, nodeFs, input.workspaceId, input.from, input.toDir, input.newName))
  )
  ipcMain.handle(
    'fs.trash',
    (_event, input: { workspaceId: Id; path: string }) =>
      envelope(
        trashFsEntry(
          services,
          nodeFs,
          // shell.trashItem 在 Windows 只解析反斜杠路径（正斜杠直接拒："Failed to parse path"）；
          // 库内路径身份仍是正斜杠（D18），这里只是 OS 调用边界的形态转换
          { trash: (p) => shell.trashItem(p.replace(/\//g, '\\')) },
          input.workspaceId,
          input.path
        ).then(() => null)
      )
  )

  // ---- 对话框（原生目录选择；取消 → null） ----
  ipcMain.handle('dialog.pickDirectory', (_event) => {
    const win = BrowserWindow.fromWebContents(_event.sender)
    if (win == null) return envelope(Promise.resolve(null))
    return envelope(dialog.showOpenDialog(win, { properties: ['openDirectory'] }).then((r) =>
      r.canceled || r.filePaths.length === 0 ? null : r.filePaths[0]
    ))
  })
  // 原生文件选择（zip 插件包；D48）
  ipcMain.handle('dialog.pickZip', (_event) => {
    const win = BrowserWindow.fromWebContents(_event.sender)
    if (win == null) return envelope(Promise.resolve(null))
    return envelope(
      dialog
        .showOpenDialog(win, {
          filters: [{ name: 'TagHit 插件包', extensions: ['zip'] }],
          properties: ['openFile'],
        })
        .then((r) => (r.canceled || r.filePaths.length === 0 ? null : r.filePaths[0]))
    )
  })

  // ---- 插件装载（D48）：宿主是装载事实权威（zip 校验/安装位）；激活在渲染层 ----
  ipcMain.handle('plugins.list', () =>
    envelope(listInstalls(pluginRoots()).then((installs) => ({ installs })))
  )
  ipcMain.handle('plugins.peek', (_event, zipPath: string) =>
    envelope(peekZip(String(zipPath), userDataPluginsDir()))
  )
  ipcMain.handle('plugins.install', (_event, zipPath: string) =>
    envelope(installZip(String(zipPath), userDataPluginsDir()))
  )
  ipcMain.handle('plugins.uninstall', (_event, id: string) =>
    envelope(uninstallPlugin(String(id), userDataPluginsDir()).then(() => null))
  )

  // ---- 作品 ----
  ipcMain.handle('collection.create', (_event, name: string) => envelope(createCollection(services, name)))
  ipcMain.handle('collection.rename', (_event, input: { collectionId: Id; name: string }) =>
    envelope(renameCollection(services, input.collectionId, input.name).then(() => null))
  )
  ipcMain.handle('collection.appendMember', (_event, input: { collectionId: Id; itemId: Id }) =>
    envelope(appendCollectionMember(services, input.collectionId, input.itemId).then(() => null))
  )
  ipcMain.handle('collection.removeMember', (_event, input: { collectionId: Id; itemId: Id }) =>
    envelope(removeCollectionMember(services, input.collectionId, input.itemId).then(() => null))
  )
  ipcMain.handle('collection.reorderMembers', (_event, input: { collectionId: Id; orderedItemIds: Id[] }) =>
    envelope(reorderCollectionMembers(services, input.collectionId, input.orderedItemIds).then(() => null))
  )
  ipcMain.handle('collection.delete', (_event, collectionId: Id) =>
    envelope(deleteCollectionCascade(services, collectionId).then(() => null))
  )

  // ---- 组 ----
  ipcMain.handle('group.create', (_event, name: string) => envelope(createGroup(services, name)))
  ipcMain.handle('group.rename', (_event, input: { groupId: Id; name: string }) =>
    envelope(renameGroup(services, input.groupId, input.name).then(() => null))
  )
  ipcMain.handle('group.addMember', (_event, input: { groupId: Id; tagId: Id }) =>
    envelope(addGroupMember(services, input.groupId, input.tagId).then(() => null))
  )
  ipcMain.handle('group.removeMember', (_event, input: { groupId: Id; tagId: Id }) =>
    envelope(removeGroupMember(services, input.groupId, input.tagId).then(() => null))
  )
  ipcMain.handle('group.delete', (_event, groupId: Id) =>
    envelope(deleteGroupCascade(services, groupId).then(() => null))
  )
  ipcMain.handle('group.list', () => envelope(listGroups(services)))
  ipcMain.handle('group.members', () => envelope(listGroupMemberships(services)))

  // ---- 维度（tag 的属性轴：呈现/管理分区轴；删除 = 先清挂载再删行，标签归未分类） ----
  ipcMain.handle('dimension.list', () => envelope(listDimensions(services)))
  ipcMain.handle('dimension.create', (_event, name: string) => envelope(createDimension(services, name)))
  ipcMain.handle('dimension.rename', (_event, input: { dimensionId: Id; name: string }) =>
    envelope(renameDimension(services, input.dimensionId, input.name).then(() => null))
  )
  ipcMain.handle('dimension.delete', (_event, dimensionId: Id) =>
    envelope(deleteDimensionCascade(services, dimensionId).then(() => null))
  )
  ipcMain.handle('dimension.reorder', (_event, orderedIds: Id[]) =>
    envelope(reorderDimensions(services, orderedIds).then(() => null))
  )
  ipcMain.handle('tags.setDimension', (_event, input: { tagId: Id; dimensionId: Id | null }) =>
    envelope(setTagDimension(services, input.tagId, input.dimensionId).then(() => null))
  )

  // ---- 窗口（壳级：无边框窗口的自绘控制键，直接操作发起方所在窗口） ----
  ipcMain.handle('window.control', (_event, action: 'minimize' | 'toggleMaximize' | 'close') => {
    const win = BrowserWindow.fromWebContents(_event.sender)
    if (win != null) {
      if (action === 'minimize') win.minimize()
      else if (action === 'toggleMaximize') (win.isMaximized() ? win.unmaximize() : win.maximize())
      else win.close()
    }
    return envelope(Promise.resolve(null))
  })
  ipcMain.handle('window.isMaximized', (_event) => {
    const win = BrowserWindow.fromWebContents(_event.sender)
    return envelope(Promise.resolve(win?.isMaximized() ?? false))
  })
  ipcMain.handle('app.applyZipUpdate', (_event, zipPath: string) =>
    envelope(
      applyZipUpdate(String(zipPath), {
        isPackaged: app.isPackaged,
        execPath: process.execPath,
        pid: process.pid,
        onQuit: () => app.quit(),
      })
    )
  )

  // ---- 拖出应用（单向：原生拖动必须在 dragstart 手势内发起；见 ipc.ts 的 IpcSendContracts）----
  // 交付的路径由宿主查库 + 过白名单（与字节闸门同一条规则），渲染层交来的只有条目 id。
  ipcMain.on('drag.start', (event, input: { itemIds: Id[] }) => {
    void startFileDrag(services, event.sender, input.itemIds).catch((e) =>
      console.error('[drag] 发起拖动失败', e)
    )
  })
}

function createWindow(): void {
  const iconPath = join(app.getAppPath(), 'assets', 'icon.png')
  const win = new BrowserWindow({
    width: 1280,
    height: 840,
    // 无边框：原生标题栏/默认菜单一并去除，控制键由渲染层自绘（window.control 窄桥，D17）
    frame: false,
    backgroundColor: '#0b0a09',
    ...(existsSync(iconPath) ? { icon: iconPath } : {}),
    webPreferences: {
      preload: `${app.getAppPath()}/build/preload.cjs`,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  // 开发态走 dev server URL（TAGHIT_RENDERER_URL）；打包态渲染层静态产物随包在 asar 根
  // renderer-dist/（files 配置归置在根，而本文件在 asar 内 build/——锚 app.getAppPath()
  // 即 asar 根，与 preload 同法；不锚 __dirname。hash 路由 + base './' 使 file:// 可用）
  const rendererTarget = (): string =>
    app.isPackaged ? join(app.getAppPath(), 'renderer-dist', 'index.html') : (process.env.TAGHIT_RENDERER_URL ?? 'http://localhost:5173')
  const loadRenderer = (): Promise<void> => {
    if (!app.isPackaged) return win.loadURL(rendererTarget())
    return win.loadFile(rendererTarget())
  }
  // 自诊断（D45）：本次加载的目标进快照（重建窗口时刷新目标，事件环保留）
  diag.load.mode = app.isPackaged ? 'packaged' : 'dev'
  diag.load.target = rendererTarget()
  diag.load.ok = false
  win.webContents.on('did-finish-load', () => {
    diag.load.ok = true
    recordEvent('load-ok', '渲染层加载完成')
    writeDiagnostics()
  })
  win.webContents.on('did-fail-load', (_e, errorCode, errorDesc, validatedURL, isMainFrame) => {
    // 子帧失败不动主状态；-3 = ERR_ABORTED（加载被新加载打断的导航竞态），属正常扰动
    if (!isMainFrame || errorCode === -3) return
    diag.load.ok = false
    diag.load.failCount++
    diag.load.lastError = `did-fail-load ${errorCode} ${errorDesc}（${validatedURL}）`
    recordEvent('load-fail', diag.load.lastError)
    // 首次主帧失败给原生错误框：黑屏必须给出可行动的反馈（D45），不是可接受的终态
    if (!loadFailReported) {
      loadFailReported = true
      try {
        dialog.showErrorBox(
          'TagHit 界面加载失败',
          `界面没有加载出来：${errorDesc}（错误码 ${errorCode}）。\n\n` +
            `诊断快照已写入：${diagnosticsFile()}\n` +
            '把该文件交给能读它的助手/代理即可定位问题；也可在终端运行 TagHit.exe --diagnose 查看。'
        )
      } catch {
        /* 对话框不可用（无 GUI 会话）→ 快照与日志仍在 */
      }
    }
    writeDiagnostics()
  })
  // 外链（标签主页等处）：应用内不弹新窗口，http(s) 交系统浏览器——Electron 默认行为是
  // 开新 BrowserWindow，那会把应用变成浏览器，必须拦下。
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) void shell.openExternal(url)
    return { action: 'deny' }
  })
  // 开发者工具快捷键（无应用菜单后默认快捷键失效，显式补回 F12 / Ctrl+Shift+I）
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return
    if (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i')) {
      win.webContents.toggleDevTools()
      event.preventDefault()
    }
  })
  // 渲染层控制台转发：warning 以上打到主进程 stdout（渲染层早崩/黑屏的唯一诊断窗口）
  win.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    if (level >= 2) {
      console.log(`[renderer] ${message} (${sourceId}:${line})`)
      recordEvent('renderer-console', `${message} (${sourceId}:${line})`.slice(0, 300))
    }
  })
  // 渲染进程崩溃自恢复（黑屏 = 渲染层死亡露出窗口底色）：记日志并重载，连崩则停手
  let reloads = 0
  win.webContents.on('render-process-gone', (_e, details) => {
    console.error(`[host] 渲染进程退出：reason=${details.reason} exitCode=${details.exitCode}`)
    recordEvent('renderer-gone', `reason=${details.reason} exitCode=${details.exitCode}`)
    if (details.reason === 'clean-exit') return
    writeDiagnostics() // 崩溃是终态事件，立即落盘（不走节流）
    if (reloads >= 3) {
      console.error('[host] 渲染进程连续崩溃，停止自动重载')
      return
    }
    reloads++
    setTimeout(() => {
      if (!win.isDestroyed()) void loadRenderer().catch((e) => console.error('[host] 重载失败', e))
    }, 1000)
  })
  // 首次加载补 catch（原为未处理 rejection，黑屏不可见）：did-fail-load 通常先记录，
  // 这里兜底 reject 情形（如目标 URL 非法）
  loadFailReported = false
  void loadRenderer().catch((e) => {
    const message = e instanceof Error ? e.message : String(e)
    console.error('[host] 首次加载失败', e)
    diag.load.ok = false
    diag.load.lastError = message
    recordEvent('load-reject', message)
    writeDiagnostics()
  })
}

// 字节闸门（媒体侧）：taghit-file:// 特权 scheme 必须在 ready 前注册
registerPrivilegedSchemes()

registerHandlers()

app.whenReady().then(() => {
  // 自诊断基线（D45）：app-ready 是事件环的第一颗锚点，快照从此刻起就存在
  recordEvent('app-ready', `v${HOST_VERSION} electron ${process.versions.electron ?? ''}`)
  writeDiagnostics()
  // 去掉 Electron 默认应用菜单（File/Edit/View…）；快捷键随菜单一并失效
  Menu.setApplicationMenu(null)
  registerTaghitFileProtocol(services)
  // 插件模块协议（D48）：vendor（vue 共享模块）dev 经 vite 编译、打包态直出 vendor chunk
  registerTaghitPluginProtocol({
    services,
    installsRoot: userDataPluginsDir(),
    devVendorUrl: app.isPackaged ? null : `${process.env.TAGHIT_RENDERER_URL ?? 'http://localhost:5173'}/src/vendor/vueVendor.ts`,
    packagedVendorPath: app.isPackaged ? join(app.getAppPath(), 'renderer-dist', 'assets', 'vue-vendor.js') : null,
  })
  // 一次性数据修复（幂等）：历史反斜杠 sourceUri 的归一化与双身份合并（D21）
  void repairLegacyPaths(services)
    .then((r) => {
      if (r.normalized + r.merged > 0) {
        console.log(`[host] 历史路径修复：归一化 ${r.normalized} 条 / 合并双身份 ${r.merged} 条（检查 ${r.inspected} 条）`)
      }
    })
    .catch((e) => console.error('[host] 历史路径修复失败（不影响启动）', e))
  createWindow()
  app.on('activate', () => createWindow())
})

// 宿主子进程（GPU/utility）退出：黑屏/渲染异常的宿主侧旁证（本项目已知 userData
// 缓存锁冲突会表现为后启动者黑屏，D45 事件环给这类问题留现场）
app.on('child-process-gone', (_e, details) => {
  recordEvent('child-process-gone', `${details.type} reason=${details.reason} exitCode=${details.exitCode}`)
  writeDiagnostics()
})

app.on('window-all-closed', () => app.quit())
