import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { localItemTables } from '../../src/rules/localItemData.js';
import { generatedItemDataAvailable, projectRoot, verifyItemDataFile } from './item-defaults-checks.mjs';

export function itemNamesManifest() {
  const source = JSON.parse(readFileSync(resolve(projectRoot,'research/protocol/reference/item-names-java-1.21.1-sources.json'),'utf8'));
  assert.equal(source.schemaVersion,1); assert.equal(source.gameVersion,'1.21.1'); assert.equal(source.protocolVersion,767); assert.equal(source.dataVersion,3955); assert.equal(source.items,1333);
  assert.equal(source.prototypes.path,'var/item-rules/1.21.1/' + localItemTables.defaults.file);
  assert.equal(source.output.path,'var/item-rules/1.21.1/' + localItemTables.names.file);
  assert.equal(source.output.bytes,localItemTables.names.bytes); assert.equal(source.output.sha256,localItemTables.names.sha256);
  assert.equal(source.prototypes.bytes,localItemTables.defaults.bytes); assert.equal(source.prototypes.sha256,localItemTables.defaults.sha256);
  assert.equal(source.rights.jarRedistributed,false); assert.equal(source.rights.projectLicenseGrant,false); assert.equal(source.rights.distribution,'local-generation-only');
  return source;
}
/** @param {{requireGenerated?:boolean}} [options] */
export function checkItemNames({requireGenerated=false}={}) {
  const source = itemNamesManifest(), generated = generatedItemDataAvailable(requireGenerated);
  if (generated) {
    const prototypes = JSON.parse(verifyItemDataFile(resolve(projectRoot,source.prototypes.path),source.prototypes).toString('utf8'));
    const names = JSON.parse(verifyItemDataFile(resolve(projectRoot,source.output.path),source.output).toString('utf8'));
    assert.equal(names.gameVersion,'1.21.1'); assert.equal(names.protocolVersion,767); assert.equal(names.dataVersion,3955); assert.equal(names.items.length,source.items);
    for (const [index,item] of names.items.entries()) {
      const original = prototypes.items[index];
      assert.equal(original.networkId,index); assert.deepEqual(Object.keys(item).sort(),['id','names','translationKey']);
      assert.equal(item.id,original.id); assert.equal(item.translationKey,original.descriptionId); assert.deepEqual(Object.keys(item.names).sort(),['en_us','zh_cn']);
      assert.ok(Object.values(item.names).every(value=>typeof value==='string' && value.length>0 && [...value].length<=256));
    }
  }
  return {items:source.items,source,generated};
}
