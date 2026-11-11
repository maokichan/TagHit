# 决策：FsStat 改三态（exists/absent/unreadable），消失判定遇 unreadable 退出判定

Status: implemented

## Problem

[FsStat](../../../src/ports/filesystem.ts) 原为两态（`exists: boolean`），node 适配器的 stat
catch 一切错误统一报「不存在」——**读不到**的信号（权限/IO/网络盘抖动/杀软锁定）被折叠进
**已消失**的信号。D24「读不到 ≠ 已消失」在采集路径兑现了（walk error 条目 + unreadable 集合），
但[消失判定路径](../../../src/application/scan.ts)拿 `stat().exists` 判生死：walk 之后才变
不可读的文件没有任何信号可排除——keep 策略误标 missing，**discard 策略直接级联删除现存文件
对应的条目**（外部审计 #5 实证误删面）。

## Decision

- 契约改三态 `status: 'exists' | 'absent' | 'unreadable'`（+ 可选 `message`）：
  `absent` = 确证不存在（ENOENT 级）；`unreadable` = 读不到、存否不可判定。
- node 适配器只有 ENOENT 报 `absent`，其余一律 `unreadable`（保守方向：宁误保留不误删）。
- [消失判定](../../../src/application/scan.ts)按 status 分流：`absent` 才交 keep/discard 策略；
  `unreadable` 退出判定并计入新摘要字段 `itemsUnjudged`。
- memory 校准替身的 stat 补同款注入 `unreadableFiles`（与既有 `badFiles` = 采集期
  hash/readHead 失败、`ghostFiles` = 消失三足鼎立），双跑校准得以抵达第三态。
- 全消费方随类型迁移（scan / fileOps / content / host main.ts / s34 断言）——单字段三态
  让半迁移在编译期必红，迁移完整性由 typecheck 逼出。

## Alternatives considered

- **消失判定复用 unreadable 集合口径**（把采集期的不可读集合延伸给判定时刻）：输在
  采集与判定之间仍有 await 间隙，集合覆盖不了「采集时读得到、判定时读不到」的时序失败；
  信号必须随 stat 本身走才全路径闭合。
- **保留 `exists: boolean` + 增 `readable?: boolean` 双字段**：输在两字段可互相矛盾，
  且只查 `exists` 的既有消费方在迁移中编译器抓不住——半迁移静默通过正是审计要防的形态。

## Consequences

- 得：discard 误删面关闭（[s33](../../../scripts/s33-scan-scenario.ts) ⑨⑩ 双跑回归钉死）；
  网络盘抖动/杀软锁定不再误判条目生死；D24 全路径成立。
- 代价：端口形状变更大范围涟漪（编译期一次性成本）；`ScanSummary` 增 `itemsUnjudged`
  （纯增量，不破坏既有断言）。
- 同批落地的关联处置（同源于审计 #5，各自裁决平凡不另立笔记）：工作区删除连带清退役根
  记录（`retiredRoots.workspaceId` 外键实证 bug，[s32](../../../scripts/s32-scenario.ts) ⑥
  双跑回归；记录归属工作区，条目全局保留，在他工作区视角转为无记录残留）；事务纪律与
  裸删除动词语义写入 [store 契约头注](../../../src/ports/store.ts)；migrate 改
  `pragma table_info` 判列存（真失败不再吞、版本位只在成功后写）；`cleanupDetachedItems`
  候选查询移入事务（TOCTOU 收敛）；`extractPath` 解码防护（畸形编码 400）；音频封面回写
  不落 width/height（固有尺寸语义归图片/视频，存量行顺手清零——详情页尺寸行显示 `-`、
  瀑布流音频卡片回中性 4:3，纯外观）。
- 审计遗留设计项（路径大小写口径 / 文件操作两段式 / 认领全文件哈希 / #6 网络存储适配器 /
  #7 多用户缺位）立案仓库 TODO 远期区，动前先立裁决。
