# HoverEvent 解码

[Hover 入口](../../src/adapters/minecraft/componentHover.js)接入 Java 1.21.1 的现代及旧式 show_text/show_entity，并与 [Component](component-domain-decoding.md)、[Style](component-style.md)共用预算和显式程序。show_item 在实际读取 payload 时要求真实 FULL/SIMPLE ItemStack；当前缺失端口抛出 ComponentHoverPortError。

## 入口与值

decodeComponentHoverTask(ops,input,textContext)、decodeComponentStyleTask 和 decodeComponentTask 返回同预算程序任务；对应根入口执行任务并检查签发值。Component、Style、Hover 及 FLAT 的可选 textContext 只接受[私有签发上下文](component-text-context.md)，递归、SNBT 和 JSON 转换保留同一实例。

Hover 保存 action/value。show_text 的 value 为完整递归组件；show_entity 保存规范 type、UUID 与可空递归 name。事件和实体值均冻结并绑定原预算；requireComponentHoverEvent/requireComponentHoverEntity 在字段读取前拒绝副本、Proxy、访问器和跨预算值。Style 继承只替换指定字段，保留原 Hover 引用。

## 分支与字段

整个现代 dispatch CODEC 先于整个旧式 dispatch CODEC；各分支分别读取必需 action，再读取 contents 或 value。无效 action 不访问载荷。双分支沿用完整成功、首 partial、次 partial 的优先级。

现代 show_entity 按 type、id、name 顺序读取。type 使用固定 1.21.1 的 130 项内建目录，未知名称为数据失败；id 使用[领域 UUID](component-identifiers.md#实体-uuid)；name 为宽松可选组件，普通数据失败丢弃名称，工程及预算硬错误停止后继。

旧式 show_text 直接保留 value 解码得到的组件，不调用 getString。旧式 show_entity 先解码 value，再用原文本上下文展开、完整解析 SNBT Compound。CompoundTag 的缺失或非 StringTag 字段按空串读取。name 先经 Gson JSON 与实际 Component 解码，随后读取 type 和 UUID.fromString；有效但未注册的类型回退 minecraft:pig。

名称的数据失败暂存至类型和 UUID 处理结束，再通过原 map 构造实体，保留真实 partial。后继类型或 UUID 异常可以覆盖此前名称数据失败；名称 JSON 语法及解码硬异常立即中止后继。

## 异常与资源

旧式转换只转换实际 SNBT/JSON 语法、Java 数值/null 及表达式越界异常。分类使用模块私有来源，不能由可变 message/javaClass、伪原型或代理决定。文本供应者故障另记录调用来源，保留原异常身份；预算、来源、签发及缺失生产端口错误继续硬传播。

程序 recover 在进入恢复回调前拒绝预算错误及外来预算失败。回调可返回真实程序任务，所有 scope 在成功、数据失败和硬异常后逆序释放。新事件、实体记录、资源名、UUID、源转换和错误说明分别沿原预算预占；失败不返还额度。

## 验证与接入

[584 项官方参考](../../research/protocol/component-hover-java-1.21.1.md)核对 JSON、SNBT 和网络 NBT 的完整字段、递归形态、130 项实体、395 项成功、189 项数据失败、52 个 partial，以及错误组合顺序和文本供应者时点。[边界回归](../../tests/component-hover-boundaries.test.js)覆盖 512 层真实组件、继承、签发隔离、精确额度、缺失端口和供应故障恢复。

ItemStack 互递归、完整 RegistryOps、正式文本资源及权威观察继续按[领域契约](component-domain.md)装配；真实游戏按专用 Java 服务端的原语组合验收。
