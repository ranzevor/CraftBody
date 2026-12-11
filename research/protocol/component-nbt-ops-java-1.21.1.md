# Java 1.21.1 Component NbtOps 读取依据

本文用于核对[读取端口](../../src/adapters/minecraft/componentNbtOps.js)的类型、数值与列表语义。固定目标为 Java 1.21.1 / 协议 767 / DataVersion 3955；输入来源及下载摘要见[官方输入](registry-java-1.21.1.md#固定输入)。

## 固定输入与复核

本批实际核对以下大小和 SHA-256：

| 输入 | 路径 | 字节数 | SHA-256 |
| --- | --- | ---: | --- |
| 客户端 | `var/tmp/registry-java-1.21.1/client-1.21.1.jar` | 26836906 | `499f6897d1837516680f3114072d8106e11c9adcd933fe5cf051b551089b0c99` |
| 客户端 mappings | `var/tmp/registry-java-1.21.1/client-mappings.txt` | 9598610 | `140c47931cccc8fc9e4c22d7603e2d714d1a953a146f51ea7397d95c955536ec` |
| 官方 bundle 内 DFU 8.0.16 | `var/tmp/nbt-java-1.21.1/META-INF/libraries/com/mojang/datafixerupper/8.0.16/datafixerupper-8.0.16.jar` | 724313 | `ffc138bc2596c291781b0d5e211ccac51f0f2345f27fc2742f335cedf7e2870d` |

静态复核从 mappings 定位类名，使用如下入口；Windows 工程终端须保持含 $ 的类名不被变量展开。

```sh
javap -classpath var/tmp/registry-java-1.21.1/client-1.21.1.jar -c -p up 'up$1' tz ut ug uj ue uc 'ue$1' 'uc$1'
javap -classpath var/tmp/nbt-java-1.21.1/META-INF/libraries/com/mojang/datafixerupper/8.0.16/datafixerupper-8.0.16.jar -c -p com.mojang.serialization.DynamicOps 'com.mojang.serialization.Codec$9'
```

引号以使用的终端语法为准；偏移为方法内字节码位置，源码行来自固定 mappings。

## 类型与名称

NbtOps 对应 `up`：

| 方法 | mappings 行 | 字节码依据 |
| --- | --- | --- |
| getNumberValue / a(Tag) | 60–63 | 偏移 0–19 只接受 NumericTag，13 调用 getAsNumber；其余 error |
| getStringValue / b(Tag) | 108–111 | 偏移 0–19 只接受 StringTag；其余 error |
| getMap / e(Tag) | 220–245 | 偏移 0–24 只接受 CompoundTag 并创建 up$1 |
| MapLike.get(String) / up$1.a(String) | 对应内部类 | 偏移 0–8 调用 CompoundTag.get，缺失返回 null |
| tryUnwrap / a(CompoundTag) | 258–264 | 偏移 0–22 仅 size=1 且空名称存在时返回其 Tag |
| getStream / f(Tag) | 269–279 | List 元素类型 10 才逐项 tryUnwrap；其他 List 与数值 CollectionTag 正常展开 |
| getList / g(Tag) | 284–298 | 偏移 0–45 分开 Compound List 与其他 List，46–72 接受 CollectionTag |

数值数组属于 CollectionTag。列表包装是领域读取视图，不改写 wire NBT 的 List 载荷；空类型列表不在读取层要求非空。MapLike 不按某个内容族的字段集合拒绝未知字段。

## Number、Boolean 与加载后的零

六类 NumericTag 的 getAsNumber 均在偏移 0–7 返回对应 boxed Number：

| Tag | 混淆名 | boxed 类型 |
| --- | --- | --- |
| ByteTag | tz | Byte |
| ShortTag | ut | Short |
| IntTag | ug | Integer |
| LongTag | uj | Long |
| FloatTag | ue | Float |
| DoubleTag | uc | Double |

DFU DynamicOps.getBooleanValue 偏移 2 调用 getNumberValue，12 执行 map；lambda$getBooleanValue$0 偏移 1 调用 Number.byteValue，4 判断是否为零。Codec$9.read 偏移 2 直接调用该方法。布尔语义不是 Number 非零，也不是 NumericTag.getAsByte 的另一条 NBT 访问路径。

FloatTag/DoubleTag 的加载器 ue$1/uc$1.a(DataInput,NbtAccounter) 在偏移 5 调用 valueOf。ue.a(float)/uc.a(double) 的偏移 0–9 将与零相等的值返回 ZERO，ZERO 为正零；非零分支在偏移 10–18 新建。网络浮点 −0 因此在 raw 快照中保留，但加载后的 Number 解释为 +0。Double 非零负值向 f32 转换后产生的 −0 不触发源 Tag 的零缓存。

Long.floatValue 使用直接 l2f；先 Number(BigInt) 再 Math.fround 会产生二次舍入。固定反例 `(1L<<62)+(1L<<38)+1` 应得到 `2^62+2^39`；经 double 中间值会得到 `2^62`。

## 可复跑的独立参考

[ComponentNumberProbe.java](probes/ComponentNumberProbe.java)仅调用 Java boxed Number；输入浮点先按已核实 Tag 加载工厂处理源零，原始输入位型仍写入案例。探针在 OpenJDK 17 build 17+35-2724 实际编译运行；官方 1.21.1 类路径通过静态字节码核对。该探针没有启动 Minecraft 服务端。

```sh
javac -d var/tmp/component-number-reference research/protocol/probes/ComponentNumberProbe.java
java -cp var/tmp/component-number-reference ComponentNumberProbe
node --test tests/component-nbt-ops.test.js tests/component-nbt-number-reference.test.js
```

固定[参考值](../../tests/fixtures/component-nbt-number-values.json)含 308 组：byte 7、short 19、int 30、long 122、float 58、double 72。每组保留六种 Number 转换和 Boolean；浮点结果以规范 NaN 位型及正负零位型比较。覆盖截位、NaN、Infinity、下溢、int/long 夹取、f32 半值取偶及确定种子的采样。fixture 的 sourceSha256 与探针源码由[根回归](../../tests/component-nbt-number-reference.test.js)核对。

完整 ComponentSerialization、Style、click/hover、ItemStack 注册与组件补丁，以及跨包 metadata 持有预算分别进入对应领域准入。本批提供 NbtOps 读取基础，不能将任意已冻结 NBT 当作已准入 Component。
