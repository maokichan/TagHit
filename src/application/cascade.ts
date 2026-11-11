/**
 * 删除级联（应用层用例）。
 * 每个删除都在**单个事务**内：先经反查原语清掉全部关联行，再删实体行——
 * 任一步失败整体回滚，不残留悬挂引用。
 * 各实体删除语义：
 * - 标签：清挂载 / 双向标签关联 / 声明 / 组成员行；
 * - 条目：清挂载与所在作品的成员行；
 * - 作品：清成员行 → 删作品行 → 级联删锚条目（先删引用方，兼容 SQLite 外键）；
 * - 组：清组成员行；
 * - 工作区：清来源根（含节点树）、退役根记录与声明行。
 */

import { DomainError } from '../domain/index.ts'
import type { Id } from '../domain/index.ts'
import type { Store } from '../ports/index.ts'
import type { AppServices } from './services.ts'

/** 删除条目行并清理其挂载/成员行（删除级联与扫描在事务内复用）。 */
export async function deleteItemIn(db: Store, itemId: Id): Promise<void> {
  for (const row of await db.listAttachments({ itemId })) {
    await db.detachTag(itemId, row.tagId)
  }
  for (const member of await db.listCollectionMemberships({ itemId })) {
    await db.removeCollectionMember(member.collectionId, itemId)
  }
  await db.deleteItem(itemId)
}

export async function deleteItemCascade(svc: AppServices, itemId: Id): Promise<void> {
  await svc.store.transaction((db) => deleteItemIn(db, itemId))
}

export async function deleteTagCascade(svc: AppServices, tagId: Id): Promise<void> {
  await svc.store.transaction(async (db) => {
    for (const row of await db.listAttachments({ tagId })) {
      await db.detachTag(row.itemId, tagId)
    }
    for (const link of await db.listTagLinks({ from: tagId })) {
      await db.unlinkTag(tagId, link.to)
    }
    for (const link of await db.listTagLinks({ to: tagId })) {
      await db.unlinkTag(link.from, tagId)
    }
    for (const row of await db.listDeclarations({ tagId })) {
      await db.undeclareTag(row.workspaceId, tagId)
    }
    for (const member of await db.listGroupMemberships({ tagId })) {
      await db.removeGroupMember(member.groupId, tagId)
    }
    await db.deleteTag(tagId)
  })
}

export async function deleteCollectionCascade(svc: AppServices, collectionId: Id): Promise<void> {
  await svc.store.transaction(async (db) => {
    for (const member of await db.listCollectionMemberships({ collectionId })) {
      await db.removeCollectionMember(collectionId, member.itemId)
    }
    const collection = await db.getCollection(collectionId)
    if (!collection) throw new DomainError('NOT_FOUND', `作品 不存在（${collectionId}）`)
    // 先删 collection 行再级联删锚条目：SQLite 外键（collections.anchorItemId → items.id）要求先解除引用
    await db.deleteCollection(collectionId)
    await deleteItemIn(db, collection.anchorItemId)
  })
}

export async function deleteGroupCascade(svc: AppServices, groupId: Id): Promise<void> {
  await svc.store.transaction(async (db) => {
    for (const member of await db.listGroupMemberships({ groupId })) {
      await db.removeGroupMember(groupId, member.tagId)
    }
    await db.deleteGroup(groupId)
  })
}

export async function deleteWorkspaceCascade(svc: AppServices, workspaceId: Id): Promise<void> {
  await svc.store.transaction(async (db) => {
    // 来源根（含其节点树）与遗留节点先清，避免 SQLite 外键违约；
    // 退役根记录随工作区一并收尾（retiredRoots.workspaceId 外键指向 workspaces，
    // 漏清则卸载过根的工作区删除必撞 FK——审计 #5 实证 bug；记录归属工作区，工作区亡则记录亡，
    // 条目本身全局保留，在其他工作区视角转为「无记录残留」）
    for (const root of await db.listWorkspaceRoots(workspaceId)) {
      await db.removeWorkspaceRoot(workspaceId, root.path)
    }
    for (const retired of await db.listRetiredRoots({ workspaceId })) {
      await db.removeRetiredRoot(workspaceId, retired.path)
    }
    for (const node of await db.listPathNodes({ workspaceId })) {
      await db.deletePathNode(workspaceId, node.dirPath)
    }
    for (const row of await db.listDeclarations({ workspaceId })) {
      await db.undeclareTag(workspaceId, row.tagId)
    }
    await db.deleteWorkspace(workspaceId)
  })
}
