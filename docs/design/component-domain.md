# Component 领域解码与文本上下文

本契约用于实现 Java 1.21.1 的完整 Component、FLAT Component 与 ItemStack 互递归。根结构、内容字段和 Style 的具体规则见[领域依据](../../research/protocol/component-java-1.21.1.md)，实际解码与展开对照使用[完整组件参考](../../research/protocol/component-text-java-1.21.1.md)。现有[JSON](component-json-decoding.md)、[NBT](component-nbt-ops.md)、[文本数值与 SNBT](component-text-decoding.md)提供读取基础；[内容解码入口](component-domain-decoding.md)已保存六内容族、Style、siblings、参数、separator 及[文本/实体 Hover](component-hover.md)的真实递归；完整权威观察须在下述依赖全部装配后接入。

## 上下文与依赖

同一个领域上下文贯穿 Component、ItemStack、DataComponentPatch、物品组件及所有递归分支。它持有下列内部端口：

| 端口 | 责任及缺失处理 |
| --- | --- |
| 已签发的累计预算与 CODEC control | 所有源树、转换、失败尝试及递归共用节点、文本、工作量与父深度；不能重建额度 |
| 源 Ops | 明确 JSON 或 NBT；NBT Tag 绑定当前 Ops 实例，JSON 树绑定同一签发预算；类型不匹配转成签发数据错误 |
| 内建注册快照 | ITEM、ENTITY_TYPE、ATTRIBUTE、MOB_EFFECT 等固定版本名称查找；与动态 holder/tag 查找分开 |
| 注册输入模式与查询实现 | 显式区分 plain Ops 与 RegistryOps；真实 holder/tag 查询实现始终装配，按具体 payload 决定实际查询 |
| ItemStack CODEC | FULL、SIMPLE、SINGLE、Patch 与默认组件的实现；缺失是硬接线错误 |
| 文本上下文 | [已签发语言与按键端口](component-text-context.md)保存 Language 身份、模板与首次 Supplier；legacy getString 沿原预算，真实资源及会话所有权由适配器装配 |
| 表达式解析器 | selector、score.name、NBT 路径、entity/block 数据源；沿用[原字符串游标](component-expressions.md)，保留原表达式及实际编译结果 |

这些端口由适配器装配，不作为玩家 MCP 参数。上下文按实际解码调用和所属会话持有；注册、语言与按键解析器不通过可变全局状态跨 Bot 共享。

切换 JSON、NBT、SNBT 或 FLAT 字符串表示时，新源读取器沿用同一预算、注册 provider 和文本上下文。新树与转换结果分别计费；原源树的 Null、数值词素、Tag 宽度和未知字段不能为方便递归而提前删改。

ItemStack 与 Component 通过显式互递归端口关联：Component 的 show_item 调用 FULL/SIMPLE；物品 custom_name、item_name、lore 与书本调用 FLAT Component；bundle、projectiles、container 继续调用对应物品 CODEC。组合复用当前父上下文，不另建顶层任务或解析预算。

[物品结构读取](../../src/adapters/minecraft/itemStackEnvelope.js)沿同一领域源与累计预算解析 FULL、SINGLE、SIMPLE 的内建非空气物品名称、数量及 Patch 键。移除项校验映射载荷，添加项保留所属 Ops 的原始值，重复规范化键和 transient 类型拒绝。结构不替代各组件持久化 CODEC、物品默认组件或严格堆叠校验；未完成真实组件解码前不得用于库存的完整 ItemStack 回调、show_item 或同步资格。

注册查询实现始终装配，输入模式显式区分 plain Ops 与 RegistryOps。plain Ops 或合法 RegistryOps 没有目标 getter 时，按实际 RegistryFixedCodec 产生数据失败，可进入对应的 optional/alternative；项目查询或物品实现缺失、provider 失效与来源错误则为硬错误。内建名称查找不依赖动态 getter；空附魔或空 HolderSet 的准入与非空查询分别判断，不能强制执行本次 payload 未发生的查询。

## 领域源端口

[createComponentDomainOps](../../src/adapters/minecraft/componentDomainOps.js)创建冻结的 JSON/NBT 领域端口。kind、root、budget 和 control 来自内部装配，私有签发检查先于字段读取；复制对象、外来 Ops、访问器和 Proxy 不能替代该端口。JSON root 必须属于当前签发预算，NBT root 在同一预算内建立隔离快照。后续读取得到的树、列表与转换值继续受所属源端口约束。

