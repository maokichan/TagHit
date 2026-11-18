/* ops-contract:
name: stage-dist
family: tool
purpose: 打包工序的归置步（渲染层产物存在性检查 → renderer-dist 重置 → 拷贝）
invoke: node ops/scripts/stage-dist.mjs
modes: ["(default)=归置：产物缺失即失败（报修法）"]
describe: 把 vite 构建产物（frontend/src/renderer/dist）归置到仓库根 renderer-dist/，与 main.cjs 同入 asar——pack 职能的第三道工序；独立立契使归置可复用、可在看台单独执行。
fixed: 目录几何住代码（dist 位置与归置位由构建配置决定，非校准参数）
params:
*/

/**
 * stage-dist —— 渲染层产物归置（pack 职能工序；原 pack.mjs 中段逻辑抽出，行为不变）
 * 运行环境：零依赖 Node ESM（node >= 20）。
 */
import { cpSync, existsSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const dist = join(ROOT, 'frontend/src/renderer/dist')

if (!existsSync(join(dist, 'index.html'))) {
  console.error(
    '[stage-dist] 渲染层产物缺失（frontend/src/renderer/dist/index.html）——' +
      '先跑渲染层构建（pack 职能的 check:build 工序），或单独 `npm --prefix frontend run check:build`。'
  )
  process.exit(1)
}

rmSync(join(ROOT, 'renderer-dist'), { recursive: true, force: true })
cpSync(dist, join(ROOT, 'renderer-dist'), { recursive: true })
console.log('[stage-dist] 归置完成：renderer-dist 就绪（与 main.cjs 同入 asar）。')
