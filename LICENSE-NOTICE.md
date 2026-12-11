# 许可与第三方通知

CraftBody 项目自有源码与文档采用 [Apache License 2.0](LICENSE)，公开署名为 **Ranzevor**。`package.json` 中的 `private` 字段仅用于阻止误发布到 npm registry，不改变仓库源码的 Apache-2.0 授权。

第三方源码、数据与研究材料继续按各自原许可处理；通知位于 [research/protocol/license-notices](research/protocol/license-notices/index.json)，本机 WebSocket 依赖的原通知见 [ws](docs/licenses/ws-MIT.txt) 和 [类型声明](docs/licenses/types-ws-MIT.txt)；依赖及采用范围见 [docs/dependencies.json](docs/dependencies.json)。

Viewer 构建采用 Three.js 0.187.0 的公开 ES Module 入口，随 Web 产物提供 [Three.js MIT 许可](docs/licenses/three-MIT.txt)。开发类型使用 [Three.js 类型声明许可](docs/licenses/types-three-MIT.txt)，其传递依赖由锁文件和依赖清单固定，安装时保留各包原始许可。

离线客户端素材导入使用 pngjs 7.0.0 的公开 PNG 读写入口，原始许可见 [pngjs MIT 许可](docs/licenses/pngjs-MIT.txt)和[类型声明许可](docs/licenses/types-pngjs-MIT.txt)。

Minecraft Java 1.21.1 的中英文物品译名、默认组件及其原始观察来自 Mojang/Microsoft 的游戏资源。源码分发范围为本项目的生成器、探针、来源记录与摘要。官方客户端、语言资源、运行库和用户本地生成的表由用户在自己的安装中提供。两组导出数据的处理依据和生成方法见[物品规则](docs/item-rules.md)。
