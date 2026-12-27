/**
 * 存储端口：应用层对外部存储的「需求清单」（被驱动端口，边界 B）。
 *
 * 端口契约的第一公民是「流动数据的类型」，其次才是适配器必须兑现的薄存取动词：
 * - 实体与关系行记录属于领域类型（src/domain/types.ts，纯数据，无行为）——
 *   它们是跨边界往返的负载，两端必须逐字节一致；
 * - 本文件只声明「跨边界输入/输出」的形状：写输入（New… 与 patch）、读契约
 *   （ItemsQuery / TagsQuery）、结果（ItemHit 等）；
 * - 动词是这些类型的进出通道：不做业务判定（规则在 rules.ts，流程在应用层用例），
 *   语义只做最小承诺，见下方「全局约定」。
 *
 * 全局约定（所有方法统一，不逐条重复；适配器一律遵守，否则不构成实现）：
 * - 异步边界：全端口 Promise。领域层保持同步纯函数（DECISIONS D4）。
 * - 事务：transaction(fn) 是「原子性」能力本身——fn 抛错则整体回滚、无部分写入；
 *   fn 收到同一事务作用域的 Store（顶层单条读写 = 适配器各开短事务）；
 *   不支持嵌套 transaction。跨多行的业务一致（删除级联等）由应用层用例编排，
 *   端口只负责「要么全部、要么没有」。
 * - 实体写：目标实体不存在 → NOT_FOUND；破坏唯一约束 → CONFLICT；
 *   破坏行结构不变量 → INVALID（码值见 domain/errors.ts）。
 * - 关系写幂等：重复 add、移除不存在的行，均为 no-op（集合语义）。
 * - 读宽松：条件引用不存在的 id 只不命中，不抛错。
 * - **事务 = 原子性的单位，不是工作量的单位**：长任务 = 短事务序列 + 可恢复状态机；
 *   任何跨 await 的多步业务必须在同一事务边界内重验前提。适配器不得以「包进一个大事务」
 *   实现长任务（扫描用例的长事务是已知债，见 TODO——外部实现者不得模仿该形态）。
 * - **删除动词只删实体行**：关联清理是应用层级联用例（application/cascade.ts）的责任。
 *   直调裸删除动词留下悬挂行（memory）或撞外键（sqlite）都不构成适配器缺陷——
 *   业务代码一律走级联用例，不走裸动词。
 */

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
} from '../domain/index.ts'

// ---------------------------------------------------------------------------
// 写输入（跨边界输入的形状；id / createdAt 由应用层经 Clock / IdGen 注入）
// ---------------------------------------------------------------------------

export interface NewTag {
  id: Id
  name: string
  description?: string | null
  createdAt: string
}

export interface NewWorkspace {
  id: Id
  name: string
  createdAt: string
}

export interface NewCollection {
  id: Id
  name: string
  /** 空条目·锚（承接作品标签）；须先建锚条目再建作品。 */
  anchorItemId: Id
  createdAt: string
}

export interface NewDimension {
  id: Id
  name: string
  /** 呈现顺序（应用层创建时取 max(order)+1；重排走 reorderDimensions 全序排列）。 */
  order: number
}

export interface NewGroup {
  id: Id
  name: string
  createdAt: string
}

// ---------------------------------------------------------------------------
// 读契约（可扩展的条件对象：全部字段可选，未给 = 不过滤；随真实查询补字段）
// ---------------------------------------------------------------------------

export interface TagsQuery {
  ids?: Id[]
  /** 名称子串过滤（不区分大小写）。 */
  nameContains?: string
}

/** 标签池统计（全局口径；标签全页总表的"挂载 / 声明"两列）。 */
export interface TagStat {
  tagId: Id
  /** 全库挂载该标签的条目数。 */
  itemCount: number
  /** 声明该标签的工作区数。 */
  workspaceCount: number
}

