# Minecraft 协议与原语验收

协议固定 Java 1.21.1、767、DataVersion 3955。实际生产入口为[运行装配](../runtime.md)，当前能力与未验范围见[覆盖矩阵](../coverage.md)。下表规定全部必需条件；固定参考、包体/TCP 夹具和原生 CODEC 结果不能替代真实 Java 服务端效果。

原语只接受已签发 Context、必要租约与可信观察。完整队列和玩家 MCP 调用相同 application，不能通过裸网络 writer 绕过发送守卫。

## 领域与接受条件

| 领域 | 实施及维护产出 | 依赖与验收 |
| --- | --- | --- |
| 协议与数据准入：固定协议准入 | 复用[固定候选与证据](../migration/protocol-admission.md)，补公开 API、包体/流、生命周期、回复归属及完整许可；归档可重跑夹具和发现的差异 | 候选仍为 pending；选定 packet-codec/static-data 范围的全部必需准入项通过后才进入正式依赖，精确版本、锁文件、闭包清单和模块入口同步核验 |
| 连接与包体：连接与严格协议边界 | 项目持有 Socket/DNS/取消和关闭期限；协议适配器固定版本与具名包，校验状态、方向、字段及消费长度；实现自有包体编码器替换有缺陷的候选serializer，项目状态机单独持有协议回复 | 先用 Node 端口验证迟到 DNS、取消、重入及关闭，再经包体端口与自有消息流组合复验；内联holder头、64位整数、NBT与可空Slot出入站须有独立字节回归与公开包组合验证；空定义方向、未知或残缺包不得成为游戏观察 |
| 规则与世界：动态规则与权威世界 | 配置注册表、维度高度、区块/光照、[世界边界](../design/world-border.md)、方块实体及实体归约；静态数据复制为只读快照，动态规则按会话持有 | 公开数据逐项准入；区块采用项目格式适配，第三方候选如启用需单独准入；配置重入、卸载和缺失保持未知，旧代次写入拒绝；区块批量回复唯一 |
| 玩家与位置：玩家与位置同步 | 按[玩家状态与同步契约](../design/player-state.md)接入生命、饥饿、属性、姿态、速度、实体及服务端校正；真实位置覆盖由物理步进建立，校正切断连续性 | ready 同时满足规则、世界、玩家、位置和库存；传送确认按当前 teleportId 回复一次，重生和配置重入先阻断旧动作 |
| 物理与控制：物理与合法控制 | 实现并核验1.21.1版本计算内核，绑定输入贡献者及最终发送守卫；碰撞、落地、流体和视角适配 | 移动保留原周期和根预算；位置、视角与输入发送重验当前资格；进度策略按运动阶段显式选择；真实作业只暂停进度时间，不延长根预算 |
| 物品与窗口：组件与库存窗口 | 1.21.1 物品组件、背包/主副手、窗口状态号、槽位变化、光标及装备的事务原语 | 差异组件不合并；服务端拒绝、外部改槽、迟到包与断线保留已确认/未知效果；清理只作用于原窗口与原所有者 |
| 交互与挖放：单次交互与挖放 | 目标检查、射线、交互序号、真实挖掘生命周期、单次放置与服务端效果确认 | 已授予必要资源且最终守卫通过才发送；真实作业证据绑定签发事务，等待确认不豁免；失败不重复已发写入 |
| 环境与复位：专用环境与复位 | 接入[专用测试契约](../testing.md)的环境控制器、账号租约、夹具创建/复位和实际证据采集 | 先核验服务器制品、Java 21、独立世界和授权，再启动世界写入；合成 Client 与纯内核夹具不能替代 Java 服务端 |
| 真实组合：真实组合验收 | 用同一组原语完成连接、观察、移动、校正、背包/装备与一次挖放；注入取消和断线 | 比对真实服务端变化；无未知成功、重复写入、旧控制和资源遗留；异常后完成复位与资源核验 |
| 维护与交付：维护与交付 | 更新实际端口、版本适配、依赖及许可清单、环境恢复、回归入口与发现的上游差异 | 两平台针对性及完整检查通过；原语逐场景对应代码、环境和观察证据，实际未验收能力继续保持不可用 |


