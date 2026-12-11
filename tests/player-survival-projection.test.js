import test from 'node:test';
import assert from 'node:assert/strict';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';
const client = new Ajv2020({ strict: true });
/** @param {ReturnType<typeof playerApplicationFixture>} game */
function publishedValidator(game) {
  const tool = /** @type {readonly any[]} */ (game.application.listTools()).find(tool => tool.name === 'get_game_context'); assert.ok(tool);
  return client.compile(tool.outputSchema);
}
/** @param {ReturnType<typeof playerApplicationFixture>} game @returns {Promise<any>} */
async function survival(game) {
  return game.application.call('get_game_context', { intent: 'survival' }, { requestKey: 'survival', signal: new AbortController().signal });
}
for (const food of [-1, -2147483648, 0, 20, 2147483647]) test('实际survival处理器保留signed食物输入 ' + food, async t => {
  const game = playerApplicationFixture(); t.after(game.close);
  game.bots[0].player.applyHealth({ sequence: 10, health: 12, food, saturation: 2 });
  const result = await survival(game);
  assert.equal(result.kind, 'result'); assert.equal(result.data.survival.food, food);
  assert.equal(result.data.survival.foodObserved, true); assert.equal(publishedValidator(game)(result), true);
});
for (const scenario of [
  { name: 'health-NaN', health: NaN, saturation: 2, expectedHealth: null, healthReason: 'non_finite', expectedSaturation: 2 },
  { name: 'saturation-NaN', health: 12, saturation: NaN, expectedHealth: 12, expectedSaturation: null, saturationReason: 'non_finite' },
  { name: 'saturation-positive-Infinity', health: 12, saturation: Infinity, expectedHealth: 12, expectedSaturation: null, saturationReason: 'non_finite' },
  { name: 'saturation-negative-Infinity', health: 12, saturation: -Infinity, expectedHealth: 12, expectedSaturation: null, saturationReason: 'non_finite' },
  { name: 'health-positive-Infinity-clamped', health: Infinity, saturation: 2, expectedHealth: 20, expectedSaturation: 2 },
  { name: 'health-negative-Infinity-clamped', health: -Infinity, saturation: 2, expectedHealth: 0, expectedSaturation: 2 }
]) test('实际survival处理器保留其余事实并资格化不可表示数值 ' + scenario.name, async t => {
  const game = playerApplicationFixture(); t.after(game.close);
  game.bots[0].player.applyHealth({ sequence: 10, health: scenario.health, food: 10, saturation: scenario.saturation });
  const result = await survival(game), fact = result.data.survival, raw = game.bots[0].player.snapshot().vitals.client;
  assert.equal(fact.health, scenario.expectedHealth); assert.equal(fact.saturation, scenario.expectedSaturation); assert.equal(fact.food, 10);
  assert.equal(fact.healthReason, scenario.healthReason); assert.equal(fact.saturationReason, scenario.saturationReason);
  assert.equal(fact.healthObserved, true); assert.equal(fact.foodObserved, true);
  assert.equal(result.data.status, scenario.healthReason || scenario.saturationReason ? 'partial' : 'observed');
  assert.equal(Object.is(raw.saturation, scenario.saturation), true);
  if (Number.isNaN(scenario.health)) assert.equal(Number.isNaN(raw.health), true);
  const validate = publishedValidator(game); assert.equal(validate(result), true, JSON.stringify(validate.errors));
});
test('metadata非有限健康也由实际观察处理器限定表示，不篡改原镜像', async t => {
  const game = playerApplicationFixture(); t.after(game.close);
  for (const [index, health] of [NaN, Infinity, -Infinity].entries()) {
    game.bots[0].player.applyMetadataHealth({ sequence: 10 + index, entryOrdinal: 0, health });
    const result = await survival(game); assert.equal(result.data.survival.health, null);
    assert.equal(result.data.survival.healthReason, 'non_finite'); assert.equal(result.data.survival.food, 18);
    assert.equal(Object.is(game.bots[0].player.snapshot().vitals.client.health, health), true);
    assert.equal(publishedValidator(game)(result), true);
  }
});
test('实际公开Schema绑定缺失、有限与非有限事实的来源资格', async t => {
  const game = playerApplicationFixture({ observeHealth: false }); t.after(game.close);
  const missing = await survival(game), validate = publishedValidator(game), fact = missing.data.survival;
  assert.equal(fact.healthReason, 'not_synced'); assert.equal(fact.foodReason, 'not_synced'); assert.equal(fact.saturationReason, 'not_synced');
  assert.equal(validate(missing), true);
  for (const field of ['healthReason', 'foodReason', 'saturationReason']) {
    const invalid = JSON.parse(JSON.stringify(missing)); delete invalid.data.survival[field]; assert.equal(validate(invalid), false, field);
  }
  game.bots[0].player.applyHealth({ sequence: 10, health: NaN, food: -1, saturation: Infinity });
  const partial = await survival(game); assert.equal(validate(partial), true);
  for (const change of /** @type {((value:any)=>void)[]} */ ([
    value => { value.data.survival.healthReason = 'not_synced'; }, value => { value.data.survival.food = null; },
    value => { value.data.status = 'observed'; }, value => { value.data.survival.saturationReason = 'not_synced'; }
  ])) { const invalid = JSON.parse(JSON.stringify(partial)); change(invalid); assert.equal(validate(invalid), false); }
});
