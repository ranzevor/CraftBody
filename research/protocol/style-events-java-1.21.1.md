# Java 1.21.1 TextColor 与 ClickEvent CODEC 参考

本参考直接调用官方 TextColor、ClickEvent CODEC，并记录 Style 中叶字段的实际领域值。颜色名称和 RGB、点击动作和原始字符串、可空样式字段与规范写出分别保留，用于完整领域值回归。

## 来源与固定输入

- [原创探针](probes/StyleEventsProbe.java)
- [固定输入](reference/style-events-java-1.21.1-inputs.json)
- [官方结果](reference/style-events-java-1.21.1-results.jsonl)
- [来源、身份、目录与许可](reference/style-events-java-1.21.1-sources.json)
- [独立复跑器](../../tools/replay-style-events-java-1.21.1.mjs)

398 项包括 TextColor 165 项、ClickEvent 107 项、Style 叶集成 126 项；输入为 JSON 191 项、SNBT 166 项、匿名 wire NBT 30 项、直接官方构造 11 项。实际 CODEC 解码 170 项成功、217 项 DataResult 错误；直接构造 11 项成功。45 项错误含真实 partialDomain，解析与观测均无硬异常。直接构造 OPEN_FILE 的一项写出失败，其余成功构造值均在 JsonOps、NbtOps 写出成功。

官方 client.jar、client mappings、30 个研究 JAR 与 5 份已有许可原文固定字节身份。运行时为 Eclipse Adoptium Java 21.0.12.1+1-LTS，50 个核心类固定 major65、字节数和 SHA-256；其中 Integer、Character、CharacterData00/Latin1、StringLatin1/UTF16 对应十六进制、Unicode 与字符串处理。官方目录固定 16 个命名颜色和 6 个点击动作的实际名称及 allowedFromServer。

```text
node tools/replay-style-events-java-1.21.1.mjs --client <client-1.21.1.jar> --mappings <client-mappings.txt> --libraries <研究库目录> --java <Java21路径> --javac <编译器路径>
```

复跑先验证四项独立固定摘要、实际来源与 classpath，清除 Java 环境注入变量，重新编译探针并核验核心类及目录；随后比较 398 行完整对象和规范 LF 字节，逐项检查 UTF-16 单元。产物位于系统临时目录下的 `craftbody-reference/style-events-java-1.21.1-replay/`。

| 固定文件 | SHA-256 |
| --- | --- |
| StyleEventsProbe.java | 71178dd0dcf60f6a2102e583aec70fc1e7b313bf1e7f1d816800d6947187ece4 |
| style-events-java-1.21.1-inputs.json | aa1771ac4d40397f4af2127d5efdfcf64df38c9e7953103db036509f3a85b379 |
| style-events-java-1.21.1-results.jsonl | ebc316afb6f2754b636bcd3e886ab66279e3079f69cc8a7d9ff8ebccced6728a |
| style-events-java-1.21.1-sources.json | 144821c3d1df205183a8f800d5fd386c8dc5c0b02b918eca65e7e94f4eddf4fd |

## 入口与观测字段

| 官方映射 | 入口与数据 |
| --- | --- |
| xy TextColor | a=CODEC；a(String)=parseColor；a(int)=fromRgb；e=rgb、f=name；a()=getValue、b()=serialize、私有 c()=formatValue |
| wx ClickEvent | a=CODEC；构造(wx$a,String)；a()=getAction、b()=getValue |
| wx$a Action | g=UNSAFE MapCodec、h=过滤 MapCodec；a()=isAllowedFromServer、c()=serializedName |
| xw Style | c=color、d=bold、e=italic、f=underlined、g=strikethrough、h=obfuscated、i=clickEvent、j=hoverEvent、k=insertion、l=font |
| xw$b Serializer | b=CODEC、a=MAP_CODEC |

JSON 输入使用 JsonParser.parseString 和 JsonOps.INSTANCE。SNBT 沿用官方 uz.d() readValue，随后跳过空白并要求消费完输入；wire 沿用 uo.b(DataInput,uk.a()) 读取匿名 NBT，并检查剩余字节。两种 NBT 输入均使用 up.a NbtOps。

成功输出 domain 保存真实对象字段。DataResult 错误保留原始消息、hasPartial 与实际 partialDomain；partial 仍是错误结果，不能当作成功。encodeJson 和 encodeNbt 分别调用同一官方 CODEC 的 encodeStart，记录成功或错误、规范文本及实际 JSON/Tag 输出。

NBT 输入和写出采用迭代 BFS 快照，保留 Tag 类型、数字宽度、原始 float/double 位、数组、List elementType 与子项引用。Compound 名称仅在观测时按 Java String.compareTo 排序。所有字符串保留原文和 UTF-16 units；代理单元在外层 JSONL 中转义，孤立代理和 NUL 不替换为问号。

## TextColor 语义

叶 CODEC 要求字符串，不将 JSON Number/Boolean 或任何 NBT 数值宽度强制转换为字符串。命名颜色严格查找 16 个颜色名；大小写和空白不归一。reset、bold、italic 等格式名不是颜色。

