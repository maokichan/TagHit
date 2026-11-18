/**
 * opsconfig —— 看台共享装载器（契约块解析 + 定义存储读取；治理脚本换芯的唯一配置入口）
 *
 * ── 机制 ──
 * 脚本头注内一块 ops-contract 注释（开标记 = 斜杠星号 + 「 ops-contract:」，闭标记 = 星号斜杠，
 * 两标记字面量均不写入本注释以免截断）自声明契约：
 * name / family / purpose / invoke / modes 为档面事实，params 区声明参数**默认值**——
 * 默认值只住契约块（单一真理），代码经 loadConfig 取值、体内不留常量，默认与代码的漂移
 * 在构造上不可能。本装载器解析脚本自家契约块，读 ops/console.json：params.<name> 覆写
 * （**整值替换**，不做深合并——覆写即整值，口径明确；未声明键被忽略，由看台 check 报出）、
 * exemptions 按契约 name 过滤取用（取代旧 ops/exemptions.json 单点）。
 * 守卫独立直跑与经看台执行读到同一份配置——npm run ci、钩子直调不断。
 * 存储缺失或损坏时回退纯默认值并静默（守卫不因看台而死）；存储问题由看台 check 报出。
 *
 * ── 契约块文法 ──
 * 顶层行 `key: value`（value 尝试 JSON.parse，失败按原文保留）；`params:` 空值开参数区，
 * 参数行 `key = value —— 说明`（说明可省；value 括号不配平时续行累积到配平，说明取最后一个
 * `——` 之后段）。字符串值内不要出现不成对的 ASCII 括号——配平计数不识别字符串字面量，
 * 本仓参数（数字/布尔/路径表/扩展名表）无此形态。解析为纯文本抽取，脚本不被 import 不被执行。
 * 运行环境：零依赖 Node ESM（node >= 20）。
 */

import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const OPS_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const REPO_ROOT = resolve(OPS_ROOT, '..')
export const STORE_PATH = join(OPS_ROOT, 'console.json')

const CONTRACT_RE = /\/\* ops-contract:\r?\n([\s\S]*?)\*\//

const tryJson = (s) => {
  try {
    const v = JSON.parse(s)
    return v !== null && typeof v === 'object' ? v : v === null ? undefined : v
  } catch {
    return undefined
  }
}

/** 括号配平计数（不识别字符串字面量，口径见头注） */
const balanced = (s) => {
  let n = 0
  for (const c of s) {
    if (c === '{' || c === '[' || c === '(') n++
    else if (c === '}' || c === ']' || c === ')') n--
  }
  return n === 0
}

/**
 * 解析契约块文本。返回 { name, family, purpose, invoke, modes, …, params: { key: {value, desc} } }；
 * 无块返回 null。
 */
export const parseContract = (text) => {
  const m = text.match(CONTRACT_RE)
  if (!m) return null
  const contract = {}
  const params = {}
  let inParams = false
  let cur = null // { key, buf }
  const flush = () => {
    if (!cur) return
    const { key, buf } = cur
    cur = null
    let body = buf
    let desc = ''
    const di = buf.lastIndexOf('——')
    if (di !== -1) {
      const cand = buf.slice(0, di).trim()
      if (tryJson(cand) !== undefined || /^[\s}\])]*$/.test(cand)) {
        body = cand
        desc = buf.slice(di + 2).trim()
      }
    }
    const v = tryJson(body)
    params[key] = { value: v === undefined ? body.trim() : v, desc }
  }
  for (const rawLine of m[1].split(/\r?\n/)) {
    const line = rawLine.replace(/\s+$/, '')
    if (cur !== null) {
      cur.buf += '\n' + line.trim()
      if (balanced(cur.buf)) flush()
      continue
    }
    if (line.trim() === '') continue
    const top = line.match(/^([A-Za-z][\w-]*):\s?(.*)$/)
    if (top) {
      inParams = top[1] === 'params' && top[2].trim() === ''
      if (inParams) continue
      const v = tryJson(top[2])
      contract[top[1]] = v === undefined ? top[2].trim() : v
      continue
    }
    const p = line.match(/^\s+([\w-]+)\s*=\s?(.*)$/)
    if (p && inParams) {
      cur = { key: p[1], buf: p[2].trim() }
      if (balanced(cur.buf)) flush()
    }
  }
  flush()
  contract.params = params
  return contract
}

/** 读定义存储；缺失/损坏返回 null（守卫回退纯默认值，看台 check 负责报问题）。 */
export const readStore = () => {
  try {
    return JSON.parse(readFileSync(STORE_PATH, 'utf8'))
  } catch {
    return null
  }
}

/**
 * 脚本配置装载入口。传入 import.meta.url；返回 { contract, params, exemptions }：
 * params = 契约默认值合并存储覆写后的**生效值**（plain value，直接可用）；
 * exemptions = 存储豁免条目中 guards 含本脚本 name 的 path 数组。
 */
export const loadConfig = (metaUrl) => {
  const selfPath = fileURLToPath(metaUrl)
  const contract = parseContract(readFileSync(selfPath, 'utf8'))
  if (!contract || !contract.name) throw new Error(`opsconfig：脚本未立契或缺 name —— ${selfPath}`)
  const store = readStore()
  const overrides = (store && store.params && store.params[contract.name]) || {}
  const defs =
    contract.params && typeof contract.params === 'object' && !Array.isArray(contract.params)
      ? contract.params
      : {}
  const params = {}
  for (const [k, def] of Object.entries(defs)) {
    params[k] = Object.prototype.hasOwnProperty.call(overrides, k) ? overrides[k] : def.value
  }
  const exemptions = ((store && store.exemptions) || [])
    .filter((e) => Array.isArray(e.guards) && e.guards.includes(contract.name))
    .map((e) => e.path)
  return { contract, params, exemptions }
}