/**
 * 标签对统计（工作区成员口径 = 直接节点 included 的 file 条目，与浏览同一份派生）：
 * - kind `cooccur`：成员集内两标签**同时挂载**的条目数（together），按 together 降序——
 *   共现高的对是"这批内容的一体两面"，也是关联建议的数据来源；
 * - kind `mutex`：两标签都在成员集内出现、但**从不同时**挂载的对（together = 0），
 *   按 min(aCount, bCount) 降序——"最该同时出现却从不同时"排最前（互斥嫌疑 / 冗余标签线索）。
 */
export interface TagPairStat {
  /** 有序对：a < b（id 字节序），memory 与 sqlite 同一口径。 */
  a: Id
  b: Id
  together: number
  /** 两标签各自在成员集内的挂载条目数。 */
  aCount: number
  bCount: number
}

export type ItemOrderField =
  | 'createdAt'
  | 'title'
  | 'sourceUri'
  | 'fileModifiedAt'
  | 'fileCreatedAt'
  | 'mediaCreatedAt'
  | 'size'
  | 'resolution'
  | 'duration'

export interface ItemsQuery {
  ids?: Id[]
  kinds?: Item['kind'][]
  /** 仅对 file 条目生效。 */
  status?: ItemStatus
  titleContains?: string
  /**
   * 目录范围：**路径段匹配**——sourceUri 落在一个目录之内（等于该目录，或紧随分隔符之下）；
   * 大小写敏感（路径语义）；仅命中 file 条目。名字即语义：**不是**文本前缀
   * （`D:/a` 不得命中 `D:/ab/x`，那属路径段越权）。
   * 两处用途语义同一：扫描取某来源根下的既有条目、浏览「只看某节点」的范围。
   */
  underDirPath?: string
  /**
   * 不在任何给定目录之下（**脱根条目**：有来源，但没有任何来源根覆盖它）。
   * 路径段匹配同 `underDirPath`，**仅命中 file 条目**（脱根判定与清理候选共用）。
   * 空数组 = 空集的否定式，集合语义下**恒真**——全部 file 条目命中（"没有任何根，
   * 则一切有来源条目皆脱根"的如实口径）；与 `underAnyDir` 空数组的恒不命中互为对偶。
   * （"双跑一致"对两份同错并不敏感——该语义由 s35 断言钉死，改动前先看断言。）
   */
  notUnderAnyDir?: string[]
  /**
   * 落在任一给定目录之下（**路径段匹配的并集**，同 `underDirPath` 的语义；仅命中 file 条目）。
   * 与 `notUnderAnyDir` 互为否定式，区别是"并集计数"：多个目录**嵌套/重叠**时
   * 同一条目只计一次——摘要类统计用本条件，逐根求和会把重叠部分重复计入（D19 副产物修复）。
   * 空数组 = 恒不命中（空集的析取式恒假；否定式的对偶语义见 `notUnderAnyDir`）。
   */
  underAnyDir?: string[]
  /**
   * 扩展名命中任一（**展示推导条件**：媒体类别在渲染层由"类别 → 扩展名映射"定义，
   * 该映射是用户可配置的，宿主不持类别语义，只收最终扩展名集合）。
   * 判定基准 = 领域 `rules.extensionOf`（最后一个点之后的小写尾段；点在首位/末位、
   * 无点都不是扩展名）；大小写不敏感；仅命中 file 条目。
   * 空数组 = 恒不命中（空集的析取式恒假，与 `underAnyDir` 空数组同款语义）。
   */
  extensions?: string[]
  /**
   * 工作区路径节点派生（D18）：条目**直接节点**（sourceUri 父目录）须在该工作区存在，
   * 且状态等于 `state`。`state:'included'` = 浏览成员（可见性语义）；
   * `'excluded'` = 被用户排除的直接条目（统计"隐藏了多少条"用同一份译文）。
   *
   * 该条件下沉到存储而非在应用层回捞后筛：ORDER BY 与 LIMIT/OFFSET 必须一律作用于**结果集**，
   * 否则先取窗口再筛会让条目数随排序键与方向变化。
   * 语义与 `domain/paths.ts` 的 parentDir 一致（sqlite 用等价 SQL 表达式，校准 s35 逐一致比对）。
   */
  directNodeStateIn?: { workspaceId: Id; state: NodeState }
  /** 内容哈希相等（派生元数据回写：缩略图/尺寸按内容为单位共享）。 */
  contentHash?: string
  /** 命中任一挂载标签。 */
  withAnyTag?: Id[]
  /** 命中全部挂载标签。 */
  withAllTags?: Id[]
  /**
   * 挂任一给定标签即排除（渲染层 `-` 排除语法的落点：检索词 `-标签名`）。
   * 空数组/缺省 = 不排除（空集的否定式恒真，与 `notUnderAnyDir` 同款语义）。
   */
  withoutAnyTag?: Id[]
  /** 未挂任何标签。 */
  withoutTags?: boolean
  order?: ItemOrderField
  orderDir?: 'asc' | 'desc'
  limit?: number
  offset?: number
}

