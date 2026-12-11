# Component 的 NBT 读取与列表构造

[createComponentNbtOps](../../src/adapters/minecraft/componentNbtOps.js)为 Java 1.21.1 Component CODEC 提供独立的 NbtOps 读取层，官方字段与字节码依据见[固定证据](../../research/protocol/component-nbt-ops-java-1.21.1.md)。完整 Component 的内容族、Style、click/hover、注册与 ItemStack 由后续领域 CODEC 准入；本端口负责树所有权、读取类型、数值解释、列表构造及带类型的 Java 值转换。

## 输入、所有权与结果

工厂接收完整 `{type,value}` NBT 与可选 `maxNodes/maxTextBytes`，第三参数可绑定[领域共享预算](component-decode-budget.md)。调用[共享 NBT 快照](../../src/contracts/nbt-data.js)一次，显式允许全部合法根，包括带自有 `value:undefined` 的 End 根。允许根类型不表示该根是合法 Component。

每个实例持有独立冻结快照；方法只接受该树的 Tag 或本实例生成的列表根或元素包装。原始输入、其他实例的 Tag、普通 JSON、Proxy 均以 `foreignNbtTag` 拒绝。所有返回对象、数组及 usage 记录冻结；原始输入后续改变不影响实例。

| 接口 | 返回及条件 |
| --- | --- |
| root | 原始数据语义的冻结 NBT 根 |
| readString(tag) | 仅 StringTag 返回字符串 |
| readNumber(tag) | 仅六类数值 Tag 返回原冻结 Tag；解释其 value 时必须使用 numberTo* |
| readBoolean(tag) | 六类数值按 Java Number.byteValue()!=0 返回布尔 |
| readMap(tag) | 仅 Compound 返回自有名称到 Tag 的冻结映射 |
| readField(tag,name) | Compound 的自有字段；缺失为 undefined，不读取继承字段 |
| readList(tag) | List、ByteArray、IntArray 或 LongArray 的冻结 Tag 数组 |
| createList(tags) | 将本实例 Tag 的连续数组物化为新冻结根；复用已有载荷 |
| numberToByte/Short/Int/Long/Float/Double(tag) | 按实际数值 Tag 的 Java boxed Number 转换，Long 返回 signed64 BigInt |
| convertToJava(tag) | 工厂已绑定共享预算时，生成冻结的 Java 值表示 |
| usage() | 源树、列表视图、列表构造和 Java 表示累计使用的节点与 UTF-8 字节 |

Compound 未知字段原样保留，字段是否可选及错误处理由对应 CODEC 决定。空列表在读取层有效，非空要求由具体列表 CODEC 判断。

## 数值解释

快照保留输入 float 的精度、NaN、Infinity 和负零。转换方法先将 FloatTag 解释为 f32，再模拟 FloatTag/DoubleTag 加载工厂的零缓存：源 Tag 的正零和负零均为正零。root/readNumber/readMap/readList 保留原始快照，不提供已完成加载归一化的 PASSTHROUGH 值。

Byte、Short、Int、Long 按 Java 各 boxed Number 的整数截位转换；Float、Double 的整数转换向零截断，NaN 为零，超界夹取到 int/long 边界，再按 byte/short 截位。整数返回零为正零。

Long 转 Float 直接舍入到 f32，采用最近值、半值取偶；不经 Double 中间值。Double 的非零负值转 Float 发生下溢时，结果负零保留。源 Float 先做 f32 宽度解释，再参与其他转换。

布尔读取不能使用 JavaScript Boolean：int 256、double 0.9 和 NaN 为 false；负一与正 Infinity 为 true。Infinity 先转 int 最大值，再截为 byte −1。

## 列表视图与共享预算

List 保持元素次序，按元素类型生成 Tag。只有 List<compound> 对单个元素执行一次空名称解包：Compound 必须仅有一个自有名称 `''`，返回其 Tag；包含其他字段、普通 Compound 根或二层包装不继续解包。三类数值数组分别生成 Byte/Int/Long Tag。

列表视图按 Tag 身份缓存，重复读取同一列表不再计数据。源 Compound 的单空键分类在已计费的签发遍历中建立，新空键包装同时记录分类；构造和读取通过私有分类判断，避免同一宽载荷被多个新列表重复全量枚举。源树与生成视图共用工厂预算，调用方只能缩小[固定上限](../../src/contracts/nbt-data.js)。每个新视图预占：

- 节点为 `1 + 元素数 + 2 × 新包装数`。
- 文本为所有数组索引的 UTF-8 字节，加上新包装的 type/value 字段名共 9 字节及类型名称字节。
- 已有解包 Tag 只计数组位置引用，不重新创建其子树。

先核对节点与文本两种本地及共享预算，再分配和发布视图。任一种预算失败均不增加数据 usage、不缓存部分结果；已执行的工作量由共享预算保留，此前已发布的树与视图保持完整。

## 列表构造

createList 接收普通连续数组，元素必须由当前 Ops 签发。读取列表的冻结视图可直接重新构造；原输入数组的后续变更不影响结果。Proxy、访问器、空缺、额外字段、Java null 和外来 Tag 保持硬失败。

空输入生成 List<end>；同型 Byte、Int、Long 分别生成 ByteArray、IntArray、LongArray。其他同型标记生成对应 List，异型标记生成 List<compound>。Compound 仅含一个空名称字段时再包一层；普通 Compound 复用原 payload，其他元素以空名称 Compound 包装。readList 只解一层，因此原始值、类型宽度及单空键 Compound 语义保持完整。

