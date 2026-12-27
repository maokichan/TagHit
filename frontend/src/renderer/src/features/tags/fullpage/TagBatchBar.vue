<script setup lang="ts">
/**
 * 批量栏（页级动作条，池总表有选中项时原地替换其工具栏）：
 * 声明/取消声明 → 维度赋值 → 入组 → 删除 → 清空选择。
 * 维度赋值 = 一签一维度（选中集逐签 setDimension；本批新增动作，裁决见 notes）。
 * 全部走 runBatch 形状：逐签 try/catch、失败不断链、收尾按结果裁剪批选集 + bump 广播。
 */
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { X } from 'lucide-vue-next'
import { api } from '@shared/api'
import type { Dimension, Id } from '@shared/contract'
import { useTagStore } from '../../../stores/tag'
import { confirmDialog } from '../../services/dialog'
import UiSelect from '../../../components/ui/UiSelect.vue'
import { useTagsPage } from './useTagsPage'

const { t } = useI18n()
const tagStore = useTagStore()
const page = useTagsPage()

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** 隐藏选中 = 在批选集里但不在当前可见行（被搜索/维度筛掉）——如实计数不静默吞。 */
const hiddenCheckedCount = computed(
  () => [...page.checked.value].filter((id) => !page.visibleIds.value.has(id)).length
)

/** 组清单（批量入组的下拉；组分区自持自己的清单，这里独立取——动作面独立不互相牵连）。 */
const groups = ref<Array<{ id: Id; name: string }>>([])
async function loadGroups(): Promise<void> {
  try {
    groups.value = await api.groups.list()
  } catch {
    groups.value = [] // 下拉降级为空；权威错误面在组分区
  }
}
onMounted(() => void loadGroups())
watch(page.revision, () => void loadGroups())

/** 逐签执行：成功项从批选集剔除，失败收集后统一报（批不完整 ≠ 全失败）。 */
async function runBatch(ids: Id[], fn: (id: Id) => Promise<void>): Promise<void> {
  const next = new Set(page.checked.value)
  const failures: string[] = []
  for (const id of ids) {
    try {
      await fn(id)
      next.delete(id)
    } catch (e) {
      failures.push(message(e))
    }
  }
  page.settle(next)
  if (failures.length > 0) {
    page.bump()
    batchError.value = t('tags.selection.batchIncomplete', { n: failures.length, error: failures[0] })
  }
}

const batchError = ref<string | null>(null)
const batchGroupId = ref<Id | ''>('')
const batchDimId = ref<Id | ''>('')

const dims = computed<Dimension[]>(() => tagStore.dimensions)

async function batchDeclare(declare: boolean): Promise<void> {
  if (page.wsId.value === '' || page.checked.value.size === 0 || page.pageBusy.value) return
  const ids = [...page.checked.value]
  page.pageBusy.value = true
  batchError.value = null
  try {
    await runBatch(ids, (id) =>
      declare ? tagStore.declare(page.wsId.value, id) : tagStore.undeclare(page.wsId.value, id)
    )
  } finally {
    page.pageBusy.value = false
  }
}

async function batchSetDimension(): Promise<void> {
  if (batchDimId.value === '' || page.checked.value.size === 0 || page.pageBusy.value) return
  const dimId = batchDimId.value === 'none' ? null : (batchDimId.value as Id)
  const ids = [...page.checked.value]
  page.pageBusy.value = true
  batchError.value = null
  try {
    await runBatch(ids, (id) => tagStore.setTagDimension(id, dimId))
  } finally {
    page.pageBusy.value = false
  }
}

async function batchAddToGroup(): Promise<void> {
  if (batchGroupId.value === '' || page.checked.value.size === 0 || page.pageBusy.value) return
  const gid = batchGroupId.value
  const ids = [...page.checked.value]
  page.pageBusy.value = true
  batchError.value = null
  try {
    await runBatch(ids, (tid) => api.groups.addMember(gid, tid))
  } finally {
    page.pageBusy.value = false
  }
}

