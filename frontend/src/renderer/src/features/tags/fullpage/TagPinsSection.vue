<script setup lang="ts">
/**
 * 数字键速打分区：详情页 1..9 直达；映射归标签职能，配置只在此页。
 * 装载即校验：pin 只认工作区声明集内的标签（失效自动清并回写配置）。
 */
import { computed, onMounted, ref, watch } from 'vue'
import { X } from 'lucide-vue-next'
import { api } from '@shared/api'
import type { Id } from '@shared/contract'
import { useConfigStore } from '../../../stores/config'
import { useTagStore } from '../../../stores/tag'
import UiSelect from '../../../components/ui/UiSelect.vue'
import { useTagsPage } from './useTagsPage'

const tagStore = useTagStore()
const page = useTagsPage()
const config = useConfigStore()

const declared = ref<Id[]>([])
const pins = ref<Array<Id | null>>(Array<Id | null>(9).fill(null))
const pinsLoaded = ref(false)
const pinError = ref('')

const declaredTags = computed(() => tagStore.allTags.filter((tg) => declared.value.includes(tg.id)))

async function loadPins(): Promise<void> {
  if (page.wsId.value === '') {
    declared.value = []
    pins.value = Array<Id | null>(9).fill(null)
    pinError.value = ''
    pinsLoaded.value = true
    return
  }
  try {
    declared.value = await api.workspaces.declaredTags(page.wsId.value)
    const raw = config.value<unknown>('tags', `pinned:${page.wsId.value}`, null)
    const saved = Array.isArray(raw) ? (raw as Array<Id | null>) : []
    const valid = new Set(declared.value)
    const next = Array.from({ length: 9 }, (_, i) => {
      const id = saved[i] ?? null
      return id != null && valid.has(id) ? id : null
    })
    pins.value = next
    if (saved.length !== 9 || next.some((v, i) => v !== (saved[i] ?? null))) {
      config.setValue('tags', `pinned:${page.wsId.value}`, next)
    }
    pinError.value = ''
  } catch (e) {
    pinError.value = e instanceof Error ? e.message : String(e)
  } finally {
    pinsLoaded.value = true
  }
}

onMounted(() => void loadPins())
watch([page.wsId, page.revision], () => void loadPins())

function setPin(digit: number, tagId: string): void {
  if (page.wsId.value === '') return
  const arr = [...pins.value]
  arr[digit - 1] = tagId === '' ? null : (tagId as Id)
  pins.value = arr
  config.setValue('tags', `pinned:${page.wsId.value}`, arr)
}
</script>

<template>
  <section>
    <h2 class="text-[13px] font-medium mb-3">{{ $t('tags.quickPin.title') }}</h2>
    <div v-if="page.wsId.value === ''" class="text-[12px] text-[var(--fg-dim)]">
      {{ $t('tags.quickPin.needWorkspace') }}
    </div>
    <div v-else-if="!pinsLoaded" class="text-[12px] text-[var(--fg-dim)]">{{ $t('tags.quickPin.loading') }}</div>
    <template v-else>
      <div v-if="pinError" class="error-note" role="alert">
        <span class="min-w-0 flex-1 break-words">{{ pinError }}</span>
        <button
          class="icon-btn h-4 w-4 shrink-0 text-[var(--danger)]"
          :title="$t('tags.close')"
          :aria-label="$t('tags.close')"
          @click="pinError = ''"
        >
          <X :size="11" />
        </button>
      </div>
      <div v-else class="panel p-3">
        <div v-if="declaredTags.length === 0" class="text-[12px] text-[var(--fg-dim)]">
          {{ $t('tags.quickPin.noDeclared') }}
        </div>
        <div v-else class="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <label v-for="digit in 9" :key="digit" class="flex items-center gap-2 min-w-0">
            <span class="kbd w-6 shrink-0 text-center">{{ digit }}</span>
            <UiSelect
              class="min-w-0 flex-1"
              :model-value="pins[digit - 1] ?? ''"
              :options="[
                { value: '', label: $t('tags.quickPin.unassigned') },
                ...declaredTags.map((opt) => ({ value: opt.id, label: opt.name }))
              ]"
              :disabled="page.pageBusy.value"
              :aria-label="$t('tags.quickPin.digitAria', { digit })"
              @update:model-value="setPin(digit, $event)"
            />
          </label>
        </div>
      </div>
    </template>
  </section>
</template>
