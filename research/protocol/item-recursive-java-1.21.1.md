# Java 1.21.1 递归物品组件固定参考

这份参考用于实现持久化物品、书本与递归文本内容的解码器。固定输入及结果见[输入向量](reference/item-recursive-java-1.21.1-inputs.json)、[官方结果](reference/item-recursive-java-1.21.1-results.jsonl)，输入来源及研究库摘要见[来源清单](reference/item-recursive-java-1.21.1-sources.json)。

通过官方客户端公开持久化 CODEC 与 JsonOps 执行了 93 个输入：57 个完整成功、29 个 DataResult 错误、7 个抛出异常。成功记录包含官方 encodeStart 结果；Bundle 记录额外包含内容重量，Written Book 记录额外包含页数。初始化仅调用 SharedConstants.tryDetectVersion 与 Bootstrap.bootStrap，不启动服务端。本批执行范围是 JsonOps，未执行 NbtOps，也未覆盖全部组件与注册表上下文。

## ItemStack 与递归列表

| 入口 | 持久化解码规则 |
| --- | --- |
| ItemStack FULL | id 必填且非 air；count 使用 intRange(1,99).fieldOf("count").orElse(1)；components 严格可选，缺省为空 Patch |
| ItemStack SINGLE | 只读取 id 与 components，固定 count=1；输入 count 忽略，编码省略 count |
| ItemStack STRICT | 在 FULL 后增加实际堆叠上限校验 |
| ChargedProjectiles | FULL ItemStack.listOf()，列表无额外条目上限或弹药类别约束 |
| BundleContents | FULL ItemStack.listOf()，构造时计算内容重量；CODEC 无总重量 <=1 的约束 |

FULL 的 count 缺省及普通数据错误回退为 1，不能改成严格 optional 或仅在缺失时默认。向量验证 0、100、-1、字符串、布尔和对象回退；合法 99 在 FULL 中成功，而 stone 的 STRICT 99 失败。components 数据错误使整体失败；构造异常不被 count 默认吸收。FULL builder 为 cuq.b(RecordCodecBuilder$Instance)，count 字节码偏移 20–38，components 49–68。SINGLE builder 为 cuq.a(Instance)，偏移 1–39；固定 count 的构造辅助为 a(Holder,Patch)，0–10。cuq.<clinit> 21–40 建立 FULL/SINGLE，43–72 增加 STRICT 校验。

ChargedProjectiles 的 cxg.b 与 BundleContents 的 cxf.b 在各自 <clinit> 13–36 取 FULL 列表。空列表、charged 四个 stone、charged 256 项与 bundle 300 项均成功；列表中的 air 与裸物品名称字符串失败。不能用 SINGLE、STRICT、OPTIONAL 或 SIMPLE 替代这些入口。

## Bundle 重量及异常

cxf.computeContentWeight(List)（映射方法 a(List)）偏移 30–46，按输入顺序累加单件重量乘 count。cxf.getWeight(ItemStack)（a(cuq)）依次使用：

| 优先条件 | 单件重量 | 偏移 |
| --- | --- | --- |
| 存在 bundle_contents 组件 | 1/16 + 该组件内容重量，和物品 ID 无关 | 0–25 |
| 否则 bees 列表非空 | 1 | 26–52 |
| 否则 | 1 / ItemStack.getMaxStackSize() | 53–61 |

1/16 在 cxf.<clinit> 68–74 建立。实际重量包括：stone count99 为 99/64；stone 附带 32 个 stone 的 bundle_contents 为 9/16；stone max_stack_size2/count2 为 1；两件带非空 bees 的 stone 为 2；同时具有空 bundle_contents 和非空 bees 的 stone 为 1/16；bundle 移除 bundle_contents 后为 1。

Apache Commons Lang 3.14.0 Fraction 使用 Java int 分子和分母，并保留中间运算的溢出检查。mulPosAndCheck 字节码 0–26 使用 long 乘法，超过 Integer.MAX_VALUE 抛 ArithmeticException("overflow: mulPos")。addSub 的 112、275 与 multiplyBy 的 76 调用该方法。不能以无限精度分数让这些输入成功。

五个 count1 的 stone 使用 max_stack_size [97,89,83,79,73]，Bundle 构造实际抛上述异常。异常另经 FULL ItemStack、SINGLE ItemStack、Component 的 show_item hover、FLAT Component、Filterable(Component) 和 WrittenBookContent 页共六层执行，均直接传播；Filterable 向量同时提供合法 text alternative，仍不回退。项目预算、来源与代次错误也必须保持硬失败，它们的传播由实现测试验证，不属于这批官方异常向量。

## Container

ItemContainerContents（cxo.b）使用 Slot CODEC 的 sizeLimitedListOf(256)，再映射 fromSlots/asSlots。cxo.<clinit> 13–39；Slot builder cxo$a.a(Instance) 1–20 为必填 slot intRange(0,255)，23–38 为必填 FULL item。

