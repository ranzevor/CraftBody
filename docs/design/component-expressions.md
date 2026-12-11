# Component 表达式读取与构造

[表达式游标](../../src/adapters/minecraft/componentExpressionCursor.js)为 selector、score.name、NBT path 和 block 数据源提供共享读取基础。构造层沿用[领域上下文](component-domain.md)的预算；各表达式的节点及游戏求值由对应解析器处理。游标语义对照[246 项官方参考](../../research/protocol/component-expression-java-1.21.1.md)。

## 游标端口

createComponentExpressionCursor(source,budget,start=0) 接收原始字符串和已签发预算，start 是原字符串范围 0..length 内的 UTF-16 安全整数。结果端口冻结，source 和 budget 保留原值；不会 trim、切成新的输入串或自动要求尾部消费。

| 操作 | 读取及失败行为 |
| --- | --- |
| position / move | 读取当前位置；move 仅接受原字符串范围内的安全整数，回退不退还额度 |
| canRead(count=1) | count 为非负安全整数，核对剩余 UTF-16 单元数 |
| peek(offset=0) | offset 为安全整数；不推进位置，越界抛硬 bounds 异常 |
| read / skip | read 先推进一单元再读取，EOF 硬异常后仍保留推进位置；skip 只推进 |
| skipWhitespace | 按 Java Character.isWhitespace(char) 跳过结构空白 |
| slice(begin,end) | 先扫描并预占一个文本节点及真实 UTF-8 字节，再生成切片；范围非法为工程错误 |
| expect(symbol) | symbol 为一个 UTF-16 单元；不先跳空白，缺失或不符为签发语法错误 |
| readInt | 只扫描 ASCII 数字、点和负号；精确 signed32，允许长前导零，非法词素回退到读取起点 |
| readDouble / readFloat | 使用同一数值词素范围，指数和加号留给后续；非法词素回退到读取起点 |
| readString | 从当前位置读取 Brigadier 引号或非引号字符串，不先跳空白 |
| readCompound | 从当前位置读取 SNBT Compound 前缀，内部结构空白按 TagParser 处理 |

浮点读取保留负零和 Infinity。Float 调用[直接十进制舍入](component-text-decoding.md)，Double 仅对已准入的十进制词素转为 binary64；不能用先 Double 后 Float 的两次舍入代替。readInt 不对长词素构造无界 BigInt，按位累计并保留 signed32 界限。

readString 与 readCompound 使用同一原字符串、非零起点和父预算的 SNBT 前缀入口。它们返回值或 Tag 并同步更新游标；不会把后续 selector/path 字符串当作 SNBT 根的多余内容。

## 异常与领域构造

ComponentExpressionSyntaxError 独立于 CODEC 数据错误。componentExpressionSyntaxDetails 只读取私有签发的原始 reason/cursor；公开字段改写、相同字段对象和代理不能改变该判定。SNBT 语法通过 componentSnbtSyntaxDetails 取得原始位置后转为表达式语法，不以公开 name/code 或 instanceof 推断可回退范围。

内容构造仅捕捉这一签发语法，保留原表达式并设置 compiled:null。该结果仍是完整内容构造值；不能将 null 编译结果当作 fuzzy CODEC 的失败而尝试另一数据源。已消费前缀与终态游标按实际解析保留。

ComponentExpressionBoundsError 对应官方字符串越界，保持硬传播。预算耗尽、非文本、外来预算、非法 API 参数及接线错误同样传播；不进入 compiled:null 或 CODEC 默认。读越界留下的超范围位置不构成可继续解析的合法起点，继续构造必须传播该异常。

所有扫描、切片、数值转换及生成树消费已有预算。SNBT 容器进入父深度，finally 恢复原层级；平面表达式节点另计累计节点和工作，不以节点数量模拟递归深度。失败后的扫描和生成额度保持累计。

## 方块坐标构造

[坐标解析器](../../src/adapters/minecraft/componentBlockCoordinates.js)提供 readComponentBlockCoordinates(raw,budget,start=0) 与 compileComponentBlockCoordinates(raw,budget,start=0)。前者传播语法，后者仅将签发语法转为 compiled:null；两者返回冻结的 {raw,start,cursor,consumed,compiled}，consumed 对应原字符串的 start..cursor 前缀。raw、consumed、各轴与结果记录在生成前计入同一预算，失败尝试不退还额度。

