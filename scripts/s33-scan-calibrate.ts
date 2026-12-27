/* @test-asset
{"id":"calibrate.s33.scan","kind":"regression","target":["src/application/scan.ts","src/application/roots.ts","src/adapters/memory","src/adapters/sqlite"],"proves":"memory 与 sqlite 双跑两阶段扫描、移动认领、FsStat 三态容错及 keep/discard 策略等价性","excludes":"不验证真实磁盘遍历 IO（使用内存 FileSystem）与并发扫描事务冲突","lifecycle":"permanent","trigger":"related","runner":"calibrate-s33","review":"扫描认领、FsStat 三态或路径节点规则变化时","exit":"被覆盖同等双适配器扫描契约的测试替代时"}
*/
/**
 * 两阶段扫描校准（memory 与 sqlite 双跑同一场景）：node scripts/s33-scan-calibrate.ts。
 */

import { createMemoryStore } from '../src/adapters/memory/index.ts'
import { createSqliteStore } from '../src/adapters/sqlite/index.ts'
import { runCalibrationBranch } from './calibrate-harness.ts'
import { runScanScenario } from './s33-scan-scenario.ts'

console.log('—— 扫描校准：memory ——')
await runCalibrationBranch('s33-scan', 'memory', () => runScanScenario(createMemoryStore()))

console.log('\n—— 扫描校准：sqlite(:memory:) ——')
await runCalibrationBranch('s33-scan', 'sqlite', () => runScanScenario(createSqliteStore(':memory:')))
