# Java 1.21.1 Component 内容与递归官方参考

[原创探针](probes/ComponentDomainProbe.java)直接执行官方 FULL Component CODEC，反射读取六类内容、原始 Style、完整 siblings、递归参数和 separator，并保存实际 DataResult partial。输入使用 plain JsonOps/NbtOps；参考没有执行编码、getString、世界 resolve、非空 Hover 或 ItemStack。

## 文件与身份

- [输入](reference/component-domain-java-1.21.1-inputs.json)：239 个既有文本参考中的 JSON/SNBT/wire 解码输入及 98 个新增边界。
- [官方结果](reference/component-domain-java-1.21.1-results.jsonl)：337 个解码状态、完整领域快照、真实 partial 和穿透构造的硬异常。
- [来源](reference/component-domain-java-1.21.1-sources.json)：固定 client/mappings、30 个 JAR、五份许可、三份原创探针及 46 个实际运行 class 资源。
- [独立复跑器](../../tools/replay-component-domain-java-1.21.1.mjs)：固定六文件摘要，新目录编译三探针，逐对象及 LF 字节比较。

探针复用已冻结 StyleEventsProbe 的字段快照，以及 ComponentTextProbe 的 SNBT、匿名 NBT 和 ASCII 输出辅助方法。既有输入只保留解码所需的 name/mode/input；Language/resolver 场景配置不参与本批快照，不能据此证明文本展开。

运行时为 Eclipse Adoptium Java 21.0.12.1+1-LTS。Minecraft/Java 类 major 65，DFU 8.0.16 major 61，Gson major 51，Brigadier major 52；三份原创探针使用 javac 17 --release 17 与 UTF-8，main class major 61。外部 classpath/JVM 注入环境变量在复跑时清除。

| 文件 | 字节数 | SHA-256 |
| --- | ---: | --- |
| ComponentDomainProbe.java | 10055 | 2f41dfc5cbd538e5a10c00d753e738269b76758df3d72b8457094fbebf2c2500 |
| StyleEventsProbe.java | 17415 | 71178dd0dcf60f6a2102e583aec70fc1e7b313bf1e7f1d816800d6947187ece4 |
| ComponentTextProbe.java | 17151 | 177c468e8e89322e06bdd03b09e32a0bcbb8b33b44d264e1fdde916ac8e19e1b |
| inputs.json | 49879 | 6100cf15422ec92f886ff443d3311362a6cedcd433ef4f030f4f675badef32f6 |
| results.jsonl | 241700 | ac60c8f9c0a58d312659e5ed0c13291b07a114acf32eef0b471946b5f17a4ebe |
| sources.json | 22527 | 039bca776686e48dcbed79b5fe1e9fd4015e54715a7f7b680486bfe912bdebd2 |

许可复用 research/protocol/license-notices/sources/java-item-recursive-1.21.1/ 的 mappings 头部、DFU/Gson/Commons Lang LICENSE 与 Commons Lang NOTICE。官方 JAR 和完整 mappings 由复跑者提供，参考仅归档原创探针及固定行为数据。

## 对照范围

242 个完整成功、84 个数据失败及 11 个硬异常；数据失败中 22 个带真实 Component partial。337 项输入及快照均完成读取。硬异常分别保留 NullPointerException、NumberFormatException 与 StringIndexOutOfBoundsException，不改成普通字段失败。

快照保存各内容的全部原始字段、Style 十字段及其身份/getter、完整参数/兄弟/分隔组件和 literal 折叠。Java 数值参数保存类型、规范文本及 Float/Double 原始位；实现对照不将 NaN payload 位作为准入要求。

新增边界包括：

- 根列表全部失败、首/末 partial、首项既有 siblings 与 Style、单项列表复制。
- typed 无回退、fuzzy 丢弃 partial、内容/extra/Style 共同失败及构造硬停止。
- 翻译 primitive 先完整转换、null 容器、literal 折叠、显式 false/空串/font、宽松 fallback。
- selector 严格 separator、nbt 宽松 separator/interpret、typed/fuzzy 三数据源及资源名称词法。
- score、selector、entity/block 源与 NBT 路径的原前缀构造、语法回退及越界异常。

表达式快照只记录 compiled 是否存在，完整 AST 继续按既有独立 parser 参考核对。本批不观察对象复用关系或深层 Java CODEC 的宿主栈上限；项目 512 层显式执行栈另由边界回归验证。

官方 xb$a.decode 的六分支全部失败时返回 No matching codec found；不能交付末分支错误或 partial。根 Either、非空验证及 record 的错误组合保持独立。实际部分结果继续构造可观察快照，不改变此前的数据失败。

## 复跑与实施验证

在项目根运行：

```text
node tools/replay-component-domain-java-1.21.1.mjs --client <client-1.21.1.jar> --mappings <client-mappings.txt> --libraries <30-JAR-directory> --java <Java21-executable> --javac <javac-executable>
```

输出保存于系统临时目录下的 `craftbody-reference/component-domain-java-1.21.1-replay/`。固定输入、探针、结果、来源、库、许可与实际 class 身份先验证，再比较全部对象和 JSONL 字节；仅将 Windows CRLF 归一为 LF，额外 BOM、裸 CR 和非法 UTF-8 拒绝。

[正式回归](../../tests/component-domain.test.js)核验完整领域快照、partial 与硬异常类；数据错误原文留在参考中，组合顺序由专用边界和 CODEC 回归核验。[解码程序回归](../../tests/component-codec-program.test.js)验证签发、纯构造、错误传播及 scope，[领域边界](../../tests/component-domain-boundaries.test.js)验证深度、生成额度及来源隔离。完整 Component 其余依赖与 M2 实机验收继续按[领域契约](../../docs/design/component-domain.md)实施。
