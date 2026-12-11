# 方块规则与方块碰撞

[固定规则适配](../../src/adapters/minecraft/blockRulesInput.js)复制Java 1.21.1公开版本数据，返回[只读规则端口](../../src/contracts/block-rules.js)。[方块碰撞查询](../../src/physics/blockCollisionQuery.js)组合当前[区块世界](world-state.md)、规则和签发上下文，不依赖协议库、MCP或Web。

## 规则快照

版本同时核对Java类型、1.21.1、协议767和数据版本3955。公开Version实例仅复制必要自身数据字段，不调用比较方法或保留库对象。方块、状态区间和属性布局必须有序、连续且完整；每个状态都需要明确形状，缺失时不能回退到其他状态。

状态快照包含资源名、默认状态、冻结属性、空气判定、采掘硬度/抗性、材料、工具及掉落目录、流体和碰撞类别。完整Voxel坐标来自[固定数值资产](../../src/adapters/minecraft/data/collision-coordinates-1.21.1.json)，与状态数量和每个箱端点核对；偏移形状同时平移坐标。属性允许书架槽位、酿造台瓶位等带数字的名称。源数据修改不会影响已经建立的快照。

方块状态ID是版本内技术索引，世界与物理内部使用；玩家呈现由对应能力投影为游戏对象和操作结果。

## 流体与条件碰撞

全部26684个状态的属性、空气、流体及原点空上下文形状对照[游戏本体参考](../../research/protocol/block-rules-java-1.21.1.md)。水/熔岩的下降状态amount为8；含水铜格栅保留游戏本体的falling标记。流体属性不以无碰撞或透明属性推断。

| 类别 | 形状来源 |
| --- | --- |
| 普通方块 | 当前状态的冻结形状 |
| 竹子、滴水石锥 | 当前位置的Java整数混合和f32偏移，修正原点数据的已施加偏移 |
| 脚手架 | 当前脚底、下降输入、bottom与distance |
| 细雪 | f32下落距离、可站立来源、脚底与下降输入 |
| 水/熔岩表面 | 可站立来源及同世界修订的上方流体 |
| 潜影盒、移动活塞 | 对应实际位置、状态和世界修订的动态形状 |

缺少条件来源时返回contextUnavailable或blockEntityShapeUnavailable。空动态形状列表是已知空，与未提供形状分别表达。玩家身体上下文由物理与库存状态生成，不能成为MCP的调试参数。

世界接入可选blockRules，版本和状态目录必须匹配。readBlock保留原始输入并附加冻结rule；blockRulesKnown仅表示该状态的静态规则已经绑定。readDimension核验相同的签发上下文。规则读取中资格失效或世界修订改变时不发布混合快照。

## 范围查询

查询按当前真实维度扫描，并扩展一格以覆盖跨格形状，包括1.5格栅栏。只返回与目标范围严格重叠的绝对碰撞箱，恰好面接触不算重叠。有效建造高度之外不生成方块，但仍核验当前维度和读取资格。

扫描采用z/y/x顺序。返回同时包含status、complete、实际扫描数量、相交boxes、完整shapes、voxelComplete及具体未完成原因；动态AABB已知但网格来源缺失时complete可为true，voxelComplete仍为false：

- clear只在覆盖完整且没有相交形状时成立。
- blocked表示存在已知相交形状；仍可能complete=false，物理步进不能把该形状列表当成完整扫描。
- unknown表示尚不能证明可通过或被已知形状占用。
- 取消、到期、世界改变或动态来源范围不匹配时丢弃旧结果；预算提前返回也重验原世界与读取资格。
- 方块与输出预算耗尽返回queryLimit，不伪造完整覆盖。

动态方块实体通过独立读取端口按位置取形状；来源绑定位置、状态、世界修订、Bot、配置、连接与维度。查询不采用身体上下文中通用于多个方块的形状参数。流体表面的上方状态也由查询读取，调用方不能替换其来源。

本服务查询方块碰撞。[世界边界状态](world-border.md)提供独立依据；[位移计算](movement-collision.md)组合实体快照、边界与完整方块形状。移动实体归约、动态方块实体动画、完整动力学、物理步进和合法控制继续按[原语验收](../acceptance/minecraft-primitives.md)装配；全局rules同步和游戏ready仍保留各自验收条件。

## 回归与维护

[完整状态回归](../../tests/block-rules.test.js)核验1060方块/26684状态和40组官方坐标偏移，覆盖f32阈值、条件形状、修改隔离、公开Version类及缺失输入。[世界组合回归](../../tests/block-collision-query.test.js)覆盖真实区块、跨格形状、未知区域、预算、伪造上下文、修订改变和逐位置动态来源。

[公开包TCP夹具](../../research/protocol/fixtures/minecraft-connection-driver.test.mjs)经真实连接组装固定规则、区块和碰撞查询。固定数据与参考的摘要、许可及复跑见[来源清单](../../research/protocol/reference/block-rules-java-1.21.1-sources.json)。生产装配通过[静态规则](../../src/adapters/minecraft/blockRulesData.js)绑定同一份 1060 方块、26684 状态输入，并接入当前世界的流体查询。生产输入的[生成器](../../research/protocol/export-runtime-block-rules.mjs)与[来源记录](../../research/protocol/reference/runtime-block-rules-java-1.21.1-sources.json)支持逐字节重建；运行目录只读取固定 JSON 和项目规则实现。

```text
node --test tests/block-rules.test.js tests/block-collision-query.test.js
node --test research/protocol/fixtures/minecraft-connection-driver.test.mjs
npm run check
```
