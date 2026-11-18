<script setup lang="ts">
/**
 * 池总表分区：搜索 / 新建 / 内联描述 / 批选。有选中项时工具栏原地换成批量栏（TagBatchBar）。
 * 「维度」列 = tag.dimensionId 的呈现（维度分区赋值；null = 未分类「—」）；
 * 维度筛选来自页内会话态（维度分区点维度名开合，与搜索框叠加）。
 */
import { computed, nextTick, onMounted, ref, watch, watchEffect } from 'vue'
import { useI18n } from 'vue-i18n'
import { Pencil, Plus, Search, Trash2, X } from 'lucide-vue-next'
import { api } from '@shared/api'
import type { Id } from '@shared/contract'
import { useTagStore } from '../../../stores/tag'
import { confirmDialog } from '../../services/dialog'
import { useTagsPage } from './useTagsPage'
import TagBatchBar from './TagBatchBar.vue'

const { t } = useI18n()
const tagStore = useTagStore()
const page = useTagsPage()

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e))

const stats = ref<Map<Id, { itemCount: number; workspaceCount: number }>>(new Map())
const query = ref('')
const poolLoaded = ref(false)
const statsLoaded = ref(false)
const newTagName = ref('')
const newTagInput = ref<HTMLInputElement | null>(null)
const error = ref<string | null>(null)

const hasQuery = computed(() => query.value.trim() !== '')
const rows = computed(() => {
  const q = query.value.trim().toLowerCase()
  return tagStore.allTags
    .filter((t) => q === '' || t.name.toLowerCase().includes(q))
    .filter((t) => page.poolDimFilter.value == null || t.dimensionId === page.poolDimFilter.value)
    .map((t) => ({ tag: t, stat: stats.value.get(t.id) }))
})
const filteredLabel = computed(() => {
  const total = tagStore.allTags.length
  return hasQuery.value
    ? t('tags.countFiltered', { shown: rows.value.length, total })
    : t('tags.count', { n: total })
})
const countText = (n: number | undefined): string | number => (statsLoaded.value ? n ?? '—' : '…')
const dimensionNameOf = (id: Id | null): string =>
  id != null ? (tagStore.dimensionById.get(id)?.name ?? '—') : '—'

async function loadStats(): Promise<void> {
  try {
    stats.value = new Map((await api.tags.stats()).map((s) => [s.tagId, s]))
  } catch (e) {
    error.value = message(e)
  } finally {
    statsLoaded.value = true
  }
}

async function loadPool(): Promise<void> {
  try {
    await tagStore.refreshAll()
  } catch (e) {
    error.value = message(e)
  } finally {
    poolLoaded.value = true
  }
  await loadStats()
}

onMounted(() => void loadPool())
// 动作广播：批量栏/分区动作完成后 stats 失效重查（池本体经 store.refreshAll 响应式更新）
watch(page.revision, () => void loadStats())
// 可见行集回写页上下文（批量栏的「隐藏选中」计数依据）
watchEffect(() => {
  page.visibleIds.value = new Set(rows.value.map((r) => r.tag.id))
})

async function createTag(): Promise<void> {
  const name = newTagName.value.trim()
  if (name === '' || page.pageBusy.value || !poolLoaded.value) return
  page.pageBusy.value = true
  error.value = null
  try {
    await tagStore.create(name, undefined, page.wsId.value === '' ? undefined : page.wsId.value)
    newTagName.value = ''
    query.value = ''
    page.bump()
  } catch (e) {
    error.value = message(e)
  } finally {
    page.pageBusy.value = false
  }
  await nextTick()
  newTagInput.value?.focus()
}

// ── 内联描述 ────────────────────────────────────────────────
const editingId = ref<Id | null>(null)
const draftDesc = ref('')
const descInput = ref<HTMLInputElement | null>(null)

function setDescInput(el: unknown): void {
  if (el instanceof HTMLInputElement) descInput.value = el
}

function startEdit(id: Id, current: string | null): void {
  if (page.pageBusy.value) return
  editingId.value = id
  draftDesc.value = current ?? ''
  void nextTick().then(() => {
    descInput.value?.focus()
    descInput.value?.select()
  })
}

