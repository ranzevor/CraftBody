# Java 1.21.1 包体字段边界

本规格约束 Java 1.21.1 / 767 / 3955 的字段边界。[包体边界](../../src/adapters/minecraft/packetBoundary.js)默认使用[自有字段物化器](../../src/adapters/minecraft/wirePreflight.js)完整读取包体，并以自有编码器发送；不要求外部解析器工厂。属性、metadata、粒子和边界时长仍走既有专用语义适配。显式注入解析器只用于对照研究，保持原始字节预检、NBT整树替换、signed64恢复和完整消费检查。预检确认字段结构、NBT基础语义与预算，游戏领域规则由对应归约器和事务核验。

[固定数据入口](../../src/adapters/minecraft/protocolData.js)只读加载版本匹配的协议描述符。快照从 minecraft-data 3.117.0 公开数据入口生成，将[项目内源制品](../../research/protocol/source-artifacts/minecraft-data@3.117.0/minecraft-data/data/pc/1.21.1/protocol.json)解析为协议结构并附独立版本记录；[来源清单](../../research/protocol/reference/runtime-protocol-java-1.21.1-sources.json)绑定包版本、源路径、输出字段及[完整第三方通知](../../src/adapters/minecraft/data/COPYING-minecraft-data.txt)。研究环境运行 node research/protocol/export-runtime-protocol.mjs 可按解析结构核对，首次生成加 --write；已有不同内容会拒绝覆盖。运行时不依赖协议包、研究目录或生成工具。

默认物化与读取共用固定 node/step 上限，计入额外容器、Slot、holder和NBT包装；不通过候选parser补回被拒的输入。226个具名包基线逐包与公开解析对照，另有官方完整addition Slot/SetSlot、双槽窗口和真实本机TCP至MCP回归。基线不覆盖全部字段条件，以上均不证明真实Minecraft服务器或完整游戏ready已通过。

## 共享描述符与字节端口

对226个具名包的全部公开 option/switch 分支遍历，可达以下类型。别名从当前方向 types 优先解析，再解析全局 types；递归别名使用惰性引用，不能因出现环而拒绝合法 Slot/SlotComponent 或 ItemEffectDetail。[共享描述符编译器](../../src/adapters/minecraft/wireSchema.js)是类型、别名、计数、selector与特殊结构的唯一编译定义；读取预检和[自有编码器](../../src/adapters/minecraft/wireEncoder.js)均从固定数据复制并冻结可达描述符，分别持有执行状态。

| 类型 | 处理要求 |
| --- | --- |
| i8/u8、i16/u16、i32、i64、f32/f64、UUID | 每次读取前验证剩余固定宽度；i64 保留 BigInt，浮点位模式不作为通用合法性判据 |
| varint、varlong | 最多5/10字节，第5字节仅低4位、第10字节仅低1位有效；转为 signed32/64。非最短表示可用；包编号另要求非负 |
| bool | 官方 Netty/FriendlyByteBuf 读取以00为false、任意非零为true；option存在标记使用同一语义，仍检查其后完整载荷 |
| void、restBuffer | void 不消费；restBuffer 消费实际剩余，不将合法载荷长度变化当余字节 |
| anonymousNbt、anonOptionalNbt | 独立迭代 NBT 读取，按其根类型与 optional 语义解析 |
| Slot | 按signed count<=0读取空物品并记录权威路径；正count读取完整payload，保留递归组件作用域 |
| container、switch、mapper、option | 维护容器作用域与条件分支；mapper 的结果参与 selector，option 按存在标记进入子类型 |
| array、buffer、pstring | 先读取和核验计数，再分配、循环或消费；使用安全乘法、字节与节点预算 |
| bitfield、bitflags | 按声明解析位宽及有符号字段；bitflags 保留未知位，不附加零位要求 |
| registryEntryHolder、registryEntryHolderSet | 按下节处理引用及内联形式 |
| entityMetadataLoop、topBitSetTerminatedArray | 按终止标记读取；每次循环保持进度和预算，不能修改输入字节 |

