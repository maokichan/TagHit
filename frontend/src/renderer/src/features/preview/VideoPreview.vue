<script setup lang="ts">
/**
 * 内置视频预览（detailPreview 默认提供方，D37）：
 * - 渲染与失败兜底自持；
 * - 监听 loadeddata/loadedmetadata，若 videoWidth === 0（典型于 HEVC/H.265 或 MKV 仅音频可解码），
 *   主动提示编码不受支持并提供“用系统播放器打开”。
 */
import { ref, watch } from 'vue'
import { Film } from 'lucide-vue-next'
import { api } from '@shared/api'
import { taghitFileUrl } from '../../lib/media'
import type { ItemView } from '../../lib/viewModel'

const props = defineProps<{ item: ItemView }>()
const failed = ref(false)
const unsupportedCodec = ref(false)
const openError = ref('')

watch(
  () => props.item.id,
  () => {
    failed.value = false
    unsupportedCodec.value = false
    openError.value = ''
  }
)

function checkVideoTrack(e: Event): void {
  const el = e.target as HTMLVideoElement | null
  if (el != null && el.videoWidth === 0 && el.videoHeight === 0) {
    unsupportedCodec.value = true
  }
}

async function openExternal(): Promise<void> {
  openError.value = ''
  try {
    await api.items.openExternal(props.item.id)
  } catch (err) {
    openError.value = err instanceof Error ? err.message : String(err)
  }
}
</script>

<template>
  <div class="w-full h-full flex items-center justify-center">
    <video
      v-if="!failed && !unsupportedCodec && item.sourceUri"
      :key="item.id"
      :src="taghitFileUrl(item.sourceUri)"
      controls
      class="max-w-full max-h-full shadow-lg bg-black"
      @loadedmetadata="checkVideoTrack"
      @loadeddata="checkVideoTrack"
      @error="failed = true"
    ></video>
    <div v-else class="flex flex-col items-center gap-3 text-center px-4 text-[var(--fg-dim)]">
      <Film :size="48" />
      <span class="text-sm">
        {{ unsupportedCodec ? $t('preview.videoCodecUnsupported') : $t('preview.videoCannotPlay') }}
      </span>
      <button v-if="item.sourceUri" class="btn" @click="openExternal">
        {{ $t('preview.openWithSystemPlayer') }}
      </button>
      <span v-if="openError" class="text-[12px] text-[var(--danger)]">{{ openError }}</span>
    </div>
  </div>
</template>
