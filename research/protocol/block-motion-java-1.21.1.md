# Java 1.21.1 方块运动与流体数值参考

[BlockMotionProbe](probes/BlockMotionProbe.java)初始化固定客户端注册表，按 BLOCK_STATE_REGISTRY 实际注册顺序提取 26684 状态。摩擦、速度及跳跃系数直接调用原生 Block；流体描述直接读取 FluidState，注册序号从 FLUID 注册表取得。流体种类、amount、source、falling 与现有方块规则逐项一致。

规则按完整值去重为 90 组。固定支撑面仅从已建立的 BlockState 缓存取得，179 个状态保留 null。动态支撑的参考用例使用各自 BlockGetter 和实际状态方法另行计算，不以空世界所得结果当作所有场景的固定值。

113 组高度和流向直接调用 FluidState.getHeight/getFlow，覆盖水与岩浆全部 level、上方同类/相异流体、四向差值、跌落路径、阻挡、冰块例外、含水方块及动态支撑。BlockGetter 由输入格子建立，未列格子明确为空气；该约定仅用于参考夹具，运行查询遇到未加载格子返回未知。

其中 37 组附加身体接触计算使用原生 AABB.deflate、Mth.floor/ceil 和 Vec3 的归一化、缩放、相加及长度。循环和条件对照 Entity.updateFluidHeightAndDoFluidPushing 的固定字节码，保留 X/Y/Z 顺序、累计最大深度、f32 表面高度、零流向计数、玩家/非玩家均值处理和最小推力。这些结果验证计算片段；探针未构造完整 Level 或运行 Entity tick。标签选择以输入的流体注册序号集合表达，不假定某个服务器标签的实际内容。

字段与夹具中的 f32 先扩大为 double 再序列化，保留原生数值。空流体及缺少固定支撑面显式写 null。[来源清单](reference/block-motion-java-1.21.1-sources.json)保存客户端、映射、库、探针、输入、目录及输出摘要，许可来源沿用固定版本数值参考的对应原文。

## 复跑

校验来源清单后，用 Java 17 编译反射探针，Java 21 执行。运行目录位于项目 var 下，输入输出使用绝对路径。

```text
javac -encoding UTF-8 -cp <libraries>/gson-2.10.1.jar -d <classes> research/protocol/probes/BlockMotionProbe.java
java -cp <classes>;<client>;<libraries>/* craftbody.research.BlockMotionProbe <block-motion-inputs-1.21.1.json> <official-block-motion.json> <official-flows.json>
```

Windows classpath 用分号，Linux 用冒号。比较完整规则目录、状态索引、流体注册序号以及每个高度、流向、深度、推力和速度字段。部分用例通过不能证明全部状态或完整运动已验收。

实际世界组合和恢复契约见[流体环境](../../docs/design/fluid-environment.md)，运行回归见[查询夹具](../../tests/fluid-environment-query.test.js)及[真实 TCP](fixtures/minecraft-connection-driver.test.mjs)。
