# CraftBody 文档入口

CraftBody 面向 Minecraft Java 1.21.1 玩家，产品包括固定 24 个 MCP 工具、122 个有限意图、多 Bot、Web 管理/开发和第一视角 Viewer。玩家工具根据目标完成准备、执行与收尾；精确参数约束指定维度。管理与开发使用独立契约。

当前实现和未完成项以[README](../README.md)、[覆盖矩阵](coverage.md)及[验证范围](verification.md)为准。设计要求、目录、代表样例和依赖候选不等于运行能力。

## 使用与开发

| 文档 | 内容 |
| --- | --- |
| [启动与关闭](runtime.md) | 实际 CLI、每 Bot 独立工作进程与主进程监督、MCP stdio、配置与 Web 资源绑定 |
| [Web 使用与边界](web.md) | 可运行的离线界面、登录、权限、请求/操作恢复、构建和实际浏览器范围 |
| [配置与身份](configuration.md) | 严格字段、覆盖优先级、单 Bot 投影、秘密解析和登录生命周期 |
| [开发与依赖](engineering.md) | 模块职责、Node/npm、公开依赖闭包、类型/工程/安装检查 |
| [贡献指南](../CONTRIBUTING.md) | 语义审查、针对性验证、内聚变更与资料维护 |
| [维护](maintenance.md) | 缺陷、兼容、依赖更新、责任、恢复和弃用 |
| [版本与回退](release.md) | 安装检查、发行退出条件、兼容和失败恢复 |
| [安全报告](../SECURITY.md)、[许可](../LICENSE-NOTICE.md) | 私密报告渠道与凭据边界、Apache-2.0 根许可及第三方权利 |

## 产品与接口

| 文档 | 内容 |
| --- | --- |
| [架构](design/architecture.md) | 产品边界、模块依赖、状态所有权、会话/世界/控制/库存/事件端口和权限 |
| [玩家实际接口](player-api.md) | 当前处理器、封闭输出 Schema、接受/终态、错误、目录分页和恢复边界 |
| [玩家工具](design/player-tools.md) | 24/122 目录、有限意图、默认执行、精确限制、结果/事务/异常 |
| [Minecraft 1.21.1 能力](design/minecraft-1.21.1.md) | 工作站、组件、农业/实体、武器、驾驶、门户和经验机制 |
| [内核](design/kernel.md)、[动作队列](design/action-queue.md) | 代次、租约、父期限、移动守卫、取消、终态及清理 |
| [连接驱动](design/connection-driver.md)、[有序发送](design/ordered-send.md) | Socket/消息流/领域、最终提交、背压、关闭与恢复 |
| [服务器标签](design/server-tags.md)、[动态注册与维度](design/configuration-registry.md) | Holder、注册序号、NBT、失败锁定、维度几何和读取资格 |
| [实体网络](design/entity-network.md)、[实体与碰撞](design/entity-client.md) | 目标基线、元数据/属性、编号复用、船/潜影贝、骑乘与形状 |
| [运动与流体](design/fluid-environment.md)、[位移碰撞](design/movement-collision.md) | 摩擦、流向、支撑、边界与未知状态 |
| [Component 表达式](design/component-expressions.md)、[领域与文本](design/component-domain.md) | UTF-16/SNBT/路径、样式事件、ItemStack 递归和共享预算 |
| [包体边界](design/wire-preflight.md) | 公开语法、有界预检、自有编码、NBT 保真及兼容回归 |

## 验证与来源

| 文档 | 内容 |
| --- | --- |
| [产品验收](acceptance.md)、[完整能力要求](migration/plan.md) | 逐模块依赖、固定边界、行为效果与发行维护条件 |
| [覆盖矩阵](coverage.md)、[需求矩阵](requirements.json) | 全仓及全周期状态，实际入口、缺项与接受条件 |
| [验证范围](verification.md)、[专用环境](testing.md) | 准确候选、分层证据、世界/账号授权、复位及性能判据 |
| [技术来源](provenance.md) | 固定来源、协议版本与第三方边界 |
| [官方网络观察](../research/protocol/network-item-java-1.21.1.md) | 固定 JAR/mappings、Slot/包体运行和可复跑入口 |
| [协议研究](migration/protocol-research.md)、[准入](migration/protocol-admission.md) | 独立闭包、公开入口、许可及生产准入限制 |
| [Viewer 来源](migration/viewer-source.md) | 唯一上游提交、可重建源码、WASM/素材及完整依赖要求 |
| [策略来源](migration/optimizations.md)、[机器映射](migration/matrices.md) | 技术来源和逐项行为关联；固定移动/流体常量不得放宽 |
| [契约 Schema](../src/contracts)、[工程校验](../tools/validate.mjs)、[回归测试](../tests)、[变更](../CHANGELOG.md) | 本仓技术契约、结构门禁、行为边界和实际技术变化 |

## 唯一目录与 Schema

[player-tool-catalog.json](../src/contracts/player-tool-catalog.json)是 24 个规范名称和 122 个有限意图/执行类型的唯一目录。实际 [playerTools](../src/application/playerTools.js)生成带输出 Schema 与版本的 MCP 目录并分发，现有范围见[玩家实际接口](player-api.md)；禁止旧别名、按 Bot 复制名称或任意任务转发器。

[contract-schema](contracts/contract-schema.json)和[代表样例](contracts/contract-examples.json)仅验证部分最小 ToolSpec/管理/结果/事件/worker 形状。每项意图仍需自己的输入/输出、默认值、预算、替换、取消、目标适配和效果/恢复验证，不能用代表样例宣称 122 项实现。

Schema 引用须完整解析。意图、对象范围、未知字段、枚举/长度和结果白名单都须核验；空 Schema、开放参数、未解析引用和内部对象透传不能作为已支持能力。MCP 投影保留判别和范围约束；混合工具使用保守只读提示。worker 授权只来自可信主进程 IPC，仍需核真实主体、Bot、连接及维度代次。

协议/窗口/物理接入依赖逐项准入和对应反例，Viewer 依赖源码/权利/构建闭包，实机依赖专用环境与复位。条件不足的能力明确不可用，同时继续完成其他独立模块。商业化和 Sites 托管不在当前产品范围。
