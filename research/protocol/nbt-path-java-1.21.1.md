# Java 1.21.1 NBT path 构造参考

本参考直接调用官方 `NbtPathArgument.parse(StringReader)`，保留路径节点、原始位置表与 Compound matcher 的实际 Tag 数据，用于表达式构造兼容回归。

## 来源与固定范围

Minecraft Java 1.21.1 官方 client.jar、官方 client mappings 与 Brigadier 1.3.10 的字节身份分别固定。Java 21.0.12.1+1-LTS 固定 32 个核心类的 major65、字节数和 SHA-256；包括数字、反射、集合、正则、代理转义和浮点输出相关类。探针、输入、结果、来源记录由严格复跑器内四项独立摘要固定，实际 classpath 各库与已有 5 份许可原文同时核验。

固定 166 项：105 项成功、56 项语法异常、5 项解析硬异常。成功结果包含 6 项零节点路径；11 项输入从非零游标开始，10 项成功保留剩余文本，5 项保留节点对象别名。最长平面路径为 2048 节点，最深固定 matcher 为 513 层容器。

- [探针](probes/NbtPathProbe.java)
- [输入](reference/nbt-path-java-1.21.1-inputs.json)
- [结果](reference/nbt-path-java-1.21.1-results.jsonl)
- [来源与许可](reference/nbt-path-java-1.21.1-sources.json)
- [独立复跑器](../../tools/replay-nbt-path-java-1.21.1.mjs)

复跑显式提供 `--client`、`--mappings`、`--libraries`、`--java`、`--javac`。它验证冻结摘要与实际来源，编译独立探针，核对核心类身份，再逐项、逐字节比较 166 行归一为 LF 的输出。日志与复跑产物位于系统临时目录下的 `craftbody-reference/nbt-path-java-1.21.1-replay/`。探针仅进行 SharedConstants、Bootstrap 初始化及路径构造，游戏服务器未启动。

## 官方入口与观测结构

入口为 `fl.a(StringReader)`。`fl$g.a(String)` 创建新 StringReader 后调用同一入口。路径字段 `fl$g.b/c/d` 分别为 original、nodeToOriginalPosition、nodes。私有 `fl$g.b()` 的 estimatePathDepth 直接返回节点数。

每行保存 raw、rawUnits、initialCursor、最终 cursor、remaining 与 remainingUnits。成功 compiled 保存 original、nodeCount、positionMapSize、estimatedPathDepth 和 nodes。异常保存原始类型、消息；CommandSyntaxException 另有 rawMessage、exceptionCursor、context，硬异常另有 phase。5 项硬异常均发生于 parse；本批无结果观测异常。

所有输出代理单元转义为 JSON `\uXXXX`，防止 UTF8 PrintStream 将孤立代理写成问号。位置均以 UTF-16 单元计数，包括从代理对中间开始的输入。

| 官方节点 | kind 与数据 |
| --- | --- |
| fl$a | allElements；官方单例 |
| fl$b | compoundChild；name |
| fl$c | indexedElement；signed32 index |
| fl$d | matchElement；pattern |
| fl$e | matchObject；name、pattern |
| fl$f | matchRootObject；pattern 从官方 predicate 捕获的 CompoundTag 读取 |

nodes 保留 originalPosition 与 firstIdentityIndex。originalPosition 是官方对象位置表的最终值，相对于解析起点；它不能一概解释为该次节点的独立结束位置。`[][]` 两项引用同一 allElements 单例，位置表只有一个键，两项最终位置均为 4。`[][].[]` 的三项位置均为 7。其他节点按官方对象身份记录。

matcher 采用迭代宽度优先的平面 Tag 快照。各 Tag 保留实际 id、class、标量值或子项引用；Compound 名称按 Java String.compareTo 排序以稳定快照，排序属于观测方式。long 保存十进制字符串，float/double 另保留原始位模式，String 保留 UTF-16 单元，List 保留 elementType，数组保留真实元素。root matcher 的 predicate 只读取捕获数据，不执行匹配。

## 构造器需要保留的语义

解析不 trim，不要求全部消费。主循环仅在 ASCII 空格处停止；空串、ASCII 空格起始及位于字符串末尾的合法 start 都成功构造零节点路径。TAB、换行、CRLF、不换行空格和 NUL 可成为未引号名称的一部分。

未引号名称仅排除八个单元：空格、双引号、单引号、左/右方括号、点、左/右花括号。必须按此集合读取，不能以通用 Brigadier/SNBT 未引号字符串字符集代替。未引号空名称无效；引号中的空名称可构造 compoundChild。

单、双引号名称使用官方 StringReader.readString；仅允许对应引号及反斜杠转义，`\n`、`\uXXXX` 不作为特殊字符转义。引用后的 name 紧邻 Compound matcher 时构造 matchObject。

`{` 仅在首节点允许构造 matchRootObject。名称后的 `{` 构造 matchObject；`[{` 构造 matchElement。三者读取同一游标上的 Compound 前缀，不能调用要求完整消费的 SNBT 根入口。方括号中的 matcher 结束后立即要求 `]`；该处不自动跳过空白。

`[` 先被消费，随后官方直接 peek。若恰好到达末尾，产生 StringIndexOutOfBoundsException：固定向量包括 `[`、`foo[`、`foo.[`、代理对前缀及非零 start。它不能转换为语法失败或 compiled=null。其余索引使用 readInt，再立即要求 `]`；数字格式错误回退到数字起点，缺少闭合符号保留符号检查位置。

节点后的非空字符若不是空格、`[` 或 `{`，即要求并消费一个点。尾点允许成功：`foo.` 的 original 为 `foo.`，节点 foo 的位置表值仍为 3。后继 ASCII 空格可以停止解析；双点或非首 root matcher 则产生语法异常。路径解析器不做整体起点回退，错误游标按具体读取分支保留。

构造源码可沿用 read/compile 两层接口：read 传播已签发语法与硬异常；compile 仅捕捉已签发语法，返回保留 raw/start/cursor/consumed 的记录及 compiled=null。零节点 compiled 是完整成功值；compiled=null 构造值不能据此触发 DataSource 的后继 fuzzy 分支。领域节点保留 kind、name/index/pattern 及必要位置语义；观测用原版类名、快照索引和异常详情留在开发回归渠道。

## 项目 SNBT matcher 预算

官方构造成功的平面长路径不受 512 节点限制。estimatePathDepth 是后续 NBT 操作使用的路径长度估计，不是表达式构造的递归深度。项目对平面路径按累计节点、文本、工作量预算计费；不得仅因节点数超过 512 拒绝构造。

官方 511、512、513 层 Compound matcher 均已成功构造。项目 matcher 仍必须使用正式游标的 readCompound 和同一个父预算：每个 Compound/List/类型数组容器占一层，允许层数由父预算实际 maxDepth（固定上限为 512）与当前深度共同限制。已经占用的父层不能重置，也不能为 matcher 创建独立预算。超过剩余深度产生预算硬异常，不转换为 compiled=null；项目预算边界回归应与官方构造向量分开表达。

本参考覆盖路径构造。实际 NBT 读取、匹配、创建、修改、删除及完整 Component 接入仍需对应端口与验收。
