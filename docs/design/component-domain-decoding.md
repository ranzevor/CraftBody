# Component 内容与递归解码

[decodeComponentDomain](../../src/adapters/minecraft/componentDomain.js)读取已签发 JSON/NBT Ops，生成冻结的 contents、Style 和 siblings。它支持六内容族、根字符串/非空列表/映射、extra、翻译参数及 separator 的真实递归；[文本/实体 Hover](component-hover.md)与[文本上下文及 plain FLAT](component-text-context.md)已接入。三原型 ItemStack 已通过现代 show_item、custom_name 和 charged_projectiles 互递归；完整 RegistryOps、编码、其他物品与权威观察按[领域契约](component-domain.md)继续装配。

## 模型与来源

领域值绑定原累计预算，复制对象、Proxy、访问器及跨预算值不能替代签发值。requireComponentDomain 检查先于字段读取。contents 和 NBT 数据源由模块内部工厂签发，Style 使用同预算端口；子组件与父组件共享预算、解码程序及可选签发文本上下文，不重新启动解析额度。decodeComponentTask 为 Style/Hover 互递归返回实际程序任务，根入口仍执行完成标记检查。

| 内容 | 保存字段 |
| --- | --- |
| text | 原始 text |
| translatable | translate、可空 fallback、完整 with 参数 |
| keybind | 原始 keybind |
| score | 原始 name/objective、实际 compiledSelector |
| selector | 原始 selector、可空完整 separator、实际 compiledSelector |
| nbt | 原始 nbt、interpret、可空完整 separator、数据源及实际 compiledPath |

数据源保存 entity 或 block 的原表达式及实际编译结果，storage 保存合法规范资源名称。表达式使用既有游标端口，只将其已签发语法错误归为 null，不添加完整消费检查；预算、来源及越界硬异常继续传播。

## 根与字段顺序

根先尝试字符串，再尝试组件列表，最后尝试映射；Either 的完整成功、首 partial、次 partial 与双失败说明保持原组合规则。列表物化后才验证非空，数据失败继续保留真实 Pair、已成功或 partial 元素及实际 failed 余项。根列表复制首项内容和 Style，保留它原有的 siblings 后追加其余项，单项列表也产生新父对象。

映射按内容、extra、Style 顺序读取。type 存在时只执行指定内容族；缺失时按 text、translatable、keybind、score、selector、nbt 寻找完整成功。全部失败生成统一无 partial 错误，不保留末分支说明或任何分支 partial。公共字段失败不重新选择内容族。source 的 typed/fuzzy 选择分别沿 entity、block、storage 执行。

extra 缺失为空列表，存在时要求非空。Style、with、selector.separator 与 extra 的严格可选保持真实 Optional partial；fallback、interpret 和 nbt.separator 使用宽松规则。构造器只在字段均有完整值或真实 partial 时运行，反序合并说明，整体错误不提升为成功。

## 翻译参数与折叠

参数先完整执行源 Ops 的 Java 转换，再过滤 String、Boolean、六类 Number；容器转换不能因后续组件分支而跳过。JSON 列表中的直接 Java null 按 Dynamic 的 empty 入口归一，过滤失败后才尝试 Component；容器内部 Null 和数值构造硬异常不进入回退。

参数数值保存 byte、short、int、long、float、double 的类型与值，Long 保留 BigInt。组件分支仅在 literal、无 siblings、规范 Style.EMPTY 时折叠为 String 类型参数。显式 false、空 insertion、默认 font 和空 sibling 均保留完整组件。

componentDomainCollapsedText 返回原 literal 文本或 null，不执行语言、按键或世界展开。partial 能沿组合构造和检查，但根解码仍抛出其原数据失败，不能发布为完整权威观察。

## 执行与预算

[物品结构入口](../../src/adapters/minecraft/itemStackEnvelope.js)提供 readItemStackEnvelopeTask，供同预算显式程序通过 flatMap 继续消费 FULL、SINGLE、SIMPLE 的结构及原始组件载荷；readItemStackEnvelope 保留同步返回接口，并运行同一任务。count 的普通数据错误仍由原同步 orElse 回退，字段组合、递归 scope 及后继硬错误沿程序传播。结构任务只签发原 Ops 的 envelope，不签发完整 ItemStack，也不开放 show_item 或库存同步资格。

[结构组合回归](../../tests/item-stack-envelope-task.test.js)将 JSON/NBT 原载荷交给真实 Component 任务，核验共享预算、延迟读取、失败传播、签发隔离及 scope 释放。持久化 custom_name 的外层 STRING 规则由统一分派落实；三原型默认组件、有效 Patch 与现代 show_item 由下述受限 ItemStack 装配消费。

