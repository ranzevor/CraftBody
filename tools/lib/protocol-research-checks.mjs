import assert from 'node:assert/strict';
import { readFile, readdir, lstat } from 'node:fs/promises';
import { resolve, posix, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectModule } from './module-checks.mjs';

const projectRoot=fileURLToPath(new URL('../../',import.meta.url));
const researchRoot=resolve(projectRoot,'research/protocol');
const archiveRoot=resolve(researchRoot,'license-notices');
const entries=['minecraft-protocol','minecraft-data'];
const utf8=new TextDecoder('utf-8',{fatal:true});
const licenseSignal=/copyright|all rights reserved|SPDX-License-Identifier|@license|licensed under|permission is hereby|redistribution and use|CC0[^\n]*creativecommons/i;

/** @param {string} path */
export function assertResearchPath(path) {
  assert.equal(typeof path,'string');
  assert.ok(path&&!posix.isAbsolute(path)&&!win32.isAbsolute(path)&&!/[\\:\0]/.test(path)&&path.split('/').every(part=>part&&part!=='.'&&part!=='..'),'研究材料路径必须限制在归档目录内。');
}

/** @param {any} value @param {{source:string,start:number,end:number}[]} references */
function collectSourceReferences(value,references=[]) {
  if(Array.isArray(value))for(const item of value)collectSourceReferences(item,references);
  else if(value&&typeof value==='object') {
    if(typeof value.source==='string'&&Number.isSafeInteger(value.start)&&Number.isSafeInteger(value.end))references.push(value);
    for(const item of Object.values(value))collectSourceReferences(item,references);
  }
  return references;
}

/** @param {any} admission @param {any} archive @param {Map<string,string>} artifacts */
export function assertProtocolSourceBindings(admission,archive,artifacts) {
  const formats=new Set(['json','yaml','markdown','typescript-declaration','javascript','license-text']);
  const packages=new Map(admission.closure.packages.map(/** @param {any} item */item=>[item.path,item]));
  const licensePackages=new Map(archive.packages.map(/** @param {any} item */item=>[item.path,item]));
  const sources=new Map();
  for(const source of admission.sources) {
    assert.deepEqual(Object.keys(source).sort(),['artifactPath','format','id','package','packagePath','path','version'].sort());
    assert.equal(typeof source.id,'string');assert.ok(source.id===`${source.package}:${source.path}`&&!sources.has(source.id));
    assertResearchPath(source.path);assertResearchPath(source.artifactPath);assert.ok(formats.has(source.format));
    const pkg=packages.get(source.packagePath);assert.ok(pkg);assert.equal(pkg.name,source.package);assert.equal(pkg.version,source.version);
    assert.equal(source.artifactPath,`research/protocol/source-artifacts/${source.package}@${source.version}/${source.path}`);
    const licensed=licensePackages.get(source.packagePath);assert.ok(licensed);assert.equal(licensed.name,source.package);
    assert.equal(licensed.version,source.version);assert.equal(licensed.declaredLicense,pkg.declaredLicense);assert.equal(licensed.status,'archived');
    const text=/** @type {string} */(artifacts.get(source.artifactPath));assert.equal(typeof text,'string');assert.ok(text.length>0);
    if(source.format==='json')JSON.parse(text);
    sources.set(source.id,source);
  }
  assert.equal(sources.size,admission.sources.length);
  for(const reference of collectSourceReferences(admission)) {
    const source=sources.get(reference.source);assert.ok(source,'协议事实引用未绑定源制品：'+reference.source);
    const lines=/** @type {string} */(artifacts.get(source.artifactPath)).split(/\r?\n/);
    assert.ok(reference.start>=1&&reference.end>=reference.start&&reference.end<=lines.length,'协议事实行范围越过源制品：'+reference.source);
  }
  /** @param {string} id */
  const boundText=id=>{
    const source=sources.get(id);assert.ok(source,'协议源制品未登记：'+id);
    const text=/** @type {string} */(artifacts.get(source.artifactPath));assert.equal(typeof text,'string');
    return text;
  };
  const byId=/** @param {string} id */id=>JSON.parse(boundText(id));
  const protocolPackage=byId('minecraft-protocol:package.json');
  assert.equal(protocolPackage.name,'minecraft-protocol');assert.equal(protocolPackage.version,'1.68.0');assert.equal(protocolPackage.license,'BSD-3-Clause');
  const dataPackage=byId('minecraft-data:package.json');
  assert.equal(dataPackage.name,'minecraft-data');assert.equal(dataPackage.version,'3.117.0');assert.equal(dataPackage.license,'MIT');
  const version=byId('minecraft-data:minecraft-data/data/pc/1.21.1/version.json');
  assert.deepEqual(version,admission.upstreamData.versionRecord);
  const versions=byId('minecraft-data:minecraft-data/data/pc/common/protocolVersions.json');
  const target=versions.filter(/** @param {any} item */item=>item.minecraftVersion===admission.target.minecraftVersion);
  assert.equal(target.length,1);assert.equal(target[0].version,admission.target.protocolVersion);assert.equal(target[0].dataVersion,admission.target.dataVersion);
  const paths=byId('minecraft-data:minecraft-data/data/dataPaths.json');
  assert.deepEqual(paths.pc[admission.target.minecraftVersion],admission.upstreamData.dataPaths);
  const protocol=byId('minecraft-data:minecraft-data/data/pc/1.21.1/protocol.json');
  assert.deepEqual(Object.keys(protocol),['types','handshaking','status','login','configuration','play']);
  for(const state of ['handshaking','status','login','configuration','play'])for(const direction of ['toServer','toClient'])assert.ok(protocol[state][direction]?.types?.packet);
  const license=boundText('minecraft-protocol:LICENSE');
  assert.ok(license.includes('Redistribution and use in source and binary forms')&&license.includes('THIS SOFTWARE IS PROVIDED'));
}