// ---------------------------------------------------------------------------
// 结果（跨边界输出的形状）
// ---------------------------------------------------------------------------

/** 条目 + 其全部挂载标签（不按工作区投影——投影是应用层行为）。tags 按名升序。 */
export interface ItemHit {
  item: Item
  tags: Tag[]
}

/**
 * 顺序窗口查询（条目详情页的翻页与前后预览）。
 *
 * 与分页的区别：分页问"从第 N 条起的一页"，窗口问"某一条的前后邻居是谁"——
 * 后者需要一个锚条目。顺序语义与 ItemsQuery.order/orderDir **完全一致**（tiebreak = id 升序），
 * 所以详情页翻页的顺序与它来的那个视图的顺序是同一个（顺序上下文由调用方固化）。
 */
export interface ItemWindowQuery {
  /** 结果集条件（order/orderDir 决定窗口顺序；limit/offset 不参与）。 */
  scope: ItemsQuery
  /** 锚条目 = 详情页当前条目。 */
  anchorId: Id
  /** 前后各取多少条（不含锚条目自身）。 */
  radius: number
}

export interface ItemWindow {
  /** 窗口条目，按顺序上下文排列（含锚条目——若它在结果集内；不在则为空）。 */
  hits: ItemHit[]
  /** 锚条目在结果集中的 0 起位置；不在结果集内 → -1。 */
  index: number
  /**
   * `hits[0]` 在**结果集**里的 0 起位置（窗口起点）。
   *
   * 必须给：窗口是"锚条目 ± radius"，所以 **`index` 是序列位置、不是切片位置**——
   * 调用方若拿 index 直接索引 hits，下标一过 radius 就会挑错条目（跳张），
   * 再往后直接越界（翻页失效）。切片位置 = `index - from`。
   */
  from: number
  /** 结果集总数（与 countItems 同解）。 */
  total: number
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

export interface Store {
  /**
   * 在单个事务里执行 fn(tx)。tx 与本 Store 同形，但作用域为该事务：
   * 事务内可读到自身未提交写入；fn 抛错 → 回滚并向上传播。
   */
  transaction<T>(fn: (tx: Store) => Promise<T>): Promise<T>

  // ---- 标签 tag ----------------------------------------------------------

  /** 新建标签。空名（trim 后）→ INVALID；名字大小写不敏感重复 → CONFLICT（口径见 domain/rules.tagNameTaken）。返回创建实体。 */
  createTag(input: NewTag): Promise<Tag>

  /** 改描述（name 不变；改名需求出现时在 patch 上扩展）。不存在 → NOT_FOUND。 */
  updateTag(id: Id, patch: { description?: string | null }): Promise<void>

  /** 删标签行。挂载/关联/声明/组成员行的级联删除是应用层用例，同一事务内完成。 */
  deleteTag(id: Id): Promise<void>

