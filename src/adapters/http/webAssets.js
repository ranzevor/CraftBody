import { lstat, open, realpath, readdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
import { managementWebVendorModules } from '../../contracts/web-build.js';
/** @param {unknown} value */
function assetFileName(value) {
  return typeof value === 'string' && value.length <= 200 && /^(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+$/.test(value) &&
    !value.split('/').some(part => part === '.' || part === '..');
}
export class WebAssetIntegrityError extends Error {
  /** @param {string} message */
  constructor(message) { super(message); this.name = 'WebAssetIntegrityError'; this.code = 'assetSourceMismatch'; }
}
/** 由调用者提供已验证的来源锚点；清单自报值不能替代它。
 * @param {any} manifest @param {string} expected */
function verifySourceBinding(manifest, expected) {
  const fail = () => { throw new WebAssetIntegrityError('Web来源摘要、资源身份或访问闭包不匹配。'); };
  if (typeof expected !== 'string' || !/^[0-9a-f]{64}$/.test(expected) || manifest.sourceSha256 !== expected ||
      !Array.isArray(manifest.sources) || manifest.sources.length < 1 || manifest.sources.length > 256 ||
      !manifest.modules || typeof manifest.modules !== 'object' || Array.isArray(manifest.modules) ||
      manifest.toolchain?.node !== '22.15.0' || manifest.toolchain?.npm !== '10.9.2' || manifest.toolchain?.acorn !== '8.19.0') fail();
  /** @type {Map<string,{path:string,bytes:number,sha256:string}>} */ const known = new Map();
  const sources = manifest.sources.map((/** @type {any} */ entry) => {
    if (!entry || !assetFileName(entry.path) ||
        !Number.isSafeInteger(entry.bytes) || entry.bytes < 0 || entry.bytes > (managementWebVendorModules.includes(entry.path) ? 4194304 : 1048576) ||
        typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(entry.sha256) || known.has(entry.path)) fail();
    const value = { path: entry.path, bytes: entry.bytes, sha256: entry.sha256 }; known.set(entry.path, value); return value;
  });
  const modules = Object.fromEntries(Object.keys(manifest.modules).sort().map(name => {
    const edges = manifest.modules[name];
    if (!name.endsWith('.js') || !known.has(name) || !Array.isArray(edges) || edges.length > 256 ||
        edges.some((/** @type {unknown} */ edge) => typeof edge !== 'string' || !known.has(edge) || !edge.endsWith('.js')) ||
        new Set(edges).size !== edges.length) fail();
    return [name, [...edges].sort()];
  }));
  const routes = manifest.files.map((/** @type {any} */ entry) => {
    const source = known.get(entry?.file);
    const expectedType = typeof entry?.file !== 'string' ? null : entry.file.endsWith('.html') ? 'text/html; charset=utf-8' :
      entry.file.endsWith('.js') ? 'text/javascript; charset=utf-8' : entry.file.endsWith('.css') ? 'text/css; charset=utf-8' :
      entry.file.endsWith('.svg') ? 'image/svg+xml' : entry.file.endsWith('.txt') ? 'text/plain; charset=utf-8' : null;
    if (!source || source.bytes !== entry.bytes || source.sha256 !== entry.sha256 || expectedType === null || entry.type !== expectedType ||
        typeof entry.path !== 'string' || typeof entry.public !== 'boolean') fail();
    return { path: entry.path, file: entry.file, public: entry.public };
  });
  const digest = createHash('sha256').update(JSON.stringify({ schemaVersion: 1, sources, modules, routes, node: '22.15.0', npm: '10.9.2', acorn: '8.19.0' })).digest('hex');
  if (digest !== expected) fail();
}
/** @param {string} path @param {number} maxBytes */
async function boundedFile(path, maxBytes) {
  const canonical = await realpath(path);
  if ((process.platform === 'win32' ? canonical.toLowerCase() : canonical) !== (process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path))) throw new Error('Web资源路径不能经由链接重定向。');
  const named = await lstat(path);
  if (!named.isFile() || named.isSymbolicLink() || named.nlink !== 1 || named.size > maxBytes) throw new Error('Web资源文件类型或大小无效。');
  const file = await open(path, 'r');
  try {
    const before = await file.stat();
    if (before.ino !== named.ino || (before.dev !== named.dev && !(process.platform === 'win32' && named.dev === 0)) || before.size !== named.size || before.size > maxBytes) throw new Error('Web资源在读取前变化。');
    const bytes = Buffer.alloc(before.size + 1); let length = 0;
    while (length < bytes.length) { const part = await file.read(bytes, length, bytes.length - length, null); if (!part.bytesRead) break; length += part.bytesRead; }
    const after = await file.stat(), current = await lstat(path);
    if (length !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs ||
        after.dev !== before.dev || after.ino !== before.ino || current.ino !== before.ino ||
        (current.dev !== before.dev && !(process.platform === 'win32' && current.dev === 0)) || current.isSymbolicLink()) throw new Error('Web资源在读取时变化。');
    return bytes.subarray(0, length);
  } finally { await file.close(); }
}
/** @param {string} root @param {string} [prefix] @returns {Promise<string[]>} */
async function resourceFiles(root, prefix = '') {
  const files = [];
  if (prefix.split('/').length > 5) throw new Error('Web资源目录层级超过上限。');
  for (const entry of await readdir(join(root, prefix), { withFileTypes: true })) {
    if (entry.isSymbolicLink()) throw new Error('Web资源目录不能包含符号链接。');
    const name = prefix + entry.name;
    if (!assetFileName(name)) throw new Error('Web资源路径无效。');
    if (entry.isDirectory()) files.push(...await resourceFiles(root, name + '/'));
    else if (entry.isFile()) files.push(name);
    else throw new Error('Web资源必须为普通文件。');
    if (files.length > 129) throw new Error('Web资源数量超过上限。');
  }
  return files;
}
/** 只加载固定构建清单中的完整资源；不依赖开发工具、不遍历请求路径。
 * @param {string} directory @param {string} expectedSourceSha256 */
export async function loadWebAssets(directory, expectedSourceSha256) {
  const root = resolve(directory);
  const canonical = await realpath(root);
  if ((process.platform === 'win32' ? canonical.toLowerCase() : canonical) !== (process.platform === 'win32' ? root.toLowerCase() : root)) throw new Error('Web构建目录不能经由链接重定向。');
  const manifestBytes = await boundedFile(join(root, 'manifest.json'), 65536);
  const manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(manifestBytes));
  if (manifest?.schemaVersion !== 1 || manifest.kind !== 'managementWeb' || manifest.project !== 'CraftBody' ||
      manifest.gameVersion !== '1.21.1' || manifest.protocol !== 767 || manifest.dataVersion !== 3955 ||
      !/^[0-9a-f]{64}$/.test(manifest.sourceSha256) || expectedSourceSha256 !== undefined && manifest.sourceSha256 !== expectedSourceSha256 ||
      !Array.isArray(manifest.files) || manifest.files.length < 1 || manifest.files.length > 128) throw new Error('Web构建清单身份无效。');
  verifySourceBinding(manifest, expectedSourceSha256);
  /** @type {Map<string,Readonly<{bytes:Uint8Array,type:string,public:boolean}>>} */ const assets = new Map();
  const filenames = new Set(['manifest.json']); let totalBytes = 0;
  for (const entry of manifest.files) {
    if (!entry || typeof entry !== 'object' || !assetFileName(entry.file) || entry.file === 'manifest.json' ||
        !/^\/(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]*$/.test(entry.path) || entry.path.includes('..') ||
        assets.has(entry.path) || typeof entry.public !== 'boolean' || !Number.isSafeInteger(entry.bytes) || entry.bytes < 0 ||
        !['text/html; charset=utf-8', 'text/javascript; charset=utf-8', 'text/css; charset=utf-8', 'image/svg+xml', 'text/plain; charset=utf-8'].includes(entry.type) ||
        !/^[0-9a-f]{64}$/.test(entry.sha256)) throw new Error('Web资源清单条目无效。');
    const bytes = await boundedFile(join(root, entry.file), Math.min(8388608 - totalBytes, managementWebVendorModules.includes(entry.file) ? 4194304 : 1048576));
    if (bytes.length !== entry.bytes || createHash('sha256').update(bytes).digest('hex') !== entry.sha256) throw new Error('Web资源摘要不匹配。');
    totalBytes += bytes.length; filenames.add(entry.file);
    assets.set(entry.path, Object.freeze({ bytes, type: entry.type, public: entry.public }));
  }
  const present = await resourceFiles(root);
  if (present.length !== filenames.size || present.some(name => !filenames.has(name))) throw new Error('Web构建包含未登记文件。');
  if (!assets.get('/')?.public || assets.get('/app.html')?.public !== false) throw new Error('Web页面访问级别无效。');
  return Object.freeze({ sourceSha256: manifest.sourceSha256, manifestSha256: createHash('sha256').update(manifestBytes).digest('hex'), assets });
}
