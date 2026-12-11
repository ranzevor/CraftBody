import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readJson } from '../tools/lib/contracts.mjs';
import { assertMigrationMatrix, buildMigrationMatrix, loadExpectedMigrationMatrix, readDesignTable } from '../tools/lib/migration-matrix.mjs';
import { assertOptimizationCatalog, buildOptimizationCatalog } from '../tools/lib/optimization-checks.mjs';
import { archivedSingleBotNames, archivedGatewayNames } from '../tools/lib/migration-baselines.mjs';
import { assertArchivedRegistrations } from '../tools/lib/migration-source.mjs';

test('分支与旧入口逐项覆盖，查询、访问及工程渠道保持分离', async () => {
  const matrix = await loadExpectedMigrationMatrix();
  assert.equal(matrix.branches.length, 122);
  assert.equal(matrix.legacy.length, 70);
  assert.equal(matrix.legacy.filter(entry => entry.source === 'single-bot-mcp').length, 68);
  assert.equal(matrix.legacy.filter(entry => entry.source === 'gateway-mcp').length, 1);
  assert.equal(matrix.legacy.find(entry => entry.name === 'get_action_status')?.source, 'web-development');
  assert.equal(matrix.engineering.find(entry => entry.name === 'run_pathfinder_benchmark')?.source, 'planned-development');
  const types = Object.fromEntries(['directRead', 'directControl', 'queuedAction', 'persistentAction'].map((type) => [type, matrix.branches.filter((branch) => branch.execution === type).length]));
  assert.deepEqual(types, { directRead: 36, directControl: 17, queuedAction: 64, persistentAction: 5 });
  assert.deepEqual(matrix.legacy.find((entry) => entry.name === 'get_status')?.targets, ['get_game_context/player', 'inspect_inventory/inventory', 'inspect_inventory/equipment']);
  assert.equal(matrix.branches.find((branch) => branch.tool === 'access_object' && branch.intent === 'close')?.execution, 'directControl');
  assert.equal(matrix.branches.find((branch) => branch.tool === 'access_object' && branch.intent === 'close')?.requires.includes('preparation'), false);
  assert.ok(matrix.branches.filter((branch) => branch.execution === 'directControl').every((branch) => !branch.requires.includes('scheduler') || branch.tool === 'control_operations'));
  assert.equal(matrix.branches.find((branch) => branch.tool === 'observe_world' && branch.intent === 'route_preview')?.execution, 'directRead');
  assert.deepEqual(matrix.branches.find((branch) => branch.tool === 'get_game_context' && branch.intent === 'capabilities')?.requires, ['authorization']);
  assert.equal(matrix.engineering.filter((entry) => entry.channel === 'test-only').length, 1);
  assert.equal(matrix.mechanisms.length, 11);
  assert.equal(matrix.workstations.length, 10);
  assert.ok(matrix.branches.every((branch) => !matrix.engineering.some((entry) => entry.name === branch.tool)));
});

test('冻结矩阵拒绝遗漏、重复、错配、工程入口混入与虚构支持状态', async () => {
  const expected = await loadExpectedMigrationMatrix();
  for (const mutate of [
    /** @param {any} value */ (value) => value.branches.pop(),
    /** @param {any} value */ (value) => { value.branches[1] = structuredClone(value.branches[0]); },
    /** @param {any} value */ (value) => { value.branches[0].execution = 'queuedAction'; },
    /** @param {any} value */ (value) => { value.branches[0].tool = 'create_bot'; },
    /** @param {any} value */ (value) => { value.branches[0].supported = true; },
    /** @param {any} value */ (value) => { value.legacy[0].targets = ['reset_pathfinder/reset']; },
    /** @param {any} value */ (value) => { value.legacy[0].source = 'web-development'; },
    /** @param {any} value */ (value) => { value.mechanisms[0].targets = []; },
  ]) {
    const invalid = structuredClone(expected);
    mutate(invalid);
    assert.throws(() => assertMigrationMatrix(invalid, expected));
  }
});