[游标](../../src/adapters/minecraft/wireCursor.js)将包体限制为2097151字节，累计步骤1048576、节点262144；预算可收窄，不能放宽。数组先预占元素节点，零宽元素仍消耗预算；buffer/pstring按实际字节长度核验，不将节点数当字节上限。每次固定读取先核对剩余字节与步骤，VarInt/VarLong失败保留已读前缀，不吞下一字节。

全局声明中的 u32/u64 在此版本包表中不可达；其他版本的压缩NBT或 LPVec3 不扩展到本版本端口。未支持描述符明确失败，不能交给候选 parser 静默处理。游标最终必须等于完整包体长度。

## 长度与作用域

计数形式为：array 的 countType=varint 或 count=addedComponentCount、removedComponentCount、gridWidth、gridHeight；buffer 的 countType=varint 或固定3/256字节；pstring 的 countType=varint。四个具名计数来自当前容器已经读出的字段。pstring的fixed/path计数在编译时拒绝，读写共享目标版本的VarInt定义。

普通数组及缓冲区计数先校验非负整数和预算。固定宽度集合检查 count×width 的安全性及剩余字节；变宽集合逐项读取并计入总步数。shaped recipe 使用 gridWidth 外层和 gridHeight 内层，每格 ingredient 再读取独立长度；gridHeight=0 时不能仅凭剩余字节证明外层次数有界。

仅 container 建立作用域，array/option/switch/别名不额外增加层级。匿名字段合入父容器，其内部 container 仍具有自己的局部作用域。必要相对路径：

- player_info 行的 ../action/{add_player,initialize_chat,update_game_mode,update_listed,update_latency,update_display_name} 回到包级 action。
- command_node.extraNodeData 的 ../flags/has_custom_suggestions 回到节点 flags。
- 其他嵌套 selector 包括 flags/{command_node_type,has_redirect_node,has_background_texture,min_present,max_present}。

裸 selector 为 action、columns、filterType、flags、hasHolder、hasKnownType、id、isEntity、isExactMatch、itemCount、mode、mouse、number_format、parser、positionType、type。switch 无匹配且无 default 时按公开定义的 void 处理；Particle 中合法的无载荷值不能因此被拒绝。字段的合法注册编号及领域条件另行核验。

## 特殊结构

registryEntryHolder 的 VarInt n=0 后读取 otherwise.type 内联结构，n>0 表示注册编号 n-1；负 header 拒绝。内联定义覆盖 trim material/pattern、instrument、sound、jukebox、banner、ChatTypes、wolfVariant、paintingVariant。holderSet 的 n=0 后读取 base 字符串，n>0 读取 n-1 个 VarInt 编号；结果字段名为 ids 或 blockIds。

Slot仅对固定具名描述符使用[官方可空物品语义](../../research/protocol/slot-java-1.21.1.md)：读取signed VarInt count，count<=0只消费该字段，count>0继续读取itemId与component patch。emptySlots快照保留原始count、完整path、offset和size，路径物化计入共享预算；普通数组计数和非Slot的同名字段不借用该规则。

包体端口在原始整包预检成功后，只对候选私有副本中的负Slot count写入同长度非最短零VarInt，保持后继字段偏移与metadata.size。参数复制将整个空Slot替换为独立{itemCount:0}，与NBT使用同一无重叠投影；根字段上的候选残留不参与遍历，祖先及兄弟值仍核验，缺失与重叠路径拒绝。原始包体和共享公开schema保持不变。

metadata 遇 u8=255 时消费终止字节，否则读取包含31个 type 分支的 entityMetadataEntry 后继续。equipment 至少一项，首字节高位表示后续项、低7位为 slot；读取器只对取出的值遮罩。公开候选 parser 会修改 equipment 输入中的高位，因此[包体边界](../../src/adapters/minecraft/packetBoundary.js)保留输入副本，领域观察不得引用可变解析缓冲区。

bitfield 共8种形状，总位宽为8/32/64，按声明顺序读取高位字段；64位先用 BigInt，再按单字段范围转换。bitflags 的两种 u8 形状分别用于 player_info 六标记与 position 五标记。

