import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const archiveRoot = path.dirname(fileURLToPath(import.meta.url));
const candidateRoot = path.dirname(archiveRoot);
const projectRoot = path.resolve(candidateRoot, '../..');
const admissionPath = path.resolve(candidateRoot, '../../docs/migration/protocol-admission.json');
const spdxCommit = '31ba1a50e5397e00a304dbadc76531740e89ee48';
const pinnedRepositories = {
  'minecraft-data': ['PrismarineJS/node-minecraft-data', '94b717a14e167afdbcdfe708f40f7eed8917fe08'],
  mojangson: ['PrismarineJS/node-mojangson', '626a05fc0b28d10a6d607fc82e59dbc41c352d7b'],
  'node-rsa': ['rzcoder/node-rsa', '5f169c8152ccf54238654ceb363bf724b02d5595'],
  'prismarine-biome': ['PrismarineJS/prismarine-biome', '57051697f91356c840f961e1bc650b4ff976576e'],
  'prismarine-block': ['PrismarineJS/prismarine-block', 'c52fba46b794429d89806bd63bb0e9de1be8f981'],
  'prismarine-item': ['PrismarineJS/prismarine-item', 'e734157ec9153b1f4ca5d921c9ddaa2bc8ca880b'],
  'prismarine-nbt': ['prismarinejs/prismarine-nbt', '38e111a950f32eead3df481feadeece0cf097297'],
  'protodef-validator': ['ProtoDef-io/node-protodef-validator', '57d83e7230969a50a01dcba8ed72e3f9a9e3d39e'],
  'railroad-diagrams': ['tabatkins/railroad-diagrams', 'c20d5f11a1350e0b0e5818937e5b1c419adc8d94'],
  tr46: ['Sebmaster/tr46.js', 'a8009f9ce80ff5dbe71dd71e203afe4e4c878d28']
};
const dataSubmodule = {
  repository: 'PrismarineJS/minecraft-data',
  commit: '15411f050f040e4c5df09352a75a9912ad8c3eeb'
};
const supplementalNoticeSources = [
  { path: 'sources/java-item-recursive-1.21.1/client-mappings-header.txt', component: 'Minecraft Java 1.21.1 client mappings', license: 'Minecraft mappings terms' },
  { path: 'sources/java-item-recursive-1.21.1/dfu-upstream-LICENSE.txt', component: 'DataFixerUpper', version: '8.0.16', license: 'MIT' },
  { path: 'sources/java-item-recursive-1.21.1/gson-2.10.1-LICENSE.txt', component: 'Gson', version: '2.10.1', license: 'Apache-2.0' },
  { path: 'sources/java-item-recursive-1.21.1/commons-lang3-3.14.0-LICENSE.txt', component: 'Apache Commons Lang', version: '3.14.0', license: 'Apache-2.0' },
  { path: 'sources/java-item-recursive-1.21.1/commons-lang3-3.14.0-NOTICE.txt', component: 'Apache Commons Lang', version: '3.14.0', license: 'NOTICE' }
];
const noticeNamePattern = /(?:licen[cs]e|copying|notice|copyright|third[-_ ]?party)/i;
const sourceTextPattern = /\.(?:[cm]?js|ts|md|txt|py|html|css|h|c)$/i;
const licenseSignalPattern = /copyright|all rights reserved|SPDX-License-Identifier|@license|licensed under|permission is hereby|redistribution and use|CC0[^\n]*creativecommons/i;
const licenseHeadingPattern = /^#{1,6}\s+licen[cs](?:e|ing)|\nLicen[cs]e\r?\n[-=]+/im;
const archivedFiles = new Map();

function gitBlobSha(bytes) {
  return crypto.createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function relativePath(base, target) {
  return path.relative(base, target).replaceAll('\\', '/');
}

function inside(base, relative) {
  check(typeof relative === 'string' && !path.isAbsolute(relative), `路径必须为相对路径：${relative}`);
  const target = path.resolve(base, relative);
  check(target.startsWith(`${path.resolve(base)}${path.sep}`), `路径越过指定目录：${relative}`);
  return target;
}

async function ensureNoSymlinks(base, target) {
  check(target === base || target.startsWith(`${base}${path.sep}`), '路径越过指定目录');
  const rel = path.relative(base, target);
  let current = base;
  for (const part of ['', ...rel.split(path.sep).filter(Boolean)]) {
    if (part) current = path.join(current, part);
    const stat = await fs.lstat(current).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    check(!stat?.isSymbolicLink(), `不允许符号链接：${current}`);
  }
}

async function readCandidate(relative) {
  const target = inside(candidateRoot, relative);
  await ensureNoSymlinks(candidateRoot, target);
  return fs.readFile(target);
}

async function archive(relative, bytes, source) {
  const target = inside(archiveRoot, relative);
  await ensureNoSymlinks(archiveRoot, target);
  await fs.mkdir(path.dirname(target), { recursive: true });
  const previous = await fs.readFile(target).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  check(!previous || previous.equals(bytes), `已有归档字节冲突，未覆盖：${relative}`);
  if (!previous) await fs.writeFile(target, bytes, { flag: 'wx' });
  const record = { path: relative, bytes: bytes.length, source };
  const old = archivedFiles.get(relative);
  check(!old || old.bytes === record.bytes, `归档路径重复但长度不同：${relative}`);
  if (!old) archivedFiles.set(relative, record);
  return record;
}

async function archiveJson(relative, value, source) {
  return archive(relative, Buffer.from(`${JSON.stringify(value, null, 2)}\n`), source);
}

async function fetchArchive(relative, url, source, validator, transform) {
  const target = inside(archiveRoot, relative);
  await ensureNoSymlinks(archiveRoot, target);
  let bytes = await fs.readFile(target).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!bytes) {
    const response = await fetch(url, {
      headers: { 'User-Agent': 'CraftBody-fixed-license-archive' },
      signal: AbortSignal.timeout(30000)
    });
    check(response.ok, `来源读取失败：${response.status} ${url}`);
    bytes = Buffer.from(await response.arrayBuffer());
  }
  if (transform) bytes = transform(bytes);
  if (validator) validator(bytes);
  return archive(relative, bytes, { ...source, url });
}

