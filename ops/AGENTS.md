# ops/ —— 仓库治理（agent 子树入口）

> 本目录只放**仓库治理**脚本：守卫与声明，防的是仓库因 agent 而变形——路径泄漏、密钥入库、
> 文档膨胀、文档与事实脱钩。业务与校准脚本在 [scripts/](scripts)（校准场景、dev 一键、自验），两者分治。
> 红线全表在根层入口文档 §二；文档地图与洗文口径见 §四 与 docGuard 头注。

## 脚本（Guard 族挡提交报错自带修法；对账类只体检不挡）

| 脚本 | 拦什么 |
|---|---|
| [`docIndex`](scripts/docIndex.mjs) | md 链接向上（祖先）或出仓 = 拦；「提及未成链接」（提及既引用违规）= 观测期 notice、转换批清零后 hook 拦截；已知根段开头而解析失败的提及 = check 模式 notice；被引用事实变了而引用它的文档没动 = 提醒不拦 |
| [`repoGuard`](scripts/repoGuard.mjs) | 绝对路径（三形态，只扫文档/配置扩展）与 API key（八类，扫全部文本源）= 拦；密钥命中不回显；`<占位符>` 豁免 |
| [`docGuard`](scripts/docGuard.mjs) | Markdown 行数超上限 = 拦（入口类硬上限 80、其余 300；上限表见其头注，新增入口文档先登记）；单行可见文本超 200 字符 = 拦（链接目标与代码块不计，不设行级豁免——段落墙从行数门控漏掉，这里堵住）。代码事实块计 1 行（机器产物不占散文预算） |
| [`codefact`](scripts/codefact.mjs) | 代码事实生成器：契约形状事实（类型/签名/端点）从源码 AST 直抽进文档 `codefact` 块；`hook` = 块与代码不同步（陈旧）= 拦，`npm run gen:codefact` 重新生成；docIndex 探针掩块、docGuard 块计 1 行 |
| [`refdiff`](scripts/refdiff.mjs) | 不挡——引用对账钓竿：链接形态转换批后对基线跑链接计数差，钓「基线有而工作树缺失」；计数法有同数错挂盲区，完整性以入口面人工目检兜底（口径见脚本头注） |

## 门控链（pre-commit；clone 后一次性激活 `git config core.hooksPath .githooks`）

`set -e` 语义（[.githooks/pre-commit](../.githooks/pre-commit) 只调看台）：步序定义住 [console.json](console.json) 的 `pre-commit` 职能
（docIndex hook → repoGuard → docGuard → codefact hook），任一失败即中止提交；push 前另有
`npm run ci` 全链（[.githooks/pre-push](../.githooks/pre-push)，经 `ci` 职能）。`--no-verify` 是人类的绕行特权，agent 不用——
门控为纪律而设，不是安全机制。体检：`node ops/console.mjs run report`（soft 职能全量观测）。
**文件级豁免单点登记 [`console.json`](console.json)**（path + guards + reason）——
各守卫按名取用；加豁免只改登记一处、理由随行可审计，守卫脚本内不散落硬编码（豁免堆积
即门控失效的前兆，每条都过目）。行级规则（注释剥离等）是探针机制内部规则，不在登记表。

## 路径红线（repoGuard 的口径依据）

- 所有路径一律仓库相对：命令示例从仓库根运行；指代仓库根写 `<仓库根>` 占位。
- 引用仓库外文件属越权动作：改写为指认来源的相对引用，或删除。
- 密钥检出 = 立即移出并轮换；`<占位符>` 是文档示例的合法形态。
- 路径形态本身是讨论对象时（如盘根边界 `<盘>:` vs `<盘>:/` 的裁决残留），写 `<盘>` 占位。

## 提及既引用（docIndex 的口径依据；引用治理操典法条）

