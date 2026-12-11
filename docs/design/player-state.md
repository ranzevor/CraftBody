# 玩家状态、位置校正与同步契约

本契约用于[玩家、物理与库存验收](../acceptance/minecraft-primitives.md)的权威玩家、当前物理状态和库存接入。固定行为依据为[Java 1.21.1 玩家证据](../../research/protocol/player-java-1.21.1.md)，字段进入领域前经过[包体边界](../../src/adapters/minecraft/packetBoundary.js)。当前源码已提供协议、配置注册、五项同步端口、[独立属性原语](player-attributes.md)及[健康/能力原语](player-scalar-state.md)及[身份原语](player-identity.md)；[位置原语](../../src/world/playerPosition.js)及唯一校正回复已提供；[实体所有者](../../src/world/playerEntity.js)已组合身份、健康/能力、属性与位置，[连接领域](../../src/adapters/minecraft/minecraftDomain.js)已接入配置注册和对应具名包；通用metadata的数据赋值、Component名称与数据重生复制已接入；姿态尺寸、眼位与睡眠位置回调已接入；[原始区块世界](world-state.md)已接入；[玩家窗口来源归约](../../src/inventory/playerInventory.js)已通过可选工厂接入真实 window_items、set_slot 与 held_item_slot；完整 ParticleOptions/ItemStack 已接入，客户端实体、世界边界和状态效果由每 Bot 20 Hz 节拍推进，普通库存点击与整栈转移已接入。实际手持使用、特殊窗口、动态形状补充及玩家物理步进继续实现；[方块规则与碰撞](block-rules.md)已接入当前世界读取；[实体网络镜像](entity-network.md)及自身网络速度已接入当前连接。

## 所有者与范围

每条连接持有独立领域实例，包含配置注册、世界、玩家、库存与当前物理状态。协议适配器把具名包转换为明确领域输入；核心契约置于src/contracts，核心不导入协议或外部库。服务器输入、客户端构造状态、控制发送记录和连续物理观察分别持有来源。

createPlayerEntity按当前实体统一核验服务器线序，物理更新使用独立端口；健康输入采用当前maxHealth，死亡同步转换会话，重生先构造独立所有者再核验会话转换；转换后的复制回调若失败，须撤销玩家、库存、实体及世界引用，释放新旧代资源，不得让已释放对象继续承担当前同步。createMinecraftDomain通过[实体工厂契约](../../src/contracts/player-entity.js)接收装配方提供的核心工厂，与LifecycleContext共用同一时钟；按原连接持有配置注册与实体，过滤其他entity的自身输入，配置清除和任何respawn撤销旧所有者。[metadata输入](../../src/adapters/minecraft/entityMetadataInput.js)先完整解码同包复杂值，再匹配自身实体、核验固定21项布局与serializer并按原条目顺序调用applyMetadataEntry。重复值不去重；复杂值解码失败不发布前缀，应用或回调失败保留已赋值前缀。索引6由身体原语刷新尺寸，14由位置原语应用睡眠坐标；0/8解码为冻结的客户端标志镜像，保留原signed byte、飞行及手部标记，物品实际使用状态在库存接入前保持未知。回调失败后不再开放该实体的player覆盖。[模式变更事件](../../src/adapters/minecraft/playerModeInput.js)已按官方f32加法、floor和ZERO编号解释接入，保存lastModeEvent及当前能力；其他游戏事件不改玩家模式。完整metadata回调继续按玩家回调契约接入。

[metadata数据镜像](../../src/world/playerMetadataStore.js)提供独立的21项默认、原始pose与ZERO值、包内条目顺序、Compound隔离、健康setter来源及非默认集合。健康比较基线为注册1f，构造值为当前maxHealth；空Optional和粒子列表不要求复杂端口，非空组件与粒子必须经完整领域来源验证。[公共metadata契约](../../src/contracts/player-metadata.js)供实体和适配器共用；镜像已装配到连接领域，健康包setter同步更新同一镜像。wire Optional的undefined转换为领域null，非空名称经完整Component解码并核验本连接签发来源；show_item 与非空粒子经过当前连接的完整物品、组件与注册引用解码，并计入共享预算。bit2已复制不涉及客户端回调的非默认数据，按索引升序并重新隔离Compound；来源为previousEntity且不制造新服务器输入，最后健康按新maxHealth重置。0/8非默认值可随bit2复制，在新实体范围建立后执行回调一次；复制来源保留，未取得库存时不宣称已启动物品使用。含6/14的复制继续拒绝，直到按真实世界碰撞完成resetPos和睡眠位置处理。

