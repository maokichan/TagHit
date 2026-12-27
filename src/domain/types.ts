/**
 * 领域类型（纯 TS）。实体与关系记录；行为在应用层，不在本层实现。
 */

export type Id = string

export type ItemStatus = 'active' | 'missing'

/** 素材条目：有内容来源（v1 = 本地文件路径）。 */
export interface FileItem {
  kind: 'file'
  id: Id
  title: string
  sourceUri: string
  contentHash: string | null
  size: number | null
  fileModifiedAt: string | null
  /** 磁盘创建时间（ISO-8601）；文件系统不支持或不可用时缺省。 */
  fileCreatedAt?: string | null
  /** 媒体内嵌生成时间（图片 EXIF 拍摄时间 / 视频录制时间 / 音频发行日期）。 */
  mediaCreatedAt?: string | null
  /** 媒体时长（秒，音视频适用）。 */
  duration?: number | null
  status: ItemStatus
  createdAt: string
  /** 媒体固有尺寸（像素）。图片在扫描时从文件头解析；视频运行时抓帧时解析；未解析/不适用 → 缺省。 */
  width?: number | null
  height?: number | null
  /** 缩略图缓存绝对路径（{userData}/thumbnails/{contentHash}.jpg，运行时生成）。 */
  previewUri?: string | null
}

/** 空条目·锚：无来源，承接作品标签；随作品创建与删除。 */
export interface AnchorItem {
  kind: 'anchor'
  id: Id
  title: string
  createdAt: string
}

export type Item = FileItem | AnchorItem

export interface Workspace {
  id: Id
  name: string
  createdAt: string
}

export interface Tag {
  id: Id
  name: string
  description: string | null
  /** 维度（tag 的属性轴）；null = 未分类（详情页归「其他」档）。一签一维度。 */
  dimensionId: Id | null
  createdAt: string
}

/**
 * 维度：tag 的属性轴（作者/人物/曲风……由领域自定）——条目呈现与管理的分区轴，
 * 与「组」分家：组是池管理篮子（不出现在条目呈现面），维度出现在呈现面。
 * order = 用户显式管理的呈现顺序（详情页分区/主页左栏/池总表；未分类恒排最后）。
 */
export interface Dimension {
  id: Id
  name: string
  order: number
}

/** 标签主页外链（有序数组承载顺序）。 */
export interface TagProfileLink {
  label: string
  url: string
}

/**
 * 标签主页文档（标签主页呈现面的数据面）：**有类型文档**——只渲染、不查询的长尾内容。
 * schemaVersion 管演进：加内容形态 = 加字段 + 升版本 + 校验同步；核心事实（name/description）
 * 留在 Tag 一等列上不进文档——它们要被池总表排序、被搜索命中、被统计聚合。
 */
export interface TagProfile {
  schemaVersion: 1
  /** 长文正文（Markdown）；null = 未写。 */
  body: string | null
  /** 有序外链（作者的社交站、博物馆页面等）。 */
  links: TagProfileLink[]
}

/** 作品/合集：有序成员 + 锚条目（标签面）。 */
export interface Collection {
  id: Id
  name: string
  anchorItemId: Id
  createdAt: string
}

/** 组：组织标签的扁平容器。 */
export interface Group {
  id: Id
  name: string
  createdAt: string
}

/** 标签关联：有向 tag → tag；语义由使用方组织。 */
export interface TagLink {
  from: Id
  to: Id
}

/** 挂载：条目 × 标签（条目级）。 */
export interface ItemAttach {
  itemId: Id
  tagId: Id
}

/** 声明：工作区 × 标签，读取端投影的事实。 */
export interface Declaration {
  workspaceId: Id
  tagId: Id
}

/** 成员：作品 → 条目（有序）。position 为成员在该作品内的 0 起位置。 */
export interface CollectionMember {
  collectionId: Id
  itemId: Id
  position: number
}

/** 成员：组 → 标签（无序）。 */
export interface GroupMember {
  groupId: Id
  tagId: Id
}

// ---------------------------------------------------------------------------
// 工作区 ↔ 来源路径（条目可见性派生模型；节点由扫描用例创建/维护）
// ---------------------------------------------------------------------------

/** 节点状态：仅作用于该节点的直接条目；不影响其子节点与父节点（不级联）。 */
export type NodeState = 'included' | 'excluded'

/**
 * 来源根：挂到工作区的目录路径（配置行）。
 * 工作区拥有其来源根集合，但**不拥有条目**。路径为归一化绝对路径（正斜杠）。
 */
export interface WorkspaceRoot {
  workspaceId: Id
  path: string
}

/**
 * 路径节点：扫描在某来源根下发现的目录（含来源根本身 = 根节点）。
 * 身份 = 工作区 × 目录路径；树形由目录路径的前缀关系蕴含（不另存父指针）。
 * 条目的节点归属**不落库**：浏览时以 sourceUri 的父目录 == dirPath 派生。
 */
export interface PathNode {
  workspaceId: Id
  dirPath: string
  state: NodeState
}

/**
 * 退役根：来源根的**卸载记录**（工作区 × 路径 + 卸载时间）。
 *
 * 卸载来源根只删「来源根行 + 其节点树」，条目按裁决不受影响（条目全局，不由工作区拥有）——
 * 于是那些条目不再属于任何来源根、也不进任何工作区视图。该记录是它们的**可寻址凭据**：
 * 来源根据此列出「已卸载的来源根」并给出条目数与去留操作（清理条目 / 重新挂载）。
 * 条目数不在此冗余存储（按路径前缀实时统计）；重新挂载同一路径即清除本记录。
 */
export interface RetiredRoot {
  workspaceId: Id
  path: string
  retiredAt: string
}

export function isFileItem(item: Item): item is FileItem {
  return item.kind === 'file'
}

export function isAnchorItem(item: Item): item is AnchorItem {
  return item.kind === 'anchor'
}
