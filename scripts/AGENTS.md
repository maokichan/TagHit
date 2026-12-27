# scripts/ —— 校准与开发工具子树入口

> 业务与校准脚本。仓库治理守卫在 [ops/scripts/](../ops/scripts)（分治：守卫防仓库变形，这里服务开发与验证）。
> 测试流程、集合定义与可见性规范见 [testing.md](../docs/testing.md)；校准文化 = [ARCHITECTURE.md](../docs/ARCHITECTURE.md) §一。

## 形状

- 校准入口成对：场景 [scripts/s32-scenario.ts](s32-scenario.ts) + 入口 [scripts/s32-calibrate.ts](s32-calibrate.ts)（sqlite 入口
  [scripts/s32-calibrate-sqlite.ts](s32-calibrate-sqlite.ts)），s32–s38 共八个入口，均经 [calibrate-harness.ts](calibrate-harness.ts)
  输出结构化分支结果；`npm run calibrate` 统一跑全八份入口，单项入口仍可在根 `package.json` 单跑。
- 宿主纯模块直验（已纳入 `quick` 与 `ci` 全量）：[scripts/plugins-selfcheck.ts](plugins-selfcheck.ts)（插件安装位全链）·
  [scripts/diagnostics-selfcheck.ts](diagnostics-selfcheck.ts)（诊断快照）。
- 诊断与开发工具：[scripts/doctor.ts](doctor.ts)（按需只读诊断 `npm run doctor [库路径]`，不进全量 CI）·
  [scripts/dev.mjs](dev.mjs)（一键开发）· [scripts/pack.mjs](pack.mjs)（便携 zip 装配）·
  [scripts/pack-plugin.mjs](pack-plugin.mjs)（插件打包）· [scripts/make-audio-fixtures.mjs](make-audio-fixtures.mjs)（音频夹具，产物落 `build/`）。

## 纪律

- 独立测试或诊断脚本如需纳入清单，可在头部放最小 `@test-asset` 标记或在 [testing.json](../ops/testing.json) 配置入口；动契约/适配器必跑全量校准。
- memory 侧断言不得比 sqlite 宽松——测试替身更宽松会掩盖真语义（并发写事务语义即属此险，见唯一待办「扫描的写事务」条）。
