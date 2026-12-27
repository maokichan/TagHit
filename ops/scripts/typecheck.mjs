/* @test-asset
{"id":"ops.typecheck","kind":"governance","target":["tsconfig.domain.json","tsconfig.ports.json","tsconfig.adapters.json","tsconfig.application.json","tsconfig.host.json","frontend/tsconfig.node.json","frontend/tsconfig.web.json"],"proves":"后端五层与前端两套 TypeScript/Vue 静态类型检查","excludes":"不执行校准、模板语法、样式或运行时行为断言","lifecycle":"permanent","trigger":"commit","runner":"backend-typecheck","review":"TS 分层配置或编译器范围变化时","exit":"被覆盖同等工程集合的类型检查入口替代时"}
*/
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const scope = process.argv[2] ?? 'all'

const TASKS = {
  backend: [
    ['.', 'frontend/node_modules/typescript/bin/tsc', ['-p', 'tsconfig.domain.json']],
    ['.', 'frontend/node_modules/typescript/bin/tsc', ['-p', 'tsconfig.ports.json']],
    ['.', 'frontend/node_modules/typescript/bin/tsc', ['-p', 'tsconfig.adapters.json']],
    ['.', 'frontend/node_modules/typescript/bin/tsc', ['-p', 'tsconfig.application.json']],
    ['.', 'frontend/node_modules/typescript/bin/tsc', ['-p', 'tsconfig.host.json']],
  ],
  frontend: [
    ['frontend', 'node_modules/typescript/bin/tsc', ['--noEmit', '-p', 'tsconfig.node.json', '--composite', 'false']],
    ['frontend', 'node_modules/vue-tsc/bin/vue-tsc.js', ['--noEmit', '-p', 'tsconfig.web.json', '--composite', 'false']],
  ],
}

const list = scope === 'all' ? [...TASKS.backend, ...TASKS.frontend] : TASKS[scope]
if (!list) {
  console.error(`用法：node ops/scripts/typecheck.mjs [all|backend|frontend]`)
  process.exit(2)
}

let code = 0
for (const [cwdRel, bin, args] of list) {
  const cwd = resolve(root, cwdRel)
  const result = spawnSync(process.execPath, [bin, ...args], {
    cwd,
    stdio: 'inherit',
    windowsHide: true,
  })
  if (result.error || result.status !== 0) {
    if (result.error) {
      console.error(result.error.message)
      code = 2
    } else if (code !== 2) {
      code = 1
    }
  }
}
process.exit(code)
