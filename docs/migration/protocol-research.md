# 协议研究与复跑

研究依赖固定为 minecraft-protocol@1.68.0、minecraft-data@3.117.0，Java 1.21.1 / 协议 767 / DataVersion 3955。[研究清单](../../research/protocol/package.json)和[锁文件](../../research/protocol/package-lock.json)独立于根生产依赖；76 包闭包与 292 项许可材料按固定索引核验。

生产默认使用项目自有包体解码/编码器和[固定协议快照](../../src/adapters/minecraft/protocolData.js)。公开 createDeserializer 保留为注入对照入口；候选 Client/createClient 流和 createSerializer 已拒绝进入正式运行。研究安装、缺陷表征成功或官方静态转录均不开放玩家能力。

## 可重复执行

在根目录使用 Node 22.15.0 / npm 10.9.2：

```sh
npm run check
npm run test:protocol
npm run protocol:data
```

研究依赖的独立安装及许可核验：

```sh
cd research/protocol
npm ci --ignore-scripts --no-audit --no-fund
node license-notices/archive-licenses.mjs --verify
node fixtures/socket-connector-probe.mjs
```

根检查核包身份、完整闭包、许可索引及材料字节、公开入口、固定导入和本项目回归。协议命令运行所有 research/protocol/fixtures/*.test.mjs，包含公开 parser 对照和默认自有边界的真实本机 TCP 组合。

许可索引保留归档时的完整输入和生成脚本快照。维护生成器必须与当前索引快照一致；准入状态变化不改写归档来源。会阻塞的负长度流场景只在有外部期限的独立子进程执行；成功退出表示对应正常行为或缺陷表征符合断言。

## 固定候选差异

| 对象 | 实测事实 | 接入处理 |
| --- | --- | --- |
| 公开 API 与数据 | 固定导出、版本记录、22 代表包覆盖 9 个有效方向；数据及输入摘要保持一致 | 公开根入口可继续评估；固定版本、只读快照和会话动态状态分离 |
| 包体边界 | 10 状态/方向组合接受未知编号；未知名称编码为 00；22 代表包接受余字节；340 截断前缀中 16 个登录包被接受且消费长度超过输入 | 自有端口先核验包ID、编号/名称白名单和独立字段语法，再核验完整消费；空定义方向拒绝。全部分支、文本与领域限制继续验收 |
| 编号及字段计数 | 原始 codec 将六字节或32位溢出包ID解析为合法包；负 entity_destroy 数组计数解析为[]并完整消费 | 自有边界在parser前拒绝非法包ID及负普通数组计数；零宽集合预占节点预算，截断字段不进入parser |
| VarLong与内联holder | 原始metadata long parser截成32位；serializer不支持BigInt VarLong且内联holder不写00头 | 入站VarLong按独立预检路径和signed64值恢复；出站采用自有编码器与独立字节断言，原serializer只保留缺陷表征 |
| 可空Slot | 固定schema只在count==0省略payload；官方count<=0直接EMPTY，原始负Slot被误判截断或误吞后继字段 | 原始整包按官方语义预检，候选副本同长度零适配，空Slot整棵归一化；规范出站及注入serializer的双向空路径核验见[官方证据](../../research/protocol/slot-java-1.21.1.md) |
| 属性编号与操作 | 固定mapper为22项旧表，wire7/13/18/21返回错误名称；operation误声明为i8，多字节VarInt使后继字段错位，未知ID未按官方ZERO归零 | [单包读取](../design/wire-preflight.md#包字段语义适配)保留原数字ID并按官方31表解释，operation完整signed32 VarInt归一；出站统一数字ID及canonical0至2，独立核对请求与产物；其他共享分支保持原定义 |
| 粒子编号与载荷 | 固定表中ID102/103名称过期，transition线序错误；原parser接受未知粒子/振动及空item粒子 | [固定粒子适配](../../research/protocol/particle-java-1.21.1.md)核验目录和分支，修正from/to/scale；三包自有物化与参考产物语义比较保留原始值，完整领域CODEC另行准入 |
| NBT文本 | 候选用普通UTF8处理Java modified UTF8，NUL、补充字符及孤立代理项丢义；不同Compound名称碰撞后丢字段 | 自有writer修正出站；入站在候选参数复制前使用原始wire重建整棵NBT，保留不同名称，见[直接字节反例](../../research/protocol/nbt-mutf8-1.21.1.md)与[独立读取组合](../../research/protocol/fixtures/wire-nbt-decoder.test.mjs) |
| i64 | 解码返回高低32位 SignedBigInt 对象；30 案例可无损归一化为 BigInt | 不经 Number 转换整体64位值；验证两部分完整及范围 |
| Client 压缩 | 初次阈值有效，二次 setter 不生效；违规压缩形式、错误声明长度、缺失尾部与余字节被接受 | Client 流不准入；项目自有压缩/framing 核验阈值、输出上限、精确长度与完整消费 |
| Client 畸形流 | 截断包体、坏 zlib 与超长 VarInt 吞错且连接不关闭；负长度造成同步循环，初始化后500毫秒由外部期限终止 | 不使用此 Client 流处理入站网络；项目持有输入缓冲、长度上限、错误与清理 |
| Socket 公开适配 | 真实本机 Socket 在 createClient 返回后绑定，767握手及登录开始各一次，Client/Socket关闭且断开通知一次 | 保留自有连接端口回归；该探针仅证明公开绑定的接口行为，正式驱动按选定协议端口实现 |
| 诊断与隔离 | 已测 hideErrors/noErrorLogging 流探针未捕获候选诊断文本；两个 Client 的状态、压缩和关闭隔离 | 只证明已检查场景；正式 codec、动态注册归约及完整坏包范围仍分别验收 |
| 许可 | 76 包、292 项当前归档材料全部 archived；固定数据子模块现行 MIT、来源通知和条件性将来说明完整保留 | 按[许可索引](../../research/protocol/license-notices/index.json)核验包身份和材料；版本/字节变动时重核 |


## 生产边界与所有权

[包体边界](../design/wire-preflight.md)按状态/方向核编号、名称、字段、长度和完整消费；空定义方向、未知包、负普通数组长度、截断及超限输入拒绝。默认读取直接物化；注入参考 parser 的整树 NBT、VarLong 和私有 Slot 来源恢复继续隔离于生产默认路径。出站采用项目自有编码器。

[协议生命周期](../design/protocol-lifecycle.md)分别推进 incoming/outgoing。登录、配置结束和 play 重入的 ACK 使用原发送状态；先失效旧游戏资格，再发送控制包及切换。settings、空 known packs、保活、pong、位置和区块批量回复各有唯一所有者，异步编码后在最终发送处重新核验代次和期限。

[有序发送](../design/ordered-send.md)仅单队头编码，保留实际 write(false)、回调和原格式修订；已接受帧不重发。Frame idle 只表逻辑收敛，nativeJobs 和 waitForNativeJobs 保留真实 zlib 作业直到回调。连接关闭还须分别确认 DNS/构造返回、Socket 实际关闭、发送回调及原生作业，首次绝对期限不因重入延长。到期保留 pending 并隔离宿主。

## 字段、领域与参考入口

| 范围 | 固定依据与生产要求 |
| --- | --- |
| 注册与世界 | [注册证据](../../research/protocol/registry-java-1.21.1.md)、[动态注册](../design/configuration-registry.md)、[世界](../design/world-state.md)；配置代次、分片线序、真实维度高度、卸载和旧世界撤销，缺失保持未知 |
| 玩家 | [官方依据](../../research/protocol/player-java-1.21.1.md)、[状态契约](../design/player-state.md)；身份、属性、健康/能力、位置、metadata 线序及重生复制，不把受控同步标记当实际 ready |
| Component 与物品 | [领域契约](../design/component-domain.md)、[正式解码](../design/component-domain-decoding.md)；同预算、真实 partial、硬异常、FULL/SIMPLE/SINGLE 互递归和完整默认组件分别核验 |
| 网络 Slot | [官方网络观察](../../research/protocol/network-item-java-1.21.1.md)、[私有库存来源](../design/network-custom-name-source.md)；完整 addition Slot/SetSlot/window_items、unresolved 两槽身份、物化和玩家结果须经过实际入口 |
| 递归与边界 | [递归物品](../../research/protocol/item-recursive-java-1.21.1.md)、[Slot 语义](../../research/protocol/slot-java-1.21.1.md)；charged_projectiles、repair_cost、count<=0、未知组件、长度、嵌套、截断和恢复分别验证 |
| NBT 与数值 | [MUTF8 差异](../../research/protocol/nbt-mutf8-1.21.1.md)、[NBT Ops](../design/component-nbt-ops.md)、[Java 数值](../design/component-text-decoding.md)；名称不能碰撞丢失，保留类型宽度、signed64、数值转换及硬错误 |
| 实体与粒子 | [实体网络](../design/entity-network.md)、[客户端实体](../design/entity-client.md)、[粒子](../../research/protocol/particle-java-1.21.1.md)；130 类静态身份、编号复用、姿态/身体与复杂 payload 不用空默认代替 |
| 规则与物理 | [方块规则](../design/block-rules.md)、[碰撞](../design/movement-collision.md)、[流体](../design/fluid-environment.md)；26684 状态、真实形状/动态来源、未知覆盖与 1.21.1 动力学分别验证 |

原生探针的输入、JAR/mappings、源码、参数、退出码和原始观察由各 research/protocol 页面及 tools/replay-*.mjs 入口固定。每组只支持其实际执行命题；javap 成功不等于整包或 Java 游戏通过。

## 当前适用范围

当前候选及原始结果见[验证范围](../verification.md)。[准入机器清单](protocol-admission.json)保留固定候选事实、许可和已拒绝入口；生产自有快照的导出与来源见[导出脚本](../../research/protocol/export-runtime-protocol.mjs)。

[原语验收](../acceptance/minecraft-primitives.md)规定完整注册规则、物品/窗口、物理与交互的生产消费入口。真实 Java 游戏另核专用环境、世界/账号、初态和复位；本机 TCP、纯内核、静态字节码及原生 CODEC 不能相互替代。跨平台结果分别绑定源码与环境。
