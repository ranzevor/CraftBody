# Java 1.21.1 协议控制与切换契约

本记录用于实现和复核[协议生命周期](../../src/adapters/minecraft/protocolLifecycle.js)的登录、配置、控制回复及压缩切换。固定协议为 Java 1.21.1 / 767 / dataVersion 3955，公开包表来自研究安装中的 minecraft-data@3.117.0；公开解码入口为 minecraft-protocol@1.68.0 的 createDeserializer。候选准入状态及整体检查结果见[协议准入清单](../../docs/migration/protocol-admission.md)。

## 官方静态来源

| 制品 | 官方来源与核对摘要 |
| --- | --- |
| 1.21.1 元数据 | [版本 JSON](https://piston-meta.mojang.com/v1/packages/cedfc3b6dcbca34e2b478d498bf1d56a8fa2f404/1.21.1.json)，SHA-1 cedfc3b6dcbca34e2b478d498bf1d56a8fa2f404 |
| 官方服务器包 | [server.jar](https://piston-data.mojang.com/v1/objects/59353fb40c36d304f2035d51e7d6e6baa98dc05c/server.jar)，51627615 字节，SHA-1 59353fb40c36d304f2035d51e7d6e6baa98dc05c |
| 官方映射 | [server.txt](https://piston-data.mojang.com/v1/objects/03f8985492bda0afc0898465341eb0acef35f570/server.txt)，7456063 字节，SHA-1 03f8985492bda0afc0898465341eb0acef35f570 |
| 内嵌服务器 JAR | META-INF/versions/1.21.1/server-1.21.1.jar，17635929 字节，SHA-256 c301de10f575027d13eac18c7f34409d60648cf56a35d566aa1f530ff617840a |

本机静态复核使用被忽略的 var/tmp/nbt-java-1.21.1/server-mappings.txt 和 server-inner-1.21.1.jar。映射 SHA-1 与内嵌 JAR SHA-256 已分别核对；内嵌制品摘要与官方外层包的 META-INF/versions.list 相符。以下行为来自方法字节码，方法源行来自同一官方映射。

## Offline 身份与初始登录

客户端以 handshaking/toServer 的 set_protocol（00）开始：protocolVersion=767，serverHost 为目标主机，serverPort 为 u16，nextState=2。其后使用 login/toServer 的 login_start（00）：username:string 与 playerUUID:UUID；1.21.1 的 UUID 字段必填。

网络 offline 分支按收到的原始 username 调用 UUIDUtil.createOfflineProfile。UUID 为 Java UUID.nameUUIDFromBytes 对 UTF8("OfflinePlayer:"+username) 的结果，即 MD5 名称 UUID、版本3与标准变体；用户名大小写影响摘要。该分支不读取 Hello 提供的 UUID 来建立身份。本地集成服务器所有者匹配分支使用服务器已有 GameProfile。登录成功结果中的 UUID 是服务端返回身份，应保存实际结果。

官方 handleHello 的名称检查调用 StringUtil.isValidPlayerName：长度不大于16，所有字符在 ASCII 33至126之间。项目配置采用的玩家名规则应按其配置契约核验。

登录成功为 login/toClient 的 success（02）：uuid、username、properties 数组及 strictErrorHandling:boolean。每个 property 含 name、value 和可选 signature。客户端回送 login/toServer 的 login_acknowledged（03），参数为空；ACK 仍由旧 login 发送端编码。

## 分方向切换与唯一回复

S→C 表示客户端接收，C→S 表示客户端发送。入站与出站状态分别持有；表内 ACK 使用触发前的发送状态。

| 触发 | incoming 切换 | 控制回复 | outgoing 切换 |
| --- | --- | --- | --- |
| 完成初始握手发送 | handshaking→login | login/login_start | handshaking→login 后发送登录开始 |
| login/success（02） | login→configuration | login/login_acknowledged（03），{} | ACK 接受发送后 login→configuration |
| configuration/finish_configuration（03） | configuration→play | configuration/finish_configuration（03），{} | ACK 接受发送后 configuration→play |
| play/start_configuration（69） | play→configuration | play/configuration_acknowledged（0c），{} | ACK 接受发送后 play→configuration |

官方 success、登录 ACK、配置 finish 双向、play start configuration 和重入 ACK 均为 terminal 包。ProtocolSwapHandler.handleInboundTerminalPacket 关闭自动读取、安装 inbound_config 并移除旧 decoder；handleOutboundTerminalPacket 安装 outbound_config 并移除旧 encoder。新方向配置完成后恢复对应处理，后续帧不能继续交给旧状态包表。

官方服务端的具体顺序为：

- 登录 ACK：设置 clientbound configuration，构造配置监听器，设置 serverbound configuration，随后开始配置任务。
- Play 重入：发送 play/start_configuration 后设置 clientbound configuration；收到 play/configuration_acknowledged 后设置 serverbound configuration。
- 配置 finish ACK：完成 JoinWorldTask，设置 clientbound play，随后创建并放置玩家；游戏监听器接入 serverbound play。

项目的 onConfiguration 同步撤销旧游戏资格并建立配置代次，再继续配置切换与 ACK。sendPacket 在实际同步写入前检查 guard，并在写入已被接受后完成；此前的异步 framing 与排队不能代替最后检查。ACK、保活、pong、位置确认、区块批次回复、known-pack 选择、cookie 和不支持的登录查询回复，由协议生命周期唯一发送。领域端口归约状态并提供当前包的接受结果，不另发相同控制回复。

进入 play 只表示该方向采用 play 包表。游戏就绪还依赖会话、规则、世界、玩家、位置与背包的同步契约。

## 配置注册与 known packs

配置 S→C select_known_packs（0e）与 C→S 同名回复（07）均使用 packs:[{namespace:string,id:string,version:string}]。官方 ServerboundSelectKnownPacks 编解码入口限制回复列表最多64项。

SynchronizeRegistriesTask.handleResponse 使用 List.equals 比较响应与完整 requestedPacks。只有完整列表相同，包括顺序，才将请求列表作为可省略载荷的 known-pack 集合；其他响应按空集合发送全部注册载荷。首期回复 packs:[]，注册 NBT 从实际 wire 取得。

configuration/registry_data（07）含 id:string 和 entries:[{key:string,value?:anonymousNbt}]。条目顺序对应编号；不存在单包 ACK。缺失 value 与 known-pack 的本地内容恢复相关，不能填成空 NBT。注册包和后续 tags 应按当前配置代次收集、归约，配置 finish 的处理应确认此前本地归约已完成。

官方 startConfiguration 先发送 brand 等配置内容和启用特性，再排入注册同步任务、可选任务及 JoinWorldTask。returnToWorld 则只排入 JoinWorldTask；因此配置重入后的合法路径可以直接 finish，无需强制等待下一条 known-pack 或注册包。

## 控制包字段与归属

| 控制对象 | S→C 包与字段 | C→S 回复与字段 |
| --- | --- | --- |
| 配置保活 | configuration/keep_alive（04），keepAliveId:i64 | configuration/keep_alive（04），原值 |
| Play 保活 | play/keep_alive（26），keepAliveId:i64 | play/keep_alive（18），原值 |
| 配置 ping | configuration/ping（05），id:i32 | configuration/pong（05），原值 |
| Play ping | play/ping（35），id:i32 | play/pong（27），原值 |
| 位置校正 | play/position（40），x/y/z:f64、yaw/pitch:f32、flags:u8、teleportId:varint | play/teleport_confirm（00），原 teleportId |
| 区块批次 | play/chunk_batch_start（0d），{}；若干 map_chunk；chunk_batch_finished（0c），batchSize:varint | play/chunk_batch_received（08），chunksPerTick:f32 |

保活标识使用完整 signed64，不能经 Number 缩窄。服务端仅在 challenge 匹配且 pending 时清除保活等待；错误或重复回复可能导致断开。

Play 另有客户端主动的 ping_request（21）与服务端 ping_response（36），均为 id:i64；status 的双向 ping（01）为 time:i64。它们与服务端发起的 i32 ping/pong 属于不同请求归属。

位置 flags 的 bit 0至4 分别为 x、y、z、yaw、pitch 相对标记。相对值加当前有效基准，绝对值直接替换；先应用权威校正，再确认原 teleportId。服务端 handleAcceptTeleportPacket 匹配 awaitingTeleport 后将玩家放到 awaitingPositionFromClient 并清除等待。运动包发送由运动控制端口管理。

PlayerChunkSender 每批发送 start、非空区块序列、finished，finished.batchSize 来自区块列表长度；没有 batchId。项目按有界线序记录批区间，在该批本地归约完成后仅回复一次，不能为 start 或单个 map_chunk 另发批次确认。

服务端初始 desiredChunksPerTick 为9，初始最多1个未确认批次。收到批次回复后减少未确认数；非 NaN 速率限制到0.01至64，NaN 使用0.01；随后允许最多10个未确认批次。项目 getChunkRate 返回可编码到该范围的有限 f32。批次计数和位置确认标识在领域回调前捕获，后续对象改写不能改变控制回复。

## 压缩与断开

login/compress（03）含 threshold:varint。通知本身按旧 framing 模式读取，完整处理后更新双向模式；下一入站帧和即时回复采用新设置。压缩设置不因 login/configuration/play 切换而重置。

Connection.setupCompression 接受任意 signed32 阈值：负值移除压缩与解压处理器，非负值创建或更新处理器。2147483647 等大阈值仍启用压缩帧封套；小包 DataLength=0，不能把该模式转换为无压缩封套。阈值范围与项目包体上限分别核验。

登录 disconnect（00）的 reason 为普通 string，内容承载 JSON component。配置 disconnect（02）及 play/kick_disconnect（1d）的 reason 为 anonymousNbt。协议生命周期进入关闭状态、撤销发送资格并转交理由归约；这些包没有回复 ACK。

## 方法映射与复核入口

| 官方类与方法 | 混淆入口 | 官方源行 |
| --- | --- | --- |
| UUIDUtil.createOfflinePlayerUUID/createOfflineProfile | kg.a(String)/b(String) | 122；126–127 |
| StringUtil.isValidPlayerName 与无效字符谓词 | azl.f(String)/b(int) | 81–84；84 |
| ServerLoginPacketListenerImpl.handleHello | arw.a(aiy) | 126–143 |
| verifyLoginAndFinishConnectionSetup、完成压缩发送回调 | arw.c(GameProfile)/g() | 152–170；158 |
| finishLoginAndWaitForClient、handleLoginAcknowledgement | arw.d(GameProfile)/a(aja) | 173–178；251–258 |
| ServerConfigurationPacketListenerImpl.startConfiguration/returnToWorld | ars.l()/m() | 76–95；98–100 |
| handleSelectKnownPacks/handleConfigurationFinished | ars.a(abm)/a(abl) | 122–128；132–158 |
| SynchronizeRegistriesTask.handleResponse | asd.a(List,Consumer) | 46–52 |
| JoinWorldTask.start | asb.a(Consumer) | 14–15 |
| ServerGamePacketListenerImpl.switchToConfig/handleConfigurationAcknowledged | aru.n()/a(agv) | 1578–1582；1898–1902 |
| handleAcceptTeleportPacket/teleport | aru.a(agk)/a(double,double,double,float,float,Set) | 493–510；1054–1067 |
| ServerCommonPacketListenerImpl.handleKeepAlive/handlePong | arr.a(aac)/a(aad) | 74–83；87 |
| PlayerChunkSender.sendNextChunks/onChunkBatchReceivedByClient | arq.a(aqv)/a(float) | 58–85；120–127 |
| Connection.setupInboundProtocol/setupOutboundProtocol/setupCompression | vt.a(wh,wf)/a(wh)/a(int,boolean) | 239–256；259–273；635–656 |
| ProtocolSwapHandler 入站与出站 terminal 处理 | wi.a/b(ChannelHandlerContext,Packet) | 8–16；19–24 |
| terminal 标记包 | aiq、aja、abd、abl、afq、agv 的 d() | 32；27；27；27；31；27 |
| ServerboundSelectKnownPacks 列表限额 | abm 静态初始化 | 15–16 |

在具备 JDK 工具的环境中，只读查看归档字节码：

~~~powershell
$protocolArchive = 'var/tmp/nbt-java-1.21.1/server-inner-1.21.1.jar'
javap -classpath $protocolArchive -c -p arw ars asd asb arr aru arq vt wi
javap -classpath $protocolArchive -c -p kg azl abg abm aiq aja abd abl afq agv
javap -classpath $protocolArchive -v kg
~~~

kg 的 verbose 输出可核对 OfflinePlayer: 的拼接常量；同一映射将上述符号对应到正式名称和源行。公开字段在研究安装的 minecraft-data/minecraft-data/data/pc/1.21.1/protocol.json，别名按全局和对应状态/方向解析。

## 研究夹具与验收对象

[protocol-lifecycle.test.mjs](fixtures/protocol-lifecycle.test.mjs)从公开根入口构建包体边界，以项目自有编码器生成输入，独立 framing 字节和项目 frameTransport 组合输入流；出站通过同一固定数据的公开 parser 检查具名包及完整消费。握手、登录开始、旧状态 ACK、settings、known-pack 空回复、保活、pong、位置和区块批次回复另有固定字节断言。

夹具覆盖连续帧状态切换、signed32 大压缩阈值及负关闭、配置重入、控制字段改写、局部异步归约、两个会话隔离、实际发送守卫、断开和离线端口拒绝加密请求。领域回调只处理当前输入，不等待未来网络包；研究的区块载荷仅用于协议结构及批次归属，世界解码另行验收。

研究运行方式：

~~~powershell
node --test fixtures/protocol-lifecycle.test.mjs
~~~

执行目录为 research/protocol，使用固定 Node 22.15.0 和研究锁文件。运行结果归入[协议执行核验](../../docs/migration/protocol-research.md)。专用 Java 服务端、正式驱动、领域同步和目标平台闭包继续按 S2 准入条件验收。
