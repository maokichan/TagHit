/**
 * 异步时序与防抖生命周期守卫（渲染层共用纯工具）：
 * - `createSeqGuard`：并发/切页请求防乱序与卸载失效，过期响应只丢弃不写状态；
 * - `createDebouncedTask`：带 `cancel` 的防抖调度，组件 `onBeforeUnmount` 显式取消，防卸载后误触。
 */

export interface SeqGuard {
  /** 开启新一轮请求并使此前令牌失效。 */
  next(): number
  /** 判断令牌是否仍为当前有效请求（未被新请求或 `invalidate` 覆盖）。 */
  isCurrent(token: number): boolean
  /** 使进行中的请求全部失效（组件卸载或切换上下文时调用）。 */
  invalidate(): void
}

export function createSeqGuard(): SeqGuard {
  let seq = 0
  return {
    next: () => ++seq,
    isCurrent: (token: number) => token === seq,
    invalidate: () => {
      seq++
    },
  }
}

export interface DebouncedTask {
  schedule(): void
  cancel(): void
  pending(): boolean
}

export function createDebouncedTask(fn: () => void, delayMs: number): DebouncedTask {
  let timer: ReturnType<typeof setTimeout> | undefined
  return {
    schedule: () => {
      if (timer !== undefined) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = undefined
        fn()
      }, delayMs)
    },
    cancel: () => {
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
    },
    pending: () => timer !== undefined,
  }
}
