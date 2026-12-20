<p align="center">
  <img src="docs/assets/cover.png" alt="CraftBody：两个原创方块机器人在体素山谷中协作搭桥" width="100%">
</p>

<h1 align="center">CraftBody · 方块之躯</h1>

<p align="center"><strong>面向 Minecraft Java 1.21.1 的 MCP 行动服务</strong></p>

<p align="center">
  <strong>简体中文</strong> · <a href="README.en-US.md">English</a>
</p>

<p align="center">
  <a href="package.json"><img src="https://img.shields.io/badge/Node.js-22.15.0-417E38?style=flat-square" alt="Node.js 22.15.0"></a>
  <a href="package.json"><img src="https://img.shields.io/badge/npm-10.9.2-CB3837?style=flat-square" alt="npm 10.9.2"></a>
  <a href="compatibility.json"><img src="https://img.shields.io/badge/Minecraft_target-Java_1.21.1-5C8D3C?style=flat-square" alt="Minecraft 目标版本：Java 1.21.1"></a>
  <a href="compatibility.json"><img src="https://img.shields.io/badge/Protocol-767-426B9D?style=flat-square" alt="Minecraft 协议目标：767"></a>
  <a href="docs/player-api.md"><img src="https://img.shields.io/badge/MCP-2025--06--18-7057A3?style=flat-square" alt="MCP 协议版本：2025-06-18"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue.svg?style=flat-square" alt="Apache-2.0 许可证"></a>
</p>

<p align="center">
  <a href="#当前能力">当前能力</a> ·
  <a href="#本地运行">本地运行</a> ·
  <a href="#开发与验证">开发与验证</a> ·
  <a href="docs/README.md">文档索引</a>
</p>

CraftBody 以“调用者给出目标，工具负责身体动作”为设计方向。工具应封装接近、站位、转向、选装、交互和收尾，精确参数只约束明确指定的维度。完整产品范围包括 **24 个玩家工具、122 个有限意图、多 Bot、Web 管理与开发界面、第一视角 Viewer**，导航、控制与交互由本项目负责实现。

