# Java 1.21.1 Style 继承官方参考

[原创探针](probes/StyleInheritanceProbe.java)直接执行官方 Style CODEC 和 Style.applyTo，对照 167 组固定父子输入。读取快照复用已冻结的 StyleEventsProbe 中原始十字段、EMPTY 身份、有效 getter 与 UTF-16 检查；不复制游戏实现。

## 文件与来源

- [输入](reference/style-inheritance-java-1.21.1-inputs.json)：27 个样式档及 167 个父子组合。
- [官方结果](reference/style-inheritance-java-1.21.1-results.jsonl)：子/父解码状态、真实 partial、合并快照及对象身份。
- [来源](reference/style-inheritance-java-1.21.1-sources.json)：client/mappings、30 个 JAR、五份许可、21 个真实运行 class 资源及编译规格。
- [独立复跑器](../../tools/replay-style-inheritance-java-1.21.1.mjs)：固定五文件摘要，新目录编译两份探针，比较完整对象与 LF 字节。

运行身份为 Eclipse Adoptium Java 21.0.12.1+1-LTS；Java/Minecraft 类 major 65，DFU 8.0.16 类 major 61，Gson 类 major 51。两份原创探针使用 javac 17 --release 17 与 UTF-8，主类 major 61。复跑清除外部 classpath/JVM 注入环境变量，使用固定 30 个库和官方 client。

许可复用 research/protocol/license-notices/sources/java-item-recursive-1.21.1/ 的 mappings 头部、DFU/Gson/Commons Lang LICENSE 及 Commons Lang NOTICE。此探针未启动游戏服务器，也未解码非空 Hover/完整 Component 或执行 CODEC 编码。

| 固定文件 | 字节数 | SHA-256 |
| --- | ---: | --- |
| StyleInheritanceProbe.java | 5685 | 4f5eb89e8bca2864d95df0434ba8def1cd8e7e949b82306f402eabe8d554d346 |
| StyleEventsProbe.java | 17415 | 71178dd0dcf60f6a2102e583aec70fc1e7b313bf1e7f1d816800d6947187ece4 |
| inputs.json | 27701 | 3fbbcafad6aaddcdd8e7a05136253c2dd718ab84a06ec1a1005edc813ee45f93 |
| results.jsonl | 311737 | 4db3ba6ca6d13b79014d52669d04601012a413953933055ef681ce7ea341910a |
| sources.json | 18063 | a101daa210b79a7882f87f67287f6de1f0fe49a2244ee49b130726701aba253c |

## 实际观察

子样式 150 个完整成功、17 个数据失败；父样式 153 个完整成功、14 个数据失败。这些数据失败都有真实 Style partial，探针保持其错误和 partial 快照，再用 resultOrPartial 观察 applyTo。167 次方法调用均返回样式；方法返回不改变此前的解码失败。

每组保留 child/parent 的完整十字段、有效 Boolean/font、颜色名称和 RGB、原始点击及文本。merged 使用同一快照，并记录 childIsParent、resultIsChild、resultIsParent、childIsEmpty、parentIsEmpty。

固定组合覆盖：

- 全字段未指定、五个 Boolean 的 true/false、空 insertion 与显式默认 font。
- 命名 red 与同 RGB 的数字颜色，各允许点击动作及完整父样式。
- child EMPTY 返回原 parent，parent EMPTY 返回原 child；二者 EMPTY 保持规范身份。
- 同一个非空对象作为父子时仍创建新结果，不能因相等而复用旧对象。
- child 非 null 字段覆盖 parent；false、空串与显式默认字体同样覆盖。
- 子/父的真实 partial 保留已成功字段；未知字段不改变样式语义。

来源固定 xw 与 xw$b、xy、wx/wx$a、akr、OptionalFieldCodec、RecordCodecBuilder、DataResult/JsonOps、Gson 及核心类身份。方法 xw.a(xw) 先检查两个 EMPTY 快路径，再逐字段选择 child 非 null 值或 parent 值，最后创建新 Style。

## 实现对照与独立复跑

[正式回归](../../tests/component-style-inheritance.test.js)核验 167 项的原始值、partial、getter、UTF-16 和对象复用关系。类型与词法失败采用[字段对照](../../tests/component-style.test.js)的封闭消息分类；父子解码状态分别保留。

在项目根目录运行：

```text
node tools/replay-style-inheritance-java-1.21.1.mjs --client <client-1.21.1.jar> --mappings <client-mappings.txt> --libraries <30-JAR-directory> --java <Java21-executable> --javac <javac-executable>
```

独立复跑比较所有字段与完整 JSONL 字节，仅把 Windows CRLF 归一为 LF；额外 BOM、裸 CR 和非法 UTF-8 拒绝。输出存于系统临时目录下的 `craftbody-reference/style-inheritance-java-1.21.1-replay/`，包括 actual、identity、report 和进程诊断。完整 Hover/Component/ItemStack 互递归和 M2 实机验收继续按对应契约实施。