连接领域的rules由11张动态注册表实际语义解析结果计算，inventory由当前实体范围的完整库存同步计算。world要求玩家位置所在区块已加载，player依据健康、食物和能力输入，position要求当前位置回复完成。专用1.21.1服务器已验证五项同时成立及换维度、重连后的重新同步。

| 范围 | 作用与撤销条件 |
| --- | --- |
| 连接epoch | 绑定实际Socket、身份和接收线序；重连后旧包、回调与状态不能写入 |
| configurationEpoch | 绑定本轮配置及注册解释；配置开始同步撤销旧游戏资格，完成时封存本轮规则 |
| dimensionEpoch | 使用当前[会话范围](../../src/contracts/kernel.js)绑定游戏世界资格；连接分配初始代次，首次login直接绑定。任何respawn递增；play配置清除递增一次，新login绑定该代次，初始configuration不额外递增 |
| entityRevision | 领域实例内单调递增，login、任何respawn和配置清除重建玩家；相同entityId或世界名称不构成沿用资格 |
| executionGeneration | 撤销动作和最终发送资格；取消动作不会凭空重建服务器玩家 |

[身份原语](player-identity.md)保存已签发PlayerEntityScope、原login实体编号来源及本轮SpawnInfo；重生创建独立所有者。具备实体绑定的服务器输入按连接、配置、实体范围及接收线序归约；延迟工作在提交前再核验捕获范围。abilities和selected等没有entityId的输入保存连接、配置及线序来源，按明确生命周期规则绑定；重建时沿用已完成的适用输入，不让旧归约回调写入新实体。动作取消后当前连接的后续合法服务器输入仍可更新游戏状态，不能把执行代次当作玩家实体身份。动作写入另按当前Context、租约和最终发送守卫判断。

[连接驱动](../../src/adapters/minecraft/minecraftConnectionDriver.js)把当前范围读取和连接专属sessionPort传给createDomain。驱动先执行配置转换，领域再重置；首次login调用bindWorld，respawn调用rebuildWorld，死亡调用awaitRespawn，明确请求调用beginRespawnRequest。领域使用返回的当前范围建立实体，不能自行增加会话代次。闭包只作用于原连接，过期或已关闭实例返回null，不能撤销新连接。

## 状态与来源

玩家存储保存明确类型与冻结快照；hashed biome seed按signed64 BigInt保存，不转换为Number或原世界种子。普通[观察存储](../../src/world/observationStore.js)的有限数据复制和xyz历史不用于容纳完整玩家或64位种子。

| 状态 | 来源与应用 |
| --- | --- |
| 身份、世界与模式 | login绑定自身entityId、世界资源键、dimension type及SpawnInfo；世界名称与类型分别解释，previousGamemode保持官方signed规则 |
| 健康与食物 | update_health同时提供health、food、saturation；health按当前maxHealth的f32值夹取，metadata健康直接覆盖且另存来源，不能补齐饥饿数据 |
| 能力 | 最近abilities输入按线序保存；客户端构造默认与GameType规则另建镜像，flyingSpeed/walkingSpeed为f32，mayBuild按模式解释 |
| metadata | 新玩家建立已证明的构造默认，服务器包只覆盖出现的字段；仅自身entityId更新自身玩家 |
| 属性 | 建立官方Player supplier的28项初态；逐key经setBaseValue更新base，清除该key旧modifiers并重建；未出现的key保留 |
| 位置校正 | 保存原指令、teleportId、相对flags和应用后的校正位置；与持续物理演进分别表达 |
| 当前物理状态 | 由当前有效世界碰撞、合法控制和物理步进维护xyz、速度、视角、pose和落地状态；不从旧实体或一次校正扩出持续覆盖 |
| 库存与选择 | 完整槽位、cursor、客户端selected、最近服务器selected输入和实际已发送选择分别持有；库存同步与主手选择操作资格分开 |

