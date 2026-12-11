# Java 1.21.1 方块运动与流体环境

[流体环境查询](../../src/physics/fluidEnvironmentQuery.js)读取当前区块状态，计算流体高度、流向和身体接触推力，供物理循环、感知和导航组合。它不更新玩家位置、速度或触水标记；计算结果不能替代游戏效果确认。

## 固定运动数据

[原生数值目录](../../src/adapters/minecraft/blockMotionData.js)覆盖 26684 个状态，以 90 组规则保存 friction、speedFactor、jumpFactor、blocksMotion、IceBlock 身份、流体描述和六向 FULL 支撑面。

摩擦、速度与跳跃系数使用游戏本体的 f32 数值。blocksMotion 是原生流体向下寻找路径时的条件，不等同于碰撞箱是否存在。普通 ice 和 frosted_ice 的 IceBlock 身份参与下落流体的支撑面例外，packed_ice 与 blue_ice 不能统一套用该例外。

流体描述保存 typeId、种类、amount、source、falling 和 ownHeight。注册序号为 0 空流体、1 flowing_water、2 water、3 flowing_lava、4 lava。ownHeight 按原生 amount / 9 的 f32 计算；上方同类流体使实际高度成为 1，上方不同流体不能触发该条件。该目录按流体本体身份区分种类，服务器标签成员关系由物理调用方的当前标签来源另行提供。

179 个状态没有固定支撑面缓存。它们的 sturdyFaces 为 null，不能默认全实心或全空；状态缓存及动态来源范围来自固定客户端数值提取。现有[方块规则](block-rules.md)的流体种类、amount、source 和 falling 与全部原生状态逐项一致。

## 单格高度与流向

query(position, context) 返回当前状态、运动规则、实际高度、归一化流向及世界资格。水平计算顺序固定为 NORTH、EAST、SOUTH、WEST，保留 f32 高度差和 double 向量累加。

不同种类的邻居流体不参与坡度；空流体邻居仅在 blocksMotion=false 时查询下方同类流体。向下寻找的高度差保留原生 0.8888889f 偏移。下落流体依次检查侧面和上方侧面；满足支撑条件时先归一化水平向量，再加 Y=-6 并重新归一化。向量长度小于 1e-4 使用原生零向量。

动态支撑由 readSupportFace(position, direction, context) 注入。它必须返回 binding、当前世界修订、supported 与同步 isCurrent；缺来源或 supported=null 时返回 blockSupportUnavailable。高度或流向所需的任一邻居未加载时返回 unloaded，不以空流体替代。当前维度高度外使用原生空气规则，超出支持坐标范围返回 outOfBounds。

## 身体接触与推力

queryContact 接收当前身体范围、速度、流体注册序号集合、推力系数、isPushedByFluid 对应结果及玩家身份。参数由物理层根据当前玩家、维度和服务器标签计算，玩家工具不要求调用者提供这些执行细节。

先核验原生身体向外扩展 1 格后的 X/Z 区块保护范围，再将身体 deflate 0.001。扫描按 X/Y/Z 顺序进行，每格表面高度用 f32 的 blockY + fluidHeight 计算。表面不低于身体底部时更新触碰状态及累计最大深度；累计深度小于 0.4 时，当前格流向按该累计值缩放，不能改为逐格独立深度。

允许流体推动时，每个符合条件的格子计入流向均值，零流向格也计数。非玩家对均值归一化，玩家保留其幅度。随后应用当前推力系数；水平原速度的绝对值均小于 0.003 且推力长度小于 0.0045000000000000005 时，按原生规则调整最小推力。返回新速度和本次推力计算，不发布到玩家位置原语。

fluidTypeIds 使用[服务器标签](server-tags.md)返回的 memberIds，不能用静态 kind 字符串代替服务器标签判定。组合计算必须同时复核标签与流体结果的 isCurrent。支持空集合及包含空流体的明确集合；越界、重复、空缺、访问器和 Proxy 拒绝进入计算。

## 装配、资格与预算

连接领域使用成对的 createFluidEnvironment 与 blockMotion 注入当前世界查询，适配器不导入物理实现。worldPort.readFluid 和 worldPort.readFluidContact 都使用签发的 ActionContext。

所有目标格、邻居、动态支撑及最终结果绑定同一世界实例和修订。取消、期限、重新配置、重生、后继连接或读取期间的状态变化撤销原结果，isCurrent 继续核验动态来源。两个 Bot 不共享查询缓存。

每次查询最多缓存 65536 个格子，身体扫描体积和保护区块数受同一上限约束；更低预算可在装配时指定。耗尽时返回 queryLimit，接触状态、深度、速度和推力全部为 null。未知流体来源不能由已有计算前缀补齐。该查询预算独立于路线成本和运动进度策略。

## 验证与恢复

[官方数值参考](../../research/protocol/block-motion-java-1.21.1.md)记录完整目录、113 组高度/流向输入，以及 37 组身体接触计算片段。身体参考使用原生 AABB、Mth 和 Vec3 方法，控制顺序对应固定 Entity 字节码；完整 Entity/Level 运行及 Java 服务端运动验收仍由物理循环接入后完成。

[查询回归](../../tests/fluid-environment-query.test.js)核对目录、未知支撑、未加载邻居、推力、保护范围、预算与读取失效。[领域回归](../../tests/minecraft-domain.test.js)和[真实 TCP 夹具](../../research/protocol/fixtures/minecraft-connection-driver.test.mjs)组合实际区块输入、液位变化、身体计算、双 Bot 隔离及配置撤销。

```text
node --test tests/fluid-environment-query.test.js tests/minecraft-domain.test.js
node --test --test-name-pattern=流体环境真实TCP research/protocol/fixtures/minecraft-connection-driver.test.mjs
npm run check
```

恢复时重新读取当前世界，不复用旧高度、流向、接触深度或推力。更新数值资产前核对来源摘要，并重新比较完整状态目录及对应数值参考。
