# 会话与执行内核

本契约定义独立会话、时钟、上下文、租约、发送、效果与关闭边界。源码与 K01–K19 验收对应，协议/物理/真实事务、队列与 worker 各自验证消费者和资源所有权。完整产品条件见[产品验收](../acceptance.md)，内部端口不新增玩家工具。

## 实例与所有权

| 实例/拟实施模块 | 唯一写入者及生命周期 |
| --- | --- |
| BotSession：`src/sessions/botSession.js` | 装配层按 Bot 创建；持有生命周期、连接 epoch、dimensionEpoch、executionGeneration、操作作用域及释放集合。无模块全局 Bot；dispose 后不可复用 |
| Clock：`src/sessions/clock.js` | 装配层注入，同一会话全部端口共享。生产以 Node 单调计时源实现；测试注入 FakeClock，不用实际睡眠推进 |
| ContextFactory：`src/application/actionContext.js` | 会话执行服务签发根操作、子上下文及独立清理上下文。调用者不能指定权限、代次、时钟或父任务期限 |
| ControlArbiter：`src/scheduler/controlArbiter.js` | 每会话一个；独占租约、保持令牌和当前输入所有者。原子授予或拒绝资源；动作排队由独立队列负责 |
| SendGuard：`src/sessions/sendGuard.js` | 会话持有检查状态；最终发送适配器调用。只有物理及交互端口能提交具名效果，底层写入器不交给动作或接口层 |
| MovementWatchdog：`src/safety/movementWatchdog.js` | 每 Bot 的运动服务持有；对预期净位移的阶段监测进度。复用 [movement.js](../../src/safety/movement.js) 的显式策略快照及阈值比较，采样、有效时间与父期限独立保存 |
| WorkActivity：`src/safety/workActivity.js` | 可信交互服务记录实际挖放证据；守卫签发有界施工事务，普通动作不能设置豁免标志 |
| ResourceScope：`src/sessions/resourceScope.js` | 会话登记监听、计时器、待收敛事务和端口关闭函数；子操作登记其自身资源，释放按所有者匹配，重复关闭复用同一结果 |

装配输入是已归一化的 1.21.1 配置和各端口，核心不自行读取环境、解析连接凭据或创建网络连接。凭据仅进入需要它的连接适配器；快照、事件、错误及夹具不复制凭据。内核夹具使用可控连接、位置、世界与事务端口；夹具存在不能使对应玩家意图可用。

## 内部类型与端口

类型采用 JavaScript ES Modules 与集中 JSDoc/checkJs 定义。 连接端口集中在[连接契约](../../src/contracts/connection.js)，效果、施工及守卫端口集中在[效果契约](../../src/contracts/effects.js)；适配器通过这些公共契约接入，实际收发及收尾见[连接驱动](connection-driver.md)。快照深层不可变；上下文、租约、施工领取及清理令牌由实例内登记表核验签发身份，字段相同的自造对象也应拒绝。

