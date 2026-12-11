# 网络 custom_name 的来源与库存接入

custom_name 网络添加项已通过实际来源桥接入支持的 stone、ender_pearl 和 minecart 原型。持久化 custom_name 的 STRING→FLAT 与网络 Component NBT 分别处理，不能互换。未知物品或未支持组件仍保留 unresolved；没有装配来源桥的库存入口继续拒绝 custom_name 添加项。

## 实际调用链

[wirePreflight](../../src/adapters/minecraft/wirePreflight.js)直接读取包字节，记录每个 Slot 出现位置、真实 addition/removal discriminator、组件载荷和 NBT span。[packetBoundary](../../src/adapters/minecraft/packetBoundary.js)在候选回调前捕获私有字节，验证候选包头和 Slot 结构，将 NBT 按权威路径整棵替换，并绑定完整 Packet 对象。候选改写组件类型、计数、ID 或 max_stack_size 载荷不能自签来源。

[minecraftConnectionDriver](../../src/adapters/minecraft/minecraftConnectionDriver.js)保留边界签发的同一 Packet 对象；[protocolLifecycle](../../src/adapters/minecraft/protocolLifecycle.js)在实际 onPacket 期间签发私有 Packet/Stamp 凭据和接收线序。公开形状相同的对象、重组 Packet、跨包 Slot 嫁接或异步延用 stamp 都不具备资格。

[minecraftDomain](../../src/adapters/minecraft/minecraftDomain.js)在真实归约入口将 Packet、配置/维度/实体代次和接收线序提交给[来源桥](../../src/adapters/minecraft/networkItemSources.js)。[minecraftInventory](../../src/adapters/minecraft/minecraftInventory.js)为一次库存更新建立共享 Component 预算，materialize 只转移该包该槽到该顶层副本的私有来源。实际解码读取私有字节中的 custom_name NBT，进入 Component NBT Ops 和真实递归 CODEC，要求根完整成功。

来源不能通过复制、冻结、公开 order、候选 NBT 重编码、另一来源桥或新预算恢复。活动消费只在同一更新、同一预算和活动协议 stamp 内进行。提交后的 originRef 仅关联库存观测，不能重新取得解码权限；关闭、换代和资格回调内关闭都使旧来源失效。

## 上界与原子性

捕获阶段先累计并验证字节、节点和工作量，之后才创建私有字节副本；捕获账本和稍后创建的活动 Component 预算分别记账，不把尚未存在的预算当成已消费。Slot NBT、Ops、递归 Component 与 ItemStack 共用该次活动预算，失败不刷新额度。

库存包的 46 槽与 cursor 先形成暂存状态与完整快照。所有可失败的来源和当前性检查发生在发布前；联合提交阶段不执行外部回调，发布后直接返回预建快照。末槽、cursor 或最终资格失败不发布任何部分更新，活动预算与原字节引用按更新结束释放。

候选根、数组和条目仍保留严格数据字段规则；权威 NBT 或空 Slot 的整棵替换不放宽祖先、兄弟、缺失路径、Proxy、访问器或异常原型规则。Reflect.ownKeys 会一次生成原生键数组，现有后置长度检查不能证明任意恶意候选对象的原生分配前上界。该限制继续保留，不能宣称已解决。

## 验证与适用范围

[来源回归](../../tests/network-item-sources.test.js)覆盖官方两种 custom_name Slot、完整窗口、类型与载荷伪造、跨 Slot/包/桥冒用、捕获限额、共享预算、实体换代、关闭重入及末槽/cursor 原子性。[原参考回归](../../tests/network-custom-name-reference.test.js)保留不装来源桥的 unresolved 行为与合成 materialize 窄回归，不能把合成身份测试计为真实协议接入。

[本地双 Bot TCP 门禁](../../research/protocol/fixtures/minecraft-connection-driver.test.mjs)通过实际 Socket、framing、生产边界、生命周期、domain 与 materialize 处理官方完整窗口字节：两个 custom_name 槽解析成功，各有独立 originRef；随后两个相同未知原型均保持 unresolved/value:null、slot 0/1、同一真实接收线序和独立来源。另一 Bot 无法取得这些来源，后续合法包可以恢复。

[官方 Java 运行观察](../../research/protocol/network-item-java-1.21.1.md)固定 JAR、mappings、30 项库及探针，包含两种 addition Slot、SetSlot 和 ContainerSetContent 的完整消费及逐字节往返。三个观察组分别为 12、78、1 条；78 条负例组有 77 次抛出和一个尾随未消费字节例，不能混报为 93 条成功。

官方 Java 运行、生产模块回归、本地 TCP 对端和真实 Minecraft 服务器验收属于不同层级。当前未执行专用 Minecraft 服务器完整游戏闭环；三个原型的来源接入不代表全部物品/组件、窗口事务或玩家能力完成。

## 官方静态字节码依据

以下调用链来自固定1.21.1官方字节码，版本与来源身份见[来源记录](../provenance.md)。

### DataComponents 注册到真实网络 Tag/RegistryOps