  getTag(id: Id): Promise<Tag | null>

  /** 条件查标签；空条件 = 全部，按标签名口径升序（与唯一性同键，见 domain/rules.compareTagName）。 */
  queryTags(q?: TagsQuery): Promise<Tag[]>
  /** 标签池统计（全局口径）。 */
  tagStats(): Promise<TagStat[]>
  /** 标签对统计（工作区成员口径；limit 钳制由应用层负责）。 */
  tagPairStats(q: { workspaceId: Id; kind: 'cooccur' | 'mutex'; limit: number }): Promise<TagPairStat[]>

  /**
   * 标签主页文档（TagProfile，有类型文档）：独立于 Tag 行的读取——列表/查询投影**不携带**文档，
   * 只在主页呈现时按需取。标签不存在 → NOT_FOUND；未写过 → null。
   * 形状归 domain/rules.normalizeTagProfile（存储读出口也过它，坏文档暴露为 INVALID）。
   */
  getTagProfile(id: Id): Promise<TagProfile | null>

  /**
   * 写标签主页文档（upsert；profile = null 即清除）。标签不存在 → NOT_FOUND。
   * 生命周期随标签行：deleteTag 时两适配器各自随行删除（对称级联，不进应用层用例）。
   */
  setTagProfile(id: Id, profile: TagProfile | null): Promise<void>

  // ---- 条目 item ---------------------------------------------------------

  /** 新建条目（file 或 anchor）。id 重复 → CONFLICT。返回创建实体。 */
  createItem(item: Item): Promise<Item>

  /**
   * 局部更新（title / 状态 / 文件事实）。file 专用字段对 anchor 条目忽略；
   * 传 null 清空可空字段。不存在 → NOT_FOUND。
   */
  updateItem(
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
  ): Promise<void>

  /** 删条目行。挂载/成员行的级联删除是应用层用例。 */
  deleteItem(id: Id): Promise<void>

  getItem(id: Id): Promise<Item | null>

  /** 条件查条目；空条件 = 全部。默认 createdAt 升序（同值按 id 稳定）。 */
  queryItems(q: ItemsQuery): Promise<ItemHit[]>

  /**
   * 与 queryItems **同条件**的命中总数（limit/offset 不参与——分页总数语义）。
   * 与 queryItems 必须同解：两处的条件构建在适配器内共用一份实现。
   */
  countItems(q: ItemsQuery): Promise<number>

  /**
   * 顺序窗口：按 scope 的顺序定位 anchorId，返回其前后各 radius 条（详情页翻页 + 前后预览）。
   * 命中集合与 countItems/queryItems 同解；锚条目不在集合内 → `index = -1`、`hits = []`（读宽松）。
   */
  itemWindow(q: ItemWindowQuery): Promise<ItemWindow>

  // ---- 挂载：条目 × 标签（条目级；关系记录 ItemAttach） ------------------

  /** 打标。两端须存在（否则 NOT_FOUND）；已挂 → no-op。 */
  attachTag(itemId: Id, tagId: Id): Promise<void>

  /** 卸标。行不存在 → no-op；端点实体不存在 → NOT_FOUND。 */
  detachTag(itemId: Id, tagId: Id): Promise<void>

  /** 挂载行查询（删除级联反查用）。可按 itemId / tagId 过滤。 */
  listAttachments(opts?: { itemId?: Id; tagId?: Id }): Promise<ItemAttach[]>

  // ---- 标签关联：有向 tag → tag（语义由使用方组织，领域不解义） ----------

  /** 建关联。自环 → INVALID（domain/rules.isSelfLink）；同向已存在 → no-op；端点不存在 → NOT_FOUND。 */
  linkTag(fromId: Id, toId: Id): Promise<void>

  /** 拆关联。行不存在 → no-op；端点实体不存在 → NOT_FOUND。 */
  unlinkTag(fromId: Id, toId: Id): Promise<void>

