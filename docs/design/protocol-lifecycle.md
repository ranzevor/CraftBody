# Java 1.21.1 协议生命周期

[控制内核](../../src/adapters/minecraft/protocolLifecycle.js)负责握手、离线登录及登录/配置/Play阶段的控制回复；[官方静态证据](../../research/protocol/lifecycle-java-1.21.1.md)核对固定版本的切换顺序。入站来自当前状态的[严格包体边界](wire-preflight.md)，出站只包含该内核定义的具名控制包。玩家动作通过领域服务和最终发送守卫提交。

## 端口与收发状态

createProtocolLifecycle接收当前连接signal、统一Clock、isCurrent、已归一化端点、玩家名称及明确ClientSettings。端点只接受普通对象的own数据字段，host/port形成一次快照后校验，拒绝Proxy与访问器。端口包括sendPacket(packet,guard)、setCompressionThreshold、onConfiguration、onPacket、getChunkRate和工程错误接收器。start()只开始一次握手；receive(packet)按线序处理当前toClient边界结果；close()同步撤销资格并复用终态，inspect()用于工程装配。ClientSettings先拒绝Proxy，再按全部明确own data字段形成受检快照；不可枚举字段也完整保留，不调用访问器。

incomingState与outgoingState分别保存。协议终止包改变下个入站包的解释，确认包仍按旧发送状态编码；仅在确认发送被接受后推进outgoingState。

| 触发 | 处理与发送状态 |
| --- | --- |
| start | handshaking/set_protocol固定767及nextState=2，随后login/login_start；离线UUID按Java名称UUID算法生成，玩家名称使用现行项目配置范围 |
| login/success | 验证名称与UUID格式、交领域保存服务端身份；建立新配置代次，incoming进入configuration，login/login_acknowledged后outgoing进入configuration，再发送客户端settings |
| configuration/select_known_packs | 回复空packs，要求服务端发送完整注册NBT；没有自行宣称的本地pack匹配 |
| configuration/finish_configuration | 完成本包领域处理，incoming进入play，configuration/finish_configuration确认后outgoing进入play |
| play/start_configuration | 同步阻断旧游戏资格，incoming进入configuration，play/configuration_acknowledged确认后outgoing进入configuration，再发送settings |
| configuration或play/keep_alive、ping | 在触发发送状态原样回复完整signed64 keep_alive或signed32 pong |
| play/position | 领域返回绑定本条指令的校正后PosRot与回复资格；按原teleportId发送teleport_confirm，再发送position_look、onGround=false，实际提交两者后调用同步complete；标识在await前保存 |
| play/chunk_batch_start至finished | 逐包完成领域处理、核对实际map_chunk数量；批次完成后由速率端口计算0.01至64的f32速率并回复一次chunk_batch_received |
| cookie_request、login_plugin_request | 当前离线端口没有持久化cookie或登录插件内容，分别返回缺失cookie和插件负响应 |
| disconnect或play/kick_disconnect | 先撤销全部发送资格，再交领域处理对应状态的理由；不发送确认 |

login/compress通知本身保留旧帧格式，完整解析后同步切换双向framing。所有负signed32值映射为关闭压缩；0至2147483647保持启用。大于包体预算的阈值仍使用压缩封套，合法小包的DataLength为0；包体、帧及累计缓冲上限继续由[Frame端口](../../src/adapters/minecraft/frameTransport.js)限制。

## 最后发送与取消

sendPacket完成异步编码后，必须在实际同步写入前调用guard；返回或Promise完成表示该控制包的发送已被接受。guard绑定开始时的协议revision、配置代次、收发状态、signal与连接资格。每个外部资格回调返回后再次核对状态，回调同步关闭连接也不能放行写入。内核拒绝未调用guard的发送端口，实际writer与检查的相邻性由连接装配验证。

receive及start只允许一个在途处理；[Frame端口](../../src/adapters/minecraft/frameTransport.js)逐包等待本包处理。领域处理可以等待本包的有界计算，不能等待后续服务端包形成登录、库存或就绪条件。取消、关闭、回调异常或状态错误撤销后续资格；端口抛出与内核同类的异常也须进入失败终态。每次状态及配置代次更新前重新核验，覆盖send或领域处理Promise返回到调用者继续执行之间的取消，迟到编码及领域回调不能推进下一阶段。底层原生压缩、Socket、监听与计时器的真实释放由连接驱动按[有序发送与收尾契约](ordered-send.md#连接关闭顺序)及[会话资源契约](kernel.md)完成。

## 配置及游戏同步归属

onConfiguration必须同步阻断旧游戏写入并建立新配置代次。配置重入可能只执行JoinWorldTask，未必重发known packs或注册表；领域适配器应保留已验证注册基线，按新包建立配置候选，并失效旧世界、玩家、位置与库存的游戏资格。不能把注册数据未重发当作空注册表，也不能给旧异步结果加新代次。

onPacket取得开始时的PacketStamp，实际观察写入前仍须检查其资格与绑定的会话代次。position须返回[校正回复](../../src/contracts/player-position.js)，缺失、编号不匹配、非有限或非f32旋转、onGround非false及异步资格均拒绝；控制内核只发送已应用的PosRot，不重新解释相对字段。每次实际写入同时核验协议stamp与本条回复资格；complete必须同步返回true，不能将ACK已发送包装为全部回复完成。位置归约根据flags处理相对/绝对维度并中断校正连续性；普通运动发送由物理与移动服务持有。区块速率只在全部本批区块处理完成后计算，不能把已接收字节当作已完成区块归约。

协议进入play不会调用BotSession.onReady。规则、世界、玩家、位置和库存五项真实同步，以及当前dimensionEpoch/executionGeneration，仍须同时符合[内核就绪契约](kernel.md#会话代次与父任务)。[有序发送与背压组件](ordered-send.md)提供独立字节提交及收尾端口；[连接驱动](connection-driver.md)已提供收发与首期限装配，权威领域归约及正式应用接入继续按[原语验收](../acceptance/minecraft-primitives.md)实施，对应玩家意图保持不可用。离线端口明确拒绝需要在线加密认证的服务端。

## 回归与维护

[根回归](../../tests/protocol-lifecycle.test.js)核验固定身份、阶段顺序、控制回复、回调重入、取消、异常与实例隔离。[公开包组合夹具](../../research/protocol/fixtures/protocol-lifecycle.test.mjs)使用固定数据、包体边界和真实framing字节，核验阶段确认、压缩切换及唯一发送归属；整体结果归入[协议执行核验](../migration/protocol-research.md)。这些检查不替代专用Java服务器或游戏效果验收。

协议包名、编号、状态、字段或控制策略变化时，同步维护固定版本证据、本内核、对应独立字节夹具及严格边界。发送失败不重放未知包；连接关闭后释放实际资源，再由新连接重新握手。