属性输入按[独立原语契约](player-attributes.md)归约；supplier默认、最近服务器raw输入、客户端applied值与继承来源分别保存。资源ID唯一性、setter、三组有效值、累计预算和重生复制由该原语核验。玩家同步与控制资格使用各自需要的来源，非同步属性的默认值不构成服务器现值证明。

健康、能力按[标量原语契约](player-scalar-state.md)保存完整f32及signed字段，结构读取、客户端应用与游戏操作资格分别验证。正常游戏范围不能替代官方字段语义；无法用于控制的状态不能以默认值补齐后开放操作。经验、效果、冷却和乘骑等能力按[S5能力覆盖](minecraft-1.21.1.md)扩展同一玩家实例，不增加公开工具。

## 登录、重生与配置重入

1. 首次login绑定已有连接代次、世界和新实体范围，建立官方客户端初态。注册表结构成功或空库存包不能设置player/world/inventory为已同步。
2. 健康与能力按真实输入累积。默认metadata可以不单独发包，属性更新可以只含dirty子集；不等待每个字段分别到达。
3. health进入死亡状态时同步撤销动作资格，死亡或缺失实体不开放游戏ready。会话进入明确的等待重生状态，协议保活和合法服务器归约继续；从ready进入等待用户请求不启动重生同步期限；若死亡发生于已有同步期间，等待时释放计时器但保留原绝对期限，请求时先核验该期限，不能以死亡重新取得预算。明确请求重生使用独立短时会话控制，仅在当前play连接和适用死亡状态下发送，不能依赖普通游戏ready或恢复旧动作。请求开始或服务端自动respawn到达后进入有界同步，使用首次绝对期限，重复请求及后置包不能延长。任何respawn先捕获仍可适用的旧客户端数据，再通过原连接的会话受控端口递增dimensionEpoch并重建实体范围；同名世界也执行此流程。旧世界缓存若可沿用，由领域按本轮世界来源重新绑定，旧Observation及ActionContext仍失效。
4. respawn只复制旧已实例化属性。未置bit1经setter复制base；置bit1则直接复制raw base及modifiers，重建分组map并重新计算，不复制cached有效值。碰撞项重建可改变浮点结果，必须覆盖官方固定库反例。bit2复制旧非默认metadata并逐项执行回调。随后resetPos使pose为STANDING，并在minY < y < maxY期间根据当前世界noCollision逐格上移；完成后速度为零、pitch为零、health为新maxHealth，yaw设为-180。缺少当前世界碰撞来源时不能伪造此过程；当前连接仍等待真实位置校正建立位置基准。
5. 死亡重生的abilities可能先于respawn；跨维度时可以位于其后。保存原输入及线序，新Abilities先应用旧GameType，再应用新GameType，不复制或重放旧能力镜像和速度；不能清空来源后统一等待不保证出现的后置包。新FoodData仍为food=20、saturation=5，之后真实健康包才建立本轮食物来源。
6. 配置开始同步撤销旧资格并清除玩家；配置完成后的新login重新绑定。无新注册数据可沿用既有规则的条件由[配置注册契约](configuration-registry.md)决定，玩家初态不会因此自动继承。

[BotSession](../../src/sessions/botSession.js)的连接专属端口接受connecting及synchronizing中的合法重建、配置重入与首次校正；waitingRespawn允许等待、明确请求、服务端重生及当前实体的合法位置校正；校正不恢复ready或启动新同步期限。正在同步时保留当前绝对期限，重复通知不能延长；从ready开始的新同步期只分配一次期限。失效通知、计时器释放和安装可能重入，每一步都需核验原连接与本次转换，不能为已关闭或被替换的连接安装新计时器。

## 位置校正与回复屏障

[位置输入适配](../../src/adapters/minecraft/playerPositionInput.js)核对固定flags的原mask与五个字段，再交每实体独立的位置实例。装配方可以用本实体实际客户端构造角度提供initialRotation，只建立yaw/pitch基准，xyz继续未知；不由此分配接收线序、完整位置或回复完成资格。applyCorrection先验证并捕获各字段所需的当前基准，调用同步失效端口，再发布瞬时位置、速度及[PositionCorrectionReply](../../src/contracts/player-position.js)。回复资格绑定当前实体和本条校正；动作取消不会自行重建实体。

