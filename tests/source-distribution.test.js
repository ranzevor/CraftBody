import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { mkdtemp, mkdir, readFile, rm, writeFile, access, symlink } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { buildSourceArchive, extractSourceArchive, sourceTarByteLength, verifySourceArchive } from '../tools/lib/source-distribution.mjs';
import { assertPublicItemContent } from '../tools/lib/local-item-materials.mjs';

/** @param {import('node:test').TestContext} t */
async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'CraftBody-Source-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, 'source'), output = join(directory, 'output');
  await mkdir(source); await mkdir(output);
  const files = {
    'package.json': JSON.stringify({ name: 'craftbody', version: '0.1.0', license: 'Apache-2.0' }),
    'package-lock.json': '{"lockfileVersion":3}',
    'LICENSE': 'Apache License 2.0\n', 'LICENSE-NOTICE.md': 'Third-party notices\n', 'NOTICE': 'CraftBody\n',
    'README.md': 'Source release\n', 'project.json': '{}', 'compatibility.json': '{}',
    'bin/craftbody.js': '#!/usr/bin/env node\n', 'src/contracts/player-tool-catalog.json': '{}',
    'config/runtime.example.json': '{}', 'docs/guide.md': 'Guide\n', 'tests/example.test.js': '',
    'research/reference.json': '{"value":1}'
  };
  for (const [path, content] of Object.entries(files)) {
    const target = join(source, path), parent = dirname(target);
    await mkdir(parent, { recursive: true }); await writeFile(target, content);
  }
  return { directory, source, output };
}

test('实际 CLI 的 shebang 字节以 LF 结束', async () => {
  const cli = await readFile(new URL('../bin/craftbody.js', import.meta.url));
  const line = Buffer.from('#!/usr/bin/env node\n', 'ascii');
  assert.deepEqual(cli.subarray(0, cli.indexOf(10) + 1), line);
});

test('POSIX 从已校验解包目录直接执行正式 CLI 版本参数', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t), root = fileURLToPath(new URL('../', import.meta.url));
  for (const path of ['bin/craftbody.js', 'package.json', 'config/runtime.schema.json', 'config/runtime.defaults.json']) {
    await fs.copyFile(join(root, path), join(f.source, path));
  }
  await fs.cp(join(root, 'src'), join(f.source, 'src'), { recursive: true });
  const archive = await buildSourceArchive(f.source, f.output);
  const extracted = await extractSourceArchive(archive.archive, join(f.directory, 'installed'), { sourceRoot: f.source });
  await symlink(join(root, 'node_modules'), join(extracted.directory, 'node_modules'), 'dir');
  const pkg = JSON.parse(await readFile(join(extracted.directory, 'package.json'), 'utf8'));
  const cli = join(extracted.directory, pkg.bin.craftbody);
  assert.equal((await fs.stat(cli)).mode & 0o777, 0o755);
  const run = spawnSync(cli, ['--version'], { cwd: extracted.directory, encoding: 'utf8', timeout: 15000,
    env: { PATH: [dirname(process.execPath), process.env.PATH].filter(Boolean).join(delimiter) } });
  assert.ifError(run.error); assert.equal(run.status, 0, run.stderr); assert.equal(run.stdout, 'CraftBody ' + pkg.version + '\n');
});

test('完整归档容量包含文件头、清单、对齐与结束块，边界用纯长度计算验证', () => {
  assert.equal(sourceTarByteLength([0]), 1536);
  assert.equal(sourceTarByteLength([1]), 2048);
  assert.equal(sourceTarByteLength([512]), 2048);
  assert.equal(sourceTarByteLength([513]), 2560);
  const maximum = 256 * 1024 * 1024;
  assert.equal(sourceTarByteLength([maximum - 2048, 0]), maximum);
  assert.throws(() => sourceTarByteLength([maximum - 2047, 0]), /超过发行上限/);
  assert.throws(() => sourceTarByteLength([-1]), /长度无效/);
});

test('源码归档按固定字节与权限可重复生成，解包保留锁文件和来源资料', async t => {
  const f = await fixture(t);
  const first = await buildSourceArchive(f.source, f.output), second = await buildSourceArchive(f.source, f.output);
  assert.deepEqual(second, first);
  const verified = await verifySourceArchive(first.archive, { sourceRoot: f.source });
  assert.equal(verified.manifest.files.length, 14);
  const extracted = await extractSourceArchive(first.archive, join(f.directory, 'extracted'));
  assert.equal(extracted.sourceSha256, first.sourceSha256);
  assert.equal(await readFile(join(extracted.directory, 'package-lock.json'), 'utf8'), '{"lockfileVersion":3}');
  assert.equal(await readFile(join(extracted.directory, 'research/reference.json'), 'utf8'), '{"value":1}');
});

