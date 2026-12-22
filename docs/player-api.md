# 玩家应用与传输契约

实现目标固定为 Minecraft Java 1.21.1、protocol 767、DataVersion 3955。MCP 使用 2025-06-18；其 [tools 规范](https://modelcontextprotocol.io/specification/2025-06-18/server/tools)定义目录和工具结果的传输形状。

当前开发树的 24 个工具共 122 个意图已接入处理器。下文列出已接入的输入、结果与恢复行为。完整范围见[玩家设计](design/player-tools.md)和[覆盖矩阵](coverage.md)。

## 唯一入口

[目录](../src/contracts/player-tool-catalog.json)固定 24 个名称和 122 个有限意图。[玩家应用](../src/application/playerTools.js)提供实际分发；MCP 和 HTTP 玩家入口共用这一端口，管理及开发走独立应用。调用参数不能指定权限或其他 Bot 的内部身份。

| 已接入工具 | 意图 |
| --- | --- |
| get_game_context | capabilities、roles、connection、player、world、survival、death、notifications |
| observe_world | resolve、danger、region、build_preview、lighting_preview、block、blocks、entities、entity、interaction、redstone、workstation、route_preview |
| navigate | reach、portal、pearl、follow、flee、patrol |
| inspect_inventory | inventory、equipment、item、window、classify |
| manage_inventory | equip、unequip、hotbar、drop、transfer、split、swap、arrange、organize、restock |
| operate_block | dig、place、interact、redstone、plant、harvest、treat、sleep、wake、spawn_point |
| interact_entity | interact、care、breed、tame、equipment、display、mount、dismount |
| collect_resources | items、experience、gather、food、fish |
| use_item | use、sustain、eat、defend、cast、reel |
| access_object | container、offers、workstation、content、open、close |
| trade | execute |
| combat | attack、fight、load、charge、release、projectile |
| read_content | chat、visible_text、document |
| write_content | edit、sign |
| build | blueprint、shelter、fence、illuminate |
| operate_workstation | craft、smelt、collect、process、configure |
| query_rules | items、item、recipes、materials、workstation |
| inspect_operations | list、status |
| control_session | connect、disconnect、respawn |
| control_operations | cancel、interrupt、clear_pending、stop_motion、stop_behavior、release_item |
| set_notification_rules | update、replace |
| send_chat | send |
| control_motion | orient、input、jump |
| wait_for | duration、condition |

listTools 发布 inputSchema、outputSchema 和 _meta 中的 craftbody/toolContractVersion，当前为 1。输出定义在 [player-results.js](../src/contracts/player-results.js)，[运行时验证](../src/application/playerResults.js)使用已锁定的 Ajv 2020-12；对象字段封闭，引用随对应工具完整提供。操作详情和控制回执的输出采用 JSON Schema 2020-12 复合文档。相对引用只指向本工具文档内的资源，客户端按根 `$id` 区分工具，重复读取相同契约时可复用已编译的校验器。目录页容不下逐意图展开的世界观察参数时，应用按共同的坐标、实体和扫描条件分组发布同一输入契约。客户端应按 Schema 校验，使用能力查询列出意图和当前可调用状态。角色状态、世界、库存、规则和内容读取不创建操作，回执不附写操作的受理引用。应用按实际意图验证，MCP 再按发布的工具 Schema 验证，不接受越界诊断字段。

当前角色缺少对应能力时会返回 UNSUPPORTED_CAPABILITY。capabilities 的 implementation 表示是否已有实际处理器，gameVerification 和当前角色可用性分别表达；处理器存在不表示全部字段、准备、效果和异常场景已完成。

## 物品规则

运行 `npm run rules:generate` 准备本地数据后，query_rules/items 和 query_rules/item 读取固定 1.21.1 原型，返回1333物品的摘要或默认组件。scope为builtin_defaults，serverOverrides为unobserved；分页、字段和复跑见[物品规则](item-rules.md)。这不改变库存与物品CODEC的支持边界。

### 服务器配方

`query_rules.recipes` 读取所选角色已经收到的服务器配方。可组合指定产物 `item`、原料 `ingredient`、`recipeId` 和 `workstation`。工作站可选 `crafting_table`、`furnace`、`blast_furnace`、`smoker`、`campfire`、`stonecutter`、`smithing_table`。每页 `limit` 为 1 至 20，默认 10。用 `nextCursor` 作为下一次的 `cursor`。续查时可省略已有筛选条件和页长，不能改动。切换角色或服务器重发配方后应从第一页查询。

`matched` 是确定匹配的条数，`unknownMatches` 表示无法判断是否匹配的条数。未解析的配方、依赖实际材料的动态产物和窗口内的可选项不会被推算成确定结果。原料候选的 `total` 可能大于返回的 `items` 长度。可用的工作台和切石配方提供 `recipeRef`，分别交给同一角色的[工作台合成](#工作台合成)和[切石加工](#切石加工)。查询不会打开窗口。

### 材料和工作站规则

`query_rules.materials` 按当前服务器的 `recipeId` 计算原料需求和预计产量。数量参数与工作台合成共用整批规则。用 `craftBatches` 指定批次，或给出 `minOutputCount` 和可选的 `maxExtraOutput`。例如橡木板每批四块，要至少五块并允许多产三块，可用下列请求。

```json
{"intent":"materials","recipeId":"oak_planks","minOutputCount":5,"maxExtraOutput":3}
```

`materials` 中每组的 `count` 是该组投入总件数，`ingredient.items` 是可选原料，`total` 是原料种类总数。备选项未列全时返回 `truncated`，即使已列出的部分相同，也不会据此把两组并为一组。锻造分开列出模板、基底和添加物。动态产物用 `dynamic` 表示，固定产量不符合约束时为 `output_mismatch`。未找到、未解析、无法计算或数量溢出分别为 `not_found`、`unresolved`、`unsupported`、`overflow`。未知的投入与产出保留 `null`。计算不会转移、收集或消耗原料。

`query_rules.workstation` 按类型查询时接受与配方相同的七个 `workstation` 名称。固定版本规则无需连接角色，`inputs` 表示输入用途，`capacity` 只统计原料位置，`heat` 表示无需加热、需要燃料或需要点燃。两项查询都不打开窗口，也不据此判断服务器是否接受本次加工。

`access_object.workstation` 按坐标访问信标或自动合成器。角色会按需接近，读取本次菜单后关闭自己打开的窗口。可设 `fixedPosition: true` 要求原地访问，或用 `workstation` 锁定 `beacon` 或 `crafter`。

信标返回金字塔层数和主副效果，访问不放入支付材料，也不提交效果选择。自动合成器返回按行排列的九格原料 `grid`、停用格号 `disabledSlots`、供电状态 `powered` 和独立的 `preview`。格号从 0 开始，空格为 `null`。预览只表示菜单显示的物品，访问不会移动物品、改变开关或触发制作。

```json
{"intent":"workstation","workstation":"beacon","x":8,"y":17,"z":10}
```

用 `inspect_operations.status` 核对访问结果和关窗状态。取得设置后，向 `query_rules.workstation` 只传 `operationRef` 和可选的角色引用，即可在同一连接内重读该次设置。确认释放操作记录后，需重新访问。

```json
{"intent":"workstation","operationRef":"原访问操作的引用"}
```

`scope: "window_options"` 表示数据来自实际窗口。`levels` 为 0 至 4，`primary` 和 `secondary` 是已选的主要、次要效果，未选择时为 `null`。查看角色实际获得的效果请用 `get_game_context.survival`。

## 游戏状态与条件等待

`get_game_context.player` 提供当前姿态 `pose` 和乘骑状态 `riding`。`survival` 提供生命、饥饿、饱和度、最近同步的剩余氧气 `airSupply`、经验 `experience` 和当前状态效果 `activeEffects`。经验的 `level` 是等级，`progress` 是本级升级进度，`totalReported` 仅表示服务器报告的累计值，不能按可用余额扣算。状态效果的 `amplifier` 从 0 开始，`durationTicks` 为剩余游戏刻数，-1 表示无限。到达零刻后以服务器的移除更新为准。

`get_game_context.world` 的 `time` 显示服务器最近报告的日内时刻 `dayTick` 和昼夜是否推进 `daylightCycle`。天气 `weather` 分别给出是否降雨 `raining`、降雨强度 `rainLevel` 和雷暴强度 `thunderLevel`。未取得的值保留 `null`，重生和换维度后重新同步。

`wait_for.condition` 在所选角色的队列中等待当前游戏状态。用 `timeoutMs` 限定从排队开始的总期限。开始执行时已满足的条件可以立即完成。等待期间可以查询玩家状态或中断操作。

| `condition` | 参数和匹配范围 |
| --- | --- |
| `block_state` | `x`、`y`、`z` 和 `expectedState` 指定可见方块及需匹配的属性。 |
| `inventory_count` | `item` 和 `threshold` 按物品 ID 汇总背包、快捷栏与副手中的件数。库存未完整同步或正在处理事务时不判定。 |
| `entity_visible` | `entityRef` 指定同一角色此前见过的实例。引用失效后不会改等同名实体。 |
| `food`、`health`、`experience_level` | 用 `threshold` 指定饥饿值、生命值或经验等级。 |
| `day_time` | `fromTick` 至 `toTick` 为 0 至 23999 的闭区间。起点大于终点时跨过 0 刻。 |
| `rain` | `raining` 为布尔值。未知天气不能当成已经停雨。 |

数值阈值可用 `comparison` 指定至少 `at_least`（默认）、至多 `at_most` 或等于 `equal`。每次只检查当前状态，短暂变化可能发生在两次检查之间。终态的 `conditionStatus` 表示是否满足条件，`observed` 是满足时的读数，`waitedMs` 是实际执行等待的毫秒数。按原请求标识重放不会启动第二次等待。

```json
{"intent":"condition","condition":"inventory_count","item":"bread","threshold":3,"timeoutMs":10000}
```

## 关注方块与生物

`get_game_context.notifications` 读取当前调用方为所选角色保存的关注清单 `rules` 和最近的游戏通知 `recent`。角色与调用方各自独立。可在连接前调整清单，离开世界后清空旧通知。关闭当前玩家应用后不保留设置。

`set_notification_rules` 用 `watch` 指定方块 `blocks` 或生物 `mobs`。每类可保存 64 个不重复的 1.21.1 名称，允许省略 `minecraft:`。例如，先关注石头与箱子，再单独移除石头或增加对牛的关注。

```json
{"intent":"replace","watch":"blocks","names":["stone","chest"]}
```

```json
{"intent":"update","watch":"blocks","change":"remove","names":["stone"]}
```

```json
{"intent":"update","watch":"mobs","change":"add","names":["cow"]}
```

`replace` 只替换指定类别，空数组清空这一类。`update` 增减列出的名称。名称错误时整次拒绝，原清单不变。结果中的 `changed` 表示设置是否发生变化，`rules` 给出两类生效名称。

- 方块状态实际变化后，角色按当时可见性复核目标，初次加载区块或重复同步相同状态不会触发变化通知。
- 生物按当前眼位附近 8 格的球形范围分批观察。首次确认可见时通知。名称可按固定版本的生物目录设置，实际通知还要能确认实体姿态、位置和视线。未能观察到时不推断目标不存在。
- `recent` 按观察顺序保留最近 16 条，包含类别、名称、维度和当时坐标。历史记录发生截断时 `truncated` 为真。移除关注后，相应记录不再显示。读取不会消耗记录，也不触发移动。

## 公共聊天

`send_chat.send` 由所选角色直接发送一条公共游戏消息。使用 `channel: "public"` 或省略频道。消息为 1 至 256 个 UTF-16 码元，一个补充字符占两个码元。保留原文和首尾空格，拒绝纯空白、命令、格式控制符及不完整的代理项。当前连接须允许未签名聊天，收到签名历史后不再使用这一发送方式。

```json
{"intent":"send","channel":"public","message":"小麦收好了 🌾","confirmEcho":true,"timeoutMs":5000}
```

- `timeoutMs` 默认 5000 毫秒，受角色动作上限和本次调用剩余时间约束。直接调用会为回传结果留出时间。
- 默认以实际写出为发送目标。`sentToServer=true` 且 `echo="not_requested"` 表示已写出，未等待回显。
- `confirmEcho=true` 时还要收到同一连接中本人发出的、可见且正文一致的玩家消息，才报告 `echo="observed"`。系统提示或其他角色的同文不算。已发送但未收到回显时，保留 `sentToServer=true` 并返回 `unknown`。写出本身未确认时 `sentToServer=null`。可用 `read_content.chat` 查看收到的消息，避免重复发送。
- 发送占用独立的聊天控制。每条计 20，按单调时钟每 50 毫秒回落 1，超过 200 时返回 `rateLimited`。聊天与其他直接控制共用最近 4096 条已完成回执，按原键重放不再广播。

## 游戏消息、界面文字、告示牌和书页

`read_content.chat` 读取当前角色在本次连接收到的消息。可选 `source` 为 `player`、`profileless`、`system`、`action_bar`、`title` 或 `subtitle`。不填时查询全部来源。在最近 15 分钟的 100 条记录中，`lookbackMs` 可限制回溯时长，`limit` 可选 1 至 32 条，默认 16 条。优先保留最新消息，结果按接收顺序排列。`ageMs` 是收到消息后经过的毫秒数。`filtered` 表示消息受到过滤，`unavailable` 表示正文无法可靠显示。消息数量或正文受限时 `truncated` 为真。

用 `read_content.visible_text` 的 `screen` 选择当前角色收到的界面文字。不能同时传告示牌坐标或牌面。下例读取记分板的前 8 行。

```json
{"intent":"visible_text","screen":"scoreboard","limit":8}
```

| `screen` | 内容与参数 |
| --- | --- |
| `messages` | 同 `chat` 的消息来源、回溯时长与条数。已过滤的玩家消息保留过滤状态。 |
| `players` | 列表的页眉、已列出的玩家显示名、可读的计分文字与页脚。最多读取 80 名玩家。 |
| `scoreboard` | 当前角色所见侧栏的标题和最多 15 个可显示条目。没有侧栏时返回 `not_displayed`。 |
| `window` | 需提供当前 `windowRef`。读取打开的窗口标题，窗口已换或已关时返回 `window_changed`。 |

名单和侧栏按行分页。可选 `limit` 为 1 至 32，默认 16。若 `hasNext` 为真，下次用本次 `offset` 加上返回行数继续读取。界面可能在两次读取间更新。`lines` 每行包含来源、正文、接收至今的毫秒数和可读状态。`detail` 可给出消息发送者或条目旁显示的分数。无法还原为字面文字的样式或组件会返回 `unavailable`。显示有截断时检查 `truncated`。

`read_content.visible_text` 按方块坐标 `x`、`y`、`z` 读取立式、墙上或悬挂式告示牌。下例指定了正面。

```json
{"intent":"visible_text","x":8,"y":17,"z":10,"side":"front"}
```

省略 `side` 时按角色所在的一侧选择牌面，也可指定正面 `front` 或背面 `back`。角色不会转身、移动或编辑。查询从当前眼位检查 64 格内的视线，核对目标格入口以及眼位到整块牌面之间的方块和实体遮挡。侧视、遮挡或位于指定面的另一侧时返回 `not_visible`。墙后看不到墙牌背面。

`status` 为 `observed` 时，`block` 和 `side` 给出告示牌类型与所读牌面，`lines` 按从上到下的顺序保留四行字面正文，包括空行。普通牌每行最多 90 个字符，悬挂牌最多 60 个字符，遇换行符或超过限制时标记 `truncated`。非告示牌返回 `not_sign`，牌面数据未收到或正文无法解码时返回 `unavailable`。读取失败时不会用空行代替未知正文。

`read_content.document` 每次读取一页已取得的书与笔或成书。背包使用 `slot` 0 至 45，打开的窗口使用它的 `windowRef` 和窗口槽号。`page` 从 1 开始，默认读取第一页。`pageCount` 和 `hasNext` 表示页数和是否还有下一页。空书、空白页、空槽、越界页码和失效窗口有不同结果。书页最多返回 1024 个字符。

`access_object.content` 按坐标访问普通箱或陷阱箱，取得指定箱槽的一个书页。单箱 `slot` 为 0 至 26，双箱为 0 至 53，`page` 从 1 开始，默认第 1 页。角色按需接近、打开箱子并关闭自己打开的窗口，`fixedPosition: true` 要求原地访问。开陷阱箱会触发红石。访问不转移书籍，也不接管已打开的窗口。

```json
{"intent":"content","x":8,"y":17,"z":10,"slot":0,"page":2}
```

通过 `inspect_operations.status` 确认访问结果。得到书页后，向 `read_content.document` 传原操作的 `operationRef`，可以在关窗后读取当时取得的正文。这个来源不与槽号、页码或窗口引用混用。返回的 `pageCount` 和 `hasNext` 描述原书，取其他页需再次访问。同一角色、同一次会话内可重读，确认释放操作记录后不能再读。

```json
{"intent":"document","operationRef":"原访问操作的引用"}
```

```json
{"intent":"chat","source":"system","limit":5,"lookbackMs":60000}
```

```json
{"intent":"document","slot":9,"page":2}
```

文字只取实际收到的字面正文。需要翻译、动态求值或混淆显示的内容可能不可读。读取不打开容器、不触发文字交互，也不编辑书页。

### 编辑书与笔、签名成书

在生存模式下关闭窗口并清空光标，用 `slot` 指定背包、快捷栏或副手中的一本书与笔（9 至 45）。支持 `roleRef` 和 `timeoutMs`。排队期间原槽换书或换窗会停止操作。背包中的书会借用快捷栏，保存后归还，并恢复原选槽。

```json
{"intent":"edit","slot":9,"page":1,"text":"海边的木屋\n北门"}
```

`write_content.edit` 替换整页正文。页码从 1 开始，默认 1，最多 100 页。可以接着最后一页追加，不能跳页。每页最多 1024 个 UTF-16 码元，使用普通文本和换行，空字符串表示空白页。其余页保持原样。原文无法完整读取、过滤前后内容不一致或书已签名时不写入。已有页的正文相同时直接返回，无需发送保存请求。

```json
{"intent":"sign","slot":9,"title":"航海日志"}
```

`write_content.sign` 只签署原书，不同时编辑正文。书名为 1 至 32 个 UTF-16 码元，首尾不留空白。签名后以当前角色为作者，成书不可再编辑或签名。两项当前都只处理书籍。

`fromSlot` 是原槽，`sentToServer` 表示书籍保存包是否实际写出，`null` 表示写出未确认。服务端回包须与原手、整本正文和书籍数量变化一致，签名还要核对标题与作者。`item` 是核实的书籍 ID，`confirmedCount` 是已确认的总页数。`item=null` 时尚未确认保存结果，不能由零个确认页推断书为空。恢复或保存未确认时先查原操作，再用 `read_content.document` 核对书籍，不要直接重发。

## 世界观察与步行

### 识别目标

`observe_world.resolve` 用一个条件查询当前可见的方块或实体。默认要求唯一匹配。遇到多个匹配对象时，`resolution` 为 `ambiguous`，`candidates` 给出前两个候选。用候选的方块坐标或实体引用锁定后续操作。如需列出全部匹配对象，使用 `blocks` 或 `entities` 续查。

- 指定 `block` 时须同时填写完整的整数中心坐标 `x`、`y`、`z`。`radius` 为 0 至 4 格的整数，默认 0，只查指定格。
- 指定 `species` 时可填可见名称 `name`。球心为角色眼位，`radius` 为 1 至 32 格的整数，默认 8。不能同时指定实体和方块条件。
- 明确填写 `nearest:true` 才按与中心的距离选取最近匹配。等距时沿用对应观察的稳定顺序。已选定时返回 `resolved`。已检查整个范围且没有匹配时返回 `not_found`。遮挡、未加载或续查期间发生变化时可能返回 `inconclusive`，此时不能把候选当成已选定目标。

```json
{"intent":"resolve","species":"cow","name":"Moss","radius":6}
```

### 当前危险

`observe_world.danger` 读取当前生命、饥饿、脚部方块 `feetBlock`、实际支撑方块 `supportBlock`、着地状态和脚位 8 格内可见的潜在威胁。`complete` 表示这次生物查询的覆盖情况。`groundError` 表示脚位或支撑核验的缺口。观察不移动角色。

生命值未确认时 `level` 为 `null`。生命值不超过 5 为 `critical`，超过 5 且不超过 10 为 `high`。生命值更高时结合脚下环境和附近生物判断。苦力怕按 4 格、近距离威胁按 5 格、远距离威胁按 8 格核对，含边界。可见的潜在威胁不代表生物已经锁定玩家。已知风险返回 `medium`，关键读数或范围未确认时不判定为 `low`。

### 地形与庇护条件

`observe_world.region` 分列分析当前可见区域。中心默认为角色脚位所在方块，也可以一起指定三个整数 `x`、`y`、`z`。水平半径 `radius` 为 4 至 24 格，默认 12。水平方形区域含边界，垂直检查中心上下各 14 格。先看中心列，再由内向外逐圈查看，每页最多 8 列。把 `nextCursor` 作为 `cursor` 连同原查询条件续查。更换角色、视点或相关方块、光照变化后需重新查询。

每列的 `groundY` 是上方两格均确认是空气、脚位最接近中心高度的完整支撑方块高度。`blockLight` 是脚格收到的方块光，0 表示实测无方块光，`null` 表示未取得。附近方块变化可能影响旧的光照读数，所涉区段收到新光照前按未知处理。遮挡、缺失或超出范围的格子保持未知。`complete` 只在查至末页且全程没有观测缺口时成立，`reason` 保留首个缺口。

| `mode` | 可见信息 |
| --- | --- |
| `topography` | 地面、方块光、最高可见水格 `waterY`。当 5×5 范围有共同的完整地面和两格净空时，`candidates` 给出中心脚位。 |
| `shelter_analysis` | 地面、方块光和连续净空上方的顶板 `roofY`。边界列的 `boundaryGap` 检查中心高度的两格开口。`foundation` 从地面下一格向下列出 6 层支撑情况，未核实的层为 `null`。 |
| `full`（默认） | 合并两类观测。候选仅描述地形，施工前仍需核对位置、材料和占位。 |

### 单格放置预览

`observe_world.build_preview` 围绕角色脚格查找单次放置候选。查询不会移动或转向角色、开窗、使用材料或改变世界。完整结构与材料汇总待接入。

| 参数 | 范围与默认值 |
| --- | --- |
| `radius`、`maxVerticalDiff` | 水平圆形半径 0 至 128 格，上下各 0 至 16 格，默认均为 8。 |
| `faceFilter` | `up` 点击下方支撑的顶面，`down` 点击上方方块的底面，`horizontal` 使用侧面，默认 `any`。 |
| `reachDistance`、`requireReach` | 默认同时核对眼位到候选格中心的距离和实际触及条件。前者默认 4.5 格，可选 0.5 至 32 格。设 `requireReach: false` 可查看当前触及范围外的可见位置。 |
| `requireVisibleReference` | 默认要求能看见并命中所选参考面。设为 false 仍要求参考方块本身可见。 |
| `avoidHazards`、`avoidEntities`、`requireSafeSupport` | 默认检查目标格和邻格危险、角色及可见实体占位、支撑种类。设为 false 可分别取消相应筛选。 |
| `maxResults` | 整次查询返回 1 至 100 个候选，默认 20。 |

每页最多 8 个候选。每项给出目标格 `position`、参考方块 `reference` 的位置、状态与点击面、到格心的距离 `distance` 和评分 `score`。同一目标格只列一个面，按距离由近到远排列，距离越近评分越高。保留原条件并用 `nextCursor` 续查，当前页没有候选也可能还有下一页。遇到未知条件或达到上限时请结合 `complete` 和 `reason` 判断覆盖情况。金块可作参考面。设 `requireSafeSupport: false` 后也可查看岩浆块的参考面，实际放置时须明确指定 `face`。实际放置仍须按指定物品、当前实体和方块状态核验。

### 照明预览

`observe_world.lighting_preview` 从当前脚格由近及远检查水平圆形区域，脚位高度上下各 6 格。水平半径 `radius` 为 3 至 24 的整数，默认 8。`minDistanceBetweenTorches` 设置火把之间的最小直线距离，取正整数，默认 5 格。预览不移动、合成或放置。

每页最多 8 列。每列的 `surfaces` 列出支撑和两格净空已确认的脚位高度 `y`。实测方块光 `blockLight` 为 0 才算暗点，未知时保留 `null`，不使用天光或距光源的远近推算。暗点有可用支撑、角色及可见实体未占位且满足间距时，`selected` 为真。`canPlace` 为 `null` 表示放置条件尚未确认。实际放置还需按当时的世界和角色状态重新核对。

保持原参数并用 `nextCursor` 续查，前页选中的位置也计入间距。`estimatedTorches` 为截至本页选中位置需要的火把总数。列或区域的 `complete` 为假时仍有未检查的部分。估算不代表已经布设，也不表示全部位置已达到所需光照。

### 方块与实体

`observe_world.block`、`observe_world.workstation` 与 `observe_world.redstone` 接受整数方块坐标 `x`、`y`、`z`。角色从当前眼位检查 64 格范围内的视线，保持原位置与朝向。单格结果给出维度、方块状态和可见面。只有实际观测到空气才返回 `minecraft:air`。遮挡、区块未加载、观察范围外和边界外等情况通过 `reason` 区分，`coverage.complete` 为 false。

用 `observe_world.interaction` 检查目标格的几何交互条件。除坐标外可以用 `face` 指定一个面。结果中的 `withinReach` 表示是否在角色当前的触及范围内，`needsTurn` 表示是否需要转向。超距返回 `out_of_reach`。可触及其他面但无法命中指定面时返回 `face_unreachable`。遮挡或未同步时保留未知。查询不转向、不使用物品，也不开窗。

`observe_world.blocks` 以整数坐标 `x`、`y`、`z` 为中心观察一个区域。用 `shape` 指定球体 `sphere`、方形区域 `box` 或圆柱体 `cylinder`。水平半径 `radius` 为 0 至 4 格。方形区域和圆柱体必填上下半径 `verticalRadius`，也为 0 至 4 格。球体使用相同的水平与垂直半径，省略 `verticalRadius`。

```json
{"intent":"blocks","x":8,"y":17,"z":10,"shape":"cylinder","radius":2,"verticalRadius":1,"names":["chest","crafting_table"],"limit":8}
```

`names` 可列出 1 至 16 个不重复的方块 ID，也可以改用 `keyword` 对 ID 的路径部分做子串匹配。无筛选时省略空气。每页 `limit` 为 1 至 16，默认 8。返回 `nextCursor` 时，在原参数中加上 `cursor` 继续。角色、视点或范围发生变化时应重新查询。结果按已观察的范围累计区分找到匹配项 `found`、完整检查后没有匹配项 `not_found` 和暂时无法确定 `inconclusive`。`coverage` 给出完整度、截断和未完成原因。一页为空不能推断整个区域没有目标。

`observe_world.entities` 以本角色眼位为中心，按实体位置查询当前可见的实例。必填 `shape` 和整数 `radius`（1 至 32 格）。球体省略高度，长方体和圆柱体另填 `verticalRadius`（0 至 32 格）。可按 `category`（玩家 `player`、生物 `mob`、载具 `vehicle`、装饰实体 `decoration`、掉落物 `item`、经验球 `experience`）、`species`（种类 ID）和 `name`（可见的纯文字名称）精确筛选。

```json
{"intent":"entities","shape":"sphere","radius":8,"category":"mob","species":"cow","limit":4}
```

结果从近到远列出 `entityRef`、分类、种类、名称和位置。掉落物还给出实际物品 ID `item`。未展示或无法解析的名称为 `null`。分页、匹配状态和完整度与方块观察相同。已确认不符合类别或种类的实体不占匹配名额，仍会遮挡其他实体。无法确认网络类型时保留未知。观察范围、相关实体或视线发生变化后，原游标可能失效。区块未加载、未同步或缺少实体形态时，按 `coverage.reasons` 区分未确认范围。

`vehicle` 包含普通船、运输船和七种矿车。普通矿车、运输矿车、漏斗矿车、动力矿车、TNT 矿车、刷怪笼矿车和命令方块矿车都可按种类查询。矿车中只有普通矿车可供角色乘坐。

1.21.1 的 82 种生物均可写入关注规则。当前能在已同步、姿态受支持且可见时返回其中 78 种的观察事实。史莱姆、岩浆怪与幻翼按已同步的尺寸判断。北极熊和监守者仅支持可判定的普通姿态。蝙蝠、鱿鱼、发光鱿鱼和末影龙仍缺少完整的形态或位置判定。

`observe_world.entity` 使用上一步返回的 `entityRef`，复查同一角色和调用方看到的实例。只有 `observed` 返回实体详情。暂时看不到时为 `not_visible`，无法确认时为 `inconclusive`。原实例已消失、角色重连或引用不属于当前作用域时为 `expired`，应重新查询附近实体。同一位置出现同名实体不会沿用旧引用。

用 `observe_world.workstation` 查看指定格的工作站外观。下例读取角色前方已知位置的设施。

```json
{"intent":"workstation","x":8,"y":18,"z":11}
```

`observation` 含这次单格观察的坐标、方块状态、可见面和覆盖范围。`workstation` 识别工作台、三种炉、营火、切石机、锻造台、酿造台、合成器、铁砧、砂轮、织布机、信标、制图台和附魔台。灵魂营火归入 `campfire`，三种磨损程度的铁砧都归入 `anvil`，具体方块仍见 `observation.block`。其他方块仅给出方块 ID，需要完整属性时使用 `observe_world.block`。设施为 `null` 时，先检查 `observation.reason`。观察成功且未识别到工作站时，此原因也为 `null`。

炉和营火的 `lit` 表示是否点燃，酿造台的 `bottleCount` 为占用的瓶位数，合成器的 `triggered` 和 `crafting` 分别表示已触发与正在合成。不适用或未观察到的字段为 `null`。读取外观不打开窗口。炉火不能确认配方进度，瓶位也不说明瓶中物品。查询已打开的窗口请使用 `inspect_inventory.window`。

红石观察按可见方块分别给出 `powered`、`open`、`lit`、`power`、`locked`、`delay` 和 `mode`。没有对应属性时该字段为 `null`。例如红石线的 `power=0` 表示读到了零强度，灯的亮灭不用于推断强度或供电来源。`not_redstone` 表示该可见方块没有当前支持的红石状态。

`observe_world.route_preview` 和 `navigate.reach` 使用相同的目标坐标。步行与游泳填写脚位，骑行填写坐骑蹄位，乘矿车填写制动轨中心，驾驶木船填写船底中心的水平坐标和顶层水源格高度。地面目标的 `y` 以半格为单位，水路、轨道和骑行目标使用整数格。水平到达半径 `distance` 可设 0.1 至 8 格，默认为 0.2 格。`navigate.reach` 另接受整个操作的 `timeoutMs`，为 2 至 120000 毫秒。

```json
{"intent":"route_preview","x":12.5,"y":17,"z":8.5,"distance":0.2}
```

预览返回按顺序经过的路点 `route`。空数组表示已在目标范围内。`route=null` 时请查看 `reason`，例如 `not_loaded` 表示缺少地形，`budget_exhausted` 表示本次搜索未找到完整路线。路线不改动地形，不消耗材料。`mode` 同时适用于预览和到达。

| `mode` | 通行和到达条件 |
|---|---|
| `walk`（默认） | 地面步行，允许半格高度变化，避开液体和危险地面。 |
| `water` | 终点在水中。可经干地和浅台游到静水浅台或指定水底，也可从下游浅台逆流上溯。 |
| `water_only` | 从水中出发，全程保持水路。水路中断时停止。 |
| `wade` | 可涉过浅水，终点须在干地。 |
| `rail` | 乘坐普通矿车，沿直轨、弯轨或坡轨到指定的平直断电动力轨停稳。 |
| `boat` | 独自坐在普通木船或运输船上，在同层静水中直航、转向或折返。直航遇到整块障碍或占道实体时可尝试绕行。 |
| `horse` | 独自骑普通马、驴、骡、骷髅马或僵尸马，沿平地绕障或跨越起伏地形。服务端同步跳力可用且整段腾越净空可验证时，可规划一次窄障碍跳跃。上坡和下坡可以交替，可在中间平台转一至两次直角。 |
| `camel` | 独自骑上成年装鞍骆驼后，仅沿当前朝向在同一高度直行，最多三格。 |

浅水路线限同一整数脚位高度，水深一格，有连续支撑、足够净空和露出水面的眼位。干地和水中之间的涉水路线只通过已核对流向的静止水源。到达半径覆盖水岸两侧时仍须站稳在指定的一侧。

**逆流上溯**

选择 `water_only` 或 `water`，从下游整块挡墙前的浅台起步，目标选在同层上游的静水浅台。水道沿 X 或 Z 轴，可经连续直角进入上游静水。表层水方块的 `level` 为 0 至 3，水位沿途不降低。停靠时整个脚底都要脱离水流。

中段可以是最深六格的开放水槽。只有表层可以流动，下面须为静止水源和普通整块水底。游过深槽需要普通重力且没有缓降效果。举例来说，角色在 (8.3, 17, 8.5)，水流向西，上游 X 为 12 的水源没有流速，可以使用以下请求。

```json
{"intent":"reach","mode":"water_only","x":12.5,"y":17,"z":8.5,"timeoutMs":20000}
```

直角水道从紧贴下游挡墙的中线出发，终点选上游静水格中心。角色须使用普通水中移动效率。一般转角按两个轴的水流方向判断出路。丁字口前方有完整挡块、两侧都向交点来水时，可以选择任意一侧的静水浅台。除等高汇流外，两条直支流的水源到交点相差一格时也可选路。角色沿目标一侧逆流，另一侧不作为退路。到达水源后，可以直行或再转一个直角，沿直线进入目标浅台。例如从 (8.3, 17, 8.5) 向东游至 (10.5, 17, 8.5)，再向南转弯。

```json
{"intent":"reach","mode":"water_only","x":10.5,"y":17,"z":11.5,"timeoutMs":20000}
```

连续转弯时仍只填写终点。例如从同一起点向东进入 (9.5, 17, 8.5)，向南游一格再向东进入 (10.5, 17, 9.5) 的水源，随后可沿静水浅台向南到达 (10.5, 17, 11.5)。

经过丁字口时，终点也可以在支流水源转弯后的浅台上。例如从 (8.3, 17, 8.5) 向东到交点 (9.5, 17, 8.5)，向北游到 (9.5, 17, 5.5) 的水源后再折向东，终点填 `(11.5, 17, 5.5)`。返程受限于原水道，不能借用另一侧支流。

遇到其他横流、跌水或障碍时会停止上溯。若深槽前方受阻，角色会在原期限内检查剩余水道。确认下游可通行后，角色会沿原水道退回浅台。撤离后原目标仍是未完成。手动停止后水流仍可能把角色推向下游。

沿直线深槽撤回时，角色会降低上浮高度。若浅台旁的深槽已露出下一层水源，横跨台沿时须仍接触浅台上的水并朝挡墙移动才能继续撤回。浅台上的残水可能反向推动角色，确认退水结束或来水恢复后才判定停稳。

**游过深水或潜到水底**

从岸上出发时选 `water`。角色会比较绕陆和游泳的行程，在能站稳的浅台切换。两片深水之间有干地时，两边都要有这样的浅台。若必须全程在水中，选 `water_only` 并从水中出发。

游泳段的水面须开放、静止、等高，沿途水深 1 至 6 格，水底由普通整块支撑。路点的高度按顶层水源格计算，终点填写可站稳的整数脚位。潜水不支持流动水、气泡柱、封顶水道和悬停。

例如水面所在的格子高度为 17，要到三格深的水底，先预览高度为 15 的脚位。

```json
{"intent":"route_preview","mode":"water_only","x":11.5,"y":15,"z":8.5}
```

若从岸上前往同样深度的水底，可以直接请求到达。能在水下呼吸的剩余时间不足时不会从岸上出发。到浅台时若已失去效果，角色会停在浅台。

```json
{"intent":"reach","mode":"water","x":12.5,"y":15,"z":8.5,"timeoutMs":16000}
```

水路请求会区分剩余氧气不足和呼吸效果时长不足。前者需先换气，可在 `get_game_context.survival` 查看 `airSupply`。后者需为下潜和停稳留出足够的效果时长。补足后用新请求发起行程，重放原请求只会返回原操作。

自然下潜要求普通重力且没有缓降效果。终点眼位在水下时，角色须已有足够时长的水下呼吸或潮涌能量。两种效果同时存在时取较长的剩余时间，不能相加。不会预先计入附近潮涌核心可能补充的时长。下潜时间包括角色松开升力后继续上浮所需的回落时间。横渡中失去向下重力时会停止横移，优先在原水柱上浮。执行时还会核对剩余期限和上浮能力。若两种效果都无法覆盖剩余行程，或下潜时间不足，角色会在原期限内尝试上浮。空气不足时先换气，再核对原浅台或目标出口。若两端都在水下，或原出口已阻塞，角色会在同一片水域内寻找可达的浅台。撤离前先核对返程、回落和停稳能否在剩余期限内完成。撤离成功时原目标仍未完成。

横渡时水面航道被新障碍挡住，角色会先停下水平输入。若水柱、惯性、呼吸和剩余期限允许，在同一片水域内尝试一次绕行。水路不通时尝试退回可停稳的浅台。

**乘矿车到站**

先用 `interact_entity.mount` 乘坐空的普通矿车。沿已连接的轨道最多行驶 24 格，允许转弯和上下坡。目标 `y` 为平直制动轨所在格的整数高度。中段动力轨须通电。预览检查轨道、车身和乘客净空、前方占轨情况，不会发车。按实际坐高和身高预留顶部空间。乘客比矿车宽且不超过两格时，须使用同层直轨并留空两侧及起终点外沿。行车时体型变化会停止导航。七种矿车都可能挡住路线。相邻平行轨上有车时，只要车体不会相碰，仍可通行。要在起站按一次发车按钮，可使用以下请求。

```json
{"intent":"reach","mode":"rail","x":13.5,"y":17,"z":10.5,"distance":0.45,"launch":true,"timeoutMs":16000}
```

`launch` 仅用于矿车到达。设为 `true` 时起站须是平直的断电动力轨，后方紧邻的挡块顶面须有可触及的石按钮。省略或设为 `false` 时等待外部供电。已在站内停稳时不会再次发车。

`sentToServer` 表示本次是否发出了按钮信号。写入未确认时返回 `unknown`，不填报发送或到站结果。请先核对车站和车辆再决定是否发车。`position` 取自服务端矿车坐标。矿车在目标轨道格内满足水平容差并停稳后才会报告 `arrived=true`。停止导航会结束监测，车辆仍可能继续行驶。到站后可用 `interact_entity.dismount` 下车。

**驾驶普通木船或运输船**

先用 `interact_entity.mount` 登船。角色须独自坐在普通木船或运输船的驾驶席，船身停稳。运输船和竹运输筏也用 `mode:"boat"`。指定船底中心作为目标，驾驶席会随船头转动，角色位置和船底中心可以不同。目标水平距离不超过 12 格。目标在船后方时，船会先向前滑行并转向。正后方会先检查左转，空间不足时再检查右转。选择同层开阔静水，给船舷、乘客和转向后的滑行留出空间。预览会核对水流、净空和停靠位置。航线显示预计经过的水面位置，最后一点是允许半径内的预计停点。目标半径较大时，直航就可能到达，不必驶到圆心。

船头朝向目标时，如果航道被普通整块或实体挡住，预览会检查能否从两侧绕过再转回目标。移动中的生物或船只按服务器位置、当前身体和插值经过的范围留出空间。船体有惯性，靠近障碍时可能来不及转开。若两侧都不通，请选择较近的停靠点。原船已有实际位移、仍在直航时，若前方新增整块障碍或占道实体，角色会沿原船速尝试一次改道。已经转向、预计停点被占，或惯性和剩余时间不允许绕行时，角色停止推进。

```json
{"intent":"route_preview","mode":"boat","x":8.5,"y":17,"z":10.5,"distance":0.3}
```

```json
{"intent":"reach","mode":"boat","x":8.5,"y":17,"z":10.5,"distance":0.3,"timeoutMs":15000}
```

这里的 `y=17` 表示水源格高度。结果 `position` 使用服务端船底坐标，因此高度可以带小数。`sentToServer` 表示发出了驾驶包，只有收到末次位移后的原船位置，确认船已到达目标并停稳，才报告 `arrived=true`。部分写入、换座、被校正或中断时，先查询本次操作和当前船位。停止驾驶不会自动下船。木船暂不支持在流动水中驾驶或搭载其他乘客。

**骑普通马、驴、骡、骷髅马或僵尸马**

先用 `interact_entity.mount` 选定坐骑。五种坐骑都使用 `mode:"horse"`。坐骑须停稳，移速已同步。按蹄位中心填写目标，路程最多 12 格。可沿石头、泥土、草方块、圆石和木板等连续的平整地面骑行。沿途为坐骑和骑手留出三格高的通道，地面的草和蕨可以通过。冰面、减速地面、半砖和缺少支撑处不能通行。

每一级都沿 X 或 Z 轴正对台沿。每级高一格，直行和转弯路线都可以交替升降。坐骑可在中间平台停稳后转一至两次直角，包括折回到与起点同排的高台或低台。每段直道至少跨过一级，坐骑必须能在转角完整落脚。到达半径按两条水平轴合成的距离核对。中间台面沿行进方向至少要有两格深，两侧都要容得下整个马身。上下两层和经过台沿时都要给坐骑和骑手留足空间。上行会自动迈步，下行会沿原速度滑出并落到下层。预览显示台沿与落地处的蹄位。多级路线会在中间台面滑停，确认余程和停稳时间充足才进入下一级。服务端同步 `generic.jump_strength` 可用时，才会考虑一次单次满蓄力跳跃；计划前核对起点、落点支撑以及马身和骑手完整腾越弧线的净空，低顶或支撑不足时不发送起跳动作。跳跃同样受余程与停稳预算约束。即使起点已经在水平到达半径内，也要在目标高度停稳才算抵达。

例如，起点蹄位为 (8.5, 17, 10.5)，沿负 Z 轴上一级，在 (8.5, 18, 7.5) 附近停稳后转向正 X 轴再上一级。只需要填写终点。

```json
{"intent":"reach","mode":"horse","x":11.5,"y":19,"z":7.5,"distance":0.2,"timeoutMs":15000}
```

如果坡道先向北、再向东、最后向南回到同排的高台，终点可填 `(11.5, 20, 10.5)`。预览会保留起点和两个转角的预计蹄位。

如果第一段仍向北上一级，向东转弯后改为下一级，终点改填 `(11.5, 17, 7.5)`。起终点同高时，预览仍显示经过的高台或沟底。沿同一条直线也可以先上两级再下一级，或先下后上。每段台面或沟底沿行进方向至少要有两格，供坐骑在两条台沿之间完整落脚并滑停。预览会给出起点和中间停点。

同层直线遇到整块障碍或地面缺口时，角色会尝试从两侧有支撑的地面绕行。可以直穿也可以绕行时，优先选预计耗时短的路线。预览会计入转向、前进、倒退与松键后的滑行。坐骑在转角滑停后才换方向，途中受阻时请先核对原坐骑位置。

```json
{"intent":"route_preview","mode":"horse","x":8.5,"y":17,"z":13.5,"distance":0.2}
```

```json
{"intent":"reach","mode":"horse","x":8.5,"y":17,"z":13.5,"distance":0.2,"timeoutMs":15000}
```

`position` 是原坐骑的服务端坐标。只有原坐骑在目标内停稳才返回 `arrived=true`。停止移动保留乘坐状态。鞍具、移速或乘坐发生变化后，先核对原操作和当前位置。

**骑骆驼**

先独自骑上成年且装鞍的骆驼。骆驼不要求驯服，当前只接受稳定站姿、没有其他乘客、服务端移速为原版的 `0.09` 且当前速度为零的状态。路线必须同高、沿骆驼和骑手当前朝向直行，最多三格。已在到达半径内时沿用原地到达语义，不会为适配朝向而驾驶。沿途需要连续支撑和四格净空。暂不支持转向、绕障、上下台阶、冲刺或跳跃。

```json
{"intent":"reach","mode":"camel","x":8.5,"y":17,"z":13.5,"distance":0.2,"timeoutMs":15000}
```

**步行到达**

```json
{"intent":"reach","x":12.5,"y":17,"z":8.5,"distance":0.2,"timeoutMs":10000}
```

受理后通过 `inspect_operations.status` 查询。步行和游泳会在执行时重新规划，按物理帧复核下一段。普通步行在 1500 毫秒内检查 0.25 格位移，接近同高目标时切换到微调，在 2000 毫秒内检查 0.05 格位移。单帧输入不超过 50 毫秒、控制配置和父期限的剩余时间。位置样本超过 150 毫秒即失效。停稳后需连续两个有效着地帧的物理脚位和已写出脚位都满足目标，才报告 `arrived=true`。`position` 给出最后核实的脚位，`sentToServer` 说明本次步行是否写出了移动。中途停止或写入不确定时先查看角色位置。

## 持续跟随

用 `navigate.pearl` 消耗一颗已有的普通末影珍珠，在当前维度内传送。例如从脚位 (8.5, 17, 8.5) 前往附近的平地。

```json
{"intent":"pearl","x":8.5,"y":17,"z":12.5,"distance":2,"minHealth":6,"timeoutMs":5000}
```

目标脚位距角色 2 至 50 格，`y` 为整数。角色需要在生存模式平稳站立。按可能扣除 5 点生命计算，`minHealth` 指定传送后至少保留的生命值，范围 1 至 20，默认为 1。使用前检查冷却、已同步的通行空间、已知实体、边界和落点周围的完整干燥地面。无法确认通行条件时，请更换目标或靠近后重查。

可用 `hand` 指定主手或副手、`from` 指定 9 至 45 的来源槽。未指定时优先使用手边物品。`distance` 表示实际传送位置与目标脚位的三维距离上限，默认为 1.75 格。查询原操作时，`sentToServer` 表示珍珠使用包的写出，`message` 给出消耗、落点偏差和恢复异常，`position` 保留这次传送实际位置。`arrived` 表示是否在允许范围内。传送可能造成生命值变化，落点偏离或回包未确认时不会自动使用第二颗。

`navigate.portal` 使用已建好的下界传送门在主世界和下界之间通行。可用 `x`、`y`、`z` 指定门内可站立的底格。全部省略时，在角色脚位同一高度的 4 格半径内选择最近的下界传送门。可用 `dimension` 指定 `minecraft:overworld` 或 `minecraft:the_nether`，用 `fixedPosition: true` 要求已站在门内。普通步行不会主动穿过传送门。

```json
{"intent":"portal","x":8,"y":17,"z":11,"dimension":"minecraft:the_nether","timeoutMs":30000}
```

角色步行进入指定门格。换维度时撤销原世界的控制与排队操作，在原期限内等待新角色位置同步。只有实际抵达对应维度且已回复出口位置校正，`arrived` 才为真。此时 `position` 来自服务端的出口坐标，消息给出实际维度。`sentToServer` 表示是否发送过本次接近移动。传送未确认时先核对当前维度、脚位和原操作，再决定是否重试。

`navigate.follow` 接受当前角色观察到的 `entityRef`，也可以用 `nearest` 指定要寻找的实体种类。二选一。使用 `nearest` 时还可用 `name` 指定可见名称。按最近种类选择时，角色在开始执行时按脚位距离选取可见目标，随后只跟随这一实例。跟随支持可见的生物、玩家和载具，移动方式沿用上面的地面步行。

```json
{"intent":"follow","nearest":"cow","distance":3,"range":16,"holdMs":2500,"timeoutMs":15000}
```

- `distance` 是两者脚位之间的最大保持距离，1 至 8 格，默认 3 格。进入距离后松开移动控制，目标移远时重新选择能站稳的脚位。
- `range` 是初选和持续跟踪的范围，1 至 32 格的整数，默认 32 格，须覆盖 `distance`。失去视线、超出范围、切换维度或目标引用失效时停止跟随。不会转向同名的另一只生物。
- `holdMs` 是在距离内连续站稳所需的毫秒数，须短于整次操作的期限。离开范围或中断采样后重新计时。省略时保持运行，直到主动停止、目标丢失、发生异常或到期。开始跟随仅返回操作引用，达到连续保持条件才有 `arrived=true`。没有发送移动输入也可以在原地达成保持条件。

## 逃离与巡逻

- `navigate.flee` 指定 `entityRefs`（1 至 16 个不同的实体引用）或 `species`（一种实体 ID）。目标须为可见生物、玩家或载具。选取范围和逃离距离都按脚位计算，遮挡按眼位判断。按种类选取时，范围内新出现的同类也会纳入，累计超过 16 个时停止。失去任一已选目标的可见位置，不能据此认定距离足够。
- `range` 是选取范围，1 至 32 格的整数，默认 32。`distance` 是角色脚位与所有目标之间要求达到的最小空间距离，默认 16，至少 1 格且不超过 `range`。达到距离并站稳才完成。开始时已符合条件可以原地完成。
- `navigate.patrol` 在以 `centerX`、`centerY`、`centerZ` 为中心的球形区域内步行，三个分量须完整填写。省略整个中心时取开始执行时的脚位。高度以半格为单位。`radius` 取 2 至 32 格的整数，默认 10。起点、路线与松键后的预计落点都要在区域内。
- 巡逻路标在中心高度，沿东、西、南、北各取半径的一半，向内对齐格心，形成矩形的四角。`route` 默认 `clockwise`（顺时针），也可选 `counterclockwise`（逆时针）。先到西北角，走完四段回到西北角计一圈。`laps` 可指定 1 至 64 圈，省略时持续到主动停止、受阻或到期。

```json
{"intent":"flee","species":"cow","range":12,"distance":6,"timeoutMs":15000}
```

```json
{"intent":"patrol","radius":4,"route":"counterclockwise","laps":2,"timeoutMs":24000}
```

四种导航目标 `reach`、`follow`、`flee`、`patrol` 都接受可选的 `replaceOperationRef`，仅可指定本角色正在运行的跟随、逃离或巡逻。在 `inspect_operations.list` 中，只有包含当前可替换行为的那一页提供 `replaceableRef`。省略替换参数时正常排队。引用错误、队列已满或新请求未获接纳时不会主动停止原行为。指定替换后，原行为停止并释放控制，先前排队的其他操作保留次序。新请求从受理时起计时，收尾和排队都计入时限。若原行为的移动效果未确认，新导航不启动。

```json
{"intent":"reach","x":8.5,"y":17,"z":11.5,"replaceOperationRef":"正在跟随的操作引用","timeoutMs":12000}
```

新旧引用分别查询。重放相同请求时仍返回新请求首次受理的引用，不能借此替换此后开始的其他行为。

三种持续导航都使用整次操作的 `timeoutMs`。`control_operations.stop_behavior` 只停止本角色正在运行的持续行为。可传 `operationRef` 定向停止，其他操作和排队中的操作不受影响。查看终态使用 `inspect_operations.status`，取消排队项使用 `control_operations.cancel`。

## 角色运动

- `control_motion.orient` 接受角度 `yaw`、`pitch` 或世界坐标 `x`、`y`、`z`。坐标转向从当前眼位计算。当前视角已满足目标时可以直接完成，`sentToServer` 为 false。
- `control_motion.input` 接受有界的 `durationMs`、方向、跳跃、疾跑、潜行及可选视角。默认上限为 250 毫秒。结果包括消耗本次输入的帧数、起止位置、位移、姿态、送达与松键状态。
- `control_motion.jump` 进入角色队列并返回操作引用。终态区分起跳、峰值与落地，低顶阻挡可返回 `unmet`。通过 `inspect_operations.status` 读取终态。
- `control_operations.stop_motion` 停止该角色正在执行的移动输入、跳跃、步行导航或开窗前的接近动作，并取消其排队中的移动操作。运行项的最终状态可通过返回的引用查询。

普通移动没有逐包位置 ACK。`sentToServer` 表示连接已接受写入，服务器后续仍可校正位置。运动结果分别报告本地物理观察与实际发送。

## 快捷栏与重生

`manage_inventory.hotbar` 接受 `hotbarIndex`（0 至 8）和可选 `timeoutMs`。Web 显示为第 1 至第 9 格。通过操作引用查询 `requestedHotbarSlot`、`selectedHotbarSlot`、`sentToServer` 和 `serverCorrectionSlot`。选槽包写出后会更新本地选择。`serverCorrectionSlot` 为 `null` 表示尚未收到服务端纠正。已知槽位与目标相同时，操作完成且不重复写包。写入结果未知时，当前选择及主手保持未知，其他已观察的背包槽位仍可查询。

角色等待重生时，调用 `control_session.respawn` 会立即返回受理结果。同一次死亡的重复请求只写出一个重生包。健康角色返回 `not_applicable`。使用 `get_game_context.connection` 查看重新同步的就绪状态，使用 `get_game_context.survival` 查询生命值。

## 穿戴与卸装

`manage_inventory.equip` 至少提供精确来源槽 `from`（9 至 44）或物品名 `item`。可用 `equipmentSlot` 指定 `main`、`off`、`head`、`torso`、`legs`、`feet`。同名物品组件不同时，使用 `from` 选定具体物品。护甲槽只穿一件，替换前须能妥善安置原装备。

`manage_inventory.unequip` 需要 `equipmentSlot`，可用 `to` 锁定玩家背包或快捷栏里的目标槽。不指定 `to` 时可在多个槽中分配容量，`movedCount` 只累计已确认的数量。穿戴和卸装均进入角色队列，终态报告实际槽位、数量和原装备去向。

## 持续使用望远镜和盾牌

在生存模式下调用 `use_item.sustain`，指定 `item` 为 `spyglass` 或 `shield`，也可以使用带 `minecraft:` 前缀的名称。角色按需选择快捷栏或临时换装。需要空光标并关闭外部窗口。带食物等额外使用行为的组件会被拒绝。

也可调用排队动作 `use_item.defend` 举盾，默认持续 1000 毫秒。该意图固定使用已有盾牌，省略 `item`，其余参数和停止方式与持续使用相同。盾牌冷却中不会开始举盾。回执确认角色使用盾牌的起止状态和持续时间，格挡效果需要独立的服务端事实。

```json
{"intent":"sustain","item":"spyglass","hand":"main","from":9,"durationMs":1500,"timeoutMs":5000}
```

- `hand` 可选 `main` 或 `off`。省略时优先使用手里的目标物品。`from` 指定背包或手中来源槽 9 至 45。`currentHand=true` 只检查已拿在手里的目标物品，可指定哪只手，但不能再指定来源槽。
- `durationMs` 为 1 至 119999 毫秒，必须短于本次期限。收到角色开始使用的状态后才计时。排队、换装、持续使用、停止与还原共用父期限。省略时等待主动停止、服务端结束或到期。
- 用 `control_operations.release_item` 停止当前使用，可带 `operationRef` 和 `hand`。停止请求被接纳后，用 `inspect_operations.status` 查询原操作。提前停止有时长目标的请求会保留实际进度。

`sentToServer` 表示开始包是否写出，`started` 和 `released` 分别表示已观察到角色举起和放下所选物品。未确认时保留 `null`，不会自动补发。`waitedMs` 记录已观察到的使用时间。`handStatus` 区分未换装、已恢复、仍有变化或未确认。要求指定时长时，须达到时长、确认结束且没有未恢复的换装，才算完成。

## 进食

`use_item.eat` 进入所选角色的动作队列。生存模式下，角色从自己的背包、快捷栏和副手选择已有食物，默认吃一份。缺少指定食物时会返回原因，不会开始采集或烹饪。请求用主手吃一个面包时，向 `use_item` 传入以下参数。

```json
{"intent":"eat","item":"bread","hand":"main","count":1}
```

也可按目标饥饿值进食。以下请求限定从副手取用具有指定营养值和饱和度的面包，饥饿值达到 18 或以上就停。

```json
{"intent":"eat","item":"minecraft:bread","components":{"minecraft:food":{"nutrition":5,"saturation":6}},"from":45,"hand":"off","targetFood":18,"timeoutMs":10000}
```

| 可选参数 | 含义 |
| --- | --- |
| `item` | 食物资源名，可省略 `minecraft:`。 |
| `components` | 用非空对象指定组件。每个键是完整资源名，值要与物品实际生效的该组件完整匹配。未指定的其他组件不参与筛选。支持的字段和结构见[进食参数](../src/contracts/eating.js)。 |
| `from` | 来源槽编号。9 至 35 为背包，36 至 44 为快捷栏，45 为副手。受理时锁定原槽物品及其有效组件，排队期间换成其他物品会停止。 |
| `hand` | 使用 `main` 主手或 `off` 副手。可以从副手取食物后用主手吃。省略时可改用另一只有条件装备的手。 |
| `count` | 要吃的份数，取 1 至 99 的整数。与 `targetFood` 只能指定一项。 |
| `targetFood` | 要达到的饥饿值，取 1 至 20 的整数。 |
| `allowWhenFull` | 默认为 `false`。设为 `true` 时须指定一种金苹果，`count` 留空或填 1，不设 `targetFood`。 |
| `timeoutMs` | 整个操作的期限，范围为 2 至 120000 毫秒。省略时使用配置中的动作期限上限。 |

进食时需要关闭容器并清空光标。按名称选择多份食物时，优先选择同一组有效组件下数量足够的食物。可跨槽取用，但同名食物不混用不同组件的变体。角色会自动准备食物，原装备和槽位仍可核对且期限允许时会还原装备。可通过 `get_game_context.survival` 查看饥饿值。尚未收到服务器的健康数据时无法判断是否需要进食。

当前支持能按营养值确认饥饿变化的普通食物。饥饿值已满时不使用面包。普通进食需要确认饥饿提升。带状态效果、会转换容器或触发传送的食物（如紫颂果）不走普通进食流程。

明确指定 `golden_apple` 或 `enchanted_golden_apple` 且饥饿值未满时，可吃带有原版食物组件的金苹果。自动选食不会选它。若已存在任一同类效果，角色会在使用前停止。普通金苹果需要新获得再生和伤害吸收，附魔金苹果还需要抗性提升和防火。结果中的 `effectsConfirmed` 表示已收到本人本次完成使用的事件，并逐项核对了新增效果的等级与时长。仅确认库存扣减和饥饿变化时保留这些事实，先检查角色状态再决定后续操作。

如果希望在饥饿已满时吃一份金苹果以取得效果，可显式允许饱食使用。

```json
{"intent":"eat","item":"golden_apple","allowWhenFull":true}
```

饥饿已满时，角色须收到本人完成使用的事件，核实原手与同组件库存净减一份，并逐项核实全部新增效果。此时没有饥饿提升，`foodConfirmed` 为 `false`。没有新的健康包时，`foodAfter` 保持 `null`。同批回包中物品转移到另一槽、实际饥饿值下降或只收到部分效果时，不计为已完成一份。饥饿值未满时，仍须确认饥饿变化。

明确指定 `mushroom_stew`、`rabbit_stew` 或 `beetroot_soup` 时，角色可食用会留下一只普通空碗的单件汤。每份检查原手从汤变成碗、同组件汤净减一份、空碗净增一个以及饥饿值变化。移入手中的汤用完后，尽量将空碗放回取汤槽并还原装备。不能按请求恢复原有碗堆时，不开始进食。结果中的 `bowlCount` 只计已确认的空碗。当下一份是否消耗仍未知时，先前确认的碗数仍会保留。

用 `inspect_operations.status` 查询原操作。`sentToServer=true` 表示已确认写出进食请求。若该字段为 `false`，但消耗仍未知或已观察到库存扣减、饥饿值变化，写出状态仍需核对。`item`、`hand` 表示最后选定的食物和使用的手。未锁定食物或手时，各份可能不同。`confirmedCount` 和 `consumedCount` 统计整个操作。`foodBefore`、`foodAfter` 给出饥饿值。每份都需要确认原槽和同组件库存总数各减少一份。饥饿值未满时，服务器新报告的饥饿值还要符合有效营养值和上限 20。例如普通面包从 18 点恢复到 20 点。

`confirmedCount` 只累计该种食物所需变化均已确认的份数。`consumedCount` 报告库存消耗，无法确定时为 `null`。最后一份的库存扣减和饥饿变化分别见 `inventoryConfirmed`、`foodConfirmed`。失败时查看 `reason` 和 `message`。排队中用 `control_operations.cancel` 取消，执行中用 `control_operations.interrupt` 中断。若结果为 `unknown`，先核对原操作、背包和饥饿值，不自动重发。

执行中也可用 `control_operations.release_item` 停止正在使用的食物。可选 `operationRef` 和 `hand` 限定原操作及使用的手。只有对应进食仍持有使用资格时才请求释放。控制请求被接纳后应查询原操作核对消耗，不能据此认定没有吃掉食物。

## 方块处理

`operate_block.treat` 用一件已有物品处理一个方块。`use_item.use` 共用这条路径，也可只指定物品和目标，按物品选择处理方式。两者都是排队动作。

| operation | 适用物品与目标 |
| --- | --- |
| `till` | 用锄将泥土、草方块或土径变成耕地，砂土或缠根泥土变成泥土。 |
| `path` | 用锹将草方块、泥土、砂土、灰化土、菌丝或缠根泥土变成土径。 |
| `fertilize` | 对小麦、胡萝卜、马铃薯或甜菜施用一份骨粉，核对作物年龄与是否成熟。 |
| `insert` | 把一颗普通末影之眼嵌入空的末地传送门框，要求原框朝向不变，`eye` 从 `false` 变为 `true`。 |
| `light` | 用打火石点燃已有的未点亮营火、灵魂营火或蜡烛。含水、已点亮、普通方块与空气均拒绝。 |

必填整数坐标 `x`、`y`、`z`。可以指定 `item`、`from`（9 至 45）、`hand`、`face`、`expectedState`，以及角色和期限。默认按需接近可见目标并备好物品，`fixedPosition: true` 固定站位。不会为开垦或修路自动清障。例如用副手中的石锹修路时，可向 `use_item` 传入以下参数。

```json
{"intent":"use","item":"stone_shovel","from":45,"hand":"off","x":8,"y":16,"z":10}
```

`sentToServer`、`beforeBlock`、`afterBlock`、`changed` 和 `mature` 区分发送、目标前后状态与作物成熟。分别通过 `consumedCount`、`durabilityUsed`、`broken` 核对实际件数、工具损耗和破损，`handStatus` 表示暂换装备的恢复情况。未知读数为 `null`。嵌眼还须确认原手和同组件库存都减少一件，目标不符时不会改为抛出末影之眼。点燃须核对原设施的朝向与信号状态或蜡烛根数，另行核对工具损耗。桶装流体和抛出末影之眼仍待接入。

## 睡眠与重生点

`operate_block.sleep` 和 `operate_block.spawn_point` 进入玩家动作队列，通过 `inspect_operations.status` 查询。填写完整的整数坐标 `x`、`y`、`z` 可指定床头、床尾或锚。省略坐标时，按距离从当前脚格周围的可见设施中选择。搜索半径 `radius` 为 1 至 16 格，默认 8 格，与坐标互斥。默认可步行接近，`fixedPosition: true` 时保持站位。接近与交互用同一个 `timeoutMs` 期限。

- 睡眠默认 `goal: "sleep"`，在夜间使用已有空床。角色的睡眠姿态和睡眠位置与床头一致才确认入睡。选择 `goal: "day"` 还要等到服务端下发新的白天时刻并确认离床。中断等待不会自动起床。临时床的部署与回收尚待接入。
- 重生点默认 `goal: "set"`，白天使用允许睡眠的床，或在允许使用重生锚的维度选择已有能量的锚。设点以本次命中和服务端的个人设点通知确认。设置重生点不会让角色重生。
- `goal: "charge"` 使用一件萤石给锚充一格。角色从已有物品备料，核对原槽、相同组件的物品总数和锚的能量变化。充能不会自动再做设点。

`approach` 记录接近情况，`position` 为实际选择或指定的交互格。结果分别给出 `sentToServer`、`slept`、`daylight`、`awake`、`spawnSet`、`chargesBefore`、`chargesAfter` 和 `consumedCount`。未取得的读数为 `null`。设置重生点与充能均须先核实维度能力。

## 鱼竿与钓鱼

角色站稳后使用已有的普通鱼竿。支持有耐久损耗的鱼竿，不支持带附魔或额外行为的鱼竿。先关闭容器并收回光标物品。

- `use_item.cast` 把浮漂抛入水面。可以用 `x`、`y`、`z` 指定水平距离 3 至 8 格的静水表层方块，也可全部省略，在当前站位自动选点。检查水面、视线、抛竿路径和附近实体。落点确认后浮漂可随水漂移。
- `use_item.reel` 收回本角色之前抛出的原漂。可以限定 `hand`。没有可确认的原漂时不会尝试使用鱼竿。
- `collect_resources.fish` 完成选点、抛竿、等待咬钩、收竿、核实拾取和还装。先在背包或快捷栏留出空槽。可用 `item` 限定目标，如 `cod`。目标入包件数 `count` 和抛竿上限 `maxCasts` 均为 1 至 64，默认目标 1 件，次数上限默认等于目标件数。筛选只影响目标计数，其他鱼获照常保留。

抛竿和完整钓鱼支持 `hand`（`main` 或 `off`）、`from`（9 至 45）和 `currentHand`。只用现有手持时不另选来源槽。单独抛竿将鱼竿留在手中，收回原漂后尝试归还临时装备。三项都先返回操作引用。排队、换装、等待与收取共用 `timeoutMs`。等待中可用 `control_operations.release_item` 对原操作提前收竿。

抛竿和收竿回执分别给出本次 `sentToServer`、原漂的 `started` 和 `released`、使用的手及 `handStatus`。仅收竿不判断鱼获。完整钓鱼返回 `unit: "fish"`，`message` 分别列出已确认的抛竿、咬钩和收竿次数。`confirmedCount` 只计满足筛选且实际入包的件数，`storedCount` 包括本次其他已核实的鱼获。入包未确认时总数可为 `null`，请先查原操作和背包。

## 拾取掉落物与经验

`collect_resources.items` 和 `collect_resources.experience` 进入角色队列，返回操作引用。两者都从开始执行时的脚位选取可见的掉落目标。用 `radius` 限定 1 至 16 格的球形范围，默认 8 格。可提供本角色的 `entityRef` 锁定实例，或填写 `roleRef`、`timeoutMs`。默认可以走近，`fixedPosition: true` 时只等原地拾取。目标 `count` 默认为 1。

- `items` 按物品件数 `unit: "items"` 或掉落堆数 `unit: "stacks"` 计量。默认按件。可填写物品 ID `item`，用 `likeSlot` 绑定槽 9 至 45 中样本的有效组件。
- `experience` 按吸收次数 `unit: "orbs"`、净增经验点 `unit: "points"` 或净增等级 `unit: "levels"` 计量。默认按吸收次数。

例如，走近拾取至少三件泥土可以调用 `collect_resources` 并传入以下参数。

```json
{"intent":"items","item":"minecraft:dirt","count":3,"radius":6}
```

靠近后游戏可能同时拾取多堆或吸收多个经验球。指定 `strictQuantity: true` 时操作提前停止，不会丢弃多余物品。回执的 `sentToServer` 只表示是否实际发送了接近目标的移动。拾取由服务端处理。

`confirmedCount` 表示服务端通知本人拾取的目标堆数或经验球吸收次数。`storedCount` 表示能归因于这些目标的入包件数或净增经验点。`extraCount` 和 `remainingCount` 按 `unit` 分别计算超量与缺口。`finalCount` 用于批量采集和食物获取，这里为 `null`。经验回执还会给出等级 `levelBefore`、`levelAfter`，本级内的经验点 `xpBefore`、`xpAfter` 和修复的耐久值 `repairedCount`。无法核实的值为 `null`。经验修补可能消耗经验球，只有吸收通知不能证明净增点数。

## 批量采集

用 `collect_resources.gather` 指定要取得的 `item` 和允许挖掘的 `blocks`。操作按顺序锁定可见来源、接近、取用工具、挖掘并拾取，在同一个 `timeoutMs` 内逐格处理。可用 `roleRef` 指定角色。

下面的请求允许最多挖两格泥土或草方块，目标是把泥土库存补到四件。已有三件时，只需再取得一件。

```json
{"intent":"gather","item":"dirt","blocks":["dirt","grass_block"],"targetCount":4,"maxBlocks":2,"x":8,"y":17,"z":10,"radius":1}
```

- `count` 表示本次至少净增的件数，默认为 1。设置 `targetCount` 后以最终库存为准，两项互斥。按玩家槽 9 至 45 统计。已有足够库存时不挖掘。
- `maxBlocks` 单独限制本批挖掘格数，范围为 1 至 32，默认 32。允许列表可含 1 至 16 种方块。只采集可见、能安全移除且能按普通掉落取得目标物品的方块。同一格最多挖一次。
- 球形区域以起始脚位所在格为中心，默认半径 4 格。也可同时指定 `x`、`y`、`z`，此时默认只采指定格。两种情况下都可用 `radius` 指定 0 至 4 格。选择时先按与中心的距离，再按 Y、Z、X 排序。`fixedPosition` 为真时不走近。`strictQuantity` 为真时在行动前停止，因为自然拾取不能保证精确数量。
- 可指定 `tool` 和 `toolSlot`，或让角色按实际工具组件和服务端标签选择。指定的槽号范围为 9 至 45。借用工具后核对耐久与原手，不能确认归还时停止采集。可用 `likeSlot` 锁定物品的有效组件，排队期间更换样本不会改选。
- 当前处理单格、固定一件的普通掉落，例如泥土、草方块掉泥土、石头掉圆石。需要特定工具的方块先核对掉落资格。容器、概率掉落和附魔改变产物的情形不按普通掉落处理。

操作详情中，`unit` 为 `gain` 或 `stock`。`confirmedCount` 是已确认移除的格数，`storedCount` 是本人从对应新掉落实际取得的件数，`finalCount` 是核实后的库存。`remainingCount` 表示还差几件，`extraCount` 只计算本次多得的部分。`sentToServer` 表示实际发送了接近、工具操作或挖掘动作。未取得掉落时保留移除事实并停止，未知所得为 `null`。重复使用同一请求键可查回原操作。

## 获取食物

`collect_resources.food` 需要普通食物 `item`。可按净增量 `count`、最终库存 `targetCount` 或饥饿目标 `targetFood` 三选一，默认净增一件。只有指定饥饿目标时才会进食。各步共用角色、操作引用和 `timeoutMs`，重复请求沿用原操作。

`sources` 列出允许的来源，默认允许 `inventory` 和 `drops`。按以下顺序使用来源，跳过未获准的阶段。

1. `inventory` 允许使用已有份额进食。只用库存时，指定饥饿目标或库存目标。库存目标始终包含原有的匹配物品，目标已满足时不会取材。
2. `drops` 只拾取可见且有效组件匹配的掉落物。可指定 `entityRef` 和 1 至 16 格的 `radius`。没有明确允许制作时不制作。指定单个实体且仍有缺口时不改选其他来源。
3. `craft` 允许使用已有小麦制作普通面包。按仍缺少的件数计算批次，每批消耗三个小麦。可填工作台坐标 `x`、`y`、`z`，`maxBatches` 为 1 至 32，默认 32。核对服务端配方、成品入包和关窗结果后才能进食。

例如，允许用存粮和工作台面包将饥饿值补到 16，最多再做两批。

```json
{"intent":"food","item":"bread","targetFood":16,"sources":["inventory","craft"],"maxBatches":2}
```

默认匹配该物品的普通原型。可用玩家槽 9 至 45 的 `likeSlot` 指定有效组件样本。`hand` 只用于进食。`fixedPosition` 为真时不走近。需要拾取且 `strictQuantity` 为真时提前停止。未授权使用库存时，只花费本次取得的份额。要求额外效果、容器转换或传送的食物不按普通食物处理。

操作详情的 `unit` 为 `food`、`reserve` 或 `hunger`。依次查看制作件数 `craftedCount`、新增入包件数 `storedCount`、已确认吃完的份数 `confirmedCount`、消耗 `consumedCount` 及最终库存 `finalCount`。饥饿目标另给出获取前后的 `foodBefore`、`foodAfter`。`remainingCount` 与 `extraCount` 用目标的计量单位表达缺口和超量。进食期间可用 `control_operations.release_item` 定向释放原手。已入包、未确认消耗时保留已知所得，待确定的数值为 `null`。

## 单次攻击与持续近战

`combat.attack` 只尝试一次攻击。`combat.fight` 持续攻击选中的同一生物。两者均返回操作引用，使用 `inspect_operations.status` 查询结果。

```json
{"intent":"attack","nearest":"zombie","radius":6,"weapon":"iron_sword","from":9}
```

```json
{"intent":"fight","entityRef":"观察返回的实体引用","count":2,"fixedPosition":true,"timeoutMs":10000}
```

- 填写本角色的 `entityRef` 或 `nearest`，二选一。可选种类为 `zombie`、`husk`、`drowned`、`skeleton`、`stray`、`wither_skeleton`、`creeper`、`spider`、`cave_spider`、`cow`、`sheep` 和 `pig`。最近目标同距时需指定引用。目标失效后不切换到另一只生物。
- `radius` 为开始执行时角色脚位周围 1 至 16 格的搜索与追击范围，默认 8。角色可步行接近目标。指定 `fixedPosition:true` 后只在原地转向和攻击。目标姿态、眼位、遮挡和近战距离在出手时复核。幼年僵尸类、正在搭乘或载有乘客的生物不在当前范围内。
- 只用主手，`hand` 可省略或填 `main`。`weapon` 可指定 `empty_hand`，也可填普通木、石、铁、金、钻石或下界合金剑和斧的物品 ID。省略时自动选择，必要时使用空手。附近有其他生物可能被剑横扫时，不会用剑出手。
- `from` 可将武器来源限定为背包槽 9 至 45。`currentHand:true` 只用现有主手。指定空手或只用当前手持时须省略 `from`。武器使用普通属性和磨损规则，支持已有耐久损耗，不选用附魔武器。武器损坏后停止，不自动换用下一件。
- `fight` 可指定出手上限 `count`（1 至 64），或指定原目标应损失的生命点数 `targetDamage`（1 至 2048）。两项都留空时，持续攻击直到确认本角色击败原目标或操作停止。整次接近、换装、冷却和出手共用 `timeoutMs`。可用 `control_operations.stop_behavior` 按操作引用停止当前角色的持续战斗。

`attackCount` 统计确认发出的攻击，`hitCount` 统计服务端确认由本角色直接命中的次数。`damage` 按每击前后可归因的生命值净减少量累计，末击最多计入剩余生命。缺少读数或其他来源同时造成伤害时，无法确定的数值保留为 `null`。`dead` 表示观察到的死亡状态，`defeated` 表示是否确认由本角色击败。目标消失本身不能证明死亡。`durabilityUsed` 为已确认的耐久损耗，`handStatus` 表示换装和恢复情况。腾空主手前若没有收到原选槽，归还已核实的暂存物品后保留本次选槽，`handStatus` 为 `unknown`。出手后效果未决时停止并查询原操作，不再次出手。

## 弓、弩和三叉戟

以下四个 `combat` 意图都先返回操作引用。使用 `inspect_operations.status` 查看阶段结果。

| 意图 | 武器和目标 | 完成条件 |
| --- | --- | --- |
| `load` | 普通弩，无射击目标 | 弩内有一支普通箭。已装好时不再使用或扣箭 |
| `charge` | 默认弓，可指定三叉戟，无射击目标 | 原主手实际开始使用并达到蓄力时间。用本次操作引用出手或收回 |
| `release` | 指定原蓄力的 `operationRef`，或留空使用预装弩。须有射击目标 | 默认确认发射，可要求命中指定生物 |
| `projectile` | 自动选弓或弩。投掷三叉戟时须明确指定。须有射击目标 | 按需装备、装填、蓄力并发射一次。生物目标默认要求命中，坐标目标确认发射 |

```json
{"intent":"projectile","weapon":"bow","nearest":"zombie","radius":12,"ammoSlot":9,"goal":"hit"}
```

```json
{"intent":"charge","weapon":"trident","from":10,"leaseMs":8000,"timeoutMs":12000}
```

```json
{"intent":"release","operationRef":"原蓄力操作的引用","x":8,"y":18,"z":11,"face":"north"}
```

- 射击目标三选一。填写本角色的 `entityRef`、与近战相同的 `nearest` 种类，或完整的 `x`、`y`、`z`。指定 `face` 时填写整数方块坐标，瞄准该表面。坐标目标只接受 `goal:"launch"`。生物还可选 `goal:"hit"`。
- `radius` 限定从起始脚位算起的范围，1 至 16 格，默认 16。只有 `projectile` 对生物目标可步行调整站位，指定 `fixedPosition:true` 则保持原位。出手前复查目标、站姿、轨迹、遮挡及其他实体。弓和三叉戟需在地面站稳。
- 只用主手。可指定 `weapon` 为本阶段允许的 `bow`、`crossbow` 或 `trident`。用 `currentHand:true` 限定当前主手，或用 `from` 指定武器来源槽 9 至 45。沿用原蓄力时省略这两个字段，武器必须与原操作一致。
- `projectile` 未指定武器、来源槽或弹药槽时，优先使用已确认握在主手的预装弩。选择空弩或弓时，剩余时间须够完成蓄力。
- 弓和空弩使用普通箭 `arrow`。可用 `ammunition` 限定箭种，用 `ammoSlot` 指定箭原来所在的槽位。实际取箭顺序为副手、快捷栏、背包。优先选中的弹药不符时停止。三叉戟不填弹药字段。当前不使用附魔武器、特殊箭或烟花，不自动回收投出的三叉戟。
- 整次操作共用 `timeoutMs`。蓄力从服务器确认使用后开始，计时同时核对服务器世界年龄和角色物理刻。较低刻率下需留出更多时间。蓄满后 `leaseMs` 默认 15000 毫秒，保留时间受原操作剩余期限限制。用 `control_operations.release_item` 和原操作引用收弓或收回三叉戟。收回时切换快捷栏，不执行发射。蓄力达标的历史记录不延长保留时间。

`sentToServer` 表示本次已发出武器操作。`started` 只记本次启动使用，`charged` 表示达到可出手阶段，`loaded` 表示弩内是否仍有箭。`attackCount` 只数出手，`released` 需要核对本角色的弹体，`hitCount` 还要核对原生物伤害事件中的射手和弹体。没有实际碰撞坐标时 `hitPoint` 为 `null`。吸收伤害时可确认命中，缺少生命读数时 `damage` 保持未知。

`item` 和 `consumedCount` 表示本阶段所用的箭或三叉戟及数量。装填扣除随身的箭，单独发射预装弩消耗弩内的箭，连续装填并发射只计一支。投出三叉戟后 `durabilityUsed` 为 `null`。选槽尚未同步时不能依赖 `currentHand`。若换装前的主手选槽无法确认，`handStatus` 为 `unknown`，请核对当前选槽和武器位置。未知效果请查询原操作，原请求重放不会再次发射。

## 实体护理与展示

`interact_entity` 的以下操作先返回操作引用。在生存模式下，角色按需接近可见目标、选装指定物品并尝试恢复原手持。精确目标使用 `entityRef`，也可省略引用并用 `nearest` 和 `radius` 选择范围内最近的目标。半径以格为单位，范围 1 至 16，默认 8。距离相同的候选需要用引用区分。使用 `fixedPosition: true` 可禁止移动。

| 意图 | 目标与材料 | 确认依据 |
| --- | --- | --- |
| `care` | 成年羊 `sheep` 与普通剪刀 | 原羊变为已剪毛，原手剪刀磨损 1 或耗尽。羊毛是否入包需另查 |
| `equipment` | 未装鞍的成年猪 `pig` 与鞍 | 原猪出现鞍，原槽和同组件库存各少 1 件 |
| `display` | 空的 `item_frame` 或 `glow_item_frame`，指定 `item` | 原框展示的物品与原手有效组件一致，原槽和同组件库存各少 1 件 |

展示物支持 `apple`、`stone`、`dirt`、`bread`、`torch`、`poppy`、`wheat`、`carrot`，也可带 `minecraft:` 前缀。已有展示物时不旋转或替换。

三项均支持 `hand`、`from`、`currentHand` 及 `timeoutMs`。只用当前手持时不指定来源槽。结果中的 `sentToServer`、`changed`、`consumedCount`、`durabilityUsed` 和 `handStatus` 分别反映交互包、目标变化、消耗、磨损及还装状态。未收到完整回包时请先检查原操作、目标和背包。

## 宠物姿态与单次驯服

`interact_entity.interact` 以空手让当前角色已驯服的成年狼、猫或鹦鹉坐下（`operation: "sit"`）或站起（`operation: "stand"`）。已处于目标姿态时，结果为达成，`sentToServer` 和 `changed` 均为 `false`。可指定 `hand` 或只用现有空手 `currentHand: true`。允许换装时会优先选空手、空快捷栏，必要时短暂收起手中物品。未指定手且主手还未同步时，可直接用空副手。`originalSelectionUnknown` 表示无法确认原选槽，请同时查看宠物姿态和当前主手。

`interact_entity.tame` 每次只尝试一次。成年狼使用骨头 `bone`，成年鹦鹉使用小麦种子 `wheat_seeds`。可指定 `item`、`hand`、`from` 或 `currentHand`。省略物品时根据目标选择。驯服成功需收到本次成功事件、驯服状态、归属及物品消耗。未成功但消耗一件会返回 `partial` 和 `untamed`，不会自动继续投喂。

两项均支持已有实体引用或最近类型与半径、固定站位及统一期限。归属和姿态按原实体确认，结果中不返回主人的标识。回执未确认时请先查询原操作。

## 牛羊繁殖

`interact_entity.breed` 使用两份普通小麦。可同时指定 `entityRef` 和 `mateRef` 两个不同的可见亲本引用，或省略两个引用并按 `nearest`（`cow` 或 `sheep`）和 `radius` 自动寻找一对。两只同种成年亲本应相距不超过 6 格。任一亲本附近 8 格内另有可能参与繁殖的同种成体时无法确定归因。两次投喂共用一个期限，可限定手、来源、现有手持或固定站位。

`confirmedCount` 是实际确认的投喂次数，`consumedCount` 是小麦消耗件数。确认两次投喂后，还需在原亲本的繁殖事件附近观察到新出现的同种幼体，才会返回 `changed: true`。未确认出生时保留投喂和投入情况。不要重复提交未决投喂。

## 乘坐载具

`interact_entity.mount` 进入角色队列，返回操作引用。可传入本角色观察得到的 `entityRef`，或用 `nearest` 指定普通船 `boat`、运输船 `chest_boat`、普通矿车 `minecart`、普通马 `horse`、驴 `donkey`、骡 `mule`、骷髅马 `skeleton_horse`、僵尸马 `zombie_horse` 或骆驼 `camel`。省略目标和种类时仅查找普通船和普通矿车。按范围查找时 `radius` 为 1 至 16 格，默认 8 格。已指定实体时省略种类和搜索半径。可选 `roleRef`、`timeoutMs` 和 `fixedPosition`。

运输船和竹运输筏只有一个座位。用实体引用或 `nearest:"chest_boat"` 选择空船，确认没有潜行、船顶已露出水面。上船后用 `navigate.reach` 的 `boat` 模式驾驶。

```json
{"intent":"mount","nearest":"chest_boat","radius":5,"fixedPosition":true}
```

骑乘前腾空主手，选择已驯服、已装鞍且体型正常的成年普通马、驴、骡、骷髅马或僵尸马。进食、扬蹄或已有乘客时请等待。骷髅马和僵尸马也按地面路线驾驶。

骆驼只需成年且装鞍，但当前只开放单乘客驾驶。已有乘客、正在坐起或站起、移速有变化时不会发送上车或驾驶动作。骆驼使用 `mode:"camel"`，不使用 `horse` 模式。

```json
{"intent":"mount","nearest":"horse","radius":5,"fixedPosition":true}
```

角色默认可以走近载具或坐骑。选定后不会改乘其他目标。指定 `fixedPosition: true` 时只在原地尝试。乘坐回执用 `entityRef` 标明所选实体，`approach` 记录接近情况。只有实际发送交互并收到该载具将本人列为乘客的新状态，才会同时返回 `sentToServer: true` 和 `mounted: true`。仅收到位置校正时不会确认上车。效果未知时先查乘坐状态。乘坐不包含部署或驾驶。

## 下车

`interact_entity.dismount` 直接离开选定角色当前的载具或坐骑，可选 `roleRef` 和 `timeoutMs`。角色未乘坐时返回 `alreadyDismounted`，不发送动作。无需提供实体编号。

`wasRiding` 表示原乘坐状态，`sentToServer` 表示实际发送，`dismounted` 表示是否已离开。发送后只用原载具的新乘客列表确认。载具消失、换乘和单独的位置校正都不能确认本次下车。效果未知时先查看角色乘坐状态，同一请求重放仍取原回执。

## 起床

`operate_block.wake` 直接控制选定的角色，不进入动作队列。可选 `roleRef` 和 `timeoutMs`。已醒时返回 `alreadyAwake`，不发送动作。处于睡眠时，按当前角色和睡眠位置发出一次起床请求。

`wasSleeping`、`sentToServer`、`awake` 分别表示原睡眠状态、是否实际发送、是否已确认醒来。起床后需收到睡眠姿态解除和床位清空两项新输入。未知值为 `null`，同一请求重放仍取原结果。起床不能证明已到白天。

## 红石机关

`operate_block.redstone` 是排队动作。用 `x`、`y`、`z` 指定机关，用 `operation` 指定操作。可选 `face` 限定命中面，`timeoutMs` 限定整个操作。当前使用主手。角色按需切换到空快捷栏或暂存主手物品，在原装备和槽位可核实时恢复。

| 操作 | 要求与结果 |
| --- | --- |
| `set_state` | `state` 为布尔值。目标已满足时不交互。支持拉杆、按钮、可徒手开合的门、活板门及栅栏门。按钮激活后需等待自行复位。 |
| `toggle` | 切换一次，核实状态已改变。 |
| `set_delay` | 指定重复器档位 `delay`，取 1 至 4，逐击读取新档位。 |
| `set_mode` | 指定比较器的 `mode` 为 `compare` 或 `subtract`。 |
| `pulse` | 从未供能的按钮或拉杆开始。`count` 为 1 至 64，默认 1。拉杆保持时长 `durationMs` 默认 500 毫秒。按钮按自身脉宽复位。多次脉冲可设置 `intervalMs`，默认 100 毫秒。两个时长均为 50 至 120000 毫秒。 |

通过原操作核对 `before`、`after`、`sentToServer` 和已确认的交互数 `confirmedInteractions`。脉冲另报告 `completedPulses` 及复位状态 `restored`。中断时只对仍有原操作凭据和可核实状态的拉杆尝试复位。效果未知时先观察机关。

`handStatus` 单独说明主手装备。未换手为 `unchanged`，已归还为 `restored`，已知尚未归还为 `changed`。收到 `unknown` 时先核对快捷栏和背包。机关复位不能证明装备已归还。

## 种植与收获

`operate_block.plant` 在所选角色能看清并触及的空格种一株作物。`x`、`y`、`z` 填幼苗所在格，支撑方块在其正下方。角色按需把材料装备到主手。下例在耕地上种小麦，并指定种植前后的方块状态。

```json
{"intent":"plant","x":8,"y":17,"z":10,"item":"wheat_seeds","expectedState":"air","desiredState":"wheat[age=0]"}
```

| 种植材料 `item` | 幼苗方块 | 支撑 | 可直接挖收的成熟年龄 |
| --- | --- | --- | --- |
| `wheat_seeds` | `wheat` | 耕地 | 7 |
| `beetroot_seeds` | `beetroots` | 耕地 | 3 |
| `carrot` | `carrots` | 耕地 | 7 |
| `potato` | `potatoes` | 耕地 | 7 |
| `nether_wart` | `nether_wart` | 灵魂沙 | 3 |
| `melon_seeds`、`pumpkin_seeds` | `melon_stem`、`pumpkin_stem` | 耕地 | 保留茎 |
| `torchflower_seeds` | `torchflower_crop` | 耕地 | 幼苗不挖收 |

种植使用支撑方块顶面，可省略 `face` 或指定 `up`。需要光照的作物在该格原始天空光或方块光达到 8 时才能种植。移走遮光方块后，若目标空气格的天空光仍偏低，角色还会核对紧邻上格的满天光和直至世界顶部的连续空气列。带自定义方块状态组件的材料暂不用于种植。`placed` 表示已确认形成该种作物的初始状态，并核对主手与同组件库存各减少一件。实际消耗无法确认时 `consumedCount` 为 `null`。

`operate_block.harvest` 在同一格挖收一株成熟作物。可选 `face` 限定实际命中面，`expectedState` 锁定作物和年龄。两个动作都可传 `timeoutMs` 并通过 `inspect_operations.status` 查询结果。下例只收获已成熟的小麦。

```json
{"intent":"harvest","x":8,"y":17,"z":10,"expectedState":"wheat[age=7]"}
```

`dug` 表示已确认移除了该株作物。掉落物是否已拾入背包需另查库存。收获不会补种，也不会挖走未成熟的作物、瓜茎或下方耕地。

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

## 按蓝图与模板施工

`build` 使用角色已有材料。填写起点 `x`、`y`、`z`，可选 `roleRef`、`timeoutMs`、`fixedPosition`、`maxBlocks` 和 `protect`。默认可步行寻找放置面，也可在头顶有净空时原地起跳，按真实眼位放置高处方块。固定站位只允许原地转向和操作。全程共用排队时起算的期限。施工不拆除已有方块，材料不足时返回未完成的部分。

- `maxBlocks` 限制本次新放置的格数，范围 1 至 128，默认等于目标格数。每格使用一件相应材料，已有的合格方块不计入开销。
- `protect` 列出至多 128 个不重复的世界坐标，例如 `[{"x":8,"y":17,"z":11}]`。保护格已有目标方块时可以保留，尚需改动时会停止。
- `blueprint` 的 `blocks` 是 1 至 128 个目标格。每格用 `dx`、`dy`、`dz` 表示相对起点的整数偏移，各为 −15 至 15。`block` 指定最终方块，支持泥土、石头、木板、玻璃和羊毛等无方向的完整方块，以及干燥的下半砖。半砖支持石头、圆石、平滑石头、红砖、橡木、云杉和白桦。位置不能重复，放置先后由角色根据支撑面和站位决定。

```json
{"intent":"blueprint","x":8,"y":17,"z":10,"blocks":[{"dx":0,"dy":1,"dz":0,"block":"oak_planks"},{"dx":0,"dy":0,"dz":0,"block":"stone"}]}
```

矩形模板从西北下角算起，`width` 沿东，`length` 沿南，均为 3 至 6 格。下方需有连续支撑。用 `item` 指定材料。

- `shelter` 使用可作为后续支撑的完整方块搭建墙和屋顶。工作台可在蓝图中单独放置，不能用作庇护所材料。`height` 为 3 至 5 格，含屋顶，默认 3 格。`entrance` 可选 `north`、`south`、`west`、`east`，默认北面。入口留出两格高的通道，完工时检查地基、屋顶、四周和室内净空。
- `fence` 使用木栅栏围合矩形边界。每段须与相邻的模板栅栏接通，中央不放置材料。

```json
{"intent":"shelter","x":7,"y":17,"z":10,"width":3,"length":3,"height":3,"item":"oak_planks","entrance":"north"}
```

```json
{"intent":"fence","x":7,"y":17,"z":10,"width":3,"length":3,"item":"oak_fence","maxBlocks":8}
```

结果中 `requestedCount` 是结构目标格数，`confirmedCount` 包含已有的合格格子，`remainingCount` 是仍待核对的格数。`position`、`item` 给出下一处待核对的位置及材料。施工还须满足支撑和净空等条件，整体完成以 `outcome` 为准。`sentToServer` 只表示是否实际写出放置包。`placedCount` 只计本次同时确认方块、原手扣料和全包同组件净减的放置。`consumedCount` 是已核实的材料消耗，`null` 表示尚未确认。中断后先查询原操作并核对现场，未知放置不会自动重发。

## 区域照明

`build.illuminate` 在指定范围内按实测方块光布设普通火把，再复查实际光照。只查看候选位置时使用 `observe_world.lighting_preview`。

```json
{"intent":"illuminate","x":8,"y":17,"z":10,"radius":3,"verticalRadius":0,"minLight":1,"minDistanceBetweenTorches":5,"maxBlocks":4,"autoCraft":false}
```

- 中心 `x`、`y`、`z` 一起给出或一起省略，默认使用受理时角色所在的脚格。`radius` 为水平圆形半径，3 至 24，默认 8。`verticalRadius` 为上下各查的高度，0 至 6，默认 6。范围超界时拒绝施工。
- `minLight` 为达标所需的方块光，1 至 14，默认 1。低于该值的可站立表面算作暗点。未取得可靠方块光时保留未知，不用天光或距离推算。`minDistanceBetweenTorches` 是正整数，默认 5 格，按直线距离避开范围内已看见的火把和灯笼。
- `item` 可指定 `torch` 或 `minecraft:torch`。`maxBlocks` 为放置上限，1 至 128，默认 128。`protect`、`fixedPosition`、`roleRef` 和 `timeoutMs` 沿用施工参数。
- 优先使用随身火把。`autoCraft` 默认开启，缺少火把时允许在工作台按服务器配方用一份煤或木炭和一根木棍制作四支。每批后重新核对暗点和库存。`stationX`、`stationY`、`stationZ` 可一起指定工作台。`maxBatches` 为 1 至 32，默认 32。关闭制作时不填写工作台和批数。

`requestedCount` 为范围内全部候选脚格数。`checkedCount` 是已取得实际方块光的可站立表面数，分为已达标的 `confirmedCount` 和仍偏暗的 `darkCount`。`blockLight` 为这些表面的实测最低值，无读数时为 `null`。已确认缺少支撑或净空的脚格不计入表面。`unknownCount` 单列尚不能判断表面条件或光照的位置，`remainingCount` 是暗点与未知位置之和。`position` 给出待核对的位置，尚未定位时为空。

`craftedCount` 为本次制作的火把数，`placedCount`、`consumedCount` 和 `sentToServer` 分别表示确认布设、确认消耗与放置包写出情况。已确认放置后仍需服务端光照更新。如果只收到方块变化，旧光照会失效，此时返回部分完成。重新取得区块光照后，可先用照明预览检查。施工不会主动断开连接或重放未确认的请求。有未核实位置、剩余暗点或没有实测表面时不会报告照明达标。

## 商人报价与交易

`access_object.offers` 自动访问成年村民或流浪商人，取得普通物品的当前报价并关闭本次打开的窗口。可传 `entityRef` 选定可见实体，也可用 `nearest` 选择 `villager` 或 `wandering_trader`，搜索半径 `radius` 为 1 至 16，默认 8。省略种类时在两种商人中选择最近的一个。同距时需指定引用。访问和交易都可以传 `fixedPosition: true` 要求原地交互，并可指定 `roleRef` 和 `timeoutMs`。

```json
{"intent":"offers","nearest":"villager","radius":8}
```

待访问达成后，对同一角色调用 `query_rules.workstation`。返回的 `workstation` 为 `merchant`，其中的 `entityRef` 指明原商人。每页最多 12 项，有 `nextCursor` 时保留 `operationRef` 并将游标传为 `cursor` 续查。确认释放访问记录、更换角色连接或切换维度后须重新取价。

```json
{"intent":"workstation","operationRef":"访问操作的引用"}
```

每项包含 `offerRef`、实际第一项成本 `first`、可空的第二项成本 `second`、每次所得 `output` 和剩余次数 `remaining`。物品用 `item` 和 `count` 表示。已停用报价的剩余次数为零。当前只列出已适配的原版普通物品报价，带特殊成本组件或产物差量的报价不会按同名普通物品处理。

`trade.execute` 可按 `offerRef` 或明确条款成交。指定 `tradeExecutions` 为 1 至 64，默认 1。可用 `maxInputCount` 限制各次两种材料合计最多投入的件数，范围 1 至 8192。例中每笔花费两件小麦，最多投入四件。

```json
{"intent":"execute","offerRef":"选中报价的引用","tradeExecutions":2,"maxInputCount":4}
```

也可不预先查询，直接填写每笔所得 `item` 和第一种支付物 `payment`，需要两种材料时增加 `secondPayment`。每笔数量分别用 `outputCount`、`paymentCount`、`secondPaymentCount` 表示，均为 1 至 99，省略时取 1。此方式可用与访问报价相同的 `entityRef`、`nearest` 和 `radius` 选择商人。只匹配该商人的实际价格和产量，不会在报价不符时换商人或使用近似报价。多项同时匹配时，请先取价并传回其中一项的引用。

```json
{"intent":"execute","nearest":"villager","item":"bread","outputCount":4,"payment":"emerald","paymentCount":4,"secondPayment":"apple","secondPaymentCount":2,"maxInputCount":6}
```

使用原报价引用时省略商人和条款。执行时只重访原商人，复核价格、条款、已用次数和上限。材料使用主背包与快捷栏，遇到同名组件变体、投入和产物同种或容量不足时停止。预留空间要能容纳产物和退回的所有余料。剩余材料可能回到其他背包格。改价、失效或需继续购买时先重新取得报价。对同一交易请求重试应保留原请求键。

报价回执的 `sentToServer` 指是否发送商人交互，`confirmedCount` 为取得的报价条数。交易回执的 `sentToServer` 指是否实际请求取出成品，`changed` 表示成交变化，`confirmedCount` 为已确认成交次数，`consumedCount` 为已知的实际投入总数。实际产物件数按每笔所得数量乘已确认次数计算。未决消耗保留 `null`，先查原操作、背包和窗口。交易达成还要求所得已入包、余料已收回且本次窗口已关闭。

## 方块交互与关窗

`operate_block.interact` 接受整数 `x`、`y`、`z` 和可选的 `timeoutMs`、`fixedPosition`。默认情况下，目标可见但超出触及距离时，角色会步行到能够选中该方块的站位。设置 `fixedPosition=true` 时只在原地尝试。接近与交互共享同一个操作、请求标识和总期限。移动中目标被替换、窗口变化或收到停止指令时，不继续开窗。

有接近动作时，`approach.arrived` 和 `approach.sentToServer` 分别表示已到达交互站位和已发送移动。外层 `sentToServer` 只表示方块交互是否写出。已移动但未开窗时，请先查看操作结果和角色位置。

普通箱、陷阱箱、工作台及三种炉类均按实际眼位、触及距离、方块轮廓和视角选取命中面，写入前复核目标及窗口归属。视线可以穿过上半砖或下半砖的空隙；双层半砖占满整格，含水状态沿用同一方块轮廓。开窗终态含 `face`、`hitPoint`、`windowRef` 和 `confirmation`。普通箱及陷阱箱在生存、创造和冒险模式下还需目标箱体事件，结果为 `targetBlockEventAndMenu`。工作台、炉类以及旁观者查看的箱体使用 `ownMenuAtValidTarget`，表示本次交互已确认、原目标仍可命中，且本角色收到相符的新菜单。

只需查看箱子时，`access_object.container` 按坐标访问普通箱或陷阱箱，可用 `fixedPosition: true` 要求在原地完成。默认按需接近，在一次操作内开窗、读取并关闭自己打开的窗口。已持有其他窗口时先返回 `windowChanged`。查看不会移动物品，打开陷阱箱会触发红石。

```json
{"intent":"container","x":8,"y":17,"z":10,"fixedPosition":true}
```

`sentToServer` 表示已发送开箱交互。`confirmation`、`access` 分别说明开箱确认方式和窗口收尾状态，`windowRef` 为空。收到了箱子全量数据才有 `contents`，按窗口槽号从 0 排列，单箱 27 格，双箱 54 格，不含玩家槽。空槽为 `null`，未解析物品为 `"unresolved"`。其余每格提供 `item`、`count` 和 `likeSlot`。其中 `likeSlot` 指向这份快照中物品与有效组件都相同的第一格。物品未全部解析或关窗未确认时应查看原操作的 `outcome` 和 `reason`。

需要在开窗后继续排列或取放物品时，使用 `access_object.open`。坐标、`fixedPosition`、`timeoutMs` 和接近结果与 `operate_block.interact` 相同。可用 `leaseMs` 指定开窗成功后的持有时间，范围为 2 至 120000 毫秒，默认 30000 毫秒。

```json
{"intent":"open","x":8,"y":17,"z":10,"leaseMs":15000}
```

开窗成功后，使用结果中的 `windowRef` 指定当前窗口。后续操作不延长持有时间。到期自动关窗，提前关闭后旧引用和旧计时器不会影响新窗口。重放原请求只查询原操作，不能用它续期或重新开窗。角色已有窗口时，先查看该窗口或将其关闭。

从方块交互取得窗口后，操作前会再次检查目标、距离与视线。原方块被替换或所在区块重载后，必须重新打开。熔炉正常点亮或熄灭不改变窗口归属。

`inspect_inventory.window` 返回当前窗口的 `windowRef`。`access_object.close` 可用该引用限定目标，省略时关闭当前窗口。关窗前会结算在途库存事务。普通窗口检查光标物品，工作台还要检查 1 至 9 号材料格。只有背包能够接收全部待归还物品才开始点击；空间不足时保留窗口和原有材料，可腾出空间后再关窗。`sentToServer` 记录关窗包是否已写出，`restoredCount` 是确认收回到背包的物品总件数，来源可为光标或工作台材料格。原版没有主动关窗的逐次 ACK。

工作站取出物品后发生中断时，角色先等候已发送点击的回包，再尝试把光标物品放入同一窗口中已核对的背包槽。取回的件数和实际入包件数分别见 `takenCount` 和 `storedCount`。如果中断被接纳后仍确认全部目标物品入包，且窗口已按要求保留或关闭，取回结果为 `achieved`、`output_collected`。只收到中断回执时，请继续查询原操作。

## 工作台合成

`operate_workstation.craft` 进入角色队列。必填的 `item` 为目标产物 ID，例如 `minecraft:oak_planks`。角色使用当前打开的 3×3 工作台。未指定坐标且未开窗时，在原地寻找可见且可触及的工作台。用 `windowRef` 指定当前窗口，用同时提供的整数 `x`、`y`、`z` 指定工作台位置。两者同传时须能确认是同一工作台。旁观者可以查看工作台，合成需要生存、创造或冒险模式。

首批支持服务器已同步且产物可识别的有形与无形配方。可选 `recipeId` 限定配方，`recipeRef` 复用本角色先前取得的当前配方引用。两者同传时必须匹配。角色收到服务器的新配方声明后，旧引用会返回 `staleRecipeRef`。引用属于另一角色或与指定的 `recipeId` 不一致时也会被拒绝。指定配方时，若网格与结果槽无法把它与另一项配方区分，结果为 `ambiguousRecipe`。只按产物制作时仍可确认产量和入包数，无法区分实际配方时 `recipeId` 和 `recipeRef` 均为 `null`。用 `query_rules.recipes` 可以取得当前配方引用。切石机使用独立的加工意图。

用 `materials` 为指定位置限定原料。键对应 `query_rules.recipes` 所列 `ingredients` 的下标，从 0 开始。有形配方按声明行序计算，空格也占下标，但不能为它指定材料。无形配方重排或有形配方镜像后，条件仍跟随原下标。

每个条件可提供物品 ID `item`、组件样本槽 `likeSlot` 或两者。槽号按角色自己的背包和快捷栏 9 至 44 计算，开工作台后仍用同一套编号。样本在请求受理时绑定，实际加工前再次核对。角色可以消耗样本，也可以从其他格取相同物品和完整有效组件的原料。其余位置仍按配方选择。

以下请求制作两批面包，每批第一个小麦都要与槽 9 中的小麦匹配。

```json
{"intent":"craft","item":"bread","recipeId":"bread","craftBatches":2,
 "materials":{"0":{"item":"wheat","likeSlot":9}}}
```

明确指定可见的远处工作台或炉类坐标时，`craft`、`smelt` 和 `collect` 默认会先接近，`fixedPosition=true` 则只在原地尝试。移动、开窗、实际加工或取回、收尾共用原操作和期限。已打开的窗口不会为其他目标让位。进入移动阶段时结果附有 `approach`，其中的 `arrived` 只确认站位。加工数量、产出及入包需要在相应结果中核对。

数量按整批计算。`craftBatches`（批次）和 `minOutputCount`（最少产出件数）均取正整数。`maxExtraOutput` 仅与最少产量配套使用，取非负整数，默认允许额外产出 0 件。批次与最少产量可以同时限定；实际整批产量须满足两项条件。两者均省略时合成一批。例如每批产出 4 件时，请求至少 5 件并允许额外 3 件，可合成两批共 8 件。`timeoutMs` 限定整个操作的期限。

通过 `inspect_operations.status` 查询终态。`requestedBatches`、`completedBatches` 分别记录请求和已完成批次，`craftedCount`、`storedCount` 分别记录确认产出和已存入背包的件数。`consumed` 与 `remainders` 按 `{item,count}` 列出已确认的材料消耗和合成余料。结果还包含 `item`、`recipeId`、`recipeRef`、`workstation` 和 `reason`。工作台位置未知时 `workstation` 为 `null`。动作自行打开的窗口在可确认安全时关闭；调用前已打开的工作台可继续使用。`windowRef` 只返回仍在的窗口引用。`windowClosed` 为 `true` 表示已关闭，为 `false` 表示未关闭，为 `null` 表示关闭情况尚未确认。服务器启用 `doLimitedCrafting` 并撤回配方时，已摆入的原料可能留在工作台，结果槽没有成品。效果未确认时先查询原操作、窗口和背包。带容器余料的配方会核对输入格或当前选中热栏的实际去向。满包且需要临时更换手持物才能确认余料去向时，取产物前返回 `remainderDestinationUnavailable`，材料保留。

## 切石加工

`operate_workstation.process` 按目标产物 `item` 加工，当前支持切石机。可用 `workstation: "stonecutter"` 明确设施，或用 `recipeId`、同一角色当前声明的 `recipeRef` 锁定切石配方。角色自动查找可用设施，也可指定完整的 `x`、`y`、`z`，以 `fixedPosition` 限定原地操作。已有窗口可用 `windowRef` 锁定。

切石每批消耗一件原料。用 `materials` 的下标 `0` 指定原料物品或组件样本，样本号沿用玩家背包槽 9 至 44。数量沿用工作台的整批规则。例如，用石头切出至少三块石头台阶，允许多出一块。

```json
{"intent":"process","item":"stone_slab","materials":{"0":{"item":"stone"}},"minOutputCount":3,"maxExtraOutput":1}
```

只在服务端的菜单选择和产物预览都与目标配方一致后取出。用 `completedBatches` 查看已确认批次，`consumed` 查看原料，`craftedCount` 和 `storedCount` 分别表示取出的产量和实际入包数。收尾时只关闭本次打开的窗口。效果未确认时，先查询原操作、窗口和背包。

## 自动合成器槽位

配置自动合成器时，向 `operate_workstation.configure` 提供目标坐标 `x`、`y`、`z`。可用 `workstation: "crafter"` 锁定设施，用 `fixedPosition: true` 要求原地操作。格号从左上到右下依次为 0 至 8。

- 单独传 `slots` 可局部调整开关。`true` 启用，`false` 停用，未列的格保持原状。
- `disabledSlots` 是完整停用清单，未列的格会启用。空数组启用全部。清单可单独使用，也可随 `grid` 提交。
- `grid` 指定全部九格。每格填写 `item` 和 `count`，空格填 `null`。同名物品有不同组件时用 `likeSlot` 指明本次开窗时的样本，0 至 8 为原料，9 至 44 为玩家背包与快捷栏。只传布局时，角色启用需要装料的格子，保留其余格的开关。不能给停用格指定原料。

```json
{"intent":"configure","x":8,"y":17,"z":10,"slots":{"0":false,"4":true}}
```

下面的请求把三根橡木原木分放到 0 和 4，清空其余格，并停用 8。

```json
{"intent":"configure","x":8,"y":17,"z":10,"grid":[{"item":"oak_log","count":1},null,null,null,{"item":"oak_log","count":2},null,null,null,null],"disabledSlots":[8]}
```

角色先核对整盘原料、组件和回收空间，再启用所需的格、布料并停用指定空格。单独调整开关时不能停用有物品的格。机器受电或正在合成时停止配置。布料后材料留在机器内，此操作不供电，不取预览。

`access` 表示是否打开和关闭了窗口，`sentToServer` 表示是否实际发送了开关或库存调整。已符合目标时只读取。`changedSlots` 列出已确认的变动，`matchedSlots` 和 `remainingSlots` 分别给出达标数与未达标格号。不能确认整盘时这两项可为 `null`，请先查询原操作。

## 熔炉、高炉与烟熏炉

`operate_workstation.smelt` 和 `operate_workstation.collect` 都进入角色队列。必填的 `item` 是目标产物 ID。可用 `workstation` 限定 `furnace`、`blast_furnace` 或 `smoker`，用 `windowRef` 复用已打开的炉，或同时填写整数 `x`、`y`、`z` 锁定位置。不指定时可在当前位置寻找可见且可触及的炉。动作可以安全关闭自行打开的窗口，原已打开的窗口保留。可选 `timeoutMs` 限定整个操作的期限。

| `smelt.stage` | 达成条件 |
| --- | --- |
| `load` | 本次原料已装入。明确要求的燃料也须装入。 |
| `start`（默认） | 装料后观察到与目标原料相符的实际加工进展或新产物。 |
| `until_output` | 本次请求数量对应的原料消耗和结果槽新增产物均已确认。成品留在炉中。 |

`input`、`recipeId` 可限定原料和服务器配方，`itemCount` 是本次装入件数，默认 1。原料、燃料和指定取回的件数均为 1 至 99 的整数。可用 `fuel`、`fuelCount` 限定燃料。只请求装料且省略燃料时，只放入原料。开始烧炼和等待产出可利用炉内余火或已有燃料。可在 `inspect_operations.status` 中读取已确认的 `stage`、`loadedInput`、`loadedFuel` 和结果槽中的目标产物件数 `outputCount`。

`collect` 按开始取物时的结果槽处理。省略数量或给出 `amountMode: "all"` 可取回当时已有的全部目标产物。也可单独填写 `itemCount` 指定件数，两个数量字段互斥。原版输出格不接受放回物品，按当前槽位无法准确取回指定数量时返回 `exactOutputUnavailable`。例如在空背包中可从 8 件成品取 4 件，此时请求仅取 1 件会保留原堆。如果 36 个背包槽均占用，同组件的成品堆恰好还能容纳 1 件，角色可通过一次快速转移取出这 1 件。终态分别返回已从炉中取出的 `takenCount` 和已存入背包的 `storedCount`。若最后一次点击的效果仍未知，先查看原操作、窗口与背包。

## 库存分类

`inspect_inventory.classify` 只读当前角色已同步的库存。默认范围是背包、快捷栏和副手（槽 9 至 45）。有外部窗口时，传入 `inspect_inventory.window` 返回的 `windowRef`，只查看该存储容器的物品槽，排除玩家背包映射、装备格和光标。窗口已换、未同步或类型不支持时，`status` 为 `unavailable`，按 `reason` 核对窗口。可用 `item` 按物品 ID 筛选，例如 `bread`。

`groups` 按物品 ID 和全部有效组件分组。每组的 `count` 是已确认总数，`stacks` 列出槽号和件数。另有单栈上限及食物组件、堆叠、耐久和容器标识。具有食物组件的物品仍须满足[进食](#进食)条件。用同一窗口内的 `likeSlot` 作为[排列](#库存排列)样本时，把该槽列入布局。物品只在副手时，样本为 `null`。

`emptySlots` 是已确认空槽。窗口中有已进入写入阶段但尚未确认的点击时，分类返回 `inventoryBusy`，先查看原操作再重查。未解析的槽和超出组件比较预算的槽列入 `unknownSlots`，此时 `status` 为 `partial`。物品筛选后，只有符合筛选条件的物品参与组件比较。空槽和未解析的槽仍按整个查询范围报告。

## 按槽丢弃

`manage_inventory.drop` 只从生存角色自己的一个背包或快捷栏槽位丢弃物品。先关闭容器并清空光标。明确填写物品 `item`、来源槽 `from`（9 至 44），并从 `count`（1 至 99）或 `amountMode: "all"` 中选择一项。下例仅从背包第一格丢弃两个面包。

```json
{"intent":"drop","from":9,"item":"bread","count":2}
```

选择全部只包括受理时绑定的原槽物品。指定数量不足时不从其他槽补件。排队期间换窗、原槽被替换或光标有物品时需重新核对库存。可用 `timeoutMs` 限定整个操作。

每件单独发送，核对原槽和同组件总量的净减，并向服务器查询本人的该物品丢弃件数与累计丢弃次数。查询原操作时，`sentToServer` 只表示丢弃操作的发送状态。`requestedCount` 是请求件数，选择全部但未绑定原栈时为 `null`。`confirmedCount` 保留已经完整确认的件数，最终丢弃数量不确定时 `droppedCount` 为 `null`。最后一件分别查看 `inventoryConfirmed` 与 `statsConfirmed`。统计无法核实时停止后续操作。丢弃事件已经确认的物品也可能被拾走或合并。

## 库存转移

manage_inventory 的 transfer、split、swap 接受必填整数 from、to，表示当前窗口内两个不同的槽位，范围为 0 至 32766。timeoutMs 可选，范围为 2 至 120000 毫秒，并受部署配置的动作期限上限约束。支持普通玩家背包和已打开的普通存储容器。结果槽、装备槽、收纳袋及特殊工作站按各自操作实现。

transfer 未指定 count 时转移整个来源物品栈，目标容量不足时放入可容纳数量并归还余量。指定 count 时精确转移该数量，来源数量或目标容量不足会在发送前返回未达成。split 必须指定 count，且小于来源数量。count 为 1 至 99 的整数。超过普通槽位容量且无法归还的来源物品栈在发送前拒绝。

目标格为空或装有相同物品时执行转移。data 包含 fromSlot、toSlot、requestedCount、movedCount、remainingCount 和 message。movedCount 只累计本次已确认转入目标的数量，存在未确认效果时 remainingCount 为 null。完整转移为 achieved，部分转移为 partial，已确认未转移为 unmet，效果未确认为 unknown。当前槽位和光标通过 inspect_inventory/window 查询。

swap 交换两个槽位的完整内容，允许一侧为空。data 包含 fromSlot、toSlot、fromCount、toCount、swapped 和 message，两个数量为操作开始时的数量。swapped 根据本次最终确认结果表达，存在未确认交换或归还效果时为 null。取消后的归还仅使用预先批准的原槽与物品，归还确认后可能完成已经开始的交换，终态按实际结果生成。

请求受统一队列、父期限和取消控制。组合动作沿用父上下文，未知效果先查询库存，同请求键复用原操作。

## 库存排列

`manage_inventory.arrange` 按 `layout` 指定的最终布局排列物品。列出所有参与的槽位，包括需要腾空的来源槽。假设背包第 1 格有两个面包，快捷栏第 1 格为空，以下请求会把两个面包移到快捷栏。

```json
{"intent":"arrange","layout":[{"slot":9,"count":0},{"slot":36,"item":"bread","count":2,"likeSlot":9}]}
```

`layout` 包含 1 至 90 个目标，`slot` 是不重复的整数槽号。空槽只填 `slot` 和 `count: 0`。非空槽填写 `slot`、物品 ID `item` 和整数 `count`，数量取 1 至 99 且受实际堆叠上限约束。物品 ID 可省略 `minecraft:`。

同名物品有多种有效组件组合时，每个放这类物品的目标都须用 `likeSlot` 指定同名样本。样本取自排列前的布局，所以示例中的槽 9 可以同时作为样本和待腾空的槽。只有一种组件组合时可以省略 `likeSlot`。每种物品的每个组件变体在所列槽位内的总量须保持不变。排列不动用其他槽位，不丢弃物品，不移动收纳袋，也不能把潜影盒放入潜影盒。

角色须处于生存模式，手部空闲且光标为空。槽号随当前窗口变化。

- 没有打开外部窗口时，省略 `windowRef`，使用背包槽 9 至 35 和快捷栏槽 36 至 44。
- 打开普通存储容器或马匹窗口后，先通过 `inspect_inventory.window` 读取 `windowRef` 和窗口槽号。提交时必须填写匹配的 `windowRef`。可选择容器储物区和该窗口内的玩家区。马匹窗口的储物区从槽 2 开始，槽 0 和 1 为装备槽。

还没有开窗时，可指定箱子或陷阱箱的 `x`、`y`、`z`，让角色接近、开箱、排列并关窗。需要停在原地时加 `fixedPosition: true`。坐标与 `windowRef` 不能同时使用。布局按开窗后的槽号填写，单箱的箱内槽为 0 至 26，双箱为 0 至 53。后续 36 个槽对应玩家槽 9 至 44。假设背包的第一格（玩家槽 9）为空，下例把单箱第一个槽里的 6 个面包移到这一格。

```json
{"intent":"arrange","x":8,"y":17,"z":10,"layout":[{"slot":0,"count":0},{"slot":27,"item":"bread","count":6,"likeSlot":0}]}
```

已有窗口和背包使用受理时的样本。按坐标开箱时，箱内样本以服务器首次完整同步为准，参与排列的玩家槽还要与受理时的数量和组件一致。若不知道双箱两侧的槽号，可先用 `access_object.open` 和 `inspect_inventory.window` 确认，再按窗口引用排列。

排列进入所选角色的队列。可用 `roleRef` 指定角色，`timeoutMs` 取 2 至 120000 毫秒，受部署配置的动作期限上限约束。所有转移与交换共用这一期限。布局已满足时无需发送点击。

在 `inspect_operations.status` 返回的 `data.operation.data` 中，`requestedSlots` 是目标槽位数，`matchedSlots` 是已达标槽位数，`remainingSlots` 列出未达标的槽号。`changedSlots` 列出本次操作已确认改变的槽位，`sentToServer` 表示是否已发出点击。预检发现数量或组件冲突时，`matchedSlots` 为 `null`，`remainingSlots` 列出需核对的槽位。可根据 `reason` 和 `message` 修正布局。无法确认的字段为 `null`。中断后可能已有部分槽位完成，效果未知时先查原操作和当前库存，避免重复提交。

按坐标排列时，`approach` 记录实际接近结果。`access` 区分未发出开箱请求（`not_sent`）、遮挡（`occluded`）、距离过远（`out_of_reach`）、开关窗未确认（`unconfirmed`）、已打开（`open`）、已关闭（`closed`）和窗口已改变（`changed`）。即使未发送库存点击，角色也可能已经移动或开过箱。

## 整理与补货

`manage_inventory.organize` 将清单里超过保留件数的部分存入容器。`manage_inventory.restock` 从容器补足缺少的件数。整理时低于目标不会自动取回，补货时超过目标不会自动存入。没有列出的物品保持原位。

```json
{"intent":"organize","windowRef":"当前窗口引用","stock":[{"item":"bread","count":4},{"item":"stone","count":0}]}
```

```json
{"intent":"restock","x":8,"y":17,"z":10,"stock":[{"item":"bread","count":8,"likeSlot":0}],"containerSlots":[0,1],"playerSlots":[27,28]}
```

- 在 `stock` 中给出 1 至 36 个不重复的物品 ID 和目标件数。整理的 `count` 为 0 至 3564，零表示存入全部。补货的 `count` 至少为 1。实际容量取决于所选槽位和每种物品的堆叠上限。同名组件不同时用 `likeSlot` 指定范围内的样本。
- 选择已有窗口引用，或指定要访问的箱子坐标。两侧均使用[库存排列](#库存排列)中的窗口槽号。可用 `playerSlots` 和 `containerSlots` 限定允许参与的玩家区与容器区。默认使用两区的普通存储格，保留量与补货量只统计选定的玩家区。上例按单箱的槽号计算，玩家区仅包含背包头两格。
- 按清单顺序分配空间，先合并相同组件的余堆，再使用空格。数量或空间不足时仍可完成可行的转移。整体结果区分达成、未达成、部分完成和未知。
- 终态 `items` 按清单顺序给出从零开始的 `index`、物品 ID、目标保有量 `requestedCount`、可计划转移量 `plannedCount`、确认转移量 `movedCount`、货源不足量 `missingCount` 和离目标的差额 `remainingCount`。差额包含缺货、空间不足和未完成的转移。未决项的转移量与差额可为 `null`。接近、开关窗和实际点击的含义与库存排列一致。

## 结果

kind 为 accepted、rejected 或 result。接受回执不包含 outcome；operation 仅用于本次需要跟踪的动作，ref 是不透明引用。duration 的时间单位为毫秒：

```json
{"kind":"accepted","operation":{"ref":"opaque-operation-ref","state":"queued"}}
```

经 Worker 路由的直接控制使用请求键、角色进程和参数去重。相同进程的同键重试读取原回执，保留的旧键不能控制继任进程。每个角色进程的在途与效果未确认的直接控制合计最多 4096 条，未确认的请求键保留至应用关闭，独立于已完成回执的轮换。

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
| SESSION_CHANGED | 角色状态已变化，先重新查询连接及对应的库存、窗口或操作。若原请求效果尚未确认，按 `inspect_first` 核对 |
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

HTTP requestId 日志按浏览器身份保留，相同 ID/参数读取原响应；MCP 在同一实例内保留请求响应。已知操作的未知玩家响应可带 operation 接受句柄。HTTP 传输超时仍用边界 error，已知句柄位于 error.operation；可用 GET /api/requests/by-id/<requestId> 读取原日志，再用原角色和句柄查询 inspect_operations.status。接受快照只反映受理时的 queued/running，不能当作当前状态。应用内事件与快照恢复见下节；本机 WebSocket 已接入同一应用及 worker。MCP 客户端可在协商 `craftbodyEvents` 后按角色订阅通知。进程重启后的持久恢复仍未完成，未知写入不能换 ID 自动重发。完整服务启动器、worker 和真实游戏验收仍见[发行条件](release.md)。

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

取消通知不会产生迟到响应。容量拒绝仍保留原请求结果；这两种情况都可按原 ID 读取接受资源，不重新提交动作。未知资源返回 -32002，非法或非规范 URI 返回 -32602。URI 最长2048字符，并继续受实例报文容量约束；不解析文件、HTTP地址或其他连接的记录。有副作用请求及其原响应随当前 MCP 连接保留，受请求数量和字节上限约束，不跨进程恢复，也不提供资源订阅。资源读取使用独立的活动请求表，完成、取消、超时或关闭即释放；共用原并发、报文和输出背压上限。

固定目录中的只读工具、`tools/list` 和 `ping` 在保留记录达到握手加一批并发请求的数量后也使用临时通道。默认并发为 32，达到 33 条记录后，继续轮询不占用新动作的保留名额。保留表只剩一个空位（含在途请求），或剩余字节无法同时容纳必要的错误响应和一条最大报文时，提前改用临时通道。临时查询完成后不缓存响应，重读请换用新的 JSON-RPC ID。永久表已满时拒绝新动作，已保留动作的去重和冲突记录仍然有效。`inspect_operations.status` 指定 `acknowledgeTerminal:true` 会尝试释放终态记录，始终按有副作用的调用保留。同 ID 重试只返回第一次确认的结果。

同一 stdio 连接获准使用多个角色进程、并发上限至少为 2 时，如果每个在途角色请求都在等待某个角色，就为其他授权角色预留最后一个并发名额。默认角色与显式指定同一角色共用名额，进程恢复后仍然如此。事件快照和订阅按目标角色计入，全角色查询只计入尚未应答的角色。退订在本地处理，回复后同批的后续请求即可使用释放的名额。例如，查询仍在等甲，另有独立调用只等乙时，甲或乙都可以使用剩余的名额中断。并发已满时，新的调用会收到 `-32000`。

HTTP 日志的固定未知错误回退小于预留的512字节，接受句柄只有在当前响应和总保留预算均允许时才附加。未能附加不表示无效果。身份过期、撤销或最终授权检查失败的错误响应不投影旧主体的操作句柄；有效会话内仍可按原 requestId 查询。

永久响应的字节预算同时为尚未创建的槽位和已受理但pending的永久请求预留最小错误空间。大响应不能借用其他pending请求的预留；最终容量错误也须满足同一上限。


## MCP 角色事件订阅

希望主动接收动作终态的客户端在 `initialize` 的 `capabilities` 中声明 `{"experimental":{"craftbodyEvents":{"version":1}}}`。服务支持时返回同版本能力和 `resources.subscribe: true`，资源模板中增加 `craftbody://events/{roleRef}`。未协商时沿用请求接受资源。

每次订阅只选一个本连接获准的角色。`roleRef` 取自 `get_game_context.roles`，按 URI 组件编码。先读取角色快照，再用快照游标订阅，可以接上两次调用之间发生的事件。

~~~js
const uri = 'craftbody://events/' + encodeURIComponent(roleRef);
const page = await rpc('resources/read', { uri });
const { roles, operations, cursor } = JSON.parse(page.contents[0].text);
await rpc('resources/subscribe', { uri, _meta: { craftbodyCursor: cursor } });
~~~

省略游标时从订阅边界开始。收到订阅回执后，按 [MCP 资源更新通知](https://modelcontextprotocol.io/specification/2025-06-18/server/resources#subscriptions) 的 `params.uri` 区分角色，`params._meta.craftbodyEvent` 含 `type`、`data` 和本事件的 `cursor`。`ACTION_STARTED` 和 `ACTION_SETTLED` 的 `data.operation.ref` 对应接受回执，`BOT_LIFECYCLE` 报告角色连接变化，`WORLD_NOTICE` 报告本应用关注的可见对象变化。按操作引用和阶段去重，处理完事件后记录游标。

调用 `resources/unsubscribe` 并传同一 `uri` 即可退订。活动订阅不接受改用另一个游标，需先退订。收到 `params._meta.craftbodyEvents.status` 为 `recovery` 的更新，或请求返回 `-32003` 时，重新读取快照并按新游标订阅。操作摘要可通过 `inspect_operations.list` 续页，详情用 `status` 查询。连接关闭后订阅结束，重新连接要按新的角色引用订阅。

## 应用事件与快照恢复

玩家 application 的 events 端口复用真实 actionQueue 和 BotSession 订阅。WORLD_NOTICE 只发布当前玩家对该角色设置的关注规则所命中的可见方块与生物。ACTION_STARTED 只在动作开始时发布；ACTION_SETTLED 在队列完成清理并确定终态后发布，排队取消不伪造开始。BOT_LIFECYCLE 区分 connecting、ready、closing、disconnected、disposed、isolated、synchronizing 和 waitingRespawn；ready 仍由会话的同步条件确认。

内部记录包含 schemaVersion=1、事件流、单调顺序、时间、Bot、会话代次及源顺序。玩家只收到 type、data 和不透明 cursor；动作数据与 inspect_operations.status 共用白名单校验，生命周期与连接查询共用校验，不透传清理对象、内部异常、原始包或凭据。一个应用只通知自身已受理的操作，不能观察同一 Bot 中其他应用的私有操作。源事件生成保持单一终态；续接可能重复送达，不能据此宣称网络投递恰好一次。

open() 首次返回当前快照及其边界后的 AsyncIterable 订阅；open({cursor}) 在同一范围内补发再转实时。订阅有 close()/return()，可绑定独立 AbortSignal；不能使用已经完成的动作 signal。默认缓存128条，范围1至 events.maxRetained；补发超过缓冲或实时积压超限时返回 bufferOverflow 恢复条件，不静默跳过终态。并行 next() 拒绝，调用方应串行消费。

events.maxRetained 默认4096，retentionMs 默认900000；数量或保留时间任一到达即淘汰旧记录。过期游标返回 cursorExpired 与新快照；事件流重建返回 streamChanged 与新快照，不续跑动作。未来、篡改或不匹配当前主体/Bot筛选的游标拒绝。恢复快照包含获准角色的连接状态和每个角色最多100条操作摘要；更多结果由同源 nextCursor 分页，完整终态结果仍使用 status 默认非消费式读取；显式确认安全终态后可释放记录。

管理层 createAuthorizedPlayerEvents 只接受拥有 player 角色的已签发 Web 身份。它按明确 Bot 集合过滤，在每次交付前后核验身份，到期、退出或撤权立即清空所属订阅。一个 application 不能在不同 Web 身份间复用，避免共享操作历史；manager、developer、viewer 不隐含 player 权限。

此端口不是新增玩家工具。进程内 application.events 保持同步 open/snapshot；worker application.asyncEvents.open 提供同一语义的单 Bot 异步桥接，由同一 Web 授权包装复核。现有本机 HTTP 的 [WebSocket 入口](web.md#本机业务事件-websocket)和协商启用的 MCP 资源订阅消费该端口，管理/开发专用事件和持久化恢复仍待接入。
