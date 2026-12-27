/* @test-asset
{"id":"calibrate.s32.memory","kind":"regression","target":["src/domain","src/ports","src/application","src/adapters/memory"],"proves":"memory 适配器下 S3.2 打标、投影、检索、作品、组、级联删除、主页文档与维度契约","excludes":"不验证 sqlite SQL 译文、宿主 IPC、文件系统 IO 与前端界面","lifecycle":"permanent","trigger":"related","runner":"calibrate-s32-memory","review":"领域/应用/memory 适配器或 S3.2 契约变化时","exit":"被覆盖同等记忆存储契约与级联语义的测试替代时"}
*/
/**
 * S3.2 校准（内存适配器）：node scripts/s32-calibrate.ts（node ≥ v24 直跑 TS）。
 */

import { createMemoryStore } from '../src/adapters/memory/index.ts'
import { runCalibrationBranch } from './calibrate-harness.ts'
import { runScenario } from './s32-scenario.ts'

console.log('—— 校准：memory ——')
await runCalibrationBranch('s32', 'memory', () => runScenario(createMemoryStore()))
