# Java 1.21.1 实体网络参考

[EntityNetworkProbe](probes/EntityNetworkProbe.java)初始化固定客户端的 ENTITY_TYPE 注册目录，逐项核对实际注册 ID，读取 130 类 EntityType.getDimensions 的宽、高及 fixed。f32 数值与公开 minecraft-data 1.21.1 目录逐项一致，运行资产保存游戏本体的数值。

8 组 VecDeltaCodec 参考直接调用原生 encode、setBase 和 decode，覆盖零增量、非格点基线、正负半值邻域、signed16 极值及 signed64 饱和/溢出。Math.floor(x+0.5) 在近半值处不能替代 Java Math.round；普通浮点相加不能替代基线量化和 long 加法。原生 DefaultedRegistry 的 byIdOrThrow 对 -1、130 和 signed32 最大值均返回 pig；具名实体包的 registry codec 使用该入口。固定输入、夹具及资产摘要见 [来源清单](reference/entity-network-java-1.21.1-sources.json)。

实体碰撞资格另核对 Entity、Boat、Shulker 与 EntityGetter 的固定版本字节码：Entity 默认 canBeCollidedWith=false，Boat=true，Shulker 使用存活判定；普通生物和矿车不能按全部 AABB 当作玩家硬碰撞。该项为后续物理投影依据，本批没有运行完整 Entity/Level 或 Java 服务端实体模拟。

## 复跑

按来源清单核对客户端、映射与依赖。javac 编译反射探针，Java 21 执行；运行目录位于项目 var 下，输入与输出使用绝对路径。

```text
javac -encoding UTF-8 -cp <libraries>/gson-2.10.1.jar -d <classes> research/protocol/probes/EntityNetworkProbe.java
java -cp <classes>;<client>;<libraries>/* craftbody.research.EntityNetworkProbe <entity-network-inputs-1.21.1.json> <official-types.json> <official-deltas.json>
```

Windows 的 classpath 使用分号，Linux 使用冒号。类型数值逐项比较注册 ID、资源名与 f32 尺寸；位移逐项比较量化基线和目标。客户端实体演进及真实服务端验收另按 [实体契约](../../docs/design/entity-network.md)及 S2 实施。
