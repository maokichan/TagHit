/**
 * 渲染层 ↔ 主进程的 IPC 契约：类型化的窄桥（HostApi 门面 v0）。
 *
 * 设计要点：
 * - 每个端点 = 一个应用层用例/读操作的窄封装，参数与结果全部类型化；
 * - 统一结果信封 Result<T>：成功 { ok:true, data } / 失败 { ok:false, error:{code,message} }
 *   ——D9 错误转译在此落地：DomainError.code 原样带出，宿主附上产生侧的 message；
 *   渲染层按 code 取中文短句并把 message 作为细节附后（shared/api.ts）；
 * - 渲染层**不直接触碰 Store**：所有读写都经这里路由到应用层用例，
 *   字节/文件/数据库永不进入渲染层；
 * - 本表是契约的**单一事实源**：新增端点在此加一行即获得两端类型；
 *   frontend 仅 type-only 引用本文件，零运行时依赖；
 * - 通道形状**两类**：请求/响应（`IpcContracts`，统一信封）与单向（`IpcSendContracts`，
 *   仅"手势内必须同步发起"的原生拖动用，无回程——见该类型上的说明）。
 *
 * v0 范围：已落地的应用层用例及插件安装位全覆盖。明确**不进**契约（旧 UI 对应处置灰）：
 * config 宿主持久化、条目 readText 之外的 openWithSystem、标签关联语义、扫描进度事件（事件面属远期）。
 * 缩略图（thumbnail.save）为派生小图通道：仅收视频 canvas 抓帧 JPEG（≤2MiB），非原媒体字节。
 * dialog.pickDirectory = 原生目录选择（仅此一个 dialog 端点，不开通用口子）。
 */

import type {
  Collection,
  Dimension,
  DomainErrorCode,
  Group,
  GroupMember,
  Id,
  Item,
  ItemStatus,
  NodeState,
  PathNode,
  Tag,
  TagProfile,
  Workspace,
  WorkspaceRoot,
} from '../domain/index.ts'

import type { ItemHit, ItemsQuery, TagPairStat, TagStat } from '../ports/index.ts'
import type {
  BrowseResult,
  ItemContext,
  ItemWindowResult,
  ProjectedHit,
  RetiredRootView,
  RootManagementView,
  VisibilitySummary,
} from '../application/index.ts'
import type { ScanOptions, ScanSummary } from '../application/index.ts'

/** 渲染层常用形状随契约一并交付（frontend 经 shared/contract.ts type-only 引用）。 */
export type {
  BrowseResult,
  Collection,
  Dimension,
  Group,
  GroupMember,
  Id,
  Item,
  ItemContext,
  ItemHit,
  ItemsQuery,
  ItemStatus,
  ItemWindowResult,
  NodeState,
  PathNode,
  ProjectedHit,
  RetiredRootView,
  RootManagementView,
  ScanOptions,
  ScanSummary,
  Tag,
  TagPairStat,
  TagProfile,
  TagStat,
  VisibilitySummary,
  Workspace,
  WorkspaceRoot,
}

export interface Ok<T> {
  ok: true
  data: T
}

export interface Err {
  ok: false
  error: { code: DomainErrorCode | 'UNKNOWN'; message: string }
}

export type Result<T> = Ok<T> | Err

/** 壳级窗口动作（无边框窗口的自绘控制键）。 */
export type WindowAction = 'minimize' | 'toggleMaximize' | 'close'

// ---- 插件装载面形状（D48）：契约形状归 ipc.ts（单一事实源），实现与校验在 plugins.ts ----

/** 磁盘 manifest 的形状（校验权威在 plugins.ts；渲染层映射为 FeatureManifest 消费）。 */

/**
 * 贡献文案两形态（D51）：字符串透传；或语言映射（键 = locale，如 zh-CN / en，可扩展），
 * 值须非空字符串——渲染层按当前语言取值、缺失回落首值。
 */
