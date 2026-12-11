import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { deepStrictEqual } from 'node:assert';
import { legacyPlayerNames, engineeringNames, migrationSourceByName, workstationNames } from './migration-baselines.mjs';
import { playerCatalog } from '../../src/contracts/player-catalog.js';

/** @typedef {{name:string, cells:string[], line:number}} TableRow */
/**
 * @param {string} content
 * @param {string} heading
 * @param {string} header
 * @returns {TableRow[]}
 */
export function readDesignTable(content, heading, header) {
  const lines = content.split(/\r?\n/);
  const start = lines.indexOf(`## ${heading}`);
  if (start < 0) throw new Error(`缺少设计章节：${heading}`);
  let end = lines.findIndex((line, index) => index > start && line.startsWith('## '));
  if (end < 0) end = lines.length;
  const table = lines.findIndex((line, index) => index > start && index < end && line.startsWith(`| ${header} |`));
  if (table < 0) throw new Error(`缺少设计表：${heading}/${header}`);
  const rows = [];
  const columns = lines[table].slice(1, -1).split('|').length;
  for (let index = table + 2; index < end && lines[index].startsWith('|'); index++) {
    const cells = lines[index].slice(1, -1).split('|').map((cell) => cell.trim());
    if (cells.length !== columns || cells.some((cell) => cell.length === 0)) throw new Error(`设计表列数或内容无效：${heading}:${index + 1}`);
    rows.push({ name: cells[0], cells, line: index + 1 });
  }
  return rows;
}

/** @type {Record<string, {owner:string, stage:string, requires:string[]}>} */
const toolPlans = {
  get_game_context: { owner: 'src/application', stage: 'S3', requires: ['authorization', 'session'] },
  observe_world: { owner: 'src/perception', stage: 'S4', requires: ['authorization', 'world', 'perception'] },
  inspect_inventory: { owner: 'src/inventory', stage: 'S3', requires: ['authorization', 'inventory'] },
  query_rules: { owner: 'src/world', stage: 'S3', requires: ['authorization', 'rules'] },
  read_content: { owner: 'src/perception', stage: 'S5', requires: ['authorization', 'world', 'content'] },
  inspect_operations: { owner: 'src/application', stage: 'S3', requires: ['authorization', 'scheduler', 'events'] },
  control_session: { owner: 'src/sessions', stage: 'S3', requires: ['authorization', 'session', 'events'] },
  control_operations: { owner: 'src/application', stage: 'S3', requires: ['authorization', 'context', 'leases', 'scheduler', 'events'] },
  set_notification_rules: { owner: 'src/application', stage: 'S3', requires: ['authorization', 'configuration', 'events'] },
  send_chat: { owner: 'src/interaction', stage: 'S3', requires: ['authorization', 'context', 'session'] },
  control_motion: { owner: 'src/physics', stage: 'S3', requires: ['authorization', 'context', 'leases', 'physics', 'safety'] },
  navigate: { owner: 'src/navigation', stage: 'S4', requires: ['authorization', 'context', 'leases', 'world', 'physics', 'navigation', 'interaction', 'inventory', 'safety'] },
  operate_block: { owner: 'src/actions/interaction', stage: 'S5', requires: ['authorization', 'context', 'leases', 'world', 'rules', 'inventory', 'interaction', 'preparation', 'safety'] },
  interact_entity: { owner: 'src/actions/interaction', stage: 'S5', requires: ['authorization', 'context', 'leases', 'world', 'rules', 'inventory', 'interaction', 'preparation', 'safety'] },
  use_item: { owner: 'src/actions/interaction', stage: 'S5', requires: ['authorization', 'context', 'leases', 'rules', 'inventory', 'interaction', 'preparation', 'safety'] },
  manage_inventory: { owner: 'src/inventory', stage: 'S5', requires: ['authorization', 'context', 'leases', 'rules', 'inventory', 'windows', 'interaction', 'preparation'] },
  access_object: { owner: 'src/actions/interaction', stage: 'S5', requires: ['authorization', 'context', 'leases', 'world', 'inventory', 'windows', 'interaction', 'preparation'] },
  operate_workstation: { owner: 'src/actions/crafting', stage: 'S5', requires: ['authorization', 'context', 'leases', 'rules', 'inventory', 'windows', 'interaction', 'preparation'] },
  trade: { owner: 'src/actions/interaction', stage: 'S5', requires: ['authorization', 'context', 'leases', 'world', 'rules', 'inventory', 'windows', 'interaction', 'preparation'] },
  combat: { owner: 'src/actions/combat', stage: 'S5', requires: ['authorization', 'context', 'leases', 'world', 'rules', 'inventory', 'interaction', 'navigation', 'preparation', 'safety'] },
  collect_resources: { owner: 'src/actions/gathering', stage: 'S5', requires: ['authorization', 'context', 'leases', 'world', 'rules', 'inventory', 'interaction', 'navigation', 'preparation', 'safety'] },
  build: { owner: 'src/actions/building', stage: 'S5', requires: ['authorization', 'context', 'leases', 'world', 'rules', 'inventory', 'interaction', 'navigation', 'preparation', 'safety'] },
  write_content: { owner: 'src/actions/interaction', stage: 'S5', requires: ['authorization', 'context', 'leases', 'inventory', 'content', 'interaction', 'preparation'] },
  wait_for: { owner: 'src/application', stage: 'S3', requires: ['authorization', 'context', 'scheduler', 'events'] },
};

