# Java 1.21.1 领域 UUID 与双分支官方参考

此参考直接执行 Minecraft Java 1.21.1 的 UUIDUtil.LENIENT_CODEC，以及 DataFixerUpper 8.0.16 的 Codec.withAlternative。271 项固定输入保留完整 UUID、128 位十进制分组、真实 partial、错误消息、分支轨迹与硬异常阶段。

## 文件与来源

- [原创探针](probes/DomainUuidProbe.java)：反射读取官方 kg.f，在 JsonOps/NbtOps 上解析；可控分支仍由真实 Codec.withAlternative 执行。
- [固定输入](reference/domain-uuid-java-1.21.1-inputs.json)：271 项 JSON、SNBT、wire、转换、Tracked Number 与可控双分支输入。
- [官方结果](reference/domain-uuid-java-1.21.1-results.jsonl)：实际运行记录，UTF-8/LF；Windows 进程换行归一后保留完整 JSONL 字节。
- [来源清单](reference/domain-uuid-java-1.21.1-sources.json)：client/mappings、30 个 classpath JAR、五份许可、编译参数与实际运行类身份。
- [独立复跑器](../../tools/replay-domain-uuid-java-1.21.1.mjs)：固定四文件摘要，重新编译和运行，再比较完整对象及 JSONL 字节。

Java 运行身份为 Eclipse Adoptium 21.0.12.1+1-LTS。实际资源摘要固定 21 个核心类、12 个 DFU 类、19 个 Minecraft 类和两个 Gson 类，共 54 项；分别核对 major、字节数与 SHA-256。探针使用 javac 17，明确传入 --release 17 与 UTF-8，新编译主类 major 为 61。

五份许可复用 research/protocol/license-notices/sources/java-item-recursive-1.21.1/ 中的 mappings 原始头部、DFU/Gson/Commons Lang LICENSE 与 Commons Lang NOTICE。官方分发与研究库由复跑者按清单提供。

| 固定文件 | 字节数 | SHA-256 |
| --- | ---: | --- |
| DomainUuidProbe.java | 9736 | 943fc0df37179fdc075b3edb7693819f38438ac1420604843266c631db5e1925 |
| inputs.json | 34259 | a0f99e6de0574a8672ea0eb24bb3e2961106385566002ccb023aee9327becb5c |
| results.jsonl | 75039 | 815da5c207fe16dad5eb6530fd730cc9abd676ab5ddd0ec4a5fd3673cf00756a |
| sources.json | 27173 | a3542afcf2140b222b55d0d0c464749a46c3f948cf2c569a4d026b0861663d8e |

## 官方入口与范围

| 模式 | 项数 | 实际入口 |
| --- | ---: | --- |
| json | 156 | Gson parseString → UUIDUtil.LENIENT_CODEC / JsonOps |
| snbt | 48 | TagParser.readValue → UUID CODEC / NbtOps |
| wire | 29 | NbtIo.readAnyTag → UUID CODEC / NbtOps |
| converted | 4 | JsonOps.convertTo(NbtOps) → UUID CODEC |
| tracked | 18 | 带可控 intValue 的原创 Number → JsonOps / UUID CODEC |
| alternative | 16 | 原创可控 child CODEC → 官方 Codec.withAlternative / JavaOps |

全部结果为 59 success、178 dataError、34 hardException；43 项数据错误携带 partial。硬异常中 27 项在 decode，七项在 input。没有启动游戏服务器，也没有在此探针解码 Style、Component 或执行 UUID、Style、Component CODEC 编码。scope.encodingObserved 指 UUID CODEC 编码；converted 来源载荷另由官方 NbtIo.writeAnyTag 生成。

converted 的三个合法输入另记录官方 NbtIo.writeAnyTag 写出的 sourceHex。正式实现直接读取此固定载荷，不用项目转换器重建官方输入。其第四项 null 在 JSON→NBT 转换阶段 NPE，无解码输入。SNBT 的六项输入语法错误也在进入 UUID CODEC 前发生。

## 数值流与 UUID 字符串

kg.f 先执行数值流分支，再执行 UUID.fromString 字符串分支。通用 DynamicOps.getIntStream 先收集列表并按序检查全部元素的 Number 类型；遇到首个非数值时停止检查，此前没有 intValue。全部合格后才建立惰性转换。

Util.fixedSize(IntStream,4) 使用 limit(5).toArray：

| 数值流结果 | 官方结果 |
| --- | --- |
| 少于四项 | 数据失败，无 partial |
| 恰好四项 | 完整 UUID |
| 多于四项 | 数据失败，首四项整数数组为 partial，经 map 形成 UUID partial |

