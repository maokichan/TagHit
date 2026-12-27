# trash/ —— 删除暂存登记表

> 职能：删除即移动至此保可恢复，登记供审计。本目录豁免文档门控（docIndex/docGuard 不扫 trash/），条目不再维护；路径写法仍守仓库相对口径（见 `ops/AGENTS.md`）。

| 原位置 | 移入事由 |
|---|---|
| `docs/HANDOFF.md` | 一次性交接快照，自述「git log 晚于锚点提交即视为已过时，应删」（锚点 `a38004c`）；v0.3.1 收尾时按此销毁，移入保可恢复（提交 b02003c） |
| `README.md` → `README-2026-08-快照.md` | 工作区残留的旧版全文（快照自称记录时间 2026-08-22，blob 不存在于本仓任一提交——来源为仓库外的档案还原），误覆盖活体入口文档被还原前移入存档；开发者确认系其 git 操作所致 |
| `docs/ARCHITECTURE.md` → `ARCHITECTURE-2026-08-快照.md` | 同上——旧版"项目进展与架构文档"全文（含盘符绝对路径一处，存档时已按 repoGuard 口径改 `<仓库根>` 占位）；活体版 = HEAD 的"架构活体文档" |
| `docs/CONTEXT.md` | 退役：「两文档托管项目全部状态」的形态被开发者否决——进度与交接托管面取消，状态完全分布化（能力事实住所属能力文档，随代码更新）；托管事实经认领批落位（ARCHITECTURE / src·frontend·plugins 各入口 / frontend/docs/ 五篇 / README / 根 AGENTS §六），残余叙事由 git 历史承载 |
| `docs/DECISIONS.md` | 退役：同上裁决——裁决事实不设中心基线，现行规范事实住所属能力文档（含 parked 项归 TODO 远期区），论证层在 `.agents/notes/`；正文 D 编号仅为本存档的行号残留，**无活体引用**（各裁决现行事实已认领至能力文档，笔记按引用即链接直链现住址） |
| `ops/console.mjs` | 退役：治理看台引擎（契约自声明注册表 + 链编排/参数覆写/豁免装载 + CLI 与静态 WebUI）——开发者裁决其机制与建模不正确（未对「脚本本身」良好建模：持久化、执行编排、维护机制缺位，开发混杂开发模型的业务上下文），看台机制由另一项目继承实现、TagHit 未来被吸收而非自建（论证见 `.agents/notes/rejected/process/` 两篇）。守卫链本体不动，回归独立直跑 |
| `ops/console.json` | 退役：看台定义存储（职能/工序/脚本三层 + 豁免收编）——同上裁决；豁免数据逐字迁回 `ops/exemptions.json`（比对一致无漂移），链/参数编排随看台废弃 |
| `ops/console.html` | 退役：看台静态 WebUI（127.0.0.1 职能工作台）——同上裁决 |
| `ops/launcher.mjs` | 退役：看台启动器（dev 一键并入件 + runCmd/portFree 原语）——同上裁决；dev 一键回归 `scripts/dev.mjs`（自本表移出、原位恢复） |
| `ops/lib/opsconfig.mjs` | 退役：契约块解析 + 存储覆写装载器（存储缺失回退默认）——同上裁决；参数默认值回归脚本内常量、豁免回归 `ops/exemptions.json` 直读 |
| `ops/scripts/stage-dist.mjs` | 退役：pack 装配的归置工序拆出件（看台 `pack` 职能的一步）——同上裁决；装配工序回归 `scripts/pack.mjs`（自本表移出、原位恢复） |
| `docs/maintenance-delegation.md` | 退役：首轮自主维护总委托（路由第 1–4 批实施并已产出相应代码与文档改动；首轮验收未通过，后续返工由 `docs/maintenance-rework-delegation.md` 接管） |
| `docs/testing-delegation.md` | 退役：首轮第 1 批「测试机制集中化」委托文档；规范已归口 `docs/testing.md` 与测试维护技能，验收返工需求已并入返工委托 |
| `docs/documentation-delegation.md` | 退役：首轮第 2 批「文档纪律自足」委托文档；规范已归口 `docs/documentation.md`，规则核对与试写取证要求已并入返工委托 |
| `docs/consistency-delegation.md` | 退役：首轮第 3 批「全局文档与注释一致性审查」委托文档；逐面核对清单与结果随返工委托一并交付 |
| `docs/implementation-audit-delegation.md` | 退役：首轮第 4 批「契约驱动实现逐面审查与修复」委托文档；既有修复与返工要求已并入返工委托 |
| `ops/testing/styleguide.review.json` | 退役：取消测试复核指纹门控后移入存档；样张视觉仍按需人工目视（见 `docs/testing.md`） |
| `docs/testing-assessment.md` | 一次性测试系统减负改造委托已验收，长期规则归 `docs/testing.md` 与测试维护技能，决策归可见性、分类与退出提醒笔记；移入保可恢复，不再维护 |
| `frontend/src/renderer/src/__tests__/viewLifecycle.test.ts` → `frontend-tests/viewLifecycle.test.ts` | 退出自制 SFC 源码改写、动态执行与生命周期替身；实际页面行为直接由 Vue 编译插件、内存渲染器与 Pinia 驱动，保留真实异步竞态场景，不维护测试专用加载器 |
| `frontend/src/renderer/src/__tests__/itemStore.test.ts` → `frontend-tests/itemStore.test.ts` | 工作区目录范围场景并入页面测试，共用 API 与 Pinia 夹具，退出独立的窗口窄桥替身与重复初始化 |

> 附注：运行态 `ops/.console-state.json`（未跟踪、gitignore）随看台退役一并移入本目录（`console-state.json`），不留孤儿。
