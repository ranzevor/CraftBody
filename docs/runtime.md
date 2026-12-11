# 启动与运行

启动器装配 Bot 会话、包体读写、规则/配方/世界/实体/玩家/库存归约、队列、玩家应用、MCP 和 Web。每个 Bot 使用独立 Node 工作进程、会话和时钟。管理事件与只读观看使用独立的有界 IPC 和 WebSocket，浏览器订阅支持恢复。自动物理步进、98个玩家意图、MCP通知、手动控制和完整Viewer继续实施。游戏就绪由规则、世界、玩家、位置和库存的实际同步状态共同决定，其中规则要求当前配置、标签和完整配方均已同步。

## 安装与 MCP

使用 Node 22.15.0、npm 10.9.2。在源码根目录执行：

~~~sh
npm ci --ignore-scripts
node bin/craftbody.js --check-config --config config/runtime.local.example.json
node bin/craftbody.js --config config/runtime.local.example.json
~~~

示例默认不连接游戏。首次查询物品或连接游戏前，按[物品规则](item-rules.md)用本机游戏资源运行 `npm run rules:generate`。将服务器和游戏身份改为自己有权使用的目标，再通过 control_session/connect 请求连接，或在配置中明确启用 autoConnect。当前仅实现 offline 登录；其他身份方式明确不在此入口支持范围。

MCP 客户端使用 node 的绝对路径，参数为本项目 bin/craftbody.js 的绝对路径以及 --config 文件路径。服务 stdout 只输出 JSON-RPC，每行一条；诊断进入 stderr。命令行也可用 npm --silent start，避免 npm 自身横幅进入 MCP 协议。--help、--version 是独立命令，不启动服务。

默认配置没有 Bot，get_game_context/roles 返回空列表。示例有一个尚未连接的角色，位置、健康和库存保持未知；未满足真实游戏同步时不会接受依赖 ready 的等待或动作。

## Web

Web 默认关闭。启用前配置主体、角色和 Bot 范围，运行 npm run build:web，启动器从 var/web-builds 中读取与源码受信摘要绑定的构建。生产目录也可放在包根 web-dist，或通过 CRAFTBODY_WEB_ASSETS 指定目录；该环境变量只改变位置，不能改变受信来源摘要。

bearer 模式仅解析配置中明确引用的环境变量或私密文件。私密文件须满足对应平台的所有者、权限和身份检查。localToken 模式只在交互终端显示短期一次性口令；没有交互终端时使用 bearer 引用，避免把口令交给后台日志采集器。

Web 变更须同步核对 src/contracts/web-build.js 与实际构建的 sourceSha256，并回归资源加载、安装和浏览器入口。Web 制品校验失败时启动回收已有 Bot 与认证，不继续自动连接。

## 状态与关闭

Minecraft连接建立与同步期限为15000毫秒，单条协议回复期限为3000毫秒。原始区块按固定26684状态目录接入。动态注册按当前配置代次解析11张表，并分别累计成功、非法和未支持项。只有全部表完成解析时rules同步成立。专用1.21.1服务器已验证双Bot就绪、复杂物品同步、换维度和重连。

EOF、Ctrl+C、SIGTERM 和显式关闭停止新工作，分别收敛 HTTP 身份/请求、玩家与管理授权、动作、Bot 连接、工作进程和 MCP 输出。父服务只使用第一个关闭期限。结果区分正常关闭、超时、失败；输出管道失败即使资源已释放仍为失败。CLI 失败返回非零，残留句柄不能无限维持宿主。

取消、死亡、配置或维度代次变化会撤销旧上下文并取消队列。未知效果保留在对应结果中，不能自动重发；进程重启后的持久恢复尚未实现。完整能力及真实游戏结果见[覆盖矩阵](coverage.md)和[验证范围](verification.md)。

启动时先完成各 worker、认证、受信 Web 和 MCP 装配，再处理明确配置的自动连接。worker 仅继承系统启动所需环境，不接收父进程凭据、NODE_OPTIONS 或其他 Bot 配置；管理/开发权限与玩家权限分别签发。一个 worker 异常退出时，其角色显示 isolated，其他角色继续查询。当前不自动重启或重放写入，需要诊断后重启服务；旧授权和旧操作不能跨新进程复用。

启动取消也会立即开始资源关闭。首次期限已过或某个释放器失败时，继续启动其余原释放器；超时和未确认退出仍保持失败信息，不改写为正常关闭。

源码运行测试使用分配给本测试的本机 TCP/HTTP 端口。它们验证启动、身份和清理，不构成真实 Minecraft 世界验收。