数量错误文本为 Input is not a list of 4 ints。四个整数从高到低组装完整 128 位，低项使用 ffffffff 遮罩；不增加 UUID version 或 variant 限制。

第五项的 intValue 硬异常会停止整个解码，第六项不会转换。第六项非 Number 仍可在前置类型检查中使全部 intValue 都不执行。Tracked Number 的调用记录独立证明实际消费顺序。

NBT 的六种数值宽度、三种数值数组与一次空名称包装保留各自 intValue。Float/Double 截断并饱和，NaN 为零；Long 保留低 32 位。JSON LazilyParsedNumber 的 intValue 先尝试 Integer.parseInt，再尝试 Long.parseLong，最后使用 BigDecimal.intValue；指数与超出前两者范围的词素进入该后继转换：

- 1e2147483648 的 scale=-2147483648 合法，intValue 为零。
- 1e2147483649 与 1e-2147483648 抛 NumberFormatException，消息为 Exponent overflow.。
- 1e9999999999999 抛 NumberFormatException，消息为 Too many nonzero exponent digits.。
- 上述异常在第 1/4/5 项实际转换时发生；放在第六项只保留数量失败与首四项 partial。后置非 Number 可阻止此前所有数值转换。

字符串遵循[Java UUID.fromString 规则](../../docs/design/component-identifiers.md#实体-uuid)：短组、正号、Unicode 十六进制单元、signed64 分组与截位保持原行为。既有 96 项字符串参考也在官方 UUID CODEC 中重新执行。

## EitherCodec 与 partial 优先级

Codec.withAlternative 通过 EitherCodec 再映射到共同值：

1. 首分支完整成功立即返回，不访问第二分支。
2. 首分支数据失败，包括已有 partial，继续第二分支。
3. 第二完整成功覆盖首 partial。
4. 双方数据失败时优先保留首错误与 partial，其次第二错误与 partial。
5. 都无 partial 时生成 Failed to parse either. First: <first>; Second: <second>。
6. 任一实际分支的硬异常直接传播，包括 firstPartial+secondHard。

16 项可控矩阵覆盖 success/error/partial/hard 两侧全部组合，保留实际 trace。可控 child 只提供已知 DataResult；分支组合和优先级来自真实官方实现。

## 正式实现对照

[正式回归](../../tests/component-domain-uuid.test.js)核验 246 项：156 JSON、42 SNBT、29 wire、三个官方转换载荷与 16 个双分支组合。完整成功与 partial 比较 canonical UUID 和 signed most/least 64 位；同时比较失败状态、partial 存在性、消息顺序、硬异常阶段与可控 trace。

另外 25 项为官方边界：18 个任意 Tracked Number、六项 SNBT 输入语法失败和一项 JSON→NBT null 转换 NPE。这些不能计入项目 UUID 领域入口的正式输入对照。

类型/词法说明只作如下封闭映射；fixedSize 原文、Either 模板、分支顺序、可控消息及 partial 保持：

| 官方字段分类 | 项目内部分类 |
| --- | --- |
| Not a json array: <source> | JSON 字段需要列表。 |
| NbtOps Not a list | NBT 字段需要 ListTag 或 byte/int/long 数组。 |
| Some elements are not ints: <source> | JSON 字段需要 Number。／NBT 字段需要数值 Tag。 |
| Not a string[: <source>] | JSON 字段需要 String。／NBT 字段需要 StringTag。 |
| Invalid UUID <source>: <IllegalArgumentException> | UUID字符串无效。 |

NumberFormatException 的实际两种消息对应 exponentDigits 或 scaleOutOfRange，保持硬失败；不能改成数据失败或字符串回退。项目额外的来源、预算、Proxy、签发与父 scope 约束由[边界回归](../../tests/component-domain-uuid-boundaries.test.js)核验。

[新领域入口](../../src/adapters/minecraft/componentUuid.js)复用同预算 DomainOps 与私有 CODEC 失败。原 NBT 辅助函数继续保留字符串优先、先检查四项长度的独立契约；完整 show_entity 使用新入口，并继续要求实体注册与递归 Component。UUID 对照不代表完整 Hover、Component 或 M2 实机验收完成。

## 独立复跑

在项目根目录运行：

```text
node tools/replay-domain-uuid-java-1.21.1.mjs --client <client-1.21.1.jar> --mappings <client-mappings.txt> --libraries <30-JAR-directory> --java <Java21-executable> --javac <javac-executable>
```

复跑器固定四文件与来源身份；核对 30 个 JAR 和五份许可；清除四个 classpath/JVM 注入环境变量；在新目录编译；比较 54 个运行类资源及完整参考结果。输出保存在系统临时目录下的 `craftbody-reference/domain-uuid-java-1.21.1-replay/` 的 actual、identity、report 和进程诊断中。
