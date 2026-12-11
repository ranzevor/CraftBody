# Java 1.21.1 Component 文本与翻译参数依据

[官方探针](probes/ComponentTextProbe.java)反射调用固定 client 1.21.1 的 FULL Component CODEC 与 getString。[固定输入](reference/component-text-java-1.21.1-inputs.json)与[官方结果](reference/component-text-java-1.21.1-results.jsonl)共 280 项。范围包含六内容族、Style/events、siblings、参数折叠、模板、Language、keybind、JsonOps、NbtOps、FLAT 及显式 Java 构造边界。

## 固定环境与复跑

[来源清单](reference/component-text-java-1.21.1-sources.json)固定 client、mappings、30 项研究库及 5 份许可原文的来源、大小和 SHA-256。运行时为 Eclipse Adoptium Java 21.0.12.1+1-LTS。探针实际读取 25 个 Java 核心 class 的 resource、major、字节数和 SHA-256：六种数值盒装类、四个数值转换核心类、String 及其拼接/UTF-16 实现、Boolean、UUID、Pattern/Matcher、BigDecimal/BigInteger，以及显式容器对照使用的类。复跑逐项核对这些资源，major 均为 65。

默认 Language 来源为 client 内的 assets/minecraft/lang/en_us.json：434381 字节、6881 项，SHA-256 为 0e124270d9beb3fa80ef98a0d8eefaecee6b87db6416ab55ba286f2525ae0201。自定义语言通过官方 Language.loadFromJson 归一后注入；受控 keybind 使用官方 resolver 端口。每项开始恢复原 Language 与 resolver。

启动调用 SharedConstants.tryDetectVersion 与 Bootstrap.bootStrap；CODEC 使用 plain JsonOps/NbtOps，未提供动态 RegistryOps lookup。注册表上下文对 ItemStack 的影响应按[完整 CODEC 依据](component-java-1.21.1.md)与[递归 ItemStack 参照](item-recursive-java-1.21.1.md)另行对照。

使用[独立复跑入口](../../tools/replay-component-text-java-1.21.1.mjs)：

```text
node tools/replay-component-text-java-1.21.1.mjs --client <client-1.21.1.jar路径> --mappings <client-mappings.txt路径> --libraries <研究库目录> --java <Java21路径> --javac <编译器路径>
```

入口先用代码内固定常量核对探针、输入、结果及来源清单四项摘要，再核对官方输入、库、许可与实际运行时身份；固定 Minecraft 1.21.1 与 280 项门槛。编译使用新的 classes 目录及 javac --release 17，main class major 61；清除外部 classpath/JVM 注入环境变量。严格 UTF-8 保留前导 BOM，仅归一实际 CRLF，再比较原 JSONL 字节；裸 CR、额外 BOM 与非法 UTF-8 拒绝。编译、官方日志和实际输出均写入系统临时目录下的 `craftbody-reference/component-text-java-1.21.1-replay`。探针将官方 stdout 转到 stderr，参考记录独立使用原 FileDescriptor.out；行尾统一 LF，非 ASCII 按 UTF-16 单元转义。

| 固定文本 | SHA-256 |
| --- | --- |
| ComponentTextProbe.java | 177c468e8e89322e06bdd03b09e32a0bcbb8b33b44d264e1fdde916ac8e19e1b |
| component-text-java-1.21.1-inputs.json | 52ece84bfd5518196b6da374e0e9066bae4a3a5c6c988dc0f5a4057eff7527b0 |
| component-text-java-1.21.1-results.jsonl | 3094306bacdd7bf48e0e6a18c408b1afb192673f1f159d2a26419576c2ef08c5 |
| component-text-java-1.21.1-sources.json | a5607d93132d77d64faa2417e591ec22815dae9f1561a13e34f8d882bc8a1281 |

## 向量与阶段

| 来源模式 | 项数 | 官方入口 |
| --- | ---: | --- |
| JSON | 206 | Gson parseString → FULL CODEC / JsonOps |
| FLAT | 16 | 外层 JsonPrimitive String → flatCodec(32767) |
| SNBT | 26 | TagParser.readValue → FULL CODEC / NbtOps |
| 匿名 NBT | 17 | NbtIo.readAnyTag → FULL CODEC / NbtOps |
| 显式 Java 构造 | 15 | translatableWithFallback → encodeStart/getString |

