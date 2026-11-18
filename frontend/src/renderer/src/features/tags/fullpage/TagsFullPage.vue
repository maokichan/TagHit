<script setup lang="ts">
/**
 * 标签 —— 全页呈现面（contentTab；版心归壳，本组件只出内容）——**壳**。
 *
 * 分区编排：池总表（含批量栏就地切换）→ 维度 → 组 → 数字键速打 → 对统计。
 * 交互与数据自持在各分区（features/tags/fullpage/），本壳只装配并提供页内会话态
 * （批选集/动作互斥/修订广播，见 useTagsPage）。
 * 维度 = tag 的属性轴（呈现/管理分区轴），与「组」分家——组是池管理篮子。
 */
import { computed, onMounted } from 'vue'
import { useTagStore } from '../../../stores/tag'
import { provideTagsPage } from './useTagsPage'
import TagPoolSection from './TagPoolSection.vue'
import TagDimensionsSection from './TagDimensionsSection.vue'
import TagGroupsSection from './TagGroupsSection.vue'
import TagPinsSection from './TagPinsSection.vue'
import TagPairStatsSection from './TagPairStatsSection.vue'

const props = defineProps<{ workspaceId?: string | null }>()
const wsId = computed(() => props.workspaceId ?? '')
const tagStore = useTagStore()

provideTagsPage(wsId)

onMounted(() => {
  void tagStore.refreshAll()
  void tagStore.refreshDimensions()
})
</script>

<template>
  <div class="max-w-3xl space-y-8">
    <TagPoolSection />
    <TagDimensionsSection />
    <TagGroupsSection />
    <TagPinsSection />
    <TagPairStatsSection />
  </div>
</template>