**v0.1.0 为初始源码开源版**。本版接入 **37 个意图**，其余 **85 个**返回不可用。源码包见[GitHub Releases](https://github.com/ranzevor/CraftBody/releases)，本版范围见[版本说明](docs/release-v0.1.0.md)，开发进度见[覆盖矩阵](docs/coverage.md)。

## 当前能力

MCP stdio 与 HTTP 玩家入口共用[玩家应用](src/application/playerTools.js)，管理与开发使用独立契约。当前开发分支已接入 **122/122** 个意图。实际可调用性取决于角色权限、连接和同步状态。支持事件订阅的客户端可以[按角色接收操作终态](docs/player-api.md#mcp-角色事件订阅)。

- **`get_game_context`**：`capabilities`、`roles`、`connection`、`player`、`world`、`survival`、`death`

- **`observe_world`** [`resolve`、`danger`、`region`、`build_preview`、`lighting_preview`、`block`、`blocks`、`entities`、`entity`、`interaction`、`redstone`、`workstation` 和 `route_preview`](docs/player-api.md#世界观察与步行)。识别可见目标，分析可见地形，预览单格放置位置与火把用量，查询危险、方块和实体、交互条件、工作站外观和红石状态，或预览步行、水路、矿车、木船和骑行路线。

- **`navigate`** `reach` 支持地面步行、涉水上岸、在浅水或深槽中逆流通过直道、连续直角和两侧来水的丁字口、从岸上经浅台游过开放静水、乘普通矿车沿直轨、弯轨或坡轨到站、驾驶普通木船或运输船在静水中直航、绕过整块障碍、转向或折返，以及骑普通马、驴、骡、骷髅马或僵尸马在平地上直行、绕障或逐级穿过起伏地形。途中可在完整台面上停稳后转一至两次直角，转向后仍可上坡或下坡。潜到水底需要足够时长的水下呼吸或潮涌能量。`follow` 跟随选中的可见实体，`flee` 与目标拉开距离，`patrol` 在指定区域内巡逻。

- **`inspect_inventory`**：`inventory`、`equipment`、`item`、`window`、[`classify`](docs/player-api.md#库存分类)

- **`manage_inventory`** `equip`、`unequip`、`hotbar`、[`drop`](docs/player-api.md#按槽丢弃)、`transfer`、`split`、`swap`、[`arrange`](docs/player-api.md#库存排列)

- **`operate_block`** `interact`（普通箱、陷阱箱、工作台、熔炉、高炉和烟熏炉）。可自动步行接近可见目标，也可用 `fixedPosition` 固定站位。开发分支另提供 `dig` 和 `place`，在指定坐标挖除或放置一个方块。`plant` 在耕地或灵魂沙上种一株，`harvest` 只挖收已成熟的指定作物。[`redstone`](docs/player-api.md#红石机关) 可切换机关、调整重复器和比较器、触发脉冲。`treat` 和 `use_item.use` 处理单格开垦、土径和骨粉施用。`sleep` 使用已有床，可选择等待白天。`wake` 直接起床。`spawn_point` 用于设置个人重生点或给重生锚充能。

- **`build`** `blueprint` 按相对坐标施工，`shelter` 和 `fence` 分别搭建庇护所与木栅栏。使用 `illuminate` 检查区域并布设普通火把，分别查看实测方块光、剩余暗点和未核实位置。

- **`collect_resources`** [拾取掉落物与经验](docs/player-api.md#拾取掉落物与经验)可按件、堆、经验球、经验点或等级计量。[批量采集](docs/player-api.md#批量采集)按净增量或最终库存收集，单独限制挖掘格数。[获取食物](docs/player-api.md#获取食物)按需使用存粮、拾取掉落物或制作面包。
- **`interact_entity`** [`mount`](docs/player-api.md#乘坐载具) 选择可见的普通船、运输船、普通矿车或已驯服且装鞍的成年普通马、驴、骡、骷髅马或僵尸马，必要时走近。`dismount` 可直接离开当前载具或坐骑。
- **`combat`** [单次攻击与持续近战](docs/player-api.md#单次攻击与持续近战)支持空手、普通剑或斧。可限定目标、来源槽、追击范围、攻击次数或生命损失，分别查看命中、击败与武器损耗。[远程武器](docs/player-api.md#弓弩和三叉戟)支持给弩装箭、保留蓄力、按原操作出手或自动准备射击。
- **`use_item`** 开发分支的 [`eat`](docs/player-api.md#进食) 可从自身库存选择普通食物，按份数或目标饥饿值进食。普通进食逐份核对库存扣减和饥饿值变化。指定蘑菇煲、兔肉煲或甜菜汤时另核对空碗归还。指定普通或附魔金苹果时还会核对新增效果。`allowWhenFull: true` 允许在饥饿值已满时吃一份指定的金苹果，核对扣减和效果。

- **`access_object`** `container` 读取普通箱或陷阱箱后关窗，`content` 从指定箱槽取得一页书，`workstation` 读取信标层数与设置，`open` 限时持有窗口，`close` 主动关闭。

- **`operate_workstation`** `craft` 支持 3×3 工作台上的有形与无形配方，可按配方位置限定原料及其组件。具体指定工作台或炉的坐标时可自动接近。`smelt` 可装料、确认开始烧炼或等待产物就绪，`collect` 取回炉内已有成品。

- **`query_rules`** `items`、`item`、`recipes`、`materials` 和 `workstation`。材料需求按当前服务器的配方计算，设施规则来自固定版本。

- **`inspect_operations`**：`list`、`status`

- **`control_session`** `connect`、`disconnect`、`respawn`

- **`control_operations`** `cancel`、`interrupt`、`clear_pending`、`stop_motion`、`stop_behavior`、`release_item`

- **`send_chat`** `send` 发送公共消息，可等待本人消息回显。

- **`control_motion`** `orient`、`input`、`jump`

- **`wait_for`** `duration` 和 [`condition`](docs/player-api.md#游戏状态与条件等待) 可等待指定时长或具名游戏状态。

- **连接与状态** 已接入动态注册规则、世界、实体、46 槽库存与 cursor。生产物品入口支持 1332 个非空气默认原型、57 类网络组件和 55 类持久化组件，包含嵌套物品文本。专用 1.21.1 服务器已验证双 Bot 就绪、物品同步、换维度和重连。
- **动作与恢复：** 已有动作上下文、资源仲裁、队列、父期限、取消与未知结果查询。受理、实际发送、服务端变化和目标达成分别表达，未知写入不能自动重发。
- **多 Bot** 每个角色使用独立工作进程、私有 IPC 和分离的玩家与管理授权。可通过 `workers.restartOnCrash` 开启[角色进程恢复](docs/runtime.md#角色进程恢复)。
- **Web：** 已有中文页面、HTTP 登录、按角色/Bot 授权、请求恢复及七项管理操作；本机管理事件 WebSocket 已接入标准主服务的同一 worker 玩家应用，支持有界续接与快照恢复。页面与工具的详细边界见[Web 使用](docs/web.md)及[玩家接口](docs/player-api.md)。

### 后续路线

- **真实游戏动作** 后续工作包括其他专用工作站、在线认证、载具驾驶、更多方块交互与建造。
- **完整玩家能力** 当前开发分支还有 4 个意图待接入。
- **Web 与 Viewer** 页面事件订阅和第一视角渲染已有实现。观看流、素材导入和多观看者已接入，真实客户端素材、完整视觉效果、手动控制及跨平台验收继续推进。

后续按游戏同步、物理与交互原语、完整玩家动作、Web 与 Viewer 的依赖顺序实施。每个版本单独固定范围和通过条件，完整目标见[产品验收](docs/acceptance.md)。

## 本地运行

### 1. 安装依赖并检查配置

使用精确版本 **Node.js 22.15.0 / npm 10.9.2**，在源码根目录执行：

```sh
npm ci --ignore-scripts
node bin/craftbody.js --check-config --config config/runtime.local.example.json
```

[本地示例](config/runtime.local.example.json)默认 `autoConnect: false`、Web 关闭；配置检查不启动连接。目标版本固定为 **Java Edition 1.21.1 / protocol 767 / DataVersion 3955**，不支持跨版本使用，详见[兼容声明](compatibility.json)。

### 2. 生成本地物品数据并启动 MCP 服务

首次查询物品或连接游戏前，用自己安装的 1.21.1 客户端、语言文件及 Java 21 运行库生成默认组件和中英文名称。生成器离线运行。以下命令中的路径需换成本机实际路径；中文资源的查找方法见[物品规则](docs/item-rules.md)。

```sh
npm run rules:generate -- --client "/path/to/1.21.1.jar" --chinese "/path/to/assets/objects/xx/hash" --libraries "/path/to/libraries"
```

```sh
node bin/craftbody.js --config config/runtime.local.example.json
```

MCP 客户端应直接启动 `node`，并将脚本及配置替换为绝对路径；也可使用 `npm --silent start`。**stdout 仅承载 MCP 协议**，诊断写入 stderr；通过 EOF 或 Ctrl+C 关闭。

示例不会自动连接 Minecraft。连接前，将服务器和身份配置为自己有权使用的目标；当前只支持 **offline 登录**。启动进程成功不代表角色已同步或能够完成游戏动作。配置、连接与关闭语义见[启动与运行](docs/runtime.md)和[配置说明](docs/configuration.md)。

### 3. 查看离线 Web 界面

```sh
npm run build:web
node tests/fixtures/web-console.js
```

在交互终端保持标准输入打开，访问终端输出的本机 origin，按[Web 使用说明](docs/web.md#离线检查)中的公开合成凭据登录。输入 `stop` 后回车，或按 Ctrl+C 关闭。

此入口使用**合成 Bot 状态与真实 HTTP/application**，不连接 Minecraft，不用于证明游戏能力，也不作为公开部署服务。实际服务启用 Web 前，须配置主体、角色、Bot 范围与认证，见[运行说明](docs/runtime.md#web)。

## 开发与验证

技术基线为 JavaScript ES Modules、JSDoc/checkJs 和锁定依赖。安装依赖后可执行：

```sh
npm run build:web
npm run check:install
npm run check
npm run source:build
```

- **`build:web`**：构建本地原生 ESM 页面并绑定源码摘要

- **`check:install`** 从干净源码验证生产安装、双 worker、HTTP 和 stdio。无参数时核验缺少本地数据时的提示；传入与 `rules:generate` 相同的原件参数时，另在新安装内生成数据并验证完整查询。生产依赖须在 npm 缓存中可用。

- **`check`**：串行执行 Node/浏览器类型检查、工程一致性检查和单元测试

- **`source:build`**：生成带完整文件清单的源码归档

初始源码版的准备检查使用实际归档和对应验收记录，见[源码版验收](docs/release-v0.1.0.md)。

Windows 私密凭据测试使用独立合成文件和私有 DACL，POSIX 权限路径在对应平台验证。具体前置条件与证据分层见[验证范围](docs/verification.md)。

## 架构与代码入口

玩家目标通过 MCP/HTTP 进入玩家应用与队列，再交给独立 Bot 工作进程中的游戏会话；管理与开发使用独立权限和接口。完整目标架构见[架构设计](docs/design/architecture.md)。

- **启动与装配**：[CLI](bin/craftbody.js) · [主服务](src/bootstrap/service.js) · [单 Bot 装配](src/bootstrap/runtimeBot.js) · [配置加载](src/bootstrap/configuration.js)

- **进程与授权**：[worker 监督](src/workers/supervisor.js) · [玩家路由](src/application/workerPlayer.js) · [管理路由](src/management/workerApplication.js)

- **玩家接口**：[固定工具目录](src/contracts/player-tool-catalog.json) · [玩家应用](src/application/playerTools.js) · [MCP stdio](src/adapters/mcp/stdio.js) · [HTTP](src/adapters/http/server.js)

- **协议与物品**：[连接驱动](src/adapters/minecraft/minecraftConnectionDriver.js) · [物品领域](src/adapters/minecraft/itemStackDomain.js) · [网络来源](src/adapters/minecraft/networkItemSources.js)

- **库存与动作**：[玩家库存](src/inventory/playerInventory.js) · [动作队列](src/scheduler/actionQueue.js) · [队列语义](docs/design/action-queue.md)

`src/` 为生产模块，`web/` 为浏览器源码，`config/` 为配置契约，`tests/` 为回归，`tools/` 为工程工具，`research/` 为固定技术参考及许可通知。物品 CODEC 的数值转换、嵌套来源、预算与网络观察细节见[物品规则](docs/item-rules.md)和[官方网络观察及复跑](research/protocol/network-item-java-1.21.1.md)。

## 文档与参与

- **使用与接口**：[文档索引](docs/README.md) · [运行](docs/runtime.md) · [配置](docs/configuration.md) · [玩家接口](docs/player-api.md) · [Web](docs/web.md)

- **能力与验收**：[覆盖矩阵](docs/coverage.md) · [需求矩阵](docs/requirements.json) · [验证范围](docs/verification.md) · [专用测试环境](docs/testing.md)

- **开发与维护**：[开发说明](docs/engineering.md) · [贡献指南](CONTRIBUTING.md) · [维护](docs/maintenance.md) · [升级与回退](docs/release.md)

- **版本与工程契约**：[变更记录](CHANGELOG.md) · [契约 Schema](src/contracts) · [测试](tests) · [第三方依赖](docs/dependencies.json)

中文为主要开发文档语言；本首页提供[完整英文版](README.en-US.md)。当前 Web 界面与玩家业务提示以中文为主。

## 许可与安全

`package.json` 保持 `private: true`。第三方源码、数据与研究材料沿各自许可处理。详见[许可通知](LICENSE-NOTICE.md)及[第三方通知](research/protocol/license-notices/index.json)。

不要在公开 Issue 中提交漏洞细节、令牌或玩家隐私，详见[安全报告](SECURITY.md)。

## 维护者与许可

维护者：**Ranzevor**。项目自有源码与文档采用 [Apache License 2.0](LICENSE)。安全问题请按 [SECURITY.md](SECURITY.md) 私密报告。