每条结果分别记录 context、input、decode 或 construction、encode、inspect、expand。DataResult.error 与硬异常分开；partial 只记录其存在，不用作完整成功。字符串、编码文本和参数文本同时保存 UTF-16 units；Float/Double 参数另记录原始位。

| 阶段 | 实际记录 |
| --- | --- |
| context | 277 成功、3 硬异常 |
| input | 260 成功、1 语法异常、1 探针尾部守卫异常 |
| decode | 199 完整成功、52 DataResult 错误、9 硬异常 |
| construction | 15 成功 |
| encode | 211 完整成功、3 DataResult 错误 |
| getString 调用 | 221 次，其中 217 成功、4 硬异常 |

三个缓存场景共记录 10 个展开步骤，其余 211 项使用顶层 expandStatus。wire.invalid.endWrapperTrailingBytes 含不可作为命名值写入的 End，readAnyTag 停止后仍有尾部字节；input 硬异常来自探针全部消费守卫，不能解释为 Component CODEC 对合法嵌套 End 的拒绝。

## 文本遍历与参数准入

| 内容族 | 普通 getString |
| --- | --- |
| literal | 原文；保留 §、NUL、换行和孤立 surrogate |
| translatable | 对应 Language 模板及参数展开 |
| keybind | resolver 的 Supplier Component 文本；默认返回原按键名 |
| selector | 原选择器表达式 |
| score / nbt | 当前普通文本遍历不贡献内容；extra 仍依序拼接 |

上述 score/nbt 行对应未执行世界 resolve 的 Component；不能用此结果代替游戏世界取值。separator、Style、click、hover 不参与普通文本遍历，但其 CODEC 仍参与解码。受控抛错 keybind 放在 hover 或 separator 中时，普通文本展开不调用该 Supplier。

根列表必须非空；复制首项后追加其余项，保留首项样式和既有 siblings。extra:[] 解码失败，extra:null 在 JsonOps 字段读取时视为缺失。selector 的空 separator 失败；nbt 的宽松可选 separator 忽略坏值。无效 selector 名称可保留原文；nbt 路径 "[" 实测在解码构造阶段抛 StringIndexOutOfBoundsException，不能把所有路径解析异常归入可吞掉的语法错误。

参数组件仅在纯 literal、Style 为规范化 EMPTY、没有 sibling 时折叠为 String。显式 bold:false 保留 Component；空 sibling 也阻止折叠。普通 root 的无关 null 字段可被忽略，但放入 with 参数容器后会先走整个容器 JAVA 转换。

with:[null] 在 JAVA 的 Dynamic 入口将 null 换成 sourceOps.empty，随后记录 Component 数据错误。with:[[null]]、映射内部 null 及嵌套 null 则在递归 Java 转换中抛 NullPointerException；隐藏字段仍可能触发。无法表示的巨大十进制指数在标量、映射、列表或 FLAT 参数中抛 NumberFormatException。不能用组件字段准入跳过这些前置转换。

JSON、SNBT 和匿名 NBT 的盒装数值来源分别保留：NBT Byte(1) 展开为 "1"；SNBT 与 wire 加载的 Float/Double 负零归一为正零，文本为 "0.0"。显式构造的 Java 负零保留原位，文本为 "-0.0"。非有限值的 JSON 编码保存在 encodedText 中，避免将其作为参考文件自身的非法 JSON 数值。NaN 的 raw bits 属于官方对象的观察记录；领域值继续使用项目既有 NaN 语义契约，不将 payload 位保存作为准入、相等或往返要求。

direct.null、direct.list、direct.map 展开来自真实 Java 对象的字符串方法；三个值在 ARG_CODEC 编码时均为数据错误。这些对照只证明构造器与 ARG_CODEC 的边界，不扩充持久化 CODEC 的参数准入，也不要求运行时增加任意容器打印器。

## 模板、语言与缓存

支持 %s、%N$s 和 %%。显式序号不推进隐式参数游标；%2$s/%s/%1$s/%s/%% 对 a、b 得 b/a/a/b/%。越界、0 序号、序号溢出、不支持的格式、尾部百分号均回退整个原模板。%0$s 与 %00$s 实测保留原文。

模板分解阶段只捕获 TranslatableFormatException；格式错误可能在访问子组件前使整个模板回退。有效模板中子 keybind Supplier 的硬异常继续传播。%s %q 加抛错子参数保持模板原文且不访问 resolver，%s 的同一子参数则抛异常。

