<script setup lang="ts">
/**
 * 功能组件：排序（displayPanel 区块）。
 * 白名单 = 契约 ItemsQuery.order（含收录/修改/创建/拍摄时间、大小、分辨率、时长、名称、路径）；
 * 使用自绘 UiSelect 替代原生 <select>。
 */
import { ArrowDownWideNarrow, ArrowUpWideNarrow } from 'lucide-vue-next'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import UiSelect from '../../../components/ui/UiSelect.vue'
import { useItemStore, type SortOrder } from '../../../stores/item'

const itemStore = useItemStore()
const { t } = useI18n()

const sortOptions = computed(() => [
  { value: 'createdAt', label: t('display.sort.createdAt') },
  { value: 'fileModifiedAt', label: t('display.sort.fileModifiedAt') },
  { value: 'fileCreatedAt', label: t('display.sort.fileCreatedAt') },
  { value: 'mediaCreatedAt', label: t('display.sort.mediaCreatedAt') },
  { value: 'size', label: t('display.sort.size') },
  { value: 'resolution', label: t('display.sort.resolution') },
  { value: 'duration', label: t('display.sort.duration') },
  { value: 'title', label: t('display.sort.title') },
  { value: 'sourceUri', label: t('display.sort.sourceUri') }
])

function onSelectSort(val: string): void {
  itemStore.sortBy = val as SortOrder
}
</script>

<template>
  <div>
    <div class="text-[11px] text-[var(--fg-dim)] mb-1.5">{{ $t('display.sort.label') }}</div>
    <div class="flex gap-1.5">
      <UiSelect
        class="flex-1 min-w-0"
        :model-value="itemStore.sortBy"
        :options="sortOptions"
        :title="$t('display.sort.fieldHint')"
        @update:model-value="onSelectSort"
      />
      <button
        class="btn"
        :title="itemStore.sortDir === 'asc' ? $t('display.sort.asc') : $t('display.sort.desc')"
        @click="itemStore.toggleSortDir()"
      >
        <ArrowUpWideNarrow v-if="itemStore.sortDir === 'asc'" :size="14" />
        <ArrowDownWideNarrow v-else :size="14" />
      </button>
    </div>
  </div>
</template>