/** @type {Record<string, string[]>} */
const mechanismBindings = {
  '工作站选项与操作': ['access_object/workstation', 'observe_world/workstation', 'operate_workstation/process'],
  '自动合成器与设施配置': ['operate_workstation/configure', 'operate_workstation/craft', 'operate_block/redstone', 'manage_inventory/arrange'],
  '种植与收获': ['operate_block/plant', 'operate_block/harvest', 'operate_block/treat', 'use_item/use', 'collect_resources/gather'],
  '动物及实体护理': ['interact_entity/care', 'interact_entity/equipment', 'interact_entity/display', 'interact_entity/interact'],
  '繁殖与驯服': ['interact_entity/breed', 'interact_entity/tame'],
  '防御与武器生命周期': ['use_item/defend', 'use_item/sustain', 'combat/attack', 'combat/load', 'combat/charge', 'combat/release', 'combat/projectile', 'combat/fight'],
  '乘骑与驾驶': ['interact_entity/mount', 'interact_entity/dismount', 'navigate/reach', 'control_motion/input'],
  '跨维度通行': ['navigate/portal', 'get_game_context/world'],
  '书籍、告示牌、地图及游戏界面': ['read_content/document', 'access_object/content', 'write_content/edit', 'write_content/sign', 'use_item/use', 'operate_workstation/process'],
  '玩家状态与条件等待': ['get_game_context/player', 'get_game_context/survival', 'wait_for/condition'],
  '经验收集与重生点': ['collect_resources/experience', 'operate_block/spawn_point', 'control_session/respawn'],
};

/** @param {string} content */
export function sha256(content) {
  return createHash('sha256').update(content).digest('hex');
}

/**
 * @param {string} toolsText
 * @param {string} versionText
 */