端口提供 readString/readBoolean/readNumber/readMap/readField/readList、NBT 专用 readCompoundString、createList、六种 numberTo 转换及 convertToJava。它们直接转接所属 [JsonOps](component-json-decoding.md)或 [NbtOps](component-nbt-ops.md)，不统一抹掉源差异：JSON 的可选 null 查找为缺失，Boolean 严格读取；NBT 的 Boolean 按 Number.byteValue 判定。NBT 仅将私有签发的类型不匹配转为数据失败；来源、结构、预算和工程异常仍立即传播。生成列表实际物化且沿当前预算计费。

领域源端口是颜色、事件及组件内容递归的读取基础。[文本上下文与 plain FLAT](component-text-context.md)使用真实领域值；注册 provider、ItemStack、默认资源和完整上下文仍须按字段装配，不能以 Ops 或夹具代替。

## 领域值与解析顺序

解析输出完整的内容、Style、siblings、事件及递归参数，不能仅保存 getString 后的文字。文字相同不证明两个 Component 在样式、参数或事件上等价。

根 List 复制首项完整内容与样式，并保留首项已有 siblings 后追加余项。Map 按内容、extra、Style 的顺序解码；内容先按 typed/fuzzy 选择内容族，公共字段错误不重新选择内容族。前项数据错误不短路后项解码；硬异常立即传播。官方 map/applicative 可继续用 partial 执行构造，但带 partial 的数据错误仍不能发布为完整成功值。[组合控制](component-codec-control.md)提供同预算签发的 partial、纯映射、后继解码与非短路 record；record 的错误说明按字段反序合并，实际解码顺序不变。[内容入口](component-domain-decoding.md)以显式执行栈落实该顺序，512 层组件不消耗随深度增长的 Node 调用栈；fuzzy 全失败产生统一无 partial 错误，丢弃各分支的说明及 partial。

with 中 Component 的字符串折叠仅根据 literal、无 siblings、Style.isEmpty；不根据最终文字、实际颜色效果或空 hover 内容判断。

with 的 primitive 分支完整执行 ExtraCodecs.JAVA，再过滤 String、Boolean、Number。List、Map 和 primitive List 均先完成转换；它们自身不能通过标量过滤。PASSTHROUGH/Dynamic 将直接 Java null 输入归一成源 Ops.empty，因此 with:[null] 是数据失败；JsonOps 直接 convertToJava(null) 和容器内部 Null 的硬异常规则保持独立。转换失败后只对签发的数据错误尝试 Component 分支。

