# Java 1.21.1 HoverEvent 参考

[探针](probes/ComponentHoverProbe.java)直接运行官方 HoverEvent、Style、Component 与 FLAT CODEC；[来源清单](reference/component-hover-java-1.21.1-sources.json)固定客户端、映射、依赖、运行时核心类、探针与第三方许可。输入和结果分别为 [JSON](reference/component-hover-java-1.21.1-inputs.json)及 [JSONL](reference/component-hover-java-1.21.1-results.jsonl)。

584 项输入包括 JSON、合法 SNBT 和 19 项匿名网络 NBT。结果为 395 项完整成功、189 项数据失败，其中 52 项含真实 partial。快照保留组件内容、原始十字段 Style、EMPTY/getter、siblings、参数及 separator；Hover 保留 action、允许标志、实体类型、UUID 和递归名称。错误保留官方原文，文本上下文记录 factory/Supplier 调用次数。

覆盖固定 130 项实体目录、现代与旧式整个 dispatch 的优先级、UUID 数值 partial、名称宽松字段、未知类型回退、旧式 CompoundTag 空串读取、名称数据失败后的类型/UUID处理，以及 JSON/SNBT/Java 异常转换时点。语言和按键上下文通过官方加载及供应端口建立；旧式 show_text 不触发文本展开。

探针复用冻结的 StyleEventsProbe 颜色/点击快照及 ComponentTextProbe 的匿名 NBT/ASCII 辅助；Component 结构快照来自已冻结 ComponentDomainProbe。原三个探针及既有参考保持原字节，来源清单同时记录其身份。编译使用 Java 17 字节码，执行使用固定 Java 21；新编译目录和运行时资源摘要防止陈旧类或外部 classpath 替换。

独立复跑：

~~~text
node tools/replay-component-hover-java-1.21.1.mjs --client <1.21.1 client.jar> --mappings <client mappings> --libraries <来源清单的jar目录> --java <固定Java21可执行文件> --javac <支持--release 17的javac>
~~~

复跑校验全部来源摘要、运行时身份、完整 JSON 对象及 LF 字节，仅归一平台 CRLF；输出保存于独立 var/tmp 目录。正式[领域对照](../../tests/component-hover.test.js)逐项比较签发值、partial、错误类别与组合顺序、供应时点；[边界回归](../../tests/component-hover-boundaries.test.js)另核对项目预算和来源约束。

show_item 的完整 ItemStack 载荷另行实施。本参考包含其缺载荷的数据失败，不证明真实物品解码或游戏服务端行为。原版异常文本与内部类名用于工程对照，不进入玩家 MCP 结果。