有限角度不做归一化或夹取。Java角度setter忽略非有限结果，包括相对f32加法溢出；此时必须保留当前有效角度，基准缺失则拒绝。非有限坐标不能建立可用客户端基准。physicalPort只接收同实体实际物理端口的更新，校正回复完成前拒绝演进；其快照没有连续PositionCoverage，连续覆盖仍由物理与观察端口共同建立。相同单调时刻的后续校正按接收线序更新最新点。

一条校正按下列顺序完成，领域处理不等待未来入站包：

1. 先同步关闭游戏提交入口并建立回复屏障，保留当前状态；随后捕获原位置指令与当前实体范围内所需基准。首次全绝对校正在已绑定的login实体范围内无需已有物理基准或碰撞覆盖。每个相对位置/视角字段只要求对应有效基准及适用速度；缺失时明确拒绝，不能补零或取历史实体位置。
2. 保持屏障并同步撤销旧执行资格和位置连续性，再按捕获的基准应用校正。相对xyz保留相应速度，绝对轴清零；相对角度按Java float加法Math.fround计算，绝对yaw/pitch不做modulo或clamp。
3. 发布新范围下的校正状态及本条回复参数。协议生命周期只取得与本条校正及捕获范围绑定的不可变结果，不自行重新解释相对量。
4. 唯一[控制回复路径](protocol-lifecycle.md)按ACK、position_look顺序发送；PosRot携带应用后的xyz/yaw/pitch，onGround=false。每次实际发送都核验当前连接、配置、实体及本条回复资格。
5. 两次回复全部实际提交后才解除屏障并重新计算同步资格。游戏动作不能插入ACK与PosRot之间；ACK成功、PosRot失败时保留已发事实，连接按有界收尾处理，不能重发已接受写入。

屏障须在领域归约开始前阻止新游戏提交，旧队列条目按撤销后的资格拒绝。仅增加executionGeneration而保持ready不足以形成屏障；[有序发送](ordered-send.md)的FIFO本身也不保证异步两次入队之间没有其他游戏包。

瞬时校正只提供该时刻的位置，不填充过去或未来的连续区间。同一单调时刻的不同校正按接收线序保留最新点并切断原连续性，不能因时间相等静默丢弃。需要补足观察写接口时明确提供校正事件，不伪装普通持续位置样本。运动阶段按[内核契约](kernel.md)选择显式进度策略并保持真实物理覆盖；校正、规划切换和控制重发不能恢复已失效的位置证据。

自身网络速度按signed16/8000更新当前velocity，保存lastVelocityInput的线序及接收时刻；位置、位置采样时刻和本条校正回复保持原来源。速度输入不建立位置覆盖或生成确认包。

## 身体几何与睡眠位置

[身体原语](../../src/world/playerBody.js)按[身体快照契约](../../src/contracts/player-body.js)保存本实体姿态、尺寸与刷新来源。服务器重复pose逐项刷新，ZERO值与原始pose分别保存在身体和metadata。普通尺寸按有效scale属性先收窄f32，再以f32计算宽、高和眼高；睡眠直接使用固定尺寸，死亡固定尺寸也不缩放，其他已知非玩家姿态取站立默认。睡眠尺寸刷新未读取scale时，该次采样为null。构造尺寸独立于继承属性，新实体的XYZ未知时，碰撞箱和眼位保持null。

physicalPort.prepareBody提供按当前scale变化刷新的身体快照，update在保存实际物理点后同步刷新尺寸。该端口尚未执行世界碰撞或物理模拟；客户端按碰撞和控制选择的本地pose继续随物理与控制契约接入。身体几何不能建立连续PositionCoverage。

睡眠位置present按x+0.5、y+0.6875、z+0.5设置当前坐标，保留速度和视角；empty保留当前位置。每次present同步撤销旧执行与连续性，保存lastSleepingMove；已有校正回复仍绑定原teleportId与捕获位置，睡眠数据不创建新的ACK或回复完成资格。

[连接专属端口](../../src/contracts/connection.js)区分correctPosition与invalidateClientPosition：前者只在本条传送校正屏障中有效，后者只在当前metadata归约及有效stamp下有效，归约结束、失败或连接关闭后即失效。领域按自身实体调用对应入口；客户端位置撤销沿用原同步期限。

## 库存同步与主手操作

