# Java 1.21.1 玩家身份与出生信息

[身份原语](../../src/world/playerIdentity.js)使用[公共契约](../../src/contracts/player-identity.js)，每个玩家实体持有独立、冻结的身份与出生信息。依据为[官方玩家证据](../../research/protocol/player-java-1.21.1.md#登录身份世界与模式)；具名包经[出生信息转换](../../src/adapters/minecraft/playerSpawnInput.js)接入，完整领域按[玩家同步契约](player-state.md)装配。

## 接口与范围

| 入口 | 契约 |
| --- | --- |
| createPlayerIdentity({scope,sequence,entityId,spawnInfo,resolvedDimension}) | 从本轮login来源建立独立身份 |
| snapshot() | 返回冻结的scope、entityId及其来源、SpawnInfo来源和解析维度 |
| respawn({scope,sequence,spawnInfo,resolvedDimension}) | 返回新实体的独立身份；沿用数值entityId，保留原login来源 |
| dispose() | 首次关闭返回true，重复返回false；关闭后读取及重生先拒绝 |

scope只包含sessionRef、epoch、configurationEpoch、dimensionEpoch、entityRevision；执行代次不属于实体身份。epoch、configurationEpoch和entityRevision是正安全整数，dimensionEpoch为非负安全整数，sessionRef使用已有会话标识。

范围由连接和玩家装配方签发。respawn必须保持原sessionRef、epoch与configurationEpoch，dimensionEpoch及entityRevision各递增一次；即使实体编号和世界名相同也适用。配置重入通过新的login工厂建立身份。实际连接/配置资格及迟到工作在调用前验证；原语不操作会话计数器或发布ready。

sequence为严格递增安全整数；重生必须晚于原身份的SpawnInfo来源。失败不修改原身份，不占用线序。副本保留原loginSequence及loginScope，entityIdSource标为previousEntity；本轮SpawnInfo来源则为respawn。关闭一侧不影响另一侧。

## SpawnInfo与维度

| 字段 | 领域含义与边界 |
| --- | --- |
| entityId | 完整signed32，允许负值和零 |
| dimensionTypeId | 0..2147483647，直接使用当前配置注册序号 |
| dimensionRef | 世界资源键，保留receivedDimensionRef；与dimensionTypeRef分别解释 |
| hashedBiomeSeed | 完整signed64 BigInt，不转换Number、字符串或回绕；用于生物群系定位 |
| rawGamemode / rawPreviousGamemode | 完整signed8；原值与解释后的模式分别保存 |
| gamemode | 0..3，越界原字节按GameType ZERO回落survival |
| previousGamemode | 只有原字节−1为null；其他越界值回落survival |
| isDebug / isFlat | 已解码boolean |
| deathLocation | null或独立世界资源键及位置，保留原世界名；X/Z为signed26，Y为signed12 |
| portalCooldown | 完整signed32，负值保留 |

这里的模式是收到该SpawnInfo时的模式；后续模式变更由[能力状态](player-scalar-state.md)持有。死亡位置不按当前世界、几何或边界裁剪。

resolvedDimension直接使用[配置注册端口](../../src/adapters/minecraft/configurationRegistry.js)的标量结果，包含sessionEpoch、configurationEpoch、dimensionRef、dimensionTypeRef、dimensionTypeId、minY、worldHeight及logicalHeight。原语检查其连接/配置、序号与世界名和SpawnInfo一致，不重新解释注册NBT。几何保留1.21.1的范围和16对齐条件，logicalHeight可为0或不对齐，但不能超过worldHeight。

## 资源名称与包字段转换

[共享资源契约](../../src/contracts/resource-location.js)分别处理raw名称和canonical键。raw最多32767字符，支持默认minecraft namespace、前导冒号及空path；补namespace后canonical可达32777。canonical检查要求明确namespace，非默认namespace仍不能突破原始32767上限。解析维度已经提供canonical键，只做canonical检查，不再次按raw限长解析。属性与注册端口复用raw解析并保留原领域错误码。

严格包体的SpawnInfo字段按下列关系转换：

| 包字段 | 原语输入 |
| --- | --- |
| dimension / name / hashedSeed | dimensionTypeId / dimensionRef / hashedBiomeSeed |
| gamemode | 已知四名称仅反查0..3，其他signed数值保持原值，形成rawGamemode |
| previousGamemode | 已归一signed值形成rawPreviousGamemode |
| death=undefined | deathLocation=null |
| death.dimensionName / death.location | 独立dimensionRef / position |
| isDebug / isFlat / portalCooldown | 保留字段含义及相应宽度 |

转换只接收完整自有数据记录，拒绝Proxy、访问器、继承和额外字段。四名称之外的文本不是模式。原始raw名称及坐标复制隔离，结果冻结；不通过JSON恢复BigInt、undefined或其他字段语义。

## 同世界重生与验证

同世界respawn重建LocalPlayer，但官方可以保留ClientLevel。世界缓存继承和旧玩家、位置资格撤销分别处理；dimensionEpoch递增不能直接解释为所有规则和区块必须从零重新接收。当前观察存储的清除规则需要在后续装配中配合合法缓存重绑。身份原语本身不产生方块、位置或持续物理覆盖。

[身份回归](../../tests/player-identity.test.js)、[输入边界](../../tests/player-identity-boundaries.test.js)、[具名转换](../../tests/player-spawn-input.test.js)及[资源回归](../../tests/resource-location.test.js)覆盖256模式值、signed32/64、packed坐标、长canonical键、范围、来源、恶意对象及关闭隔离。[固定公开包组合](../../research/protocol/fixtures/player-identity-input.test.mjs)通过真实公开parser、项目包体边界和动态注册端口验证转换与身份闭环。真实玩家装配及Java服务端场景仍按对应原语契约验收。
