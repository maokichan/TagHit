# trash/ —— 删除暂存登记表

> 职能：删除即移动至此保可恢复，登记供审计。本目录豁免文档门控（docIndex/docGuard 不扫 trash/），条目不再维护；路径写法仍守仓库相对口径（见 `ops/AGENTS.md`）。

| 原位置 | 移入事由 |
|---|---|
| `docs/HANDOFF.md` | 一次性交接快照，自述「git log 晚于锚点提交即视为已过时，应删」（锚点 `a38004c`）；v0.3.1 收尾时按此销毁，移入保可恢复（提交 b02003c） |
| `README.md` → `README-2026-08-快照.md` | 工作区残留的旧版全文（快照自称记录时间 2026-08-22，blob 不存在于本仓任一提交——来源为仓库外的档案还原），误覆盖活体入口文档被还原前移入存档；开发者确认系其 git 操作所致 |
| `docs/ARCHITECTURE.md` → `ARCHITECTURE-2026-08-快照.md` | 同上——旧版"项目进展与架构文档"全文（含盘符绝对路径一处，存档时已按 repoGuard 口径改 `<仓库根>` 占位）；活体版 = HEAD 的"架构活体文档" |
| `docs/CONTEXT.md` | 退役：「两文档托管项目全部状态」的形态被开发者否决——进度与交接托管面取消，状态完全分布化（能力事实住所属能力文档，随代码更新）；托管事实经认领批落位（ARCHITECTURE / src·frontend·plugins 各入口 / frontend/docs/ 五篇 / README / 根 AGENTS §六），残余叙事由 git 历史承载 |
| `docs/DECISIONS.md` | 退役：同上裁决——裁决事实不设中心基线，现行规范事实住所属能力文档（含 parked 项归 TODO 远期区），论证层在 `.agents/notes/`；正文 D 编号仅为本存档的行号残留，**无活体引用**（各裁决现行事实已认领至能力文档，笔记按引用即链接直链现住址） |
| `ops/exemptions.json` | 收编：豁免单点并入治理看台定义存储 `ops/console.json`（逐字迁移，语义不变）；守卫改经装载器按名取用，豁免与链/参数同库单点 |
| `scripts/dev.mjs` | 并入：dev 一键逻辑原样并入治理看台启动器 `ops/launcher.mjs`（行为不变），`npm run dev` 改指启动器；本文件原逻辑由其 `dev()` 承载 |
| `scripts/pack.mjs` | 职能化：装配工序搬进看台定义存储 `ops/console.json` 的 `pack` 职能（bundle → i18n 门控 → 构建 → 归置 → electron-builder，行为不变），`npm run pack` 改指 `console run pack`；归置工序独立立契 `ops/scripts/stage-dist.mjs`。职能定义成为打包工序的唯一真理，本文件退役保可恢复 |