[玩家窗口来源归约](../../src/inventory/playerInventory.js)只由windowId=0的真实window_items的46槽及cursor建立完整玩家库存来源；非零窗口即使也是46槽，仍不能满足玩家库存完整来源；收到外部菜单窗口或增量后，当前玩家46槽不能冒充仍完整的同步，直至重新取得玩家完整窗口或未来正式映射事务。外部窗口的carriedItem仍更新全局光标来源。网络Slot的规范空按空值保存；正count必须经完整ItemStack解码端口返回已验证的不可变领域值，尚未准入则该格保持unresolved且阻断inventory同步，不将未知当空。held_item_slot可先于完整槽包，分别累积来源；有效选择仅为0..8，范围外输入不更新选择。重生后重新取得完整库存，不要求不保证重发的held包。

客户端重生selected初始为0，keepInventory等服务端路径可以保留旧selected。主手操作必须通过合法选择控制收敛，并按发送线序使用预期槽；实际发送不包装为服务器显式确认。[装备只读入口](../../src/inventory/playerInventory.js)从当前玩家46槽及实际选中槽读取主手(36+selected)、副手45、头5、胸6、腿7、足8，并分别提供已解析与未知来源；外部窗口或未收到完整玩家库存时不返回陈旧装备。完整库存到达只开放满足自身条件的库存能力，不自动声明主手选择已确认。

set_slot网络u8编号254/255分别归一为内部窗口-2/-1；内部窗口-2按raw Inventory 0..40解释：0..8映射菜单36..44，9..35原位，36..39映射菜单8..5，40映射菜单45；raw36是菜单8靴子，不是快捷栏。窗口-1只可更新slot=-1的cursor；其他窗口不会更改玩家46槽来源。stateId按接收线序应用，允许32767回到0，不能用状态号单调比较丢包。每个新Slot是完整当前物品输入；有效组件由该类型默认prototype与本次patch构成，不在旧槽patch上累计。默认组件数据、完整ItemStack、各菜单布局与事务效果仍按物品与窗口契约准入。

## 同步判定与交付

[驱动的五项同步](connection-driver.md)分别由下列覆盖计算，不能由任意包到达直接置true：

- rules：当前配置封存且所用静态与动态规则已建立。
- world：当前世界身份、维度几何及当前位置操作所需的真实世界覆盖已绑定。
- player：当前实体身份、规定健康食物输入及本生命周期适用的能力来源满足契约。
- position：当前校正或有效演进已建立客户端基准，回复屏障已收敛；需要持续移动时另验证真实物理覆盖。
- inventory：规定的完整玩家槽位与cursor来源已建立；窗口、装备及主手操作继续各自核验资格。

玩家MCP投影只返回完成游戏任务所需状态、具体原因和动作；内部entityRevision、wire编号、堆栈和回复诊断经受限工程渠道使用。Web管理和开发入口按各自权限读取必要资料，不复用玩家返回作为诊断载体。

验收分别核公共契约/状态原语、会话撤销/当前范围、校正归约/唯一回复及连接装配，并保存异常反例、源数据与说明；真实验收覆盖首次登录、同/跨维度重生、配置重入、abilities前后线序、库存选择、相对校正、同刻多次校正、回复之间取消/断线、迟到归约、多Bot隔离和资源收尾。受控TCP夹具验证装配，固定Java1.21.1服务端验证实际行为；完成这些场景后才满足对应真实游戏验收。

### 完整库存物品与窗口解码

Minecraft 领域在 login/respawn 创建库存时装配当前连接的完整网络 Slot 解码。入口覆盖 1332 个非空气默认原型和 57 类网络组件，支持净差量、嵌套物品、Component 文本及动态注册引用。网络数量按协议保留，持久化与实际动作分别执行相应条件。无法解析的组件或引用保留 unresolved 状态，畸形结构拒绝。

window_items 的全部槽位和光标共用预算，整包完成后原子提交。set_slot 按独立包预算归约，来源绑定当前连接、配置、实体范围和递增线序。open_window、open_horse_window、进度和关闭事件归约为窗口状态，玩家背包与外部窗口槽位按窗口布局联合更新。

普通槽位点击和整栈转移通过当前动作、窗口与手部租约提交，使用最新窗口状态与光标来源。确认依据为服务器后续槽位及光标变化，全量刷新按物品完整语义比较。取消后的归还权限限定于本次光标与原槽，未知效果等待服务器状态收敛。特殊工作站和收纳袋由对应事务继续实现。
