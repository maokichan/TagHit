/** 真实 Vue 页面挂载、卸载与迟到响应；内存渲染不验证浏览器布局或 Electron。 */
import { setImmediate } from 'node:timers'
import { createRenderer, h, nextTick, reactive, type Component } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import ItemDetail from '../views/ItemDetail.vue'
import WorkspaceTab from '../views/WorkspaceTab.vue'
import TagProfilePage from '../views/TagProfilePage.vue'
import { useItemStore } from '../stores/item'
import { useTabStore } from '../stores/tab'
import { detailNext, isDetailNavMounted } from '../features/detailNav'

const { api, router } = vi.hoisted(() => ({
  api: {
    items: { query: vi.fn(), window: vi.fn(), tag: vi.fn(), untag: vi.fn() },
    workspaces: { browse: vi.fn(), list: vi.fn() },
    tags: { search: vi.fn(), getProfile: vi.fn(), stats: vi.fn(), pairStats: vi.fn() },
    dimensions: { list: vi.fn() },
    groups: { list: vi.fn(), memberships: vi.fn() }
  },
  router: { replace: vi.fn(), push: vi.fn() }
}))
vi.mock('@shared/api', () => ({ api }))
vi.mock('vue-router', () => ({ useRoute: () => ({ query: { workspace: 'ws' } }), useRouter: () => router }))
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }), createI18n: () => ({ global: { t: (key: string) => key } }) }))
vi.mock('../features/tabs', async () => ({ ...(await import('../features/routes')), openTagTab: vi.fn() }))
vi.mock('../features/playback/playback', () => ({ playbackPause: vi.fn(), playbackSnapshot: () => ({ status: 'idle' }) }))
vi.mock('../features/services/dialog', () => ({ showToast: vi.fn() }))
vi.mock('../features/detailWorkbench/DetailWorkbench.vue', () => ({ default: { render: () => null } }))
vi.mock('../components/item/ItemGrid.vue', () => ({ default: { render: () => null } }))

interface Node { text: string; props: Record<string, unknown>; children: Node[]; parent: Node | null }
const node = (text = ''): Node => ({ text, props: {}, children: [], parent: null })
const renderer = createRenderer<Node, Node>({
  createElement: () => node(), createText: node, createComment: () => node(),
  setText: (target, text) => { target.text = text },
  setElementText: (target, text) => { target.text = text; target.children = [] },
  parentNode: (target) => target.parent,
  nextSibling: (target) => target.parent?.children[target.parent.children.indexOf(target) + 1] ?? null,
  patchProp: (target, key, _prev, value) => { target.props[key] = value },
  insert: (child, parent, anchor) => {
    if (child.parent) child.parent.children.splice(child.parent.children.indexOf(child), 1)
    child.parent = parent
    const index = anchor ? parent.children.indexOf(anchor) : -1
    parent.children.splice(index < 0 ? parent.children.length : index, 0, child)
  },
  remove: (child) => { child.parent?.children.splice(child.parent.children.indexOf(child), 1); child.parent = null }
})
const textOf = (target: Node): string => target.text + (target.props.innerHTML ?? '') + target.children.map(textOf).join('')
const flush = () => new Promise<void>((resolve) => setImmediate(resolve))
const cleanups = new Set<() => void>()
let pinia: ReturnType<typeof createPinia>
function mount(component: Component, id: string) {
  const props = reactive({ id })
  const container = node()
  const app = renderer.createApp({ render: () => h(component, props) })
  app.use(pinia)
  app.config.globalProperties.$t = (key: string) => key
  app.mount(container)
  const close = () => { app.unmount(); cleanups.delete(close) }
  cleanups.add(close)
  return { props, container, close }
}
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const hit = (id: string) => ({ item: { id, kind: 'file' as const, title: `${id}.txt`, sourceUri: `R:/${id}.txt`,
  status: 'active' as const, contentHash: null, size: 1, fileModifiedAt: null, createdAt: 'now' }, tags: [] })
const windowOf = (id: string) => ({ items: [hit(id), hit(`${id}-next`)], index: 0, from: 0, total: 2, loose: false })

beforeEach(() => {
  vi.resetAllMocks()
  pinia = createPinia()
  setActivePinia(pinia)
  api.items.query.mockImplementation(({ ids }: { ids: string[] }) => Promise.resolve([hit(ids[0])]))
  api.items.window.mockImplementation((id: string) => Promise.resolve(windowOf(id)))
  api.workspaces.browse.mockResolvedValue({ items: [], total: 0 })
  api.workspaces.list.mockResolvedValue([])
  api.tags.search.mockResolvedValue(['a', 'b', 'neighbor'].map(id => ({ id, name: id, description: null, dimensionId: null })))
  api.dimensions.list.mockResolvedValue([])
  api.tags.getProfile.mockResolvedValue(null)
  api.tags.stats.mockResolvedValue([])
  api.tags.pairStats.mockResolvedValue([])
  api.groups.list.mockResolvedValue([])
  api.groups.memberships.mockResolvedValue([])
})
afterEach(() => {
  for (const close of cleanups) close()
  vi.useRealTimers()
})