export type LocalizedText = string | Record<string, string>

export interface PluginManifestFile {
  id: string
  title: LocalizedText
  description?: LocalizedText
  /** zip 分发必填（安装时校验）：分发没有仓库上下文，身份事实必须自带（D48）。 */
  version?: string
  author?: string
  /** 声明面向的 HostApi 版本；缺省视为 dev（兼容现值），超出宿主现值即拒绝。 */
  apiVersion?: string
  /** 预构建 ESM 入口（相对包根，仅 bundle 形态消费）；缺省 index.js。 */
  main?: string
  mounts?: string[]
  surfaces?: string[]
  settings?: unknown[]
}

/** 安装位形态：dev-source = 仓库开发目录（vite /@fs/ 源码编译）；bundle = zip 安装位（插件协议）。 */
export type InstallForm = 'dev-source' | 'bundle'

/** 清单条目：manifest 为 null / error 非 null = 装载不了的目录（用户可见，不静默吞）。 */
export interface PluginInstallEntry {
  /** 目录名（可能未通过 manifest 校验——错误条目也如实呈现）。 */
  id: string
  /** 绝对路径（dev-source 的模块获取要用）。 */
  dir: string
  form: InstallForm
  manifest: PluginManifestFile | null
  error: string | null
}

/** 端点契约：args → result。新增端点在此加一行即获得两端类型。 */
export interface IpcContracts {
  ping: { args: []; result: { version: string } }

  // ---- 标签 tag：建 / 查 / 删 / 声明 --------------------------------------
  'tags.search': { args: [text: string]; result: Tag[] }
  'tags.create': { args: [input: { name: string; description?: string | null }]; result: Tag }
  'tags.delete': { args: [tagId: Id]; result: null }
  'tags.declare': { args: [{ workspaceId: Id; tagId: Id }]; result: null }
  'tags.undeclare': { args: [{ workspaceId: Id; tagId: Id }]; result: null }
  'tags.update': { args: [tagId: Id, patch: { description?: string | null }]; result: null }
  /** 标签主页文档（有类型文档）：读 = 未写过 null；写 = upsert，null 即清除（应用层过 normalize）。 */
  'tags.getProfile': { args: [tagId: Id]; result: TagProfile | null }
  'tags.setProfile': { args: [tagId: Id, profile: TagProfile | null]; result: null }
  'tags.stats': { args: []; result: TagStat[] }
  'tags.pairStats': {
    args: [q: { workspaceId: Id; kind: 'cooccur' | 'mutex'; limit: number }]
    result: TagPairStat[]
  }

  // ---- 条目 item：查 / 打标 / 删 ------------------------------------------
  'items.query': { args: [query: ItemsQuery]; result: ItemHit[] }
  /** 顺序窗口（详情页翻页 + 前后预览）：按固化顺序上下文取锚条目的前后各 N 条 */
  'item.window': { args: [{ anchorId: Id; context: ItemContext }]; result: ItemWindowResult }
  'item.tag': { args: [{ itemId: Id; tagIds: Id[] }]; result: null }
  'item.untag': { args: [{ itemId: Id; tagIds: Id[] }]; result: null }
  'items.tag': { args: [{ itemIds: Id[]; tagIds: Id[] }]; result: null }
  'items.untag': { args: [{ itemIds: Id[]; tagIds: Id[] }]; result: null }
  'items.delete': { args: [itemId: Id]; result: null }
  /** 文本条目内容（字节闸门）：不可文本预览 → null；截断由 truncated 标记 */
  'item.readText': { args: [itemId: Id, maxBytes?: number]; result: { text: string; truncated: boolean } | null }
  /**
   * 音频元数据与内嵌封面（宿主原生媒体能力，与视频抓帧同族）：非音频/解析失败 → null。
   * 封面经既有缩略图通道落盘（{userData}/thumbnails，contentHash 键，幂等：已有即跳过）
   * 并按哈希回写 previewUri——网格/胶片条随 previewUri 自动呈现；无封面或超 2MiB → previewUri null。
   * 歌词 = 同名 .lrc 伴生原文优先、内嵌歌词标签次之（只读文件事实，D43）；都无 → null。
   */
  'item.readAudioMeta': {
    args: [itemId: Id]
    result: {
      tags: { title: string | null; artist: string | null; album: string | null }
      previewUri: string | null
      lyrics: string | null
    } | null
  }

