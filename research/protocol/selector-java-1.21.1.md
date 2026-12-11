# Java 1.21.1 实体选择器构造参考

本参考直接调用官方 EntitySelectorParser.parse，保存解析状态、选项可用性、EntitySelector 字段及谓词闭包的实际捕获数据，用于选择器构造兼容回归。官方实体类型目录由 BuiltInRegistries.ENTITY_TYPE 独立采集。

## 来源与复跑

- [原创探针](probes/SelectorProbe.java)
- [固定输入](reference/selector-java-1.21.1-inputs.json)
- [官方结果](reference/selector-java-1.21.1-results.jsonl)
- [来源、运行时身份、实体目录与许可](reference/selector-java-1.21.1-sources.json)
- [独立复跑器](../../tools/replay-selector-java-1.21.1.mjs)

Minecraft Java 1.21.1 官方 client.jar 与 client mappings 的字节身份分别固定。运行时为 Eclipse Adoptium Java 21.0.12.1+1-LTS；47 个核心类固定 major65、字节数与 SHA-256，涵盖数字、字符串、反射、集合、UUID、Unicode 字符分类与闭包构造。实际 classpath 的 30 个 JAR 与已有 5 份许可原文同时核验。

固定输入共 346 项：153 项成功、193 项 CommandSyntaxException、0 项解析硬异常。全部 21 个选项覆盖单项、重复、非法值和缺最终闭合；另覆盖六种选择器、禁用选择器、名字与 UUID、否定组合、空 map、重复键、内部逗号、EOF 截断、极端数值、UTF-16、非零起点和 513 层 NBT matcher。12 项从非零游标开始，11 项成功保留剩余文本。

```text
node tools/replay-selector-java-1.21.1.mjs --client <client-1.21.1.jar> --mappings <client-mappings.txt> --libraries <研究库目录> --java <Java21路径> --javac <编译器路径>
```

复跑器先验证四项独立固定摘要、官方输入及实际 classpath，清除 Java 环境注入变量，重新编译探针。随后分别核验运行时、选项注册信息、实体目录，再逐项、逐字节比较归一为 LF 的 JSONL。产物位于系统临时目录下的 `craftbody-reference/selector-java-1.21.1-replay/`。

| 固定文件 | SHA-256 |
| --- | --- |
| SelectorProbe.java | 09ea431518cc74d67d0f9ded6befdcf5e6891f955c7e353db23d6de0370829c5 |
| selector-java-1.21.1-inputs.json | 7ad7a710c1e390285c19e7e04c754c4c9a33dae06857b7d53c139f3617696c3d |
| selector-java-1.21.1-results.jsonl | 7deb1e7496f1d2e0e789fd146a6ff89bda7389673a220fd61ee7aa4aaa2acdd1 |
| selector-java-1.21.1-sources.json | 04be18614964841eaf35dac9d546aad663fc55b3a1cbe7d6bbf93cc61db29254 |
| replay-selector-java-1.21.1.mjs | f687dfac26b1ce7161080349e21c7e121fba07aa02ac5ae488df1f94dfabbbf6 |

## 官方入口与观测

映射中 hj 为 EntitySelectorParser，hi 为 EntitySelector，hk 为 EntitySelectorOptions，hk$b 为 Option。构造为 hj(StringReader,boolean)，解析为 hj.t()；hj.a() 构造结果，hj.I() 在成功解析后依次加入 x rotation、y rotation 和 level 谓词。SelectorContents 的 yi.a(String) 使用允许选择器的新 reader，仅捕捉 CommandSyntaxException。

每行保留 raw/rawUnits、initialCursor、allowSelectors、最终 cursor、consumed、remaining/remainingUnits。before 与 after 保存构造前后解析器字段、谓词列表和全部选项 canUse；成功行另保存 compiled。异常行保存实际异常类型与消息，语法异常另保存 rawMessage、exceptionCursor、context。若游标超出原文范围，切片字段为 null，原始游标仍保留。

canUse 是官方 Option 对当前解析器执行的真实检查。实体谓词、位置函数和排序函数均未调用。闭包 role 由单选项官方构造校准 Class 身份，再反射实际非静态捕获字段；输出排除不稳定的合成类名、地址与 VM 序号。level 与 coordinateOverrides 捕获解析器时，只抽取真实 level 或 xyz 上下文。谓词顺序和全部实际参数保留。

