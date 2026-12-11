# Component 的 JSON 文本与 JsonOps 读取

[JSON 读取器](../../src/adapters/minecraft/componentJson.js)供 FLAT Component、书本页与 legacy hover 的 JSON 文本解码。语法依据是[固定 Gson 2.10.1 参考](../../research/protocol/component-json-java-1.21.1.md)，生成树与后续读取沿用调用链的[同一签发预算](component-decode-budget.md)。

## 入口与表示

| 入口 | 契约 |
| --- | --- |
| parseComponentJson(source,budget) | source 为原始字符串；按 Gson JsonParser.parseString 读取，返回冻结的有序树 |
| createComponentJsonArray(values,budget) | 将同预算值与 Java null 的连续数组物化为新冻结 Array |
| requireComponentJsonValue(value,budget) | 仅接受当前模块以同一预算签发的值；外来对象、Proxy 或跨预算读取为工程错误 |

每个正常子值都有签发身份；字段条目只是映射表示，不作为值端口签发。节点分别为：

| kind | 数据 |
| --- | --- |
| null | 无载荷 |
| string | value 保留原始 UTF-16 单元 |
| boolean | value 为布尔 |
| number | lexeme 保留十进制词素，包括负零和巨大指数 |
| array | values 为冻结的有序值列表 |
| object | entries 为冻结的有序 {key,value} 列表 |

对象使用首次插入顺序，重复解码后的字段名由后值覆盖。整数名称不重排，空名称和 __proto__ 都按普通名称保存；Null 条目保留。JsonOps 负责字段查找时的缺失语义与数值解释。

## 语法边界

读取首根时接受 Gson 的宽松语法，包括前置或内部注释、单引号、裸名称与值、= 或 =>、分号。对象尾分隔符失败；数组空缺及尾分隔符生成 Null。空输入、四种普通空白或合法注释后的 EOF 生成 Null。

首位置 BOM 可消费；精确非执行前缀 )]}' 加 LF 只在首根前消费一次。结构空白仅为 SP、TAB、CR、LF。裸词素分隔符另包含 FF、#、逗号、斜杠、冒号、分号、等号、方括号、反斜杠与花括号；单、双引号可以出现在已开始的裸词素内部。

关键字只接受 ASCII 大小写变体，并要求整个词素匹配。U+2028/U+2029 保留在同一裸词素内，不能作为结构空白。数值符合 JSON 十进制语法且少于 1024 UTF-16 单元时保留为 Number；1024 单元起按 Gson 缓冲分支成为 String，起始偏移不改变分界。

引号内原始控制字符和孤立代理项保留；Unicode 转义只读取四个 ASCII 十六进制单元。反斜杠加单引号或 LF 接受，其他转义按固定 Gson 分支判断。

非 Null 根只允许尾部 SP、TAB、CR、LF，尾部注释失败；Null 根返回后不再读取后续文本。完整 Component 根的 Null 拒绝属于后续领域准入。

## JsonOps 读取端口

[createComponentJsonOps](../../src/adapters/minecraft/componentJsonOps.js)接收同一预算签发的 JSON 根与该预算。方法可读取该预算后来签发的其他节点；原始对象、复制节点、Proxy、跨预算值与 undefined 均为工程错误。Java null 仅作为列表或映射流的空值视图传入读取方法，不能作为工厂根。

| 接口 | 返回及条件 |
| --- | --- |
| root | 原有冻结 JSON 根 |
| readString / readBoolean / readNumber(value) | 严格要求 String、Boolean、Number；Number 返回保留 lexeme 的节点 |
| readMap(value) | Object 的有序 entries，保留 genuine JsonNull |
| readField(value,name) | 名称须为原始字符串；不存在或 JsonNull 返回 undefined |
| readList(value) | Array 的冻结视图；JsonNull 元素替换为 Java null |
| createList(values) | 生成同预算签发 Array；浅复用源值，Java null 归一为 JsonNull |
| numberToByte / Short / Int / Long / Float / Double(value) | 只转换 Number；Long 为 signed64 BigInt |
| convertToJava(value) | 冻结的带 type 的 Java 值表示 |

readList 无 Null 时复用源数组；含 Null 时按数组身份缓存新视图，同一 Ops 重读不再计数据。缓存属于当前 Ops，新实例重新生成并累计计费。源树的 Null 节点保持完整。

类型不匹配签发 ComponentCodecDataError，可参与当前 CODEC 的明确回退。字段 Null 归缺失与映射迭代保留 Null 分别判断；type:null 因查找缺失进入 fuzzy。工厂根和读取签发身份错误不参与回退。

## 列表构造

createList 通过 createComponentJsonArray 签发新 Array。源节点保持身份、数值词素与 UTF-16 文本；Java null 归一为本次构造共享的 JsonNull。同预算其他 Ops 可读取该新树。只接受普通连续数组，Proxy、访问器、空缺、额外字段与跨预算值均为硬错误；原数组后续修改不影响结果。

解析与构造均记录私有容器高度。新 Array 高度为一加最高子容器高度，空 Array 高度为一；高度与当前父层级合并检查同一 512 上限。逐次包裹、复用深树或跨 Ops 读取不能绕过生成深度边界。读取高度只消费固定工作，不重复遍历已计费子树。

键数组、引用、外层表示与新 JsonNull 在分配前预占数据；签发高度元数据只增加工作量，失败保持已耗额度。[列表构造回归](../../tests/component-json-create-list.test.js)覆盖来源、冻结、null 归一、额度、生成深度与 ListCodec 完整成功及 partial 的实际余项。列表回调、错误和源提供顺序另对照[官方参考](../../research/protocol/list-codec-java-1.21.1.md)。