  // ---- 缩略图 thumbnail：视频帧抓取结果落盘 + 回写（主进程能力，字节进闸门一次） ----
  /** base64 JPEG（渲染层 canvas 抓帧）→ 宿主落盘 {userData}/thumbnails/{contentHash}.jpg + 按哈希回写 */
  'thumbnail.save': {
    args: [{ contentHash: string; base64: string; width?: number | null; height?: number | null }]
    result: { previewUri: string }
  }
  /** 宿主兜底提取视频缩略图（渲染层 <video> 解码失败/无视频轨时，走 ffmpeg 或系统 Shell） */
  'thumbnail.extractVideo': {
    args: [itemId: Id]
    result: { previewUri: string } | null
  }
  /** 用系统默认应用打开条目（内置播放器不支持编码时的兜底） */
  'item.openExternal': { args: [itemId: Id]; result: null }

  // ---- 路径节点 nodes：来源根树的读与可见性（可见性不级联；子树入口是批量便捷） ----
  'nodes.list': { args: [workspaceId: Id]; result: PathNode[] }
  'node.setState': { args: [{ workspaceId: Id; dirPath: string; state: NodeState }]; result: null }
  'node.setSubtreeState': { args: [{ workspaceId: Id; dirPath: string; state: NodeState }]; result: null }

  // ---- 文件操作 fs：真实文件增删改（路径闸门 = 工作区来源根；库随动靠重扫认领） ----
  'fs.move': {
    args: [{ workspaceId: Id; from: string; toDir: string; newName?: string | null }]
    result: { to: string }
  }
  'fs.trash': { args: [{ workspaceId: Id; path: string }]; result: null }

  // ---- 对话框 dialog：原生目录选择（唯一 dialog 端点；取消 → null） ----
  'dialog.pickDirectory': { args: []; result: string | null }
  /** 原生文件选择（zip 插件包；D48 分发 v1。与 pickDirectory 同域：只此一类，不开通用口子）。 */
  'dialog.pickZip': { args: []; result: string | null }

  // ---- 插件装载 plugins：zip 安装 / 清单 / 卸载（D48；装载激活在渲染层，宿主是装载事实权威） ----
  'plugins.list': { args: []; result: { installs: PluginInstallEntry[] } }
  'plugins.peek': { args: [zipPath: string]; result: { manifest: PluginManifestFile; conflict: boolean } }
  'plugins.install': { args: [zipPath: string]; result: { manifest: PluginManifestFile; replaced: boolean } }
  'plugins.uninstall': { args: [id: string]; result: null }

  // ---- 工作区 workspace：建 / 列 / 浏览 / 来源根 ---------------------------
  'workspace.create': { args: [name: string]; result: Workspace }
  'workspace.list': { args: []; result: Workspace[] }
  'workspace.get': { args: [workspaceId: Id]; result: Workspace | null }
  'workspace.browse': { args: [workspaceId: Id, query?: ItemsQuery]; result: BrowseResult }
  'workspace.visibility': { args: [workspaceId: Id]; result: VisibilitySummary }
  'workspace.declaredTags': { args: [workspaceId: Id]; result: Id[] }
  'workspace.mountRoot': { args: [{ workspaceId: Id; path: string }]; result: null }
  'workspace.unmountRoot': { args: [{ workspaceId: Id; path: string }]; result: null }
  'workspace.listRoots': { args: [workspaceId: Id]; result: WorkspaceRoot[] }
  'workspace.delete': { args: [workspaceId: Id]; result: null }

