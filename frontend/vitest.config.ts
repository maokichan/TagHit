/**
 * 渲染层测试运行器：`npm --prefix frontend run test`（= 这里的 go test 等价物）。
 *
 * 纯逻辑、边界行为与 Vue 内存渲染测试；不验证浏览器布局、DOM 交互或 Electron。
 */
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'

const here = dirname(fileURLToPath(import.meta.url))
// Node 中用 Vue 的内存宿主挂载客户端组件，避免按 SSR 页面编译。
const vuePlugin = vue()
const transform = vuePlugin.transform
const transformVue = typeof transform === 'function' ? transform : transform?.handler
vuePlugin.transform = function (code, id, options) {
  return transformVue?.call(this, code, id, { ...options, ssr: false })
}

export default defineConfig({
  plugins: [vuePlugin],
  resolve: {
    alias: {
      '@renderer': resolve(here, 'src/renderer/src'),
      '@shared': resolve(here, 'src/shared'),
    },
  },
  test: {
    environment: 'node',
    include: ['src/renderer/src/**/*.test.ts', 'src/shared/**/*.test.ts'],
  },
})
