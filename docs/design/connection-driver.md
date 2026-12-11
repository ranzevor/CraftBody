# Minecraft 连接驱动

[连接驱动](../../src/adapters/minecraft/minecraftConnectionDriver.js)把[Socket 所有权](../../src/adapters/minecraft/socketConnector.js)、[消息帧](../../src/adapters/minecraft/frameTransport.js)、[有序发送](ordered-send.md)、[协议生命周期](protocol-lifecycle.md)与领域端口装配为一个 BotSession.Connection。每次 createConnection 独立持有资源、协议与边界缓存；驱动自身只导入项目端口和 Node 原语，固定协议数据和公开包工厂由同一 Bot 的装配方注入。

## 装配与端口

createMinecraftConnectionDriver 接收 endpoint、username、clientSettings、getSessionSnapshot、createBoundary、createDomain、getChunkRate、onFailure，以及明确的 replyTimeoutMs 和 cleanupTimeoutMs。endpoint 与全部客户端设置在驱动工厂中形成 own data 快照并冻结，拒绝 Proxy 和访问器；握手与实际连接使用同一端点。replyTimeoutMs 限定为 0 至 10000 毫秒之间的正数，每次控制回复单独取得绝对期限；初次连接期限只约束建立和初始同步。

| 端口 | 必要行为 |
| --- | --- |
| createConnection(options) | 验证当前 sessionRef、连接 epoch、初始 dimensionEpoch/executionGeneration；返回 start、close(D)、inspect 与 gamePort |
| createBoundary(state,direction) | 创建 1.21.1 固定状态、方向的严格边界；按当前 incomingState 解包，按指定 outgoingState 编包；不注入任意包或候选 Client 流 |
| createDomain({context,sessionEpoch,initialDimensionEpoch,initialExecutionGeneration,sessionPort}) | 创建此连接独有领域端口，持有动态规则、世界、玩家与库存；构造不等待未来入站包；sessionPort只读写原连接范围，驱动关闭后返回null |
| domain.beginConfiguration(event) | 同步返回 true；失效旧游戏资格并建立新的配置代次，必要注册基线按协议契约保留；异步结果或异常拒绝 |
| domain.reduce(packet,stamp) | 处理当前具名包，允许当前包的有界异步工作；position返回本条PositionCorrectionReply，其他包返回void；普通观察写入重核 stamp 与真实会话/维度/执行代次 |
| domain.reduceTerminal(packet,scope) | 仅保存原连接终止输入；scope绑定sessionRef、sessionEpoch、configurationEpoch、原协议阶段与同步接收资格，字段复制前后重核；不取得游戏写入资格 |
| domain.synchronization() | 返回 null 或完整同步候选：configurationEpoch、sessionEpoch、dimensionEpoch、executionGeneration、dimensionRef 与五项 synchronized |
| domain.close(D) | 仅在领域实际资源释放后返回 true；与连接共用首个绝对清理期限 |
| getChunkRate(batch) | 按已归约完成的区块批次计算协议允许的速率，不等待后续批次 |
| onFailure(error)、inspect() | 工程故障和收尾状态，仅供受限装配、维护和回归；玩家结果由应用服务另行生成 |

连接与效果端口分别定义在[连接契约](../../src/contracts/connection.js)及[效果契约](../../src/contracts/effects.js)，供Session、SendGuard与适配器共同引用。

createGameGuard(writer) 和 encodeEffect(intent,context) 必须成对提供。gamePort 只公开 SendGuard 的 issuerPort、transactionPort 和 send；encodeEffect 只把可信具名效果转换为当前版本的具名包。writer 在当前 Sender 队头的同步 commit 中临时绑定，返回后立即撤销；不能提前签发可复用的字节写入能力。

## 收发、同步与效果

Socket data 经 Frame、当前状态的严格包体边界、ProtocolLifecycle 和领域归约线序处理。入站通常等待握手 startPromise 收敛，避免服务端即时回复与协议 start 同时进入 exclusive。压缩通知经 Sender 的格式修订同步切换 Frame，后续编码采用新格式；已准备的旧帧在原请求期限内重新编码。

协议进入双向 play 后，驱动只在规则、世界、玩家、位置和库存全部为 true，且配置、会话、维度、执行代次与当前会话一致时调用 onReady。会话仍须处于 connecting 或 synchronizing；onReady 必须同步完成。BotSession 在取消同步计时器后再次核验严格期限、事件代次、目标维度和全部同步字段；取消中推进到期或切换维度不能发布旧 ready。

配置重入先增加游戏修订、清除就绪候选，并通过原连接的sessionPort同步转换会话，再调用领域重置；领域返回后重核配置范围。初始配置沿用连接分配的世界代次，play配置清除递增一次，新login通过bindWorld绑定该代次。排队效果在实际提交时重核连接资格、双向 play、配置修订与 SendGuard；旧配置、旧上下文、过期租约和已消费效果拒绝。SendGuard 写后登记失败由 Sender 保留 writeUncertain，禁止将已经尝试的实际写入当成可重放的写前拒绝。

sessionPort的read返回当前会话范围及configurationEpoch；bindWorld绑定首次世界，rebuildWorld对每次重生递增世界代次，awaitRespawn撤销游戏动作并进入waitingRespawn，beginRespawnRequest开始有界重生同步。死亡等待仍允许保活和合法服务器归约，不能发布ready；从ready进入等待不启动计时器。已经开始的同步保留首次绝对期限，重复事件不得续期。转换回调、时钟、计时器安装和取消中的重入均重核原连接及本次转换；关闭后刚返回的计时器也须释放。

