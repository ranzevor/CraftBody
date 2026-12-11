# Java 1.21.1 玩家属性原语

[属性契约](../../src/contracts/player-attributes.js)固定31个注册项、28项玩家supplier、默认值、范围和同步标记。[属性实例](../../src/world/playerAttributes.js)负责逐key更新、有效值与重生复制，行为依据为[官方属性及集合证据](../../research/protocol/player-java-1.21.1.md#属性逐-key-快照与真实注册-id)。当前原语独立于连接装配，接入顺序按[玩家状态契约](player-state.md)实施。

## 接口与来源

| 入口 | 契约 |
| --- | --- |
| createPlayerAttributes() | 建立独立属性所有者，初始只有supplier默认，不实例化28项状态 |
| read(key) | 按官方名称或0至30编号读取玩家属性；已知非玩家项拒绝；读取不建立实例 |
| snapshot() | 返回冻结的28项客户端镜像与最近已提交线序，不泄露内部Map |
| apply({sequence,properties}) | 接收单批已解码属性输入；sequence为严格递增安全整数；整批复制、验证、计算及预算通过后提交 |
| respawn(keepModifiers) | 返回新的独立所有者，只复制旧已实例化项；true使用all复制，false使用baseOnly复制 |
| dispose() | 首次关闭返回true，重复返回false；释放内部实例，后续读取、更新和复制拒绝 |

properties每项只包含key、value、modifiers；modifier只包含uuid、amount、operation。base与amount接受完整f64数值，包括NaN及Infinity；operation只接受包体已归一的0至2。uuid是资源名称，按默认minecraft命名空间及namespace/path字符规则归一，空path合法。同一property内canonical ID跨操作也须唯一；不同属性或后续重复property可以使用同一ID。

ID11/12/26是注册表中的非玩家属性，验证字段与资源名称后跳过。固定31表以外编号及未知名称拒绝，不建立未知实例。syncable不作为合法玩家输入的过滤条件。

每项快照保存applied base、sanitize后的value、完整modifier序列及source。source为default、server或previousEntity；server另保存sequence和receivedBase。默认值与继承值不提升为新实体服务器输入。setBaseValue把+0与−0视为相等而保留旧base，receivedBase仍记录原始输入；NaN每次更新。read/snapshot不改变按需实例化范围。

连接、配置、实体资格和包接收线序由玩家领域装配方签发并在调用前核验。重生副本沿用本连接最近属性线序，新实体继续使用后续接收线序；旧所有者由实体重建流程关闭。该原语不改变会话ready、位置连续性或动作代次。

## 更新与计算

同包重复property按线序逐条应用；每条先经setter更新base，再删除该key旧modifier并建立本条全集，未出现的key保留。整批失败保留原状态和最近线序，后续合法输入可使用未消费序号。

各operation使用独立私有哈希布局，资源名称采用Java signed32哈希与官方mix、线性探测、槽降序、25/49项扩容及复制预分配语义。旧modifier逐项删除后的布局回到默认最小容量；实现用新的默认组重建。哈希值缓存于私有不可变cell，不进入快照。

operation0逐项加到base得到b；operation1每项加b×amount；operation2每项乘1+amount。不能合并amount或忽略零修饰符：Infinity×0可能产生NaN。最后sanitize，NaN归下界，Infinity夹取，范围内−0保留。

all重生直接复制raw base及modifier，通过旧私有组槽降序执行putAll重建，再计算有效值；baseOnly在新supplier base上执行setter，仅复制base。两者不复制缓存有效值。连续重生每次均从本轮私有组重建，不从公开modifier数组恢复布局。

## 预算与回归

单批及累计持有状态分别核验262144节点额度和2097151个规范化文本单元。每批更新与重生复制使用独立8388608步骤预算，计入字符哈希、探测、重哈希、槽遍历和持有检查；大量碰撞不能无界占用执行线程。失败不会发布部分属性或占用线序。

[数值回归](../../tests/player-attribute-values.test.js)使用[固定参考值](../../tests/fixtures/player-attribute-values.json)核验57组Java结果，包括三组运算、哈希碰撞、25/49项扩容、重生复制、NaN、Infinity与−0；参考值记录[Java探针](../../research/protocol/probes/AttributeValueProbe.java)源码摘要及固定fastutil制品摘要。运算产生的NaN payload不作为游戏契约，验收sanitize后的数值。[状态与输入回归](../../tests/player-attributes-boundaries.test.js)覆盖默认来源、逐key快照、重复ID、异常批次、累计预算、访问器、关闭和实例隔离。计算预算回归还核验累计已接受属性的重生超限、失败后源布局保留及缩减状态后的独立复制。

Java探针只执行固定集合库。重生成参考值时，用JDK17或更新版本编译并运行探针，保留完整输出；将base、amount、范围和sanitize结果的raw bits提取为现有JSON字段，并重新核对源码摘要及57个具名案例。Minecraft服务端实际属性、装备效果与生命周期行为仍通过实际 Java 服务端验收。
