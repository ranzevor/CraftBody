# Web 使用与实现边界

Web 提供玩家状态查询、固定玩家工具调用、请求/操作恢复，以及按独立角色开放的管理、开发和第一视角观看入口。HTTP 实现在[server.js](../src/adapters/http/server.js)，管理操作在[application.js](../src/management/application.js)，浏览器源码位于[web](../web/index.html)。页面已订阅同一 HTTP 身份的玩家应用事件，标准主服务通过私有 worker IPC 转发。Viewer 使用 Three.js 与自有渲染层，手动连续控制仍需接入。

## 离线检查

使用固定 Node/npm 安装开发依赖后，在项目根目录的交互终端执行：

```sh
npm run build:web
node tests/fixtures/web-console.js
```

终端输出随机本机 origin、页面来源摘要和临时构建目录。访问 origin，用以下公开合成凭据登录：

| 凭据 | 角色及 Bot |
| --- | --- |
| admin-admin-admin-admin-admin-admin- | manager、developer、player，仅 A |
| observer-observer-observer-observer- | viewer，仅 B |
| player-player-player-player-player-player- | player，仅 B |

这些值仅供离线夹具使用。夹具拥有真实 HTTP、真实应用分发及合成 ready/状态，不连接 Minecraft；不能用它验证游戏效果。当前页面支持状态、背包、操作查询，以及已实现的 wait_for.duration 等入口；未完成的意图显示不可用。

输入 stop 后回车，或按 Ctrl+C 关闭。标准输入 EOF 也会触发关闭。关闭结果输出到终端，临时构建目录自动删除。测试入口不得作为公开部署服务。

## 登录与权限

本机一次性令牌由认证模块在内存中生成，60 秒有效、一次交换、每主体仅保留一个。交互式 CLI 可交付该口令；独立 web-login 命令和私密令牌文件交付尚未实现。bearer 模式通过[秘密解析器](../src/bootstrap/secrets.js)仅解析选定的 env: 或 file: 引用；秘密不会进入 worker 配置。

浏览器交换建立 HttpOnly、SameSite=Strict 会话；代理 HTTPS 使用 Secure/__Host- cookie。浏览器不持久保存令牌或 CSRF 值。所有角色独立，manager/developer 不自动获得 player/viewer；每次调用核验主体、操作、Bot 和对象。登出、到期或撤权使身份及其请求上下文失效。

