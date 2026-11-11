/* ops-contract:
name: console
family: console
purpose: 治理看台（脚本档 / 编排链 / 参数 / 豁免的显式管理面：CLI + 静态 WebUI）
invoke: node ops/console.mjs ls|show|chains|run|exec|check|ui
modes: ["ls=注册表", "show=脚本档", "chains=链清单", "run=链执行", "exec=单脚本直跑", "check=存储健康", "ui=WebUI 伺服"]
fixed: 定义住 ops/console.json（版本化）；运行态住 ops/.console-state.json（gitignored，只记事实）；扫描为文本抽取，脚本不被 import 不被执行
params:
*/

/**
 * console —— 治理看台引擎
 *
 * ── 机制 ──
 * 扫描仓库文本源（.mjs/.ts/.js/.cjs/.sh/.ps1，trash/ 除外）抽取头注 ops-contract 契约块成
 * 注册表：立契脚本可编排、可配参、可豁免；未立契脚本可见（观测态，不拦不挡）。
 * 定义（链 / 参数覆写 / 豁免）单点住 ops/console.json（版本化、提交可审计）；运行态（上次
 * 退出码 / 耗时 / 时刻）住 ops/.console-state.json（gitignored，只记事实，不写叙事）。
 * 链执行 = set -e 语义：步失败即停（soft 链除外，失败不断链、退出码仍如实非零）。
 * 步两种落法：script = 已立契脚本（按扩展名构建命令）；cmd = 原始命令（经启动器胶水跑）。
 * WebUI（ui 子命令）= node:http 伺服 ops/console.html 静态页 + /api/* JSON 端点，
 * 只绑 127.0.0.1，无鉴权（开发者自用机）。
 * ── CLI ──
 * ls [--json]            注册表（含未立契清单）
 * show <name> [--json]   脚本档：契约 + 生效参数（默认 vs 覆写）+ 上次运行
 * chains [--json]        链清单
 * run <chain>            编排执行（记录运行态）
 * exec <script> [args…]  单脚本直跑（透传参数，记录运行态）
 * check                  存储健康：链引用已立契 / 覆写键已声明 / 类型匹配 / 豁免路径存在
 * ui [--port 7817]       伺服 WebUI
 * 运行环境：零依赖 Node ESM（node >= 20）；执行原语复用 ops/launcher.mjs。
 */
import { execSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { OPS_ROOT, REPO_ROOT, STORE_PATH, readStore, parseContract } from './lib/opsconfig.mjs'
import { runCmd, pickPort } from './launcher.mjs'

const STATE_PATH = join(OPS_ROOT, '.console-state.json')
const SCRIPT_EXT = /\.(mjs|ts|js|cjs|sh|ps1)$/

/* ── 注册表：扫描 + 抽契 ── */

const listScriptFiles = () =>
  execSync('git ls-files --cached --others --exclude-standard', { cwd: REPO_ROOT, encoding: 'utf8' })
    .split('\n')
    .map((p) => p.trim())
    .filter((p) => p !== '' && SCRIPT_EXT.test(p) && !p.startsWith('trash/'))

const scanRepo = () => {
  const scripts = new Map()
  const unregistered = []
  const dupes = []
  for (const p of listScriptFiles()) {
    let contract = null
    try {
      contract = parseContract(readFileSync(join(REPO_ROOT, p), 'utf8'))
    } catch {
      contract = null
    }
    if (!contract || !contract.name) {
      unregistered.push(p)
      continue
    }
    if (scripts.has(contract.name)) {
      dupes.push(`${contract.name}：${scripts.get(contract.name).path} 与 ${p}`)
      continue
    }
    scripts.set(contract.name, {
      name: contract.name,
      family: contract.family ?? '?',
      purpose: contract.purpose ?? '',
      invoke: contract.invoke ?? '',
      modes: Array.isArray(contract.modes) ? contract.modes : [],
      path: p,
      params: contract.params && typeof contract.params === 'object' ? contract.params : {},
    })
  }
  return { scripts, unregistered, dupes }
}

/* ── 运行态（只记事实；gitignored） ── */

const readState = () => {
  try {
    const s = JSON.parse(readFileSync(STATE_PATH, 'utf8'))
    return { scripts: s.scripts ?? {}, chains: s.chains ?? {} }
  } catch {
    return { scripts: {}, chains: {} }
  }
}
const writeState = (s) => writeFileSync(STATE_PATH, JSON.stringify(s, null, 2) + '\n')

const record = (kind, id, entry) => {
  const s = readState()
  s[kind][id] = { ...(s[kind][id] ?? {}), ...entry, lastAt: new Date().toISOString() }
  writeState(s)
}

/* ── 执行 ── */

const buildCmd = (entry, args) => {
  const a = args.join(' ')
  const tail = a ? ' ' + a : ''
  if (/\.(mjs|cjs|js|ts)$/.test(entry.path)) return `node ${entry.path}${tail}`
  if (entry.path.endsWith('.sh')) return `sh ${entry.path}${tail}`
  if (entry.path.endsWith('.ps1')) return `powershell -NoProfile -File ${entry.path}${tail}`
  return `${entry.path}${tail}`
}

/** 单步执行。collect = 捕获输出（WebUI 面）；缺省 inherit（CLI 面实时透传）。 */
const runStep = async (step, collect) => {
  const t0 = Date.now()
  let label = step.script ?? step.cmd
  let cmdline = null
  if (step.cmd) {
    cmdline = step.cmd
  } else if (step.script) {
    const entry = scanRepo().scripts.get(step.script)
    if (!entry) return { name: label, code: 1, ms: 0, output: `看台：链步引用未立契脚本 —— ${step.script}\n` }
    cmdline = buildCmd(entry, step.args ?? [])
  } else {
    return { name: '(空步)', code: 1, ms: 0, output: '看台：链步缺 script/cmd\n' }
  }
  const r = await runCmd(cmdline, { collect, cwd: REPO_ROOT })
  const code = collect ? r.code : r
  const output = collect ? r.output : ''
  return { name: label, cmdline, code, ms: Date.now() - t0, output }
}

/** 链执行。返回 { id, code, ms, steps }；hard 链步失败即停（记 skipped）。 */
export const runChain = async (id, collect = false) => {
  const store = readStore()
  const def = store && store.chains && store.chains[id]
  if (!def) return { id, code: 2, ms: 0, steps: [], error: `未知链 —— ${id}` }
  const t0 = Date.now()
  const steps = []
  let code = 0
  for (const step of def.steps ?? []) {
    const r = await runStep(step, collect)
    steps.push(r)
    if (r.code !== 0) {
      code = r.code
      if (!def.soft) break
    }
  }
  const ms = Date.now() - t0
  record('chains', id, { lastCode: code, lastMs: ms })
  return { id, code, ms, steps, soft: !!def.soft, desc: def.desc ?? '' }
}

/** 单脚本直跑。 */
export const execScript = async (name, args = [], collect = false) => {
  const entry = scanRepo().scripts.get(name)
  if (!entry) return { name, code: 2, ms: 0, output: `看台：未立契脚本 —— ${name}\n` }
  const r = await runStep({ script: name, args }, collect)
  record('scripts', name, { lastCode: r.code, lastMs: r.ms })
  return r
}

/* ── 存储健康 ── */

export const checkStore = () => {
  const errors = []
  const warns = []
  const store = readStore()
  if (!store) {
    errors.push(`定义存储不可读 —— ${STORE_PATH}`)
    return { errors, warns }
  }
  const { scripts, dupes } = scanRepo()
  for (const d of dupes) errors.push(`契约名重复 —— ${d}`)
  for (const [id, def] of Object.entries(store.chains ?? {})) {
    if (!Array.isArray(def.steps) || def.steps.length === 0) errors.push(`链 ${id}：steps 为空`)
    for (const step of def.steps ?? []) {
      if (step.script && !scripts.has(step.script)) errors.push(`链 ${id}：引用未立契脚本 —— ${step.script}`)
      if (!step.script && !step.cmd) errors.push(`链 ${id}：存在缺 script/cmd 的步`)
    }
  }
  for (const [script, overrides] of Object.entries(store.params ?? {})) {
    const entry = scripts.get(script)
    if (!entry) {
      errors.push(`参数覆写指向未立契脚本 —— ${script}`)
      continue
    }
    for (const [k, v] of Object.entries(overrides ?? {})) {
      const def = entry.params[k]
      if (!def) {
        warns.push(`${script}.${k}：契约未声明此参数键（守卫将忽略）`)
        continue
      }
      const dt = Array.isArray(def.value) ? 'array' : typeof def.value
      const vt = Array.isArray(v) ? 'array' : typeof v
      if (dt !== vt) warns.push(`${script}.${k}：类型与默认值不符（默认 ${dt}，覆写 ${vt}）`)
    }
  }
  for (const e of store.exemptions ?? []) {
    const p = join(REPO_ROOT, e.path ?? '')
    try {
      execSync(`git ls-files --error-unmatch "${e.path}"`, { cwd: REPO_ROOT, stdio: ['ignore', 'ignore', 'ignore'] })
    } catch {
      try {
        statDir(p)
      } catch {
        warns.push(`豁免路径在仓库中不存在（可清理） —— ${e.path}`)
      }
    }
  }
  return { errors, warns }
}

import { existsSync, statSync } from 'node:fs'
const statDir = (p) => statSync(p).isDirectory()

/* ── 输出助手 ── */

const isTTY = process.stdout.isTTY
const paint = (s, c) => (isTTY ? `\x1b[${c}m${s}\x1b[0m` : s)
const red = (s) => paint(s, '31')
const green = (s) => paint(s, '32')
const yellow = (s) => paint(s, '33')
const dim = (s) => paint(s, '2')
const shortMs = (ms) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`)

const overridesOf = (name) => (readStore()?.params?.[name] ?? null)

/* ── CLI 动词 ── */

const cmdLs = (json) => {
  const { scripts, unregistered, dupes } = scanRepo()
  const state = readState()
  if (json) {
    console.log(
      JSON.stringify(
        {
          scripts: [...scripts.values()].map((e) => ({ ...e, overrides: overridesOf(e.name), lastRun: state.scripts[e.name] ?? null })),
          unregistered,
          dupes,
        },
        null,
        2
      )
    )
    return 0
  }
  console.log('看台注册表（立契脚本）\n')
  for (const e of scripts.values()) {
    const ov = overridesOf(e.name)
    const last = state.scripts[e.name]
    const mark = last ? (last.lastCode === 0 ? green('✓') : red('✗')) : dim('·')
    console.log(
      `${mark} ${e.name.padEnd(10)} ${e.family.padEnd(9)} ${dim(e.path)}${
        ov ? yellow(`  覆写×${Object.keys(ov).length}`) : ''
      }${last ? dim(`  上次 ${last.lastCode === 0 ? '过' : `败(${last.lastCode})`} ${shortMs(last.lastMs)}`) : ''}`
    )
    console.log(`  ${dim(e.purpose)}`)
  }
  if (unregistered.length) {
    const shown = unregistered.slice(0, 12)
    const more = unregistered.length > shown.length ? `  ……其余 ${unregistered.length - shown.length} 个（--json 全量）` : ''
    console.log(`\n${dim(`未立契（可见可跑不受管）：${unregistered.length} 个 ——`)}`)
    console.log(dim('  ' + shown.join('  ') + more))
  }
  if (dupes.length) {
    console.log(`\n${red('契约名重复：')}`)
    for (const d of dupes) console.log(red('  ' + d))
  }
  return dupes.length ? 1 : 0
}

const cmdShow = (name, json) => {
  const { scripts } = scanRepo()
  const e = scripts.get(name)
  if (!e) {
    console.error(red(`看台：未立契脚本 —— ${name}`))
    return 1
  }
  const ov = overridesOf(name) ?? {}
  const state = readState().scripts[name] ?? null
  if (json) {
    const effective = {}
    for (const [k, def] of Object.entries(e.params)) {
      effective[k] = { default: def.value, desc: def.desc, override: Object.prototype.hasOwnProperty.call(ov, k) ? ov[k] : undefined }
    }
    console.log(JSON.stringify({ ...e, effective, lastRun: state }, null, 2))
    return 0
  }
  console.log(`${e.name}  [${e.family}]  ${dim(e.path)}`)
  console.log(`  ${e.purpose}`)
  console.log(`  ${dim('调用：')}${e.invoke}`)
  console.log(`  ${dim('模式：')}${e.modes.join('  ')}`)
  const keys = Object.keys(e.params)
  if (keys.length) {
    console.log(dim('  参数（默认值住契约块；覆写住 ops/console.json）：'))
    for (const k of keys) {
      const def = e.params[k]
      const hasOv = Object.prototype.hasOwnProperty.call(ov, k)
      const shown = hasOv ? `${JSON.stringify(def.value)} → ${JSON.stringify(ov[k])}` : JSON.stringify(def.value)
      console.log(`    ${hasOv ? yellow(k) : k} = ${shown}${def.desc ? dim(`  —— ${def.desc}`) : ''}`)
    }
  }
  console.log(`  ${dim('上次运行：')}${state ? `${state.lastCode === 0 ? green('过') : red(`败(${state.lastCode})`)} ${shortMs(state.lastMs)} @ ${state.lastAt}` : dim('无记录')}`)
  return 0
}

const cmdChains = (json) => {
  const store = readStore()
  const state = readState().chains
  const chains = store?.chains ?? {}
  if (json) {
    console.log(JSON.stringify({ chains, state }, null, 2))
    return 0
  }
  console.log('编排链（定义住 ops/console.json）\n')
  for (const [id, def] of Object.entries(chains)) {
    const last = state[id]
    const mark = last ? (last.lastCode === 0 ? green('✓') : red('✗')) : dim('·')
    console.log(`${mark} ${id}  ${dim(def.soft ? 'soft：失败不断链' : 'set -e：失败即停')}  ${dim(def.desc ?? '')}`)
    const steps = def.steps ?? []
    steps.forEach((s, i) => console.log(`    ${i + 1}. ${s.script ?? s.cmd}${s.args?.length ? ` ${s.args.join(' ')}` : ''}`))
    if (last) console.log(dim(`    上次 ${last.lastCode === 0 ? '过' : `败(${last.lastCode})`} ${shortMs(last.lastMs)}`))
  }
  return 0
}

const cmdRun = async (id) => {
  const def = readStore()?.chains?.[id]
  if (!def) {
    console.error(red(`看台：未知链 —— ${id}（chains 查清单）`))
    return 2
  }
  console.log(`== 链 ${id}：${def.desc ?? ''}（${def.soft ? 'soft' : 'set -e'}，${def.steps?.length ?? 0} 步） ==`)
  const t0 = Date.now()
  const r = await runChain(id, false)
  for (const [i, s] of r.steps.entries()) {
    const mark = s.code === 0 ? green('✓') : red('✗')
    console.log(`${mark} [${i + 1}/${def.steps.length}] ${s.name}（${shortMs(s.ms)}）${s.code !== 0 && !def.soft ? red('  —— 链在此停止') : ''}`)
  }
  if (r.code === 0) console.log(green(`链 ${id} 全过（${shortMs(Date.now() - t0)}）`))
  else console.error(red(`链 ${id} 失败（退出码 ${r.code}；${shortMs(Date.now() - t0)}）`))
  return r.code
}

const cmdExec = async (name, args) => {
  const r = await execScript(name, args, false)
  if (r.code === 0) console.log(green(`看台：${name} 过（${shortMs(r.ms)}）`))
  else console.error(red(`看台：${name} 败（退出码 ${r.code}；${shortMs(r.ms)}）`))
  return r.code
}

const cmdCheck = () => {
  const { errors, warns } = checkStore()
  for (const w of warns) console.log(yellow('△ ' + w))
  if (errors.length) {
    console.error(red('看台 check：定义存储有问题。\n'))
    for (const e of errors) console.error(`  ${e}`)
    return 1
  }
  console.log(green(`看台 check：存储健康（链/参数覆写/豁免全部对得上；警告 ${warns.length} 条）。`))
  return 0
}

/* ── WebUI：静态页 + JSON API（127.0.0.1，无鉴权，开发者自用） ── */

const readBody = (req) =>
  new Promise((resolveP) => {
    let b = ''
    req.on('data', (c) => (b += c))
    req.on('end', () => {
      try {
        resolveP(JSON.parse(b || '{}'))
      } catch {
        resolveP({})
      }
    })
  })
const sendJson = (res, code, obj) => {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(obj, null, 2))
}

const apiRoute = async (req, res, url) => {
  const p = url.pathname
  if (req.method === 'GET' && p === '/api/registry') {
    const { scripts, unregistered, dupes } = scanRepo()
    const state = readState()
    return sendJson(res, 200, {
      scripts: [...scripts.values()].map((e) => ({ ...e, overrides: overridesOf(e.name), lastRun: state.scripts[e.name] ?? null })),
      unregistered,
      dupes,
    })
  }
  if (req.method === 'GET' && p.startsWith('/api/script/')) {
    const name = decodeURIComponent(p.slice('/api/script/'.length))
    const { scripts } = scanRepo()
    const e = scripts.get(name)
    if (!e) return sendJson(res, 404, { error: `未立契脚本 ${name}` })
    const ov = overridesOf(name) ?? {}
    const effective = {}
    for (const [k, def] of Object.entries(e.params)) {
      effective[k] = {
        default: def.value,
        desc: def.desc,
        override: Object.prototype.hasOwnProperty.call(ov, k) ? ov[k] : undefined,
      }
    }
    return sendJson(res, 200, { ...e, effective, lastRun: readState().scripts[name] ?? null })
  }
  if (req.method === 'GET' && p === '/api/chains') return sendJson(res, 200, { chains: readStore()?.chains ?? {}, state: readState().chains })
  if (req.method === 'POST' && p === '/api/run/chain') {
    const { id } = await readBody(req)
    return sendJson(res, 200, await runChain(id, true))
  }
  if (req.method === 'POST' && p === '/api/run/script') {
    const { name, args } = await readBody(req)
    const r = await execScript(name, Array.isArray(args) ? args.map(String) : [], true)
    return sendJson(res, 200, r)
  }
  if (req.method === 'POST' && p === '/api/params') {
    const { script, key, value } = await readBody(req)
    const { scripts } = scanRepo()
    const e = scripts.get(script)
    if (!e) return sendJson(res, 400, { error: `未立契脚本 ${script}` })
    if (!e.params[key]) return sendJson(res, 400, { error: `${script}.${key}：契约未声明此键` })
    if (value !== null && typeof value !== typeof e.params[key].value && !(Array.isArray(value) && Array.isArray(e.params[key].value)))
      return sendJson(res, 400, { error: `${script}.${key}：类型不符（契约默认 ${typeof e.params[key].value}）` })
    const store = readStore()
    store.params ??= {}
    store.params[script] ??= {}
    if (value === null) delete store.params[script][key]
    else store.params[script][key] = value
    if (Object.keys(store.params[script]).length === 0) delete store.params[script]
    writeFileSync(STORE_PATH, JSON.stringify(store, null, 2) + '\n')
    return sendJson(res, 200, { ok: true, overrides: overridesOf(script) })
  }
  if (req.method === 'POST' && p === '/api/chain') {
    const { id, def } = await readBody(req)
    if (!id || !def || !Array.isArray(def.steps)) return sendJson(res, 400, { error: '缺 id 或 def.steps' })
    const store = readStore()
    store.chains ??= {}
    store.chains[id] = def
    writeFileSync(STORE_PATH, JSON.stringify(store, null, 2) + '\n')
    return sendJson(res, 200, { ok: true })
  }
  if (req.method === 'GET' && p === '/api/exemptions') return sendJson(res, 200, { exemptions: readStore()?.exemptions ?? [] })
  if (req.method === 'POST' && p === '/api/exemptions') {
    const { action, entry } = await readBody(req)
    const store = readStore()
    store.exemptions ??= []
    if (action === 'add') {
      if (!entry?.path || !Array.isArray(entry.guards) || !entry.reason) return sendJson(res, 400, { error: '豁免条目需 path + guards + reason' })
      store.exemptions.push(entry)
    } else if (action === 'remove') {
      store.exemptions = store.exemptions.filter((e) => e.path !== entry?.path)
    } else return sendJson(res, 400, { error: 'action 须为 add|remove' })
    writeFileSync(STORE_PATH, JSON.stringify(store, null, 2) + '\n')
    return sendJson(res, 200, { ok: true, exemptions: store.exemptions })
  }
  if (req.method === 'GET' && p === '/api/check') return sendJson(res, 200, checkStore())
  return sendJson(res, 404, { error: `未知端点 ${p}` })
}

const cmdUi = async (portArg) => {
  const port = await pickPort(Number(portArg) || 7817)
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(readFileSync(join(OPS_ROOT, 'console.html')))
      return
    }
    if (url.pathname.startsWith('/api/')) {
      try {
        await apiRoute(req, res, url)
      } catch (e) {
        sendJson(res, 500, { error: String(e && e.message ? e.message : e) })
      }
      return
    }
    res.writeHead(404)
    res.end()
  })
  server.listen(port, '127.0.0.1')
  console.log(`看台 WebUI：http://127.0.0.1:${port}（只绑 127.0.0.1；Ctrl-C 停）`)
}

/* ── CLI 分发 ── */
const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href
if (isMain) {
  const [verb, ...rest] = process.argv.slice(2)
  const json = rest.includes('--json')
  const pos = rest.filter((a) => !a.startsWith('--'))
  let code = 2
  if (verb === 'ls') code = cmdLs(json)
  else if (verb === 'show' && pos[0]) code = cmdShow(pos[0], json)
  else if (verb === 'chains') code = cmdChains(json)
  else if (verb === 'run' && pos[0]) code = await cmdRun(pos[0])
  else if (verb === 'exec' && pos[0]) code = await cmdExec(pos[0], pos.slice(1))
  else if (verb === 'check') code = cmdCheck()
  else if (verb === 'ui') await cmdUi(pos[0])
  else console.log('用法：node ops/console.mjs ls|show|chains|run|exec|check|ui [--json]')
  if (verb !== 'ui') process.exit(code)
}
