<p align="center">
  <img src="docs/assets/cover.png" alt="CraftBody: two original block-shaped robots building a bridge together in a voxel valley" width="100%">
</p>

<h1 align="center">CraftBody</h1>

<p align="center"><strong>An MCP action service for Minecraft Java 1.21.1</strong></p>

<p align="center">
  <a href="README.md">简体中文</a> · <strong>English</strong>
</p>

<p align="center">
  <a href="package.json"><img src="https://img.shields.io/badge/Node.js-22.15.0-417E38?style=flat-square" alt="Node.js 22.15.0"></a>
  <a href="package.json"><img src="https://img.shields.io/badge/npm-10.9.2-CB3837?style=flat-square" alt="npm 10.9.2"></a>
  <a href="compatibility.json"><img src="https://img.shields.io/badge/Minecraft_target-Java_1.21.1-5C8D3C?style=flat-square" alt="Minecraft target: Java 1.21.1"></a>
  <a href="compatibility.json"><img src="https://img.shields.io/badge/Protocol-767-426B9D?style=flat-square" alt="Minecraft protocol target: 767"></a>
  <a href="docs/player-api.md"><img src="https://img.shields.io/badge/MCP-2025--06--18-7057A3?style=flat-square" alt="MCP protocol version: 2025-06-18"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue.svg?style=flat-square" alt="Apache-2.0 license"></a>
</p>

<p align="center">
  <a href="#current-capabilities">Capabilities</a> ·
  <a href="#running-locally">Run locally</a> ·
  <a href="#development-and-verification">Development</a> ·
  <a href="docs/README.md">Documentation</a>
</p>

CraftBody is designed so that **the caller specifies a goal and the tools handle the physical actions**. Tools are intended to manage approach, positioning, orientation, equipment, interaction, and cleanup, while precise parameters constrain only explicitly selected dimensions. The full product scope includes **24 player tools, 122 finite intents, multiple Bots, a Web management/development interface, and a first-person Viewer**. The project is responsible for implementing navigation, control, and interaction.

