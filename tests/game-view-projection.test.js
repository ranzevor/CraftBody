import test from 'node:test';
import assert from 'node:assert/strict';
import { projectGameViewBiomes } from '../src/adapters/minecraft/gameView.js';
import { createRegistryRules } from '../src/adapters/minecraft/registryRules.js';
import { synchronizedRegistryIds } from '../src/adapters/minecraft/configurationRegistry.js';
import { minecraftBuiltInRegistryCatalog } from '../src/adapters/minecraft/builtInRegistryData.js';
import { readComponentSnbtValue } from '../src/adapters/minecraft/componentSnbt.js';
import { createComponentDecodeBudget } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { snapshotNbtData } from '../src/contracts/nbt-data.js';
import { createViewerState } from '../src/viewer/viewerState.js';

/** @param {boolean} [complete] */
function rules(complete=true) {
  const value=snapshotNbtData(readComponentSnbtValue('{has_precipitation:true,temperature:0.8f,downfall:0.4f,effects:{fog_color:12638463,water_color:-1,water_fog_color:329011,sky_color:7907327,grass_color:-16711936}}',createComponentDecodeBudget()).tag).value;
  return createRegistryRules({sessionEpoch:1,configurationEpoch:1,sourceConfigurationEpoch:1,source:'received',stateRevision:1,
    tables:synchronizedRegistryIds.filter(id=>complete||id==='minecraft:worldgen/biome').map(id=>({id,
      entries:id==='minecraft:worldgen/biome'?[{key:'craftbody:grass',value}]:[]})),
    coverage:{allTablesReceived:complete,missingRegistryIds:[]}},minecraftBuiltInRegistryCatalog);
}

test('观看生物群系投影保留气候与可选颜色，只传递24位视觉颜色',()=>{
  const source=rules(),palette=projectGameViewBiomes(source);
  assert.equal(source.coverage.complete,true);
  assert.deepEqual(palette,[{id:0,temperature:Math.fround(.8),downfall:Math.fround(.4),grassColor:65280,foliageColor:null,waterColor:16777215,grassColorModifier:'none'}]);
  assert.ok(Object.isFrozen(palette));assert.ok(Object.isFrozen(palette?.[0]));
  assert.equal(projectGameViewBiomes(rules(false)),null);
});

test('实际七字段生物群系投影可进入观看快照，额外或缺失属性拒绝', () => {
  const biomePalette = projectGameViewBiomes(rules());
  const start = { schemaVersion: 1, streamRef: 'view', sequence: 1, type: 'snapshotStart', snapshotRef: 'snapshot', resourceRevision: 'resources',
    scope: { sessionRef: 'session', epoch: 1, dimensionEpoch: 1, dimensionRef: 'minecraft:overworld', minY: -64, height: 384, hashedBiomeSeed: 'ffffffffffffffff' },
    camera: null, inventory: null, biomePalette };
  const viewer = createViewerState();
  viewer.accept(JSON.stringify(start));
  viewer.accept(JSON.stringify({ schemaVersion: 1, streamRef: 'view', sequence: 2, type: 'snapshotEnd', snapshotRef: 'snapshot' }));
  assert.deepEqual(viewer.snapshot()?.biomePalette, biomePalette);
  assert.equal(viewer.snapshot()?.scope.hashedBiomeSeed, 'ffffffffffffffff');
  const first = /** @type {NonNullable<typeof biomePalette>[number]} */ (biomePalette?.[0]);
  const { waterColor, ...missing } = first;
  for (const invalid of [{ ...first, extra: true }, missing, { ...first, grassColor: undefined }]) {
    assert.throws(() => createViewerState().accept(JSON.stringify({ ...start, biomePalette: [invalid] })), /生物群系/);
  }
});
