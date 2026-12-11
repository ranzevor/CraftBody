# 会话与执行内核验收

内核以独立实例和已签发端口约束执行。规范见[内核契约](../design/kernel.md)，队列见[动作队列](../design/action-queue.md)，实际启动装配见[运行入口](../runtime.md)。

| 模块 | 实现 | 行为回归 |
| --- | --- | --- |
| 时钟与上下文 | [类型](../../src/contracts/kernel.js)、[单调时钟](../../src/sessions/clock.js)、[上下文](../../src/application/actionContext.js) | [K01–K03、父期限、替换与取消重入](../../tests/action-context.test.js) |
| 会话 | [BotSession](../../src/sessions/botSession.js) | [K04–K05、死亡/重同步、迟到事件与构造重入](../../tests/bot-session.test.js) |
| 观察与规则 | [ObservationStore](../../src/world/observationStore.js) | [K06、K16、真实高度、覆盖缺口与实例连续性](../../tests/observation-store.test.js) |
| 租约与保持 | [ControlArbiter](../../src/scheduler/controlArbiter.js) | [K07–K09、可配置输入预算与父期限、资格投影及紧急收尾](../../tests/control-arbiter.test.js) |
| 最终发送 | [SendGuard](../../src/sessions/sendGuard.js) | [K05、K10、一次领取、期限竞态及潜在已发错误](../../tests/send-guard.test.js) |
| 实际作业 | [WorkActivity](../../src/safety/workActivity.js) | [K14–K15、证据撤销、区间并集及等待确认](../../tests/work-activity.test.js) |
| 移动窗口 | [MovementWatchdog](../../src/safety/movementWatchdog.js) | [K11–K17、滑动边界、暂停端点与迟到刷新](../../tests/movement-watchdog.test.js) |
| 收敛与效果 | [ResourceScope](../../src/sessions/resourceScope.js)、[OperationScope](../../src/application/operationScope.js)、[EffectLedger](../../src/sessions/effectLedger.js) | [资源顺序与固定期限](../../tests/resource-scope.test.js)、[取消与不可变终态](../../tests/operation-scope.test.js)、[确认与未知效果](../../tests/effect-ledger.test.js) |
| 组合 | [内核组合](../../tests/kernel-integration.test.js)、[FakeClock](../../tests/helpers/fakeClock.js) | 两会话交错、代次失效、真实作业边界、部分变化、取消及资源收敛 |

## 装配和关闭要求

每个 Bot 持有独立 Session、Clock、观察、仲裁、效果账本和移动服务。私有登记核验 Context、租约、领取及证据身份。原语只接收必要端口，动作不能取得底层 writer。

Session 先登记关闭器，再构造启动连接；规则、世界、玩家、位置、库存及代次一致才可 ready。配置重入、死亡、重生和校正先阻断旧执行。同步重入与迟到回调不能启动已关闭连接或修改后继实例。

资源按依赖登记、按原所有者 LIFO 收敛。操作/事务先结束，再关闭连接，Clock 最后关闭。首次清理确定绝对期限，子清理与重复关闭不延长期限。失败保留 pending、已确认变化和未知效果，要求宿主隔离；实际 worker 退出须另核进程结果。

子上下文只收窄权限和期限，沿用 operationRef 与取消信号。替换先撤销旧代次并收敛，再签发新上下文。组合不重新排队，重规划、短输入刷新、零帧及租约交接不重置移动周期。

仲裁器保存每项输入的真实贡献者。实际发送复验当前 Context/租约/观察及一次资格；接受发送不能当作目标完成。清理权限只作用于原资源，旧连接结束或资源换主后，不向后继连接补发旧清理。

实际挖放证据由可信交互端口签发；排队、标志和等待确认不计作业。开始时间不得倒填；目标失效、取消和到期截断区间，重复区间只计一次。物理采样需有限坐标、真实覆盖及连续实例；迟到采样先核验已到期窗口，校正跳变不算进展。

OperationScope 统一根/子资源及自动收尾。终态一次生成，迟到证据仅更新原账本。效果投影失败使用 null 与具体问题，不能伪装空效果。

## 证据边界

运行 `npm run check` 纳入类型、契约、依赖/模块、资料和根测试。纯夹具只证明端口行为；真实协议、物理、窗口、worker、MCP/Web 和 Java 服务端效果分别验收。当前结果及平台范围见[验证记录](../verification.md)。玩家意图不会因内核夹具通过而自动开放。
