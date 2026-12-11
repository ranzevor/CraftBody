# Java 1.21.1 表达式数值范围构造

[原创探针](probes/ExpressionRangesProbe.java)直接调用 MinMaxBounds.Ints、MinMaxBounds.Doubles 与 WrappedMinMaxBounds.fromReader，并按需调用 Mth.wrapDegrees(float)。[420项输入](reference/expression-ranges-java-1.21.1-inputs.json)与[官方结果](reference/expression-ranges-java-1.21.1-results.jsonl)包含237项成功、183项签发语法异常；36项从非零UTF-16起点解析，140项执行旋转转换。

## 入口与构造差异

| 模式 | 官方入口 | 端点与派生值 |
| --- | --- | --- |
| int | dh$d.a(StringReader) | signed32 Integer；平方为精确signed64 Long |
| double | dh$c.a(StringReader) | Double；平方为Double乘法 |
| wrappedInt | ek.a(StringReader,false,Function) | 限制词素为整数，实际端点仍由Float.parseFloat读取 |
| wrappedFloat | ek.a(StringReader,true,Function) | Float直接舍入；可采用旋转转换 |

dh的公共构造读取器先读取可选下限，遇到两个连续点再读取可选上限，否则两端复用同一值。至少一个端点必须存在。扫描只接受ASCII数字、负号和不属于双点分隔符的单点；不跳空白，不trim，不要求尾部消费。指数、正号、后续逗号或其他字符留给调用方处理。

普通int/double在数值、空范围或下限大于上限的语法失败时，将终态游标及异常游标一并恢复到整个范围起点。dh.a的捕获范围为CommandSyntaxException；资源与工程错误不因此回退。

Wrapped的数值失败保留已消费游标。空范围与禁止小数的单点分支才显式回到范围起点；它不校验两端大小关系，允许旋转范围跨越边界。wrappedInt限制词素，不具有signed32数值边界，例如2147483648仍作为Float端点接受。

旋转转换通过ayo.g(float)执行：先按Float宽度读取，再对360取余，将大于等于180的结果减360、小于−180的结果加360。负零保留；溢出为Infinity的端点在旋转转换后成为NaN。本运行的对应Float原始NaN位为ffc00000，结果归档保存真实位模式。

Ints的端点平方先转换为long再相乘；−2147483648的平方为4611686018427387904。Doubles的负零平方为正零。Wrapped没有平方getter，不由观察程序补造派生字段。

## 输出与固定来源

每项结果保存raw、原始UTF-16单元、起点、mode与wrap，以及实际cursor、consumed和remaining。成功结果记录端点及官方平方getter，Number保存Java类型、文本和浮点原始位；语法异常记录原始分类、绝对异常游标与rawMessage。输入没有执行范围匹配或世界查询。

[来源清单](reference/expression-ranges-java-1.21.1-sources.json)固定官方client/mappings、30项研究库与5份复用许可。运行时为Eclipse Adoptium Java 21.0.12.1+1-LTS；23个相关核心class固定major65、字节数与SHA-256，包含Optional、整数与浮点读取、直接Float转换、异常和反射入口。

探针对每个代理UTF-16单元输出JSON转义，配对与孤立高低代理经过写出/解析往返自检；输出显式使用LF。[独立复跑](../../tools/replay-expression-ranges-java-1.21.1.mjs)先以代码内四项独立摘要核对归档，再核对外部来源、许可和完整运行身份，重编探针，逐项及LF字节比较全部结果。产物写入系统临时目录下的 `craftbody-reference/expression-ranges-java-1.21.1-replay`。

```text
node tools/replay-expression-ranges-java-1.21.1.mjs --client <client.jar路径> --mappings <mappings路径> --libraries <研究库目录> --java <Java21路径> --javac <编译器路径>
```

| 固定文本 | SHA-256 |
| --- | --- |
| ExpressionRangesProbe.java | aee9cd95e63751d1d2a5a10f37739222eb81063223b346ff305b029fbc3b374c |
| expression-ranges-java-1.21.1-inputs.json | 0a92984aab8a1e4d33930ae94415ced12c2eb3fdd92930c55e758ef767ff1f41 |
| expression-ranges-java-1.21.1-results.jsonl | 14a088cc26ae7071c7aa3fc452b8d8f09e14feb81054dacea9a90fdc31f11fab |
| expression-ranges-java-1.21.1-sources.json | a3696309d3941e86ebeef950af2bef7b322fb54ff9180b09b43dba61683f8fff |

官方JAR与完整mappings由复跑者按固定来源提供；归档保留原创探针、输入、结果、身份及所需许可引用。各选择器选项的非负检查、重复规则与后续过滤由选择器领域处理器承担。