**v0.1.0 is the initial source release.** This version implements **37 intents** and reports the remaining **85** as unavailable. For source archives, visit [GitHub Releases](https://github.com/ranzevor/CraftBody/releases). See the [release scope](docs/release-v0.1.0.md) and the [coverage matrix](docs/coverage.md).

## Current capabilities

MCP stdio and the HTTP player endpoint share the [player application](src/application/playerTools.js). Management and development use separate contracts. The development branch implements **122 of 122 intents**. Availability depends on role permissions, connection, and synchronization state. Clients can [subscribe to operation results for each role](docs/player-api.md#mcp-角色事件订阅).

- **`get_game_context`**: `capabilities`, `roles`, `connection`, `player`, `world`, `survival`, `death`

- **`observe_world`** `resolve`, `danger`, `region`, `build_preview`, `lighting_preview`, `block`, `blocks`, `entities`, `entity`, `interaction`, `redstone`, `workstation`, and `route_preview` identify visible targets, assess current hazards, survey visible terrain, preview single-block placements and estimate torch needs from measured block light, inspect blocks and entities, check reach and line of sight, read visible workstation and redstone states, and preview routes on land, through water, along minecart tracks, by boat or on a horse, donkey, mule, skeleton horse or zombie horse.

- **`navigate`** `reach` can walk, wade ashore, swim against a gentle current through successive right-angle bends or either arm of a T-junction with equal inflows or straight source channels differing by one block in length, enter still water from a shallow shelf and swim across, ride a regular minecart over curves and slopes, steer a boat or a boat with chest around a solid block or turn it around in still water, or ride a saddled mount around obstacles on level ground. A mount can climb and descend one block at a time, stopping on each landing between steps. The route can include up to two right-angle turns on full-block landings, even when it switches between climbing and descending. Diving to a submerged destination requires enough time left on Water Breathing or Conduit Power. `follow` keeps track of one visible entity and approaches it on foot. `flee` puts distance between the player and visible targets. `patrol` walks a circuit inside a bounded area.

- **`inspect_inventory`** `inventory`, `equipment`, `item`, `window`, [`classify`](docs/player-api.md#库存分类)

- **`manage_inventory`** `equip`, `unequip`, `hotbar`, [`drop`](docs/player-api.md#按槽丢弃), `transfer`, `split`, `swap`, [`arrange`](docs/player-api.md#库存排列)

- **`operate_block`** `interact` for chests, trapped chests, crafting tables, furnaces, blast furnaces, and smokers. The player walks closer to visible targets when needed unless `fixedPosition` is set. The development branch also provides `dig` and `place` for one block at a specified position. Use `plant` to sow a single crop on farmland or soul sand and `harvest` to break a mature crop. `redstone` switches mechanisms, configures repeaters and comparators, and triggers pulses. `treat` and `use_item.use` till soil, make a dirt path, or apply bone meal to a crop. `sleep` uses an existing bed and can wait for daylight. `wake` leaves the bed without waiting in the action queue. `spawn_point` sets a personal spawn point or charges a respawn anchor.

- **`build`** Use `blueprint` to place blocks at relative coordinates, `shelter` to build a small shelter, or `fence` to enclose a rectangular area. `illuminate` places torches and reports measured block light, remaining dark surfaces and unverified positions separately.

- **`collect_resources`** [Collect dropped items or experience](docs/player-api.md#拾取掉落物与经验) by item count, stack count, orbs, points, or levels. [Gather resources](docs/player-api.md#批量采集) to reach a net gain or a final stock level, with a separate cap on blocks mined. [Get food](docs/player-api.md#获取食物) from available supplies, dropped items, or bread crafting.
- **`interact_entity`** [`mount`](docs/player-api.md#乘坐载具) walks closer if needed and boards a visible boat or regular minecart. Specify `chest_boat` or the entity reference to board a boat with chest. It can also mount a tamed, saddled adult horse, donkey, mule, skeleton horse or zombie horse with an empty main hand. `dismount` leaves the current vehicle or mount directly.
- **`combat`** [`attack` and `fight`](docs/player-api.md#单次攻击与持续近战) use an empty hand, ordinary sword or axe against one selected mob. Limit pursuit, attempts or health loss and check confirmed hits, death attribution and durability separately. [Ranged combat](docs/player-api.md#弓弩和三叉戟) supports loading a crossbow, holding a draw, releasing a shot and preparing a single shot with a bow, crossbow or trident.
- **`use_item`** The development branch adds [`eat`](docs/player-api.md#进食). The player selects ordinary food from their inventory and eats a specified number of servings or until reaching a target food level. Each ordinary serving requires confirmation of both the inventory decrease and the change in food level. Explicit requests for mushroom stew, rabbit stew, or beetroot soup also verify the returned bowl. For a golden apple or an enchanted golden apple, specify the item explicitly. Each serving also requires confirmation of the new status effects. Set `allowWhenFull` to `true` to eat one specified golden apple at full hunger. The player verifies the inventory decrease and new effects without assuming a change in food level.

- **`access_object`** `container` reads a chest or trapped chest and closes it. `content` retrieves one page from a book in a chest. `workstation` reads a beacon’s pyramid level and selected effects. `open` holds a window for a limited time. `close` releases it early.

- **`operate_workstation`** `craft` handles shaped and shapeless recipes at a 3×3 crafting table. Each ingredient can be matched by item ID or by the components of a stack in the player's inventory. The player can walk to a visible table or furnace at specified coordinates. `smelt` loads a furnace, confirms that cooking has started, or waits for the requested output. `collect` retrieves items already in the furnace output slot.

- **`query_rules`** `items`, `item`, `recipes`, `materials`, and `workstation`. Material counts use the current server's recipes. Workstation rules describe the fixed game version.

- **`inspect_operations`**: `list`, `status`

- **`control_session`** `connect`, `disconnect`, `respawn`

- **`control_operations`** `cancel`, `interrupt`, `clear_pending`, `stop_motion`, `stop_behavior`, `release_item`

- **`send_chat`** `send` posts a public message and can wait for the player's own message to appear in chat.

- **`control_motion`** `orient`, `input`, `jump`

- **`wait_for`** `duration` and `condition` wait for a bounded time or a named game state.

- **Connection and state** Dynamic registries, world and entity reducers, a 46-slot player inventory, and cursor synchronization are connected. The item CODEC supports 1,332 non-air default prototypes, 57 network component types, and 55 persistent component types. A dedicated 1.21.1 server has verified two Bots reaching ready state, item synchronization, dimension changes, and reconnection.
- **Actions and recovery:** action contexts, resource arbitration, a queue, parent deadlines, cancellation, and inspection of unknown outcomes are implemented. Acceptance, actual sending, server changes, and goal achievement are distinct; unknown writes must not be replayed automatically.
- **Multiple Bots** Each role runs in its own worker with private IPC and separate player and management grants. Set `workers.restartOnCrash` to enable one automatic restart per role after an unexpected exit. The new process does not replay actions.
- **Web:** Chinese-language pages, HTTP login, role/Bot authorization, request recovery, and seven management operations are implemented. The local management event WebSocket uses the same worker player application in the standard main service, with bounded replay and snapshot recovery. See the [Web guide](docs/web.md) and [player API](docs/player-api.md) for their detailed boundaries.

### Roadmap

- **Game actions** Upcoming work includes other specialized workstations, online authentication, vehicle controls, more block interactions, and building.
- **Full player capabilities** The development branch has 4 remaining intents.
- **Web and Viewer** Browser event subscriptions and first-person rendering are implemented. Viewer streams, asset importing, and multiple viewers are connected. Complete visual effects, manual controls, remote WSS, and cross-platform acceptance remain in development.

Implementation proceeds through game synchronization, physics and interaction primitives, complete player actions, and Web and Viewer features. Each version defines its own scope and acceptance conditions. The full target remains in [product acceptance](docs/acceptance.md).

## Running locally

### 1. Install dependencies and check configuration

Use exactly **Node.js 22.15.0 / npm 10.9.2**. From the source root:

```sh
npm ci --ignore-scripts
node bin/craftbody.js --check-config --config config/runtime.local.example.json
```

The [local example](config/runtime.local.example.json) defaults to `autoConnect: false` with Web disabled; configuration checking does not start a connection. The fixed target is **Java Edition 1.21.1 / protocol 767 / DataVersion 3955**. Cross-version use is unsupported; see the [compatibility declaration](compatibility.json).

### 2. Generate the local item data and start the MCP service

Before querying items or connecting to a game, run the offline generator with your own Java Edition 1.21.1 client, libraries and Chinese language asset. Use Java 21 and a compiler supporting `--release 21`. In the launcher's `assets/indexes/17.json`, look up the hash for `minecraft/lang/zh_cn.json`. Use the file in `assets/objects/<first two hash characters>/<full hash>`. The generator reads English from the client JAR and writes the tables to `var/item-rules/1.21.1/`.

```sh
npm run rules:generate -- --client "/path/to/1.21.1.jar" --chinese "/path/to/assets/objects/xx/hash" --libraries "/path/to/libraries"
```

```sh
node bin/craftbody.js --config config/runtime.local.example.json
```

Configure your MCP client to launch `node` directly, using absolute paths for the script and configuration. Alternatively, use `npm --silent start`. **stdout carries only the MCP protocol**; diagnostics go to stderr. Close the service with EOF or Ctrl+C.

The example does not automatically connect to Minecraft. Before connecting, configure a server and identity you are authorized to use. Only **offline login** is currently supported. A successfully started process does not mean the role is synchronized or able to complete game actions. See [startup and runtime](docs/runtime.md) and [configuration](docs/configuration.md) for connection and shutdown behavior.

### 3. Explore the offline Web interface

```sh
npm run build:web
node tests/fixtures/web-console.js
```

Keep stdin open in an interactive terminal, visit the local origin printed there, and use the public synthetic credentials in the [offline Web guide](docs/web.md#离线检查). Enter `stop` followed by Return, or press Ctrl+C to close it.

This entry point uses **synthetic Bot state with the real HTTP/application implementation**. It does not connect to Minecraft, establish game capability, or serve as a public deployment. Before enabling Web in the actual service, configure principals, roles, Bot scopes, and authentication; see [Web runtime configuration](docs/runtime.md#web).

## Development and verification

The technical baseline is JavaScript ES Modules, JSDoc/checkJs, and locked dependencies. After installing dependencies:

```sh
npm run build:web
npm run check:install
npm run check
npm run source:build
```

- **`build:web`**: Builds local native ESM pages and binds them to a source digest

- **`check:install`** Verifies a clean production installation, two workers, HTTP, and stdio. Without resource arguments it checks the missing-data response. Pass the same local resource arguments as `rules:generate` to generate both tables inside the clean installation and test the complete item query. The locked production dependencies must be in the npm cache.

- **`check`**: Runs Node/browser type checks, project consistency checks, and unit tests sequentially

- **`source:build`** creates a source archive with a complete file manifest.

The initial source release check uses the actual archive and its verification record. See [source release acceptance](docs/release-v0.1.0.md).

Windows private-credential-file tests use independent synthetic files with private DACLs. POSIX permission checks run on the corresponding platform. See [verification scope](docs/verification.md) for prerequisites and evidence levels.

## Architecture and source entry points

Player goals enter the player application and queue through MCP/HTTP, then reach game sessions in independent Bot workers. Management and development use separate permissions and interfaces. The full target architecture is described in the [architecture design](docs/design/architecture.md).

- **Startup and assembly**: [CLI](bin/craftbody.js) · [Main service](src/bootstrap/service.js) · [Single-Bot assembly](src/bootstrap/runtimeBot.js) · [Configuration loader](src/bootstrap/configuration.js)

- **Processes and authorization**: [Worker supervisor](src/workers/supervisor.js) · [Player routing](src/application/workerPlayer.js) · [Management routing](src/management/workerApplication.js)

- **Player interfaces**: [Fixed tool catalog](src/contracts/player-tool-catalog.json) · [Player application](src/application/playerTools.js) · [MCP stdio](src/adapters/mcp/stdio.js) · [HTTP](src/adapters/http/server.js)

- **Protocol and items**: [Connection driver](src/adapters/minecraft/minecraftConnectionDriver.js) · [Item domain](src/adapters/minecraft/itemStackDomain.js) · [Network sources](src/adapters/minecraft/networkItemSources.js)

- **Inventory and actions**: [Player inventory](src/inventory/playerInventory.js) · [Action queue](src/scheduler/actionQueue.js) · [Queue semantics](docs/design/action-queue.md)

`src/` contains production modules; `web/`, browser sources; `config/`, configuration contracts; `tests/`, regressions; `tools/`, engineering tools; and `research/`, fixed technical references and license notices. For item CODEC numeric conversion, nested provenance, budgets, and network observations, see [item rules](docs/item-rules.md) and [official network observations and replay](research/protocol/network-item-java-1.21.1.md).

## Documentation and contributing

- **Usage and interfaces**: [Documentation index](docs/README.md) · [Runtime](docs/runtime.md) · [Configuration](docs/configuration.md) · [Player API](docs/player-api.md) · [Web](docs/web.md)

- **Capabilities and acceptance**: [Coverage matrix](docs/coverage.md) · [Requirements matrix](docs/requirements.json) · [Verification scope](docs/verification.md) · [Dedicated test environment](docs/testing.md)

- **Development and maintenance**: [Engineering](docs/engineering.md) · [Contributing](CONTRIBUTING.md) · [Maintenance](docs/maintenance.md) · [Upgrades and rollback](docs/release.md)

- **Versions and engineering contracts**: [Changelog](CHANGELOG.md) · [Contract schemas](src/contracts) · [Tests](tests) · [Third-party dependencies](docs/dependencies.json)

Simplified Chinese is the primary language of the technical documentation; this page is the full English counterpart of the [Chinese README](README.md). Unless a linked document provides its own English version, the technical documents linked below are currently Chinese-only. The current Web interface and player-facing business messages are primarily in Chinese.

## License and security

`package.json` remains `private: true`. Third-party source, data, and research materials retain their respective licenses. See [license notices](LICENSE-NOTICE.md) and [third-party notices](research/protocol/license-notices/index.json).

Do not post vulnerability details, tokens, or player information in public Issues; see [security reporting](SECURITY.md).

## Maintainer and license

Maintainer: **Ranzevor**. Project-owned source code and documentation are licensed under the [Apache License 2.0](LICENSE). Report security issues privately as described in [SECURITY.md](SECURITY.md).
