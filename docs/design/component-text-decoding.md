# Component 的文本数值、格式化与 SNBT

[浮点读取](../../src/adapters/minecraft/componentFloatDecimal.js)和[SNBT 读取](../../src/adapters/minecraft/componentSnbt.js)供 Component legacy hover 及持久化组件的字符串载荷解码。[数值格式化](../../src/adapters/minecraft/componentNumberText.js)供 Java 盒装数值展开。这些端口均使用调用链已有的[签发预算](component-decode-budget.md)，字段与注册语义继续由上层 CODEC 判断。官方依据见[Float 直接舍入](../../research/protocol/component-float-decimal-java-1.21.1.md)与[SNBT](../../research/protocol/component-snbt-java-1.21.1.md)。

## 输入与结果

| 入口 | 输入及结果 |
| --- | --- |
| parseComponentFloatDecimal(token,budget) | 已按十进制 Float 词法准入、去掉后缀的文本；返回 binary32 的 IEEE number |
| formatComponentNumber(type,value,budget) | 明确 Java 数值类型与原始载荷；返回 Java 21 boxed Number 文本 |
| parseComponentSnbt(source,budget) | 完整 Compound 文本；跳过尾部 Java 空白后要求全部消费，返回冻结的 {type,value} |
| readComponentSnbtValue(source,budget,start=0) | 从原字符串的 start 读取任意 Tag 前缀；返回冻结的 {tag,cursor} |
| readComponentSnbtString(source,budget,start=0) | 从原字符串的 start 读取 Brigadier 字符串前缀，不先跳空白；返回冻结的 {value,cursor} |
| readComponentSnbtCompound(source,budget,start=0) | Compound 前缀，不要求尾部消费；返回冻结的 {tag,cursor} |

预算先验证签发身份，不读取外来端口、复制对象或代理的方法。文本输入必须为原始字符串；非文本为工程调用错误。start 必须为原字符串范围内的 UTF-16 安全整数，前缀 cursor 使用同一坐标；[表达式游标](component-expressions.md)沿用该非零入口。SNBT 生成的 Tag、Compound 字段、列表描述及全部数组递归冻结，特殊字段按自有名称保存，重复字段最后覆盖。

生成树使用[共享 NBT 表示](../../src/contracts/nbt-data.js)。后续交给 NbtOps 时调用 createComponentNbtOps(tree,{},同一预算)，由其建立本实例快照；源生成和新快照分别计费，不能为转换重建额度。

## 数值与词法

Float 读取保留原始负零和 Infinity。它保留最多 128 位有效十进制前缀及非零尾部标记，以有界 BigInt 直接舍入到 binary32；指数按词素长度饱和分类，十进制幂最多 173 次乘10，移位硬界为 200。内部位数标注小于 1024 位。每次扫描、BigInt 运算和结果构造前计费；正式入口另消费一次输入检查，确定工作量上界为词素长度 L+18001。

SNBT 按官方顺序识别 Float、Byte、Long、Short、Int、Double、Boolean、String。整数先按词法和位数判定，只有最多 19 位的 Long 等候选进入有界 BigInt；越界立即回 String。Float 使用上述直接舍入，Double 只在已匹配的十进制词法内转换。SNBT Tag 工厂将 Float/Double 的零规范为正零，Boolean 为 Byte 1/0。

结构空白按 Java Character.isWhitespace 的固定集合识别。引号只转义当前开引号或反斜杠。普通 List 要求相同外层 TagType，typed 数组分别要求 Byte/Int/Long；单尾逗号接受。空普通 List 使用 End 元素类型，列表中的嵌套 List 保留各自元素类型。

## Java 数值文本

[formatComponentNumber](../../src/adapters/minecraft/componentNumberText.js)供 translatable primitive 参数等 Java 盒装数值的文本展开。type 为 byte、short、int、long、float 或 double；前三类接收其 signed 范围内的整数 number，long 接收 signed64 BigInt。Float 输入按 binary32 量化；Double 保留 binary64。外来对象、未知类型和越界整数为工程调用错误，不能由 CODEC 默认吞掉。

Integer/Long 输出完整十进制整数。Float/Double 按[Java 21 规范与固定参考](../../research/protocol/component-number-text-java-1.21.1.md)选规范十进制系数：系数为正且不含尾零；最短长度至少二位时只比较该长度，最短为一位时同时比较一、二位。取与精确 IEEE 值最近的候选，等距时取偶数系数。原始符号另行应用，负零为 -0.0，NaN 为 NaN，无穷为 Infinity 或 -Infinity。

