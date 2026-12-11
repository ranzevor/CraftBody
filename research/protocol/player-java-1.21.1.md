# Java 1.21.1 玩家、位置、属性与生命周期证据

本文为后续玩家领域、物理状态和同步契约提供固定版本依据，目标为 Java 1.21.1 / 协议 767 / DataVersion 3955。官方结论来自客户端与服务端制品的 mappings 和静态字节码，候选差异来自固定公开 schema 与公开包体解析入口。

## 固定输入与复核入口

官方下载来源、版本元数据及完整制品摘要见[固定官方输入](registry-java-1.21.1.md#固定输入)和[官方版本来源](nbt-java-1.21.1.md#固定来源)。以下输入均按表中实际大小及 SHA-256 核对：

| 输入 | 本地研究路径 | 字节数 | SHA-256 |
| --- | --- | ---: | --- |
| 官方客户端 | `var/tmp/registry-java-1.21.1/client-1.21.1.jar` | 26836906 | `499f6897d1837516680f3114072d8106e11c9adcd933fe5cf051b551089b0c99` |
| 官方客户端 mappings | `var/tmp/registry-java-1.21.1/client-mappings.txt` | 9598610 | `140c47931cccc8fc9e4c22d7603e2d714d1a953a146f51ea7397d95c955536ec` |
| 官方服务端内部 JAR | `var/tmp/nbt-java-1.21.1/server-inner-1.21.1.jar` | 17635929 | `c301de10f575027d13eac18c7f34409d60648cf56a35d566aa1f530ff617840a` |
| 官方服务端 mappings | `var/tmp/nbt-java-1.21.1/server-mappings.txt` | 7456063 | `9d0b04bead421c8229aff14b534432bbc927bea642e7c8593d1276b8df8ba53f` |
| 固定公开 1.21.1 protocol.json | `research/protocol/node_modules/minecraft-data/minecraft-data/data/pc/1.21.1/protocol.json` | 247587 | `1f5f23d1d1425a12d1b46d78dbc2b79038ea456cc1be11c942a79bebd8d3f43a` |

客户端及 mappings 的 SHA-1 分别为 `30c73b1c5da787909b2f73340419fdf13b9def88` 和 `2244b6f072256667bcd9a73df124d6c58de77992`，与固定官方来源声明一致。服务端内部 JAR 来自固定 server bundle 的 `META-INF/versions/1.21.1/server-1.21.1.jar`，不是单独下载的另一个版本。原始制品留在忽略的研究目录，不进入发行内容。

候选固定为 minecraft-data 3.117.0、minecraft-protocol 1.68.0，声明和锁定入口为[研究依赖](package.json)与[研究锁文件](package-lock.json)。复核时先验证输入摘要，再分别从客户端或服务端 mappings 定位正式类名，不能用一端的混淆名推断另一端。本文的源码行来自 mappings，偏移为 `javap -c -p` 输出的方法内字节码偏移。

在仓库根目录可使用以下静态入口：

```sh
javap -classpath var/tmp/registry-java-1.21.1/client-1.21.1.jar -c -p fzg geb fzo bsr btn cmx cmu cpq dct agd aei buw but bus buy
javap -classpath var/tmp/nbt-java-1.21.1/server-inner-1.21.1.jar -c -p aur aqv aqt cmw ju jz buv
```

## 登录身份、世界与模式

`ClientPacketListener.handleLogin` 对应客户端 `fzg.a(adl)`，源码 410–477：

| 偏移 | 官方行为 | 契约用途 |
| --- | --- | --- |
| 28–63 | 读取 CommonPlayerSpawnInfo、世界资源键和 dimension type holder | 世界名称与维度类型分别保存 |
| 184–272 | player 为 null 时创建 LocalPlayer，初始 yaw 设置为 -180 | 为新实体建立客户端初态 |
| 289 | 调用 LocalPlayer.resetPos | 初态不等于服务器已确认的位置 |
| 299–303 | 将 login.entityId 设为自身玩家实体 ID | 后续实体包按此 ID 过滤 |
| 442–460 | 设置死亡位置与 portalCooldown | 使用 SpawnInfo 字段，不从其他实体补齐 |
| 470–478 | 设置当前与前一 GameType | 解释模式及其客户端能力影响 |

官方login构造器adl(wk)偏移2使用readInt取得entityId，完整signed32均可读取；不能额外收窄为正数。dimension_type则使用非负signed32注册序号。公开SpawnInfo mapper对current0..3返回四种模式名称，其他值返回原signed数；自有包体适配后的previousGamemode为signed数。无死亡位置具有自有death字段且值为undefined，具名转换将其表达为领域null。

最低字段包括自身 entityId、世界名称、解析后的 dimension type、gamemode、previousGamemode、debug/flat、signed64 hashed biome seed（混淆后的生物群系种子）、death location 和 portalCooldown。服务端 ServerPlayer.createCommonSpawnInfo 对应 aqv.b(aqu)，源码 2003–2012，偏移 12–16 读取世界种子后调用 BiomeManager.obfuscateSeed（ddy.a）再写入 SpawnInfo；该字段用于生物群系定位，不作为原世界生成种子。注册表与 dimension holder 的解释见[注册证据](registry-java-1.21.1.md#配置与注册表)：holder 使用直接 ordinal，不加减 1；世界名称不是 dimension type key。

`CommonPlayerSpawnInfo` 对应 `agd(wk)`，源码 28–39，偏移 25 和 32 均调用 readByte。current mode 交给 `GameType.byId`，previous mode 交给 `byNullableId`。客户端 `dct.b(int)`，源码 112–115，偏移 0–11 仅将 -1 解释为 null；其他值调用 byId。`dct.<clinit>` 偏移 87–101 使用 ByIdMap 的 ZERO 越界策略，越界模式回落 survival。因此其他负值不能一概解释为 null；领域若选择更严格的输入条件，应区别于官方解码行为。有符号字段的候选差异见[包体 signed byte 证据](registry-java-1.21.1.md#包体signed-byte差异)。

## 健康、饥饿与能力

`ClientPacketListener.handleSetHealth` 对应 `fzg.a(afe)`，源码 1100–1104，偏移 16–54 同时处理 health、food 和 saturation。健康 metadata 单独到达不能证明 food/saturation 已同步。

健康包构造器afe(vw)偏移6/14/22分别读取health:f32、food:signed32 VarInt及foodSaturation:f32，不限制普通游戏范围。LocalPlayer.hurtTo对应geb.H(float)，源码353–371，首次和后续路径均调用LivingEntity.setHealth；动画与受伤计时分支不改变最终夹取规则。setHealth对应btn.v(float)，源码1124–1125，偏移7–19使用Mth.clamp；getMaxHealth对应btn.eN()，偏移7把属性double转为f32。clamp对应ayo.a(float,float,float)，偏移0–13先比较下界，再Math.min(value,max)：+Infinity归max，−Infinity归0，NaN仍为NaN，范围内−0保留。

FoodData构造器cpq()，源码18–22，偏移5–19建立food=20、lastFood=20、saturation=5，exhaustion和tickTimer为0。food setter cpq.a(int)与saturation setter cpq.b(float)偏移0–5均直接赋值，完整signed32及异常f32保留。metadata health走SynchedEntityData.assignValues的aka.a(List)，源码115–121，偏移37–53；私有assignValue偏移92–97直接DataItem.setValue。LivingEntity.onSyncedDataUpdated不处理HEALTH，Player未覆盖该回调，因而该路径绕过setHealth夹取。metadata health=50可直接成为镜像50，后续update_health=50才按maxHealth夹取。

`ServerPlayer.doTick` 对应服务端 `aqv.m()`，源码 587–654，偏移 85–207 在health或food数值改变，或saturation“是否为零”改变时发送update_health，并更新发送缓存。saturation 的非零数值变化本身不保证立即发包，领域只能陈述最近收到的数值及来源时刻。

首次玩家的 lastSentHealth 使用哨兵；`resetSentInfo` 对应 `aqv.x()`，源码 1386–1387，把它设为 -1e8。`PlayerList.sendAllPlayerInfo` 对应 `aur.f(aqv)`，源码 731–734，偏移 7–8 调用此方法。重生的 `restoreFrom` 对应 `aqv.a(aqv,boolean)`，源码 1415–1467，偏移 286–302 将 lastSentHealth 和 lastSentFood 设为 -1。正常后续 tick 因此会重新发送真实健康包；不以构造的 health/food 默认值替代此来源。

`ClientPacketListener.handlePlayerAbilities` 对应 `fzg.a(adu)`，源码 1826–1834，偏移 17–80 分别覆盖四种能力和两种速度：

| wire 内容 | 含义 |
| --- | --- |
| flags bit 0 | invulnerable |
| flags bit 1 | flying |
| flags bit 2 | mayfly |
| flags bit 3 | instabuild |
| flyingSpeed、walkingSpeed | 独立 f32 值 |
| 不在包中的 mayBuild | 由 GameType 的客户端规则决定 |

abilities构造器adu(vw)偏移5读取signed byte，仅构造低四位对应布尔值，72/80读取两个f32。CraftBody原始输入记录保留完整signed byte，高位不解释为新权限。cmu.a(float)、cmu.b(float)偏移0–5直接赋值，速度不限制finite或非负。flying=true且mayfly=false的输入在包处理阶段也不自动归一。默认飞行/步行速度的f32 bits分别为3d4ccccd、3dcccccd。

`Abilities` 构造器 `cmu()`，源码 6–13，偏移 5–18 建立 mayBuild=true、flyingSpeed=0.05f、walkingSpeed=0.1f，其余四个能力初始为 false。Java float 默认值对应 `Math.fround(0.05)` 和 `Math.fround(0.1)`。

`GameType.updatePlayerAbilities` 对应 `dct.a(cmu)`，源码 61–77，偏移 0–91：spectator 使 mayfly/invulnerable/flying 为 true、instabuild 为 false；survival/adventure 清除四个能力；creative 设置 mayfly/instabuild/invulnerable，但不会主动清除已有 flying。mayBuild 从模式的放置限制计算，不能从 wire flags 的保留位推导。

首次客户端login的fzg.a(adl)偏移13–25创建新GameMode；fzo构造器偏移25–29默认SURVIVAL，358先adjustPlayer应用SURVIVAL，478再应用login模式。因此首次creative的flying=false，来源仍是先前SURVIVAL写入。

重生的fzg.a(aei)在两个分支都创建新LocalPlayer；cmx构造器偏移31–50建立新的FoodData和Abilities。471先adjustPlayer应用旧localPlayerMode，581再应用新模式；不复制或重放旧abilities包、旧布尔值或旧速度。旧creative且旧镜像flying=true到新creative后变为false；旧spectator到新creative后保持true。512–529复制的两个float是旋转效果强度。原始前置abilities输入可以保留其旧实体来源，新镜像仍按上述构造和模式顺序建立。

首次登录的 `PlayerList.placeNewPlayer` 对应 `aur.a(vt,aqv,arj)`，源码 146–288，偏移 428–441 明确发送 abilities。重生的不同发送顺序见下文，不能把“respawn 后必有新 abilities”作为统一条件。

## 模式变更事件

ClientPacketListener.handleGameEvent对应fzg.a(adb)，源码1346–1402。偏移22–37先读取原f32参数，再执行f32的加0.5f与Mth.floor；CHANGE_GAME_MODE分支偏移125–137把所得signed32编号交GameType.byId，再更新当前GameMode。Mth.floor/ayo.d(float)偏移0–17先f2i转换，随后与i2f结果比较，必要时按Java signed32执行减1。GameType/dct的clinit偏移87–101使用ByIdMap.ZERO；0..3对应survival、creative、adventure、spectator，其他编号归survival。

因此1.5f进入adventure；Math.fround(0.49999997)+0.5f在f32舍入后达到1。NaN经floor得到0，−Infinity先饱和到Integer.MIN_VALUE，减1回绕为Integer.MAX_VALUE，最后归survival。不能直接截断原参数、使用Math.round替代f32中间值，或按普通游戏区间拒绝已解码输入。

[模式输入适配](../../src/adapters/minecraft/playerModeInput.js)保存原值、归一编号和模式；当前实体按接收线序更新能力，[连接装配回归](../../tests/minecraft-domain.test.js)与[公开包TCP](fixtures/minecraft-connection-driver.test.mjs)核验模式切换、当前实体保留和后续重生。

## 自身 metadata 与当前物理 pose

`ClientPacketListener.handleSetEntityData` 对应 `fzg.a(aez)`，源码 550–555，偏移 13–33 按 packet.entityId 查找实体，再应用该实体的 metadata；实体不存在时跳过应用。自身玩家归约须匹配已绑定的 entityId，其他实体不能写入自身状态。

### 21 项索引、serializer 与构造默认

索引由 Entity、LivingEntity、Player 的静态 defineId 继承分配，覆盖 0..20。证据为 `bsr.<clinit>` 偏移 36–121、`btn.<clinit>` 43–117、`cmx.<clinit>` 196–259；`ClassTreeIdRegistry/axg.c(Class)` 从已有父类末索引继续分配。默认值来自 `bsr` 构造器偏移 222–318、`btn.a(aka$a)` 0–82、`cmx.a(aka$a)` 0–89。

| 索引 | 官方字段 | serializer ID / 公开名称 | DataItem 注册默认 |
| ---: | --- | --- | --- |
| 0 | Entity.DATA_SHARED_FLAGS_ID | 0 / byte | signed byte 0 |
| 1 | DATA_AIR_SUPPLY_ID | 1 / int | signed32 300 |
| 2 | DATA_CUSTOM_NAME | 6 / optional_component | Optional.empty |
| 3 | DATA_CUSTOM_NAME_VISIBLE | 8 / boolean | false |
| 4 | DATA_SILENT | 8 / boolean | false |
| 5 | DATA_NO_GRAVITY | 8 / boolean | false |
| 6 | DATA_POSE | 21 / pose | STANDING，ID 0 |
| 7 | DATA_TICKS_FROZEN | 1 / int | signed32 0 |
| 8 | LivingEntity.DATA_LIVING_ENTITY_FLAGS | 0 / byte | signed byte 0 |
| 9 | DATA_HEALTH_ID | 3 / float | 1.0f |
| 10 | DATA_EFFECT_PARTICLES | 18 / particles | 空 List.of() |
| 11 | DATA_EFFECT_AMBIENCE_ID | 8 / boolean | false |
| 12 | DATA_ARROW_COUNT_ID | 1 / int | signed32 0 |
| 13 | DATA_STINGER_COUNT_ID | 1 / int | signed32 0 |
| 14 | SLEEPING_POS_ID | 11 / optional_block_pos | Optional.empty |
| 15 | Player.DATA_PLAYER_ABSORPTION_ID | 3 / float | +0.0f |
| 16 | DATA_SCORE_ID | 1 / int | signed32 0 |
| 17 | DATA_PLAYER_MODE_CUSTOMISATION | 0 / byte | signed byte 0 |
| 18 | DATA_PLAYER_MAIN_HAND | 0 / byte | signed byte 1，RIGHT |
| 19 | DATA_SHOULDER_LEFT | 16 / compound_tag | 独立 new 空 CompoundTag |
| 20 | DATA_SHOULDER_RIGHT | 16 / compound_tag | 另一独立 new 空 CompoundTag |

`Entity.getMaxAirSupply/bsr.cl()`，源码 2599、偏移 0–3 返回 300。`LivingEntity` 构造器，源码 187–284、偏移 126–131 随后执行 setHealth(maxHealth)，默认玩家构造完成健康为 20f；DataItem 用于非默认比较的健康基准仍是 1f。两个肩膀各自分配 CompoundTag；每项 DataItem 初始的 current 与 default 指向该项同一输入对象。

`ServerEntity.sendDirtyEntityData/aqt.g()`，源码 348–364、偏移 8–41 只发送 dirty metadata；默认空气、flags 或 pose 可以一直没有独立包。构造默认可用于客户端镜像初始化，但不能作为服务器同步证据，也不能逐字段等待所有默认值都“收到一次”。

### 完整 serializer 注册顺序

`EntityDataSerializers/ajy.<clinit>` 偏移 350–533 的实际 registerSerializer 调用顺序如下；字段声明顺序与注册 ID 不同。`ajy.a(int)` 通过 `CrudeIncrementalIntIdentityHashBiMap/axk.a(int)` 查找，负数、越界或未注册槽位返回 null。

| ID | 官方名称 | ID | 官方名称 | ID | 官方名称 |
| ---: | --- | ---: | --- | ---: | --- |
| 0 | BYTE | 11 | OPTIONAL_BLOCK_POS | 22 | CAT_VARIANT |
| 1 | INT | 12 | DIRECTION | 23 | WOLF_VARIANT |
| 2 | LONG | 13 | OPTIONAL_UUID | 24 | FROG_VARIANT |
| 3 | FLOAT | 14 | BLOCK_STATE | 25 | OPTIONAL_GLOBAL_POS |
| 4 | STRING | 15 | OPTIONAL_BLOCK_STATE | 26 | PAINTING_VARIANT |
| 5 | COMPONENT | 16 | COMPOUND_TAG | 27 | SNIFFER_STATE |
| 6 | OPTIONAL_COMPONENT | 17 | PARTICLE | 28 | ARMADILLO_STATE |
| 7 | ITEM_STACK | 18 | PARTICLES | 29 | VECTOR3 |
| 8 | BOOLEAN | 19 | VILLAGER_DATA | 30 | QUATERNION |
| 9 | ROTATIONS | 20 | OPTIONAL_UNSIGNED_INT | | |
| 10 | BLOCK_POS | 21 | POSE | | |

此表证明编号与字段绑定；Component、Particle、Holder 等完整领域 CODEC 的准入仍须分别核验，不能用公开 schema 的 31 分支可遍历或往返成功替代。

### 解码、应用与回调

`ClientboundSetEntityDataPacket.unpack/aez.a(wk)`，源码 32–39、偏移 8–32 使用 unsigned byte 索引，255 终止，0..254 为实际条目索引，重复索引保持线序。`DataValue.read/aka$c.a(wk,int)`，源码 148–154、偏移 0–27 先读取 signed32 VarInt serializer ID，未注册时抛 DecoderException。包完整解码后才交给实体；后项解码失败时，前项尚未应用。

`SynchedEntityData.assignValues/aka.a(List)`，源码 115–121、偏移 26–53 对每项立即赋值并调用单字段回调，61–66 仅在所有条目及单字段回调成功后调用列表回调，空列表也调用。重复值不去重；后项或回调失败保留已生效前缀。Entity列表回调为no-op，玩家继承链未覆盖，不附加领域副作用。`assignValue/aka.a(DataItem,DataValue)`，源码 125–129、偏移 0–91 检查 serializer 一致性，不一致抛 IllegalStateException；92–97 直接替换保存值，不经领域 setter。自身玩家数组长度为 21，索引 21..254 在应用时数组越界；应用阶段失败前的条目可能已经生效。其他实体拥有各自索引布局，玩家索引/type 规则只在绑定自身实体后的玩家归约层执行。

| 输入或字段 | 保存值与派生状态 |
| --- | --- |
| BYTE | `yv$12.a(ByteBuf)` 偏移 0–7 使用 readByte；0xff 保存为 -1，不先转成 u8 |
| INT | `yv$25.a(ByteBuf)` 调用 `wq.a(ByteBuf)`；保存 signed32，可表示 -1 和 -2147483648 |
| health 9 | metadata 可直接保存 50、NaN 或 Infinity；本回调不调用 setHealth，不套用健康包的 maxHealth 夹取 |
| main hand 18 | `Player.getMainArm/cmx.fq()` 偏移 0–28 将 0 解释为 LEFT，其余任意 byte 为 RIGHT；原始 -1 仍保留 |
| sleepingPos 14 | `btn.a(ajw)` 偏移 5–38 对 present 调用 `btn.a(jd)`，移至 x+0.5、y+0.6875、z+0.5；empty 不恢复此前位置。`btn.fH()` 直接取 Optional.isPresent |
| living flags 8 | `btn.a(ajw)` 偏移 41–144 与 `LocalPlayer.onSyncedDataUpdated/geb.a(ajw)`，源码 554–571、偏移 5–107 处理使用物品与手；指定手为空时 `geb.c(bqq)` 直接返回，raw 使用位为 1 与 startedUsingItem=false 可并存 |
| shared flags 0 | `geb.a(ajw)` 偏移 107–149 根据 fall flying 状态处理本地音效；不修改健康 |

metadata 保存值、服务器包来源与回调后客户端状态分别表达。空 Optional 的公开解析对象保留 own-property `value:undefined`；粒子项无额外载荷时保留 `data:undefined`。JSON 序列化会省略 undefined、将 NaN/Infinity 写为 null、将 -0 写为 0，不能用 JSON 显示值判断原始数值或字段缺失。

### pose 与当前物理状态

`Pose/bua` 的 ID 为：0 STANDING、1 FALL_FLYING、2 SLEEPING、3 SWIMMING、4 SPIN_ATTACK、5 CROUCHING、6 LONG_JUMPING、7 DYING、8 CROAKING、9 USING_TONGUE、10 SITTING、11 ROARING、12 SNIFFING、13 EMERGING、14 DIGGING、15 SLIDING、16 SHOOTING、17 INHALING。`bua.<clinit>` 偏移 282–310 选用 ByIdMap.ZERO；`axe.a(int,Object[],Object,int)` 偏移 0–16 将负数及大于等于 18 的 ID 解释为 STANDING。

包体端口保留 pose 的 signed32 raw 值；玩家归约须另保存 ZERO 解释后的 pose。18/-1 是合法 VarInt 输入，不能作为畸形包拒绝，也不能仅在包体中改为 0 而丢失原值。已知非玩家 pose 可保存；`Player.getDefaultDimensions/cmx.e(bua)` 偏移 0–15 对尺寸表未覆盖的姿态使用站立默认尺寸。

- `Entity.setPose/bsr.b(bua)`，源码 422–423、偏移 0–8 写入 synched data；`bsr.a(ajw)` 偏移 0–14 对每条服务器pose赋值调用refreshDimensions，包括值相同的重复条目；本地setPose经SynchedEntityData.set的值相等检查，相同值不触发回调。
- `Player.tick/cmx.l()`，源码 286–365、偏移 384 调用 updatePlayerPose。
- `Player.updatePlayerPose/cmx.fR()`，源码 454–488、偏移 11–94 结合 fall flying、sleeping、swimming、spin attack、shift 与 flying 选择候选；95–145 根据可容纳空间选择最终姿态，必要时退为 CROUCHING 或 SWIMMING。
- `canPlayerFitWithinBlocksAndEntitiesWhen/cmx.h(bua)`，源码 491、偏移 0–26 根据当前坐标及姿态尺寸生成碰撞箱并检查世界空间。

最近服务器 raw pose、ZERO 解释值和当前客户端/物理 pose 具有不同来源。收到 STANDING 不单独证明当前碰撞箱或可通行性；当前物理姿态还须有对应世界、碰撞及控制状态。

### 身体尺寸与scale

Player尺寸表由cmx.<clinit>偏移27–193构造，cmx.e(bua)偏移0–15对未覆盖姿态取站立默认。下列宽、高和眼高均为f32常量；Player为成年尺寸。

| 姿态 | 宽 | 高 | 眼高 | 缩放 |
| --- | --- | --- | --- | --- |
| STANDING及未覆盖姿态 | 0.6 | 1.8 | 1.62 | 按scale |
| FALL_FLYING、SWIMMING、SPIN_ATTACK | 0.6 | 0.6 | 0.4 | 按scale |
| CROUCHING | 0.6 | 1.5 | 1.27 | 按scale |
| SLEEPING | 0.2 | 0.2 | 0.2 | 固定 |
| DYING | 0.2 | 0.2 | 1.62 | 固定 |

LivingEntity.getDimensions/btn.a(bua)偏移0–25直接返回睡眠常量，其余姿态调用getDefaultDimensions后scale(getScale)。睡眠常量由btn.<clinit>偏移120–135构造；getScale/btn.eb()偏移11–20从generic.scale有效Double值收窄float，sanitizeScale/btn.b(float)偏移0–1原样返回。EntityDimensions.scale/bsu.a(float,float)偏移0–19对fixed或两个因子均为1返回原尺寸，28–42用fmul计算宽、高和眼高。DYING保留眼高1.62，不将它夹到0.2高的碰撞箱内。

[身体原语](../../src/world/playerBody.js)由每实体持有，服务器pose与当前坐标形成尺寸、碰撞箱和眼位；[身体回归](../../tests/player-body.test.js)核验18姿态、固定与缩放差异、重复刷新、异步读取和实体隔离。世界碰撞及本地pose选择继续按S2-05接入。

### 重生非默认复制

`getNonDefaultValues/aka.c()`，源码 99–111、偏移 13–63 按索引升序遍历，不按原包线序或 dirty 位收集。`DataItem.isSetToDefault/aka$b.d()`，源码 195、偏移 0–11 使用注册 default.equals(current)：health20 相对注册1为非默认，absorption=-0 相对默认+0也为非默认，空 List 与空 Compound 依据内容相等。

`DataValue.create/aka$c.a(ajw,Object)`，源码 133–134、偏移 14–16 调用 serializer.copy。`ForValueType/ajx$a.copy`，源码 18、偏移 0–1 返回同一值，PARTICLES 使用该实现；`ajy$3.a(ub)`，源码 120、偏移 0–4 调用 CompoundTag.copy。`ub.i()` 偏移 0–24 经每项 Tag.copy 重建 Map；`ListTag/uh.e()`，源码 345–347、偏移 0–52 重建 List，对可变子 Tag 继续复制。项目内部镜像须防止调用方就地修改 current/default 或共享 List。

`ClientPacketListener.handleRespawn/fzg.a(aei)`，源码 1114–1182、偏移 223–296 在两分支均创建新 LocalPlayer；KEEP_ENTITY_DATA 位 0x02 启用时，351–381 复制旧非默认 metadata，384–421 再复制属性，423 调用 resetPos。`LocalPlayer.resetPos/geb.y()`，源码 667–683、偏移 0–4 强制 STANDING；19–76 在 minY < 候选Y < maxY 时先设置该轮当前位置，再检查世界 noCollision，冲突时把候选Y加1后重试。候选越界后退出，不补设越界位置。79–88 清速度/pitch，92–96 设健康为当前 maxHealth。复制的旧 pose/health 随后覆盖；sleepingPos 等其他非默认 metadata 可保留，重置姿态不等于清除睡眠位置。

### 项目边界探针与剩余准入

以下为 metadata 专用约束修复前的共享描述符基线：`createWirePreflight`、`createWireEncoder` 及 `createPacketBoundary` 的适配器来自提交 `773db17`；公开工厂使用本页固定研究依赖。探针为公开 createDeserializer 的调用计数包装，不连接服务器；hex 包含 packet ID 0x58 与 entity ID 1。

| 固定 wire | 修复前真实项目 decode | 处理位置 |
| --- | --- | --- |
| `5801001fff` | 接受 type=31、value=undefined，候选解析 1 次 | 通用 metadata serializer 必须拒绝未知 ID |
| `580100ffffffff0fff` | 接受 type=-1、value=undefined，候选解析 1 次 | 同上 |
| `5801150101ff` | 接受 key21、type=int、value1 | 自玩家应用索引校验；通用 codec 不限制全部实体为 21 项 |
| `5801090132ff` | 接受 key9、type=int、value50 | 自玩家应用 serializer 匹配 |
| `58011310030000002aff` | 接受 compound_tag 根 `{type:'int',value:42}` | 通用 COMPOUND_TAG 必须要求 Compound 根 |
| `5801131000ff` | 接受 compound_tag 根 `{type:'end',value:undefined}` | 同上；通用 NBT 读取不能全局禁用 End 根 |
| `58010a12ffffffff0fff` | 已在解析前拒绝，fieldPreflight / invalidCount；候选解析 0 次 | 现有计数门禁有效 |
| `5801061512ff` | 接受 raw pose18 | 玩家保存 raw18 与 ZERO 解释0 |
| `58010615ffffffff0fff` | 接受 raw pose-1 | 玩家保存 raw-1 与 ZERO 解释0 |
| `5801ff000001` | 已在解析前拒绝，fieldPreflight / trailingBytes；候选解析 0 次 | 现有完整消费门禁有效 |

共享 mapper 对未知数字透传，switch 缺失 default 时落到 void；因此未知 serializer 会被两端误当成无载荷分支。compound_tag 的公开描述仍是 anonymousNbt，`readWireNbt` 按通用 NBT 约定物化 End 或标量根，不负责该 serializer 的 Compound 类型要求。上述约束应限定在固定 entityMetadataEntry 的 serializer 映射及 COMPOUND_TAG 分支，供预检、自有编码与注入编码参数校验共同使用；不能收紧所有 mapper、NBT 根或实体索引。

自有 encoder 与 packetBoundary.encode 对表中未知 serializer、Compound Int/End、玩家索引/type及 raw pose 项均原样生成相同 hex。将原公开 parser 的结果再编码时，负 particles 已丢成空数组、尾部已被丢弃，仅得到合法 `58010a1200ff` / `5801ff`；这不能作为原始畸形 wire 绕过项目 decode 的证据。

合法对照已走通真实项目边界：`5801020600ff` 返回 optional_component.value=undefined，`58010e0b00ff` 返回 optional_block_pos.value=undefined，`58010a1200ff` 返回 particles=[]，`58010a120100ff` 返回粒子 `{type:'angry_villager',data:undefined}`。`580113100a00ff` 返回空 Compound；嵌套 `580113100a01000178ff0900016c0300000002ffffffff0000000200ff` 返回 byte -1 与 int List[-1,2] 的 typed NBT 树。重复 health50→5保持两条线序；signed byte -1、signed32 -1/-2147483648 均完整保留。

serializer25 的公开描述 `optional_global_pos:['option','string']` 另缺少坐标。官方 `ajy.<clinit>` 偏移 212–228 对 GlobalPos.STREAM_CODEC 包装 optional；`GlobalPos/jl.<clinit>`，源码 16–23、偏移 20–47 依次组合 dimension ResourceKey.streamCodec 与 BlockPos.STREAM_CODEC。`akq.b(akq)` 偏移 0–19 经 ResourceLocation 的 UTF8 string codec；`jd$1.a(ByteBuf)` 调用 `vw.b(ByteBuf)` 偏移 0–7 读取一个 big-endian long 再构造 BlockPos。因此 present 布局为 Boolean、dimension 的 VarInt 长度 UTF8 字符串、8 字节 packed BlockPos。

独立布局反例 `5801001901136d696e6563726166743a6f766572776f726c640000004000002040ff` 表达维度 minecraft:overworld、pos(1,64,2)。修复前公开工厂与项目边界都将其错读为四条：optional_global_pos 字符串，以及 key0/byte0、key64/byte0、key32/serializer64/value=undefined；缺坐标的 `5801001901136d696e6563726166743a6f766572776f726c64ff` 反而被接受。该反例只验证 serializer25 线布局，不用于自玩家 key0 应用。未知 serializer 门禁可拒绝错读出的64，但不能替代 GlobalPos 完整读取；专用描述符、完整读取及固定反例分别处理该缺口，完整31项serializer领域语义另行准入。

当前[固定Entry适配](../../src/adapters/minecraft/metadataWire.js)为共享编译器补充strict serializer和Compound根，并修正GlobalPos分支；[包体边界](../../src/adapters/minecraft/packetBoundary.js)直接使用自有物化结果，metadata不再进入候选parser。[独立边界回归](../../tests/metadata-wire.test.js)、[物化及预算回归](../../tests/wire-materialize.test.js)和[固定公开表组合](fixtures/packet-metadata-semantics.test.mjs)保存未知ID、两端根约束、完整GlobalPos、缺坐标、重复线序、signed字段、原始pose和隔离反例。[连接领域](../../src/adapters/minecraft/minecraftDomain.js)已匹配自身身份并按索引/type应用通用metadata，[输入适配](../../src/adapters/minecraft/entityMetadataInput.js)在应用前完整解码复杂值；数据镜像保存原始pose与ZERO解释，bit2已复制不涉及客户端回调的非默认数据并最终重置健康。0/6/8/14的实际客户端回调及重生位置过程继续接入；[粒子网络布局及基础约束](particle-java-1.21.1.md)由共享描述符与三包自有读取核验；Component、完整ParticleOptions/ItemStack、注册Holder等领域CODEC和Java服务端场景继续验收。

## 属性逐 key 快照与真实注册 ID

`Attributes.<clinit>` 对应 `buw`，源码 12–42，按下表顺序注册。`buw.a(String,Attribute)` 偏移 0–8 调用 BuiltInRegistries.ATTRIBUTE；`Registry.registerForHolder` 对应 `jz.b(jz,akr,T)` 进入 MappedRegistry。`MappedRegistry.register` 对应 `ju.a(akq,T,jy)`，源码 128–163，偏移 204–239 以 byId.size 为新 ID。因此表中顺序就是真实 wire ID。

Player.createAttributes 对应 `cmx.fM()`，源码258–269，新增attack_damage=1，覆写movement_speed=0.10000000149011612；其余living基础来自 `btn.dV()`，源码319–337。Living的18项加入次序为18/15/21/0/1/17/27/24/13/23/10/14/22/7/8/30/20/3；Player再加入2，覆写21，加入4/16/6/9/5/28/25/19/29。玩家supplier合计28项，不包括11/12/26；表中“非玩家”仅表示注册默认，不建立玩家实例。

| ID | key | 玩家 base / 注册默认 | sanitize 范围 | syncable |
| ---: | --- | ---: | --- | --- |
| 0 | generic.armor | 0 | 0..30 | 是 |
| 1 | generic.armor_toughness | 0 | 0..20 | 是 |
| 2 | generic.attack_damage | 玩家 1；注册 2 | 0..2048 | 否 |
| 3 | generic.attack_knockback | 0 | 0..5 | 否 |
| 4 | generic.attack_speed | 4 | 0..1024 | 是 |
| 5 | player.block_break_speed | 1 | 0..1024 | 是 |
| 6 | player.block_interaction_range | 4.5 | 0..64 | 是 |
| 7 | generic.burning_time | 1 | 0..1024 | 是 |
| 8 | generic.explosion_knockback_resistance | 0 | 0..1 | 是 |
| 9 | player.entity_interaction_range | 3 | 0..64 | 是 |
| 10 | generic.fall_damage_multiplier | 1 | 0..100 | 是 |
| 11 | generic.flying_speed | 非玩家：0.4 | 0..1024 | 是 |
| 12 | generic.follow_range | 非玩家：32 | 0..2048 | 否 |
| 13 | generic.gravity | 0.08 | -1..1 | 是 |
| 14 | generic.jump_strength | 0.41999998688697815 | 0..32 | 是 |
| 15 | generic.knockback_resistance | 0 | 0..1 | 否 |
| 16 | generic.luck | 0 | -1024..1024 | 是 |
| 17 | generic.max_absorption | 0 | 0..2048 | 是 |
| 18 | generic.max_health | 20 | 1..1024 | 是 |
| 19 | player.mining_efficiency | 0 | 0..1024 | 是 |
| 20 | generic.movement_efficiency | 0 | 0..1 | 是 |
| 21 | generic.movement_speed | 玩家 0.10000000149011612；注册 0.7 | 0..1024 | 是 |
| 22 | generic.oxygen_bonus | 0 | 0..1024 | 是 |
| 23 | generic.safe_fall_distance | 3 | -1024..1024 | 是 |
| 24 | generic.scale | 1 | 0.0625..16 | 是 |
| 25 | player.sneaking_speed | 0.3 | 0..1 | 是 |
| 26 | zombie.spawn_reinforcements | 非玩家：0 | 0..1 | 否 |
| 27 | generic.step_height | 0.6 | 0..10 | 是 |
| 28 | player.submerged_mining_speed | 0.2 | 0..20 | 是 |
| 29 | player.sweeping_damage_ratio | 0 | 0..1 | 是 |
| 30 | generic.water_movement_efficiency | 0 | 0..1 | 是 |

同步标记来自每项注册时 setSyncable 的实际调用。非同步属性的真实服务端修改不能仅凭 entity_update_attributes 获知；客户端已知默认不等于服务端现值证明。

`ClientPacketListener.handleUpdateAttributes` 对应 `fzg.a(aga)`，源码 2091–2115：

| 偏移 | 行为 |
| --- | --- |
| 13–54 | 先按 entityId 找到对应 LivingEntity |
| 91–129 | 取属性实例；不在该实体 supplier 的属性被跳过 |
| 132–185 | 对每个收到的 key 设 base、清除该 key 全部 modifiers，再添加本包 modifiers |

未出现的key保留；这是逐key快照，不是整张表替换。setBaseValue调用发生在偏移139，removeModifiers在144，addTransientModifier在185。`AttributeInstance.setBaseValue`采用Java double比较：+0与−0相等时不写，NaN每次触发写入；归约不能用Object.is代替该setter行为。`aqt.g()` 偏移 61–97 只发送 dirty 属性集合，不保证完整表。`AttributeMap` 对应 `but` 采用按需实例化：值读取可直接使用 supplier；不能因为属性没有出现就假定其不存在。

modifier公开字段uuid实际为ResourceLocation id。网络列表是ArrayList，保留重复项；`AttributeInstance.addModifier`对应 `bus.f(buu)`，对同一资源ID执行putIfAbsent，重复后抛IllegalArgumentException，handler不捕获。不能覆盖或去重；abc与minecraft:abc按ResourceLocation是同一ID。默认namespace为minecraft，冒号首位同样使用默认namespace；空path合法。名称字符规则分别为namespace的[a-z0-9_.-]和path额外允许/。

`AttributeInstance.calculateValue`按operation分组计算：先把operation0逐项加到base得到b；operation1逐项执行value+=b×amount；operation2逐项执行value*=1+amount；最后sanitize。组内遍历由Object2ObjectOpenHashMap决定，不能采用网络列表顺序。`RangedAttribute.sanitizeValue`对应 `buy.a(double)`，源码35–38，偏移0–24将NaN归下界，Infinity夹为上界，−Infinity夹为下界；范围内−0保留，生命上限和scale的正下界分别夹为1和0.0625。结构读取、玩家supplier绑定、setter与有效值计算分别核验。

## 属性集合次序与重生重建

官方server bundle为51627615字节，SHA-256 `e3bc55693e93cda0188f2e60aea28113fc647c5e85a15fa3d1b347349231b4bb`；内嵌 `META-INF/libraries/it/unimi/dsi/fastutil/8.5.12/fastutil-8.5.12.jar` 为23326598字节，SHA-256 `b5543ee08d062d551cf0a5c9bc0fb70588b0382079029ba48941fa9c9be8a5d4`，与libraries.list一致。客户端同样使用fastutil8.5.12，SHA-1为 `c24946d46824bd528054bface3231d2ecb7e95e8`。本节动态检查只执行该固定集合库，不启动游戏类或服务端。

| 入口与方法内偏移 | 次序和状态契约 |
| --- | --- |
| `bus.<init>` 5–32；`bus.c(buu$a)` 0–7 | operation分组为EnumMap；每组按需建无参Object2ObjectOpenHashMap，全部/永久modifier分别用Object2ObjectArrayMap |
| 无参map构造1–5 | expected=16、loadFactor=0.75；初始n=minN=32、mask=31、maxFill=24 |
| `akr.hashCode` 0–18；`HashCommon.mix` 0–11 | 资源名称hash为31×namespace.hashCode()+path.hashCode()；mixed=h^(h>>>16)，其中h=hash×−1640531527，均按Java signed32 |
| `find` 32–100 | mix(hash)&mask选槽，冲突以(slot+1)&mask线性探测 |
| `insert` 27–59；`rehash` 31–123 | 比较旧size>=maxFill后扩容；第25项n32→64、第49项n64→128；rehash按旧槽降序重新探测 |
| `MapIterator.nextEntry` 58–154 | values按n−1至0槽降序遍历；合法资源名称不使用null键 |
| `putAll` 25–43；父类putAll 0–50 | 先按目标size+来源size预分配，再以来源fastIterator槽降序插入，碰撞次序可改变 |
| `removeEntry` 14–69；`shiftKeys` 6–115 | 删除后移动探测簇；n>minN、size<maxFill/4且n>16时缩容，阈值严格小于 |
| `bus.h()` 0–165 | 三组逐项执行double加法/乘法再sanitize；不能先合并amount |
| `bus.e()` 0–37；`bus.c(akr)` 20–45 | 取全部modifier副本后逐个删除，分组map保留，清空后容量回到minN32 |
| `bus.a(bus)` 0–77，即replaceFrom | 直接复制raw base与两个ArrayMap，清除并重建operation分组，通过putAll复制；标dirty，不复制cachedValue |

`fzg.a(aei)`偏移384–418在respawn bit1设置时走assignAllValues，否则走assignBaseValues。两者只遍历旧AttributeMap已经实例化的values：assignAllValues调用replaceFrom；assignBaseValues经setBaseValue复制base，因此+0/−0相等时保持新实例的既有base位模式。新supplier不含的属性返回null。

[固定库夹具](probes/AttributeMapProbe.java)使用静态核验后的资源namespace/path等价与hash，三键mix(hash)&31均为8：

| operation0输入，base=0 | 原分组计算 | 新默认map.putAll后计算 |
| --- | --- | --- |
| minecraft:m2→1e16，m38→−1e16，m80→1 | 槽10/9/8遍历m80、m38、m2；结果+0，raw bits=0 | 遍历m2、m38、m80；结果1，raw bits=3ff0000000000000 |

保留modifier的重生必须重建并重新计算，不能复制旧有效值。该固定库夹具核验69项断言，包含制品大小/摘要、浮点反例、复制预分配、扩缩容和直接clear保留容量；P01须在正式属性实现中覆盖这些结果及setter相等语义。可用JDK17或更新版本在临时目录编译工程夹具；游戏服务器仍使用Java21。将固定JAR路径与临时输出目录代入，Windows的classpath分隔符为分号，Linux为冒号；Java探针保存在probes，ESM公开编解码夹具保存在fixtures：

```text
javac -encoding UTF-8 -cp <fastutil-8.5.12.jar> -d <临时目录> research/protocol/probes/AttributeMapProbe.java
java -Dfile.encoding=UTF-8 -cp <临时目录><平台classpath分隔符><fastutil-8.5.12.jar> AttributeMapProbe
```

## 属性操作的 VarInt 契约

官方 `ClientboundUpdateAttributesPacket.AttributeSnapshot` 对应 `aga$a`。其MODIFIER_STREAM_CODEC在静态初始化偏移0–32组合资源名称、double和operation；STREAM_CODEC在35–80将它作为modifier列表元素。operation分支在16读取 `buu$a.e`：

| 入口 | 实际行为 |
| --- | --- |
| `buu$a.<clinit>`，偏移54–82 | 以连续ID 0/1/2及 `ByIdMap.OutOfBoundsStrategy.ZERO` 构造 BY_ID，再经 `ByteBufCodecs.idMapper` 建立 STREAM_CODEC |
| `yv$15.decode`，偏移0–10 | 调用 `wq.a(ByteBuf)`，即 `VarInt.read`，将完整signed32值交给BY_ID |
| `yv$15.encode`，偏移11–13 | 调用 `VarInt.write` 写operation ID |
| `axe.a(int,Object[],Object,int)`，偏移0–16 | 负数及超过数组上界的ID返回首项，即 ADD_VALUE / 0 |

合法操作为0=ADD_VALUE、1=ADD_MULTIPLIED_BASE、2=ADD_MULTIPLIED_TOTAL。入站负数及未知ID归0，但仍完整消费全部VarInt字节；出站仅接受0至2并写最短VarInt。非最短0/1/2表示可读取，截断、溢出或超过五字节拒绝。

固定公开schema将operation声明为i8：0至2碰巧同字节，3被保留为3；128只消费首字节并返回−128，非最短零会使后继modifier错位。[公开夹具](fixtures/packet-attribute-semantics.test.mjs)保留原parser直接反例；这类i8表征不构成官方操作语义验收。

[单包读取器](../../src/adapters/minecraft/attributeWire.js)从原始私有包体取得数字属性ID和完整operation，不调用该包的候选parser；[包体边界](../../src/adapters/minecraft/packetBoundary.js)只重绑play/toClient/entity_update_attributes的私有参数描述符。共享alias的其他分支仍保留原定义，公开schema与候选缓存不改写。数字ID只经过一次[名称归一](../../src/adapters/minecraft/packetSemantics.js)，避免已归一的generic.max_health被旧表二次解释。

读取器核对最少剩余字节、累计节点和步骤、完整消费；metadata.size取实际游标。资源名称保留wire文本，字节上限32767×3、解码UTF16单元上限32767；正式领域再按ResourceLocation判断名称与重复ID。原始f64保持NaN、Infinity与−0，不在wire边界sanitize。出站保留独立请求快照，复核entityId、属性与修饰符线序、名称、数值和canonical操作，注入serializer的非最短或未知操作产物拒绝。

## 固定公开属性 mapper 反例

固定 1.21.1 schema 的 `packet_entity_update_attributes.properties[].key` mapper 只有 22 项旧表。它与上述官方注册顺序不一致，公开字符串不能直接当成真实属性 key。

| wire ID | 固定公开 parser 输出 | 官方真实 key |
| ---: | --- | --- |
| 7 | player.entity_interaction_range | generic.burning_time |
| 13 | generic.knockback_resistance | generic.gravity |
| 18 | generic.safe_fall_distance | generic.max_health |
| 21 | generic.step_height | generic.movement_speed |
| 22 | 数字 22 | generic.oxygen_bonus |
| 30 | 数字 30 | generic.water_movement_efficiency |

以下探针在 `research/protocol` 目录运行，使用公开解析入口与手工 wire，不使用候选 serializer 来生成被检查的编号：

```js
import protocol from 'minecraft-protocol';
import minecraftData from 'minecraft-data';
const data = minecraftData('1.21.1');
const mappings = data.protocol.play.toClient.types.packet[1][0].type[1].mappings;
const packetId = Number(Object.keys(mappings).find(key => mappings[key] === 'entity_update_attributes'));
function varint(value) {
  const bytes = [];
  do { const part = value & 127; value >>>= 7; bytes.push(part | (value ? 128 : 0)); } while (value);
  return Buffer.from(bytes);
}
const parser = protocol.createDeserializer({ version: '1.21.1', state: 'play', isServer: false, noErrorLogging: true });
try {
  for (const rawId of [6, 7, 9, 13, 18, 21, 22, 30]) {
    const base = Buffer.alloc(8); base.writeDoubleBE(0.1);
    const body = Buffer.concat([varint(packetId), varint(17), varint(1), varint(rawId), base, varint(0)]);
    const decoded = parser.parsePacketBuffer(body);
    process.stdout.write(JSON.stringify({ rawId, key: decoded.data.params.properties[0].key }) + '\n');
  }
} finally { parser.destroy(); }
```

[包体边界](../../src/adapters/minecraft/packetBoundary.js)对play/toClient本包直接读取原始数字ID，再由[包参数语义适配](../../src/adapters/minecraft/packetSemantics.js)按官方31表解释；独立研究中的旧mapper字符串仍先反查原wire ID。出站将官方名称或非负signed32编号统一转为数字ID，避开旧表的名称反查；未知名称和非法编号拒绝，未知非负ID保留数字供领域绑定或拒绝。适配不全局改写依赖schema或其他包。[根回归](../../tests/packet-attribute-semantics.test.js)与[公开组合](fixtures/packet-attribute-semantics.test.mjs)覆盖全部31项、未知ID、双编码路径、独立wire及非目标字段隔离。

## 位置校正、当前基准与控制回写

`ClientPacketListener.handleMovePlayer` 对应 `fzg.a(aec)`，源码 662–741：

| 偏移 | 官方行为 |
| --- | --- |
| 64–280 | 相对 xyz 加到当前 LocalPlayer 坐标；相对轴保留其速度分量，绝对轴清零 |
| 300–416 | 相对 yaw/pitch 加到当前角度，使用 Java float 加法 |
| 416–431 | 发 ServerboundAcceptTeleportationPacket，即 teleport_confirm |
| 434–466 | 随后发 ServerboundMovePlayerPacket.PosRot，即 position_look，携带校正后 xyz/yaw/pitch，onGround=false |

`Entity.setYRot/setXRot` 对应 `bsr.t(float)`、`u(float)`，源码 3655–3672，仅检查 finite 后直接赋值，没有 modulo 或 pitch clamp。绝对 yaw=450、pitch=120 可以保留；相对角度对应 `Math.fround(base+delta)`，不能因业务表示习惯改变原始累计值。固定公开 PositionUpdateRelatives 的解析结果为 `{_value,x,y,z,yaw,pitch}`，不是只有 Number。

后续契约应分别持有：

| 状态或事件 | 来源与作用 | 不能证明的内容 |
| --- | --- | --- |
| 最近服务器 position 包 | 服务端校正指令、teleportId、相对 flags 与原始量 | 两个包之间玩家一直停在该点 |
| 应用后的校正位置 | 基于接收时有效当前玩家状态解析相对字段 | 完整持续物理覆盖、正常行走位移 |
| 当前物理位置、速度、pose | 有效世界、控制和物理演进形成的当前状态 | 单凭预测证明服务端确认或目标达成 |
| 连续实际物理观测 | 带范围、单调时刻和真实覆盖的观测 | 用一次 teleport 补齐三秒窗口 |
| teleport_confirm / PosRot 发送 | 控制回写及实际发送资格 | 服务端已经完成动作或接受物理结果 |

官方相对校正使用当前 LocalPlayer 状态，不是固定的上一次 teleport 位置。一个已经从真实校正初始化、持续有效演进且属于当前实体范围的物理状态可以成为客户端当前基准；其他实体坐标、未同步的 physics 默认值或失效预测不能成为基准。首次相对字段没有有效基准时，必须表达缺失或拒绝，不补零或借用历史。

ACK 和后续 PosRot 需由唯一[协议控制回复路径](../../src/adapters/minecraft/protocolLifecycle.js)与[有序发送端口](../../src/adapters/minecraft/orderedPacketSender.js)按线序执行，并在实际发送前检查资格；领域不另发第二个 ACK。具体领域端口及回复屏障见[玩家状态契约](../../docs/design/player-state.md)。瞬时校正应与[观测存储](../../src/world/observationStore.js)的持续位置覆盖区别表达，不得延长为三秒实际位移，不能重置或放宽 3000ms、严格大于 1.5 格的移动规则。

## respawn：重建范围、保留位与覆盖顺序

`ClientPacketListener.handleRespawn` 对应 `fzg.a(aei)`，源码 1114–1182：

| 偏移 | 行为 |
| --- | --- |
| 44–202 | 仅世界名称变化时重建 ClientLevel |
| 223–296 | 无论世界名称是否变化，均创建新 LocalPlayer |
| 310–315 | 沿用旧 entityId |
| 351–381 | bit 2 时复制旧非默认 synched data |
| 384–421 | bit 1 时 assignAllValues，否则 assignBaseValues |
| 423–440 | resetPos，随后 yaw=-180 |

KEEP_ATTRIBUTE_MODIFIERS=1、KEEP_ENTITY_DATA=2、KEEP_ALL_DATA=3。`ClientboundRespawnPacket.hasFlag` 对应 `aei.a(byte)`，偏移 0–13 使用按位与；copyMetadata 不是 boolean，不能把任意非零值解释为全保留。

`AttributeMap.assignAllValues` 对应 `but.a(but)`，源码 103–109，复制 base 和 modifiers；`assignBaseValues` 对应 `but.b(but)`，源码 112–118，仅复制 base。因此即使 bit 1 未置位，旧基础值仍保留，不能把全部属性恢复为注册默认。

bit 2 的复制与 resetPos 顺序见[重生非默认复制](#重生非默认复制)。复制后的 pose 和 health 受 resetPos 覆盖，位置必须经过当前世界碰撞检查。重建初态不能替代之后 update_health 的真实健康、food 和 saturation。

同维度 respawn 也必须撤销旧实体与位置资格，重新绑定新生命周期和等待真实位置校正；不能只比较世界名称。旧 entityId 的数值相同不等于实体范围未变。新 pose、校正位置和持续物理状态各自按上述来源表达。

### abilities 的前后线序

服务端 `ServerPlayer.restoreFrom`，`aqv.a(aqv,boolean)`，源码 1415–1467，偏移 16–38 调整 GameType 并调用 onUpdateAbilities。`PlayerList.respawn`，`aur.a(aqv,boolean,bsr$c)`，源码 469–530，先调用 restoreFrom，偏移 241–262 才发 respawn。因此死亡重生的 abilities 可以在 respawn 之前到达，不能清空后强制等一个不保证重发的后置 abilities 包。

跨维度 `ServerPlayer.changeDimension` 对应 `aqv.a(eqc)`，源码 902–965，偏移 125–142 发 respawn，326–341 才发 abilities。客户端重建 Abilities 后从构造默认建立并应用 GameType；旧客户端 flying 不直接原样继承。领域应保留服务器最近能力输入及其线序来源，同时准确表达新客户端初态，不能将两种顺序混成一个虚假的“重生后必发全状态”屏障。

### 库存 selected 的暂时差异

`Inventory` 构造器 `cmw()`，源码 36–48，selected 初始为 0。`Inventory.replaceWith` 对应 `cmw.a(cmw)`，源码 557–561，偏移 26–31 会复制旧 selected。`restoreFrom` 在 keepAll 或 keepInventory 等分支复制 Inventory，因此服务端可能保留旧选择。

客户端 handleRespawn 创建新 Inventory，没有复制旧 selected，客户端选择先为 0。服务端 PlayerList.respawn 的完整方法没有 ClientboundSetCarriedItemPacket；末尾 initInventoryMenu 只接入 listener/synchronizer。`ServerPlayer.initInventoryMenu/initMenu` 对应 `aqv.h()`、`a(cpu)`，源码 488–494，通过完整 window_items 同步槽位，完整库存包不携带 selected。

`MultiPlayerGameMode.tick` 对应 `fzo.c()`，源码 285–292，偏移 0–1 调用 ensureHasSentCarriedItem。`fzo.m()`，源码 302–307，偏移 14–42 仅在当前 selected 与 cached carriedIndex 不同的时候发送 serverbound held_item_slot。普通 respawn 不重建该缓存；旧选择非零时，后续客户端周期同步会发送 0。

因此 keepInventory 重生可以暂时表现为服务端保留旧 selected、客户端 selected=0，然后控制同步收敛。不能把客户端默认 0 写成服务端已确认，也不能清空后死等一个不保证到达的 respawn 后 held_item_slot。客户端选择、最近服务器选择输入及已发送选择控制须分别表达。Slot 字节规则与完整槽参数直接复用[可空 Slot 证据](slot-java-1.21.1.md)，不从槽位内容猜测 selected。

## 配置重入与同步资格

`ClientPacketListener.handleConfigurationStart` 对应 `fzg.a(afq)`，源码 837–868，偏移 55 调用 Minecraft.clearClientLevel。`Minecraft.clearClientLevel` 对应 `fgo.c(fod)`，源码 2278–2305，偏移 75–77 明确将 player 设为 null。配置完成后的新 play/login 因此创建新玩家，不能从 handleLogin 的非 null 分支推断配置重入保留旧 LocalPlayer。

配置重入须同步撤销旧游戏与位置资格，并按新 login/worldState 建立玩家初态；可复用注册表的条件按[注册证据](registry-java-1.21.1.md#配置与注册表)单独决定。重新建立官方 metadata/属性初态不要求每个默认字段重新发包。取消、断开、配置切换和实体重建后的迟到包或异步归约结果，必须按捕获的连接、配置、实体范围拒绝；动作取消导致执行资格改变，不应凭空宣称服务器玩家重新生成。

同步完成条件应使用明确的身份/世界绑定、健康与食物输入、生命周期适用的能力来源、有效位置基准和规定库存来源。默认 metadata 和逐 key 属性不提供逐字段的“全部收到”屏障，held 也没有统一的 respawn 后重发保证。协议没有证明所有服务器玩家状态已全部冲刷的单一包；ready 只能表示约定字段及来源已满足，不能表示所有服务端状态绝对完整。

## 后续契约反例

后续实现及验收至少须区分以下输入与结果：

- 其他 entity 的 attributes/metadata 不写自身玩家；metadata health 不替代 food/saturation。
- 默认空气、flags 或 pose 从未独立发送；属性包只更新一个 key，其余 key 保留。
- wire 属性 7、13、18、21 不按旧 mapper 名称解释；非同步属性不宣称取得服务器完整现值。
- 首次相对位置无有效基准；绝对 yaw=450、pitch=120；相对角度使用 float 精度。
- 同维度 respawn 沿用 entityId 但重建实体范围；bit 1 未置位仍保留 base。
- bit 2 保留空气而最终 pose 回到 STANDING；后续物理 tick 可依据碰撞重新计算 pose。
- abilities 位于 respawn 前，或跨维度时位于其后；不能因前后包顺序导致永久等待。
- keepInventory 重生后完整库存到达而 selected 控制尚未收敛；不等待虚构的 held 回执。
- 配置重入清除旧玩家资格；迟到回调、旧物理预测或历史 teleport 不成为新范围的当前基准。
- ACK、PosRot 已发送与服务器变化、实际持续位移、目标达成分别表达。
