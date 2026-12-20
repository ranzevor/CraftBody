import { readFile, writeFile, mkdir, readdir, lstat } from 'node:fs/promises';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { parse } from 'acorn';
import { checkWebHtml } from './web-html.mjs';
import { loadWebAssets } from '../src/adapters/http/webAssets.js';
import { managementWebSourceSha256, managementWebVendorModules } from '../src/contracts/web-build.js';
const root = fileURLToPath(new URL('../', import.meta.url));
const inputs = Object.freeze(['app.html', 'app.js', 'favicon.svg', 'index.html', 'login.js', 'shared.js', 'styles.css', 'three.module.d.ts', 'tsconfig.json', 'viewer-client.js', 'viewer-renderer.js', 'viewer.js']);
const viewerInputs = Object.freeze(['src/contracts/viewer.js', 'src/contracts/web-events.js', 'src/viewer/biomeColor.js', 'src/viewer/fluidSurface.js', 'src/viewer/legacyRandom.js', 'src/viewer/meshPool.js', 'src/viewer/meshWorker.js', 'src/viewer/modelSelection.js', 'src/viewer/sectionMesh.js', 'src/viewer/textureAnimation.js', 'src/viewer/viewerState.js']);
const routes = Object.freeze([
  { path: '/favicon.svg', file: 'favicon.svg', public: true },
  { path: '/', file: 'index.html', public: true }, { path: '/index.html', file: 'index.html', public: true },
  { path: '/app.html', file: 'app.html', public: false },
  { path: '/assets/login.js', file: 'login.js', public: true }, { path: '/assets/shared.js', file: 'shared.js', public: true },
  { path: '/assets/app.js', file: 'app.js', public: false }, { path: '/assets/styles.css', file: 'styles.css', public: true },
  ...['viewer-client.js', 'viewer-renderer.js', 'viewer.js'].map(file => ({ path: '/assets/' + file, file, public: false })),
  ...viewerInputs.map(file => ({ path: '/' + file, file, public: false })),
  ...managementWebVendorModules.map(file => ({ path: '/assets/' + file, file, public: false })),
  { path: '/assets/three-LICENSE.txt', file: 'three-LICENSE.txt', public: false }
]);
/** @param {Uint8Array|string} bytes */ const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
/** @param {string} name */ const type = name => name.endsWith('.svg') ? 'image/svg+xml' : name.endsWith('.html') ? 'text/html; charset=utf-8' : name.endsWith('.js') ? 'text/javascript; charset=utf-8' : name.endsWith('.txt') ? 'text/plain; charset=utf-8' : 'text/css; charset=utf-8';
/** 固定原生ESM闭包，不下载、转译或执行源码。
 * @param {string} sourceDirectory */
