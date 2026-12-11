# Component 文本上下文与 FLAT

[文本展开](../../src/adapters/minecraft/componentText.js)执行 Java 1.21.1 的无世界 getString；[FLAT 入口](../../src/adapters/minecraft/componentFlat.js)读取外层字符串并以同一预算解析内层 JSON。[文本/实体 Hover](component-hover.md)已通过这些入口组合；ItemStack、完整 RegistryOps、默认资源分发及权威观察继续按[领域契约](component-domain.md)装配。

## 语言与上下文

[loadComponentLanguage](../../src/adapters/minecraft/componentLanguage.js)使用独立初始化预算读取完整 JSON 映射。模板接受 String、Boolean、Number；数值保留原词素，不经过盒装转换。Null、List 和 Map 值为语言加载硬失败，不能因该键未被使用而跳过。数字格式按官方规则将 %d/%f 及其序号、宽度、精度形式归一为 %s；普通 fallback 不归一。

语言及上下文均使用私有签发的冻结句柄，Map、缓存与供应端口由其所属实例持有。复制、Proxy、访问器及未签发对象不能替代句柄。createComponentTextContext 必须装配真实签发语言；默认按键供应者实际构造 literal 组件。外部同步 resolver 为名称返回 Supplier，Supplier 用当前请求预算返回完整签发组件。

setComponentLanguageTemplate 直接更新已加载 Map 的文本，保持语言身份；它不再执行加载归一。资源重载创建新语言，并经 replaceComponentTextLanguage 切换。replaceComponentKeybindResolver 只影响尚未取得 Supplier 的按键内容；已有内容继续调用其首次取得的 Supplier。

各 Bot 的适配器分别持有语言、上下文及可变端口，不使用全局 Language/resolver 切换。源、配置与资源许可由适配器装配时核验；源码不内嵌完整官方语言资源。

## 无世界文本行为

| 内容 | 展开 |
| --- | --- |
| text | 原始 UTF-16 |
| translatable | 当前语言模板，缺键时用 fallback，再用原 key |
| keybind | 首次缓存 Supplier，之后每次访问仍调用它 |
| selector | 原始选择器表达式 |
| score、nbt | 空内容；siblings 继续依序贡献文本 |

Style、click、hover 和 separator 不贡献字符。文本展开不执行实体查询、分数或 NBT 读取；世界 resolve 使用独立端口。

翻译完整分解 %s、%N$s 与 %% 后，才访问所选 Component 参数。显式序号不推进隐式游标；零序号、signed32 溢出、越界、未知格式及残留百分号回退整个模板。数值参数在分解时按 Java 类型格式化；Component 保留引用，按文本遍历次数访问。格式失败不吞掉预算、来源或供应端口硬错误。

分解缓存绑定内容对象及 Language 身份。修改同一语言 Map 不更新已缓存分解；更换语言身份重新分解，包括此前无效模板的原文缓存。按键缓存独立于语言缓存。缓存属于文本上下文，不跨上下文共享可变状态。

## 完整状态、请求预算与恢复

[领域入口](component-domain-decoding.md)只在根完整成功时签发完成标记；marker 不来自公开字段。createComponentLiteralDomain 直接构造完整 literal，并持有输入文本。partial 仍有领域身份，但没有完成标记。

expandComponentTextForDecode 使用原父预算，可用于 legacy 的 partial 映射；数据失败仍由原 CODEC 保留。独立 expandComponentText 只接受完整根值，在新请求预算中持有冻结领域结构和实际使用的旧缓存；它不改绑 raw Ops，也不消耗或重启原来源预算。

持有量按冻结字段结构计费，复用对象只计一次。新模板切片、格式化、part、缓存记录、任务、执行帧及最终输出在生成前预占；失败不返还额度。文本遍历使用显式程序，nested 在正常、预算和供应故障下均释放原 scope。同预算供应端口重入拒绝，循环 Supplier 在 512 层硬停止。

普通供应回调必须同步，且返回真正的 Supplier/完整组件。返回或抛出数据失败按纯构造故障处理，不能成为游戏数据回退；Promise、Proxy、伪签发结果和异步回调拒绝。原硬异常继续传播，失败不缓存假 Supplier。供应调用的异常在私有来源记录中标记，旧式 Hover 不能按其可变属性或 Java 异常类型将供应故障转换成数据失败。

输出保留 NUL、换行、格式字符与孤立 surrogate。跨组件边界形成的代理对按拼接后的真实 UTF-8 字节预占，不能直接相加各碎片字节而多算两字节。

## FLAT 入口

decodeFlatComponentDomain(ops,input,maxLength,textContext) 先用原 Ops 读取 String，按原 UTF-16 length 检查 0..maxLength，再用同一预算解析 JSON、创建 JsonOps 并调用真实 Component 入口。默认 maxLength 为 Integer.MAX_VALUE；32767 仅在调用处明确指定，不能当成全局 Component 长度。

JSON 语法失败为字段数据失败；源、预算、NumberFormatException、构造及缺失物品/文本端口硬错误保持传播。签发 textContext 传入内层 Component 及全部 Hover 递归。切换表示不返回额度。当前入口使用 plain Ops，不能用复制 provider 字段宣称具备完整 RegistryOps；物品与 Hover 互递归接入时保留真实 provider 身份。

## 验证与资源接入

[正式回归](../../tests/component-text.test.js)复用[280 项官方参考](../../research/protocol/component-text-java-1.21.1.md)中的 258 项：三项语言硬失败、51 项解码数据失败、九项解码硬异常、191 项成功展开案例和四项供应故障。三个缓存场景共核对十个步骤；全部 16 项 FLAT 输入参与。UTF-16 文本、factory/supplier 次数和异常时点分别比较。

15 个显式 Java 构造、五个非空 Hover 相关输入与两个输入阶段守卫继续按各自范围核验，不作为当前完整 Component 验收。便携默认语言夹具只固定本参考实际使用的 block.minecraft.stone=Stone，来源为官方 en_us.json 的 6881 项资源，摘要见原参考；它不代替正式默认资源的完整装配。

[边界回归](../../tests/component-text-boundaries.test.js)覆盖身份缓存、多上下文、原来源预算不变、partial 准入、供应重入/循环、签发隔离、UTF-16 拼接、精确额度、FLAT 原文范围和异常恢复。独立官方复跑保留固定输入、运行时、许可和完整字节；编译使用新目录、javac --release 17，清除外部 JVM/classpath 注入，UTF-8 严格读取只归一 CRLF。

正式资源进入阶段须落实来源及许可、1.21.1 身份、完整加载与 Bot 所有权，再接入配置和发行流程。物品 Hover、ItemStack 与专用 Java 场景未验收前，真实游戏保持未验。
