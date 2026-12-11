# Style 字段与继承

[Style 模型](../../src/adapters/minecraft/componentStyle.js)用于 Java 1.21.1 Component 的字段解码和父样式继承。十字段组合已接入[现代/旧式文本与实体 Hover](component-hover.md)的真实递归。实际 show_item 需要 FULL/SIMPLE ItemStack，旧式实体转换需要签发文本上下文；缺失时抛出 ComponentHoverPortError。物品互递归、写出及完整权威观察按[领域契约](component-domain.md)继续装配。

## 原始值与签发

模型保存 color、bold、italic、underlined、strikethrough、obfuscated、clickEvent、hoverEvent、insertion、font 的固定顺序。未指定为 null；false、空 insertion 和显式 minecraft:default font 保留，不折叠为空样式。颜色保留名称身份及 RGB，点击保留 action 与原始 value。

Style、颜色、点击和 Hover 的私有身份绑定当前累计预算。冻结副本、Proxy、访问器及跨预算值不能替代签发值；检查先于字段读取。相同预算中的 JSON/NBT 表示转换可共用领域值。完整领域上下文负责将该预算与会话、注册及文本端口关联。

| 端口 | 行为 |
| --- | --- |
| decodeComponentStyle(ops,input,textContext) | 已签发 DomainOps；十字段按 strict Optional 和非短路 record 解码 |
| componentStyleEmpty(budget) | 同预算的规范 EMPTY；全十字段 null 时复用该对象 |
| requireComponentStyle(value,budget) | 私有身份检查，返回原冻结对象 |
| isComponentStyleEmpty(value,budget) | 判断规范 EMPTY 身份 |
| componentStyleFont(value,budget) | raw font 为 null 时返回 minecraft:default，保留原字段 |
| componentStyleFlag(value,name,budget) | 五个 Boolean getter 的未指定有效值为 false |
| applyComponentStyleTo(child,parent,budget) | child 的非 null 字段优先，parent 只补缺省 |

child EMPTY 直接复用 parent；parent EMPTY 直接复用 child。双方检查同预算身份后才进入快路径。其他合并创建新冻结对象，即使两者是同一个非空对象也不复用旧 Style。已有颜色、点击、Hover 与文本使用原引用。

## 字段组合与错误

color、五个 Boolean、clickEvent、hoverEvent、insertion、font 按固定顺序读取。JSON null 由 JsonOps 查找归一为缺失；NBT Boolean 按 Number.byteValue 解释。font 只做 ResourceLocation 词法准入，不查询字体注册。

字段数据失败仍继续后继，严格 Optional 保留 Empty/Some partial，构造器解包后以 null 表示未指定。最终说明按字段反序合并，partialStyle 继续随错误交付。partial 的规范 EMPTY 或其他签发 Style 不把整个解码变成成功；发布完整 Component 必须依据完整入口的成功结果。

source、预算、伪签发与工程错误直接传播。无效 Hover 产生其真实数据失败，严格 Optional 继续保留 Empty/Some partial；实际 ItemStack 或文本上下文缺失属于接线错误，后继字段停止。decodeComponentStyleTask 返回同预算程序任务，组件根直接组合该任务，保留递归 scope。

## 生成与预算

新 Style 原始记录预占 21 个节点及 91 字节字段键；叶载荷复用，不复制其文本。EMPTY 首次生成计费，之后复用只计工作量。非快路径继承使用同一记录工厂及原累计预算。

字体先经 resourceLocationSeparator 完整词法检查，不生成子串；合法名称的 namespace/path 子串及规范输出在生成前预占。有效字符均为 ASCII，文本字节数按实际分配长度计算，不额外附加网络名称长度上限。非法名称生成字段数据失败。

strict Optional 包装、record 工作数组及失败合并由[组合控制](component-codec-control.md)计费。解析、签发、检查、冻结、继承和 getter 继续累计工作量；失败不恢复节点、文本或工作额度。父递归 scope 按原调用释放。

## 验证与范围

[126 项正式字段对照](../../tests/component-style.test.js)使用[既有官方参考](../../research/protocol/style-events-java-1.21.1.md)：74 完整成功、45 有 partial 数据失败、七个根结构无 partial 失败。核验原始十字段、UTF-16、EMPTY 与有效 getter；这些案例全部没有非空 Hover。

[167 项官方继承参考](../../research/protocol/style-inheritance-java-1.21.1.md)及[正式对照](../../tests/component-style-inheritance.test.js)核验父子覆盖、结果对象复用、非空同对象合并、颜色/点击/字体及父子 partial。参考中的 applyTo 方法结果独立于输入的解码成功状态，不能将它替代完整解码结果。

[边界回归](../../tests/component-style-boundaries.test.js)检查同预算 EMPTY、false/空串/默认字体、字段继续与硬停止、来源与签发隔离、长字体名称、精确额度、重复失败、继承前预占和 scope 释放。颜色与点击原有对照继续由各自回归维护。