/** @param {any} pkg @param {any} lock @param {any} admission @param {any} index */
export function assertProtocolResearchManifests(pkg,lock,admission,index) {
  assert.equal(pkg.private,true);assert.equal(pkg.engines.node,'22.15.0');assert.equal(pkg.packageManager,'npm@10.9.2');
  assert.deepEqual(pkg.dependencies,{'minecraft-protocol':'1.68.0','minecraft-data':'3.117.0'});
  assert.deepEqual(pkg.overrides,{uuid:'11.1.1'});
  assert.deepEqual(lock.packages[''].dependencies,pkg.dependencies);assert.equal(lock.lockfileVersion,3);
  assert.equal(Object.hasOwn(admission.closure,'lockfileSha256'),false);
  assert.equal(Object.hasOwn(admission.licensing.archive,'sha256'),false);
  assert.deepEqual(index.inputs.lockfilePath,'inputs/package-lock.json');
  assert.deepEqual(index.inputs.installedPackageSummariesPath,'inputs/installed-package-summaries.json');
  assert.deepEqual(index.inputs.admissionSnapshotPath,'inputs/protocol-admission.json');
  for(const field of ['lockSha256','summarySha256','admissionSha256'])assert.equal(Object.hasOwn(index.inputs,field),false);
  const records=Object.entries(lock.packages).filter(([path])=>path);
  assert.equal(records.length,76);assert.equal(admission.closure.packageCount,76);assert.equal(index.packageCount,76);assert.equal(index.packages.length,76);
  const admitted=new Map(admission.closure.packages.map(/** @param {any} value */value=>[value.path,value]));
  const archived=new Map(index.packages.map(/** @param {any} value */value=>[value.path,value]));
  assert.equal(admitted.size,76);assert.equal(archived.size,76);
  for(const [path,raw] of records) {
    const value=/** @type {any} */(raw);const baseline=admitted.get(path);const notice=archived.get(path);
    assert.ok(baseline&&notice,'候选闭包或许可材料缺包。');
    for(const field of ['version','resolved','integrity'])assert.equal(value[field],baseline[field]);
    assert.equal(notice.version,value.version);assert.equal(Object.hasOwn(notice,'resolved'),false);assert.equal(Object.hasOwn(notice,'integrity'),false);
    assert.equal(value.license,baseline.declaredLicense);assert.equal(value.license,notice.declaredLicense);
    assert.equal(notice.name,baseline.name);assert.equal(notice.path,path);
    for(const licenseFile of baseline.licenseFiles)assert.deepEqual(Object.keys(licenseFile),['path']);
    assert.ok(!/(?:^|[/:])mineflayer(?:$|[-/.@])/i.test([path,value.resolved,JSON.stringify(value.dependencies??{})].join(' ')),'候选闭包包含禁用依赖。');
  }
  const paths=new Map();
  for(const file of index.files) {
    assertResearchPath(file.path);assert.ok(!paths.has(file.path),'归档路径重复。');
    assert.ok(Number.isSafeInteger(file.bytes)&&file.bytes>0);assert.equal(Object.hasOwn(file,'sha256'),false);paths.set(file.path,file);
  }
  for(const archivedPackage of index.packages) {
    assert.equal(archivedPackage.status,'archived');assert.deepEqual(archivedPackage.unresolved,[]);
    assert.ok(Array.isArray(archivedPackage.materials)&&archivedPackage.materials.length>0);
    for(const material of archivedPackage.materials) {
      const file=paths.get(material.path);assert.ok(file,'许可材料引用未归档。');
      assert.equal(Object.hasOwn(material,'sha256'),false);assert.equal(material.bytes,file.bytes);
    }
    for(const declaration of archivedPackage.sourceDeclarations??[]) {
      assert.ok(paths.has(declaration.path));assert.equal(Object.hasOwn(declaration,'sha256'),false);
      assert.ok(Array.isArray(declaration.occurrences)&&declaration.occurrences.length>0);
      for(const occurrence of declaration.occurrences)assert.equal(Object.hasOwn(occurrence,'sourceSha256'),false);
    }
  }
  assert.equal(index.supplementalMaterials.length,5);
  for(const material of index.supplementalMaterials) {
    const file=paths.get(material.path);assert.ok(file);assert.equal(material.bytes,file.bytes);assert.equal(Object.hasOwn(material,'sha256'),false);
    assert.equal(typeof material.component,'string');assert.equal(typeof material.license,'string');
  }
  assert.equal(index.summary.archivedPackages,index.packages.length);assert.deepEqual(index.summary.unresolvedPackages,[]);
  return records.length;
}