Float/Double 的 raw payload 浅复用；数值读取继续经过已有加载解释。End 根仍合法，但列表首 End 对应官方 UnsupportedOperationException；后继 End 按项目合法 wire NBT 载荷域硬拒绝。后继 End 的项目拒绝不等同于官方 raw 工厂结果。官方构造、字符串观察与 getList 观察分别见[17项补充参考](../../research/protocol/nbt-create-list-java-1.21.1.md)。

初始快照按前序收集、逆序计算容器高度；新列表沿既有高度合并，计入外层 List 和所需空名称包装。ByteArray/IntArray/LongArray 的数据树高度为零，空 List 高度为一。新树超过 512 或当前父共享预算剩余深度时，在签发结果前硬拒绝；既有子树不因浅复用丢失高度。

构造先预占键数组与引用快照，再预占生成表示；节点、文本和工作均累计，失败保留已实际预占的前缀。源快照高度索引只增加工作量，完整源签发前失败仍不占共享数据额度。[合法域对照回归](../../tests/component-nbt-create-list-reference.test.js)逐项比较官方13项合法输入的类型、结构和列表视图，并保存End/null阶段差异。[构造回归](../../tests/component-nbt-create-list.test.js)覆盖类型族、一次解包、来源、冻结、失败恢复、父预算、重复包装深度及真实 ListCodec 余项。

## Java 值转换

convertToJava(tag)要求工厂第三参数已绑定当前签发预算；没有共享预算的独立读取实例不能调用转换。输入仍限于本实例拥有的冻结 Tag。结果使用与[JsonOps](component-json-decoding.md#number-与-java-表示)共用的 type/value 表示，递归冻结，重复转换生成新表示并累计计费。

六类数值保持源类型，Long 保留 signed64 BigInt；Float 先解释为 f32，Float/Double 的源零按加载工厂归一为正零。Byte 1 返回 byte 数值，不能替换为 boolean。String 复用原 UTF-16 文本，End 根返回 null 表示。

| 源类型 | Java 表示 |
| --- | --- |
| 普通 List | list，载荷为递归 Java 值数组；沿 readList 仅拆一层空名包装 |
| ByteArray / IntArray | byteList / intList，载荷为对应宽度的 number 数组 |
| LongArray | longList，载荷为 signed64 BigInt 数组 |
| Compound | map，载荷为 {key:string,value:Java 值} entries |

三类 primitive List 保留 JavaOps 的数值列表族，不能与普通 List 合并。Compound 的键值是无序映射；数组中条目顺序记录本实例的遍历次序，不承诺匹配官方 HashMap 的迭代次序。列表顺序保持不变，普通 Compound 根不拆空名称。

本入口接收[合法 wire NBT 表示](../../src/contracts/nbt-data.js)：End 只可作为获准根，非空 List 和 Compound 子项不能带 End。raw Java 工厂制造的带 End 子项容器不进入本端口。JsonOps 的容器内 null 异常规则不能据此推广到 NbtOps。

translatable.with 的 ExtraCodecs.JAVA 先转换，再过滤 String/Boolean/Number；List、Map 和三类 primitive List 均不能作为单个标量参数接受。该字段的 PASSTHROUGH/Dynamic 入口会把 Java null 输入归一为源 Ops.empty；这不改变 JsonOps 直接转换 null 的硬异常语义。字段过滤、Component alternative 及字符串折叠由完整 Component CODEC 处理。

转换生成数据纳入本地 usage、缩小后的工厂上限及同一共享预算。标量新包装预占三个节点和 type/value 名称共 9 字节加类型名称；String 复用载荷时为两个节点。List/Map 外层各计三个节点及 13/12 文本字节，primitive List 外层计三个节点及 9 加类型名称长度的文本字节。普通与 primitive List 每个位置另计一个引用节点和索引字节；Map 每个 entry 另计四节点和 8 加索引长度的文本字节，键文本复用。

每个生成容器计入当前父调用的 512 深度边界；primitive List 也计一层。成功和失败均释放当前层级，已耗工作及已生成前缀不回退。失败不发布部分 Java 值；先预占的完整列表视图保持有效，后续读取可继续使用它。节点与文本预占同时成功后才更新本地及共享数据计数。扫描、数值解释、索引转换、追加和冻结前先检查工作额度。

[592 项官方参考](../../research/protocol/component-nbt-java-ops-java-1.21.1.md)与[独立复跑](../../tools/replay-nbt-java-ops-reference.mjs)覆盖源类型、全部空 List 类型、数值精度、数组族、单层解包、特殊名称及递归结构。[转换回归](../../tests/component-nbt-java-ops.test.js)另检查源隔离、冻结、无预算与外来 Tag 硬拒绝、原子预占、失败前缀、较小值恢复、父层递归及工作耗尽传播。

## 错误与验证

`nbtTypeMismatch` 表示当前 CODEC 分支需要的 NBT 类型不匹配。结构、来源、预算和深度错误必须传播；可选字段或 fuzzy 分支不能将这些错误转成缺失或继续接受。读取层不模拟 DataResult 的 partial、optional、lenient 或 alternative 行为。

[读取层回归](../../tests/component-nbt-ops.test.js)核验树隔离、类型、特殊名称、列表一次解包、生成预算及失败恢复；[独立数值参考](../../tests/component-nbt-number-reference.test.js)对照[Java 探针](../../research/protocol/probes/ComponentNumberProbe.java)生成的 308 组固定值，并核验 Long 半值附近的直接舍入。协议 metadata 的整包准备与完整 Component/ParticleOptions/ItemStack 继续按[原语验收](../acceptance/minecraft-primitives.md)接入。
