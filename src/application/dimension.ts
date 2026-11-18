/**
 * 维度（dimension）维护（应用层用例）：tag 的属性轴——呈现与管理的分区轴。
 * 一签一维度：tag.dimensionId 可空，null = 未分类（详情页归「其他」档）。
 * 删除语义（裁决见 notes/arch/2026-11-19-tag-dimensions）：同一事务内先清挂载
 * （标签归未分类）再删行，不连坐删标签——级联纪律同 cascade.ts。
 */

import type { Dimension, Id } from '../domain/index.ts'
import type { AppServices } from './services.ts'
import { normalizeName } from './input.ts'

/** 全部维度（order 升序，未分类不在列——它是呈现面的兜底档，不是管理对象）。 */
export async function listDimensions(svc: AppServices): Promise<Dimension[]> {
  return svc.store.listDimensions()
}

export async function createDimension(svc: AppServices, name: string): Promise<Dimension> {
  const dims = await svc.store.listDimensions()
  const order = dims.reduce((max, d) => Math.max(max, d.order), -1) + 1
  return svc.store.createDimension({
    id: svc.idGen.newId(),
    name: normalizeName(name, '维度名'),
    order,
  })
}

export async function renameDimension(svc: AppServices, dimensionId: Id, name: string): Promise<void> {
  await svc.store.renameDimension(dimensionId, normalizeName(name, '维度名'))
}

/** 删除维度（级联）：事务内先清挂载（标签归未分类）再删行。 */
export async function deleteDimensionCascade(svc: AppServices, dimensionId: Id): Promise<void> {
  await svc.store.transaction(async (db) => {
    await db.clearTagDimension(dimensionId)
    await db.deleteDimension(dimensionId)
  })
}

/** 重排（全序排列；排列合法性由适配器经 domain/rules.isPermutationOf 兜底）。 */
export async function reorderDimensions(svc: AppServices, orderedIds: Id[]): Promise<void> {
  await svc.store.reorderDimensions(orderedIds)
}

/** 一签一维度赋值（null = 归未分类）。 */
export async function setTagDimension(svc: AppServices, tagId: Id, dimensionId: Id | null): Promise<void> {
  await svc.store.setTagDimension(tagId, dimensionId)
}