| 类型 | 必要字段及约束 |
| --- | --- |
| LifecycleContext | `contextRef, sessionRef, signal, clock, deadlineMonoMs`；可在 idle/connecting 使用，仅授权连接与关闭，不取得游戏写入权 |
| ActionContext | `contextRef, sessionRef, epoch, dimensionEpoch, executionGeneration, operationRef, parentContextRef, authorizationScope, signal, clock, deadlineMonoMs, operationDeadlineMonoMs`；步骤期限受父期限限制，operationDeadlineMonoMs 固定为原根期限；根与全部子原语共用 operationRef，子期限不晚于父期限，权限和范围只能收窄 |
| CleanupContext | 原 `operationRef/sessionRef/epoch/dimensionEpoch`、独立 signal、一次确定的 `cleanupDeadlineMonoMs` 及只允许收敛的资源/txn 引用；取消后签发，不能开始新业务动作 |
| SessionSnapshot | `state, sessionRef, epoch, dimensionEpoch, executionGeneration, gameVersion, dimensionRef, isolated`；未同步的维度、规则和玩家状态为空；waitingRespawn撤销动作资格并保留协议连接 |
| Observation | `value, reason, coverage, stateRevision, sampledMonoMs, epoch, dimensionEpoch`；无值为 null，原因区分 uninitialized、unloaded、unobservable、outOfBounds、stale；未知方块不等于空气，未知碰撞不等于可通行 |
| ControlLease | `leaseRef, ownerOperationRef, resources, epoch, dimensionEpoch, executionGeneration, leaseRevision, expiresAtMonoMs, state`；state 为 granted/revoking/released，期限不晚于动作期限 |
| ControlFrame / HoldToken | ControlFrame 含完整布尔 keys、可选有限弧度视角、frameRevision 与 validUntilMonoMs，不接受速度/坐标改写；帧期限不晚于租约/动作期限及已配置的有界输入上限。HoldToken 含 holdRef、ownerOperationRef、资源、代次及解除条件修订，只有签发的安全组件可解除 |
| EffectIntent / ConstructionClaim | 具名效果、对象/节点引用、观测版本及所需资源；施工领取另含 `commandRef, planGeneration, nodeRef, target, conditions, deadlineMonoMs`，一次领取和消费，不能作为通用发包对象 |
| WorkEvidence | `txnRef, kind, ownerOperationRef, epoch, dimensionEpoch, executionGeneration, targetObservationRef, actualStartedMonoMs, actualEndedMonoMs, hardDeadlineMonoMs`；kind 仅 dig/place，实际状态由可信交互端口提供 |
| PositionObservation | 有限三维坐标、物理采样时刻/有效区间、位置修订及会话/维度代次；来自物理状态采样，不能来自目标、规划节点、界面插值或任意改坐标 |
| ControlReceipt / CleanupResult | 控制回执只表明 accepted/conflict/expired/rejected；清理含 settled/isolated/timeout、releasedResources、confirmedChanges、unknownEffects、issues，不等同于游戏目标完成 |

| 端口 | 签名与所有权 |
| --- | --- |
| ClockPort | `nowMonoMs()`；`waitUntil(deadlineMonoMs, signal)`；`scheduleAt(deadlineMonoMs, callback) → cancel()`；同一 Clock 执行所有到期检查，禁止时钟倒退 |
| SessionPort | 沿用架构的 `connect/inspect/disconnect/dispose`；连接驱动注入，内核夹具发布受控就绪/断开事件。connect/disconnect 返回接受回执，dispose 等待有界回收 |
| ContextPort | `beginOperation(scope, budget)`；`child(parent, budget)`；`replaceExecution(operationRef, reason)`；`beginCleanup(operationRef)`；只由执行服务使用，子原语不再次排队或调用 MCP |
| WorldReadPort / PositionReadPort | `readBlock/snapshot/subscribe` 与 `sample/positionAt` 接收上下文；观察不可变并保留未知；真实归约与物理采样分别绑定可信适配器。写入权仅授予装配时的可信适配器 |
| ControlPort | `acquire(resources, context)`；`apply(lease, frame, context)`；`release(lease, context)`；普通冲突立即返回，紧急抢占经有界撤销和清理后才能授予 |
| GuardedSendPort | `commit(intent, context, lease, claim?) → ControlReceipt`；最后一次检查与实际提交必须同步相邻，夹具 PacketStub 记录提交，生产适配器绑定真实 writer |
| WorkActivityPort | `beginActualWork(txnRef, evidence)`；`endActualWork(txnRef, reason)`；`activeIntervals(movementRef)`；签发方限定为守卫与可信交互端口，目标/期限/租约失效时同步截断 |
| CleanupPort / LifecycleEventSink | `register(owner, disposer)`、`settle(operationRef, cleanupContext)`、`dispose()`；发布内部生命周期与收敛结果，消费异常不阻止清理。完整 EventPort 另核公共游标、背压及恢复 |

