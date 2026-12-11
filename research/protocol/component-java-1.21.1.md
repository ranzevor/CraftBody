# Java 1.21.1 Component、Style 与 ItemStack CODEC 依据

本文供协议与领域数据实现核对 Java 1.21.1 / 协议 767 / DataVersion 3955 的 Component 准入、样式、交互事件、物品组件补丁及指定持久化 payload。NBT 类型与 Java Number 转换依据见 [Component NbtOps](component-nbt-ops-java-1.21.1.md)；本文件补齐 NBT 读取之后的 CODEC 语义。

## 固定输入与证据层级

| 输入 | 本地路径 | 字节数 | SHA-256 |
| --- | --- | ---: | --- |
| 官方客户端 | `var/tmp/registry-java-1.21.1/client-1.21.1.jar` | 26836906 | `499f6897d1837516680f3114072d8106e11c9adcd933fe5cf051b551089b0c99` |
| 官方客户端 mappings | `var/tmp/registry-java-1.21.1/client-mappings.txt` | 9598610 | `140c47931cccc8fc9e4c22d7603e2d714d1a953a146f51ea7397d95c955536ec` |
| 官方 bundle 内 DFU 8.0.16 | `var/tmp/nbt-java-1.21.1/META-INF/libraries/com/mojang/datafixerupper/8.0.16/datafixerupper-8.0.16.jar` | 724313 | `ffc138bc2596c291781b0d5e211ccac51f0f2345f27fc2742f335cedf7e2870d` |

