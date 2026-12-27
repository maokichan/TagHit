# 测试流程与可见性规范

本页是 TagHit 测试发现、分类展示、相关调度与结果语义的唯一规范。运行器、集合与相关选择规则保存在 [配置](../ops/testing.json)，维护操作见 [维护 skill](../.agents/skills/taghit-testing-maintain/SKILL.md)；清单由工具动态发现，不另建手工资产表。

## 日常流程与入口

1. 按变更风险确定要验证的行为、驱动入口与边界盲区，先用 `testGuard` 查看相关程序与分类。
2. 任意测试、试验或诊断脚本均可存在；集中机制只提供可见性、分类与执行便利，不审查测试是否值得存在。
3. 使用生成的最小夹具与隔离目录运行检查，不依赖日常开发库或用户数据。
4. 交付时如实报告执行范围、状态与未覆盖边界，不以退出码 0 掩盖未执行断言或诊断用途。

以下命令均从仓库根运行：

```bash
node ops/scripts/testGuard.mjs list [--json] [--focus <分类>] [--retire]
node ops/scripts/testGuard.mjs check [--json]            # 提示性体检，缺信息不阻断
node ops/scripts/testRun.mjs related [--staged-paths] [--dry-run] [--json]
node ops/scripts/testRun.mjs quick                       # frontend-unit + 八入口校准 + 两项宿主自检
node ops/scripts/testRun.mjs calibrate                   # 八份校准全集（memory 与 sqlite 分支）
node ops/scripts/testRun.mjs full                        # 全量自动检查、文档守卫与前端构建
node ops/scripts/testRun.mjs <runner-id> [-- 原生参数]   # 单项执行并透传原生过滤参数
```

根 `package.json` 的 `test:list`、`test:check`、`test:related`、`test:quick`、`calibrate`、`calibrate:*`、`ci`、`doctor` 均转发至同一配置（[配置](../ops/testing.json)）。

## 发现、存在标记与分类

清单由三类来源按仓库相对路径合并生成，无须为普通框架用例、辅助模块或开发工具补全登记：

- **框架用例**：Vitest 用例范围以 [框架配置](../frontend/vitest.config.ts) 为准，自动关联 `frontend-unit` 并继承其默认分类。
- **发现根声明**：[配置](../ops/testing.json) 指定 `programRoots` 内的非忽略源码，可在文件头部放最小标记 `/* @test-asset */`（PowerShell 用 `<# @test-asset #>`）或附加可选 JSON 说明。
- **显式运行器**：`runners` 中显式配置的脚本路径或命令项（无对应单文件时以运行器 ID 展示，路径为空）。

可选 JSON 字段均只用于展示与筛选：`name`（缺省用路径）、`focus`（数组，缺省可继承运行器默认分类，否则显示未分类）、`tags`（细分标签数组）、`needs`（运行条件数组，缺省显示未知）、`retire`（自由文本回看提醒）。遗留字段、未识别字段或解析失败会保留路径与原文于 `notes` 中提示，不阻止查询或执行。

初始共享分类为`产品行为`、`存储与文件`、`平台运行`、`验证工具`、`工程约束`，可多选并自由补充，不设分类审批或准入等级。

## 集合、相关选择与提交钩子

- **`related`**：默认合并暂存、未暂存与未忽略新增文件路径（`--staged-paths` 仅取暂存路径，重命名同时考虑旧新路径），按 [配置](../ops/testing.json) `relatedRules` 计算并集并去重；所有执行均读取当前工作区并在报告标明 `workspace`。Markdown 与普通文本不触发产品测试；无匹配检查时退出 `0` 并报告“无相关检查”。
- **`quick`**：`frontend-unit`、八入口校准、`selfcheck-plugins` 与 `selfcheck-diagnostics` 的手动便利集合，不自动叠加到每次提交。
- **`full`**：包含四项文档守卫、`governance-unit`、前后端类型检查、模板/文案/样式检查、八入口校准、两项宿主自检、`frontend-unit` 与 `frontend-build`；`doctor`、`refdiff`、`styleguide` 等保持显式按需。
- **提交与推送钩子**：[.githooks/pre-commit](../.githooks/pre-commit) 先运行四项文档与卫生守卫，再调用 `testGuard.mjs hook` 转发 `related --staged-paths`；[.githooks/pre-push](../.githooks/pre-push) 运行 `npm run ci`（`full`）。

## 结果语义与退出机制

[调度器](../ops/scripts/testRun.mjs) 与 [结果判定](../ops/testing/outcomes.mjs) 如实保留命令、参数、工作目录、耗时、原始退出码与输出（落盘已忽略的 `logs/testing/`），默认不再计算全仓源码指纹：

- `passed`（集合退出 0）：框架或结构化脚本报告用例通过且退出 0；保留 `passed`/`skipped` 计数，部分合法跳过不改判失败。Node TAP 的 TODO／SKIP 指令不因出现 `not ok` 被单独判失败，真实失败和非零退出仍保留。
- `completed`（集合退出 0）：无结构化结果程序退出 0，或框架退出 0 但零用例/全部跳过；明确不声称业务断言通过。
- `diagnostic-complete`（退出 0）：诊断类运行器完成采集，不作业务通过声明。
- `failed`（集合退出 1）：断言失败、报告明确失败（不被退出 0 覆盖）或程序非零退出，保留原始退出码。
- `environment-error`（集合退出 2）：启动失败、配置缺失、超时、清理失败，或 `expectedBranches` 校准分支缺失/跳过/重复/零断言。
- `interrupted`（退出 130）：收到 `SIGINT`/`SIGTERM` 时中止后续调度、收尾当前子进程并记录未执行范围。

任意测试均可直接退出，无需替代、覆盖证明或批准；`retire` 仅作注意力提醒。退出时按实际需要清理调用入口与专属资源，删除文件沿用项目回收纪律。