以 # 开头的分支先对其后字符串执行 Java Integer.parseInt(value,16)，解析为 signed32，再检查颜色范围 0..0xFFFFFF。不能以六位 ASCII 正则、无符号 32 位或默认掩码替代此顺序。Java char 的 Unicode 十六进制数字有效，补充字符组成的数字仍按 UTF-16 char 读取。

| 输入字符串 | 官方结果 |
| --- | --- |
| #f、#fff | 成功，规范 #00000F、#000FFF |
| #ABCDEF、#abcdef | 成功，name=null、rgb=11259375，规范 #ABCDEF |
| #000000000000000000001、#+1 | 成功，规范 #000001 |
| #7fffffff、#12345678、#-1、#-80000000 | signed32 可解析，颜色范围错误 |
| #80000000、#ffffffff、#100000000 | signed32 解析错误 |
| #１２３ＡＢＣ、#١٢٣ | 成功，规范 #123ABC、#000123 |
| #𝟙、#ff_ff、#0x1 | 解析错误 |

命名颜色保留实际 name，serialize 返回颜色名；同 RGB 的十六进制输入 name=null，serialize 返回 # 加大写六位十六进制，二者不能仅按 RGB 合并为同一个领域值。探针另保存 formatValue，命名 red 的格式值为 #FF5555，但 canonical CODEC 写出仍为 red。

直接 fromRgb(int) 构造将值掩码为 24 位；fromRgb(-1) 得 0xFFFFFF，fromRgb(Integer.MIN_VALUE) 得零。这是 direct 构造语义，不能用于放宽 CODEC 的范围检查。

## ClickEvent 语义

CODEC 读取对象中的 action 与 value。两者都要求字符串；缺失、null、数字、Boolean、数组及对象分别保留官方数据错误。未知字段不改变事件，构造保留 action 的枚举与序列化名称，以及 value 的完整 UTF-16 字符串。

| 枚举 | 名称 | allowedFromServer |
| --- | --- | --- |
| OPEN_URL | open_url | true |
| OPEN_FILE | open_file | false |
| RUN_COMMAND | run_command | true |
| SUGGEST_COMMAND | suggest_command | true |
| CHANGE_PAGE | change_page | true |
| COPY_TO_CLIPBOARD | copy_to_clipboard | true |

ClickEvent 使用过滤后的 Action CODEC。open_file 解码失败；直接构造 OPEN_FILE 虽可生成对象，JsonOps 和 NbtOps 的 encodeStart 也均拒绝。大写动作名、前后空白和未知动作不归一。

value 为空字符串有效；CODEC 不验证 URL scheme、命令内容或页码范围，也不执行点击。change_page 的 value 仍是原始字符串，不能转换为整数；所有数字宽度的 NBT value 均拒绝。孤立代理、emoji、NUL 和换行原样保留。

字段错误按官方 RecordCodecBuilder 的实际组合顺序保留。空对象的消息顺序为 value 后 action；不能凭 JSON 字段次序重新排列错误。未知字段包含对象、Boolean 或 null 时仍按官方结果处理，不增设拒绝未知字段的规则。

## 必要 Style 集成

现有 ComponentTextProbe 的 280 项参考保存文本展开、折叠、兄弟数量、翻译参数及 JSON 写出；inspect 未抽取 Style。该参考中的颜色主要为 red/#123456，点击事件为 run_command，不能单独验收完整的颜色名称/RGB 与点击事件领域值。

本探针直接读取 Style 的十个 raw 字段，并保存 EMPTY 身份、isEmpty、有效 flags 与有效 font。原始 null 与 false、原始 font 缺失与显式 minecraft:default 分开表达；getter 的默认值不能覆盖原始字段。hoverEvent 在本集成中为 null，非空 hover 内容需要对应参考与实现验收。

空 {} 与全部可选字段为 JSON null 的对象构造 Style.EMPTY。false 保持为 raw false，样式非 EMPTY；JSON null 可选字段按缺失处理。可选字段值不合法产生 DataResult 错误，实际 partialStyle 会保留能构造的其余字段。

JSON Boolean CODEC 拒绝数值 0、1、-1、2。NbtOps Boolean 接受六种数值 Tag，参考中的值 1 均为 true；Byte -1、2 为 true，Byte/Short 零为 false。输入数值的具体宽度仍保留在 Tag 快照，写出 Boolean 规范为 ByteTag。不得用 JSON 的严格 Boolean 规则覆盖 NbtOps，也不能把所有 NBT 数值当成字符串。

font 使用 ResourceLocation 领域值，insertion 保存原字符串。颜色和点击叶错误通过可选 Style 字段继续保留数据错误与 partial，不能静默删除后返回成功。完整 Style 的继承、格式应用及非空 hover 内容仍需各自实现与验收。

本探针仅执行官方初始化、CODEC、对象构造和规范写出，游戏服务器未启动。原版类名、反射字段和详细 DataResult 消息属于工程参考；玩家反馈由玩家操作契约生成。