export function buildMigrationMatrix(toolsText, versionText) {
  const toolRows = readDesignTable(toolsText, '工具能力目录', '规范工具');
  const definitions = new Map(toolRows.map((row) => [row.name, row]));
  if (toolRows.length !== playerCatalog.tools.length || definitions.size !== toolRows.length) throw new Error('设计工具表遗漏或重复。');
  deepStrictEqual([...definitions.keys()].sort(), playerCatalog.tools.map((tool) => tool.name).sort(), '设计工具表与固定目录不同。');
  const branches = playerCatalog.tools.flatMap((tool) => tool.intents.map((entry) => {
    const plan = toolPlans[tool.name];
    if (!plan) throw new Error(`未安排负责模块：${tool.name}`);
    const definition = definitions.get(tool.name);
    if (!definition) throw new Error(`缺少工具契约定义：${tool.name}`);
    const laterNavigation = tool.name === 'navigate' && ['portal', 'pearl'].includes(entry.intent);
    const requirements = [...plan.requires];
    if (tool.name === 'get_game_context' && entry.intent === 'capabilities') requirements.splice(1);
    if (tool.name === 'get_game_context' && ['player', 'world', 'survival'].includes(entry.intent)) requirements.push('world');
    if (tool.name === 'get_game_context' && entry.intent === 'survival') requirements.push('inventory', 'perception');
    if (tool.name === 'get_game_context' && entry.intent === 'notifications') requirements.push('configuration', 'events');
    if (tool.name === 'observe_world' && entry.intent === 'route_preview') requirements.push('navigation', 'physics', 'rules', 'safety');
    if (tool.name === 'observe_world' && entry.intent === 'build_preview') requirements.push('rules', 'structure-analysis');
    if (tool.name === 'observe_world' && entry.intent === 'lighting_preview') requirements.push('rules', 'lighting-analysis');
    if (tool.name === 'inspect_inventory' && entry.intent === 'window') requirements.push('windows');
    if (tool.name === 'read_content' && entry.intent === 'document') requirements.push('inventory', 'windows');
    if (tool.name === 'wait_for' && entry.intent === 'condition') requirements.push('condition-evaluation', 'world', 'inventory', 'content');
    if (tool.name === 'collect_resources' && entry.intent === 'food') requirements.push('windows', 'crafting');
    if (entry.execution === 'directControl') {
      for (const service of ['preparation', 'navigation']) {
        const index = requirements.indexOf(service);
        if (index >= 0) requirements.splice(index, 1);
      }
    }
    if (entry.execution === 'queuedAction' || entry.execution === 'persistentAction') requirements.push('scheduler');
    return {
      tool: tool.name, intent: entry.intent, execution: entry.execution,
      startStage: laterNavigation ? 'S5' : plan.stage, completeBy: 'M5', owner: plan.owner,
      requires: [...new Set(requirements)],
      contractSource: { document: 'docs/design/player-tools.md', line: definition.line },
    };
  }));
  for (const tool of playerCatalog.tools) {
    const definition = definitions.get(tool.name);
    if (!definition) throw new Error('缺少目录说明。');
    const declared = definition.cells[1].split('；').flatMap((part) => {
      const match = part.match(/^([a-z_、]+)：(directRead|directControl|queuedAction|persistentAction)$/);
      if (!match) throw new Error(`执行声明无法解析：${tool.name}`);
      return match[1].split('、').map((intent) => `${intent}:${match[2]}`);
    });
    deepStrictEqual(declared.sort(), tool.intents.map((entry) => `${entry.intent}:${entry.execution}`).sort(), `工具说明执行类型或意图错配：${tool.name}`);
  }
  const branchIds = new Set(branches.map((entry) => `${entry.tool}/${entry.intent}`));
  /** @param {string} value */
  function resolveTargets(value) {
    const targets = [...value.matchAll(/([a-z][a-z_]+)\/([a-z][a-z_]+)/g)].map((match) => `${match[1]}/${match[2]}`);
    if (!targets.length || targets.some((target) => !branchIds.has(target))) throw new Error(`迁移目标无效：${value}`);
    return [...new Set(targets)];
  }
  const legacy = readDesignTable(toolsText, '旧玩家请求的离线迁移映射', '旧玩家名称').map((row) => ({
    name: row.name, source: migrationSourceByName[row.name],
    targets: resolveTargets(row.cells[1]), semantics: row.cells[2], documentLine: row.line,
  }));
  const engineering = readDesignTable(toolsText, '管理与工程入口处置', '入口').map((row) => ({
    name: row.name, channel: row.name === 'contract_queue_probe' ? 'test-only' : ['create_bot', 'remove_bot'].includes(row.name) ? 'web-management' : 'web-development',
    source: migrationSourceByName[row.name],
    destination: row.cells[1], playerBoundary: row.cells[2], documentLine: row.line,
  }));
  const mechanisms = readDesignTable(versionText, '必须补齐的能力', '能力').map((row) => {
    const targets = mechanismBindings[row.name];
    if (!targets || targets.some((target) => !branchIds.has(target))) throw new Error(`版本机制未关联分支：${row.name}`);
    return { name: row.name, targets, behavior: row.cells[1], precisionAndOutcome: row.cells[2], documentLine: row.line };
  });
  deepStrictEqual(mechanisms.map((entry) => entry.name).sort(), Object.keys(mechanismBindings).sort(), '版本机制表遗漏或重复。');
  const workstations = readDesignTable(versionText, '工作站的通用契约', '工作站').map((row) => ({
    name: row.name,
    targets: ['access_object/workstation', 'observe_world/workstation', row.name === 'Crafter' ? 'operate_workstation/configure' : 'operate_workstation/process'],
    behavior: row.cells[1], documentLine: row.line,
  }));
  deepStrictEqual(legacy.map((entry) => entry.name).sort(), [...legacyPlayerNames].sort(), '旧玩家入口身份遗漏或改变。');
  deepStrictEqual(engineering.map((entry) => entry.name).sort(), [...engineeringNames].sort(), '旧工程入口身份遗漏或改变。');
  deepStrictEqual(workstations.map((entry) => entry.name).sort(), [...workstationNames].sort(), '工作站身份遗漏或改变。');
  if (branches.length !== 122 || legacy.length !== 70 || engineering.length !== 6) throw new Error('能力与入口映射数量不完整。');
  const sourceCounts = Object.fromEntries(['single-bot-mcp', 'gateway-mcp', 'web-development', 'planned-development', 'test-only']
    .map(source => [source, [...legacy, ...engineering].filter(entry => entry.source === source).length]));
  deepStrictEqual(sourceCounts, { 'single-bot-mcp': 70, 'gateway-mcp': 3, 'web-development': 1, 'planned-development': 1, 'test-only': 1 }, '迁移入口来源分类或数量不完整。');
  if (new Set(legacy.map((entry) => entry.name)).size !== legacy.length) throw new Error('旧玩家映射存在重名。');
  if (new Set(engineering.map((entry) => entry.name)).size !== engineering.length) throw new Error('工程入口映射存在重名。');
  if (!workstations.length || new Set(workstations.map((entry) => entry.name)).size !== workstations.length) throw new Error('工作站表遗漏或重复。');
  return {
    matrixVersion: 2, gameVersion: playerCatalog.gameVersion, purpose: 'migration-requirements',
    stageMeaning: 'startStage 安排首次接入，完整机制验收在 M5；映射不表示已实现或已验收。',
    catalogSource: 'src/contracts/player-tool-catalog.json',
    documents: [
      { path: 'docs/design/player-tools.md', sha256: sha256(toolsText) },
      { path: 'docs/design/minecraft-1.21.1.md', sha256: sha256(versionText) },
    ],
    deliveryRequirements: ['strict-input-output-schema', 'default-preparation-and-precision', 'budget-and-effects', 'completion-and-confirmation', 'cancellation-and-recovery', 'role-and-object-authorization', 'behavior-regression', 'dedicated-world-acceptance', 'matching-documentation'],
    branches, legacy, engineering, mechanisms, workstations,
  };
}

export async function loadExpectedMigrationMatrix() {
  const [toolsText, versionText] = await Promise.all([
    readFile(new URL('../../docs/design/player-tools.md', import.meta.url), 'utf8'),
    readFile(new URL('../../docs/design/minecraft-1.21.1.md', import.meta.url), 'utf8'),
  ]);
  return buildMigrationMatrix(toolsText, versionText);
}

/** @param {unknown} actual @param {ReturnType<typeof buildMigrationMatrix>} expected */
export function assertMigrationMatrix(actual, expected) {
  deepStrictEqual(actual, expected, '迁移矩阵与固定目录、责任安排或设计定义不同，请重新生成并审查。');
}
