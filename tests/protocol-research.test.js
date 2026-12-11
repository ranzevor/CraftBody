import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { assertResearchPath, assertProtocolResearchManifests, assertProtocolResearchArchive, assertProtocolSourceBindings } from '../tools/lib/protocol-research-checks.mjs';
import { inspectModule } from '../tools/lib/module-checks.mjs';
import { projectRoot } from '../tools/lib/project-checks.mjs';
import { resolve } from 'node:path';

const json=/** @param {string} path */async path=>JSON.parse(await readFile(new URL(path,import.meta.url),'utf8'));
const [pkg,lock,admission,index]=await Promise.all([json('../research/protocol/package.json'),json('../research/protocol/package-lock.json'),json('../docs/migration/protocol-admission.json'),json('../research/protocol/license-notices/index.json')]);
const artifacts=new Map(await Promise.all(admission.sources.map(async (/** @type {any} */source)=>[source.artifactPath,await readFile(new URL('../'+source.artifactPath,import.meta.url),'utf8')])));
function fixture() {return /** @type {[any,any,any,any]} */([structuredClone(pkg),structuredClone(lock),structuredClone(admission),structuredClone(index)]);}

test('固定候选许可归档完整，归档状态不代替正式准入',()=>{
  assert.equal(assertProtocolResearchManifests(...fixture()),76);
  assert.equal(admission.status,'pending');assert.equal(index.status,'archived');assert.equal(index.summary.archivedPackages,76);assert.deepEqual(index.summary.unresolvedPackages,[]);
});

test('研究声明、锁文件或许可索引缺包和错版本均拒绝',()=>{
  const declared=fixture();declared[0].dependencies['minecraft-protocol']='1.68.1';assert.throws(()=>assertProtocolResearchManifests(...declared));
  const locked=fixture();locked[1].packages['node_modules/minecraft-data'].version='3.117.1';assert.throws(()=>assertProtocolResearchManifests(...locked));
  const missing=fixture();missing[3].packages.pop();assert.throws(()=>assertProtocolResearchManifests(...missing));
  const identity=fixture();identity[3].packages[0].name='different-package';assert.throws(()=>assertProtocolResearchManifests(...identity));
});

test('许可归档只接受目录内规范路径，重复、长度错误或自摘要字段拒绝',()=>{
  for(const path of ['../outside','a/../outside','/absolute','C:/secret','a\\b','a:b','a//b','./b','a\0b'])assert.throws(()=>assertResearchPath(path));
  assert.doesNotThrow(()=>assertResearchPath('packages/a/LICENSE'));
  const duplicate=fixture();duplicate[3].files.push(duplicate[3].files[0]);assert.throws(()=>assertProtocolResearchManifests(...duplicate));
  const bytes=fixture();bytes[3].packages[0].materials[0].bytes++;assert.throws(()=>assertProtocolResearchManifests(...bytes));
  const digest=fixture();digest[3].files[0].sha256='invalid';assert.throws(()=>assertProtocolResearchManifests(...digest));
});

test('研究入口仍拒绝私有模块、不透明导入及越界旧项目',()=>{
  const file=resolve(projectRoot,'research/protocol/fixtures/probe.mjs');
  for(const code of ["import x from 'minecraft-protocol/src/client.js';","const x=await import(source);","import x from '../../../../minecraft-mcp-server/src/bot.js';"])
    assert.throws(()=>inspectModule(code,file,projectRoot,['minecraft-protocol','minecraft-data']));
  assert.doesNotThrow(()=>inspectModule("import x from 'minecraft-protocol';",file,projectRoot,['minecraft-protocol','minecraft-data']));
  const core=resolve(projectRoot,'src/adapters/minecraft/driver.js');
  assert.throws(()=>inspectModule("import x from 'minecraft-protocol';",core,projectRoot,['minecraft-protocol']));
});

test('许可总索引、当前维护器及根许可缺项均有可读结构关联',()=>{
  assert.doesNotThrow(()=>assertProtocolResearchArchive(admission,index));
  const script=structuredClone(index);script.archiveScript.path='missing.mjs';assert.throws(()=>assertProtocolResearchArchive(admission,script));
  const missing=structuredClone(admission);missing.licensing.missingIndependentLicense[0].archivePackage='missing';assert.throws(()=>assertProtocolResearchArchive(missing,index));
  const pending=structuredClone(index);pending.summary.unresolvedPackages=['minecraft-data'];assert.throws(()=>assertProtocolResearchArchive(admission,pending));
});

test('协议准入来源绑定项目内可读制品、包版本、引用行与许可包',()=>{
  assert.doesNotThrow(()=>assertProtocolSourceBindings(admission,index,artifacts));
  const opaque=structuredClone(admission);opaque.sources[0].sha256='0'.repeat(64);assert.throws(()=>assertProtocolSourceBindings(opaque,index,artifacts));
  const escaped=structuredClone(admission);escaped.sources[0].artifactPath='../outside';assert.throws(()=>assertProtocolSourceBindings(escaped,index,artifacts));
  const packagePath=structuredClone(admission);packagePath.sources[0].packagePath='node_modules/minecraft-data';assert.throws(()=>assertProtocolSourceBindings(packagePath,index,artifacts));
  const missingReference=structuredClone(admission);missingReference.sourceFindings[0].references[0].source='missing:source';assert.throws(()=>assertProtocolSourceBindings(missingReference,index,artifacts));
  const range=structuredClone(admission);range.sourceFindings[0].references[0].end=Number.MAX_SAFE_INTEGER;assert.throws(()=>assertProtocolSourceBindings(range,index,artifacts));
  const versionArtifacts=new Map(artifacts);const versionSource=admission.sources.find(/** @param {any} source */source=>source.id.endsWith('/version.json'));assert.ok(versionSource);const versionPath=versionSource.artifactPath;
  versionArtifacts.set(versionPath,JSON.stringify({version:768,minecraftVersion:'1.21.1',majorVersion:'1.21',releaseType:'release'}));
  assert.throws(()=>assertProtocolSourceBindings(admission,index,versionArtifacts));
  const unlicensed=structuredClone(index);const protocolPackage=unlicensed.packages.find(/** @param {any} item */item=>item.path==='node_modules/minecraft-protocol');assert.ok(protocolPackage);protocolPackage.status='unresolved';
  assert.throws(()=>assertProtocolSourceBindings(admission,unlicensed,artifacts));
});
