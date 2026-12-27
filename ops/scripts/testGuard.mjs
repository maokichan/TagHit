/* @test-asset
{"focus":["工程约束"],"tags":["治理"],"name":"测试发现、分类查询与钩子入口"}
*/
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { snapshot, discover } from '../testing/registry.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

function parseArgs(argv) {
  const [command = 'check', ...rest] = argv
  if (command === 'review' || rest.includes('--staged')) {
    return { retired: command === 'review' ? 'review' : '--staged' }
  }
  const focus = []
  let retire = false
  let json = false
  let verbose = false
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i]
    if (token === '--json') json = true
    else if (token === '--retire') retire = true
    else if (token === '--verbose') verbose = true
    else if (token === '--focus') {
      const next = rest[++i]
      if (!next || next.startsWith('--')) return { error: '--focus 缺少分类参数' }
      focus.push(next)
    } else if (token.startsWith('--focus=')) {
      const val = token.slice('--focus='.length)
      if (!val) return { error: '--focus 缺少分类参数' }
      focus.push(val)
    } else {
      return { error: `未知参数：${token}` }
    }
  }
  return { command, focus, retire, json, verbose }
}

function filterItems(items, { focus, retire }) {
  return items.filter((item) => {
    if (focus.length > 0) {
      const matchFocus = focus.some((target) =>
        target === '未分类' ? item.focus.length === 0 : item.focus.includes(target)
      )
      if (!matchFocus) return false
    }
    if (retire && !(typeof item.retire === 'string' && item.retire.trim().length > 0)) {
      return false
    }
    return true
  })
}

export async function runGuard(argv, { root = ROOT } = {}) {
  const parsed = parseArgs(argv)
  if (parsed.retired) {
    console.error(
      `${parsed.retired} 接口已取消（不再进行复核盖章或暂存合规拒绝）；请改用 testGuard list/check 或 testRun related --staged-paths。`
    )
    return 2
  }
  if (parsed.error) {
    console.error(`${parsed.error}\n用法：testGuard list [--json] [--focus <分类>] [--retire] | check [--json] | hook`)
    return 2
  }

  const { command, focus, retire, json, verbose } = parsed
  if (!['list', 'check', 'hook'].includes(command)) {
    console.error('用法：testGuard list [--json] [--focus <分类>] [--retire] | check [--json] | hook')
    return 2
  }

  if (command === 'hook') {
    if (json || retire || focus.length > 0) {
      console.error('hook 不接受筛选或 json 参数；请直接调用 testRun related --staged-paths。')
      return 2
    }
    const { runRequested } = await import('./testRun.mjs')
    return await runRequested('related', { root, stagedPaths: true })
  }

  const result = discover(snapshot(root))
  if (result.error) {
    console.error(result.error)
    return 2
  }

  if (command === 'list') {
    const items = filterItems(result.items, { focus, retire })
    if (json) {
      console.log(JSON.stringify({ items, notes: result.notes }, null, 2))
      return 0
    }
    for (const item of items) {
      const focusText = item.focus.length ? item.focus.join(', ') : '未分类'
      const needsText = item.needs.length ? item.needs.join(', ') : '未知'
      const tagsText = item.tags.length ? item.tags.join(', ') : '无'
      const entryText = item.entries.length ? item.entries.join(', ') : '无（可直接按原命令运行）'
      const pathText = item.path ?? '无路径（命令项）'
      console.log(
        `${item.name} [${focusText}] (${pathText})\n` +
          `  标签：${tagsText}｜运行条件：${needsText}｜入口：${entryText}｜来源：${item.sources.join(', ')}` +
          `${item.retire ? `\n  退出提醒：${item.retire}` : ''}`
      )
    }
    if (result.notes.length) {
      console.warn(`提示（${result.notes.length} 项；list --json 可查看详情）：`)
      for (const note of result.notes) console.warn(`  △ ${note}`)
    }
    console.log(`test-guard list：显示 ${items.length}/${result.items.length} 项。`)
    return 0
  }

  // check：提示性体检，不阻断
  const uncategorized = result.items.filter((i) => i.focus.length === 0).length
  const withRetire = result.items.filter((i) => Boolean(i.retire)).length
  const noEntries = result.items.filter((i) => i.entries.length === 0).length
  if (json) {
    console.log(
      JSON.stringify(
        {
          ok: true,
          total: result.items.length,
          uncategorized,
          withRetire,
          noEntries,
          notes: result.notes,
        },
        null,
        2
      )
    )
    return 0
  }
  if (verbose || result.notes.length > 0) {
    for (const note of result.notes) console.warn(`△ ${note}`)
  }
  console.log(
    `test-guard check（提示性体检）：共 ${result.items.length} 项（未分类 ${uncategorized}、退出提醒 ${withRetire}、无集中入口 ${noEntries}、提示 ${result.notes.length} 条）。`
  )
  return 0
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(await runGuard(process.argv.slice(2)))
}
