/**
 * 测试发现、轻量声明解析、分类合并、与变更路径相关选择工具（TagHit 适配）。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { posix, resolve } from 'node:path'

export const CONFIG_PATH = 'ops/testing.json'
export const SOURCE_RE = /\.(?:[cm]?[jt]sx?|ps1|sh|html)$/i
const SCRIPT_ARG_RE = /\.(?:[cm]?[jt]sx?|ps1|sh)$/i
const SKIP_DIR_PREFIXES = [
  'trash/',
  'logs/',
  'build/',
  'release/',
  'renderer-dist/',
  'frontend/out/',
  'node_modules/',
  'frontend/node_modules/',
]
const LEGACY_KEYS = new Set([
  'id',
  'kind',
  'target',
  'proves',
  'excludes',
  'lifecycle',
  'trigger',
  'runner',
  'review',
  'exit',
  'task',
])
const KNOWN_KEYS = new Set(['name', 'focus', 'tags', 'needs', 'retire'])

const clean = (value) => typeof value === 'string' && value.trim().length > 0

export const validPath = (value) =>
  clean(value) &&
  !value.includes('\\') &&
  !value.startsWith('/') &&
  !/^[A-Za-z]:/.test(value) &&
  posix.normalize(value) === value &&
  !value.split('/').includes('..')

export function git(root, args) {
  return execFileSync('git', ['-C', root, ...args], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

function isSkippedWorkspacePath(file) {
  return SKIP_DIR_PREFIXES.some((prefix) => file === prefix.slice(0, -1) || file.startsWith(prefix))
}

export function snapshot(root) {
  const cached = git(root, ['ls-files', '--cached', '-z']).split('\0').filter(Boolean)
  const others = git(root, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean)
  const files = new Set(
    [...new Set([...cached, ...others])].filter(
      (file) => !isSkippedWorkspacePath(file) && existsSync(resolve(root, file))
    )
  )
  const cache = new Map()
  const read = (file) => {
    if (!files.has(file)) throw new Error(`工作区中不存在 ${file}`)
    if (!cache.has(file)) cache.set(file, readFileSync(resolve(root, file), 'utf8'))
    return cache.get(file)
  }
  return {
    root,
    files,
    read,
    has: (path) => files.has(path) || [...files].some((file) => file.startsWith(`${path}/`)),
  }
}

export function globToRegExp(glob) {
  let re = '^'
  let i = 0
  while (i < glob.length) {
    const ch = glob[i]
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        if (glob[i + 2] === '/') {
          re += '(?:.*/)?'
          i += 3
          continue
        }
        re += '.*'
        i += 2
        continue
      }
      re += '[^/]*'
      i += 1
      continue
    }
    if (ch === '?') {
      re += '[^/]'
      i += 1
      continue
    }
    if ('\\^$.|+()[]{}'.includes(ch)) re += `\\${ch}`
    else re += ch
    i += 1
  }
  re += '$'
  return new RegExp(re)
}

function stripJsComments(source) {
  let out = ''
  let i = 0
  while (i < source.length) {
    const ch = source[i]
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch
      out += ch
      i++
      while (i < source.length) {
        if (source[i] === '\\' && i + 1 < source.length) {
          out += source[i] + source[i + 1]
          i += 2
          continue
        }
        out += source[i]
        if (source[i] === quote) {
          i++
          break
        }
        i++
      }
      continue
    }
    if (ch === '/' && source[i + 1] === '/') {
      while (i < source.length && source[i] !== '\n') i++
      continue
    }
    if (ch === '/' && source[i + 1] === '*') {
      i += 2
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i++
      i += 2
      continue
    }
    out += ch
    i++
  }
  return out
}