compiled 为 world 或 local。world 的 x/y/z、local 的 left/up/forwards 各保存 {relative,value}；绝对坐标按 signed32 整数读取，相对和局部轴按 double 读取，保留负零及 Infinity。三轴分隔按单个 ASCII 空格处理，不用通用空白跳过代替；world 的空轴、local 的 ^ 标记及不同错误回退位置按[官方构造参考](../../research/protocol/block-coordinates-java-1.21.1.md)处理。

[坐标回归](../../tests/component-block-coordinates.test.js)对照全部 136 项官方结果，检查各轴位模式、非零起点、尾部、错误位置与签发原因，另验证同预算累计、输出冻结、硬错误和 compiled:null 的 CODEC 组合。构造不访问世界，位置/朝向求值、区块加载和边界检查由后续服务验收。修改坐标词法时运行该回归及[独立官方复跑](../../tools/replay-block-coordinates-java-1.21.1.mjs)。

## 数值范围读取

[范围读取器](../../src/adapters/minecraft/componentExpressionRanges.js)提供 readComponentExpressionRange(raw,budget,kind='double',start=0,wrapDegrees=false)。kind为int、double、wrappedInt或wrappedFloat；仅Wrapped模式允许旋转转换。输入沿用原字符串与同一预算，结果冻结，保留type、min/max与绝对cursor；普通int/double另有minSquared/maxSquared。

端点缺失为null，单值复用于两端。双点分隔在数字扫描时保留；不跳空白、trim或要求全部消费。普通范围要求下限不高于上限，并将所有签发语法失败回退到整个起点；Wrapped允许逆序端点，数字失败保留消费位置，空范围及禁止小数的分支按官方规则回退。wrappedInt只限制词素，端点仍直接舍入为Float，不套signed32边界。

整数平方保留精确signed64 BigInt；Double平方使用binary64。Wrapped直接Float读取后才做可选旋转归一，保留负零及溢出产生的Infinity/NaN；不添加原版没有的有限数检查。具体选项的非负要求由选择器处理器判断。

数字词素、结果字段和失败尝试沿同一预算累计；范围只生成标量及记录，不进入父递归层级。预算、来源及API参数错误保持硬传播；签发语法需由对应表达式构造器明确捕捉。

[420项官方依据](../../research/protocol/expression-ranges-java-1.21.1.md)与[范围回归](../../tests/component-expression-ranges.test.js)逐项比较端点、平方、Float位与错误游标，另检查完整物化临界额度、累计失败、父层级和非法参数。读取或舍入语义改变时运行该回归、既有游标/Float回归及[独立复跑](../../tools/replay-expression-ranges-java-1.21.1.mjs)。

## 实体选择器构造

[选择器端口](../../src/adapters/minecraft/componentEntitySelector.js)提供 readComponentEntitySelector(raw,budget,start=0) 与 compileComponentEntitySelector(raw,budget,start=0)。组件入口固定允许选择器，沿用原字符串、绝对 UTF-16 起点及共享预算；返回深冻结的 {raw,start,cursor,consumed,compiled}，只解析前缀。read 传播签发语法，compile 仅将该语法转为 compiled:null；后者是完整结果，不触发 CODEC 的后继 fuzzy 分支。预算、bounds 和工程错误继续硬传播。

compiled.kind 为 selector、name 或 uuid。普通入口先按 Brigadier.readString 读取，再尝试 Java UUID.fromString；只有 UUID 格式失败才转为非空且不超过 16 个 UTF-16 单元的名字。短 UUID、数字 Unicode 分组、引号中的空格、孤立代理及八对 emoji 保持官方语义。开头空白不跳过；引号中的 "@e" 为名字。六种选择器为 @p/@a/@r/@s/@e/@n；@n 是最近实体入口，@e/@n 首先加入 alive 条件。