async function prepareWeb(sourceDirectory) {
  if (process.version !== 'v22.15.0') throw new Error('Web构建要求Node.js 22.15.0。');
  const present = await readdir(sourceDirectory);
  if (present.length !== inputs.length || present.some(name => !inputs.includes(name))) throw new Error('Web源码存在未登记输入。');
  /** @type {Map<string,Buffer>} */ const files = new Map();
  const sources = [];
  for (const name of inputs) {
    const path = join(sourceDirectory, name), stat = await lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1048576) throw new Error('Web源码类型或大小无效。');
    const bytes = await readFile(path); new TextDecoder('utf-8', { fatal: true }).decode(bytes); files.set(name, bytes);
    sources.push({ path: name, bytes: bytes.length, sha256: sha256(bytes) });
  }
  for (const name of viewerInputs) {
    const path = join(root, name), stat = await lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1048576) throw new Error('观看模块类型或大小无效。');
    const bytes = await readFile(path); new TextDecoder('utf-8', { fatal: true }).decode(bytes); files.set(name, bytes);
    sources.push({ path: name, bytes: bytes.length, sha256: sha256(bytes) });
  }
  const vendorEntry = fileURLToPath(import.meta.resolve('three'));
  const vendorRoot = dirname(dirname(vendorEntry));
  const [project, lock, vendor] = await Promise.all([
    readFile(join(root, 'package.json'), 'utf8').then(JSON.parse),
    readFile(join(root, 'package-lock.json'), 'utf8').then(JSON.parse),
    readFile(join(vendorRoot, 'package.json'), 'utf8').then(JSON.parse)
  ]);
  if (vendor.name !== 'three' || vendor.version !== project.devDependencies?.three ||
      lock.packages?.['node_modules/three']?.version !== vendor.version ||
      lock.packages['node_modules/three'].dev !== true || vendor.license !== 'MIT' ||
      vendorEntry !== join(vendorRoot, 'build', 'three.module.js')) throw new Error('Three.js公开构建入口或固定版本不匹配。');
  for (const name of [...managementWebVendorModules, 'three-LICENSE.txt']) {
    const path = name === 'three-LICENSE.txt' ? join(vendorRoot, 'LICENSE') : join(vendorRoot, 'build', name);
    const stat = await lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 4194304) throw new Error('Three.js构建输入类型或大小无效。');
    const bytes = await readFile(path); new TextDecoder('utf-8', { fatal: true }).decode(bytes); files.set(name, bytes);
    sources.push({ path: name, bytes: bytes.length, sha256: sha256(bytes) });
  }
  /** @type {Record<string,string[]>} */ const modules = {};
  const routesByPath = new Map(routes.map(route => [route.path, route]));
  for (const name of [...inputs, ...viewerInputs, ...managementWebVendorModules].filter(name => name.endsWith('.js')).sort()) {
    const ast = parse(/** @type {Buffer} */ (files.get(name)).toString('utf8'), { ecmaVersion: 2022, sourceType: 'module' });
    const edges = new Set();
    /** @param {string} target */
    function dependency(target) {
      const origin = routes.find(route => route.file === name)?.path;
      if (!origin || !/^(?:\.\/|\.\.\/)[A-Za-z0-9_./-]+\.js$/.test(target)) throw new Error('Web模块必须使用已登记本地公开入口。');
      const route = routesByPath.get(new URL(target, 'https://craftbody.invalid' + origin).pathname);
      if (!route || !files.has(route.file) || !route.file.endsWith('.js')) throw new Error('Web模块必须使用已登记本地公开入口。');
      edges.add(route.file);
    }
    let visited = 0;
    /** @param {any} value @param {number} depth */
    function visit(value, depth) {
      if (value === null || typeof value !== 'object') return;
      if (++visited > (managementWebVendorModules.includes(name) ? 1000000 : 100000) || depth > 300) throw new Error('Web语法树超出构建上限。');
      if (value.type === 'ImportExpression') {
        if (name !== 'app.js' || value.source?.type !== 'Literal' || value.source.value !== './viewer.js') throw new Error('Web动态模块不属于已登记观看入口。');
        dependency(value.source.value);
      }
      if (value.type === 'CallExpression' && value.callee?.type === 'Identifier' && ['eval', 'require', 'Function'].includes(value.callee.name) ||
          value.type === 'NewExpression' && value.callee?.type === 'Identifier' && value.callee.name === 'Function') throw new Error('Web闭包不允许动态代码或动态依赖。');
      if (value.type === 'NewExpression' && value.callee?.name === 'Worker') {
        const address = value.arguments[0];
        if (name !== 'src/viewer/meshPool.js' || address?.type !== 'NewExpression' || address.callee?.name !== 'URL' ||
            address.arguments[0]?.value !== './meshWorker.js' || address.arguments[1]?.type !== 'MemberExpression' ||
            address.arguments[1].object?.type !== 'MetaProperty' || address.arguments[1].property?.name !== 'url') throw new Error('Web Worker必须来自已登记模块。');
        dependency(address.arguments[0].value);
      }
      if (['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration'].includes(value.type) && value.source) {
        dependency(value.source.value);
      }
      for (const child of Object.values(value)) if (Array.isArray(child)) child.forEach(item => visit(item, depth + 1)); else visit(child, depth + 1);
    }
    visit(ast, 0); modules[name] = [...edges].sort();
  }
  const assetPaths = new Map(routes.map(route => [route.path, route]));
  for (const name of ['index.html', 'app.html']) {
    const html = /** @type {Buffer} */ (files.get(name)).toString('utf8');
    checkWebHtml(html, name === 'index.html', assetPaths);
  }
  if (/url\s*\(|@import/i.test(/** @type {Buffer} */ (files.get('styles.css')).toString('utf8'))) throw new Error('Web样式不能引入未登记资源。');
  const reachable = new Set();
  /** @param {string} file */ function reach(file) { if (reachable.has(file)) return; reachable.add(file); for (const edge of modules[file] ?? []) reach(edge); }
  const publicModules = new Set(routes.filter(route => route.public && route.file.endsWith('.js')).map(route => route.file));
  const checkedPublic = new Set();
  /** @param {string} file */
  function reachPublic(file) {
    if (checkedPublic.has(file)) return;
    checkedPublic.add(file);
    for (const edge of modules[file] ?? []) {
      if (!publicModules.has(edge)) throw new Error('公开Web模块不能导入私有资源。');
      reachPublic(edge);
    }
  }
  for (const name of publicModules) reachPublic(name);
  reach('login.js'); reach('app.js');
  if (Object.keys(modules).some(name => !reachable.has(name))) throw new Error('Web存在未绑定入口的模块。');
  const sourceSha256 = sha256(JSON.stringify({ schemaVersion: 1, sources, modules, routes, node: '22.15.0', npm: '10.9.2', acorn: '8.19.0' }));
  return {sourceSha256,sources,modules,files};
}

