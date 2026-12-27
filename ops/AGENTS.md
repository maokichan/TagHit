# ops/ —— 仓库治理（agent 子树入口）

> 本目录只放**仓库治理**脚本：守卫与测试调度，防仓库因 agent 变形（路径泄漏、密钥入库、文档膨胀、事实脱钩、测试失管）。
> 业务与校准脚本在 [scripts/](../scripts)。**文档写作、引用、豁免与门控验收细则唯一权威在 [documentation.md](../docs/documentation.md)**，
> 测试流程、可见性与调度规范唯一权威在 [testing.md](../docs/testing.md)。

## 脚本（Guard 族挡提交报错自带修法；体检/对账类不阻断）

| 脚本 | 职责 |
|---|---|
| [`docIndex`](scripts/docIndex.mjs) | 路径跟踪、提及既引用、禁止向上祖先回指与出仓；`hook` 阻断违规并输出 `⚠` 漂移提醒 |
| [`repoGuard`](scripts/repoGuard.mjs) | 绝对路径（文档/配置扩展）与八类密钥（全部文本源）拦截，命中不回显 |
| [`docGuard`](scripts/docGuard.mjs) | 入口硬上限（80）/普通默认（300）行数与单行 200 可见字符上限门控 |
| [`codefact`](scripts/codefact.mjs) | AST 抽取契约/实体形状入 `codefact` 块；`check`/`hook` 阻断陈旧块，`npm run gen:codefact` 刷新 |
| [`refdiff`](scripts/refdiff.mjs) | 不阻断——相对基线统计 Markdown 链接计数差，辅助核对转换批漏链 |
| [`testGuard`](scripts/testGuard.mjs) | 测试发现、分类查询、提示性体检与 `hook` 转发（`related --staged-paths`） |
| [`testRun`](scripts/testRun.mjs) | 依 [testing.json](testing.json) 执行单项、集合或 `related` 选择，保留输出与结果判定 |
| [`typecheck`](scripts/typecheck.mjs) | 统一执行后端五层与前端两套 TypeScript/Vue 静态类型检查 |

## 门控链与工具

- **pre-commit**（clone 后激活 `git config core.hooksPath .githooks`）：[.githooks/pre-commit](../.githooks/pre-commit) 以 `set -e` 串联
  `docIndex hook` → `repoGuard` → `docGuard` → `codefact hook` → `testGuard hook`；`--no-verify` 为人类绕行特权，agent 禁用。
- **pre-push**：[.githooks/pre-push](../.githooks/pre-push) 调用 `npm run ci`（即 `testRun.mjs full`）。
- **文件级豁免**：唯一登记处 [exemptions.json](exemptions.json)（`path` + `guards` + `reason`），脚本内不硬编码白名单。
- **本地 agent 工具链**：[serena-agent.md](serena-agent.md) —— Serena MCP 配置、用法与交接边界。
