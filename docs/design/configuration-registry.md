# 动态注册状态与维度几何

本端口落实[动态规则验收](../acceptance/minecraft-primitives.md)的动态规则基础，源码为[configurationRegistry.js](../../src/adapters/minecraft/configurationRegistry.js)和[registryNbt.js](../../src/adapters/minecraft/registryNbt.js)。装配方按连接创建实例，绑定连接代次、AbortSignal与同步资格端口；数据只来自同连接的严格包体和当前协议stamp。它提供注册结构与维度几何，其他注册codec、引用解析、静态数据和完整领域同步继续接入。

## 配置代次与封存

| 操作 | 契约 |
| --- | --- |
| beginConfiguration | 连续递增配置代次，核对initial，同步撤销已发布资格、清空新配置收集区；保留旧冻结基线用于合法的无数据重入 |
| acceptRegistry | 仅配置阶段接受11种1.21.1同步注册表。相同表的多包内容按线序追加；规范化资源位置后拒绝重复条目，单包全部验证后才提交 |
| finishConfiguration | 封存当轮结构基线；重复封存返回同一对象。任一新registry_data，包括空分片，均建立新REMOTE数据集；未到达表记录在missingRegistryIds中，不补旧表 |
| snapshot | 只向可信装配方返回当前已封存数据及连接/配置来源；旧stamp、取消、关闭或未封存时拒绝 |
| resolveDimensionGeometry | 从当前dimension_type表的零基序号解析类型；独立使用worldState.name作为世界名称，不按名称推断类型 |
| dispose | 幂等清空基线和收集区，后续读取或写入均拒绝；没有计时器、监听或异步清理工作 |

完全没有新registry_data的后续配置沿用同连接旧基线，外层对象记录新configurationEpoch，sourceConfigurationEpoch保留实际数据来源代次。首次无动态基线不能提供游戏规则，返回registryBaselineUnavailable；这描述缺少游戏数据，不将finish_configuration包本身判作非法编码。

任一新注册数据到达后，只有wolf_variant和painting_variant要求非空；其他表的缺失和明确空列表分别保留。快照只列实际收到的表，coverage另列未到达表。官方加载器在新REMOTE层建立11张新表，未到达表为空；本端口保留接收覆盖差异，使用方不得据缺失记录恢复旧内容。引用解码和具体机制需要的条目仍须独立验证。

合格当前配置的注册归约失败会锁定该轮failureCode，后续追加、封存和读取保留失败；首次错误另行复制冻结，捕获者修改原错误不改变内部状态；上层即使捕获错误，也不能将错误包当成“没有新数据”而继承旧基线。旧stamp或回调已进入新配置时，不把旧失败锁进新配置。连接领域必须传播归约失败，交给[连接驱动](connection-driver.md)执行有界收尾。

每次外部资格检查都要求同步true，并复核signal、配置代次和修订；复制末尾、封存末尾和维度返回前再次检查。thenable不构成资格，回调重入不能发布旧结果。只读结构完整度allTablesReceived仅表示11表均收到，不能作为五项同步中的rules或ready证据。

## 原始NBT与预算

注册条目由[registryNbt.js](../../src/adapters/minecraft/registryNbt.js)封装共享的[NBT数据快照](../../src/contracts/nbt-data.js)，不进入只接受普通有限数据的ObservationStore规则值。迭代复制冻结所有普通对象和数组，保留完整signed64 BigInt、signed byte/int/long数组、列表原始载荷、特殊compound名称及合法空列表u8类型。float/double保持输入精度、NaN、正负Infinity及负零；具体codec按自身语义转换或拒绝。

入口拒绝Proxy、访问器、库对象、空缺数组、循环、额外tag字段和不合法标量；输入保持可变，后续输入修改不改变快照。注册NBT根固定为完整compound，并保留RegistryDataError及原错误码。共享入口允许调用方显式选择合法根类型；undefined只用于显式准入的End根自有value字段，其余位置拒绝。空known packs响应不能解释省略的value，不按旧key或本地猜测补齐。

| 预算 | 上限与超限结果 |
| --- | --- |
| 单条NBT | 262144复制节点、2097151 UTF8文本字节、2048层对象深度、512层NBT容器；超限拒绝整条 |
| 当前配置收集区 | 131072条目、1048576复制节点、16777216 UTF8文本字节；超限拒绝整包并锁定本轮失败 |
| 网络包体 | 沿用[包体预检](wire-preflight.md)的实际字节和步骤预算，独立于上述内存预算 |

共享入口可降低节点或文本预算，不能抬高固定上限。复制节点包含记录、数组与各字段值；UTF8计费包含字段名、数组索引及文本值，数组length不计费。该内存预算使用标准UTF8字节数，独立于网络NBT的Java modified UTF8长度。预算在分配前及复制累计过程中检查，完整树成功后才交付。

当前配置的收集预算不裁剪数据；新配置建立独立收集区。旧冻结基线仅为无新数据重入保留，不共享可变收集对象。错误包不提交其已复制的前缀。

## 维度几何

解析使用当前条目NBT的min_y、height和logical_height，得到[minY,minY+worldHeight)；logicalHeight独立保留。范围为minY −2032至2031、worldHeight 16至4064、logicalHeight 0至4064；minY和worldHeight按16对齐，上界不超过2032，logicalHeight不超过worldHeight。逻辑高度可为零且无需对齐，实际高度不固定为384。

数值遵循官方Codec.INT经Number.intValue的转换：byte/short/int直接读取，long只取低32位而不把整个signed64转Number；float先保持float32，浮点截断并按Java规则饱和，NaN转换为0。随后检查几何范围与关系，原始NBT不改写。

这里只解析执行所需几何；维度的光照、缩放、环境效果和其他机制字段按后续完整codec适配。不能因缺effects或ambient_light超出0至1擅自拒绝几何；官方effects可缺省为minecraft:overworld，ambient_light未声明该区间限制。依据与字节码位置见[1.21.1官方证据](../../research/protocol/registry-java-1.21.1.md)。

## 装配与验证

领域在onConfiguration中先撤销旧执行资格，再调用beginConfiguration；registry_data按stamp归约，finish_configuration封存；play/login与respawn的worldState调用resolveDimensionGeometry。接入ObservationStore时只传递所需普通几何值，并使用领域确认的当前SessionScope。注册基线不持有玩家、位置、区块或库存同步；单次传送包不能制造未来位置覆盖。

[纯回归](../../tests/configuration-registry.test.js)覆盖无数据继承、部分新数据、分片序号、失败锁定、预算、旧代次、重入、关闭与双实例；[共享NBT回归](../../tests/nbt-data.test.js)覆盖全部载荷、根准入、UTF8计费、冻结、深度和输入拒绝；[注册NBT回归](../../tests/registry-nbt.test.js)核对固定compound根、undefined拒绝、旧错误码与共享计费。[固定公开包组合](../../research/protocol/fixtures/configuration-registry.test.mjs)将实际包体、NBT重建和协议生命周期接入该端口，核对空known packs、配置重入和维度序号。

根npm run check与隔离研究组合分别运行对应回归。真实领域装配、所有注册语义、静态数据准入、玩家/库存/物理与Java专用服务器验收继续按对应领域契约实施；这些端口不能替代真实游戏验收。
