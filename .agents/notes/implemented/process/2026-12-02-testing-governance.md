# 决策：测试资产治理集中化与结果协议收敛

Status: implemented

部分取代关系见 [可见性、分类与退出提醒](2026-12-02-testing-visibility-and-retirement.md)。
完整声明、资产门控、复核与条件化退出已被取代；本篇保留统一入口与结果适配的原有论证，现行规则以新决定和测试流程为准。

## Problem

TagHit 的验证入口分散在根层 `ci` 脚本、八份校准脚本、两份未进 CI 的宿主纯模块自检、前端 Vitest 与静态检查中，存在四类结构性缺口：
根层 `calibrate` 命令名义为全量校准却只执行 `s32` memory；`ci` 末步绑定读取本地开发库的 `doctor` 导致无库环境失败；
脚本仅凭进程退出码或零散完成文本判定通过，缺乏针对空跑、跳过、双适配器分支缺失与清理失败的结构化拦截；
提交前钩子只守卫文档与代码事实，缺少测试资产发现与暂存快照一致性门控。

## Decision

- 参照同工作区成熟治理模型做 TagHit 适配，建立单一事实配置 [testing.json](../../../../ops/testing.json)，
  由 [testGuard.mjs](../../../../ops/scripts/testGuard.mjs) 与 [testRun.mjs](../../../../ops/scripts/testRun.mjs)
  统一负责资产发现、声明校验、集合调度、超时进程树收尾与证据落盘。
- 为校准与宿主自检增加轻量协议 [calibrate-harness.ts](../../../../scripts/calibrate-harness.ts)，
  以结构化 JSON 记录每个适配器/运行分支的 `status`、`outcome`、`assertions` 与 `cleanupError`；
  [outcomes.mjs](../../../../ops/testing/outcomes.mjs) 严格区分 `passed`、`failed`、`diagnostic-complete`、`skipped` 与
  `environment-error`，拒绝零断言、缺分支、失败后成功及仅完成诊断的误报。
- 收编 `plugins-selfcheck` 与 `diagnostics-selfcheck` 进入 `quick` 与 `full`（CI）集合；`doctor` 转为按需诊断；`calibrate` 集合统一覆盖全部八份校准；`npm run` 入口与 [pre-commit](../../../../.githooks/pre-commit) 均转发至统一调度配置。
- 新增唯一测试规范 [testing.md](../../../../docs/testing.md) 与 [维护 skill](../../../skills/taghit-testing-maintain/SKILL.md)，与既有文档守卫（见 [机制移植笔记](2026-11-06-mechanism-port.md)）共同构成仓库治理链。

## Alternatives considered

- **直接跨仓调用参考仓脚本**：拒绝——引入跨仓运行时耦合，且目录结构、Go/探针协议与 TagHit 的 Node 直跑 TS 校准及 Vitest 结构不匹配。
- **沿用退出码判定、仅在 package.json 拼长命令链**：拒绝——无法捕获双适配器漏分支、零断言或清理异常，且命令说明与实际执行范围易再次漂移。
- **本批强制引入 Playwright / happy-dom / fast-check**：拒绝——超出本批集中治理边界，保留既定测试框架与真机盲区边界。

## Consequences

- 得：全部测试、校准、自检、门控与开发辅助工具均有明确归属与可核查边界；全量检查脱离本地开发库前提；暂存快照、过期复核、关闭任务残留与故障样例均有机械拦截。
- 代价：新增或调整测试/脚本时须同步维护 `@test-asset` 声明或 `support`/`nonTests` 归属；依赖真机 Electron 或打包态的场景仍保留为已知盲区。
