# Java 1.21.1 碰撞与物理候选核对

[MovementCollisionProbe](probes/MovementCollisionProbe.java)在固定客户端中调用 Entity.collideWithShapes 与 collectCandidateStepUpHeights，并按核对的 Entity 台阶选择步骤组合结果。96 组输入覆盖水平顺序、网格、1e-7 阈值、初始重叠、下落台阶、独立顶板，以及六组真实 WorldBorder 碰撞形状。无穷坐标在 JSON 中保存为字符串 Infinity/-Infinity，回归仅在读取固定夹具时还原为数值。

[CollisionCoordinatesProbe](probes/CollisionCoordinatesProbe.java)逐状态核对实际 Block.getId 顺序，读取 CollisionContext.empty 下的原生坐标。26684 状态压缩为 277 组坐标，特殊工厂形状单独记录。运行数值资产和 [固定结果](../../tests/fixtures/movement-collision-java-1.21.1.json)的摘要见 [来源清单](reference/movement-collision-java-1.21.1-sources.json)。原 90 组结果与扩展前保持逐项一致，96 组与项目计算器的位移和台阶选择均一致。

该参考验证形状计算及台阶组合，不运行完整 Entity/Level、客户端物理循环或 Java 服务器。世界读取与真实 TCP 组合另由 [对应回归](../../docs/design/movement-collision.md)验证，完整服务端闭环仍在 S2-09。

## 物理候选

隔离读取官方 npm 发布的 prismarine-physics 1.11.1，使用公开 Physics、PlayerState 与 simulatePlayer；来源、完整性、实际依赖和该包 MIT 正文保存在 [候选清单](reference/physics-candidate-1.11.1-sources.json)。隔离依赖 vec3 0.2.0 声明为 BSD，发布包与固定上游提交均无具体许可正文；其发布元数据及完整树已归档，该项不构成正式依赖准入。

身体范围为 [-0.3,0,-0.3] 至 [0.3,1.8,0.3]，请求位移为 (1,0,2)，碰撞箱为 [0.4,0,0.4] 至 [1,1,1]。候选计算得到 (1,0,0.10000000000000003)，游戏本体得到 (1,0,2)。候选的固定水平轴顺序不能满足 1.21.1 本次参考。该版本不作为正式物理内核；项目维护 1.21.1 计算器，动力学与控制仍须继续实现和验收。

```text
node research/protocol/probes/physics-candidate-probe.mjs <isolated-candidate-directory> <result.json>
```

隔离目录使用已核对发布包的 package 根入口；其 node_modules 显式提供 minecraft-data 3.117.0、prismarine-nbt 2.8.0 和 vec3 0.2.0，前两项复用独立协议研究闭包。复跑不安装根项目依赖，不调用候选私有模块。

## 官方复跑

按来源清单核对客户端、映射和依赖摘要。javac 只编译反射探针，运行使用 Java 21；运行目录放在项目 var 下，接收初始化日志。classpath 和输入/输出使用绝对路径。

```text
javac -encoding UTF-8 -cp <libraries>/gson-2.10.1.jar -d <classes> research/protocol/probes/MovementCollisionProbe.java research/protocol/probes/CollisionCoordinatesProbe.java
java -cp <classes>;<client>;<libraries>/* craftbody.research.MovementCollisionProbe <movement-inputs.json> <official-movement.json>
java -cp <classes>;<client>;<libraries>/* craftbody.research.CollisionCoordinatesProbe <official-coordinates.json>
```

Windows 的 classpath 使用分号，Linux 使用冒号。位移输入固定为 reference/movement-collision-inputs-1.21.1.json；结果逐项比较位移、台阶选择及输出形状，坐标资产逐项比较完整状态索引和坐标集。差异须定位输入、算法或版本来源，不能通过改写预期接受。