[匿名NBT读取器](../../src/adapters/minecraft/wireNbt.js)使用显式栈读取1至12号载荷；Compound子项为type、u16名称字节长度及载荷，以00结束；List为elementType、signed i32 count和无名称的逐项载荷；byte/int/long array为signed i32 count与1/4/8字节元素；String使用u16字节长度。默认模式验证结构和文本后返回undefined，materialize:true返回归一化{type,value}。物化时普通根00为{type:'end',value:undefined}，optional根00为undefined；根的领域必需性由归约器判定。List成员保留原始载荷，Compound成员保留命名tag；ByteArray和IntArray为有符号数字数组，Long和LongArray保留signed64 BigInt。

名称与String经[modified UTF8读取器](../../src/adapters/minecraft/wireMutf8.js)恢复UTF16单元。[Java 21直接证据](../../research/protocol/mutf8-java-21.md)确认原始00、c080及合法二、三字节非最短形式均可读取；孤立代理项保持原值，补充字符由两个代理项载荷组成。四字节起始、孤立后续字节、缺失或错误后续字节以invalidMutf8拒绝；声明片段不足以truncated拒绝。长度和完整片段读取各计一步，每个解析字节及输出UTF16单元各计一步，进入调用方共享step预算。

[官方网络树读取入口](../../research/protocol/nbt-java-1.21.1.md)拒绝负列表计数；空List允许任意0至255的elementType，物化已知类型为名称、未知类型为数字。List/Compound包含空容器均计深度，上限为512；标量和三类数组不增加容器深度。固定元素先核对完整载荷，再预占元素node/step；合法载荷超过对象预算以nodeLimit拒绝。合法同名按线序由后一值覆盖；不同UTF16名称各自保留，__proto__等名称通过自有数据属性写入。

## metadata 单包读取

[固定Entry适配](../../src/adapters/minecraft/metadataWire.js)先核验公开31项serializer编号、字段布局及原始分支；普通数据记录和精确数组读取拒绝访问器、Proxy、隐藏转换、额外字段及尾部稀疏孔。共享编译器生成私有strict mapper和Compound根节点，来源表保持原样。未知或负serializer在读取及编码前拒绝；编号参数只接受已知number整数或具名名称，数字字符串与BigInt不能借类型转换通过。其他mapper继续保留自身定义。

