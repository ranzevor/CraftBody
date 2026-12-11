# Java 1.21.1 客户端实体与玩家硬碰撞

[客户端实体存储](../../src/physics/entityClientStore.js)与[网络镜像](entity-network.md)共用逐包事务。网络输入完成复制和校验后，客户端先准备下一份状态；两者通过最后的世界资格检查后同步发布。客户端准备失败时保留原镜像、身体和修订。事务发布函数只赋值，不执行外部回调。

## 状态与帧

每个实体用 entityId 和 incarnation 区分实例。网络 targetPosition、deltaBase 保留服务器输入；客户端 position 和 bounds 表示已经演进的身体。普通生物及其他非硬碰撞类型只建立骑乘关系，不以静态尺寸制造当前身体。

Boat 和 ChestBoat 持有独立位置、目标及旋转。移动、传送或仅旋转输入重新建立 10 帧插值，不能因目标数值相同跳过本次输入。每帧按剩余步数推进，位置使用 double，角度保留 f32、最短 yaw 差和原生取余。网络速度不能替代客户端位置。

潜影贝非乘客位置按原生整数窄化与网格规则吸附，移动包直接更新身体。每帧以 signed byte 目标按 f32 的 0.05 步长推进开合，再使用原生正弦表计算实际展开量；正负目标和上下界均保留游戏本体的计算语义。附着面按 Direction.BY_ID 的 6 向环绕解释，身体沿其反向展开。已经经过客户端帧且附着位置改变时，客户端开合目标重置为零，网络元数据仍保留服务器输入。

潜影贝属性使用明确的 19 项原生 supplier，健康初值为 30，缩放结果经 f32 转换后最多为 3。属性包只替换其中出现的注册项，其余有效属性继续保留。计算与玩家共用 [属性原语](../../src/world/playerAttributes.js)，不使用玩家默认值建立其他实体。缩放属性到达时保留当前缓存身体；对应帧或 metadata 回调更新尺寸。睡眠姿态使用原生 0.2 宽度，身体展开仍依据当前缩放。非空睡眠位置 metadata 执行原生床位偏移，再经过潜影贝自身位置吸附；空值保留当前位置。

[固定数值适配器](../../src/adapters/minecraft/entityCollisionData.js)封装 65536 项 f32 正弦表和潜影贝 supplier。正弦、余弦按原生 f32 索引和 Java 整数窄化读取，不能以 Math.sin/Math.cos 替代。数据由固定游戏版本的数值参考生成，正弦二进制加载时核验长度与摘要。

## 骑乘与碰撞来源

乘客输入按接收顺序处理：先解除原乘客，再逐项关联当前已存在的实体；未知编号不会在之后生成时自动挂接。相同乘客不重复添加，自骑和祖先环拒绝建立。玩家自身参与关系图；移除或编号复用撤销旧关系，不能让旧乘客继承新实例。

船的首位乘客为本地玩家时，由本地物理负责其身体，远程移动输入不能作为当前位置。其他实体承载的船和潜影贝同样需要实际乘客定位来源。这些来源尚未提供时保留 localBodyUnavailable 或 ridingBodyUnavailable；卸载后也不能据服务器旧目标恢复身体。未接入的乘客定位还会影响潜影贝开合，解除骑乘或新的位置输入不能自行恢复完整身体；这些实例保持身体及开合未知，完整物理接入前只由新实例建立初始状态。

[实体碰撞查询](../../src/physics/entityCollisionQuery.js)使用当前客户端身体。玩家 canCollideWith 只选择船、胸船及存活潜影贝；普通生物和矿车不会成为玩家硬碰撞。自身及同根载具排除后，仍有符合资格但身体缺失的实体时返回 shapes=null，不能用空数组代替未知。健康 metadata 的原生 f32 比较语义也保留，包括 NaN。

扫描使用原生平均尺寸阈值及 deflate 1e-7，AABB 构造保持端点归一化。形状按 Shapes.create(AABB) 建立：近单位端点量化、完整网格、空形状与占用箱共同保留。直接复制 AABB 两个端点不能替代所有 Voxel 形状。

## 端口与资格

createEntityClientStore 是可注入的实体工厂，返回网络端口及独立 clientPort。连接领域在创建世界时提供当前玩家编号，并接收 createEntityCollisions 查询工厂。适配器只调用注入契约，客户端演进和碰撞计算由物理层实现。

| 端口 | 结果与用途 |
| --- | --- |
| entityPort.readSnapshot(context) | 服务器输入的网络镜像 |
| entityPort.readClientSnapshot(context) | 当前帧、身体、开合和骑乘关系 |
| entityPort.tickClient() | 当前世界内推进一个客户端帧；完整物理时钟另行驱动 |
| entityPort.readCollisions(bounds, context) | binding、当前世界修订、shapes 和同步 isCurrent，供世界位移组合使用 |

客户端与区块世界各有独立修订。碰撞结果的 stateRevision 使用区块世界修订，isCurrent 同时核验客户端修订、世界范围、签发、取消和期限。最终世界读取后通过不调用外部代码的客户端修订守卫复核，时钟回调改变帧时不能保留旧资格。重生、配置重入、关闭和后继连接撤销原实例，两个 Bot 不共享状态。

客户端最多持有网络端口允许的 4096 个实体；有效属性另外限制为累计 131072 个计费节点及 4 MiB 文本，各属性集合同时执行自身预算。移除释放累计持有量。metadata 的 serializer 和整数范围在硬碰撞类型应用前核验。

这些端口用于底层物理、感知与 Viewer 装配。当前位置计算不发送控制或位置包。完整动力学、物理循环、本地载具与乘客身体、其他类型当前姿态，以及专用 Java 服务端组合验收继续按对应领域契约接入。

## 验证与恢复

[官方参考](../../research/protocol/entity-collision-java-1.21.1.md)包含固定输入、数字资产、来源摘要及复跑方法。[客户端回归](../../tests/entity-client-store.test.js)覆盖船插值、开合、六向缩放、睡眠宽度、连续属性、编号复用、骑乘、未知身体、预算及最终修订；[连接回归](../../tests/minecraft-domain.test.js)和[真实 TCP 夹具](../../research/protocol/fixtures/minecraft-connection-driver.test.mjs)组合协议、世界、玩家身体与动态实体碰撞。

```text
node --test tests/entity-client-store.test.js tests/entity-network-store.test.js tests/minecraft-domain.test.js tests/world-movement-query.test.js
node --test --test-name-pattern=客户端实体真实TCP research/protocol/fixtures/minecraft-connection-driver.test.mjs
npm run check
```

TCP 缩放属性使用原生注册序号 24。公开包资料的 22 项属性映射不能用于构造该包，接收边界使用原生 31 项注册规则。

恢复时重新装配当前世界和实体工厂，不复制旧插值帧、身体、属性或骑乘关系。重新生成资产前核对官方参考的输入摘要；数值或字节变化须通过对应参考比较后才可替换。
