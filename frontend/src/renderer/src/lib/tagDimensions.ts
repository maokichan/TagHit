import type { Dimension, Tag } from '@shared/contract'

/**
 * 标签按维度分组的纯规则（详情页标签区阅读态与标签主页信息条共用）：
 * - 维度组按 order 升序；「未分类」（dimensionId = null 或悬空引用）恒排最后，呈现为「其他」档；
 * - 空组不出现（没有标签的维度不出分区）。
 * 维度数据缺失（尚未装载）时全部标签归「其他」——呈现降级，不打断。
 */
export interface DimensionGroup {
  /** null = 未分类（「其他」档，恒排最后）。 */
  dimension: Dimension | null
  tags: Tag[]
}

export function groupTagsByDimension(
  tags: readonly Tag[],
  dimensions: readonly Dimension[]
): DimensionGroup[] {
  const byId = new Map(dimensions.map((d) => [d.id, d]))
  const buckets = new Map<string | null, Tag[]>()
  for (const t of tags) {
    // 悬空引用（维度已删但标签未随刷）落未分类——呈现兜底，不丢标签
    const key = t.dimensionId != null && byId.has(t.dimensionId) ? t.dimensionId : null
    const list = buckets.get(key)
    if (list) list.push(t)
    else buckets.set(key, [t])
  }
  const groups: DimensionGroup[] = []
  for (const d of dimensions) {
    const list = buckets.get(d.id)
    if (list?.length) groups.push({ dimension: d, tags: list })
  }
  const rest = buckets.get(null)
  if (rest?.length) groups.push({ dimension: null, tags: rest })
  return groups
}
