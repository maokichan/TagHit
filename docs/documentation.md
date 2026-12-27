# TagHit 文档维护规范

本页是全项目文档写作、引用、预算、豁免与门控验收的单一权威说明。写作者只读本页及所属子树入口即可完成合规编写与验证，无需翻阅守卫源码。

## 一、事实归属与同步

| 事实类别 | 权威落点 | 同步义务 |
|---|---|---|
| 架构、分层、端口约定、渲染层词汇、字节闸门 | [ARCHITECTURE.md](ARCHITECTURE.md) | 改架构、契约或机制时同步 |
| 领域实体、关系、衍生语义词汇 | [GLOSSARY.md](GLOSSARY.md) | 新增或变更领域概念时同步 |
| 渲染层视觉原则、token、组件类名录、例外清单 | [STYLE.md](STYLE.md) | 改样式规范或核心类名时同步 |
| 界面文案英译术语 | [TERMS.md](../frontend/src/renderer/src/i18n/TERMS.md) | 新增/修正 UI 英文术语时同步 |
| 契约类型字段、方法签名、IPC 端点清单 | 文档内 `codefact` 生成块 | 改源接口后跑 `npm run gen:codefact` |
| 组件当前行为与页面边界 | [frontend/docs/](../frontend/docs) 五篇、[mechanism.md](../plugins/mechanism.md)、`plugins/<dir>/` | 改组件/插件行为时同步 |
| 上手方式、项目简介与自诊断说明 | 仓库根 README | 装配或启动入口变化时同步 |
| 唯一待办与 parked 远期项 | 仓库根待办（插件自持记 `plugins/<dir>/TODO.md`） | 新增待办登记；完成即删除条目 |
| 决策论证、候选对比与被放弃方案 | [.agents/notes/](../.agents/notes)（三态：`proposed`/`implemented`/`rejected`） | 重大决定先查旧笔记再落笔 |
| 测试流程、集合与分类配置 | [testing.md](testing.md)、[维护 skill](../.agents/skills/taghit-testing-maintain/SKILL.md)、[testing.json](../ops/testing.json) | 增删改运行器或调整选择规则时同步 |
| 运行结果、日志与临时核对证据 | 已忽略的 `logs/testing/` 与 `build/` | 不入长期文档，不设全局进度页 |
| 已退役文件归档 | [trash/](../trash) 登记于 [trash/README.md](../trash/README.md) | 删除文件即移入并登记事由 |

历史叙事、执行流水账与正文日期（`yyyy-mm-dd`）不进活体文档正文；版本演进由 git 历史承载，决策提出日期仅编码在笔记文件名中。

## 二、文档预算（行数与可见行宽）

