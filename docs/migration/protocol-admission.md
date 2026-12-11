# Java 1.21.1 最小协议候选准入

状态：**pending**。Client流和createSerializer退出正式运行入口，自有包体编码器负责出站。入站从原始wire重建完整NBT子树，恢复原始createDeserializer丢失的modified UTF8文本和Compound字段；固定数据、解码端口、未覆盖字段及专用服务器继续验收。实际结果见[执行核验](protocol-research.md)，完整固定资料见[机器清单](protocol-admission.json)。

## 固定候选与闭包

| 包 | 固定版本 | 声明许可 | Node 要求 | 公开入口 |
| --- | --- | --- | --- | --- |
| minecraft-protocol | 1.68.0 | BSD-3-Clause | >=22 | minecraft-protocol |
| minecraft-data | 3.117.0 | MIT | 未声明 | minecraft-data |

候选包名、版本、许可、公开入口及分发地址与[研究锁文件](../../research/protocol/package-lock.json)逐项对应；npm SRI 只在锁文件和安装闭包中承担供应链完整性职责。准入清单以包路径、版本和项目内源制品建立技术关系，不以额外摘要或注册表内部标识作为来源主键。

隔离样本使用 Node 22.15.0、npm 10.9.2、Windows x64，禁用生命周期脚本。锁文件 v3 的 76 个包按路径记录实际版本、分发完整性、依赖边和声明许可；许可文件另由当前归档中的包路径与正文结构关联。当前闭包没有 optional 或 os/cpu 分支，也没有 Mineflayer/Pathfinder 包及对应直接导入。目标锁文件、构建和运行仍须按清单重新验收。

`prismarine-auth`、`prismarine-realms`、`yggdrasil` 属于协议包硬依赖闭包；offline 连接不删除这些依赖。两处 `uuid` 依赖通过根 `overrides` 固定为 `11.1.1`，保留既有安装路径并同步锁文件、准入快照与许可归档。

## 版本与公开接口

[发布包版本表](../../research/protocol/source-artifacts/minecraft-protocol@1.68.0/src/version.js)支持 Java 1.21.1，但默认版本为 26.1；[API 文档](../../research/protocol/source-artifacts/minecraft-protocol@1.68.0/docs/API.md)的客户端默认版本说明仍为旧值。每个编解码器必须显式传入 `version:'1.21.1'`，不允许自动协商或版本回退。项目驱动管理明确端点、获授权身份、初始 offline 登录、握手与保活；Client 的 hideErrors 等选项只用于隔离研究。

隔离研究从[protocol 根入口](../../research/protocol/source-artifacts/minecraft-protocol@1.68.0/src/index.js)使用 createClient、Client、states、createSerializer、createDeserializer、supportedVersions；不导入私有 src 子模块。[公开类型](../../research/protocol/source-artifacts/minecraft-protocol@1.68.0/src/index.d.ts)和[包体示例](../../research/protocol/source-artifacts/minecraft-protocol@1.68.0/examples/compiler_parse_buffer/index.js)提供 createPacketBuffer/parsePacketBuffer。客户端发往服务器使用 serializer isServer=false、接收 parser isServer=true，反向相反；包体往返与完整 TCP framing/压缩分别验收。

[data 公开 API](../../research/protocol/source-artifacts/minecraft-data@3.117.0/doc/api.md)使用 `minecraftData('1.21.1')` 和 versionsByMinecraftVersion 等数据；数据对象中的 protocol、blocks、items、recipes 用于构建项目只读快照。动态注册数据由各会话归约。

## 1.21.1 数据来源与继承

[data wrapper](../../research/protocol/source-artifacts/minecraft-data@3.117.0/index.js)与同版本的项目内源制品目录共同保存公开入口、数据子目录、API 文档和许可来源。`dataPaths`、`version`、`protocol`、`proto.yml` 与 `README` 均以包版本、项目相对路径和可读字段进入准入关系。

[正式版本记录](../../research/protocol/source-artifacts/minecraft-data@3.117.0/minecraft-data/data/pc/1.21.1/version.json)的协议版本为 **767**，公共版本表的 dataVersion 为 **3955**。[dataPaths](../../research/protocol/source-artifacts/minecraft-data@3.117.0/minecraft-data/data/dataPaths.json)按下表映射；完整字段表保留在机器清单。

