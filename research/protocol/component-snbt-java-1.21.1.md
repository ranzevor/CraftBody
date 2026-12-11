# Java 1.21.1 SNBT 与 legacy hover 依据

[官方探针](probes/SnbtProbe.java)以反射调用 client 1.21.1 的 TagParser 和 Brigadier 1.3.10。[固定输入](reference/snbt-java-1.21.1-inputs.json)与[实际结果](reference/snbt-java-1.21.1-results.jsonl)共 174 项：116 项成功、58 项官方 CommandSyntaxException。legacy hover 的调用链另按字节码核验；完整 Component、ItemStack 和注册表语义见[对应 CODEC 依据](component-java-1.21.1.md)。

## 固定输入与复跑

client、mappings 的来源 URL 和摘要，以及 30 项研究库的来源 URL、大小和摘要固定在[输入清单](reference/snbt-java-1.21.1-sources.json)。使用本地官方输入运行[复跑入口](../../tools/replay-snbt-reference.mjs)：

```text
node tools/replay-snbt-reference.mjs --javac <编译器路径> --java <Java21路径> --client <client-1.21.1.jar路径> --mappings <client-mappings.txt路径> --libraries <研究库目录>
```

入口先核对探针、向量、结果、来源清单、client、mappings 和各 JAR 摘要，只将清单内库加入 classpath，再以 Java 21 逐项对照结果。编译产物写入系统临时目录下的 `craftbody-reference/snbt-reference-replay`。实际核验平台为 Windows；项目运行依赖仍由[依赖准入](../../docs/migration/protocol-admission.md)单独决定。

| 归档文本（LF） | SHA-256 |
| --- | --- |
| SnbtProbe.java | 6b43a755d1591c7723bdfe7221773a57c2a2e82be417d65724c9a1ac768f1292 |
| snbt-java-1.21.1-inputs.json | 3681bfc08d06f1e19340c61eb8f430de134bbdef26cfd2503903f97efcfdf797 |
| snbt-java-1.21.1-results.jsonl | 70b87166a5e99a940a30c1e090a59c5ca2d5a02a922072626b56513ce54d17cb |
| snbt-java-1.21.1-sources.json | 33395b90845bf81c38a35090f385cd43136c1d84cb343e178955a6974ece20a2 |

## 入口与词法

| 官方入口 | 行为 |
| --- | --- |
| TagParser.parseTag / uz.a(String) | 完整 Compound 根，跳过尾部 Java 空白后要求全部消费 |
| TagParser.readValue / uz.d() | 任意 Tag 前缀，保留后续字符 |
| StringReader.readString | 从当前游标读引号或非引号字符串，本方法不先跳空白 |

非引号字符串只接受 ASCII 字母、数字、下划线、点、加号和 U+002D。冒号、斜杠及中文需要引号。单引号和双引号均合法，引号内可含实际换行与补充字符；反斜杠只允许转义当前开引号或反斜杠。JSON 式 n、t、u、斜杠转义及转义另一种引号均拒绝。

结构位置使用 Character.isWhitespace(char)：包含 U+001C–U+001F，排除 U+0085、U+00A0、U+180E、U+2007、U+202F、U+FEFF。固定向量实际覆盖 31 个候选字符，JavaScript 的空白正则不能直接替代。

Compound 拒绝空键，重复键最后值覆盖并允许改变类型。普通列表要求相同外层 TagType；空列表元素类型为 End，两个子列表自身可有不同元素类型。typed 数组只识别紧贴左括号的 B;、I;、L;，大小写敏感；元素分别严格为 Byte、Int、Long，[B;true,false] 合法。三类容器均接受单个尾逗号，连续逗号或缺少逗号拒绝。

官方 TagParser 没有显式递归计数；512、513、1024 层 Compound 实测成功。项目的[共享预算](../../docs/design/component-decode-budget.md)另限制领域深度 512。

## 数值识别与直接舍入

识别顺序为 Float、Byte、Long、Short、Int、带后缀 Double、无后缀 Double、大小写不敏感 Boolean，最后为 String。匹配后 NumberFormatException 直接回 String，不继续尝试其他数值类型。

整数数值部分允许正负号，除单独零外拒绝前导零。128b、32768s、2147483648、9223372036854775808L 均是 StringTag。Float/Double 允许前导零。无后缀 Double 要求小数点：1e3 是 String，1.e3 是 Double，1e3f/d 分别是 Float/Double。词法不直接接受 NaN/Infinity，指数溢出可产生 Infinity。

