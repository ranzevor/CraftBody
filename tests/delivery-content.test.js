import test from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile, mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertDeliveryFileSet, assertPortableSourceMetadata, assertPublicProjectText, checkDeliveryContent, listSourceFiles, isLocalArtifact } from '../tools/lib/delivery-content-checks.mjs';
import { checkMigrationMatrices } from '../tools/lib/migration-checks.mjs';
import { checkProtocolResearch } from '../tools/lib/protocol-research-checks.mjs';

const prefix = 'research/protocol/license-notices/';
const index = { files: [{ path: 'archive-licenses.mjs' }, { path: 'packages/example/LICENSE' }] };
const files = ['src/main.js', ...['index.json', ...index.files.map(file => file.path)].map(path => prefix + path)];

test('实际交付源码没有旧全文，迁移语义与当前许可检查仍完整运行', async () => {
  await assert.rejects(access(new URL('../research/legacy-source', import.meta.url)), { code: 'ENOENT' });
  assert.deepEqual(await checkMigrationMatrices(), { branches: 122, legacy: 70, strategies: 45 });
  assert.equal(await checkProtocolResearch(), 76);
  const result = await checkDeliveryContent();
  assert.equal(result.licenseFiles, 290);
  const workflow = await readFile(new URL('../.github/workflows/check.yml', import.meta.url), 'utf8');
  assert.ok(!workflow.includes('verify-legacy-source-archive'));
  assert.ok(workflow.includes('npm run typecheck') && workflow.includes('npm run validate'));
  assert.ok(workflow.includes('tests/slot-wire-semantics.test.js') && workflow.includes('npm run --silent check:install'));
  assert.equal(JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).scripts.check, 'npm run typecheck && npm run validate && npm test');
  assert.ok(workflow.includes('archive-licenses.mjs --verify'));
});

test('实际文件集合拒绝旧全文、未引用许可快照与遗漏的当前许可', () => {
  assert.deepEqual(assertDeliveryFileSet(files, index), { files: 4, licenseFiles: 2 });
  for (const extra of [
    'research/legacy-source/files/src/example.js.txt',
    'tools/verify-legacy-source-archive.mjs',
    'tools/lib/legacy-source-archive.mjs',
    'docs/migration/source-baseline.json',
    'docs/migration/legacy-source-manifest.json',
    'docs/migration/legacy-sources.md',
    'docs/migration/legacy-audit.md',
    prefix + 'index-history/old.json',
    prefix + 'scripts/archive-licenses.old.mjs',
    prefix + 'unreferenced.json',
  ]) assert.throws(() => assertDeliveryFileSet([...files, extra], index));
  for (const missing of files.filter(path => path.startsWith(prefix))) {
    assert.throws(() => assertDeliveryFileSet(files.filter(path => path !== missing), index), /当前许可文件缺失/);
  }
});

test('来源JSON拒绝嵌套和转义本机路径，保留公开URL、来源相对路径与版权', () => {
  for (const path of ['D:/example/project/input.json', 'C:\\Users\\fixture\\input.json', '/home/fixture/input.json', '/workspace/fixture/input.json', 'file:///tmp/input.json', '\\\\fixture\\share\\input.json']) {
    assert.throws(() => assertPortableSourceMetadata({ files: [{ source: { path } }] }), /本机绝对路径/);
    assert.throws(() => assertPortableSourceMetadata({ note: 'input ' + path }), /本机绝对路径/);
  }
  assert.throws(() => assertPortableSourceMetadata(JSON.parse('{"source":{"path":"D:\\u002fexample\\u002finput.json"}}')), /本机绝对路径/);
  assert.doesNotThrow(() => assertPortableSourceMetadata({ source: { path: 'docs/migration/protocol-admission.json', url: 'https://example.org/source', copyright: 'Copyright (c) Example contributors' } }));
});

test('协议参考消费者的额外许可必须存在，不放行历史索引伪装为通知', () => {
  const notice = { path: prefix + 'sources/java-fixture/LICENSE.txt' };
  const withNotice = { files: [...index.files, { path: 'sources/java-fixture/LICENSE.txt' }] };
  assert.doesNotThrow(() => assertDeliveryFileSet([...files, notice.path], withNotice, [notice]));
  assert.throws(() => assertDeliveryFileSet(files, withNotice, [notice]), /当前许可文件缺失/);
  assert.throws(() => assertDeliveryFileSet([...files, prefix + 'index-history/old.json'], index,
    [{ path: prefix + 'index-history/old.json' }]), /协议许可必须来自来源通知目录/);
});


test('公开项目文档拒绝历史工作区和旧源码定位', () => {
  assert.doesNotThrow(() => assertPublicProjectText('docs/current.md', '当前项目契约由代码、文档和测试共同维护。'));
  for (const text of ['CraftBody-archive-2026', 'source-baseline.json', 'legacy-source-manifest.json', 'legacy-sources.md', '旧源 L1059']) {
    assert.throws(() => assertPublicProjectText('docs/current.md', text));
  }
});


test('本地安装记录不属于源码，但同一实际目录不能作为干净交付', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'craftbody-content-'));
  try {
    await mkdir(join(directory, 'var/runtime-install-fixture'), { recursive: true });
    await mkdir(join(directory, 'docs'));
    await writeFile(join(directory, 'var/runtime-install-fixture/verification.json'), JSON.stringify({ target: directory }));
    await writeFile(join(directory, 'docs/source.json'), JSON.stringify({ path: 'src/example.js' }));
    assert.deepEqual(await listSourceFiles(directory), [join(directory, 'docs/source.json')]);
    await assert.rejects(listSourceFiles(directory, { delivery: true }), /交付目录包含本地产物或配置/);
  } finally { await rm(directory, { recursive: true, force: true }); }
  for (const path of ['node_modules/example/package.json', '.git/config', 'dist/web/index.html', 'coverage/index.json',
    'var/runtime-install/verification.json', 'tmp/reference.json', '.env', '.env.local', 'config/local.machine.json', 'build.log', 'build.tsbuildinfo']) {
    assert.equal(isLocalArtifact(path), true, path);
  }
  for (const path of ['.env.example', 'config/bootstrap.example.json',
    'research/protocol/reference/item-recursive-java-1.21.1-sources.json']) assert.equal(isLocalArtifact(path), false, path);
});
