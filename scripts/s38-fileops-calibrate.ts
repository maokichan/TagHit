/* @test-asset
{"id":"calibrate.s38.fileops","kind":"regression","target":["src/application/fileOps.ts","src/adapters/memory","src/adapters/sqlite"],"proves":"memory 与 sqlite 双跑文件改名/移动/删除级联及来源根防越界守卫等价性","excludes":"不验证真实 OS 回收站或盘与库两段式并发失败恢复","lifecycle":"permanent","trigger":"related","runner":"calibrate-s38","review":"fileOps 移动/删除语义或目录级联规则变化时","exit":"被覆盖同等文件操作双跑测试替代时"}
*/
/**
 * 文件操作校准（memory 与 sqlite 双跑同一场景）：node scripts/s38-fileops-calibrate.ts。
 */

import { createMemoryStore } from '../src/adapters/memory/index.ts'
import { createSqliteStore } from '../src/adapters/sqlite/index.ts'
import { runCalibrationBranch } from './calibrate-harness.ts'
import { runFileOpsScenario } from './s38-fileops-scenario.ts'

console.log('—— 文件操作校准：memory ——')
await runCalibrationBranch('s38-fileops', 'memory', () => runFileOpsScenario(createMemoryStore()))

console.log('\n—— 文件操作校准：sqlite(:memory:) ——')
await runCalibrationBranch('s38-fileops', 'sqlite', () => runFileOpsScenario(createSqliteStore(':memory:')))
