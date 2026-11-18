# 决策：治理看台（脚本治理的控制面长在 TagHit）

Status: rejected — 并没有对脚本本身是什么进行良好的建模，持久化，执行编排，维护机制……整一个看台的开发混杂着开发模型的业务上下文，专事专办，此看台已经被另一项目继承，未来taghit将会被吸收，而不是自建

## Problem

治理网络的四个面散落四处：守卫的契约与参数默认值是代码内常量（改上限=改代码）；编排链硬编码
在 [.githooks/pre-commit](../../../../.githooks/pre-commit) 的 shell 里（步序不可见、不可调、无运行记录）；豁免虽单点登记在
exemptions.json 但与守卫代码两侧维护；脚本是否受管、上次何时跑过、什么口径——全靠读源码头注。
仓库里有两个物种在共同工作，治理网络本身却没有管理面：每加一个守卫、每调一次上限，都是一次
散兵游勇式的代码手术。

## Decision

看台与启动器两个脚本，长在 `ops/`：

- **看台（console）** = 管理面：扫描仓库文本源抽取脚本头注的 ops-contract 契约块成注册表
  （立契即可编排/配参/豁免；未立契=可见可跑不受管）；编排链、参数覆写、豁免单点住
  [ops/console.json](../../../../ops/console.json)（版本化）；运行态住 `ops/.console-state.json`
  （gitignored，只记事实）；CLI（ls/show/chains/run/exec/check/ui）给 agent，静态 WebUI
  （console.html，127.0.0.1 无鉴权）给开发者。
- **启动器（launcher）** = 执行胶水：dev 一键（原 dev 脚本已退役入 trash，逻辑原样并入）与 spawn 怪癖
  （Windows shell 包装、树杀、端口双栈探测）归它；看台 import 其原语执行链步，不双 spawn。
- 五守卫换芯：上限表、宽度门、探针口径、扫描扩展名全部改为契约参数（默认值只住头注，单一
  真理），豁免经装载器（[ops/lib/opsconfig.mjs](../../../../ops/lib/opsconfig.mjs)）按名取用；
  守卫独立直跑与经看台执行读到同一份配置。pre-commit 换芯为 `console run pre-commit`
  （链定义单点进存储，[.githooks/pre-commit](../../../../.githooks/pre-commit) 只调看台）。

## Alternatives considered

- **per-script manifest 文件**（插件生态同构）：被放弃——多一套文件就多一类漂移（manifest 与
  脚本脱钩），且违背「不创造多余文件」；契约住脚本头注体内，漂移在构造上不可能，codefact 的
  「事实与主体同住」同一法。
- **信任分级/收编门**（TuRead 口径：脚本默认不信任、审查后收编）：被放弃——TuRead 的不信任
  恰是缺治理时代的产物；看台本身就是治理，面向开发者自用，上台即可见即可操作，不设官僚流程。
- **看台先做 WebUI 后做 CLI**：被放弃——CLI 是 agent 的调用面，先有 CLI 则看台落地当天即可
  被 agent 使用；WebUI 长在稳定引擎上，避免 API 被迫跟着 UI 返工。
- **业务/运维脚本分目录二分**：不进看台——目录分治对看台无意义，family 由脚本契约自声明
  （guard/probe/tool/launcher/console），多项目实践已证明二分是假的选择。

## Consequences

- 得：编排/参数/豁免从代码手术变为存储编辑（人可点、机可查、提交可审计）；运行态可观测
  （上次何时跑、过没过、多久）；agent 与开发者面对同一管理面；守卫配置漂移类疾病断根。
- 代价：`ops/` 从「零依赖守卫三件套」长成含 WebUI 的子树（仍零 npm 依赖、无原生模块——治理
  工具必须在最烂环境能跑）；pre-commit 单点依赖看台（守卫仍可直跑兜底）；契约块文法是自造
  的最小方言（解析器 ~60 行，配平计数不识别字符串字面量，参数值内禁不成对 ASCII 括号）。
- 未做（后续增量见 TODO 工程化区）：ci 全链接管进存储、WebUI 流式输出、校准族立契、跨仓泛化
  （看台现在长在 TagHit，泛化是其自身演化的事，不在本仓预建模）。