| 官方类 / 方法 | 转录中的方法内字节码偏移 | 已支持的结论 |
| --- | --- | --- |
| `DataComponents`=`kq`，`<clinit>` | 83、86、91、94 | 注册字符串 `custom_name`，invokedynamic #5 最终绑定 `kq.Z(kp$a)`，并存入 `CUSTOM_NAME=kq.g`。 |
| `kq.Z(kp$a)`，`lambda$static$5`（mappings 源码 78–81） | 1、4、7、10、13、16 | 先把 `xb.g` 作为持久化 FLAT CODEC 传给 `persistent`，另把 `xb.b` 传给 `networkSynchronized`，随后 `cacheEncoding`。网络选择有显式调用绑定，不是从持久化 FLAT 推断。 |
| `DataComponents.register(String, UnaryOperator)`=`kq.a` | 0、5、8、16、19 | 从 `BuiltInRegistries.DATA_COMPONENT_TYPE`=`lt.aq` 建立并应用 builder，build 后注册。 |
| `DataComponentType.Builder`=`kp$a`，`a(yx)` / `b()` | `a` 0–6；`b` 0–16、24–45、49–58 | 显式 network codec 被存入 builder 字段；build 优先使用显式字段，仅缺失时才走 fallback。`cacheEncoding` 不替换已显式设置的网络 codec。 |
| `SimpleType`=`kp$a$a`，`e()` | 0–4 | 返回已保存的 stream codec 字段。 |
| `ComponentSerialization`=`xb`，`<clinit>` | 0–11、14–20、39–45 | `xb.a` 为递归 Component CODEC；`xb.b` 是由 `yv.d(Codec)` 创建的普通 `STREAM_CODEC`；`xb.d` 是另一路 TRUSTED_STREAM_CODEC，未被 `custom_name` 注册 lambda 选择。 |
| `ByteBufCodecs`=`yv`，`d(Codec)`、`b(Codec,Supplier)` | `d` 0–9；`b` 0–4、5–14 | 普通 codec 进入 registry-aware 包装，构造 `yv$6`。supplier 的 bootstrap 目标为 `yv.b():uk`。 |
| `yv.b()` 与 `NbtAccounter`=`uk`，`a(long)` | `yv.b` 0–6；`uk.a` 0–11 | 每次 Tag 读取建立 `NbtAccounter.create(2,097,152)`；accounter 的最大深度为 512。2 MiB 是单次官方 Tag 记账 quota，不是 CraftBody 整包捕获或活动库存的累计预算。 |
| `yv$5.a(ByteBuf)`；`FriendlyByteBuf`=`vw` 的 `a(ByteBuf,uk)`；`NbtIo`=`uo` 的 `b(DataInput,uk)` / `a(DataInput,uk,byte)` | `yv$5` 0–32；`vw` 0–25；`uo.b` 0–21；`uo.a` 0–11 | 读取任意 NBT `Tag`：先读根 type byte，再按 `TagType.load` 消费 payload。根不是强制 Compound；`TAG_End` 被映射为 null 并由非 Optional codec 拒绝。 |
| `yv$6.a(RegistryFriendlyByteBuf)` | 0–13、14–26、27–33、38–44、49 | 读取 Tag 后，从当前 buffer 的 `registryAccess()` 与 `NbtOps.INSTANCE` 创建 `RegistryOps`，执行 Component CODEC `parse`，再以 `getOrThrow` 要求完整成功。该路径是普通 STREAM_CODEC，不是 trusted metadata 路径。 |
| `HolderLookup.Provider`=`jo$a` 与 `RegistryOps`=`akp.a` | `jo$a.a` 0–5；`akp.a` 0–12 | 将当前 provider 包装进 `RegistryOps`，保留本次 buffer 的注册上下文。 |

**网络 payload 根 framing：** `[1 byte NBT Tag ID][该 Tag 的 payload]`。无命名根、无额外 Optional boolean、无 FLAT JSON 字符串 VarInt 前缀。此为历史静态字节码转录结论，不是完整库存包的原始字节观察。

### 官方 addition discriminator 与包 / Slot 边界

| 官方读取点 | 方法内偏移 | 已支持的结论 |
| --- | --- | --- |
| `ItemStack$1.decode`=`cuq$1.a(wk)` | 1、5–12、13–25、26–38、40–51 | 先读 signed VarInt count；非正数返回 EMPTY。正数读取 item holder，再由 `kn.c` 解完整 `DataComponentPatch`，随后构造 ItemStack。 |
| `DataComponentPatch$1.decode`=`kn$1.a(wk)` | 1、6、52–64、66–79、81–95、111–137 | 读取 additions/removals 数量；addition 循环通过 `kp.b` 读取真实 `DataComponentType`，再调用该类型的 `streamCodec()` 读取 payload，最后存为 `Optional.of(value)`。removal 仅读类型并存 `Optional.empty`，不读 payload。 |
| `DataComponentType`=`kp` 与 `ByteBufCodecs`=`yv` 的 registry codec | `kp.<clinit>` 11–19；`kp.a(yx)` 0–6；`yv.a(akq)` 0–9；`yv$16.a(wk)` 1、7、11；`yv$16.b(wk)` 5–12 | 类型 discriminator 为 VarInt，经当前 `Registries.DATA_COMPONENT_TYPE` 的 registry codec 解析；IdMap 查找及 registry 来自同一个 buffer 的 RegistryAccess。 |
| `ClientboundContainerSetContentPacket`=`acp(wk)` | 6、14、21–33、37–49 | `window_items` 读取 unsigned windowId、stateId、`OPTIONAL_LIST_STREAM_CODEC` 的 Slot 列表和独立 carried/cursor Slot。 |
| `ClientboundContainerSetSlotPacket`=`acr(wk)` | 6、14、22、29–41 | `set_slot` 读取 signed windowId、stateId、signed short slot，再读取单个 Slot。 |