/** @param {any} admission @param {any} index */
export function assertProtocolResearchArchive(admission,index) {
  const archive=admission.licensing.archive;
  assert.equal(archive.path,'../../research/protocol/license-notices/index.json');
  assert.equal(archive.status,'archived');assert.equal(admission.licensing.status,'archived');
  assert.equal(index.status,'archived');assert.equal(archive.packageCount,index.packageCount);assert.equal(archive.fileCount,index.files.length);
  assert.equal(Object.hasOwn(archive,'sha256'),false);
  assert.equal(index.archiveScript.path,'archive-licenses.mjs');assert.ok(Number.isSafeInteger(index.archiveScript.bytes)&&index.archiveScript.bytes>0);
  const script=index.files.find(/** @param {any} item */item=>item.path===index.archiveScript.path);
  assert.ok(script,'许可归档维护器未入索引。');assert.equal(script.bytes,index.archiveScript.bytes);
  assert.equal(index.summary.archivedPackages,index.packageCount);assert.deepEqual(index.summary.unresolvedPackages,[]);
  for(const item of admission.licensing.missingIndependentLicense) {
    const archived=index.packages.find(/** @param {any} pkg */pkg=>pkg.path===item.archivePackage);
    assert.ok(archived,'无独立根许可的包缺少归档引用。');assert.equal(archived.name,item.package);assert.equal(archived.version,item.version);assert.equal(item.status,archived.status);
  }
}

