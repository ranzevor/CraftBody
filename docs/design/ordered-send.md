# 有序发送与真实收尾

[有序发送组件](../../src/adapters/minecraft/orderedPacketSender.js)在每个连接内持有一个FIFO队列，仅编码当前队头。它使用连接端口交付的Socket，不创建连接或调用end/destroy。协议控制包和游戏效果共用同一字节发送顺序；[协议生命周期](protocol-lifecycle.md)的状态确认及[SendGuard](../../src/sessions/sendGuard.js)的同步效果提交各自保留归属。

## 提交端口

createOrderedPacketSender接收socket、Clock、连接signal、isCurrent、isConnected、encode和工程失败端口。Socket的on/off/write在构造时保存；isCurrent和isConnected必须同步返回布尔值；isCurrent核验连接代次，游戏资格由commit中的SendGuard核验。包体、编码帧使用原生TypedArray长度和私有字节快照，预算及实际提交不读取输入Buffer的自定义length、复制或迭代方法。

| 方法 | 契约 |
| --- | --- |
| enqueue(body,request) | request包含signal、deadlineMonoMs和commit三个own数据字段；按收到顺序排队。返回Promise只在一次实际Socket.write接受后完成，结果包含status=accepted、backpressured及commitResult |
| commit(writeNow) | 队头准备完成后的同步提交回调。writeNow只能在此次回调内调用一次，返回后立即失效；异步返回、遗漏或重复实际写入按对应错误处理 |
| reviseFormat(apply) | 调用同步apply之前先失效旧格式revision，应用期间阻断写入，拒绝嵌套修订。apply必须同步返回true，正式装配在此端口内调用Frame.setCompressionThreshold |
| stop(reason) | 同步撤销新发送资格，终止所有尚未提交请求，复用首终态；不关闭Socket |
| settle(deadlineMonoMs) | stop或失败后调用，固定首次绝对期限并复用Promise；等待本组件在途编码、排队微任务和实际write callbacks收敛。Socket close不代替write callback |
| inspect() | 工程装配查询队列、字节、编码、待返回write、背压、格式修订、清理失败及终态；不投影为玩家结果 |

每次enqueue先保存明确字段快照，不执行访问器或Proxy。单请求取消、期限与当前连接在排队、编码、容量等待以及实际writeNow中核验；now大于或等于期限时拒绝。最终格式revision检查位于外部资格回调之后，随后直接调用已保存的Socket写端口。

协议控制回复先通过自有具名包体编码，再enqueue；commit中核验生命周期guard并紧接writeNow。sendPacket的Promise完成代表实际写入接受，不能以入队成功完成登录或配置ACK。

游戏效果到达队头后临时绑定原intent与writeNow，再同步调用SendGuard.commit；writer直接调用该绑定，回调结束移除绑定。排队和异步编码不消费效果或施工资格。SendGuard.commit的rejected结果在实际write之前不会形成发送；已进入write的异常、取消或不完整提交返回writeUncertain，不重放已尝试的效果。

ControlArbiter.writeFrame继续作为同步物理输入端口，携带真实贡献者。物理步进形成网络包时，再按对应上下文和租约进入同一发送组件；不能用异步framing替代该同步输入契约。

## 顺序、格式与预算

Socket.write返回false表示当前帧已经接受，同时出现背压；组件等待drain后才发送下一帧，不重发当前帧。write callback用于回收提交缓冲及报告错误，不表示服务端已完成游戏效果。回调与drain先后顺序不改变FIFO，每个连接分别持有监听、计数及终态。

格式修订发生在编码或容量等待期间时，只对未提交队头重新编码，保留原包体、期限和位置，最多8次。实际commit期间发生格式修订则拒绝旧帧写入，不重复已经消费的效果资格。已接受的帧保持原格式及原线序。

| 预算 | 固定上限及计量对象 |
| --- | --- |
| 包体 | 单项2097151字节 |
| 排队 | 最多128项，队列和在途队头包体合计4194304字节 |
| 编码 | 单队头、一个准备帧，帧上限2097154字节；编码返回值再次形成私有快照 |
| 待回调write | 最多128项、合计4194304字节；达到容量后等待原回调释放 |

新请求超出排队预算时只拒绝该项。编码失败、Socket错误、写后提交异常及资源清理失败进入连接发送终态；异常不跳过必要回收，也不使请求Promise悬空。计时器或监听清理返回thenable、抛错或未完整确认时，收尾拒绝并保留清理失败。

## 连接关闭顺序

[连接驱动](connection-driver.md)在读取外部期限前固定首次关闭Promise，同步阻断游戏资格并请求Connector.close(D)，再停止逻辑端口。EOF在同D内保留已收完整帧用于终止理由，尾帧完成或到期后取消Frame。各项等待使用同一期限。

- sender.settle等待本组件在途编码与实际write callbacks；真实Socket close仅记录socketClosed，未返回的回调继续计数。
- Frame.idle只证明逻辑处理和编码Promise收敛。取消后原生deflate/inflate可继续运行，必须另调用Frame.waitForNativeJobs(deadlineMonoMs)确认nativeJobs归零。
- waitForNativeJobs仅在Frame终态后可调用，每次校验有限绝对期限，合法重复调用复用首Promise。首次期限到达、时钟或计时器释放失败均拒绝收尾；迟到原生回调只回收真实计数，不改变已拒结果。
- Connector.close必须同时返回status=closed及socketClosed=true，且pendingConnectWork为0；排队构造和真实DNS/构造返回都纳入收尾。timeout或未确认关闭不能作为成功的资源disposer返回，装配方继续按[资源范围](../../src/sessions/resourceScope.js)报告失败并请求宿主隔离。

收尾等待计时器的安装与释放也纳入成功条件；同步回调不能在取得并验证释放端口之前宣告成功。读取时钟及释放监听期间的嵌套回调只更新真实计数，外层检查完成后才决定收尾结果；错误时钟或清理失败不能被嵌套成功覆盖。释放计时器后再核验真实时刻，截止时刻的空计数不作为及时收尾。

## 回归与接入

[发送器回归](../../tests/ordered-packet-sender.test.js)覆盖FIFO、容量、背压、期限、格式切换、同步重入、一次提交能力、清理失败和SendGuard组合；[Frame回归](../../tests/frame-transport.test.js)使用真实zlib核验取消后idle与原生收尾的差异。[真实TCP组合](../../tests/ordered-sender-transport.test.js)核验实际write(false)、逐包完整交付、双连接格式与取消隔离，并确认原生回调和挂起write callbacks收敛后才完成收尾。[连接驱动](connection-driver.md)已装配这些端口与具名包边界，领域由同Bot工厂注入；权威归约、正式依赖及专用Java服务器按[原语验收](../acceptance/minecraft-primitives.md)验收。