浮点值记录实际 Java 包装类型、十进制表示及 IEEE 原始位；NBT matcher 使用迭代宽度优先的 Tag 快照，保留类型、子项、数组元素、字符串单元和容器深度。map 快照按键的 Java String.compareTo 排序以稳定输出；解析时的重复键覆盖仍按官方实际结果保留。排序是观测规则，不能转成解析规则。

所有输出代理单元转义为 JSON `\uXXXX`，防止 UTF8 PrintStream 将孤立代理替换为问号。原文、名称、捕获字符串与错误位置均按 UTF-16 单元处理。

## 入口默认值与原文

| 入口 | maxResults | order | includesEntities | exact type | 初始谓词 |
| --- | ---: | --- | --- | --- | --- |
| @p | 1 | nearest | false | minecraft:player | 无 |
| @a | 2147483647 | arbitrary | false | minecraft:player | 无 |
| @r | 1 | random | false | minecraft:player | 无 |
| @s | 1 | arbitrary | true | 无 | 无 |
| @e | 2147483647 | arbitrary | true | 无 | alive |
| @n | 1 | nearest | true | 无 | alive |

@s 的 currentEntity=true，其余为 false。@n 是 Java 1.21.1 的有效入口，不能以旧版本规则拒绝。allowSelectors=false 在消费 @ 前产生语法异常，普通名字与 UUID 仍使用正常分支。

解析不 trim，也不要求全部消费。选择器种类字符后必须紧贴 [ 才解析选项；`@e [name=x]` 只消费 @e。名字入口先执行 Brigadier.readString，再尝试 Java UUID.fromString，仅捕获 IllegalArgumentException；UUID 失败后要求名称非空且 UTF-16 length≤16，失败将游标回到起点。不能增设用户名正则，带引号的 @e 是普通名字。

固定向量保留 Java 21 接受的短 UUID `1-1-1-1-1`、全角及阿拉伯数字 UUID。带引号的八个 emoji 占 16 单元，成功；九个占 18 单元，失败回起点。带引号的孤立 D800/DC00 单元是有效名字。name 选项读取任意 readString 结果，源码未套用入口名字的 16 单元限制。

## 21 个选项与重复规则

hk.a() 注册选项；hk.i 是 HashMap。来源中的 registrationOrder 按官方注册调用次序保存，iterationOrder 是初始化后真实 keySet 顺序，两者不能互换。注册次序如下：

```text
name,distance,level,x,y,z,dx,dy,dz,x_rotation,y_rotation,
limit,sort,gamemode,team,type,tag,nbt,scores,advancements,predicate
```

| 选项 | 官方 canUse 条件 | 构造与重复规则 |
| --- | --- | --- |
| name | 尚无正向 name | 多次否定允许；已有否定后正向拒绝；正向后所有后继拒绝 |
| distance | 当前 bounds.isAny | 非负 double 范围；写入范围与 worldLimited |
| level | 当前 bounds.isAny | 非负 int 范围；includesEntities=false；谓词在最终化加入 |
| x、y、z | 对应 boxed Double 为 null | 每轴一次；未提供与显式零不同 |
| dx、dy、dz | 对应 boxed Double 为 null | 每轴一次；产生 AABB 并限制世界 |
| x_rotation、y_rotation | 当前 bounds 与 ANY 同身份 | 每轴一次；binary32 端点，经 wrapDegrees |
| limit | 非 currentEntity 且未 isLimited | 正整数；显式一次；入口默认上限不占此标志 |
| sort | 非 currentEntity 且未 isSorted | nearest/furthest/random/arbitrary；显式一次 |
| gamemode | 尚无正向 gamemode | 多否定允许，否定后正向拒绝；includesEntities=false |
| team | 尚无正向 team | 多否定允许；否定后正向仍允许；正向后全部后继拒绝 |
| type | exact type 为 null | 多否定允许；任一否定后正向拒绝；正向具体类型后不可继续 |
| tag | 恒为 true | 可重复；保留空字符串、否定位及谓词顺序 |
| nbt | 恒为 true | 可重复；保存真实 Compound matcher 与否定位 |
| scores | 尚未 hasScores | map 完成后占位；空 map 仍占位但不加谓词 |
| advancements | 尚未 hasAdvancements | map 完成后占位；非空才改变 includesEntities 并加谓词 |
| predicate | 恒为 true | 可重复；保存 ResourceLocation 与否定位，构造不查询谓词定义 |

type 的正向 #tag 不设置 exact type，可继续标签或一个具体类型；@p、@a、@r 已限定 player，因此 type 在这些入口不可用。正向 player 会限制 includesEntities；否定 type 在查询名称前写入 typeInverse，查询失败也保留这一副作用。

scores、advancements 和 criterion map 的重复键均最后值覆盖；这些内部 map 允许省略条目之间的逗号，也接受尾逗号。外层选项必须由逗号或 ] 分隔，并接受单个尾逗号。空 advancements map 不改变 includesEntities；空 criterion map 则是已构造 advancementCriteria 的真实空捕获。

