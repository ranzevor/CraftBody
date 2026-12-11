# 世界边界状态

[边界实例](../../src/world/worldBorder.js)接收[固定具名输入](../../src/adapters/minecraft/worldBorderPacketInput.js)，由[区块世界](world-state.md)持有。它提供移动、感知和Viewer所需的边界依据；玩家工具目录不增加入口或调试参数。

## 来源与生命周期

初始化包提供中心、旧/新直径、过渡时长、绝对坐标上限与警告值。随后五种增量分别修改中心、过渡、尺寸及两种警告。初始化前的增量可保存，但读取保持uninitialized；内部构造默认值不能成为服务器已确认状态。

readBorder使用与readBlock相同的已签发上下文，检查Bot、连接、配置、世界、执行代次、取消与期限。采样前后重验当前世界修订；失效时返回stale，不发布混合来源。重生、重新配置、后继连接和关闭撤销原边界实例。两个Bot不共享状态。

中心和直径保留有限double，直径非负；坐标上限和警告值接受非负signed32。时长保持signed64 BigInt，不转为JavaScript安全整数。错误输入在提交前拒绝，旧状态不被部分覆盖。

## 时钟与形状

过渡使用实例单调时钟的整数毫秒，并按Java double转换计算旧直径与目标直径之间的插值。初始化时长不大于零直接使用目标直径；独立lerp包保留游戏本体的过渡状态。相同旧/新直径直接静止。

readBorder返回冻结的实际中心、当前直径、警告、状态、过渡及采样时刻。bounds将中心±直径/2裁剪到±绝对坐标上限；collisionBounds将最小边线向下取整、最大边线向上取整，与游戏本体的边界碰撞形状一致。两种矩形不能互相替代。

tickBorder供物理循环调用：过渡结束时固定目标直径并关闭过渡，第一次实际结束增加世界修订，重复调用幂等。该端口不创建计时器、动作期限或运动周期。时钟倒退或超出可精确表示的整数毫秒域时拒绝采样。

世界边界碰撞还需要玩家当前位置与身体范围。物理组合应采用Java 1.21.1的近边界判定：令r=max(本次扫描范围的X/Z宽度,1)，边界距离小于2r且玩家中心位于扩大r的边界内时采用collisionBounds形成的外侧碰撞。仅有坐标落于边界外不能推导本次位移应受阻。

[方块碰撞查询](block-rules.md)查询方块，[位移计算](movement-collision.md)已组合近界形状、方块与明确的实体来源。完整实体归约、动力学、物理步进和合法控制继续按[原语验收](../acceptance/minecraft-primitives.md)实施。

## 验证与恢复

[官方参考](../../research/protocol/world-border-java-1.21.1.md)覆盖24组状态、120次时间采样与48个包体。[规则回归](../../tests/world-border.test.js)逐项核验几何、插值、tick、64位时长、只读值和未知来源；[领域回归](../../tests/minecraft-domain.test.js)覆盖重生、配置与双Bot隔离。

[包边界回归](../../tests/border-wire.test.js)验证正确的VarLong、完整消费、非法包体、请求保真和固定目录漂移。[公开组合](../../research/protocol/fixtures/packet-border-semantics.test.mjs)保留原候选编解码的错误表现。[真实TCP场景](../../research/protocol/fixtures/minecraft-connection-driver.test.mjs)直接传入官方包体，验证当前边界归约及新配置中的基线撤销。

恢复通过当前连接的完整初始化重建，不复制旧边界或自动恢复旧过渡。复跑：

~~~text
node --test tests/world-border.test.js tests/border-wire.test.js tests/minecraft-domain.test.js
node --test research/protocol/fixtures/packet-border-semantics.test.mjs
node --test research/protocol/fixtures/minecraft-connection-driver.test.mjs
npm run check
~~~