test('源码枚举跳过根日志目录，名称相近的陌生根目录仍在生成归档前拒绝', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'CraftBody-Source-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, 'source'), output = join(directory, 'output');
  await mkdir(join(source, 'logs'), { recursive: true });
  await assert.rejects(buildSourceArchive(source, output), /缺少必要文件：LICENSE/);
  await mkdir(join(source, 'logs-archive'));
  await assert.rejects(buildSourceArchive(source, output), /未声明的根目录/);
  await assert.rejects(access(output), { code: 'ENOENT' });
});

test('本地物品表不进入源码，旧路径在制包前被拒绝', async t => {
  const f = await fixture(t);
  const local = join(f.source, 'var/item-rules/1.21.1');
  await mkdir(local, {recursive:true});
  await writeFile(join(local,'items-1.21.1.json'), 'synthetic local data');
  const built = await buildSourceArchive(f.source, f.output), archive = await verifySourceArchive(built.archive);
  assert.ok(archive.manifest.files.every((/** @type {any} */ file) => !file.path.startsWith('var/')));
  for (const path of ['src/rules/data/items-1.21.1.json','src/rules/data/item-names-1.21.1.json',
    'research/protocol/reference/item-defaults-java-1.21.1.json','tests/fixtures/component-default-language-observed-java-1.21.1.json']) {
    const name=join(f.source,path);await mkdir(dirname(name),{recursive:true});await writeFile(name,'synthetic');
    await assert.rejects(buildSourceArchive(f.source,f.output),/本地生成的物品数据/);
    await fs.unlink(name);
  }
  const registry = Buffer.from(JSON.stringify(Array.from({length:1333},(_,i)=>'minecraft:test_'+i)));
  assert.doesNotThrow(()=>assertPublicItemContent('src/registries.json',registry));
  assert.doesNotThrow(()=>assertPublicItemContent('tests/example/items-1.21.1.json',Buffer.from('{"synthetic":true}')));
});

test('本地生成后更名、重排和按语言拆出的完整物品表均被识别', async t => {
  const directory = new URL('../var/item-rules/1.21.1/',import.meta.url);
  let names, defaults;
  try {
    names = JSON.parse(await readFile(new URL('item-names-1.21.1.json', directory),'utf8'));
    defaults = JSON.parse(await readFile(new URL('items-1.21.1.json', directory),'utf8'));
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */(error).code !== 'ENOENT') throw error;
    t.skip('此完整字典对照需要本地 npm run rules:generate。');return;
  }
  assert.equal(names.items.length,1333);assert.equal(defaults.items.length,1333);
  for (const example of [
    {data:[...names.items].reverse()}, {nested:{data:[...defaults.items].reverse()}},
    Object.fromEntries(names.items.map((/** @type {any} */ r)=>[r.translationKey,r.names.zh_cn])),
    Object.fromEntries(names.items.map((/** @type {any} */ r)=>[r.id,r.names.en_us])),
    names.items.map((/** @type {any} */ r)=>[r.id,r.names.zh_cn]).reverse(),
    names.items.map((/** @type {any} */ r)=>[r.id,r.names]),
    defaults.items.map((/** @type {any} */ r)=>[r.id,{defaultComponents:r.components}]),
    Object.fromEntries(defaults.items.map((/** @type {any} */ r)=>[r.id,r.components]))
  ]) assert.throws(()=>assertPublicItemContent('docs/assets/renamed.txt',Buffer.from(JSON.stringify(example,null,2))),/完整字典/);
});

