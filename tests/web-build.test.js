import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, readFile, writeFile, link, unlink, mkdir, symlink } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
import { buildWeb } from '../tools/build-web.mjs';
import { loadWebAssets } from '../src/adapters/http/webAssets.js';
import { httpFixture } from './helpers/httpApplication.js';
import { temporaryDirectory } from './helpers/temporaryDirectory.js';
test('完整Web来源可重复构建，公开与私有资源经实际HTTP入口执行权限', async t => {
  const outputDirectory = await temporaryDirectory(t, 'craftbody-web-build-'), first = await buildWeb({ outputDirectory }), again = await buildWeb({ outputDirectory });
  assert.equal(first.fresh, true); assert.equal(again.fresh, false); assert.equal(again.sourceSha256, first.sourceSha256); assert.equal(again.manifestSha256, first.manifestSha256);
  const manifest = JSON.parse(await readFile(join(first.directory, 'manifest.json'), 'utf8'));
  for (const file of manifest.files) assert.equal(createHash('sha256').update(await readFile(join(first.directory, file.file))).digest('hex'), file.sha256);
  assert.deepEqual(manifest.modules, {
    'app.js': ['shared.js', 'viewer.js'], 'login.js': ['shared.js'], 'shared.js': [],
    'src/contracts/viewer.js': ['src/contracts/web-events.js'], 'src/contracts/web-events.js': [],
    'src/viewer/biomeColor.js': ['src/viewer/legacyRandom.js'], 'src/viewer/legacyRandom.js': [],
    'src/viewer/meshPool.js': ['src/viewer/meshWorker.js'], 'src/viewer/meshWorker.js': ['src/viewer/sectionMesh.js'],
    'src/viewer/fluidSurface.js': [], 'src/viewer/modelSelection.js': ['src/viewer/legacyRandom.js'], 'src/viewer/sectionMesh.js': ['src/contracts/viewer.js', 'src/viewer/biomeColor.js', 'src/viewer/fluidSurface.js', 'src/viewer/modelSelection.js'], 'src/viewer/textureAnimation.js': [], 'src/viewer/viewerState.js': ['src/contracts/viewer.js', 'src/viewer/biomeColor.js'],
    'three.core.js': [], 'three.module.js': ['three.core.js'], 'viewer-client.js': ['src/viewer/viewerState.js'],
    'viewer-renderer.js': ['src/viewer/biomeColor.js', 'src/viewer/meshPool.js', 'src/viewer/sectionMesh.js', 'src/viewer/textureAnimation.js', 'three.module.js'],
    'viewer.js': ['shared.js', 'src/viewer/sectionMesh.js', 'src/viewer/textureAnimation.js', 'viewer-client.js', 'viewer-renderer.js']
  });
  const loaded = await loadWebAssets(first.directory, first.sourceSha256);
  assert.equal(loaded.assets.get('/')?.public, true); assert.equal(loaded.assets.get('/app.html')?.public, false);
  const f = await httpFixture({ assets: loaded.assets }); t.after(f.close);
  assert.match((await f.request('/')).text, /CraftBody/); assert.equal((await f.request('/assets/login.js')).status, 200);
  assert.equal((await f.request('/api/session/status')).body.authenticated, false);
  assert.equal((await f.request('/favicon.svg')).status, 200);
  assert.equal((await f.request('/app.html', { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' } })).status, 303);
  assert.equal((await f.request('/app.html', { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' } })).headers.location, '/');
  assert.equal((await f.request('/app.html')).status, 401); assert.equal((await f.request('/assets/app.js')).status, 401);
  const login = await f.login();
  for (const path of ['/assets/three.module.js', '/assets/three.core.js', '/assets/three-LICENSE.txt', '/assets/viewer.js',
    '/assets/viewer-client.js', '/assets/viewer-renderer.js', '/src/contracts/viewer.js', '/src/viewer/meshWorker.js']) {
    assert.equal((await f.request(path)).status, 401);
    assert.equal((await f.request(path, { headers: login.headers })).status, 200);
  }
  assert.match((await f.request('/assets/three-LICENSE.txt', { headers: login.headers })).text, /Copyright © 2010-2026 three.js authors/);
  assert.equal((await f.request('/api/session/status', { headers: login.headers })).body.authenticated, true);
  assert.match((await f.request('/app.html', { headers: login.headers })).text, /request-list/);
  assert.match((await f.request('/assets/app.js', { headers: login.headers })).text, /loadRequests/);
});

test('嵌套观看资源拒绝未登记文件和目录链接，恢复后保持来源身份', async t => {
  const target = await temporaryDirectory(t, 'craftbody-web-nested-'), built = await buildWeb({ outputDirectory: target });
  const clone = join(target, 'copy'); await cp(built.directory, clone, { recursive: true, errorOnExist: true, force: false });
  const extra = join(clone, 'src', 'viewer', 'unexpected.js');
  await writeFile(extra, 'export {};', { flag: 'wx' });
  await assert.rejects(loadWebAssets(clone, built.sourceSha256), /未登记/); await unlink(extra);
  const external = join(target, 'external'); await mkdir(external); await writeFile(join(external, 'outside.js'), 'export {};');
  const alias = join(clone, 'src', 'linked'); await symlink(external, alias, process.platform === 'win32' ? 'junction' : 'dir');
  try { await assert.rejects(loadWebAssets(clone, built.sourceSha256), /链接/); } finally { await unlink(alias); }
  assert.equal((await loadWebAssets(clone, built.sourceSha256)).sourceSha256, built.sourceSha256);
});

test('固定vendor保留独立大小边界，普通资源仍按原上限核验', async t => {
  const target = await temporaryDirectory(t, 'craftbody-web-vendor-'), built = await buildWeb({ outputDirectory: target });
  for (const [name, limit] of /** @type {[string,number][]} */ ([['app.js', 1048576], ['three.core.js', 4194304]])) {
    const clone = join(target, name); await cp(built.directory, clone, { recursive: true, errorOnExist: true, force: false });
    const original = JSON.parse(await readFile(join(clone, 'manifest.json'), 'utf8'));
    for (const size of [limit, limit + 1]) {
      const manifest = structuredClone(original), bytes = Buffer.alloc(size, 32), hash = createHash('sha256').update(bytes).digest('hex');
      for (const entry of manifest.sources.filter((/** @type {any} */ entry) => entry.path === name)) { entry.bytes = size; entry.sha256 = hash; }
      for (const entry of manifest.files.filter((/** @type {any} */ entry) => entry.file === name)) { entry.bytes = size; entry.sha256 = hash; }
      manifest.sourceSha256 = createHash('sha256').update(JSON.stringify({ schemaVersion: 1, sources: manifest.sources, modules: manifest.modules,
        routes: manifest.files.map((/** @type {any} */ entry) => ({ path: entry.path, file: entry.file, public: entry.public })),
        node: '22.15.0', npm: '10.9.2', acorn: '8.19.0' })).digest('hex');
      await writeFile(join(clone, name), bytes); await writeFile(join(clone, 'manifest.json'), JSON.stringify(manifest));
      if (size === limit) assert.equal((await loadWebAssets(clone, manifest.sourceSha256)).sourceSha256, manifest.sourceSha256);
      else await assert.rejects(loadWebAssets(clone, manifest.sourceSha256));
    }
  }
});

test('浏览器vendor闭包只包含Three公开模块，开发类型依赖保持开发分类', async () => {
  const lock = JSON.parse(await readFile(new URL('../package-lock.json', import.meta.url), 'utf8'));
  for (const name of ['three', '@types/three', '@dimforge/rapier3d-compat', '@tweenjs/tween.js', 'fflate', 'meshoptimizer', '@types/webxr', '@types/stats.js']) {
    assert.equal(lock.packages['node_modules/' + name].dev, true, name);
  }
  const packageSource = JSON.parse(await readFile(new URL('../node_modules/three/package.json', import.meta.url), 'utf8'));
  assert.equal(packageSource.exports['.'].import, './build/three.module.js');
  assert.equal(packageSource.version, '0.187.0'); assert.deepEqual(packageSource.dependencies ?? {}, {});
});
test('资源篡改、未登记文件、错误来源与硬链接均不能装入生产HTTP资源', async t => {
  const target = await temporaryDirectory(t, 'craftbody-web-build-'), built = await buildWeb({ outputDirectory: target }), clone = join(target, 'copy');
  await cp(built.directory, clone, { recursive: true, errorOnExist: true, force: false });
  await assert.rejects(loadWebAssets(clone, '0'.repeat(64)), /身份无效/);
  const original = await readFile(join(clone, 'app.js'));
  await writeFile(join(clone, 'app.js'), Buffer.concat([original, Buffer.from('\n/* changed */')]));
  await assert.rejects(loadWebAssets(clone, built.sourceSha256), /摘要不匹配/);
  await writeFile(join(clone, 'app.js'), original);
  await writeFile(join(clone, 'unknown.js'), 'export {};', { flag: 'wx' }); await assert.rejects(loadWebAssets(clone, built.sourceSha256), /未登记/);
  await unlink(join(clone, 'unknown.js'));
  const alias = join(target, 'linked-app.js'); await link(join(clone, 'app.js'), alias);
  await assert.rejects(loadWebAssets(clone, built.sourceSha256), /类型或大小/); await unlink(alias);
  assert.equal((await loadWebAssets(clone, built.sourceSha256)).sourceSha256, built.sourceSha256);
});
test('构建拒绝外部模块、动态代码和未登记输入，失败不覆盖已有产物', async t => {
  const target = await temporaryDirectory(t, 'craftbody-web-build-'), sourceDirectory = join(target, 'source'), outputDirectory = join(target, 'build');
  await cp(resolve('web'), sourceDirectory, { recursive: true, errorOnExist: true, force: false });
  const built = await buildWeb({ sourceDirectory, outputDirectory }), path = join(sourceDirectory, 'shared.js'), original = await readFile(path, 'utf8');
  for (const prefix of ["import 'outside';\n", "import('./shared.js');\n", "eval('1');\n", "new Function('return 1');\n", "Function('return 1')();\n"]) {
    await writeFile(path, prefix + original); await assert.rejects(buildWeb({ sourceDirectory, outputDirectory }));
    assert.equal((await loadWebAssets(built.directory, built.sourceSha256)).sourceSha256, built.sourceSha256);
  }
  await writeFile(path, original); await writeFile(join(sourceDirectory, 'extra.js'), 'export {};');
  await assert.rejects(buildWeb({ sourceDirectory, outputDirectory }), /未登记输入/);
});

test('篡改私有资源公开标记不能在预期来源摘要下匿名提供脚本', async t => {
  const target = await temporaryDirectory(t, 'craftbody-web-build-'), built = await buildWeb({ outputDirectory: target }), clone = join(target, 'flag-copy');
  await cp(built.directory, clone, { recursive: true, errorOnExist: true, force: false });
  const path = join(clone, 'manifest.json'), manifest = JSON.parse(await readFile(path, 'utf8'));
  manifest.files.find((/** @type {any} */ file) => file.path === '/assets/app.js').public = true;
  await writeFile(path, JSON.stringify(manifest));
  let loaded;
  try { loaded = await loadWebAssets(clone, built.sourceSha256); }
  catch (error) { assert.equal(/** @type {any} */ (error).code, 'assetSourceMismatch'); return; }
  const f = await httpFixture({ assets: loaded.assets }); t.after(f.close);
  assert.equal((await f.request('/assets/app.js')).status, 401);
  assert.fail('篡改访问级别的构建不能装入');
});
test('同步篡改资源字节与单文件摘要不能继续冒用原构建来源身份', async t => {
  const target = await temporaryDirectory(t, 'craftbody-web-build-'), built = await buildWeb({ outputDirectory: target }), clone = join(target, 'bytes-copy');
  await cp(built.directory, clone, { recursive: true, errorOnExist: true, force: false });
  const bytes = Buffer.from('export const changed = true;\n'), path = join(clone, 'manifest.json'), manifest = JSON.parse(await readFile(path, 'utf8'));
  await writeFile(join(clone, 'app.js'), bytes);
  for (const entry of manifest.files.filter((/** @type {any} */ file) => file.file === 'app.js')) {
    entry.bytes = bytes.length; entry.sha256 = createHash('sha256').update(bytes).digest('hex');
  }
  await writeFile(path, JSON.stringify(manifest));
  await assert.rejects(loadWebAssets(clone, built.sourceSha256), error => /** @type {any} */ (error).code === 'assetSourceMismatch');
});
test('公开登录ESM不能传递导入私有应用模块', async t => {
  const target = await temporaryDirectory(t, 'craftbody-web-build-'), sourceDirectory = join(target, 'source');
  await cp(resolve('web'), sourceDirectory, { recursive: true, errorOnExist: true, force: false });
  const path = join(sourceDirectory, 'login.js'), original = await readFile(path, 'utf8');
  await writeFile(path, "import './app.js';\n" + original);
  await assert.rejects(buildWeb({ sourceDirectory, outputDirectory: join(target, 'build') }), /公开|私有/);
});

test('HTML单引号与无引号资源属性不能漏过固定资源闭包', async t => {
  const target = await temporaryDirectory(t, 'craftbody-web-build-'), sourceDirectory = join(target, 'source');
  await cp(resolve('web'), sourceDirectory, { recursive: true, errorOnExist: true, force: false });
  const path = join(sourceDirectory, 'index.html'), original = await readFile(path, 'utf8');
  for (const value of ["href='/assets/missing.css'", 'href=/assets/missing.css']) {
    await writeFile(path, original.replace('href="/assets/styles.css"', value));
    await assert.rejects(buildWeb({ sourceDirectory, outputDirectory: join(target, 'build') }), /属性|资源|闭包/);
  }
});

test('原生表单提交控件不能覆盖POST或表单关联目标', async t => {
  const target = await temporaryDirectory(t, 'craftbody-web-build-'), sourceDirectory = join(target, 'source');
  await cp(resolve('web'), sourceDirectory, { recursive: true, errorOnExist: true, force: false });
  const path = join(sourceDirectory, 'index.html'), original = await readFile(path, 'utf8');
  for (const attribute of ['formmethod="get"', 'formtarget="_blank"', 'formenctype="text/plain"', 'form="another"', 'formnovalidate=""']) {
    await writeFile(path, original.replace('<button id="submit"', '<button ' + attribute + ' id="submit"'));
    await assert.rejects(buildWeb({ sourceDirectory, outputDirectory: join(target, 'build') }), /表单/);
  }
});
