<script setup lang="ts">
/**
 * 通用自绘下拉选择器（替代浏览器原生 <select>；遵循 STYLE.md 全直角/token/浮层规范）。
 */
import { Check, ChevronDown } from 'lucide-vue-next'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

export interface UiSelectOption {
  value: string
  label: string
  disabled?: boolean
}

const props = withDefaults(
  defineProps<{
    modelValue: string
    options: readonly UiSelectOption[]
    placeholder?: string
    title?: string
    ariaLabel?: string
    disabled?: boolean
    compact?: boolean
  }>(),
  {
    placeholder: '',
    title: undefined,
    ariaLabel: undefined,
    disabled: false,
    compact: false
  }
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
  change: [value: string]
}>()

const rootRef = ref<HTMLElement | null>(null)
const open = ref(false)

const activeLabel = computed(() => {
  const found = props.options.find((o) => o.value === props.modelValue)
  return found?.label ?? props.placeholder
})

function toggle(): void {
  if (props.disabled) return
  open.value = !open.value
}

function close(): void {
  open.value = false
}

function selectOption(opt: UiSelectOption): void {
  if (opt.disabled) return
  emit('update:modelValue', opt.value)
  emit('change', opt.value)
  close()
}

function onDocMouseDown(e: MouseEvent): void {
  if (!open.value || rootRef.value == null) return
  if (!rootRef.value.contains(e.target as Node)) close()
}

function onKeyDown(e: KeyboardEvent): void {
  if (e.key === 'Escape' && open.value) {
    e.stopPropagation()
    close()
  }
}

onMounted(() => {
  document.addEventListener('mousedown', onDocMouseDown)
})
onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onDocMouseDown)
})
</script>

<template>
  <div ref="rootRef" class="ui-select" @keydown="onKeyDown">
    <button
      type="button"
      class="ui-select-trigger"
      :class="{ 'ui-select-trigger--compact': compact }"
      :disabled="disabled"
      :title="title"
      :aria-label="ariaLabel ?? title"
      :aria-expanded="open"
      aria-haspopup="listbox"
      @click="toggle"
    >
      <span class="truncate">{{ activeLabel }}</span>
      <ChevronDown :size="12" class="shrink-0 text-[var(--fg-dim)]" />
    </button>

    <Transition name="popup-fade">
      <div v-if="open" class="ui-select-menu" role="listbox">
        <button
          v-for="opt in options"
          :key="opt.value"
          type="button"
          role="option"
          class="ui-select-option"
          :class="{ 'ui-select-option--on': opt.value === modelValue }"
          :aria-selected="opt.value === modelValue"
          :disabled="opt.disabled"
          @click="selectOption(opt)"
        >
          <span class="truncate">{{ opt.label }}</span>
          <Check v-if="opt.value === modelValue" :size="12" class="shrink-0" />
        </button>
      </div>
    </Transition>
  </div>
</template>