/** 按构建时相同的输入与模块检查计算候选摘要，无需先写出构建目录。 */
export async function webSourceDigest(){
  return (await prepareWeb(join(root,'web'))).sourceSha256;
}

/** @param {{sourceDirectory?:string,outputDirectory?:string}} [options] */
export async function buildWeb({ sourceDirectory = join(root, 'web'), outputDirectory = join(root, 'var', 'web-builds') } = {}) {
  const {sourceSha256,sources,modules,files}=await prepareWeb(sourceDirectory);
  if (resolve(sourceDirectory) === resolve(root, 'web') && sourceSha256 !== managementWebSourceSha256) throw new Error('Web源码与本版本启动器受信摘要不匹配。');
  const manifest = { schemaVersion: 1, project: 'CraftBody', kind: 'managementWeb', gameVersion: '1.21.1', protocol: 767, dataVersion: 3955,
    sourceSha256, sources, modules, toolchain: { node: '22.15.0', npm: '10.9.2', acorn: '8.19.0' },
    files: routes.map(route => ({ ...route, type: type(route.file), bytes: /** @type {Buffer} */ (files.get(route.file)).length, sha256: sha256(/** @type {Buffer} */ (files.get(route.file))) })) };
  const bytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n'), target = join(resolve(outputDirectory), sourceSha256);
  await mkdir(outputDirectory, { recursive: true });
  let fresh = true;
  try { await mkdir(target); }
  catch (error) { if (!(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST') throw error; fresh = false; }
  if (fresh) {
    for (const name of new Set(routes.map(route => route.file))) {
      await mkdir(dirname(join(target, name)), { recursive: true });
      await writeFile(join(target, name), /** @type {Buffer} */ (files.get(name)), { flag: 'wx' });
    }
    await writeFile(join(target, 'manifest.json'), bytes, { flag: 'wx' });
  } else if (!(await readFile(join(target, 'manifest.json'))).equals(bytes)) throw new Error('同名Web构建与来源摘要冲突；保留现存材料。');
  const verified = await loadWebAssets(target, sourceSha256);
  return Object.freeze({ directory: target, sourceSha256, manifestSha256: verified.manifestSha256, files: manifest.files.length, fresh });
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 2) throw new Error('Web构建不接受隐式覆盖参数。');
  process.stdout.write(JSON.stringify(await buildWeb(), null, 2) + '\n');
}