async function batchDelete(): Promise<void> {
  if (page.checked.value.size === 0 || page.pageBusy.value) return
  const count = page.checked.value.size
  const ok = await confirmDialog({
    title: t('tags.deleteTagTitle'),
    message: t('tags.deleteTagBatchConfirm', { n: count }),
    confirmText: t('tags.delete'),
    danger: true
  })
  if (!ok) return
  const ids = [...page.checked.value]
  page.pageBusy.value = true
  batchError.value = null
  try {
    await runBatch(ids, (id) => tagStore.remove(id))
  } finally {
    page.pageBusy.value = false
  }
}

function clearSelection(): void {
  if (page.pageBusy.value) return
  page.checked.value = new Set()
}
</script>

<template>
  <div class="flex flex-wrap items-center gap-2">
    <span class="text-[12px] text-[var(--fg-dim)] shrink-0" aria-live="polite">
      {{ $t('tags.selection.selectedCount', { n: page.checked.value.size }) }}
      <span
        v-if="hiddenCheckedCount > 0"
        :title="$t('tags.selection.hiddenHint', { n: hiddenCheckedCount })"
      >
        （+{{ hiddenCheckedCount }}）
      </span>
    </span>
    <button
      class="btn h-8 px-2 text-[11px]"
      :disabled="page.pageBusy.value || page.wsId.value === ''"
      :title="page.wsId.value === '' ? $t('tags.selection.declareNeedWs') : $t('tags.selection.declareHint')"
      @click="batchDeclare(true)"
    >
      {{ $t('tags.selection.declare') }}
    </button>
    <button
      class="btn h-8 px-2 text-[11px]"
      :disabled="page.pageBusy.value || page.wsId.value === ''"
      :title="page.wsId.value === '' ? $t('tags.selection.undeclareNeedWs') : $t('tags.selection.undeclareHint')"
      @click="batchDeclare(false)"
    >
      {{ $t('tags.selection.undeclare') }}
    </button>

    <!-- 维度赋值：一签一维度；「未分类」= 清空 dimensionId -->
    <UiSelect
      v-model="batchDimId"
      class="w-32 shrink-0"
      compact
      :options="[
        { value: '', label: $t('tags.selection.assignDimension') },
        { value: 'none', label: $t('tags.selection.dimensionNone') },
        ...dims.map((d) => ({ value: d.id, label: d.name }))
      ]"
      :disabled="page.pageBusy.value || dims.length === 0"
      :title="$t('tags.selection.pickDimension')"
      :aria-label="$t('tags.selection.batchDimensionAria')"
    />
    <button
      class="btn h-8 px-2 text-[11px]"
      :disabled="page.pageBusy.value || batchDimId === ''"
      @click="batchSetDimension"
    >
      {{ $t('tags.selection.assign') }}
    </button>

    <UiSelect
      v-model="batchGroupId"
      class="w-32 shrink-0"
      compact
      :options="[
        { value: '', label: $t('tags.selection.joinGroup') },
        ...groups.map((g) => ({ value: g.id, label: g.name }))
      ]"
      :disabled="page.pageBusy.value || groups.length === 0"
      :title="groups.length === 0 ? $t('tags.selection.needGroupFirst') : $t('tags.selection.pickGroup')"
      :aria-label="$t('tags.selection.batchAddGroupAria')"
    />
    <button
      class="btn h-8 px-2 text-[11px]"
      :disabled="page.pageBusy.value || batchGroupId === ''"
      @click="batchAddToGroup"
    >
      {{ $t('tags.selection.join') }}
    </button>
    <button
      class="btn h-8 px-2 text-[11px] text-[var(--danger)] hover:text-[var(--danger)]"
      :disabled="page.pageBusy.value"
      @click="batchDelete"
    >
      {{ $t('tags.selection.deleteAction') }}
    </button>
    <button
      class="btn h-8 w-8 shrink-0 justify-center px-0"
      :disabled="page.pageBusy.value"
      :title="$t('tags.selection.clearSelection')"
      :aria-label="$t('tags.selection.clearSelection')"
      @click="clearSelection"
    >
      <X :size="13" />
    </button>

    <div v-if="batchError" class="error-note w-full mt-1" role="alert">
      <span class="min-w-0 flex-1 break-words">{{ batchError }}</span>
      <button
        class="icon-btn h-4 w-4 shrink-0 text-[var(--danger)]"
        :title="$t('tags.close')"
        :aria-label="$t('tags.close')"
        @click="batchError = null"
      >
        <X :size="11" />
      </button>
    </div>
  </div>
</template>