compound_tag只能读取或写入Compound根；通用匿名NBT与Component保留各自根语义。serializer25改为option(GlobalPos)，present先读dimension字符串，再读完整8字节packed BlockPos；结果为{dimension,position}，缺坐标或后继错位拒绝。[官方字段与字节依据](../../research/protocol/player-java-1.21.1.md#自身-metadata-与当前物理-pose)和[固定公开表组合](../../research/protocol/fixtures/packet-metadata-semantics.test.mjs)分别证明原表缺口及正确布局。

play/toClient的entity_metadata由共享描述符的可选materialize读取完成，候选parser不接收该包。返回完整entityId与逐条metadata，255仅为终止符；重复key保持线序，Optional absent有自有value=undefined，signed值、f32、完整VarLong及原始pose保持。自有树经独立复制后进入领域，输入及此前结果不被改写。其他实体的索引和serializer匹配由对应领域检查，不全局套用玩家0..20矩阵。

materialize保留容器、数组、匿名合并、UUID、独立字节载荷和holder包装；holderSet的编号列表仍位于ids或blockIds字段。物化与wire读取共用固定node/step预算，在分配前补记位字段、flags、Slot.itemCount、holder及NBT Tag/List包装的额外节点；读取失败不交付前缀状态。非materialize预检保留原计数规则。[物化回归](../../tests/wire-materialize.test.js)与[metadata边界回归](../../tests/metadata-wire.test.js)核验生成预算、线序、数据隔离及研究注入入口。[Component NBT读取端口](component-nbt-ops.md)保留raw树，按官方加载后Number及一次列表解包提供领域读取；完整Component、Particle、Holder CODEC与自身玩家回调继续按相应准入和领域契约实施。

## 粒子网络载荷

[粒子适配](../../src/adapters/minecraft/particleWire.js)核对固定109项来源及11个参数分支；ID102/103使用官方trial_spawner_detection与trial_spawner_detection_ominous，transition线序为fromRGB、toRGB、scale。未知粒子或振动来源拒绝，98个已注册unit仍有自有data=undefined。物品粒子要求count>0且itemId>0，块状态拒绝负编号；正编号注册查找和完整ItemStack组件准入继续由领域codec完成。

[官方静态证据与独立字节](../../research/protocol/particle-java-1.21.1.md)区分原始scale与构造后的夹取值；RGB/roll保留异常f32，shriek和vibration ticks保留signed32。PositionSource网络允许block与entity；BlockPos固定x26/z26/y12有符号布局。world_particles和explosion按完整固定入口读取，声音Holder/Event及偏移数组不能用同名错误描述符绕过。三种含粒子的目标包均由自有materializer完整消费，不调用候选parser。

研究注入serializer时，候选回调前由自有writer和materializer生成独立参考树；产物通过完整预检后由同一materializer读入并迭代比较，累计节点不超过262144。Object.is保留NaN和负零语义，数组保留线序，对象按自有键集合及值比较，NBT键序和NaN位型不要求相同。比较raw线值，不以有效scale夹取掩盖字段移位；期望编码器随边界关闭，候选改参数、改包名及关闭重入不能发布错误或迟到产物。

[粒子专项](../../tests/particle-wire.test.js)、[产物语义专项](../../tests/packet-direct-semantics.test.js)与[固定公开组合](../../research/protocol/fixtures/packet-particle-semantics.test.mjs)核验目录、参数族、独立transition、失败恢复、源表漂移及候选产物。Component、完整ParticleOptions与注册引用的领域准入仍须分别完成。

## 读取保真与编码条件

[官方标量证据](../../research/protocol/wire-java-1.21.1.md)核验非零布尔、option/nullable与metadata LONG的64位读取。固定候选将VarLong截成32位Number；预检保留字段路径、字节位置和signed64 BigInt，包体边界在参数副本上恢复对应值。路径覆盖容器、匿名合并、数组、holder内联与metadata；每个物化路径项计入共享node/step预算，限制深层多值的二次方分配，缺失路径拒绝；原候选输出和输入Buffer保持不变。编码产物中的VarLong须与请求整数一致，否则拒绝，不发布截断值。

NBT预检从原始wire物化每个根，nbts记录path、value、offset和size；路径项与树读取共享node/step预算。包体边界按这些路径复制参数，在遍历候选NBT子树前替换完整子树，恢复[原始parser丢失的文本和字段](../../research/protocol/nbt-mutf8-1.21.1.md)。路径缺失、重复或相互包含明确拒绝；其余候选参数继续通过类型与预算检查。复制使用自有数据属性保留特殊名称，原始输入、候选结果与后续读取结果保持隔离。

[指定字段语义适配](../../src/adapters/minecraft/packetSemantics.js)在play/toClient仅将set_slot.windowId与login/respawn.worldState.previousGamemode恢复为完整signed byte，编码参数使用−128至127并反向转换wire u8。window_items及其他ContainerID仍为unsigned；[官方证据](../../research/protocol/registry-java-1.21.1.md)和[256字节专用回归](../../research/protocol/fixtures/packet-signed-fields.test.mjs)核验两条编码路径。适配不改共享公开schema。

候选serializer的内联registryEntryHolder漏写00头字节、VarLong编码和NBT普通UTF8差异由隔离夹具保留；createSerializer退出正式运行入口。明确零填充分配只用于已知研究输入，正式发送采用自有编码器。

## 自有出站编码

[wireEncoder](../../src/adapters/minecraft/wireEncoder.js)使用显式执行栈处理共享描述符；[writer](../../src/adapters/minecraft/wireWriter.js)限制字节、步骤和节点，全部编码成功后返回独立Buffer。参数图先拒绝循环、存取器、Proxy、稀疏数组与额外数组字段，遍历步骤进入共享预算。i64和VarLong使用signed64 BigInt；整数宽度、UUID、布尔及有限f32溢出明确校验。普通pstring使用UTF8并拒绝孤立代理项。

数组长度须与fixed/count selector一致，holder写明00内联头或编号加1，holderSet逐项编码；metadata写255终止，equipment至少一项并仅修订本次私有writer的续项位。bitfield按声明宽度写入，bitflags保留原始未知位并核对具名标记。关闭后的编码器拒绝新工作。

空Slot的出站参数只接受{itemCount:0}并写单字节00；负数量与空Slot附带payload拒绝，正count继续写完整字段。隔离研究注入serializer时，[Slot参数端口](../../src/adapters/minecraft/slotParameters.js)核验当前分支中可达的Slot、metadata及粒子专用约束，描述符逆向标记保留递归Slot、mapper/bitflags与Compound约束的可达性，兄弟容器中的条件字段同样完成规范化；其余包的研究注入端口保留既有标量契约；entity_metadata、world_particles、explosion及两种边界时长包同时按自有writer核验完整参数。产物预检后双向核对空Slot路径与一字节零，候选不能改变空/非空状态。编码端口与请求核验使用不同的私有参数树，Slot和VarLong产物校验不在候选回调后重读调用方对象；最终返回再次检查端口未关闭。[纯回归](../../tests/slot-wire-semantics.test.js)与[公开组合](../../research/protocol/fixtures/packet-slot-semantics.test.mjs)核验双方向、库存后继字段、组件递归、NBT/VarLong并行投影与失败恢复。

[匿名NBT writer](../../src/adapters/minecraft/wireNbtWriter.js)接受归一化{type,value}：List包含元素名称和原始载荷数组，Compound包含命名tag，byte/int/long数组分别使用数字或BigInt数组。名称和String按UTF16单元编码modified UTF8，长度按编码后的字节数计入u16；List/Compound包含空容器均遵守512层上限。普通匿名根缺失拒绝，显式end写00，optional的undefined/null写00；空List可保留全部合法类型名称或0至255的数字类型。私有缓冲与调用方共享遍历/写入预算，整棵树成功后一次追加，错误保留调用方此前字段。

包体边界的正式出站采用自有编码器；隔离研究可显式注入原serializer表征缺陷。出站仍复核包编号、字段结构及VarLong请求值，独立字节夹具核验编码语义。createDeserializer和固定数据继续按准入清单评审。

## 包字段语义适配

[具名字段适配](../../src/adapters/minecraft/packetSemantics.js)在安全参数复制之后执行。set_slot窗口和SpawnInfo.previousGamemode按[官方signed byte规则](../../research/protocol/registry-java-1.21.1.md#包体signed-byte差异)恢复，其他共享ContainerID字段保留原定义。适配按play/toClient及具体包名限定，不修改共享schema。构造时核验目标key仍为固定22项VarInt mapper；表项、编号或底层类型漂移在创建候选端口前拒绝。fromWire只转换独立读取或候选解码参数一次，toWire只转换规范参数一次，不重复套用两个方向的名称表。

entity_update_attributes.properties[].key使用[官方31项属性编号](../../research/protocol/player-java-1.21.1.md#属性逐-key-快照与真实注册-id)。[单包读取器](../../src/adapters/minecraft/attributeWire.js)直接读取原始数字ID，已知编号返回官方名称，未知非负signed32编号保留数字，须由领域层绑定注册项或拒绝。独立研究的旧22项mapper名称仍可反查原ID；正式读取不从候选错误名称重建原包。

operation按[官方signed32 VarInt及ZERO规则](../../research/protocol/player-java-1.21.1.md#属性操作的-varint-契约)读取，未知或负ID归0。构造时确认固定源布局，再创建独立私有参数类型，只重绑当前方向的目标包switch分支；原类型与共享alias的其他包不受影响。读取器预占属性、修饰符及操作记录节点，先检查最低剩余字节，累计步骤有界，最终完整消费。名称保留ResourceLocation wire文本并核验32767×3字节及32767个UTF16单元上限；metadata.size来自实际游标。

出站官方名称或非负signed32编号统一转为数字wire ID，操作只接受0至2并写最短VarInt。未知字符串、负属性ID、小数及越界编号在编码前拒绝。base和amount保持f64值，属性有效值由玩家领域计算。公开字段uuid仍承载资源名称；其规范化与重复ID由领域层判断。

出站在serializer回调之前保留独立规范请求快照；产物按私有描述符预检后独立读取，复核entityId、属性与modifier数量及线序、ID、名称、f64值和operation。操作raw值及字节长度必须先于ZERO归一核验，未知或非最短产物拒绝；NaN用数值语义比较，−0单独保留，不要求任意NaN payload逐位相同。

[读取器回归](../../tests/attribute-wire.test.js)、[根属性回归](../../tests/packet-attribute-semantics.test.js)与[真实公开组合](../../research/protocol/fixtures/packet-attribute-semantics.test.mjs)使用手工wire，验证全部31项、旧mapper及i8反例、VarInt归零和后继对齐、预算与源布局、双编码路径、参数及schema隔离、编码改写拒绝和同端口恢复。

## 世界边界的64位时长

[固定边界适配](../../src/adapters/minecraft/borderWire.js)核对initialize_world_border和world_border_lerp_size的原公开布局，再将各自speed改为私有VarLong分支；原目录保持不变。入站直接物化BigInt，出站采用自有writer，并验证完整消费和请求一致性。[48个官方包体](../../tests/border-wire.test.js)及[真实公开组合](../../research/protocol/fixtures/packet-border-semantics.test.mjs)覆盖signed32之外、安全整数之外、signed64极值和畸形输入；来源与状态语义见[游戏本体参考](../../research/protocol/world-border-java-1.21.1.md)。

## 兼容与验收

[公开包体夹具](../../research/protocol/fixtures/packet-boundary.test.mjs)覆盖226个具名包默认基线，并覆盖有载荷 restBuffer、内联及引用 holder、recipe 网格和较深 NBT/物品组件。全部默认基线不代表全部分支验收完成。

参数归一化使用显式栈，编解码按同一 params 图计节点与字节预算。固定深度64曾拒绝31/32层NBT、13层container组件和56/57链接效果；对应真实小包均已加入回归。不能以 JavaScript 对象图层数替代协议或游戏的递归限制。

[根回归](../../tests/wire-preflight.test.js)核验游标组合、作用域、快照、递归、预算、特殊结构及VarLong路径；[丰富分支夹具](../../research/protocol/fixtures/wire-preflight-branches.test.mjs)核验player_info、commands、31种metadata、内联/引用holder、物品组件和错误集合。非法字段进入候选前拒绝，合法输入、公开静态数据及其他会话保持不变。全部字段分支与游戏领域验收继续按实际覆盖补齐。额外验证原生equipment输入修改、非最短VarInt、NBT整数键顺序及浮点NaN，避免用全包重新编码字节相等判定合法性。

[MUTF8字节回归](../../tests/wire-mutf8.test.js)、[NBT物化回归](../../tests/wire-nbt-materialize.test.js)、[参数投影回归](../../tests/packet-nbt-projection.test.js)与[公开包NBT入站夹具](../../research/protocol/fixtures/wire-nbt-decoder.test.mjs)核验字符、名称、全部tag、嵌套路径、预算及完整子树替换。注册表数组、Slot组件、metadata、holder内联、方块实体与equipment路径按各自公开包夹具复跑。

[writer回归](../../tests/wire-writer.test.js)、[NBT编码回归](../../tests/wire-nbt-writer.test.js)、[编码器回归](../../tests/wire-encoder.test.js)和[真实公开包编码夹具](../../research/protocol/fixtures/wire-encoder.test.mjs)分别核验底层写入、树编码、输入边界与协议产物。协议依赖准入条件见[协议研究](../migration/protocol-research.md)。未覆盖字段、游戏领域条件、协议状态机、真实Java服务端与目标构建闭包继续按各自准入条件验收。
