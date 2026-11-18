<script setup lang="ts">
/**
 * 组分区：组织标签的扁平容器（成员无序；只用组组织，组索引/筛选待定）。
 * 组不出现在条目呈现面——那是「维度」的职能；本分区只是池管理篮子。
 */
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Pencil, Plus, Trash2, X } from 'lucide-vue-next'
import { api } from '@shared/api'
import type { Group, Id, Tag } from '@shared/contract'
import { useTagStore } from '../../../stores/tag'
import { confirmDialog } from '../../services/dialog'
import { useTagsPage } from './useTagsPage'

const { t } = useI18n()
const tagStore = useTagStore()
const page = useTagsPage()

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e))

const groups = ref<Group[]>([])
const memberships = ref<Array<{ groupId: Id; tagId: Id }>>([])
const groupsLoaded = ref(false)
const groupError = ref('')
const newGroupName = ref('')
const newGroupInput = ref<HTMLInputElement | null>(null)
const renamingGroupId = ref<Id | null>(null)
const renameDraft = ref('')
const renameInput = ref<HTMLInputElement | null>(null)

const sortedGroups = computed(() => [...groups.value].sort((a, b) => a.name.localeCompare(b.name)))
const memberMap = computed(() => {
  const map = new Map<Id, Id[]>()
  for (const m of memberships.value) {
    const list = map.get(m.groupId)
    if (list) list.push(m.tagId)
    else map.set(m.groupId, [m.tagId])
  }
  return map
})
const membersOf = (gid: Id): Id[] => memberMap.value.get(gid) ?? []
const candidatesOf = (gid: Id): Tag[] => {
  const current = new Set(membersOf(gid))
  return tagStore.allTags.filter((t) => !current.has(t.id))
}
const nameOf = (id: Id): string => tagStore.byId(id)?.name ?? id

watch(sortedGroups, (list) => {
  if (renamingGroupId.value != null && !list.some((g) => g.id === renamingGroupId.value)) {
    renamingGroupId.value = null
  }
})

async function loadGroups(): Promise<void> {
  try {
    const [g, m] = await Promise.all([api.groups.list(), api.groups.memberships()])
    groups.value = g
    memberships.value = m
  } catch (e) {
    groupError.value = message(e)
  } finally {
    groupsLoaded.value = true
  }
}
onMounted(() => void loadGroups())
watch(page.revision, () => void loadGroups())

async function groupAction(fn: () => Promise<void>): Promise<void> {
  page.pageBusy.value = true
  groupError.value = ''
  try {
    await fn()
    page.bump()
  } catch (e) {
    groupError.value = message(e)
  } finally {
    await loadGroups()
    page.pageBusy.value = false
  }
}

async function createGroup(): Promise<void> {
  const name = newGroupName.value.trim()
  if (name === '' || page.pageBusy.value) return
  await groupAction(async () => {
    await api.groups.create(name)
    newGroupName.value = ''
  })
  void nextTick().then(() => newGroupInput.value?.focus())
}

function setRenameInput(el: unknown): void {
  if (el instanceof HTMLInputElement) renameInput.value = el
}

function startRename(g: Group): void {
  if (page.pageBusy.value) return
  renamingGroupId.value = g.id
  renameDraft.value = g.name
  void nextTick().then(() => {
    renameInput.value?.focus()
    renameInput.value?.select()
  })
}

function cancelRename(): void {
  renamingGroupId.value = null
  renameDraft.value = ''
}

async function saveRename(): Promise<void> {
  const id = renamingGroupId.value
  const name = renameDraft.value.trim()
  if (id == null || name === '' || page.pageBusy.value) return
  await groupAction(async () => {
    await api.groups.rename(id, name)
    renamingGroupId.value = null
    renameDraft.value = ''
  })
}

async function removeGroup(g: Group): Promise<void> {
  if (page.pageBusy.value) return
  const ok = await confirmDialog({
    title: t('tags.groups.deleteTitle'),
    message: t('tags.groups.deleteConfirm', { name: g.name }),
    confirmText: t('tags.delete'),
    danger: true
  })
  if (!ok) return
  if (renamingGroupId.value === g.id) cancelRename()
  await groupAction(async () => {
    await api.groups.remove(g.id)
  })
}

async function addToGroup(gid: Id, el: HTMLSelectElement): Promise<void> {
  const tid = el.value
  if (tid === '' || page.pageBusy.value) return
  await groupAction(async () => {
    await api.groups.addMember(gid, tid)
    el.value = ''
  })
}

async function removeFromGroup(gid: Id, tid: Id): Promise<void> {
  if (page.pageBusy.value) return
  await groupAction(async () => {
    await api.groups.removeMember(gid, tid)
  })
}
</script>

