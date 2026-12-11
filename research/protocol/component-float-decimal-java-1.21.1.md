# Java 1.21.1 Float 直接十进制舍入依据

[探针](probes/FloatParseProbe.java)直接调用 Java 21 Float.parseFloat，归档[5801 个固定词素](reference/java-float-decimal-inputs.json)及[实际原始 IEEE 位结果](reference/java-float-decimal-results.jsonl)。结果中的有限数值由 Float 扩展为 double 后输出，保留精确数值；位模式是对照正负零及舍入结果的判据。

这些词素已按 SNBT Float 正则准入并去除 f/F 后缀。它们适用于已识别为 Float 的数值解析环节；SNBT 标量的类型识别与 Tag 工厂规范化见[SNBT 依据](component-snbt-java-1.21.1.md)。例如 1e3f 进入 Float.parseFloat，而无后缀 1e3 在 SNBT 中仍是 StringTag。

## 来源、固定文本与复跑

Java 1.21.1 TagParser 的 uz.b(String) 在字节码 24 调用 Float.parseFloat，27 调用 FloatTag.valueOf。client 与 mappings 的身份固定在[SNBT 来源清单](reference/snbt-java-1.21.1-sources.json)。本探针独立执行 Java 标准库的直接舍入；完整 Component、ItemStack 或服务端流程由各自契约验收。

[复跑入口](../../tools/replay-java-float-reference.mjs)只使用提供的 Java 21、编译器与 Gson 2.10.1。运行：

```text
node tools/replay-java-float-reference.mjs --javac <编译器路径> --java <Java21路径> --gson <gson-2.10.1.jar路径>
```

入口核对探针、词素、结果的 SHA-256、LF 与终止换行，以及 Gson 摘要；确认 Java 主版本为 21；以 release 17 编译探针，并将每条实际 Java 输出与固定结果逐行比较。编译器需支持 release 17。编译目录为系统临时目录下的 `craftbody-reference/java-float-reference-replay`，classpath 仅含该目录和核验过的 Gson。

归档 JSONL 使用 LF，Windows 进程输出在比较前将 CRLF 转为 LF。Gson 来自 [Minecraft 官方库地址](https://libraries.minecraft.net/com/google/code/gson/gson/2.10.1/gson-2.10.1.jar)，许可为 Apache-2.0；只用于研究输入与输出。

| 固定文本或研究库 | SHA-256 |
| --- | --- |
| FloatParseProbe.java | 2e9258761eee786a8942f081e6a600aaff747e143603648f97ae30d71e542c1c |
| java-float-decimal-inputs.json | f6eaa8f60361e5d10d0a70d29976fa1e9c4a805fb0a49cd7a084c2a99697f7f9 |
| java-float-decimal-results.jsonl | 43f0ef674a05672ee66e984fcf7f0d4a4a51db24e8c24e51129bfd8ccc902343 |
| gson-2.10.1.jar（283367 字节） | 4241c14a7727c34feea6507ec801318a3d4a90f070e4525681079fb94ee4c593 |

## 向量覆盖与可观察语义

| 分类 | 数量 | 覆盖 |
| --- | --- | --- |
| 固定词素 | 22 | 正负零、前导零、小数与指数、溢出/下溢、直接舍入与二次舍入反例 |
| 有理阈值邻侧 | 4572 | 二进制指数 -150 至 103，3 个奇数系数，midpoint/左右邻侧，正负两方向 |
| 确定性随机词素 | 1200 | 1–300 位，小数点各位置，十进制指数 -500 至 500 |
| 长词素 | 7 | 10 万位指数及指数前导零，20 万位系数、前导零与非零尾部 |

精确 midpoint 1.000000059604644775390625 对应 3f800000；其后增加极小正量的固定词素对应 3f800001，负向对应 bf800001。先将十进制词素转换为 JS Number，再 Math.fround 会在上侧词素发生二次舍入。

Float.parseFloat 保留 -0 的 80000000，包括负数下溢；FloatTag.valueOf 随后将等于零的结果合并为正零。SNBT Float 词法不能直接输入 NaN/Infinity，但合法指数溢出可以产生正负 Infinity。上层具有正有限数约束的字段在完成转换后另行验证。

## 128 位有效前缀与 sticky 的数学依据

直接舍入候选保留最多 128 位有效十进制数字，记录被丢弃部分是否存在非零位（sticky），用有界正有理数量化绝对值，最后加符号。下列推导是候选算法的依据；Java 探针只运行 Java Float.parseFloat，正式项目实现的对照由实现回归验证。

binary32 的相邻有限数值、零/最小非零数值以及最大有限数值/Infinity 的舍入阈值可写为 odd × 2^e，其中 odd < 2^25，-150 ≤ e ≤ 103。

e < 0 时，有限十进制表示为 odd × 5^-e × 10^e。5^150 < 10^105，odd < 2^25 < 10^8，故系数少于 10^113，至多 113 位有效数字。e ≥ 0 时阈值小于 2^128 < 10^39，至多 39 位。

128 位截断下界为 C×u，真实绝对值处于 [C×u,(C+1)×u)。其中的舍入阈值至多 113 位有效数字，必与该 128 位十进制网格对齐；区间内部不能存在另一个阈值。只有下界恰好等于阈值时，尾部是否非零才改变取向。因此精确 midpoint 按 ties-to-even；sticky 为真时改为严格大于 midpoint。负数对绝对值量化后恢复符号，保留舍入对称性。

## 候选运算与资源边界

逐字符扫描记录小数位数、有效数字总数、128 位前缀和 sticky。指数以词素长度 L+256 饱和；词素其它部分最多 L 个字符，超过该饱和值的正负指数足以分类为 Infinity 或带符号零，不形成指数 BigInt。

十进制阶数为 significantDigits + exponent - fractionDigits - 1：至少 39 则 Infinity，至多 -47 则带符号零。剩余阶数位于 [-46,38]，调整指数 order - retainedLength + 1 位于 [-173,38]，power10 最多 173 次乘10，不按原始巨大指数构造十进制幂。

二进制阶数 b=floor(log2(numerator/denominator))；正常数按 23-b 缩放，subnormal 按 149 缩放。整除所得 remainder 与 denominator 的一半比较，结合 sticky 和 significand 奇偶落实 ties-to-even；随后处理 subnormal 进位、正常 significand 进位与溢出。位模式通过 DataView 还原 IEEE number。

BigInt 位长计费采用整数上界 ceil(10×decimalDigits/3)，依据 10^3=1000 < 2^10=1024。系数最多 128 位，power10 循环最多 173 次，移位硬界 200；所有中间 BigInt 与保守位数标注小于 1024 位。候选保留文本最多 128 位，内部运算复杂度为 O(L) 扫描加有界 BigInt 运算。

扫描及每次 BigInt 解析、幂、比较、移位、整除、余数重建、舍入与结果构造前，消费调用链同一个工作量预算；资源错误直接抛出。按不超过 32 个 limb 的保守计费上界，扫描之外的收费少于 18000 steps，合计 L+18000。该上界属于候选的确定运算量模型；正式预算端口须验证签发身份，不能在替代解码分支重新签发额度。项目的节点、文本和递归额度见[共享解码预算](../../docs/design/component-decode-budget.md)。
