# Java 1.21.1 注册基线、维度与有符号字段证据

本文为[动态注册端口](../../docs/design/configuration-registry.md)和[包体边界](../../src/adapters/minecraft/packetBoundary.js)保留固定版本依据。目标为Java 1.21.1 / 协议767 / DataVersion3955。服务端与客户端制品用于独立工程核验，不进入CraftBody发行内容；制品本身未启动游戏服务。

## 固定输入

| 官方制品 | 大小 / SHA1 | 本次SHA256 |
| --- | --- | --- |
| [client.jar](https://piston-data.mojang.com/v1/objects/30c73b1c5da787909b2f73340419fdf13b9def88/client.jar) | 26836906 / 30c73b1c5da787909b2f73340419fdf13b9def88 | 499f6897d1837516680f3114072d8106e11c9adcd933fe5cf051b551089b0c99 |
| [client mappings](https://piston-data.mojang.com/v1/objects/2244b6f072256667bcd9a73df124d6c58de77992/client.txt) | 9598610 / 2244b6f072256667bcd9a73df124d6c58de77992 | 140c47931cccc8fc9e4c22d7603e2d714d1a953a146f51ea7397d95c955536ec |
| [server bundle](https://piston-data.mojang.com/v1/objects/59353fb40c36d304f2035d51e7d6e6baa98dc05c/server.jar) | 51627615 / 59353fb40c36d304f2035d51e7d6e6baa98dc05c | e3bc55693e93cda0188f2e60aea28113fc647c5e85a15fa3d1b347349231b4bb |
| [server mappings](https://piston-data.mojang.com/v1/objects/03f8985492bda0afc0898465341eb0acef35f570/server.txt) | 7456063 / 03f8985492bda0afc0898465341eb0acef35f570 | 9d0b04bead421c8229aff14b534432bbc927bea642e7c8593d1276b8df8ba53f |

客户端输入已重新下载并核对官方版本元数据声明的大小与SHA1，另计算SHA256。忽略的本地输入放在var/tmp/registry-java-1.21.1；服务端内部JAR放在var/tmp/nbt-java-1.21.1，SHA256为c301de10f575027d13eac18c7f34409d60648cf56a35d566aa1f530ff617840a。内部DataFixerUpper 8.0.16取自同一固定bundle，用于核对Codec.INT，不作为新运行依赖。

## 配置与注册表

| 官方映射及字节码 | 已核对行为 |
| --- | --- |
| RegistryDataCollector → fzs，collectGameRegistries方法偏移0–91 | 有ContentsCollector时从新STATIC+REMOTE分层加载，未合并传入旧REMOTE；无任何registry_data时直接沿用传入基线 |
| RegistryDataCollector.ContentsCollector → fzs$a，append方法偏移0–25 | 同registryKey先computeIfAbsent(ArrayList)，再addAll；多个包是按线序追加内容，不是重复表错误 |
| fzs$a网络加载方法偏移0–12、RegistryDataLoader → akm | 使用固定SYNCHRONIZED_REGISTRIES列表；新REMOTE按11表创建，逐条注册后freeze |
| ClientHandshakePacketListenerImpl → fze，handleGameProfile偏移58–61 | 首次配置传入STATIC层；没有动态注册数据时不能据此解析play/login中的维度类型 |
| RegistryDataLoader → akm的同步列表及非空校验 | 11项同步表见[源码目录](../../src/adapters/minecraft/configurationRegistry.js)；只有wolf_variant和painting_variant要求非空。其他新表可以空，但后续codec引用与使用仍可能失败 |
| SpawnInfo → agd；DimensionType → dwy.i；ByteBufCodecs → yv.b / yv$16 | 读取VarInt后直接按当前DIMENSION_TYPE的IdMap.byId解析，序号不加一；worldState.name为独立世界资源位置 |

known packs选择响应由[协议生命周期](../../src/adapters/minecraft/protocolLifecycle.js)唯一发送，当前返回空集合。该选择未接受本地数据包省略约定，因此registry_data中缺value不能从旧配置或猜测本地条目恢复。首次无动态基线是不能用于游戏同步，不将finish_configuration本身描述为非法wire。

## 维度几何及数值

dwy的codec构造lambda偏移162–231分别以Codec.intRange约束min_y、height、logical_height；构造偏移4–104施加对齐和关系。jd.<clinit>偏移55–85确定Y位数12；dwy.<clinit>偏移0–36得到Y_SIZE4064、MIN_Y−2032、MAX_Y2031。

| 字段 | codec与构造条件 |
| --- | --- |
| min_y | −2032至2031，16对齐 |
| height | 16至4064，16对齐，min_y+height不超过2032 |
| logical_height | 0至4064且不超过height；可零，无16对齐要求 |
| effects | codec lambda偏移256–278使用fieldOf.orElse；dww.<clinit>偏移32–37给出默认minecraft:overworld |
| ambient_light | lambda偏移281–297仅Codec.FLOAT.fieldOf，构造只存储值；没有0至1的范围约束 |

DataFixerUpper中Codec.<clinit>偏移30–37将INT绑定Codec$12。Codec$12.read偏移0–17调用DynamicOps.getNumberValue，BootstrapMethods目标明确为Number.intValue；NbtOps → up的getNumberValue偏移0–28对NumericTag取得Number。由此几何数值不只接受int tag：long按低32位转换，float/double按Java数值转换后再进入范围和关系检查。原始long及浮点NBT仍保真保存。

应保留合法例−2032/4064/4064、2016/16/15、−2032/16/0、−64/512/512。拒绝越界、非16对齐、几何上界超2032和logical_height大于height等分支。完整维度codec的其他字段和注册引用仍由后续领域适配核验。

## 包体signed byte差异

| 字段 | 官方读取与项目归一化 |
| --- | --- |
| set_slot.windowId | ClientboundContainerSetSlotPacket → acr使用readByte；完整signed byte −128至127。ff/fe分别为−1光标和−2玩家原Inventory索引 |
| window_items.windowId | ClientboundContainerSetContentPacket → acp使用readUnsignedByte，保持0至255；不能全局改ContainerID |
| login/respawn.worldState.previousGamemode | SpawnInfo → agd使用readByte并交给GameType.byNullableId；包体端口保留原始−128至127，领域再解释GameType或null |

固定公开数据把这两处复用为u8。[packetSemantics.js](../../src/adapters/minecraft/packetSemantics.js)只在play/toClient指定路径进行decode的完整signed转换和encode的反向wire转换，输入契约为−128至127。schema和其他ContainerID保持原值。ff/fe的set_slot独立字节为15ff00ffff00与15fe00ffff00；[公开专用回归](fixtures/packet-signed-fields.test.mjs)在两种编码器路径逐字段覆盖256个字节，其他unsigned窗口同步验证。

## 复核入口

按固定URL重新取得制品，先匹配大小和摘要，再使用javap对照官方mappings定位上述类和方法；分别检查客户端fzs、fzs$a、fze以及服务端akm、agd、dwy、jd、acr、acp、up和bundle内Codec$12。类名含美元符号时按所用shell保留字面字符，不能展开成变量。原始制品与临时字节码留在忽略的研究目录。

[注册与NBT纯回归](../../tests/configuration-registry.test.js)、[公开注册组合](fixtures/configuration-registry.test.mjs)和[signed边界纯回归](../../tests/packet-boundary-signed-fields.test.js)检查实际实现。复跑命令与两平台范围由[协议研究入口](../../docs/migration/protocol-research.md)维护；字节码静态结论不代替专用Java服务端M2验收。
