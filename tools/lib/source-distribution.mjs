import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { isLocalArtifact } from './delivery-content-checks.mjs';
import { assertPublicItemContent, assertPublicItemPath } from './local-item-materials.mjs';

const manifestName = 'SOURCE-MANIFEST.json';
const maxArchiveBytes = 268435456;
const sourceDirectories = new Set(['.github', 'bin', 'config', 'docs', 'research', 'src', 'tests', 'tools', 'web']);
const sourceRootFiles = new Set([
  '.editorconfig', '.gitattributes', '.gitignore', '.nvmrc', 'AGENTS.md', 'CHANGELOG.md', 'CONTRIBUTING.md',
  'LICENSE', 'LICENSE-NOTICE.md', 'NOTICE', 'README.md', 'README.en-US.md', 'SECURITY.md',
  'compatibility.json', 'package.json', 'package-lock.json', 'project.json', 'tsconfig.json'
]);
const requiredFiles = ['LICENSE', 'LICENSE-NOTICE.md', 'NOTICE', 'README.md', 'package.json', 'package-lock.json',
  'project.json', 'compatibility.json', 'bin/craftbody.js', 'src/contracts/player-tool-catalog.json'];
const localDirectories = new Set(['cache', '.cache', '.agents', '.codex', '.aws', '.kimi', '.playwright-cli']);

/** @param {string} message @returns {never} */
function fail(message) { throw new Error(message); }
/** @param {Buffer|string} value */
function digest(value) { return createHash('sha256').update(value).digest('hex'); }
/** 完整 USTAR 总量包含每项文件头、512字节对齐和两个结束块。
 * @param {number[]} lengths */
export function sourceTarByteLength(lengths) {
  if (lengths.length > 4097) fail('源码归档条目超过发行上限。');
  let total = 1024;
  for (const length of lengths) {
    if (!Number.isSafeInteger(length) || length < 0) fail('源码归档文件长度无效。');
    total += 512 + Math.ceil(length / 512) * 512;
    if (total > maxArchiveBytes) fail('源码归档连同清单和文件头超过发行上限。');
  }
  return total;
}
/** @param {unknown} value @returns {asserts value is string} */
function sourcePath(value) {
  if (typeof value !== 'string' || !value || isAbsolute(value) || /[\\:\0]/.test(value) ||
      value.split('/').some(part => !part || part === '.' || part === '..')) fail('源码路径必须是规范的相对路径。');
  assertPublicItemPath(value);
  const parts = value.split('/');
  if (parts.some(part => /[\x00-\x1f<>"|?*]|[. ]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) fail('源码路径不能包含跨平台保留名称。');
  if (isLocalArtifact(value) || parts.some(part => localDirectories.has(part)) || /\.(?:jar|class)$/i.test(value) ||
      value.startsWith('config/') && !/\.(?:example|schema|defaults)\.json$/.test(value)) fail('源码发行不能包含本地运行材料或外部游戏程序。');
  const [first, ...rest] = value.split('/');
  if (rest.length ? !sourceDirectories.has(first) : !sourceRootFiles.has(first)) fail('源码发行包含未声明的目录或根文件。');
}

/** @param {string} root @param {string} [directory] @returns {Promise<string[]>} */
async function sourceFiles(root, directory = root) {
  const result = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const absolute = join(directory, entry.name), path = relative(root, absolute).split(sep).join('/');
    if (path === manifestName || isLocalArtifact(path) || path.split('/').some(part => localDirectories.has(part))) continue;
    if (path.startsWith('config/') && !/\.(?:example|schema|defaults)\.json$/.test(path)) continue;
    if (entry.isSymbolicLink()) fail('源码发行不能包含符号链接。');
    if (entry.isDirectory()) {
      if (directory === root && !sourceDirectories.has(entry.name)) fail('源码发行包含未声明的根目录。');
      result.push(...await sourceFiles(root, absolute));
    } else {
      if (!entry.isFile()) fail('源码发行只能包含普通文件。');
      sourcePath(path); result.push(absolute);
    }
  }
  return result;
}

/** @param {unknown} value @param {string[]} fields */
function exactFields(value, fields) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== fields.length || fields.some(field => !Object.hasOwn(value, field))) fail('源码清单字段无效。');
}

