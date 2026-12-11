# Java 1.21.1 盒装数值文本参考

这份参考固定 Java 21.0.12.1+1-LTS 中 Byte、Short、Integer、Long、Float、Double 的盒装 toString 结果，供 Component 可翻译文本的数值参数格式化使用。[14954 个输入](reference/java-number-text-java-1.21.1-inputs.json)由[独立探针](probes/JavaNumberTextProbe.java)实际执行，[结果](reference/java-number-text-java-1.21.1-results.jsonl)保存文本、UTF-16 单元和数值观察，[来源清单](reference/java-number-text-java-1.21.1-sources.json)固定 10 个实际运行时类的版本、major、大小与 SHA-256。

本批执行 Java 标准库的盒装数值格式化、Float 提升和再解析；没有执行 Minecraft Component CODEC、翻译模板展开或服务端流程。它提供数值转文本阶段的输入输出对照。

## 固定场景与输入契约

| 类型 | 数量 | 场景 |
| --- | ---: | --- |
| Byte | 5 | 两端、-1、0、1 |
| Short | 5 | 两端、-1、0、1 |
| Integer | 7 | 两端、-1、0、1、正负 10000000 |
| Long | 9 | 两端、-1、0、1、2^53 附近的精确整数 |
| Float | 2082 | 全部指数阶的关键尾数与两符号、格式切换、等距偶选、固定种子样本 |
| Double | 12846 | 全部指数阶的关键尾数与两符号、1e23 附近、Float 精确提升值、固定种子样本 |

全指数组覆盖 Float 指数字段 0–254、Double 指数字段 0–2046，在每个阶上取 fraction=0、1、max，并包含两符号，共 13812 个必需位模式。其余场景包含 NaN／Infinity、阈值邻接、双向等距选择及精确 Float 提升。另以固定种子的 xorshift32／xorshift64 各抽取 256 个原始正位模式并镜像负号；种子、位操作与覆盖范围记入来源清单。输入按 type+value 去重，保留首次位置，未按数值或对象键重新排序。

整数输入是十进制字符串，按指定整数类型构造，不经 JavaScript Number。浮点输入是完整的 8／16 位十六进制原始 IEEE bits，分别通过 intBitsToFloat／longBitsToDouble 构造。探针核对实际盒装类，随后调用实例 toString；Float 格式化保留 binary32 宽度。

共同验收字段为 type、text、units；浮点另核对输入 bits、再解析的 parsedBits 和 roundTripBitsEqual，整数核对 roundTripValueEqual。Float 同时核对精确提升后的 promotedDoubleText，用于区分原宽度格式化；promotedDoubleBits 记录本次提升观察。NaN 不以 toString 往返还原符号或 payload 为验收条件。14954 项输入均完成格式化；14 项 NaN 都得到 NaN 文本，其中 12 项再解析位模式不同于输入，其他浮点项位模式往返一致。整数再解析值全部相等。

## 运行时依据

探针通过 Java 21 ClassLoader.getSystemResourceAsStream 读取来源清单中的类，核验 major 65；--extract-runtime 可将这些明确资源保存为 class 文件，供反汇编。核对方法偏移必须针对固定摘要的 class 文件。