async function readArchiveJson(record) {
  return JSON.parse(await fs.readFile(inside(archiveRoot, record.path), 'utf8'));
}

function packageId(pkg) {
  const base = `${pkg.name.replaceAll('/', '__').replace(/^@/, '')}@${pkg.version}`;
  const canonical = `node_modules/${pkg.name}`;
  if (pkg.path === canonical) return base;
  const nestedParent = pkg.path.slice('node_modules/'.length).split('/node_modules/')[0]
    .replaceAll('/', '__').replaceAll('@', '');
  return `${base}__${nestedParent}`;
}

async function verifyInputs() {
  const lockBytes = await readCandidate('package-lock.json');
  const summaryBytes = await readCandidate('evidence/installed-package-summaries.json');
  const currentAdmissionBytes = await fs.readFile(admissionPath);
  const currentAdmission = JSON.parse(currentAdmissionBytes);
  const admissionBytes = await readCandidate('license-notices/inputs/protocol-admission.json').catch(error => {
    if (error.code === 'ENOENT') return currentAdmissionBytes;
    throw error;
  });
  const lock = JSON.parse(lockBytes);
  const summaries = JSON.parse(summaryBytes);
  const admission = JSON.parse(admissionBytes);
  const sourcePins = value => value.sources.map(source => ({
    id: source.id, package: source.package, version: source.version, path: source.path,
    packagePath: source.packagePath, artifactPath: source.artifactPath, format: source.format
  }));
  check(JSON.stringify(currentAdmission.closure) === JSON.stringify(admission.closure), '当前准入闭包与固定许可输入不一致');
  check(JSON.stringify(currentAdmission.upstreamData) === JSON.stringify(admission.upstreamData), '当前准入数据来源与固定许可输入不一致');
  check(JSON.stringify(sourcePins(currentAdmission)) === JSON.stringify(sourcePins(admission)), '当前准入源码版本与固定许可输入不一致');
  const lockPaths = Object.keys(lock.packages).filter(item => item !== '');
  check(lock.lockfileVersion === 3 && admission.closure.lockfileVersion === 3, '锁文件格式不一致');
  check(lockPaths.length === 76 && summaries.length === 76 && admission.closure.packages.length === 76, '固定闭包必须包含 76 个包');
  const summaryMap = new Map(summaries.map(pkg => [pkg.path, pkg]));
  const admissionMap = new Map(admission.closure.packages.map(pkg => [pkg.path, pkg]));
  check(summaryMap.size === 76 && admissionMap.size === 76, '固定闭包路径有重复');
  for (const packagePath of lockPaths) {
    const summary = summaryMap.get(packagePath);
    const pkg = admissionMap.get(packagePath);
    check(summary && pkg, `固定闭包缺少路径：${packagePath}`);
    const manifestBytes = await readCandidate(`${packagePath}/package.json`);
    const manifest = JSON.parse(manifestBytes);
    const locked = lock.packages[packagePath];
    check(manifest.name === pkg.name && summary.name === pkg.name, `包名不一致：${packagePath}`);
    check(manifest.version === pkg.version && summary.version === pkg.version && locked.version === pkg.version, `版本不一致：${packagePath}`);
    check(locked.resolved === pkg.resolved && locked.integrity === pkg.integrity, `分发来源或完整性不一致：${packagePath}`);
    check(manifest.license === pkg.declaredLicense && summary.license === pkg.declaredLicense, `许可声明不一致：${packagePath}`);
    check(JSON.stringify(summary.licenseFiles) === JSON.stringify(pkg.licenseFiles), `既有许可清单不一致：${packagePath}`);
    for (const expected of pkg.licenseFiles) {
      const bytes = await readCandidate(`${packagePath}/${expected.path}`);
      check(bytes.length > 0 && (licenseSignalPattern.test(bytes.toString('utf8')) || licenseHeadingPattern.test(bytes.toString('utf8'))), `许可正文结构不完整：${packagePath}/${expected.path}`);
    }
  }
  for (const source of admission.sources) {
    const pkg = admission.closure.packages.find(pkg => pkg.name === source.package && pkg.version === source.version);
    check(pkg, `证据源未属于闭包：${source.id}`);
    check(source.packagePath === pkg.path, `证据源包路径不一致：${source.id}`);
    const expectedPath = `research/protocol/source-artifacts/${source.package}@${source.version}/${source.path}`;
    check(source.artifactPath === expectedPath, `证据源制品路径不一致：${source.id}`);
    const target = inside(projectRoot, source.artifactPath);
    await ensureNoSymlinks(projectRoot, target);
    const bytes = await fs.readFile(target);
    check(bytes.length > 0, `证据源制品为空：${source.id}`);
    if (source.format === 'json') JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  }
  return { admission, lockBytes, summaryBytes, admissionBytes, packages: admission.closure.packages };
}