直接入口只接受回环连接及精确 Host/Origin。代理入口同时核验实际来源 IP/CIDR、HTTPS publicOrigin、Host 和明确转发字段；任意转发头不能建立信任。写请求要求同源 Origin 和 CSRF。Origin:null 被拒绝；登录脚本加载失败时，原生表单的此类提交也应拒绝，不能宣称无脚本登录可用。相关浏览器行为依据 [Fetch Origin header](https://fetch.spec.whatwg.org/#origin-header)。

## 请求与未知结果

玩家 POST /api/player/call 只进入玩家 application，返回与 MCP 同源的[玩家结果](player-api.md)；管理 POST /api/management/call 只进入独立管理契约。当前七项管理操作是 bots.list、bot.status、bot.connect、bot.disconnect、queue.status、configuration.read、diagnostics.read。

客户端为每次写调用生成 requestId。相同主体、相同 ID 和参数加入或读取原请求；参数冲突拒绝。请求账本有条目/字节限额，不驱逐未知请求后自动重发。连接中断或响应未知时先用“查询原请求”；操作接受与操作终态分别显示，读取原响应不会伪造完成状态。刷新页面后从当前登录的请求记录中查询原请求，或从角色的操作列表选择操作；引用由页面保留和传递，查询不会重新执行动作。同状态操作按当前列表次序区分。

普通请求最多保留 128 条响应、1 MiB 内容。取消、中断、清空等待项与断开连接另有 128 条响应、256 KiB 的独立额度。请求记录中的“确认响应并释放记录”只释放已知响应，不改变游戏动作。对应接口为 POST /api/requests/by-id/<requestId>/acknowledge，使用空 JSON 对象并核验同一会话的 Origin 和 CSRF。未收到响应或结果未知的记录不能释放。每会话最多保留 4096 个已释放请求 ID，这些 ID 继续拒绝重放；到达上限后须先停止已有操作，再重新登录。

只读路径包括当前会话、已授权 Bot 状态/玩家事实/库存/装备/操作，以及管理配置和诊断。GET 不创建写请求条目。请求分页仅访问当前身份的账本，单页最多 100 项。操作列表默认每页 50、最多 100 条摘要，依次显示执行中、排队中和已结束操作，同组按最近提交在前排序；includeFinished 为布尔过滤。status 将被查询目标放在 data.operation，控制目标放在 data.targetOperation；普通查询不附自身操作。游标绑定角色、应用、筛选、会话/维度及队列版本，变化后返回 cursorExpired；已确认释放的操作在有界过期记录中返回 operationExpired。继续页由只读路径 /api/player/roles/<roleRef>/operations/<cursor> 获取。

工具目录通过 GET /api/player/tools 和 /api/player/tools/after/<cursor> 分页读取，目录页为 32 KiB；游标绑定当前浏览器会话。Web 只在取得全部 24 工具后建立表单，校验重复名称、重复游标和最大页数。未实现意图保持禁用。

当前窗口查询显示容器类型、标题、分页槽位和鼠标持有物。物品转移结果分别显示来源槽位、目标槽位、请求数量、已转移数量及剩余数量；槽位序号对应本次操作的游戏窗口，切换窗口后重新查询。效果未知时保留未确认余量和具体恢复提示。

## 本机业务事件 WebSocket

标准主服务与 `startHttpServer` 在现有 HTTP 监听上提供 `GET /api/events` 升级。连接使用已登录会话 cookie、允许的非空 Origin 和唯一子协议 `craftbody.events.v1`。路径不接受查询参数或 URL 凭据，Authorization 头不能替代会话。直接入口核验回环来源，HTTPS 代理入口同时核验代理来源及转发字段。握手要求独立 player 角色，manager/developer/viewer 各自按授权开放。

连接后 10 秒内发送一条 UTF-8 文本订阅。`csrfToken` 来自当前 HTTP 会话，`botName` 必须明确且获准；每条连接只订阅一个 Bot。`cursor` 可省略以取得快照。未知字段、重复字段（包括转义别名）、重复订阅、二进制或其他版本拒绝。

```json
{"schemaVersion":1,"type":"subscribe","csrfToken":"当前会话CSRF值","botName":"A"}
```

所有服务端消息包含 `schemaVersion:1`：

| type | 内容与处理 |
| --- | --- |
| snapshot | `snapshot` 与边界 `cursor`；随后接收增量 |
| resumed | `cursor`；随后按原顺序补发并接收增量 |
| event | `event:{type,data,cursor}`；玩家投影与应用内端口一致 |
| recovery | `reason`、新 `snapshot` 和 `cursor`；本连接随后关闭，用新游标重连 |

游标归属于同一登录身份、玩家应用和 Bot；新登录或 worker 流重建只能取得新身份范围的快照。客户端只保存已应用事件的游标，允许重放而不重新提交动作。过期、事件流改变和补发超过队列上限均返回快照恢复；损坏/未来游标拒绝。操作和角色引用与同一 HTTP 会话查询一致。

`web.wsMaxConnections` 默认 **16**，是事件入口所有身份共享的连接额度，关闭握手期间仍计数。`wsMaxMessageBytes` 默认 **262144**，作用于完整入站消息和单条出站消息；`wsMaxBufferedBytes` 默认 **8388608**，发送前核对待发字节与当前缓冲。压缩不协商，最多 128 个消息碎片及 128 个接收缓冲块。每订阅复用事件核心的 128 条缓冲，发送泵一次只提交一条消息；发送超时 10 秒或缓冲超限使用 1013 `recoveryRequired`，客户端用最后游标重连或重新取快照。消息过大使用 1009；若当前快照超过配置预算，先使用 HTTP 分页查询并调整合法预算，不能自动重发写入。非法订阅使用 1008；正常快照恢复关闭为 1000。服务端关闭握手最多等待 1 秒。

身份到期、登出、撤权立即终止 socket 并关闭真实事件订阅，不等待客户端确认或刷新身份期限。私有 IPC 使用原玩家 grant 和实际 worker/Bot 绑定；`events.open/next/close` 不接受外部方法或身份参数。长轮询最多等待 10 秒，父请求期限 15 秒；每次返回后和 WS 提交前复核身份，取消、超时、父 IPC 断开和 worker 退出均释放订阅。默认每 worker 最多 64 个真实事件订阅，共用既有 IPC 请求/消息预算。事件保留与玩家投影见[玩家接口](player-api.md#应用事件与快照恢复)。

页面消费角色快照和操作事件，角色切换会关闭旧连接，迟到回调按连接代次失效。恢复只使用已应用的游标；操作终态触发请求及操作列表更新。真实 Node WS 客户端与标准 service 的父子进程已覆盖握手、快照、续接、权限、限额、取消和关闭，代理边界已在本机测试。管理/开发专用通知、MCP 通知和持久跨进程恢复仍需实现。

## 第一视角观看

启用 viewer.enabled，并将 viewer.resourceRoot 指向仓库外的已导入素材摘要目录。素材导入与当前支持范围见[Viewer 素材接入](migration/viewer-source.md)。主体须具有独立 viewer 角色和对应 Bot 权限，页面才显示观看入口。

观看使用 `GET /api/viewer` 与 `craftbody.viewer.v1`，在首条 subscribe 中提交 botName 和当前 csrfToken。后续上行只接受 ack 和 ping。快照结束前暂存区段和实体，连续增量按会话及维度应用；序号缺口、资源修订变化和重连会重新建立快照。模型页位于 `/api/viewer/bots/<botName>/models`，图集位于对应 Bot 的版本化 resources 路径，均逐次核验权限。

观看入口单独使用 wsMaxConnections 额度，入站消息上限为 1024 字节，出站帧同时受 262144 字节及配置上限约束。最多保留 8 个未确认帧，确认释放后继续读取来源；单帧超限或等待确认超过 10 秒会关闭连接。撤权、登出、到期和服务关闭会中止来源并回收连接。

当前画面包含地形、水与熔岩液面、位置标记实体、库存概要、粒子和受伤效果。模型采用项目 JavaScript Worker 网格化，支持共享模型、带权选择、纹理帧动画、生物群系着色及含水方块。完整实体与装备模型、声音、专用方块实体和 WASM 网格仍需实现。

## 构建与验收

浏览器使用本地原生 ESM，无远程脚本、字体或动态代码。构建核固定输入、模块闭包、公开/私有依赖、HTML 属性和资源路径，再输出 var/web-builds 下按来源摘要命名的目录。生产加载器要求调用方提供可信 expectedSourceSha256，复核清单、文件身份、内容、MIME 和派生路由；不能把构建目录自报的摘要当信任根。整体候选清单另外绑定构建工具和生产源码。

本版本的自动化呈现回归覆盖游戏事实与未知状态、物品默认属性、操作受理与结果、同状态操作选择、分页参数和内部引用隔离。Viewer 的合成浏览器场景已覆盖地形、增量、共享模型、纹理动画、换维度、序号恢复、窄屏、粒子、受伤和关闭释放。专用服务器与实际浏览器已验证地形、水与熔岩、含水与覆盖、相邻区段更新、双Bot切换、游戏重连及观看释放。完整实体与装备、声音、专用方块实体、WASM、多观看者持续负载，以及完整管理页面的键盘、辅助技术、BFCache和其他浏览器继续实施与验收，见[验证范围](verification.md)。