## 会话代次与父任务

1. `idle → connecting` 前递增连接 epoch，并先登记该连接的关闭资源。同一正在连接或就绪对象的重复 connect 不产生第二连接；不同连接配置返回冲突。只有当前 epoch 的初始状态满足规则、维度及玩家同步条件才能进入 ready。
2. 断开、死亡、dispose 或隔离先同步阻断新游戏写入并撤销执行资格，再异步收敛。旧就绪/断开回调只能处理其绑定连接，不能使新连接上线或离线；disposed 永久拒绝重连。
3. 重生及维度切换递增 dimensionEpoch，清除旧维度的可用观察、目标和施工凭证；同名维度重生也不是同一快照。位置校正、执行替换递增 executionGeneration，旧步骤、租约及领取立即失效；校正跳变不能计为物理移动进展。
4. 根任务的 operationRef、原始授权范围、取消控制器及绝对期限贯穿准备、接近、交互和确认。子上下文使用 `min(父期限, 当前时刻 + 子预算)`，不新建顶层动作或延长总体时间。
5. 重规划通过当前根任务的 replaceExecution 签发新执行上下文，先收敛旧发送和事务；保留根期限及同一 movementRef。纯查询不替换活动任务，任务替换矩阵由[队列契约](action-queue.md)定义。
6. `nowMonoMs >= deadlineMonoMs` 或租约到期即无效，边界不增加宽限；延迟回调按实际单调时刻检查，不用原计划触发时间伪装仍在期限内。

## 资源仲裁与最终发送

资源集合至少覆盖 motion、view、hand、equipment、itemUse、window、terrain。效果到资源的映射由内部服务声明：移动需要 motion；改变视角还需 view；挖放需要 hand/terrain 及保持装备稳定的资源；物品持续使用需要 hand/itemUse；窗口事务需要 window/hand。未来真实原语只增加其实际所需约束，不把未知资源名当作可自由占用。

普通 acquire 对整个集合一次授予或全部拒绝，不获得半套资源后等待另一套。子原语沿用同一父任务所有者并显式取得所需资源，不能因函数嵌套形成第二动作排队。租约按实例、所有者、代次、版本和期限核验；旧 release 不得删除已授予后继所有者的租约。

安全保持为独立 holdRef 集合，只收窄允许输入；释放一个所有者的保持不解除其他保持。普通输入停止后清空有效帧，释放最后一个保持也不回填旧按键。紧急独占先使旧租约进入 revoking、使旧帧无效并收敛正在执行的手部/窗口/施工事务，再授予当前代次的新租约；超时则隔离，不能让新旧事务并行抢占同一资源。紧急行为仍受当前位置、环境可行性、所选运动策略及所有安全保持约束。

最终提交顺序：

1. 异步准备可读取观察、取得租约并核验目标；所有 await 返回后只保留待提交的具名意图，不缓存“已经合法”的结论。
2. 紧邻实际 writer 的同步守卫重新读取时钟与当前会话，核对 ready/未隔离、签发身份、授权范围、epoch、dimensionEpoch、executionGeneration、signal、动作期限、租约及当前资源所有者。
3. 重新核对目标/节点、观测修订、真实维度高度、必要规则数据与具体效果条件；世界、位置或规则不足则返回准确的未知原因，不套主世界高度、空气或默认可通行。
4. 对运动消费核验保持与移动看门狗；已有运动周期的其他提交也先检查其到期/失败状态，不能先开启作业豁免掩盖已经到期的不合格窗口。施工核验当前领取、条件及有界 txn，领取只消费一次。随后立即同步提交；适配器若延迟排队，则必须把本轮最终守卫放到实际 writer 调用前，中间不能再 await。
5. writer 抛错或返回只证明本次提交结果；已可能发出的效果登记待收敛，不自动重放施工或点击。控制接受、服务端变化和目标达成分别记载。旧异步回调不得更新新代次状态。

