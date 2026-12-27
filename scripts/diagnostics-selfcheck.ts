/* @test-asset
{"id":"host.diagnostics-selfcheck","kind":"regression","target":["src/host/diagnostics.ts"],"proves":"诊断快照环形缓冲钳制、schemaVersion 与静态事实兜底形状断言","excludes":"不验证真实 Electron 崩溃恢复、窗口加载弹窗或磁盘 diagnostics.json 写入","lifecycle":"permanent","trigger":"commit","runner":"selfcheck-diagnostics","review":"diagnostics 快照结构或事件日志规则变化时","exit":"被覆盖同等宿主诊断纯模块测试替代时"}
*/
/**
 * 诊断快照纯模块直验（node 直跑）。
 * 断言环形缓冲容量钳制、快照构造与静态事实兜底的形状。
 * 用法：node scripts/diagnostics-selfcheck.ts
 */

import { buildSnapshot, DiagnosticsEventLog, staticFacts } from '../src/host/diagnostics.ts'
import { runCalibrationBranch } from './calibrate-harness.ts'

let assertions = 0

function assertEqual<T>(actual: T, expected: T, label: string): void {
  assertions++
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a !== e) {
    console.error(`✗ ${label}\n  期望 ${e}\n  实际 ${a}`)
    throw new Error(label)
  }
}

await runCalibrationBranch('diagnostics-selfcheck', 'node', () => {
  assertions = 0
  // 环形缓冲：超容量丢最旧
  const log = new DiagnosticsEventLog(() => 't', 3)
  log.push('a', '1')
  log.push('b', '2')
  log.push('c', '3')
  log.push('d', '4')
  assertEqual(log.list().map((e) => e.kind), ['b', 'c', 'd'], '环形缓冲丢最旧')
  assertEqual(log.list()[0]?.at, 't', '时间戳来自注入时钟')

  // buildSnapshot：事件按容量钳制，schemaVersion 单点注入
  const snapshot = buildSnapshot({
    appVersion: '0.0.0',
    electronVersion: '33.4.11',
    platform: 'win32',
    isPackaged: true,
    paths: {
      appPath: '/app',
      hostDir: '/app/build',
      userData: '/u',
      dbPath: '/u/taghit.db',
      rendererTarget: '/app/build/renderer-dist/index.html',
      rendererTargetExists: false,
      pluginRoots: ['/u/plugins'],
    },
    load: { mode: 'packaged', target: '/x', ok: false, failCount: 1, lastError: 'did-fail-load' },
    events: log.list(),
  })
  assertEqual(snapshot.schemaVersion, 1, 'schemaVersion 单点')
  assertEqual(snapshot.paths.rendererTargetExists, false, '目标存在性原样落位')
  assertEqual(snapshot.events.length, 3, '事件原样带入')
  assertEqual(snapshot.load.failCount, 1, '加载状态原样落位')

  // buildSnapshot 超量事件被钳回容量内
  const many = Array.from({ length: 80 }, (_, i) => ({ at: `t${i}`, kind: 'k', detail: String(i) }))
  assertEqual(buildSnapshot({ ...snapshot, events: many }).events.length, 50, '超量事件钳到容量')
  assertEqual(buildSnapshot({ ...snapshot, events: many }).events[0]?.detail, '30', '钳制丢最旧')

  // staticFacts：无快照可读时的兜底形状（dev 打包两态的 mode 派生）
  const facts = staticFacts({
    appVersion: '0.3.0',
    electronVersion: '33.4.11',
    platform: 'win32',
    isPackaged: false,
    userData: '/u',
    dbPath: '/u/taghit.db',
  })
  assertEqual(facts.load.mode, 'dev', '未打包 → dev')
  assertEqual(facts.paths.rendererTargetExists, null, 'dev 态无可判文件')
  assertEqual(facts.events, [], '静态事实无事件')

  console.log(`diagnostics-selfcheck: 全部 ${assertions} 项断言通过`)
  return assertions
})