| 编译字段 | 领域语义 |
| --- | --- |
| selectorType、name、uuid | 选择器字母、原始解码名称或规范 UUID；不适用的字段为 null |
| maxResults、order | 正 signed32 上限与 arbitrary/nearest/furthest/random 排序 |
| includesEntities、worldLimited、currentEntity、usesSelector | 玩家/实体范围、世界限制、@s 主体及真实选择器入口 |
| exactType | 具体实体类型快路径；@p/@a/@r 默认 minecraft:player |
| distance、level | 完整数值范围、缺端点与平方；缺整个范围为 null |
| coordinates、deltas | x/y/z 各轴的 Double 或 null；缺失与显式零不同 |
| rotations | x/y 的 Wrapped Float 范围或 null，保留原始 Float 位 |
| relativeBox | 相对坐标的 minX/minY/minZ/maxX/maxY/maxZ，或 null |
| conditions | 完整、有序、深冻结条件；重复条件保留 |

21 项选项保持官方各自的使用状态。默认 maxResults/order 不占显式 limit/sort；@s 禁止这两项，@p/@a/@r 的 type 已由 player 快路径锁定。name/gamemode/type 的否定之后正值拒绝，team 的否定之后正值允许；正 exact type 关闭后继 type，正 type tag 不锁 exactType。空 scores/advancements 也占选项次数，但不加条件；非空 advancements 才限定玩家。选项可用性检查先于等号和值，未知 key 回 key 起点，不适用 key 停在 key 结束处。

具体实体类型以[130项官方目录](../../src/adapters/minecraft/componentSelectorEntityTypes.js)查找，未知名称不采用默认 pig。type tag、predicate 及 advancement 只构造规范资源键，动态存在性由世界求值处理。内部资源词法不套网络的 32767 字符边界，仍受父文本与工作量预算。

| condition.kind | 保留的载荷与后续求值要求 |
| --- | --- |
| alive | @e/@n 的存活条件 |
| name | value、inverse；比较实体名称的文本展开值 |
| team | value、inverse；先限定 LivingEntity，无队伍按空串比较 |
| tag | value、inverse；空串表示 tags 为空，非空表示 contains |
| gamemode | value、inverse；限定玩家及指定游戏模式 |
| type、typeTag | 规范 value、inverse；分别是具体类型与类型标签 |
| nbt | 完整 typed Compound pattern、inverse；compareList=true，玩家主手非空时加入 SelectedItem 后匹配 |
| scores | 最终 objective/range entries；缺 objective 或 score 时失败 |
| advancements | 最终 key/test entries；test 区分 done 布尔与 criteria entries，空 criteria 保留 |
| predicate | 规范 value、inverse；非 ServerLevel 或资源不存在先失败，不能直接取反缺失资源 |
| rotation | axis、原 range、最终 min/max；允许跨界范围 |
| level | 完整 Ints range，读取玩家经验等级 |

conditions 按 alive → 实际选项条件 → rotationX → rotationY → level 顺序构造。坐标、delta、distance、limit、sort 只修改字段。scores、advancement 与 criterion 的键按最后值覆盖；冻结 entries 沿首次唯一键的输入顺序保存，空 key 与 "__proto__" 作为普通数据。它们是 AND map，当前构造契约不指定官方 HashMap 求值顺序；后续世界求值若需要逐次调用、异常或资源轨迹等价，应独立核验该迭代顺序。顶层 conditions 的顺序始终有效。

任意 delta 存在时，其余轴补零，每轴负值盒为 [delta,1]，非负为 [0,delta+1]；无 delta 且 distance.max 存在时，三轴为 [-max,max+1]。coordinates 定义各轴位置替换，未指定轴保留调用时的位置。rotation 原 Float 先归一，最终化缺 min/max 分别补 0f/359f，再归一并扩展为 Double；原 Float 的 NaN 位和官方最终 Double 的正 NaN 分别保留。Infinity、NaN 与负零不得通过普通 JSON 序列化变成 null 或丢失符号。

原文、消费前缀、词素、规范资源名、UUID、条件、map、空间盒及最终化均沿同一预算计费；UUID 标准文本在转换前预占一个节点和 36 字节。覆盖、失败与回退不退还额度。选择器平面结构不占递归层级，NBT pattern 使用父 SNBT 的实际剩余层级。

