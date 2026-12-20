# 物品规则查询

query_rules/items 和 query_rules/item 读取 Minecraft Java 1.21.1 的1333个内置物品原型。数据来自版本匹配的官方客户端共享 Item.components，由 DataComponentMap.CODEC 和 RegistryOps 导出，协议767、DataVersion3955。每次响应都带 scope: builtin_defaults、gameVersion: 1.21.1、serverOverrides: unobserved。

这些字段表示固定默认值，不代表连接中的物品、服务端数据包覆盖或可执行配方。库存仍按自己的网络身份、组件支持和 materialize 条件处理。原型中的空 charged_projectiles 也不证明任意递归物品差量已可解析。

例如，普通面包的 `minecraft:food` 默认营养值为 5，饱和度为 6。[进食](player-api.md#进食)按背包中该物品应用服务器组件变更后的实际值选择和结算。若服务器移除了食物组件，角色不会按面包的默认值进食。

`can_always_eat` 标志单独出现时不能让普通食物在饥饿已满时进入特殊食用流程。点名的普通或附魔金苹果须与对应原版的 `minecraft:food` 一致。允许饱食使用时还须检查完成事件、库存净减和新增效果。

库存按实际生效的组件比较物品。省略的默认食用时长、满饥饿可食用标志和效果字段，按 1.21.1 默认值解释。饱和度、食用秒数和效果概率按游戏的单精度值比较。转换物同时比较数量和有效组件。指定汤的 `minecraft:food.using_converts_to` 为 `{"id":"minecraft:bowl"}` 时，按单件碗的完整默认组件匹配，多个碗或修改过组件的碗均不满足该条件。工具规则中的单方块与只含该方块的直接集合等价，方块标签仍按标签单独比较。

## 调用

通过[MCP或HTTP玩家入口](player-api.md)调用同一个 query_rules 工具：

~~~json
{"intent":"items","query":"diamond","limit":20}
~~~

query最长100个Unicode字符，接受完整资源位置、原版资源名、英文或简体中文基础名称及片段。匹配前归一全角字符、大小写、下划线与空格。limit默认50，范围1至100。响应提供 total、matched、match、items、nextCursor、complete 和 truncated；total是全部1333物品，matched是本次选择的候选数。items含ID、中英文names、默认最大堆叠数、默认最大耐久、默认稀有度与组件名称。nextCursor不为空时，用相同应用的游标继续查询；如另外传query或limit，须与原条件一致。最多保留128个后续页，超出会使最早游标过期。重读同一有效后续页得到相同数据和后续游标。truncated为true表示本页仍有候选未返回，complete为false，须用nextCursor续页；不会把截取后的数量当作全部匹配数。

match为exact时，候选与资源身份或基础名称精确匹配；没有精确匹配时，片段及相近拼写作为suggestions返回，调用方须选择具体ID。完全未找到为not_found，候选为空；空白查询为all。建议不会自动转成某个物品的确定身份。例如“钻石剑”、“Diamond Sword”和diamond_sword都能精确查询，dimond sword作为拼写建议。

~~~json
{"intent":"items","cursor":"opaque-cursor"}
~~~

单项查询接受完整资源位置或省略 minecraft 命名空间的原版名称：

~~~json
{"intent":"item","item":"diamond_sword"}
~~~

已知物品返回 status: known 和 item，包含names、defaultMaxStackSize、craftingRemainder、defaultComponents。未知命名空间中的合法ID返回 status: not_found 和 item: null，不构造默认物品。names来自官方Item.getDescriptionId基础翻译键的en_us与zh_cn资源，覆盖1333项；它不渲染实时药水、附魔或自定义名称。defaultComponents保留官方持久化编码中的名称和结构；这是固定原型的闭合输出契约，不是通用组件输入接口。耐久上限不会扣除实时损伤，食物和工具数据也不构成服务端效果承诺。

查询无需游戏连接。可选roleRef必须属于调用方；指定角色的游标由对应worker应用持有，无角色查询由主进程应用持有，不能互相续页。应用关闭或重启后须重新查询。

## 从本地官方资源生成

首次使用物品规则、连接游戏或运行完整回归前，在 CraftBody 安装根目录准备 Java 21、支持 `--release 21` 的 javac，以及用户已安装的 Minecraft Java Edition 1.21.1 客户端及其运行库。打开启动器的 `assets/indexes/17.json`，找到 `objects["minecraft/lang/zh_cn.json"].hash`。中文语言文件位于同一安装的 `assets/objects/<哈希前两位>/<完整哈希>`。英文由生成器直接从客户端 JAR 的 `assets/minecraft/lang/en_us.json` 读取。

将下例的路径换成本机实际文件。使用 `--libraries` 指定启动器的 `libraries` 根目录或清单所列的 30 个 JAR 所在目录。Java 工具不在默认路径时，可另加 `--java` 和 `--javac` 指定可执行文件。

~~~sh
npm run rules:generate -- --client "/path/to/1.21.1.jar" --chinese "/path/to/assets/objects/xx/hash" --libraries "/path/to/libraries"
npm run rules:data
~~~

[Java 探针](../research/protocol/probes/ItemDefaultsProbe.java)从该客户端观察默认组件。生成器核对来源清单登记的原件和结果摘要。清单中的不同中文资源修订会生成逐字节相同的 1,333 项物品名称。观察、运行原型和双语名称写入本次安装的 `var/item-rules/1.21.1/`。源码随附[组件来源清单](../research/protocol/reference/item-defaults-java-1.21.1-sources.json)和[名称来源清单](../research/protocol/reference/item-names-java-1.21.1-sources.json)。完整回归逐项比对 1,333 个原型及译名。干净安装中，缺少本地数据的物品查询会返回 `OBSERVATION_UNAVAILABLE` 并提示运行生成命令；生成完成后，可在仍运行的服务中重新查询；因自动连接缺数据而已退出的服务可重新启动。

## 分发范围

本项目核对了 Mojang/Microsoft 关于原创工具、游戏内容及社区额外许可的条款，未确认涵盖上述两组完整导出数据的第三方公开分发授权。源码包交付生成工具、来源标识、校验摘要和项目测试。用户自备的游戏文件和生成的数据留在本地安装中。[Minecraft EULA](https://www.minecraft.net/en-us/eula) · [Minecraft 使用指南](https://www.minecraft.net/en-us/usage-guidelines) · [项目许可范围](../LICENSE-NOTICE.md)