function cancelEdit(): void {
  editingId.value = null
  draftDesc.value = ''
}

async function saveEdit(): Promise<void> {
  const id = editingId.value
  if (id == null) return
  const next = draftDesc.value.trim()
  editingId.value = null
  draftDesc.value = ''
  page.pageBusy.value = true
  error.value = null
  try {
    await tagStore.update(id, next === '' ? null : next)
  } catch (e) {
    error.value = message(e)
  } finally {
    page.pageBusy.value = false
  }
}

// ── 批选（勾选态住页内会话，批量栏消费） ────────────────────
function toggleCheck(id: Id): void {
  if (page.pageBusy.value) return
  const next = new Set(page.checked.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  page.checked.value = next
}

function toggleAllVisible(): void {
  if (page.pageBusy.value) return
  const next = new Set(page.checked.value)
  if (allVisibleChecked.value) {
    for (const r of rows.value) next.delete(r.tag.id)
  } else {
    for (const r of rows.value) next.add(r.tag.id)
  }
  page.checked.value = next
}

const visibleCheckedCount = computed(() => rows.value.filter((r) => page.checked.value.has(r.tag.id)).length)
const allVisibleChecked = computed(
  () => rows.value.length > 0 && visibleCheckedCount.value === rows.value.length
)
const someVisibleChecked = computed(
  () => visibleCheckedCount.value > 0 && !allVisibleChecked.value
)

async function removeOne(id: Id, name: string): Promise<void> {
  if (page.pageBusy.value) return
  const ok = await confirmDialog({
    title: t('tags.deleteTagTitle'),
    message: t('tags.deleteTagConfirm', { name }),
    confirmText: t('tags.delete'),
    danger: true
  })
  if (!ok) return
  page.pageBusy.value = true
  error.value = null
  try {
    await tagStore.remove(id)
    const next = new Set(page.checked.value)
    next.delete(id)
    page.settle(next)
  } catch (e) {
    error.value = message(e)
  } finally {
    page.pageBusy.value = false
  }
}
</script>

<template>
  <section>
    <!-- 工具栏：无选中 = 搜索/新建；有选中 = 批量栏。同一行就地切换，表格不位移。 -->
    <div
      class="sticky top-0 z-10 -mx-2 px-2 pt-1 pb-3 bg-[var(--bg)] border-b border-[var(--border)]"
    >
      <div class="flex flex-wrap items-center gap-2 min-h-9">
        <h2 class="text-[13px] font-medium flex-1 min-w-0 truncate">
          {{ $t('tags.pool.title') }}
          <span class="ml-1 text-[11px] font-normal text-[var(--fg-dim)] tabular-nums">
            {{ poolLoaded ? filteredLabel : '…' }}
          </span>
        </h2>

        <template v-if="page.checked.value.size === 0">
          <button
            v-if="page.poolDimFilter.value != null"
            class="chip chip--action h-6 gap-1"
            :title="$t('tags.pool.dimFilterOn')"
            @click="page.poolDimFilter.value = null"
          >
            <X :size="10" />
            {{ $t('tags.pool.dimFilteredBy', { name: dimensionNameOf(page.poolDimFilter.value) }) }}
          </button>
          <div class="relative shrink-0">
            <Search
              :size="13"
              class="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--fg-dim)]"
            />
            <input
              v-model="query"
              class="input h-8 w-44 pl-8 pr-7 py-0 text-[12px]"
              :placeholder="$t('tags.pool.searchPlaceholder')"
              :aria-label="$t('tags.pool.searchPlaceholder')"
              spellcheck="false"
              @keydown.esc.prevent="query = ''"
            />
            <button
              v-if="query !== ''"
              class="icon-btn absolute right-1 top-0 h-8 w-6"
              :title="$t('tags.pool.clearSearch')"
              :aria-label="$t('tags.pool.clearSearch')"
              @click="query = ''"
            >
              <X :size="12" />
            </button>
          </div>
          <input
            ref="newTagInput"
            v-model="newTagName"
            class="input h-8 w-36 py-0 text-[12px] shrink-0"
            :placeholder="$t('tags.pool.newTagPlaceholder')"
            :aria-label="$t('tags.newTagName')"
            spellcheck="false"
            :disabled="page.pageBusy.value || !poolLoaded"
            @keydown.enter.prevent="createTag"
          />
          <button
            class="btn h-8 w-8 shrink-0 justify-center px-0"
            :disabled="page.pageBusy.value || !poolLoaded || newTagName.trim() === ''"
            :title="$t('tags.pool.newTag')"
            :aria-label="$t('tags.pool.newTag')"
            @click="createTag"
          >
            <Plus :size="13" />
          </button>
        </template>

        <TagBatchBar v-else />
      </div>

      <div v-if="error" class="error-note mt-2" role="alert">
        <span class="min-w-0 flex-1 break-words">{{ error }}</span>
        <button
          class="icon-btn h-4 w-4 shrink-0 text-[var(--danger)]"
          :title="$t('tags.close')"
          :aria-label="$t('tags.close')"
          @click="error = null"
        >
          <X :size="11" />
        </button>
      </div>
    </div>

    <div :aria-busy="!poolLoaded">
      <table class="w-full table-fixed text-[12px]">
        <caption class="sr-only">
          {{ $t('tags.pool.title') }}
        </caption>
        <thead class="text-[11px] text-[var(--fg-dim)]">
          <tr class="border-b border-[var(--border)]">
            <th class="w-8 py-2 text-center font-normal" scope="col">
              <label
                class="inline-flex h-6 w-6 items-center justify-center cursor-pointer"
                :class="{
                  'opacity-50 cursor-not-allowed': !poolLoaded || rows.length === 0 || page.pageBusy.value
                }"
              >
                <input
                  type="checkbox"
                  class="h-3.5 w-3.5 accent-[var(--accent)] cursor-pointer"
                  :checked="allVisibleChecked"
                  :indeterminate="someVisibleChecked"
                  :disabled="!poolLoaded || rows.length === 0 || page.pageBusy.value"
                  :aria-label="$t('tags.selection.selectVisibleAria')"
                  @change="toggleAllVisible"
                />
              </label>
            </th>
            <th class="w-[24%] px-3 py-2 text-left font-normal" scope="col">{{ $t('tags.pool.colName') }}</th>
            <th class="px-3 py-2 text-left font-normal" scope="col">{{ $t('tags.pool.colDesc') }}</th>
            <th class="w-16 px-3 py-2 text-left font-normal" scope="col">{{ $t('tags.pool.colDimension') }}</th>
            <th class="w-16 px-3 py-2 text-right font-normal" scope="col">{{ $t('tags.pool.colMounted') }}</th>
            <th class="w-16 px-3 py-2 text-right font-normal" scope="col">{{ $t('tags.pool.colDeclared') }}</th>
            <th class="w-24 px-3 py-2" scope="col"><span class="sr-only">{{ $t('tags.pool.colActions') }}</span></th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="!poolLoaded">
            <td colspan="7" class="px-3 py-6 text-[12px] text-[var(--fg-dim)]">
              {{ $t('tags.pool.loadingTags') }}
            </td>
          </tr>
          <template v-else>
            <tr
              v-for="row in rows"
              :key="row.tag.id"
              class="data-row"
              :class="{ 'data-row--selected': page.checked.value.has(row.tag.id) }"
            >
              <td class="py-2 text-center">
                <label
                  class="inline-flex h-6 w-6 items-center justify-center cursor-pointer"
                  :class="{ 'opacity-50 cursor-not-allowed': page.pageBusy.value }"
                >
                  <input
                    type="checkbox"
                    class="h-3.5 w-3.5 accent-[var(--accent)] cursor-pointer"
                    :checked="page.checked.value.has(row.tag.id)"
                    :disabled="page.pageBusy.value"
                    :aria-label="$t('tags.pool.selectTagAria', { name: row.tag.name })"
                    @change="toggleCheck(row.tag.id)"
                  />
                </label>
              </td>
              <td class="px-3 py-2">
                <span class="block truncate" :title="row.tag.name">{{ row.tag.name }}</span>
              </td>
              <td class="px-3 py-2">
                <template v-if="editingId === row.tag.id">
                  <input
                    :ref="setDescInput"
                    v-model="draftDesc"
                    class="input w-full py-1 text-[12px]"
                    :placeholder="$t('tags.pool.descPlaceholder')"
                    :disabled="page.pageBusy.value"
                    spellcheck="false"
                    @keydown.enter.prevent="saveEdit"
                    @keydown.esc.prevent="cancelEdit"
                    @blur="saveEdit"
                  />
                </template>
                <template v-else>
                  <button
                    class="cell-edit"
                    :title="row.tag.description ?? $t('tags.pool.addDescHint')"
                    :aria-label="
                      row.tag.description
                        ? $t('tags.pool.editDescAria', { name: row.tag.name })
                        : $t('tags.pool.addDescAria', { name: row.tag.name })
                    "
                    :disabled="page.pageBusy.value"
                    @click="startEdit(row.tag.id, row.tag.description)"
                  >
                    {{ row.tag.description ?? '—' }}
                  </button>
                </template>
              </td>
              <td class="px-3 py-2">
                <span
                  class="block truncate text-[var(--fg-dim)]"
                  :title="dimensionNameOf(row.tag.dimensionId)"
                >
                  {{ dimensionNameOf(row.tag.dimensionId) }}
                </span>
              </td>
              <td class="px-3 py-2 text-right tabular-nums text-[var(--fg-dim)]">
                {{ countText(row.stat?.itemCount) }}
              </td>
              <td class="px-3 py-2 text-right tabular-nums text-[var(--fg-dim)]">
                {{ countText(row.stat?.workspaceCount) }}
              </td>
              <td class="px-3 py-2">
                <div class="row-actions justify-end">
                  <template v-if="editingId === row.tag.id">
                    <button
                      class="btn h-6 px-1.5 text-[11px]"
                      :disabled="page.pageBusy.value"
                      @mousedown.prevent
                      @click="saveEdit"
                    >
                      {{ $t('tags.save') }}
                    </button>
                    <button
                      class="btn h-6 px-1.5 text-[11px]"
                      :disabled="page.pageBusy.value"
                      @mousedown.prevent
                      @click="cancelEdit"
                    >
                      {{ $t('tags.cancel') }}
                    </button>
                  </template>
                  <template v-else>
                    <button
                      class="btn h-6 w-6 justify-center px-0"
                      :title="$t('tags.pool.editDesc')"
                      :aria-label="$t('tags.pool.editDescAria', { name: row.tag.name })"
                      :disabled="page.pageBusy.value"
                      @click="startEdit(row.tag.id, row.tag.description)"
                    >
                      <Pencil :size="12" />
                    </button>
                    <button
                      class="btn h-6 w-6 justify-center px-0 hover:text-[var(--danger)]"
                      :title="$t('tags.deleteTagTitle')"
                      :aria-label="$t('tags.deleteTagAria', { name: row.tag.name })"
                      :disabled="page.pageBusy.value"
                      @click="removeOne(row.tag.id, row.tag.name)"
                    >
                      <Trash2 :size="12" />
                    </button>
                  </template>
                </div>
              </td>
            </tr>
            <tr v-if="rows.length === 0">
              <td colspan="7" class="px-3 py-8">
                <div class="flex flex-col items-center gap-2 text-center">
                  <template v-if="hasQuery || page.poolDimFilter.value != null">
                    <p class="text-[12px] text-[var(--fg-dim)]">
                      {{ $t('tags.pool.noMatch', { query: query }) }}
                    </p>
                    <button
                      class="btn text-[11px]"
                      @click="
                        () => {
                          query = ''
                          page.poolDimFilter.value = null
                        }
                      "
                    >
                      {{ $t('tags.pool.clearSearch') }}
                    </button>
                  </template>
                  <p v-else class="text-[12px] text-[var(--fg-dim)]">
                    {{ $t('tags.pool.empty') }}
                  </p>
                </div>
              </td>
            </tr>
          </template>
        </tbody>
      </table>
    </div>
  </section>
</template>
