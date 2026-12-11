# Component CODEC 分支控制

[createComponentCodecControl](../../src/adapters/minecraft/componentCodecControl.js)将字段缺失、数据失败和工程故障分开，供 Component、Style、事件、物品组件与递归 payload 共用。字段默认和分支顺序按[Java 1.21.1 CODEC 依据](../../research/protocol/component-java-1.21.1.md)选择；所有尝试使用同一[领域预算](component-decode-budget.md)。

## 失败分类

ComponentCodecDataError 表示已检查输入不符合当前 CODEC。原始说明由私有记录保存，公开 message/code/partial 改写不能改变组合结果。只有构造器签发的原实例能够触发宽松默认或 alternative；伪造原型、代理包装和外来错误直接传播。处理器同步返回 Error 也视为失败，不能将附带 partial 的错误当成完整结果。实际使用的默认值与普通结果经过同一准入，Error、Proxy、Promise 与生成器迭代器不能成为成功结果。

NBT 类型不匹配通过 nbt 包装转换为数据失败。[NBT Ops](component-nbt-ops.md)保存错误签发时的 code/message，分类与说明不读取后来改写的属性。外来 Tag、畸形源树、资源耗尽、失效注册代次和 TypeError 仍是硬错误；回退不能掩盖这些故障。

legacy hover 对应的Java异常转换在[领域入口](component-domain.md#hover-与表示转换)执行；控制层不将硬错误一概转为数据失败。

partialFailure 签发的 partial 与派生组合错误绑定当前预算；同预算的另一个 control 可组合，跨预算读取、返回、默认或回退均硬拒绝。普通错误构造器不签发 partial，不能通过添加属性获得部分结果。

map 的 mapper 与 record 的 constructor 是纯构造回调。它们抛出或返回已签发的数据错误、可转数据失败的 NBT 类型不匹配时，封装为 ComponentCodecCallbackError，保留 cause；外层 nbt、默认或 alternative 不再吞掉它。其他硬异常保留原实例。flatMap 的 next 是解码器，采用裸完整值／签发错误模型；裸值对应成功结果内的值。官方 next 返回 null DataResult 与这里返回完整裸值 null 是不同位置：完整成功链允许裸值 null，原链已有 partial 时将裸值 null 变为 partial 会硬失败。

注册表处理器需要自行区分有效上下文中的未知条目与失效上下文。前者按字段 CODEC 签发数据失败，后者原样传播，不能借默认值继续使用旧配置。

## 组合接口

| 接口 | 完整结果与失败行为 |
| --- | --- |
| attempt(decode) | 验证同步处理器、计费并执行；返回 Error、Proxy 或 Promise 拒绝 |
| nbt(decode) | 复用 attempt，只将签发时的 NBT 类型不匹配转换为数据失败 |
| required(input,decode) | undefined 为缺少必需字段；其他输入进入处理器 |
| optional(input,decode,defaultValue) | 仅 undefined 使用裸默认；字段存在时任何失败都传播，不生成 Optional 包装 |
| strictOptional(input,decode) | 缺失签发 Empty；完整值签发 Some；数据失败仍为错误并保留原解析结果对应的 Empty/Some partial |
| unwrapOptional(token) | 私有签发及同预算检查先于字段读取；Empty 返回 undefined，Some 返回原值引用 |
| lenientOptional(input,decode,defaultValue) | 缺失或显式数据失败使用默认；其他错误传播 |
| orElse(decode,defaultValue) | 仅显式数据失败使用默认；false、0 等真实结果保留 |
| alternative(first,second) | 首分支数据失败才进入第二分支，首个完整成功即返回 |
| withAlternative(first,second) | EitherCodec 的第二完整成功优先；双失败先保留首 partial，再保留第二 partial，均无 partial 才合并私有消息 |
| fuzzy(decoders) | 一至六个有序分支，依次寻找完整成功；全部数据失败后生成统一的无 partial 错误，丢弃各分支的错误及 partial |
| typedOrFuzzy(typeInput,typed,untyped) | typeInput 非 undefined 时只执行 typed；typed 失败不转 fuzzy |
| nested(decode) | 进入一层预算递归，成功或异常均在 finally 中释放 |
| partialFailure(message,value) | 签发同预算的错误与 partial；value 不得为 null/undefined，字段端口负责生成和计费 |
| map(decode,mapper) | 完整值或私有 partial 进入纯映射；无 partial 不映射，错误始终保留 |
| flatMap(decode,next) | 完整值或私有 partial 进入后继解码；错误消息按前项、后项合并，不提升 partial |
| record(decoders,construct) | 一至十六字段依序解码，数据失败继续、硬异常停止；全字段有值才构造，错误按字段反序合并 |
| list(decodeSource,decodeElement,createRemainder,options) | 同步 source producer 按序提供元素；元素 Pair 的完整值或 partial 收集为列表，余项由所属 Ops 实际物化 |

MapLike 查找的缺失值在 Ops 层归一为 undefined；JSON null 的查找语义由 JsonOps 处理，控制层不将全部 null 当成缺失。false、0、空字符串和空容器的合法性由对应字段处理器判断。

fuzzy 只接受普通连续数组，不允许额外字段、访问器或代理。实际执行的处理器必须为同步函数；要求普通 Function 原型，直接或保留其原型的绑定 async/generator 函数、Proxy 函数拒绝；返回 Promise 或生成器迭代器也拒绝。处理器由工程实现提供，不能执行数据携带的函数。

record 的完整成功字段可用 undefined 表示可选缺省，不接受裸 null。严格可选字段失败的 partial 需要实际 Optional 包装：内部无 partial 时为 Optional.empty，已有 partial 时保留为 Optional.of(innerPartial)。裸 undefined 不能由 partialFailure 签发，也不能保留该错误的构造值。Style 的非短路组合按[字段契约](component-domain.md#style颜色与点击)处理。纯映射的完整成功可返回 null；Error.map 映射 null/undefined 后失去 partial，Error.flatMap 后继完整值为 null/undefined 时硬失败。官方任意 Success(null) 与 null DataResult 的差异见[31项组合参考](../../research/protocol/codec-applicative-java-1.21.1.md)，它们不扩充领域字段的有效值。

内容分支选择与公共字段解码分别组合：[领域实现](component-domain.md#领域值与解析顺序)按内容、extra、Style 顺序继续处理数据失败后的字段；typed/fuzzy 仅负责内容选择，公共字段失败不重新挑选另一种内容。需要 alternative 的整个 payload 显式放进同一个分支函数。

## 显式解码程序

control.program() 创建按预算复用的同步解码程序。map、flatMap、withAlternative、required、optional、lenientOptional、strictOptional、record、fuzzy、typedOrFuzzy 和 nested 使用冻结任务句柄；run 以显式迭代器栈执行。普通读取回调可返回值或真实程序任务，纯 mapper/constructor 只返回实际构造值。异步、生成器及 Proxy 回调不能作为普通处理器。

任务私有身份先于字段读取，同预算不同 control 可组合；复制、访问器、Proxy 和跨预算任务拒绝。生成句柄及帧前预占控制节点，推进继续计工作量。数据失败沿原私有记录处理 partial，字段顺序、反序说明和 Either 优先级与同步组合保持一致；fuzzy 全失败生成统一无 partial 错误。硬错误直接传播，预算耗尽后的回收不再追加工作量而覆盖首错误，nested 的原 scope 在 finally 中逆序释放。

程序 list 只接收源 Ops 已物化的冻结数组，依序完成当前元素后才进入下一项，保存真实 partial Pair 与 failed 并调用所属 Ops 生成余项。它用于无额外长度限制的 Component 递归列表；非空验证在物化后通过 flatMap 执行。原同步 list 的 producer、上下界及其他输入契约继续独立使用。程序不接受输入数据携带的函数。

[组件内容入口](component-domain-decoding.md)用该程序保留原树和预算；[337 项官方对照](../../research/protocol/component-domain-java-1.21.1.md)核对完整值与 partial，[程序回归](../../tests/component-codec-program.test.js)核验 512/513 层、跨 control 签发、纯构造、列表次序、私有失败及额度耗尽。

recover(decode,recover) 为实际领域的窄异常转换保留程序执行时点，恢复回调可以返回同预算任务。进入恢复回调前核验私有数据失败及预算归属，预算错误直接传播；具体 Java 异常捕获范围由 [Hover 入口](component-hover.md)按实际来源决定，供应故障不参与转换。

## CODEC 双分支组合

withAlternative 对照 DFU EitherCodec 与 Codec.withAlternative：首分支完整成功直接返回；首分支数据失败后仍执行第二分支，第二完整成功覆盖首 partial。双方数据失败时，优先保留首分支的错误及 partial，其次第二分支的错误及 partial；都没有 partial 时，使用私有失败记录生成 `Failed to parse either. First: <first>; Second: <second>`。任何硬错误立即传播，包括第二分支在首 partial 之后抛出的错误；跨预算失败也不能进入回退。

原 alternative 保留其仅采用第二分支结果的契约。领域 CODEC 按实际组合选择端口，不能用后者抹掉官方双分支的真实 partial。合并说明在拼接前预占一个节点和完整 UTF-8 文本，首/次 partial 复用原错误，不读取其公开 message 或其他属性。[UUID 与双分支官方参考](../../research/protocol/domain-uuid-java-1.21.1.md)及[边界回归](../../tests/component-domain-uuid-boundaries.test.js)核对分支优先级、私有消息、硬异常与预算停止。

## 严格 Optional 字段

strictOptional 对照 DFU OptionalFieldCodec 的 parsed.map(Optional::of).setPartial(parsed.resultOrPartial())。源 MapLike 已将字段缺失归一为 undefined；缺失不执行字段处理器。其他输入先进入处理器，不能将其返回的 null/undefined 当成缺字段。完整空值在 Optional::of 映射阶段硬失败；底层 null partial 在 partialFailure 创建时硬失败，后继字段与构造不能继续。

包装为冻结的 {present:false} 或 {present:true,value}，模块私有记录绑定当前预算。unwrapOptional 拒绝伪包装、复制、访问器、Proxy、已撤销代理和跨预算值，同预算的其他 control 可以解包。Some 引用已准入的原 payload，不重建源值。

严格字段的数据失败使用原解析结果的私有 message 和 partial。内部无 partial 时，最终错误携带 Empty；内部已有 partial 时，先执行 Some 映射及派生错误，再按原 resultOrPartial 生成最终 Some 和新错误。不能把映射后的 Some 再套成 Some(Some)，不能跳过中间生成与预算硬失败。底层 map 已清除 partial 时保留 Empty，flatMap 已替换 partial 时保留新值。

默认字段通过 map(strictOptional(...),token=>unwrapOptional(token)??defaultValue) 投影。false、0、空串和负零保持原值；Empty partial 可以产生默认值 partial，但整体仍为数据失败。完整投影可以为 null，错误投影为 null 会失去 partial，按既有 map 契约处理。原 generic optional/lenientOptional 继续返回裸值或默认，不能代替严格 Optional 包装。

[75 项官方参考](../../research/protocol/strict-optional-java-1.21.1.md)保留严格、默认投影、宽松对照与空值时点。[正式回归](../../tests/component-codec-optional.test.js)核验54项严格/default的完整值、partial、线序、构造次数及硬异常阶段；20项lenient只作官方对照，1项裸null记录字段遵循现有record拒绝规则，不能宣称构造时点与官方相同。必需字段的MapLike缺失说明仅映射到本地缺字段分类，组合顺序保持。[边界回归](../../tests/component-codec-optional-boundaries.test.js)检查私有记录、签发隔离、底层partial变更、默认投影、额度临界值、后继停止与父scope释放。

## 列表 source、元素与余项

list 的 decodeSource 返回同步普通 producer 函数，其签名为 produce(accept)。producer 从已准入的 Ops 冻结列表视图依序调用 accept(input)，调用期间发生的源迭代异常保留原时点；不能先把所有提供过程执行完再运行元素解码。源解码的数据失败仍通过 flatMap 处理，源 partial 中的 producer 可以继续执行并保留前项错误。

producer 必须同步返回 undefined。accept 只在本次调用期间有效，退出即撤销，不能重入当前元素；已发生的元素硬错误即使被 producer 捕获，也不能继续解码或形成成功。producer 自身抛出的签发数据错误属于纯回调故障，转换为硬 CallbackError；它不同于 decodeSource 返回的数据失败。

decodeElement(input,index) 返回最小 Pair 表示 {value}。value 使用自有 data 字段，不读取 getter；同一结构也可作为签发数据错误的 partial。空 Pair 立即硬失败，Pair 中的空 value 先参与已收集数量，再按官方顺序于复制值列表时硬失败。该差异使 partial 的 Pair 包装能够保留 value:null，而不会扩充 partialFailure 本身对裸 null 的准入。Pair 的源尾项由元素适配器处理，ListCodec 的最终余项仍从原始失败/跳过项生成。

options 只接受普通 data 配置中的 min、max，默认为 0 和 2147483647，取值为零至 signed32 上限且 min≤max。成功值和真实 partial 按输入次序收集，元素错误按反序合并；错误对应的原始项按输入次序进入 failed。达到已收集值数 max 后继续接收源，但跳过后继元素解码。

构造顺序固定为：已收集数量检查 min；显式 createRemainder(failed)；检查并冻结 values；构造 {values,remainder}；以原始输入数量检查 max；为最终错误保留该 Pair partial。min 失败覆盖元素错误并跳过余项构造，tooLong 覆盖元素错误并保留 Pair。即使全部成功或源为空，也必须执行所属 Ops 的余项物化；parse 的 map 投影不能省略它。余项回调为纯构造，源子项按原身份复用，新容器由 Ops 计费。

nonEmpty 用独立 flatMap 检查最终值列表；空 partial 会追加 List must have contents 并失去 partial，它不等于 min=1。所有语义逐项对照[56项官方列表参考](../../research/protocol/list-codec-java-1.21.1.md)。这些内部 Pair、错误原文与回调不进入玩家 MCP 参数或结果。

## 预算与回归

每次 attempt 和每次 required/optional 字段判断消耗一次工作量，缺失、默认、数据失败和失败分支均不恢复计数。nested 的 enter 另消费一次工作量，退出只恢复当前深度。fuzzy 结构检查、键枚举和每项描述符读取先消费工作量；最多六项的工程处理器配置不计入领域数据额度。实际源扫描、生成数据和 Ops 读取仍由各自端口计费，控制层不替代这些计数。

Optional 创建前分别预占 Empty 的 3 节点/7 字节键文本、Some 的 5 节点/12 字节键文本；payload 引用不重复计费。Empty 创建消耗4步，Some的空值判断消耗1步，实际创建再消耗6步；strictOptional 字段判断和 unwrapOptional 各消耗1步。已有内部 partial 的映射包装、派生错误、最终包装和最终错误分别累计，失败不回退额度。

map/flatMap 的实际映射消耗一次 attempt 工作量。partialFailure 消耗一次工作量，签发及派生错误在创建前预占一个节点与说明的 UTF-8 字节；多项说明先逐项计费和计算总字节，再原子预占、拼接。record 预检全部字段和构造器后，在任何字段执行前预占两个工作数组的 2N+2 节点；字段与构造分别消耗 attempt，成功、失败和后继硬异常均保留已耗计数。字段及构造回调仍负责自己的源读取、输出生成与冻结。

list 创建三个工作数组前预占节点，每次接收、实际元素解码、Pair字段读取、引用追加及最终冻结前消耗工作。每个实际追加的引用与索引文本分别预占，元素适配器负责其 Pair 与值的生成；错误合并与长度说明沿用私有签发和原子文本预占。source、元素与余项回调使用同一父预算，故障不重置额度。

[列表回归](../../tests/component-codec-list.test.js)用与官方探针相同的受控 source/element/mapper 逐项核对56项结果、partial、错误文本和调用线序；另检查同步回调、过期accept、重入、硬错误吞咽、空Pair/空值、跨预算和累计资源故障。实际余项通过 [JsonOps 构造回归](../../tests/component-json-create-list.test.js)和 [NbtOps 构造回归](../../tests/component-nbt-create-list.test.js)核验；构造与 readList 配合保留 null、类型宽度和单空键包装，来源及生成高度继续按所属端口限制。

[组合回归](../../tests/component-codec-applicative.test.js)核验真正 partial、私有签发与跨预算拒绝、反序错误和非短路线序、纯回调故障、1/16字段边界、空值、全配置预检及累计资源失败。

[控制层回归](../../tests/component-codec-control.test.js)核验严格与宽松可选、partial、数据签发身份、硬错误传播、NBT 原始分类、typed/fuzzy 顺序、公共字段失败、累计预算、512/513 层释放，以及默认结果准入、绑定函数、代理、访问器和预扫描工作量。