- **有路径就算跟踪**：文档内任何路径形提及（md 链接、反引号、裸路径，含代码块内工具路径）
  都是对该文件/目录的跟踪边，无显式语法。被引用文件进了暂存区而引用它的文档没动 → commit
  时漂移提醒（不拦截）。解析顺序 = 文档目录 → 各级祖先 → 仓库根；单段路径（根层泛指）、
  glob/模板、gitignored 运行时路径不作边。
- **提及既引用**：凡解析到仓库实物的提及一律 md []() 链接形态（人可点、可机检；显示文本
  保持仓库相对路径，目标按文档所在目录相对解析）；反引号壳、裸路径、裸文档名是违规形态。
  豁免 = 围栏代码块、链接目标本身、模板/占位符、glob、gitignored 路径、解析不到实物的散文词
  （代码标识符、命令串不是引用）。门控两步：check 模式 notice 全量报出（观测期），转换批清零
  后 hook 翻拦截（docIndex 内 MENTIONS_BLOCKING）。
- **引用方向只管 md 链接**：**向上一概非法**——目标解析到引用文档祖先目录（含仓库根与根层
  单件 AGENTS/README/TODO）一律删除或改写为不含路径 token 的中文替称（如「唯一待办清单」
  「风格基线」）；竖直导航由入口链承担，下层不回指上层。跨子树（兄弟目录）链接合法。
- **失效引用探针**：已知根段开头（`src/` `frontend/` `docs/` `ops/` [scripts/](scripts) `plugins/`
  `.agents/` `.githooks/`）而解析失败的提及 → notice——文档与现实的脱钩从这里显形，发现即修。

## 看台与脚本档（[console.mjs](console.mjs) · [launcher.mjs](launcher.mjs)）

**域词汇**（治理域三词，不入产品 GLOSSARY）：**职能** = 面向使用者的能力对象（打包/体检/门控），
可编辑、可定序、新建后点按钮执行；**工序** = 职能内的有序步，步型 script（已立契脚本）|
fn（子职能嵌套，防环）| cmd（原始命令经启动器）；**脚本** = 工序的立契执行者。
动态 = 定义态可编辑（改存储 → git 审计）；运行期编排不做——「提交那一刻门是什么」必须可回答。

- **契约自声明**：脚本头注 `ops-contract` 块 = name / family / purpose / describe / invoke / modes
  ＋ params 默认值（单一真理住头注，代码体内不留常量）；看台扫描文本源抽块成注册表（纯文本
  抽取，脚本不被 import 不被执行）。family 由脚本自声明（guard/probe/tool/launcher/console），
  目录分治对看台无意义；未立契脚本可见可跑不受管。
- **定义存储 [console.json](console.json)**：functions（职能＝title/describe/soft/工序列）
  ＋ params（整值覆写，键须在该脚本契约中）＋ exemptions（豁免单点）。运行态
  `.console-state.json`（gitignored，只记事实）。健康体检：`node ops/console.mjs check`。
- **CLI（agent 面）**：`node ops/console.mjs ls|show|fn|run|exec|check|ui [--json]`（fn 清单/档；
  run 执行职能）；WebUI（开发者面）：`node ops/console.mjs ui` → http://127.0.0.1:7817
  （职能工作台为主面；127.0.0.1 绑定，无鉴权）。
- **预置职能**：`pre-commit`（提交门控，钩子自动调）、`report`（治理体检，soft）、`pack`
  （打包装配全工序，`npm run pack` 同源）、`ci`（全链 CI，`npm run ci` 与 pre-push 同源）。
- **启动器 [launcher.mjs](launcher.mjs)**：dev 一键与 spawn 胶水（Windows shell 包装、树杀、端口
  双栈探测）住它，看台的执行底座；`npm run dev` 指它。
- 守卫调口径：改契约块默认值（校准类），或存储覆写（不动代码）；机制类（密钥正则、探针算法）
  住代码不改参数。机制全文见 [console.mjs](console.mjs) 头注。