清理发送使用专门的有界权限，只能停止原输入/挖掘/物品使用、收敛原窗口事务或关闭原连接。它仍须匹配原连接、对象及资源所有者；资源已交给后继任务时，旧清理不得清空新控制或关闭新窗口。连接已结束时仅释放本地资源，不能向新连接补发旧清理。

## 移动进度与实际作业

`createMovementPolicy` 接收显式的正安全整数 `windowMs` 和有限正数 `minimumDisplacementBlocks`，`createMovementWatchdog` 保存独立策略快照。`hasMovementProgress` 比较三维净位移是否达到该阈值。窗口与阈值由具体运动阶段选定，无全局固定值；转向、静止等待、闭合路线及目标到达使用对应行为判据。完整策略见[运行策略](runtime-policies.md)。

运动周期从首次获准的移动执行开始，保存 `movementRef, epoch, dimensionEpoch, startedMonoMs, samples, workIntervals, failureLatch`。静止且没有运动任务时不建立周期；建立后，零输入、寻路等待、短输入到期、换租约、重新规划和紧急所有者交接均不重置窗口或暂停时间。只有目标已完成/明确终止且控制及事务已收敛才关闭周期；release 或租约到期不是周期结束证据，连续短输入由运动服务归入同一 movementRef，新顶层请求不能在仍有运动或未收敛目标时自行重建周期。内部重试不能伪造新周期。失败先阻断输入并收敛，不能靠新路径或子上下文清除 failureLatch。

实际作业区间采用 `[start,end)`。start 不早于最终守卫接受和可信交互端口确认真实作业开始；end 为实际结束、目标/条件失效、信号取消、租约撤销、事务期限和动作期限中的最早时刻。已开始的区间到期由 Clock 主动截断，不等待下一次回调。不得事后倒填作业开始来撤销既有失败；重复证据和重叠区间按并集计时，不重复扣除。

dig 同时要求当前已观测非空气实体目标、合法工具/视线/触及及实际挖掘过程；仅设置 digging 标志、排队或发出请求不足以证明作业。place 要求守卫创建的有界活动事务、合法目标/材料/命中条件及真实放置过程；单纯等待确认或重试不自动保持豁免。取消后尚未确定的游戏效果仍记入 unknownEffects，但不继续扣除移动时间。

令 t0 为运动周期起点，W 为截至当前有效实际作业区间的并集：

```text
E(t) = (t - t0) - measure(W ∩ [t0,t))
s = E(t) - policy.windowMs
D(t) = hypot(positionAtActiveTime(E(t)) - positionAtActiveTime(s))
当 E(t) >= policy.windowMs 且不处于真实作业时，进度条件为 D(t) >= policy.minimumDisplacementBlocks。
```

首个窗口未满时仍检查期限、世界和位置来源。窗口满时立即比较进度，其后使用滑动边界 s。作业仅扣除实际时间，不重建 anchor 或清空采样，也不延长父操作期限。重规划可为下一运动阶段选择策略，已失败阶段必须先结束并收敛。

窗口两端取该有效时刻的可信物理位置。作业使多个真实时刻对应同一有效时刻时，起点采用作业结束后的最新可信位置，不能使用更早位置扩大位移。边界没有恰好采样时，仅可使用物理采样端口明确保证覆盖该时刻的有效区间；不得任意延伸失联后的最后样本或线性插值。缺少覆盖、非有限坐标、乱序样本或位置连续性中断均阻断新运动并报告具体原因，不能算合格，也不重置已消耗时间。

物理步进、位置更新、最终运动发送和单调到期任务共用检查；即使没有新 apply，看门狗与租约也会到期。保留所选窗口所需样本及其前边界，同一作业暂停时刻保留最新可信位置；缺少必要覆盖必须显式失败，不能静默裁剪后继续运行。校正使旧执行和不连续采样失效，校正位移不参与 D；新维度只在新代次完成同步后建立其独立坐标周期。

