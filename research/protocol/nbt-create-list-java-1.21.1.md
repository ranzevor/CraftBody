# Java 1.21.1 NbtOps 列表物化依据

[原创探针](probes/NbtCreateListProbe.java)直接调用固定 client 1.21.1 的 NbtOps.createList，然后分别观察 Tag.toString 与 NbtOps.getList。[固定输入](reference/nbt-create-list-java-1.21.1-inputs.json)与[官方结果](reference/nbt-create-list-java-1.21.1-results.jsonl)共 17 项；15 项 createList 返回，其中 14 项完成全部观察，1 项在字符串观察时硬失败；另 2 项在 createList 内硬失败。

## 类型选择与载荷

| 输入 | createList 输出 |
| --- | --- |
| 空流 | 空 ListTag，元素类型 End |
| 同型 Byte、Int、Long | 对应 ByteArrayTag、IntArrayTag、LongArrayTag |
| 同型 Short、Float、String | 保留原元素类型的 ListTag |
| 同型 ByteArray、List | 保留原容器元素类型的 ListTag |
| 异型元素 | ListTag<CompoundTag>；非 Compound 元素放入空名称字段 |
| 普通或空 Compound | 保留原 Compound |
| 恰好只有一个空名称字段的 Compound | 再放入一个空名称 Compound |

单空名称 Compound 与 NbtOps.getList 的包装标记冲突，必须额外包装。输入 {}, {"":1} 物化为 [{},{"":{"":1}}]，getList 只展开一层，恢复 {} 与 {"":1}。混型 {"":1}, 2 物化为 [{"":{"":1}},{"":2}]，读取后恢复原 Compound 和 IntTag。空名称输入通过 CompoundTag.put 直接构造；TagParser 本身拒绝空字段名。

固定入口为 up.b(Stream) → up$d.INSTANCE.acceptAll → up$f.result；acceptAll 使用 Stream.iterator 按输入顺序更新收集器。up$b 执行空键包装，up.g(uy) 的 List<Compound> 分支通过 up.a(ub) 只展开一层。类型选择由这些官方收集器执行。探针输出的 class 是实际混淆类名：uh 为 ListTag，ty/uf/ui 分别为 ByteArrayTag/IntArrayTag/LongArrayTag；view 中的 class 与 text 来自实际元素。

## End、null 与失败阶段

| 向量 | createList | 后续观察 |
| --- | --- | --- |
| end.first | UnsupportedOperationException | 未进入 |
| end.afterInt | 返回 ListTag | toString 得到 [{"":1},{"":END}]；getList 提供 IntTag 和 EndTag |
| null.first | NullPointerException | 未进入 |
| null.afterInt | 返回 ListTag | toString 抛 NullPointerException，未进入 getList |

结果字段 operation:"returned" 只表示 createList 已返回。phase:"operation" 为物化失败；phase:"string" 与 phase:"view" 是相应观察入口的失败；phase:"input" 保留输入构造失败的位置。operation 返回与完成字符串、列表观察分别统计，不能互换。

EndTag 单例与 Java null 由显式标记 $end/$null 提供；$marker 直接构造恰好一个空名称字段的 CompoundTag。其余输入使用官方 TagParser.readValue。上述 End/null 向量保存官方实现的阶段行为；CraftBody 的现行 NbtData 仅允许 End 根，生成列表拒绝 End 元素和 null。后继 End 的工程拒绝由项目载荷域决定，不能映射为本批官方异常。

## 工程物化约束

生成容器与引用使用所属 Ops 的累计预算；既有载荷按原所有权复用。普通 List 增加一层，混型非 Compound 与单空名称 Compound 的包装还增加一层 Compound；primitive 数组按 NbtData 的既有规则不增加容器层。源与生成容器保存子树高度，构造时检查实际高度及父调用的当前层级，保持 512 层界限。

原始 Float/Double 载荷复用与数值读取是两个入口。现有 Ops 保存 raw 载荷；读取 Float 按 f32，读取已加载数值按既有规则归一负零。此批 SNBT 输入使用官方工厂，不把这些 SNBT 结果扩展为 raw 载荷的数值转换依据。

## 固定来源与复跑

[来源清单](reference/nbt-create-list-java-1.21.1-sources.json)固定 client、mappings、DFU 8.0.16、30 项研究库及 5 份复用许可原文。运行时为 Eclipse Adoptium Java 21.0.12.1+1-LTS；探针读取并固定 49 个相关 Java 核心 class，major 均为 65，覆盖实际流与集合、SNBT 输入与文本、观察到的硬异常及反射入口。Float 输入沿 Float.parseFloat → FloatingDecimal → ASCIIToBinaryBuffer；Float 文本沿 AbstractStringBuilder.append(float) → FloatToDecimal.appendTo。

JSON 写出沿用 ComponentExpressionProbe 的逐 UTF-16 单元代理转义；探针启动时检查配对代理与孤立高、低代理的写出及解析往返，输出明确使用 LF。[独立复跑入口](../../tools/replay-nbt-create-list-java-1.21.1.mjs)先用代码内独立摘要核对四份归档，再核对外部来源、复用许可和完整运行身份；编译后逐项比较 17 项结果及全部 LF 字节。编译、官方日志与实际结果写入系统临时目录下的 `craftbody-reference/nbt-create-list-java-1.21.1-replay`。

```text
node tools/replay-nbt-create-list-java-1.21.1.mjs --client <client-1.21.1.jar路径> --mappings <client-mappings.txt路径> --libraries <研究库目录> --java <Java21路径> --javac <编译器路径>
```

| 固定文本 | SHA-256 |
| --- | --- |
| NbtCreateListProbe.java | 05a12703f66c7ee9bd087d309dd8867ecde3b6f5478dae4cee6857fe268a3823 |
| nbt-create-list-java-1.21.1-inputs.json | ba934d66cd5d4eb45f9b483354692ea5ab4b32950d33f1c45f9a9e105f858445 |
| nbt-create-list-java-1.21.1-results.jsonl | 3e4dee6eaade3c307c1c338580eefad99d59f72c35367433e80fd3b8fc803163 |
| nbt-create-list-java-1.21.1-sources.json | cd8e9d4d1deb7600a30b5cebff354afb420015e709aa278d4deaa2d7570f98d4 |

许可复用来源清单中的 mappings 头部、DFU LICENSE、Gson LICENSE、Commons Lang LICENSE/NOTICE。归档包含原创探针、固定输入与结果；官方 JAR 与完整 mappings 由复跑者按固定来源提供。
