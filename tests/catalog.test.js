import test from 'node:test';
import assert from 'node:assert/strict';
import { playerCatalog, findPlayerIntent, describePlannedCapabilities } from '../src/contracts/player-catalog.js';
import { createContractValidators } from '../tools/lib/contracts.mjs';

test('玩家目录冻结，旧名、管理名及任意意图不能解析', () => {
  assert.equal(playerCatalog.tools.length, 24);
  assert.equal(playerCatalog.tools.reduce((sum, entry) => sum + entry.intents.length, 0), 122);
  assert.throws(() => { playerCatalog.tools[0].intents[0].intent = 'arbitrary'; }, TypeError);
  for (const name of ['move_to', 'add_bot', 'set_pathfinder_config', 'reset_planner', '__proto__']) {
    assert.equal(findPlayerIntent(name, 'reach'), null);
  }
  assert.equal(findPlayerIntent('navigate', 'arbitrary'), null);
  assert.equal(findPlayerIntent('navigate', 'reach')?.execution, 'queuedAction');
  assert.equal(findPlayerIntent('navigate', 'follow')?.execution, 'persistentAction');
  assert.equal(findPlayerIntent('control_operations', 'interrupt')?.execution, 'directControl');
  for (const tool of describePlannedCapabilities()) {
    assert.ok(tool.intents.every((intent) => intent.availability === 'unverified'));
  }
});

test('目录拒绝重复工具与意图、错配执行方式', async () => {
  const contracts = await createContractValidators();
  assert.equal(contracts.validate('Catalog', playerCatalog), true);
  const duplicate = structuredClone(playerCatalog);
  duplicate.tools[1] = structuredClone(duplicate.tools[0]);
  assert.equal(contracts.validate('Catalog', duplicate), false);
  for (const tool of playerCatalog.tools) {
    for (const intent of tool.intents) {
      assert.equal(contracts.validate(`IntentBinding_${tool.name}`, intent), true);
      const execution = intent.execution === 'directRead' ? 'queuedAction' : 'directRead';
      assert.equal(contracts.validate(`IntentBinding_${tool.name}`, { ...intent, execution }), false);
    }
  }
  for (const mode of ['replace', 'append']) {
    const repeated = structuredClone(playerCatalog);
    const duplicateIntent = structuredClone(repeated.tools[0].intents[0]);
    if (mode === 'replace') repeated.tools[0].intents[1] = duplicateIntent;
    else repeated.tools[0].intents.push(duplicateIntent);
    assert.equal(contracts.validate('Catalog', repeated), false);
  }
  const arbitrary = structuredClone(playerCatalog);
  arbitrary.tools[0].intents[0].intent = 'arbitrary';
  assert.equal(contracts.validate('Catalog', arbitrary), false);
});