- **入口/索引族硬上限 `80` 行**：仅用于全局及各子树入口、决策日志入口（均在 [docGuard.mjs](../ops/scripts/docGuard.mjs) `DOC_LIMITS` 登记，含根入口、文档子树入口、各代码与治理子树入口及笔记入口共十份）。**新增入口文档前必须先登记硬上限**。
- **普通文档默认上限 `300` 行**：专项规范、feature 文档、笔记、待办等采用默认上限，**无需逐篇登记**。
- **行数计数口径**：按总行数（末尾空行不计）；**`codefact` 生成块整块只计 `1` 行**（不占散文预算）。
- **单行可见宽度上限 `200` 字符（无行级豁免，表格行同样受限）**：
  - 计入：Markdown 链接的**显示文本**、普通散文、表格分隔与单元格内容、**行内反引号**内容。
  - 不计：Markdown 链接目标括号内路径、HTML 注释 `<!-- ... -->`、围栏代码块（```` ``` ```` 内整块跳过行宽检查，但仍计入文件总行数）。
- **超限修法**：禁止放宽上限或塞入单行段落墙。行数超限须对照源码“洗文”（删冗余形容词、推演过程与过时注记）或拆分为专题小文档；行宽超限应在句界拆行或拆列表项。

## 三、引用语法与方向纪律

1. **提及既引用（已启用阻断）**：散文（含标题与表格）中凡解析到仓库内已有文件或目录（含 `/` 或带 `.md`/`.ts`/`.mjs` 等 1–4 位扩展名且非 gitignored）的提及，**必须写成 Markdown 链接**；显示文本保持仓库相对路径或中文词，链接目标相对**当前文档所在目录**解析。
   - 解析顺序：由当前文档所在目录 → 各级祖先目录 → 仓库根依次查找首个存在实体；无扩展名路径会再尝试 `.md`、`.ts`、`.mjs`。
   - **文件名解析陷阱**：即使不写目录前缀，裸写或单反引号包裹带扩展名的文件名（如“入口文档”写成具体文件名）也会按同目录优先解析；若需指代上级文档，必须改用中文替称。
   - **正反例（链接语法示例须放围栏代码块，勿用单反引号包链接形态或真实路径）**：

```markdown
反例：直接写 ops/testing.json、用单反引号包单一路径、或在反引号里套 [配置](../ops/testing.json)
正例：[配置](../ops/testing.json) 或 [testing.json](../ops/testing.json)
```
2. **引用方向纪律（只查 Markdown 链接）**：
   - **禁止向上指向祖先目录或仓库根单件**。竖直导航只由上层入口向下分配。
   - **替代写法**：下层引用上层文件时，改写为不含路径 token 的中文替称（如“全局入口文档”“唯一待办清单”“风格基线”）；根层文档之间互链为平级，合法；跨子树兄弟目录互链合法。

```markdown
非法向上链接（在子树内写指向根入口或根待办的相对链接）：会被 docIndex 拦截
合法跨子树链接（在 ops/ 下）：[测试流程](../docs/testing.md)
```
3. **禁止仓外链接**：链接目标经相对解析后不得超出仓库根目录（`..` 出仓直接拦截）。
4. **失效引用**：以已知根段（`src/`、`frontend/`、`docs/`、`ops/`、`scripts/`、`plugins/`、`.agents/`、`.githooks/`）开头、非 gitignored 且解析不到实体的路径，会在 `docIndex check` 报疑似失效引用提醒，发现即核对修正。

## 四、特殊文本与边界汇总

| 文本形态 | docGuard（行数/行宽） | docIndex（方向/跟踪/提及） | repoGuard（绝对路径/密钥） |
|---|---|---|---|
| 围栏代码块（```` ``` ````） | 计行数，**不计行宽** | **豁免**提及既引用与码内链接；其中路径仍记跟踪边，且**不豁免 Markdown 链接方向检查** | **不豁免**（严禁真实盘符路径与密钥） |
| 含空格行内命令（`` `node a/b.mjs` ``） | 计入行宽 | **豁免**提及既引用（但仍禁止内含 `](` 链接形态） | **不豁免** |
| 无空格单个行内路径（`` `ops/a.mjs` ``） | 计入行宽 | **拦截**（解析到实体即须改 Markdown 链接） | **不豁免** |
| Markdown 链接目标 `(... )` | **不计行宽** | 仅检查方向与仓内范围 | **不豁免** |
| `codefact` 标记块 | **整块计 1 行**，不计行宽 | **整块豁免**（由 `codefact` 校验） | **不豁免** |
| `<占位符>`（如 `<盘>`、`<仓库根>`） | 正常计数 | 紧接 `<` 的模板前缀豁免 | 合法占位写法（路径/密钥样例用） |
| `*` glob / `.gitignore` 路径 | 正常计数 | **豁免**跟踪边、失效探针与提及 | 仍受密钥扫描（文档/配置受绝对路径扫描） |

## 五、路径、卫生与合成示例

- 共享文档与配置内所有路径必须写**仓库相对路径**，命令默认从仓库根运行；讨论根路径或盘符形态时写 `<仓库根>`、`<盘>:`、`<工作区根>` 占位（如 `<盘>:/dir/file.txt`）。
- 绝对路径规则（Windows 盘符、Unix 家/系统目录、git-bash 挂载路径 `/x/...`）仅扫描 `.md` `.txt` `.json` `.yml` `.yaml` `.toml` `.ps1` `.sh`。
- 密钥模式扫描上述配置文档及 `.mjs` `.cjs` `.ts` `.tsx` `.vue` `.go`（不含普通 `.js`，以 [repoGuard](../ops/scripts/repoGuard.mjs) `ABS_EXT`/`KEY_EXT` 为准）。
- 密钥命中时不回显密钥文本；所有文档示例与测试夹具一律使用合成数据或 `<占位符>`，禁止粘贴真实密钥、本机绝对路径或日常用户库路径。