async function verifyArchiveIndex(index, { refreshIndex = false } = {}) {
  check(index.schemaVersion === 1 && index.packageCount === 76, '归档索引格式或包数量不一致');
  for (const record of index.files) {
    if (refreshIndex && record.path === 'archive-licenses.mjs' && record.source.kind === 'archive-script') continue;
    const target = inside(archiveRoot, record.path);
    await ensureNoSymlinks(archiveRoot, target);
    const bytes = await fs.readFile(target);
    check(bytes.length === record.bytes, `归档长度不一致：${record.path}`);
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    check(text.length > 0, `归档内容为空：${record.path}`);
    if (record.path.endsWith('.json')) JSON.parse(text);
  }
  const records = new Map(index.files.map(record => [record.path, record]));
  check(records.size === index.files.length, '归档索引有重复路径');
  for (const pkg of index.packages) {
    for (const material of pkg.materials) check(records.has(material.path), `包引用缺少归档文件：${material.path}`);
    check(pkg.status === 'unresolved' ? pkg.unresolved.length > 0 : pkg.unresolved.length === 0, `包状态与缺口不一致：${pkg.name}`);
  }
  if (index.archiveScript && !refreshIndex) {
    const current = await fs.readFile(fileURLToPath(import.meta.url));
    check(current.length === index.archiveScript.bytes && index.archiveScript.path === 'archive-licenses.mjs', '归档脚本结构与索引不一致');
  }
}

async function packageFiles(packagePath) {
  const base = inside(candidateRoot, packagePath);
  await ensureNoSymlinks(candidateRoot, base);
  const files = [];
  async function walk(directory) {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const target = path.join(directory, entry.name);
      check(!entry.isSymbolicLink(), `包包含符号链接：${target}`);
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules') await walk(target);
      } else if (entry.isFile()) files.push(relativePath(base, target));
    }
  }
  await walk(base);
  return files.sort();
}

async function archivePackageMaterials(pkg) {
  const materials = [];
  const declarations = new Map();
  const allFiles = await packageFiles(pkg.path);
  const id = packageId(pkg);
  const source = file => ({ kind: 'published-package', packagePath: pkg.path, file });
  const manifestBytes = await readCandidate(`${pkg.path}/package.json`);
  materials.push(await archive(`packages/${id}/package.json`, manifestBytes, source('package.json')));
  let examinedTextFiles = 0;
  for (const file of allFiles) {
    if (!noticeNamePattern.test(path.basename(file)) && !sourceTextPattern.test(file)) continue;
    const bytes = await readCandidate(`${pkg.path}/${file}`);
    if (noticeNamePattern.test(path.basename(file))) {
      materials.push(await archive(`packages/${id}/published/${file}`, bytes, source(file)));
      continue;
    }
    examinedTextFiles++;
    const text = bytes.toString('latin1');
    if (!licenseSignalPattern.test(text) && !licenseHeadingPattern.test(text)) continue;
    if (/\.(?:md|txt)$/i.test(file)) {
      materials.push(await archive(`packages/${id}/published/${file}`, bytes, source(file)));
      continue;
    }
    const commentPattern = /\/\*[\s\S]*?\*\/|(?:^[ \t]*\/\/[^\r\n]*(?:\r?\n|$))+/gm;
    const ranges = [];
    for (const match of text.matchAll(commentPattern)) {
      if (!licenseSignalPattern.test(match[0])) continue;
      const block = bytes.subarray(match.index, match.index + match[0].length);
      const declarationKey = block.toString('latin1');
      const occurrence = {
        file, sourceBytes: bytes.length,
        byteStart: match.index, byteEndExclusive: match.index + block.length,
        lineStart: text.slice(0, match.index).split('\n').length,
        lineEnd: text.slice(0, match.index + block.length).split('\n').length
      };
      let declaration = declarations.get(declarationKey);
      if (!declaration) {
        const semanticName = `${file.replace(/[^A-Za-z0-9._-]+/g, '_')}--bytes-${match.index}-${match.index + block.length}.txt`;
        const record = await archive(`packages/${id}/source-declarations/${semanticName}`, block, {
          kind: 'published-source-comment', packagePath: pkg.path,
          extraction: '原始字节区间，不转换换行或注释内容'
        });
        declaration = { record, occurrences: [] };
        declarations.set(declarationKey, declaration);
      }
      declaration.occurrences.push(occurrence);
      ranges.push([match.index, match.index + block.length]);
    }
    const outsideComments = ranges.reduceRight((value, [start, end]) => value.slice(0, start) + ' '.repeat(end - start) + value.slice(end), text);
    if (licenseSignalPattern.test(outsideComments)) materials.push(await archive(`packages/${id}/published/${file}`, bytes, source(file)));
  }
  for (const { record } of declarations.values()) materials.push(record);
  const sourceDeclarations = [...declarations.values()].map(item => ({ path: item.record.path, occurrences: item.occurrences }));
  return { materials, sourceDeclarations, examinedFiles: allFiles.length, examinedTextFiles };
}