it('旧详情页迟到完成不会覆盖新页导航，正常卸载清理导航', async () => {
  const pending = deferred<ReturnType<typeof hit>[]>()
  api.items.query.mockImplementationOnce(() => pending.promise)
  const old = mount(ItemDetail, 'old')
  old.close()
  const current = mount(ItemDetail, 'new')
  await flush()
  expect(isDetailNavMounted()).toBe(true)
  pending.resolve([hit('old')])
  await flush()
  detailNext()
  expect(router.replace).toHaveBeenCalledWith(expect.stringContaining('/item/new-next'))
  current.close()
  expect(isDetailNavMounted()).toBe(false)
})

it('离开详情页后迟到失败不重建导航', async () => {
  const pending = deferred<ReturnType<typeof hit>[]>()
  api.items.query.mockImplementationOnce(() => pending.promise)
  const page = mount(ItemDetail, 'old')
  page.close()
  pending.reject(new Error('late failure'))
  await flush()
  expect(isDetailNavMounted()).toBe(false)
})

it('工作区页卸载取消防抖，迟到清单不再发起浏览', async () => {
  vi.useFakeTimers()
  const pending = deferred<[]>()
  api.workspaces.list.mockImplementationOnce(() => pending.promise)
  const page = mount(WorkspaceTab, 'ws')
  useItemStore().filter.keyword = 'changed'
  await nextTick()
  page.close()
  vi.advanceTimersByTime(500)
  pending.resolve([])
  await flush()
  expect(api.workspaces.browse).not.toHaveBeenCalled()
})

it('切工作区保留同库目录范围并清除跨库范围', async () => {
  const store = useItemStore()
  await store.load('one')
  store.setScope('R:/one/photos')
  await store.load('one')
  expect(api.workspaces.browse.mock.calls[1][1].underDirPath).toBe('R:/one/photos')
  await store.load('two')
  expect(store.scopeDirPath).toBeNull()
  expect(api.workspaces.browse.mock.calls[2][1].underDirPath).toBeUndefined()
})

it.each(['tagIds', 'excludedTagIds'] as const)('等量替换 %s 仍刷新工作区，关键词单独防抖', async (field) => {
  vi.useFakeTimers()
  mount(WorkspaceTab, 'ws')
  await flush()
  const store = useItemStore()
  store.setSearch('', field === 'tagIds' ? ['a'] : [], field === 'excludedTagIds' ? ['a'] : [])
  await flush()
  api.workspaces.browse.mockClear()
  store.setSearch('', field === 'tagIds' ? ['b'] : [], field === 'excludedTagIds' ? ['b'] : [])
  await flush()
  expect(api.workspaces.browse).toHaveBeenCalledOnce()
  expect(api.workspaces.browse.mock.calls[0][1][field === 'tagIds' ? 'withAllTags' : 'withoutAnyTag']).toEqual(['b'])
  api.workspaces.browse.mockClear()
  store.setSearch('keyword', [...store.filter.tagIds], [...store.filter.excludedTagIds])
  await flush()
  expect(api.workspaces.browse).not.toHaveBeenCalled()
  vi.advanceTimersByTime(250)
  await flush()
  expect(api.workspaces.browse).toHaveBeenCalledOnce()
  expect(api.workspaces.browse.mock.calls[0][1].titleContains).toBe('keyword')
})

it.each(['profile', 'neighbors'])('标签主页切换后忽略旧 %s 响应', async (delay) => {
  const oldProfile = deferred<{ schemaVersion: number; body: string; links: [] }>()
  const oldPairs = deferred<{ a: string; b: string; together: number }[]>()
  api.tags.getProfile.mockImplementation((id: string) => id === 'a' && delay === 'profile'
    ? oldProfile.promise : Promise.resolve({ schemaVersion: 1, body: `body-${id}`, links: [] }))
  if (delay === 'neighbors') api.tags.pairStats.mockImplementationOnce(() => oldPairs.promise)
  useTabStore().openTag('a', 'a', 'ws')
  useTabStore().openTag('b', 'b', 'ws')
  const page = mount(TagProfilePage, 'a')
  await flush()
  page.props.id = 'b'
  await flush()
  expect(textOf(page.container)).toContain('body-b')
  oldProfile.resolve({ schemaVersion: 1, body: 'body-a', links: [] })
  oldPairs.resolve([{ a: 'a', b: 'neighbor', together: 1 }])
  await flush()
  expect(textOf(page.container)).toContain('body-b')
  expect(textOf(page.container)).not.toContain('body-a')
  expect(textOf(page.container)).not.toContain('neighbor')
})
