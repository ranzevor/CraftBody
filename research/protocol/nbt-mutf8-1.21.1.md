# Java 1.21.1 NBT modified UTF8 入站缺陷

固定候选 `minecraft-protocol@1.68.0` 与 `minecraft-data@3.117.0` 的公开包体 parser 会把合法 Java NBT 文本中的 NUL、补充字符和孤立代理项转成替换字符；Compound 名称碰撞还会丢失字段。完整消费包体不能证明 NBT 内容保真。

## 契约与直接观察

[官方网络树读取证据](nbt-java-1.21.1.md)确认 String 与 Compound 名称经 `DataInput.readUTF` 读取。其 modified UTF8 按 UTF16 单元处理：NUL 为 `c080`，补充字符的高低代理项各占三字节，孤立代理项也保留原单元。名称和字符串均以编码字节数写入 u16 长度。

以下直接字节包属于 `play/toClient/nbt_query_response`；固定包编号为 `6e`，事务编号为 `00`。探针只调用公开 `createDeserializer`，没有通过候选 serializer 或自有 writer 生成测试输入。

| 原始 NBT String | 期望 UTF16 单元 | 候选结果 | 完整包字节数 |
| --- | --- | --- | ---: |
| NUL | `0000` | 两个 `fffd` | 7 |
| 😀 | `d83d de00` | 六个 `fffd` | 11 |
| 孤立高代理项 | `d800` | 三个 `fffd` | 8 |
| 孤立低代理项 | `dc00` | 三个 `fffd` | 8 |

Compound 反例包为 `6e000a010003eda08001010003edb0800200`，完整消费18字节。两个 Byte 子项的名称分别为 `d800` 与 `dc00`，值分别为1与2。候选把两个名称都变成三个 `fffd`，最终对象只有一个键和后一值2。名称已经被合并后，修订解码对象中的字符串不能恢复丢失字段。

## 可重复探针

在固定 `research/protocol` 安装中，以 Node 22.15.0 执行以下 ES Module：

```js
import assert from 'node:assert/strict';
import protocol from 'minecraft-protocol';
import minecraftData from 'minecraft-data';

const data = minecraftData('1.21.1');
assert.equal(data.version.version, 767);
assert.equal(data.version.dataVersion, 3955);
const types = data.protocol.play.toClient.types;
const mappings = types.packet[1].find(field => field.name === 'name').type[1].mappings;
assert.equal(Number(Object.entries(mappings).find(([, name]) => name === 'nbt_query_response')[0]), 110);

const parser = protocol.createDeserializer({
  version: '1.21.1', state: 'play', isServer: false, noErrorLogging: true
});
try {
  for (const [hex, replacements] of [
    ['6e00080002c080', 2],
    ['6e00080006eda0bdedb880', 6],
    ['6e00080003eda080', 3],
    ['6e00080003edb080', 3]
  ]) {
    const body = Buffer.from(hex, 'hex');
    const parsed = parser.parsePacketBuffer(body);
    assert.equal(parsed.data.name, 'nbt_query_response');
    assert.equal(parsed.metadata.size, body.length);
    assert.equal(parsed.data.params.nbt.value, '\ufffd'.repeat(replacements));
  }

  const body = Buffer.from('6e000a010003eda08001010003edb0800200', 'hex');
  const parsed = parser.parsePacketBuffer(body);
  assert.equal(parsed.data.name, 'nbt_query_response');
  assert.equal(parsed.metadata.size, 18);
  assert.deepEqual(Object.keys(parsed.data.params.nbt.value), ['\ufffd'.repeat(3)]);
  assert.equal(parsed.data.params.nbt.value['\ufffd'.repeat(3)].value, 2);
} finally {
  parser.destroy();
}
```

[编码研究夹具](fixtures/wire-encoder.test.mjs)保留名称碰撞的固定包字节回归，并表征原serializer把补充字符写成普通UTF8四字节的出站差异；成功复现缺陷不构成候选准入通过。

## 接入处理

[自有 NBT writer](../../src/adapters/minecraft/wireNbtWriter.js)实现正确出站 modified UTF8；[针对回归](../../tests/wire-nbt-writer.test.js)使用独立字节夹具核验名称、文本、NUL、代理项和u16边界。它没有改变候选的入站解码。

项目入站采用[独立MUTF8与NBT树读取](../../docs/design/wire-preflight.md#读取保真与编码条件)，在复制候选参数前替换完整子树。[入站研究夹具](fixtures/wire-nbt-decoder.test.mjs)核验上述五个固定反例、混合文本、重复名称、特殊键、嵌套公开包路径及错误输入；[Java 21探针](mutf8-java-21.md)补充合法非最短编码和坏字符的读取语义。两平台结果见[执行核验](../../docs/migration/protocol-research.md)。`createDeserializer`整体继续为pending，真实Java服务端、未覆盖字段与目标闭包按[原语验收](../../docs/acceptance/minecraft-primitives.md)验收。
