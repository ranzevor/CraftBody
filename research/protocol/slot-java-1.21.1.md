# Java 1.21.1 可空物品 Slot 证据

本文约束[包体字段边界](../../docs/design/wire-preflight.md)的可空物品读取、规范参数和候选适配。固定候选为 minecraft-protocol 1.68.0、minecraft-data 3.117.0，目标为 Java 1.21.1 / 767 / 3955。

## 官方输入与读取规则

制品来源和摘要复用[固定官方输入](registry-java-1.21.1.md#固定输入)。本批实际核对服务端内部 JAR 的 SHA256 为 c301de10f575027d13eac18c7f34409d60648cf56a35d566aa1f530ff617840a；服务端 mappings 的 SHA256 为 9d0b04bead421c8229aff14b534432bbc927bea642e7c8593d1276b8df8ba53f。

官方 mappings 将 ItemStack 映射为 cuq，OPTIONAL_STREAM_CODEC 为 h，EMPTY 为 l。cuq 静态初始化偏移120–127创建 cuq$1 并存入 h；通过 javap 对照该内部类核验：

| 入口与偏移 | 行为 |
| --- | --- |
| cuq$1.decode(wk)，0–12 | 只读取 signed VarInt count；count<=0直接返回 EMPTY，不读取 item holder 或 component patch |
| cuq$1.decode(wk)，13–51 | count>0后读取 item holder 和完整 patch，再创建 ItemStack |
| cuq$1.encode(wk,cuq)，0–13 | isEmpty为真时写 VarInt 0并立即返回 |
| cuq$1.encode(wk,cuq)，14–52 | 非空时写 count、item holder 和 component patch |
| cuq.isEmpty()，0–29 | EMPTY、AIR或count<=0均为空；此判定不能提前改变正count入站字段消费 |

正count且最终解析为AIR的入站载荷仍包含holder和patch。字节层先完整消费，物品注册解析和有效领域值由库存适配处理，不能仅凭候选itemId提前跳过载荷。配方原料 `Ingredient.CONTENTS_STREAM_CODEC`（cyw.b）使用 `ItemStack.LIST_STREAM_CODEC`（cuq.k）。空网格格位使用零项列表，每个列举的候选和静态产物使用 `ItemStack.STREAM_CODEC`（cuq.i），其读取在完整消费后检查 `ItemStack.isEmpty()`，拒绝非正数量和 AIR。交易成本 ItemCost 的字段布局另有定义，不按字段名itemCount借用可空Slot规则。Particle.item使用非空ItemStack网络codec cuq$2；完整Slot读取后仍须拒绝count<=0、AIR和EMPTY，[粒子证据](particle-java-1.21.1.md)保存其独立契约。

## 固定候选差异

公开 Slot 描述符为 itemCount VarInt及匿名switch，只有itemCount==0进入void；其default读取itemId、addedComponentCount、removedComponentCount、components和removeComponents。负count误走default，可能吞掉下一槽或后继字段，也可能在合法空物品上抛PartialReadError。

set_slot独立反例为15 00 2a 00 02 ff ff ff ff 0f：窗口0、stateId42、槽2和count=-1。官方可空codec在count后已消费全部包体；固定公开parser继续读取itemId并报截断。原始parser缺陷由[真实公开回归](fixtures/packet-slot-semantics.test.mjs)单独保留。

## 严格端口契约

[描述符编译器](../../src/adapters/minecraft/wireSchema.js)只对形状符合固定版本的具名Slot建立专用节点；普通负数组计数、交易成本及其他signed VarInt保留原有规则。别名和递归组件指向同一冻结节点，原容器与匿名payload的作用域层级保持一致。

[预检](../../src/adapters/minecraft/wirePreflight.js)从原始包体按官方count<=0规则读取，emptySlots保存path、原始count、offset和size。整包结构、余字节与共享预算通过后，[包体端口](../../src/adapters/minecraft/packetBoundary.js)对需要候选parser的包，将候选私有副本中的负count改成同长度零VarInt；metadata、world_particles、explosion 和 declare_recipes 使用自有解码结果。例如五字节负数改为80 80 80 80 00，使公开parser进入void且全部后继偏移及metadata.size保持原长度；原始输入和共享schema保持不变。

参数复制在遍历候选子树前，将每个空Slot整体替换为独立的{itemCount:0}。不保留候选itemId、组件或负count残留；精确根上的异常候选值不参与遍历，其祖先和兄弟字段仍受安全复制检查。空Slot与NBT共用无重叠的替换路径，缺失、重复或包含关系明确拒绝；每个物化路径项进入共享node/step预算。

出站空Slot参数仅接受{itemCount:0}，编码为单字节00；负数量、非整数和空Slot附带payload拒绝。正count使用完整Slot字段布局，领域的物品有效性另行核验。[自有writer](../../src/adapters/minecraft/wireEncoder.js)执行该契约。隔离研究注入serializer时，[参数校验器](../../src/adapters/minecraft/slotParameters.js)只约束当前分支中可达的Slot，并保留其selector所依赖的mapper/bitflags规范化，包括兄弟容器的条件字段；在调用serializer前核验空参数，产物预检后双向比较空Slot路径，拒绝空转非空、非空转空、负空和非最短空产物。该私有适配不成为出站格式。

## 验证与复跑

[独立根回归](../../tests/slot-wire-semantics.test.js)覆盖signed边界、非最短零、别名快照、作用域、递归路径、共享预算、异常候选子树、路径缺失与重叠、规范编码和失败恢复。[公开组合](fixtures/packet-slot-semantics.test.mjs)用手工 wire 核对正式包体端口，并独立比较固定公开 parser 的结果。覆盖范围如下。

- set_slot、window_items多槽与cursor、window_click、set_creative_slot两个方向。
- equipment终止高位、metadata可空物品与精确VarLong、particle非空物品及其空载荷拒绝。
- food、charged_projectiles、bundle_contents、container的1/8/24层递归及旁边NBT。
- shaped、shapeless、smelting 配方的原料列表、非空产物与后继字段。Java 1.21.1 的 smelting 注册号为 15，固定公开描述符将 15 映为 repairitem、16 映为 smelting。夹具分别核对两种读取和实际消费的字节数。
- 交易 output、advancement 图标及后继字段。
- 负count的signed全位边界和固定采样、1至5字节零、截断、溢出、六字节、尾随payload与普通负计数。

按[协议研究入口](../../docs/migration/protocol-research.md)复跑两平台检查。Slot wire归一化不提供完整物品prototype、有效组件或库存事务验收，相关领域按[S2-06](../../docs/acceptance/minecraft-primitives.md)继续实现。
