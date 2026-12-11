# Java 1.21.1 严格 Optional 官方参考

此参考固定 Minecraft Java 1.21.1 分发使用的 DataFixerUpper 8.0.16，在 JavaOps 上观察 Optional 字段解码、默认值投影及 RecordCodecBuilder P2/P3 组合。75 项固定输入保留成功值、数据错误、partial、调用顺序、构造次数和硬异常位置，用于审核对应的控制流契约。

## 文件与来源

- `probes/StrictOptionalProbe.java`：原创探针；直接调用分发依赖中的 OptionalFieldCodec 和 RecordCodecBuilder。
- `reference/strict-optional-java-1.21.1-inputs.json`：75 项固定输入。
- `reference/strict-optional-java-1.21.1-results.jsonl`：官方依赖实际运行结果，UTF-8/LF。
- `reference/strict-optional-java-1.21.1-sources.json`：来源 URL、文件大小与摘要、30 个 classpath JAR、许可材料、编译参数、Java21 与 DFU 类身份、范围统计。
- `../../tools/replay-strict-optional-java-1.21.1.mjs`：重新编译并逐项核对官方结果的独立复跑器。

来源清单固定 client、mappings 和完整研究 classpath；Optional 行为来自其中的 DFU JAR。许可文件复用 `license-notices/sources/java-item-recursive-1.21.1/` 中的 mappings 原始头部、DFU/Gson/Commons Lang 许可和 Commons Lang NOTICE。复跑器校验这些文件的摘要。

运行身份为 Eclipse Adoptium `21.0.12.1+1-LTS`，固定 55 个 Java 核心类的字节身份（major 65），以及 13 个 DFU 类的字节身份（major 61）。55 个核心类是冻结的运行身份检查集合。探针使用 javac 17，明确传入 `--release 17 -encoding UTF-8`；新编译的探针主类 major 为 61。

前 18 项输入保留原 strict Optional/P2 审查案例，完整结果对象与原材料一致。来源清单记录原材料摘要和 18 项比对；原探针编译参数未落盘，不据其 class major 推断曾显式使用 `--release 17`。

## 输入与观察边界

自有 `child` / `requiredChild` 仅生成可控的 DataResult。Optional 包装、默认值投影及字段组合均由真实 DFU 方法执行。状态如下：

| inner 状态 | 提供给官方包装的行为 |
| --- | --- |
| success | 成功值 7 |
| noPartial | 数据错误 `inner-bad`，没有 partial |
| partial | 数据错误 `inner-bad`，partial 为 7 |
| hard | 抛出 IllegalStateException |
| null | 成功值为 Java null |
| partialNull | 构造 `DataResult.error(message, null)` 时立即 NPE |

后继字段使用相同状态集，数值分别为 9 和 11；普通默认值为 17。null payload、null fallback 与构造器返回 null 分别观察，不相互替代。

| mode | 官方组合与字段来源 | 项数 |
| --- | --- | ---: |
| field | Optional MapCodec 转 Codec 后解析 | 35 |
| record | P2；第二字段为提供可控结果的自有 MapCodec | 25 |
| requiredRecord | P2；第二字段使用真实 `fieldOf("y")` | 8 |
| tripleRecord | P3；后继使用真实 `fieldOf("y")`、`fieldOf("z")` | 7 |

本组观察解码控制流，不观察真实整数解析、编码、JsonOps/JsonNull、NbtOps、Style、Component 或实机行为。显式 Java null 字段在 JavaOps 的 MapLike.get 中与缺字段一样返回 Java null；该案例不推导其他 Ops 的 null 处理。

## 严格 Optional 与默认投影

OptionalFieldCodec.decode 的字节码 59–83 偏移执行：

`parsed.map(Optional::of).setPartial(parsed.resultOrPartial())`

因此严格 Optional 的行为是：

| child 结果 | 严格 Optional 结果 | 默认值 17 的投影 |
| --- | --- | --- |
| 缺字段 | success，Optional.empty；不调用 child | success 17 |
| success 7 | success，Optional.of(7) | success 7 |
| noPartial | 保留数据错误；partial 为 Optional.empty | 保留数据错误；partial 为 17 |
| partial 7 | 保留数据错误；partial 为 Optional.of(7) | 保留数据错误；partial 为 7 |

严格字段的数据错误不能被包装成成功空值。原始硬异常直接传播；success(null) 在 Optional.of 处 NPE；partialNull 在生成 child 错误结果时已经 NPE。

默认值为 null 时，noPartial 投影仍为数据错误，但不再有 partial；partial 7 保留 7。缺字段与 null 默认值组合产生成功 null，在提取 `result()` 时 NPE，对应 `strictDefault.defaultNull.missingHardInner`：inner 为 hard，但缺字段使其完全没有执行，trace 为空。

## 后继执行、构造器与异常

数据错误不会使 P2/P3 后继字段短路。全部字段具有值或 partial 时，构造器执行一次，错误保留且完整 record 成为 partial；任一必需字段没有值和 partial 时，不构造完整 record，后续的数据分支仍执行。本组 P2 错误文本顺序为后继、inner；P3 为 last、next、inner，以固定结果为准。

硬异常立即终止后续调用。`trace` 记录实际字段调用与构造器进入；`constructorCalls` 在构造器执行体开始时递增。`phase=operation` 表示解析期间抛出，`phase=result` 表示解析已返回 DataResult，提取成功值或 partial 时抛出。

构造器返回 null 的两项有不同结果：成功输入在 `result()` 提取阶段 NPE；noPartial 输入仍为数据错误、没有 partial，构造器已经执行一次。不能将它们合并成“返回 null 一律硬失败”。

`requiredRecord.partial.next.null` 是单独保留的域外官方观察：后继提供成功 null，真实 P2 进入探针构造器后，Integer 到 int 拆箱产生 NPE，构造次数为 1。CraftBody 现有 record 字段契约在构造前拒绝裸 null；这一项不计入正式 strict/default 一致性验收。

## 正式实现对照范围

75 项分成三组：

| 用途 | 项数 |
| --- | ---: |
| strict / strictDefault，属于现有 record 字段域的正式对照 | 54 |
| lenient / lenientDefault 官方行为对照 | 20 |
| 裸 null record 字段的域外官方观察 | 1 |

默认字段通过映射 strict Optional token，再 unwrap 或取默认值进行验证。现有 generic lenientOptional 返回裸完整值或默认值；这里的 lenient 行用于比较官方行为，不代表新增 wrapped lenient API。

官方 lenient 在 child 返回数据错误时产生成功 Optional.empty，丢弃 child partial；默认投影产生成功默认值。它同样不会吞掉硬异常或由 null 引起的硬失败。

## 独立复跑

在项目根目录运行，提供与来源清单相符的输入文件和 Java21 运行时：

```text
node tools/replay-strict-optional-java-1.21.1.mjs --client <client-1.21.1.jar> --mappings <client-mappings.txt> --libraries <30-JAR-directory> --java <Java21-executable> --javac <javac-executable>
```

复跑器冻结 probe、inputs、results、sources 四个独立摘要；校验分发文件、30 个 JAR 与五个许可文件；清除外部 classpath/JVM 注入环境变量；在新目录编译探针；核对运行身份后执行固定输入。它逐项比较完整 JSON 对象，并在规范化进程换行后比较 JSONL 字节，保留消息、trace、partial 和异常 phase。

固定结果包括 22 success、27 dataError、26 hardException，其中 15 项数据错误具有 partial。复跑器将输出写入系统临时目录下的 `craftbody-reference/strict-optional-java-1.21.1-replay/`，包含 actual、identity、report 和各进程 stderr。
