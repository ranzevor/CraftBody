# Java 1.21.1 位移碰撞计算

[版本计算器](../../src/physics/voxelMovementResolver.js)接收身体范围、请求位移、完整 Voxel 形状、独立台阶形状、当前步高与落地来源。[世界组合](../../src/physics/worldMovementQuery.js)绑定当前世界、实体快照及签发上下文，返回本次碰撞后的位移和身体范围。

## 形状与算法

碰撞形状由有序的 X/Y/Z 坐标和占用箱共同表示。相同 AABB 可以具有不同内部网格；仅复制包围箱不能保持游戏本体的切片语义。固定方块网格来自 [26684 状态的官方数值提取](../../research/protocol/reference/movement-collision-java-1.21.1-sources.json)，含 277 组独立坐标集；位置偏移同时作用于形状与坐标。

计算使用 Java 的 1e-7 阈值和 Y 优先顺序，再按水平分量大小决定 X/Z 顺序。初始重叠、首次占用切片与网格索引分别保留。台阶候选使用 f32 高度，按升序选取首次水平位移改善；下落后先平移整个身体作为台阶基准，最终位移仍相对原始身体计算。独立台阶扫描包含上方顶板和必要的微量下扩范围。

[形状查询](block-rules.md)同时返回完整形状与 Voxel 来源完整性。动态方块实体的 AABB 来源已知但坐标来源缺失时，范围查询可以证明存在碰撞，位移计算仍返回 unknown。

## 世界组合与结果

组合顺序为实体、近界外侧形状、方块。[客户端实体碰撞查询](entity-client.md)提供当前船体及潜影贝身体。实体快照必须明确提供 binding、世界状态修订、完整 shapes 和同步 isCurrent；缺失或 shapes=null 返回 entitiesUnavailable，空数组只表示来源已经确认无相应碰撞形状。实体输入在方块回调前复制，访问器、Proxy、空缺数组和未知字段拒绝进入计算。

世界边界按本次扫描范围的 X/Z 宽度决定近界半径，使用 [边界契约](world-border.md)的取整边线和无限外侧网格。零面积内侧矩形使用游戏本体的全空间形状，不保留虚构的中间坐标。

普通与台阶扫描分别绑定同一世界实例和状态修订。最终重新核验实体资格、世界、取消和期限。过期、未初始化、未加载、条件形状缺失或预算不足时返回 unknown；movement、bounds 和碰撞判定均为 null，不能使用此前算出的前缀。

calculated 仅表示此次几何计算完成，不直接更新玩家、发送控制、签发位置覆盖或开放游戏 ready。[单步物理应用端口](../../src/physics/playerCollisionStep.js)进一步接收由内部动力学提供的位移与下一速度，在本实体范围、当前控制资格和不少于50毫秒步距内，先刷新scale对应的身体尺寸，再通过同一世界查询复验碰撞、时限与实体修订，更新客户端物理点。步高跨越后只在原有着地证明仍有效时保留着地；异步控制确认不能开放当前帧。着地只从实际向下碰撞取得，位移被截断的轴清零速度；上下文、世界或控制不可用时不推进，旧实体不能修改新实体。该端口仍不提供完整1.21.1加速度、流体、载具、自动节拍或网络写入；客户端预测不是服务端确认，不增加连续位置覆盖或ready。全部动力学及合法发送仍按 [原语验收](../acceptance/minecraft-primitives.md)完成。

## 预算与维护

每个扫描结果最多 4096 个形状，普通与台阶输入合计最多 65536 个箱，每轴最多 4096 个坐标；计算工作预算为 1048576。组合预检和计算耗尽均返回 queryLimit，不发布部分位移。预算不改变全局位移看门狗或流体寻路代价。

[游戏本体参考](../../research/protocol/movement-collision-java-1.21.1.md)记录 96 组碰撞、台阶及边界计算和未采用的物理候选反例。[纯计算回归](../../tests/voxel-movement-resolver.test.js)对照固定结果；[世界组合回归](../../tests/world-movement-query.test.js)验证落地、半砖、顶板、边界、未知来源、输入复制与读取失效。[公开包 TCP 夹具](../../research/protocol/fixtures/minecraft-connection-driver.test.mjs)将真实连接、区块和玩家身体与计算器组装，其中客户端实体组合用例使用真实实体包归约后的船插值、潜影贝动态身体和骑乘关系，独立几何用例使用夹具受控快照。

```text
node --test tests/voxel-movement-resolver.test.js tests/world-movement-query.test.js tests/block-collision-query.test.js
node --test --test-name-pattern=世界位移真实TCP research/protocol/fixtures/minecraft-connection-driver.test.mjs
npm run check
```

版本资料按来源清单核对摘要后复跑。恢复时从当前世界和当前实体基线重新计算，旧世界的结果不能沿用到新配置或新连接。
