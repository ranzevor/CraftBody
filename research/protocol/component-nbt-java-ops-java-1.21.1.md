# Java 1.21.1 NbtOps 到 Java 值的转换参考

[独立探针](probes/NbtJavaProbe.java)实际调用固定客户端的 NbtOps.convertTo(JavaOps.INSTANCE)，用于核对[项目转换入口](../../src/adapters/minecraft/componentNbtOps.js)的源宽度、数值列表族和递归结构。[592 个输入](reference/nbt-java-ops-java-1.21.1-inputs.json)全部转换成功，[结果](reference/nbt-java-ops-java-1.21.1-results.jsonl)保存数值类型、UTF-16 单元、IEEE 位模式和容器。运行未启动游戏服务器，也未执行完整 Component CODEC。

## 固定输入与复跑

[来源清单](reference/nbt-java-ops-java-1.21.1-sources.json)固定 Java 1.21.1 客户端与 mappings、30 个研究库及 Java 21.0.12.1+1-LTS 的八个核心类身份。客户端 SHA-256 为 499f6897d1837516680f3114072d8106e11c9adcd933fe5cf051b551089b0c99，mappings 为 140c47931cccc8fc9e4c22d7603e2d714d1a953a146f51ea7397d95c955536ec；DFU 为 8.0.16，Gson 为 2.10.1，fastutil 为 8.5.12。下载 URL、大小及库摘要均保存在清单中。

本批沿用[SNBT 参考](component-snbt-java-1.21.1.md)中的固定研究库与许可原文，不归档或分发客户端二进制。映射及第三方许可原文保留于[递归物品研究许可目录](license-notices/sources/java-item-recursive-1.21.1/)。

| 文件 | SHA-256 |
| --- | --- |
| probes/NbtJavaProbe.java | 2ab25a4ecb3421ed4c9314bcb150ce05bdfb383882aeb463d7604a8ab3bf1175 |
| reference/nbt-java-ops-java-1.21.1-inputs.json | 1d4014fa16b8053edce0448db902ff926c71687289c2a8b1f2f78f42c7e2975c |
| reference/nbt-java-ops-java-1.21.1-results.jsonl | c0ce4f510071d595819dd3a38ade1aa9cf29f82252afc03799607f78e95b35ba |
| reference/nbt-java-ops-java-1.21.1-sources.json | 455ed67c1472135bf77c20838760b448a35043ca4a8dbd9544836dc90abb3904 |

[复跑入口](../../tools/replay-nbt-java-ops-reference.mjs)需要显式提供 javac、Java 21、固定 client、mappings 和研究库目录：

```sh
node tools/replay-nbt-java-ops-reference.mjs --javac "<javac路径>" --java "<Java21路径>" --client "var/tmp/registry-java-1.21.1/client-1.21.1.jar" --mappings "var/tmp/registry-java-1.21.1/client-mappings.txt" --libraries "var/tmp/component-snbt-reference/lib"
node --test tests/component-nbt-java-ops.test.js
```

入口核对归档与库摘要、Java 核心类、案例唯一性和数量，再独立编译执行官方转换并完整比较结果。生成的 class 只放入 ignored var/tmp。编译使用 --release 17，执行使用 Java 21；Minecraft 类经反射定位，转换调用正式 DynamicOps 接口。

## 向量与实际行为

| 组别 | 数量 | 覆盖 |
| --- | ---: | --- |
| 六类数值 | 308 | byte 7、short 19、int 30、long 122、float 58、double 72；边界、采样、零、次正规数、NaN、无穷 |
| 空普通 List 的原类型 ID | 256 | 全部 u8 ID，getStream 为空，转换为普通空 List |
| 其他输入 | 28 | End、String、原始 Float 宽度、三数组、各型普通 List、空名解包、特殊键、嵌套结构和 64 层 Compound |

六类数值输入沿用[308 组盒装转换向量](../../tests/fixtures/component-nbt-number-values.json)的原输入，以真实 Tag 工厂而非探针自己的零归一规则形成官方对象。本批执行的是官方 NbtOps 转换，之前的[Number 探针](component-nbt-ops-java-1.21.1.md#可复跑的独立参考)执行的是 Java boxed Number 读取。

Byte、Short、Int、Long、Float、Double 的转换保留各自盒装宽度，不像 JsonOps 数值那样选择最小可容纳类型。Long 9007199254740993 保持原整数；Byte 1 是数字，不能按 BOOL 读取替换为 true。原始 Float 0.1 先按 f32 形成 Tag；Float/Double 工厂将正负零都缓存为正零。IEEE 结果以固定宽度的十六进制表示；NaN 使用 Java floatToIntBits/doubleToLongBits 的规范 NaN，不把 NaN 载荷位差异当作本领域的语义差异。

ByteArray、IntArray、LongArray 分别调用 JavaOps.createByteList/createIntList/createLongList，实际得到 fastutil 的 ByteArrayList、IntArrayList、LongArrayList。项目分别使用 byteList/intList/longList；元素是原始 number 或 BigInt，普通 List 的元素则是递归 Java 值表示。这些容器均不属于 java.lang.Number。

普通 List 经 DynamicOps.convertList 消费 NbtOps.getStream；List<Compound> 只对单个空名称包装拆一层。根 Compound 的空名称不拆，二层包装留下内层 Map。普通 List 的值顺序保持不变，普通 List 与 primitive List 在归档中分别记录其类型，不由 JSON 普通数组替代。

Compound 经 convertMap 消费 getMapValues，目标 JavaOps.createMap 使用 Guava ImmutableMap。源 Compound 的 HashMap 遍历次序不等于插入次序；结果归档保留当次 encounter order，项目回归按无序键值比较 Map，并递归保留 List 次序。输入唯一键不测试 duplicate-key 合并，也不把 JSON 的首次插入位置契约套到 NBT。

End 根转为 Java null。输入域符合[wire NBT 快照](../../src/contracts/nbt-data.js)的结构规则，End 子项不作为 Compound 值或非空 List 元素进入本批；直接 raw Java 工厂可以制造的非 wire 结构另行研究，不能由其扩大正式协议输入范围。

## 静态入口与实施边界

客户端 up.a(DynamicOps,uy) 的 tableswitch 覆盖 0–12：End 调用 target.empty，六类数值各自调用 createByte/Short/Int/Long/Float/Double；String 调用 createString；List/Compound 使用 convertList/convertMap；三类数组分别使用 ByteBuffer、IntStream、LongStream。名称、数值加载与一层解包依据见[NbtOps 静态证据](component-nbt-ops-java-1.21.1.md)。

本批为完整 Component 的 JAVA 参数前置转换提供输入表示。ExtraCodecs.JAVA 的 primitive 过滤与 Component alternative、Style、click/hover、ItemStack 和注册上下文由完整领域 CODEC 接入；不能把 Java 值转换成功当作合法 Component 或合法 with 参数。

[实现回归](../../tests/component-nbt-java-ops.test.js)逐项对照 592 项，并覆盖源所有权、递归冻结、重复计费、本地与共享原子预占、失败前缀、后续小值恢复、512 层父预算、耗尽前停止索引生成及硬错误传播。资源拒绝按项目[共享预算](../../docs/design/component-decode-budget.md)判断，与官方转换接受分别记录。
