# Java 1.21.1 粒子网络载荷

本文约束 Particle 的网络编号、参数线序及基础包体读取。固定客户端与 mappings 的大小、SHA-256、公开依赖版本见[玩家证据输入](player-java-1.21.1.md#固定输入与复核入口)。本批使用相同制品与 minecraft-data 3.117.0、minecraft-protocol 1.68.0；独立字节及公开组合保存在[粒子夹具](fixtures/packet-particle-semantics.test.mjs)。

## 官方复核入口

在仓库根目录执行静态反汇编：

```sh
javap -classpath var/tmp/registry-java-1.21.1/client-1.21.1.jar -c -p lm lg ln li lr dyd dye dxv dxx jr 'yv$16' 'cuq$2' cuq
```

| 官方对象 / 混淆名 | 可复核行为 |
| --- | --- |
| ParticleTypes / lm | clinit 注册109种粒子；源码15–154。偏移1114/1124加载 trial_spawner_detection / trial_spawner_detection_ominous，1118/1128注册，1121/1131保存aY/aZ；1223–1244通过PARTICLE_TYPE注册表和dispatch建立网络codec |
| 注册读取 / yv$16、jr | yv$16.decode偏移0–11读取signed VarInt并调用byIdOrThrow；jr.b(int)偏移0–25在找不到对象时抛错，负数、越界及空槽不能当unit类型 |
| DustColorTransitionOptions / lg | clinit偏移39–71组合VECTOR3F、VECTOR3F、FLOAT；构造器偏移0–12将scale传入父构造器 |
| ScalableParticleOptionsBase / ln | 构造器偏移5–13用0.01f、4f夹取scale；NaN保留。网络原值与构造后的有效scale须分别保存 |
| ItemParticleOption / li、ItemStack / cuq$2 | li.streamCodec偏移0–19使用非空ItemStack codec；cuq$2.decode偏移13–29和encode偏移0–16拒绝isEmpty；li构造偏移4–20同样拒绝 |
| ItemStack.isEmpty / cuq.e | 偏移0–29：canonical EMPTY、AIR或count<=0任一成立即空 |
| VibrationParticleOption / lr | clinit偏移27–51组合PositionSource网络codec与signed VarInt ticks；不采用保存用SAFE_POSITION_SOURCE_CODEC |
| PositionSource / dyd、dye | dyd.clinit偏移26–47通过POSITION_SOURCE_TYPE注册表dispatch；dye.clinit偏移0–27按block、entity顺序注册 |
| block/entity来源 / dxv、dxx | dxv.clinit偏移11–27使用8字节BlockPos；dxx.clinit偏移11–35使用signed VarInt entityId与f32 yOffset |

## 109项目录与11种载荷

完整注册顺序与固定公开表逐项核对，两个旧名称按ID102/103修正，其余107个名称一致。11项参数分支如下；其余98项为unit，仍须来自合法已注册编号。

| 粒子 | 网络参数 |
| --- | --- |
| block、block_marker、falling_dust、dust_pillar | BlockState编号VarInt；完整领域准入还须查找已注册状态 |
| dust | red、green、blue、scale，四个f32 |
| dust_color_transition | fromRed、fromGreen、fromBlue、toRed、toGreen、toBlue、scale，七个f32 |
| entity_effect | signed i32 |
| item | 非空完整ItemStack |
| sculk_charge | 原始f32 roll |
| shriek | signed VarInt delay |
| vibration | PositionSource编号；block为packed BlockPos，entity为entityId和yOffset；最后signed VarInt ticks |

block来源编号0、entity来源编号1；其他来源拒绝。网络vibration允许entity，不能把保存codec的限制移入网络读取。shriek delay与vibration ticks不要求非负；RGB、roll及网络scale不要求finite。

独立完整metadata包：

```text
58010a12010e3f80000040000000404000004080000040a0000040c000003f000000ff
```

其值为from=(1,2,3)、to=(4,5,6)、scale=0.5。固定原公开parser错误读取为scale=4、to=(5,6,0.5)，仍消费合法长度；原serializer也按错误顺序写入。以下包原parser接受，官方对应codec拒绝：

| hex | 具体原因 |
| --- | --- |
| 58010a12012c00ff | item粒子count=0 |
| 58010a12012c01000000ff | item粒子count=1、AIR编号0 |
| 58010a12016dff | 未注册粒子编号109 |

## 自有线值读取与产物核验

[粒子描述符](../../src/adapters/minecraft/particleWire.js)核对固定109项目录及11分支，生成私有编号约束与正确transition线序，公开来源表保持原样。BlockPos固定为x26、z26、y12有符号位布局。world_particles和explosion的完整入口字段、命名Particle、偏移数组及声音Holder/Event布局在候选工厂创建前核验。

play/toClient的entity_metadata、world_particles与explosion由[自有物化读取](../../src/adapters/minecraft/packetBoundary.js)完整解析；候选parser不接收这三包。原始signed值、NaN、负零、数组线序与unit的自有data=undefined保留。结构、字节、步骤及节点预算共用[包体边界](../../docs/design/wire-preflight.md)，失败包不发布部分参数。

隔离研究注入serializer时，候选调用前先由自有writer生成参考包，再由自有读取器物化独立比较树。候选产物按同一读取规则解析，使用有节点预算的迭代比较：数值用Object.is，数组保持线序，Buffer按字节，对象按自有键集合及值；Compound键插入顺序和NaN位型不要求相同。比较raw线值，不按最终scale夹取掩盖移位。候选不能借改参数、改包名或关闭重入改变参考和发布迟到结果。

[根粒子回归](../../tests/particle-wire.test.js)、[产物语义回归](../../tests/packet-direct-semantics.test.js)与[真实公开组合](fixtures/packet-particle-semantics.test.mjs)分别核验固定目录、参数族、独立字节、非法编号与载荷、完整读取、输入隔离及候选缺陷。

## 领域准入

本批完成网络布局、固定粒子/来源编号、非空非AIR物品及非负块状态基础约束。正数itemId和BlockState编号的真实注册查找、完整ItemStack组件patch、有效ParticleOptions与scale解释仍由相应领域codec实施；通用树结构成功不能替代这些条件。

Component另须通过官方Component CODEC。可信网络codec只改变NBT预算，仍parse/getOrThrow。数值根、空Compound、空List均不合法；String、非空递归Component List及有效内容Compound各有自身条件。Compound的text、translatable、keybind、score、selector、nbt、extra、style、click、hover与注册引用，以及宽松Optional和NbtOps异质List包装，均需专门准入。该工作继续按[自身metadata契约](player-java-1.21.1.md#自身-metadata-与当前物理-pose)和S2实施；不能把任意NBT树直接作为已准入Component交给玩家层。
