import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { verifySourceReleaseEvidence, sourceReleaseChecks } from '../tools/lib/source-release-checks.mjs';

test('源码验收绑定完整候选和必要证据，缺项、陈旧记录和篡改均拒绝', async t => {
  const root = await mkdtemp(join(tmpdir(), 'CraftBody-Source-Receipt-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const log = '实际检查输出\n', sha256 = createHash('sha256').update(log).digest('hex');
  await writeFile(join(root, 'check.log'), log);
  const sourceSha256 = 'a'.repeat(64), archiveSha256 = 'c'.repeat(64);
  const runtime = (/** @type {string} */ localItems) => ({ bots:2, isolatedWorkerPids:[1,2], tools:24, intents:122,
    realHttp:true, devPackagesAbsent:true, protocolResearchPackagesAbsent:true, itemRules:{ http:true, localItems, items:1333, componentTypes:30 },
    cli:{ mcpRoundTrip:true, roles:2, exitCode:0, stderrBytes:0, localItems, itemRules:['item','items'] }, close:{status:'closed',pendingResources:0} });
  const install = {sourceSha256, archiveSha256, generatedLocally:true, beforeGeneration:runtime('generationRequired'), result:runtime('verified')};
  const installation = JSON.stringify(install);
  await writeFile(join(root, 'install.json'), installation);
  const installationEvidence = {path:'install.json',sha256:createHash('sha256').update(installation).digest('hex')};
  const receipt = { schemaVersion: 1, sourceSha256, checks: sourceReleaseChecks.map(id =>
    ({ id, result: 'passed', summary: '检查通过', evidence: id === 'SRC-INSTALL' ? [installationEvidence] : [{path:'check.log',sha256}] })) };
  assert.equal((await verifySourceReleaseEvidence(receipt, receipt.sourceSha256, [...sourceReleaseChecks], root, archiveSha256)).length, 8);
  await assert.rejects(verifySourceReleaseEvidence(receipt, sourceSha256, [...sourceReleaseChecks], root, 'd'.repeat(64)), /完整安装/);
  const sourceOnly = JSON.stringify({...install, generatedLocally:false, result:runtime('generationRequired')});
  await writeFile(join(root,'bare.json'), sourceOnly);
  const wrong = { ...receipt, checks:receipt.checks.map(c=>c.id==='SRC-INSTALL'?{ ...c,evidence:[{ path:'bare.json',sha256:createHash('sha256').update(sourceOnly).digest('hex') }] }:c) };
  await assert.rejects(verifySourceReleaseEvidence(wrong, sourceSha256, [...sourceReleaseChecks], root, archiveSha256), /完整安装/);
  const bareClaim = {...receipt, checks:receipt.checks.map(c=>c.id==='SRC-INSTALL'?{...c,evidence:[{path:'check.log',sha256}]}:c)};
  await assert.rejects(verifySourceReleaseEvidence(bareClaim, sourceSha256, [...sourceReleaseChecks], root, archiveSha256), /完整安装/);
  await assert.rejects(verifySourceReleaseEvidence(receipt, 'b'.repeat(64), [...sourceReleaseChecks], root), /候选/);
  await assert.rejects(verifySourceReleaseEvidence(receipt, receipt.sourceSha256, ['SRC-QUALITY'], root), /候选/);
  for (const change of [
    { ...receipt, checks: [receipt.checks[0], ...receipt.checks.slice(0, 7)] },
    { ...receipt, checks: [{ ...receipt.checks[0], result: 'failed' }, ...receipt.checks.slice(1)] },
    ...['../package.json', '/check.log', 'C:/check.log', 'nested/../check.log', 'nested\\check.log'].map(path =>
      ({ ...receipt, checks: [{ ...receipt.checks[0], evidence: [{ path, sha256 }] }, ...receipt.checks.slice(1)] }))
  ]) await assert.rejects(verifySourceReleaseEvidence(change, receipt.sourceSha256, [...sourceReleaseChecks], root));
  await writeFile(join(root, 'check.log'), '不同输出');
  await assert.rejects(verifySourceReleaseEvidence(receipt, receipt.sourceSha256, [...sourceReleaseChecks], root), /发生变化/);
});
