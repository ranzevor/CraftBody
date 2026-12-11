# 配置与身份契约

字段、默认值和范围以[运行配置 Schema](../config/runtime.schema.json)、[默认配置](../config/runtime.defaults.json)及[架构配置规范](design/architecture.md#初始配置规范)共同定义。Schema 使用 2020-12，RawConfig 接受显式部分配置，EffectiveConfig 要求完整字段；未知字段、非法类型与范围均拒绝。Ajv 不转换类型、不删除字段、不自动写入默认值。

[生产加载器](../src/bootstrap/configuration.js)先校验原始值，补充已声明默认值，校验完整配置及关系，解析相对路径，冻结结果；[工程检查器](../tools/lib/configuration-checks.mjs)复用同一契约。配置文件限 1 MiB、严格 UTF-8 JSON，显式 null 拒绝。加载器不解析秘密值，也不自行启用服务。[运行样例](../config/runtime.example.json)保持空 Bot、关闭 Web、禁用实机测试；原[骨架样例](../config/bootstrap.example.json)继续仅验证最初的禁用服务边界。

## 对象与范围

| 对象 | 严格关系 |
| --- | --- |
| Bot | name 与 username 必须唯一；游戏身份按大小写不敏感比较，同一端点不能重复连接；数量不得超过 workers.maxBots。autoConnect 缺省为 false |
| MCP | allowedBotNames 只引用已配置 Bot；defaultBotName 为 null 或白名单成员。空白名单没有游戏对象访问权，未知 Bot 不回退 |
| 主体 | name 唯一；auth.mode 为 localToken 或 bearer；roles 只接受 viewer/player/manager/developer；botNames 只引用明确 Bot，空集合无 Bot 权限 |
| 凭据 | bearer 必须声明独立 secretRef；仅 env:变量名 或 file:绝对路径，主体间不能共用引用，Windows 按大小写不敏感及归一化路径核对；实际解析时另查文件身份，防止符号链接/硬链接别名；localToken 不配置长期秘密 |
| Web | enabled=true 时必须能对应已配置登录主体；空闲期限不得超过会话期限。allowedOrigins 使用规范来源，无路径、查询、片段或凭据 |
| 远程与代理 | bearer 登录、HTTPS publicOrigin 和明确 IP/CIDR 代理集合同时具备；代理在本机监听仍按远程入口检查；公开代理不能使用本机一次性登录 |
| 记录 | 查询跨度不得超过保留期限；dataRoot 相对配置目录解析为绝对目录，Bot 业务名称不直接拼接文件路径 |
| Viewer | resourceRoot指定导入后的素材版本目录，相对路径按配置目录解析。启用时需提供该目录，素材校验失败终止启动。素材路径由主进程持有 |
| 测试 | dedicated 必须指定 manifestPath；disabled 保持 null。路径存在、世界身份及授权另由运行前核验，不从配置值推定 |

角色权限独立，声明 manager 或 developer 不自动授予 player 或 viewer。登录建立身份，逐请求再核验操作、角色、Bot 和对象；登录成功不代表允许全部接口。

## 加载与传递

生产加载器已经实现下列文件和覆盖步骤。选定 Web 秘密解析和 HTTP 登录已有独立实现；实际 worker 和主服务已经装配；热变更、完整游戏动作和生产游戏验收仍缺失，不能从配置校验通过推断它们存在：

1. 用 --config 或 CRAFTBODY_CONFIG 选择配置文件，未提供时以启动目录为相对路径基准。
2. 按[架构白名单](design/architecture.md#初始配置规范)解析命令行和环境覆盖。显式命令行、白名单环境、文件、默认值依次覆盖；非法与空值报错，不以低层值掩盖错误。
3. 在主进程统一校验、归一化和冻结，记录各字段来源；数组替换、不按位置混合，禁止额外字段和安全常量覆盖。
4. 解析必要秘密引用，核验权限和实际可读取性；仅向真正使用的适配器传递。配置查询与来源摘要脱敏，不返回秘密值或认证头。
5. 为单个 Bot 投影 worker 配置，通过独立消息 Schema 验证后传递。worker 不重新读取配置文件或全量环境，不接收 Web 登录秘密、主体全集、其他 Bot 或主进程监听配置。
6. 运行变更经管理契约验证，先收敛受影响任务；连接、身份、协议和监听变化按对应服务重启，不直接修改已发动作的快照。

createWorkerConfigurationContract验证单Bot白名单投影，包含bot、minecraft、scheduler、control、viewer、events、storage、logging、test。Viewer在Web与Viewer均启用时开放，resourceRoot在worker投影中置为null。真实进程通过私有IPC绑定workerRef、botName、grantRef和会话代次。观看只接受订阅、确认和保活。createWorkerEnvironment使用系统变量白名单。启动、关闭、游戏连接分别使用对应期限。

## 登录生命周期

| 场景 | 已实现的行为与剩余条件 |
| --- | --- |
| 本机一次性令牌 | 认证模块在内存中以安全随机数生成 32 字节令牌，绑定 localPrincipal；60 秒、一次交换、每主体一个待交换令牌。私密令牌文件交付尚未实现 |
| 重新申请 | 内存接口使旧待交换令牌失效；受限本机 IPC 和 web-login CLI 尚未实现，不能从页面或公共 API 申请令牌 |
| 浏览器交换 | 实际 HTTP 同源校验，HttpOnly/SameSite=Strict 会话；代理 HTTPS 使用 Secure/__Host-，写请求同时核验 Origin 和 CSRF；令牌不进入 URL、日志或浏览器持久存储 |
| 远程登录 | bearer 匹配配置主体的秘密；明确代理 IP/CIDR、HTTPS publicOrigin、Host 和转发字段共同核验 |
| 到期、撤权和关闭 | 身份、订阅及所属请求失效；已发送的事务保留未知结果，不自动重发。本机事件 WebSocket 同时关闭真实订阅与 socket；手动控制释放仍待接入 |

## 秘密解析

[createConfiguredWebAuthorization](../src/bootstrap/secrets.js)只解析已启用 Web、被当前 bearer 模式选中的主体引用。禁用 Web 或使用本机令牌时不读取无关秘密；Windows 环境名大小写歧义拒绝。材料为严格 UTF-8 的 32–4096 字节，不修剪空白或 BOM，实际认证散列使用原材料。

装配先核紧凑 JSON 登录帧能放入 min(web.maxBodyBytes, 32768) 字节，计入转义、UTF-8 和 BOM，预算不足返回 loginCapacity。HTTP 仍逐次核实际请求长度，无法用配置扩大该登录上限。材料散列完成或失败后清零拥有的可变缓冲；JavaScript 字符串和调用方环境由宿主管理，不能承诺从进程内存擦除所有副本。

file: 仅接受本机绝对路径；链接、硬链接和身份/长度/时间变化拒绝。Windows 主进程持有真实文件描述符，经公开 stdio 传给系统 PowerShell；辅助程序对同一文件对象 ReOpenFile，只共享读，检查当前用户所有且仅当前用户/System/Administrators 允许访问，再有界读取并在关闭后提交。辅助进程只收到必要系统临时目录环境，不继承 bearer 环境；不修改 ACL。POSIX 使用 O_NOFOLLOW、当前 uid、无组/其他用户权限及同句柄检查。

Windows 私密文件的正向、内容错误及恢复用例仍缺严格 ACL 测试目录；当前只验到真实句柄的权限拒绝，不能声称文件读取已通过。Linux/POSIX 路径须独立运行。错误只返回主体名和具名代码，不泄漏材料、文件路径、SID 或系统异常。完整状态见[验证范围](verification.md)。

## 已实现的加载接口

loadConfiguration 接收显式 argv、env 与绝对 cwd，返回冻结的 config 和 source。优先级是命令行高于白名单环境、高于文件、高于默认值；文件自身、每个覆盖值先独立验证，不能用更高优先级掩盖非法值。相对数据路径与测试清单路径基于配置文件目录，未选文件时基于 cwd。

命令行只接受 --config、--data-root、--log-level、--web-host、--web-port、--minecraft-host、--minecraft-port；支持等号或分隔值，重复、未知、缺值拒绝。环境只读取相应 CRAFTBODY_CONFIG、CRAFTBODY_DATA_ROOT、CRAFTBODY_LOG_LEVEL、CRAFTBODY_WEB_HOST、CRAFTBODY_WEB_PORT、CRAFTBODY_MINECRAFT_HOST 和 CRAFTBODY_MINECRAFT_PORT。

source 保存文件 SHA-256、配置路径、覆盖来源及有效配置摘要，不保存秘密值。正式日志仍须按权限投影，不直接输出完整配置。

## 本机事件传输

现有 web.enabled 本机直接入口同时装配 `/api/events`，不新增监听或认证策略。wsMaxConnections=16 为所有身份共享的连接上限，wsMaxMessageBytes=262144，wsMaxBufferedBytes=8388608；范围沿配置 Schema，默认值不由适配器另行推断。代理 HTTP 模式仍可使用原接口，但当前不开放事件 WS。事件必须由已登录且具有 player 角色的主体按单个 botName 订阅，消息与恢复规则见[Web 事件契约](web.md#本机业务事件-websocket)。