  // ---- 来源根生命周期：退役根（卸载记录）与脱根条目 ------------------------
  'workspace.rootManagement': { args: [workspaceId: Id]; result: RootManagementView }
  'workspace.cleanupDetached': {
    args: [{ workspaceId: Id; dirPath?: string | null }]
    result: { deleted: number }
  }

  // ---- 扫描 scan：宿主注入真实文件系统 -------------------------------------
  'scan.run': { args: [workspaceId: Id, options?: ScanOptions]; result: ScanSummary }
  'scan.cancel': { args: [workspaceId: Id]; result: { cancelled: boolean } }

  // ---- 作品 collection：有序成员 + 锚条目 ----------------------------------
  'collection.create': { args: [name: string]; result: Collection }
  'collection.rename': { args: [{ collectionId: Id; name: string }]; result: null }
  'collection.appendMember': { args: [{ collectionId: Id; itemId: Id }]; result: null }
  'collection.removeMember': { args: [{ collectionId: Id; itemId: Id }]; result: null }
  'collection.reorderMembers': { args: [{ collectionId: Id; orderedItemIds: Id[] }]; result: null }
  'collection.delete': { args: [collectionId: Id]; result: null }

  // ---- 组 group：组织标签的扁平容器 ----------------------------------------
  'group.create': { args: [name: string]; result: Group }
  'group.rename': { args: [{ groupId: Id; name: string }]; result: null }
  'group.addMember': { args: [{ groupId: Id; tagId: Id }]; result: null }
  'group.removeMember': { args: [{ groupId: Id; tagId: Id }]; result: null }
  'group.delete': { args: [groupId: Id]; result: null }
  'group.list': { args: []; result: Group[] }
  'group.members': { args: []; result: GroupMember[] }

  // ---- 维度 dimension：tag 的属性轴（呈现/管理分区轴；一签一维度，null = 未分类） ----
  'dimension.list': { args: []; result: Dimension[] }
  'dimension.create': { args: [name: string]; result: Dimension }
  'dimension.rename': { args: [{ dimensionId: Id; name: string }]; result: null }
  'dimension.delete': { args: [dimensionId: Id]; result: null }
  'dimension.reorder': { args: [orderedIds: Id[]]; result: null }
  'tags.setDimension': { args: [{ tagId: Id; dimensionId: Id | null }]; result: null }

  // ---- 窗口 window：壳级控制（无边框窗口的自绘控制键；主进程能力，非业务用例） ----
  'window.control': { args: [action: WindowAction]; result: null }
  'window.isMaximized': { args: []; result: boolean }

  // ---- 应用更新 app：绿色便携包导入 .zip 原地替换重启 ----
  'app.applyZipUpdate': { args: [zipPath: string]; result: { restarting: true } }
}

export type IpcKind = keyof IpcContracts

export type IpcArgs<K extends IpcKind> = IpcContracts[K]['args']
export type IpcResult<K extends IpcKind> = Result<IpcContracts[K]['result']>

/**
 * 单向端点（`ipcRenderer.send` / `ipcMain.on`）——**只在"手势内必须同步发起"时使用**。
 *
 * 与上面信封式端点的差别是能力性的，不是风格：原生文件拖动（`webContents.startDrag`）
 * 必须在 `dragstart` 事件里就发起，等一次 invoke 往返（渲染层 → 主进程 → 回程）就已经出手势了。
 * 代价是**没有回程**：失败不能靠信封报给渲染层，故本类端点只收窄输入、宿主侧自行裁决，
 * 用户可感知的失败由渲染层在调用前预检并提示（见 features/drag.ts）。
 * 新增单向端点前先自问：真的非单向不可吗——能走信封就走信封（D9 错误转译依赖它）。
 */
export interface IpcSendContracts {
  /** 拖出：按条目 id 交付真实文件（路径由宿主查库 + 过白名单，渲染层不交路径）。 */
  'drag.start': { args: [{ itemIds: Id[] }] }
}