## 六、扫描快照与“何时受检”

- **文档与卫生四守卫**（`docIndex`、`repoGuard`、`docGuard`、`codefact`）：通过 `git ls-files` 获取**已跟踪与已暂存**文件列表，再读取**工作区文件**内容检查。
  - **关键后果**：新建但未 `git add` 的 `.md` 文件**不会进入上述四守卫扫描**。试写或新增文档后，必须先 `git add` 暂存（或在隔离临时 Git 索引中 `git add`）才能接受真实门控检验。
- **测试查询与钩子**（`testGuard`）：`list`/`check` 扫描工作区非忽略源码与框架配置；`hook` 转发 `testRun related --staged-paths`，按暂存变更路径在当前工作区执行相关检查，不再校验全仓声明、复核或暂存一致性。
- **概念区分**：Git 跟踪决定文档守卫可见性；暂存路径决定 `testGuard hook` 的相关选择来源；`.gitignore` 排除运行产物与跟踪边；[exemptions.json](../ops/exemptions.json) 按守卫名控制已跟踪文件豁免。

## 七、测试文档关系与同步

- 规则权威在 [testing.md](testing.md)，操作指南在 [维护 skill](../.agents/skills/taghit-testing-maintain/SKILL.md)，发现配置与选择规则登记在 [testing.json](../ops/testing.json)；独立脚本可用头部 `@test-asset` 声明存在与可选分类。
- 新增或退役测试运行器时同步 [testing.json](../ops/testing.json) 即可；**不得在入口或普通文档里复制第二份手工资产清单**。

## 八、命令语义、验收与豁免维护

| 命令 | 性质 | 退出语义与用途 |
|---|---|---|
| `node ops/scripts/docIndex.mjs check` | 体检 | 引用合规且无结构错退 `0`；存在「提及未成链接」仅打印 `▣` 提示不阻断（**不可单独作验收**） |
| `node ops/scripts/docGuard.mjs --report` / `repoGuard.mjs --report` | 体检 | 永远退出 `0`，仅输出占有率或违规明细 |
| `node ops/scripts/refdiff.mjs <基线>` | 体检 | 统计相对基线的链接计数差，不代替人工目检 |
| `node ops/scripts/docIndex.mjs hook` | **阻断门控** | 检查方向、仓外与提及既引用，违规即退 `1`；并打印非阻断 `⚠` 漂移提醒 |
| `node ops/scripts/repoGuard.mjs` / `docGuard.mjs` | **阻断门控** | 卫生违规、行数或行宽超限即退 `1` |
| `node ops/scripts/codefact.mjs check` / `hook` | **阻断门控** | `codefact` 块与源码 AST 不同步即退 `1`（跑 `npm run gen:codefact` 刷新） |
| `node ops/scripts/testGuard.mjs check` / `hook` | 体检 / 调度 | `check` 为提示性体检（退出 `0`）；`hook` 转发 `related --staged-paths`，按所选检查结果退出 |

- [.githooks/pre-commit](../.githooks/pre-commit) 按 `set -e` 串联文档与卫生四道阻断门控后调用 `testGuard.mjs hook`；只有**四道文档守卫全部退出 `0`** 才可作为文档合入验收依据。`--no-verify` 仅限人类使用，agent 禁用。
- **文件级豁免**：唯一登记处为 [ops/exemptions.json](../ops/exemptions.json)（`path` + `guards` + `reason`，目录以 `/` 结尾）。守卫脚本内禁止硬编码白名单；围栏代码块、`codefact` 块或 `<占位符>` 豁免属于局部规则，不等于整文件免检。