## 官方实体目录

来源的 entityTypeRegistry 直接来自 lt.f，即 BuiltInRegistries.ENTITY_TYPE。entries 按官方 Registry 的 Iterable 顺序保存每个真实 getId 与 getKey，共 130 项、ID 0..129；minecraft:player 为 128，minecraft:fishing_bobber 为 129。keySetOrder 另存 jz.f() 的真实顺序，它不是 ID 顺序。registryKey 为 minecraft:entity_type，defaultKey 为 minecraft:pig。

构造 exact type 必须用官方目录判定名称存在，不能用 DefaultedRegistry 的缺省返回值把未知名称当 pig。类型标签只构造 TagKey，不在此入口验证世界标签内容。复跑会重新初始化官方目录并完整比较两个顺序；数据不来自候选 minecraft-data 目录。

## 数值与最终化

xyz 与 delta 使用 boxed Double。存在任意 delta 时，缺轴按零；每轴负 delta 的 AABB 区间为 [delta,1]，非负为 [0,delta+1]。没有 delta 而 distance.max 存在时，三轴均为 [-max,max+1]；仅最小 distance 不创建 AABB。位置闭包保留各轴缺失状态，未指定轴保留调用时原坐标。

rotation 使用 Float 范围和 wrapDegrees，缺失 min/max 在最终化时分别使用 0f 与 359f 再 wrap。反序 rotation 允许；极大十进制可先溢出为 Infinity，wrap 后形成 NaN，参考保留真实位模式。不得以 JS Number 的统一数值表示丢失 Float/Double 类型和符号零差异。

选项 handler 构造的谓词按输入顺序加入。成功最终化另按 x rotation、y rotation、level 次序追加，和它们在原文中的顺序无关。缺最终 ] 时不会执行最终化；已写范围、标志和已有谓词保持原状。

## 失败位置与 EOF

unknown key 在检查 = 之前被拒绝，并回到 keyStart；已存在但不适用的 key 也先于 = 检查，游标停 keyEnd。name 在已有否定后尝试正向，会先读字符串再拒绝并回到 valueStart；gamemode/type 的此类拒绝发生于值读取前。x/y/z/delta 在 readDouble 前先写 worldLimited=true；错误数值使该轴仍为 null。

固定 EOF 输入全部产生 CommandSyntaxException。scores 与 advancements 在各自 map 尚未闭合时，hasScores/hasAdvancements 仍为 false；map 已闭合但缺外层 ] 时，相应 has 标志与谓词已经写入，随后才发生 Expected end of options。不能把所有 EOF 统一转换为 bounds 硬异常，也不能回滚真实已完成的 handler 副作用。

| 固定输入 | 官方结果 | 解析器副作用 |
| --- | --- | --- |
| @e[scores={ | Expected '}' | hasScores=false |
| @e[scores={a= | Expected value or range of values | hasScores=false |
| @e[scores={a=1,b=2} | Expected end of options | hasScores=true，scores 谓词已加入 |
| @e[advancements={a={b=true} | Expected '}' | hasAdvancements=false |
| @e[advancements={a={b=true}} | Expected end of options | hasAdvancements=true，includesEntities=false，谓词已加入 |

SelectorContents 仅捕获已签发语法异常，将其保存为 compiled=null。解析硬异常、项目预算错误与上下文错误应继续传播，不能用宽泛 catch 降级。513 层 matcher 官方构造成功；项目共享深度预算的 512 上限需单独回归，超过实际剩余预算必须硬拒绝。深递归的 JVM 栈溢出依赖栈和执行条件，本参考未将其冻结为稳定逐字节向量。

## 构造与求值边界

本参考执行 SharedConstants、Bootstrap、选项注册及表达式构造，游戏服务器未启动。它没有执行世界查询、实体谓词、排序、随机选择、距离/AABB 判断、分数读取、进度读取、类型标签解析或数据包谓词求值；这些行为需要对应世界上下文与求值端口验收。

项目领域表达式应保留构造所需字段、否定位、顺序、数值类型与 matcher；探针的原版类名、反射快照、异常详情和注册诊断只用于工程回归。玩家 MCP 返回仍按玩家操作契约生成，不能直接透传本参考的诊断结构。