自有实现以相邻 IEEE 中点构造精确有理区间。端点是否包含由二进制 significand 奇偶决定；普通正规二次幂的下半区间更窄，最小正规值两边等距；最大有限值的上邻使用虚拟二次幂。区间最多跨一个相邻十进制数量级，搜索本数量级及两侧，避免漏掉 1e23 等跨界候选。Math.log10 仅提供数量级起点，最终由精确有理比较校正。

选中十进制的数量级在 -3 至 6 时采用固定格式，其他使用大写 E，不加正指数的加号；浮点固定整数和一位科学系数补 .0。Float 的文本不能从其提升后的 Double 文本取得；JavaOps 将 -0.0 选为 Byte 0 时输出 0，而单独 Float/Double 负零仍输出 -0.0。

## 资源与失败

容器进入使用 budget.enter，成功和异常均在 finally 中退出；已有领域层级计入同一 512 上限。退出恢复当前深度，累计工作、节点和文本不恢复。官方 TagParser 的 513/1024 层接受行为与项目资源上限分别判断。

生成每个表示前预占节点与文本。标量 Tag 的新包装计 type/value 字段名共 9 字节及类型名称；已计字符串值复用，数值词素作为解析时生成的文本另计。Compound 字段名、列表位置引用及索引、普通 List 描述、前缀结果包装分别计入。已生成的中间标量包装即使随后只保留其载荷，也不退还额度。

字符串扫描逐单元预占最终值的 UTF-8 长度；代理项成对时计 3+1 字节，跨分片保持配对状态。拼接使用最多 1024 单元的数字缓冲，片段数由输出文本额度约束；缓冲及片段是有界解析临时数据，最终字符串计一次领域数据，转换与合并前另计工作。数组追加、正则、切片、数值转换及最终容器冻结在操作前计费。工作量计数表示确定运算量，不是原生堆占用采样。

语法失败为签发的 ComponentSnbtSyntaxError，componentSnbtSyntaxDetails 保存不可由公开字段或代理改变的 reason、UTF-16 cursor 与原始消息，可参与[明确的数据回退](component-codec-control.md)。预算、失效来源与工程异常直接传播。失败不发布部分树；已执行扫描及已预占的生成数据保持累计，包括重复语法失败。NbtOps 快照只在完整源树成功后计入数据的规则仍适用于其自身快照过程。

数值格式化沿用同一签发预算。整数先计算实际长度，再预占一个节点和精确 ASCII 字节，随后生成文本。有限浮点分别预占系数文本与最终结果；后者失败时保留已生成系数额度。NaN、无穷与零预占一个结果。乘除、比较、移位、幂累计和原生文本生成前消耗工作；失败不能恢复已耗额度。

格式化临时数据有固定界限：IEEE 视图至多 8 字节，十进制幂最多 341 次乘10并保存至多 342 项，移位至多 1076 位，BigInt 标注硬界 4096 位，候选系数最多 64 位，最终浮点结果至多 24 ASCII 单元。逐字符组装使用有界数字数组；只有已确定长度的系数与最终文本计入领域数据。格式化不新增递归层级，沿用调用者已有深度。

## 回归与维护

[浮点回归](../../tests/component-float-decimal.test.js)对照 5801 项官方位模式，覆盖半值上下侧、长 sticky、负零/次正规数/溢出、外来预算、重复累计及耗尽传播。[SNBT 回归](../../tests/component-snbt.test.js)逐项对照 174 个参考：172 项符合官方结果，513/1024 层两项按项目深度边界拒绝；另核验分片代理项、精确 UTF-8、特殊字段、冻结、长整数、父层级恢复与部分结果不发布。

变更词法或转换时复跑相应固定 Java 参考及实现回归。JSON 文本读取见[独立读取契约](component-json-decoding.md)；[数值文本回归](../../tests/component-number-text.test.js)核验六种 Java 数值类型、全部指数阶的边界尾数与两符号、Float 提升 Double、格式切换及同预算生成失败；[独立 Java 复跑](../../tools/replay-java-number-text-reference.mjs)固定实际 Java 21 核心类身份与参考文本。完整 Component 文本展开、参数过滤与折叠、Style、click/hover 与物品领域仍按[原语验收](../acceptance/minecraft-primitives.md)继续装配与验收。
