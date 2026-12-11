# Java 1.21.1 DFU 列表解码依据

[原创探针](probes/ListCodecProbe.java)调用固定 DFU 8.0.16 的 ListCodec.decode、DataResult.map 和 client 1.21.1 的 ExtraCodecs.nonEmptyList。[固定输入](reference/list-codec-java-1.21.1-inputs.json)与[官方结果](reference/list-codec-java-1.21.1-results.jsonl)共 56 项：6 项完整成功、37 项数据错误、13 项 operation 硬异常。元素 CODEC 和源 JsonOps 的失败由受控回调生成，列表遍历、组合、长度判定、partial 与 nonEmpty 校验使用官方实现。

## 遍历、值与余项

源 getList 无 partial 的错误直接返回，不调用元素解码器。源 getList 的 partial 仍进入列表解码；最后通过 flatMap 保留源错误，其文本在元素或长度错误之前，例如 source-error; bad-0。源读取、遍历器、元素解码或余项构造的硬异常立即传播。

每项先计入原始数量。成功值和真实 partial 按源顺序收集；元素错误的原始项同时按源顺序保存为 failed。无 partial 的元素错误不提供值，却不阻止后继解码。达到已收集值数的 max 后，仍遍历源，但只保存原始项，不执行该项的元素解码器。

| 向量 | decoded | failed / 调用顺序 |
| --- | --- | --- |
| error, partial, error, success | [20,40] | 原始第 0、1、2 项，按源顺序 |
| 全部元素无 partial 错误，min=0 | [] partial | 全部原始项；最终仍有列表 partial |
| max=1，error 后 hard | 无返回结果 | error 不占名额，hard 继续执行 |
| max=1，partial 后 hard | [10] partial | hard 不解码，作为原始余项保留 |

本批独立实测元素错误文本按 bad-2; bad-1; bad-0 合并，分隔为 ; 。静态链为 DecoderState.accept 90–106 → apply2stable → Instance.ap2 → Error.ap；文本次序不能用于推断遍历、值或 failed 的顺序。每个元素 CODEC 返回的 Pair.second 为 tail-<index>，ListCodec 忽略它；最终 Pair.second 由原始 failed 项重新构造。

## 长度与构造顺序

默认 listOf 为 min=0、max=2147483647。min 使用已收集的成功值与 partial 数量；max 的截断门槛使用同一数量，但最终 tooLong 使用原始数量。

1. 按已收集值数检查 min。不足时返回新的 tooShort 错误，无 partial，覆盖元素错误，跳过余项构造。
2. 调用 ops.createList(failed)，即使 failed 为空、所有元素均成功也执行。
3. 执行 List.copyOf(decoded)，再构造 Pair。
4. 原始数量大于 max 时，用新 tooLong 错误覆盖元素错误。
5. 最终为错误时，显式将 Pair 设为 partial。

固定长度消息为 List is too short: N, expected range [min-max] 和 List is too long: N, expected range [min-max]。三项全失败、min=1/max=2 返回 tooShort:0，优先于 tooLong:3。max=2 的四项成功输入只解码前两项，返回 tooLong:4 的 partial Pair。

parse 只是完整 decode 之后投影 Pair.first，不能提前跳过 createList。该顺序的动态证据包括全部成功仍出现 createList trace、createList 回调硬失败，以及 min 不足时相同硬回调不执行。

## nonEmpty 与后续 map

nonEmptyList 通过 Codec.validate → flatXmap 校验列表，不等同 listOf(1,max)。

| 底层列表结果 | nonEmptyList 结果 |
| --- | --- |
| 完整成功 [] | List must have contents，无 partial |
| 数据错误与空 partial | 原错误; List must have contents，无 partial |
| 数据错误与非空 partial | 保留原错误及 partial |
| 无 partial 错误 | 原样返回，跳过 validator |

列表中的无 partial 元素错误仍可能留下非空或空列表 partial，后续 DataResult.map 因此会执行构造器。map.partialMissingElement 和 map.partialAllErrors 分别以 [20] 和 [] 调用构造器；构造器硬异常立即传播。min 失败或 nonEmpty 拒绝空 partial 后，硬 mapper 不执行。

