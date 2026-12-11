# Java 1.21.1 方块坐标构造参考

本参考通过官方 `BlockPosArgument.parse(StringReader)` 直接构造 `Coordinates`，用于方块坐标表达式兼容回归。固定 136 项输入，读取官方对象中的坐标值与相对标志；字符串原样交给解析器，保留初始游标、结束游标与剩余输入。

## 来源与复跑

- Minecraft Java 1.21.1 官方 client.jar 与官方 client mappings。
- Brigadier 1.3.10；Java 21.0.12.1+1-LTS，固定 18 个运行核心类的 major65、字节数与 SHA-256。
- client、mappings、实际 classpath 中的各库、探针、输入、结果与来源记录分别固定字节数和 SHA-256；复跑器内独立固定探针、输入、结果、来源记录四项摘要。
- 已有 5 份映射许可头及第三方许可原文保留在来源记录指定位置。
- 探针先调用官方 SharedConstants 与 Bootstrap 初始化，再直接调用坐标参数解析器。游戏服务器未启动。

相关文件：

- [Java 探针](probes/BlockCoordinatesProbe.java)
- [固定输入](reference/block-coordinates-java-1.21.1-inputs.json)
- [固定结果](reference/block-coordinates-java-1.21.1-results.jsonl)
- [来源与许可身份](reference/block-coordinates-java-1.21.1-sources.json)
- [严格复跑器](../../tools/replay-block-coordinates-java-1.21.1.mjs)

复跑须显式提供 `--client`、`--mappings`、`--libraries`、`--java` 和 `--javac` 五个路径。复跑器先核对冻结文件、库及许可摘要，再编译探针、核对 Java 核心身份，最后逐项与逐字节比较官方输出。编译、运行日志及复跑结果写入系统临时目录下的 `craftbody-reference/block-coordinates-java-1.21.1-replay/`。

## 输出契约

| 字段 | 含义 |
| --- | --- |
| name、raw | 固定向量名称与未经修改的原始字符串 |
| initialCursor、cursor、remaining | 解析起点、最终 UTF-16 游标与未消费文本 |
| status | success、syntaxError 或 hardException |
| compiled.kind | world 或 local |
| world x/y/z | 各轴 relative 与 value |
| local left/up/forwards | 左、上、前方向的 relative 与 value |
| value、bits | 官方 double 文本与 16 位十六进制原始位模式 |
| exception、message | 原始异常类型与消息 |
| rawMessage、exceptionCursor、context | CommandSyntaxException 的原始消息、错误游标与上下文 |
| phase | 硬异常发生于 parse 或结果观测 observe |

`value` 使用字符串保存 `Double.toString`，`bits` 使用 `Double.doubleToRawLongBits`；这两个字段共同保留负零、无穷值与极小数。解析器没有返回 compiled 时，结果省略该字段。异常包装只剥离反射调用的 `InvocationTargetException`，语法异常与其他异常分别保存。

本批所有 raw 都是字符串，初始游标均为该字符串内合法位置。136 项中有 54 项成功（world 40、local 14），82 项语法异常，未观察到硬异常；8 项从非零游标开始，18 项成功后仍有剩余文本。该分类只覆盖固定向量，不构成任意输入无硬异常的结论。

## 已固定的解析行为

绝对 world 坐标使用整数解析，相对 world 与 local 坐标使用 double 解析。绝对值 `-0` 经整数转换成为正零；相对与 local 的 `-0`、`-0.0`、`-.0` 保留负零位模式。绝对坐标溢出 32 位整数范围产生语法异常；相对与 local 的巨大十进制输入可以成功产生正、负无穷值。固定结果还覆盖最大有限 double、最小次正规数及正、负下溢零。

三坐标之间按官方逻辑读取单个 ASCII 空格。world 轴在当前位置确有空格时可构造值为零的空坐标，因此 `1  2` 成功构造 `(1, 0, 2)`，`1 2  ` 成功构造 `(1, 2, 0)` 并保留末尾空格；`1 2 ` 在第三轴开始处已经到达字符串末尾，产生语法异常。local 的每轴都要求 `^`，多余空格不能按 world 的空坐标规则处理。TAB、换行、CRLF、不换行空格和 NUL 按各自原始位置保存。

数字读取只消费官方数字字符集合。第三轴完成后允许留有后缀，例如 `1 2 3e4` 成功构造 z=3 并保留 `e4`，`~ ~ ~1e3` 与 `^ ^ ^1e3` 也保留指数后缀；`1 2 3.4` 中小数点属于数字读取范围，整段 `3.4` 随后因整数格式错误失败。相同后缀位于前两轴时，会影响必要的空格检查。

缺少轴间分隔时，world/local 三轴解析器回退到本次初始游标后产生“不完整”语法异常。world 遇到 local 混用时在当前轴产生异常；local 遇到 world 混用时回退到整个表达式的初始游标。非零初始游标、代理对前缀与长错误上下文均有固定对照。

## 实现范围

本参考覆盖坐标表达式构造及其错误反馈。CommandSourceStack 上的位置与朝向求值、区块加载检查、世界范围检查以及实际方块交互属于后续实现与验收范围；完整 Component 领域尚未实现。研究观测字段用于开发回归，玩家工具结果仍按玩家接口契约生成。