/** @param {string} root */
async function snapshot(root) {
  const files = (await sourceFiles(root)).map(path => ({ path: relative(root, path).split(sep).join('/'), absolute: path }))
    .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  if (files.length > 4096) fail('源码文件数量超过发行上限。');
  const names = new Set(files.map(file => file.path));
  for (const name of requiredFiles) if (!names.has(name)) fail('源码发行缺少必要文件：' + name);
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  if (pkg.name !== 'craftbody' || typeof pkg.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(pkg.version)) fail('源码包名称或版本无效。');
  let total = 0;
  const entries = [];
  for (const file of files) {
    sourcePath(file.path);
    const before = await lstat(file.absolute, { bigint: true });
    if (!before.isFile() || before.isSymbolicLink()) fail('源码必须是普通文件。');
    const content = await readFile(file.absolute);
    const after = await lstat(file.absolute, { bigint: true });
    if (before.ino !== after.ino || before.size !== after.size || before.mtimeNs !== after.mtimeNs || BigInt(content.length) !== after.size) fail('生成清单期间源码发生变化。');
    total += content.length;
    if (total > maxArchiveBytes) fail('源码内容超过发行上限。');
    const sha256 = digest(content);
    assertPublicItemContent(file.path, content, sha256);
    entries.push({ path: file.path, bytes: content.length, sha256, mode: file.path === 'bin/craftbody.js' ? 0o755 : 0o644, content });
  }
  const descriptions = entries.map(({ content: _content, ...entry }) => entry);
  return {
    entries,
    manifest: { schemaVersion: 1, format: 'craftbody-source-v1', project: 'CraftBody', version: pkg.version,
      archivePrefix: 'craftbody-' + pkg.version, hashAlgorithm: 'sha256', sourceSha256: digest(JSON.stringify(descriptions)), files: descriptions }
  };
}

/** @param {Buffer} header @param {number} offset @param {number} length @param {number} value */
function octal(header, offset, length, value) {
  const text = value.toString(8);
  if (text.length >= length) fail('归档字段超过 USTAR 上限。');
  header.write(text.padStart(length - 1, '0') + '\0', offset, length, 'ascii');
}
/** @param {string} path @param {Buffer} content @param {number} mode */
function tarEntry(path, content, mode) {
  const header = Buffer.alloc(512);
  let name = path, prefix = '';
  if (Buffer.byteLength(name) > 100) {
    const at = [...path.matchAll(/\//g)].map(match => match.index).reverse().find(index =>
      Buffer.byteLength(path.slice(0, index)) <= 155 && Buffer.byteLength(path.slice(index + 1)) <= 100);
    if (at === undefined) fail('源码路径超过 USTAR 上限。');
    prefix = path.slice(0, at); name = path.slice(at + 1);
  }
  header.write(name, 0, 100, 'utf8');
  octal(header, 100, 8, mode); octal(header, 108, 8, 0); octal(header, 116, 8, 0);
  octal(header, 124, 12, content.length); octal(header, 136, 12, 0);
  header.fill(32, 148, 156); header[156] = 48;
  header.write('ustar\0', 257, 6, 'ascii'); header.write('00', 263, 2, 'ascii');
  header.write(prefix, 345, 155, 'utf8');
  let checksum = 0; for (const byte of header) checksum += byte;
  header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
  return [header, content, Buffer.alloc((512 - content.length % 512) % 512)];
}

/** @param {Buffer} header @param {number} offset @param {number} length */
function tarText(header, offset, length) {
  const field = header.subarray(offset, offset + length), zero = field.indexOf(0);
  return new TextDecoder('utf-8', { fatal: true }).decode(zero < 0 ? field : field.subarray(0, zero));
}
/** @param {Buffer} header @param {number} offset @param {number} length */
function tarNumber(header, offset, length) {
  const text = tarText(header, offset, length).trim();
  if (!/^[0-7]+$/.test(text)) fail('归档数字字段无效。');
  const value = Number.parseInt(text, 8);
  if (!Number.isSafeInteger(value)) fail('归档数字字段超过安全范围。');
  return value;
}
/** @param {Buffer} bytes */
function archiveEntries(bytes) {
  if (bytes.length < 18 || bytes[0] !== 31 || bytes[1] !== 139 || bytes[2] !== 8 || bytes[3] !== 0 ||
      bytes.readUInt32LE(4) !== 0 || bytes[9] !== 255) fail('源码归档 gzip 头无效。');
  const tar = gunzipSync(bytes, { maxOutputLength: maxArchiveBytes });
  const entries = new Map();
  let offset = 0;
  for (; offset + 512 <= tar.length; ) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every(byte => byte === 0)) break;
    let checksum = 0; for (let index = 0; index < 512; index++) checksum += index >= 148 && index < 156 ? 32 : header[index];
    if (checksum !== tarNumber(header, 148, 8) || tarText(header, 257, 6) !== 'ustar' ||
        tarText(header, 263, 2) !== '00' || header[156] !== 48 || tarText(header, 157, 100) ||
        tarNumber(header, 108, 8) || tarNumber(header, 116, 8) || tarNumber(header, 136, 12) ||
        tarText(header, 265, 32) || tarText(header, 297, 32)) fail('归档头或条目类型无效。');
    const prefix = tarText(header, 345, 155), name = tarText(header, 0, 100);
    const path = prefix ? prefix + '/' + name : name;
    if (!path || path.startsWith('/') || /[\\:\0]/.test(path) || path.split('/').some(part => !part || part === '.' || part === '..')) fail('归档条目路径无效。');
    const size = tarNumber(header, 124, 12), mode = tarNumber(header, 100, 8);
    if (entries.has(path) || entries.size >= 4097 || ![0o644, 0o755].includes(mode)) fail('归档条目重复或权限无效。');
    offset += 512;
    const end = offset + size, padded = end + (512 - size % 512) % 512;
    if (padded > tar.length || !tar.subarray(end, padded).every(byte => byte === 0)) fail('归档条目内容不完整。');
    entries.set(path, { mode, content: tar.subarray(offset, end) }); offset = padded;
  }
  if (tar.length - offset < 1024 || !tar.subarray(offset).every(byte => byte === 0)) fail('归档结束标记无效。');
  return entries;
}

