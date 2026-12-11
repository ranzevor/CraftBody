import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { itemDefaultsSnapshot } from './item-defaults-source.mjs';
import { itemRulesSetupHint } from '../../src/contracts/item-rules.js';
import { localItemRulesPath, localItemTables } from '../../src/rules/localItemData.js';

export const projectRoot = fileURLToPath(new URL('../../', import.meta.url));
export const localReferenceFile = 'item-defaults-java-1.21.1.json';
const dataPrefix = 'var/item-rules/1.21.1/';
/** @param {Buffer} bytes */
export const itemDataIdentity = bytes => ({ bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
/** @param {string} path @param {{bytes:number,sha256:string}} expected */
export function verifyItemDataFile(path, expected) {
  const stat = statSync(path);
  assert.ok(stat.isFile()); assert.equal(stat.size, expected.bytes, '输入大小不匹配：' + path);
  const bytes = readFileSync(path);
  assert.deepEqual(itemDataIdentity(bytes), {bytes:expected.bytes,sha256:expected.sha256}, '输入摘要不匹配：' + path);
  return bytes;
}

/** 允许仅含源码的检出；只要本地出现其中一份表，就必须核对完整集合。
 * @param {boolean} requireGenerated */
export function generatedItemDataAvailable(requireGenerated) {
  const present = [localReferenceFile, localItemTables.defaults.file, localItemTables.names.file]
    .map(name => existsSync(resolve(localItemRulesPath,name)));
  if (present.every(Boolean)) return true;
  if (present.some(Boolean) || requireGenerated) throw new Error('本地物品规则集合不完整。' + itemRulesSetupHint);
  return false;
}

export function itemDefaultsManifest() {
  const manifest = JSON.parse(readFileSync(resolve(projectRoot,'research/protocol/reference/item-defaults-java-1.21.1-sources.json'),'utf8'));
  assert.equal(manifest.gameVersion,'1.21.1'); assert.equal(manifest.protocolVersion,767); assert.equal(manifest.dataVersion,3955);
  assert.equal(manifest.items,1333); assert.equal(manifest.rights.jarRedistributed,false); assert.equal(manifest.rights.projectLicenseGrant,false);
  assert.equal(manifest.rights.distribution,'local-generation-only');
  assert.equal(manifest.probe.path,'research/protocol/probes/ItemDefaultsProbe.java');
  assert.equal(manifest.reference.path,dataPrefix + localReferenceFile);
  assert.equal(manifest.output.path,dataPrefix + localItemTables.defaults.file);
  assert.equal(manifest.output.bytes,localItemTables.defaults.bytes); assert.equal(manifest.output.sha256,localItemTables.defaults.sha256);
  verifyItemDataFile(resolve(projectRoot,manifest.probe.path),manifest.probe);
  return manifest;
}

/** @param {{requireGenerated?:boolean}} [options] */
export function checkItemDefaults({requireGenerated=false}={}) {
  const manifest = itemDefaultsManifest(), generated = generatedItemDataAvailable(requireGenerated);
  if (generated) {
    const reference = JSON.parse(verifyItemDataFile(resolve(projectRoot,manifest.reference.path),manifest.reference).toString('utf8'));
    assert.deepEqual(itemDefaultsSnapshot(reference),verifyItemDataFile(resolve(projectRoot,manifest.output.path),manifest.output));
    const types = [...new Set(reference.items.flatMap((/** @type {any} */ item) => Object.keys(item.components)))].sort();
    assert.deepEqual(types,manifest.componentTypes);
  }
  return {items:manifest.items,componentTypes:manifest.componentTypes.length,source:manifest,generated};
}