/** @param {string} directory @param {string} prefix */
async function archiveFiles(directory,prefix='') {
  /** @type {string[]} */const files=[];
  for(const entry of await readdir(directory,{withFileTypes:true})) {
    assert.equal(entry.isSymbolicLink(),false,'许可归档不允许符号链接。');
    const relative=prefix?`${prefix}/${entry.name}`:entry.name;const target=resolve(directory,entry.name);
    if(entry.isDirectory())files.push(...await archiveFiles(target,relative));else {assert.equal(entry.isFile(),true);files.push(relative);}
  }
  return files;
}

/** @param {any} archive @param {Map<string,Buffer>} contents @param {any} lock */
function assertLicenseContents(archive,contents,lock) {
  const records=new Map(archive.files.map(/** @param {any} item */item=>[item.path,item]));
  const packageByPath=new Map(archive.packages.map(/** @param {any} item */item=>[item.path,item]));
  for(const pkg of archive.packages) {
    const packageRecord=pkg.materials.find(/** @param {any} item */item=>item.source?.packagePath===pkg.path&&item.source?.file==='package.json');
    assert.ok(packageRecord,'许可归档缺少包元数据。');
    const manifest=JSON.parse(utf8.decode(contents.get(packageRecord.path)));
    assert.equal(manifest.name,pkg.name);assert.equal(manifest.version,pkg.version);assert.equal(manifest.license,pkg.declaredLicense);
    for(const material of pkg.materials) {
      const record=records.get(material.path);assert.ok(record);assert.equal(material.bytes,record.bytes);
      if(material.source?.kind==='published-package'||material.source?.kind==='published-source-comment'||material.source?.kind==='fixed-upstream-tag-file') {
        assert.equal(material.source.packagePath,pkg.path);assert.equal(Object.hasOwn(material.source,'distribution'),false);assert.equal(Object.hasOwn(material.source,'integrity'),false);
      }
    }
    for(const root of pkg.rootLicenseFiles) {
      const material=pkg.materials.find(/** @param {any} item */item=>(item.source?.kind==='published-package'||item.source?.kind==='fixed-upstream-tag-file')&&item.source?.packagePath===pkg.path&&item.source.file===root.path);
      assert.deepEqual(Object.keys(root),['path']);assert.ok(material,`根许可材料未与包关联：${pkg.name}/${root.path}`);
      assert.ok(licenseSignal.test(utf8.decode(contents.get(material.path))),`根许可正文缺少许可或版权结构：${pkg.name}/${root.path}`);
    }
    for(const declaration of pkg.sourceDeclarations??[]) {
      const bytes=contents.get(declaration.path);assert.ok(bytes&&bytes.length>0);const text=utf8.decode(bytes);
      assert.ok(licenseSignal.test(text),`源码许可声明缺少许可或版权正文：${declaration.path}`);
      for(const occurrence of declaration.occurrences) {
        assert.equal(typeof occurrence.file,'string');assert.ok(occurrence.file&&!occurrence.file.includes('\\'));
        for(const field of ['sourceBytes','byteStart','byteEndExclusive','lineStart','lineEnd'])assert.ok(Number.isSafeInteger(occurrence[field]));
        assert.ok(occurrence.byteStart>=0&&occurrence.byteEndExclusive>occurrence.byteStart&&occurrence.byteEndExclusive<=occurrence.sourceBytes);
        assert.equal(occurrence.byteEndExclusive-occurrence.byteStart,bytes.length);
        assert.ok(occurrence.lineStart>=1&&occurrence.lineEnd>=occurrence.lineStart);
        assert.equal(occurrence.lineEnd-occurrence.lineStart,(text.match(/\n/g)??[]).length);
        assert.equal(Object.hasOwn(occurrence,'sourceSha256'),false);
      }
    }
  }
  const mit=JSON.parse(utf8.decode(contents.get('sources/legal-code/SPDX-MIT.json')));
  const permission=utf8.decode(contents.get('sources/legal-code/MIT-permission-terms.txt'));
  assert.equal(mit.licenseId,'MIT');assert.equal(permission,mit.licenseText.slice(mit.licenseText.indexOf('Permission is hereby granted')));
  for(const material of archive.supplementalMaterials) {
    const text=utf8.decode(contents.get(material.path));assert.ok(text.trim().length>0);
    if(material.license!=='Minecraft mappings terms')assert.ok(licenseSignal.test(text));
  }
  for(const [path,bytes] of contents) if(path.startsWith('sources/registry/')) {
    const metadata=JSON.parse(utf8.decode(bytes));assert.equal(metadata.schemaVersion,1);
    const pkg=packageByPath.get(metadata.distribution?.lockPath);assert.ok(pkg);
    assert.equal(metadata.package?.name,pkg.name);assert.equal(metadata.package?.version,pkg.version);assert.equal(metadata.package?.license,pkg.declaredLicense);
    const locked=lock.packages[pkg.path];assert.ok(locked?.integrity);assert.equal(metadata.distribution.tarball,locked.resolved);
    for(const field of ['integrity','shasum','gitHead','_shasum','_npmOperationalInternal'])assert.equal(JSON.stringify(metadata).includes(`"${field}"`),false);
  }
}

