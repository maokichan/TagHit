/* @test-asset
{"focus":["验证工具","工程约束"],"tags":["治理"],"name":"测试发现、分类、相关选择与结果语义自测"}
*/
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, rmSync, existsSync } from 'node:fs'
import { dirname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { discover, parseDeclaration, selectRelated, getChangedPaths } from './registry.mjs'
import { assess } from './outcomes.mjs'
import { runRequested } from '../scripts/testRun.mjs'
import { runGuard } from '../scripts/testGuard.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

function memoryView(config, files = {}) {
  const map = new Map(
    Object.entries({
      'ops/testing.json': JSON.stringify(config),
      ...files,
    })
  )
  return {
    files: new Set(map.keys()),
    read: (path) => {
      if (!map.has(path)) throw new Error(`missing ${path}`)
      return map.get(path)
    },
    has: (path) => map.has(path) || [...map.keys()].some((file) => file.startsWith(`${path}/`)),
  }
}

function baseConfig(patch = {}) {
  return {
    version: 1,
    discovery: { programRoots: ['scripts', 'ops/scripts'], exclude: [] },
    runners: {
      'frontend-unit': {
        command: ['node', 'node_modules/vitest/vitest.mjs', 'run'],
        cwd: 'frontend',
        timeoutMs: 10000,
        protocol: 'vitest',
        outcome: 'assertion',
        focus: ['产品行为'],
        tags: ['前端'],
      },
      'build-cmd': {
        command: ['node', '-e', 'process.exit(0)'],
        cwd: '.',
        timeoutMs: 10000,
        protocol: 'exit',
        outcome: 'assertion',
        focus: ['工程约束'],
      },
    },
    collections: { quick: ['frontend-unit'], full: ['frontend-unit', 'build-cmd'] },
    ...patch,
  }
}

const gitEnvKeys = [
  'GIT_INDEX_FILE',
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_PREFIX',
  'NODE_TEST_CONTEXT',
]

function withIsolatedRepo(prefix, fn) {
  const savedEnv = new Map(gitEnvKeys.map((k) => [k, process.env[k]]))
  for (const k of gitEnvKeys) delete process.env[k]
  const parent = resolve(ROOT, 'build/tmp-testing')
  mkdirSync(parent, { recursive: true })
  const dir = mkdtempSync(resolve(parent, prefix))
  const runGit = (...args) =>
    execFileSync('git', args, { cwd: dir, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  runGit('init', '-q')
  runGit('config', 'user.email', 'test@example.com')
  runGit('config', 'user.name', 'Test')
  return Promise.resolve()
    .then(() => fn({ dir, runGit }))
    .finally(() => {
      for (const [k, v] of savedEnv) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
      if (!dir.startsWith(`${parent}${sep}`)) throw new Error('拒绝清理夹具目录之外的路径')
      rmSync(dir, { recursive: true, force: true })
    })
}

test('场景1：裸声明、普通框架用例、无集中命令的声明、仅命令入口均可见且不执行程序', () => {
  const cfg = baseConfig()
  const view = memoryView(cfg, {
    'frontend/vitest.config.ts': `export default { test: { include: ['src/renderer/src/**/*.test.ts'] } }`,
    'frontend/src/renderer/src/__tests__/sample.test.ts': `import { test } from 'vitest'\ntest('a', () => {})`,
    'scripts/bare.ts': `/* @test-asset */\nconsole.log('should not run')`,
    'scripts/helper-no-marker.ts': `export const helper = 1`,
  })
  const res = discover(view)
  assert.equal(res.error, null)

  const vitestItem = res.items.find((i) => i.path === 'frontend/src/renderer/src/__tests__/sample.test.ts')
  assert(vitestItem)
  assert.deepEqual(vitestItem.sources, ['framework'])
  assert.deepEqual(vitestItem.entries, ['frontend-unit'])
  assert.deepEqual(vitestItem.focus, ['产品行为'])

  const bareItem = res.items.find((i) => i.path === 'scripts/bare.ts')
  assert(bareItem)
  assert.deepEqual(bareItem.sources, ['declaration'])
  assert.deepEqual(bareItem.entries, [])
  assert.deepEqual(bareItem.focus, [])

  const cmdItem = res.items.find((i) => i.path === null && i.name === 'build-cmd')
  assert(cmdItem)
  assert.deepEqual(cmdItem.entries, ['build-cmd'])
  assert.deepEqual(cmdItem.sources, ['config'])

  assert.equal(res.items.find((i) => i.path === 'scripts/helper-no-marker.ts'), undefined)
})

test('场景2与3：缺分类、未知标签、损坏说明、旧完整声明保留条目，筛选排序与JSON输出符合约定', async () => {
  await withIsolatedRepo('guard-query-', async ({ dir, runGit }) => {
    mkdirSync(resolve(dir, 'ops/scripts'), { recursive: true })
    mkdirSync(resolve(dir, 'ops/testing'), { recursive: true })
    mkdirSync(resolve(dir, 'scripts'), { recursive: true })
    copyFileSync(resolve(ROOT, 'ops/scripts/testGuard.mjs'), resolve(dir, 'ops/scripts/testGuard.mjs'))
    copyFileSync(resolve(ROOT, 'ops/scripts/testRun.mjs'), resolve(dir, 'ops/scripts/testRun.mjs'))
    copyFileSync(resolve(ROOT, 'ops/testing/registry.mjs'), resolve(dir, 'ops/testing/registry.mjs'))
    copyFileSync(resolve(ROOT, 'ops/testing/outcomes.mjs'), resolve(dir, 'ops/testing/outcomes.mjs'))

    const cfg = {
      version: 1,
      discovery: { programRoots: ['scripts'], exclude: [] },
      runners: {
        'ok-script': {
          command: ['node', 'scripts/ok.mjs'],
          cwd: '.',
          timeoutMs: 10000,
          protocol: 'exit',
        },
        'cmd-only': {
          command: ['node', '-e', 'process.exit(0)'],
          cwd: '.',
          timeoutMs: 10000,
          focus: ['工程约束'],
        },
      },
      collections: { quick: ['ok-script'], full: ['ok-script', 'cmd-only'] },
    }
    writeFileSync(resolve(dir, 'ops/testing.json'), JSON.stringify(cfg, null, 2))
    writeFileSync(resolve(dir, 'scripts/ok.mjs'), `/* @test-asset */\nconsole.log('ok')\n`)
    writeFileSync(
      resolve(dir, 'scripts/broken.mjs'),
      `/* @test-asset\n{not-json\n*/\nconsole.log('broken')\n`
    )
    writeFileSync(
      resolve(dir, 'scripts/custom.mjs'),
      `/* @test-asset\n{"name":"自定义诊断","focus":["自定分类"],"tags":["SQLite","未知标签"],"needs":["Electron"],"retire":"调查后回看","extra":42}\n*/\n`
    )
    writeFileSync(
      resolve(dir, 'scripts/legacy.mjs'),
      `/* @test-asset\n{"id":"old.one","kind":"regression","target":["scripts/ok.mjs"],"proves":"p","excludes":"e","lifecycle":"permanent","trigger":"manual","runner":"ok-script","review":"r","exit":"x"}\n*/\n`
    )
    runGit('add', '.')

    // list --json：纯 JSON，含 items 与 notes，路径稳定排序且命令项在后
    const jsonRaw = execFileSync(process.execPath, [resolve(dir, 'ops/scripts/testGuard.mjs'), 'list', '--json'], {
      cwd: dir,
      encoding: 'utf8',
      windowsHide: true,
    })
    const parsed = JSON.parse(jsonRaw)
    assert(Array.isArray(parsed.items))
    assert(Array.isArray(parsed.notes))
    assert.equal(parsed.items.length, 5)
    assert.deepEqual(
      parsed.items.map((i) => i.path),
      ['scripts/broken.mjs', 'scripts/custom.mjs', 'scripts/legacy.mjs', 'scripts/ok.mjs', null]
    )
    assert(parsed.notes.some((n) => n.includes('scripts/broken.mjs') && n.includes('{not-json')))
    assert(parsed.notes.some((n) => n.includes('scripts/custom.mjs') && n.includes('"extra":42')))
    assert(parsed.notes.some((n) => n.includes('scripts/legacy.mjs') && n.includes('old.one')))

    // 重复 --focus 按并集，与 --retire 取交集，--focus 未分类可见
    const uncat = JSON.parse(
      execFileSync(process.execPath, [resolve(dir, 'ops/scripts/testGuard.mjs'), 'list', '--json', '--focus', '未分类'], {
        cwd: dir,
        encoding: 'utf8',
        windowsHide: true,
      })
    )
    assert.deepEqual(
      uncat.items.map((i) => i.path),
      ['scripts/broken.mjs', 'scripts/legacy.mjs', 'scripts/ok.mjs']
    )

    const combo = JSON.parse(
      execFileSync(
        process.execPath,
        [resolve(dir, 'ops/scripts/testGuard.mjs'), 'list', '--json', '--focus', '自定分类', '--focus', '工程约束', '--retire'],
        { cwd: dir, encoding: 'utf8', windowsHide: true }
      )
    )
    assert.deepEqual(
      combo.items.map((i) => i.path),
      ['scripts/custom.mjs']
    )

    // check 为提示性体检不阻断，单项执行 ok-script 不受损坏声明阻塞
    assert.equal(await runGuard(['check'], { root: dir }), 0)
    assert.equal(await runRequested('ok-script', { root: dir }), 0)

    // 旧 review 与 --staged 退出 2
    assert.equal(await runGuard(['review', 'styleguide', '--note', 'x'], { root: dir }), 2)
    assert.equal(await runGuard(['list', '--staged'], { root: dir }), 2)
  })
})

test('场景4与5：无协议、零用例、合法部分跳过、降级回退与校准缺必需分支语义', () => {
  // 无协议程序退出 0 -> completed；退出非零 -> failed 并保留原始退出码
  const exitOk = assess({ protocol: 'exit' }, { code: 0, stdout: '', stderr: '' })
  assert.equal(exitOk.status, 'completed')
  assert.equal(exitOk.rawExitCode, 0)

  const exitFail = assess({ protocol: 'exit' }, { code: 3, stdout: '', stderr: '' })
  assert.equal(exitFail.status, 'failed')
  assert.equal(exitFail.rawExitCode, 3)

  // Vitest：零用例 / 全跳过 -> completed；部分合法跳过 -> passed 保留计数；缺报告回退退出码；报告失败不被退出0覆盖
  const vitestRunner = { protocol: 'vitest', outcome: 'assertion' }
  const vReport = (patch) => ({
    numTotalTests: 2,
    numPassedTests: 2,
    numFailedTests: 0,
    numPendingTests: 0,
    numTodoTests: 0,
    success: true,
    ...patch,
  })
  assert.equal(assess(vitestRunner, { code: 0 }, vReport({ numTotalTests: 0, numPassedTests: 0 })).status, 'completed')
  assert.equal(assess(vitestRunner, { code: 0 }, vReport({ numPassedTests: 0, numPendingTests: 2 })).status, 'completed')
  const vPartial = assess(vitestRunner, { code: 0 }, vReport({ numPassedTests: 1, numPendingTests: 1 }))
  assert.equal(vPartial.status, 'passed')
  assert.equal(vPartial.passed, 1)
  assert.equal(vPartial.skipped, 1)
  assert.equal(assess(vitestRunner, { code: 0 }, undefined).status, 'completed')
  assert.equal(assess(vitestRunner, { code: 0 }, vReport({ numPassedTests: 1, numFailedTests: 1, success: false })).status, 'failed')

  // Node TAP：零用例 / 全跳过 -> completed；部分合法跳过 -> passed；缺报告回退
  const nodeRunner = { protocol: 'node', outcome: 'assertion' }
  assert.equal(
    assess(nodeRunner, { code: 0, stdout: '# tests 0\n# pass 0\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 1\n' }).status,
    'completed'
  )
  const nPartial = assess(nodeRunner, {
    code: 0,
    stdout: '# tests 2\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 1\n# todo 0\n# duration_ms 1\n',
  })
  assert.equal(nPartial.status, 'passed')
  assert.equal(nPartial.skipped, 1)
  assert.equal(assess(nodeRunner, { code: 0, stdout: 'plain ok' }).status, 'completed')

  // Node 原生 TODO 会输出 not ok；合法指令不抹成失败，无指令失败和非零退出仍保留。
  for (const directive of ['TODO tracked separately', 'skip platform-specific']) {
    const isSkip = /^skip/i.test(directive)
    const stdout = `not ok 1 - pending # ${directive}\nok 2 - ordinary\n# tests 2\n# pass 1\n# fail 0\n# cancelled 0\n# skipped ${isSkip ? 1 : 0}\n# todo ${isSkip ? 0 : 1}\n# duration_ms 1\n`
    const result = assess(nodeRunner, { code: 0, stdout })
    assert.equal(result.status, 'passed')
    assert.equal(result.skipped, 1)
    assert.equal(assess(nodeRunner, { code: 1, stdout }).status, 'failed')
  }
  assert.equal(assess(nodeRunner, { code: 0, stdout: 'not ok 1 - actual failure\n' }).status, 'failed')
  assert.equal(assess(nodeRunner, { code: 0, stdout: 'not ok 1 - literal \\# TODO in title\n' }).status, 'failed')

  // 必需校准分支缺失/跳过/零断言 -> environment-error，绝不降级成 completed
  const calRunner = { protocol: 'taghit-script', outcome: 'assertion', expectedBranches: ['memory', 'sqlite'] }
  const memOk = JSON.stringify({ taghitTest: 1, scenario: 's33', adapter: 'memory', outcome: 'assertion', status: 'passed', assertions: 5 })
  const sqOk = JSON.stringify({ taghitTest: 1, scenario: 's33', adapter: 'sqlite', outcome: 'assertion', status: 'passed', assertions: 5 })
  const sqZero = JSON.stringify({ taghitTest: 1, scenario: 's33', adapter: 'sqlite', outcome: 'assertion', status: 'passed', assertions: 0 })
  assert.equal(assess(calRunner, { code: 0, stdout: `${memOk}\n${sqOk}` }).status, 'passed')
  assert.equal(assess(calRunner, { code: 0, stdout: memOk }).status, 'environment-error')
  assert.equal(assess(calRunner, { code: 0, stdout: `${memOk}\n${sqZero}` }).status, 'environment-error')
  assert.equal(assess(calRunner, { code: 0, stdout: '' }).status, 'environment-error')
})

test('场景6与7：普通失败继续调度、启动失败与超时报2、取消退130并收尾、失效入口可见且独立运行报启动错误', async () => {
  await withIsolatedRepo('runner-lifecycle-', async ({ dir, runGit }) => {
    mkdirSync(resolve(dir, 'ops/scripts'), { recursive: true })
    mkdirSync(resolve(dir, 'scripts'), { recursive: true })
    writeFileSync(resolve(dir, '.gitignore'), 'logs/\n')
    writeFileSync(resolve(dir, 'scripts/ok.mjs'), `import { writeFileSync } from 'node:fs'; writeFileSync('ok-ran.txt', '1');\n`)
    writeFileSync(resolve(dir, 'scripts/fail.mjs'), `process.exit(4)\n`)
    writeFileSync(
      resolve(dir, 'scripts/hold.mjs'),
      `import { writeFileSync } from 'node:fs'; writeFileSync('hold-pid.txt', String(process.pid)); setTimeout(() => {}, 10000);\n`
    )
    writeFileSync(resolve(dir, 'scripts/after.mjs'), `import { writeFileSync } from 'node:fs'; writeFileSync('after-ran.txt', '1');\n`)

    const cfg = {
      version: 1,
      discovery: { programRoots: ['scripts'], exclude: [] },
      runners: {
        ok: { command: ['node', 'scripts/ok.mjs'], cwd: '.', timeoutMs: 5000 },
        fail: { command: ['node', 'scripts/fail.mjs'], cwd: '.', timeoutMs: 5000 },
        broken: { command: ['node', 'scripts/retired-missing.mjs'], cwd: '.', timeoutMs: 5000 },
        hang: { command: ['node', '-e', 'setTimeout(() => {}, 10000)'], cwd: '.', timeoutMs: 250 },
        hold: { command: ['node', 'scripts/hold.mjs'], cwd: '.', timeoutMs: 10000 },
        after: { command: ['node', 'scripts/after.mjs'], cwd: '.', timeoutMs: 5000 },
      },
      collections: {
        'fail-then-ok': ['fail', 'ok'],
        'broken-col': ['broken', 'ok'],
        cancel: ['hold', 'after'],
      },
    }
    writeFileSync(resolve(dir, 'ops/testing.json'), JSON.stringify(cfg, null, 2))
    runGit('add', '.')

    const latestReport = () => {
      const logsRoot = resolve(dir, 'logs/testing')
      const runs = execFileSync(
        process.execPath,
        ['-e', `const fs=require('fs'),p=require('path');const d=fs.readdirSync(process.argv[1]).sort();process.stdout.write(path.join(process.argv[1],d[d.length-1],'result.json'))`, logsRoot],
        { encoding: 'utf8', windowsHide: true }
      )
      return JSON.parse(readFileSync(runs, 'utf8'))
    }

    // 失效入口可见（不阻断 list/check），显式运行报 2
    const inv = discover({
      files: new Set(['ops/testing.json', 'scripts/ok.mjs', 'scripts/fail.mjs', 'scripts/hold.mjs', 'scripts/after.mjs']),
      read: (f) => readFileSync(resolve(dir, f), 'utf8'),
      has: (p) => existsSync(resolve(dir, p)),
    })
    assert(inv.notes.some((n) => n.includes('broken') && n.includes('retired-missing.mjs')))
    assert.equal(await runGuard(['check'], { root: dir }), 0)
    assert.equal(await runRequested('broken', { root: dir }), 2)

    // 集合中普通失败后继续运行其余目标，最终返回 1 并保留原始退出码
    assert.equal(await runRequested('fail-then-ok', { root: dir }), 1)
    assert(existsSync(resolve(dir, 'ok-ran.txt')))
    const rFail = latestReport()
    assert.equal(rFail.results[0].status, 'failed')
    assert.equal(rFail.results[0].rawExitCode, 4)
    assert.equal(rFail.results[1].status, 'completed')

    // 启动失败与超时均报 2
    assert.equal(await runRequested('broken-col', { root: dir }), 2)
    assert.equal(await runRequested('hang', { root: dir }), 2)

    // 集合拒绝原生过滤参数，单项允许 -- 透传参数
    assert.equal(await runRequested('fail-then-ok', { root: dir, args: ['--filter'] }), 2)
    assert.equal(await runRequested('ok', { root: dir, args: ['--', '--extra'] }), 0)

    // 取消返回 130、终止子进程、不启动后续目标
    for (const sig of ['SIGINT', 'SIGTERM']) {
      rmSync(resolve(dir, 'hold-pid.txt'), { force: true })
      rmSync(resolve(dir, 'after-ran.txt'), { force: true })
      const pending = runRequested('cancel', { root: dir })
      const deadline = Date.now() + 5000
      while (!existsSync(resolve(dir, 'hold-pid.txt')) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 25))
      }
      const pid = Number(readFileSync(resolve(dir, 'hold-pid.txt'), 'utf8'))
      process.emit(sig, sig)
      const code = await pending
      assert.equal(code, 130)
      assert.equal(existsSync(resolve(dir, 'after-ran.txt')), false)
      let alive = false
      try {
        process.kill(pid, 0)
        alive = true
      } catch {
        alive = false
      }
      assert.equal(alive, false)
      const cReport = latestReport()
      assert.equal(cReport.results[0].status, 'interrupted')
      assert.deepEqual(cReport.cancelled.notRun, ['after'])
    }
  })
})

test('场景8与9：related 规则选择/去重/重命名与 hook 在无关未暂存改动下正常运行且不改用户索引', async () => {
  const realCfg = JSON.parse(readFileSync(resolve(ROOT, 'ops/testing.json'), 'utf8'))
  // 纯文档与回收目录不触发测试
  assert.deepEqual(selectRelated(['docs/testing.md', 'README.md', 'trash/old.ts', 'build/out.js'], realCfg).targets, [])
  // 前端样式触发前端组 + frontend-build，无默认 quick 叠加（不含 calibrate）
  const cssSel = selectRelated(['frontend/src/renderer/src/styles/globals.css'], realCfg)
  assert(cssSel.targets.includes('frontend-build'))
  assert(cssSel.targets.includes('frontend-unit'))
  assert.equal(cssSel.targets.includes('calibrate-s33'), false)
  // 领域类型触发后端 + 校准 + 前端 typecheck/unit/templates
  const domSel = selectRelated(['src/domain/item.ts'], realCfg)
  assert(domSel.targets.includes('backend-typecheck'))
  assert(domSel.targets.includes('calibrate-s33'))
  assert(domSel.targets.includes('frontend-unit'))
  // typecheck 包装器加前后端 typecheck
  const tcSel = selectRelated(['ops/scripts/typecheck.mjs'], realCfg)
  assert(tcSel.targets.includes('governance-unit'))
  assert(tcSel.targets.includes('backend-typecheck'))
  assert(tcSel.targets.includes('frontend-typecheck'))
  // 未知非文档源码扩大到 full 程序检查，不含文档守卫与按需诊断
  const unkSel = selectRelated(['scripts/dev.mjs'], realCfg)
  assert(unkSel.targets.includes('frontend-build'))
  assert.equal(unkSel.targets.includes('doc-guard'), false)
  assert.equal(unkSel.targets.includes('doctor'), false)

  await withIsolatedRepo('related-hook-', async ({ dir, runGit }) => {
    mkdirSync(resolve(dir, 'ops/scripts'), { recursive: true })
    mkdirSync(resolve(dir, 'ops/testing'), { recursive: true })
    mkdirSync(resolve(dir, 'scripts'), { recursive: true })
    mkdirSync(resolve(dir, 'docs'), { recursive: true })
    mkdirSync(resolve(dir, 'src/domain'), { recursive: true })
    copyFileSync(resolve(ROOT, 'ops/scripts/testGuard.mjs'), resolve(dir, 'ops/scripts/testGuard.mjs'))
    copyFileSync(resolve(ROOT, 'ops/scripts/testRun.mjs'), resolve(dir, 'ops/scripts/testRun.mjs'))
    copyFileSync(resolve(ROOT, 'ops/testing/registry.mjs'), resolve(dir, 'ops/testing/registry.mjs'))
    copyFileSync(resolve(ROOT, 'ops/testing/outcomes.mjs'), resolve(dir, 'ops/testing/outcomes.mjs'))
    writeFileSync(resolve(dir, '.gitignore'), 'logs/\n')
    writeFileSync(
      resolve(dir, 'ops/testing.json'),
      JSON.stringify(
        {
          version: 1,
          discovery: { programRoots: ['scripts'], exclude: [] },
          runners: {
            'backend-typecheck': { command: ['node', 'scripts/ok.mjs'], cwd: '.', timeoutMs: 5000 },
            'frontend-unit': { command: ['node', 'scripts/ok.mjs'], cwd: '.', timeoutMs: 5000 },
            'frontend-typecheck': { command: ['node', 'scripts/ok.mjs'], cwd: '.', timeoutMs: 5000 },
            'frontend-templates': { command: ['node', 'scripts/ok.mjs'], cwd: '.', timeoutMs: 5000 },
            'frontend-i18n': { command: ['node', 'scripts/ok.mjs'], cwd: '.', timeoutMs: 5000 },
            'frontend-style': { command: ['node', 'scripts/ok.mjs'], cwd: '.', timeoutMs: 5000 },
            'calibrate-s32-memory': { command: ['node', 'scripts/ok.mjs'], cwd: '.', timeoutMs: 5000 },
            'governance-unit': { command: ['node', 'scripts/ok.mjs'], cwd: '.', timeoutMs: 5000 },
          },
          collections: { quick: ['frontend-unit'], full: ['backend-typecheck', 'frontend-unit', 'governance-unit'] },
        },
        null,
        2
      )
    )
    writeFileSync(resolve(dir, 'scripts/ok.mjs'), `import { writeFileSync } from 'node:fs'; writeFileSync('ran.txt', 'workspace');\n`)
    writeFileSync(resolve(dir, 'docs/note.md'), '# A\n')
    writeFileSync(resolve(dir, 'src/domain/a.ts'), 'export const a = 1\n')
    runGit('add', '.')
    runGit('commit', '-q', '-m', 'init')

    // 重命名旧新路径同时纳入（从 src/domain/a.ts 移到 docs/moved.md，仍按旧路径命中 domain）
    runGit('mv', 'src/domain/a.ts', 'docs/moved.md')
    const stagedPaths = getChangedPaths(dir, { stagedPaths: true })
    assert(stagedPaths.includes('src/domain/a.ts'))
    assert(stagedPaths.includes('docs/moved.md'))

    // 工作区存在未暂存修改且未提交时，hook 只读暂存路径选择，以工作区运行，且不改暂存索引
    writeFileSync(resolve(dir, 'ops/scripts/testGuard.mjs'), readFileSync(resolve(dir, 'ops/scripts/testGuard.mjs'), 'utf8') + '\n// unstaged\n')
    const indexBefore = runGit('diff', '--cached', '--name-status')

    // 纯文档暂存退出 0 并报无相关检查
    runGit('reset', '-q', 'HEAD')
    writeFileSync(resolve(dir, 'docs/note.md'), '# B\n')
    runGit('add', 'docs/note.md')
    const docOnlyDry = execFileSync(process.execPath, [resolve(dir, 'ops/scripts/testRun.mjs'), 'related', '--staged-paths', '--dry-run', '--json'], {
      cwd: dir,
      encoding: 'utf8',
      windowsHide: true,
    })
    assert.deepEqual(JSON.parse(docOnlyDry).selection.targets, [])
    assert.equal(await runGuard(['hook'], { root: dir }), 0)

    // 源码暂存触发相关检查，报告标明 workspace，且索引不变
    writeFileSync(resolve(dir, 'src/domain/a.ts'), 'export const a = 2\n')
    runGit('add', 'src/domain/a.ts')
    const beforeIdx = runGit('diff', '--cached', '--name-status')
    const hookOut = execFileSync(process.execPath, [resolve(dir, 'ops/scripts/testGuard.mjs'), 'hook'], {
      cwd: dir,
      encoding: 'utf8',
      windowsHide: true,
    })
    assert(hookOut.includes('backend-typecheck: completed'))
    assert.equal(runGit('diff', '--cached', '--name-status'), beforeIdx)
    assert(indexBefore.length > 0)

    const logsRoot = resolve(dir, 'logs/testing')
    const runs = execFileSync(
      process.execPath,
      ['-e', `const fs=require('fs'),p=require('path');const d=fs.readdirSync(process.argv[1]).sort();process.stdout.write(path.join(process.argv[1],d[d.length-1],'result.json'))`, logsRoot],
      { encoding: 'utf8', windowsHide: true }
    )
    const report = JSON.parse(readFileSync(runs, 'utf8'))
    assert.equal(report.snapshot, 'workspace')
  })
})

test('独立验收返修：不完整报告保留明确失败、输出路径参数不拦截启动、doc-index 使用 hook 阻断语义', async () => {
  // 1. 不完整报告里的明确失败不被退出 0 掩盖
  assert.equal(
    assess({ protocol: 'node' }, { code: 0, stdout: '# tests 2\n# pass 0\n# fail 1\n' }).status,
    'failed'
  )
  assert.equal(
    assess({ protocol: 'node' }, { code: 0, stdout: 'TAP version 13\nnot ok 1 - boom\n' }).status,
    'failed'
  )
  assert.equal(
    assess({ protocol: 'vitest' }, { code: 0 }, { success: false, numFailedTests: 1 }).status,
    'failed'
  )
  assert.equal(
    assess({ protocol: 'vitest' }, { code: 0 }, { success: true, testResults: [{ status: 'failed' }] }).status,
    'failed'
  )

  // 2. 配置中 doc-index 使用阻断式 hook，且不阻断输出路径参数
  const realCfg = JSON.parse(readFileSync(resolve(ROOT, 'ops/testing.json'), 'utf8'))
  assert.deepEqual(realCfg.runners['doc-index'].command, ['node', 'ops/scripts/docIndex.mjs', 'hook'])

  await withIsolatedRepo('rework-regression-', async ({ dir, runGit }) => {
    mkdirSync(resolve(dir, 'ops/scripts'), { recursive: true })
    mkdirSync(resolve(dir, 'scripts'), { recursive: true })
    mkdirSync(resolve(dir, 'docs'), { recursive: true })
    copyFileSync(resolve(ROOT, 'ops/scripts/docIndex.mjs'), resolve(dir, 'ops/scripts/docIndex.mjs'))
    writeFileSync(resolve(dir, '.gitignore'), 'logs/\n')
    writeFileSync(resolve(dir, 'ops/exemptions.json'), JSON.stringify({ exemptions: [] }))
    writeFileSync(
      resolve(dir, 'scripts/write-output.mjs'),
      `import { mkdirSync, writeFileSync } from 'node:fs'; import { dirname } from 'node:path'; mkdirSync(dirname(process.argv[2]), { recursive: true }); writeFileSync(process.argv[2], 'ok');\n`
    )
    writeFileSync(resolve(dir, 'scripts/tap-frag.mjs'), `console.log('# tests 2\\n# pass 0\\n# fail 1');\n`)
    writeFileSync(resolve(dir, 'docs/bad.md'), '# Bad\n\nPlease check scripts/write-output.mjs.\n')
    writeFileSync(
      resolve(dir, 'ops/testing.json'),
      JSON.stringify(
        {
          version: 1,
          discovery: { programRoots: ['scripts'], exclude: [] },
          runners: {
            output: { command: ['node', 'scripts/write-output.mjs', 'generated/out.txt'] },
            frag: { command: ['node', 'scripts/tap-frag.mjs'], protocol: 'node' },
            'doc-index': realCfg.runners['doc-index'],
          },
          collections: {},
        },
        null,
        2
      )
    )
    runGit('add', 'docs/bad.md', 'scripts/write-output.mjs', 'scripts/tap-frag.mjs', 'ops/testing.json', 'ops/exemptions.json')

    assert.equal(await runRequested('output', { root: dir }), 0)
    assert.equal(existsSync(resolve(dir, 'generated/out.txt')), true)
    assert.equal(await runRequested('frag', { root: dir }), 1)
    assert.equal(await runRequested('doc-index', { root: dir }), 1)
  })
})