position归约开始前，驱动同步建立本条回复屏障，撤销旧游戏修订并清除就绪候选；新的游戏提交和队头的旧排队效果均被阻断。correctPosition仅在该屏障中供领域同步撤销旧执行；领域返回已应用的不可变PosRot、原teleportId、实体资格与complete端口。唯一协议路径实际提交ACK和PosRot后，驱动才调用领域complete，再重核原连接、配置和世界范围，解除本条屏障。两次回复之间取消动作不使当前实体回复失效；关闭、实体更换或写失败不能解除屏障或重发已接受写入。

invalidateClientPosition仅在当前entity_metadata归约的有效stamp内提供，归约结束、失败或原连接撤销后返回null。领域用该入口处理睡眠引起的客户端位置变化，同步撤销旧执行和连续性；该入口不建立校正回复屏障，也不生成ACK或PosRot。correctPosition仍只属于当前传送校正，两个入口不能互相借用资格。

首次同步和死亡等待中的合法当前实体校正同样处理；死亡等待不因回复完成变为ready。位置瞬时归约与完整[玩家状态契约](player-state.md)共同约束回复；会话范围转换不能替代实体身份、真实世界覆盖、库存来源或物理演进。

## 终止与首期限收尾

BotSession 在失效通知、abort 和宿主停止回调之前锁定此连接首个绝对 D。disconnect 和 dispose 先按资源依赖顺序收敛操作与服务，到连接 disposer 时调用幂等 requestClose(D)；若首D到达使 disposer 未启动，范围结束仍请求一次物理关闭。isolate 请求强制关闭。连接构造尚未返回时保留同D请求，实际返回后只调用一次 close(D)。每连接 getCleanupDeadlineMonoMs 保留自己的 D，不被后续连接重置。Session 明确传入 deferCloseOnAbort=true；此类 abort 立即锁定D并撤销逻辑资格，通过Connector.revoke停止继续建连；迟到DNS、connect或构造返回不能跳过服务收敛提前物理关闭，原工作仍保留真实计数。物理连接由后续资源 disposer 关闭。独立驱动默认在 abort 时直接关闭，EOF和真实断开也立即进入收尾。计时器清理抛错或返回异步结果仍建立资源屏障，真实关闭继续执行，未完整释放的会话进入隔离。

驱动 close 在读取外部期限或时钟之前固定 closingPromise 并阻断游戏资格。重复请求复用首 Promise 和 D；非法期限或清理计时失败不能形成成功收尾。Socket、Sender、Frame 原生作业、领域及协议工作均使用同一 D，now >= D 即失败，没有额外宽限。

收到 disconnect/kick_disconnect 时先撤销发送资格，领域保存理由，并通知会话开始收尾。EOF 或真实 Socket close 同步阻断游戏发送和 ready，也通知会话锁定 D。已收到的完整帧在该 D 内继续严格解码，普通游戏包不再归约；login/compress 仍同步应用合法 signed32 阈值以读取后续理由，终止包的普通stamp保持isCurrent=false；提供reduceTerminal的领域经[连接专属终止范围](../../src/contracts/connection.js)接收原输入，驱动仅在serverDisconnected或EOF的inputEnded尾帧期间签发资格。该资格只绑定原连接和配置，不恢复sessionPort、玩家、观察或发送入口；原连接关闭、后继连接或配置变化使其失效。尾帧不发送控制回复，不推进游戏同步；握手屏障、在途归约或背压取消的预期结束不会清空尚未读取的断开理由。

收尾先请求 Connector.close(D)，再终止逻辑端口，避免本地 abort 被误报为新的连接故障。EOF 尾帧完成或 D 到期后取消 Frame 与协议。等待并核对实际 Socket close、pendingConnectWork、编码、write callbacks、原生 zlib callbacks 和协议归约；逻辑取消不将真实工作计数置零。边界和自有 Socket 监听最后释放，同步释放异常或 thenable 均作为失败。Connector 对未成功释放的端口保留回收机会，重复 close 和迟到事件可继续清理，但不改写首次结果。

## 回归与接入验收

[根组合回归](../../tests/minecraft-connection-driver.test.js)使用受控 Socket、真实 Frame 和 SendGuard，核验阶段顺序、五项同步、压缩、配置重入、实际队头提交、断线/EOF、真实 zlib 回收、挂起领域、首期限重入和实例隔离。[会话回归](../../tests/bot-session.test.js)及[连接器回归](../../tests/socket-connector.test.js)覆盖构造、取消监听、DNS、清理端口、固定同步期限、死亡等待、连接转换端口及ready取消中的重入。

[公开包真实 TCP 夹具](../../research/protocol/fixtures/minecraft-connection-driver.test.mjs)用固定 minecraft-data 和公开 createDeserializer 配合项目编码器，在本机 TCP 上核验握手、即时压缩、状态确认、保活、位置确认、受控五项同步、效果提交、配置重入、双 Bot 隔离及原状态断开理由。原五项同步及权限场景使用受控端口；新增场景使用[连接领域](../../src/adapters/minecraft/minecraftDomain.js)、真实配置注册和玩家原语，核验健康能力来源、同世界重生、相对视角及两种终止输入路径。[区块世界](world-state.md)场景另接入真实区块、光照、增量与卸载，核验动态biome目录、NBT和双Bot隔离；[实体网络镜像](entity-network.md)场景验证生成、相对位移、原始来源、自身速度与配置撤销；规则与库存覆盖仍未提供，Java服务端效果继续单独验收。

[动态注册基础](configuration-registry.md)提供配置结构基线、失败锁定和真实维度序号解析；完整规则codec、正式依赖准入、应用层装配、完整玩家metadata、静态碰撞规则、移动实体及库存权威归约仍按[原语验收](../acceptance/minecraft-primitives.md)完成，再进入物理、库存事务、单次挖放和专用 Java 1.21.1 服务器验收。领域实现不得以测试端口的同步标记发布玩家能力。