固定 client 的顶层 Component 列表和 extra 均使用 listOf() → nonEmptyList。extra 缺失使用空列表默认值；该缺失分支不经过非空列表解码。

## source view 与空值

JsonOps.getList 将数组内 JsonNull 归一为 Java null；探针中的受控元素 CODEC 将它记为 null-element 数据错误，failed 物化时又成为 JSON null。根本身不是数组则为 getList 数据错误，两个分支不能合并。

成功或 partial 的元素 Pair.first 为 Java null 时，所有后继元素仍解码；达到 min 后先构造 failed，再在 List.copyOf 硬 NullPointerException。未达到 min 时先返回 tooShort，不进入该复制。成功 DataResult 本身为 null Pair 则在该元素的 resultOrPartial 观察中立即硬失败。

## 最小工程组合契约

列表端口需要显式 source 读取、元素解码及余项构造回调，返回冻结的 {values,remainder}。source success/partial 通过同一 flatMap 提供同步 producer(accept)，按官方提供/解码线序执行；JSON view 保留 Java null 归一，NBT view 保留该 Ops 的 tag 来源与单层空键展开。元素返回最小 Pair {value}，保持 null Pair 的即时硬异常与 value:null 的复制阶段硬异常之别；partial 使用同一 Pair 包装。

producer 由对应 Ops 的已准入冻结视图构造，只在本次同步消费范围内使用 accept。refs、索引文本、错误文本和 Pair 在生成前预占同一预算；元素数据错误继续，预算、来源和构造硬失败直接传播。长度参数使用零至 signed32 上限的整数，min≤max。余项构造是纯回调，不允许通过数据错误触发默认或 alternative；实际 Ops 负责新余项容器、标签包装和文本计费，源子树按原所有权复用。

nonEmpty 使用独立 flatMap validator，parse 使用独立 map 投影。两者保持上述完整 decode 的顺序。

## 固定来源与复跑

[来源清单](reference/list-codec-java-1.21.1-sources.json)固定 client、mappings、30 项研究库及 5 份复用许可原文。运行时为 Eclipse Adoptium Java 21.0.12.1+1-LTS；探针读取 17 个相关 Java 核心 class，包括 List.copyOf 的 ImmutableCollections、List12/ListN、Optional 和回调/异常类，major 均为 65。

[复跑入口](../../tools/replay-list-codec-java-1.21.1.mjs)用代码内独立常量先核对四份归档，再核对外部来源和运行时身份；编译后比较 56 项结果及 LF 字节。编译、官方日志和实际输出写入系统临时目录下的 `craftbody-reference/list-codec-java-1.21.1-replay`。

```text
node tools/replay-list-codec-java-1.21.1.mjs --client <client-1.21.1.jar路径> --mappings <client-mappings.txt路径> --libraries <研究库目录> --java <Java21路径> --javac <编译器路径>
```

| 固定文本 | SHA-256 |
| --- | --- |
| ListCodecProbe.java | aa262a719c280806ac5d4f1f682ee63f44eec03f9eb3cace2b9d87e27f59211f |
| list-codec-java-1.21.1-inputs.json | b8f072e2ec387fdf25f04078592f8ac36655864d6f5aac6f974e1585afbe3a3c |
| list-codec-java-1.21.1-results.jsonl | 567775f7677ce85bc5ce03ec46f06a3e4c5f8b30c980db00b460a5d51768d038 |
| list-codec-java-1.21.1-sources.json | 537ca1d72dd03b711eef9035a2c1000d6bf9aafca9a7d4bf8e22f53028ddad7f |

静态位置：ListCodec.decode 0–22；DecoderState.accept 0–109、build 0–117；axw.a(Codec) 0–11、axw.a(List) 0–21。mappings 的 nonEmptyList 为 axw.a。许可复用来源清单中的 mappings 头部、DFU LICENSE、Gson LICENSE、Commons Lang LICENSE/NOTICE。归档包含原创探针、固定输入与结果；官方 JAR 与完整 mappings 由复跑者按固定来源提供。本批不启动游戏服务器。
