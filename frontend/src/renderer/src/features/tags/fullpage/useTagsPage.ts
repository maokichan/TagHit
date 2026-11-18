import { provide, inject, ref, type ComputedRef, type InjectionKey, type Ref } from 'vue'
import { i18n } from '../../../i18n'
import type { Id } from '@shared/contract'

/**
 * 标签全页的页内会话态（usePathManagement 同款范式：页面 provide 一次，分区 inject 共用）：
 * - 批选集 `checked`：池总表勾选，批量栏消费（声明/入组/维度赋值/删除）；
 * - `pageBusy`：页级动作互斥——任一动作进行中全页禁用（原 anyBusy = busy || groupBusy 语义）；
 * - `revision`：页内修订号——任一动作完成后自增，各分区 watch 失效重查（跨分区一致性）；
 * - `poolDimFilter`：池总表的维度筛选（维度分区点维度名开合，与搜索框叠加）。
 * 分区自持各自的数据获取；这里只持「跨分区的会话事实」。
 */
export interface TagsPageContext {
  /** 工作区上下文（'' = 无工作区；声明/批量声明需要）。 */
  wsId: ComputedRef<string>
  checked: Ref<Set<Id>>
  /** 池总表当前可见行集（隐藏选中计数的依据；池分区写入）。 */
  visibleIds: Ref<Set<Id>>
  pageBusy: Ref<boolean>
  revision: Ref<number>
  poolDimFilter: Ref<Id | null>
  /** 动作完成收尾：批选集按结果裁剪 + bump（各分区失效重查）。 */
  settle(kept: Set<Id>): void
  bump(): void
}

const KEY: InjectionKey<TagsPageContext> = Symbol('tagsPageContext')

export function provideTagsPage(wsId: ComputedRef<string>): TagsPageContext {
  const ctx: TagsPageContext = {
    wsId,
    checked: ref(new Set<Id>()),
    visibleIds: ref(new Set<Id>()),
    pageBusy: ref(false),
    revision: ref(0),
    poolDimFilter: ref(null),
    settle(kept) {
      ctx.checked.value = kept
      ctx.revision.value++
    },
    bump() {
      ctx.revision.value++
    },
  }
  provide(KEY, ctx)
  return ctx
}

export function useTagsPage(): TagsPageContext {
  const ctx = inject(KEY, null)
  if (ctx == null) throw new Error(i18n.global.t('tags.hookOutsideProvide'))
  return ctx
}