/** @param {string} archive @param {{sourceRoot?:string}} [options] */
export async function verifySourceArchive(archive, { sourceRoot } = {}) {
  const bytes = await readFile(archive);
  if (bytes.length > maxArchiveBytes) fail('归档文件超过发行上限。');
  const entries = archiveEntries(bytes);
  const manifests = [...entries.keys()].filter(path => path.endsWith('/' + manifestName));
  if (manifests.length !== 1) fail('源码归档必须包含唯一清单。');
  const manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(entries.get(manifests[0]).content));
  exactFields(manifest, ['schemaVersion', 'format', 'project', 'version', 'archivePrefix', 'hashAlgorithm', 'sourceSha256', 'files']);
  if (manifest.schemaVersion !== 1 || manifest.format !== 'craftbody-source-v1' || manifest.project !== 'CraftBody' ||
      !/^\d+\.\d+\.\d+$/.test(manifest.version) || manifest.archivePrefix !== 'craftbody-' + manifest.version ||
      manifests[0] !== manifest.archivePrefix + '/' + manifestName || manifest.hashAlgorithm !== 'sha256' || !Array.isArray(manifest.files)) fail('源码清单格式无效。');
  if (entries.size !== manifest.files.length + 1 || manifest.sourceSha256 !== digest(JSON.stringify(manifest.files))) fail('源码清单摘要或数量不同。');
  const names = new Set(); let previous = '';
  for (const entry of manifest.files) {
    exactFields(entry, ['path', 'bytes', 'sha256', 'mode']);
    sourcePath(entry.path);
    if (names.has(entry.path) || previous && entry.path <= previous || !Number.isSafeInteger(entry.bytes) || entry.bytes < 0 ||
        !/^[a-f0-9]{64}$/.test(entry.sha256) || entry.mode !== (entry.path === 'bin/craftbody.js' ? 0o755 : 0o644)) fail('源码清单条目无效。');
    names.add(entry.path); previous = entry.path;
    const actual = entries.get(manifest.archivePrefix + '/' + entry.path);
    if (!actual || actual.content.length !== entry.bytes || actual.mode !== entry.mode || digest(actual.content) !== entry.sha256) fail('源码归档内容与清单不同：' + entry.path);
    assertPublicItemContent(entry.path, actual.content, entry.sha256);
  }
  for (const name of requiredFiles) if (!names.has(name)) fail('源码清单缺少必要文件：' + name);
  const pkg = JSON.parse(entries.get(manifest.archivePrefix + '/package.json').content.toString('utf8'));
  if (pkg.name !== 'craftbody' || pkg.version !== manifest.version) fail('源码清单与包版本不同。');
  if (sourceRoot) {
    const current = await snapshot(resolve(sourceRoot));
    if (JSON.stringify(current.manifest) !== JSON.stringify(manifest)) fail('源码归档与当前候选不同。');
  }
  return { manifest, archiveSha256: digest(bytes), entries };
}