test('源码归档排除缓存、私有配置和运行产物，未知根文件拒绝进入发行', async t => {
  const f = await fixture(t);
  await assert.rejects(buildSourceArchive(f.source, join(f.source, 'docs/releases')), /源码归档输出/);
  await assert.rejects(access(join(f.source, 'docs/releases')));
  for (const path of ['var/runtime.json', 'node_modules/package.json', '.codex/config.json', '.cache/content', 'config/runtime.local.json',
    'logs/rotated.json', 'hs_err_pid123.log']) {
    const target = join(f.source, path);
    await mkdir(join(target, '..'), { recursive: true }); await writeFile(target, 'synthetic-private');
  }
  await writeFile(join(f.source, '.env'), 'synthetic-private');
  await mkdir(join(f.source, 'docs/logs'));
  await writeFile(join(f.source, 'docs/logs/guide.md'), 'Documentation');
  const built = await buildSourceArchive(f.source, f.output);
  const verified = await verifySourceArchive(built.archive);
  assert.equal(verified.manifest.files.length, 15);
  assert.ok(verified.entries.has(verified.manifest.archivePrefix + '/docs/logs/guide.md'));
  assert.ok(![...verified.entries.values()].some(entry => entry.content.includes('synthetic-private')));
  await writeFile(join(f.source, 'unclassified.txt'), 'unclassified');
  await assert.rejects(buildSourceArchive(f.source, f.output), /未声明/);
});

test('归档校验拒绝内容篡改、截断、链接和越界路径，校验失败不解包', async t => {
  const f = await fixture(t), built = await buildSourceArchive(f.source, f.output);
  const raw = gunzipSync(await readFile(built.archive));
  /** @param {Buffer} bytes */
  function checksum(bytes) {
    bytes.fill(32, 148, 156); let sum = 0;
    for (const byte of bytes.subarray(0, 512)) sum += byte;
    bytes.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
  }
  const content = Buffer.from(raw); content[512] ^= 1;
  const path = Buffer.from(raw); path.fill(0, 0, 100); path.write('../outside'); checksum(path);
  const link = Buffer.from(raw); link[156] = 50; checksum(link);
  const owner = Buffer.from(raw); owner.write('0000001\0', 108, 8); checksum(owner);
  for (const [name, tar] of [['content', content], ['path', path], ['link', link], ['owner', owner], ['truncated', raw.subarray(0, raw.length - 1024)]]) {
    const archive = join(f.directory, name + '.tar.gz'), bytes = gzipSync(tar); bytes[9] = 255;
    await writeFile(archive, bytes);
    await assert.rejects(verifySourceArchive(archive));
    const destination = join(f.directory, 'extract-' + name);
    await assert.rejects(extractSourceArchive(archive, destination));
    await assert.rejects(access(destination));
  }
});

test('归档绑定当前候选，源码变化后旧归档不能冒用新候选', async t => {
  const f = await fixture(t), built = await buildSourceArchive(f.source, f.output);
  await writeFile(join(f.source, 'README.md'), 'Changed source\n');
  await assert.rejects(verifySourceArchive(built.archive, { sourceRoot: f.source }), /当前候选/);
  const updated = await buildSourceArchive(f.source, f.output);
  assert.notEqual(updated.sourceSha256, built.sourceSha256);
  assert.notEqual(updated.archiveSha256, built.archiveSha256);
  const destination = join(f.directory, 'old-extracted');
  await assert.rejects(extractSourceArchive(built.archive, destination, { sourceRoot: f.source }), /当前候选/);
  await assert.rejects(access(destination));
});

test('已有父链链接在创建任何外部输出目录前被拒绝', async t => {
  const f = await fixture(t), outside = join(f.directory, 'outside'), link = join(f.directory, 'link');
  await mkdir(outside); await symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(buildSourceArchive(f.source, join(link, 'new-output')), /链接跳转/);
  await assert.rejects(access(join(outside, 'new-output')));
});

test('解包只消费一次读入并验证的归档，路径上的后继替换不改变输出', async t => {
  const f = await fixture(t), original = await buildSourceArchive(f.source, f.output);
  const originalBytes = await readFile(original.archive);
  await writeFile(join(f.source, 'README.md'), 'Current source\n');
  const current = await buildSourceArchive(f.source, f.output);
  const savedRead = fs.readFile;
  let archiveReads = 0;
  fs.readFile = /** @type {typeof fs.readFile} */ (async (...args) => {
    const bytes = await savedRead(...args);
    if (args[0] === current.archive) {
      archiveReads++;
      if (archiveReads === 1) await writeFile(current.archive, originalBytes);
    }
    return bytes;
  });
  syncBuiltinESMExports();
  try {
    const extracted = await extractSourceArchive(current.archive, join(f.directory, 'replaced-extracted'), { sourceRoot: f.source });
    assert.equal(archiveReads, 1);
    assert.equal(extracted.archiveSha256, current.archiveSha256);
    assert.equal(await savedRead(join(extracted.directory, 'README.md'), 'utf8'), 'Current source\n');
  } finally { fs.readFile = savedRead; syncBuiltinESMExports(); }
});