test('七个归档玩家入口各有迁移语义，删掉任意一项均拒绝生成', async () => {
  const tools = await readFile(new URL('../docs/design/player-tools.md', import.meta.url), 'utf8');
  const version = await readFile(new URL('../docs/design/minecraft-1.21.1.md', import.meta.url), 'utf8');
  const matrix = buildMigrationMatrix(tools, version);
  for (const name of ['get_placeable_positions', 'use_elytra', 'enchant_item', 'use_anvil', 'use_workstation', 'use_beacon', 'brew_potions']) {
    const entry = matrix.legacy.find(item => item.name === name);
    assert.equal(entry?.source, 'single-bot-mcp');
    assert.ok(entry?.targets.length);
    assert.ok(entry?.semantics.length);
    const missing = tools.split('\n').filter(line => !line.startsWith(`| ${name} |`)).join('\n');
    assert.throws(() => buildMigrationMatrix(missing, version), /旧玩家入口身份/);
  }
});

test('归档来源检查区分固定注册与动态转发，拒绝新增、缺失和重复入口', () => {
  const single = archivedSingleBotNames.map(name => `server.tool(${JSON.stringify(name)}, {}, handler);`).join('\n');
  const gateway = archivedGatewayNames.map(name => `gateway.registerTool(${JSON.stringify(name)}, {}, handler);`).join('\n');
  assert.deepEqual(assertArchivedRegistrations(single, gateway + '\nfor (const tool of tools) gateway.registerTool(tool.name, {}, handler);'), { singleBot: 70, gateway: 3 });
  assert.throws(() => assertArchivedRegistrations(single + '\nserver.tool("unmapped_tool", {}, handler);', gateway), /归档单Bot入口/);
  assert.throws(() => assertArchivedRegistrations(single.replace('server.tool("use_elytra", {}, handler);', ''), gateway), /归档单Bot入口/);
  assert.throws(() => assertArchivedRegistrations(single + '\nserver.tool("use_elytra", {}, handler);', gateway), /归档单Bot入口/);
  assert.throws(() => assertArchivedRegistrations(single, gateway + '\ngateway.registerTool("get_action_status", {}, handler);'), /归档网关固定入口/);
});

test('定义变更不能静默丢弃，旧目标必须存在于规范目录', async () => {
  const tools = await readFile(new URL('../docs/design/player-tools.md', import.meta.url), 'utf8');
  const version = await readFile(new URL('../docs/design/minecraft-1.21.1.md', import.meta.url), 'utf8');
  assert.throws(() => buildMigrationMatrix(tools.replace('control_session/connect | 短时登记', 'create_bot/connect | 短时登记'), version), /迁移目标无效/);
  assert.throws(() => buildMigrationMatrix(tools.replace('connection、player、world、survival、death、notifications：directRead', 'connection、player、world、survival、death、notifications：queuedAction'), version), /错配/);
  assert.throws(() => readDesignTable('## 示例\n\n| 名称 | 内容 |\n| --- | --- |\n| a | b | c |\n', '示例', '名称'), /列数/);
});

test('优化逐项匹配当前契约，拒绝删减、额外字段和规则错配', async () => {
  const catalog = await readJson(new URL('../docs/migration/optimization-catalog.json', import.meta.url));
  const text = await readFile(new URL('../docs/migration/optimizations.md', import.meta.url), 'utf8');
  assert.deepEqual(assertOptimizationCatalog(catalog, text), { strategies: 45 });
  for (const mutate of [
    /** @param {any} value */ (value) => value.strategies.pop(),
    /** @param {any} value */ (value) => { value.strategies[1].id = value.strategies[0].id; },
    /** @param {any} value */ (value) => { value.strategies[0].targetResponsibility += '（篡改）'; },
    /** @param {any} value */ (value) => { value.policyRefs[0].requirement = '未记录策略'; },
    /** @param {any} value */ (value) => { value.strategies[0].implemented = true; },
    /** @param {any} value */ (value) => { value.sourceManifest = 'forbidden.json'; },
  ]) {
    const invalid = structuredClone(catalog);
    mutate(invalid);
    assert.throws(() => assertOptimizationCatalog(invalid, text));
  }
});


