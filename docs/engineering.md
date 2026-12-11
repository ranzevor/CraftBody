# 开发与依赖

## 模块

| 位置 | 当前实现 |
| --- | --- |
| src/bootstrap | 配置/覆盖/来源摘要、单 Bot 与最小环境投影、Web 秘密解析、单 Bot worker、MCP/Web 启动/回滚/关闭 |
| src/adapters/minecraft | 自有 Socket、framing、包体读写、生命周期、领域归约与网络物品来源 |
| src/adapters/mcp | 2025-06-18 stdio JSON-RPC，调用玩家 application |
| src/adapters/events | 本机版本化 WS、逐身份/Bot订阅、有界发送与恢复关闭 |
| src/adapters/http | 原生 HTTP、严格请求/读路由、身份/期限、受信页面资源、关闭屏障 |
| src/contracts | 24/122 唯一目录、玩家数据契约、运行策略及有界 JSON |
| src/application | 24 个实际意图、动作上下文、父期限、操作清理及有界事件续接；其余意图明确不可用 |
| src/management | 独立七项管理契约、身份/会话、按主体的请求账本与玩家事件授权 |
| src/sessions、src/scheduler | 单调时钟、代次、资源作用域、最终发送、效果账本、租约及串行队列 |
| src/world | 观察、玩家状态、区块、世界边界、服务端标签与实体镜像 |
| src/physics | 固定版本碰撞、客户端实体、流体查询和分阶段旅行计算，自动节拍及客户端输入继续装配 |
| src/inventory | 46 槽/cursor 原子归约、装备镜像；窗口交互事务缺失 |
| src/safety | 移动监测、作业证据及运行策略执行 |
| src/viewer、web | 中文控制台、事件恢复、Three.js第一视角、自有网格worker、只读观看流及客户端素材导入，手动控制继续实现 |
| config、tests、tools | 配置契约、实际回归、构建及工程门禁 |
| research/protocol | 独立锁定的协议参考、官方观察、夹具及第三方许可 |

目录或模块存在不能替代实际能力验收。v0.1.0 源码交付范围见[版本范围](release-v0.1.0.md)，完整产品状态见[覆盖矩阵](coverage.md)。

## 检查与构建

从自备资源[生成物品数据](item-rules.md)后，npm run check 顺序执行根目录与浏览器 typecheck、validate、tests/*.test.js，测试并发为 1。validate 核目录、代表契约、依赖闭包、模块边界、固定策略、配置与文档链接；代表样例不等于 122 项完整 Schema。当前处理器的封闭输出定义、发布投影及恢复语义见[玩家实际接口](player-api.md)。research/protocol/fixtures 的额外 TCP 门禁单独记录。

npm run build:web 用锁定的 Acorn 检查本地 ESM/HTML/CSS，生成带来源摘要的资源目录和清单，再交由生产加载器复核。运行时不需要 Acorn 或 TypeScript；详细信任边界见[Web](web.md)。

npm run check:install 在操作系统临时目录中使用已有缓存、精确 lock、ignore-scripts 和 omit=dev。实际安装子进程加载配置、env 凭据、空 Bot 玩家/管理应用、预构建页面和 HTTP，执行匿名拒绝、登录、目录读取并关闭资源。随后启动安装后的 CLI 子进程完成实际 MCP 往返与 EOF 关闭，确认开发及研究协议包缺席。检查结果、lock 摘要和行为结果输出到 stdout，临时安装目录在成功或失败后清理。需要保存输出时，将其重定向到仓库外。无原件时检查干净安装的缺数据响应。传入 `rules:generate` 的原件参数时，安装检查在解包后的隔离安装中重新生成数据并验证完整查询。完整游戏能力按[验证范围](verification.md)另行验收，运行入口见[启动与运行](runtime.md)。

CI 定义包含 Windows 和 Ubuntu；当前本机结果不能作为当前候选 Linux 或远端 CI 已通过的证明。门禁含义及未通过条件见[验证](verification.md)。

## 依赖准入

| 包 | 使用边界 |
| --- | --- |
| ajv 8.20.0 | 生产配置、玩家结果与工程 JSON Schema 2020-12，公开入口 ajv/dist/2020.js；MIT |
| ws 8.22.0 | 本机管理事件 WebSocket 的公开 ws 入口；MIT，纯 JavaScript 闭包，无必需传递包 |
| @types/ws 8.18.2 | WebSocket 开发类型，复用已锁定 @types/node；MIT |
| typescript 7.0.2 | Node 和浏览器 JSDoc/checkJs；Apache-2.0 |
| acorn 8.19.0 | 工程 ESM 分析与 Web 构建；MIT |
| @types/node 22.20.5 | Node 开发类型；MIT |

Ajv、其四项传递依赖及 ws 属于生产闭包，其余直接包为开发依赖。ws 的可选 bufferutil/utf-8-validate 不纳入锁定闭包；压缩不协商。ws 与类型包原许可分别保存在 [ws-MIT](licenses/ws-MIT.txt) 和 [types-ws-MIT](licenses/types-ws-MIT.txt)。[依赖清单](dependencies.json)与锁文件逐项记录版本、完整性、公开入口和许可。工程门禁拒绝缺少传递包、准入字段或把运行包标成 dev。游戏模型只依赖内部契约和 Node 内置端口。

Windows 文件凭据读取使用已有系统 PowerShell 5.1/.NET 与公开文件句柄 API。PowerShell 脚本使用 UTF-8 BOM，.editorconfig 为 *.ps1 单独指定编码，避免保存后被系统 ANSI 误解码。Add-Type 仅编译固定互操作声明。合成测试文件显式设置私有 DACL，已验证真实句柄读取、非法编码和长度、硬链接拒绝及恢复。生产读取器只核对权限。Linux 的 O_NOFOLLOW/uid/mode/文件身份路径在对应平台单独验收。

协议参考的独立 76 包闭包尚未作为根项目游戏运行依赖准入。禁止 Mineflayer、mineflayer-pathfinder、私有入口及内嵌高层实现，检查覆盖源码、类型、工程与测试。Viewer 的源码、WASM、素材、运行与构建闭包须逐项准入。

Node 22.15.0、npm 10.9.2 是精确基线。更新依赖或运行版本时核公开入口、完整性、许可、传递闭包及受影响回归。项目自有源码与文档采用 Apache-2.0，第三方材料保留各自许可。

## 配置与协作

[配置加载器](../src/bootstrap/configuration.js)实现命令行、白名单环境、文件、默认值的覆盖，并逐层拒绝非法原始值和未知字段，见[配置说明](configuration.md)。主服务使用实际 worker/监督器；投影、私有 IPC、授权和真实进程退出分别有回归，不从 Schema 校验推断游戏同步。

会话不导入具体动作，Minecraft 适配器不选择目标；MCP 及 HTTP 玩家入口调用玩家 application 及其同源输出校验，管理与开发调用独立契约。装配负责会话失效、队列取消、租约和发送守卫，内部模块通过不能推定整条游戏链成立。

贡献、维护和专用环境见[贡献指南](../CONTRIBUTING.md)、[维护](maintenance.md)及[测试契约](testing.md)。
