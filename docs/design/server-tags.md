# Java 1.21.1 服务器标签

[标签状态](../../src/adapters/minecraft/serverTags.js)保存当前 TCP 连接的 Holder 成员关系，为流体、方块、物品和动态注册对象的规则判断提供读取来源。玩家工具由系统完成这些规则选择。

## 注册序号与成员

[内置目录](../../src/adapters/minecraft/builtInRegistryData.js)按原生注册顺序保存 78 个注册表、5825 个资源位置；动态注册序号来自当前配置封存的目录。标签中的方块序号是 BLOCK 注册序号，不能当作 26684 个方块状态序号使用。

注册表与标签名称按 ResourceLocation 归一化。同包重复注册表、重复标签和配置期间同一注册表的后续载荷均使用末次输入。成员是 signed32 序号；负值及当前目录范围外的序号按原生 getHolder 的空结果忽略。成员关系按序号去重并升序返回，memberRefs 与 memberIds 逐项对应。

读取保存的是 Holder.is(TagKey) 的当前成员关系。原生命名 HolderSet 在非空载荷省略旧标签时可能保留旧名单，不能用该名单替代实际成员判定。ItemStack 或其他领域需要命名集合的迭代语义时，应使用对应集合契约。

## 配置与更新

配置期间只收集标签，finish_configuration 后结合实际注册目录一次发布。收到任一新动态注册数据时，新目录的动态标签从已知空关系开始；继承前一配置目录时，保留该目录的动态关系及序号对应。首次没有内置标签来源时保持 uninitialized。

CraftBody 使用 TCP，按原生远端 TagCollector 处理更新：只要存在 Collector，就先清空全部内置注册表的成员关系，再应用本次各注册表载荷。空标签包也会触发该清空。动态注册表不参与这一步清空；某个注册表的空载荷本身是 no-op，非空载荷替换该表的全部 Holder 成员关系。配置中未收到标签包时，不创建 Collector。

游戏阶段的每个标签包形成独立 Collector。重生沿用同连接的规则，但撤销旧世界读取资格；重新配置撤销旧发布结果，封存后才能取得新范围。后继连接及其他 Bot 不复用标签状态。

## 读取与资格

连接领域提供 worldPort.readTag({registryRef, tagRef}, context)。已知关系中不存在的标签返回空成员；未取得标签来源返回 uninitialized，注册表不在当前目录返回 registryUnavailable。归约失败返回 reductionFailed，并锁定本配置；取消、关闭或过期读取返回 stale。读取失败不发布已处理前缀。

结果包含 binding、stateRevision、sampledMonoMs 和同步 isCurrent。它们用于物理与应用层组合，不进入玩家提示。读取必须持有当前世界签发的 ActionContext；复制上下文、旧世界、旧连接或不再有效的签发均不能取得成员。

流体计算使用当前 minecraft:fluid 标签的 memberIds，不能以固定 water/lava 字符串替代服务器选择。组合计算必须同时复核标签结果和[流体结果](fluid-environment.md)的 isCurrent；标签更新后，原来的序号集合不能继续作为当前规则。

## 预算与恢复

默认最多收集 4096 个注册表、131072 个标签、1048576 个成员和 16777216 字节资源位置文本；装配时可以降低上限。单包复制与跨包持有数据均受预算约束。访问器、Proxy、空缺、额外字段和非 signed32 成员在复制前拒绝。

归约失败后通过新配置重新建立来源，配置封存前不提供规则读取。首次缺少标签时，需要服务器实际下发标签；空 Collector 表示已知清空，不能用于补造缺失来源。

## 验证

[原生参考](../../research/protocol/server-tags-java-1.21.1.md)记录完整内置序号目录及 8 组实际 Payload、MappedRegistry 和 TagCollector 结果。[回归](../../tests/server-tags.test.js)核对成员判定、替换、继承、预算及资格；[领域](../../tests/minecraft-domain.test.js)和[真实 TCP](../../research/protocol/fixtures/minecraft-connection-driver.test.mjs)组合配置、流体选择、重生和双 Bot。

```text
node --test tests/server-tags.test.js tests/minecraft-domain.test.js
node --test --test-name-pattern=服务器标签真实TCP research/protocol/fixtures/minecraft-connection-driver.test.mjs
npm run check
```

这些检查不代替完整物理循环、库存事务或专用 Java 服务端验收。
