# 1.21.1 区块世界状态

[连接领域](../../src/adapters/minecraft/minecraftDomain.js)通过[世界工厂契约](../../src/contracts/world-state.js)装配[区块存储](../../src/world/chunkWorld.js)，由[具名包适配](../../src/adapters/minecraft/chunkPacketInput.js)解释当前配置下的区块输入。适配器不导入世界实现；装配方提供工厂、固定规则的方块状态数量和读取资格验证器。

## 范围与来源

世界绑定包含会话、连接、配置、维度及世界实例代次。首次 login 使用当前维度几何；每次 respawn、重新配置和后继连接建立独立存储，旧实例清空并失效。位置校正只撤销旧执行与位置连续性，当前维度的已收到区块继续保留。配置的 biome 注册表必须非空，数值 ID 按实际接收的有序目录解释。

`createWorld` 与 `blockStateCount` 必须配对；方块数量由固定版本规则装配方提供，不是玩家参数。`validateWorldRead` 核验签发上下文，未装配时读取资格关闭。读端重核会话、执行代次、取消和期限；验证回调改变范围或使期限到达时不返回旧数据。

## 版本输入

`map_chunk` 按维度高度读取每个16格区段，保存4096项方块状态及64项4格生物群系。索引顺序为 x、z、y。非空气计数只作为包字段校验，不能代替实际状态，也不用于填充空气。

调色板格式使用 Java 1.21.1 的 signed byte 策略：

| 容器 | 单值 | 局部调色板 | 全局调色板 |
| --- | --- | --- | --- |
| 方块 | 0位，单序号，空long数组 | 1–4位按4位解释，5–8位保留 | 其他值使用固定方块状态目录的位宽 |
| biome | 0位，单序号，空long数组 | 1–3位保留 | 其他值使用当前动态biome目录的位宽 |

每个long独立装入整数个条目，不跨long拼接。局部索引、注册序号、long数量、维度区段数量及完整消费均核验；缺字段、未消费字节或未知序号使本次替换失败。合法非最短VarInt仍由共用读取器接受。

`block_change` 使用绝对坐标。`multi_block_change` 把区段坐标及低12位的 x/z/y 投影为绝对坐标；未知区块的增量不创建完整区块。部分批次分别返回已应用数和未加载数，不能把已应用前缀当作整批完成。`unload_chunk` 的线序是 chunkZ、chunkX。

格式与候选评估见[固定研究依据](../../research/protocol/chunk-java-1.21.1.md)。

## 光照与方块实体

光照掩码包含世界区段及上下各一个边界区段。第一个世界区段对应光照索引1，每个区段保留2048字节低/高nibble。数据掩码和空掩码不能重叠，数组数量、字节数量及掩码范围必须相符。

| 来源 | 读取值 |
| --- | --- |
| 收到数据区段 | 对应位置的0–15值 |
| 收到空区段标记 | 已知0 |
| 完整区块中未覆盖该区段 | null |
| 增量更新未覆盖该区段 | 保留此前来源 |

完整区块替换重建光照基线；增量只修改明确覆盖的区段。`update_light` 不为未加载区块建立方块或biome基线。

heightmaps 与方块实体 NBT 经共享快照复制，保留64位整数及文本。完整区块的实体位置必须属于该区块且不重复。`blockEntityInput` 保存最近收到的原始载荷，类型专属归约尚未提供；来源覆盖分别为received、notListed与invalidated，表示已收到、未列于完整区块和被后续方块变化撤销；这些值不判断游戏中是否存在对应类型的实体。改变方块状态后撤销原实体输入依据，`blockEntityInputCoverage=invalidated`；当前规则尚不能判定新状态是否有实体。可空实体更新不清除此前已收到的载荷。

## 世界边界

六种边界包归约到当前实例的[世界边界状态](world-border.md)，与区块共用范围和世界修订。readBorder返回当前时钟采样的几何与过渡；完整初始化前保持未知，重生、重新配置和关闭撤销原来源。tickBorder供物理循环推进过渡结束使用，不创建额外计时器。

## 存储、读取与同步

可变区块仅由实例持有。写入复制方块、biome、光照及NBT；调用方后续修改输入不能改变存储。完整替换、光照更新及批量变化先验证和准备，再提交。存储默认上限为4096个区块、512 MiB计费容量；容量包括数值数据、NBT节点/文本及实体记录，替换和卸载释放对应计费。容量是确定性预算，不是进程实际内存测量。

读取返回冻结的单位置原始值：状态序号、biome序号与资源名、已收到的光照及方块实体输入。未加载、越界和过期分别返回 `unloaded`、`outOfBounds`、`stale`。缺失数据不能变为默认空气或可通行地形；`blockRulesKnown` 表示该状态是否已绑定[只读方块规则](block-rules.md)，缺少规则时保持false。

领域的 `world` 同步项只在玩家位置已知、具有当前维度绑定且所在X/Z完整区块已收到时成立；玩家高度可以超出建造范围。`rules` 和 `inventory` 仍未提供；原始世界覆盖不开放完整游戏ready。静态方块规则与[方块碰撞查询](block-rules.md)已装配到读端；[位移计算](movement-collision.md)组合完整形状与受控实体来源。[实体网络镜像](entity-network.md)按当前世界绑定生成、移动、移除与输入来源；客户端实体演进、动态动画、完整动力学、控制和库存事务继续按[原语验收](../acceptance/minecraft-primitives.md)接入。

这些端口服务于工程装配和游戏内核；玩家MCP的名称与意图由既有目录定义。

## 验证与恢复

[区块输入回归](../../tests/chunk-packet-input.test.js)覆盖单值/局部/全局调色板、动态130项biome目录、负坐标、long边界、光照和损坏输入。[世界存储回归](../../tests/chunk-world.test.js)覆盖只读与复制、未知来源、部分更新、容量释放、失败保持、取消及实例隔离。[领域回归](../../tests/minecraft-domain.test.js)核验绑定、重生、配置重入、后继连接和原始世界覆盖。

[公开包TCP夹具](../../research/protocol/fixtures/minecraft-connection-driver.test.mjs)使用固定数据、公开入站包与项目编码器，核验实际本机TCP中的区块、光照、增量、卸载及两个Bot隔离。测试服务端为夹具；专用Java服务端组合验收仍按真实原语组合场景独立执行。

复跑入口：

```text
node --test tests/chunk-packet-input.test.js tests/chunk-world.test.js tests/minecraft-domain.test.js
node --test --test-name-pattern=区块世界真实TCP research/protocol/fixtures/minecraft-connection-driver.test.mjs
npm run check
```

区块输入失败时保留原存储，连接驱动按归约故障结束连接。恢复通过当前配置及新世界基线重建，不把旧代次区块写回新连接。验证依赖、Java参考资源和校验清单保存在项目的 `var/validation-resources`；清理可重建输出不应删除该资源目录。
