# 玩家应用与传输契约

实现目标固定为 Minecraft Java 1.21.1、protocol 767、DataVersion 3955。MCP 使用 2025-06-18；其 [tools 规范](https://modelcontextprotocol.io/specification/2025-06-18/server/tools)定义目录和工具结果的传输形状。

当前开发树有 39 个意图接入实际处理器，83 个意图待接入。下文列出已接入的输入、结果与恢复行为。完整范围见[玩家设计](design/player-tools.md)和[覆盖矩阵](coverage.md)。

## 唯一入口

[目录](../src/contracts/player-tool-catalog.json)固定 24 个名称和 122 个有限意图。[玩家应用](../src/application/playerTools.js)提供实际分发；MCP 和 HTTP 玩家入口共用这一端口，管理及开发走独立应用。调用参数不能指定权限或其他 Bot 的内部身份。

| 已接入工具 | 意图 |
| --- | --- |
| get_game_context | capabilities、roles、connection、player、world、survival、death |
| inspect_inventory | inventory、equipment、item、window |
| manage_inventory | equip、unequip、hotbar、transfer、split、swap |
| operate_block | interact |
| access_object | close |
| operate_workstation | craft |
| query_rules | items、item |
| inspect_operations | list、status |
| control_session | connect、disconnect、respawn |
| control_operations | cancel、interrupt、clear_pending、stop_motion |
| control_motion | orient、input、jump |
| wait_for | duration |

listTools 发布 inputSchema、outputSchema 和 _meta 中的 craftbody/toolContractVersion，当前为 1。输出定义在 [player-results.js](../src/contracts/player-results.js)，[运行时验证](../src/application/playerResults.js)使用已锁定的 Ajv 2020-12；对象字段封闭，引用随对应工具完整提供。应用按实际意图验证，MCP 再按发布的工具 Schema 验证，不接受越界诊断字段。

尚未接入的意图会返回 UNSUPPORTED_CAPABILITY，其参数描述不能作为完整实现合同。capabilities 的 implementation 表示是否已有实际处理器，gameVerification 和当前角色可用性分别表达；处理器存在不表示全部字段、准备、效果和异常场景已完成。

## 物品规则

运行 `npm run rules:generate` 准备本地数据后，query_rules/items 和 query_rules/item 读取固定 1.21.1 原型，返回1333物品的摘要或默认组件。scope为builtin_defaults，serverOverrides为unobserved；分页、字段和复跑见[物品规则](item-rules.md)。这不改变库存与物品CODEC的支持边界。

## 角色运动

- `control_motion.orient` 接受角度 `yaw`、`pitch` 或世界坐标 `x`、`y`、`z`。坐标转向从当前眼位计算。当前视角已满足目标时可以直接完成，`sentToServer` 为 false。
- `control_motion.input` 接受有界的 `durationMs`、方向、跳跃、疾跑、潜行及可选视角。默认上限为 250 毫秒。结果包括消耗本次输入的帧数、起止位置、位移、姿态、送达与松键状态。
- `control_motion.jump` 进入角色队列并返回操作引用。终态区分起跳、峰值与落地，低顶阻挡可返回 `unmet`。通过 `inspect_operations.status` 读取终态。
- `control_operations.stop_motion` 停止该角色正在执行的移动输入或跳跃，并取消其排队中的移动操作。运行项的最终状态可通过返回的引用查询。

普通移动没有逐包位置 ACK。`sentToServer` 表示连接已接受写入，服务器后续仍可校正位置。运动结果分别报告本地物理观察与实际发送。

## 快捷栏与重生

`manage_inventory.hotbar` 接受 `hotbarIndex`（0 至 8）和可选 `timeoutMs`。Web 显示为第 1 至第 9 格。通过操作引用查询 `requestedHotbarSlot`、`selectedHotbarSlot`、`sentToServer` 和 `serverCorrectionSlot`。已知槽位与目标相同时，操作完成且不重复写包。写入结果未知时，当前选择及主手保持未知，其他已观察的背包槽位仍可查询。

角色等待重生时，调用 `control_session.respawn` 会立即返回受理结果。同一次死亡的重复请求只写出一个重生包。健康角色返回 `not_applicable`。使用 `get_game_context.connection` 查看重新同步的就绪状态，使用 `get_game_context.survival` 查询生命值。

## 穿戴与卸装

`manage_inventory.equip` 至少提供精确来源槽 `from`（9 至 44）或物品名 `item`。可用 `equipmentSlot` 指定 `main`、`off`、`head`、`torso`、`legs`、`feet`。同名物品组件不同时，使用 `from` 选定具体物品。护甲槽只穿一件，替换前须能妥善安置原装备。

`manage_inventory.unequip` 需要 `equipmentSlot`，可用 `to` 锁定玩家背包或快捷栏里的目标槽。不指定 `to` 时可在多个槽中分配容量，`movedCount` 只累计已确认的数量。穿戴和卸装均进入角色队列，终态报告实际槽位、数量和原装备去向。

## 单次挖掘与放置

`operate_block.dig` 和 `operate_block.place` 在生存模式下进入所选角色的动作队列。每次调用处理一个方块，`x`、`y`、`z` 是当前维度的整数坐标。放置时填写新方块要占据的格子及材料 `item`。角色在触及范围内选择可见的支撑面；提供 `face` 可锁定要点的支撑面。挖掘的 `face` 锁定目标本身的面。

`expectedState` 约束操作前的目标，`desiredState` 约束放置后的方块。可单写资源名，如 `dirt`、`minecraft:air`，也可写 `方块名[属性=值,...]`。属性不能重复。先查询第一个动作的终态，再提交第二个动作。例如，要在坐标 `(8,17,10)` 挖走泥土并在原位放回，可依次使用以下两组参数。

```json
{"intent":"dig","x":8,"y":17,"z":10,"expectedState":"minecraft:dirt"}
```

```json
{"intent":"place","x":8,"y":17,"z":10,"item":"minecraft:dirt","expectedState":"minecraft:air","desiredState":"minecraft:dirt","face":"up"}
```

目标须在当前角色的触及范围内。当前支持泥土等普通方块，以及按实际半格处理的原版半砖。放置优先使用主手中匹配的材料，否则从自身库存准备；已有目标占位、实体挡住放置格或前置状态不符时会返回原因。门、床等多格放置尚未接入。

用受理回执的操作引用调用 `inspect_operations.status`。终态中的 `beforeBlock`、`afterBlock` 表示该坐标观察到的方块及其属性。例如，半砖叠成整块后，`type` 会由 `bottom` 或 `top` 变为 `double`。`hand` 为主手，`face` 和 `hitPoint` 给出命中面与世界坐标，`sentToServer` 表示是否已发送本次挖掘或放置的游戏包。若备料已经换手但未完成放置，返回 `partial` 和 `equipmentChanged`。若选槽回执尚未确认，返回 `unknown` 和 `equipmentUnconfirmed`。两种情况都可以用 `inspect_inventory.equipment` 查看当前主手。挖掘结果报告 `dug`，放置结果报告 `placed` 和已确认的材料扣除数 `consumedCount`。未能判定扣除数时返回 `null`。动作效果为 `unknown` 时，先复核原操作，避免重复挖放。挖掘完成以方块移除为准，掉落物拾取单独计量。

## 方块交互与关窗

`operate_block.interact` 接受整数 `x`、`y`、`z` 和可选 `timeoutMs`。普通箱、陷阱箱、工作台及三种炉类均按实际眼位、触及距离、方块轮廓和视角选取命中面，写入前复核目标及窗口归属。视线可以穿过上半砖或下半砖的空隙；双层半砖占满整格，含水状态沿用同一方块轮廓。开窗终态含 `face`、`hitPoint`、`windowRef` 和 `confirmation`。普通箱及陷阱箱在生存、创造和冒险模式下还需目标箱体事件，结果为 `targetBlockEventAndMenu`。工作台、炉类以及旁观者查看的箱体使用 `ownMenuAtValidTarget`，表示本次交互已确认、原目标仍可命中，且本角色收到相符的新菜单。

`inspect_inventory.window` 返回当前窗口的 `windowRef`。`access_object.close` 可用该引用限定目标，省略时关闭当前窗口。关窗前会结算在途库存事务。普通窗口检查光标物品，工作台还要检查 1 至 9 号材料格。只有背包能够接收全部待归还物品才开始点击；空间不足时保留窗口和原有材料，可腾出空间后再关窗。`sentToServer` 记录关窗包是否已写出，`restoredCount` 是确认收回到背包的物品总件数，来源可为光标或工作台材料格。原版没有主动关窗的逐次 ACK。

## 工作台合成

`operate_workstation.craft` 进入角色队列。必填的 `item` 为目标产物 ID，例如 `minecraft:oak_planks`。角色使用当前打开的 3×3 工作台，或在原地寻找可见且可触及的工作台。用 `windowRef` 指定当前窗口，用同时提供的整数 `x`、`y`、`z` 指定工作台位置。两者同传时须能确认是同一工作台。旁观者可以查看工作台，合成需要生存、创造或冒险模式。

首批支持服务器已同步且产物可识别的有形与无形配方。可选 `recipeId` 限定配方，`recipeRef` 复用本角色先前取得的当前配方引用。两者同传时必须匹配。角色收到服务器的新配方声明后，旧引用会返回 `staleRecipeRef`。引用属于另一角色或与指定的 `recipeId` 不一致时也会被拒绝。指定配方时，若网格与结果槽无法把它与另一项配方区分，结果为 `ambiguousRecipe`。只按产物制作时仍可确认产量和入包数，无法区分实际配方时 `recipeId` 和 `recipeRef` 均为 `null`。公开配方查询 `query_rules.recipes`、调用方指定材料组件筛选、导航到远处的工作站以及除炉类以外的专用加工仍待接入。

数量按整批计算。`craftBatches`（批次）和 `minOutputCount`（最少产出件数）均取正整数。`maxExtraOutput` 仅与最少产量配套使用，取非负整数，默认允许额外产出 0 件。批次与最少产量可以同时限定；实际整批产量须满足两项条件。两者均省略时合成一批。例如每批产出 4 件时，请求至少 5 件并允许额外 3 件，可合成两批共 8 件。`timeoutMs` 限定整个操作的期限。

通过 `inspect_operations.status` 查询终态。`requestedBatches`、`completedBatches` 分别记录请求和已完成批次，`craftedCount`、`storedCount` 分别记录确认产出和已存入背包的件数。`consumed` 与 `remainders` 按 `{item,count}` 列出已确认的材料消耗和合成余料。结果还包含 `item`、`recipeId`、`recipeRef`、`workstation` 和 `reason`。工作台位置未知时 `workstation` 为 `null`。动作自行打开的窗口在可确认安全时关闭；调用前已打开的工作台可继续使用。`windowRef` 只返回仍在的窗口引用。`windowClosed` 为 `true` 表示已关闭，为 `false` 表示未关闭，为 `null` 表示关闭情况尚未确认。服务器启用 `doLimitedCrafting` 并撤回配方时，已摆入的原料可能留在工作台，结果槽没有成品。效果未确认时先查询原操作、窗口和背包。带容器余料的配方会核对输入格或当前选中热栏的实际去向。满包且需要临时更换手持物才能确认余料去向时，取产物前返回 `remainderDestinationUnavailable`，材料保留。

## 熔炉、高炉与烟熏炉

`operate_workstation.smelt` 和 `operate_workstation.collect` 都进入角色队列。必填的 `item` 是目标产物 ID。可用 `workstation` 限定 `furnace`、`blast_furnace` 或 `smoker`，用 `windowRef` 复用已打开的炉，或同时填写整数 `x`、`y`、`z` 锁定位置。省略时可在当前位置寻找可触及的炉。动作可以安全关闭自行打开的窗口，原已打开的窗口保留。可选 `timeoutMs` 限定整个操作的期限。

| `smelt.stage` | 达成条件 |
| --- | --- |
| `load` | 本次原料已装入。明确要求的燃料也须装入。 |
| `start`（默认） | 装料后观察到与目标原料相符的实际加工进展或新产物。 |
| `until_output` | 本次请求数量对应的原料消耗和结果槽新增产物均已确认。成品留在炉中。 |

`input`、`recipeId` 可限定原料和服务器配方，`itemCount` 是本次装入件数，默认 1。原料、燃料和指定取回的件数均为 1 至 99 的整数。可用 `fuel`、`fuelCount` 限定燃料。只请求装料且省略燃料时，只放入原料。开始烧炼和等待产出可利用炉内余火或已有燃料。可在 `inspect_operations.status` 中读取已确认的 `stage`、`loadedInput`、`loadedFuel` 和结果槽中的目标产物件数 `outputCount`。

`collect` 按开始取物时的结果槽处理。省略数量或给出 `amountMode: "all"` 可取回当时已有的全部目标产物。也可单独填写 `itemCount` 指定件数，两个数量字段互斥。原版输出格不接受放回物品，按当前槽位无法准确取回指定数量时返回 `exactOutputUnavailable`。例如在空背包中可从 8 件成品取 4 件，此时请求仅取 1 件会保留原堆。如果 36 个背包槽均占用，同组件的成品堆恰好还能容纳 1 件，角色可通过一次快速转移取出这 1 件。终态分别返回已从炉中取出的 `takenCount` 和已存入背包的 `storedCount`。若最后一次点击的效果仍未知，先查看原操作、窗口与背包。

## 库存转移

manage_inventory 的 transfer、split、swap 接受必填整数 from、to，表示当前窗口内两个不同的槽位，范围为 0 至 32766。timeoutMs 可选，范围为 2 至 120000 毫秒，并受部署配置的动作期限上限约束。支持普通玩家背包和已打开的普通存储容器。结果槽、装备槽、收纳袋及特殊工作站按各自操作实现。

transfer 未指定 count 时转移整个来源物品栈，目标容量不足时放入可容纳数量并归还余量。指定 count 时精确转移该数量，来源数量或目标容量不足会在发送前返回未达成。split 必须指定 count，且小于来源数量。count 为 1 至 99 的整数。超过普通槽位容量且无法归还的来源物品栈在发送前拒绝。

目标格为空或装有相同物品时执行转移。data 包含 fromSlot、toSlot、requestedCount、movedCount、remainingCount 和 message。movedCount 只累计本次已确认转入目标的数量，存在未确认效果时 remainingCount 为 null。完整转移为 achieved，部分转移为 partial，已确认未转移为 unmet，效果未确认为 unknown。当前槽位和光标通过 inspect_inventory/window 查询。

swap 交换两个槽位的完整内容，允许一侧为空。data 包含 fromSlot、toSlot、fromCount、toCount、swapped 和 message，两个数量为操作开始时的数量。swapped 根据本次最终确认结果表达，存在未确认交换或归还效果时为 null。取消后的归还仅使用预先批准的原槽与物品，归还确认后可能完成已经开始的交换，终态按实际结果生成。

请求受统一队列、父期限和取消控制。组合动作沿用父上下文，未知效果先查询库存，同请求键复用原操作。

## 结果

kind 为 accepted、rejected 或 result。接受回执不包含 outcome；operation 仅用于本次需要跟踪的动作，ref 是不透明引用。duration 的时间单位为毫秒：

```json
{"kind":"accepted","operation":{"ref":"opaque-operation-ref","state":"queued"}}
```

同一应用上下文的请求键、角色和参数指纹一致时，重放保留第一次回执。操作后来完成或中断也不会把原接受回执改写成终态；当前状态通过 inspect_operations/status 查询：

默认查询不会释放记录。调用方确认已读取并处理安全终态后，可在 status 参数中设置 `acknowledgeTerminal=true`；仅收尾已确认且不存在未知效果的终态会返回 `acknowledged:true` 并释放记录，运行中、隔离或效果未知的操作不会被释放。

```json
{"kind":"result","outcome":"achieved","data":{"operation":{"ref":"opaque-operation-ref","state":"completed","outcome":"achieved","data":{"waitedMs":50}},"acknowledged":false}}
```

查询自身的 achieved 表示查询完成。被查询动作的 failed、cancelled、interrupted 或 unknown 位于 data.operation，不会令正常查询的 MCP isError 变为 true。运行操作没有提前的 outcome；completed 要有实际结果数据，取消未执行任务为 cancelled + unmet，效果无法确认时用 failed + unknown，中断则保留 interrupted 及其实际 outcome。

cancel 只取消排队项，运行项须用 interrupt。控制回执将对象放在 data.targetOperation；changed 表示是否新登记了停止请求，不表示游戏目标已经达成。clear_pending 的 requestedCount 是登记数量，不能当作已确认的效果次数。连接控制接受后还需查询 connection；已经完成的直接控制使用 not_applicable。

玩家业务错误包含稳定 code、中文 message 和 retry。代表代码如下；实际枚举以发布 Schema 为准。

| code | 调用方处理 |
| --- | --- |
| INVALID_ARGUMENT、UNSUPPORTED_CAPABILITY | 修改参数或选择已支持能力，不能重复原请求 |
| ROLE_REQUIRED、SESSION_NOT_READY | 选择获授权角色，或等待连接与同步完成 |
| OPERATION_NOT_FOUND、OPERATION_EXPIRED | 核对引用；释放后的记录无法继续查询 |
| INVALID_CURSOR、CURSOR_EXPIRED | 重新读取第一页，不能拼接不同快照 |
| REQUEST_CONFLICT | 使用原参数查询原请求，不把同键用于其他操作 |
| BUDGET_EXCEEDED、SESSION_ISOLATED | 查询停止和恢复状态，不放宽固定安全边界 |
| EFFECT_UNCONFIRMED、INVALID_RESULT | 按 retry 先核实际状态，不能把未知当作零效果 |

retry 为 safe、inspect_first 或 never。MCP 的参数/协议错误使用 JSON-RPC 错误；合法工具调用的拒绝和执行错误使用结构化玩家结果及 isError。structuredContent 与 text 中的 JSON来自同一结果。HTTP 的玩家结果位于 body.result；拒绝保留相应 HTTP 状态和同一 result。认证、CSRF、路径或传输失败使用独立 HTTP 边界错误。

## 未知事实与操作保留

尚无健康输入时生命、饥饿和饱和度为 null，各字段的 healthReason、foodReason、saturationReason 为 not_synced。已收到但无法用 JSON 表示的健康或饱和度为 null，对应原因是 non_finite；其余字段保持可读。healthObserved 和 foodObserved 记录来源是否已接收，不等于数值可用于动作。food 保留服务端的有符号32位整数；生命值先按客户端规则归约，正负 Infinity 的健康输入分别夹到最大值和0，NaN 不会伪装成有限值。尚无位置基准时 position 为 null，positionReason 为 not_synced；构造时的默认朝向不能冒充已观察视角。已收到的合法校正即使尚未完成同步回复，也保留坐标。positionConfirmed 表示对应同步步骤完成，不是导航目标或后续物理预测已获服务端确认的证明。

库存的 empty、unobserved、unresolved 和 resolved 不互换。当前输出包括槽位、身份可用性、数量、组件类型及少数已投影组件；custom_name 只提供受限文本结构，不是完整组件/耐久/样式合同。未识别物品不能通过输出投影变成已解析物品。

操作列表默认 50、最多 100 条摘要，不携带完整结果；status 默认非消费式读取终态；显式确认安全终态时可释放记录。分页绑定应用、角色、条件及会话/维度/队列快照，状态变化会过期。过期引用和未知引用分别报告。请求日志中，当前请求自身的 unknown 保持未确认；成功查询到一个未知目标不会误标查询响应本身。

## 目录与传输限额

MCP tools/list 使用 nextCursor 续页；HTTP 先读 GET /api/player/tools，再读 /api/player/tools/after/<cursor>。每个工具单独安全快照，页面受 4080 节点、深度 30 约束，给传输外壳保留余量。HTTP 目录页为 32 KiB；MCP 目录页最多 64 KiB，并受 maxMessageBytes 的外壳预留限制。游标属于当前传输实例或 HTTP 会话，不能跨会话使用。

一个工具的完整 Schema 不能拆成不完整工具说明。报文不足以容纳单工具时返回明确容量错误，ping 和关闭仍有效。当前带输出定义的目录已通过 16 KiB 边界探针；这不承诺所有业务结果都能在该大小内传输。默认 MCP 报文为 256 KiB，业务 JSON 的 4096 节点及 256 KiB 上限不因目录分页而扩大。双结果载体还有传输开销，容量拒绝不代表动作没有执行，应查询原操作。

HTTP requestId 日志按浏览器身份保留，相同 ID/参数读取原响应；MCP 在同一实例内保留请求响应。已知操作的未知玩家响应可带 operation 接受句柄。HTTP 传输超时仍用边界 error，已知句柄位于 error.operation；可用 GET /api/requests/by-id/<requestId> 读取原日志，再用原角色和句柄查询 inspect_operations.status。接受快照只反映受理时的 queued/running，不能当作当前状态。应用内事件与快照恢复见下节；本机 WebSocket 已接入同一应用及 worker，MCP 通知与进程重启后的持久恢复仍未完成，未知写入不能换 ID 自动重发。完整服务启动器、worker 和真实游戏验收仍见[发行条件](release.md)。

物品的 maximumStackSize 是服务端网络观察值，可为任意有符号32位整数或未观测的 null；它不授予堆叠、持久化或写入资格。custom_name 将 Component 与原始翻译参数共同计入每个名称256节点、逻辑深度16的限额，名称 JSON 自身最大深度24。一次物品/装备/库存观察的名称还共享显示预算：总投影最多4000节点、60000编码字节，给应用和 MCP 外壳保留余量。固定事实先保留，再按槽位顺序准入名称；超限只将名称置为 customNameStatus: unavailable 和 customName: null，保留已解析物品的 ID、数量和组件类型。单独查询同一物品时会重新评估本次显示预算。


## MCP 请求接受资源

MCP 初始化声明 resources 能力，使用 [2025-06-18 资源协议](https://modelcontextprotocol.io/specification/2025-06-18/server/resources)。resources/templates/list 提供 craftbody://request/{requestId} 模板；资源以模板读取，没有独立的静态资源列表。变量是原 JSON-RPC ID 的 JSON 文本，经百分号编码。数字0与字符串0、不同连接的同名ID分别处理。

~~~js
const uri = 'craftbody://request/' + encodeURIComponent(JSON.stringify('wait-1'));
// resources/read 的 params 为 { uri }
~~~

resources/read 返回 application/json 文本，内容示例：

~~~json
{"requestId":"wait-1","delivery":"cancelled","acceptance":{"status":"recorded","operation":{"ref":"public-operation-ref","state":"queued"}}}
~~~

delivery 是原请求的传输状态（pending、completed、cancelled）；completed 表示响应已保存，不是游戏目标完成。acceptance.status 为 recorded 时表示原接受快照，随后完成、释放或查询不会改写它；当前结果用 inspect_operations.status 查询。接受记录未取得时为 acceptance.status: not_recorded，不能据此认定没有效果。

取消通知不会产生迟到响应。容量拒绝仍保留原请求结果；这两种情况都可按原 ID 读取接受资源，不重新提交动作。未知资源返回 -32002，非法或非规范 URI 返回 -32602。URI 最长2048字符，并继续受实例报文容量约束；不解析文件、HTTP地址或其他连接的记录。有副作用请求及其原响应随当前 MCP 连接保留，受请求数量和字节上限约束，不跨进程恢复，也不提供资源订阅。资源读取使用独立的活动请求表，完成、取消、超时或关闭即释放；共用原并发、报文和输出背压上限。永久保留表满后，固定目录中的全部 directRead 玩家工具、tools/list 和 ping 也可使用该临时通道，所以恢复读取不会再次占满永久表。这类临时查询不会缓存原响应，重读应使用新 JSON-RPC ID；新的动作仍会被容量限制拒绝，原有动作去重和冲突记录不会被淘汰。

HTTP 日志的固定未知错误回退小于预留的512字节，接受句柄只有在当前响应和总保留预算均允许时才附加。未能附加不表示无效果。身份过期、撤销或最终授权检查失败的错误响应不投影旧主体的操作句柄；有效会话内仍可按原 requestId 查询。

永久响应的字节预算同时为尚未创建的槽位和已受理但pending的永久请求预留最小错误空间。大响应不能借用其他pending请求的预留；最终容量错误也须满足同一上限。


## 应用事件与快照恢复

玩家 application 的 events 端口复用真实 actionQueue 和 BotSession 订阅。ACTION_STARTED 只在动作开始时发布；ACTION_SETTLED 在队列完成清理并确定终态后发布，排队取消不伪造开始。BOT_LIFECYCLE 区分 connecting、ready、closing、disconnected、disposed、isolated、synchronizing 和 waitingRespawn；ready 仍由会话的同步条件确认。

内部记录包含 schemaVersion=1、事件流、单调顺序、时间、Bot、会话代次及源顺序。玩家只收到 type、data 和不透明 cursor；动作数据与 inspect_operations.status 共用白名单校验，生命周期与连接查询共用校验，不透传清理对象、内部异常、原始包或凭据。一个应用只通知自身已受理的操作，不能观察同一 Bot 中其他应用的私有操作。源事件生成保持单一终态；续接可能重复送达，不能据此宣称网络投递恰好一次。

open() 首次返回当前快照及其边界后的 AsyncIterable 订阅；open({cursor}) 在同一范围内补发再转实时。订阅有 close()/return()，可绑定独立 AbortSignal；不能使用已经完成的动作 signal。默认缓存128条，范围1至 events.maxRetained；补发超过缓冲或实时积压超限时返回 bufferOverflow 恢复条件，不静默跳过终态。并行 next() 拒绝，调用方应串行消费。

events.maxRetained 默认4096，retentionMs 默认900000；数量或保留时间任一到达即淘汰旧记录。过期游标返回 cursorExpired 与新快照；事件流重建返回 streamChanged 与新快照，不续跑动作。未来、篡改或不匹配当前主体/Bot筛选的游标拒绝。恢复快照包含获准角色的连接状态和每个角色最多100条操作摘要；更多结果由同源 nextCursor 分页，完整终态结果仍使用 status 默认非消费式读取；显式确认安全终态后可释放记录。

管理层 createAuthorizedPlayerEvents 只接受拥有 player 角色的已签发 Web 身份。它按明确 Bot 集合过滤，在每次交付前后核验身份，到期、退出或撤权立即清空所属订阅。一个 application 不能在不同 Web 身份间复用，避免共享操作历史；manager、developer、viewer 不隐含 player 权限。

此端口不是新增玩家工具。进程内 application.events 保持同步 open/snapshot；worker application.asyncEvents.open 提供同一语义的单 Bot 异步桥接，由同一 Web 授权包装复核。现有本机 HTTP 的 [WebSocket 入口](web.md#本机业务事件-websocket)已消费该端口；浏览器页面、MCP 通知、管理/开发专用事件和持久化恢复仍未接入。
