# Java 1.21.1 匿名 NBT 读取与对象预算证据

本记录用于核对匿名 NBT 结构预检与固定候选的实际分配形式。Java 证据来自官方制品的静态字节码；候选证据通过公开包体编解码入口取得。

## 固定来源

| 制品 | 来源与完整性 |
| --- | --- |
| 版本元数据 | [官方 1.21.1 JSON](https://piston-meta.mojang.com/v1/packages/cedfc3b6dcbca34e2b478d498bf1d56a8fa2f404/1.21.1.json)，SHA-1 `cedfc3b6dcbca34e2b478d498bf1d56a8fa2f404` |
| 官方服务器 | [server.jar](https://piston-data.mojang.com/v1/objects/59353fb40c36d304f2035d51e7d6e6baa98dc05c/server.jar)，51627615 字节，SHA-1 `59353fb40c36d304f2035d51e7d6e6baa98dc05c`，实际 SHA-256 `e3bc55693e93cda0188f2e60aea28113fc647c5e85a15fa3d1b347349231b4bb` |
| 官方映射 | [server.txt](https://piston-data.mojang.com/v1/objects/03f8985492bda0afc0898465341eb0acef35f570/server.txt)，7456063 字节，SHA-1 `03f8985492bda0afc0898465341eb0acef35f570` |
| 内嵌主 JAR | 官方服务器的 `META-INF/versions/1.21.1/server-1.21.1.jar`；实际 SHA-256 `c301de10f575027d13eac18c7f34409d60648cf56a35d566aa1f530ff617840a`，与 `META-INF/versions.list` 相符 |
| Guava 容量校验 | 同一官方服务器的 `META-INF/libraries/com/google/guava/guava/32.1.2-jre/guava-32.1.2-jre.jar` |

服务器内嵌 `version.json` 固定协议 767、world_version 3955、Java 21 与 stable=true。制品及完整映射保存在被忽略的本机测试目录；本研究记录只保留来源、方法关系与核验结论。

## 实际网络读取入口

官方映射将 FriendlyByteBuf 映射为 `vw`、NbtIo 为 `uo`、TagType 为 `va`、ListTag 为 `uh`、CompoundTag 为 `ub`、NbtAccounter 为 `uk`。

`FriendlyByteBuf.readNbt(ByteBuf,NbtAccounter)` 的 `vw.a(ByteBuf,uk)` 创建 ByteBufInputStream，并在字节码偏移 9 调用 `uo.b(DataInput,uk)`。这是 `NbtIo.readAnyTag`：先读取一个根类型字节；00 返回 EndTag，其他类型直接调用 TagType.load，匿名根不读取名字。FriendlyByteBuf 将 EndTag 转成 null；必需 NBT 字段的领域条件另行核验。

## List 计数与元素类型

`ListTag$1.loadList` 对应 `uh$1.d(DataInput,uk)`。它依次 readByte 元素类型、readInt 有符号计数；类型 00 且计数大于 0 时抛出 Missing type on ListTag。偏移 55 调用 Guava `Lists.newArrayListWithCapacity(count)`；该方法首先执行 `CollectPreconditions.checkNonnegative`；其字节码在计数小于 0 时抛出 IllegalArgumentException。因此网络树读取入口拒绝负 List 计数。

空列表的类型可以为任意字节：TagTypes.getType 为未知编号创建延迟报错的类型对象；计数为 0 时 loadList 的元素循环不进入，不调用其 load，随后直接构建空 ListTag；构造器只保存列表与类型字节，不增加类型校验。普通未知根/Compound 载荷仍需加载该类型并报错，不能套用空列表例外。

`ListTag$1.skip` 是另一条路径：它把原始计数交给 TagType.skip。可变类型的批量 skip 使用 `for (i=0;i<count;i++)`，负数不进入循环；定宽类型使用 skipBytes(width*count)。这些 skip 行为不能替代网络 load 的合法性判断。普通包字段的 VarInt 数组计数与 NBT 的 signed i32 计数也具有不同编码；项目分别按字段契约和累计对象预算核验。

## 512 层容器深度

NbtAccounter.create 和 unlimitedHeap 都以 512 作为 maxDepth。pushDepth 在当前深度已经达到 512 时拒绝；ListTag$1.load 与 CompoundTag$1.load 在读取自身载荷前 pushDepth，并在正常或异常退出时 popDepth。因此根容器算第 1 层，空 List/Compound 也计入；标量、String 和 byte/int/long array 的 load 不增加容器深度。

实现使用显式容器栈；512 层容器内的标量允许读取，再进入第 513 个容器拒绝。步骤及节点预算由共享 cursor 累计，与 Java 的容器深度约束分别核验。

## 固定候选 ByteArray 分配

`minecraft-protocol@1.68.0` / `minecraft-data@3.117.0` 的公开 createSerializer/createDeserializer，在 play/toClient 的 `tile_entity_data` 往返以下匿名 NBT：Compound 含名为 bytes 的 ByteArray，其值为 `[1,-1,127,-128]`。包名一致，编码与实际消费均为 28 字节；解码结果 `Buffer.isBuffer=false`、`Array.isArray=true`、constructor=Array，值保持一致。

因此本次候选会为 ByteArray 分配数字数组。预检先检查非负字节长度与实际剩余输入，再预占每个数字元素的 node/step 预算。语法合法但超过解码对象预算的大 ByteArray 以 nodeLimit 拒绝，不改称格式错误；短载荷仍报 truncated。若以后选用返回 Buffer 的其他公开端口，应重新核验分配形式后调整预算对应关系。

String 与 Compound 名称的结构为 u16 字节长度；官方树读取使用 DataInput.readUTF。项目[独立读取](../../docs/design/wire-preflight.md#特殊结构)验证完整modified UTF8并物化原始NBT树；具体字段的游戏含义由领域归约核验。

## 复核方法

从上述固定官方 JAR 只提取对应内部归档后，可用 JDK 的 javap 静态读取：

```sh
javap -classpath server-inner-1.21.1.jar -c -p uh 'uh$1' 'ub$1' uk vw uo vb 'va$1'
javap -classpath server-inner-1.21.1.jar -c -p 'ty$1' 'uf$1' 'ui$1' 'uw$1'
javap -classpath guava-32.1.2-jre.jar -c -p com.google.common.collect.Lists com.google.common.collect.CollectPreconditions
```

[结构回归](../../tests/wire-nbt.test.js)覆盖 12 种载荷、空列表类型、负计数、截断前缀、深度临界与对象预算。公开分配探针仅使用根入口：

```js
import assert from 'node:assert/strict';
import protocol from 'minecraft-protocol';
const serializer = protocol.createSerializer({ version: '1.21.1', state: 'play', isServer: true });
const deserializer = protocol.createDeserializer({ version: '1.21.1', state: 'play', isServer: false, noErrorLogging: true });
try {
  const nbtData = { type: 'compound', value: { bytes: { type: 'byteArray', value: [1, -1, 127, -128] } } };
  const body = serializer.createPacketBuffer({ name: 'tile_entity_data', params: { location: { x: 0, y: 64, z: 0 }, action: 1, nbtData } });
  const decoded = deserializer.parsePacketBuffer(body);
  assert.equal(decoded.data.name, 'tile_entity_data');
  assert.equal(decoded.metadata.size, body.length);
  assert.equal(body.length, 28);
  const bytes = decoded.data.params.nbtData.value.bytes.value;
  assert.equal(Buffer.isBuffer(bytes), false);
  assert.equal(Array.isArray(bytes), true);
  assert.deepEqual(bytes, [1, -1, 127, -128]);
} finally {
  serializer.destroy();
  deserializer.destroy();
}
```
