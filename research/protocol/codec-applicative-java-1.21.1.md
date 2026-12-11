# Java 1.21.1 DFU 组合解码依据

[原创探针](probes/CodecApplicativeProbe.java)直接调用固定 DFU 8.0.16 的 DataResult.map、flatMap、Instance.ap3 和 RecordCodecBuilder，以及 client 1.21.1 的 FULL Component CODEC。[固定输入](reference/codec-applicative-java-1.21.1-inputs.json)与[官方结果](reference/codec-applicative-java-1.21.1-results.jsonl)共 31 项：7 项 map、4 项 flatMap、11 项三字段 Record、4 项 ap3 空值对照、4 项 FULL Component 和 1 项 null partial 构造。结果为 2 项完整成功、15 项 DataResult 错误及 14 项硬异常。

## 数据错误、partial 与硬异常

| 入口 | 实测行为 |
| --- | --- |
| map 成功 | mapper 执行一次，结果为完整成功 |
| map 错误且有 partial | mapper 执行一次；保持原错误，映射 partial |
| map 错误且无 partial | mapper 不执行，原错误保留 |
| flatMap 错误且有 partial，后继成功 | next 执行一次；保持原错误，后继成功值成为 partial |
| flatMap 错误且有 partial，后继错误 | 消息按 first; second 合并；使用后继 partial，后继无 partial 则最终无 partial |
| 三字段 Record | field-0 → field-1 → field-2 顺序解码；前项 DataResult 错误不阻止后项 |
| Record 构造 | 全部字段有成功值或 partial 才执行；任一字段无 partial 则跳过 |
| Record 全部 partial | constructor 执行，最终仍是数据错误；消息为 bad-2; bad-1; bad-0 |
| mapper、字段或 constructor 抛异常 | 立即逸出；不转成 DataResult，后继处理不执行 |

Record 的解码顺序与错误文本合并顺序不同。探针在字段和 constructor 内记录 trace，不用错误消息顺序推断执行顺序。有 partial 仍不是完整成功；映射和构造产生的 partial 继续留在 Error 中。

## 空值及观察阶段

每项分别记录 operation 是否已返回，以及 result() 查询阶段。Java null 的行为取决于所在位置：

| 向量 | 实测结果 |
| --- | --- |
| DataResult.error(message, null) | operation 硬 NullPointerException |
| Success.map 返回 null | operation 返回 Success；result() 查询硬 NullPointerException |
| Error.map 的 partial 映射返回 null | 原 Error 保留，partial 被移除 |
| Error.flatMap 的 next 返回 null | operation 硬 NullPointerException |
| Record 全成功，constructor 返回 null | operation 返回 Success；result() 查询硬 NullPointerException |
| Record 含 partial，constructor 返回 null | Error 保留，partial 被移除 |

ap3 的 function 返回包含三个 primitive int 的 Triple；successNull 字段是 DataResult.success(null)，与 Java Optional.empty 无关。

| ap3 字段 | constructor | 结果 |
| --- | --- | --- |
| successNull, success, success | 未执行 | Success.result() 快速分支在 operation 阶段硬 NullPointerException |
| errorNoPartial, successNull, success | 未执行 | 数据错误 bad-0，无 partial |
| errorPartial, successNull, success | 执行 | Triple 构造器参数 intValue() 硬 NullPointerException |
| success, errorNoPartial, successNull | 未执行 | 数据错误 bad-1，无 partial |

四项的 field-0/1/2 trace 均已完成。无 partial 的 Error 会进入通用组合分支并跳过构造，因此不能把 success(null) 在所有组合位置都解释为立即抛错。项目[组合控制](../../docs/design/component-codec-control.md)的 record 字段不接受裸 null，undefined 表示可选缺省；任意构造的 Success(null) 保留为 DFU 空值对照。完整 Component 领域与 ItemStack 互递归另按[领域契约](../../docs/design/component-domain.md)接入。

## FULL Component 的后继异常

Component 三字段为内容、extra、Style。以下三项即使前字段出现 DataResult 错误，后继 nbt 路径 "[" 仍在构造时硬抛 StringIndexOutOfBoundsException：

- 内容 text:1 出错，extra 中的 nbt 路径抛异常。
- extra:[] 出错，Style 的 hover show_text 中 nbt 路径抛异常。
- Style 的 bold:"bad" 出错，后继 hover show_text 中 nbt 路径抛异常。

第四项同时包含 text:1、extra:[]、bold:"bad"，最终为无 partial 的数据错误；合并文本中的字段部分顺序为 Not a boolean: "bad"; List must have contents; Not a string: 1。完整外层 alternative 文本保存在固定结果中。该批使用 plain JsonOps，不提供动态 RegistryOps lookup。

## 固定来源与复跑

[来源清单](reference/codec-applicative-java-1.21.1-sources.json)记录 client、mappings、30 项研究库和 5 份复用许可原文的来源、字节数与 SHA-256。运行时为 Eclipse Adoptium Java 21.0.12.1+1-LTS；探针实际读取 14 个相关 Java 核心 class 的 resource、major、字节数和 SHA-256，major 均为 65。

[复跑入口](../../tools/replay-codec-applicative-java-1.21.1.mjs)先用独立常量核对下列四项归档，再核对外部 JAR、mappings、许可与运行时身份；随后编译探针，比较 31 项结果及 LF 归档字节。输出、官方日志和编译文件写入系统临时目录下的 `craftbody-reference/codec-applicative-java-1.21.1-replay`。

```text
node tools/replay-codec-applicative-java-1.21.1.mjs --client <client-1.21.1.jar路径> --mappings <client-mappings.txt路径> --libraries <研究库目录> --java <Java21路径> --javac <编译器路径>
```

| 固定文本 | SHA-256 |
| --- | --- |
| CodecApplicativeProbe.java | f82b0cc8d4c1f7c17a9c0644062de26d4bf062b6ffa0b485fbd748d9839baa27 |
| codec-applicative-java-1.21.1-inputs.json | cd9ce37424e75ea050b76baeec56c53faac611ad10d588c9cfd70b080dd4c991 |
| codec-applicative-java-1.21.1-results.jsonl | 8d44ff1c843a8e1d3f4763496930370148187e4a89c0cd749955129912bca6e8 |
| codec-applicative-java-1.21.1-sources.json | 5fa63abd834d4c055258374bb1b668c9d7b079bd7d98817e7b2a9570fa59246e |

许可复用来源清单中的 mappings 头部、DFU LICENSE、Gson LICENSE、Commons Lang LICENSE/NOTICE。官方 JAR 和完整 mappings 由复跑者按固定来源提供；归档交付原创探针、固定输入与结果。相关 [Component 完整依据](component-java-1.21.1.md)与[文本参考](component-text-java-1.21.1.md)分别覆盖字段静态结构和其他文本行为，本批不启动游戏服务器。