以上摘要已实际核对。下载来源与官方 manifest 对应关系见 [官方输入](registry-java-1.21.1.md#固定输入)。

本文的官方接受、拒绝、默认与 alternative 结论来自固定 mappings、方法字节码与 bootstrap method handle。实际执行的参照包括 DFU 8.0.16＋JavaOps 探针、独立匿名 NBT 向量及当前项目读取器；完整 Component 与全部物品组件的官方运行对照尚需补齐；[递归物品固定参考](item-recursive-java-1.21.1.md)另实际执行 93 项官方 ItemStack、Bundle、Container、书本与递归 Component 的 JsonOps 输入，范围及抛出异常单独记录。每组向量分别标注静态预期和实际读取结果，不能把结构读取成功作为官方 CODEC 接受。[Gson 与 JsonOps 依据](component-json-java-1.21.1.md)另保存 156 个已执行的语法及转换样例。

本次逐字段深核范围为 Component、Style、click/hover、ItemStack、DataComponentPatch，以及 unbreakable、rarity、enchantments / stored_enchantments、attribute_modifiers、can_place_on / can_break、food、tool。55 项持久化注册目录是入口完整性证据；目录中其余复杂 payload 的全部子字段、构造副作用与运行行为不由目录核对证明。

## 复核入口

以下命令在项目根运行。含 `$` 的类名须按终端规则使用字面量引号，避免变量展开。偏移均为方法内字节码位置；源码行指固定 mappings。

```sh
javap -classpath var/tmp/registry-java-1.21.1/client-1.21.1.jar -c -p xb 'xb$1' 'xb$a' 'xb$b' xw 'xw$b' xy wx 'wx$a' xf 'xf$a$1' 'xf$b' 'xf$c' kg 'yv$6'
javap -classpath var/tmp/registry-java-1.21.1/client-1.21.1.jar -c -p yg yk yd yh yi yf yb yc ya yj
javap -classpath var/tmp/registry-java-1.21.1/client-1.21.1.jar -c -p cuq kn 'kn$b' kq cxz cvo dai dac cxn 'cxn$b' buu 'buu$a' bur bsz
javap -classpath var/tmp/registry-java-1.21.1/client-1.21.1.jar -c -p csc aw eb 'eb$b' 'eb$d' 'eb$e' dk uz cpr 'cpr$b' brz 'brz$b' brx cxx 'cxx$a' kb akl ako akp axw 'axw$2' jz
javap -classpath var/tmp/nbt-java-1.21.1/META-INF/libraries/com/mojang/datafixerupper/8.0.16/datafixerupper-8.0.16.jar -c -p com.mojang.serialization.Codec com.mojang.serialization.MapCodec com.mojang.serialization.codecs.EitherCodec com.mojang.serialization.codecs.OptionalFieldCodec com.mojang.serialization.codecs.DispatchedMapCodec com.mojang.serialization.codecs.BaseMapCodec
```

`javap -v` 用于核对 invokedynamic 的实际目标，尤其是 Java Number 转换、builder getter、默认构造与注册 bootstrap；不能只依常量池里出现的名称推断调用关系。

## 通用解码规则

| 结构 | 缺失 | 出现但无法解码 | 编码或读取作用 |
| --- | --- | --- | --- |
| `fieldOf` | 错误 | 错误 | 必需字段 |
| `optionalFieldOf(name)` | Optional.empty | 错误 | 保留“未指定” |
| `optionalFieldOf(name, default)` | 默认值 | 错误 | 严格可选 |
| `lenientOptionalFieldOf` | 未指定或默认值 | 忽略该字段并取未指定或默认值 | 宽松可选 |
| `fieldOf(name).orElse(default)` | 默认值 | 默认值 | 将字段解码错误也回退 |
| `withAlternative(A,B)` / `EitherCodec` | 按 A、B 本身判断 | A 未完整成功时尝试 B | A 的 partial 不是成功 |
| 普通 Record / MapCodec | 根不是映射时错误 | 未知字段忽略 | 不默认拒绝额外字段 |

DFU `OptionalFieldCodec.decode` 偏移 0–83：缺字段成功 empty，只有 lenient=true 才丢弃坏字段。`Codec.optionalFieldOf(String, default)` 偏移 0–9 传入 lenient=false。`EitherCodec.decode` 偏移 0–104 按完整成功选分支。领域实现须在各层保留错误状态，不能将 partial 作为成功结果。

NumericTag 经对应 boxed Number 的 `intValue`、`byteValue`、`floatValue`、`doubleValue` 读取。范围通常在转换之后验证，不等于要求 wire Tag 恰为该数值类型。NBT BOOL 为 `Number.byteValue()!=0`，不是“任意非零数都是真”。列表读取接受 ListTag 与全部数值 CollectionTag；List<Compound> 成员仅在恰有一个空名称字段时展开一层，根 Compound 不展开。详见 NbtOps 依据。

## 网络 Component 与内容族

### 网络入口和根结构

`ComponentSerialization=xb`：

| 入口 | 字段 | 字节码依据 |
| --- | --- | --- |
| 普通递归 CODEC | xb.a | `<clinit>` 0–11，Codec.recursive("Component") |
| STREAM_CODEC | xb.b | `<clinit>` 14–20 |
| OPTIONAL_STREAM_CODEC | xb.c | `<clinit>` 23–36 |
| TRUSTED_STREAM_CODEC | xb.d | `<clinit>` 39–45 |
| TRUSTED_OPTIONAL_STREAM_CODEC | xb.e | `<clinit>` 48–61 |
| FLAT_CODEC | xb.g | `<clinit>` 73–79，最大字符串长度 Integer.MAX_VALUE |

metadata 使用 trusted / trusted optional 路径仍执行领域 CODEC：`yv$6.a(RegistryFriendlyByteBuf)` 0–49 先读 Tag，再以 buffer.registryAccess 对 NbtOps 创建 RegistryOps（14–26），随后 `Codec.parse`（27–33）与 `DataResult.getOrThrow`（38–44）。trusted 的 NbtAccounter 允许 Long.MAX_VALUE heap，却仍设置深度 512：`uk.a()` 0–13。它不是绕过 Component 校验的通道。

根有三种表示：

| 根 | 行为 |
| --- | --- |
| StringTag | literal 文本 |
| 非空 List | 逐项递归 Component，复制第一项，再 append 余项 |
| Compound | 内容族＋公共 Style＋extra |
| 数字、空 List、没有可解码内容族的 Compound | 错误 |

列表行为见 `xb.createFromList=a(List)`，源码行 92–96，偏移 0–49。首项 copy 保留内容、Style 和既有 siblings，再依次追加余项；不能新建空样式父节点代替首项。子节点样式的非 null 字段覆盖父值，显式 false 同样覆盖 true，缺失字段才继承；证据为 `wz.copy=f()` 0–32、`xn.append=b(Component)` 0–12 与 `xw.applyTo` 0–205。空 Compound 不等于空文本；需要空文本时可用空 StringTag 或 `{text:""}`。

### typed 与 fuzzy dispatch

有 `type` 字段时使用 typed dispatch；坏类型、未知名称或对应内容字段错误均不能回退到其他内容族。没有 type 时使用 fuzzy dispatch，顺序为 text → translatable → keybind → score → selector → nbt，选择首个内容 CODEC 完整成功的分支。公共 Style / extra 独立于内容族解码，坏样式不能靠改选内容族消除。

证据：`xb$StrictEither=xb$b` 0–32；`xb$FuzzyCodec=xb$a.decode` 0–68；`xb` 的内容 dispatch builder 引入 `type`。例如 `{text:Int(1),translate:"k"}` 可 fuzzy 回退到 translate；加入 `type:"text"` 后必须拒绝。

| 内容族与 type | 字段 | Optional / 默认 | 官方 builder |
| --- | --- | --- | --- |
| text | text: STRING 必需 | 无 | yg.a(Instance)，行 13–15，0–31 |
| translatable | translate: STRING 必需；fallback: STRING；with: List | fallback 宽松 Optional；with 严格 Optional，缺失默认无参数，明确空 List 合法 | yk.a(Instance)，行 55–59，0–75 |
| keybind | keybind: STRING 必需 | 无 | yd.a(Instance)，行 16–18，0–31 |
| score | score: Map 必需，内含 name / objective: STRING 必需 | 无 | yh.a(Instance)，行 27–30，0–49 |
| selector | selector: STRING 必需；separator: Component | separator 严格 Optional | yi.a(Instance)，行 28–31，0–49 |
| nbt | nbt: STRING 必需；interpret: BOOL；separator: Component；数据源 | interpret 宽松可选默认 false；separator 宽松 Optional；数据源必需 | yf.a(Instance)，行 29–34，0–85 |

translatable.with 的每项先以 ExtraCodecs.JAVA 转换到 JavaOps，再过滤 String / Boolean / Number；失败后才尝试递归 Component。NBT Byte、Short、Int、Long、Float、Double 分别保留对应 Java Number 类型，Byte(1) 在此处为数字 1，不能按 NBT BOOL 解释为 true，Long 也不能先转 double 丢失精度。递归分支在解码后调用 tryCollapseToString：仅 literal 内容、没有 siblings 且 Style.isEmpty 时折叠为字符串，带样式或追加内容的参数仍保留 Component。

证据：`yk.<clinit>` 7–20 建立 primitive CODEC，23–47 建立 Either 与转换；`yk.a(Object)` 0–26 过滤三类 Java 对象；`up.convertTo` 84–195 分别调用 createByte/Short/Int/Long/Float/Double；`yk.a(Component)` 0–10 调用折叠；`wz.tryCollapseToString=d()` 0–53 检查内容、siblings 和样式。

common `extra` 缺失为空列表；出现时要求非空 Component 列表。未知字段忽略。

nbt 数据源以 `source` typed dispatch；缺 source 时按 entity → block → storage fuzzy 尝试。`entity` / `block` 必需 STRING；`storage` 必需 ResourceLocation。`yb.<clinit>` 0–37 声明三种数据源与 source 字段。selector、score 名称关联的选择器，以及 nbt 的路径、entity 选择器、block 坐标表达式会在对象构造或后续阶段解析；相关 CommandSyntaxException 被捕获成 null，不能将表达式语法失败一律当作 CODEC 拒绝（yc / yh / yi / yf / ya 的 catch 分支）。

### Style

Style 字段全部严格 Optional。缺失保留 null / unspecified，使父样式继承仍可区分；五个布尔字段不能缺失即归 false。

| 字段 | CODEC |
| --- | --- |
| color | TextColor |
| bold、italic、underlined、strikethrough、obfuscated | BOOL |
| clickEvent | ClickEvent |
| hoverEvent | HoverEvent |
| insertion | STRING |
| font | ResourceLocation |

证据：`xw$b` builder，源码行 21–32，偏移 0–193。

TextColor `xy` 支持下列精确小写名称：black、dark_blue、dark_green、dark_aqua、dark_red、dark_purple、gold、gray、dark_gray、blue、green、aqua、red、light_purple、yellow、white。reset 与大写名称拒绝。以 # 开头时执行 Java `Integer.parseInt(hex,16)`，然后验证 0–0xffffff；不要求恰好 6 位。`#+1`、`#-0`、前导零可合法；32 位解析溢出、负非零及超过 0xffffff 拒绝。不能用仅匹配六位十六进制的表达式替代。证据：`xy.a(String)`，行 86–101，0–96：16 调用 parseInt；20–39 检查负值与 16777215 上界；通过后才在 41 调用 fromRgb。编码 `xy.b()` 输出名称或 `#%06X`。

font 与 storage 使用官方 ResourceLocation CODEC。路径可为空；名称大小写与字符集仍受 ResourceLocation 语法限制。这条 NBT / JSON CODEC 路径没有网络 ResourceLocation 字符串入口的 32767 字符限制，不能直接继承该网络入口的长度约束。

### ClickEvent

映射内 action 与 value: STRING 均必需。允许 action：open_url、run_command、suggest_command、change_page、copy_to_clipboard。open_file 虽在枚举中，但不允许从此 CODEC 输入；未知 action 和数字 ordinal 同样拒绝。

value 不在 CODEC 层校验 URL、命令或页码格式；例如 open_url 的 `"not a url"` 仍可解码。实际点击行为与协议准入分开。

证据：`wx.a(Instance)` 0–42；`wx$a` action CODEC 的 allowedFromServer 验证及 StringRepresentable 分支。

### HoverEvent

action 必需，允许 show_text、show_entity、show_item。现代 contents 分支解码失败时，仍可能回退 legacy value；不能仅按 contents 字段存在与否选分支。DFU EitherCodec 在第一分支非完整成功后尝试第二分支。

| action | contents 契约 |
| --- | --- |
| show_text | 递归 Component |
| show_entity | type: 内建 ENTITY_TYPE 名称必需；id: UUID 必需；name: 宽松 Optional Component |
| show_item | FULL ItemStack CODEC，或 SIMPLE non-air 物品名称 |

show_entity.type 通过内建 by-name CODEC 查找，未知注册名拒绝。id 使用 `UUIDUtil=kg.f`，接受整数 stream 或 Java `UUID.fromString` 可解码的字符串。数值 stream 必须恰好 4 项，每项先按 Java Number.intValue 读取；IntArray、ByteArray 及符合读取规则的数值 List 均可表示。不能额外要求规范 UUID 文本格式或仅 IntArray。name 出现但解码错误被忽略。证据：`xf` 的 entity CODEC、`kg` 的 UUID CODEC。

show_item 使用 `cuq.b` 与 `cuq.g`，不是 STRICT_CODEC；物品、count 和 components 规则见后文。其递归路径可以从 ItemStack.components → FLAT Component → hoverItem → ItemStack 再进入，也可通过 bundle / projectiles / container 等入口嵌套。

legacy 分支先将 value 解码为 Component，再用 Component.getString 的结果解析：

| legacy action | 处理路径与关键差异 |
| --- | --- |
| show_text | 递归 Component |
| show_item | 文本 → SNBT Compound → ItemStack.CODEC；旧 Count / tag 是未知字段，不替代新 count / components |
| show_entity | 文本 → SNBT Compound → name JSON → Component；id 用 UUID.fromString；type 直接 Registry.get |

legacy entity 的 type 语法合法但未注册时可取 ENTITY_TYPE 的默认 pig；现代 contents 的 type 查找拒绝未知名。默认 pig 的证据为 `lt.<clinit>` 110–124 与 `DefaultedMappedRegistry=jg.get` 0–21。legacy name 缺失仍走 JSON / Component 解析，不能当作现代的 Optional name。legacy reader 会获取可能为 null 的 RegistryOps；不能把 RegistryOps 存在当作所有 legacy value 的绝对前置条件。证据：`xf$a$1` legacy reader 与 `xf$b` / `xf$c` 的 SNBT 转换分支。

## ItemStack 与组件补丁

### FULL、SINGLE 与 STRICT 的区别

| CODEC | 入口 | 字段与默认 |
| --- | --- | --- |
| ITEM_NON_AIR_CODEC | cuq.a | 内建 ITEM holderByNameCodec；未知物品与 air 拒绝 |
| CODEC / FULL | cuq.b | id 必需；count 范围 1–99，任何解码错误回退 1；components 严格可选，默认空 patch |
| SINGLE_ITEM_CODEC | cuq.c | id 必需；components 同 FULL；不读取 count，固定构造 count=1 |
| STRICT_CODEC | cuq.d | 在 FULL 后追加 validateStrict |
| STRICT_SINGLE_ITEM_CODEC | cuq.e | 在 SINGLE 后追加 validateStrict |
| SIMPLE_ITEM_CODEC | cuq.g | non-air 物品名称，构造单件 |

FULL count 是 `axw.intRange(1,99).fieldOf("count").orElse(1)`，不是只对缺失取默认。count=0、100、坏字符串、其他不可解码类型均回退 1；经过 Number.intValue 后在范围内的数值则保留。count=99 不按该物品实际 maxStackSize 再拒绝。show_item 使用 FULL / SIMPLE；food.using_converts_to 使用 SINGLE。未知字段忽略，所以 SINGLE 中任何 count 输入都不参与验证。

官方位置：`cuq.b(RecordCodecBuilder.Instance)`，源码行 98–103，0–83（id 1–17、count 20–46、components 49–68）；`cuq.a(Instance)`，行 105–108，0–54（id 1–17、components 20–39）。`cuq.<clinit>` 21–40 lazy 初始化 FULL / SINGLE，43–72 单独包装 STRICT。`cuq.b(Holder)` 0–30 排除 air。`cuq(Holder,int,Patch)` 0–30 从物品默认组件与 patch 建立 PatchedDataComponentMap。

### DataComponentPatch

Patch 根为映射，每个键先解析成 `PatchKey(type,removed)`：

| 键与值 | 解码 |
| --- | --- |
| `minecraft:damage` / `damage` | 默认命名空间归一，值交给该 type 的持久化 CODEC |
| `!minecraft:damage` / `!damage` | 移除该 type；值交给 Codec.EMPTY.codec |
| 未知类型或只有网络 CODEC 的 transient 类型 | 错误，addition / removal 均拒绝 |
| 不合法 ResourceLocation、重复规范化 PatchKey | 错误 |
| 根不是映射 | 错误 |

只剥除一个前导 !。`Codec.EMPTY.codec()` 仍要求映射根，但没有“必须零字段”的检查：移除值 `{}` 与 `{x:Int(1)}` 都合法，数字值非法。persistent 类型的 Unit payload 同理要求映射，忽略未知字段。

`custom_name` 与 `minecraft:custom_name` 归一为同一 addition PatchKey，在 DFU dispatched map 中因重复键拒绝。`damage` 与 `!minecraft:damage` 则是不同 PatchKey；两项可分别解码成功，随后合并为同一 underlying type 的 patch 值，按**已解码 Map 的迭代次序**后一次 put 覆盖前一次。不能将原始 NBT 字节字段顺序作为这项结果的契约；NBT Compound 的 MapLike 迭代受加载后映射影响。

编码遍历 Reference2ObjectMap，present 输出 addition，absent 输出 removal / Unit；transient 类型被跳过。空 map 解码为 EMPTY。未知 component 名称不能降级成“保留原始 NBT 但已准入”。

| 证据 | 源码行 | 字节码偏移 |
| --- | --- | --- |
| kn CODEC dispatchedMap → xmap | 23–59 | `kn.<clinit>` 13–39 |
| PatchKey 名称、注册与 transient | 239–251 | `kn$b.a(String)` 0–84 |
| PatchKey valueCodec | 264 | `kn$b.a()` 0–25 |
| 解码 map 合并 | 27–39 | `kn.a(Map)` 0–127 |
| 编码 patch map | 42–55 | `kn.a(kn)` 0–141 |
| 同 PatchKey 重复错误 | DFU DispatchedMapCodec | `parseEntry` 100–144，putIfAbsent 106；`lambda$decode$5` 81–114 保留 error 与 partial |

### FLAT Component 与现有递归入口

custom_name / item_name 的 payload 是外层 STRING，内部为 Gson 解析的 JSON Component；不是直接 NBT Component。lore 的每项使用同一 FLAT_CODEC，列表长度最多 256，空列表合法。

`xb.a(int)` 0–14 先建字符串 codec；`xb$1.decode` 0–27 解外层字符串；`xb$1.a(DynamicOps,Pair)` 0–48 调用 Gson.JsonParser.parseString，再以 JsonOps.INSTANCE 执行 Component.CODEC。输入为 RegistryOps 时，`xb$1.a(DynamicOps)` 0–23 保留注册上下文，只替换底层 ops。

JsonOps.INSTANCE 的 BOOL 只接受 JSON Boolean，STRING 只接受 JSON String；不能把 NbtOps 的数字布尔规则套在 JSON 内层。JsonOps.convertTo 的 83–206 使用 BigDecimal 区分 Byte / Short / Int / Long / Float / Double，普通 JavaScript JSON.parse 可能先丢失大整数精度。Gson 的宽松语法、词素数值、null 字段与 UTF-16 行为由[固定独立探针](component-json-java-1.21.1.md)核验；领域实现须分别使用这些解析规则与 Component CODEC。

关联入口的静态结构：

| 组件 | 已核对的入口规则 |
| --- | --- |
| custom_data / bucket_entity_data | CustomData.b：CompoundTag.CODEC 或 SNBT String TagParser.AS_CODEC |
| entity_data / block_entity_data | CustomData.c：在上项结果后仅要求 StringTag id；不按 id 查注册或验证名称格式 |
| charged_projectiles / bundle_contents | cuq.b.listOf；声明没有 sizeLimited；内部构造容量与其他行为未深核 |
| container | SlottedItem.sizeLimitedListOf(256)；slot 为必需 0–255 INT，item 为必需 FULL ItemStack |
| lore | FLAT_CODEC.sizeLimitedListOf(256)；网络 STREAM 的 Component 路径另行存在 |

证据：`cxh.<clinit>` 23–63 与 `cxh.b(cxh)` 0–31；`cxo$a.a(Instance)` 0–53；`cxp.<clinit>` 32–58；`cxg.b` / `cxf.b` 初始化。递归验证与资源预算需沿每个实际入口传递；不能因最外层 Component 或 NBT 结构已通过便跳过嵌套 payload。

### 55 项持久化目录

实际对 `DataComponents=kq` 同时核对了 57 次注册、57 个 builder method handle 与 57 个 bootstrap 引用。55 个 builder 提供持久化 CODEC；creative_slot_lock 与 map_post_processing 两项只有网络路径，不属于本 Patch 持久化准入目录。以下列出完整 55 项，源码行可用于从 mappings 复定位 builder。

| # | 注册名称 | 字段 / builder | 源码行 | 持久化 CODEC 引用 | 已核对的语义深度 |
| ---: | --- | --- | --- | --- | --- |
| 1 | minecraft:custom_data | kq.b / ae | 64–65 | `cxh.b` | Compound 或 SNBT 字符串 |
| 2 | minecraft:max_stack_size | kq.c / ad | 66–68 | `axw.a(1,99)` | INT，1–99 |
| 3 | minecraft:max_damage | kq.d / ac | 69–71 | `axw.l` | INT，1–INT_MAX |
| 4 | minecraft:damage | kq.e / ab | 72–74 | `axw.k` | INT，0–INT_MAX |
| 5 | minecraft:unbreakable | kq.f / aa | 75–77 | `cxz.a` | 见指定 payload |
| 6 | minecraft:custom_name | kq.g / Z | 78–81 | `xb.g` | FLAT Component JSON 字符串 |
| 7 | minecraft:item_name | kq.h / Y | 82–85 | `xb.g` | FLAT Component JSON 字符串 |
| 8 | minecraft:lore | kq.i / X | 86–89 | `cxp.c` | FLAT Component 列表，0–256 |
| 9 | minecraft:rarity | kq.j / W | 90–92 | `cvo.e` | 见指定 payload |
| 10 | minecraft:enchantments | kq.k / V | 93–96 | `dai.b` | 见指定 payload |
| 11 | minecraft:can_place_on | kq.l / U | 97–100 | `csc.a` | 见指定 payload |
| 12 | minecraft:can_break | kq.m / T | 101–104 | `csc.a` | 见指定 payload |
| 13 | minecraft:attribute_modifiers | kq.n / S | 105–108 | `cxn.b` | 见指定 payload |
| 14 | minecraft:custom_model_data | kq.o / R | 109–111 | `cxi.b` | 普通 INT |
| 15 | minecraft:hide_additional_tooltip | kq.p / Q | 112–114 | `azs.b` | Unit 映射 |
| 16 | minecraft:hide_tooltip | kq.q / P | 115–117 | `Codec.unit(azs.a)` | Unit 映射 |
| 17 | minecraft:repair_cost | kq.r / O | 118–120 | `axw.k` | INT，0–INT_MAX |
| 18 | minecraft:enchantment_glint_override | kq.t / M | 124–126 | `com/mojang/serialization/Codec.BOOL` | BOOL |
| 19 | minecraft:intangible_projectile | kq.u / L | 127–128 | `azs.b` | Unit 映射 |
| 20 | minecraft:food | kq.v / K | 129–132 | `cpr.a` | 见指定 payload |
| 21 | minecraft:fire_resistant | kq.w / J | 133–135 | `azs.b` | Unit 映射 |
| 22 | minecraft:tool | kq.x / I | 136–139 | `cxx.a` | 见指定 payload |
| 23 | minecraft:stored_enchantments | kq.y / H | 143–146 | `dai.b` | 见指定 payload |
| 24 | minecraft:dyed_color | kq.z / G | 147–149 | `cxk.a` | INT 或 rgb / tooltip 映射 |
| 25 | minecraft:map_color | kq.A / F | 150–152 | `cxs.a` | 普通 INT |
| 26 | minecraft:map_id | kq.B / E | 153–155 | `eqr.a` | 普通 INT |
| 27 | minecraft:map_decorations | kq.C / D | 156–158 | `cxr.b` | 注册入口已核对，内部字段未深核 |
| 28 | minecraft:charged_projectiles | kq.E / B | 161–164 | `cxg.b` | FULL ItemStack 列表 |
| 29 | minecraft:bundle_contents | kq.F / A | 165–168 | `cxf.b` | FULL ItemStack 列表 |
| 30 | minecraft:potion_contents | kq.G / z | 169–172 | `cwu.b` | 注册入口已核对，内部字段未深核 |
| 31 | minecraft:suspicious_stew_effects | kq.H / y | 173–176 | `cxw.b` | 注册入口已核对，内部字段未深核 |
| 32 | minecraft:writable_book_content | kq.I / x | 177–180 | `cya.e` | 注册入口已核对，内部字段未深核 |
| 33 | minecraft:written_book_content | kq.J / w | 181–184 | `cyb.i` | 注册入口已核对，内部字段未深核 |
| 34 | minecraft:trim | kq.K / v | 185–188 | `cwx.a` | 注册入口已核对，内部字段未深核 |
| 35 | minecraft:debug_stick_state | kq.L / u | 189–191 | `cxj.b` | 注册入口已核对，内部字段未深核 |
| 36 | minecraft:entity_data | kq.M / t | 192–194 | `cxh.c` | Compound / SNBT，必含 StringTag id |
| 37 | minecraft:bucket_entity_data | kq.N / s | 195–197 | `cxh.b` | Compound 或 SNBT 字符串 |
| 38 | minecraft:block_entity_data | kq.O / r | 198–200 | `cxh.c` | Compound / SNBT，必含 StringTag id |
| 39 | minecraft:instrument | kq.P / q | 201–204 | `cui.c` | 注册入口已核对，内部字段未深核 |
| 40 | minecraft:ominous_bottle_amplifier | kq.Q / p | 205–207 | `axw.a(0,4)` | INT，0–4 |
| 41 | minecraft:jukebox_playable | kq.R / o | 208–210 | `cuu.a` | 注册入口已核对，内部字段未深核 |
| 42 | minecraft:recipes | kq.S / n | 212–214 | `akr.a` | ResourceLocation 列表 |
| 43 | minecraft:lodestone_tracker | kq.T / m | 215–218 | `cxq.a` | 注册入口已核对，内部字段未深核 |
| 44 | minecraft:firework_explosion | kq.U / l | 219–222 | `cxl.c` | 注册入口已核对，内部字段未深核 |
| 45 | minecraft:fireworks | kq.V / k | 223–226 | `cxm.b` | 注册入口已核对，内部字段未深核 |
| 46 | minecraft:profile | kq.W / j | 227–230 | `cxu.a` | 注册入口已核对，内部字段未深核 |
| 47 | minecraft:note_block_sound | kq.X / i | 231–233 | `akr.a` | ResourceLocation |
| 48 | minecraft:banner_patterns | kq.Y / h | 234–237 | `dpy.b` | 注册入口已核对，内部字段未深核 |
| 49 | minecraft:base_color | kq.Z / g | 238–240 | `cti.q` | DyeColor 字符串枚举 |
| 50 | minecraft:pot_decorations | kq.aa / f | 241–244 | `drm.b` | 注册入口已核对，内部字段未深核 |
| 51 | minecraft:container | kq.ab / e | 245–248 | `cxo.b` | SlottedItem 列表，0–256；slot 0–255 |
| 52 | minecraft:block_state | kq.ac / d | 249–252 | `cxd.b` | 注册入口已核对，内部字段未深核 |
| 53 | minecraft:bees | kq.ad / c | 253–256 | `dqe$c.b.listOf()` | dqe$c.b 列表，见原始 builder |
| 54 | minecraft:lock | kq.ae / b | 257–258 | `bqu.b` | 注册入口已核对，内部字段未深核 |
| 55 | minecraft:container_loot | kq.af / a | 259–260 | `cxv.a` | 注册入口已核对，内部字段未深核 |

## 指定持久化 payload

### unbreakable 与 rarity

| payload | 字段 / 根 | 默认、范围与错误 |
| --- | --- | --- |
| unbreakable | Compound；show_in_tooltip: BOOL 严格可选 | 缺失默认 true；空 Compound 合法；数字根或坏 tooltip 拒绝；未知字段忽略 |
| rarity | 精确字符串枚举 | common、uncommon、rare、epic；大写名称与数字 ordinal 拒绝 |

证据：`Unbreakable=cxz.a(Instance)` 0–35；`Rarity=cvo.<clinit>` 0–90。rarity 经 StringRepresentable CODEC；NbtOps.compressMaps=false，使用字符串 resolver，不能借压缩分支接受 ordinal。

### enchantments / stored_enchantments

两项均使用 `ItemEnchantments=dai.b`：

| 分支 / 字段 | CODEC | 要求 |
| --- | --- | --- |
| FULL.levels | unboundedMap(Enchantment.CODEC, intRange(0,255)) | 必需 |
| FULL.show_in_tooltip | BOOL.optionalFieldOf(true) | 严格可选 |
| alternative 根 | 同一 levels map | 每个字段名作为附魔名；构造 tooltip=true |

FULL 先尝试，未完整成功后尝试简写 map；不能只按 levels 字段存在选择分支。FULL 未知字段忽略，简写根的每个字段都是附魔条目。两种空映射都合法。

等级先经 Number.intValue，再验证闭区间 0–255。Double(255.9) → 255，Double(NaN) → 0，Long(4294967296) → 0；String("1") 与 Int(256) 拒绝。等级 0 保留为条目。CODEC 不核对该附魔实际最高等级、适用物品或互斥关系，也没有 map 条目数量上限。构造器再次检查存储的 0–255 范围。

Enchantment.CODEC `dac.c` 使用动态 ENCHANTMENT 的 RegistryFixedCodec；非空 map 需要 RegistryOps 内该注册表 getter，名称归一后查 Holder.Reference，未知名称没有默认附魔。只接受名称，不接受 inline Enchantment 对象、标签或 HolderSet。空 map 没有键解码，不因缺 getter 自身失败。

`sharpness` 与 `minecraft:sharpness` 归一为同一 Holder 后，DFU BaseMapCodec 的 putIfAbsent 返回重复错误。部分 map 可作为 DataResult.partial 保留，但上层 getOrThrow 仍失败；不得输出部分附魔并报成功。

| 证据 | 源码行 | 偏移 |
| --- | --- | --- |
| 范围与 levels map | dai.<clinit>，34、36–39 | 18–48 |
| FULL fields / 构造 | dai.a(Instance)，41–44 | levels 0–17；tooltip 20–40；构造 43–55 |
| FULL / bare alternative | dai.<clinit>，46–49 | 62–76 |
| 简写构造 tooltip=true | dai.a(Object2IntOpenHashMap)，49 | 0–9 |
| 构造后范围检查 | dai.<init>，61–71 | 14–94 |
| 动态 enchantment CODEC | dac.<clinit>，119–127 | 11–17：lu.aL → ako.a → dac.c |
| 注册名称与 getter | ako.decode，46–57 | 0–63 |
| ResourceKey → Holder 查询 | ako.a(Optional,Pair)，50–53 | 0–67；23 get，28–45 缺失错误 |
| 归一后重复 | DFU BaseMapCodec.lambda$decode$3 | 71–99 putIfAbsent，101–137 重复错误；decode 74–107 保留 error |

### attribute_modifiers

`ItemAttributeModifiers=cxn.b` 支持 FULL 映射与简写 Entry 列表：

| 分支 / 字段 | CODEC | 要求 |
| --- | --- | --- |
| FULL.modifiers | Entry.CODEC.listOf | 必需，允许空 |
| FULL.show_in_tooltip | BOOL.optionalFieldOf(true) | 严格可选 |
| alternative 根 | Entry.CODEC.listOf | 允许空，构造 tooltip=true |

Entry 字段平铺在同一映射，不能把 id / amount / operation 放进一个额外 modifier 子字段。

| Entry 字段 | CODEC 与注册 | 要求 |
| --- | --- | --- |
| type | 内建 ATTRIBUTE holderByNameCodec | 必需；未知属性拒绝 |
| id | ResourceLocation | 必需；不是 UUID；不查注册；空路径合法 |
| amount | 普通 DOUBLE / Number.doubleValue | 必需；无正值、有限值或范围限制 |
| operation | StringRepresentable 枚举 | 必需；add_value、add_multiplied_base、add_multiplied_total |
| slot | 装备槽组 StringRepresentable 枚举 | 严格可选，默认 any |

slot 全部精确字符串为 any、mainhand、offhand、hand、feet、legs、chest、head、armor、body。all、大写名称、数字 ID 拒绝。operation 同样不接受 ordinal。

amount 的 NaN、±Infinity 合法。id `""` 规范化为 `minecraft:`。未知字段忽略；没有列表长度上限或同 type / id 去重验证，重复 Entry 保留顺序。`withModifierAdded` 的替换逻辑不是 CODEC 准入规则。此 payload 没有 inline 属性对象、HolderSet 或递归字段。

type 查找直接使用内建 `BuiltInRegistries.ATTRIBUTE=lt.s`，不通过 RegistryOps.getter(ATTRIBUTE)；不能和动态附魔查找共用“必须存在动态 getter”的判定。

| 证据 | 源码行 | 偏移 |
| --- | --- | --- |
| FULL fields | cxn.a(Instance)，26–29 | modifiers 0–21；tooltip 24–44；构造 47–59 |
| FULL / bare alternative | cxn.<clinit>，31–34 | 25–44 |
| Entry type / modifier / slot | cxn$b.a(Instance)，99–103 | type 0–16；平铺 modifier 19–27；slot 30–48；构造 51–63 |
| id / amount / operation | buu.a(Instance)，54–58 | id 0–16；amount 19–34；operation 37–52；构造 55–67 |
| 无额外构造验证 | cxn$b.<init> / buu.<init> / cxn.<init> | 0–19 / 0–20 / 0–14 |
| 内建属性 CODEC | bur.<clinit>，13–14 | 0–8 |
| 内建 holderByName / reference lookup | jz.s / jz.b / jz.e(ResourceLocation)，36–48 | 0–22 / 0–30 / 0–28 |
| operation 枚举 | buu$a.<clinit>，25–34 | 三项 0–45；CODEC 85–93 |
| slot 枚举 | bsz.<clinit>，13–29 | 十项 0–201；CODEC 227–235 |
| 字符串与压缩整数选择 | azk$b.<init>，28–33；axw$2.decode | 4–28；0–32 按 compressMaps 选择 |

### can_place_on / can_break

两项均使用 `AdventureModePredicate=csc.a`：

| 分支 / 字段 | CODEC | 要求 |
| --- | --- | --- |
| FULL.predicates | nonEmptyList(BlockPredicate.CODEC.listOf) | 必需，FULL 分支不可为空 |
| FULL.show_in_tooltip | BOOL.optionalFieldOf(true) | 严格可选 |
| SIMPLE alternative 根 | 单个 BlockPredicate.CODEC | 构造单谓词列表与 tooltip=true |

BlockPredicate 为 Compound；blocks、state、nbt 三项全部严格 Optional。三个字段都缺失时就是无条件谓词，未知字段忽略。因此 FULL 的错误不能直接等同整个 payload 错误：`{predicates:[]}`、`{show_in_tooltip:"bad"}`、`{predicates:[{blocks:"minecraft:missing_block"}]}` 均可因 SIMPLE 忽略 predicates / show_in_tooltip 而回退为无条件谓词。裸根 `{blocks:"minecraft:missing_block"}` 则必须验证 blocks，不能这样回退。

| BlockPredicate 字段 | 结构 | CODEC 层条件 |
| --- | --- | --- |
| blocks | BLOCK HolderSet | 缺失不约束；空直接集合合法 |
| state | 属性名称 → ValueMatcher 映射 | 名称 STRING；ValueMatcher 为 STRING 精确值或 {min?,max?} 映射 |
| nbt | NbtPredicate | SNBT 字符串或 Compound |

state.min / max 均为严格 Optional STRING，缺失为未指定；空范围映射合法。CODEC 不查询某个 block 的 state definition，也不解析某属性具体枚举，因此未知属性名、无法用于该属性的值或语义上反向范围仍可解码。属性是否存在、取值和匹配由运行阶段处理。NumericTag 的属性值不能冒充 STRING。

nbt 使用 TagParser.LENIENT_CODEC：先尝试 SNBT String 的完整 Compound 解析，再尝试 CompoundTag.CODEC。坏 SNBT、不完整尾部或非 Compound 根拒绝；其 Compound 内部是 NBT 结构，不要求实体注册 id。

| 证据 | 源码行 | 偏移 |
| --- | --- | --- |
| FULL fields | csc.a(Instance)，27–30 | 0–63；predicates 1–25；tooltip 28–48 |
| FULL / SIMPLE alternative | csc.<clinit>，22–42 | 0–41 |
| SIMPLE 单谓词 / tooltip=true | csc.b(BlockPredicate)，23 | 0–12 |
| BlockPredicate Optional fields | aw.a(Instance)，31–35 | blocks 1–19；state 22–37；nbt 40–55；构造 58–70 |
| state map | eb.<clinit>，22–29 | 0–43 |
| exact / range alternative | eb$e.<clinit>，50–61 | 0–24 |
| range min / max | eb$d.a(Instance)，89–92 | 0–49 |
| NbtPredicate | dk.<clinit>，22–23 | 0–18 |
| SNBT string / Compound alternative | uz.<clinit>，19–51 | 162–192；uz.c(String) 0–40；uz.a() 0–34 检查尾部 |

### BLOCK HolderSet 共用规则

BlockPredicate.blocks 与 Tool.Rule.blocks 都使用 `RegistryCodecs.homogeneousList(Registries.BLOCK)`，不是自定义“block 名称列表”：

| 输入 | RegistryOps 含 BLOCK getter | 不含 BLOCK getter / 非 RegistryOps |
| --- | --- | --- |
| 单个名称字符串 | 查 BLOCK Holder.Reference | 拒绝 |
| 名称列表 | 每项查 Holder.Reference；列表必须同类 Holder | 非空列表拒绝 |
| `#namespace:tag` 字符串 | 查 tag，缺 tag 错误，已存在的空 tag 合法 | 拒绝 |
| 空 List 或空数值 CollectionTag | 直接空集合合法 | 合法，没有条目需查找 |
| inline block 对象、列表内 tag 字符串、未知 block | 拒绝 | 拒绝 |

该重载的布尔参数固定为 false，允许单项 Holder 名称作为列表简写；其元素仍是 RegistryFixedCodec，并不允许 inline block 定义。直接列表保留顺序与重复项；homogeneous 的检查是 Holder kind 一致，不能自行加去重规则。tag 是整组选择分支，不能把 List 中的每项也按 tag 解析。

证据：`kb.a(ResourceKey)`，行 19，0–5 → 默认 false；`kb.a(ResourceKey,boolean)`，行 23，0–9 → ako / akl。`akl.a(Codec,boolean)`，行 27–36，0–46 建立列表或单项 alternative 与 kind 验证；`akl.decode`，行 58–74，0–70 根据 getter 选择注册路径；`akl.a(HolderGetter,TagKey)`，行 78–80，0–27 查 tag；`akl.a(DynamicOps,T)`，行 100，0–26 走无注册列表路径；无注册列表结果处理 0–96 要求 Direct Holder。`ako.decode` 0–63 表明元素名称缺 getter 返回错误，所以该无注册路径只有空列表能通过本重载。

### food

`FoodProperties=cpr.a` 的根为 Compound，未知字段忽略：

| 字段 | CODEC | 缺失 / 默认 | 出现时边界 |
| --- | --- | --- | --- |
| nutrition | NON_NEGATIVE_INT | 必需 | Number.intValue 后 0–INT_MAX |
| saturation | 普通 FLOAT | 必需 | Number.floatValue；无非负或有限值限制 |
| can_always_eat | BOOL | 严格可选，false | 数字按 NBT BOOL；坏类型拒绝 |
| eat_seconds | POSITIVE_FLOAT | 严格可选，1.6f | **0 < 值 <= Float.MAX_VALUE**；0、负数、NaN、Infinity 拒绝 |
| using_converts_to | SINGLE_ITEM_CODEC | 严格 Optional | id / components 验证；count 忽略并固定 1 |
| effects | PossibleEffect.CODEC.listOf | 严格可选，空列表 | 无列表数量上限；逐项解码 |

saturation 可为负数、NaN、±Infinity；不能从字段业务含义擅加范围。FoodProperties 构造器只存字段，不追加范围。using_converts_to 可再次包含 food / ItemStack components，形成递归路径。

PossibleEffect：

| 字段 | CODEC | 要求 |
| --- | --- | --- |
| effect | MobEffectInstance.CODEC | 必需 |
| probability | floatRange(0f,1f) | 严格可选，默认 1；转换后的 Float 闭区间 |

MobEffectInstance 的 id 为内建 MOB_EFFECT Holder 名称，必需；未知效果拒绝，不需要动态 RegistryOps getter。其余 Details 字段直接平铺在 effect 映射：

| Details 字段 | CODEC | 默认 |
| --- | --- | --- |
| amplifier | UNSIGNED_BYTE | 严格可选，0；先 Number.byteValue，再 unsigned 转 0–255 |
| duration | 普通 INT | 严格可选，0；允许负值 |
| ambient | BOOL | 严格可选，false |
| show_particles | BOOL | 严格可选，true |
| show_icon | BOOL | 严格 Optional；缺失继承 show_particles |
| hidden_effect | 递归 Details CODEC | 严格 Optional；不重新要求 id，沿用父效果 |

amplifier 解码不使用 intRange(0,255)：Int(256) → 0，Int(-1) → 255，Double(NaN) → 0，Double(+Infinity) → 255，Double(-Infinity) → 0。hidden_effect 中的 id 是未知字段，不选择另一种效果；其余 Details 可递归嵌套。UNSIGNED_BYTE 的编码逆向函数 axw.e(Integer) 0–30 只拒绝大于 255 的值，随后取 byteValue；它没有独立拒绝负 Integer 的分支。Details 解码已将 amplifier 归一至 0–255，不能把这个编码分支误写成输入 intRange。

probability 的范围比较用 Float.compareTo。JavaOps 原生 -0 小于 +0，拒绝；NBT wire Float / Double -0 经 Tag 工厂已变 +0，接受。非零 Double 负极小值转 f32 得 -0 时仍拒绝，例如 Double(-1e-50)。NaN、±Infinity 拒绝，+0 和 1 接受。`eat_seconds` 的严格正值规则则同时拒绝 ±0。

| 证据 | 源码行 | 偏移 |
| --- | --- | --- |
| Food fields | cpr.a(Instance)，28–35 | nutrition 1–16；saturation 19–34；can_always_eat 37–56；eat_seconds 59–79；converts 82–97；effects 100–123；构造 126–138 |
| Food 构造 | cpr.<init>，18 | 0–37，仅赋值 |
| PossibleEffect | cpr$b.a(Instance)，52–55 | effect 1–16；probability 19–40；构造 43–55 |
| effect id / Details | brz.a(Instance)，36–39 | id 1–17；Details 20–28；构造 31–43 |
| 内建 MobEffect CODEC | brx.<clinit> | 0–8：lt.d.holderByNameCodec |
| Details fields | brz$b.a(Codec,Instance)，342–350 | amplifier 1–20；duration 23–42；ambient 45–64；particles 67–86；icon 89–104；hidden 107–121；构造 124–136 |
| Details create / icon fallback | brz$b.a(int,int,bool,bool,Optional,Optional)，363 | 0–28，icon.orElse(show_particles) |
| Details recursive | brz$b.<clinit>，342–352 | 0–11 MapCodec.recursive |
| UNSIGNED_BYTE | axw.<clinit>，124–127 | 177–195；bootstrap 94 → UnsignedBytes.toInt；bootstrap 95 → axw.e(Integer) |
| POSITIVE_FLOAT | axw.<clinit>；axw.a(float,float,Function,Float)，353–356 | 228–240：0、Float.MAX_VALUE；验证 0–37：compareTo(min)>0 且 compareTo(max)<=0 |
| probability range | DFU Codec.floatRange / lambda$checkRange$20 | 0–22 / 0–42，Comparable.compareTo |

### tool

`Tool=cxx.a` 根为 Compound，未知字段忽略：

| 字段 | CODEC | 缺失 / 默认 | 出现时边界 |
| --- | --- | --- | --- |
| rules | Rule.CODEC.listOf | 必需，允许空 | 无列表数量上限 |
| default_mining_speed | 普通 FLOAT | 严格可选，1f | 无正值、非负或有限值限制 |
| damage_per_block | NON_NEGATIVE_INT | 严格可选，1 | Number.intValue 后 0–INT_MAX |

每项 Rule：

| 字段 | CODEC | 要求 |
| --- | --- | --- |
| blocks | BLOCK HolderSet | 必需；规则见共用 HolderSet |
| speed | POSITIVE_FLOAT | 严格 Optional；缺失保持未指定；0 < 值 <= Float.MAX_VALUE |
| correct_for_drops | BOOL | 严格 Optional；缺失保持未指定 |

Tool / Rule 构造器不追加验证。default_mining_speed 可负、NaN 或 Infinity；Rule.speed 的 0 与非有限值必须拒绝。

执行时挖掘速度与掉落判定分别遍历 rules：速度取首个匹配且指定 speed 的规则，否则 default_mining_speed；掉落取首个匹配且指定 correct_for_drops 的规则，否则 false。两项可由不同规则决定，不能首个匹配规则整条短路。

证据：`cxx.a(Instance)`，源码行 26–30，0–80（rules 1–21、default 24–43、damage 46–65）；`cxx$a.a(Instance)`，行 58–62，0–70（blocks 1–19、speed 22–37、drops 40–55）。`cxx.<init>` 0–19；`cxx$a.<init>` 仅赋值。`cxx.getMiningSpeed=a(BlockState)`，行 40–45，0–71；`cxx.isCorrectForDrops=b(BlockState)`，行 49–54，0–68。

## DFU 独立实探

DFU 8.0.16＋JavaOps 在 Java 17 上实际执行如下参照。它验证数值转换、范围、严格 Optional 与归一键重复的 DFU 行为；注册 Holder 查询的 Minecraft 行为来自上文固定字节码。

| 参照 | 输入 | 实际结果 |
| --- | --- | --- |
| intRange(0,255) | Double 255.9 / -0.9 / NaN | 255 / 0 / 0 |
| 同上 | Double +Infinity | 错误，先转为 INT_MAX |
| 同上 | Long 4294967296 / 4294967551 / 4294967552 | 0 / 255 / 错误（256） |
| DOUBLE | NaN / ±Infinity / Long.MAX_VALUE | 成功；Long.MAX_VALUE 转 double 为 9.223372036854776E18 |
| BYTE | Int 256 / -1 | 0 / -1，unsigned 0 / 255 |
| BYTE | Double NaN / +Infinity / -Infinity | 0 / -1 / 0，unsigned 0 / 255 / 0 |
| BYTE | ±0 | 0 |
| floatRange(0f,1f) | NaN / ±Infinity / Java Float 或 Double -0 | 拒绝 |
| 同上 | +0 / 1 / Math.nextUp(1f) | 接受 / 接受 / 拒绝 |
| unboundedMap，键去 minecraft: 前缀 | sharpness 与 minecraft:sharpness 同时出现 | 重复键错误，带 partial |
| BOOL.optionalFieldOf(true) | 字段缺失 / String("true") | 默认 true / 错误 |

JavaOps BOOL 只接受 Boolean；该 Optional 探针不证明 NBT 的数字布尔读取。-0 探针保留 JavaOps 的原始符号，和 NBT Tag 加载后的零规则须分开。

JShell classpath：

```text
var/tmp/nbt-java-1.21.1/META-INF/libraries/com/mojang/datafixerupper/8.0.16/datafixerupper-8.0.16.jar
var/tmp/nbt-java-1.21.1/guava-32.1.2-jre.jar
var/tmp/attribute-java-1.21.1/fastutil-8.5.12.jar
```

按平台 classpath 分隔符传给 `jshell --class-path`，输入以下代码：

```java
import com.mojang.serialization.*;
import java.util.*;

for (Number n : List.<Number>of(255,256,255.9,-0.9,Double.NaN,
  Double.POSITIVE_INFINITY,4294967296L,4294967551L,4294967552L))
  System.out.println("LEVEL " + n.getClass().getSimpleName() + " " + n
    + " => " + Codec.intRange(0,255).parse(JavaOps.INSTANCE,n));

for (Number n : List.<Number>of(Double.NaN,Double.POSITIVE_INFINITY,
  Double.NEGATIVE_INFINITY,Long.MAX_VALUE))
  System.out.println("AMOUNT " + n + " => "
    + Codec.DOUBLE.parse(JavaOps.INSTANCE,n));

var key = Codec.STRING.xmap(
  (String s) -> s.startsWith("minecraft:") ? s.substring(10) : s,
  (String s) -> s);
var levels = Codec.unboundedMap(key,Codec.intRange(0,255));
System.out.println("MAP empty => " + levels.parse(JavaOps.INSTANCE,Map.of()));
System.out.println("MAP alias => " + levels.parse(JavaOps.INSTANCE,
  Map.of("sharpness",1,"minecraft:sharpness",2)));

System.out.println("BOOL bad => "
  + Codec.BOOL.optionalFieldOf("show_in_tooltip",true).codec()
    .parse(JavaOps.INSTANCE,Map.of("show_in_tooltip","true")));
System.out.println("BOOL absent => "
  + Codec.BOOL.optionalFieldOf("show_in_tooltip",true).codec()
    .parse(JavaOps.INSTANCE,Map.of()));

for (Number n : List.<Number>of(256,-1,Double.NaN,Double.POSITIVE_INFINITY,
  Double.NEGATIVE_INFINITY,-0.0,0.0))
  System.out.println("BYTE " + n + " => "
    + Codec.BYTE.parse(JavaOps.INSTANCE,n) + "; unsigned="
    + Codec.BYTE.parse(JavaOps.INSTANCE,n).map(Byte::toUnsignedInt));

for (Number n : List.<Number>of(Float.NaN,Float.POSITIVE_INFINITY,
  Float.NEGATIVE_INFINITY,-0.0f,0.0f,1.0f,Math.nextUp(1.0f),
  Double.NaN,Double.POSITIVE_INFINITY,-0.0,0.0))
  System.out.println("FLOAT_RANGE " + n.getClass().getSimpleName() + " " + n
    + " => " + Codec.floatRange(0f,1f).parse(JavaOps.INSTANCE,n));
/exit
```

## 独立匿名 NBT 向量与读取观察

向量由独立字段树与基础字节写入构造，没有调用待实现的 Component / ItemStack writer。所有字符串样例为 ASCII，基础写入中的 UTF-8 和 Java modified UTF-8 在这些样例上相同。树用 `[tagType,value]` 表示，Compound value 是有序名称 / Tag 对；List value 是 `[elementType,elements]`。非有限值由浮点位型保留。

下列构造示例生成 food.eat_seconds=0 的固定根 Component；它的静态领域预期为拒绝：

```js
const S = x => [8,x], I = x => [3,x], F = x => [5,x], D = x => [6,x];
const C = x => [10,x], L = (type,x) => [9,[type,x]];
function scalar(width,method,value) {
  const out = Buffer.alloc(width);
  out[method](value);
  return out;
}
const i32 = x => scalar(4,"writeInt32BE",x);
function string(value) {
  if (!/^[\x00-\x7f]*$/.test(value) || value.includes("\0"))
    throw new Error("此独立样例 writer 仅处理非 NUL ASCII。");
  const bytes = Buffer.from(value);
  return Buffer.concat([scalar(2,"writeUInt16BE",bytes.length),bytes]);
}
function payload([type,value]) {
  if (type === 1) return scalar(1,"writeInt8",value);
  if (type === 3) return i32(value);
  if (type === 4) return scalar(8,"writeBigInt64BE",BigInt(value));
  if (type === 5) return scalar(4,"writeFloatBE",value);
  if (type === 6) return scalar(8,"writeDoubleBE",value);
  if (type === 7) return Buffer.concat([i32(value.length),Buffer.from(value)]);
  if (type === 8) return string(value);
  if (type === 9) return Buffer.concat([
    Buffer.from([value[0]]),i32(value[1].length),...value[1].map(payload)]);
  if (type === 10) return Buffer.concat([
    ...value.map(([name,tag]) => Buffer.concat([
      Buffer.from([tag[0]]),string(name),payload(tag)])),Buffer.from([0])]);
  if (type === 11) return Buffer.concat([i32(value.length),...value.map(i32)]);
  throw new Error("样例 writer 没有该 Tag 类型。");
}
const tree = C([
  ["text",S("a")],
  ["hoverEvent",C([
    ["action",S("show_item")],
    ["contents",C([
      ["id",S("minecraft:stone")],
      ["components",C([["food",C([
        ["nutrition",I(1)],["saturation",F(0)],["eat_seconds",F(0)]
      ])]])]
    ])]
  ])]
]);
const nbt = Buffer.concat([Buffer.from([tree[0]]),payload(tree)]);
process.stdout.write(nbt.toString("hex") + "\n");
```

metadata fixture 的 entityMetadata 数据为 `020601 + 匿名 NBT + ff`：index=2，optional Component 类型=6，present=1，ff 结束。加入 packetData 的包 ID 与 entityId 后为 `5801020601 + 匿名 NBT + ff`；此字节串不含 TCP frame 长度或压缩封装。

下面三个 JSONL 块保存可直接复读的固定字节。expectedStatic 是完整成功 / 拒绝以及必要归一结果的静态预期；observed 只描述对应结构读取。第一组 51 条 Component / Style / hover 探针实际全部被读取器接受，其中 22 条静态应拒绝。第二组 56 条于 Git HEAD `eaca6fd69dce5a33ccfa4ef1140e43991300f957` 通过当前 metadata preflight，全部 accepted，其中 29 条静态应拒绝。此差异说明该次结构准入观察尚未等同官方领域准入；不能用这些 accepted 值作官方正确性预期。

### Component / Style / hover：51 条

<!-- component-vectors -->
```jsonl
{"group":"component","name":"string","expectedStatic":"accept","observed":"accepted","nbt":"08000161"}
{"group":"component","name":"stringList","expectedStatic":"accept","observed":"accepted","nbt":"090800000002000161000162"}
{"group":"component","name":"intRoot","expectedStatic":"reject","observed":"accepted","nbt":"030000002a"}
{"group":"component","name":"emptyMap","expectedStatic":"reject","observed":"accepted","nbt":"0a00"}
{"group":"component","name":"emptyList","expectedStatic":"reject","observed":"accepted","nbt":"090800000000"}
{"group":"component","name":"typedText","expectedStatic":"accept","observed":"accepted","nbt":"0a080004747970650004746578740800047465787400016100"}
{"group":"component","name":"typedUnknown","expectedStatic":"reject","observed":"accepted","nbt":"0a0800047479706500037761740800047465787400016100"}
{"group":"component","name":"typedNoFallback","expectedStatic":"reject","observed":"accepted","nbt":"0a0800047479706500047465787403000474657874000000010800097472616e736c61746500016b00"}
{"group":"component","name":"fuzzyFallback","expectedStatic":"accept","observed":"accepted","nbt":"0a03000474657874000000010800097472616e736c61746500016b00"}
{"group":"component","name":"extraEmpty","expectedStatic":"reject","observed":"accepted","nbt":"0a080004746578740001610900056578747261080000000000"}
{"group":"component","name":"extraValid","expectedStatic":"accept","observed":"accepted","nbt":"0a080004746578740001610900056578747261080000000100016200"}
{"group":"component","name":"wrappedList","expectedStatic":"accept","observed":"accepted","nbt":"090a0000000108000000016100"}
{"group":"component","name":"wrapperRoot","expectedStatic":"reject","observed":"accepted","nbt":"0a08000000016100"}
{"group":"component","name":"wrapperNonUnique","expectedStatic":"reject","observed":"accepted","nbt":"090a00000001080000000161030001780000000100"}
{"group":"component","name":"boldString","expectedStatic":"reject","observed":"accepted","nbt":"0a08000474657874000161080004626f6c6400047472756500"}
{"group":"component","name":"boldInt256","expectedStatic":"acceptFalse","observed":"accepted","nbt":"0a08000474657874000161030004626f6c640000010000"}
{"group":"component","name":"colorShortPlus","expectedStatic":"acceptRGB1","observed":"accepted","nbt":"0a08000474657874000161080005636f6c6f720003232b3100"}
{"group":"component","name":"colorNegativeZero","expectedStatic":"acceptRGB0","observed":"accepted","nbt":"0a08000474657874000161080005636f6c6f720003232d3000"}
{"group":"component","name":"colorOverflow","expectedStatic":"reject","observed":"accepted","nbt":"0a08000474657874000161080005636f6c6f720008233130303030303000"}
{"group":"component","name":"colorUpperName","expectedStatic":"reject","observed":"accepted","nbt":"0a08000474657874000161080005636f6c6f72000352454400"}
{"group":"component","name":"fontUpper","expectedStatic":"reject","observed":"accepted","nbt":"0a08000474657874000161080004666f6e74000955505045523a62616400"}
{"group":"component","name":"translateWithEmpty","expectedStatic":"accept","observed":"accepted","nbt":"0a0800097472616e736c61746500016b09000477697468080000000000"}
{"group":"component","name":"translateBadFallback","expectedStatic":"acceptNoFallback","observed":"accepted","nbt":"0a0800097472616e736c61746500016b03000866616c6c6261636b0000000100"}
{"group":"component","name":"selectorBadSeparator","expectedStatic":"reject","observed":"accepted","nbt":"0a08000873656c6563746f7200024061030009736570617261746f720000000100"}
{"group":"component","name":"nbtBadOptional","expectedStatic":"acceptDefault","observed":"accepted","nbt":"0a0800036e627400017808000773746f72616765000d6d696e6563726166743a666f6f080009696e74657270726574000474727565030009736570617261746f720000000100"}
{"group":"component","name":"invalidSelectorSyntax","expectedStatic":"accept","observed":"accepted","nbt":"0a08000873656c6563746f7200014000"}
{"group":"component","name":"invalidBlockSyntax","expectedStatic":"accept","observed":"accepted","nbt":"0a0800036e627400015b080005626c6f636b000362616400"}
{"group":"component","name":"clickOpenFile","expectedStatic":"reject","observed":"accepted","nbt":"0a080004746578740001610a000a636c69636b4576656e74080006616374696f6e00096f70656e5f66696c6508000576616c75650001610000"}
{"group":"component","name":"clickUnvalidatedUrl","expectedStatic":"accept","observed":"accepted","nbt":"0a080004746578740001610a000a636c69636b4576656e74080006616374696f6e00086f70656e5f75726c08000576616c756500096e6f7420612075726c0000"}
{"group":"component","name":"hoverFallback","expectedStatic":"acceptLegacy","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f74657874030008636f6e74656e74730000000108000576616c75650001620000"}
{"group":"component","name":"hoverTextModern","expectedStatic":"accept","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f74657874080008636f6e74656e74730001620000"}
{"group":"component","name":"hoverTextLegacy","expectedStatic":"accept","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f7465787408000576616c75650001620000"}
{"group":"component","name":"hoverUnknown","expectedStatic":"reject","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e0003776174080008636f6e74656e74730001620000"}
{"group":"component","name":"hoverItemSimple","expectedStatic":"accept","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d080008636f6e74656e7473000f6d696e6563726166743a73746f6e650000"}
{"group":"component","name":"hoverItemAir","expectedStatic":"reject","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d080008636f6e74656e7473000d6d696e6563726166743a6169720000"}
{"group":"component","name":"hoverItemMissingId","expectedStatic":"reject","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e7473030005636f756e7400000001000000"}
{"group":"component","name":"hoverItemDefaultCount","expectedStatic":"acceptCount1","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e65000000"}
{"group":"component","name":"hoverItemInvalidCount","expectedStatic":"acceptCount1","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e65030005636f756e7400000064000000"}
{"group":"component","name":"hoverItemStringCount","expectedStatic":"acceptCount1","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e65080005636f756e74000178000000"}
{"group":"component","name":"hoverItemCount99","expectedStatic":"acceptCount99","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e65030005636f756e7400000063000000"}
{"group":"component","name":"hoverItemRemove","expectedStatic":"accept","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a0016216d696e6563726166743a637573746f6d5f6e616d650000000000"}
{"group":"component","name":"hoverItemRemoveNonempty","expectedStatic":"accept","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a0016216d696e6563726166743a637573746f6d5f6e616d6503000178000000010000000000"}
{"group":"component","name":"hoverItemRemoveNumeric","expectedStatic":"reject","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e7473030016216d696e6563726166743a637573746f6d5f6e616d650000000100000000"}
{"group":"component","name":"hoverItemUnknownComponent","expectedStatic":"reject","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a00156d696e6563726166743a756e6b6e6f776e5f666f6f0000000000"}
{"group":"component","name":"hoverItemBadName","expectedStatic":"reject","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730300156d696e6563726166743a637573746f6d5f6e616d650000000100000000"}
{"group":"component","name":"hoverEntityIdString","expectedStatic":"accept","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000b73686f775f656e746974790a0008636f6e74656e747308000474797065000d6d696e6563726166743a7069670800026964002430303030303030302d303030302d303030302d303030302d303030303030303030303030000000"}
{"group":"component","name":"hoverEntityIdInts","expectedStatic":"accept","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000b73686f775f656e746974790a0008636f6e74656e747308000474797065000d6d696e6563726166743a7069670b000269640000000400000000000000000000000000000000000000"}
{"group":"component","name":"hoverEntityIdBytes","expectedStatic":"accept","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000b73686f775f656e746974790a0008636f6e74656e747308000474797065000d6d696e6563726166743a70696707000269640000000400000000000000"}
{"group":"component","name":"hoverEntityIdLength","expectedStatic":"reject","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000b73686f775f656e746974790a0008636f6e74656e747308000474797065000d6d696e6563726166743a7069670b0002696400000003000000000000000000000000000000"}
{"group":"component","name":"hoverEntityBadNameLenient","expectedStatic":"acceptNoName","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000b73686f775f656e746974790a0008636f6e74656e747308000474797065000d6d696e6563726166743a7069670b0002696400000004000000000000000000000000000000000300046e616d6500000001000000"}
{"group":"component","name":"hoverEntityUnknownType","expectedStatic":"reject","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000b73686f775f656e746974790a0008636f6e74656e74730800047479706500156d696e6563726166743a756e6b6e6f776e5f666f6f0b000269640000000400000000000000000000000000000000000000"}
```

### 指定 payload、patch 与 FLAT：56 条

<!-- payload-vectors -->
```jsonl
{"group":"payload","name":"unbreakableEmpty","expectedStatic":"acceptTooltipTrue","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a000b756e627265616b61626c650000000000"}
{"group":"payload","name":"unbreakableBool256","expectedStatic":"acceptTooltipFalse","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a000b756e627265616b61626c6503000f73686f775f696e5f746f6f6c746970000001000000000000"}
{"group":"payload","name":"unbreakableBadBool","expectedStatic":"reject","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a000b756e627265616b61626c6508000f73686f775f696e5f746f6f6c7469700004747275650000000000"}
{"group":"payload","name":"unbreakableInt","expectedStatic":"reject","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e747303000b756e627265616b61626c650000000100000000"}
{"group":"payload","name":"rarityRare","expectedStatic":"accept","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e747308000672617269747900047261726500000000"}
{"group":"payload","name":"rarityUpper","expectedStatic":"reject","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e747308000672617269747900045241524500000000"}
{"group":"payload","name":"rarityOrdinal","expectedStatic":"reject","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730300067261726974790000000200000000"}
{"group":"payload","name":"adventureBareEmpty","expectedStatic":"acceptUnconditionalTooltipTrue","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a000c63616e5f706c6163655f6f6e0000000000"}
{"group":"payload","name":"adventureEmptyPredicates","expectedStatic":"acceptSimpleFallback","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a000963616e5f627265616b09000a707265646963617465730a000000000000000000"}
{"group":"payload","name":"adventureBadTooltipFallback","expectedStatic":"acceptSimpleFallback","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a000963616e5f627265616b08000f73686f775f696e5f746f6f6c74697000036261640000000000"}
{"group":"payload","name":"adventureFullTooltipFalse","expectedStatic":"accept","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a000c63616e5f706c6163655f6f6e09000a707265646963617465730a000000010001000f73686f775f696e5f746f6f6c746970000000000000"}
{"group":"payload","name":"adventureFullBadBlockFallback","expectedStatic":"acceptSimpleFallback","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a000963616e5f627265616b09000a707265646963617465730a00000001080006626c6f636b7300176d696e6563726166743a6d697373696e675f626c6f636b000000000000"}
{"group":"payload","name":"adventureBareBadBlock","expectedStatic":"reject","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a000963616e5f627265616b080006626c6f636b7300176d696e6563726166743a6d697373696e675f626c6f636b0000000000"}
{"group":"payload","name":"adventureBlocksEmpty","expectedStatic":"accept","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a000963616e5f627265616b090006626c6f636b7308000000000000000000"}
{"group":"payload","name":"adventureStateInt","expectedStatic":"reject","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a000963616e5f627265616b0a0005737461746503000361676500000001000000000000"}
{"group":"payload","name":"adventureStateRangeEmpty","expectedStatic":"accept","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a000963616e5f627265616b0a000573746174650a000361676500000000000000"}
{"group":"payload","name":"adventureStateUnknownName","expectedStatic":"accept","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a000963616e5f627265616b0a000573746174650800106d697373696e675f70726f7065727479000b6e6f745f615f76616c7565000000000000"}
{"group":"payload","name":"adventureNbtString","expectedStatic":"accept","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a000963616e5f627265616b0800036e627400027b7d0000000000"}
{"group":"payload","name":"adventureNbtCompound","expectedStatic":"accept","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a000963616e5f627265616b0a00036e6274000000000000"}
{"group":"payload","name":"adventureNbtBadString","expectedStatic":"reject","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a000963616e5f627265616b0800036e627400017b0000000000"}
{"group":"payload","name":"foodMinimal","expectedStatic":"acceptDefaults","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a0004666f6f640300096e7574726974696f6e0000000105000a73617475726174696f6e000000000000000000"}
{"group":"payload","name":"foodMissingNutrition","expectedStatic":"reject","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a0004666f6f6405000a73617475726174696f6e000000000000000000"}
{"group":"payload","name":"foodNegativeNutrition","expectedStatic":"reject","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a0004666f6f640300096e7574726974696f6effffffff05000a73617475726174696f6e000000000000000000"}
{"group":"payload","name":"foodNegativeSaturation","expectedStatic":"accept","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a0004666f6f640300096e7574726974696f6e0000000105000a73617475726174696f6ebf8000000000000000"}
{"group":"payload","name":"foodNaNSaturation","expectedStatic":"accept","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a0004666f6f640300096e7574726974696f6e0000000105000a73617475726174696f6e7fc000000000000000"}
{"group":"payload","name":"foodEatSecondsZero","expectedStatic":"reject","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a0004666f6f640300096e7574726974696f6e0000000105000a73617475726174696f6e0000000005000b6561745f7365636f6e6473000000000000000000"}
{"group":"payload","name":"foodEatSecondsNaN","expectedStatic":"reject","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a0004666f6f640300096e7574726974696f6e0000000105000a73617475726174696f6e0000000005000b6561745f7365636f6e64737fc000000000000000"}
{"group":"payload","name":"foodEatSecondsInfinity","expectedStatic":"reject","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a0004666f6f640300096e7574726974696f6e0000000105000a73617475726174696f6e0000000005000b6561745f7365636f6e64737f8000000000000000"}
{"group":"payload","name":"foodBadCanAlwaysEat","expectedStatic":"reject","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a0004666f6f640300096e7574726974696f6e0000000105000a73617475726174696f6e0000000008000e63616e5f616c776179735f6561740004747275650000000000"}
{"group":"payload","name":"foodConvertCountIgnored","expectedStatic":"acceptCount1","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a0004666f6f640300096e7574726974696f6e0000000105000a73617475726174696f6e000000000a00117573696e675f636f6e76657274735f746f0800026964000f6d696e6563726166743a73746f6e65080005636f756e740003626164000000000000"}
{"group":"payload","name":"foodConvertAir","expectedStatic":"reject","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a0004666f6f640300096e7574726974696f6e0000000105000a73617475726174696f6e000000000a00117573696e675f636f6e76657274735f746f0800026964000d6d696e6563726166743a616972000000000000"}
{"group":"payload","name":"foodEffectAmplifier256","expectedStatic":"acceptAmplifier0","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a0004666f6f640300096e7574726974696f6e0000000105000a73617475726174696f6e00000000090007656666656374730a000000010a00066566666563740800026964000f6d696e6563726166743a7370656564030009616d706c69666965720000010000000000000000"}
{"group":"payload","name":"foodEffectAmplifierMinus1","expectedStatic":"acceptAmplifier255","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a0004666f6f640300096e7574726974696f6e0000000105000a73617475726174696f6e00000000090007656666656374730a000000010a00066566666563740800026964000f6d696e6563726166743a7370656564030009616d706c6966696572ffffffff00000000000000"}
{"group":"payload","name":"foodEffectHiddenNoId","expectedStatic":"acceptInheritEffectId","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a0004666f6f640300096e7574726974696f6e0000000105000a73617475726174696f6e00000000090007656666656374730a000000010a00066566666563740800026964000f6d696e6563726166743a73706565640a000d68696464656e5f6566666563740300086475726174696f6effffffff0000000000000000"}
{"group":"payload","name":"foodEffectHiddenBadType","expectedStatic":"reject","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a0004666f6f640300096e7574726974696f6e0000000105000a73617475726174696f6e00000000090007656666656374730a000000010a00066566666563740800026964000f6d696e6563726166743a737065656403000d68696464656e5f6566666563740000000100000000000000"}
{"group":"payload","name":"foodEffectUnknownId","expectedStatic":"reject","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a0004666f6f640300096e7574726974696f6e0000000105000a73617475726174696f6e00000000090007656666656374730a000000010a0006656666656374080002696400186d696e6563726166743a6d697373696e675f65666665637400000000000000"}
{"group":"payload","name":"foodProbabilityNaN","expectedStatic":"reject","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a0004666f6f640300096e7574726974696f6e0000000105000a73617475726174696f6e00000000090007656666656374730a000000010a00066566666563740800026964000f6d696e6563726166743a73706565640005000b70726f626162696c6974797fc00000000000000000"}
{"group":"payload","name":"foodProbabilityWireMinusZero","expectedStatic":"acceptProbabilityPlusZero","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a0004666f6f640300096e7574726974696f6e0000000105000a73617475726174696f6e00000000090007656666656374730a000000010a00066566666563740800026964000f6d696e6563726166743a73706565640005000b70726f626162696c69747980000000000000000000"}
{"group":"payload","name":"foodProbabilityDoubleUnderflowMinusZero","expectedStatic":"reject","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a0004666f6f640300096e7574726974696f6e0000000105000a73617475726174696f6e00000000090007656666656374730a000000010a00066566666563740800026964000f6d696e6563726166743a73706565640006000b70726f626162696c697479b58dee7a4ad4b81f000000000000"}
{"group":"payload","name":"toolRulesEmpty","expectedStatic":"acceptDefaults","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a0004746f6f6c09000572756c65730a000000000000000000"}
{"group":"payload","name":"toolMissingRules","expectedStatic":"reject","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a0004746f6f6c0000000000"}
{"group":"payload","name":"toolNegativeDefaultSpeed","expectedStatic":"accept","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a0004746f6f6c09000572756c65730a0000000005001464656661756c745f6d696e696e675f7370656564bf8000000000000000"}
{"group":"payload","name":"toolNaNDefaultSpeed","expectedStatic":"accept","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a0004746f6f6c09000572756c65730a0000000005001464656661756c745f6d696e696e675f73706565647fc000000000000000"}
{"group":"payload","name":"toolNegativeDamagePerBlock","expectedStatic":"reject","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a0004746f6f6c09000572756c65730a0000000003001064616d6167655f7065725f626c6f636bffffffff0000000000"}
{"group":"payload","name":"toolRuleBlocksEmpty","expectedStatic":"accept","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a0004746f6f6c09000572756c65730a00000001090006626c6f636b730800000000000000000000"}
{"group":"payload","name":"toolRuleMissingBlocks","expectedStatic":"reject","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a0004746f6f6c09000572756c65730a0000000105000573706565643f800000000000000000"}
{"group":"payload","name":"toolRuleSpeedZero","expectedStatic":"reject","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a0004746f6f6c09000572756c65730a00000001080006626c6f636b73000f6d696e6563726166743a73746f6e65050005737065656400000000000000000000"}
{"group":"payload","name":"toolRuleBadCorrectForDrops","expectedStatic":"reject","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a0004746f6f6c09000572756c65730a00000001080006626c6f636b73000f6d696e6563726166743a73746f6e65080011636f72726563745f666f725f64726f7073000474727565000000000000"}
{"group":"payload","name":"toolRuleUnknownBlock","expectedStatic":"reject","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a0004746f6f6c09000572756c65730a00000001080006626c6f636b7300176d696e6563726166743a6d697373696e675f626c6f636b000000000000"}
{"group":"payload","name":"patchCanonicalDuplicate","expectedStatic":"reject","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e747308000b637573746f6d5f6e616d6500032261220800156d696e6563726166743a637573746f6d5f6e616d65000322622200000000"}
{"group":"payload","name":"patchAddRemoveSameType","expectedStatic":"acceptDecodedMapOrderDeterminesFinal","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e747303000664616d616765000000010a0011216d696e6563726166743a64616d6167650000000000"}
{"group":"payload","name":"patchTransientAdd","expectedStatic":"reject","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a001263726561746976655f736c6f745f6c6f636b0000000000"}
{"group":"payload","name":"patchTransientRemove","expectedStatic":"reject","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a00132163726561746976655f736c6f745f6c6f636b0000000000"}
{"group":"payload","name":"flatNameString","expectedStatic":"accept","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e747308000b637573746f6d5f6e616d65000322612200000000"}
{"group":"payload","name":"flatNameCompound","expectedStatic":"reject","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e74730a000b637573746f6d5f6e616d65080004746578740001610000000000"}
{"group":"payload","name":"flatNameJsonNumericBool","expectedStatic":"reject","observed":"accepted","nbt":"0a080004746578740001610a000a686f7665724576656e74080006616374696f6e000973686f775f6974656d0a0008636f6e74656e74730800026964000f6d696e6563726166743a73746f6e650a000a636f6d706f6e656e747308000b637573746f6d5f6e616d6500157b2274657874223a2261222c22626f6c64223a317d00000000"}
```

### 附魔 / 属性裸 payload：29 条

E-* 用于 enchantments / stored_enchantments；非空合法结果以 ENCHANTMENT 注册上下文包含 minecraft:sharpness、不含 test:absent 为条件。A-* 用于 attribute_modifiers，合法属性使用内建 minecraft:generic.attack_damage。两组裸 payload 实际由 readWireNbt 物化且读取到 remaining=0；这只证明匿名 NBT 字节结构。

A-valid 的基本 Entry 为 `{type:String("minecraft:generic.attack_damage"),id:String("test:x"),amount:Double(1),operation:String("add_value")}`；A-nan / A-infinity 替换 amount，A-id-empty 用空 ResourceLocation，A-duplicates 保留两项相同 Entry。E-fraction / E-nan / E-long-wrap 分别为 Double(255.9)、Double(NaN)、Long(4294967296)。具体数值位型、字段类型与全部根结构均固定在以下字节中。

<!-- bare-vectors -->
```jsonl
{"group":"bare","name":"E-empty","expectedStatic":"accept","observed":"parsed","remaining":0,"nbt":"0a00"}
{"group":"bare","name":"E-full-empty","expectedStatic":"accept","observed":"parsed","remaining":0,"nbt":"0a0a00066c6576656c730000"}
{"group":"bare","name":"E-zero","expectedStatic":"acceptLevel0","observed":"parsed","remaining":0,"nbt":"0a0300136d696e6563726166743a73686172706e6573730000000000"}
{"group":"bare","name":"E-max","expectedStatic":"acceptLevel255","observed":"parsed","remaining":0,"nbt":"0a0300136d696e6563726166743a73686172706e657373000000ff00"}
{"group":"bare","name":"E-range","expectedStatic":"reject","observed":"parsed","remaining":0,"nbt":"0a0300136d696e6563726166743a73686172706e6573730000010000"}
{"group":"bare","name":"E-negative","expectedStatic":"reject","observed":"parsed","remaining":0,"nbt":"0a0300136d696e6563726166743a73686172706e657373ffffffff00"}
{"group":"bare","name":"E-fraction","expectedStatic":"acceptLevel255","observed":"parsed","remaining":0,"nbt":"0a0600136d696e6563726166743a73686172706e657373406ffccccccccccd00"}
{"group":"bare","name":"E-nan","expectedStatic":"acceptLevel0","observed":"parsed","remaining":0,"nbt":"0a0600136d696e6563726166743a73686172706e6573737ff800000000000000"}
{"group":"bare","name":"E-long-wrap","expectedStatic":"acceptLevel0","observed":"parsed","remaining":0,"nbt":"0a0400136d696e6563726166743a73686172706e657373000000010000000000"}
{"group":"bare","name":"E-type","expectedStatic":"reject","observed":"parsed","remaining":0,"nbt":"0a0800136d696e6563726166743a73686172706e65737300013100"}
{"group":"bare","name":"E-unknown","expectedStatic":"reject","observed":"parsed","remaining":0,"nbt":"0a03000b746573743a616273656e740000000100"}
{"group":"bare","name":"E-alias","expectedStatic":"reject","observed":"parsed","remaining":0,"nbt":"0a03000973686172706e657373000000010300136d696e6563726166743a73686172706e6573730000000200"}
{"group":"bare","name":"E-tooltip-type","expectedStatic":"reject","observed":"parsed","remaining":0,"nbt":"0a0a00066c6576656c730008000f73686f775f696e5f746f6f6c74697000047472756500"}
{"group":"bare","name":"E-full-extra","expectedStatic":"accept","observed":"parsed","remaining":0,"nbt":"0a0a00066c6576656c7300080007756e6b6e6f776e000769676e6f72656400"}
{"group":"bare","name":"A-empty","expectedStatic":"accept","observed":"parsed","remaining":0,"nbt":"090a00000000"}
{"group":"bare","name":"A-full-empty","expectedStatic":"accept","observed":"parsed","remaining":0,"nbt":"0a0900096d6f646966696572730a0000000000"}
{"group":"bare","name":"A-empty-array","expectedStatic":"accept","observed":"parsed","remaining":0,"nbt":"0700000000"}
{"group":"bare","name":"A-valid","expectedStatic":"acceptSlotAny","observed":"parsed","remaining":0,"nbt":"090a0000000108000474797065001f6d696e6563726166743a67656e657269632e61747461636b5f64616d61676508000269640006746573743a78060006616d6f756e743ff00000000000000800096f7065726174696f6e00096164645f76616c756500"}
{"group":"bare","name":"A-nan","expectedStatic":"accept","observed":"parsed","remaining":0,"nbt":"090a0000000108000474797065001f6d696e6563726166743a67656e657269632e61747461636b5f64616d61676508000269640006746573743a78060006616d6f756e747ff80000000000000800096f7065726174696f6e00096164645f76616c756500"}
{"group":"bare","name":"A-infinity","expectedStatic":"accept","observed":"parsed","remaining":0,"nbt":"090a0000000108000474797065001f6d696e6563726166743a67656e657269632e61747461636b5f64616d61676508000269640006746573743a78060006616d6f756e747ff00000000000000800096f7065726174696f6e00096164645f76616c756500"}
{"group":"bare","name":"A-operation-int","expectedStatic":"reject","observed":"parsed","remaining":0,"nbt":"090a0000000108000474797065001f6d696e6563726166743a67656e657269632e61747461636b5f64616d61676508000269640006746573743a78060006616d6f756e743ff00000000000000300096f7065726174696f6e0000000000"}
{"group":"bare","name":"A-slot-unknown","expectedStatic":"reject","observed":"parsed","remaining":0,"nbt":"090a0000000108000474797065001f6d696e6563726166743a67656e657269632e61747461636b5f64616d61676508000269640006746573743a78060006616d6f756e743ff00000000000000800096f7065726174696f6e00096164645f76616c7565080004736c6f740003616c6c00"}
{"group":"bare","name":"A-type-unknown","expectedStatic":"reject","observed":"parsed","remaining":0,"nbt":"090a0000000108000474797065000b746573743a616273656e7408000269640006746573743a78060006616d6f756e743ff00000000000000800096f7065726174696f6e00096164645f76616c756500"}
{"group":"bare","name":"A-amount-type","expectedStatic":"reject","observed":"parsed","remaining":0,"nbt":"090a0000000108000474797065001f6d696e6563726166743a67656e657269632e61747461636b5f64616d61676508000269640006746573743a78080006616d6f756e740001310800096f7065726174696f6e00096164645f76616c756500"}
{"group":"bare","name":"A-id-missing","expectedStatic":"reject","observed":"parsed","remaining":0,"nbt":"090a0000000108000474797065001f6d696e6563726166743a67656e657269632e61747461636b5f64616d616765060006616d6f756e743ff00000000000000800096f7065726174696f6e00096164645f76616c756500"}
{"group":"bare","name":"A-tooltip-type","expectedStatic":"reject","observed":"parsed","remaining":0,"nbt":"0a0900096d6f646966696572730a0000000008000f73686f775f696e5f746f6f6c74697000047472756500"}
{"group":"bare","name":"A-duplicates","expectedStatic":"acceptKeepBoth","observed":"parsed","remaining":0,"nbt":"090a0000000208000474797065001f6d696e6563726166743a67656e657269632e61747461636b5f64616d61676508000269640006746573743a78060006616d6f756e743ff00000000000000800096f7065726174696f6e00096164645f76616c75650008000474797065001f6d696e6563726166743a67656e657269632e61747461636b5f64616d61676508000269640006746573743a78060006616d6f756e743ff00000000000000800096f7065726174696f6e00096164645f76616c756500"}
{"group":"bare","name":"A-id-empty","expectedStatic":"acceptIdMinecraftEmptyPath","observed":"parsed","remaining":0,"nbt":"090a0000000108000474797065001f6d696e6563726166743a67656e657269632e61747461636b5f64616d61676508000269640000060006616d6f756e743ff00000000000000800096f7065726174696f6e00096164645f76616c756500"}
{"group":"bare","name":"A-array-nonempty","expectedStatic":"reject","observed":"parsed","remaining":0,"nbt":"070000000101"}
```

### 从文档复跑结构读取

下列 ES module 从本文件三个 JSONL 块读取样例，逐条检查匿名 NBT 全部字节消费，并对 Component 根复跑 metadata 结构读取。它不执行官方 CODEC，也不验证 expectedStatic。领域实现完成后，应以单独领域验证结果对照 expectedStatic，保留这组原始读取观察。

```js
import fs from "node:fs";
import { createWireCursor } from "./src/adapters/minecraft/wireCursor.js";
import { readWireNbt } from "./src/adapters/minecraft/wireNbt.js";
import { createWirePreflight } from "./src/adapters/minecraft/wirePreflight.js";
import { metadataTypes } from "./tests/helpers/metadataWire.js";
const source = fs.readFileSync(
  "research/protocol/component-java-1.21.1.md","utf8");
const blocks = [...source.matchAll(/`{3}jsonl\r?\n([\s\S]*?)\r?\n`{3}/g)];
const rows = blocks.flatMap(block => block[1].trim()
  .split(/\r?\n/).map(line => JSON.parse(line)));
const metadata = createWirePreflight({
  types:metadataTypes(),root:"entityMetadata",materialize:true});
const counts = new Map();
for (const row of rows) {
  const nbt = Buffer.from(row.nbt,"hex");
  const cursor = createWireCursor(nbt);
  readWireNbt(cursor,{materialize:true});
  if (cursor.remaining !== 0) throw new Error(row.name);
  if (row.group !== "bare") {
    metadata.validate(Buffer.concat([
      Buffer.from("020601","hex"),nbt,Buffer.from([255])]));
  }
  counts.set(row.group,(counts.get(row.group) ?? 0)+1);
}
process.stdout.write(JSON.stringify(Object.fromEntries(counts))+"\n");
```

预期读取计数为 `{"component":51,"payload":56,"bare":29}`。该复跑不比较存储的 observed 字符串；若当前读取器的领域准入行为已变化，应检查对应变化及领域回归，不能改静态预期来迎合结果。

## 实现复核检查点

| 层级 | 必须对照的行为 |
| --- | --- |
| Component | 根类型、非空列表、typed 无回退、fuzzy 顺序、extra 与递归 |
| Style / events | 未指定样式继承、严格 Optional、Java 十六进制、click action 允许集、hover 现代 / legacy alternative |
| ItemStack / Patch | FULL 与 SINGLE 区分、count 错值回退、持久化注册、移除值映射、规范化键重复错误、addition / removal 合并次序 |
| 数据表示 | NBT 与 FLAT JSON 的布尔和数值语义分开、注册上下文贯穿嵌套、非有限值与源零转换 |
| 指定 payload | 逐字段默认和范围、FULL / bare 实际 alternative、动态附魔与内建属性 / 效果 / BLOCK getter 区分、隐藏效果递归、Tool 两次独立规则匹配 |
| 证据 | 目录注册完整性、静态 CODEC 结论、DFU 参照、当前结构读取结果分别核对 |

完整Component解码与getString的[280项官方参考](component-text-java-1.21.1.md)覆盖JSON、FLAT、SNBT、匿名NBT与显式构造；[领域契约](../../docs/design/component-domain.md)规定共享上下文、字段顺序、表达式与ItemStack互递归。

Gson/JsonOps 的独立参照见[156 项固定参考](component-json-java-1.21.1.md)，TagParser/Brigadier 见[174 项 SNBT 参考](component-snbt-java-1.21.1.md)。其余目录 payload 的完整内部准入及完整官方 Minecraft CODEC 运行对照继续补充对应契约与向量。