## 组合、效果与恢复

连接驱动、注册、具名包和观察先建立当前连接/维度归属。规则、世界、玩家、位置和库存只由对应权威数据满足；进入 play 本身不产生 ready。物理和库存各自核对规则、窗口与来源，再由装备/交互/挖放复用；每条路径都验证取消、断线和未知效果。

项目负责握手、登录/配置确认、保活、ping/pong、传送及区块批量回复，每项一个所有者。包体校验状态、方向、字段和完整消费；畸形输入走错误和有界清理，不发布前缀观察。游戏写入使用具名意图与严格参数，在实际提交时重验 Context、租约、目标修订及一次资格。

接受发送、服务端变化与目标完成分开记录。可信交互签发实际作业证据；等待确认不豁免移动窗口，可信物理提供真实位置覆盖。失败后先核已发结果，不重复未知写入；清理只作用于原窗口和原所有者。

## 真实环境

按[专用测试契约](../testing.md)固定 Java 21、服务端制品和配置、独立世界/种子、账号与租约、初态及可执行复位。服务器许可与 EULA 由有权使用方核对，既有专用环境沿用实际设置且不自动连接日常世界。禁用样例不证明服务器可用；原生 JAR 探针、合成 Client 和本机 TCP 不等同真实游戏通过。

在同一套生产原语上验证连接/观察、移动及服务器校正、库存/装备、一次挖放、取消/断线、效果确认、复位与资源回收。Windows/Linux 分环境记录，实际未验能力继续保持不可用。

## 固定字段依据与范围

以下链接保留各自固定参考及适用的字段命题。局部对照数量属于原参考范围；当前候选的检查数量和整包/物化证据见[验证范围](../verification.md)、[网络观察](../../research/protocol/network-item-java-1.21.1.md)和[库存名称来源](../design/network-custom-name-source.md)。

