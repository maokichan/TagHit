/* @test-asset
{"id":"calibrate.s36.roots","kind":"regression","target":["src/application/roots.ts","src/application/migrate.ts","src/adapters/memory","src/adapters/sqlite"],"proves":"memory 与 sqlite 双跑来源根挂卸、退役根、脱根条目归因清理与旧路径修复幂等等价性","excludes":"不验证真实文件系统目录树与前端来源根界面交互","lifecycle":"permanent","trigger":"related","runner":"calibrate-s36","review":"来源根生命周期、退役根或脱根清理逻辑变化时","exit":"被覆盖同等来源根生命周期双跑测试替代时"}
*/
/**
 * 来源根生命周期校准（memory 与 sqlite 双跑同一场景）：node scripts/s36-roots-calibrate.ts。
 */

import { createMemoryStore } from '../src/adapters/memory/index.ts'
import { createSqliteStore } from '../src/adapters/sqlite/index.ts'
import { runCalibrationBranch } from './calibrate-harness.ts'
import { runRootsScenario } from './s36-roots-scenario.ts'

console.log('—— 来源根生命周期校准：memory ——')
await runCalibrationBranch('s36-roots', 'memory', () => runRootsScenario(createMemoryStore()))

console.log('\n—— 来源根生命周期校准：sqlite(:memory:) ——')
await runCalibrationBranch('s36-roots', 'sqlite', () => runRootsScenario(createSqliteStore(':memory:')))
