<script setup lang="ts">
/**
 * 维度分区：tag 的属性轴管理（增 / 改名 / 上下移 / 删除 / 点名筛池）。
 * 与「组」分家——维度出现在条目呈现面（详情页标签区分区、池总表列），组只是池管理篮子。
 * order = 呈现顺序，用户显式管理（上下移 = 相邻互换，重排走全序排列契约）。
 * 删除不连坐删标签：挂着的标签归未分类（级联在宿主侧事务内清挂载）。
 */
import { computed, nextTick, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ArrowDown, ArrowUp, Pencil, Plus, Trash2, X } from 'lucide-vue-next'
import type { Dimension, Id } from '@shared/contract'
import { useTagStore } from '../../../stores/tag'
import { confirmDialog } from '../../services/dialog'
import { useTagsPage } from './useTagsPage'

const { t } = useI18n()
const tagStore = useTagStore()
const page = useTagsPage()

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e))

const dims = computed<Dimension[]>(() => tagStore.dimensions)
const loaded = computed(() => dims.value.length > 0 || dimensionsLoaded.value)
const dimensionsLoaded = ref(false)

const memberCount = (id: Id): number => tagStore.allTags.filter((tg) => tg.dimensionId === id).length

const newDimName = ref('')
const newDimInput = ref<HTMLInputElement | null>(null)
const dimError = ref('')
const renamingId = ref<Id | null>(null)
const renameDraft = ref('')
const renameInput = ref<HTMLInputElement | null>(null)

function setRenameInput(el: unknown): void {
  if (el instanceof HTMLInputElement) renameInput.value = el
}

async function createDim(): Promise<void> {
  const name = newDimName.value.trim()
  if (name === '' || page.pageBusy.value) return
  page.pageBusy.value = true
  dimError.value = ''
  try {
    await tagStore.createDimension(name)
    newDimName.value = ''
  } catch (e) {
    dimError.value = message(e)
  } finally {
    page.pageBusy.value = false
    dimensionsLoaded.value = true
  }
  void nextTick().then(() => newDimInput.value?.focus())
}

function startRename(d: Dimension): void {
  if (page.pageBusy.value) return
  renamingId.value = d.id
  renameDraft.value = d.name
  void nextTick().then(() => {
    renameInput.value?.focus()
    renameInput.value?.select()
  })
}

function cancelRename(): void {
  renamingId.value = null
  renameDraft.value = ''
}

async function saveRename(): Promise<void> {
  const id = renamingId.value
  const name = renameDraft.value.trim()
  if (id == null || name === '' || page.pageBusy.value) return
  page.pageBusy.value = true
  dimError.value = ''
  try {
    await tagStore.renameDimension(id, name)
    renamingId.value = null
    renameDraft.value = ''
  } catch (e) {
    dimError.value = message(e)
  } finally {
    page.pageBusy.value = false
  }
}

/** 上移/下移：与相邻维度互换（全序排列重排，order 按新序重写）。 */
async function move(d: Dimension, delta: -1 | 1): Promise<void> {
  if (page.pageBusy.value) return
  const idx = dims.value.findIndex((x) => x.id === d.id)
  const target = idx + delta
  if (idx < 0 || target < 0 || target >= dims.value.length) return
  const ordered = dims.value.map((x) => x.id)
  ordered.splice(idx, 1)
  ordered.splice(target, 0, d.id)
  page.pageBusy.value = true
  dimError.value = ''
  try {
    await tagStore.reorderDimensions(ordered)
  } catch (e) {
    dimError.value = message(e)
  } finally {
    page.pageBusy.value = false
  }
}

async function removeDim(d: Dimension): Promise<void> {
  if (page.pageBusy.value) return
  const n = memberCount(d.id)
  const ok = await confirmDialog({
    title: t('tags.dimensions.deleteTitle'),
    message: t('tags.dimensions.deleteConfirm', { name: d.name, n }),
    confirmText: t('tags.delete'),
    danger: true
  })
  if (!ok) return
  page.pageBusy.value = true
  dimError.value = ''
  try {
    await tagStore.removeDimension(d.id)
    if (page.poolDimFilter.value === d.id) page.poolDimFilter.value = null
    page.bump() // 池总表维度列随刷新
  } catch (e) {
    dimError.value = message(e)
  } finally {
    page.pageBusy.value = false
  }
}

/** 点维度名 = 池总表只看该维度（再点取消；页内态，与搜索框叠加）。 */
function toggleFilter(d: Dimension): void {
  page.poolDimFilter.value = page.poolDimFilter.value === d.id ? null : d.id
}
</script>

