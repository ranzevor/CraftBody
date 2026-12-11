# 版本、安装与回退

v0.1.0 为[初始源码开源版](release-v0.1.0.md)，交付当前实现、开发入口和完整后续路线。仓库名采用 CraftBody，npm 包标识为 craftbody。候选用冻结文件清单的 SHA-256 区分，版本、准备状态和实际发布分别记录。在 [GitHub Releases](https://github.com/ranzevor/CraftBody/releases) 中选择 `craftbody-0.1.0-source.tar.gz`。包内的 `SOURCE-MANIFEST.json` 列出各文件的大小、权限和 SHA-256。

## 安装与检查

使用 compatibility.json 中锁定的 Node/npm，在独立目录执行 `npm ci --ignore-scripts`，按[物品规则](item-rules.md)从自备资源生成数据，再执行 `npm run check`。离线安装须先缓存锁文件对应的全部依赖，再执行 `npm ci --ignore-scripts --offline --no-audit --no-fund`。工具不会自动安装 JDK 或 Minecraft；官方观察需要自行提供已核版本的 JRE 21、支持 `--release 21` 的 javac、固定客户端/mappings 和清单中 30 个运行库。

CLI、主服务、worker 监督、MCP stdio、HTTP 和离线 Web 已有实际入口，omit-dev 安装可启动两个隔离 Bot 进程；完整游戏操作与实际游戏验收仍未闭合。运行命令见[启动与运行](runtime.md)，离线页面夹具不构成生产游戏能力。开发依赖和参考探针不是运行期游戏依赖的正式准入。

## 源码版退出条件

源码版按[版本范围与验收表](release-v0.1.0.md#源码发行验收)核对范围、材料、类型与行为、构建、安装、恢复和独立审查。完整游戏能力的后续要求保留在产品需求矩阵中。已声明的本版入口必须具有对应的当前验证结果。

项目自有源码与文档采用 Apache-2.0，私密报告渠道在 SECURITY.md 配置。实际制品中的第三方源码、数据和素材须有可核对的分发依据。Viewer 及未来素材在进入相应版本时完成各自来源与权利核验。

## 完整产品验收

完整产品继续完成全仓覆盖矩阵中的必要实现与真实验收，包括网络来源、库存事务、物理、动作、Web 和 Viewer。真实游戏、多 Bot 持续运行、目标平台和浏览器、升级及恢复分别验证。适用的必要项失败、未知或未执行时，该项产品验收保持未完成。

`npm run release:check -- --archive <源码归档> --evidence <验收记录.json>` 按本版源码范围核对准备状态。实际生成和验证源码包见[源码分发](source-distribution.md)，验收记录字段见[v0.1.0 范围与验收](release-v0.1.0.md)。真实游戏、浏览器、安全及权利的相应审查分别保留结果。

## 迁移与回退

升级先在独立目录与合成环境复验固定协议、配置 schema、数据身份和失败恢复。不得静默跨版本消费旧 protocol/registry、会话代次或未完成事务。候选不含生产持久化迁移器；在该能力完成前，不宣称已有真实运行数据升级或自动回退。回退保留旧候选及其准确依赖/配置/清单，先停止新的写入并核证未知操作结果，避免重复副作用。

支持与弃用以实际维护能力为准，无固定结束日期或响应承诺。弃用必须记录替代范围、兼容影响、消费者、旧输入读取边界和保留方案。
