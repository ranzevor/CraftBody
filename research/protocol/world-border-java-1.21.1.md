# Java 1.21.1 世界边界核对

[WorldBorderProbe](probes/WorldBorderProbe.java)在固定客户端上初始化游戏注册目录，以可控NanoTimeSource驱动实际WorldBorder；每次采样分别读取tick前后状态。24组输入覆盖一般中心、分数坐标、绝对坐标裁剪、零直径、零/负时长、signed32之外、安全整数之外及signed64上界。共120次时间采样，并由实际ClientboundInitializeBorderPacket和ClientboundSetBorderLerpSizePacket生成48个包体。

[来源清单](reference/world-border-java-1.21.1-sources.json)记录客户端、映射、classpath依赖、探针与固定夹具的摘要。WorldBorder对应dut，Moving/StaticBorderExtent对应dut$b/dut$d，客户端边界处理对应fzg；初始化与lerp包对应ade/aep。Util.getMillis使用NanoTimeSource转换的整数毫秒。探针只在进程内替换时钟，结束时还原原来源，不启动服务器。

## 时长字段与读取

固定minecraft-data 3.117.0的两个公开边界描述符将speed写为varint，实际Java包均调用FriendlyByteBuf.readVarLong/writeVarLong。该差异既影响超过signed32的时长，也导致候选serializer无法接受规范BigInt参数。

[边界描述符适配](../../src/adapters/minecraft/borderWire.js)先核对固定字段顺序和原类型，再创建仅用于两个具名分支的私有VarLong描述符。入站由项目预检器直接物化，出站由项目writer编码；原公开目录保持不变。[48包体回归](../../tests/border-wire.test.js)逐字节比较官方产物，[公开组合](fixtures/packet-border-semantics.test.mjs)同时核验原候选的失败或错误值。

226包基线中的这两个包使用正式自有边界及0n规范时长；其余候选基线继续保持原验证路径。低层原目录编码器只参与零时长的共同字节基线，非零及64位时长由独立官方参考验证。

## 状态与形状

几何边线由中心±当前直径/2裁剪到±absoluteMaxSize；碰撞形状内部矩形采用floor(min)与ceil(max)，外侧为碰撞区域。插值使用整数毫秒差转double后除以long转double的持续时间；signed64剩余时间保持原整数。

初始化处理仅在剩余时长大于零时调用lerp，其他情况setSize；独立lerp处理直接调用lerpSizeBetween。from==to创建静态范围，其余创建移动范围；tick在剩余时长不大于零时切换为目标静态范围。读取状态不能把已到期但尚未tick的移动范围改写为静态。

WorldBorder.isInsideCloseToBorder使用身体X/Z宽度与1的最大值，检查距离小于两倍该值，并检查玩家中心位于按该值扩展的边界内。[状态契约](../../docs/design/world-border.md)区分服务器输入、边线采样和后续物理组合，单独的边界状态不证明移动已执行。

## 复跑

核对来源清单摘要后，使用Java 17编译探针，Java 21执行。classpath包含客户端与清单中的依赖；以独立输出目录为当前目录接收初始化日志，并使用绝对路径。

~~~text
javac -encoding UTF-8 -cp <libraries>/* -d <classes> research/protocol/probes/WorldBorderProbe.java
java -cp <classes>;<client>;<libraries>/* craftbody.research.WorldBorderProbe <world-border.json>
~~~

Windows使用分号分隔classpath，Linux使用冒号。输出须与固定参考保持24组、120次采样、48个包体及全部值一致；差异应核查版本、时钟与包体来源。映射声明、公开目录许可及来源通知保存在清单列出的归档位置。

