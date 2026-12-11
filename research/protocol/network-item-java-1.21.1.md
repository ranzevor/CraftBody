# Java 1.21.1 物品网络官方观察

目标固定为 Minecraft Java Edition 1.21.1 / protocol 767 / DataVersion 3955。探针直接调用官方持久化 CODEC、ItemStack.OPTIONAL_STREAM_CODEC、ClientboundContainerSetSlotPacket.STREAM_CODEC 和 ClientboundContainerSetContentPacket.STREAM_CODEC；不启动客户端/服务端，不连接真实服务器。

[探针](probes/NetworkItemProbe.java)、[输入/输出](reference/network-item-java-1.21.1-observations.jsonl)、[负例](reference/network-item-java-1.21.1-negative-observations.jsonl)、[46槽观察](reference/network-item-java-1.21.1-window-observations.jsonl)、[翻译参数显示边界](reference/network-item-java-1.21.1-display-observations.jsonl)、[深层/转义文本](reference/network-item-java-1.21.1-display-depth-observations.jsonl)和[来源清单](reference/network-item-java-1.21.1-sources.json)保留固定身份。执行使用已有 Temurin 21.0.12.1+1 JRE；编译器为已有 javac 25.0.2，指定 --release 21。Java 堆限制 512 MiB。

## 实际结果

- repair_cost：-1、INT_MIN 和 JSON 2147483648 失败；0、1、INT_MAX、4294967296→0 与 -0.5→0 按 Java intValue 语义成立。
- SINGLE：根 count 被忽略，charged_projectiles 内的 FULL 子项仍保留 count=7；子项非法可选 count 依官方 CODEC 回退为1，不可误写为一概拒绝。
- 十三个独立 custom_name Slot 向量：基础组的 StringTag literal、带颜色/extra 的 CompoundTag，显示组含 255、256、257 个原始翻译参数的名称，以及深层组10至16条 extra 边和60000个反斜线的名称。完整 Slot 和 SetSlot 包体均由官方 CODEC 产生，官方读取后 remaining=0，重编码逐字节一致。
- 官方 ContainerSetContent 读取46槽与空 cursor，前两槽均为 custom_name；完整消费74字节，逐字节往返。
- 73个截断及另外的未知组件、字符串长度与嵌套负/巨大长度反例直接进入官方 Slot decoder。巨大列表在官方2MiB NBT记账时拒绝。合法 Slot 附带一个尾字节时，官方子codec留下 remaining=1；生产包边界另行要求整包完整消费。

五组共102项：12项基础观察、78项截断/变异/尾字节观察、1项46槽上下文观察、3项参数显示边界观察和8项深层/转义显示边界观察。同一 Slot 在不同包上下文出现不算新增独立 Slot 向量。包 codec 观察针对包体；测试附加的0x15/0x13包ID来自固定协议描述，不声称运行了官方整连接协议分发器。

[无私有来源桥时的回归](../../tests/network-custom-name-reference.test.js)将官方包体送入生产 packetBoundary 和库存归约，检查往返、失败恢复及两个 unresolved 槽的独立 source.slot。[私有来源链回归](../../tests/network-item-sources.test.js)还通过真实协议生命周期签发 Packet/Stamp，验证字节捕获、来源绑定和 materialize；受支持 custom_name 可成为 resolved，两槽各自保留来源。来源清单的 inventoryCustomNameComplete: false 描述官方探针本身的范围，不代表生产私有来源链未实现，也不保证所有组件组合均受支持。

[实际 TCP 回归](fixtures/minecraft-connection-driver.test.mjs)通过生产 ConnectionDriver、领域归约、库存和 MCP 字节入口，验证两个 Bot 隔离以及 item、inventory、equipment 三个处理器的公开结果契约。玩家观察保留网络 max_stack_size 的有符号32位值；持久化 CODEC 的1至99边界不变。显示限额按每个 Component 和原始翻译参数共同计数，最多256节点、深度16；255个原始参数加根节点可显示，256/257个参数仅将名称降级为 unavailable，已解析的物品身份与库存仍可观察。名称 JSON 深度还须不超过24，以容纳最深的库存和 MCP 外壳；深层或长转义文本超限也只降级名称。本次观察共用4000节点、60000编码字节的显示预算，46次 SetSlot 累积的全背包仍可观察各槽身份。此显示投影不是持久化或写入资格。

单次窗口的共享 Component 解码预算独立于显示预算，固定为262144节点、2097151文本字节、4194304工作步及深度512，实际中间表示转换也计费。将46份255参数名称集中装配为一次窗口更新会触及节点上限并原子拒绝；不能用分次 SetSlot 的通过结果声称该窗口也已通过。这是当前本地资源边界，尚未证明所有原版合法大窗口均可消费。

这些测试均不启动 Minecraft 客户端/服务端，也不能代替真实游戏或完整玩家能力验收。

## 复跑

```sh
npm run reference:network -- --java /path/to/java21 --javac /path/to/javac --client /path/to/client-1.21.1.jar --mappings /path/to/client-mappings.txt --libraries /path/to/libraries
```

可添加 --group display-depth 仅复跑该组，未指定时按来源清单运行全部组。工具先核固定官方输入和探针身份，再编译并直接运行每条向量。每次输出到新建 var/tmp/network-item-reference-* 目录，记录命令和原始输出；不下载或安装任何内容。外部二进制和既有第三方通知保持原许可边界。