<template>
  <section>
    <div class="flex items-center gap-2 mb-3">
      <h2 class="text-[13px] font-medium flex-1 min-w-0 truncate">
        {{ $t('tags.groups.title') }}
        <span class="ml-1 text-[11px] font-normal text-[var(--fg-dim)] tabular-nums">
          {{ groupsLoaded ? $t('tags.count', { n: sortedGroups.length }) : '…' }}
        </span>
      </h2>
      <input
        ref="newGroupInput"
        v-model="newGroupName"
        class="input h-8 w-40 py-0 text-[12px] shrink-0"
        :placeholder="$t('tags.groups.newPlaceholder')"
        :aria-label="$t('tags.groups.newNameAria')"
        spellcheck="false"
        :disabled="page.pageBusy.value"
        @keydown.enter.prevent="createGroup"
      />
      <button
        class="btn h-8 w-8 shrink-0 justify-center px-0"
        :disabled="page.pageBusy.value || newGroupName.trim() === ''"
        :title="$t('tags.groups.new')"
        :aria-label="$t('tags.groups.new')"
        @click="createGroup"
      >
        <Plus :size="13" />
      </button>
    </div>

    <div v-if="groupError" class="error-note mb-2" role="alert">
      <span class="min-w-0 flex-1 break-words">{{ groupError }}</span>
      <button
        class="icon-btn h-4 w-4 shrink-0 text-[var(--danger)]"
        :title="$t('tags.close')"
        :aria-label="$t('tags.close')"
        @click="groupError = ''"
      >
        <X :size="11" />
      </button>
    </div>

    <div v-if="!groupsLoaded" class="text-[12px] text-[var(--fg-dim)]">{{ $t('tags.groups.loading') }}</div>
    <template v-else>
      <div v-if="sortedGroups.length === 0 && groupError === ''" class="text-[12px] text-[var(--fg-dim)]">
        {{ $t('tags.groups.empty') }}
      </div>
      <div v-else-if="sortedGroups.length > 0" class="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <div v-for="g in sortedGroups" :key="g.id" class="panel group-card p-3">
          <div class="flex items-center gap-2 mb-2 min-h-7">
            <template v-if="renamingGroupId === g.id">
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
              <span class="text-[12px] font-medium truncate flex-1 min-w-0" :title="g.name">
                {{ g.name }}
              </span>
              <span
                class="text-[11px] text-[var(--fg-dim)] tabular-nums shrink-0"
                :title="$t('tags.groups.memberCount', { n: membersOf(g.id).length })"
              >
                {{ $t('tags.count', { n: membersOf(g.id).length }) }}
              </span>
              <div class="card-actions shrink-0">
                <button
                  class="btn h-6 w-6 justify-center px-0"
                  :title="$t('tags.groups.rename')"
                  :aria-label="$t('tags.groups.renameAria', { name: g.name })"
                  :disabled="page.pageBusy.value"
                  @click="startRename(g)"
                >
                  <Pencil :size="12" />
                </button>
                <button
                  class="btn h-6 w-6 justify-center px-0 hover:text-[var(--danger)]"
                  :title="$t('tags.groups.deleteTitle')"
                  :aria-label="$t('tags.groups.deleteAria', { name: g.name })"
                  :disabled="page.pageBusy.value"
                  @click="removeGroup(g)"
                >
                  <Trash2 :size="12" />
                </button>
              </div>
            </template>
          </div>

          <div class="flex flex-wrap gap-1.5 mb-2">
            <span
              v-for="tid in membersOf(g.id)"
              :key="tid"
              class="chip max-w-full gap-1"
              :title="nameOf(tid)"
            >
              <span class="min-w-0 truncate">{{ nameOf(tid) }}</span>
              <button
                class="icon-btn h-4 w-4 shrink-0 hover:text-[var(--danger)]"
                :title="$t('tags.groups.removeMember')"
                :aria-label="$t('tags.groups.removeMemberAria', { name: nameOf(tid) })"
                :disabled="page.pageBusy.value"
                @click="removeFromGroup(g.id, tid)"
              >
                <X :size="11" />
              </button>
            </span>
            <span v-if="membersOf(g.id).length === 0" class="text-[11px] text-[var(--fg-dim)]">
              {{ $t('tags.groups.emptyGroup') }}
            </span>
          </div>

          <select
            class="input h-8 w-full py-0 text-[12px]"
            :disabled="page.pageBusy.value || candidatesOf(g.id).length === 0"
            :aria-label="$t('tags.groups.addTagAria', { name: g.name })"
            @change="addToGroup(g.id, $event.target as HTMLSelectElement)"
          >
            <option value="">
              {{ candidatesOf(g.id).length === 0 ? $t('tags.groups.allAdded') : $t('tags.groups.addTag') }}
            </option>
            <option v-for="opt in candidatesOf(g.id)" :key="opt.id" :value="opt.id">{{ opt.name }}</option>
          </select>
        </div>
      </div>
    </template>
  </section>
</template>
