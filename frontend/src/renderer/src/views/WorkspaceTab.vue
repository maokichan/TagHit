<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, watch } from 'vue'
import { useRouter } from 'vue-router'
import ItemGrid from '../components/item/ItemGrid.vue'
import { useItemStore } from '../stores/item'
import { useTabStore } from '../stores/tab'
import { useTagStore } from '../stores/tag'
import { useWorkspaceStore } from '../stores/workspace'
import { itemRoute } from '../features/tabs'
import { createDebouncedTask } from '../lib/asyncGuard'
import { recallView } from '../lib/scrollMemory'
import { type SelectIntent } from '../features/selection'
import type { ItemContext } from '@shared/contract'
import type { ItemView } from '../lib/viewModel'

const props = defineProps<{ id: string }>()
const router = useRouter()
const itemStore = useItemStore()
const workspaceStore = useWorkspaceStore()
const tabStore = useTabStore()
const tagStore = useTagStore()

const workspaceId = props.id
// 跨工作区进入：若 store 还留着上一个工作区的目录范围，在注册 watch 与读 memKey 前先清空，
// 既保证 recallView 算对签名，又不触发额外 reload。
if (itemStore.viewWorkspaceId !== workspaceId && itemStore.scopeDirPath != null) {
  itemStore.setScope(null)
}

/** 卡片标签点击 = 翻转搜索框里的该标签词元（筛选的唯一书写处在搜索框，词元留在栏里随时可改）。 */
function onTagClick(tagId: string): void {
  const tag = tagStore.allTags.find((t) => t.id === tagId)
  if (tag != null) itemStore.toggleSearchTagToken(tag.name)
}

/** 滚动记忆键：工作区 + 视图签名——条件变了不还原旧位置。 */
const memKey = computed(() => `${workspaceId}|${itemStore.viewSignature()}`)

function reload(): void {
  void itemStore.load(workspaceId)
}
const keywordReload = createDebouncedTask(reload, 250)

// 比较实际条件，避免 setSearch 重建同值数组时绕过关键词防抖。
watch(
  () => JSON.stringify(
    [
      itemStore.filter.tagIds,
      itemStore.filter.excludedTagIds,
      itemStore.filter.mediaTypes,
      itemStore.filter.untaggedOnly,
      itemStore.sortBy,
      itemStore.sortDir,
      itemStore.scopeDirPath
    ]
  ),
  reload
)
watch(
  () => itemStore.filter.keyword,
  () => keywordReload.schedule()
)
let disposed = false
onBeforeUnmount(() => {
  disposed = true
  keywordReload.cancel()
})

onMounted(async () => {
  // 工作区清单刷新失败不阻塞视图装载（browse 不依赖它），失败随下面的 loadError 面可见
  try {
    await workspaceStore.refresh()
  } catch {
    // 清单错误已有 workspaceStore.error 在起始页明示
  }
  if (disposed) return
  // 视图条件没变（从详情页等处切回来）→ 就地刷新：不闪"加载中"、不回第一页；
  // 滚动位置由 ItemGrid 按 memKey（工作区|视图签名）还原——浏览位置跨"打开-返回"保持。
  // 条件没变但 store 被别的视图覆盖过（如切过另一个工作区标签页）→ 按视图记忆里的
  // 已加载深度一次取回：深度与位置一起复原，而不是落回第一页。
  if (
    itemStore.viewWorkspaceId === workspaceId &&
    itemStore.viewSig === itemStore.viewSignature() &&
    itemStore.items.length > 0
  ) {
    await itemStore.refreshInPlace(workspaceId)
  } else {
    await itemStore.load(workspaceId, recallView(memKey.value)?.depth)
  }
})

function openItem(item: ItemView): void {
  // 双击打开详情 = 新开一个条目标签页（当前工作区标签不受影响）；
  // 顺序上下文在此固化：详情页翻页沿的就是网格此刻的排序 + 筛选 + 范围
  const context: ItemContext = { workspaceId, ...itemStore.orderContext() }
  tabStore.openItem(item.id, workspaceId, item.title, context)
  router.push(itemRoute(item.id, context))
}

function selectItem(item: ItemView, intent: SelectIntent): void {
  // 选择意图由壳的选择模型解释（replace/toggle/range），状态变更收口在 item store
  itemStore.applySelection(item, intent)
}
</script>

<template>
  <div class="h-full flex flex-col min-h-0">
    <!-- 搜索与扫描在顶栏（D44）；计数与批量动作在状态栏 -->

    <div
      v-if="itemStore.loadError"
      class="error-note mx-3 mt-2 items-center"
    >
      <span class="flex-1">{{ itemStore.loadError }}</span>
      <button @click="itemStore.loadError = null">
        ✕
      </button>
    </div>

    <div
      v-if="itemStore.scanError"
      class="error-note mx-3 mt-2 items-center"
    >
      <span class="flex-1">{{ $t('workspaceTab.scanFailed', { error: itemStore.scanError }) }}</span>
      <button @click="itemStore.scanError = null">
        ✕
      </button>
    </div>

    <div class="flex-1 min-h-0">
      <ItemGrid
        :items="itemStore.items"
        :loading="itemStore.loading"
        :selected-id="itemStore.selected?.id ?? null"
        :selected-ids="itemStore.selectedIds"
        :has-more="itemStore.hasMore"
        :mem-key="memKey"
        @open="openItem"
        @pick="selectItem"
        @blank="itemStore.clearSelection()"
        @marquee="(ids, intent) => itemStore.setSelection(ids, intent)"
        @tag-click="onTagClick"
        @load-more="itemStore.loadMore(workspaceId)"
      />
    </div>
  </div>
</template>
