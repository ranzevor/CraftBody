# 验证范围

工程检查、静态转录、官方程序运行、实际生产入口、浏览器和真实游戏验收分开登记，每项绑定准确候选、环境、命令、退出码和原始输出。源码或制品发生相关变化后重新运行受影响门禁；版本字符串和测试总数不能替代对象身份。

| 检查 | 实际证明 | 仍需另外验证 |
| --- | --- | --- |
| typecheck / validate | Node/浏览器 JSDoc、目录/代表契约、依赖/来源/模块/链接一致性 | 完整意图 Schema、目标行为、实际 ready、发行与安全 |
| Node tests/*.test.js | 对应实际模块、生产入口和明确合成前提下的行为、失败及恢复 | Minecraft 服务端效果、持续运行和平台兼容 |
| javap 固定字节码转录 | 对应类和指令的静态命题 | 整 Slot、整包解码及网络运行成功 |
| 固定官方 JAR 参考复跑 | 1.21.1 持久化/Slot/包体 CODEC 的真实返回与异常 | CraftBody 库存来源链、在线分发和玩家任务效果 |
| 真实 TCP → 生产驱动/领域/库存 → MCP | 包边界、来源身份、预算、materialize、两个 unresolved 槽和合法恢复 | 专用 Minecraft 服务端登录、移动、窗口事务或建造 |
| 实际 stdio / HTTP | 协议往返、实际 application 分发、权限、重复/未知恢复、期限和关闭 | 完整生产启动装配与真实游戏能力 |
| 本机 WS → 标准 service → 真实 worker | 同一 HTTP 身份/角色/Bot、快照/续接、权限撤销与期限、帧/消息/缓冲配额及真实订阅回收 | 浏览器页面事件消费、远程 WSS、Viewer、实际游戏与持续负载 |
| 实际 Edge + 离线 Web 入口 | 登录、按 Bot 投影、请求与操作恢复、部分键盘和窄屏行为 | Viewer、浏览器 WS、手动控制、屏幕阅读器及完整浏览器矩阵 |
| check:install | 锁定生产闭包、开发依赖缺席、包体读写、双 Bot 工作进程、授权 HTTP、已安装 CLI 的双角色 MCP 往返及 EOF 关闭 | 两个实际游戏 Bot、真实游戏效果、持续运行或生产部署 |
| check:install -- --workspace | 工作目录中独立安装的生产依赖、当前运行模块与 Windows 文件读取脚本摘要、双 Bot 进程、HTTP 和 CLI 的 MCP 往返、缺物品表时的生成提示及关闭 | 源码归档生成与解包、由原件生成物品表、发行制品安装及实际游戏效果 |
| release:check | 当前可直接核对的发行阻断 | 发行批准、许可决定或公开发布 |

## 执行

使用精确 Node 22.15.0、npm 10.9.2，运行：

```sh
npm run typecheck
npm run validate
npm test
npm run check:install
npm run release:check
```

运行完整回归前，按[物品规则](item-rules.md)从自备官方资源生成两组数据。无参数的 `check:install` 验证缺数据时的行为；完整源码发行验收还需向该命令传入生成器的同一组本地原件参数。npm run check 顺序执行前三项，测试并发为 1。新增 tests/*.test.js 会进入实际门禁；research/protocol/fixtures 的额外协议测试独立运行，入口见[协议执行核验](migration/protocol-research.md)。官方探针固定资源、限制 Java 堆，不从测试声明推定账号或世界授权。

## 平台与真实游戏验收前置条件

Windows 的文件凭据正向用例需要当前用户所有、仅当前用户/System/Administrators 可读的真实文件。测试目录继承其他 SID 的允许规则时，读取器应返回 notPrivate。

文件内容测试先用合法材料完成真实私密读取，再断言非法 UTF-8、短/过长材料、硬链接和合法重试的具体结果。若前置条件失败，则相关文件内容分支不能据此判为已通过。Windows 句柄测试须区分成功读取与 ACL 拒绝分支：若仅到达 ACL 并返回 notPrivate，该结果只证明真实文件句柄传递和权限检查，不证明私密材料读取成功；管道中的路径不能触发文件重开另由对应反例验证。Windows ACL 与 POSIX 权限路径应分别在对应平台验证。

真实游戏验收需要专用服务器、世界/账号授权、初态与复位方法。实际游戏、性能和持续运行必须先固定[专用环境](testing.md)及数值判据，不能用本地协议对端或合成 ready 替代。单一平台或离线结果不能替代跨平台、Viewer 或辅助技术验收。