async function treeFor(id, repository, commit) {
  const url = `https://api.github.com/repos/${repository}/git/trees/${commit}?recursive=1`;
  const record = await fetchArchive(`sources/upstream/${id}/tree.json`, url, {
    kind: 'fixed-repository-tree', repository: `https://github.com/${repository}`, commit
  }, bytes => {
    const tree = JSON.parse(bytes);
    check(tree.truncated === false && Array.isArray(tree.tree), `固定仓库树不完整：${repository}@${commit}`);
  });
  return { record, tree: await readArchiveJson(record) };
}

async function upstreamFile(id, repository, commit, entry) {
  const url = `https://raw.githubusercontent.com/${repository}/${commit}/${entry.path}`;
  return fetchArchive(`sources/upstream/${id}/files/${entry.path}`, url, {
    kind: 'fixed-repository-file', repository: `https://github.com/${repository}`, commit, file: entry.path, gitBlobSha1: entry.sha
  }, bytes => check(gitBlobSha(bytes) === entry.sha, `固定来源 Git blob 摘要不一致：${url}`));
}

async function archiveFixedGapSources(pkg) {
  const id = packageId(pkg);
  const [repository, commit] = pinnedRepositories[pkg.name];
  const registryUrl = `https://registry.npmjs.org/${encodeURIComponent(pkg.name)}/${pkg.version}`;
  const registry = await fetchArchive(`sources/registry/${id}.json`, registryUrl, { kind: 'fixed-npm-version-metadata' }, bytes => {
    const metadata = JSON.parse(bytes);
    check(metadata.schemaVersion === 1 && metadata.package?.name === pkg.name && metadata.package?.version === pkg.version, `固定 npm 元数据版本不一致：${id}`);
    check(metadata.package.license === pkg.declaredLicense, `固定 npm 元数据许可不一致：${id}`);
    check(metadata.distribution?.lockPath === pkg.path && metadata.distribution?.tarball === pkg.resolved, `固定 npm 元数据锁定路径不一致：${id}`);
    const slug = metadata.repository?.url?.match(/github.com[/:]([^/]+\/[^/]+?)(?:\.git)?$/)?.[1];
    check(slug?.toLowerCase() === repository.toLowerCase(), `固定 npm 仓库不一致：${id}`);
    check(!JSON.stringify(metadata).includes(pkg.integrity), `固定 npm 可读记录不复制锁文件完整性值：${id}`);
  }, bytes => {
    const metadata = JSON.parse(bytes);
    if(metadata.schemaVersion===1)return Buffer.from(`${JSON.stringify(metadata,null,2)}\n`);
    check(metadata.name === pkg.name && metadata.version === pkg.version, `固定 npm 元数据版本不一致：${id}`);
    check(metadata.gitHead === commit, `固定 npm gitHead 不一致：${id}`);
    check(metadata.dist.integrity === pkg.integrity && metadata.dist.tarball === pkg.resolved, `固定 npm 元数据完整性不一致：${id}`);
    const repositoryRecord=typeof metadata.repository==='string'?{url:metadata.repository}:metadata.repository?.url?{type:metadata.repository.type??null,url:metadata.repository.url}:null;
    const normalized={
      schemaVersion:1,registryUrl,
      package:{name:metadata.name,version:metadata.version,license:metadata.license,publicEntry:metadata.main??null,typeEntry:metadata.types??metadata.typings??null},
      distribution:{lockPath:pkg.path,tarball:metadata.dist.tarball,fileCount:metadata.dist.fileCount??null,unpackedSize:metadata.dist.unpackedSize??null},
      repository:repositoryRecord,dependencies:metadata.dependencies??{},peerDependencies:metadata.peerDependencies??{}
    };
    return Buffer.from(`${JSON.stringify(normalized,null,2)}\n`);
  });
  const { record: treeRecord, tree } = await treeFor(id, repository, commit);
  const namedNotices = tree.tree.filter(entry => entry.type === 'blob' && noticeNamePattern.test(path.basename(entry.path)));
  const selected = tree.tree.filter(entry => entry.type === 'blob' && (
    noticeNamePattern.test(path.basename(entry.path)) || entry.path === 'package.json' || /^readme(?:\.|$)/i.test(entry.path) || entry.path === '.gitmodules'
  ));
  const materials = [];
  for (const entry of selected) materials.push(await upstreamFile(id, repository, commit, entry));
  const scan = [];
  if (!['minecraft-data', 'node-rsa', 'railroad-diagrams'].includes(pkg.name)) {
    const candidates = tree.tree.filter(entry => entry.type === 'blob' && sourceTextPattern.test(entry.path) && !selected.includes(entry));
    const scanPath = `sources/upstream/${id}/source-scan.json`;
    const cachedScanBytes = await fs.readFile(inside(archiveRoot, scanPath)).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (cachedScanBytes) {
      const cached = JSON.parse(cachedScanBytes);
      check(cached.length === candidates.length, `固定源码扫描文件数不一致：${id}`);
      const candidateMap = new Map(candidates.map(entry => [entry.path, entry]));
      check(new Set(cached.map(item => item.path)).size === candidates.length, `固定源码扫描路径重复：${id}`);
      for (const item of cached) {
        const entry = candidateMap.get(item.path);
        check(JSON.stringify(Object.keys(item).sort()) === JSON.stringify(['bytes', 'hasDataSource', 'hasLicenseDeclaration', 'path'].sort()), `固定源码扫描包含非结构字段：${id}/${item.path}`);
        check(entry?.size === item.bytes && typeof item.hasLicenseDeclaration === 'boolean' && typeof item.hasDataSource === 'boolean', `固定源码扫描结构不一致：${id}/${item.path}`);
        if (item.hasLicenseDeclaration || item.hasDataSource) {
          const record = await upstreamFile(id, repository, commit, entry);
          const archived = await fs.readFile(inside(archiveRoot, record.path));
          const text = archived.toString('utf8');
          check(record.bytes === item.bytes, `固定源码扫描长度不一致：${id}/${item.path}`);
          check((licenseSignalPattern.test(text) || licenseHeadingPattern.test(text)) === item.hasLicenseDeclaration, `固定源码许可分类不一致：${id}/${item.path}`);
          check(/unicode\.org\/Public|IdnaMappingTable|wiki\.vg|minecraft\.wiki|gamepedia\.com/i.test(text) === item.hasDataSource, `固定源码数据来源分类不一致：${id}/${item.path}`);
          materials.push(record);
        }
        scan.push(item);
      }
    } else for (let start = 0; start < candidates.length; start += 6) {
      const results = await Promise.allSettled(candidates.slice(start, start + 6).map(async entry => {
        const url = `https://raw.githubusercontent.com/${repository}/${commit}/${entry.path}`;
        const response = await fetch(url, { headers: { 'User-Agent': 'CraftBody-fixed-license-archive' }, signal: AbortSignal.timeout(30000) });
        check(response.ok, `固定源码读取失败：${response.status} ${url}`);
        const bytes = Buffer.from(await response.arrayBuffer());
        check(gitBlobSha(bytes) === entry.sha, `固定源码 Git blob 摘要不一致：${url}`);
        const text = bytes.toString('utf8');
        const hasLicenseDeclaration = licenseSignalPattern.test(text) || licenseHeadingPattern.test(text);
        const hasDataSource = /unicode\.org\/Public|IdnaMappingTable|wiki\.vg|minecraft\.wiki|gamepedia\.com/i.test(text);
        if (hasLicenseDeclaration || hasDataSource) materials.push(await archive(`sources/upstream/${id}/files/${entry.path}`, bytes, {
          kind: 'fixed-repository-file', repository: `https://github.com/${repository}`, commit, file: entry.path, gitBlobSha1: entry.sha, url
        }));
        return { path: entry.path, bytes: bytes.length, hasLicenseDeclaration, hasDataSource };
      }));
      for (const result of results) {
        if (result.status === 'rejected') throw result.reason;
        scan.push(result.value);
      }
    }
    scan.sort((a, b) => a.path.localeCompare(b.path, 'en'));
    materials.push(await archiveJson(scanPath, scan, {
      kind: 'fixed-repository-text-scan', repository: `https://github.com/${repository}`, commit,
      extensions: sourceTextPattern.source, excludes: '单独归档的命名声明、根 package.json、根 README'
    }));
  }
  materials.sort((a, b) => a.path.localeCompare(b.path, 'en'));
  return { registry, treeRecord, repository: `https://github.com/${repository}`, commit, namedNoticePaths: namedNotices.map(entry => entry.path), materials };
}

