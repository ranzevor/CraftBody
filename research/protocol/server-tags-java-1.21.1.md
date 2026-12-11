# Java 1.21.1 注册序号与标签参考

[TagRegistryProbe](probes/TagRegistryProbe.java)初始化固定客户端注册表，遍历 BuiltInRegistries.REGISTRY 中的全部 78 个注册表。每个资源位置按实际注册序号保存，共 5825 个；遍历顺序与 getId 逐项比较，不以公开数据包中的数组位置推断。

探针对原生 FLUID 注册表实际调用 TagNetworkSerialization.NetworkPayload.applyToRegistry、MappedRegistry.resetTags 和 TagCollector.updateTags。8 组参考分别记录 Holder.is(TagKey) 的成员序号及命名 HolderSet 的迭代内容，覆盖非法序号、重复成员、空载荷、非空替换、远端清空、空 Collector 和配置收集时的末次载荷。

非空载荷省略旧标签时，命名 HolderSet 仍可能保留旧内容，而 Holder 成员关系已经清空；两种输出分别保存在夹具中。标签服务读取的是实际成员关系。[来源清单](reference/server-tags-java-1.21.1-sources.json)保存客户端、映射、库、探针和输出摘要。

TagCollector 的 RegistryAccess 夹具只提供真实 FLUID 注册表；刷新入口及成员更新调用原生实现。配置目录重建与继承对照 RegistryDataCollector 字节码，游戏阶段每包创建 Collector 对照 ClientPacketListener；探针未运行完整客户端连接或 Java 服务端。动态注册回归使用明确的目录夹具验证序号和成员逻辑，不证明相应注册对象的完整游戏 codec。

## 复跑

核对来源摘要后，用 Java 17 编译反射探针，Java 21 执行。输出及运行目录放在项目 var 下。

```text
javac -encoding UTF-8 -cp <libraries>/gson-2.10.1.jar -d <classes> research/protocol/probes/TagRegistryProbe.java
java -cp <classes>;<client>;<libraries>/* craftbody.research.TagRegistryProbe <official-registries.json> <official-tags.json>
```

Windows classpath 使用分号，Linux 使用冒号。比较完整注册目录、成员序号、命名集合内容及每个场景；原生运行材料不随项目源码分发，来源与许可保留在对应清单。

状态与组合契约见[服务器标签](../../docs/design/server-tags.md)，[查询回归](../../tests/server-tags.test.js)和[真实 TCP](fixtures/minecraft-connection-driver.test.mjs)分别验证规则与连接装配。