[346项官方参考](../../research/protocol/selector-java-1.21.1.md)保留注册信息、130实体、解析状态与真实捕获；[正式对照](../../tests/component-entity-selector.test.js)核验组件域的149项完整成功、191项语法游标及1项项目512深度硬拒绝。5项 allowSelectors=false 属于官方解析器开关，不进入固定允许选择器的组件入口。[边界回归](../../tests/component-entity-selector-boundaries.test.js)检查冻结、重复/map/空间语义、三个额度临界值、UUID物化顺序、父层级、硬错误及非法来源。修改构造语义时运行这两组回归和[独立官方复跑](../../tools/replay-selector-java-1.21.1.mjs)。

本端口完成选择器构造。实体查询、条件求值、排序和世界上下文接入继续按对应服务验收；构造值由组件领域持有，玩家结果按游戏意图投影。

## NBT 路径构造

[路径编译器](../../src/adapters/minecraft/componentNbtPath.js)提供 readComponentNbtPath(raw,budget,start=0) 和 compileComponentNbtPath(raw,budget,start=0)。两者返回冻结的 {raw,start,cursor,consumed,compiled}；read 传播语法异常，compile 仅捕捉私有签发语法并保留 compiled:null。零节点路径是完整编译结果，compiled:null 同样不触发 DataSource 的后继 fuzzy 分支。

成功 compiled 为 {original,nodes,positions}。original 是实际消费的原文前缀；positions 为冻结的 {node,position} 记录数组，位置相对于 start，按节点身份关联。allElements 是冻结的无状态单例；重复 [] 共享同一键并覆盖最终位置，每次解析的表独立。尾点可以进入 original，前一节点位置仍为其实际结束处。

| kind | 保留的数据 |
| --- | --- |
| allElements | 全部元素节点 |
| compoundChild | name |
| indexedElement | signed32 index |
| matchElement | Compound pattern |
| matchObject | name 与 Compound pattern |
| matchRootObject | 首节点 Compound pattern |

主循环只在 ASCII 空格停止；未引号名称仅排除空格、两种引号、两种方括号、点和两种花括号。TAB、换行与其他允许的 UTF-16 单元保留。名称引号、索引及内嵌 Compound 沿用同一游标；不 trim 或追加完整消费检查。末端 [ 在消费后直接 peek，保留硬 bounds。

raw、名称、消费前缀、节点及位置记录在生成前计费。平面节点不消耗递归层级；Compound matcher 使用父 SNBT 预算，失败恢复父层级且保留已耗额度。原版可构造的 513 层 matcher 在项目中仍产生预算硬异常。

[166项官方参考](../../research/protocol/nbt-path-java-1.21.1.md)与[路径回归](../../tests/component-nbt-path.test.js)核对164项构造语义及2项项目深度差异，包含6项零节点、11项非零起点、5项节点别名、2048平面节点与5项硬越界。[边界回归](../../tests/component-nbt-path-boundaries.test.js)另检查父512层已满、剩余深度、签发字段改写及旧位置表隔离。修改词法、节点或位置语义时运行这些回归与[独立官方复跑](../../tools/replay-nbt-path-java-1.21.1.mjs)。

路径构造不执行 NBT 读取、匹配或修改；这些操作与完整 Component 数据源装配继续按对应领域端口验收。

## 回归与维护

[游标回归](../../tests/component-expression-cursor.test.js)逐项核对 246 个官方输入的数值位、Tag、UTF-16 位置、语法与硬异常，另核验精确 UTF-8、签发身份、代理拒绝、父深度、预算失败和回退累计。修改相应读取语义时，运行本回归及[独立官方复跑](../../tools/replay-component-expression-reference.mjs)，同时保留已有 SNBT 回归。

表达式的构造结果、官方异常与研究记录供领域实现和工程验证使用。玩家结果由对应游戏意图投影所需事实；完整 Component、ItemStack、世界 resolve 和实机验收继续按[原语验收](../acceptance/minecraft-primitives.md)装配。