async function archiveUnicodeMapping(pkg) {
  const tableUrl = 'https://www.unicode.org/Public/idna/8.0.0/IdnaMappingTable.txt';
  const table = await fetchArchive('sources/unicode/IdnaMappingTable-8.0.0.txt', tableUrl, {
    kind: 'fixed-unicode-data', version: '8.0.0'
  }, bytes => check(bytes.toString('utf8').startsWith('# IdnaMappingTable-8.0.0.txt'), 'Unicode 固定数据版本不一致'));
  const text = await fs.readFile(inside(archiveRoot, table.path), 'utf8');
  const rows = [];
  for (let line of text.split('\n')) {
    line = line.split('#')[0];
    const cells = line.split(';').map(cell => cell.trim());
    if (cells.length === 1) continue;
    const range = cells[0].split('..');
    cells[0] = [parseInt(range[0], 16), parseInt(range[1] || range[0], 16)];
    if (cells[2] !== undefined) {
      let replacement = cells[2].split(' ');
      if (replacement[0] === '') replacement = [];
      cells[2] = replacement.map(value => parseInt(value, 16));
    }
    rows.push(cells);
  }
  const original = await readCandidate(`${pkg.path}/lib/mappingTable.json`);
  const reconstructed = Buffer.from(JSON.stringify(rows));
  check(rows.length === 8179 && original.equals(reconstructed), '发布 Unicode 映射表与固定来源转换字节不一致');
  const terms = await fetchArchive('sources/unicode/terms-of-use.html', 'https://www.unicode.org/terms_of_use.html', {
    kind: 'official-data-license-applicability', dataSourceVersion: '8.0.0'
  }, bytes => {
    const html = bytes.toString('utf8');
    check(html.includes('unicode.org/Public/') && html.includes('Unicode License v3') && html.includes('unless otherwise indicated'), 'Unicode 数据许可适用说明缺少必要内容');
  });
  const license = await fetchArchive('sources/unicode/Unicode-License-v3.txt', 'https://www.unicode.org/license.txt', {
    kind: 'official-data-license-text', license: 'Unicode-3.0'
  }, bytes => {
    const text = bytes.toString('utf8');
    check(text.startsWith('UNICODE LICENSE V3') && text.includes('COPYRIGHT AND PERMISSION NOTICE') && text.includes('associated Documentation') && text.includes('prior written'), 'Unicode v3 许可全文不完整');
  });
  const comparison = await archiveJson('sources/unicode/tr46-0.0.3-mapping-comparison.json', {
    package: pkg.name, version: pkg.version, sourceVersion: '8.0.0', source: table,
    conversionSource: 'sources/upstream/tr46@0.0.3/files/scripts/generateMappingTable.js',
    sourceCopyright: 'Copyright (c) 1991-2015 Unicode, Inc.',
    publishedPath: `${pkg.path}/lib/mappingTable.json`, publishedBytes: original.length,
    reconstructedBytes: reconstructed.length, rowCount: rows.length, byteComparison: 'identical',
    licenseApplicability: { path: terms.path, licensePath: license.path, license: 'Unicode-3.0' }
  }, { kind: 'fixed-data-byte-comparison' });
  return { version: '8.0.0', comparison, materials: [table, terms, license, comparison] };
}

