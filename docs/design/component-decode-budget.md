# Component 解码的共享预算

[createComponentDecodeBudget](../../src/adapters/minecraft/componentDecodeBudget.js)持有同一次领域解码的累计资源。NBT、FLAT JSON、SNBT、Component、ItemStack 与其他递归 payload 沿同一解码上下文传递实例，不能在嵌套入口或 alternative 分支重新创建额度。字段语义仍按[官方依据](../../research/protocol/component-java-1.21.1.md)解码。

## 限额与计费

工厂接收普通数据对象，可缩小 maxNodes、maxTextBytes、maxDepth 和 maxSteps；默认值与固定上限见[代码常量](../../src/adapters/minecraft/componentDecodeBudget.js)。节点与 UTF-8 文本沿用[完整 NBT 快照上限](../../src/contracts/nbt-data.js)，领域递归深度最大 512，工作量最大 4194304。深度与工作量是项目解码边界，不用于推定全部官方 CODEC 的限制。

| 接口 | 用途与结果 |
| --- | --- |
| reserve(nodes,textBytes) | 在分配数据前同时预占两种资源；任一失败均不改变数据计费 |
| step(count=1) | 消耗非负安全整数工作量；超限不增加计数 |
| enter() | 进入一层领域递归并消耗一次工作量，返回逆序退出的幂等释放器 |
| usage() | 冻结的累计 nodes、textBytes、steps、当前 depth 与 peakDepth |
| remaining() | 冻结的四种剩余额度 |
| requireComponentDecodeBudget(value) | 仅接受本工厂签发的实例；外来对象、Proxy、复制端口不读取方法或属性 |

处理器对生成的容器、字段、索引、字符串及引用按其实际数据表示计费；已经计费且复用的快照不重复复制计费。解析、扫描与分支尝试消耗对应工作量，失败的工作不会因回退重置。reserve 原子失败与实际已执行工作的计数分别判断。

[文本与SNBT生成](component-text-decoding.md)和[JSON生成](component-json-decoding.md)在实际生成中间值前预占数据，解析失败保留已经生成的数据额度；NBT源快照的失败树不占成功数据额度规则继续按下节适用。两种过程均保留已执行工作。[JsonOps](component-json-decoding.md#number-与-java-表示)读取、可空列表视图、列表构造与递归 Java 表示也沿同一累计预算；节点和文本按其表示预占，数值扫描、索引转换与冻结前消耗工作。

递归进入后必须在 finally 中调用释放器。外层不能先于内层退出；错误次序不改变当前层级，之后仍可按正确次序退出。重复释放不会影响后来进入的新层级。退出全部层级只恢复深度额度，节点、文本和工作量保持累计。

## NBT 读取接入

[createComponentNbtOps](../../src/adapters/minecraft/componentNbtOps.js)的前两参数继续持有原有本地限制，第三参数可传入上述共享实例。新源树使用本地限制与当前共享剩余额度的较小值；快照第三参数绑定[签发式工作预算](../../src/contracts/decode-work-budget.js)，与 Component.step、enter 和 usage 使用同一累计计数。快照的节点复制、描述符与字段名扫描、载荷校验及 Ops 的 Tag 索引遍历在执行时计费；结构、文本、节点或深度失败保留此前已耗工作量。数据额度只在完整快照、Tag 索引、Compound 分类与容器高度计算成功后加入。容器高度与单空键分类采用派生元数据，不改变源树节点及文本计费。

数组按已知长度在键枚举前检查剩余工作量；普通对象取得键数组后先检查数量，再扫描键和描述符。Reflect.ownKeys 作为一次原生操作计费，其键数组由运行时一次产生；工作预算约束后续逐项处理，不能增量限制该原生操作内部的分配。预算不足的预检不预扣未执行的扫描。

读取本实例 Tag 消耗一次工作量；首次列表视图另预占元素数加一的扫描工作，并在分配前预占共享节点与文本。缓存列表不重复计数据，但再次读取仍消耗一次工作量。

已有 Ops 每次生成视图时重新检查共享预算，因此后来加入的树会限制此前实例的下一次分配。Ops.usage()继续只报告自身源树及生成表示的 nodes/textBytes；累计资源由共享 usage()报告。来源、结构、深度、节点、文本和工作量错误均传播，宽松字段和 alternative 不能将其转换为缺失或继续成功。

[列表工作回归](../../tests/component-nbt-list-budget.test.js)核验宽 Compound 的签发分类复用，多个新列表和源列表读取均不重新枚举整个载荷；字段扫描在源签发时计入工作预算。

## 生成列表的深度

JsonOps 与 NbtOps 构造新列表时，使用已签发子树的私有高度，并与当前父调用的剩余深度合并核对。普通 List/Array 与 Compound/Object 各计一层；NBT primitive 数组在原始数据树中不计容器层，转成 Java 值时仍按转换契约计层。失败前已有数据和工作计费保持累计；生成检查不进入或退出父递归层。

## 回归

[共享预算回归](../../tests/component-decode-budget.test.js)覆盖严格选项与签发身份、原子计费、512/513 层、逆序与重复退出、两棵树和缓存视图交错、剩余额度预检、畸形数组反复失败耗尽同一工作预算、文本/循环/深度失败保留工作计费，以及大数组和多字段对象在源描述符扫描前拒绝。[工作预算回归](../../tests/decode-work-budget.test.js)核验独立快照入口的签发身份、预检及累计失败；原 NBT 读取、数值与 UUID 回归继续核验两参数接口行为。