  /** 关联行查询。可按 from / to 过滤。 */
  listTagLinks(opts?: { from?: Id; to?: Id }): Promise<TagLink[]>

  // ---- 声明：工作区 × 标签（读取端投影的事实） ---------------------------

  /** 声明。两端须存在（否则 NOT_FOUND）；已声明 → no-op。 */
  declareTag(workspaceId: Id, tagId: Id): Promise<void>

  /** 撤销声明。行不存在 → no-op；端点实体不存在 → NOT_FOUND。 */
  undeclareTag(workspaceId: Id, tagId: Id): Promise<void>

  /** 声明行查询（投影与删除级联反查用）。可按 workspaceId / tagId 过滤。 */
  listDeclarations(opts?: { workspaceId?: Id; tagId?: Id }): Promise<Declaration[]>

  // ---- 工作区 workspace ---------------------------------------------------

  /** 返回创建的工作区。名称允许重复，身份由 id 区分。 */
  createWorkspace(input: NewWorkspace): Promise<Workspace>

  /** 删工作区行；其声明的级联删除是应用层用例。 */
  deleteWorkspace(id: Id): Promise<void>

  getWorkspace(id: Id): Promise<Workspace | null>

  /** 全部工作区，按名升序。 */
  listWorkspaces(): Promise<Workspace[]>

  // ---- 来源根（配置行）与路径节点（扫描产物） ------------------------------

  /** 挂来源根。workspace 须存在（否则 NOT_FOUND）；重复（workspace × path）→ no-op。 */
  addWorkspaceRoot(workspaceId: Id, path: string): Promise<void>

  /**
   * 卸来源根并删除其整棵节点树（dirPath == path 或在其下）。行不存在 → no-op；
   * workspace 不存在 → NOT_FOUND。条目不受影响（条目全局，不由工作区拥有）。
   */
  removeWorkspaceRoot(workspaceId: Id, path: string): Promise<void>

  /** 来源根列表（读宽松：workspace 不存在返回空）。 */
  listWorkspaceRoots(workspaceId: Id): Promise<WorkspaceRoot[]>

  /**
   * 确保节点存在：缺失则按给定 state（缺省 included）插入；已存在**不改动**状态
   * （扫描不得覆盖用户的 excluded 意图）。workspace 须存在（否则 NOT_FOUND）。
   */
  ensurePathNode(workspaceId: Id, dirPath: string, state?: NodeState): Promise<void>

  /** 删单个节点行（目录消失时的清理）。行不存在 → no-op。 */
  deletePathNode(workspaceId: Id, dirPath: string): Promise<void>

  /** 改节点状态（UI 排除目录）。节点不存在 → NOT_FOUND。 */
  setPathNodeState(workspaceId: Id, dirPath: string, state: NodeState): Promise<void>

  /** 节点列表，按 dirPath 升序。可按 workspaceId / dirPrefix 过滤（读宽松）。 */
  listPathNodes(opts?: { workspaceId?: Id; dirPrefix?: string }): Promise<PathNode[]>

  // ---- 退役根（来源根的卸载记录；条目去留的可寻址凭据） --------------------

  /** 记录退役根（workspace × path 幂等：已存在则刷新 retiredAt）。workspace 须存在。 */
  addRetiredRoot(row: RetiredRoot): Promise<void>

  /** 退役根列表，按 retiredAt 升序（同刻按 path 升序稳定）。读宽松。 */
  listRetiredRoots(opts?: { workspaceId?: Id }): Promise<RetiredRoot[]>

  /** 删退役根记录（重新挂载/清理后收尾）。行不存在 → no-op。 */
  removeRetiredRoot(workspaceId: Id, path: string): Promise<void>

  // ---- 作品 collection（有序成员 + 锚条目承载标签） -----------------------

  /** 锚条目须已存在（否则 NOT_FOUND）。返回创建实体。 */
  createCollection(input: NewCollection): Promise<Collection>

  renameCollection(id: Id, name: string): Promise<void>

