import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { api } from '@shared/api'
import type { Dimension, Id, Tag } from '@shared/contract'

/**
 * 标签 store：全局标签池 + 工作区声明集 + 维度（tag 的属性轴）。
 * 标签层级（TagNode/关联）不在契约 v0：设置页层级管理降级。
 */
export const useTagStore = defineStore('tag', () => {
  /** 全部全局标签池（设置/声明用），按名升序 */
  const allTags = ref<Tag[]>([])
  /** 当前工作区已声明的标签 id 集 */
  const declaredIds = ref<Id[]>([])
  /** 当前工作区已声明的标签（工作区标签页内管理视图） */
  const tags = computed<Tag[]>(() => {
    const declared = new Set(declaredIds.value)
    return allTags.value.filter((t) => declared.has(t.id))
  })
  const loading = ref(false)

  /** 维度全表（order 升序；详情页分组/池总表列/全页维度分区共用一份）。 */
  const dimensions = ref<Dimension[]>([])
  const dimensionById = computed(() => new Map(dimensions.value.map((d) => [d.id, d])))

  async function refreshDimensions(): Promise<void> {
    dimensions.value = await api.dimensions.list()
  }

  async function createDimension(name: string): Promise<Dimension> {
    const d = await api.dimensions.create(name)
    await refreshDimensions()
    return d
  }

  async function renameDimension(id: Id, name: string): Promise<void> {
    await api.dimensions.rename(id, name)
    await refreshDimensions()
  }

  async function removeDimension(id: Id): Promise<void> {
    await api.dimensions.remove(id)
    await refreshDimensions()
  }

  async function reorderDimensions(orderedIds: Id[]): Promise<void> {
    await api.dimensions.reorder(orderedIds)
    await refreshDimensions()
  }

  /** 一签一维度赋值（null = 归未分类）。 */
  async function setTagDimension(tagId: Id, dimensionId: Id | null): Promise<void> {
    await api.tags.setDimension(tagId, dimensionId)
  }

  /** 刷新全局标签池（空文本 = 全部，按名升序） */
  async function refreshAll(): Promise<void> {
    loading.value = true
    try {
      allTags.value = await api.tags.search('')
    } finally {
      loading.value = false
    }
  }

  /** 刷新某工作区已声明的标签 */
  async function refreshForWorkspace(workspaceId: Id): Promise<void> {
    loading.value = true
    try {
      declaredIds.value = await api.workspaces.declaredTags(workspaceId)
    } finally {
      loading.value = false
    }
  }

  /** 创建标签（全局），可同时声明到某工作区 */
  async function create(
    name: string,
    description?: string,
    workspaceId?: Id
  ): Promise<Tag> {
    const tag = await api.tags.create({ name, description })
    await refreshAll()
    if (workspaceId != null) {
      await api.tags.declare(workspaceId, tag.id)
      await refreshForWorkspace(workspaceId)
    }
    return tag
  }

  /** 改描述（标签全页；null = 清空）。 */
  async function update(id: Id, description: string | null): Promise<void> {
    await api.tags.update(id, description)
    await refreshAll()
  }

  async function remove(id: Id): Promise<void> {
    await api.tags.remove(id)
    await refreshAll()
  }

  /** 在某工作区声明全局标签 */
  async function declare(workspaceId: Id, tagId: Id): Promise<void> {
    await api.tags.declare(workspaceId, tagId)
    await refreshForWorkspace(workspaceId)
  }

  /** 取消在某工作区声明 */
  async function undeclare(workspaceId: Id, tagId: Id): Promise<void> {
    await api.tags.undeclare(workspaceId, tagId)
    await refreshForWorkspace(workspaceId)
  }

  function byId(id: Id): Tag | undefined {
    return allTags.value.find((t) => t.id === id)
  }

  return {
    tags,
    allTags,
    loading,
    dimensions,
    dimensionById,
    refreshDimensions,
    createDimension,
    renameDimension,
    removeDimension,
    reorderDimensions,
    setTagDimension,
    refreshAll,
    refreshForWorkspace,
    create,
    update,
    remove,
    declare,
    undeclare,
    byId
  }
})