Float.parseFloat 直接从十进制舍入到 binary32；先转 JS Number 再 Math.fround 会产生二次舍入。例如精确半值 1.000000059604644775390625f 得 3f800000；其后加极小正数的固定向量得 3f800001，负向对应 bf800001。探针记录原始 IEEE 位和精确 doubleValue，未用最短十进制文本代替数值。

FloatTag.valueOf 与 DoubleTag.valueOf 将等于零的输入合并为正零；-0f、-0d 和负数下溢均实测为全零位。true/false 为 Byte 1/0，引号内数字和布尔仍为 String。

## 错误位置与 legacy hover

实际语法错误保留 UTF-16 cursor、异常类、rawMessage 和 errorType。mixed 列表/数组回到失败元素起点，invalid marker 回到标记起点，非法转义回退一单元，未闭合引号停在尾部。补充字符之后的尾部与非法转义错误分别实测 cursor 8 和 4。英文 rawMessage 属于官方探针输出，玩家提示由项目契约生成。

Item/Entity legacy 均先对解码后的 Component 调用 getString，再将完整展开文本交给 parseTag；内容与所有 sibling 依序拼接，样式不进入文本。翻译和键绑定展开依[JSON 与文本依据](component-json-java-1.21.1.md)使用对应 Language/resolver。

Item legacy 使用保留当前 registry provider 的 NbtOps 执行 FULL ItemStack.CODEC，不自行读取旧 id/Count/tag。它只捕获 CommandSyntaxException；CODEC 数据错误经 DataResult 传递，一般构造异常继续抛出。

Entity legacy 用 CompoundTag.getString 读取 name/type/id。name 经 Gson 后在相同 registry provider 的 JsonOps 解码完整 Component；type 经 ResourceLocation 与实体注册表读取；id 经 UUID.fromString。该入口捕获 Java Exception 转成 DataResult。name 在此处走必需的实际解析，不能套用现代 EntityTooltipInfo 的宽松可选规则。项目预算、来源与失效上下文错误继续按[分支控制契约](../../docs/design/component-codec-control.md)传播。

上述 legacy 调用链为静态字节码依据；本探针实际执行范围为 TagParser 与 StringReader。

## 字节码定位

下表 offset 为各方法内 JVM 字节码偏移。固定 mappings 对应 uz=TagParser、ue=FloatTag、uc=DoubleTag、wz=Component、xe=FormattedText、xf$b=EntityTooltipInfo、xf$c=ItemStackInfo。

| 类与方法 | offset | 语义 |
| --- | --- | --- |
| uz.a(String)、uz.a() | 0–18；0–34 | 完整 Compound 入口与尾部检查 |
| uz.c() | 0–78 | 引号、非引号及空值 |
| uz.b(String) | Float 0–30；Byte 31–61；Long 62–92；Short 93–123；Int 124–144；Double 145–196；Boolean 197–222；String 227–231 | 类型推断与统一 NumberFormatException 回退 |
| uz.<clinit> | 93–159 | 数值正则 |
| uz.d()、uz.e() | 0–62；0–47 | 任意 Tag、typed 数组分派 |
| uz.f()、uz.g()、uz.h() | 0–139；0–175；0–152 | Compound、列表与三类数组 |
| uz.a(va,va)、uz.i() | 0–194；0–46 | 数组精确类型与逗号 |
| StringReader.isAllowedInUnquotedString、skipWhitespace | 0–65；0–24 | ASCII 词法与 Java 空白 |
| StringReader.readStringUntil | 0–125 | 引号、转义和游标回退 |
| ue.a(float)、uc.a(double) | 0–18 | 正负零合并 |
| wz.getString、wz.a(xe$a) | 0–4；0–81 | 内容与 sibling 顺序 |
| xe.getString、xe.a(StringBuilder,String) | 0–25；0–9 | 无样式文本拼接 |
| xf$c.a(wz,akp) | 0–48；49–59 catch | Item legacy |
| xf$b.a(wz,akp) | 0–97；98–108 catch | Entity legacy |

官方 JAR、mappings 与研究库按各自发行许可用于本地核验。归档包含原创探针和行为记录；库文件由复跑者按固定来源提供。