  /** 删作品行；成员与锚条目的级联删除是应用层用例（删除级联）。 */
  deleteCollection(id: Id): Promise<void>

  getCollection(id: Id): Promise<Collection | null>

  /** 全部作品，按名升序。 */
  listCollections(): Promise<Collection[]>

  /** 末尾追加成员（position 递增）。已在该作品 → no-op；端点不存在 → NOT_FOUND。 */
  appendCollectionMember(collectionId: Id, itemId: Id): Promise<void>

  /** 移除成员并压实位置。行不存在 → no-op；端点实体不存在 → NOT_FOUND。 */
  removeCollectionMember(collectionId: Id, itemId: Id): Promise<void>

  /**
   * 整体重排：orderedItemIds 必须是当前成员集合的一个排列（集合相同，domain/rules.isPermutationOf），
   * 否则 → INVALID（防静默丢成员）。collection 不存在 → NOT_FOUND。
   */
  reorderCollectionMembers(collectionId: Id, orderedItemIds: Id[]): Promise<void>

  /** 成员行查询，按 position 升序。可按 collectionId / itemId 过滤。 */
  listCollectionMemberships(opts?: { collectionId?: Id; itemId?: Id }): Promise<CollectionMember[]>

  // ---- 组 group（组织标签的扁平容器；成员无序） ---------------------------

  createGroup(input: NewGroup): Promise<Group>

  renameGroup(id: Id, name: string): Promise<void>

  /** 删组行；其成员行的级联删除是应用层用例。 */
  deleteGroup(id: Id): Promise<void>

  getGroup(id: Id): Promise<Group | null>

  /** 全部组，按名升序。 */
  listGroups(): Promise<Group[]>

  /** 加成员。端点不存在 → NOT_FOUND；已加入 → no-op。 */
  addGroupMember(groupId: Id, tagId: Id): Promise<void>

  /** 移除成员。行不存在 → no-op；端点实体不存在 → NOT_FOUND。 */
  removeGroupMember(groupId: Id, tagId: Id): Promise<void>

  /** 成员行查询。可按 groupId / tagId 过滤。 */
  listGroupMemberships(opts?: { groupId?: Id; tagId?: Id }): Promise<GroupMember[]>

  // ---- 维度 dimension（tag 的属性轴；一签一维度，null = 未分类） ------------

  /** 新建维度。空名（trim 后）→ INVALID；同名（trim + 小写口径，见 domain/rules.dimensionNameTaken）→ CONFLICT。返回创建实体。 */
  createDimension(input: NewDimension): Promise<Dimension>

  /** 改名。不存在 → NOT_FOUND；同名冲突（自身除外）→ CONFLICT。 */
  renameDimension(id: Id, name: string): Promise<void>

  /**
   * 删维度行。挂在该维度上的标签的 dimensionId 清理是应用层级联用例
   * （事务内先 clearTagDimension 再删行——sqlite 侧有外键，裸删会撞 FK，
   * 业务代码一律走 deleteDimensionCascade，不走裸动词）。
   */
  deleteDimension(id: Id): Promise<void>

  /** 全部维度，按 order 升序（同值按名升序稳定）。 */
  listDimensions(): Promise<Dimension[]>

  /**
   * 整体重排：orderedIds 必须是当前维度集合的一个排列（domain/rules.isPermutationOf），
   * 否则 → INVALID（防静默丢维度）；order 按数组下标重写（0 起）。
   */
  reorderDimensions(orderedIds: Id[]): Promise<void>

  /** 批量清空挂在该维度上的标签的 dimensionId（删除级联用例的助手；维度不存在也 no-op）。 */
  clearTagDimension(dimensionId: Id): Promise<void>

  /** 设置标签的维度（一签一维度；null = 归未分类）。tag 不存在 → NOT_FOUND；dimension 非空且不存在 → NOT_FOUND。 */
  setTagDimension(tagId: Id, dimensionId: Id | null): Promise<void>
}