async function extractReadmeSection(pkg, startLine, endLine, outputName) {
  const original = await readCandidate(`${pkg.path}/README.md`);
  const text = original.toString('latin1');
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  const byteStart = starts[startLine - 1];
  const byteEndExclusive = starts[endLine] ?? original.length;
  check(byteStart !== undefined, `README 行范围无效：${pkg.name}`);
  return archive(`packages/${packageId(pkg)}/embedded/${outputName}`, original.subarray(byteStart, byteEndExclusive), {
    kind: 'published-readme-section', packagePath: pkg.path, file: 'README.md',
    sourceBytes: original.length, lineStart: startLine, lineEnd: endLine, byteStart, byteEndExclusive
  });
}

async function main() {
  const inputs = await verifyInputs();
  const refreshIndex = process.argv.includes('--refresh-index');
  const indexPath = inside(archiveRoot, 'index.json');
  const previousIndex = await fs.readFile(indexPath, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (previousIndex) await verifyArchiveIndex(JSON.parse(previousIndex), { refreshIndex });
  if (process.argv.includes('--verify')) {
    check(previousIndex, '尚未生成归档索引');
    const index = JSON.parse(previousIndex);
    check(index.inputs.lockfilePath === 'inputs/package-lock.json', '归档锁文件输入路径不一致');
    check(index.inputs.installedPackageSummariesPath === 'inputs/installed-package-summaries.json', '归档包摘要输入路径不一致');
    check(index.inputs.admissionSnapshotPath === 'inputs/protocol-admission.json', '归档准入输入路径不一致');
    process.stdout.write(`${JSON.stringify({ status: 'verified', packageCount: index.packageCount, fileCount: index.files.length, unresolvedPackages: index.summary.unresolvedPackages })}\n`);
    return;
  }
  await archive('inputs/package-lock.json', inputs.lockBytes, { kind: 'candidate-input', path: 'package-lock.json' });
  await archive('inputs/installed-package-summaries.json', inputs.summaryBytes, { kind: 'candidate-input', path: 'evidence/installed-package-summaries.json' });
  await archive('inputs/protocol-admission.json', inputs.admissionBytes, { kind: 'admission-input', path: relativePath(candidateRoot, admissionPath) });
  const scriptBytes = await fs.readFile(fileURLToPath(import.meta.url));
  const archiveScript = await archive('archive-licenses.mjs', scriptBytes, { kind: 'archive-script' });
  const cc0 = await fetchArchive('sources/legal-code/cc0-1.0.txt', 'https://creativecommons.org/publicdomain/zero/1.0/legalcode.txt', {
    kind: 'official-license-text', license: 'CC0-1.0'
  }, bytes => {
    const text = bytes.toString('utf8');
    check(text.includes('CC0 1.0 Universal') && text.includes('Waiver') && text.includes('Public License Fallback') && text.includes('Limitations and Disclaimers') && text.includes('Affirmer understands and acknowledges'), 'CC0 全文缺少必要段落');
  });
  const mitReference = await fetchArchive('sources/legal-code/SPDX-MIT.json', `https://raw.githubusercontent.com/spdx/license-list-data/${spdxCommit}/json/details/MIT.json`, {
    kind: 'fixed-standard-license-reference', repository: 'https://github.com/spdx/license-list-data', commit: spdxCommit, license: 'MIT'
  }, bytes => {
    const reference = JSON.parse(bytes);
    check(reference.licenseId === 'MIT' && reference.licenseText.includes('Permission is hereby granted') && reference.licenseText.includes('USE OR OTHER DEALINGS IN THE SOFTWARE'), 'SPDX MIT 全文不完整');
  });
  const mitJson = await readArchiveJson(mitReference);
  const mitTerms = await archive('sources/legal-code/MIT-permission-terms.txt', Buffer.from(mitJson.licenseText.slice(mitJson.licenseText.indexOf('Permission is hereby granted'))), {
    kind: 'standard-license-permission-terms', license: 'MIT', sourcePath: mitReference.path,
    extraction: '仅提取完整许可、保留条件和免责责任正文；SPDX 模板占位符保留在原始参考文件，不作为包版权声明。'
  });
  const supplementalMaterials = [];
  for (const source of supplementalNoticeSources) {
    const bytes = await fs.readFile(inside(archiveRoot, source.path));
    supplementalMaterials.push({ ...(await archive(source.path, bytes, { kind: 'fixed-java-research-notice', component: source.component, version: source.version ?? null, license: source.license })),
      component: source.component, version: source.version ?? null, license: source.license });
  }
  const packages = [];
  for (const pkg of inputs.packages) {
    const archived = await archivePackageMaterials(pkg);
    const result = {
      path: pkg.path, name: pkg.name, version: pkg.version,
      declaredLicense: pkg.declaredLicense, status: pkg.licenseFiles.length ? 'archived' : 'unresolved',
      rootLicenseFiles: pkg.licenseFiles, ...archived, unresolved: []
    };
    const manifest = JSON.parse(await readCandidate(`${pkg.path}/package.json`));
    result.publishedMetadata = { license: manifest.license, author: manifest.author ?? null, contributors: manifest.contributors ?? null };
    if (pkg.licenseFiles.length) {
      const rootTexts = await Promise.all(pkg.licenseFiles.map(file => readCandidate(`${pkg.path}/${file.path}`)));
      if (rootTexts.some(bytes => /CC0|creativecommons\.org\/publicdomain\/zero\/1\.0/.test(bytes.toString('utf8')))) result.materials.push(cc0);
    } else {
      if (pkg.declaredLicense === 'MIT') {
        result.materials.push(mitReference, mitTerms);
        result.standardLicense = { license: 'MIT', referencePath: mitReference.path, permissionTermsPath: mitTerms.path };
      }
      result.fixedSource = await archiveFixedGapSources(pkg);
      result.materials.push(result.fixedSource.registry, result.fixedSource.treeRecord, ...result.fixedSource.materials);
      const readmeFile = (await packageFiles(pkg.path)).find(file => /^readme(?:\.|$)/i.test(file));
      if (readmeFile && !result.materials.some(item => item.source?.kind === 'published-package' && item.source.file === readmeFile)) {
        result.materials.push(await archive(`packages/${packageId(pkg)}/published/${readmeFile}`, await readCandidate(`${pkg.path}/${readmeFile}`), {
          kind: 'published-package', packagePath: pkg.path, file: readmeFile
        }));
      }
      if (pkg.name === 'node-rsa') {
        const mit = await extractReadmeSection(pkg, 313, 321, 'rzcoder-MIT.txt');
        const tomWu = await extractReadmeSection(pkg, 323, 351, 'Tom-Wu.txt');
        const mitText = await fs.readFile(inside(archiveRoot, mit.path), 'utf8');
        const tomWuText = await fs.readFile(inside(archiveRoot, tomWu.path), 'utf8');
        check(mitText.includes('Copyright (c) 2014') && mitText.includes('NONINFRINGEMENT') && mitText.includes('USE OR OTHER DEALINGS IN THE SOFTWARE'), 'node-rsa MIT 提取不完整');
        check(tomWuText.includes('Copyright (c) 2003-2005') && tomWuText.includes('All redistributions must retain an intact copy') && tomWuText.includes('and disclaimer.'), 'node-rsa Tom Wu 许可提取不完整');
        result.materials.push(mit, tomWu);
        result.status = 'archived';
        result.licenseBasis = '发布 README 中的 rzcoder MIT 和 Tom Wu 完整许可；源码中的 2003–2005、2005–2009 版权声明一并归档。';
      } else if (pkg.name === 'railroad-diagrams') {
        result.materials.push(await extractReadmeSection(pkg, 79, 86, 'CC0-declaration.txt'), cc0);
        result.status = 'archived';
        result.licenseBasis = '发布 README 与源码的 CC0 声明、官方 CC0 1.0 全文。';
      } else if (pkg.name === 'minecraft-data') {
        const wrapperTree = await readArchiveJson(result.fixedSource.treeRecord);
        const gitlink = wrapperTree.tree.find(entry => entry.path === 'minecraft-data');
        check(gitlink?.mode === '160000' && gitlink.sha === dataSubmodule.commit, '数据子模块固定 Gitlink 不一致');
        const id = `${packageId(pkg)}__data-submodule`;
        const { record: treeRecord, tree } = await treeFor(id, dataSubmodule.repository, dataSubmodule.commit);
        const noticeEntries = tree.tree.filter(entry => entry.type === 'blob' && noticeNamePattern.test(path.basename(entry.path)));
        const selected = tree.tree.filter(entry => entry.type === 'blob' && (noticeNamePattern.test(path.basename(entry.path)) || entry.path === 'README.md'));
        const materials = [];
        for (const entry of selected) {
          const record = await upstreamFile(id, dataSubmodule.repository, dataSubmodule.commit, entry);
          if (entry.path === 'README.md') {
            const published = await readCandidate(`${pkg.path}/minecraft-data/README.md`);
            check(published.equals(await fs.readFile(inside(archiveRoot, record.path))), '数据子模块 README 与发布包内容不一致');
          }
          materials.push(record);
        }
        result.dataSubmodule = {
          repository: `https://github.com/${dataSubmodule.repository}`, commit: dataSubmodule.commit,
          wrapperGitlink: { path: gitlink.path, mode: gitlink.mode, sha: gitlink.sha },
          treeRecord, namedNoticePaths: noticeEntries.map(entry => entry.path), materials,
          declaredLicense: 'MIT', standardLicense: result.standardLicense,
          dataSourceDeclaration: { file: 'README.md', extractionSections: [88, 125], licenseSection: [145, 150] }
        };
        result.materials.push(treeRecord, ...materials);
        result.status = 'archived';
        result.licenseBasis = '包装层发布 package.json 和数据子模块固定 README 的现行许可均为 MIT，对应 SPDX 标准正文已关联；完整 README 中已有来源通知和条件性将来许可说明按原文保留。';
        result.copyrightNoticeEvidence = { wrapper: '固定发布包与固定仓库未提供独立版权通知', dataSubmodule: '固定 README 未提供独立版权通知' };
        result.sourceNotice = {
          path: `packages/${packageId(pkg)}/published/minecraft-data/README.md`,
          currentLicense: { license: 'MIT', line: 147 },
          sourceDeclaration: { line: 149, scope: '部分数据来源于 wiki.vg 和 minecraft.gamepedia.com，原文已保留。' },
          futureLicenseChange: { line: 150, status: 'conditional-future-statement', text: 'If required by one of the sources the license might change to something more appropriate.' },
          extraEffectiveLicenseRequirement: '固定 README 和选定数据未声明另行生效的许可或署名条款。'
        };
      } else {
        result.status = 'archived';
        result.licenseBasis = '固定发布 package.json 明确声明 MIT；对应标准许可正文、发布作者字段及固定文件提供的通知均已归档。';
        result.copyrightNoticeEvidence = '固定发布包与固定仓库未提供独立包版权通知；作者字段保留原值。';
        if (pkg.name === 'tr46') {
          result.unicodeMapping = await archiveUnicodeMapping(pkg);
          result.materials.push(...result.unicodeMapping.materials);
        }
      }
    }
    result.materials = [...new Map(result.materials.map(record => [record.path, record])).values()].sort((a, b) => a.path.localeCompare(b.path, 'en'));
    packages.push(result);
  }
  const index = {
    schemaVersion: 1,
    archiveScript,
    status: packages.some(pkg => pkg.status === 'unresolved') ? 'unresolved' : 'archived',
    inputs: {
      lockfilePath: 'inputs/package-lock.json', installedPackageSummariesPath: 'inputs/installed-package-summaries.json',
      admissionSnapshotPath: 'inputs/protocol-admission.json', currentAdmissionVerifiedFields: ['closure', 'upstreamData', 'sources:id/package/version/path/packagePath/artifactPath/format'],
      lockfileVersion: 3, directDependencies: inputs.admission.closure.directDependencies
    },
    packageCount: packages.length,
    summary: {
      rootLicensePackages: packages.filter(pkg => pkg.rootLicenseFiles.length).length,
      resolvedEmbeddedPackages: packages.filter(pkg => ['node-rsa', 'railroad-diagrams'].includes(pkg.name)).map(pkg => `${pkg.name}@${pkg.version}`),
      declaredLicensePackages: packages.filter(pkg => pkg.standardLicense).map(pkg => `${pkg.name}@${pkg.version}`),
      archivedPackages: packages.filter(pkg => pkg.status === 'archived').length,
      unresolvedPackages: packages.filter(pkg => pkg.status === 'unresolved').map(pkg => `${pkg.name}@${pkg.version}`)
    },
    statusMeaning: {
      archived: '许可材料已归档：完整根许可、嵌入许可或已声明 SPDX 表达式对应的标准正文，并保留检出的原有版权和第三方通知。',
      unresolved: '仍有列明的第三方数据来源、适用许可或必要通知缺口。'
    },
    scanScope: {
      publishedPackages: '76 个锁定包；递归扫描命名许可材料及文本声明，每包排除嵌套 node_modules 后按闭包独立处理。',
      supplementalSourceComments: '保留含许可或版权标记的完整注释原始字节，并记录所有来源文件、字节区间与行区间。',
      gapRepositories: '固定 npm 版本对应的公开仓库递归树、根元数据和 README；七个无嵌入许可的代码包另扫描固定仓库文本文件。',
      minecraftData: '包装仓库与 Gitlink 固定数据子模块各自归档；保留数据子模块 README 的提取器、来源和许可段落。'
    },
    supplementalMaterials,
    packages,
    files: [...archivedFiles.values()].sort((a, b) => a.path.localeCompare(b.path, 'en'))
  };
  const indexBytes = Buffer.from(`${JSON.stringify(index, null, 2)}\n`);
  if (previousIndex && !Buffer.from(previousIndex).equals(indexBytes)) {
    check(refreshIndex, '生成索引已变化；需 --refresh-index 刷新');
    await ensureNoSymlinks(archiveRoot, indexPath);
    check((await fs.readFile(indexPath, 'utf8')) === previousIndex, '索引在刷新前被外部修改');
    await fs.writeFile(indexPath, indexBytes);
  } else await archive('index.json', indexBytes, { kind: 'archive-index' });
  await verifyArchiveIndex(index);
  process.stdout.write(`${JSON.stringify({ status: index.status, packageCount: index.packageCount, fileCount: index.files.length, archivedPackages: index.summary.archivedPackages, unresolvedPackages: index.summary.unresolvedPackages })}\n`);
}

main().catch(error => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
