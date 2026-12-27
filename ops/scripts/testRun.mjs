/**
 * 测试调度器：支持单项执行（透传原生参数）、集合执行与变更相关选择执行（related）。
 */
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import {
  snapshot,
  loadConfig,
  getChangedPaths,
  selectRelated,
  checkRunnableTarget,
  git,
} from '../testing/registry.mjs'
import { assess } from '../testing/outcomes.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

function killTree(child) {
  if (!child || child.pid == null || child.exitCode !== null || child.signalCode !== null) return null
  try {
    if (process.platform === 'win32') {
      const res = spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'pipe',
        encoding: 'utf8',
      })
      if (!res.error && res.status === 0) return null
      try {
        child.kill('SIGKILL')
        return null
      } catch (killErr) {
        return res.error?.message || res.stderr?.trim() || (killErr instanceof Error ? killErr.message : String(killErr))
      }
    }
    child.kill('SIGTERM')
    return null
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

async function execute(runner, root, reportPath, args, hooks = {}) {
  const command = [...runner.command, ...args]
  if (runner.protocol === 'vitest') {
    if (!args.some((a) => a === '--reporter' || a.startsWith('--reporter='))) {
      command.push('--reporter=json', `--outputFile=${reportPath}`)
    }
  }
  const exe = command.shift() === 'node' ? process.execPath : runner.command[0]
  const timeoutMs = runner.timeoutMs ?? 60000

  return await new Promise((done) => {
    let child
    let timer
    let killTimer
    let settled = false
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let cancelledSignal = hooks.getCancelledSignal?.() ?? null
    let cleanupError = null

    const finish = (value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      clearTimeout(killTimer)
      hooks.registerAbort?.(null)
      done({ stdout, stderr, timedOut, cancelledSignal, cleanupError, ...value })
    }

    const abort = (sig) => {
      if (settled || cancelledSignal) return
      cancelledSignal = sig
      const err = killTree(child)
      if (err) cleanupError = err
      if (!child || child.exitCode !== null || child.signalCode !== null) {
        finish({ code: null, error: `收到取消信号 ${sig}` })
        return
      }
      killTimer = setTimeout(
        () => finish({ code: null, error: cleanupError || `收到取消信号 ${sig}，子进程清理超时` }),
        3000
      )
      killTimer.unref()
    }

    hooks.registerAbort?.(abort)
    if (cancelledSignal) {
      finish({ code: null, error: `收到取消信号 ${cancelledSignal}` })
      return
    }

    try {
      child = spawn(exe, command, {
        cwd: resolve(root, runner.cwd ?? '.'),
        env: { ...process.env, ...runner.env },
        windowsHide: true,
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      child.stdout.on('data', (data) => {
        stdout += data
        if (!hooks.quietStdout) process.stdout.write(data)
      })
      child.stderr.on('data', (data) => {
        stderr += data
        if (!hooks.quietStdout) process.stderr.write(data)
      })
      child.on('error', (error) => finish({ code: null, error: error.message }))
      child.on('close', (code) => {
        if (cancelledSignal) finish({ code: null, error: `收到取消信号 ${cancelledSignal}` })
        else finish({ code })
      })
      timer = setTimeout(() => {
        timedOut = true
        const err = killTree(child)
        if (err) cleanupError = err
        if (!child || child.exitCode !== null || child.signalCode !== null) {
          finish({ code: null, error: cleanupError || '执行超时' })
          return
        }
        killTimer = setTimeout(
          () => finish({ code: null, error: cleanupError || '超时后的进程清理未正常结束' }),
          3000
        )
        killTimer.unref()
      }, timeoutMs)
    } catch (error) {
      finish({ code: null, error: error instanceof Error ? error.message : String(error) })
    }
  })
}

export function summarizeExitCode(results, cancelledSignal = null) {
  if (cancelledSignal || results.some((r) => r.status === 'interrupted')) return 130
  if (results.some((r) => r.status === 'environment-error')) return 2
  if (results.some((r) => r.status === 'failed')) return 1
  return 0
}

function parseCli(argv) {
  const [request = 'quick', ...rest] = argv
  if (request === 'related') {
    let stagedPaths = false
    let dryRun = false
    let json = false
    const invalid = []
    for (const token of rest) {
      if (token === '--staged-paths') stagedPaths = true
      else if (token === '--dry-run') dryRun = true
      else if (token === '--json') json = true
      else invalid.push(token)
    }
    return { request, stagedPaths, dryRun, json, args: [], invalid }
  }
  const args = rest[0] === '--' ? rest.slice(1) : rest
  return { request, stagedPaths: false, dryRun: false, json: false, args, invalid: [] }
}

export async function runRequested(
  request,
  { root = ROOT, args = [], stagedPaths = false, dryRun = false, json = false } = {}
) {
  if (!Array.isArray(args) || args.some((arg) => typeof arg !== 'string')) {
    console.error('参数列表无效。')
    return 2
  }
  const cleanArgs = args[0] === '--' ? args.slice(1) : args

  const view = snapshot(root)
  const { error: configError, config } = loadConfig(view)
  if (configError) {
    console.error(configError)
    return 2
  }

  const collections = config.collections ?? {}
  let selection = null
  let ids = null

  if (request === 'related') {
    if (cleanArgs.length > 0) {
      console.error('related 集合不接受原生过滤参数。')
      return 2
    }
    let changed
    try {
      changed = getChangedPaths(root, { stagedPaths })
    } catch (err) {
      console.error(`获取变更路径失败：${err.message}`)
      return 2
    }
    selection = selectRelated(changed, config)
    ids = selection.targets

    if (dryRun) {
      const payload = { snapshot: 'workspace', stagedPaths, mode: 'dry-run', selection }
      if (json) {
        console.log(JSON.stringify(payload, null, 2))
      } else {
        console.log(`related 预演（来源：${stagedPaths ? 'staged-paths' : 'workspace-union'}，共 ${changed.length} 个变更路径）`)
        if (!ids.length) {
          console.log('无相关检查')
        } else {
          for (const item of selection.reasons) {
            console.log(`  ${item.path} -> ${item.targets.join(', ')}（${item.reason}）`)
          }
          console.log(`待执行目标（去重）：${ids.join(', ')}`)
        }
      }
      return 0
    }

    if (!ids.length) {
      const payload = {
        runId: null,
        request: 'related',
        snapshot: 'workspace',
        stagedPaths,
        selection,
        summary: {
          totalRunners: 0,
          executedRunners: 0,
          passedRunners: 0,
          completedRunners: 0,
          diagnosticRunners: 0,
          failedRunners: 0,
          environmentErrorRunners: 0,
          interruptedRunners: 0,
          skippedCases: 0,
          unverifiedRunners: [],
        },
        results: [],
        message: '无相关检查',
      }
      if (json) console.log(JSON.stringify(payload, null, 2))
      else console.log('无相关检查')
      return 0
    }
  } else {
    const isCollection = Object.hasOwn(collections, request)
    if (isCollection && cleanArgs.length > 0) {
      console.error(`${request} 集合不接受原生过滤参数；请指定单个 runner-id 后传入过滤参数。`)
      return 2
    }
    ids = isCollection ? collections[request] : [request]
    if (!Array.isArray(ids) || !ids.length) {
      console.error(`未知或空的运行目标：${request}`)
      return 2
    }
    const unknown = ids.filter((id) => !config.runners[id])
    if (unknown.length > 0) {
      console.error(`未知运行目标：${unknown.join(', ')}`)
      return 2
    }
  }

  const runId = `${Date.now()}-${randomUUID().slice(0, 8)}`
  const directory = resolve(root, 'logs/testing', runId)
  mkdirSync(directory, { recursive: true })
  const results = []
  const writeEvent = (lvl, scope, msg) =>
    appendFileSync(resolve(directory, 'runner.jsonl'), `${JSON.stringify({ t: Date.now(), lvl, scope, msg })}\n`)

  let cancelledSignal = null
  let activeAbort = null
  const onSignal = (sig) => {
    if (!cancelledSignal) cancelledSignal = sig
    activeAbort?.(sig)
  }
  process.on('SIGINT', onSignal)
  process.on('SIGTERM', onSignal)

  try {
    for (const id of ids) {
      if (cancelledSignal) break
      const runner = config.runners[id]
      const start = Date.now()
      const targetProblem = checkRunnableTarget(runner, id, root)
      if (targetProblem) {
        const result = {
          id,
          outcome: runner.outcome ?? 'assertion',
          command: [...(runner.command ?? []), ...cleanArgs],
          cwd: runner.cwd ?? '.',
          filtered: cleanArgs.length > 0,
          tests: null,
          skipped: 0,
          rawExitCode: null,
          status: 'environment-error',
          detail: targetProblem,
          durationMs: Date.now() - start,
          code: null,
          knownIssues: runner.knownIssues ?? [],
        }
        results.push(result)
        writeEvent('error', `test:${id}`, JSON.stringify(result))
        continue
      }

      const frameworkPath = resolve(directory, `${id}.framework.json`)
      writeEvent('info', `test:${id}`, '开始执行')
      const execution = await execute(runner, root, frameworkPath, cleanArgs, {
        getCancelledSignal: () => cancelledSignal,
        registerAbort: (fn) => {
          activeAbort = fn
        },
        quietStdout: json,
      })

      let framework
      let reportError = null
      if (runner.protocol === 'vitest') {
        try {
          framework = JSON.parse(readFileSync(frameworkPath, 'utf8'))
        } catch (err) {
          framework = undefined
          reportError = err.code === 'ENOENT' ? null : err.message
        }
      }

      const assessed = assess(runner, execution, framework, reportError)
      const executedFiles =
        runner.protocol === 'vitest' && Array.isArray(framework?.testResults)
          ? framework.testResults.map((entry) => relative(root, entry.name).replaceAll('\\', '/'))
          : undefined

      const result = {
        id,
        outcome: runner.outcome ?? 'assertion',
        command: [...runner.command, ...cleanArgs],
        cwd: runner.cwd ?? '.',
        filtered: cleanArgs.length > 0,
        ...(cleanArgs.length > 0 ? { scopeNote: '已传入原生过滤参数，不代表完整范围' } : {}),
        ...(executedFiles ? { executedFiles } : {}),
        ...assessed,
        durationMs: Date.now() - start,
        code: execution.code,
        knownIssues: runner.knownIssues ?? [],
      }
      results.push(result)
      writeFileSync(resolve(directory, `${id}.stdout.log`), execution.stdout)
      writeFileSync(resolve(directory, `${id}.stderr.log`), execution.stderr)
      writeEvent(
        ['passed', 'completed', 'diagnostic-complete'].includes(result.status) ? 'info' : 'error',
        `test:${id}`,
        JSON.stringify(result)
      )
      if (cancelledSignal || execution.cancelledSignal) break
    }
  } finally {
    process.off('SIGINT', onSignal)
    process.off('SIGTERM', onSignal)
  }

  let head = null
  try {
    head = git(root, ['rev-parse', 'HEAD']).trim()
  } catch {
    head = null
  }

  const executedSet = new Set(results.map((r) => r.id))
  const notRun = ids.filter((id) => !executedSet.has(id))
  const unverifiedRunners = [
    ...results
      .filter((item) => !['passed', 'completed', 'diagnostic-complete'].includes(item.status))
      .map((item) => item.id),
    ...notRun,
  ]
  const summary = {
    totalRunners: ids.length,
    executedRunners: results.length,
    passedRunners: results.filter((r) => r.status === 'passed').length,
    completedRunners: results.filter((r) => r.status === 'completed').length,
    diagnosticRunners: results.filter((r) => r.status === 'diagnostic-complete').length,
    failedRunners: results.filter((r) => r.status === 'failed').length,
    environmentErrorRunners: results.filter((r) => r.status === 'environment-error').length,
    interruptedRunners: results.filter((r) => r.status === 'interrupted').length,
    skippedCases: results.reduce((sum, r) => sum + (r.skipped ?? 0), 0),
    unverifiedRunners,
  }
  const cancelledInfo = cancelledSignal
    ? {
        signal: cancelledSignal,
        stoppedAt: results.at(-1)?.id ?? null,
        notRun,
      }
    : null
  if (cancelledInfo) {
    writeEvent('warn', `collection:${request}`, JSON.stringify(cancelledInfo))
  }

  const report = {
    runId,
    request,
    snapshot: 'workspace',
    ...(request === 'related' ? { stagedPaths, selection } : {}),
    head,
    runtime: { versions: process.versions, platform: process.platform, arch: process.arch },
    env: { TAGHIT_DB: process.env.TAGHIT_DB ?? null },
    summary,
    ...(cancelledInfo ? { cancelled: cancelledInfo } : {}),
    results,
  }
  writeFileSync(resolve(directory, 'result.json'), `${JSON.stringify(report, null, 2)}\n`)

  if (json) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    console.log(`测试执行报告：${relative(root, resolve(directory, 'result.json')).replaceAll('\\', '/')}`)
    for (const result of results) {
      const branchInfo = result.branches?.length ? ` [${result.branches.join('+')}]` : ''
      const filterInfo = result.filtered ? ' [已过滤]' : ''
      console.log(
        `${result.id}${branchInfo}${filterInfo}: ${result.status}` +
          `${result.skipped ? `（${result.skipped} 项跳过）` : ''}` +
          `${result.detail ? `；${result.detail}` : ''}`
      )
    }
    if (cancelledInfo) {
      console.error(
        `已收到取消信号 ${cancelledInfo.signal} 并终止集合执行；未执行运行器：${
          cancelledInfo.notRun.length ? cancelledInfo.notRun.join(', ') : '无'
        }`
      )
    }
  }

  return summarizeExitCode(results, cancelledSignal)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const parsed = parseCli(process.argv.slice(2))
  if (parsed.invalid.length > 0) {
    console.error(`related 不接受未知参数：${parsed.invalid.join(' ')}`)
    process.exit(2)
  }
  process.exit(
    await runRequested(parsed.request, {
      args: parsed.args,
      stagedPaths: parsed.stagedPaths,
      dryRun: parsed.dryRun,
      json: parsed.json,
    })
  )
}