递归通过[显式解码程序](component-codec-control.md#显式解码程序)运行，原 Node 调用栈不再随组件深度增长。每个任务句柄及执行帧在创建前预占控制节点；程序推进、查找与操作继续累计工作量。nested 在成功、数据失败、预算耗尽及硬异常下逆序释放原 scope。

新领域记录先预占节点与字段键；输入字符串及已签发叶值复用引用。根列表生成新的 siblings 数组，并预占各索引及引用。storage 在词法校验后、切片和规范文本生成前预占；失败尝试和 partial 不返还额度。

[边界回归](../../tests/component-domain-boundaries.test.js)核验 512 层有效组件、额外一层拒绝、源和签发隔离、精确节点/文本/工作量、重复失败、原前缀表达式及硬错误停止。深度上限保持 512。

## 官方对照与接入条件

[337 项官方参考](../../research/protocol/component-domain-java-1.21.1.md)及[正式回归](../../tests/component-domain.test.js)比较全部原始字段、Style、siblings、递归参数、separator、数值类型/文本/有限值原始位与 literal 折叠：242 完整成功、84 数据失败（22 个真实 partial）、11 硬异常。NaN 不要求保留原 payload 位。

参考对表达式仅记录编译结果是否存在；实际 AST 由既有 selector、坐标和 NBT 路径官方参考分别核验，组合边界另比对原表达式解析结果。该参考未观察 getString、世界 resolve、编码、非空 Hover 或 ItemStack。

根完整成功通过私有标记区别于 partial；独立文本展开只接收完成根，legacy 映射沿原预算保留错误。[584 项 Hover 对照](../../research/protocol/component-hover-java-1.21.1.md)另核对文本/实体互递归、原字段及错误顺序。完整 Component、物品 Hover、ItemStack、RegistryOps 与真实文本资源装配并通过对应场景后，才接入 metadata、物品字段与玩家观察；真实游戏继续按专用 Java 服务端场景验收。

## 可编辑书数据组件

[minecraft:writable_book_content](../../src/adapters/minecraft/writableBookContent.js)提供同步 decodeWritableBookContent 和同预算 decodeWritableBookContentTask。pages 严格可选、缺省为空，最多100项；每页按 Filterable 先现代 raw/filtered 记录、后简单字符串读取，raw 与 filtered 各限1024个 UTF-16 单元。JsonOps 的 null 字段沿已有 getMap 语义视为缺失，列表 null 元素仍失败。字符串叶值无递归，因此复用同步有界 ListCodec；外层任务可由 ItemStack envelope 程序组合，不新增预算。数据失败与 partial 仍保持失败，预算和后继硬错误不回退，所有领域记录冻结并绑定原 Ops。

[专用回归](../../tests/writable-book-content.test.js)对照[既有官方参考](../../research/protocol/item-recursive-java-1.21.1.md)中的9项 WritableBookContent 输入：比较完整成功内容与数据错误类别，不宣称错误文案或官方 partial 全量一致。另测 JSON/NBT 真实 envelope 载荷组合、UTF-16 边界、缺省/无效字段、签发隔离和额度释放。NBT 为本地行为回归，本批官方参考仍仅覆盖 JsonOps。

可编辑书组件已接统一 Patch 分派与三原型受限 ItemStack。书物品本身的默认原型及网络书组件尚未接入；单组件成功或 partial 不取得物品／库存同步资格。

## 装填弹射物数据组件

[charged_projectiles](../../src/adapters/minecraft/chargedProjectiles.js)使用真实 FULL ItemStack 列表，保存冻结的 `items`，按输入顺序保留重复项及每项的 id、count、有效组件和净 Patch。空列表有效，不限制弹药类别或三项数量。子项沿 FULL 的数量读取规则，外层 STRICT 不将子项改成 STRICT；空气与裸物品名称仍是数据失败。子物品默认值与添加 CODEC 的接纳范围由同一 ItemStack 分派决定，未知原型和未实现组件保持硬错误。

`decodeChargedProjectilesTask` 在原显式程序内组合 `list`、子 FULL 任务和来源校验，不启动同步子根或新预算。数据失败保留真实子物品 partial 和后继合法项，失败余项由源 Ops 的 `createList` 构造；后继硬错误立即传播。当前 Patch 聚合与 ItemStack 的 strictOptional 保持数据失败，后继移除与 alias 去重不将 partial 发布为完整成功；预算、来源与能力硬错不被 optional 或 alternative 吞掉。

容器和 Entry 分别私有绑定原 Ops，子物品另绑定精确 input 与 FULL variant。`requireChargedProjectiles` 只核来源；正常返回和失败 partial 均可能具有该身份。子 ItemStack 与 FLAT 内层 Component 的独立根完成资格不由外层成功提升，内外 Ops 来源保持隔离。真实 JSON、可信 SNBT 和匿名 wire NBT 均沿原来源读取；此持久化列表入口不增加网络 Slot 的组件支持。

新增容器与元素 Pair 各在构造前预占 2 节点和 5 文本字节；任务帧、列表、索引、失败余项及子物品继续使用原累计预算。最小 JSON `[{"id":"stone"}]` 从源解析到同步返回累计 150 节点、425 文本字节、308 步；同路径精确边界与差 1、递归深度耗尽、失败不退款和 scope 归零由[专项回归](../../tests/charged-projectiles.test.js)核验。

专项回归复用[既有官方参考](../../research/protocol/item-recursive-java-1.21.1.md)的七项 charged 输入：五项完整成功、两项数据失败，包括空、四项、256 项、count 99、count 0 回退、air 和裸名称。该探针没有记录 charged partial；新增 partial 与互递归用例验证生产组合行为，不扩大官方观测范围。

## 单项物品差量分派

[统一单项分派](../../src/adapters/minecraft/itemComponentDispatch.js)接收原 Ops 签发的 ItemStack envelope 与条目索引；decodeItemStackPatchEntryTask 可由原显式程序直接组合，decodeItemStackPatchEntry 保留同步入口。类型与移除载荷的结构校验由 envelope 承担，分派不接受外部回调替代生产 CODEC。

writable_book_content、custom_name、max_stack_size 与 charged_projectiles 添加项调用各自真实 CODEC；合法移除项只形成移除操作，不要求该类型添加 CODEC 已实现。其余已注册添加项明确抛 itemDataComponentCodecMissing 硬接线错误，在读 payload 之前失败，不能由数据 alternative 或 optional 吞掉。结果保留原条目类型及添加／移除区别，不自行折叠同类型操作，也不合并旧槽状态。[分派回归](../../tests/item-component-dispatch.test.js)覆盖 JSON/NBT 实际组合、缺口硬失败、partial、原索引、签发隔离及预算传播。

requireDecodedItemStackPatchEntry 仅核验同 Ops 来源，partial 也可能有该身份；完整成功必须以程序正常返回为准。此入口只消费单项，不保证同一 envelope 的其他条目有效。三原型持久化 ItemStack 使用下述 raw Patch 全量分派；网络 Slot 使用独立入口。单项结果没有库存 complete 资格。

## 全条目解码与验证聚合

[差量全条目入口](../../src/adapters/minecraft/itemPatchEntries.js)通过原同预算程序逐项调用上述生产分派。decodeItemStackPatchEntriesTask 保留源 Ops 的条目操作列表；数据错误保留真实 partial 并继续后继条目，未装配 CODEC 等硬错误立即传播。即便同类型后项是移除，也不能跳过前项添加的真实解码。空列表正常成功，不附加默认组件。

同步 decodeItemStackPatchEntries 仅在独立根正常返回后签发私有全条目完成标记，requireCompleteItemStackPatchEntries 核验该标记及同 Ops 来源。requireDecodedItemStackPatchEntries 只核来源，也接受失败映射形成的 partial。显式组合任务仍以程序正常返回区分成功，不自动拥有独立根标记。[专项回归](../../tests/item-patch-entries.test.js)覆盖全量实际消费、后继硬错优先、partial与完整资格隔离、空列表、预算及源隔离。

此聚合保存操作列表。官方同类型添加／移除按“已解码 Map 的迭代次序”后项覆盖，NBT Compound 的 HashMap 遍历不能用原始字节字段顺序代替，详见[官方Patch契约](../../research/protocol/component-java-1.21.1.md#datacomponentpatch)。最终覆盖由下述 raw Patch 与可信 NBT encounter 路径完成；全条目完成标记不证明最终 Patch、物品默认组件、完整 ItemStack 或库存 complete。

### 受限最终 type 聚合（内部中间能力）

`itemDataComponentPatch.js` 新增 `decodeRestrictedItemDataComponentPatchTask` 与同步根入口。它调用现有真实全条目任务，按已解码条目的次序对 type 后覆盖，产生每个 type 一个 optional 值的冻结 entries。entries 只承诺最终 map 语义，不承诺 Java 最终 Patch 的迭代序。来源核验允许失败 partial；`requireCompleteRestrictedItemDataComponentPatch` 只证明此受限入口的一次独立根正常执行，不证明完整 persistence CODEC、默认组件、ItemStack 或库存完整性。旧全条目入口不被替换或降级。

官方 persistence CODEC 有两层不同的控制流：规范 PatchKey 首次有值保留（有值 partial 也占键，无值错误不占键），再按已解码 map 次序对 type 后覆盖。本入口只实现第二层在现有 envelope 接纳域中的聚合。envelope 提前拒绝规范化 alias，尚不支持官方 alias 失败 partial；特别是后遇重复 partial 的错误传播不能简单全累加。raw 同名重复在解析层折叠，与规范化 alias 不同。此研究针对 persistence CODEC，不是网络 STREAM_CODEC。

JSON 接入现有同 Ops、同预算条目任务，后继移除不能掩盖前项数据失败或未实现添加的硬错误。空 NBT 也通过真实 Ops、envelope 和预算签发。非空 NBT 在 payload 解码前抛 `itemDataComponentPatchOrderMissing` 能力硬错误；这不是官方数据错误，也不声称 NBT 错误、partial 或预算消耗等价。非空 NBT 阻断是暂时且可诊断的能力缺口，不能视为完整 CODEC 实现或缩小既定验收目标。

原始 PatchKey alias 与默认构造 NBT encounter 由下述 raw 路径接入三原型 ItemStack；本受限 type 聚合入口保持原接纳范围。有限观测不构成通用 Java HashMap 顺序，同探针复跑不构成独立 oracle。

### raw JSON PatchKey 分派与两层聚合

`itemRawDataComponentPatch.js` 直接消费同 Ops 的原始 Patch map，调用同一真实组件分派，不经 envelope 的提前 alias 拒绝。先按规范 PatchKey（含 `!`）首次有值保留，后按 type 覆盖。无值错误不占键；完整值或 partial 才查重复；重复项仍先真实执行 value CODEC，硬错误不能被去重遮蔽。有值重复只加入重复错误，不追加本项 partial 的数据错误，但保留此前累计错误。因此不能用普通 list 全错误累加加末尾去重替代。

窄组合器 `program.dispatchedMap` 在控制层私有 failure 元数据内实现该分支。key 无值错误按官方 pair 组合出现两次，跳过 value；错误按本项在前、旧项在后累积。key/source partial 暂以明确能力硬错拒绝，当前生产注册键与源读取不产生这种 partial。规范键只支持字符串，值禁止 null/undefined。duplicateMessage 是纯构造回调且必须返回字符串；生产使用静态诊断文本，动态诊断构造如需引入仍须先预占本身文本。与其他受信任构造回调一样，不提供外部业务 decoder 注入。

源必须是冻结、无洞、无额外属性的数组，Pair 必须冻结且仅有自有 key/value 数据字段；先核 Proxy 和描述符，不能触发 getter。remainder 按源序保留失败项的原 Pair 引用，每项一次。Map、数组、Pair、字段、索引与错误消息都计入同预算，先预占再分配；复用叶值不重复计正文。

JSON 原始同名字段在解析阶段覆盖最后值并保留首次字段位置，两个不同 raw 名称归一为同一 PatchKey 则进入本层重复规则。官方新增 4 项差分固定 book 无值错误→合法 alias、合法→无值、partial→无值、remove 无值→合法；同时回归不同值 alias、重复 partial 和 add/remove 双序。诊断类别/顺序与 partial 控制流有覆盖，不宣称诊断文本逐字等同官方 missed-input 渲染。

`requireRawItemDataComponentPatch` 只核同 Ops 来源，失败 partial 也可有身份；完整资格仅由同步独立根正常返回签发。源和组合器外部返回值不能直接签发 Patch。可信 SNBT/匿名 wire 的默认 put 非树桶来源按下述 encounter 路径读取；未知非空 NBT 构造或真正树桶保持能力硬错。其他未装配 addition CODEC 仍硬失败，Patch 完成标记不授予 ItemStack 或库存资格。

### 可信 SNBT 默认构造的 NBT encounter 端口

`readMapEntries` 不再把普通对象枚举当作 NbtOps MapLike。SNBT 真实解析器在成功冻结 Compound 时私有记录首次插入键序、解析预算和默认 put-only 构造类型；重复字段只替换值，数字键也保留真实历史。只有只读来源查询，没有注册器或可提交的顺序凭据。NbtOps 在隔离快照后按同名自有数据属性匹配源/快照，嵌套 list 也转移；每个 Ops 独立缓存，返回 Pair 的值引用本 Ops 快照。

`componentNbtEncounter.js` 仅实现已锁定 JDK21 默认 HashMap 非树桶构造规则：Java UTF-16 String hash、32位溢出与无符号 spread、默认容量/阈值、链尾插入、低高链稳定拆分以及碰撞提前 resize。已有8节点链追加第9项触发 treeifyBin，但容量小于64时实际 resize；同hash第9项到32、第10项到64、第11项才进入本批不支持的树化分支并硬拒绝。不能按桶长直接拒绝，也不能按最终容量排序。来源历史只含首次键序足够的前提是默认 put-only，重复替换不改变结构。

[10项新官方来源顺序参考](../../tests/fixtures/nbt-encounter-reference.json)覆盖两个数字键序、重复夹键与负载边界、低高拆分反序，以及8/9/10/11个同hash前缀。测试逐项比较实际官方 SNBT MapLike 顺序，树化项验证能力阻断；不是仅比较最终语义 map。引用 Minecraft1.21.1、固定Java21.0.12.1与原锁定依赖，未重跑既有66/16/4参考。

raw Patch 入口现使用真实 readMapEntries，同预算可信 SNBT 默认非树桶域可实际解码 add/remove、alias 与已装配书组件。未知非空 Compound、可变 wire 来源、copy/生成构造和树桶仍以 `nbtMapEncounterUnsupported` 硬阻断；空 Compound 仍先核本 Ops Tag 身份。失败或预算耗尽不缓存近似视图，缓存命中也先核身份并计工作。历史数组、索引、来源映射、桶/链、Pair和缓存预占预算，稳定拆分复用链节点，不额外复制正文。

为避免 SNBT→控制层→NBT Ops→SNBT 初始化环，原 NBT 错误类与私有分类移到 `componentNbtError.js`，原 Ops 模块继续 re-export；错误签发身份与类型不匹配转换不变。wire 的可信同步转移、树桶、其他组件、默认组件、递归与库存仍为完整目标依赖，本批不缩小验收目标、不宣称完整NBT或ItemStack。

来源转移只对真实 SNBT 公共解析入口成功返回的私有根执行；常量时间身份探测不读取用户字段。未知旧 NbtData 输入不分配新历史映射或遍历副本，保留既有节点/工作预算边界。将已解析子树手工包装、复制成新根不会凭外观取得来源资格；这类后续copy路径仍须专门可信转移，不放宽签发。

### 可信完整匿名 wire NBT 来源

`readComponentWireNbt(Buffer, budget)` 复用同一 wire 解析内核，内部自行创建 cursor，不接收外部 cursor、回调、order 或来源注册。输入在 Buffer.isBuffer/instanceof 之前逐节点检查原型链：先 types.isProxy，再读取该非代理节点原型，拒绝任何层级 Proxy，原型链硬上限 2048；每节点计共享 step，保留无 Proxy 的 Buffer 子原型兼容。随后核真实 Buffer 并拒绝 SharedArrayBuffer backing；cursor 用 TypedArray 原生 getter 与内部 DataView 读取，不调用实例可覆盖 read/slice/subarray/length/buffer/byteOffset。同步无外部回调读取不复制输入，所有物化值均独立，解析后改原 Buffer 不影响树。

仅私有上下文收集 Compound 首次唯一字段历史，同名重复只替换最后值。完整消费、全树冻结之后才签根，根和每个 Compound 都绑定同一解析预算；列表裸 Compound 的历史也按同名自有描述符转入 Ops 快照。旧 `readWireNbt` 可变结果、手工对象、复制或事后 freeze 不获得此身份。空根也核真实来源预算。各 Ops 来源转移仍走本地/共享双限额，未知旧根不新增来源遍历。

wire 固定字节/节点/步骤上限与组件共享预算同时约束。组件步骤在实际 cursor 操作前计入，真实容器调用共享 enter/leave；所有退出路径清空深度。固定 cursor/View/方法及字段以 48 节点、512 文本字节保守上界预占；其余 Tag、字段、任务、容器/历史/冻结栈及索引按构造前计费。固定数组先验安全乘法、剩余载荷、wire 节点上限，再预占元素和索引。

MUTF 继续按 wire u16 字节长度与 UTF-16 单元解码。预算文本单位是 UTF-8 字节上界：每个读出的 UTF-16 单元为字符和逻辑 builder 共预占 6 字节，最终 join 再预占每单元 3 字节；chunks 引用和十进制索引单独计入。这是保守的解码表示预算，不是 Java NbtAccounter 字节等价或 JS 堆分配精确测量。NUL、补充字符、孤立代理仍按原读取语义处理。历史只引用已计费名称；被重复覆盖的值、坏语法和失败分配的此前消耗不退款。Ops 创建确实另建快照，按现快照规则计第二份表示。

固定 `{a:1}` wire 的解析边界为 89 节点/643 文本字节，Ops 快照加来源转移累计 110/712，首次真实顺序视图累计 141/755；各阶段精确边界及差 1 都有持久测试。语法、尾字节、预算失败不签根，能力和预算硬错误不被 optional/alternative 吞掉，失败不缓存近似序。根来源签发和 raw Patch 完整根成功仍是两种资格，partial 来源不证明成功。

仅增加两项官方离线 wire 差分：重复字段夹键与嵌套 Filterable 列表，复用既有匿名 load 默认 put 路径。当前只覆盖默认 put 非树桶来源；真正 treeify、其他构造、其余组件、默认组件、递归 ItemStack 与库存仍未完成。此入口不是完整 NBT CODEC 或网络 ItemStack STREAM_CODEC。

### custom_name 的真实 FLAT 任务分派

`decodeFlatComponentTask(ops,input,maxLength=2147483647,textContext?)` 延迟读取外层字符串，按原字符串 UTF-16 单元检查长度，复用原预算的 Gson 兼容解析器创建内层 JsonOps，再返回 `decodeComponentTask`，内部不启动同步根执行。即使外层为 NBT/wire，内层 BOOL 等规则仍使用 JsonOps。可选文本上下文只接受既有私有签发对象；未提供时保持 undefined。plain Ops 范围不扩成 RegistryOps。

统一单项与 raw 分派已装配 `minecraft:custom_name`：外层必须 STRING，直接 `{text:...}` 对象是数据错误；这与原 envelope 载荷组合示例不同。Component 值核同预算来源，Entry 额外绑定准确外层 Ops；外部不能提交解码结果自行签 Entry。同预算不同 Ops 可读取同源 Component 资格不等于能互认 Entry。

子任务正常值和错误 partial 都没有独立 Component 根完成标记，Patch 根成功也不提升其中子文本的独立展开资格。原同步 `decodeFlatComponentDomain` 复用同一私有读取逻辑后，仍调用原 Component 根入口，保留既有同步成功资格。数据 partial 经原 map 映射保留失败；alias 首次有值/重复 partial 规则继续由原 dispatchedMap 决定。

新任务帧、内层 JSON 树、Component 与 Entry 沿原累计预算计费，真实 nested 深度受同一 maxDepth 限制，所有退出路径归零。最小外 JSON `"x"` 加 FLAT 任务完整执行为60节点/152文本字节；真实 custom_name Entry 为73/189，其中 Entry 比FLAT额外规范键1节点21字节、Entry4节点16字节和8任务/帧节点。精确边界与差1硬错不退款、不授完整根资格。`show_item`、legacy 缺文本上下文、预算/来源和后继未装配组件的硬错误不被 optional/alternative 吞掉。

只新增四项官方 Patch 差分：结构化内层成功、直接对象拒绝、外NBT内 `bold:1` 数据失败但保留无bold的真实partial、`extra` 坏项失败但保留合法siblings的partial。比较成功/失败类别与实际partial内容，不声称诊断文本逐字一致。JSON/SNBT/可信wire消费者及真实envelope单项均有回归。此 Patch 端口不处理 item_name/lore/书本；三原型默认组件、受限 ItemStack 和库存接入见后文，递归容器与 RegistryOps 仍未接入。

### max_stack_size 显式 Patch 值

统一分派新增 `minecraft:max_stack_size`，复用当前 Ops 的 Java `numberToInt`，转换后才检查 1–99。JSON词素小数先截断再取低32位，NBT Long取低32位，NBT浮点按原截断/饱和转换；没有重新使用JS Number解析原输入。成功只生成原外Ops签发的显式数值Entry，不生成默认或有效堆叠模型。

范围数据错误在真实解码回调中抛出，组件值没有partial；外层dispatchedMap仍可给出空Patch partial。成功工厂的整数/范围检查是硬不变量，不能借纯构造map回调抛数据错误。移除独立读取map payload，不运行addition CODEC。bad→valid alias和反序不误报duplicate，后继缺失组件与预算等硬错继续传播。

新增4项最小官方差分确认JSON99.9→99、100范围失败、true非数字失败、NBT byte1→1。真实JSON/SNBT/wire、envelope单项、alias/add-remove双序、同预算异Ops/伪造隔离与三optional硬错有覆盖。最小外JSON数字1及真实单项Entry合计14节点/57文本字节（源3/17，规范键1/24，Entry4/16，控制任务帧6/0）；差1失败不退款、不签值、depth归零。

此显式 Patch 端口只提供覆盖值，不独立生成默认组件快照、有效值或 ItemStack。三原型默认组件、删除语义、受限 STRICT/ItemStack 与库存接入见后文；Bundle 重量和完整物品目录仍未实现。plainOps 持久化分派与网络 STREAM_CODEC 使用独立入口。

### 三原型默认 max-stack 的同输入消费者

`decodeItemMaxStackProjectionTask` / 同步根 `decodeItemMaxStackProjection` 从同一 Ops 的同一 input 读取非空气注册 id 与真实 raw components，输出冻结的 id/defaultPresent/defaultValue/present/value/maxStackSize/patchState。只覆盖官方 Java 1.21.1 实测的 stone=64、ender_pearl=16、minecart=1；未知合法物品即使显式覆盖也抛 `itemDefaultProjectionMissing`。不读取 count，不授 FULL、STRICT、ItemStack 或库存资格，表也不是完整默认组件 Map。

默认参考 `tests/fixtures/item-default-max-reference.jsonl` 共三物品×四种操作12项，使用既有锁定官方依赖，直接执行 Item.components、kr.fromPatch，并对比 FULL ItemStack 解码后的实际 presence/value/getMaxStackSize。参考 SHA-256 `86d8bde3dd99b1dc74c3987a2ce08194fa0c3b0f5ca5c7e3807acae6eb647940`；探针 SHA-256 `a1e44e314647315dca273f87a0e4f08fee8957ff119c96393d27aa203597fd65`。移除为 presence=false/value=null/getMaxStackSize=1，即使 minecart 默认也为1，仍是 remove；显式等于默认只将本分量 patchState 标为 unchanged，其他组件仍实际解码，不声称全 Patch 为空。

字段先 id 后 components，record 继续执行后继字段，所以 invalid id 不能掩盖后继未实现组件硬错。只有两个字段都具有完整值或真实 partial 时才进入默认查询与结果构造。components 真缺失使用私有 missing 标记；存在值直接进入 raw Patch 任务，JSON null 也保留为存在的非 map，不能经 strictOptional 的空 partial 伪造成缺失。存在非 map 无 projection partial；真实空 Patch partial 可以映射为失败的默认投影。未知默认能力错误、源错误与预算错误均不被 optional/alternative 吞掉。

结果私有绑定精确 Ops、原 input 身份和 id，没有公共拼接默认与 Patch 的入口。require 只验证来源，真实 partial 也可有来源；requireComplete 只验证此受限投影曾由同步根完整成功。显式任务和失败 partial 不签完成，也不提升子文本或 Patch 的根资格。NBT 复用可信 SNBT/匿名 wire 的非树桶来源与预算约束。

最终物化预占12节点：结果对象与七字段8，私有来源对象与三字段4。文本为结果字段名62、来源字段名10、实际 patchState 字节长度；引用原 id 和数值叶不重计正文。最小 JSON `{id:"stone"}` 的累计精确边界43节点/144字节；最终 reserve 差1失败留31/63，不退款、不签资格，深度归零。此 max-stack 投影不授予完整 ItemStack 或库存资格；三原型的完整默认组件与受限消费入口见后文，其它原型和递归容器仍未实现。

### 三原型 bounded ItemStack 与 modern show_item 的实际闭环

`itemStackDomain` 将 stone、ender_pearl、minecart 的真实完整六默认值、各 variant 的实际字段读取、真实 raw Patch 和规范化有效组件合成。`decodeBoundedItemStackTask(ops,input,variant)` 支持 full/single/strict/simple；同名同步根仅在正常返回后签完成。私有来源记录 Ops/input/id/variant，FULL完成不等于STRICT或SINGLE，任务和失败partial没有独立根完成资格。未知物品仍硬缺默认，其它未实现addition仍硬拒。

三个官方 Item.components 快照均有 max_stack_size=64/16/1、空lore（lines及derived styledLines）、空enchantments（showInTooltip=true）、repair_cost=0、空attribute_modifiers（showInTooltip=true）、rarity=common。实际 MAX_DAMAGE/CONTAINER 均缺失。字节码锁定两个tooltip布尔与derived空lore，不能以省略编码推成false。工厂私有、所有容器冻结、没有外部默认对象或decoder注册。`tests/fixtures/bounded-item-reference.jsonl` 固定3快照+6边界，结果SHA-256 `0b05fd7746d74a208db5f826cc7cdf765cd511c4ebe56b09b6ce9fc3b6807c53`，探针SHA-256 `87e65333af86dfe7f411bd2fc6d8fad71bff8ff8df5c6e39028ec49d198c7b92`。

FULL字段依次id/count/components。count共享原 intRange(1,99).orElse(1) reader，缺失或数据非法回退1，有效超默认数量仍保留；数据错误继续后继字段，不吞能力硬错。components使用官方strictOptional行为：非map失败可带空optional partial，从而得到失败的默认栈partial；这由新增真实FULL/STRICT `components:1` 对照支持。旧max-stack投影继续其不造该partial的独立受限契约。真实Patch partial继续携带其值。默认查询只在字段有可组合值后运行，未知item不能靠覆盖值绕过。

有效Map复制真实prototype，再应用最终按type聚合的rawPatch。absent默认的remove从规范化patch消除，present默认的remove保留并真正删除；等于默认的max数值覆盖消除，其他真实addition保留。不用JSON.stringify比较组件；未来默认重叠类型必须新增真实等价端口。条目数组只承诺map语义，不承诺Java迭代序。输出保留完整有效components及规范化patch，不能用单max投影冒充。

STRICT通过原flatMap消费FULL成功或partial，再验证数量。官方前置组件验证涉及max_damage与container：本片真实默认缺失，addition仍硬拒，removal不能创造它们，因此三原型当前可达域可判定；若未来出现该模型而验证未接入则硬拒，不能当空容器。remove max后getter上限为1。STRICT通过但上游有错仍失败；数量超限数据错误无partial，不保留旧FULLpartial。错误合并复用现私有DataFailure，不暴露元数据。单独FULL模型可有count65，STRICT拒绝。

modern show_item已接实际FULL优先/SIMPLE备选。官方Hover ItemStackInfo字节码确认分别由ItemStack CODEC/SIMPLE_ITEM_CODEC xmap得到，非另造envelope。能力/预算不走备选；数据失败沿原withAlternative选择partial。custom_name→FLAT→Component→show_item→boundedItemStack真实递归在原显式任务和预算内完成，内部无同步run。Hover私有签发按budget，子栈仍准确绑定内Ops/input/variant；Component根、Hover根或外ItemStack根成功均不提升子Component/ItemStack独立根资格。legacy show_item、RegistryOps等缺口保持硬拒。

默认Map、临时有效/规范化Map槽、默认/覆盖Entry、空列表与字段、结果数组/十进制索引、根和来源记录均分配前计费；不缓存默认/失败近似。无patch `{id:stone}` 累计109节点362文本：源10/48，字段与控制到44/70，六默认39/243，effective copy7/0、normalized map1/0，components数组7/6、空patch数组1/0，根来源10/43。显式max2累计189/550，末components数组到177/506、patch数组2/1到179/507、根10/43。默认末entry、patch数组和根的节点/文本差1均保旧额度、不退款/无完成资格；递归maxDepth与三optional硬拒且depth归零。

三原型持久化 FULL/STRICT/SIMPLE 与 modern show_item 使用上述受限闭环；全1333物品、全57组件、完整网络 STREAM_CODEC、legacy/RegistryOps 和库存事务仍未实现。

### SINGLE_ITEM_CODEC 的真实默认与 Patch 装配

SINGLE 在同一受限物品模块中使用独立的两个字段 record：id 必需，components 沿 FULL 的真实 raw Patch 与 strictOptional，构造数量固定为 1。它不查询或转换 count 字段，也不调用 STRICT 验证；FULL/STRICT/SIMPLE 继续各自原路径。该实现依据[官方字段与构造核对](../../research/protocol/component-java-1.21.1.md#fullsingle-与-strict-的区别)中的 `cuq.c`、`cuq.a(RecordCodecBuilder.Instance)` 及真实默认组件加 Patch 构造器，不以“先读 FULL 再改 count”替代。

SINGLE 输出同样包含三原型的完整六默认、有效组件和净 Patch，私有来源仍精确绑定 Ops/input/id/variant。任务正常返回与失败 partial 均不取得同步独立根资格；其他 variant 的模型不能借用 SINGLE 身份。components 非 map 与 alias 数据错误保留真实可组合 partial，同时保持根失败；这沿已核相同字段组合器推导，并由本地回归验证，不称作官方 SINGLE partial 已被观察。

不读取 count 只描述领域 CODEC 的字段行为。JSON/SNBT/匿名 wire NBT 的源解析、快照和全树预算照常处理该字段的内容；源语法、深度或体积不合法仍拒绝。例如合法 JSON 数值词素 `1e2147483649` 在 SINGLE 中不触发 Java 数值转换，而 FULL 仍传播 NumberFormatException。此持久化字段规则不改变网络候选对象额外字段必须拒绝的契约。

[专项回归](../../tests/item-stack-single.test.js)复用[既有七项 JsonOps 官方 SINGLE count 成功记录](../../research/protocol/item-recursive-java-1.21.1.md)，核验 id 与固定数量；三原型默认、真实 Patch、JSON/SNBT/wire 来源与独立根隔离由新增本地回归核验。原第八项 SINGLE Bundle 构造溢出仍依赖未实现的 Bundle CODEC；当前能力硬错不是该 ArithmeticException 已实现。SINGLE→charged 和 SINGLE→custom_name→show_item 的子物品保留原 FULL 语义，外层固定数量不会传给子项。

最小 JSON `{"id":"stone"}` 从源到同步返回累计 105 节点、364 文本字节、196 步；显式 max_stack_size=2 为 185 节点、552 文本字节、638 步。同路径精确值与节点/文本/步骤差 1 核验预算硬错、失败不退款和 scope 归零。此入口补齐现有三原型的 SINGLE 装配，不开放 food.using_converts_to、STRICT_SINGLE_ITEM_CODEC 或网络组件。

### repair_cost 整数组件

`minecraft:repair_cost` 已接入真实整数 CODEC 与统一 Patch 分派。载荷沿源 Ops 的 `numberToInt` 转换，保持 Java/NbtOps 的整数转换语义，再按官方 NON_NEGATIVE_INT 校验 0 至 2147483647；添加项的数据转换失败作为普通组件数据失败传播，移除项继续沿通用移除路径。三原型默认值为 0，默认相等的添加会在 ItemStack 有效组件合成时消除净 Patch，非默认非负整数保留为有效组件与净 Patch。此组件不授予库存写入资格，也不扩展网络 Slot 的添加范围。

### 三ID零差量网络 Slot 与当前库存的生产装配

`decodeZeroPatchNetworkItem(raw,budget)` 只接收完整网络Slot记录：itemCount/itemId/addedComponentCount/removedComponentCount/components/removeComponents。固定已实测stone网络ID1、ender_pearl993、minecart766，仅零addition/removal生成完整六默认不可变模型；合法未知ID或非零差量返回null，未知payload不深扫。完整外形、原始整数范围、声明数量与数组长度、无洞/无访问器必须先校验，畸形仍硬拒。输入status/value/complete等额外属性无效，不接受调用者完整性声明。

固定5项官方OPTIONAL_STREAM_CODEC参考见`tests/fixtures/zero-patch-network-reference.jsonl`，SHA-256 `cdc9b39b22f036c08bbb69e2fe4cf28ee685757e5af24029d4b6780ebdfe50fe`，探针SHA-256 `2de71bb08b682618593790f82820459f9b52fa70102dc404af157697f578a849`。count128和2147483647逐字回编码保持，最大堆叠仍16/1；不借FULL的1..99回退或STRICT验证。0/-1在官方网络读为空且回编码00；现wirePreflight负责负count规范空，领域入口只接受正count，空格走原库存itemCount0分支。

六默认工厂现在直接消费真实Budget，由persistence与网络两个独立验证入口私有复用，不制造Ops或中间JSON。网络模型单独WeakMap绑定精确raw+budget，不授persistence任何variant资格；该身份只证明本地验证，不证明来自服务器。实际来源链仍是packetBoundary→当前minecraftDomain接收stamp→当前inventory scope/sequence，不允许旧模型使旧scope复活。

`createMinecraftInventory` 将私有decoder注入既有库存工厂，在login与respawn两处实际装配；未提供createInventory仍不启用库存。每个window_items的46槽+cursor共享一次预算，每个set_slot独立一次，finally清理活动预算；拒绝重入前不动外层预算。factory构造、snapshot/equipment/held/dispose、包结束后调用捕获decoder硬拒；quiet生命周期代理即使嵌在活动更新中也禁止解码，不清掉外层预算。scope/isCurrent/sequenceFloor和旧库存原子提交、外窗口/选择槽/失效规则保留。

只有生产decoder真实结果可在私有闭包中预占并冻结`{status:'complete',value}`。玩家库存materialize先拒Proxy再Reflect.ownKeys，不能在新验证前触发trap。网络数组先核length数据描述符和声明数量，再核剩余节点预算、计十进制索引，之后才枚举自有keys/各数据描述符；不迭代payload或读取访问器。

stone单模型精确83节点477文本：固定字段临时21/168（字段文字按84保守上界两份）、两数组形状6/14、canonical id1/15、六默认39/243、结果数组8/6、根及来源8/31。private complete envelope再3/19，单槽86/496，47个stone槽总4042/23312；末槽与末cursor节点/文本差1失败时slots/cursor/stateId/revision/sequence全部不变。失败不退额度、不缓存近似；独立下一包新预算不等于同包逐槽reset。

本地真实包路径测试使用生产packetBoundary和生产wirePreflight物化解析零差量window_items/set_slot帧，再交当前domain；夹具只声明这两种包的零差量描述符，不充作全网络组件或第三方oracle。三ID、网络大count、unknown↔known增量、cursor、respawn失效都有覆盖。零差量入口对非零网络组件返回 unresolved；其它消费模式见后文。其它物品和递归网络容器仍 unresolved，当前网络入口不覆盖完整 STREAM_CODEC/全部库存协议。

### 网络 removal-only 消费者

库存网络入口现包含同三原型的 max_stack_size/custom_name removal；仅接受固定1.21.1 mapper产生的短名，不把数字1/5或namespace alias当已解码类型。真实注册表和STREAM_CODEC四项参考表明：重复remove去重；删除默认存在的max会保留净Patch且缺省getter为1，但网络count128仍保留；删除默认不存在的custom_name会消去净Patch。removal-only 入口对 addition 及其他合法 removal 继续返回 unresolved，先完成全部removal外形验证，不因未知ID或前项未知跳过后继畸形记录。

新decodeRemovalOnlyNetworkItem/requireRemovalOnlyNetworkItem的私有mode与旧zero入口隔离；网络NetworkPatchRemoval结构不具有persistence PatchEntry签发资格。所有临时扫描和去重工作计预算，重复项不退款；单stone max-removal模型94nodes/500textBytes（含索引字段），complete wrapper另3/19。仅承诺最终map语义，不承诺Java迭代序。六默认仍真实物化，同包46槽和cursor共享预算；最后一次失败不提交任何库存状态。数据身份只证明精确raw+budget的内部解码，服务器来源继续依赖packet/domain/scope/sequence。

新真实wire夹具映射来源：minecraft-data3.117.0锁定子模块15411f050f040e4c5df09352a75a9912ad8c3eeb，protocol.json blob e42bf8db58cd79d196a4fef7d8e34dad2fddbb56；测试只覆两种removal可达域，不宣称完整协议oracle。

### 网络 max_stack_size 添加项

新max-network mode在原三物品、两removal基础上接入真实mapper的{type:'max_stack_size',data:signedInt32}。官方STREAM_CODEC新增8项证实0、100及int32上下界均接受，count128保留；重复add取最后值，网络固定add段后remove段，因此remove最终覆盖。与当前物品64/16/1默认值相等才消去净Patch。此网络数值语义不套persistence1..99，也不授STRICT、合法堆叠或任何游戏写操作资格。

所有addition先完整校验，随后removal；未知item/type和后继覆盖不能掩盖已知max非法数据。未知addition只核自有type/data外形，不深扫payload。新mode即使净Patch为空也不获旧zero/removal来源资格；公开网络Patch结构没有persistence签发。单stone max0模型100nodes/515textBytes，wrapper另3/19；重复扫描与索引字节均计费，2add+remove精确87steps，86硬拒。原zero83/477、removal94/500保持。

真实库存测试覆盖signed两端和0，经wire mapper→packetBoundary→domain→内部wrapper；测试夹具对未支持addition在type阶段硬拒，不用void伪装解析未知payload。整包末槽/cursor失败原子、scope和重生失效沿用原契约。

网络 custom_name 的真实 wire 类型与 Slot 归属、预算生命周期、候选额外字段拒绝及原生键枚举限制，单列于[网络来源接缝](network-custom-name-source.md)。库存通过该私有来源桥消费三原型的 custom_name 添加项；未装配来源桥的入口继续返回 unresolved，其它物品和未支持组件保持原拒绝或 unresolved 语义。