## Number 与 Java 表示

[53 项 Java 21 参考](../../research/protocol/component-json-ops-java-1.21.1.md)固定构造边界、整数低位、浮点选型与递归异常。int/long 向零截断后取低 32/64 位，byte/short 再取 int 低位；不能先经 JavaScript Number 或使用 NBT 浮点夹取规则。系数扫描后以模 2^64 累积，乘10中间值最多 68 位；scale<=-64 直接得到低位零，其他负 scale 最多追加 63 个虚拟零。

BigDecimal 构造检查小数位数减指数所得 scale 的 signed32 范围；指数去前导零后最多十位。零系数也执行构造检查，不能单独要求指数处于 signed32。直接 Float 读取使用十进制到 binary32 的舍入，Double 读取使用已准入词素转换；这两个入口不执行 BigDecimal 构造。

convertToJava 先检查构造，再取精确 signed64 并选择 Byte/Short/Int/Long；不能精确表示时按 decimal→Double→Float→Double 是否相等选择 Float 或 Double。精确整数最多累积 19 个有效位；不展开巨大幂或虚拟零文本。直接 Float 与 JavaOps 的选型保留各自舍入路径，负零、下溢和 Infinity 按对应入口判断。

| type | value |
| --- | --- |
| byte / short / int / float / double | 对应宽度的 number |
| long | signed64 BigInt |
| string / boolean / null | 原 UTF-16 字符串、boolean 或 null |
| list | 有序 Java 值数组 |
| byteList / intList / longList | NbtOps 转换的数值列表族；JSON 普通 Array 不生成这些类型 |
| map | 有序 {key:string,value:Java 值} entries |

Java 表示递归冻结，Map 的键与 String 载荷复用已计费文本。根 genuine JsonNull 转为 null 表示；列表与映射流将子 JsonNull 变成 Java null，再递归时硬抛 ComponentJavaConversionError，对应官方 NullPointerException。转换按条目顺序发生，因此空值和坏 Number 的先后决定第一项硬失败。

构造失败抛 ComponentJsonNumberError，reason 为 exponentDigits 或 scaleOutOfRange，对应 NumberFormatException。两类异常、签发身份与预算错误均不属于 CODEC 数据失败；默认和 alternative 不能吞掉。Java 数值的文本使用[独立格式化端口](component-text-decoding.md#java-数值文本)；translatable 参数过滤、完整 Component 根准入和字段长度由后续领域处理器完成。

## 资源与失败

容器进入计入同一 512 深度上限，并在 finally 中恢复父层级；Gson 本身的可接受深度另行判断。生成包装、字段、索引与文本前预占额度，重复键的旧值与中间裸词素保留已消耗额度。失败不发布部分树，节点、文本与工作累计不恢复。

字符串采用最多 1024 单元的临时数字缓冲，片段总量受输出文本额度约束。UTF-8 逐单元预占，成对代理项计 3+1 字节，配对状态跨片段保留。扫描、字符串转换、正则、容器追加、覆盖及冻结前计工作；内部索引仅按已生成条目增长。

语法错误为签发的 ComponentJsonSyntaxError，reason 表示失败类别，cursor 是本读取器失败时已消费的 UTF-16 位置。该游标不超过输入长度。显式语法错误可参与[CODEC 数据回退](component-codec-control.md)，预算、签发身份与工程异常直接传播。

JsonOps 的列表视图预占元素数加一的节点和全部索引字节。Java 标量包装预占三个节点及 type/value 名称与类型文本；复用 String 载荷时为两个节点。List/Map 外层各预占三个节点，分别为 13/12 文本字节；每个 List 引用另占一节点及索引字节，每个 Map entry 另占四节点及 8 加索引长度的文本字节，键文本复用。索引转换、条目生成与冻结前检查工作额度；重复 Java 转换累计新表示，失败不发布部分容器。

## 回归与维护

[实现回归](../../tests/component-json.test.js)对照原 156 项的语法接受、拒绝和有序树结构，以及[36 项行分隔符输入](../../research/protocol/reference/gson-json-2.10.1-unicode-inputs.json)与[官方结果](../../research/protocol/reference/gson-json-2.10.1-unicode-results.jsonl)。另检查 512/513 深度、父预算、跨预算拒绝、1023/1024 数字分界、冻结、特殊名称、分片代理项、生成失败累计和硬错误传播。

[Java 复跑入口](../../tools/replay-gson-reference.mjs)共用固定 GsonJsonProbe 与三份研究库，逐项核验原 156 项及补充 36 项；摘要以归档 LF 字节为准。改动词法、字符串或表示时复跑对应固定参考与实现回归。

[JsonOps 回归](../../tests/component-json-ops.test.js)对照既有参考的 36 个 Number 节点与新增 53 项参考，核验整数、IEEE 位模式、Java 选型和递归结果；异常比较硬错误类别与传播顺序。另覆盖严格类型、MapLike 与列表 Null 差异、缓存、同预算身份、生成预占、工作耗尽前拒绝索引转换、冻结及父层递归释放。[独立 Java 复跑](../../tools/replay-json-ops-reference.mjs)核验固定 Java 21 核心类与库摘要，完整比较研究归档。

规范序列化、FLAT 字段长度及完整 Component、Style、click/hover 和注册上下文继续按[原语验收](../acceptance/minecraft-primitives.md)实现与验收。