| 来源路径 | 1.21.1 使用的数据 |
| --- | --- |
| pc/1.21.1 | attributes、blocks、items、enchantments、recipes、materials、language、protocol、version、foods、loginPacket、tints、sounds、proto |
| pc/1.20.5 | blockCollisionShapes、biomes、effects、instruments、entities、particles |
| pc/1.16.1 | windows |
| pc/1.20 | blockLoot、entityLoot |
| pc/1.20.2 | mapIcons |
| pc/1.20.3 | commands |

继承路径不能作为 1.21.1 窗口、锻造或 Crafter 布局已经适配的验收证据。

## 源码发现与运行入口

固定发布包的登录/配置自动回复、共享缓存、自定义 connect 安装顺序、SRV 取消和 30 秒关闭兜底等来源证据保存在机器清单。Client 流实测接受无效包、吞错及阻塞，不能采用这些默认生命周期作为正式游戏连接。

项目运行继续评估公开根入口的createDeserializer、states与supportedVersions；出站使用[自有包体编码器与共享描述符](../design/wire-preflight.md#自有出站编码)。解码器限定包体模式，候选parser前执行独立字段预检，之后确认名称、完整消费及领域字段，VarLong按独立signed64值恢复。NBT按[Java 21读取契约](../../research/protocol/mutf8-java-21.md)从原始wire物化，复制候选参数时按预检路径先替换完整NBT子树；[公开包入站夹具](../../research/protocol/fixtures/wire-nbt-decoder.test.mjs)核验[原始候选差异](../../research/protocol/nbt-mutf8-1.21.1.md)、特殊名称与嵌套字段恢复。共享数据不改写，customPackets禁止；i64归一化保留64位精度。

Socket、framing、压缩/加密、登录配置、保活、ping、位置确认及区块批量回复由项目端口持有。关闭采用运行时解析后的 workers.shutdownTimeoutMs 与 scheduler.cleanupTimeoutMs；未确认清理保留必要原资源接收并请求宿主隔离，不能修改候选私有 closeTimer。

项目[协议生命周期](../design/protocol-lifecycle.md)已建立独立收发阶段、唯一控制回复与配置失效；[公开包组合夹具](../../research/protocol/fixtures/protocol-lifecycle.test.mjs)核验旧状态ACK、保活、校正确认、批次和压缩切换。[连接驱动](../design/connection-driver.md)已接入Socket有序发送、最终提交和真实资源关闭，[公开包TCP组合](../../research/protocol/fixtures/minecraft-connection-driver.test.mjs)验证注入式装配。[动态注册与维度基础](../design/configuration-registry.md)已建立独立结构状态和配置覆盖，指定signed字段按[官方证据](../../research/protocol/registry-java-1.21.1.md)适配。完整权威领域同步、正式依赖及专用Java服务器仍需验收。具体任务和实机进入条件见[原语验收](../acceptance/minecraft-primitives.md)。

## 许可材料

固定闭包 66 个包有独立根许可；其余材料通过发布包嵌入声明、已声明 SPDX 表达式的标准正文及原有源码通知归档。共76包、292项当前材料全部已归档；固定数据子模块的现行 MIT、原有来源通知和条件性将来说明分别保留。完整全文、版权、来源路径与结构关系见[许可索引](../../research/protocol/license-notices/index.json)。

node-rsa 的两段许可、uuid 浏览器实现与 Ajv 补充声明均保留；railroad-diagrams 的 CC0 全文已补齐。tr46 映射表按固定生成规则与 Unicode 8.0.0 数据逐项对应，适用条款及完整 Unicode 许可已归档。包装层、固定数据子模块和原有来源段落分别保留，归档状态不代替 admitted。

## 准入验收

机器清单为每项验收记录 requiredFor 与实际状态。选定 packet-codec/static-data 的公开 API 已通过；原始包体错误边界失败，严格项目夹具已演示拒绝；Client framing 失败并列为拒绝的 client-transport 范围。隔离及诊断只完成已记录的部分场景。

继续验收尚未覆盖的字段与条件分支、项目消息流与状态机、动态规则隔离、专用Java 1.21.1服务端及拟准入锁文件/平台闭包。选用端口的全部必需条件通过后重新评审 admitted；已拒绝 Client/createClient 流及createSerializer不能进入正式运行。版本、包字节、闭包或选用端口变化重新核验。
