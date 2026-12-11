# Java 1.21.1 表达式游标与 SNBT 前缀参考

[探针](probes/ComponentExpressionProbe.java)直接调用 Brigadier 1.3.10 StringReader 和 client 1.21.1 TagParser 的实例入口。[246 项固定输入](reference/component-expression-java-1.21.1-inputs.json)与[官方结果](reference/component-expression-java-1.21.1-results.jsonl)包含 155 成功、86 CommandSyntaxException、5 StringIndexOutOfBoundsException；100 项采用非零初始游标，98 项成功保留后续输入。

## 范围与复跑

| 入口 | 固定输入项数 | 所测行为 |
| --- | --- | --- |
| readInt / readDouble / readFloat | 各 37 | 数字词法、signed32 边界、前导零、直接 Float 舍入、负零、溢出、尾部与非零起点 |
| readString | 26 | 引号、转义、EOF、非引号字符与补充字符之后的原始游标 |
| TagParser.readCompound / readValue | 各 28 | 同一 StringReader 的非零位置、Compound 与任意 Tag 前缀、尾部、嵌套及语法回退 |
| skipWhitespace | 31 | Java 空白候选字符，含 JavaScript 空白集合的差异 |
| peek / read / skip | 6 / 4 / 4 | UTF-16 代理单元与 EOF，peek 不推进、read 先推进、skip 直接推进 |
| expect / canRead | 各 4 | 不跳空白的符号匹配与合法非负长度 |

源码、向量、结果、客户端、mappings、30 个研究 JAR 和 5 份既有许可材料的身份固定在[来源清单](reference/component-expression-java-1.21.1-sources.json)。清单另保存 Java 21.0.12.1 的 19 个实际核心 class 摘要，包含 Integer、Float、Double、String、Character 和相关数值转换实现，major 均为 65。

运行[独立复跑](../../tools/replay-component-expression-reference.mjs)：

```text
node tools/replay-component-expression-reference.mjs --javac <编译器> --java <Java21> --client <client-1.21.1.jar> --mappings <client-mappings.txt> --libraries <研究库目录>
```

入口先核对固定字节与摘要，在 ignored 输出目录编译探针；核对运行核心类身份，再逐项及 LF 字节比较所有结果。已实际在 Windows 执行。TagParser 对 Compound 使用 uz.f()，任意值使用 uz.d()，两者共享调用方原 StringReader；不同于要求完整 Compound 根的 uz.a(String)。

## 数值与游标事实

StringReader 的数字扫描只识别 0–9、U+002D 和点。+1、NaN、Infinity 在原位置报缺值；1e3 只读取 1，后续 e3 保留；1.0 对 int 无效并回到词素起点。数字读取不自动跳空白。signed32 接受长前导零，拒绝溢出及点、重复负号；double/float 保留原始负零，309 位数字溢出为 Infinity。Float 的精确半值及其极小上侧分别得到 3f800000、3f800001。

位置和字符按 UTF-16 单元观察。peek EOF 的游标不变；read EOF 先加一再抛字符串越界。skip EOF 可留下超范围游标，该例的 getRemaining 另记录字符串越界，不使用空字符串冒充合法剩余输入。探针为所有代理单元输出 JSON Unicode 转义，避免 UTF-8 写出时将孤立单元替换成问号。

SNBT 前缀与 readString 从原字符串非零位置工作，语法异常保留官方 exceptionCursor、终态 cursor、rawMessage 和 errorType。Compound matcher 不消费后续路径。容器深度的项目 512 上限由[共享预算](../../docs/design/component-decode-budget.md)约束，官方 TagParser 的更深接受行为沿用[原参考](component-snbt-java-1.21.1.md)。

## 固定文本身份

| LF 文件 | SHA-256 |
| --- | --- |
| ComponentExpressionProbe.java | 1e9c0510dfc78c55426c9fb148b3bd1279f17cac378c962fd9ae100241a631ea |
| component-expression-java-1.21.1-inputs.json | d85347db322ad1bc1ef812a1882b76a2871144d380d058cf2dc058074ca9665a |
| component-expression-java-1.21.1-results.jsonl | eb713f0e89bd95ea7883a3b580105edeafcb00d98992e47da8ff27904f137a89 |
| component-expression-java-1.21.1-sources.json | 71e465ce8554491635635351c2d0848567408a7a6ebbb62d62a4a1acbd9fd79e |

本组证明基础读取与 SNBT 桥接语义；selector、NBT path、block coordinates 的完整构造分别对照其入口，位置求值和游戏状态由后续领域服务处理。官方 JAR 及研究库由复跑者按固定来源与发行许可提供；归档只包含原创探针、身份与行为记录。