## 取消、清理与重复关闭

取消先 abort 根任务、阻断新提交、撤销租约/领取并停止实际作业；AbortSignal 不代表服务器撤销了已发效果。CleanupContext 从首次进入收尾的时刻确定统一 cleanupDeadlineMonoMs，子清理继承该期限；重复取消、disconnect 或 dispose 不延长时限、不新增清理轮次。

清理按依赖顺序完成：收敛已发手部/库存/施工事务，确认或标记未知效果，清空原控制与保持，关闭订阅/计时器/连接并释放登记。每个资源关闭一次，个别回调抛错仍尝试其余清理；已经 settled 的旧回调只更新原操作的收敛记录。超时保留 confirmedChanges/unknownEffects，锁住会话并请求宿主停止，不能返回业务成功。本地隔离及宿主请求不证明 worker 已退出；监督器另核真实 worker 终止。

dispose 返回同一收敛 Promise 和稳定 CleanupResult；结果生成一次。连接接受回执、ready/disconnected 事件、控制接受和目标完成不可混用；清理与检查诊断留在内部事件/开发渠道，不原样转为玩家输出。

## 模块依赖与行为验收

| 模块 | 依赖 | 产出 | 行为验收 |
| --- | --- | --- | --- |
| 时钟与上下文 | 配置、权限边界和本契约 | sessions/clock、application/actionContext；不可伪造作用域、父期限、FakeClock | K01–K03；同一时钟，子任务不延长期限 |
| 会话生命周期 | 时钟与上下文 | sessions/botSession、resourceScope；独立实例、三种代次、连接驱动 | K04–K05、K19；旧回调不能复活或修改新会话 |
| 观察与规则 | 当前会话、时钟和可信来源 | 不可变快照、位置采样、unknown/coverage | K06、K16；未知不变为空气、可通行或默认高度 |
| 租约与保持 | 当前 Context 与会话 | scheduler/controlArbiter；原子授予、撤销、到期、紧急独占 | K07–K09；不恢复旧输入，不清除后继所有者保持 |
| 最终发送 | 会话、观察和有效租约 | sessions/sendGuard；具名意图、一次领取；真实 writer 仅交可信适配器 | K05、K10；实际提交前拒绝每种失效，潜在已发不盲目重放 |
| 实际作业 | 目标、当前事务、领取和租约 | safety/workActivity；签发身份、绝对期限、区间并集 | K14–K15；排队、标志、未知目标、等待确认及倒填时间不豁免 |
| 移动进度 | 显式策略、真实采样、作业证据、当前世界与父期限 | safety/movementWatchdog；滑动边界及跨重规划周期 | K11–K17；阈值相等通过、慢速邻例、精确扣时、校正和交接不伪造进展 |
| 收敛与终结 | 当前资源、效果和所有者 | sessions/resourceScope、operationScope、effectLedger | K08、K18–K19；有界清理、部分/未知效果、隔离及重复关闭 |
| 组合 | 以上实际模块及可控端口 | tests 根测试和帮助模块；两会话交错、迟到回调、消费者异常 | 全部 K 场景；原语接收 Context/租约，不反向导入队列或接口层 |

测试采用 `tests/*.test.js` 的实际发现规则；FakeClock、FakeDriver、ObservationStub、PacketStub 和可控 Promise 仅位于测试模块。内核行为与真实协议、物理、事务、worker 和各调用入口分别核验。

## 纯安全夹具

统一夹具以 t=0 的可信位置 (0,0,0) 开始，动作期限长于窗口、规则/世界状态已知，FakeClock 事件按到期撤销/失效、可信状态归约、窗口检查、提交的顺序执行。同一时刻到期的权限不能被稍后步骤复用。

