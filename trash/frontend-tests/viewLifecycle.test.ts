/* @test-asset
{"id":"frontend.unit.view-lifecycle","kind":"regression","target":["frontend/src/renderer/src/views/ItemDetail.vue","frontend/src/renderer/src/views/TagProfilePage.vue","frontend/src/renderer/src/views/WorkspaceTab.vue","frontend/src/renderer/src/features/detailNav.ts"],"proves":"实际 SFC 生命周期回调在异步未完成即卸载场景下的导航桥保护、防抖取消与并发请求隔离","excludes":"不验证真实 Electron 窗口、浏览器 DOM 挂载或用户鼠标键盘事件传播","lifecycle":"permanent","trigger":"commit","runner":"frontend-unit","review":"详情页、标签主页或工作区页挂载/卸载与异步刷新时序变化时","exit":"被覆盖同等 SFC 真实组件生命周期的测试替代时"}
*/
/**
 * 视图生命周期并发与卸载竞态回归（直接编译执行三页真实 `<script setup>` 源码，R6）：
 * - ItemDetail：未完成加载即卸载不迟到覆盖新详情页导航桥、离页不重激活命令桥、迟到失败不崩、正常挂载可清理；
 * - WorkspaceTab：卸载清理关键词防抖、跨工作区清空 scopeDirPath、卸载后迟到 refresh 不回灌 load；
 * - TagProfilePage：切页/卸载时迟到 load/cooccur 响应不覆盖新状态。
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { computed, reactive, ref, watch as vueWatch } from 'vue'
import { parse } from 'vue/compiler-sfc'
import * as ts from 'typescript'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
const RENDERER_SRC = resolve(HERE, '..')

function deferred<T>() {
  let resolveFn!: (value: T) => void
  let rejectFn!: (err: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolveFn = res
    rejectFn = rej
  })
  return { promise, resolve: resolveFn, reject: rejectFn }
}

interface MountedHarness {
  props: Record<string, unknown>
  runMounted(): Promise<void>
  unmount(): void
  bindings: Record<string, unknown>
}

async function loadSfcSetup(
  relPath: string,
  initialProps: Record<string, unknown>,
  deps: Record<string, unknown>
): Promise<MountedHarness> {
  const source = readFileSync(resolve(RENDERER_SRC, relPath), 'utf8')
  const parsed = parse(source)
  const rawScript = parsed.descriptor.scriptSetup?.content ?? ''

  const props = reactive({ ...initialProps })
  const mountedHooks: Array<() => unknown> = []
  const unmountHooks: Array<() => unknown> = []
  const stopHandles: Array<() => void> = []

  const envDeps: Record<string, unknown> = {
    vue: {
      computed,
      ref,
      onMounted: (fn: () => unknown) => {
        mountedHooks.push(fn)
      },
      onBeforeUnmount: (fn: () => unknown) => {
        unmountHooks.push(fn)
      },
      watch: (src: unknown, cb: unknown, opts?: unknown) => {
        const stop = vueWatch(
          src as Parameters<typeof vueWatch>[0],
          cb as Parameters<typeof vueWatch>[1],
          { flush: 'sync', ...(opts as Record<string, unknown> | undefined) }
        )
        stopHandles.push(stop)
        return stop
      },
    },
    'vue-i18n': {
      useI18n: () => ({ t: (k: string) => k }),
    },
    'lucide-vue-next': new Proxy({}, { get: () => ({}) }),
    ...deps,
  }

  const lines = rawScript.split(/\r?\n/)
  const rewritten: string[] = []
  let i = 0
  let depIndex = 0
  while (i < lines.length) {
    const line = lines[i]
    if (/^\s*import\s/.test(line)) {
      let stmt = line
      while (!/\bfrom\s+['"][^'"]+['"]/.test(stmt) && i + 1 < lines.length) {
        i++
        stmt += '\n' + lines[i]
      }
      const m = stmt.match(/\bfrom\s+['"]([^'"]+)['"]/)
      const isTypeOnly = /^\s*import\s+type\b/.test(stmt)
      if (!isTypeOnly && m) {
        const spec = m[1]
        const modVar = `__dep_${depIndex++}`
        if (!(spec in envDeps)) throw new Error(`测试桩缺少依赖映射：${spec} (${relPath})`)
        const beforeFrom = stmt.slice(0, stmt.lastIndexOf('from')).replace(/^\s*import\s+/, '').trim()
        const withoutType = beforeFrom.replace(/\btype\s+[A-Za-z0-9_$]+(?:\s+as\s+[A-Za-z0-9_$]+)?\s*,?/g, '')
        const parts = withoutType.split('{')
        const defaultName = parts[0]?.replace(/,/g, '').trim()
        const namedBlock = parts[1]?.replace(/}.*$/, '').trim()
        const decls: string[] = [`const ${modVar} = __deps[${JSON.stringify(spec)}];`]
        if (defaultName) decls.push(`const ${defaultName} = ${modVar}.default ?? ${modVar};`)
        if (namedBlock) {
          const bindings = namedBlock
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
            .map((s) => s.replace(/\s+as\s+/g, ': '))
          if (bindings.length) decls.push(`const { ${bindings.join(', ')} } = ${modVar};`)
        }
        rewritten.push(decls.join(' '))
      }
      i++
      continue
    }
    rewritten.push(line)
    i++
  }

  const transformed = rewritten.join('\n').replace(/defineProps<[^>]+>\(\)/g, '__props')
  const js = ts.transpileModule(transformed, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      removeComments: false,
    },
  }).outputText

  const wrapped = `
    return (async (__props, __deps) => {
      ${js}
      return {
        ${[...transformed.matchAll(/(?:const|let|async\s+function|function)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g)]
          .map((x) => x[1])
          .filter((n, idx, arr) => arr.indexOf(n) === idx)
          .map((n) => `get ${n}() { return typeof ${n} !== 'undefined' ? ${n} : undefined }`)
          .join(',\n')}
      }
    })(__props, __deps)
  `
  const runner = new Function('__props', '__deps', wrapped)
  const bindings = await runner(props, envDeps)
  return {
    props,
    bindings,
    async runMounted() {
      await Promise.all(mountedHooks.map((fn) => fn()))
    },
    unmount() {
      for (const stop of stopHandles) stop()
      for (const fn of unmountHooks) fn()
    },
  }
}

describe('视图生命周期并发与卸载守卫（真实 SFC 接线，R6）', () => {
  beforeEach(() => {
    vi.resetModules()
    setActivePinia(createPinia())
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('ItemDetail：旧页异步加载未完成即卸载，新页注册后旧页迟到完成不得覆盖当前导航桥', async () => {
    vi.stubGlobal('window', {})
    const routeReplacements: string[] = []
    const detailNav = await import('../features/detailNav')
    const { useTabStore } = await import('../stores/tab')
    const { toItemView } = await import('../lib/viewModel')
    const asyncGuard = await import('../lib/asyncGuard')
    const routesMod = await import('../features/routes')
    const mediaMod = await import('../lib/media')
    const windowNavMod = await import('../features/windowNav')

    const oldQuery = deferred<unknown[]>()
    const oldWindow = deferred<unknown>()
    const newQuery = deferred<unknown[]>()
    const newWindow = deferred<unknown>()

    const makeItem = (id: string, title: string) => ({
      item: {
        kind: 'file',
        id,
        title,
        sourceUri: `R:/${id}.jpg`,
        contentHash: null,
        size: 1,
        fileModifiedAt: '2026-12-01T00:00:00.000Z',
        status: 'active',
        createdAt: '2026-12-01T00:00:00.000Z',
      },
      tags: [],
      hiddenCount: 0,
    })

    const sharedDeps = (qPromise: Promise<unknown>, wPromise: Promise<unknown>, routeId: string) => ({
      'vue-router': {
        useRoute: () => ({ query: { workspace: 'ws-1' } }),
        useRouter: () => ({ replace: (to: string) => routeReplacements.push(to), push: () => {} }),
      },
      '@shared/api': {
        api: {
          items: {
            query: () => qPromise,
            window: () => wPromise,
            tag: async () => {},
            untag: async () => {},
          },
        },
      },
      '../lib/viewModel': { toItemView },
      '../lib/asyncGuard': asyncGuard,
      '../lib/media': mediaMod,
      '../stores/tab': { useTabStore },
      '../features/tabs': routesMod,
      '../features/playback/playback': {
        playbackPause: () => {},
        playbackSnapshot: () => ({ itemId: null, status: 'idle' }),
      },
      '../features/windowNav': windowNavMod,
      '../features/detailNav': detailNav,
      '../features/services/dialog': { showToast: () => {} },
      '../features/detailWorkbench/DetailWorkbench.vue': {},
      __routeId: routeId,
    })

    const oldHarness = await loadSfcSetup('views/ItemDetail.vue', { id: 'old-1' }, sharedDeps(oldQuery.promise, oldWindow.promise, 'old-1'))
    const oldMount = oldHarness.runMounted()
    // 在旧详情页请求尚未返回时卸载旧页
    oldHarness.unmount()

    // 新详情页挂载并完成加载、登记当前导航桥
    const newHarness = await loadSfcSetup('views/ItemDetail.vue', { id: 'new-1' }, sharedDeps(newQuery.promise, newWindow.promise, 'new-1'))
    const newMount = newHarness.runMounted()
    newQuery.resolve([makeItem('new-1', '新图')])
    newWindow.resolve({
      items: [makeItem('new-1', '新图'), makeItem('new-2', '新图下一张')],
      index: 0,
      from: 0,
      total: 2,
    })
    await newMount
    expect(detailNav.isDetailNavMounted()).toBe(true)

    // 旧页迟到完成：绝对不允许覆盖新详情页持有的导航桥
    oldQuery.resolve([makeItem('old-1', '旧图')])
    oldWindow.resolve({
      items: [makeItem('old-1', '旧图'), makeItem('old-2', '旧图下一张')],
      index: 0,
      from: 0,
      total: 2,
    })
    await oldMount

    detailNav.detailNext()
    expect(routeReplacements).toEqual(['/item/new-2?workspace=ws-1&order=createdAt&dir=desc'])
    newHarness.unmount()
    expect(detailNav.isDetailNavMounted()).toBe(false)
  })

  it('ItemDetail：离开详情页后迟到完成或迟到拒绝不得重新激活导航桥，正常页可注册清理', async () => {
    vi.stubGlobal('window', {})
    const detailNav = await import('../features/detailNav')
    const { useTabStore } = await import('../stores/tab')
    const { toItemView } = await import('../lib/viewModel')
    const asyncGuard = await import('../lib/asyncGuard')
    const routesMod = await import('../features/routes')
    const mediaMod = await import('../lib/media')
    const windowNavMod = await import('../features/windowNav')

    const lateResolveQ = deferred<unknown[]>()
    const lateRejectW = deferred<unknown>()
    const routeReplacements: string[] = []
    const makeItem = (id: string, title: string) => ({
      item: {
        kind: 'file',
        id,
        title,
        sourceUri: `R:/${id}.jpg`,
        contentHash: null,
        size: 1,
        fileModifiedAt: '2026-12-01T00:00:00.000Z',
        status: 'active',
        createdAt: '2026-12-01T00:00:00.000Z',
      },
      tags: [],
      hiddenCount: 0,
    })
    const harness = await loadSfcSetup('views/ItemDetail.vue', { id: 'left-1' }, {
      'vue-router': {
        useRoute: () => ({ query: { workspace: 'ws-1' } }),
        useRouter: () => ({ replace: (to: string) => routeReplacements.push(to), push: () => {} }),
      },
      '@shared/api': {
        api: {
          items: {
            query: () => lateResolveQ.promise,
            window: () => lateRejectW.promise,
            tag: async () => {},
            untag: async () => {},
          },
        },
      },
      '../lib/viewModel': { toItemView },
      '../lib/asyncGuard': asyncGuard,
      '../lib/media': mediaMod,
      '../stores/tab': { useTabStore },
      '../features/tabs': routesMod,
      '../features/playback/playback': { playbackPause: () => {}, playbackSnapshot: () => ({ itemId: null, status: 'idle' }) },
      '../features/windowNav': windowNavMod,
      '../features/detailNav': detailNav,
      '../features/services/dialog': { showToast: () => {} },
      '../features/detailWorkbench/DetailWorkbench.vue': {},
    })

    const mounting = harness.runMounted()
    harness.unmount()
    lateResolveQ.resolve([])
    lateRejectW.reject(new Error('network gone'))
    await mounting
    expect(detailNav.isDetailNavMounted()).toBe(false)

    // 正常挂载：可注册、可翻页、卸载即清理
    const okHarness = await loadSfcSetup('views/ItemDetail.vue', { id: 'ok-1' }, {
      'vue-router': {
        useRoute: () => ({ query: { workspace: 'ws-1' } }),
        useRouter: () => ({ replace: (to: string) => routeReplacements.push(to), push: () => {} }),
      },
      '@shared/api': {
        api: {
          items: {
            query: () => Promise.resolve([makeItem('ok-1', '正常1')]),
            window: () => Promise.resolve({
              items: [makeItem('ok-1', '正常1'), makeItem('ok-2', '正常2')],
              index: 0,
              from: 0,
              total: 2,
            }),
            tag: async () => {},
            untag: async () => {},
          },
        },
      },
      '../lib/viewModel': { toItemView },
      '../lib/asyncGuard': asyncGuard,
      '../lib/media': mediaMod,
      '../stores/tab': { useTabStore },
      '../features/tabs': routesMod,
      '../features/playback/playback': { playbackPause: () => {}, playbackSnapshot: () => ({ itemId: null, status: 'idle' }) },
      '../features/windowNav': windowNavMod,
      '../features/detailNav': detailNav,
      '../features/services/dialog': { showToast: () => {} },
      '../features/detailWorkbench/DetailWorkbench.vue': {},
    })
    await okHarness.runMounted()
    expect(detailNav.isDetailNavMounted()).toBe(true)
    detailNav.detailNext()
    expect(routeReplacements).toEqual(['/item/ok-2?workspace=ws-1&order=createdAt&dir=desc'])
    okHarness.unmount()
    expect(detailNav.isDetailNavMounted()).toBe(false)
  })

  it('WorkspaceTab：卸载清理防抖与迟到 refresh，跨工作区切换即时清空 scopeDirPath', async () => {
    vi.useFakeTimers()
    const browseCalls: Array<{ ws: string; filter: Record<string, unknown> }> = []
    const refreshDeferred = deferred<unknown[]>()
    vi.stubGlobal('window', {
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      taghit: {
        listWorkspaces: () => refreshDeferred.promise,
        browseWorkspace: (ws: string, filter: Record<string, unknown>) => {
          browseCalls.push({ ws, filter: { ...filter } })
          return Promise.resolve({ ok: true, data: { items: [], total: 0 } })
        },
      },
    })

    const { useItemStore } = await import('../stores/item')
    const { useTabStore } = await import('../stores/tab')
    const { useTagStore } = await import('../stores/tag')
    const { useWorkspaceStore } = await import('../stores/workspace')
    const asyncGuard = await import('../lib/asyncGuard')
    const scrollMemory = await import('../lib/scrollMemory')
    const selection = await import('../features/selection')
    const tabsMod = await import('../features/routes')

    const itemStore = useItemStore()
    await itemStore.load('ws-1')
    itemStore.setScope('D:/ws1/sub')
    expect(browseCalls.length).toBe(1)

    const ws2 = await loadSfcSetup('views/WorkspaceTab.vue', { id: 'ws-2' }, {
      'vue-router': { useRouter: () => ({ push: () => {} }) },
      '../components/item/ItemGrid.vue': {},
      '../stores/item': { useItemStore },
      '../stores/tab': { useTabStore },
      '../stores/tag': { useTagStore },
      '../stores/workspace': { useWorkspaceStore },
      '../features/tabs': tabsMod,
      '../lib/asyncGuard': asyncGuard,
      '../lib/scrollMemory': scrollMemory,
      '../features/selection': selection,
    })

    // 进入 ws-2 即清理上一工作区目录范围；在防抖及 refresh 未完成时卸载 ws-2
    expect(itemStore.scopeDirPath).toBeNull()
    const ws2Mount = ws2.runMounted()
    itemStore.filter.keyword = 'abc'
    ws2.unmount()

    refreshDeferred.resolve([])
    await ws2Mount
    await vi.advanceTimersByTimeAsync(500)
    // 卸载后的 refresh 与防抖均不得触发新的 ws-2 browse 请求
    expect(browseCalls.length).toBe(1)
  })

  it('TagProfilePage：切页后旧标签迟到响应不得覆盖新标签状态', async () => {
    const profileA = deferred<unknown>()
    const profileB = deferred<unknown>()
    vi.stubGlobal('window', {
      taghit: {
        searchTags: () => Promise.resolve({ ok: true, data: [{ id: 'tA', name: '甲', description: null, dimensionId: null, createdAt: '' }, { id: 'tB', name: '乙', description: null, dimensionId: null, createdAt: '' }] }),
        listDimensions: () => Promise.resolve({ ok: true, data: [] }),
        getTagProfile: (id: string) => (id === 'tA' ? profileA.promise : profileB.promise).then((data) => ({ ok: true, data })),
        tagStats: () => Promise.resolve({ ok: true, data: [] }),
        listGroups: () => Promise.resolve({ ok: true, data: [] }),
        listGroupMemberships: () => Promise.resolve({ ok: true, data: [] }),
      },
    })

    const { api } = await import('@shared/api')
    const asyncGuard = await import('../lib/asyncGuard')
    const { useTagStore } = await import('../stores/tag')
    const { useTabStore } = await import('../stores/tab')

    const harness = await loadSfcSetup('views/TagProfilePage.vue', { id: 'tA' }, {
      'markdown-it': class {
        render(s: string) { return s }
      },
      '@shared/api': { api },
      '../lib/asyncGuard': asyncGuard,
      '../stores/tag': { useTagStore },
      '../stores/tab': { useTabStore },
      '../features/tabs': { openTagTab: () => {} },
    })

    const loadA = harness.runMounted()
    harness.props.id = 'tB'
    await new Promise((r) => setTimeout(r, 0))
    profileB.resolve({ schemaVersion: 1, body: 'B 正文', links: [] })
    await new Promise((r) => setTimeout(r, 20))

    profileA.resolve({ schemaVersion: 1, body: 'A 过期正文', links: [] })
    await loadA
    await new Promise((r) => setTimeout(r, 20))

    expect((harness.bindings.profile as { value: { body?: string } | null }).value?.body).toBe('B 正文')
    harness.unmount()
  })
})
