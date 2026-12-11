# Java 1.21.1 区块输入依据

固定游戏协议为767，数据版本3955。格式适配见[区块输入](../../src/adapters/minecraft/chunkPacketInput.js)，状态所有权与恢复见[世界契约](../../docs/design/world-state.md)。

## 官方格式

依据 Mojang Java 1.21.1 客户端及其映射：

| 制品 | SHA256 |
| --- | --- |
| client-1.21.1.jar | 499f6897d1837516680f3114072d8106e11c9adcd933fe5cf051b551089b0c99 |
| client-mappings.txt | 140c47931cccc8fc9e4c22d7603e2d714d1a953a146f51ea7397d95c955536ec |

`PalettedContainer` 对应 dvq，`Strategy` 对应 dvq$d，方块/biome策略分别对应 dvq$d$1、dvq$d$2；`SimpleBitStorage` 对应 azd。读取以signed byte选择配置，实际long数组使用配置产生的存储大小。方块1–4位归一为4位，5–8位保留，其他非零值使用注册目录的ceilLog2；biome局部位宽为1–3，其他非零值依据当前动态注册目录。每个long容纳floor(64/bits)项，末尾不足一项的位不拼到下个long。

固定 `minecraft-data@3.117.0` 的公开1.21.1数据提供1060个方块、状态序号0–26683。该数量在TCP研究装配中按当前公开数据计算；根运行模块通过工厂参数接收，不导入候选包。biome序号使用本连接实际配置目录，不能沿用公开数据的64项目录。

现有具名包描述符提供 `map_chunk`、`update_light`、`block_change`、`multi_block_change`、`tile_entity_data` 及 `unload_chunk` 的字段；后者按chunkZ、chunkX接收。区块数据字段需要进一步完整消费，不能只验证外层Buffer长度。

## 区块依赖评估

`prismarine-chunk@1.41.0` 的公开入口支持Java 1.21.1及构造时的minY/worldHeight。发布gitHead为 `ce60c5fcd09c6198e28de011eec3f8811b96923d`，声明MIT许可，Node要求>=14。固定发布包SHA1为 `02de63c46bedc7439ccb22e36baf00dee5c3040d`，SHA512 integrity为：

```text
sha512-KldSl3pDzPU7jcttxSYWNJ40rJMdiUxYvTpqXzqiQ3lIdNL1HAuJHPdscHcqlKJRB9Hw/cbFcROR1h5ncavY+Q==
```

[固定源码](https://github.com/PrismarineJS/prismarine-chunk/tree/ce60c5fcd09c6198e28de011eec3f8811b96923d)及[版本元数据](https://registry.npmjs.org/prismarine-chunk/1.41.0)用于本次接口评估。发布包中的ChunkColumn.load读取区段后不核验完整消费；缺失区段、biome或光照的公开读取默认返回0，biome全局位宽默认依据静态目录。它未提供本项目所需的未知覆盖与当前动态注册语义。

本次采用项目格式适配及实例存储，不安装该候选，不改变既有76包协议研究闭包，也不增加根运行依赖。已下载发布包及MIT文本保存在项目验收资源中；若后续改变选型，重新核验公开接口、完整闭包、许可和模块准入。

## 回归入口

[区块读取回归](../../tests/chunk-packet-input.test.js)覆盖三类调色板、signed byte策略、固定long边界、130项动态biome目录、错误索引、完整消费、光照对应及绝对坐标。[区块存储回归](../../tests/chunk-world.test.js)核验独立复制、取消/期限、未知、部分结果、容量及卸载。上述夹具的注册范围由明确输入给定，不构成静态数据正式依赖准入。

[公开包TCP场景](fixtures/minecraft-connection-driver.test.mjs)通过实际Socket、压缩、固定公开入站包、项目出站编码及领域工厂消费同一组数据。覆盖方块实体中的modified UTF8及完整signed64、光照、增量、卸载、重新配置和双Bot隔离。服务端为本地协议夹具；M2的专用Java服务端场景按[S2-09](../../docs/acceptance/minecraft-primitives.md)完成。