公开契约依据为 Java SE 21 [Float.toString](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/lang/Float.html#toString(float)) 与 [Double.toString](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/lang/Double.html#toString(double))。来源清单归档对应段落的 URL、字节数、摘要、关键短引文和规则摘要；实际行为仍由固定运行时探针取得。

Float 和 Double 的静态 toString 偏移 0–4 分别委派 FloatToDecimal 与 DoubleToDecimal；实例 toString 偏移 0–7 读取原类型的字段并走对应路径。MathUtils 提供转换器使用的整数数学设施。FloatingDecimal 的摘要固定本参考再解析观察所用的入口。DoubleToDecimal.toDecimalString 偏移 0–3 向转换路径传入 null；toChars 偏移 25–40 因此跳过 FormattedFPDecimal.set，本次 toString 路径无需该类的算法证据。

Byte、Short、Integer、Long 输出带符号十进制整数文本，不带小数点或科学记数。Long 输入 9007199254740993 的结果仍为 9007199254740993，不能先转为 JavaScript Number 再生成文本。

## 特殊值与文本形态

| 输入类别 | Float／Double 文本 |
| --- | --- |
| 正零 | 0.0 |
| 负零 | -0.0 |
| 正无穷 | Infinity |
| 负无穷 | -Infinity |
| 任意已构造 NaN | NaN |

两转换器的 toDecimalString 偏移 47–69 选择这些固定文本。NaN 文本不保留符号或 payload；再解析 NaN 得到规范 NaN，不能要求文本往返还原这些 bits。

公开规范以 e=n+i-1 定义所选十进制表示的数量级，-3<=e<7 使用普通格式，其余走科学记数。Float.toChars 偏移 60–110、Double.toChars 偏移 104–160 使用的位置变量相当于 e'=n+i，普通格式条件为 0<e'<=7 或 -3<e'<=0；二者相差 1。普通形态对应 [10^-3,10^7) 的十进制表示。exponent 偏移 0–19 使用大写 E，负指数带 -，正指数不带 +；removeTrailingZeroes 偏移 0–51 去尾零，遇小数点恢复一个 0，保留至少一位小数。

| 固定场景 | Float 文本 | Double 文本 |
| --- | --- | --- |
| 最接近 0.001 的值 | 0.001 | 0.001 |
| 上述值的前一位模式 | 9.999999E-4 | 9.999999999999998E-4 |
| 10000000 的前一位模式 | 9999999.0 | 9999999.999999998 |
| 10000000 | 1.0E7 | 1.0E7 |
| 最小正次正规值 | 1.4E-45 | 4.9E-324 |
| Double bits 44b52d02c7e14af6 | — | 1.0E23 |

负向场景使用同样形态并保留负号。

## 可往返候选与等距选择

公开规范将十进制定义为 s*10^i，其中 s>0 且不被 10 整除；长度 n 为 s 的十进制位数。对有限正数 m，R 是所有按 IEEE nearest 回到 m 的十进制集合，p 是 R 中的最小长度。p>=2 时只从长度 p 的候选中选择；p=1 时候选包含长度 1 或 2。选择最接近 m 的候选，等距时选择偶系数。转换器从 IEEE 数值计算这些可往返候选。以下偏移可核对少一位尝试、候选范围与选择顺序。表中的 t 是转换器在当前十进制尺度下计算的局部整数候选，与公开规范中已经剔除尾零的系数 s 区分：

| 阶段 | FloatToDecimal.toDecimal(III) | DoubleToDecimal.toDecimal(IJIL…) |
| --- | --- | --- |
| t>=100 时尝试少一位 | 139–232 | 151–251 |
| 检查相邻候选 t、t+1 | 233–304 | 252–330 |
| 两候选都可用时选最近；等距选偶系数 | 305–349 | 331–384 |

一位／两位处理需要单独保留。Float.toDecimal(float) 偏移 125–159 对正次正规系数 c<8 使用 10c 并补偿十进制指数 -1；Double.toDecimal(double,…) 偏移 139–184 对 c<3 使用同样处理。两个 MIN_VALUE 的 c=1，实际得到 1.4E-45 和 4.9E-324。因此不能将格式化规则实现为全局最少字符或始终最少有效数字。

| 精确输入 | 实际文本 | 等距选择 |
| --- | --- | --- |
| Float 1543209.25，bits 49bc614a | 1543209.2 | 下系数 15432092 为偶 |
| Float 1543209.75，bits 49bc614e | 1543209.8 | 上系数 15432098 为偶 |
| Double 562949953421312.25，bits 4300000000000002 | 5.629499534213122E14 | 下系数 5629499534213122 为偶 |
| Double 562949953421312.75，bits 4300000000000006 | 5.629499534213128E14 | 上系数 5629499534213128 为偶 |

这些输入所在区间的 ULP 为 0.125，±0.05 的两候选都在 ±0.0625 的舍入区间；更少一位的候选距离至少 0.25。负向向量另核对同样选择。14954 项固定结果证明这些枚举输入的实际文本及复跑一致性；实现验收还需对采用的完整转换算法核对未枚举位模式。

## Float 宽度与参数阶段

| Float bits | Float 文本 | 精确提升为 Double 后文本 |
| --- | --- | --- |
| 3dcccccd | 0.1 | 0.10000000149011612 |
| 3f800001 | 1.0000001 | 1.0000001192092896 |
| 00000001 | 1.4E-45 | 1.401298464324817E-45 |
| 7f7fffff | 3.4028235E38 | 3.4028234663852886E38 |

格式化须按已构造的盒装类型选择路径。Gson LazilyParsedNumber 保留原词素与 JavaOps 数值类型选型是其他阶段，见[JsonOps 参考](component-json-ops-java-1.21.1.md)。例如数值词素 -0.0 经 JsonOps 选成 Byte 0 后文本为 0，而直接构造 Float bits 80000000 的文本为 -0.0；两项不能互相替代。

后续数值格式化与文本生成的实际工作计入同一[共享预算](../../docs/design/component-decode-budget.md)。本参考的浮点再解析和提升观察用于核对格式与宽度，不要求玩家工具执行这些研究步骤。

## 复跑

[复跑入口](../../tools/replay-java-number-text-reference.mjs)接收 --javac 和 --java。它核验四份固定参考摘要，以 release17 编译探针，实际读取 Java 21 的 10 类身份，再逐项比较 14954 份结果。输入文件的 value 为整数十进制字符串或浮点原始 bits；复跑入口将 name、type、value 转为三列 TSV，经 stdin 传入探针。探针 stdout 为显式 UTF-8，归档统一 LF。全部执行只需 Java 标准库和 Node 内置模块。