Language 中已知 key 优先于 fallback；未知 key 使用 fallback，再退到原 key。官方语言加载将匹配的 %d/%f、宽度和精度形式转为 %s；fallback 不经过该归一。归一对 %%d 等文本的实际替换和失败类型均在固定向量中。

TranslatableContents 依 Language 对象身份缓存分解结果：修改同一语言映射不更新已分解文本，注入新 Language 对象后更新。KeybindContents 首次缓存 Supplier，后续调用该 Supplier：修改旧映射可改变其结果，替换 resolver 不替换已有 Supplier，新组件使用新 resolver。三场景分别记录步骤和累计 factory/supplier 调用次数。

FLAT 本批显式选择 32767 上限，长度按外层原始 JSON 文本的 UTF-16 String.length 计算，包含引号。32767 与 32768 单元及补充字符对照实际覆盖该边界；官方默认 FLAT_CODEC 的上限另为 Integer.MAX_VALUE。内部只将 JsonParseException 转为 DataResult，NumberFormatException 等硬异常继续抛出。

## legacy hover 对接

legacy show_item / show_entity 都先把 value 解码为 Component，再取 getString 的展开文本交给完整 SNBT Compound 解析。[既有 SNBT 与 legacy 依据](component-snbt-java-1.21.1.md#错误位置与-legacy-hover)记录以下字节码边界；本批 280 项中的 hover 对照使用现代 contents，legacy 链路未作为本批动态向量。

| legacy 分支 | 文本之后的处理与异常边界 |
| --- | --- |
| show_item | 保留 registry provider 的 NbtOps → FULL ItemStack.CODEC；xf$c.a(wz,akp) 0–48，仅 49–59 捕获 CommandSyntaxException。CODEC 数据错误经 DataResult 传递，其他构造/展开异常继续抛出 |
| show_entity | SNBT → name 的完整 Gson/Component 解析、type 的注册表读取、UUID.fromString；xf$b.a(wz,akp) 0–97，98–108 捕获 Java Exception 转 DataResult |

entity 的 legacy name 不能套用现代 name 的宽松可选规则；该 catch 不覆盖 Java Error。工程预算、来源和失效上下文按[分支控制契约](../../docs/design/component-codec-control.md)传播，不能因 legacy alternative 而改成普通输入失败。

## 字节码与许可

来源清单中的固定 mappings 对应：xb=ComponentSerialization、wz=Component、yk=TranslatableContents、yd=KeybindContents、ye=KeybindResolver、tw=Language、xw=Style、uo=NbtIo、up=NbtOps。

| 方法 | offset | 核对语义 |
| --- | --- | --- |
| wz.getString / wz.d | 0–4 / 0–53 | 文本入口 / literal 折叠 |
| wz.a(xe$a) / xe.getString | 0–81 / 0–25 | 内容与 siblings 遍历 |
| yk.e | 0–17；18–48；49–89 | Language 身份、模板选择、仅格式异常回退 |
| yk.a(String,Consumer) | 8–258 | 占位与模板解析 |
| yk.a(int) | 0–22；30–61 | 负索引/上界校验，Component 与标量文本 |
| yd.c | 0–25；26–38 | Supplier 首用缓存与每次取值 |
| tw.a(InputStream,BiConsumer) / tw.<clinit> | 53–102 / 16–22 | 语言标量读取与数值格式归一正则 |
| xw.create / xw.isEmpty | 95–109 / 0–12 | EMPTY 规范化与身份判断 |
| xb.flatCodec / xb$1 decode | 0–14 / 0–32→33 | 长度 CODEC 与 JsonParseException 转 DataResult |

许可原文见来源清单的 notices：mappings 头部、DataFixerUpper LICENSE、Gson LICENSE、Commons Lang LICENSE/NOTICE。官方 JAR 与完整 mappings 由复跑者按固定来源提供；归档包含原创探针、固定行为输入及结果。[正式文本对照](../../tests/component-text.test.js)使用 258 项解码输入及缓存步骤，范围、默认资源夹具和其余接入条件见[文本上下文](../../docs/design/component-text-context.md)。源码、研究库许可与项目根许可分别适用。本文及参考为协议实现对照；实机动作、MCP 玩家返回和阶段验收依相应工程契约执行。
