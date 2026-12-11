# Java 1.21.1 客户端实体数值参考

[EntityCollisionProbe](probes/EntityCollisionProbe.java)通过固定游戏客户端和官方映射调用原生方法。探针仅初始化参考所需注册表，用反射建立纯方法的必要字段；不运行完整 Level、实体 AI、玩家物理循环或 Java 服务端。

| 参考 | 固定范围 |
| --- | --- |
| Entity.lerpPositionAndRotationStep | 4 组、24 帧，包含 f32 角度、正负 yaw 环绕、一步/三步/十步及大坐标 |
| Shulker.updatePeekAmount/getPhysicalPeek | 8 组、123 帧，包含打开、关闭、部分目标、signed byte 负值、超过 1 的输入和原生上下界 |
| Shulker.getProgressAabb | 39 组，覆盖六向、不同开合、缩放上限和睡眠尺寸偏移 |
| Mth.floor 的潜影贝吸附输入 | 5 组，包含半值、负数和 signed32 窄化溢出 |
| Shapes.create(AABB) | 6 组独立箱及上述 39 身体，包含内部网格、近端点量化、空形状和单位网格 |
| Direction.BY_ID | 10 个注册序号，包含负值、越界与 signed32 两端 |
| Mth.sin/cos | 14 组，包含正负、大值、f32 极值和非有限输入 |
| Shulker.createAttributes | 完整 19 项 supplier 默认值 |
| Mth.SIN | 65536 项 f32，按 little endian 固定为 262144 字节运行资产 |

Gson 对 float 的默认序列化生成可回读为 f32 的短小十进制，JavaScript 按 f64 读取时会丢失实际 f32 数值。探针对角度、开合及三角函数先扩展为 double，再写夹具，保存数值本身；输入及结果均在[来源清单](reference/entity-collision-java-1.21.1-sources.json)记录摘要。

碰撞资格、插值步数、骑乘逐包关系及尺寸回调另核对固定字节码：玩家默认 Entity.canCollideWith 使用目标 canBeCollidedWith 和同根载具判定；Boat/ChestBoat 为硬碰撞，Shulker 按存活判定。网络相对移动受本地控制条件限制；客户端关系处理不挂接后来生成的未知乘客。LivingEntity 的睡眠宽度与缩放刷新分别保留。实现契约见[客户端实体](../../docs/design/entity-client.md)。

正弦表和 supplier 为固定版本数值数据，项目代码通过该数据实现自身端口。客户端、映射及探针库用于隔离验证，不进入正式运行依赖。来源及必要许可与既有[实体网络参考](entity-network-java-1.21.1.md)保持对应；固定映射许可原文见来源清单。

## 复跑

按来源清单核对客户端、映射、库、探针和输入。Java 17 编译反射探针，Java 21 执行；运行目录位于项目 var 下，输入输出均使用绝对路径。

```text
javac -encoding UTF-8 -cp <libraries>/gson-2.10.1.jar -d <classes> research/protocol/probes/EntityCollisionProbe.java
java -cp <classes>;<client>;<libraries>/* craftbody.research.EntityCollisionProbe <entity-collision-inputs-1.21.1.json> <official-collision.json> <sin-f32le.bin>
```

Windows classpath 使用分号，Linux 使用冒号。比较官方输出与 tests/fixtures/entity-collision-java-1.21.1.json、19 项 supplier 及完整正弦二进制，不能只比较输入数量。

客户端、世界与协议组合由[回归入口](../../tests/entity-client-store.test.js)和[真实 TCP](fixtures/minecraft-connection-driver.test.mjs)另行验证。TCP 用原生属性序号 24 发送 generic.scale，避免公开资料的 22 项映射误写其他注册项；这项检查不替代专用 Java 服务端验收。
