import { checkDeliveryContent } from './lib/delivery-content-checks.mjs';
import { checkItemNames } from './lib/item-names-checks.mjs';
import { checkItemDefaults } from './lib/item-defaults-checks.mjs';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { assertTestEnvironmentManifest } from './lib/test-environment-checks.mjs';
import { checkConfigurationContract } from './lib/configuration-checks.mjs';
import { checkProtocolResearch } from './lib/protocol-research-checks.mjs';
import { playerCatalog } from '../src/contracts/player-catalog.js';
import { checkMigrationMatrices } from './lib/migration-checks.mjs';
import { createContractValidators, checkContractExamples, readJson } from './lib/contracts.mjs';
import { checkDependencies, checkSourceBoundaries, checkDocumentationLinks } from './lib/project-checks.mjs';

try {
  const contracts = await createContractValidators();
  if (!contracts.validate('Catalog', playerCatalog)) throw new Error('固定玩家目录不符合契约。');
  const intents = playerCatalog.tools.reduce((sum, tool) => sum + tool.intents.length, 0);
  if (intents !== 122) throw new Error('玩家意图数量必须为 122。');
  const examples = await checkContractExamples(contracts);
  const migration = await checkMigrationMatrices();
  const schema = await readJson(new URL('../config/bootstrap.schema.json', import.meta.url));
  const config = await readJson(new URL('../config/bootstrap.example.json', import.meta.url));
  if (!new Ajv2020({ strict: true }).compile(schema)(config)) throw new Error('初始配置样例不合法。');
  await checkConfigurationContract();
  assertTestEnvironmentManifest(await readJson(new URL('../config/test-environment.example.json', import.meta.url)));
  const dependencies = await checkDependencies();
  await checkSourceBoundaries();
  await checkProtocolResearch();
  await checkDeliveryContent();
  const prototypes = checkItemDefaults(), names = checkItemNames();
  if (prototypes.generated !== names.generated) throw new Error('本地物品原型和名称数据不完整，请执行 npm run rules:generate。');
  const itemScope = prototypes.generated ? '本地物品数据已核验' : '已核验物品来源清单，完整物品数据需本地生成';
  const links = await checkDocumentationLinks();
  process.stdout.write(`工程校验通过：24 工具 / ${intents} 意图，${examples.positive} 正例 / ${examples.negative} 反例，${dependencies} 依赖记录，${migration.branches} 迁移意图 / ${migration.strategies} 策略，${links} 文档链接。${itemScope}。\n`);
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