export async function checkProtocolResearch() {
  const [pkgText,lockText,admissionText,indexText,archivedLockText,summaryText,archivedSummaryText,archivedAdmissionText]=await Promise.all([
    readFile(resolve(researchRoot,'package.json'),'utf8'),readFile(resolve(researchRoot,'package-lock.json'),'utf8'),
    readFile(resolve(projectRoot,'docs/migration/protocol-admission.json'),'utf8'),readFile(resolve(archiveRoot,'index.json'),'utf8'),
    readFile(resolve(archiveRoot,'inputs/package-lock.json'),'utf8'),readFile(resolve(researchRoot,'evidence/installed-package-summaries.json'),'utf8'),
    readFile(resolve(archiveRoot,'inputs/installed-package-summaries.json'),'utf8'),readFile(resolve(archiveRoot,'inputs/protocol-admission.json'),'utf8')]);
  const pkg=JSON.parse(pkgText),lock=JSON.parse(lockText),manifest=JSON.parse(admissionText),archive=JSON.parse(indexText);
  assertProtocolResearchArchive(manifest,archive);const count=assertProtocolResearchManifests(pkg,lock,manifest,archive);
  assert.deepEqual(JSON.parse(archivedLockText),lock);assert.deepEqual(JSON.parse(archivedSummaryText),JSON.parse(summaryText));
  const admissionInput=JSON.parse(archivedAdmissionText);
  for(const field of ['closure','upstreamData','sources'])assert.deepEqual(admissionInput[field],manifest[field]);
  /** @type {Map<string,string>} */const sourceArtifacts=new Map();
  for(const source of manifest.sources) {
    const target=resolve(projectRoot,source.artifactPath);assert.equal((await lstat(target)).isFile(),true);
    sourceArtifacts.set(source.artifactPath,utf8.decode(await readFile(target)));
  }
  assertProtocolSourceBindings(manifest,archive,sourceArtifacts);
  const listed=new Set(archive.files.map(/** @param {any} item */item=>item.path));
  const present=(await archiveFiles(archiveRoot)).filter(path=>path!=='index.json').sort();assert.deepEqual([...listed].sort(),present);
  /** @type {Map<string,Buffer>} */const contents=new Map();
  for(const item of archive.files) {
    const target=resolve(archiveRoot,item.path);assert.equal((await lstat(target)).isFile(),true);
    const bytes=await readFile(target);assert.equal(bytes.length,item.bytes);const text=utf8.decode(bytes);assert.ok(text.length>0);
    if(item.path.endsWith('.json'))JSON.parse(text);contents.set(item.path,bytes);
  }
  assertLicenseContents(archive,contents,lock);
  for(const item of await readdir(resolve(researchRoot,'fixtures'),{withFileTypes:true})) {
    assert.ok(item.isFile()&&!item.isSymbolicLink()&&item.name.endsWith('.mjs'),'研究夹具只接受独立 ESM 文件。');
    const file=resolve(researchRoot,'fixtures',item.name);const source=await readFile(file,'utf8');
    const inspected=inspectModule(source,file,projectRoot,entries);for(const target of inspected.targets)await readFile(target);
  }
  return count;
}