<template>
  <section>
    <div class="flex items-center gap-2 mb-3">
      <h2 class="text-[13px] font-medium flex-1 min-w-0 truncate">
        {{ $t('tags.dimensions.title') }}
        <span class="ml-1 text-[11px] font-normal text-[var(--fg-dim)] tabular-nums">
          {{ loaded ? $t('tags.count', { n: dims.length }) : '…' }}
        </span>
      </h2>
      <input
        ref="newDimInput"
        v-model="newDimName"
        class="input h-8 w-40 py-0 text-[12px] shrink-0"
        :placeholder="$t('tags.dimensions.newPlaceholder')"
        :aria-label="$t('tags.dimensions.newAria')"
        spellcheck="false"
        :disabled="page.pageBusy.value"
        @keydown.enter.prevent="createDim"
      />
      <button
        class="btn h-8 w-8 shrink-0 justify-center px-0"
        :disabled="page.pageBusy.value || newDimName.trim() === ''"
        :title="$t('tags.dimensions.new')"
        :aria-label="$t('tags.dimensions.new')"
        @click="createDim"
      >
        <Plus :size="13" />
      </button>
    </div>

    <div v-if="dimError" class="error-note mb-2" role="alert">
      <span class="min-w-0 flex-1 break-words">{{ dimError }}</span>
      <button
        class="icon-btn h-4 w-4 shrink-0 text-[var(--danger)]"
        :title="$t('tags.close')"
        :aria-label="$t('tags.close')"
        @click="dimError = ''"
      >
        <X :size="11" />
      </button>
    </div>

    <div v-if="!loaded" class="text-[12px] text-[var(--fg-dim)]">{{ $t('tags.dimensions.loading') }}</div>
    <template v-else>
      <div v-if="dims.length === 0" class="text-[12px] text-[var(--fg-dim)]">
        {{ $t('tags.dimensions.empty') }}
      </div>
      <div v-else class="space-y-1">
        <div
          v-for="(d, i) in dims"
          :key="d.id"
          class="flex items-center gap-2 px-2 py-1.5 border border-[var(--border)]"
          :class="page.poolDimFilter.value === d.id ? 'bg-[var(--accent-soft)]' : ''"
        >
          <template v-if="renamingId === d.id">
            <input
              :ref="setRenameInput"
              v-model="renameDraft"
              class="input h-7 min-w-0 flex-1 py-0 text-[12px]"
              spellcheck="false"
              :disabled="page.pageBusy.value"
              @keydown.enter.prevent="saveRename"
              @keydown.esc.prevent="cancelRename"
            />
            <button
              class="btn h-6 px-1.5 text-[11px]"
              :disabled="page.pageBusy.value || renameDraft.trim() === ''"
              @click="saveRename"
            >
              {{ $t('tags.save') }}
            </button>
            <button class="btn h-6 px-1.5 text-[11px]" :disabled="page.pageBusy.value" @click="cancelRename">
              {{ $t('tags.cancel') }}
            </button>
          </template>
          <template v-else>
            <button
              class="text-[12px] font-medium truncate min-w-0 flex-1 text-left hover:text-[var(--accent)]"
              :class="page.poolDimFilter.value === d.id ? 'text-[var(--accent)]' : ''"
              :title="$t('tags.dimensions.filterHint')"
              @click="toggleFilter(d)"
            >
              {{ d.name }}
            </button>
            <span class="text-[11px] text-[var(--fg-dim)] tabular-nums shrink-0">
              {{ $t('tags.count', { n: memberCount(d.id) }) }}
            </span>
            <div class="flex shrink-0">
              <button
                class="btn h-6 w-6 justify-center px-0"
                :disabled="page.pageBusy.value || i === 0"
                :title="$t('tags.dimensions.moveUp')"
                :aria-label="$t('tags.dimensions.moveUpAria', { name: d.name })"
                @click="move(d, -1)"
              >
                <ArrowUp :size="12" />
              </button>
              <button
                class="btn h-6 w-6 justify-center px-0"
                :disabled="page.pageBusy.value || i === dims.length - 1"
                :title="$t('tags.dimensions.moveDown')"
                :aria-label="$t('tags.dimensions.moveDownAria', { name: d.name })"
                @click="move(d, 1)"
              >
                <ArrowDown :size="12" />
              </button>
            </div>
            <div class="card-actions shrink-0">
              <button
                class="btn h-6 w-6 justify-center px-0"
                :title="$t('tags.dimensions.rename')"
                :aria-label="$t('tags.dimensions.renameAria', { name: d.name })"
                :disabled="page.pageBusy.value"
                @click="startRename(d)"
              >
                <Pencil :size="12" />
              </button>
              <button
                class="btn h-6 w-6 justify-center px-0 hover:text-[var(--danger)]"
                :title="$t('tags.dimensions.deleteTitle')"
                :aria-label="$t('tags.dimensions.deleteAria', { name: d.name })"
                :disabled="page.pageBusy.value"
                @click="removeDim(d)"
              >
                <Trash2 :size="12" />
              </button>
            </div>
          </template>
        </div>
      </div>
    </template>
  </section>
</template>
