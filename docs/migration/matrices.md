# 能力与策略迁移矩阵

[玩家能力矩阵](player-capability-matrix.json)由唯一[玩家目录](../../src/contracts/player-tool-catalog.json)、[工具契约](../design/player-tools.md)和[1.21.1 机制](../design/minecraft-1.21.1.md)生成。它用于分派迁移任务及核对要求，运行模块不读取这些资料。

## 生成与检查

```sh
npm run migration:generate
npm run migration:check
npm run validate
```

修改源定义后重新生成，审查语义差异，再执行检查。检查发现遗漏、重复、未知目标、执行类型错配或定义摘要变化时拒绝通过。生成不会修改规范目录或注册工具。

核对归档来源时显式提供来源仓库目录。

```sh
npm run migration:check -- --source-root /path/to/minecraft-mcp-server
```

此检查仅解析 src/index.js 和 src/multiBotIndex.js 的顶层字面量工具注册，核对 70 个正常单 Bot 工具和 3 个固定网关工具的完整名称集合。动态转发、旧 Web 查询、规划基准和独立测试探针分别分类，不计入固定 MCP 注册数。新增、缺失或重复的来源入口均导致检查失败。普通生成、检查和生产运行不读取外部仓库，也不加载旧服务。

## 玩家能力字段

| 字段 | 用途 |
| --- | --- |
| branches | 122 项规范工具/意图，执行类型来自目录；owner 指向负责实现的模块，requires 列出所需服务 |
| startStage、completeBy | 首次接入安排和全机制验收里程碑；不是当前实现状态，能力仍按实际代码及验收开放 |
| contractSource | 对应工具契约表的文档与行；该定义包含必要输入、真实结果及默认职责，分支 Schema 在实施时补齐 |
| deliveryRequirements | 每个意图需要交付的参数/结果、准备与精确约束、成本、确认、恢复、授权、回归及说明 |
| legacy | 69 个旧 MCP 玩家入口及一项旧 Web 查询的规范目标、保留语义和 source，仅供离线/客户端迁移，不能作为运行别名注册 |
| engineering | 4 个旧管理工程 MCP 入口、规划中的开发基准和独立测试探针，分别标明来源与职责渠道，不进入玩家分发表 |
| mechanisms、workstations | 1.21.1 机制与专用工作站的行为、精确要求、完成含义及所关联分支 |
| documents | 生成依据的内容摘要；避免修改说明后继续使用过期矩阵 |

矩阵安排服务依赖，不要求创建同名公开工具。公共服务以[架构](../design/architecture.md)端口组合，实际实现可以按职责拆分模块。明确对象、槽位、材料、数量和状态不得由准备服务替换。

source 使用 single-bot-mcp、gateway-mcp、web-development、planned-development、test-only。get_action_status 来源为旧 Web 调试查询，run_pathfinder_benchmark 作为开发基准规划保留，contract_queue_probe 属于独立测试设施。这三项分别处理，不纳入 73 个旧正常 MCP 入口。

## 策略字段

[优化机器清单](optimization-catalog.json)与[策略定义](optimizations.md)逐行匹配，记录 45 个语义 ID、分组、目标职责和行为验收。catalogVersion 2 使用 policyRefs 登记 5 条运行策略与执行约束；运动窗口、阈值和路线成本由具体场景选定，执行来源、权限、期限和效果要求继续分别核验。

修改定义时同步修改对应策略记录并保持语义 ID 稳定；阶段任务、实现和用例使用该 ID 关联，不按表格序号或历史源码位置识别策略。

上述检查证明要求映射与资料一致。游戏接入、分支实现、真实效果、性能和完整安全覆盖仍按[模块验收](../acceptance.md)分别完成，矩阵没有支持或验收完成标记。
