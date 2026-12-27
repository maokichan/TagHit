/* @test-asset
{"id":"calibrate.s37.window","kind":"regression","target":["src/application/browse.ts","src/adapters/memory","src/adapters/sqlite"],"proves":"memory 与 sqlite 双跑详情页顺序窗口定位、过滤/排除回落与 radius 钳制等价性","excludes":"不验证渲染层路由同步与详情页 DOM 翻页交互","lifecycle":"permanent","trigger":"related","runner":"calibrate-s37","review":"itemWindow 语义、回落规则或顺序上下文变化时","exit":"被覆盖同等顺序窗口双跑测试替代时"}
*/
/**
 * 顺序窗口校准（memory 与 sqlite 双跑同一场景）：node scripts/s37-window-calibrate.ts。
 */

import { createMemoryStore } from '../src/adapters/memory/index.ts'
import { createSqliteStore } from '../src/adapters/sqlite/index.ts'
import { runCalibrationBranch } from './calibrate-harness.ts'
import { runWindowScenario } from './s37-window-scenario.ts'

console.log('—— 顺序窗口校准：memory ——')
await runCalibrationBranch('s37-window', 'memory', () => runWindowScenario(createMemoryStore()))

console.log('\n—— 顺序窗口校准：sqlite(:memory:) ——')
await runCalibrationBranch('s37-window', 'sqlite', () => runWindowScenario(createSqliteStore(':memory:')))