| 场景 | 输入/事件 | 必须断言 |
| --- | --- | --- |
| K01 单调时间 | 时钟相等、前进、尝试倒退；系统墙钟改变 | 倒退拒绝；业务期限和窗口仅受单调时钟影响 |
| K02 精确期限 | t=999 及 t=1000 的期限为 1000 的 ctx/lease；延迟回调在 1001 执行 | 999 可接受；1000、1001 拒绝；未提交不出现副作用 |
| K03 父任务 | 根期限 5000，t=4000 创建子预算 3000；尝试伪造 scope/context | 子期限仍为 5000；父取消作用于全部子步骤，自造对象拒绝 |
| K04 独立实例 | 两会话相同本地对象引用编号，交错连接及维度事件 | 对象、租约、计时器、作业、采样与清理不串线；跨会话引用拒绝 |
| K05 代次失效 | prepare 挂起，重连/重生/换维度/位置校正/执行替换后完成 prepare | 旧提交为零；旧回调不能更改新快照、资源或 ready 状态 |
| K06 未知观察 | value=null；未加载、未同步规则、未知维度高度；合法编码但越真实边界 | 按具体 reason 拒绝依赖该条件的效果，不生成空气或安全证明 |
| K07 原子资源 | A 持有 hand，B 申请 motion+hand；重复 acquire/release | B 不获得 motion；重复操作稳定；旧 release 不删新租约 |
| K08 紧急抢占 | A 的 forward 帧及未收敛 txn；紧急方申请同资源；随后旧 Promise 完成 | 先撤销旧帧，收敛后才授予；超时隔离；紧急方释放后不恢复 A 的按键 |
| K09 多保持 | 两个 holdRef 同时限制运动，分别释放；保持期间修改旧缓存输入 | 释放一个仍停止；最后释放保持零帧，须有效所有者重新 apply |
| K10 await 后守卫 | await 期间 signal 取消、租约到期、目标修订变化或未知；重复消费同 claim | 所有失效分支 writer 次数为零；有效 claim 最多一次，潜在已发错误不得自动重放 |
| K11 门槛与三维 | 选定窗口及阈值，覆盖阈值下方、相等、上方、垂直位移与非有限坐标；另设慢速策略 | 相等和上方通过，下方停滞；非法坐标拒绝，慢速策略按所选阈值判定 |
| K12 滑动边界 | 窗口首次满时进度合格，随后新边界内净位移低于阈值 | 后续窗口立即拒绝，不等待第二个完整分段 |
| K13 重规划与短输入 | 窗口内更换执行计划/租约、刷新有界输入，实际位置不变 | 当前阶段原窗口按期失败；新 Context 不产生新宽限 |
| K14 精确作业 | 实际 dig 区间与父期限；目标中途变空气的独立分支 | 只扣实际区间，目标失效即停止扣时；作业暂停不延长父期限 |
| K15 伪造/重复作业 | 排队、只有 digging 标志、未知/空气目标、等待确认；重复实际区间、过期 placement txn、事后补开始时间；到期停滞时尝试开启暂停 | 非实际作业不扣时间；重复区间仅扣一次；到期/取消即结束，倒填拒绝；新作业不能掩盖已发生的停滞 |
| K16 位置覆盖 | 非有限、乱序、缺失边界覆盖、失联后的旧样本、未知物理状态 | 不采信伪位置、不擅自插值；拒绝继续发送并保留既有有效时间 |
| K17 校正与维度 | 校正将位置突然移到100格；晚到旧坐标；换维度再同步 | 校正跳变不能满足位移；旧执行/样本/作业拒绝；新维度用独立坐标代次 |
| K18 取消收敛 | 部分效果已确认，另一 txn 挂起；业务取消；清理成功/到期两个分支 | 部分变化保留，未知如实记录；到期隔离，之后游戏写入为零 |
| K19 重复关闭 | disconnect/取消/dispose 交错重复；关闭函数或事件消费者抛错；旧 ready 晚到 | 每资源最多关闭一次，计时器/监听归零；同一结果不重复生成，disposed 不复活 |

