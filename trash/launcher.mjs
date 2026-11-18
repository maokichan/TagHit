/* ops-contract:
name: launcher
family: launcher
purpose: 执行胶水（进程监督与 spawn 细节；dev 一键；看台 cmd 步的执行底座）
describe: 在这台机器上把东西真正跑起来：Windows spawn 怪癖（npm.cmd 经 shell、树杀 taskkill、端口双栈探测）归它；dev 职能的长驻进程监督也住这里。
invoke: node ops/launcher.mjs dev
modes: ["dev=真机一键：bundle:host → vite dev → Electron"]
fixed: Windows spawn 怪癖（npm.cmd 经 shell、树杀 taskkill、端口双栈探测）归本脚本，看台复用其导出原语
params:
*/

/**
 * launcher —— 执行胶水（原 scripts/dev.mjs，随看台批次并入 ops/，行为不变）
 *
 * ── 职责 ──
 * dev 一键：bundle:host（一次性打包）→ 并行 dev:renderer（vite，端口自适应）+ start:host（Electron）。
 * 环境变量透传：TAGHIT_RENDERER_URL 缺省 http://localhost:<首选空闲端口>；TAGHIT_DB 缺省 build/taghit-dev.db。
 * 另导出供看台（ops/console.mjs）复用的执行原语：runCmd（命令执行，inherit 或捕获两种形态）、
 * portFree / pickPort（端口双栈探测与自增回退）。与看台的分工：看台管数据与编排，本脚本管
 * 「在这台机器上把东西真正跑起来」。
 * 运行环境：零依赖 Node ESM（node >= 20）。
 */
import { spawn, exec } from 'node:child_process'
import { createServer } from 'node:net'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { REPO_ROOT } from './lib/opsconfig.mjs'

// Windows 下直接 spawn npm.cmd 会 EINVAL（.cmd 需经 cmd.exe 包装），故统一走 shell。
const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm'

/** 端口在 127.0.0.1 与 ::1 上都空闲才算可用（vite localhost 双栈监听）。 */
export function portFree(port) {
  const probe = (host) =>
    new Promise((resolve) => {
      const srv = createServer()
      srv.once('error', () => resolve(false))
      srv.once('listening', () => srv.close(() => resolve(true)))
      srv.listen(port, host)
    })
  return Promise.all([probe('127.0.0.1'), probe('::1')]).then(([a, b]) => a && b)
}

/** 5173 起自增回退（上一场次的孤儿 vite 等占口时）。 */
export async function pickPort(start = 5173) {
  let port = start
  while (!(await portFree(port))) port++
  return port
}

/**
 * 命令执行原语（看台 cmd 步与体检的底座）。
 * collect = true → 捕获输出（WebUI 面用），resolve { code, output }；
 * 缺省 → stdio inherit（CLI 面用，实时透传），resolve 退出码。
 */
export function runCmd(cmd, opts = {}) {
  const cwd = opts.cwd ?? REPO_ROOT
  if (opts.collect) {
    return new Promise((resolveP) => {
      exec(cmd, { cwd, encoding: 'utf8', maxBuffer: 50e6, windowsHide: true, shell: true }, (err, stdout, stderr) => {
        resolveP({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, output: (stdout ?? '') + (stderr ?? '') })
      })
    })
  }
  return new Promise((resolveP) => {
    const child = spawn(cmd, { stdio: 'inherit', shell: true, windowsHide: true, cwd })
    child.on('exit', (code) => resolveP(code ?? 1))
    child.on('error', () => resolveP(1))
  })
}

/* ── dev 一键（原 scripts/dev.mjs 逻辑，行为不变） ── */

const children = new Set()
let shuttingDown = false

function run(args, opts = {}) {
  // raw: true = 直接执行命令（不经 npm run 包装——嵌套 npm 会吞掉传给 vite 的 --port）
  const cmd = opts.raw === true ? args.join(' ') : [npmCmd, ...args].join(' ')
  const child = spawn(cmd, {
    stdio: 'inherit',
    shell: true,
    windowsHide: true,
    ...opts,
  })
  children.add(child)
  child.on('exit', (code, signal) => {
    children.delete(child)
    console.log(`[dev] ${opts.raw === true ? args[1] : args.join(' ')} 退出（${signal ?? code}）`)
    if (shuttingDown) {
      if (children.size === 0) process.exit(0)
      return
    }
    // 任一子进程退出即收场：electron 关窗退出 → 停 vite；vite 挂掉 → 停 electron
    shuttingDown = true
    shutdown()
    // 兜底：进程树 5s 内未全部退出则强制收场
    setTimeout(() => process.exit(0), 5000).unref()
  })
  return child
}

/** 树杀：Windows 下 kill() 只终止 cmd.exe 包装层，vite/electron 孙进程会变孤儿（占端口/挂住终端）。 */
function killTree(child) {
  if (child.pid == null || child.exitCode !== null || child.signalCode !== null) return
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
  } else {
    child.kill('SIGTERM')
  }
}

function shutdown() {
  for (const c of children) killTree(c)
}

function dev() {
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
  const bundle = spawn([npmCmd, 'run', 'bundle:host'].join(' '), {
    stdio: 'inherit',
    shell: true,
    windowsHide: true,
  })
  bundle.on('exit', async (code) => {
    if (code !== 0) {
      console.error('[dev] bundle:host 失败，终止。')
      process.exit(code ?? 1)
    }
    const port = await pickPort()
    if (port !== 5173) console.log(`[dev] 5173 被占用，vite 回退到 ${port}`)
    // 直接拉 vite（不经 npm run：嵌套 npm 会吞 --port）；cwd=frontend 使 config 相对路径成立
    run(['node', 'node_modules/vite/bin/vite.js', '--config', 'vite.renderer.config.ts', '--port', String(port), '--strictPort'], {
      raw: true,
      cwd: 'frontend',
    })
    run(['run', 'start:host'], {
      env: {
        ...process.env,
        TAGHIT_RENDERER_URL: process.env.TAGHIT_RENDERER_URL ?? `http://localhost:${port}`,
        TAGHIT_DB: process.env.TAGHIT_DB ?? 'build/taghit-dev.db',
      },
    })
  })
}

/* ── CLI 分发：仅直接执行时生效（被看台 import 时不动作） ── */
const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href
if (isMain) {
  const cmd = process.argv[2]
  if (cmd === 'dev') dev()
  else {
    console.log('用法：node ops/launcher.mjs dev')
    process.exit(2)
  }
}