function extractStringArrayLiteral(source, key) {
  const stripped = stripJsComments(source)
  const match = stripped.match(new RegExp(`\\b${key}\\s*:\\s*\\[([\\s\\S]*?)\\]`))
  if (!match) return null
  const values = []
  for (const item of match[1].matchAll(/(['"`])((?:\\.|(?!\1).)*)\1/g)) {
    values.push(item[2])
  }
  return values
}

export function parseVitestPatterns(source) {
  const testIdx = source.search(/\btest\s*:\s*\{/)
  const slice = testIdx >= 0 ? source.slice(testIdx) : source
  return {
    include: extractStringArrayLiteral(slice, 'include') ?? ['**/*.{test,spec}.?(c|m)[jt]s?(x)'],
    exclude: extractStringArrayLiteral(slice, 'exclude') ?? ['**/node_modules/**', '**/dist/**'],
  }
}

export function parseDeclaration(text, path) {
  const markers = [...text.slice(0, 16000).matchAll(/^[ \t]*(?:\/\*|<#)\s*@test-asset\b/gm)]
  if (markers.length === 0) return null
  const notes = []
  if (markers.length > 1) {
    notes.push(`${path}: 存在 ${markers.length} 处 @test-asset 声明，仅读取首处（原文片段：${markers[0][0].trim()}）`)
  }
  const marker = markers[0]
  const isPs = marker[0].includes('<#')
  const remainder = text.slice(marker.index + marker[0].length)
  const close = isPs ? remainder.search(/#>/) : remainder.search(/\*\//)
  if (close < 0) {
    const raw = remainder.slice(0, 160).trim()
    notes.push(`${path}: @test-asset 声明注释未闭合（原文：${raw}）`)
    return { metadata: {}, notes, hasDeclaration: true }
  }
  const rawBody = remainder.slice(0, close)
  const cleaned = (isPs ? rawBody : rawBody.replace(/^[ \t]*\* ?/gm, '')).trim()
  if (!cleaned) {
    return { metadata: {}, notes, hasDeclaration: true }
  }
  let parsed
  try {
    parsed = JSON.parse(cleaned)
  } catch (error) {
    notes.push(`${path}: @test-asset 说明解析失败（${error.message}），原文：${cleaned}`)
    return { metadata: {}, notes, hasDeclaration: true }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    notes.push(`${path}: @test-asset 说明不是 JSON 对象，原文：${cleaned}`)
    return { metadata: {}, notes, hasDeclaration: true }
  }

  const metadata = {}
  if (parsed.name !== undefined) {
    if (clean(parsed.name)) metadata.name = parsed.name.trim()
    else notes.push(`${path}: name 字段类型错误（应为非空字符串），原文：${JSON.stringify(parsed.name)}`)
  }
  for (const listKey of ['focus', 'tags', 'needs']) {
    if (parsed[listKey] === undefined) continue
    if (Array.isArray(parsed[listKey]) && parsed[listKey].every((v) => typeof v === 'string' && v.trim())) {
      metadata[listKey] = [...new Set(parsed[listKey].map((v) => v.trim()))]
    } else {
      notes.push(`${path}: ${listKey} 字段类型错误（应为字符串数组），原文：${JSON.stringify(parsed[listKey])}`)
    }
  }
  if (parsed.retire !== undefined) {
    if (typeof parsed.retire === 'string') metadata.retire = parsed.retire.trim() || null
    else notes.push(`${path}: retire 字段类型错误（应为字符串），原文：${JSON.stringify(parsed.retire)}`)
  }

  const legacy = {}
  const unknown = {}
  for (const [k, v] of Object.entries(parsed)) {
    if (KNOWN_KEYS.has(k)) continue
    if (LEGACY_KEYS.has(k)) legacy[k] = v
    else unknown[k] = v
  }
  if (Object.keys(legacy).length > 0) {
    notes.push(`${path}: 保留旧声明字段原始信息：${JSON.stringify(legacy)}`)
  }
  if (Object.keys(unknown).length > 0) {
    notes.push(`${path}: 含未识别字段（已保留原样）：${JSON.stringify(unknown)}`)
  }
  return { metadata, notes, hasDeclaration: true }
}

const NODE_VALUE_FLAGS = new Set([
  '-e',
  '--eval',
  '-p',
  '--print',
  '--import',
  '--loader',
  '-r',
  '--require',
  '--env-file',
  '--conditions',
  '-C',
  '--title',
  '--max-old-space-size',
  '--test-name-pattern',
  '--test-reporter',
  '--test-reporter-destination',
  '--diagnostic-dir',
  '--heapsnapshot-signal',
])

function extractCommandEntrypoints(command) {
  if (!Array.isArray(command) || command.length === 0) return []
  const exe = command[0]
  if (typeof exe !== 'string') return []
  if (exe !== 'node') {
    return exe.includes('/') || exe.includes('\\') ? [exe] : []
  }

  let isTestRunner = false
  for (let i = 1; i < command.length; i++) {
    const token = command[i]
    if (token === '--') break
    if (token === '-e' || token === '--eval' || token === '-p' || token === '--print') return []
    if (token === '--test') isTestRunner = true
    if (NODE_VALUE_FLAGS.has(token)) i += 1
  }

  const entries = []
  let seenDashDash = false
  for (let i = 1; i < command.length; i++) {
    const arg = command[i]
    if (typeof arg !== 'string') continue
    if (!seenDashDash && arg === '--') {
      seenDashDash = true
      if (isTestRunner) break
      continue
    }
    if (!seenDashDash && NODE_VALUE_FLAGS.has(arg)) {
      i += 1
      continue
    }
    if (!seenDashDash && arg.startsWith('-')) continue
    if (/\s/.test(arg)) {
      if (!isTestRunner) break
      continue
    }
    entries.push(arg)
    if (!isTestRunner) break
  }
  return entries
}

function readRunnerScriptPaths(runner, id, view, notes) {
  const paths = []
  const cwdPrefix = !runner.cwd || runner.cwd === '.' ? '' : `${runner.cwd}/`
  if (Array.isArray(runner.paths) || typeof runner.path === 'string') {
    const explicit = Array.isArray(runner.paths) ? runner.paths : [runner.path]
    for (const p of explicit) {
      if (!validPath(p)) {
        notes.push(`${id}: 配置中的关联路径无效（${p}）`)
        continue
      }
      if (!view.files.has(p)) {
        notes.push(`${id}: 失效入口，关联文件不存在（${p}）`)
        continue
      }
      paths.push(p)
    }
  }
  for (const arg of extractCommandEntrypoints(runner.command)) {
    if (!SCRIPT_ARG_RE.test(arg) && !arg.includes('/')) continue
    if (arg.startsWith('/') || /^[A-Za-z]:/.test(arg) || arg.includes('\\')) {
      notes.push(`${id}: 入口路径使用了非仓库相对路径（${arg}）`)
      continue
    }
    const candidate = posix.normalize(cwdPrefix ? posix.join(runner.cwd, arg) : arg)
    if (candidate.startsWith(`${cwdPrefix}node_modules/`) || candidate.startsWith('node_modules/')) continue
    if (!validPath(candidate)) {
      notes.push(`${id}: 入口路径越界或格式无效（${arg}）`)
      continue
    }
    if (!view.files.has(candidate)) {
      notes.push(`${id}: 失效入口，脚本不存在（${candidate}）`)
      continue
    }
    paths.push(candidate)
  }
  return [...new Set(paths)]
}

function discoverVitestFiles(runner, id, view, notes) {
  const cwd = runner.cwd || '.'
  const cwdPrefix = cwd === '.' ? '' : `${cwd}/`
  let configPath = null
  if (typeof runner.vitestConfig === 'string' && validPath(runner.vitestConfig)) {
    configPath = runner.vitestConfig
  } else if (Array.isArray(runner.command)) {
    const idx = runner.command.findIndex((a) => a === '--config' || a === '-c')
    if (idx >= 0 && typeof runner.command[idx + 1] === 'string') {
      configPath = posix.normalize(cwdPrefix ? posix.join(cwd, runner.command[idx + 1]) : runner.command[idx + 1])
    }
  }
  if (!configPath) {
    for (const candidate of ['vitest.config.ts', 'vitest.config.mts', 'vitest.config.js', 'vitest.config.mjs']) {
      const full = `${cwdPrefix}${candidate}`
      if (view.files.has(full)) {
        configPath = full
        break
      }
    }
  }
  let patterns = { include: ['**/*.{test,spec}.?(c|m)[jt]s?(x)'], exclude: ['**/node_modules/**', '**/dist/**'] }
  if (configPath) {
    if (!view.files.has(configPath)) {
      notes.push(`${id}: 框架配置文件不存在（${configPath}），按默认规则尝试发现`)
    } else {
      try {
        patterns = parseVitestPatterns(view.read(configPath))
      } catch (error) {
        notes.push(`${id}: 框架配置 ${configPath} 不可读（${error.message}），按默认规则尝试发现`)
      }
    }
  }
  const incRes = patterns.include.map(globToRegExp)
  const excRes = patterns.exclude.map(globToRegExp)
  const matched = []
  for (const file of view.files) {
    if (cwdPrefix && !file.startsWith(cwdPrefix)) continue
    const rel = cwdPrefix ? file.slice(cwdPrefix.length) : file
    if (excRes.some((re) => re.test(rel))) continue
    if (incRes.some((re) => re.test(rel))) matched.push(file)
  }
  return matched
}

export function loadConfig(view) {
  let raw
  try {
    raw = view.read(CONFIG_PATH)
  } catch (error) {
    return { error: `无法读取配置 ${CONFIG_PATH}: ${error.message}`, config: null }
  }
  let config
  try {
    config = JSON.parse(raw)
  } catch (error) {
    return { error: `配置 ${CONFIG_PATH} 不是有效 JSON: ${error.message}`, config: null }
  }
  if (!config || config.version !== 1 || !config.runners || typeof config.runners !== 'object') {
    return { error: `配置 ${CONFIG_PATH} 结构无效（需要 version=1 与 runners）`, config: null }
  }
  return { error: null, config }
}

export function discover(view) {
  const { error, config } = loadConfig(view)
  if (error) return { error, items: [], notes: [], config: null }

  const notes = []
  const byPath = new Map()
  const commandItems = []
  const programRoots = Array.isArray(config.discovery?.programRoots) ? config.discovery.programRoots : []
  const exclude = Array.isArray(config.discovery?.exclude) ? config.discovery.exclude : []

  const ensurePathItem = (path) => {
    if (!byPath.has(path)) {
      byPath.set(path, {
        path,
        name: path,
        focus: [],
        tags: [],
        needs: [],
        retire: null,
        entries: [],
        sources: [],
        _hasExplicitFocus: false,
        _runnerDefaults: [],
      })
    }
    return byPath.get(path)
  }

  const addUnique = (arr, val) => {
    if (val && !arr.includes(val)) arr.push(val)
  }

  // 1. 显式运行配置与框架发现
  for (const [id, runner] of Object.entries(config.runners)) {
    if (!runner || typeof runner !== 'object') {
      notes.push(`${id}: 运行器配置无效`)
      continue
    }
    if (runner.cwd && runner.cwd !== '.' && (!validPath(runner.cwd) || !view.has(runner.cwd))) {
      notes.push(`${id}: 工作目录不存在或无效（${runner.cwd}）`)
    }
    if (!Array.isArray(runner.command) || runner.command.length === 0) {
      notes.push(`${id}: 运行器缺少 command`)
    }
    const runnerFocus = Array.isArray(runner.focus) ? runner.focus.filter(clean) : []
    const runnerTags = Array.isArray(runner.tags) ? runner.tags.filter(clean) : []
    const runnerNeeds = Array.isArray(runner.needs) ? runner.needs.filter(clean) : []

    if (runner.protocol === 'vitest') {
      const files = discoverVitestFiles(runner, id, view, notes)
      if (files.length === 0) {
        notes.push(`${id}: 框架未发现匹配用例`)
      }
      for (const file of files) {
        const item = ensurePathItem(file)
        addUnique(item.sources, 'framework')
        addUnique(item.entries, id)
        item._runnerDefaults.push({ focus: runnerFocus, tags: runnerTags, needs: runnerNeeds })
      }
      continue
    }

    const linked = readRunnerScriptPaths(runner, id, view, notes)
    if (linked.length > 0) {
      for (const file of linked) {
        const item = ensurePathItem(file)
        addUnique(item.sources, 'config')
        addUnique(item.entries, id)
        item._runnerDefaults.push({ focus: runnerFocus, tags: runnerTags, needs: runnerNeeds })
      }
    } else {
      commandItems.push({
        path: null,
        name: id,
        focus: runnerFocus,
        tags: runnerTags,
        needs: runnerNeeds,
        retire: null,
        entries: [id],
        sources: ['config'],
      })
    }
  }

  // 2. 扫描发现根与已关联文件上的 @test-asset 声明
  const candidates = new Set(byPath.keys())
  for (const file of view.files) {
    if (!SOURCE_RE.test(file)) continue
    if (exclude.some((prefix) => file === prefix || file.startsWith(`${prefix}/`))) continue
    if (programRoots.some((prefix) => file === prefix || file.startsWith(`${prefix}/`))) {
      candidates.add(file)
    }
  }

  for (const file of [...candidates].sort()) {
    let text
    try {
      text = view.read(file)
    } catch (err) {
      notes.push(`${file}: 源码不可读，已跳过声明扫描（范围可能不完整）：${err.message}`)
      continue
    }
    const parsed = parseDeclaration(text, file)
    if (!parsed) continue
    notes.push(...parsed.notes)
    const item = ensurePathItem(file)
    addUnique(item.sources, 'declaration')
    const meta = parsed.metadata
    if (meta.name) item.name = meta.name
    if (meta.focus) {
      item.focus = [...meta.focus]
      item._hasExplicitFocus = true
    }
    if (meta.tags) {
      for (const t of meta.tags) addUnique(item.tags, t)
    }
    if (meta.needs) {
      for (const n of meta.needs) addUnique(item.needs, n)
    }
    if (meta.retire !== undefined) item.retire = meta.retire
  }

  // 3. 继承默认分类与标签，整理输出形态
  const items = []
  for (const item of byPath.values()) {
    if (!item._hasExplicitFocus) {
      for (const def of item._runnerDefaults) {
        for (const f of def.focus) addUnique(item.focus, f)
      }
    }
    if (item.tags.length === 0) {
      for (const def of item._runnerDefaults) {
        for (const t of def.tags) addUnique(item.tags, t)
      }
    }
    if (item.needs.length === 0) {
      for (const def of item._runnerDefaults) {
        for (const n of def.needs) addUnique(item.needs, n)
      }
    }
    if (item.entries.length === 0) {
      notes.push(`${item.path}: 尚无集中运行入口，可直接按原命令运行或自行补充配置`)
    }
    items.push({
      path: item.path,
      name: item.name,
      focus: item.focus,
      tags: item.tags,
      needs: item.needs,
      retire: item.retire,
      entries: item.entries,
      sources: item.sources,
    })
  }
  items.push(...commandItems)

  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
  items.sort((a, b) => {
    if (a.path !== null && b.path !== null) return cmp(a.path, b.path)
    if (a.path !== null) return -1
    if (b.path !== null) return 1
    return cmp(a.name, b.name)
  })

  return { error: null, items, notes, config }
}

const DEFAULT_RELATED_RULES = {
  excludePrefixes: SKIP_DIR_PREFIXES,
  docExtensions: ['.md', '.markdown', '.txt'],
  docGuards: ['doc-index', 'repo-guard', 'doc-guard', 'codefact-check'],
  rules: [
    {
      id: 'shared-config-and-deps',
      reason: '依赖清单、锁文件、公共构建或类型配置变化',
      overrideSubtree: true,
      patterns: [
        'package.json',
        'package-lock.json',
        '.npmrc',
        'electron-builder.yml',
        'tsconfig.json',
        'tsconfig.*.json',
        'frontend/package.json',
        'frontend/package-lock.json',
        'frontend/tsconfig.json',
        'frontend/tsconfig.*.json',
        'frontend/electron.vite.config.ts',
        'frontend/postcss.config.js',
        'frontend/tailwind.config.js',
      ],
      runnersFromCollection: 'full',
      excludeRunners: ['doc-index', 'repo-guard', 'doc-guard', 'codefact-check'],
    },
    {
      id: 'global-styles',
      reason: '全局样式表变化',
      patterns: ['frontend/src/renderer/src/styles/**'],
      runners: ['frontend-typecheck', 'frontend-unit', 'frontend-templates', 'frontend-i18n', 'frontend-style', 'frontend-build'],
    },
    {
      id: 'frontend-shared',
      reason: '前端共享桥与契约变化',
      patterns: ['frontend/src/shared/**'],
      runners: [
        'frontend-typecheck',
        'frontend-unit',
        'frontend-templates',
        'frontend-i18n',
        'frontend-style',
        'backend-typecheck',
        'calibrate-s32-memory',
        'calibrate-s32-sqlite',
        'calibrate-s33',
        'calibrate-s34',
        'calibrate-s35',
        'calibrate-s36',
        'calibrate-s37',
        'calibrate-s38',
      ],
    },
    {
      id: 'frontend-general',
      reason: '前端源码、前端脚本、Vitest 或 Vite 配置变化',
      patterns: ['frontend/src/**', 'frontend/scripts/**', 'frontend/vitest.config.ts', 'frontend/vite.renderer.config.ts'],
      runners: ['frontend-typecheck', 'frontend-unit', 'frontend-templates', 'frontend-i18n', 'frontend-style'],
    },
    {
      id: 'domain-or-ports',
      reason: '领域类型或端口契约变化',
      patterns: ['src/domain/**', 'src/ports/**'],
      runners: [
        'backend-typecheck',
        'calibrate-s32-memory',
        'calibrate-s32-sqlite',
        'calibrate-s33',
        'calibrate-s34',
        'calibrate-s35',
        'calibrate-s36',
        'calibrate-s37',
        'calibrate-s38',
        'frontend-typecheck',
        'frontend-unit',
        'frontend-templates',
      ],
    },
    {
      id: 'backend-and-calibrate',
      reason: '领域、端口、适配器、应用层、校准入口或场景变化',
      patterns: [
        'src/adapters/**',
        'src/application/**',
        'scripts/s32-*.ts',
        'scripts/s33-*.ts',
        'scripts/s34-*.ts',
        'scripts/s35-*.ts',
        'scripts/s36-*.ts',
        'scripts/s37-*.ts',
        'scripts/s38-*.ts',
        'scripts/calibrate-harness.ts',
      ],
      runners: [
        'backend-typecheck',
        'calibrate-s32-memory',
        'calibrate-s32-sqlite',
        'calibrate-s33',
        'calibrate-s34',
        'calibrate-s35',
        'calibrate-s36',
        'calibrate-s37',
        'calibrate-s38',
      ],
    },
    {
      id: 'host-ipc',
      reason: '宿主 IPC 契约变化',
      patterns: ['src/host/ipc.ts'],
      runners: [
        'backend-typecheck',
        'frontend-typecheck',
        'selfcheck-plugins',
        'selfcheck-diagnostics',
        'calibrate-s32-memory',
        'calibrate-s32-sqlite',
        'calibrate-s33',
        'calibrate-s34',
        'calibrate-s35',
        'calibrate-s36',
        'calibrate-s37',
        'calibrate-s38',
        'frontend-unit',
        'frontend-templates',
      ],
    },
    {
      id: 'host-and-plugins',
      reason: '宿主、插件或宿主自检脚本变化',
      patterns: ['src/host/**', 'plugins/**', 'scripts/plugins-selfcheck.ts', 'scripts/diagnostics-selfcheck.ts'],
      runners: ['backend-typecheck', 'frontend-typecheck', 'selfcheck-plugins', 'selfcheck-diagnostics'],
    },
    {
      id: 'typecheck-wrapper',
      reason: '类型包装工具变化',
      patterns: ['ops/scripts/typecheck.mjs'],
      runners: ['governance-unit', 'backend-typecheck', 'frontend-typecheck'],
    },
    {
      id: 'testing-and-governance',
      reason: '测试发现、调度、结果、治理工具或测试配置变化',
      patterns: ['ops/testing/**', 'ops/testing.json', 'ops/scripts/**', 'ops/exemptions.json', '.githooks/**'],
      runners: ['governance-unit'],
    },
  ],
}

export function getChangedPaths(root, { stagedPaths = false } = {}) {
  const collectDiff = (extraArgs) => {
    const raw = execFileSync('git', ['-C', root, 'diff', '--name-status', '-M', '-z', ...extraArgs], {
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
    })
    const tokens = raw.split('\0')
    const out = []
    for (let i = 0; i < tokens.length; i++) {
      const status = tokens[i]
      if (!status) continue
      const first = tokens[++i]
      if (first) out.push(first)
      if (status.startsWith('R') || status.startsWith('C')) {
        const second = tokens[++i]
        if (second) out.push(second)
      }
    }
    return out
  }

  const paths = new Set(collectDiff(['--cached']))
  if (!stagedPaths) {
    for (const p of collectDiff([])) paths.add(p)
    const others = git(root, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean)
    for (const p of others) paths.add(p)
  }
  return [...paths].sort()
}

export function selectRelated(paths, config) {
  const rulesCfg = config.relatedRules ?? DEFAULT_RELATED_RULES
  const excludePrefixes = rulesCfg.excludePrefixes ?? SKIP_DIR_PREFIXES
  const docExts = rulesCfg.docExtensions ?? ['.md', '.markdown', '.txt']
  const docGuards = new Set(rulesCfg.docGuards ?? ['doc-index', 'repo-guard', 'doc-guard', 'codefact-check'])
  const runnersObj = config.runners ?? {}
  const fullCollection = (config.collections?.full ?? Object.keys(runnersObj)).filter(
    (id) => runnersObj[id] && !docGuards.has(id) && runnersObj[id].outcome !== 'diagnostic'
  )

  const compiled = (rulesCfg.rules ?? []).map((rule) => ({
    ...rule,
    regexes: (rule.patterns ?? []).map(globToRegExp),
    resolvedRunners: (
      rule.runnersFromCollection
        ? (config.collections?.[rule.runnersFromCollection] ?? []).filter(
            (id) => !(rule.excludeRunners ?? []).includes(id)
          )
        : (rule.runners ?? [])
    ).filter((id) => Boolean(runnersObj[id])),
  }))

  const selected = new Set()
  const reasons = []

  for (const path of paths) {
    if (excludePrefixes.some((pre) => path === pre.replace(/\/$/, '') || path.startsWith(pre))) {
      continue
    }
    if (docExts.some((ext) => path.toLowerCase().endsWith(ext))) {
      continue
    }
    const matchedRules = []
    for (const rule of compiled) {
      if (rule.regexes.some((re) => re.test(path))) {
        matchedRules.push(rule)
        if (rule.overrideSubtree) break
      }
    }
    if (matchedRules.length > 0) {
      const ruleRunners = new Set()
      for (const rule of matchedRules) {
        for (const id of rule.resolvedRunners) {
          selected.add(id)
          ruleRunners.add(id)
        }
      }
      reasons.push({
        path,
        reason: matchedRules.map((r) => r.reason).join('；'),
        targets: Object.keys(runnersObj).filter((id) => ruleRunners.has(id)),
      })
    } else {
      for (const id of fullCollection) selected.add(id)
      reasons.push({
        path,
        reason: rulesCfg.fallbackReason ?? '未知非文档源码或配置变化，扩大到 full 程序检查',
        targets: fullCollection,
      })
    }
  }

  const targets = Object.keys(runnersObj).filter((id) => selected.has(id))
  return {
    sourcePaths: [...paths],
    targets,
    reasons,
  }
}

export function checkRunnableTarget(runner, id, root) {
  if (!runner || typeof runner !== 'object') return `${id}: 未知或无效运行器配置`
  const cwdRel = runner.cwd ?? '.'
  if (cwdRel !== '.' && !validPath(cwdRel)) return `${id}: 工作目录配置无效（${cwdRel}）`
  const cwdAbs = resolve(root, cwdRel)
  if (!existsSync(cwdAbs) || !statSync(cwdAbs).isDirectory()) {
    return `${id}: 工作目录不存在（${cwdRel}）`
  }
  if (!Array.isArray(runner.command) || runner.command.length === 0 || runner.command.some((a) => !clean(a))) {
    return `${id}: command 必须是非空字符串数组`
  }
  const timeout = runner.timeoutMs ?? 60000
  if (!Number.isInteger(timeout) || timeout < 100 || timeout > 900000) {
    return `${id}: timeoutMs 不在有效范围`
  }
  const cwdPrefix = cwdRel === '.' ? '' : `${cwdRel}/`
  for (const arg of extractCommandEntrypoints(runner.command)) {
    if (!SCRIPT_ARG_RE.test(arg) && !arg.includes('/')) continue
    const candidate = posix.normalize(cwdPrefix ? posix.join(cwdRel, arg) : arg)
    if (!existsSync(resolve(root, candidate))) {
      return `${id}: 目标脚本或文件不存在（${candidate}）`
    }
  }
  return null
}
