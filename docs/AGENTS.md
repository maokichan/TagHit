# docs/ —— 项目级文档（agent 子树入口）

> 本目录 = 三件套（ARCHITECTURE / GLOSSARY / STYLE）与维护规范。
> 全局文档地图在全局入口文档 §四；**写或改任何文档之前，必读权威规范 [documentation.md](documentation.md)**。

## 归属与索引

- 架构与机制事实 → [ARCHITECTURE.md](ARCHITECTURE.md) · 领域词表 → [GLOSSARY.md](GLOSSARY.md) · 渲染层视觉 → [STYLE.md](STYLE.md)
- 文档维护权威规范（预算、引用、豁免、快照、门控命令语义）→ [documentation.md](documentation.md)
- 测试流程与可见性规范 → [testing.md](testing.md)
- 维护验收补证与守卫修复 → [maintenance-rework-delegation.md](maintenance-rework-delegation.md)（剩余范围与复验标准）
- 文档退出机制补充 → [document-lifecycle-delegation.md](document-lifecycle-delegation.md)（独立任务；完成验收后退出日常入口）
- 组件行为规格 → [frontend/docs/](../frontend/docs) 五篇、[mechanism.md](../plugins/mechanism.md) · 决策论证 → [.agents/notes/](../.agents/notes)

## 核心纪律摘要（细则见 [documentation.md](documentation.md)）

- **单点权威与按需披露**：入口只放指针、红线与速查，细节下沉专项小文档；**进度不设全局页**，状态随代码与能力文档走，待办只记唯一待办清单。
- **代码事实托管**：契约形状事实（字段/签名/端点/实体）由 `codefact` 从源码 AST 生成，散文只写判定与意图，不手抄形状。
- **入口与普通文档预算**：入口类硬上限 80 行（新增入口先在 [docGuard.mjs](../ops/scripts/docGuard.mjs) 登记），普通文档默认 300 行（无需登记）；单行可见文本上限 200 字符。
- **洗文与 slop 清单**（超限或定期对照源码核对）：删去重复规则、层外历史、实现状态注记（"已实现！/future:"）、手抄清单、推理转写、比喻生造词、段落墙与强调通胀；被取代口径直接退役进 git 历史，文档与代码不一致须核实并报告。
