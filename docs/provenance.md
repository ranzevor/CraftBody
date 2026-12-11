# 技术来源与第三方边界

CraftBody 以当前仓库中的源码、契约、锁文件和测试作为工程基线。历史工作区、迁移快照和旧实现摘要不属于公开项目契约；仍有效的行为要求已转化为当前设计、能力矩阵、策略目录和回归测试。

## 协议依据

版本为 Java Edition 1.21.1、protocol 767、DataVersion 3955。固定官方客户端 JAR SHA-256 为 `499f6897d1837516680f3114072d8106e11c9adcd933fe5cf051b551089b0c99`，mappings 为 `140c47931cccc8fc9e4c22d7603e2d714d1a953a146f51ea7397d95c955536ec`。物品默认组件和双语名称由用户从本地原件生成，来源、目标摘要和[生成入口](item-rules.md)随源码提供。外部 JAR 和运行库不随项目源码分发；运行观察与复跑条件见[官方网络参考](../research/protocol/network-item-java-1.21.1.md)。

持久化与网络格式分别验证。repair_cost 采用官方 Java 数值转换和非负 int 范围；charged_projectiles 递归使用 FULL，SINGLE 约束根 count。custom_name 只有具备真实 Slot/Packet 类型、span 和活动预算来源时才允许物化；未知两个槽保留独立身份，不能从相同 NBT 或共享对象推断跨槽资格。

静态字节码转录只支持对应静态命题。官方 Slot/整包运行、CraftBody 生产边界、真实 TCP/库存/MCP 组合与专用游戏效果是不同验证层，见[验证范围](verification.md)。

运行描述符保留公开协议快照原件，在加载时按 Java 1.21.1 的 `RecipeSerializer` 注册顺序修正配方序号。原生目录共 23 项，序号 11 为 `crafting_special_shielddecoration`，15 为 `smelting`，22 为 `crafting_decorated_pot`；公开快照额外的 `crafting_special_banneraddpattern` 会使后续序号错位。依据为官方服务端 JAR `e3bc55693e93cda0188f2e60aea28113fc647c5e85a15fa3d1b347349231b4bb` 中 `cze` 的静态注册顺序，类名对应[官方服务端映射](https://piston-data.mojang.com/v1/objects/03f8985492bda0afc0898465341eb0acef35f570/server.txt)。[配方包回归](../tests/recipe-wire.test.js)通过正常包体入口核对全部 23 个序号的读取与写出。

## 依赖与资源

根依赖及传递闭包见[完整清单](dependencies.json)，版本和完整性以 lock 为准；协议研究使用独立锁定闭包，不能隐式变成生产依赖。运行代码只使用经准入的公开入口，禁止 Mineflayer、Pathfinder、私有模块和内嵌高层实现。

第三方代码、数据和研究材料保留原通知及许可条件；项目自有源码与文档采用 Apache License 2.0，见根目录 [LICENSE](../LICENSE) 与[许可通知](../LICENSE-NOTICE.md)。Viewer 仍需在其实现进入发行范围前固定可重建上游、WASM、素材和构建依赖的完整来源与分发权利。

会话/维度代次、来源身份、解码预算、固定安全规则、失败原子性与治理义务属于产品技术内容，必须保留并与实现和测试一致。
