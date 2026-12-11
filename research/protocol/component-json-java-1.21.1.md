# Java 1.21.1 Component JSON 与文本展开依据

FLAT Component 和 legacy hover 的 JSON 输入使用 Gson 2.10.1 与 DFU 8.0.16 JsonOps。固定样例保存语法解析、数值转换、字段查找和 UTF-16 单元结果，用于实现与升级回归；Component 字段的完整准入按[领域依据](component-java-1.21.1.md)继续判定。

## 固定输入与复跑

[Gson 探针](probes/GsonJsonProbe.java)、[156 个输入](reference/gson-json-2.10.1-inputs.json)与[对应结果](reference/gson-json-2.10.1-results.jsonl)已由 Java 21 执行并经[复跑入口](../../tools/replay-gson-reference.mjs)重新比对。126 项语法解析接受，30 项拒绝。输入、输出、名称和原始 UTF-16 单元逐项关联；accepted 字段表示 JsonParser.parseString 的结果。参考 JSONL 固定使用 LF 行尾，字符串中的 CR/LF 由 UTF-16 单元记录；生成结果按记录比较，独立于运行平台的输出行尾。

Gson 来源为[官方 1.21.1 版本清单](https://piston-meta.mojang.com/v1/packages/cedfc3b6dcbca34e2b478d498bf1d56a8fa2f404/1.21.1.json)中的 com.google.code.gson:gson:2.10.1。清单 SHA-1 为 cedfc3b6dcbca34e2b478d498bf1d56a8fa2f404，SHA-256 为 ed3202642cdaf1a18b50ccf0bded72fc7568d8e03ab416fbcc3cbb32c87704e2；[Gson JAR](https://libraries.minecraft.net/com/google/code/gson/gson/2.10.1/gson-2.10.1.jar)为 283367 字节，SHA-1 为 b3add478d4382b78ea20b1671390a858002feb6c。

| 复跑参考库 | SHA-256 |
| --- | --- |
| Gson 2.10.1 | 4241c14a7727c34feea6507ec801318a3d4a90f070e4525681079fb94ee4c593 |
| DFU 8.0.16 | ffc138bc2596c291781b0d5e211ccac51f0f2345f27fc2742f335cedf7e2870d |
| Guava 32.1.2-jre | bc65dea7cfd9e4dacf8419d8af0e741655857d27885bb35d943d7187fc3a8fce |

复跑入口接收 --javac、--java、--gson、--dfu、--guava 五个具名路径。编译器需支持该探针的 Java 17 语法；--java 必须指向 Java 21。入口先核验三份材料与参考库摘要，再在系统临时目录下的 `craftbody-reference/gson-json-reference-replay` 编译和执行，逐项比较固定结果。归档数据与参考库的摘要在入口中固定。入口共用一次编译，另逐项比较下文 36 个 Unicode 裸词素补充。

## Gson 语法与字符串

JsonParser.parseString 0–11 调用 Reader 入口；parseReader(JsonReader) 0–21 临时开启 lenient 并恢复原设置。Reader 入口 14–41 只对非 JsonNull 根执行恢复后的严格尾部检查。

| 输入 | 解析行为 |
| --- | --- |
| 前置或内部 //、#、/* */ 注释 | 接受；非 null 根的尾部注释拒绝 |
| 空输入、普通空白、合法行注释 | JsonNull |
| null 后的第二根、非法分隔符或未结束内容 | 首根仍为 JsonNull，尾部未读取；Component 根另行拒绝 null |
| 单引号、裸字段名与值、= 或 =>、分号 | 接受 |
| 对象尾逗号或尾分号 | 拒绝 |
| 数组空缺元素或尾分隔符 | 生成 JsonNull；[a,] 为 ["a",null]，[,] 为 [null,null] |
| 首位置 BOM、精确前缀 )]}' 加 LF | 接受；前缀前允许普通空白；前缀改为 CRLF、缺 LF 或重复则拒绝 |
| TRUE、FaLsE、NuLl | 按不区分 ASCII 大小写的关键字解释 |
| NaN、Infinity、+1、01、.5、1.、0x10、1f、1e | 裸 String，不是 Number |
| 重复解码后的字段名 | 后值覆盖，首次插入顺序保留；__proto__ 为普通字段 |

数字识别受 JsonReader 的 1024 单元缓冲分支影响：固定样例的 1023 位十进制词素为 Number，1024、1025 与 4096 位为裸 String；对象内对应样例同样核验。不能先按 JavaScript Number() 接受裸词素。

[36 个补充输入](reference/gson-json-2.10.1-unicode-inputs.json)及[官方结果](reference/gson-json-2.10.1-unicode-results.jsonl)实际执行 true、false、null、1、1.0、1e2 后追加 U+2028/U+2029 的根、数组与对象三种位置，全部接受为 String 或 String 子值。这两个单元不是裸词素分隔符；关键字与数字识别必须抵达真实词素末尾。补充沿用同一探针、库摘要与复跑入口，输入及结果分别固定为 b5b8c0d767222d0d9efe68ac0ccfaaf5faf82e5fc7fa1fd8c3d381d15681abbc、03f3938cfb752206a53defb2e20bc4dda01e5d2f0cb7ba88b68f71f4daccec21，结果归档为 LF。

