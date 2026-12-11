# Java 1.21.1 方块规则核对

[BlockRulesProbe](probes/BlockRulesProbe.java)在固定Java 1.21.1客户端上初始化内建注册目录，核对实际Block.getId与迭代顺序；读取全部状态描述、空气、方块实体标记、流体及CollisionContext.empty下的原点形状。[BlockOffsetProbe](probes/BlockOffsetProbe.java)另取40组坐标偏移形状，包含正负编码极值和Java int乘法溢出位置。测试不启动服务器。

[来源清单](reference/block-rules-java-1.21.1-sources.json)保存客户端/映射、30个实际加载依赖、两个探针与三个固定夹具的摘要。客户端SHA256为499f6897d1837516680f3114072d8106e11c9adcd933fe5cf051b551089b0c99。编译使用Java 17，执行使用Temurin Java 21；探针位于craftbody.research包，避免与签名客户端的默认包冲突。

固定minecraft-data 3.117.0的公开1.21.1对象提供1060个方块和26684个状态。继承的1.20.5碰撞表在本次原点/空上下文条件下，全部状态的AABB与游戏本体一致；这项结果不替代实体、物品和方块动画的条件形状来源。属性和流体由独立官方结果逐项对照，包含下降流体amount=8及八种铜格栅的含水falling标记。

位置偏移使用Mth.getSeed的int32乘法、signed64混合和f32除法。EntityCollisionContext.isAbove的阈值为9.999999747378752E-6，严格比较脚底位置。方块状态的既有原点形状先撤销原点偏移，再应用当前位置偏移。基准及偏移夹具由[根回归](../../tests/block-rules.test.js)分别比较；[碰撞契约](../../docs/design/block-rules.md)规定条件缺失和范围查询的结果。

## 复跑

将客户端和依赖放在源清单匹配的位置，或按同样内容替换以下路径。输入SHA256与固定清单匹配后，用javac编译两个探针；classpath包含客户端和列出的全部依赖，使用Java 21运行。运行时以独立输出目录为当前目录，接收游戏初始化生成的logs；classpath和输出文件使用绝对路径。

```text
javac -encoding UTF-8 -cp <libraries>/gson-2.10.1.jar -d <classes> research/protocol/probes/BlockRulesProbe.java research/protocol/probes/BlockOffsetProbe.java
java -cp <classes>;<client>;<libraries>/* craftbody.research.BlockRulesProbe <official-states.json>
java -cp <classes>;<client>;<libraries>/* craftbody.research.BlockOffsetProbe <offset-results.json>
```

Windows使用分号分隔classpath，Linux使用冒号。完整状态参考将碰撞箱坐标排序后取JSON的SHA256，保留状态描述、空气、实体标记及流体；offset参考保留实际坐标和形状。参考字段及数量须与根夹具一致，重跑差异不能通过重写测试预期接受。

公开数据夹具使用既有[MIT许可正文](license-notices/sources/legal-code/MIT-permission-terms.txt)、[数据子模块来源通知](license-notices/packages/minecraft-data@3.117.0/published/minecraft-data/README.md)及[包装层声明](license-notices/packages/minecraft-data@3.117.0/published/README.md)；映射通知也保存在源清单中。夹具服务于版本规则验证，不进入玩家工具注册。

根规则回归逐项覆盖26684状态和40组偏移，条件形状与失效发布路径在碰撞组合回归中验证；Java服务端物理与M2组合验收另行执行。