export type IpcSendKind = keyof IpcSendContracts
export type IpcSendArgs<K extends IpcSendKind> = IpcSendContracts[K]['args']

/** 渲染层通过 window.taghit 获得的面（preload 实现）。 */
export interface TaghitRendererApi {
  ping(): Promise<IpcResult<'ping'>>

  createTag(input: { name: string; description?: string | null }): Promise<IpcResult<'tags.create'>>
  searchTags(text: string): Promise<IpcResult<'tags.search'>>
  deleteTag(tagId: Id): Promise<IpcResult<'tags.delete'>>
  declareTag(input: { workspaceId: Id; tagId: Id }): Promise<IpcResult<'tags.declare'>>
  undeclareTag(input: { workspaceId: Id; tagId: Id }): Promise<IpcResult<'tags.undeclare'>>
  updateTag(tagId: Id, patch: { description?: string | null }): Promise<IpcResult<'tags.update'>>
  getTagProfile(tagId: Id): Promise<IpcResult<'tags.getProfile'>>
  setTagProfile(tagId: Id, profile: TagProfile | null): Promise<IpcResult<'tags.setProfile'>>
  tagStats(): Promise<IpcResult<'tags.stats'>>
  tagPairStats(q: {
    workspaceId: Id
    kind: 'cooccur' | 'mutex'
    limit: number
  }): Promise<IpcResult<'tags.pairStats'>>

  queryItems(query: ItemsQuery): Promise<IpcResult<'items.query'>>
  itemWindow(input: { anchorId: Id; context: ItemContext }): Promise<IpcResult<'item.window'>>
  tagItem(input: { itemId: Id; tagIds: Id[] }): Promise<IpcResult<'item.tag'>>
  untagItem(input: { itemId: Id; tagIds: Id[] }): Promise<IpcResult<'item.untag'>>
  tagItems(input: { itemIds: Id[]; tagIds: Id[] }): Promise<IpcResult<'items.tag'>>
  untagItems(input: { itemIds: Id[]; tagIds: Id[] }): Promise<IpcResult<'items.untag'>>
  deleteItem(itemId: Id): Promise<IpcResult<'items.delete'>>
  readText(itemId: Id, maxBytes?: number): Promise<IpcResult<'item.readText'>>
  readAudioMeta(itemId: Id): Promise<IpcResult<'item.readAudioMeta'>>
  openItemExternal(itemId: Id): Promise<IpcResult<'item.openExternal'>>

  saveThumbnail(input: {
    contentHash: string
    base64: string
    width?: number | null
    height?: number | null
  }): Promise<IpcResult<'thumbnail.save'>>
  extractVideoThumbnail(itemId: Id): Promise<IpcResult<'thumbnail.extractVideo'>>

  listNodes(workspaceId: Id): Promise<IpcResult<'nodes.list'>>
  setNodeState(input: { workspaceId: Id; dirPath: string; state: NodeState }): Promise<IpcResult<'node.setState'>>
  setSubtreeState(input: { workspaceId: Id; dirPath: string; state: NodeState }): Promise<IpcResult<'node.setSubtreeState'>>

  moveFsEntry(input: {
    workspaceId: Id
    from: string
    toDir: string
    newName?: string | null
  }): Promise<IpcResult<'fs.move'>>
  trashFsEntry(input: { workspaceId: Id; path: string }): Promise<IpcResult<'fs.trash'>>

  pickDirectory(): Promise<IpcResult<'dialog.pickDirectory'>>
  pickZip(): Promise<IpcResult<'dialog.pickZip'>>

  listPlugins(): Promise<IpcResult<'plugins.list'>>
  peekPlugin(zipPath: string): Promise<IpcResult<'plugins.peek'>>
  installPlugin(zipPath: string): Promise<IpcResult<'plugins.install'>>
  uninstallPlugin(id: string): Promise<IpcResult<'plugins.uninstall'>>

