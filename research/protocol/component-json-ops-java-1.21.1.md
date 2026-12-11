# Java 1.21.1 JsonOps 数值与递归转换参考

这份参考用于实现 JSON Number 到整数、IEEE 浮点及 JavaOps 盒装树的转换。它补充[JSON 文本参考](component-json-java-1.21.1.md)，不改变文本词法的准入范围。[53 个固定输入](reference/json-ops-java-1.21.1-inputs.json)已由[独立探针](probes/JsonOpsProbe.java)实际执行；[结果](reference/json-ops-java-1.21.1-results.jsonl)记录数值、精度、scale、类型、位模式和异常，[来源清单](reference/json-ops-java-1.21.1-sources.json)固定研究库及 Java 核心类身份。

全部 53 项语法解析成功，其中 31 项数值、22 项递归结构；convertTo(JavaOps) 的结果为 31 项成功、22 项异常。此批执行 Gson、DFU 和 Java 标准库，没有启动 Minecraft 服务端或执行完整 Component CODEC。

## Number 的不同读取入口

Gson 的 Number 保留 LazilyParsedNumber 原词素。intValue 的顺序为 Integer.parseInt、Long.parseLong 后取低 32 位、BigDecimal.intValue；longValue 为 Long.parseLong、BigDecimal.longValue。两条路径只有前面的整数解析失败参与下一分支；最后 BigDecimal 构造的 NumberFormatException 向外传播。floatValue 和 doubleValue 分别直接调用 Float.parseFloat 与 Double.parseDouble，不经过 BigDecimal 构造。

JsonOps.convertTo(JavaOps) 先构造 BigDecimal，再尝试 longValueExact。成功时选择容纳该整数的最小 Byte、Short、Int、Long；exact 的 ArithmeticException 才进入 doubleValue → double-to-float → 扩回 double 比较的分支。相等时选择 Float，否则 Double。BigDecimal 构造发生在这个异常捕获范围之前，因此构造失败不能改为 Float、Double 或字段默认。

直接 Float 读取与 JavaOps 选型须分开。固定正向 midpoint 上侧词素的直接 floatBits 为 3f800001，而 JavaOps 结果是 Double，bits 为 3ff0000010000000；负向亦对应。JavaOps 选型不能用直接 decimal-to-float 结果替代。

## Java 21 构造边界

实际运行时为 21.0.12.1+1-LTS。Java 21 自身资源抽取的 BigDecimal、LongOverflow、BigInteger 类均为 major 65，摘要在来源清单。反汇编必须读取这些固定 class 文件，不能以其他运行时类替代；以下偏移来自该固定输入。

BigDecimal 的 char[]/MathContext 构造器使用 long 保存小数位数 D；偏移 365–369、711–715 执行 scale=D-E，977–996 最后要求 scale 能还原为 signed32。它不单独要求指数 E 是 signed32。parseExp 64–116 删除多余前导零后最多读取 10 个指数数字；更多有效位抛 NumberFormatException("Too many nonzero exponent digits.")。10 位值至多 9999999999，仍可由 JS 安全整数精确保存。

| 固定输入 | 构造结果 |
| --- | --- |
| 1.0e2147483649、1.00e2147483650 | scale=-2147483648 |
| 上述输入的指数再加 1 | Exponent overflow. |
| 1.0e-2147483646 | scale=2147483647 |
| 1.0e-2147483647 | Exponent overflow. |
| 零系数、合法极值 scale | exact long 为 0，JavaOps 为 Byte 0 |
| 零系数、非法 scale | 构造仍抛 NumberFormatException |

小数部分 1000 单元的向量另验证 scale 两端，指数前导零向量验证前导零不计入有效指数位数。不能先把全部指数限制为 [-2147483648,2147483647]，也不能因系数为零跳过构造校验。

## 有界整数算法

JSON Number 词素小于 1024 个 UTF-16 单元。可扫描符号、系数各位、首个非零位置、小数位数与指数，并保留系数原有尾零；零的 precision 为 1，其他 precision 为首个非零数字到系数末尾的位数。指数用上述 10 位规则和安全整数表示；构造校验只检查 D-E 的 signed32 范围。

Java 21 BigDecimal.longValue 偏移 23–47 对零、precision<=scale、scale<=-64 任一直接返回 0；其他情况通过 toBigInteger 向零截断，再取低 64 位。intValue 非 compact/scale0 路径使用 longValue 后取低 32 位。

实现无需按巨大指数构造幂或大数：

