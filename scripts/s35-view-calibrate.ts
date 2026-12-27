/* @test-asset
{"id":"calibrate.s35.view","kind":"regression","target":["src/application/browse.ts","src/domain/paths.ts","src/adapters/memory","src/adapters/sqlite"],"proves":"memory 与 sqlite 双跑浏览窗口、可见性派生 SQL 译文、排序分页与条件过滤等价性","excludes":"不验证前端虚拟化网格布局或大库游标性能","lifecycle":"permanent","trigger":"related","runner":"calibrate-s35","review":"查询条件、路径派生规则或 SQL 译文变化时","exit":"被覆盖同等浏览与可见性派生等价校验的测试替代时"}
*/
/**
 * 浏览窗口校准（memory 与 sqlite 双跑同一场景）：node scripts/s35-view-calibrate.ts。
 *
 * 双跑的意义不止"契约一致"：可见性派生的 SQL 译文（父目录表达式）无法用领域纯函数表达，
 * 靠同一场景在两种适配器上给出相同结果，才能证明 SQL 与 parentDir 同解。
 */

import { createMemoryStore } from '../src/adapters/memory/index.ts'
import { createSqliteStore } from '../src/adapters/sqlite/index.ts'
import { runCalibrationBranch } from './calibrate-harness.ts'
import { runViewScenario } from './s35-view-scenario.ts'

console.log('—— 浏览窗口校准：memory ——')
await runCalibrationBranch('s35-view', 'memory', () => runViewScenario(createMemoryStore()))

console.log('\n—— 浏览窗口校准：sqlite(:memory:) ——')
await runCalibrationBranch('s35-view', 'sqlite', () => runViewScenario(createSqliteStore(':memory:')))