上述通过只证明内核夹具断言。真实协议、物理和交互须确认同一端口的证据语义；队列与跨入口生命周期另验，完整策略及实际游戏各有对应效果条件。

## 45 项策略的接入关联

ID 以[优化目录](../migration/optimization-catalog.json)为准。下表覆盖全部 45 项，区分内核接口/纯夹具与完整游戏行为；不得因共享守卫存在而把未实现策略标为验收完成。

| 策略 ID | 内核依据 | 对应完整行为 |
| --- | --- | --- |
| `execution-generation-at-final-send-boundary`、`claimed-construction-command-authorization`、`movement-progress-with-verified-work-pause`、`multiple-owner-safety-holds-and-emergency-exclusivity` | 租约、发送、作业和移动；K08–K15 的发送、领取、保持和窗口机制 | 原语和全部移动入口分别复核，并进行全来源覆盖 |
| `server-correction-and-arrival-barrier`、`bounded-jump-placement-transaction`、`oxygen-topology-budget-and-rescue-preemption`、`confirmed-inventory-net-change-and-cancellation-settlement` | 内核只提供校正失效、事务边界、抢占和效果收敛；K05、K08、K15、K17–K18 | 真实状态/事务、到达/施工/自救及组合目标 |
| `natural-route-before-construction`、`exhaustive-navigation-and-long-route-segmentation`、`elevation-and-terrain-hardness-cost-modulation`、`future-work-stance-dig-duration`、`search-cost-snapshot`、`environmental-complexity-and-spatial-safety`、`bounded-session-effect-feedback`、`goal-directed-monotonic-construction`、`natural-terrain-excavation-and-facility-protection`、`safe-staircase-and-turning-descent`、`clear-before-jump-placement-ascent`、`full-trajectory-hazard-and-support-validation`、`planned-descent-free-fall-and-shallow-water-landing`、`fluid-travel-cost-and-counterflow-assessment`、`actual-water-surface-start-and-three-dimensional-swimming` | 父期限、已知世界、不可变规则、施工授权和跨重规划运动周期；此内核接口不实现图、搜索或代价反馈 | 导航与施工 |
| `incomplete-water-route-cost-comparison-gate`、`equal-progress-partial-route-cost-comparison`、`unresolved-frontier-common-prefix`、`immutable-search-node-and-execution-plan-separation`、`candidate-branch-construction-world`、`consumed-node-search-continuation` | 同一父任务及观察版本，执行领取与最终发送分开；未知/未证明结果不能授予提交权限 | 导航与施工 |
| `predicted-hazard-contact-and-descent-inertia-braking`、`precise-stance-and-safe-turn-preparation`、`confirmed-door-state-and-maximum-clearance-passage`、`counterflow-feedback-and-work-anchoring` | 物理/目标观察端口、motion/view 资源、安全保持及真实作业证据；纯内核夹具不模拟这些游戏机制 | 基础原语及导航专项策略 |
| `connected-surface-perception-and-shape-raycast`、`multi-threat-flee-landing-and-dynamic-replanning`、`tactical-threat-ranking-and-equipment-selection`、`clustered-gathering-and-final-batch-pickup`、`continuous-food-supply-and-exploration`、`temporary-crafting-table-retention-and-departure-recovery` | 受观测规则限制的快照、目标锁定、共享父任务、资源与取消收敛 | 感知、导航及组合能力 |
| `per-entity-update-coalescing-and-rate-limiting`、`component-aware-inventory-signature-deduplication`、`chunk-grid-cache-and-batched-snapshot`、`parallel-meshing-worker-pool`、`state-and-transient-event-separation`、`first-person-coordinate-conversion` | 会话/维度代次、不可变观察和资源登记供 Viewer 使用；内核夹具不证明 Viewer 或公开事件恢复 | Web、事件与 Viewer |