1. scale>0 时只处理系数的整数前缀；没有整数位时返回 0。
2. scale<0 且大于 -64 时，最多虚拟追加 63 个零；scale<=-64 的非零数低 64 位也是 0。
3. 每读一个整数数字执行模 2^64 的乘10加位，末尾按符号处理并转 signed64。累积值不超过 64 位，乘法中间值不超过 68 位。
4. int 结果再取 signed32；不能使用 NBT 浮点转整数的夹取规则。

实测 1e63 和 -1e63 的 longValue 都为 -9223372036854775808，2e63 与 1e64 为 0。18446744073709551615.9 向零截断后 long/int 为 -1，负向为 1。

longValueExact 的 Java 21 顺序为：

| 顺序与偏移 | 处理 |
| --- | --- |
| 0–22 | compact 且 scale0 直接成功 |
| 23–31 | 零返回 0 |
| 32–49 | precision<=scale：Rounding necessary |
| 50–74 | precision-19>scale：Overflow |
| 75–82 | 去掉的小数位必须全为 0，否则 Rounding necessary |
| 83–95 | 19 位结果检查 signed64 两端；LongOverflow.check 0–35 |

因此 exact 只需检查最多 19 个整数位及被删除的小数尾零。不能使用可能发生 signed32 减法溢出的 precision-scale 实现前置判断。

实测 9223372036854775808.1 先为 Rounding necessary，尾数改为 .0 为 Overflow；10000000000000000000.1 因整数位数过多先为 Overflow。两端带小数尾零的 signed64 数值均成功。

所有扫描、生成系数字段、切片、模累积、范围比较、IEEE 转换和结果包装必须在执行前消耗同一[共享预算](../../docs/design/component-decode-budget.md)。失败保留已执行工作和已生成数据；不能在默认、alternative 或递归表示转换时重新签发额度。实现采用的具体计费模型另由实现契约固定。

## 递归转换与 null

JsonOps 的几个视图有不同空值语义。MapLike.entries 保留 JsonNull；MapLike.get 把 JsonNull 作为缺失。getStream 的 lambda$getStream$19 0–12、getList 的 lambda$getList$21 27–40 和 getMapValues 的 lambda$getMapValues$14 22–41 把 JsonNull 元素／值转换为 Java null。

根 genuine JsonNull 经 convertTo 返回 JavaOps.empty 的 null。递归 list/map 流中的 Java null 在 JavaOps 容器工厂消费惰性流时进入 JsonOps.convertTo，并在访问 JsonElement.getAsJsonPrimitive 时抛 NullPointerException；目标容器未生成。因此 JavaOps.createList 本身允许 null，不能推出 JsonOps 的 [null] 转换成功。

| 输入 | 实际结果 |
| --- | --- |
| null、null 后坏数字尾部 | Java null |
| []、{} | 空 List、空 Map |
| [null]、含 null 的 Map、嵌套 null Map | NullPointerException |
| null 项在坏 Number 前 | NullPointerException 先发生 |
| 坏 Number 在 null 项前 | NumberFormatException 先发生 |

JavaOps 容器工厂消费 getMapValues 与 getStream 返回的惰性流时，递归转换按流的线序逐项发生；异常立即终止消费，不能跳过空值或让后续项的异常抢先。整数形式的对象键仍按首次插入顺序输出；重复键保持第一次位置、最后值。固定向量覆盖这些线序及结构组合。

decimal 与 longValueExact 观测用于检查研究中的数值分支和异常先后；项目入口验收对照 int、long、float、double 与 JavaOps 转换结果。异常验收比较成功／失败、硬错误类别与传播顺序；JVM 原始消息仅作为研究观察，不作为玩家提示，也不要求项目逐字匹配。

结果将 Java 值规范为带 type 的树：String 保存 UTF-16 units，Long 保存十进制字符串，Float/Double 保存原始 IEEE bits，Map 为有序 key/value entries，List 为有序 values。容器 Java 实现类名不作为领域值。

## 错误与复跑

字段类型不匹配属于 CODEC 数据失败。JSON 语法失败按文本读取契约参与明确的数据回退。已接受 Number 的 BigDecimal 构造失败、递归流 Java null 的 NullPointerException、来源／代次错误、工程异常与预算错误均保持硬失败。longValueExact 的 ArithmeticException 仅在 convertTo 自身指定的数值选型环节处理，不能由全局回退吞掉。

[复跑入口](../../tools/replay-json-ops-reference.mjs)接收 --javac、--java、--gson、--dfu、--guava。它校验归档与三项库，按 release17 编译，读取运行时核心类身份，逐项比较全部 53 结果。输入由 stdin 固定传入；输出为显式 UTF-8，归档为 LF。研究库来源与摘要见清单；本批未增加项目运行依赖。