test('定义与清单同步修改仍核对执行约束和入口身份', async () => {
  const tools = await readFile(new URL('../docs/design/player-tools.md', import.meta.url), 'utf8');
  const version = await readFile(new URL('../docs/design/minecraft-1.21.1.md', import.meta.url), 'utf8');
  const catalog = await readJson(new URL('../docs/migration/optimization-catalog.json', import.meta.url));
  const text = await readFile(new URL('../docs/migration/optimizations.md', import.meta.url), 'utf8');
  assert.throws(() => buildMigrationMatrix(tools.replace('| get_pathfinder_config |', '| invented_engineering_name |'), version), /工程入口身份/);
  assert.throws(() => buildMigrationMatrix(tools.replace('| get_status |', '| invented_player_name |'), version), /玩家入口身份/);
  assert.throws(() => buildMigrationMatrix(tools, version.replace('| 铁砧 |', '| 未知工作站 |')), /工作站身份/);
  const invalid = structuredClone(catalog);
  invalid.policyRefs[1].requirement = invalid.policyRefs[1].requirement.replace('父操作期限不延长', '父操作期限自动延长');
  assert.throws(() => assertOptimizationCatalog(invalid, text.replace('父操作期限不延长', '父操作期限自动延长')), /执行约束/);
  const renamed = structuredClone(catalog);
  renamed.strategies[0].id = 'invented-unique-id';
  assert.throws(() => assertOptimizationCatalog(renamed, text), /语义ID/);
  const changedText = text.replace('自然可达时不无故挖放', '自然可达时允许无故挖放');
  assert.notEqual(changedText, text);
  assert.throws(() => assertOptimizationCatalog(catalog, changedText), /优化职责、执行约束或行为验收/);
});


test('分支准备依赖覆盖完整快照、纯分析、当前窗口与条件求值', async () => {
  const { branches } = await loadExpectedMigrationMatrix();
  const cases = [
    ['get_game_context', 'survival', ['inventory', 'perception']],
    ['get_game_context', 'notifications', ['configuration', 'events']],
    ['observe_world', 'route_preview', ['navigation', 'physics', 'rules', 'safety']],
    ['observe_world', 'build_preview', ['rules', 'structure-analysis']],
    ['observe_world', 'lighting_preview', ['rules', 'lighting-analysis']],
    ['inspect_inventory', 'window', ['windows']],
    ['read_content', 'document', ['inventory', 'windows']],
    ['wait_for', 'condition', ['condition-evaluation', 'world', 'inventory', 'content']],
    ['collect_resources', 'food', ['windows', 'crafting']],
  ];
  for (const [tool, intent, services] of cases) {
    const branch = branches.find((entry) => entry.tool === tool && entry.intent === intent);
    assert.ok(branch);
    for (const service of services) assert.ok(branch.requires.includes(service));
    if (branch.execution === 'directRead') {
      assert.equal(branch.requires.includes('preparation'), false);
      assert.equal(branch.requires.includes('scheduler'), false);
    }
  }
});

test('运行策略目录保留父期限、效果确认和包含相等的进度语义', async () => {
  const text = await readFile(new URL('../docs/migration/optimizations.md', import.meta.url), 'utf8');
  const catalog = buildOptimizationCatalog(text);
  assert.equal(catalog.catalogVersion, 2);
  assert.equal(catalog.policyRefs.length, 5);
  for (const [before, after] of [['父操作期限不延长', '父操作期限自动延长'], ['未知效果先查询', '未知效果自动重发'], ['达到阈值即有进展', '严格大于阈值才有进展']]) {
    assert.throws(() => buildOptimizationCatalog(text.replaceAll(before, after)), /执行约束/);
  }
  assert.deepEqual(buildOptimizationCatalog(text + '\n## 参数样例\n\n不同阶段可以选用 500 毫秒、0.1 格或 4000 毫秒、2 格的进度策略。\n'), catalog);
});
