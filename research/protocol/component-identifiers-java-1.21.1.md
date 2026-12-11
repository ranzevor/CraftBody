# Java 1.21.1 Component 标识依据

本批核对 ResourceLocation.CODEC、UUIDUtil.LENIENT_CODEC 与 Java 十六进制整数；实现契约见[标识读取](../../docs/design/component-identifiers.md)。

## 固定输入

客户端及 mappings 使用[已核验官方输入](component-nbt-ops-java-1.21.1.md#固定输入与复核)：客户端 SHA-256 为 `499f6897d1837516680f3114072d8106e11c9adcd933fe5cf051b551089b0c99`，mappings 为 `140c47931cccc8fc9e4c22d7603e2d714d1a953a146f51ea7397d95c955536ec`。DFU 为同一固定 8.0.16 制品。

Java 探针使用现有 Temurin 21.0.12.1+1-LTS Windows x64 JRE 实际运行。本批再次核对归档 `var/test-environment/downloads/OpenJDK21U-jre_x64_windows_hotspot_21.0.12.1_1.zip` 的大小 48999141 与 SHA-256 `d35f31e712f0fcf6ac5a093edc90204fbff22f720ba3950bd09d331d5e621636`；实际 java -version 报告 21.0.12.1。运行路径及来源见[Java21输入](mutf8-java-21.md#验证对象)。

## 官方 ResourceLocation

ResourceLocation 对应客户端 akr。CODEC 的静态初始化偏移 16–39 为 STRING.comapFlatMap(read,toString)，没有 32767 长度检查。BootstrapMethods 指向 akr.d(String)；d 调用 parse，a(String,char) 偏移 0–46 按首个冒号拆分并补 minecraft。字符检查 i/j(String) 偏移 0–30 逐字符验证，空 path 合法。

[公共词法入口](../../src/contracts/resource-location.js)复用相同字符规则；网络 raw/canonical 两入口保留原长度、返回及错误契约。693 组输入与修改前 Git 实现的差分核验一致，另外明确覆盖各类换行终止符拒绝。词法成功不能替代注册表中的存在性判定。

## 官方 UUID 的输入与位次

UUIDUtil 对应 kg：

- 静态初始化偏移 117–126：f 使用 withAlternative(a,d)，先 INT_STREAM，再 STRING。
- a(IntStream) 偏移 0–15：要求固定四项，然后映射为 UUID。
- a(int[]) 偏移 0–39：首两项组装 mostSignificantBits，后两项组装 leastSignificantBits；高项先 signed32 转 long 再移 32 位，低项遮罩 0xffffffff。
- NbtOps.i(Tag) 偏移 0–22 直接读取 IntArray；其余转 DFU getIntStream。
- DynamicOps.getIntStream 偏移 0–19 使用 getStream；lambda$getIntStream$19 先检查所有元素 getNumberValue.isSuccess；lambda$getIntStream$17 偏移 15 调用 Number.intValue。

因此 ByteArray、LongArray、数值 List 和按一次空名称规则展开的 Compound List 均可进入数值流。非数值元素、错误长度或非法字符串导致 CODEC 失败；NbtOps 的结构、来源和硬预算错误另行传播。

## Java21 字符串与整数

使用安装的 javap 工具通过 `--system` 读取指定 Java21 系统映像；字节码来自上述运行时，而不是默认 Java17 的 java.base：

```powershell
$uuidJavaHome = 'var/test-environment/runtime/temurin-21.0.12.1+1/jdk-21.0.12.1+1-jre'
javap --system $uuidJavaHome -c -p java.util.UUID java.lang.Long java.lang.Integer
javap -classpath var/tmp/registry-java-1.21.1/client-1.21.1.jar -c -p kg up akr
```

UUID.fromString1 偏移 0–20 要求长度不超过 36，21–110 检查四个分隔符，111–220 分别调用 Long.parseLong(radix16) 并遮罩最终组宽，223–234 构造 UUID。标准格式的快速分支与此结果相同；非标准长度、正号和 Unicode 数字走一般解析。

Long.parseLong(CharSequence,begin,end,radix) 的偏移 124–178 检查首位 ASCII 正负号，209–284 按 Character.digit(char,radix) 读取并核对 signed64 溢出。整数数字不能只使用 ASCII 正则或 JS Number；UUID 组也不能先按最终位宽拒绝所有较长输入。

## 独立探针

[ComponentUuidProbe.java](probes/ComponentUuidProbe.java)由现有 javac 编译，再使用指定 Java21 运行时调用 UUID.fromString 与 Character.digit。探针生成[固定参考](../../tests/fixtures/component-uuid-reference.json)：96 个 UUID 字符串案例，其中 22 个接受；全部 BMP 的 digit16 压缩为 41 段，共 394 个有效 UTF-16 单元。案例包含长短组、溢出/截位、正号、前导零、Unicode 字母与数字、代理单元、NUL、空白和确定种子的采样。

```powershell
javac -d var/tmp/component-uuid-reference research/protocol/probes/ComponentUuidProbe.java
$uuidJava21 = 'var/test-environment/runtime/temurin-21.0.12.1+1/jdk-21.0.12.1+1-jre/bin/java.exe'
& $uuidJava21 -cp var/tmp/component-uuid-reference ComponentUuidProbe
node --test tests/component-uuid.test.js tests/resource-location.test.js
```

[根回归](../../tests/component-uuid.test.js)核对探针源码 SHA-256、96 组 UUID 的实际结果以及全部 65536 个 UTF-16 单元，并单独核验 NBT 数值位次、一次列表解包、失败恢复和硬错误传播。探针仅执行 Java 公共 API，没有启动 Minecraft 服务端。完整 Component 与 ItemStack 的领域准入由[对应证据](component-java-1.21.1.md)继续核验。