UUID 数值分支先于字符串分支。数值流先检查全部元素的 Number 类型；全部合法后惰性执行 intValue，最多消费五项，再要求四项。第五项坏 Number 可产生硬异常，第六项不会转换；存在 String/null 时先发生类型数据失败。超过四项的全数值集合保留首四项 UUID partial，整体仍为数据失败。数值与字符串用 control.withAlternative 保留首 partial 优先级；[领域 UUID 入口](component-identifiers.md#实体-uuid)沿已签发 DomainOps 与当前预算执行，原独立 NBT 辅助函数不能替代该线序。NBT 的已知数值数组可以利用类型与长度信息，但不能把这个快路径直接套给 JSON。

纯 mapper/constructor 的故障不能被数据分支回退掩盖；对应 Java 异常在其实际领域入口决定捕获范围。

表达式构造只捕获官方对应的 CommandSyntaxException，保留原文字并将编译结果置空；不追加原版入口没有的完整消费检查。其他构造异常仍须区分。例如官方 nbt:"[" 的固定向量抛出 StringIndexOutOfBoundsException，不能把所有非法路径统一改为可忽略语法错误。

## Style、颜色与点击

Style 的字段解码顺序固定为 color、bold、italic、underlined、strikethrough、obfuscated、clickEvent、hoverEvent、insertion、font。字段全部使用严格可选语义，JSON null 按缺失处理；前项数据错误仍须访问后继字段，最终消息按字段反序合并，硬异常在实际读取时立即停止。

五个 Boolean raw 字段以 null 表示未指定，显式 false 保留且使 Style 非 EMPTY。原始 font=null 与有效 getter 默认 minecraft:default 分开；显式默认 font、空 insertion 和 false 都不能折叠成 EMPTY。父样式只补未指定字段。

同一领域上下文的全十字段 null 样式须归一为同一个 EMPTY；跨 JSON/NBT/SNBT 表示转换仍使用该上下文。isEmpty 按规范对象身份判断，不能按显示效果折叠 false、空 insertion 或显式默认 font。child EMPTY 复用 parent，parent EMPTY 复用 child，其他继承仅补 child 的 null 字段。工厂与继承需核验同作用域签发叶值；实际存在 hover 而真实递归端口未装配时必须硬失败。[Style 核心端口](component-style.md)已实现十字段解码、规范 EMPTY、有效 getter、父子继承与文本/实体 Hover；物品 Hover、事件写出与完整权威观察仍须实际装配和验收。

严格可选字段出错时，官方 OptionalFieldCodec 保留错误，并从内部结果生成 Optional partial：内部无 partial 时为 Optional.empty，内部已有 partial 时保留为 Optional.of(innerPartial)。Style 继续用这些可选值构造 partialStyle。例如 JSON 输入中 color:"RED" 与合法 font 同时存在时，partial 保留 font 且 color=null；仅 JSON bold:1 时 partial 为 Style.EMPTY，结果仍为数据失败。组合使用 control.strictOptional 与 unwrapOptional 保留真实 Optional 包装、内部 partial 路径与同预算私有失败记录；构造器以解包值 ?? null 形成原始未指定字段，false 和空串保持原值。不能用裸 null/undefined 作为 partial，也不能读取可变 error.message 重新签发。decodeComponentStyle 已沿这些组合构造同预算签发的完整或 partial Style；实际存在 hoverEvent 时抛出缺少生产端口的硬错误，不用占位值替代真实事件。

[颜色与点击叶端口](../../src/adapters/minecraft/componentStyleScalars.js)沿同一 DomainOps 解码：

| 端口 | 完整领域与准入 |
| --- | --- |
| decodeComponentTextColor(ops,input) | 冻结 {value,name}；16 个精确小写命名色保留 name，十六进制色的 name 为 null |
| createComponentTextColorRgb(signed32,budget) | 按 Java int 构造截取低 24 位；仅接受 signed32 整数，不替代文本颜色准入 |
| serializeComponentTextColor(color,budget) | 仅接受同预算签发颜色；命名色返回名称，数字色写为 # 加六位大写十六进制 |
| decodeComponentClickEvent(ops,input) | 冻结 {action,value}；按 action 后 value 非短路解码，两字段都需要原始字符串 |

以 # 开头的色文本先按 Java signed32 radix16 解析，再检查 0..0xFFFFFF。正号、负零、长前导零及 Java 支持的 BMP Unicode 数字保持原语义；不使用六位 ASCII 正则或 unsigned32 解析。命名 red 与数字 #FF5555 即使 RGB 相同仍保持不同身份和规范写出。十六进制临时词素在切片前按真实 UTF-8 预占，领域记录、失败说明和序列化生成沿当前预算累计。

点击 action 只允许 open_url、run_command、suggest_command、change_page、copy_to_clipboard；open_file、未知名称及类型错误为无 partial 数据失败。value 保留空字符串、全部 UTF-16 单元及原始内容，change_page 不强制转页码；解码不执行 URL 或命令。数据失败继续读取另一个字段，空映射的错误顺序为 value 后 action。事件规范写出与直接构造需后续端口验收。

[398 项官方参考](../../research/protocol/style-events-java-1.21.1.md)固定完整叶值、规范写出及可空 Style partial；[叶回归](../../tests/component-style-scalars.test.js)核验颜色 165 项与点击解码 101 项，共 101 个成功值和 165 个无 partial 数据失败，覆盖 JSON、SNBT、wire 与五个直接 RGB 构造。颜色同时核对 name、RGB、UTF-16 和 serialize；点击核对 action 与原始 value。[边界回归](../../tests/component-style-scalars-boundaries.test.js)检查源差异、签发隔离、冻结、非法构造及三个额度临界值。[Style 字段回归](../../tests/component-style.test.js)核验 126 项：74 完整成功、45 有真实 partial 数据失败、七个根结构无 partial 失败；[167 项官方继承对照](../../research/protocol/style-inheritance-java-1.21.1.md)核对父子覆盖、EMPTY 快路径、非空同对象生成与 partial。六个直接点击构造、非空 hover 和完整 Component 继续按对应范围实施；字段及继承对照不替代完整组件验收。

## Hover 与表示转换

[Hover 入口](component-hover.md)先执行整个现代 dispatch CODEC，数据失败后再执行整个 legacy dispatch CODEC；各分支先解码 action 再读取 contents/value。第二完整成功覆盖首 partial，双失败保留实际 partial 优先级；各 legacy 转换入口的捕获范围另行判断。

- legacy entity 的官方入口捕获 Java Exception，包含其 getString、SNBT、name JSON/Component、type 与 UUID 处理。只转换明确对应的官方异常；项目预算、来源、签发身份和接线错误继续传播。name/type/id 使用 CompoundTag.getString，缺字段或非 StringTag 返回空字符串，不能改用现代 required/readString。name 先形成 DataResult，随后仍读取 type/id，最后 map 构造；后继异常可覆盖之前的数据失败。
- legacy item 只捕获 CommandSyntaxException；其他构造异常继续传播。旧 Count/tag 不替代 FULL ItemStack 的 count/components。
- legacy entity 可在合法但未知类型名上取得默认 pig；现代实体类型查找拒绝未知名称。
- legacy 不统一要求 RegistryOps 存在。JSON/NBT 切换保持 provider 身份，按实际递归 payload 判断查询需求。

legacy show_item/show_entity 先对完整 value Component 执行 getString，再解析生成文本；不在这一链路执行世界 resolve。legacy show_text 直接保留完整 Component，和现代 show_text 一样不执行 getString。show_text、show_entity.name、ItemStack 和 FLAT Component 的互递归均沿用当前父上下文。

## 无世界文本展开

[文本展开入口](component-text-context.md)按内容及 siblings 的顺序拼接原 UTF-16 文本。Style、click 与 hover 不贡献字符；selector 输出原表达式，score 与 nbt 的内容贡献空文本。separator、目标实体、分数与 NBT 数据的实际世界解析属于独立 resolve 操作。

翻译先取当前 Language 模板，未知 key 才使用 fallback 或 key。语言资源加载的 %d/%f 归一与 fallback 保持区别。模板分解完整结束后才访问子 Component；非法格式、索引溢出和越界回退整模板原文，不能因此吞掉实际访问子节点时产生的硬错误。数值参数使用明确 Java 类型的[格式化入口](component-text-decoding.md#java-数值文本)。

翻译分解缓存按 Language 身份更新。同一身份下修改模板不等于缓存失效；更换身份才重新分解。keybind 保留首次取得的 Supplier，后续调用仍访问该 Supplier；resolver 更换影响新 Component，不替换已持有的 Supplier。缓存按实例持有，读取和生成仍受本次调用的资源边界约束。

legacy 展开属于当前解码过程，沿用其预算。根完整状态由私有完成标记签发，partial 不能通过公开字段伪装。独立新展开入口只接受完整根；在新请求预算内预占输入及复用缓存的冻结持有结构，不消耗旧来源预算。文本上下文保留所属实例的缓存，请求分别持有预算和遍历状态。不能将旧 raw Ops 改绑新预算、遗漏缓存计费、转移半成品或重启仍在执行的父解析。

## 接入与验证

完整准入依次核对六个内容族、typed/fuzzy、首项复制、Style、现代/legacy events、参数转换与折叠、FLAT 长度、表达式构造和注册条件；逐项对照官方完整成功、数据错误及硬异常。模板、Language/keybind 缓存和匿名 NBT 加载另对照实际展开结果。

运行回归同时检查共享预算、失败前缀、重复操作、冻结、源隔离、递归释放及缺失依赖。ItemStack 夹具回调只验证组合边界；正式物品组件、注册查找和互递归未完成时，不作为完整 Component 或真实游戏的可用证明。

metadata 与物品字段装配完整领域准入后再写入权威观察；玩家端仅取得游戏操作需要的内容和结果。官方 DataResult 原文、异常类、内部表达式状态和探针记录留在工程验证渠道。
