# Java 1.21.1 读取契约与候选 VarLong 保真

Java 1.21.1 的布尔值和可选字段存在标记按字节是否为零判定；实体元数据的 `long` 使用有符号 64 位 VarLong。下面的固定制品、方法字节码和公开入口探针用于复核这两个契约。

## 固定来源

目标为 Java 1.21.1、协议 767、数据版本 3955。候选为 `minecraft-protocol@1.68.0` 与 `minecraft-data@3.117.0`，研究环境为 Node 22.15.0、npm 10.9.2。

| 制品 | 字节数 | 核对摘要 |
| --- | ---: | --- |
| [官方服务器包](https://piston-data.mojang.com/v1/objects/59353fb40c36d304f2035d51e7d6e6baa98dc05c/server.jar) | 51627615 | SHA-1 `59353fb40c36d304f2035d51e7d6e6baa98dc05c` |
| [官方服务器映射](https://piston-data.mojang.com/v1/objects/03f8985492bda0afc0898465341eb0acef35f570/server.txt) | 7456063 | SHA-1 `03f8985492bda0afc0898465341eb0acef35f570` |
| 内嵌 `META-INF/versions/1.21.1/server-1.21.1.jar` | 17635929 | SHA-256 `c301de10f575027d13eac18c7f34409d60648cf56a35d566aa1f530ff617840a` |
| 内嵌 `META-INF/libraries/io/netty/netty-buffer/4.1.97.Final/netty-buffer-4.1.97.Final.jar` | 306590 | SHA-256 `a4393f5b395486cc74d0325c9b41311abb9513ba0fd7ef8cf46e9345c3bffbea` |

服务器包与映射的摘要及长度分别匹配官方版本元数据的 `downloads.server`、`downloads.server_mappings`。两个内嵌 JAR 的摘要分别匹配服务器包中的 `META-INF/versions.list`、`META-INF/libraries.list`，并与提取后的实际字节一致。

用 `javap -classpath <对应的内嵌 JAR> -c -p <类名>` 查看以下方法。官方映射用于将混淆名对应到契约名称。

## 布尔值与可选字段

Netty `io.netty.buffer.AbstractByteBuf.readBoolean()` 的字节码为：

```text
0:  aload_0
1:  invokevirtual readByte:()B
4:  ifeq 11
7:  iconst_1
8:  goto 12
11: iconst_0
12: ireturn
```

字节 `00` 返回 `false`；其他字节，包括 `02`、`ff`，返回 `true`。

官方 `net.minecraft.network.FriendlyByteBuf` 映射为 `vw`，相关入口如下。

| 官方方法 | 混淆方法与源行 | 字节码读取入口 |
| --- | --- | --- |
| `readBoolean()` | `vw.readBoolean()`，1167 | `getfield source:ByteBuf` → `ByteBuf.readBoolean()` → `ireturn` |
| `readOptional(StreamDecoder)` | `vw.b(yy)`，241–244 | 调用本类 `readBoolean()`；为真时解码并构造 `Optional.of`，否则 `Optional.empty` |
| `readNullable(StreamDecoder)` | `vw.c(yy)`，249 | 调用下面的静态 `readNullable` |
| `readNullable(ByteBuf, StreamDecoder)` | `vw.a(ByteBuf, yy)`，254–257 | 直接调用 `ByteBuf.readBoolean()`；为真时解码，否则返回 `null` |

两个可选入口的关键分支为：

```text
vw.b(yy):
  1: invokevirtual readBoolean:()Z
  4: ifeq 18
  9: invokeinterface yy.decode
 14: invokestatic Optional.of
 18: invokestatic Optional.empty

vw.a(ByteBuf, yy):
  1: invokevirtual ByteBuf.readBoolean:()Z
  4: ifeq 15
  9: invokeinterface yy.decode
 15: aconst_null
```

独立 wire 预检应使用非零即真的读取语义，同时核验存在分支的后续载荷长度。固定版本的真实示例 `play/toServer/flying` 包体 `1d02` 应完整消费两字节，得到 `onGround: true`。

## 实体元数据 VarLong

官方映射中 `EntityDataSerializers` 为 `ajy`，`LONG` 为字段 `c`；`ByteBufCodecs` 为 `yv`，`VAR_LONG` 为字段 `h`。`ajy` 的静态初始化在偏移 26 读取 `yv.h`，在偏移 32 将对应序列化器写入 `c`。`yv.h` 使用 `yv$26`，其解码方法为：

```text
public java.lang.Long a(io.netty.buffer.ByteBuf):
  0: aload_1
  1: invokestatic wr.a:(ByteBuf)J
  4: invokestatic Long.valueOf:(J)Long
  7: areturn
```

`net.minecraft.network.VarLong` 映射为 `wr`。其 `read(ByteBuf)` 为 `wr.a(ByteBuf)`，源行 25–41；字节码先将每字节的低七位 `i2l`，再 `lshl`、`lor` 累加，最终 `lreturn`。整条实体元数据 LONG 读取路径使用 Java `long`，没有 32 位中间结果。

固定候选的公开 `data.protocol.types.entityMetadataEntry` 把 `long` 分支声明为 `varlong`，但原始公开 parser 对以下两包均完整消费并返回错误的 32 位 Number：

| `play/toClient/entity_metadata` 包体 | 正确值 | 原始 parser 结果 | 消费字节 |
| --- | ---: | ---: | ---: |
| `580000028180808080808010ff` | `9007199254740993n` | `2097153` | 13 |
| `58000002ffffffffffffffefff01ff` | `-9007199254740993n` | `-1` | 15 |

包体依次包含包编号 `58`、实体编号 `00`、元数据键 `00`、类型编号 `02`、VarLong 载荷及终止字节 `ff`。消费长度正确不能证明值保真。入站适配须使用独立 64 位读取值恢复该字段；将错误的 Number 再转换为 BigInt 无法恢复已丢失的高位。出站适配须核对实际产物的字段值，候选无法正确编码时应明确拒绝。

在本研究目录中，用固定 Node 环境执行以下 ES Module 探针。它只导入两个候选的公开根入口，并直接解析包体：

```js
import assert from 'node:assert/strict';
import protocol from 'minecraft-protocol';
import minecraftData from 'minecraft-data';

const data = minecraftData('1.21.1');
assert.equal(data.version.version, 767);
assert.equal(data.version.dataVersion, 3955);
const fields = data.protocol.types.entityMetadataEntry[1];
assert.equal(fields.find(field => field.name === 'value').type[1].fields.long, 'varlong');

const parser = protocol.createDeserializer({
  state: 'play', isServer: false, version: '1.21.1', noErrorLogging: true
});
try {
  for (const [hex, expected64, observed32] of [
    ['580000028180808080808010ff', '9007199254740993', 2097153],
    ['58000002ffffffffffffffefff01ff', '-9007199254740993', -1]
  ]) {
    const body = Buffer.from(hex, 'hex');
    const parsed = parser.parsePacketBuffer(body);
    assert.equal(parsed.data.name, 'entity_metadata');
    assert.equal(parsed.metadata.size, body.length);
    assert.equal(parsed.data.params.metadata[0].type, 'long');
    const actual = parsed.data.params.metadata[0].value;
    assert.equal(typeof actual, 'number');
    assert.equal(actual, observed32);
    process.stdout.write(JSON.stringify({
      hex, expected64, actual, consumed: parsed.metadata.size
    }) + '\n');
  }
} finally {
  parser.destroy();
}
```
