/* @test-asset
{"id":"calibrate.s34.boundary","kind":"regression","target":["src/application/input.ts","src/application","src/adapters/memory","src/adapters/sqlite"],"proves":"memory 与 sqlite 双跑应用层边界非法输入拦截、DomainError 码值及零脏落库等价性","excludes":"不验证宿主 IPC 载荷限制（如 thumbnail.save 2MiB 宿主闸）与前端桥入参纯化","lifecycle":"permanent","trigger":"related","runner":"calibrate-s34","review":"输入校验规则、错误码或边界用例变化时","exit":"被覆盖同等双适配器边界校验的测试替代时"}
*/
/**
 * 边界输入校准入口（memory 与 sqlite 双跑同一场景）：node scripts/s34-boundary.ts。
 * 对外暴露面（契约端点的用例层）的输入合法性专项——非法输入必须以 DomainError
 * 收场（经信封转译），不得炸进程、不得落脏数据。
 */

import { createMemoryStore } from '../src/adapters/memory/index.ts'
import { createSqliteStore } from '../src/adapters/sqlite/index.ts'
import { runCalibrationBranch } from './calibrate-harness.ts'
import { runBoundaryScenario } from './s34-boundary-scenario.ts'

console.log('—— 边界校准：memory ——')
await runCalibrationBranch('s34-boundary', 'memory', () => runBoundaryScenario(createMemoryStore()))

console.log('\n—— 边界校准：sqlite(:memory:) ——')
await runCalibrationBranch('s34-boundary', 'sqlite', () => runBoundaryScenario(createSqliteStore(':memory:')))
