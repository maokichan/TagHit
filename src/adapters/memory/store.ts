/**
 * 内存适配器：实现 Store 端口（src/ports/store.ts）。
 *
 * 用途：开发期与测试的存储替身——不落盘、进程内驻留，
 * 让应用层用例先跑通、把端口契约校准到位（SQLite 适配器随后按同一接口实现）。
 *
 * 事务实现 = clone-on-write：
 * - transaction(fn)：先克隆当前状态 → fn 在克隆态上执行 → 成功则以克隆态替换当前态，
 *   抛错则丢弃克隆态（整体回滚，无部分写入）。行对象一律不可变，改动即换新对象，
 *   因此浅克隆 Map 即安全。
 * - 顶层单条读写：直接作用于当前态（单步 Map 操作在 JS 单线程内天然原子）。
 * - 不支持嵌套 transaction：对已在事务作用域内的 Store 再调 transaction → INVALID。
 *
 * 纪律：本文件只做「存储机制语义」（存在性/唯一/有序/原子），不做业务判定——
 * 规则在 domain/rules.ts，编排在应用层用例。
 */

import {
  compareTagName,
  dimensionNameTaken,
  DomainError,
  extensionOf,
  isPermutationOf,
  isSelfLink,
  isUnderDir,
  parentDir,
  tagNameTaken,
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

// ---------------------------------------------------------------------------
// 状态与克隆
// ---------------------------------------------------------------------------

interface State {
  tags: Map<Id, Tag>
  items: Map<Id, Item>
  workspaces: Map<Id, Workspace>
  collections: Map<Id, Collection>
  groups: Map<Id, Group>
  dimensions: Map<Id, Dimension>
  attachments: Map<string, ItemAttach>
  tagLinks: Map<string, TagLink>
  declarations: Map<string, Declaration>
  collectionMembers: Map<string, CollectionMember>
  groupMembers: Map<string, GroupMember>
  workspaceRoots: Map<string, WorkspaceRoot>
  pathNodes: Map<string, PathNode>
  retiredRoots: Map<string, RetiredRoot>
  /** 标签主页文档（有类型文档，独立于 Tag 行；读投影不携带，主页按需取）。 */
  tagProfiles: Map<Id, TagProfile>
}

function createEmptyState(): State {
  return {
    tags: new Map(),
    items: new Map(),
    workspaces: new Map(),
    collections: new Map(),
    groups: new Map(),
    dimensions: new Map(),
    attachments: new Map(),
    tagLinks: new Map(),
    declarations: new Map(),
    collectionMembers: new Map(),
    groupMembers: new Map(),
    workspaceRoots: new Map(),
    pathNodes: new Map(),
    retiredRoots: new Map(),
    tagProfiles: new Map(),
  }
}

/** 浅克隆全部 Map；行对象不可变（改动即换新对象），故无需深克隆。 */
function cloneState(s: State): State {
  return {
    tags: new Map(s.tags),
    items: new Map(s.items),
    workspaces: new Map(s.workspaces),
    collections: new Map(s.collections),
    groups: new Map(s.groups),
    dimensions: new Map(s.dimensions),
    attachments: new Map(s.attachments),
    tagLinks: new Map(s.tagLinks),
    declarations: new Map(s.declarations),
    collectionMembers: new Map(s.collectionMembers),
    groupMembers: new Map(s.groupMembers),
    workspaceRoots: new Map(s.workspaceRoots),
    pathNodes: new Map(s.pathNodes),
    retiredRoots: new Map(s.retiredRoots),
    tagProfiles: new Map(s.tagProfiles),
  }
}

const pairKey = (a: Id, b: Id): string => `${a}\u0000${b}`

function byNameAsc(a: { name: string }, b: { name: string }): number {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
}

// ---------------------------------------------------------------------------
// 错误辅助
// ---------------------------------------------------------------------------

function notFound(entity: string, id: Id): DomainError {
  return new DomainError('NOT_FOUND', `${entity} 不存在（${id}）`)
}

function conflict(message: string): DomainError {
  return new DomainError('CONFLICT', message)
}

function invalid(message: string): DomainError {
  return new DomainError('INVALID', message)
}

// ---------------------------------------------------------------------------
// MemoryStore
// ---------------------------------------------------------------------------

export class MemoryStore implements Store {
  private state: State

  /** 事务深度：0 = 顶层；>0 = 已在事务内（禁止嵌套）。 */
  private depth: number

  constructor(state: State = createEmptyState(), depth = 0) {
    this.state = state
    this.depth = depth
  }

  // ---- 事务 ---------------------------------------------------------------

  async transaction<T>(fn: (tx: Store) => Promise<T>): Promise<T> {
    if (this.depth > 0) throw invalid('不支持嵌套事务')
    const work = cloneState(this.state)
    const tx = new MemoryStore(work, this.depth + 1)
    try {
      const result = await fn(tx)
      this.state = work
      return result
    } catch (error) {
      // 丢弃 work：整体回滚
      throw error
    }
  }

  // ---- 标签 ---------------------------------------------------------------

  async createTag(input: NewTag): Promise<Tag> {
    const name = input.name.trim()
    if (name.length === 0) throw invalid('标签名不能为空')
    if (this.hasTagNamed(name)) throw conflict(`标签名已存在：${name}`)
    if (this.state.tags.has(input.id)) throw conflict(`标签 id 重复：${input.id}`)
    const tag: Tag = {
      id: input.id,
      name,
      description: input.description ?? null,
      dimensionId: null,
      createdAt: input.createdAt,
    }
    this.state.tags.set(tag.id, tag)
    return tag
  }

  async updateTag(id: Id, patch: { description?: string | null }): Promise<void> {
    const old = this.state.tags.get(id)
    if (!old) throw notFound('标签', id)
    this.state.tags.set(id, {
      ...old,
      description: patch.description === undefined ? old.description : patch.description,
    })
  }

  async deleteTag(id: Id): Promise<void> {
    if (!this.state.tags.delete(id)) throw notFound('标签', id)
    this.state.tagProfiles.delete(id) // 主页文档随标签行销毁（对称级联，见 ports/store.ts）
  }

  async getTag(id: Id): Promise<Tag | null> {
    return this.state.tags.get(id) ?? null
  }

  async queryTags(q?: TagsQuery): Promise<Tag[]> {
    const ids = q?.ids ? new Set(q.ids) : null
    const contains = q?.nameContains?.trim().toLowerCase()
    const out: Tag[] = []
    for (const tag of this.state.tags.values()) {
      if (ids && !ids.has(tag.id)) continue
      if (contains && !tag.name.toLowerCase().includes(contains)) continue
      out.push(tag)
    }
    out.sort(compareTagName)
    return out
  }

  async getTagProfile(id: Id): Promise<TagProfile | null> {
    if (!this.state.tags.has(id)) throw notFound('标签', id)
    return this.state.tagProfiles.get(id) ?? null
  }

  async setTagProfile(id: Id, profile: TagProfile | null): Promise<void> {
    if (!this.state.tags.has(id)) throw notFound('标签', id)
    if (profile == null) this.state.tagProfiles.delete(id)
    else this.state.tagProfiles.set(id, profile)
  }

  // ---- 条目 ---------------------------------------------------------------

  async createItem(item: Item): Promise<Item> {
    if (this.state.items.has(item.id)) throw conflict(`条目 id 重复：${item.id}`)
    this.state.items.set(item.id, item)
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
    const old = this.state.items.get(id)
    if (!old) throw notFound('条目', id)
    const next: Item =
      old.kind === 'file'
        ? {
            ...old,
            ...(patch.title !== undefined ? { title: patch.title } : {}),
            ...(patch.status !== undefined ? { status: patch.status } : {}),
            ...(patch.sourceUri !== undefined ? { sourceUri: patch.sourceUri } : {}),
            ...(patch.contentHash !== undefined ? { contentHash: patch.contentHash } : {}),
            ...(patch.size !== undefined ? { size: patch.size } : {}),
            ...(patch.fileModifiedAt !== undefined ? { fileModifiedAt: patch.fileModifiedAt } : {}),
            ...(patch.fileCreatedAt !== undefined ? { fileCreatedAt: patch.fileCreatedAt } : {}),
            ...(patch.mediaCreatedAt !== undefined ? { mediaCreatedAt: patch.mediaCreatedAt } : {}),
            ...(patch.duration !== undefined ? { duration: patch.duration } : {}),
            ...(patch.width !== undefined ? { width: patch.width } : {}),
            ...(patch.height !== undefined ? { height: patch.height } : {}),
            ...(patch.previewUri !== undefined ? { previewUri: patch.previewUri } : {}),
          }
        : {
            ...old,
            ...(patch.title !== undefined ? { title: patch.title } : {}),
          }
    this.state.items.set(id, next)
  }

  async deleteItem(id: Id): Promise<void> {
    if (!this.state.items.delete(id)) throw notFound('条目', id)
  }

  async getItem(id: Id): Promise<Item | null> {
    return this.state.items.get(id) ?? null
  }

  /** 条件命中（不含排序与分页）：queryItems 与 countItems 共用一份条件实现，防两处漂移。 */
  private matchingItems(q: ItemsQuery): ItemHit[] {
    const ids = q.ids ? new Set(q.ids) : null
    const kinds = q.kinds ? new Set(q.kinds) : null
    const titleContains = q.titleContains?.trim().toLowerCase()
    const prefix = q.underDirPath
    const hash = q.contentHash
    const anyTags = q.withAnyTag ? new Set(q.withAnyTag) : null
    const allTags = q.withAllTags ? new Set(q.withAllTags) : null
    const notAnyTags = q.withoutAnyTag ? new Set(q.withoutAnyTag) : null
    const extensionSet = q.extensions ? new Set(q.extensions.map((e) => e.toLowerCase())) : null

    const hits: ItemHit[] = []
    for (const item of this.state.items.values()) {
      if (ids && !ids.has(item.id)) continue
      if (kinds && !kinds.has(item.kind)) continue
      if (q.status !== undefined && (item.kind !== 'file' || item.status !== q.status)) continue
      if (titleContains && !item.title.toLowerCase().includes(titleContains)) continue
      // 路径段匹配（与 sqlite 的 `= ? OR instr(?, prefix + '/') = 1` 同解）
      if (prefix && (item.kind !== 'file' || !isUnderDir(prefix, item.sourceUri))) continue
      if (q.underAnyDir) {
        if (item.kind !== 'file') continue
        if (!q.underAnyDir.some((dir) => isUnderDir(dir, item.sourceUri))) continue
      }
      if (q.notUnderAnyDir) {
        if (item.kind !== 'file') continue
        if (q.notUnderAnyDir.some((dir) => isUnderDir(dir, item.sourceUri))) continue
      }
      // 扩展名命中任一（rules.extensionOf 的直接调用；sqlite 用 LIKE 等价译文）
      if (q.extensions) {
        if (item.kind !== 'file') continue
        const ext = extensionOf(item.title)
        if (ext == null || !extensionSet!.has(ext)) continue
      }
      if (q.directNodeStateIn && !this.directNodeHasState(q.directNodeStateIn, item)) continue
      if (hash && (item.kind !== 'file' || item.contentHash !== hash)) continue

      const tags = this.tagsOf(item.id)
      if (anyTags && !tags.some((t) => anyTags.has(t.id))) continue
      if (allTags && ![...allTags].every((tid) => tags.some((t) => t.id === tid))) continue
      if (notAnyTags && tags.some((t) => notAnyTags.has(t.id))) continue
      if (q.withoutTags && tags.length > 0) continue

      hits.push({ item, tags })
    }
    return hits
  }

  /** 直接节点状态派生（D18）：条目直接节点在该工作区存在且状态相符（与 sqlite 的 EXISTS 同解）。 */
  private directNodeHasState(
    cond: { workspaceId: Id; state: NodeState },
    item: Item
  ): boolean {
    if (item.kind !== 'file') return false
    const node = this.state.pathNodes.get(pairKey(cond.workspaceId, parentDir(item.sourceUri)))
    return node?.state === cond.state
  }

  /** 顺序排序（与 sqlite 的 ORDER BY 同解：orderValue + id 升序 tiebreak）。 */
  private sortHits(hits: ItemHit[], q: ItemsQuery): ItemHit[] {
    const dir = q.orderDir === 'desc' ? -1 : 1
    const order = q.order ?? 'createdAt'
    return hits.sort((a, b) => {
      const va = orderValue(a.item, order)
      const vb = orderValue(b.item, order)
      if (va < vb) return -1 * dir
      if (va > vb) return 1 * dir
      return a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0
    })
  }

  async queryItems(q: ItemsQuery = {}): Promise<ItemHit[]> {
    const hits = this.sortHits(this.matchingItems(q), q)
    const start = q.offset ?? 0
    const end = q.limit === undefined ? hits.length : start + q.limit
    return hits.slice(start, end)
  }

  async itemWindow(q: ItemWindowQuery): Promise<ItemWindow> {
    const hits = this.sortHits(this.matchingItems(q.scope), q.scope)
    const index = hits.findIndex((h) => h.item.id === q.anchorId)
    if (index < 0) return { hits: [], index: -1, from: 0, total: hits.length }
    const from = Math.max(0, index - q.radius)
    const to = Math.min(hits.length, index + q.radius + 1)
    return { hits: hits.slice(from, to), index, from, total: hits.length }
  }

  async countItems(q: ItemsQuery = {}): Promise<number> {
    return this.matchingItems(q).length
  }

  // ---- 挂载 ---------------------------------------------------------------

  async attachTag(itemId: Id, tagId: Id): Promise<void> {
    this.requireItem(itemId)
    this.requireTag(tagId)
    const key = pairKey(itemId, tagId)
    if (this.state.attachments.has(key)) return
    this.state.attachments.set(key, { itemId, tagId })
  }

  async detachTag(itemId: Id, tagId: Id): Promise<void> {
    this.requireItem(itemId)
    this.requireTag(tagId)
    this.state.attachments.delete(pairKey(itemId, tagId))
  }

  async listAttachments(opts?: { itemId?: Id; tagId?: Id }): Promise<ItemAttach[]> {
    const out: ItemAttach[] = []
    for (const row of this.state.attachments.values()) {
      if (opts?.itemId !== undefined && row.itemId !== opts.itemId) continue
      if (opts?.tagId !== undefined && row.tagId !== opts.tagId) continue
      out.push(row)
    }
    return out
  }

  // ---- 标签关联 -----------------------------------------------------------

  async linkTag(fromId: Id, toId: Id): Promise<void> {
    if (isSelfLink(fromId, toId)) throw invalid('标签不能自关联')
    this.requireTag(fromId)
    this.requireTag(toId)
    const key = pairKey(fromId, toId)
    if (this.state.tagLinks.has(key)) return
    this.state.tagLinks.set(key, { from: fromId, to: toId })
  }

  async unlinkTag(fromId: Id, toId: Id): Promise<void> {
    this.requireTag(fromId)
    this.requireTag(toId)
    this.state.tagLinks.delete(pairKey(fromId, toId))
  }

  async listTagLinks(opts?: { from?: Id; to?: Id }): Promise<TagLink[]> {
    const out: TagLink[] = []
    for (const row of this.state.tagLinks.values()) {
      if (opts?.from !== undefined && row.from !== opts.from) continue
      if (opts?.to !== undefined && row.to !== opts.to) continue
      out.push(row)
    }
    return out
  }

  // ---- 声明 ---------------------------------------------------------------

  async declareTag(workspaceId: Id, tagId: Id): Promise<void> {
    this.requireWorkspace(workspaceId)
    this.requireTag(tagId)
    const key = pairKey(workspaceId, tagId)
    if (this.state.declarations.has(key)) return
    this.state.declarations.set(key, { workspaceId, tagId })
  }

  async undeclareTag(workspaceId: Id, tagId: Id): Promise<void> {
    this.requireWorkspace(workspaceId)
    this.requireTag(tagId)
    this.state.declarations.delete(pairKey(workspaceId, tagId))
  }

  async listDeclarations(opts?: { workspaceId?: Id; tagId?: Id }): Promise<Declaration[]> {
    const out: Declaration[] = []
    for (const row of this.state.declarations.values()) {
      if (opts?.workspaceId !== undefined && row.workspaceId !== opts.workspaceId) continue
      if (opts?.tagId !== undefined && row.tagId !== opts.tagId) continue
      out.push(row)
    }
    return out
  }

  async tagStats(): Promise<TagStat[]> {
    const itemCount = new Map<Id, number>()
    for (const row of this.state.attachments.values()) {
      itemCount.set(row.tagId, (itemCount.get(row.tagId) ?? 0) + 1)
    }
    const wsCount = new Map<Id, number>()
    for (const row of this.state.declarations.values()) {
      wsCount.set(row.tagId, (wsCount.get(row.tagId) ?? 0) + 1)
    }
    const out: TagStat[] = []
    for (const tagId of this.state.tags.keys()) {
      out.push({ tagId, itemCount: itemCount.get(tagId) ?? 0, workspaceCount: wsCount.get(tagId) ?? 0 })
    }
    return out
  }

  /** 成员集 = 直接节点 included 的 file 条目（与 sqlite 的 member CTE 同解）。 */
  private memberItemIds(workspaceId: Id): Id[] {
    const out: Id[] = []
    for (const item of this.state.items.values()) {
      if (item.kind !== 'file') continue
      if (this.directNodeHasState({ workspaceId, state: 'included' }, item)) out.push(item.id)
    }
    return out
  }

  async tagPairStats(q: { workspaceId: Id; kind: 'cooccur' | 'mutex'; limit: number }): Promise<TagPairStat[]> {
    const present = new Map<Id, number>()
    const pairCount = new Map<string, number>()
    for (const itemId of this.memberItemIds(q.workspaceId)) {
      const set = new Set(this.tagsOf(itemId).map((t) => t.id))
      for (const t of set) present.set(t, (present.get(t) ?? 0) + 1)
      const arr = [...set].sort()
      for (let i = 0; i < arr.length; i++) {
        for (let k = i + 1; k < arr.length; k++) {
          const key = pairKey(arr[i], arr[k])
          pairCount.set(key, (pairCount.get(key) ?? 0) + 1)
        }
      }
    }
    const ids = [...present.keys()].sort()
    if (q.kind === 'mutex') {
      const rows: TagPairStat[] = []
      for (let i = 0; i < ids.length; i++) {
        for (let k = i + 1; k < ids.length; k++) {
          const a = ids[i]!
          const b = ids[k]!
          if ((pairCount.get(pairKey(a, b)) ?? 0) === 0) {
            rows.push({ a, b, together: 0, aCount: present.get(a) ?? 0, bCount: present.get(b) ?? 0 })
          }
        }
      }
      rows.sort(
        (x, y) =>
          Math.min(y.aCount, y.bCount) - Math.min(x.aCount, x.bCount) || (x.a < y.a ? -1 : 1)
      )
      return rows.slice(0, q.limit)
    }
    const rows: TagPairStat[] = []
    for (const [key, together] of pairCount) {
      const [a, b] = key.split('\u0000')
      rows.push({ a: a!, b: b!, together, aCount: present.get(a!) ?? 0, bCount: present.get(b!) ?? 0 })
    }
    rows.sort((x, y) => y.together - x.together || (x.a < y.a ? -1 : 1))
    return rows.slice(0, q.limit)
  }

  // ---- 工作区 -------------------------------------------------------------

  async createWorkspace(input: NewWorkspace): Promise<Workspace> {
    if (this.state.workspaces.has(input.id)) throw conflict(`工作区 id 重复：${input.id}`)
    const ws: Workspace = { id: input.id, name: input.name, createdAt: input.createdAt }
    this.state.workspaces.set(ws.id, ws)
    return ws
  }

  async deleteWorkspace(id: Id): Promise<void> {
    if (!this.state.workspaces.delete(id)) throw notFound('工作区', id)
  }

  async getWorkspace(id: Id): Promise<Workspace | null> {
    return this.state.workspaces.get(id) ?? null
  }

  async listWorkspaces(): Promise<Workspace[]> {
    return [...this.state.workspaces.values()].sort(byNameAsc)
  }

  // ---- 来源根与路径节点 -----------------------------------------------------

  async addWorkspaceRoot(workspaceId: Id, path: string): Promise<void> {
    this.requireWorkspace(workspaceId)
    const key = pairKey(workspaceId, path)
    if (this.state.workspaceRoots.has(key)) return
    this.state.workspaceRoots.set(key, { workspaceId, path })
  }

  async removeWorkspaceRoot(workspaceId: Id, path: string): Promise<void> {
    this.requireWorkspace(workspaceId)
    this.state.workspaceRoots.delete(pairKey(workspaceId, path))
    for (const node of this.nodesOf(workspaceId)) {
      if (isUnderDir(path, node.dirPath)) {
        this.state.pathNodes.delete(pairKey(workspaceId, node.dirPath))
      }
    }
  }

  async listWorkspaceRoots(workspaceId: Id): Promise<WorkspaceRoot[]> {
    const out: WorkspaceRoot[] = []
    for (const root of this.state.workspaceRoots.values()) {
      if (root.workspaceId === workspaceId) out.push(root)
    }
    out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    return out
  }

  async ensurePathNode(workspaceId: Id, dirPath: string, state: NodeState = 'included'): Promise<void> {
    this.requireWorkspace(workspaceId)
    const key = pairKey(workspaceId, dirPath)
    if (this.state.pathNodes.has(key)) return // 不改动既有状态（扫描不覆盖用户排除）
    this.state.pathNodes.set(key, { workspaceId, dirPath, state })
  }

  async deletePathNode(workspaceId: Id, dirPath: string): Promise<void> {
    this.state.pathNodes.delete(pairKey(workspaceId, dirPath))
  }

  async setPathNodeState(workspaceId: Id, dirPath: string, state: NodeState): Promise<void> {
    const key = pairKey(workspaceId, dirPath)
    const existing = this.state.pathNodes.get(key)
    if (!existing) throw notFound('路径节点', dirPath)
    this.state.pathNodes.set(key, { ...existing, state })
  }

  async listPathNodes(opts?: { workspaceId?: Id; dirPrefix?: string }): Promise<PathNode[]> {
    const out: PathNode[] = []
    for (const node of this.state.pathNodes.values()) {
      if (opts?.workspaceId !== undefined && node.workspaceId !== opts.workspaceId) continue
      if (opts?.dirPrefix !== undefined && !isUnderDir(opts.dirPrefix, node.dirPath)) continue
      out.push(node)
    }
    out.sort((a, b) => (a.dirPath < b.dirPath ? -1 : a.dirPath > b.dirPath ? 1 : 0))
    return out
  }

  // ---- 退役根（来源根的卸载记录） -------------------------------------------

  async addRetiredRoot(row: RetiredRoot): Promise<void> {
    this.requireWorkspace(row.workspaceId)
    this.state.retiredRoots.set(pairKey(row.workspaceId, row.path), row)
  }

  async listRetiredRoots(opts?: { workspaceId?: Id }): Promise<RetiredRoot[]> {
    const out: RetiredRoot[] = []
    for (const row of this.state.retiredRoots.values()) {
      if (opts?.workspaceId !== undefined && row.workspaceId !== opts.workspaceId) continue
      out.push(row)
    }
    out.sort((a, b) =>
      a.retiredAt < b.retiredAt
        ? -1
        : a.retiredAt > b.retiredAt
          ? 1
          : a.path < b.path
            ? -1
            : a.path > b.path
              ? 1
              : 0
    )
    return out
  }

  async removeRetiredRoot(workspaceId: Id, path: string): Promise<void> {
    this.state.retiredRoots.delete(pairKey(workspaceId, path))
  }

  // ---- 作品 ---------------------------------------------------------------

  async createCollection(input: NewCollection): Promise<Collection> {
    this.requireItem(input.anchorItemId)
    if (this.state.collections.has(input.id)) throw conflict(`作品 id 重复：${input.id}`)
    const collection: Collection = {
      id: input.id,
      name: input.name,
      anchorItemId: input.anchorItemId,
      createdAt: input.createdAt,
    }
    this.state.collections.set(collection.id, collection)
    return collection
  }

  async renameCollection(id: Id, name: string): Promise<void> {
    const old = this.state.collections.get(id)
    if (!old) throw notFound('作品', id)
    this.state.collections.set(id, { ...old, name })
  }

  async deleteCollection(id: Id): Promise<void> {
    if (!this.state.collections.delete(id)) throw notFound('作品', id)
  }

  async getCollection(id: Id): Promise<Collection | null> {
    return this.state.collections.get(id) ?? null
  }

  async listCollections(): Promise<Collection[]> {
    return [...this.state.collections.values()].sort(byNameAsc)
  }

  async appendCollectionMember(collectionId: Id, itemId: Id): Promise<void> {
    this.requireCollection(collectionId)
    this.requireItem(itemId)
    const key = pairKey(collectionId, itemId)
    if (this.state.collectionMembers.has(key)) return
    const max = this.membersOfCollection(collectionId).reduce((m, r) => Math.max(m, r.position), -1)
    this.state.collectionMembers.set(key, { collectionId, itemId, position: max + 1 })
  }

  async removeCollectionMember(collectionId: Id, itemId: Id): Promise<void> {
    this.requireCollection(collectionId)
    this.requireItem(itemId)
    const key = pairKey(collectionId, itemId)
    if (!this.state.collectionMembers.delete(key)) return
    // 压实位置
    const rows = this.membersOfCollection(collectionId).sort((a, b) => a.position - b.position)
    rows.forEach((row, i) => {
      if (row.position !== i) {
        this.state.collectionMembers.delete(pairKey(collectionId, row.itemId))
        this.state.collectionMembers.set(pairKey(collectionId, row.itemId), { ...row, position: i })
      }
    })
  }

  async reorderCollectionMembers(collectionId: Id, orderedItemIds: Id[]): Promise<void> {
    this.requireCollection(collectionId)
    const current = this.membersOfCollection(collectionId).map((r) => r.itemId)
    if (!isPermutationOf(current, orderedItemIds)) throw invalid('重排必须恰好是当前成员集合的一个排列')
    // 整组重写位置
    for (const row of this.membersOfCollection(collectionId)) {
      this.state.collectionMembers.delete(pairKey(collectionId, row.itemId))
    }
    orderedItemIds.forEach((itemId, i) => {
      this.state.collectionMembers.set(pairKey(collectionId, itemId), {
        collectionId,
        itemId,
        position: i,
      })
    })
  }

  async listCollectionMemberships(opts?: {
    collectionId?: Id
    itemId?: Id
  }): Promise<CollectionMember[]> {
    const out: CollectionMember[] = []
    for (const row of this.state.collectionMembers.values()) {
      if (opts?.collectionId !== undefined && row.collectionId !== opts.collectionId) continue
      if (opts?.itemId !== undefined && row.itemId !== opts.itemId) continue
      out.push(row)
    }
    out.sort((a, b) => a.position - b.position)
    return out
  }

  // ---- 组 ---------------------------------------------------------------

  async createGroup(input: NewGroup): Promise<Group> {
    if (this.state.groups.has(input.id)) throw conflict(`组 id 重复：${input.id}`)
    const group: Group = { id: input.id, name: input.name, createdAt: input.createdAt }
    this.state.groups.set(group.id, group)
    return group
  }

  async renameGroup(id: Id, name: string): Promise<void> {
    const old = this.state.groups.get(id)
    if (!old) throw notFound('组', id)
    this.state.groups.set(id, { ...old, name })
  }

  async deleteGroup(id: Id): Promise<void> {
    if (!this.state.groups.delete(id)) throw notFound('组', id)
  }

  async getGroup(id: Id): Promise<Group | null> {
    return this.state.groups.get(id) ?? null
  }

  async listGroups(): Promise<Group[]> {
    return [...this.state.groups.values()].sort(byNameAsc)
  }

  async addGroupMember(groupId: Id, tagId: Id): Promise<void> {
    this.requireGroup(groupId)
    this.requireTag(tagId)
    const key = pairKey(groupId, tagId)
    if (this.state.groupMembers.has(key)) return
    this.state.groupMembers.set(key, { groupId, tagId })
  }

  async removeGroupMember(groupId: Id, tagId: Id): Promise<void> {
    this.requireGroup(groupId)
    this.requireTag(tagId)
    this.state.groupMembers.delete(pairKey(groupId, tagId))
  }

  async listGroupMemberships(opts?: { groupId?: Id; tagId?: Id }): Promise<GroupMember[]> {
    const out: GroupMember[] = []
    for (const row of this.state.groupMembers.values()) {
      if (opts?.groupId !== undefined && row.groupId !== opts.groupId) continue
      if (opts?.tagId !== undefined && row.tagId !== opts.tagId) continue
      out.push(row)
    }
    return out
  }

  // ---- 维度（tag 的属性轴） ----------------------------------------------

  async createDimension(input: NewDimension): Promise<Dimension> {
    if (this.state.dimensions.has(input.id)) throw conflict(`维度 id 重复：${input.id}`)
    if (this.hasDimensionNamed(input.name)) throw conflict(`维度名已存在：${input.name}`)
    const dim: Dimension = { id: input.id, name: input.name, order: input.order }
    this.state.dimensions.set(dim.id, dim)
    return dim
  }

  async renameDimension(id: Id, name: string): Promise<void> {
    const old = this.state.dimensions.get(id)
    if (!old) throw notFound('维度', id)
    if (this.hasDimensionNamed(name, id)) throw conflict(`维度名已存在：${name}`)
    this.state.dimensions.set(id, { ...old, name })
  }

  async deleteDimension(id: Id): Promise<void> {
    if (!this.state.dimensions.delete(id)) throw notFound('维度', id)
  }

  async listDimensions(): Promise<Dimension[]> {
    return [...this.state.dimensions.values()].sort(
      (a, b) => a.order - b.order || compareTagName(a, b)
    )
  }

  async reorderDimensions(orderedIds: Id[]): Promise<void> {
    const current = [...this.state.dimensions.values()].map((d) => d.id)
    if (!isPermutationOf(current, orderedIds)) throw invalid('重排必须恰好是当前维度集合的一个排列')
    // 整组换新 Map：顶层调用保持单条赋值的原子性（组内多写在事务内本就整体生效）
    const next = new Map(this.state.dimensions)
    orderedIds.forEach((id, i) => {
      const d = next.get(id)!
      next.set(id, { ...d, order: i })
    })
    this.state.dimensions = next
  }

  async clearTagDimension(dimensionId: Id): Promise<void> {
    for (const [id, tag] of this.state.tags) {
      if (tag.dimensionId === dimensionId) {
        this.state.tags.set(id, { ...tag, dimensionId: null })
      }
    }
  }

  async setTagDimension(tagId: Id, dimensionId: Id | null): Promise<void> {
    const tag = this.state.tags.get(tagId)
    if (!tag) throw notFound('标签', tagId)
    if (dimensionId != null && !this.state.dimensions.has(dimensionId)) {
      throw notFound('维度', dimensionId)
    }
    this.state.tags.set(tagId, { ...tag, dimensionId })
  }

  // ---- 内部辅助 -----------------------------------------------------------

  private hasTagNamed(name: string): boolean {
    return tagNameTaken([...this.state.tags.values()], name)
  }

  /** 维度名占用判定（exceptId = 改名时排除自身）。 */
  private hasDimensionNamed(name: string, exceptId?: Id): boolean {
    const others = [...this.state.dimensions.values()].filter((d) => d.id !== exceptId)
    return dimensionNameTaken(others, name)
  }

  private tagsOf(itemId: Id): Tag[] {
    const out: Tag[] = []
    for (const row of this.state.attachments.values()) {
      if (row.itemId !== itemId) continue
      const tag = this.state.tags.get(row.tagId)
      if (tag) out.push(tag)
    }
    out.sort(compareTagName)
    return out
  }

  private membersOfCollection(collectionId: Id): CollectionMember[] {
    const out: CollectionMember[] = []
    for (const row of this.state.collectionMembers.values()) {
      if (row.collectionId === collectionId) out.push(row)
    }
    return out
  }

  private nodesOf(workspaceId: Id): PathNode[] {
    const out: PathNode[] = []
    for (const node of this.state.pathNodes.values()) {
      if (node.workspaceId === workspaceId) out.push(node)
    }
    return out
  }

  private requireTag(id: Id): void {
    if (!this.state.tags.has(id)) throw notFound('标签', id)
  }

  private requireItem(id: Id): void {
    if (!this.state.items.has(id)) throw notFound('条目', id)
  }

  private requireWorkspace(id: Id): void {
    if (!this.state.workspaces.has(id)) throw notFound('工作区', id)
  }

  private requireCollection(id: Id): void {
    if (!this.state.collections.has(id)) throw notFound('作品', id)
  }

  private requireGroup(id: Id): void {
    if (!this.state.groups.has(id)) throw notFound('组', id)
  }
}

/** 新建一个空的内存 Store（应用层/测试入口）。 */
export function createMemoryStore(): Store {
  return new MemoryStore()
}

/** 按字段取排序值；anchor 条目缺省取空串或 -1，与 SQLite orderExpr 同解。 */
function orderValue(
  item: Item,
  order:
    | 'createdAt'
    | 'title'
    | 'sourceUri'
    | 'fileModifiedAt'
    | 'fileCreatedAt'
    | 'mediaCreatedAt'
    | 'size'
    | 'resolution'
    | 'duration'
): string | number {
  switch (order) {
    case 'createdAt':
      return item.createdAt
    case 'title':
      return item.title
    case 'sourceUri':
      return item.kind === 'file' ? item.sourceUri : ''
    case 'fileModifiedAt':
      return item.kind === 'file' ? (item.fileModifiedAt ?? '') : ''
    case 'fileCreatedAt':
      return item.kind === 'file' ? (item.fileCreatedAt ?? '') : ''
    case 'mediaCreatedAt':
      return item.kind === 'file' ? (item.mediaCreatedAt ?? '') : ''
    case 'size':
      return item.kind === 'file' ? (item.size ?? -1) : -1
    case 'resolution':
      return item.kind === 'file' ? ((item.width ?? 0) * (item.height ?? 0)) : -1
    case 'duration':
      return item.kind === 'file' ? (item.duration ?? -1) : -1
  }
}
