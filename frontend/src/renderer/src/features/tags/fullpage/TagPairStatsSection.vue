<script setup lang="ts">
/**
 * 对统计分区（共现/互斥）：分段视图 + 条带（共现条 = 相对强度；互斥条 = 两侧条目量，
 * 不伪造共现值），口径 = 工作区成员。数据面 = tags.stats / tags.pairStats（s32 校准钉死）。
 */
import { computed, onMounted, ref, watch } from 'vue'
import { X } from 'lucide-vue-next'
import { api } from '@shared/api'
import type { Id, TagPairStat } from '@shared/contract'
import { useTagStore } from '../../../stores/tag'
import { useTagsPage } from './useTagsPage'

const tagStore = useTagStore()
const page = useTagsPage()

const cooccur = ref<TagPairStat[]>([])
const mutex = ref<TagPairStat[]>([])
const pairsLoaded = ref(false)
const pairError = ref<string | null>(null)
const statsKind = ref<'cooccur' | 'mutex'>('cooccur')

const activePairs = computed(() => (statsKind.value === 'cooccur' ? cooccur.value : mutex.value))
const cooccurMax = computed(() => Math.max(0, ...cooccur.value.map((r) => r.together)))
const mutexMax = computed(() => Math.max(0, ...mutex.value.flatMap((r) => [r.aCount, r.bCount])))
const pct = (value: number, max: number): string =>
  max <= 0 ? '0%' : `${Math.max(value > 0 ? 4 : 0, Math.round((value / max) * 100))}%`
const cooccurPct = (r: TagPairStat): string => pct(r.together, cooccurMax.value)
const mutexPct = (n: number): string => pct(n, mutexMax.value)

const nameOf = (id: Id): string => tagStore.byId(id)?.name ?? id

async function loadPairs(): Promise<void> {
  if (page.wsId.value === '') {
    cooccur.value = []
    mutex.value = []
    pairError.value = null
    pairsLoaded.value = true
    return
  }
  try {
    const [a, b] = await Promise.all([
      api.tags.pairStats({ workspaceId: page.wsId.value, kind: 'cooccur', limit: 12 }),
      api.tags.pairStats({ workspaceId: page.wsId.value, kind: 'mutex', limit: 12 })
    ])
    cooccur.value = a
    mutex.value = b
    pairError.value = null
  } catch (e) {
    pairError.value = e instanceof Error ? e.message : String(e)
  } finally {
    pairsLoaded.value = true
  }
}

onMounted(() => void loadPairs())
watch([page.wsId, page.revision], () => void loadPairs())
</script>

<template>
  <section>
    <div class="flex items-center gap-2 mb-3">
      <h2 class="text-[13px] font-medium flex-1">{{ $t('tags.stats.title') }}</h2>
      <div v-if="page.wsId.value !== ''" class="segmented shrink-0" role="group" :aria-label="$t('tags.stats.kindAria')">
        <button
          class="segment"
          :class="{ 'segment--on': statsKind === 'cooccur' }"
          :aria-pressed="statsKind === 'cooccur'"
          @click="statsKind = 'cooccur'"
        >
          {{ $t('tags.stats.cooccur') }}
          <span class="tabular-nums opacity-70">{{ pairsLoaded ? cooccur.length : '…' }}</span>
        </button>
        <button
          class="segment"
          :class="{ 'segment--on': statsKind === 'mutex' }"
          :aria-pressed="statsKind === 'mutex'"
          @click="statsKind = 'mutex'"
        >
          {{ $t('tags.stats.mutex') }}
          <span class="tabular-nums opacity-70">{{ pairsLoaded ? mutex.length : '…' }}</span>
        </button>
      </div>
    </div>

    <div v-if="page.wsId.value === ''" class="text-[12px] text-[var(--fg-dim)]">
      {{ $t('tags.stats.needWorkspace') }}
    </div>
    <div v-else class="panel p-3">
      <div v-if="pairError" class="error-note" role="alert">
        <span class="min-w-0 flex-1 break-words">{{ pairError }}</span>
        <button
          class="icon-btn h-4 w-4 shrink-0 text-[var(--danger)]"
          :title="$t('tags.close')"
          :aria-label="$t('tags.close')"
          @click="pairError = null"
        >
          <X :size="11" />
        </button>
      </div>
      <div v-else-if="!pairsLoaded" class="py-4 text-[12px] text-[var(--fg-dim)]">
        {{ $t('tags.stats.calculating') }}
      </div>
      <ul v-else-if="activePairs.length > 0" class="divide-y divide-[var(--border)]">
        <li
          v-for="r in activePairs"
          :key="`${r.a}-${r.b}`"
          class="py-2.5"
          :title="
            statsKind === 'cooccur'
              ? $t('tags.stats.cooccurPairTitle', { a: nameOf(r.a), b: nameOf(r.b), n: r.together })
              : $t('tags.stats.mutexPairTitle', { a: nameOf(r.a), b: nameOf(r.b), aCount: r.aCount, bCount: r.bCount })
          "
        >
          <div class="flex items-baseline gap-1.5">
            <span class="min-w-0 truncate text-[12px]">{{ nameOf(r.a) }}</span>
            <span class="text-[11px] text-[var(--fg-dim)] shrink-0">
              {{ statsKind === 'cooccur' ? '+' : '·' }}
            </span>
            <span class="min-w-0 truncate text-[12px]">{{ nameOf(r.b) }}</span>
            <span class="ml-auto shrink-0 tabular-nums text-[11px] text-[var(--fg-dim)]">
              <template v-if="statsKind === 'cooccur'">{{ $t('tags.count', { n: r.together }) }}</template>
              <template v-else>{{ $t('tags.stats.mutexEach', { aCount: r.aCount, bCount: r.bCount }) }}</template>
            </span>
          </div>

          <div v-if="statsKind === 'cooccur'" class="bar-track mt-1.5" aria-hidden="true">
            <div class="bar-fill" :style="{ width: cooccurPct(r) }"></div>
          </div>
          <div v-else class="mt-1.5 flex gap-1" aria-hidden="true">
            <div class="bar-track flex-1">
              <div class="bar-fill bar-fill--dim" :style="{ width: mutexPct(r.aCount) }"></div>
            </div>
            <div class="bar-track flex-1">
              <div class="bar-fill bar-fill--dim" :style="{ width: mutexPct(r.bCount) }"></div>
            </div>
          </div>
        </li>
      </ul>
      <div v-else class="py-2 text-[12px] text-[var(--fg-dim)]">
        {{ statsKind === 'cooccur' ? $t('tags.stats.noCooccur') : $t('tags.stats.noMutex') }}
      </div>
    </div>
  </section>
</template>