- [Socket 端口](../../src/adapters/minecraft/socketConnector.js)直接持有 DNS、连接与取消；关闭结果单独记录实际 socketClosed，期限到达且未确认关闭时保留原资源的必要监听。
- [包体边界](../../src/adapters/minecraft/packetBoundary.js)固定状态/方向的编号与名称快照；默认自有解码器执行[独立字段预检](../design/wire-preflight.md)，之后核验名称和完整消费。属性、metadata、world_particles与explosion包使用自有读取；[粒子描述符](../../src/adapters/minecraft/particleWire.js)核对109项固定目录、11载荷族与三包入口，修正transition线序并拒绝未知类型/来源和空物品；metadata共用[固定Entry约束](../../src/adapters/minecraft/metadataWire.js)，拒绝未知serializer，compound_tag分支仅接受Compound根，GlobalPos消费完整坐标，逐条物化不去重。其他包的嵌套SignedBigInt归一化为BigInt，VarLong按独立64位值恢复；复制参数时按预检路径先用原始wire重建的完整NBT替换候选子树，参数与二进制复制隔离。出站采用[自有编码器](../../src/adapters/minecraft/wireEncoder.js)，与预检共用[描述符编译器](../../src/adapters/minecraft/wireSchema.js)，底层writer和NBT writer持有字节/步骤/节点边界。
- NBT入站按[Java 21 modified UTF8语义](../../research/protocol/mutf8-java-21.md)恢复文本与名称，根的end/optional差异、List原始载荷和有符号数组由[物化回归](../../tests/wire-nbt-materialize.test.js)核验；[公开包夹具](../../research/protocol/fixtures/wire-nbt-decoder.test.mjs)覆盖字段路径、整树替换与候选结果隔离。原始parser的[丢义与名称碰撞](../../research/protocol/nbt-mutf8-1.21.1.md)保留独立表征；createSerializer只用于隔离研究，createDeserializer和固定数据仍为pending。
- [领域UUID](../design/component-identifiers.md#实体-uuid)在已签发JSON/NBT Ops上先查全部Number再转换最多五项；长集合保留首四项UUID partial，真实EitherCodec双分支按完整成功/首partial/次partial优先级组合，预算与来源硬错误不回退。官方参考及正式回归见对应契约；完整show_entity由[Hover入口](../design/component-hover.md)复用固定内建实体目录及递归Component。
- [严格Optional组合](../design/component-codec-control.md#严格-optional-字段)签发同预算Empty/Some并保留原内部partial；[75项官方参考](../../research/protocol/strict-optional-java-1.21.1.md)固定严格/default、P2/P3、线序和空值时点，54项正式对照及额度/隔离回归支撑Style与后续物品字段组合；宽松对照与裸null记录字段分别按参考范围处理。
- [Component 领域源与样式叶字段](../design/component-domain.md#领域源端口)使用同预算签发的 JSON/NBT Ops；颜色保留命名身份与 RGB、signed32 文本准入和独立 RGB 构造，点击保留五个允许动作及原始 value；[398项官方参考](../../research/protocol/style-events-java-1.21.1.md)、[独立复跑](../../tools/replay-style-events-java-1.21.1.mjs)与266项正式叶对照固定完整领域值、UTF-16和无partial数据失败。事件写出与物品互递归按对应消费入口继续接入。
- [Style 核心与继承](../design/component-style.md)保存十字段原始值、同预算规范 EMPTY、五个有效 Boolean/font getter 及 child 非 null 优先的合并；126 项正式字段对照保留 45 个真实 partial 与七个无 partial 失败，167 项[官方继承参考](../../research/protocol/style-inheritance-java-1.21.1.md)核验 EMPTY 复用、非空同对象生成和父子失败状态。[独立复跑](../../tools/replay-style-inheritance-java-1.21.1.mjs)固定完整对象与 LF 字节；生成前预占、跨源签发隔离和父 scope 释放由边界回归维护。文本/实体 Hover 已通过同预算程序接入；ItemStack互递归及完整权威观察继续接入。
- [组件内容与递归](../design/component-domain-decoding.md)接入字符串/列表/映射、六内容族、extra、翻译参数与 separator；337 项[官方快照](../../research/protocol/component-domain-java-1.21.1.md)核对 242 完整成功、84 数据失败及 11 硬异常，其中 22 个真实 partial。根列表保留首项 Style/siblings，JAVA 参数转换与 literal 折叠保持源差异；typed 无回退，fuzzy 全失败丢弃分支 partial。显式解码程序保留字段顺序、私有错误和原 scope，512 层有效组件及额度耗尽由专用边界核验。文本/实体 Hover 复用该递归程序；编码、ItemStack互递归与权威观察继续装配。
- [文本上下文与 plain FLAT](../design/component-text-context.md)接入真实签发语言、数字格式归一、模板完整分解、Language 身份和首次 Supplier 缓存；独立展开只接受完成根，在新预算中持有数据和旧缓存，原来源预算保持不变。258 项官方对照包括十个缓存步骤、16 项 FLAT、UTF16 及供应故障；原 280 项官方复跑完整对象和字节一致。默认 6881 项语言已实际加载，便携回归夹具仅覆盖参考使用的键；正式默认资源分发、许可、Bot 所有权与完整 RegistryOps 继续装配。签发文本上下文已贯穿文本/实体 Hover；物品互递归及 真实游戏验收继续实施。
- [文本/实体 Hover](../design/component-hover.md)接入完整现代/legacy dispatch、130项实体目录、递归名称及旧式SNBT/JSON转换；[584项官方参考](../../research/protocol/component-hover-java-1.21.1.md)及[独立复跑](../../tools/replay-component-hover-java-1.21.1.mjs)核验395成功、189数据失败与52个partial，包含19项网络NBT，错误顺序和文本供应时点保持一致。预算、来源、供应故障与实际ItemStack缺口硬传播；512层含Hover组件、继承、额度边界与恢复由专用回归维护。show_item的真实FULL/SIMPLE实现与完整领域装配继续随物品与窗口推进。
- [Component NBT读取端口](../design/component-nbt-ops.md)复用共享快照，提供加载后数值解释、一次列表解包和共享生成预算；同预算 Java 值转换保留六种数值宽度、三种 primitive List 与无序 Compound 语义，[592项官方参考](../../research/protocol/component-nbt-java-ops-java-1.21.1.md)及[独立复跑](../../tools/replay-nbt-java-ops-reference.mjs)固定转换行为；[领域累计预算](../design/component-decode-budget.md)将多源树与旧实例后续视图纳入同一节点、文本、工作量与递归边界；[CODEC分支控制](../design/component-codec-control.md)区分完整成功、显式数据失败与硬错误，默认和递归分支不重建预算；私有partial与派生错误绑定原预算，map/flatMap与非短路record依据[31项官方组合参考](../../research/protocol/codec-applicative-java-1.21.1.md)保留失败与后继硬异常，纯构造故障不被默认吞掉；list 的同步producer和元素Pair对照[56项官方列表参考](../../research/protocol/list-codec-java-1.21.1.md)，保留真实partial、原始failed、长度与物化顺序、源迭代和空值硬异常；JsonOps/NbtOps 的 createList 实际构造冻结余项，浅复用源节点并保留生成高度，NBT primitive数组、异型空名包装与单空键Compound对照[17项官方补充](../../research/protocol/nbt-create-list-java-1.21.1.md)，End后继按项目合法载荷域拒绝；完整Component、ItemStack与ParticleOptions领域准入继续实施；[JSON与展开依据](../../research/protocol/component-json-java-1.21.1.md)及[复跑入口](../../tools/replay-gson-reference.mjs)固定Gson/JsonOps词素、null与156项参考及36项裸词素行分隔符补充；[JSON文本端口](../design/component-json-decoding.md)保留冻结有序树、数值词素及同一预算签发身份，[JsonOps端口](../../src/adapters/minecraft/componentJsonOps.js)提供严格读取、缓存的Java null列表视图、精确整数和直接Float转换、Java盒装表示选型与按线序递归，沿同一预算传播构造和Null硬错误；[53项官方补充](../../research/protocol/component-json-ops-java-1.21.1.md)与[独立复跑](../../tools/replay-json-ops-reference.mjs)固定Java21核心类及转换结果，[Java数值文本](../design/component-text-decoding.md#java-数值文本)通过自有精确区间与规范系数选择实现六类盒装格式，原词素与类型宽度分别处理；[完整领域契约](../design/component-domain.md)规定内容、extra、Style 的非短路解码顺序及ItemStack互递归、文本上下文和来源身份；[280项官方文本参考](../../research/protocol/component-text-java-1.21.1.md)与[独立复跑](../../tools/replay-component-text-java-1.21.1.mjs)固定六内容族、事件、翻译参数、缓存和无世界展开，完整Component解码与展开继续接入；[SNBT与legacy依据](../../research/protocol/component-snbt-java-1.21.1.md)及[复跑入口](../../tools/replay-snbt-reference.mjs)固定174项官方TagParser/Brigadier参考、Java空白、UTF-16游标和直接Float舍入；[文本数值与SNBT端口](../design/component-text-decoding.md)已接入同一签发预算，直接Float转换对照[5801项参考](../../research/protocol/component-float-decimal-java-1.21.1.md)，完整Compound与前缀解析保持冻结结果及硬错误传播；[表达式游标](../design/component-expressions.md)共享原字符串与预算，[246项官方前缀参考](../../research/protocol/component-expression-java-1.21.1.md)核验100个非零起点、signed32、浮点位、SNBT桥接及语法/越界差异；[方块坐标构造](../design/component-expressions.md#方块坐标构造)对照[136项官方结果](../../research/protocol/block-coordinates-java-1.21.1.md)，保留world/local各轴、负零、尾部与错误回退，世界位置求值继续接入；[数值范围读取](../design/component-expressions.md#数值范围读取)对照[420项官方输入](../../research/protocol/expression-ranges-java-1.21.1.md)，区分signed32/Double与Wrapped Float端点、平方、旋转归一及错误回退，共用原字符串与父预算；[实体选择器构造](../design/component-expressions.md#实体选择器构造)对照[346项官方参考](../../research/protocol/selector-java-1.21.1.md)，固定130实体目录、六种入口、21选项的独立重复状态、完整有序条件、map覆盖与空间盒；组件域149成功/191语法及1项项目深度拒绝分别验收，实体查询与条件求值继续接入；[NBT路径构造](../design/component-expressions.md#nbt-路径构造)沿用父SNBT预算，对照[166项官方参考](../../research/protocol/nbt-path-java-1.21.1.md)保留六类节点、UTF16原文、非零起点和AllElements身份覆盖，2048平面节点不误套递归上限，513层matcher继续按项目预算硬拒绝，实际NBT读取/匹配/修改继续接入。 [标识读取](../design/component-identifiers.md)提供独立词法资源名、Java十六进制及NBT实体UUID解析；网络资源名旧上限继续有效。
- [可空Slot边界](../../research/protocol/slot-java-1.21.1.md)按官方count<=0只消费数量；候选私有副本采用同长度零VarInt，空Slot整棵归一为{itemCount:0}。出站只写单字节规范空，研究注入serializer前校验请求、产物双向核对空路径；[纯回归](../../tests/slot-wire-semantics.test.js)及[公开组合](../../research/protocol/fixtures/packet-slot-semantics.test.mjs)覆盖多槽、两个方向、递归组件和后继字段。[递归物品固定参考](../../research/protocol/item-recursive-java-1.21.1.md)及[独立复跑入口](../../tools/replay-item-recursive-reference.mjs)保存93项官方JsonOps结果，区分完整成功、数据错误与穿透嵌套的构造异常。完整物品默认组件与权威库存同步继续按物品与窗口实施。
- [官方玩家依据](../../research/protocol/player-java-1.21.1.md)固定身份、初态、属性、位置校正与重生线序；包体[字段语义适配](../design/wire-preflight.md#包字段语义适配)修正属性31项编号；独立单包读取和私有分支描述符按官方VarInt消费operation，未知ID归0，出站核对canonical操作和全部已知字段。[独立属性原语](../design/player-attributes.md)已实现28项默认、逐key归约、三组有效值与重生复制；[健康与能力原语](../design/player-scalar-state.md)已实现健康包/metadata赋值与包内条目顺序、完整标量来源、模式覆盖和重生顺序；[身份原语与具名转换](../design/player-identity.md)已保存完整SpawnInfo、解析维度和实体范围，资源契约区分raw/canonical；[实体所有者](../../src/world/playerEntity.js)与[连接领域](../../src/adapters/minecraft/minecraftDomain.js)已组合这些原语及位置回复，模式事件已按f32取整接入，21项metadata数据镜像已装配到连接；通用数据字段、完整成功的Component名称、空粒子和Compound按包内顺序应用，复杂解码失败不发布前缀。bit2已复制无客户端回调的非默认数据，最后重置健康；姿态6与睡眠14的实际回调已接入当前实体，身体尺寸/眼位按当前属性与坐标维护；睡眠采用独立metadata位置撤销资格，传送确认仍绑定本条校正。0/8回调及重生物理过程、完整ParticleOptions/ItemStack、移动实体、库存覆盖和完整动力学与控制仍按规则与世界/04/05/06接入。
- [区块世界](../design/world-state.md)通过工厂接入连接领域，使用真实维度高度与当前动态biome目录归约完整区块、光照、方块变化、方块实体输入及卸载；重新配置、重生和后继连接撤销旧世界。读取区分未知、未加载、越界和过期，部分变化保留应用与缺失数量，规则覆盖仍未提供，库存已装配46槽、光标与选择归约、私有Slot来源、有限组件物化及玩家投影；完整默认组件和窗口事务仍缺失；静态碰撞解释通过方块规则及范围查询提供，移动实体、动态形状及实际物理继续接入。
- [方块规则与碰撞](../design/block-rules.md)复制固定状态和形状，26684项官方基准与40项位置偏移核验属性、流体及空上下文形状；碰撞范围查询绑定真实维度、修订及签发上下文，区分已知阻挡、完整无碰撞和覆盖不足。动态方块实体形状按位置和世界实例取得；[位移计算](../design/movement-collision.md)已组合完整Voxel网格、边界与明确的实体快照来源，96组官方计算对照及真实TCP组合覆盖落地、半砖和只读结果。prismarine-physics 1.11.1的公开入口反例与本体结果不同，正式内核改为项目实现；移动实体归约、实际动画、动力学、物理步进和控制仍需装配。
- [消息帧端口](../../src/adapters/minecraft/frameTransport.js)使用 Node Buffer/zlib，限定帧、包体、保留分片和并发编码预算。压缩切换立即影响后续编码，当前入站帧和在途编码保留各自初始格式。压缩阈值接受完整非负signed32范围，大阈值仍使用DataLength零封套。
- [协议生命周期](../design/protocol-lifecycle.md)分别持有incoming/outgoing状态；握手、旧状态ACK、明确settings、空known packs、保活、pong、位置与区块批次回复经唯一端口发送。配置代次先同步失效，最后发送guard在异步编码后重验；[连接驱动](../design/connection-driver.md)已装配具名协议、Socket与最终效果提交；已有权威领域装配，完整注册规则、物品/窗口与实际游戏效果仍未齐备；离线端口拒绝在线加密请求。
- [动态注册状态](../design/configuration-registry.md)按连接持有配置基线；无新数据重入沿用旧冻结表，任一新注册包重建REMOTE，分片按线序追加，错误包锁定该轮失败。维度几何按当前dimension_type序号解析，原始NBT通过[共享快照](../../src/contracts/nbt-data.js)保真冻结，注册封装保持旧错误码与计费；完整注册codec及其余规则语义仍缺失；已有世界/玩家/库存归约的范围见[覆盖矩阵](../coverage.md)。官方依据和signed字段差异见[固定1.21.1证据](../../research/protocol/registry-java-1.21.1.md)。
- [账号与环境租约](../../tools/lib/test-environment-lease.mjs)持有全组原子独占；同一账号跨环境互斥，释放核对token、文件和目录身份。专用环境控制器与复位执行尚需接入，租约不构成启动授权。
- [有序发送组件](../design/ordered-send.md)在每连接内按FIFO单队头编码，实际write前核验当前连接、请求期限及格式修订；Socket背压只阻断后续写入，已接受帧不重发。游戏效果在队头同步消费SendGuard资格，不能提前把入队当发送完成。
- Frame 的 idle() 只表示逻辑处理收敛；取消后的原生 zlib 作业由 nativeJobs 如实保留，迟到结果不能发布。新增waitForNativeJobs按首绝对期限等待真实回调归零；连接驱动同时确认发送回调、真实DNS/构造返回和Socket实际关闭，到期仍未确认时由宿主隔离。
- [两会话组合回归](../../tests/session-transport.test.js)在真实本机 TCP 上组装 Session、Socket 和 Frame，覆盖压缩切换后的即时回复及一个会话关闭后另一个继续往返；包体为合成消息，Java 服务端及游戏原语继续单独验收。

- [驱动组合回归](../../tests/minecraft-connection-driver.test.js)验证五项同步、队头SendGuard、配置重入和首D下真实收尾；[固定公开包TCP组合](../../research/protocol/fixtures/minecraft-connection-driver.test.mjs)覆盖实际网络、压缩、阶段确认与最终断开理由。原五项同步和权限场景使用受控端口；新增公开包TCP场景组装真实配置注册、玩家与区块原语及终止输入，规则覆盖仍未提供，库存已装配46槽、光标与选择归约、私有Slot来源、有限组件物化及玩家投影；完整默认组件和窗口事务仍缺失。完整权威游戏状态仍未通过验收。

[实体网络镜像](../design/entity-network.md)通过当前世界工厂装配，130类原生尺寸和8组VecDeltaCodec参考已核验；生成、移动、旋转、速度、移除及数据输入有独立来源，编号复用和配置撤销清除旧记录。自身网络速度独立于位置回复归约。客户端插值、实体碰撞投影、动态身体及完整物理循环继续按物理与控制接入。

根项目 npm run check 执行类型、工程/依赖/资料及根回归；npm run test:protocol 独立运行公开包与默认边界的协议夹具。原生官方重放、隔离流表征、许可维护和版本证据按[研究复跑入口](../migration/protocol-research.md)及各工具实际执行，不能把根检查当全部研究已运行。

