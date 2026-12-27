/* @test-asset
{"id":"frontend.unit.item-store","kind":"regression","target":["frontend/src/renderer/src/stores/item.ts"],"proves":"工作区切换时清除上一工作区的目录范围过滤（scopeDirPath），避免跨库 browse 误带旧路径过滤","excludes":"不验证 WorkspaceTab Vue 组件挂载时机或真实 IPC 后端返回","lifecycle":"permanent","trigger":"commit","runner":"frontend-unit","review":"item store 工作区切换重置范围或 load 查询构建逻辑变化时","exit":"被覆盖同等工作区切换与目录范围状态重置的测试替代时"}
*/
/**
 * 条目 store 跨工作区切换的边界回归：
 *
 * `scopeDirPath` 属于"当前工作区视图"（目录节点树属单一工作区），切换到另一工作区 `load` 时
 * 必须同步重置为 `null`，否则会带着上一个工作区的 `underDirPath` 去查新工作区（返回空列表）。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

describe('条目 store 工作区切换范围重置（itemStore.load）', () => {
  beforeEach(() => {
    vi.resetModules()
    setActivePinia(createPinia())
  })

  it('切换到另一工作区 load 时，上一工作区的 scopeDirPath 必须清空且不带入 browse 查询', async () => {
    const browseCalls: Array<{ workspaceId: string; filter: Record<string, unknown> }> = []
    vi.stubGlobal('window', {
      taghit: {
        browseWorkspace: (workspaceId: string, filter: Record<string, unknown>) => {
          browseCalls.push({ workspaceId, filter: { ...filter } })
          return Promise.resolve({ ok: true, data: { items: [], total: 0 } })
        },
      },
    })

    const { useItemStore } = await import('../stores/item')
    const store = useItemStore()

    await store.load('ws-1')
    store.setScope('D:/ws1/photos')
    await store.load('ws-1')
    expect(browseCalls[1]?.filter.underDirPath).toBe('D:/ws1/photos')

    // 切换到另一工作区：必须清空上一工作区的目录范围，且本次请求不得携带 underDirPath
    await store.load('ws-2')
    expect(store.scopeDirPath).toBeNull()
    expect(browseCalls[2]?.workspaceId).toBe('ws-2')
    expect(browseCalls[2]?.filter.underDirPath).toBeUndefined()
  })
})
