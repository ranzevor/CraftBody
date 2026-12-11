# Java 1.21.1 健康与能力原语

[健康原语](../../src/world/playerVitals.js)与[能力原语](../../src/world/playerAbilities.js)使用[公共契约](../../src/contracts/player-state.js)，分别保存客户端镜像、最近原始输入及来源。依据为[官方玩家证据](../../research/protocol/player-java-1.21.1.md#健康饥饿与能力)，连接接入按[玩家同步契约](player-state.md)实施。

## 输入与生命周期

固定字段经[共同记录读取器](../../src/contracts/data-record.js)验证；普通或null原型对象可用，自有数据字段可不可枚举。Proxy、访问器、继承字段及额外字段拒绝。属性原语也复用这一结构机制，各原语继续验证自身字段语义。

health、saturation及能力速度必须是已解码的完整f32，接受NaN、Infinity和−0；未归一Number拒绝，不在领域内静默舍入。food为signed32，flags为signed8，整数零归一为Java零。gamemode是装配方按官方GameType规则解释后的0..3；SpawnInfo原始越界编号先解释并另存来源。

sequence由装配方签发，表示包接收线序，是严格递增安全整数，允许跳号。健康与metadata健康共用一个包下界；能力与模式更新共用另一个下界。applyMetadataEntry另保存该包中的entryOrdinal，使用整包数组位置而非字段索引或健康出现次数。同sequence只接受上次成功条目入口之后更大的非负安全整数ordinal；更大sequence允许ordinal从零重计。健康包与旧metadata入口仍要求更大sequence，成功后清除同包续项资格。失败不消费包线序或条目位置。协议生命周期revision不是接收线序。连接、配置、实体及迟到工作资格在调用前核验；动作取消不会清空合法服务器状态。

实例和冻结快照相互隔离。dispose首次返回true，重复返回false；关闭后的入口先拒绝调用，已有结果及其他实例继续有效。固定标量不使用属性集合预算。

## 健康与食物

| 入口 | 行为 |
| --- | --- |
| createPlayerVitals(maxHealth=20) | 建立resetPos后的健康和新FoodData：food=20、saturation=5；服务器输入记录为空 |
| applyHealth({sequence,health,food,saturation,maxHealth}) | 原子记录健康包；health执行setter，food与saturation直接赋值 |
| applyMetadataHealth({sequence,health}) | 已匹配自身实体的metadata健康直接写镜像；保留最近健康包与食物来源 |
| applyMetadataEntry({sequence,entryOrdinal,health}) | 按包内位置逐次直接赋值；同包重复健康分别生效，来源与最近原始输入保存entryOrdinal |
| snapshot() | 返回client、lastHealthInput、lastMetadataHealthInput及lastSequence |
| respawn(maxHealth) | 新独立镜像，健康为新maxHealth、food=20、saturation=5，清空旧健康输入与同包续项资格；保留包线序下界 |
| dispose() | 关闭所有新调用 |

maxHealth来自当前[属性有效值](player-attributes.md)，范围1..1024，先转f32再执行下界比较及Math.min。健康超过上界归maxHealth，负值归0，范围内−0保留，NaN仍为NaN。raw健康包记录保存原值；对应serverHealth来源保存本次最大值和线序，metadata/default来源不含最大值字段。属性变化本身不自动夹取已有健康。

metadata健康绕过setter，例如maxHealth=20时metadata health=50仍为镜像50，后续健康包health=50才归20。条目入口同包health50→5时两次分别保存，不能只保留后项或为每项虚构新packet线序；普通入口的来源与raw形状不增加entryOrdinal。metadata不能补齐food/saturation。饱和度的非零变化不保证立即发包，lastHealthInput只陈述最近接收值。新默认也不构成新实体健康包证明。伤害动画、受伤计时和其余metadata在完整玩家领域中接入。

## 能力与模式

| 入口 | 行为 |
| --- | --- |
| createPlayerAbilities(gamemode=0) | 新Abilities先应用SURVIVAL，再应用首次模式 |
| applyAbilities({sequence,flags,flyingSpeed,walkingSpeed}) | 原子覆盖四种能力和两个速度，不改变mayBuild |
| applyGamemode({sequence,gamemode}) | 应用模式规则，保留速度；creative保留原flying |
| snapshot() | 返回gamemode、client、逐字段sources、最近能力/模式输入及lastSequence |
| respawn(nextMode) | 新Abilities先应用旧模式，再应用新模式；旧raw能力输入标为previousEntity保留 |
| dispose() | 关闭所有新调用 |

flags低四位依次为invulnerable、flying、mayfly、instabuild；未知高位保留raw signed byte，不增加权限。flying=true、mayfly=false也按原值应用。两个速度直接保存完整f32；mayBuild由模式决定。

| 模式 | invulnerable | mayfly | instabuild | flying | mayBuild |
| --- | --- | --- | --- | --- | --- |
| survival | false | false | false | false | true |
| adventure | false | false | false | false | false |
| creative | true | true | true | 保留原值 | true |
| spectator | true | true | false | true | false |

来源跟随实际修改字段；creative未修改flying时保留先前来源。首次creative的flying=false，来源为SURVIVAL；旧creative且flying=true重生到creative后，新镜像flying=false；旧spectator重生到creative后，新镜像flying=true，来源为本次应用的旧模式。

重生不复制旧能力镜像或速度，速度恢复Math.fround(0.05)、Math.fround(0.1)。前置服务器输入及线序保留为previousEntity；后置包到达才创建新server记录并覆盖镜像。多次重生从当前模式构造，旧raw输入不会重放。

## 装配与回归

玩家领域核验自身身份和范围后转换显式输入。健康调用从本轮属性读取maxHealth；重生先复制属性，再建立健康与能力镜像。配置重入创建新实例，不沿用旧实体输入。五项同步、死亡及具体动作资格由玩家装配计算；异常真实值不能补默认后开放控制。玩家投影使用游戏状态、具体原因和动作，原始编号和字段来源经工程渠道使用。

[健康回归](../../tests/player-vitals.test.js)、[能力回归](../../tests/player-abilities.test.js)、[标量边界](../../tests/player-scalar-boundaries.test.js)与[共同结构回归](../../tests/data-record.test.js)覆盖数值、模式、前后置输入、重生、恶意对象、失败原子性、关闭及实例隔离。[包内健康线序回归](../../tests/player-metadata-health-order.test.js)核验重复健康、tuple回退、普通入口隔离、失败恢复及重生拒绝旧包余项。完整玩家装配、受控TCP及Java服务端场景继续按对应原语契约验收。
