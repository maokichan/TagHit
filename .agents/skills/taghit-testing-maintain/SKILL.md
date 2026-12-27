---
name: taghit-testing-maintain
description: Maintain TagHit tests, calibrations, host selfchecks, and frontend checks using lightweight visibility, open categories, related runs, and free retirement.
---

# TagHit 测试维护

先读 [测试流程与可见性规范](../../../docs/testing.md)，再通过 `node ops/scripts/testGuard.mjs list` 查看已有入口、分类与提醒。该文档是规则权威；本 skill 指导日常维护，不另建第二份资产表。

## 适用原则

- 按最低可信成本选型：纯规则放渲染层 Vitest 或领域/应用校准，宿主纯模块用 Node 直验，不把纯逻辑塞进真实窗口探针；同时不用模块通过或类型通过冒充真实 Electron/打包态路径。
- 校准遵循 `memory` 与 `sqlite` 同等严格原则，不删减断言或降低预期以求全绿。
- 保持原有 `better-sqlite3`（Electron ABI）与 `node:sqlite` 校准边界，不靠重装或 rebuild 根依赖解决测试问题。

## 新增与修改测试

1. 确定要验证的行为、驱动入口与盲区，先检查已有运行器能否复用或扩展。
2. 普通 Vitest 用例放在 [框架配置](../../../frontend/vitest.config.ts) 覆盖范围内即可自动可见；独立测试或诊断脚本如需在清单中可见，可在头部放最小标记 `/* @test-asset */`（或附加可选 `name`/`focus`/`tags`/`needs`/`retire` JSON），也可在 [配置](../../../ops/testing.json) 接入运行器。
3. 辅助模块与普通开发工具不需要强制登记；只有希望集中调度的命令才配置到 `runners`。
4. 涉及双适配器校准或宿主自检时可复用 [校准与自检协议](../../../scripts/calibrate-harness.ts)，确保分支与断言数可核查。
5. 建议先用预期错误用例确认测试能检出故障，再验证正常路径。

## 调查假绿与依赖升级

1. 在已忽略的 `logs/testing/` 中核对命令、参数、工作目录与原始日志（确认是否传入过滤参数、是否仅完成进程退出 `completed` 而未跑断言、或仅验证了单一分支）。
2. 检查盲区（如未走 Electron 打包态、真机文件锁或窗口焦点切换）；条件不足时保留复现与限制，不宣称已验证。
3. 依赖升级后重点复核真实故障检出能力与结果解析，不止看退出码为 0。

## 退出与清理

1. 任意测试或诊断程序均可随时退出，无需替代品、覆盖率证明或审批；需要回看提醒时可写可选 `retire` 文本。
2. 确认不再调用时，清理 `package.json` 别名、[配置](../../../ops/testing.json) 入口与文档引用，按回收纪律将退役文件移入回收目录并登记。
3. 交付前可运行 `node ops/scripts/testRun.mjs related --dry-run` 确认相关检查范围，再运行受影响的检查集合与文档守卫。
