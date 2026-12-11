# 来源基线候选依赖

本表保全技术输入中已核过的候选组件及限制，不表示当前项目依赖或准入。根项目精确依赖见[依赖清单](../dependencies.json)，协议研究另有固定闭包和[准入记录](protocol-admission.md)。组件版本仅支持对应来源命题，升级须重新核公开入口、1.21.1 兼容、完整性及许可。

| 候选组件 | 来源版本 | 准入职责 |
| --- | --- | --- |
| minecraft-protocol | 1.66.2 | 游戏连接、协议编解码与底层传输 |
| minecraft-data | 3.113.1 | 版本规则与协议数据 |
| prismarine-registry | 1.12.0 | 版本及动态注册数据 |
| prismarine-chunk | 1.40.0 | 区块、方块和光照结构 |
| prismarine-world | 3.7.0 | 区块集合与只读查询 |
| prismarine-block | 1.23.0 | 方块形状、状态、采掘时间与工具数据 |
| prismarine-physics | 1.11.1 | 公开模拟入口与 1.21.1 碰撞参考存在差异，未采用；见[固定反例](../../research/protocol/movement-collision-java-1.21.1.md) |
| prismarine-item | 1.18.0 | 物品与协议槽位转换 |
| prismarine-windows | 2.10.0 | 窗口布局、槽位与点击预测模型 |
| prismarine-recipe | 1.5.0 | 配方数据与材料计算 |
| prismarine-nbt | 2.8.0 | NBT 编解码及结构 |
| prismarine-chat | 1.13.0 | 聊天组件与纯文本转换 |
| prismarine-entity | 2.6.0 | 实体数据模型 |

直接使用的库必须显式声明，不能依赖安装时偶然提升的传递包。vec3 等基础数学库按实际使用选择，协议库内部使用的编码器无需变成业务层接口。

底层库仍有必须隔离的边界：prismarine-recipe 的模块级配方状态不能混用不同版本，采用 1.21.1 项目配方索引并接纳服务端同步；物理采用[版本碰撞计算器](../design/movement-collision.md)，prismarine-physics 1.11.1 不作为正式内核；prismarine-item 的通用 equal 未覆盖现代 components，库存使用项目有效组件比较和完整复制。来源 prismarine-windows 2.10.0 的锻造布局仍为两个输入，Crafter 布局与复制路径也须核验，不能直接作为 1.21.1 权威模型。底层模型和点击预测不代替服务器确认。