/** @param {string} directory */
async function actualDirectory(directory) {
  const stat = await lstat(directory), canonical = await realpath(directory);
  const key = (/** @type {string} */ value) => process.platform === 'win32' ? value.toLowerCase() : value;
  if (!stat.isDirectory() || stat.isSymbolicLink() || key(canonical) !== key(resolve(directory))) fail('发行输出目录不能通过链接跳转。');
}

/** 创建前逐级核对已有父目录，避免 recursive mkdir 先穿过链接写入其他目录。
 * @param {string} directory @param {boolean} [create] */
async function directoryChain(directory, create = false) {
  const target = resolve(directory), base = parse(target).root;
  let current = base;
  await actualDirectory(current);
  for (const segment of relative(base, target).split(sep).filter(Boolean)) {
    current = join(current, segment);
    try { await actualDirectory(current); }
    catch (error) {
      if (!create || /** @type {NodeJS.ErrnoException} */ (error).code !== 'ENOENT') throw error;
      try { await mkdir(current); }
      catch (creationError) { if (/** @type {NodeJS.ErrnoException} */ (creationError).code !== 'EEXIST') throw creationError; }
      await actualDirectory(current);
    }
  }
}

/** @param {string} sourceRoot @param {string} outputRoot */
export async function buildSourceArchive(sourceRoot, outputRoot) {
  const root = resolve(sourceRoot), output = resolve(outputRoot), location = relative(root, output).split(sep).join('/');
  if (!isAbsolute(location) && location !== '..' && !location.startsWith('../') && !isLocalArtifact(location)) fail('源码归档输出必须位于本地产物目录或源码之外。');
  const { entries, manifest } = await snapshot(root);
  const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
  const tarBytes = sourceTarByteLength([...entries.map(entry => entry.content.length), manifestBytes.length]);
  const parts = entries.flatMap(entry => tarEntry(manifest.archivePrefix + '/' + entry.path, entry.content, entry.mode));
  parts.push(...tarEntry(manifest.archivePrefix + '/' + manifestName, manifestBytes, 0o644), Buffer.alloc(1024));
  const archiveBytes = gzipSync(Buffer.concat(parts, tarBytes), { level: 9 });
  archiveBytes[9] = 255;
  if (archiveBytes.length > maxArchiveBytes) fail('压缩源码归档超过发行上限。');
  const directory = join(output, manifest.version + '-' + manifest.sourceSha256.slice(0, 12));
  await directoryChain(directory, true);
  const archive = join(directory, manifest.archivePrefix + '-source.tar.gz'), manifestPath = join(directory, 'source-manifest.json');
  /** @type {[string, Buffer][]} */ const outputs = [[archive, archiveBytes], [manifestPath, manifestBytes]];
  for (const [path, content] of outputs) {
    try { await writeFile(path, content, { flag: 'wx' }); }
    catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EEXIST') throw error;
      const stat = await lstat(path);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || !(await readFile(path)).equals(content)) throw error;
    }
  }
  const verified = await verifySourceArchive(archive, { sourceRoot: root });
  return { archive, manifestPath, sourceSha256: manifest.sourceSha256, archiveSha256: verified.archiveSha256, files: entries.length };
}

/** @param {string} archive @param {string} target @param {{sourceRoot?:string}} [options] */
export async function extractSourceArchive(archive, target, options = {}) {
  const { manifest, entries, archiveSha256 } = await verifySourceArchive(archive, options);
  const destination = resolve(target);
  await directoryChain(dirname(destination));
  await mkdir(destination, { recursive: false });
  for (const [path, entry] of entries) {
    const local = path.slice(manifest.archivePrefix.length + 1), file = join(destination, local);
    await directoryChain(dirname(file), true);
    const handle = await open(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), entry.mode);
    try { await handle.writeFile(entry.content); if (process.platform !== 'win32') await handle.chmod(entry.mode); }
    finally { await handle.close(); }
  }
  const extracted = await snapshot(destination);
  if (JSON.stringify(extracted.manifest) !== JSON.stringify(manifest)) fail('解包源码与已验证的归档不同。');
  return { directory: destination, sourceSha256: manifest.sourceSha256, archiveSha256, files: manifest.files.length };
}
