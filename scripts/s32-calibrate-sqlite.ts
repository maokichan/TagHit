/* @test-asset
{"id":"calibrate.s32.sqlite","kind":"regression","target":["src/domain","src/ports","src/application","src/adapters/sqlite"],"proves":"sqlite(:memory:) 适配器下 S3.2 打标、投影、检索、作品、组、级联删除、外键次序与维度契约","excludes":"不验证 memory 替身、磁盘数据库持久化、宿主 better-sqlite3 ABI 与界面","lifecycle":"permanent","trigger":"related","runner":"calibrate-s32-sqlite","review":"领域/应用/sqlite 适配器或 schema 变化时","exit":"被覆盖同等 SQLite 契约与外键次序的测试替代时"}
*/
/**
 * S3.2 校准（SQLite 适配器，:memory:）：node scripts/s32-calibrate-sqlite.ts。
 * 与 memory 跑同一份场景（scripts/s32-scenario.ts），验证两适配器契约一致性。
 */

import { createSqliteStore } from '../src/adapters/sqlite/index.ts'
import { runCalibrationBranch } from './calibrate-harness.ts'
import { runScenario } from './s32-scenario.ts'

console.log('—— 校准：sqlite(:memory:) ——')
await runCalibrationBranch('s32', 'sqlite', () => runScenario(createSqliteStore(':memory:')))