fromSlots（cxo.b(List)）0–46 分配 maxSlot+1 个槽位并填 EMPTY；54–92 按输入顺序 set。重复 slot 合法，后项覆盖前项；长度限制按覆盖前输入列表判定，257 项重复 slot 仍失败。asSlots（cxo.f()）8–59 按槽位升序输出非空项并省略洞。slot255 成功、256 失败；255.9 转为 255，-0.5 转为 0 后再检查范围，不能提前要求 JSON 整数。

## Filterable 与书本

Filterable（arl.codec / a(Codec)）先尝试现代记录，再尝试同一值类型 T 的简单值；现代记录要求 raw，filtered 严格可选。成功现代记录优先，规范编码采用现代记录。arl.a(Codec) 0–32、记录 builder 1–30。DFU EitherCodec.decode 0–68 按顺序选择完整成功分支，69–104 处理失败及 partial；没有 Throwable 捕获。

Filterable(Component) 的 raw 或 filtered 数据错误可由简单 Component alternative 救回，向量保留这个差异。书本的 T 是 String 或 FLAT 字符串，对象不能作为该 alternative 救回错误现代记录。filtered 解码失败也使现代记录失败，不能只保留 raw。arl.resolve(Function) 在 raw 或 filtered 解析失败时返回整体 empty。

| 组件／字段 | 值类型与范围 | 缺省 |
| --- | --- | --- |
| WritableBookContent.pages | Filterable(String[0,1024])，最多 100 页 | [] |
| WrittenBookContent.title | Filterable(String[0,32]) | 必填 |
| WrittenBookContent.author | STRING，无额外长度范围 | 必填 |
| WrittenBookContent.generation | intRange(0,3) | 0 |
| WrittenBookContent.pages | Filterable(flatCodec(32767)).listOf()，无 100 页限制 | [] |
| WrittenBookContent.resolved | BOOL | false |

String 范围按 Java String.length，即 UTF-16 单元计算，并分别用于 raw/filtered。Writable 的 cya.<clinit> 13–36、builder 1–19、构造器 4–33 同时限定最多 100 页。Written builder cyb.a(Instance) 的 title 1–23、author 26–42、generation 45–67、pages 70–89、resolved 92–112。Written 构造器 4–26 只额外校验 generation。TITLE_LENGTH 常量 16 不用于持久化 CODEC；EMPTY.resolved=true 不能替代普通字段缺省 false。

Written 页是外层字符串，字符串内才是 Component 的 JSON。xb.flatCodec(int) / a(int) 0–14 包装 String[0,limit]；xb$1.decode 0–27 先读字符串，helper a(DynamicOps,Pair) 0–16 再用 Gson JsonParser.parseString 和 FULL Component.parse。原 RegistryOps 转为 JsonOps 时保留 registry lookup。上限衡量原始 JSON 字符串的 UTF-16 长度，不能改用展开文字长度、UTF-8 字节数或结构节点数。

实际 101 页 Written 成功，32767 单元原始页字符串成功、32768 失败；直接 Component 对象作为页失败；字符串 hello 通过 Gson 宽松解析成为文字组件。generation3.9 转为 3；resolved 字符串 "false" 失败。现代记录 raw 坏 JSON、filtered 合法仍失败。helper 只把 JsonParseException 转为数据错误，其他构造异常传播。Writable 页 1024 单元成功、1025 失败；100 页成功、101 页失败。UTF-16 标题边界向量使用 16 和 17 个补充字符，分别为 32 和 34 个单元。

## 复跑与维护

[探针](probes/ItemRecursiveProbe.java)从 stdin 逐行读取固定向量；[复跑入口](../../tools/replay-item-recursive-reference.mjs)校验归档、官方 client、mappings 和 30 项研究库，再编译并逐项比较 93 个结果。使用 Java 21 运行；编译器可使用 Java 17。将本地输入路径传给 --javac、--java、--client、--mappings、--libraries，研究库目录包含清单中的文件。复跑输出写入系统临时目录下的 `craftbody-reference/item-recursive-reference-replay`。

向量保存原输入字符串，不使用 Map.of 在进程中重建输入，避免 JDK 无序映射改变错误文字与输入顺序。JSONL、Java 与清单使用 LF 后固定摘要；修改向量需同步探针、结果、来源、数量及复跑摘要。

官方 client 与 mappings 来源 URL/摘要在来源清单；mappings 头部权利声明及研究库许可保留于[许可原文目录](license-notices/sources/java-item-recursive-1.21.1/)。Minecraft 输入用于本地协议研究，不把官方游戏代码归入项目许可证。DFU 许可原文来自 upstream master；它证明取得的许可文本，不冒充 8.0.16 标签快照。Gson 许可来自 2.10.1 标签；Commons Lang 3.14.0 LICENSE/NOTICE 从对应 JAR 提取。来源清单记录逐库官方 URL、SHA-1、字节数和 SHA-256，以及许可文本的原始名称、URL（适用时）、字节数和摘要。这些研究库不增加项目运行依赖。
