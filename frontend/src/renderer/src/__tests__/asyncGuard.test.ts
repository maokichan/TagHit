/* @test-asset
{"id":"frontend.unit.async-guard","kind":"regression","target":["frontend/src/renderer/src/lib/asyncGuard.ts","frontend/src/renderer/src/views/WorkspaceTab.vue","frontend/src/renderer/src/views/TagProfilePage.vue","frontend/src/renderer/src/views/ItemDetail.vue"],"proves":"并发异步请求的令牌防乱序/失效语义及防抖任务取消后不触发","excludes":"不验证 Vue 组件实际 DOM 渲染与用户交互事件绑定","lifecycle":"permanent","trigger":"commit","runner":"frontend-unit","review":"asyncGuard 契约或详情/标签页/工作区页卸载取消逻辑变化时","exit":"被同等异步取消与组件生命周期测试替代时"}
*/
/**
 * 异步时序与防抖生命周期守卫测试（D29/视图切换竞态防护）。
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDebouncedTask, createSeqGuard } from '../lib/asyncGuard'

describe('createSeqGuard', () => {
  it('仅最后一次令牌有效；新请求与 invalidate 均使旧令牌失效', () => {
    const guard = createSeqGuard()
    const first = guard.next()
    expect(guard.isCurrent(first)).toBe(true)

    const second = guard.next()
    expect(guard.isCurrent(first)).toBe(false)
    expect(guard.isCurrent(second)).toBe(true)

    guard.invalidate()
    expect(guard.isCurrent(second)).toBe(false)
  })
})

describe('createDebouncedTask', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('连发仅执行最后一次，且 cancel 后（卸载收尾）到期不再触发', () => {
    vi.useFakeTimers()
    let calls = 0
    const task = createDebouncedTask(() => {
      calls++
    }, 250)

    task.schedule()
    task.schedule()
    expect(task.pending()).toBe(true)

    task.cancel()
    expect(task.pending()).toBe(false)
    vi.advanceTimersByTime(500)
    expect(calls).toBe(0)

    task.schedule()
    vi.advanceTimersByTime(250)
    expect(task.pending()).toBe(false)
    expect(calls).toBe(1)
  })
})