引号内原始 NUL、TAB、CR、LF、U+2028、U+2029 与孤立 surrogate 保留。Unicode 转义读取四个 ASCII 十六进制单元，不验证 surrogate 配对。反斜线加单引号或 LF 接受，反斜线加 CR、CRLF、q、v、e 拒绝。空白处理按 JsonReader 分支执行，不能直接套用 JavaScript trim。

## JsonOps 的字段与数值

JsonOps.INSTANCE 的 STRING、BOOL、Number 分别只接受 JsonPrimitive 的对应种类。getNumberValue 0–24 保留 LazilyParsedNumber 的原词素。Gson 通用 getAsString/getAsBoolean 转换不等于 JsonOps 的读取契约。

| 操作 | 精确规则 |
| --- | --- |
| intValue | Integer.parseInt；失败尝试 Long.parseLong 并取低 32 位；再失败用 BigDecimal.intValue |
| longValue | Long.parseLong；失败用 BigDecimal.longValue，保留截断与低 64 位 |
| floatValue / doubleValue | 直接解析原词素，保留负零，合法巨大指数可产生 Infinity |
| convertTo(JavaOps) | BigDecimal.longValueExact 成功时选能容纳值的最小 Byte/Short/Int/Long；失败时按 Double 与 Float 回转是否相等选择 Float 或 Double |
| MapLike.get(name) | JsonNull 作为 Java null，等同缺失 |
| MapLike.entries() | 保留 JsonNull 条目 |

9007199254740993 的 intValue 为 1，longValue 保留原整数；9223372036854775808 的 longValue 为 −9223372036854775808。不能先经 JavaScript Number 丢失精度，也不能沿用 NBT 浮点转整数的夹取规则。

convertTo 将 1e+2 变为 Byte 100，-0.0 变为 Byte 0，0.5 变为 Float，0.1 变为 Double，1e400 变为 Float Infinity。合法数值词素 1e2147483649、1e-2147483648 的部分 BigDecimal 转换抛出 NumberFormatException；语法解析成功与这些转换成功分别判断。

JSON 严格 Optional 的 null 字段仍按缺失处理，但映射迭代不能全局删除 null。type:null 通过 MapLike 查找为缺失，进入 fuzzy 内容分支。根 JsonNull 不能通过 Component 的 String/List/Map 准入。

证据：JsonOps.getBooleanValue 0–37、convertTo 83–206、JsonOps$1.get(String) 0–19、entries() 0–22；LazilyParsedNumber 的实际执行结果逐项保存在固定向量中。

[JsonOps 数值与递归补充](component-json-ops-java-1.21.1.md)进一步固定 53 项 Java 21 构造边界、容器 null 与硬异常线序；实现端口及维护契约见[JSON/JsonOps 读取](../../docs/design/component-json-decoding.md)。

## Component.getString 的展开上下文

[280项实际解码与文本参考](component-text-java-1.21.1.md)补齐以下字节码规则的运行对照；完整领域接入按[领域与文本上下文](../../docs/design/component-domain.md)实施。

以下展开规则来自[固定 Minecraft 输入](component-java-1.21.1.md#复核入口)的映射与方法字节码。wz.getString 0–4 委派 xe.getString 0–25；wz.visit(xe$a) 0–81 按内容、既有 siblings、追加项的顺序拼接文本。Style、click 和 hover 不贡献字符；原 § 码与 UTF-16 单元保留。

| 内容 | 未执行世界 resolve 时的文本 |
| --- | --- |
| literal | 原文本 |
| translatable | 当前 Language 的模板与参数 |
| keybind | 当前 nameResolver 提供的 Component；初始 resolver 为 literal(name) |
| selector | 原 selector 表达式 |
| score、nbt | 内容贡献空文本，仍拼接 siblings |

literal 的 yg$a.visit 0–10、selector 的 yi.visit 0–10 直接输出文本；score 的 yh 与 nbt 的 yf 继承 xa.visit 0–3。legacy hover 的 getString 路径不调用世界 resolve。keybind 的 yd.getNestedComponent 0–38 使用 ye.nameResolver，并持有首次取得的 Supplier。

translatable 的 yk.decompose 0–92 使用当前 Language；默认 tw.loadDefault 0–35 从官方 /assets/minecraft/lang/en_us.json 加载 English。已知 key 优先语言值，未知 key 使用 fallback，没有 fallback 时使用 key。语言资源的 %d/%f 在加载时归一为 %s；fallback 文本不经过该归一。模板支持 %s、%N$s、%%；带序号参数不推进普通 %s 的游标。模板格式不支持、索引解析失败或参数索引越界，使整模板作为原文字输出；子 Component 展开与项目资源预算错误继续传播。该回退来自 yk.decompose 对 yl 的捕获，实际子 Component 的 visit 发生在 decompose 之后。注入的 Language 与 keybind resolver 作为展开上下文传入。

with 的 primitive 参数先经 ExtraCodecs.JAVA 转换为 Java 盒装值，再调用其字符串规则。因此 JSON 1e+2 展开为 "100"，-0.0 展开为 "0"，9007199254740993 保留完整 Long；NBT Byte(1) 展开为数字 "1"。Float、Double 的文本按 Java 21 的对应数值类型生成，不能统一用 JavaScript Number 的格式。Component 参数的折叠条件见[内容族](component-java-1.21.1.md#typed-与-fuzzy-dispatch)。