  createWorkspace(name: string): Promise<IpcResult<'workspace.create'>>
  listWorkspaces(): Promise<IpcResult<'workspace.list'>>
  getWorkspace(workspaceId: Id): Promise<IpcResult<'workspace.get'>>
  browseWorkspace(workspaceId: Id, query?: ItemsQuery): Promise<IpcResult<'workspace.browse'>>
  workspaceVisibility(workspaceId: Id): Promise<IpcResult<'workspace.visibility'>>
  declaredTags(workspaceId: Id): Promise<IpcResult<'workspace.declaredTags'>>
  mountRoot(input: { workspaceId: Id; path: string }): Promise<IpcResult<'workspace.mountRoot'>>
  unmountRoot(input: { workspaceId: Id; path: string }): Promise<IpcResult<'workspace.unmountRoot'>>
  listRoots(workspaceId: Id): Promise<IpcResult<'workspace.listRoots'>>
  deleteWorkspace(workspaceId: Id): Promise<IpcResult<'workspace.delete'>>
  workspaceRootManagement(workspaceId: Id): Promise<IpcResult<'workspace.rootManagement'>>
  cleanupDetachedItems(input: {
    workspaceId: Id
    dirPath?: string | null
  }): Promise<IpcResult<'workspace.cleanupDetached'>>

  runScan(workspaceId: Id, options?: ScanOptions): Promise<IpcResult<'scan.run'>>
  cancelScan(workspaceId: Id): Promise<IpcResult<'scan.cancel'>>

  createCollection(name: string): Promise<IpcResult<'collection.create'>>
  renameCollection(input: { collectionId: Id; name: string }): Promise<IpcResult<'collection.rename'>>
  appendCollectionMember(input: { collectionId: Id; itemId: Id }): Promise<IpcResult<'collection.appendMember'>>
  removeCollectionMember(input: { collectionId: Id; itemId: Id }): Promise<IpcResult<'collection.removeMember'>>
  reorderCollectionMembers(input: { collectionId: Id; orderedItemIds: Id[] }): Promise<IpcResult<'collection.reorderMembers'>>
  deleteCollection(collectionId: Id): Promise<IpcResult<'collection.delete'>>

  createGroup(name: string): Promise<IpcResult<'group.create'>>
  renameGroup(input: { groupId: Id; name: string }): Promise<IpcResult<'group.rename'>>
  addGroupMember(input: { groupId: Id; tagId: Id }): Promise<IpcResult<'group.addMember'>>
  removeGroupMember(input: { groupId: Id; tagId: Id }): Promise<IpcResult<'group.removeMember'>>
  deleteGroup(groupId: Id): Promise<IpcResult<'group.delete'>>
  listGroups(): Promise<IpcResult<'group.list'>>
  listGroupMemberships(): Promise<IpcResult<'group.members'>>

  listDimensions(): Promise<IpcResult<'dimension.list'>>
  createDimension(name: string): Promise<IpcResult<'dimension.create'>>
  renameDimension(input: { dimensionId: Id; name: string }): Promise<IpcResult<'dimension.rename'>>
  deleteDimension(dimensionId: Id): Promise<IpcResult<'dimension.delete'>>
  reorderDimensions(orderedIds: Id[]): Promise<IpcResult<'dimension.reorder'>>
  setTagDimension(input: { tagId: Id; dimensionId: Id | null }): Promise<IpcResult<'tags.setDimension'>>

  windowControl(action: WindowAction): Promise<IpcResult<'window.control'>>
  isWindowMaximized(): Promise<IpcResult<'window.isMaximized'>>
  applyZipUpdate(zipPath: string): Promise<IpcResult<'app.applyZipUpdate'>>

  /** 单向（无回程）：把选中的真实文件交给系统拖放；失败由渲染层预检提示，见 IpcSendContracts。 */
  startDrag(input: IpcSendArgs<'drag.start'>[0]): void
}
