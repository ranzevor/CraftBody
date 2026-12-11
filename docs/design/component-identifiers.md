# Component 标识读取

本契约定义 Java 1.21.1 Component 的资源名称、十六进制整数及实体 UUID。完整内容族、Style、click/hover 和物品组件使用[领域依据](../../research/protocol/component-java-1.21.1.md)，NBT Tag 由[读取端口](component-nbt-ops.md)持有。

## 资源名称与字段预算

[resourceLocationSeparator](../../src/contracts/resource-location.js)先校验完整原始字符串并返回首冒号位置，不生成 namespace/path 子串。领域先用它确认合法字符，再预占子串与规范文本的实际节点和字节，最后生成名称；合法字符均为 ASCII。parseResourceLocation 复用该词法入口，执行官方 ResourceLocation.CODEC 的解析：首个冒号拆分 namespace/path，缺省或空 namespace 补 minecraft；path 可以为空。namespace 仅允许 a-z、0-9、下划线、点和连字符；path 另允许斜杠。只接受原始字符串，非法字符、换行、多个冒号及对象转换均拒绝。

[Style font](component-style.md#生成与预算)使用校验后的分隔位置，在切片和拼接前预占生成额度；NBT 的 storage 同样由所属 CODEC 持有来源、生成文本与计算预算。入口不附加网络字符串的 32767 字符限制；网络 NBT 字符串长度由[modified UTF-8](../../research/protocol/mutf8-java-21.md)的 u16 字节长度约束。

原有 resourceLocation 继续校验 raw 长度不超过 32767；canonicalResourceLocation 继续接受可由该 raw 生成的规范名称，最大 32777。Component 的长规范名不能再次交给网络 canonical 校验。是否要求名称存在于注册表由对应 CODEC 的查找端口决定。

## Java 十六进制整数

[parseJavaHexInteger(value,width)](../../src/contracts/java-hex-integer.js)固定 radix16 与 signed32/64，返回 BigInt。只接受原始字符串及 32/64 位宽度；允许首位 ASCII 正负号和任意数量前导零，数字缺失、空白、其他字符或超界拒绝。

数字按 Java 21 Character.digit(char,16) 读取 UTF-16 单元，包括 ASCII、全角十六进制字母与 BMP 十进制数字。补充字符的代理单元没有数字值。长度和计算预算由字段领域持有；颜色使用 signed32 后再核对 RGB 范围，UUID 的各组先读 signed64 再截位。

## 实体 UUID

[parseJavaUuid](../../src/adapters/minecraft/componentUuid.js)按 Java UUID.fromString 接受最长 36 个 UTF-16 单元、五个十六进制分组。分组可缩短、带 ASCII 正号或超出最终组宽，只要 signed64 解析成功；随后按 32/16/16/16/48 位截取。返回标准 8-4-4-4-12 小写字符串，保持全部 128 位，不附加 UUID 版本或 variant 限制。

decodeComponentDomainUuid(ops,input) 是 UUIDUtil.LENIENT_CODEC 的领域入口，接受[已签发 DomainOps](component-domain.md#领域源端口)的 JSON/NBT 输入并沿当前累计预算读取。数值分支优先：取得列表后先检查全部元素的 Number 类型，全部通过后才按顺序转换最多五项 intValue。少于四项为无 partial 数据失败；恰好四项完整成功；多于四项仍为数据失败，保留前四项组成的 UUID partial。第五项转换的硬异常停止整个解码，第六项不会执行 intValue；第六项非 Number 则在前置类型检查时拒绝，任何数值都不开始转换。

数值分支数据失败时，使用 control.withAlternative 尝试字符串。字符串遵循上述 Java 规则；第二完整成功优先，双失败保留数值分支 partial，否则按官方双分支结构合并说明。source Ops 的类型说明和 UUID 字符串格式错误使用项目字段分类，完整值、partial、错误顺序与硬异常阶段分别核对。JSON/null、NBT 数值宽度与一次包装解开保持各源端口语义。

UUID 的临时分组、至多五项整数数组、首四项 partial 副本、十六进制/补零/分组文本及规范输出在分配前预占节点与 UTF-8 文本；类型检查、整数解析、构造、冻结与失败继续累计工作量。预算、来源、外来 Ops/Tag、Proxy 与工程错误不转为数据失败，也不能被字符串分支或可选字段吞掉。

原 decodeComponentUuid(ops,input) 保留独立 NBT 辅助契约：字符串优先，数值集合预先要求四项，再逐项转换；数量或格式错误抛 ComponentUuidError，错误长度不生成大列表视图。它不提供领域 CODEC 的数值优先、长集合 partial 或双分支失败组合，完整 show_entity 使用新的领域入口。原始输入保留在各源树，规范 UUID 用于领域比较。

## 验证与接入

[资源回归](../../tests/resource-location.test.js)覆盖词法、65535/65536 字符来源、网络旧边界及无对象转换；[UUID 回归](../../tests/component-uuid.test.js)对照[Java 21 独立探针](../../research/protocol/probes/ComponentUuidProbe.java)的 96 组结果及全部 65536 个 UTF-16 单元。固定输入、运行时摘要、方法偏移和复跑入口见[标识证据](../../research/protocol/component-identifiers-java-1.21.1.md)。

[领域 UUID 官方参考](../../research/protocol/domain-uuid-java-1.21.1.md)、[正式对照](../../tests/component-domain-uuid.test.js)和[边界回归](../../tests/component-domain-uuid-boundaries.test.js)分别覆盖真实 UUIDUtil/EitherCodec、同预算组合与额度停止。

这些读取函数不执行实体、物品或组件注册查找。完整 show_entity 还需类型注册与可选名称 Component；show_item 还需 ItemStack 和持久化组件准入，按[原语验收](../acceptance/minecraft-primitives.md)继续装配。
