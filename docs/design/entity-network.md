# 1.21.1 实体网络状态

[实体网络存储](../../src/world/entityNetworkStore.js)由[连接领域](../../src/adapters/minecraft/minecraftDomain.js)按当前世界实例装配。它持有生成、相对移动、旋转、传送、速度、移除、乘客输入、元数据及属性输入，供客户端物理、感知和 Viewer 建立后续状态。

## 类型与目标

[固定类型目录](../../src/adapters/minecraft/entityTypeData.js)使用游戏本体的 130 类注册顺序及 f32 静态尺寸，数值与公开 minecraft-data 1.21.1 目录逐项一致。静态尺寸和服务器目标坐标不等同于当前客户端身体；船插值、潜影贝开合与缩放由[客户端实体](entity-client.md)建立，其他类型姿态和完整动力学继续按对应领域契约接入。

网络类型编号未命中目录时，按游戏本体的 DefaultedRegistry 使用 pig，并保留 wireTypeId；直接目录查询仍要求有效注册编号。每个记录独立保存 targetPosition 与 deltaBase。相对位移按 VecDeltaCodec 的 4096 固定精度、Java Math.round、signed64 加法和 double 转换解释；零增量轴保留原基线。只旋转的包不移动坐标。传送建立新的网络基线。

signed byte 角度转换为度，spawn_entity 的 headPitch 字段对应实际 headYaw。网络速度按 signed16/8000 解释。经验球由独立生成包提供类型与数量；缺少 UUID、旋转、速度或乘客输入时保留 null，不能据此宣称已收到对应字段。

## 输入与生命周期

编号复用或重复生成建立新的 incarnation，清除原记录的元数据、属性及乘客来源。移除去重处理，未跟踪更新返回 missingCount，不建立虚构实体。乘客输入保留收到的编号顺序，[客户端关系图](entity-client.md)按当前实例逐包解析骑乘，缺失编号不会在之后生成时自动挂接。

元数据在实体选择前完成整包解码，复杂域失败不发布前缀。数据镜像按 key 保留最后收到的值与条目线序；属性保存冻结输入，实际有效属性由类型专属归约建立。完整 ParticleOptions/ItemStack 仍按对应领域契约接入，未实现的解码不会被跳过。

createEntities 与 entityTypes 配对，并要求当前世界工厂。客户端工厂另外接收当前玩家编号，并在网络提交前准备完整客户端状态；prepareInput 返回只赋值且无异常的事务发布函数，不能执行外部回调。重生、重新配置、后继连接和关闭撤销原存储。readSnapshot 核验签发上下文、世界、执行代次、取消和期限，回调改变数据修订时丢弃混合快照。两个 Bot 不共享可变记录。

自身玩家的 entity_velocity 经独立 applyVelocity 更新速度，保留位置、位置采样时刻、原校正回复与回复完成状态；lastVelocityInput 保存接收线序和时刻。该输入不建立位置覆盖或新的确认包。

## 预算与回归

存储最多 4096 个实体，元数据及属性合计最多 131072 个计费节点、4 MiB 文本。单包复制最多 1048576 次节点工作和 8 MiB 文本工作；预算失败发生在状态提交前，移除和编号复用释放对应持有量。复杂数据拒绝循环、访问器、Proxy 和类实例。

[官方参考](../../research/protocol/entity-network-java-1.21.1.md)固定类型尺寸与相对位移。[实体回归](../../tests/entity-network-store.test.js)验证输入复制、预算、编号复用和读取资格；[领域回归](../../tests/minecraft-domain.test.js)与[真实 TCP 夹具](../../research/protocol/fixtures/minecraft-connection-driver.test.mjs)验证装配、配置撤销、双 Bot 隔离及自身速度。

```text
node --test tests/entity-network-store.test.js tests/minecraft-domain.test.js tests/player-position.test.js tests/player-entity.test.js
node --test --test-name-pattern=实体网络真实TCP research/protocol/fixtures/minecraft-connection-driver.test.mjs
npm run check
```

客户端硬碰撞演进及查询见[对应契约](entity-client.md)；完整动力学、本地载具和乘客身体、合法控制继续按 [原语验收](../acceptance/minecraft-primitives.md)实施。网络镜像不向 [位移计算](movement-collision.md)提供默认空实体形状，也不开放完整游戏 ready。
