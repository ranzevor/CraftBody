import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import minecraftData from 'minecraft-data';

const root = new URL('../../', import.meta.url);
const write = process.argv.slice(2);
if (write.length > 1 || write.length === 1 && write[0] !== '--write') throw new Error('仅接受 --write；无参数时逐字节核对。');
const published = new URL('./node_modules/minecraft-data/', import.meta.url);
const pkg = JSON.parse(await readFile(new URL('package.json', published), 'utf8'));
assert.equal(pkg.version, '3.117.0');
const source = 'research/protocol/source-artifacts/minecraft-data@3.117.0/minecraft-data/data/pc/1.21.1/protocol.json';
const sourceBytes = await readFile(new URL(source, root));
const data = minecraftData('1.21.1');
assert.equal(data.version.minecraftVersion, '1.21.1');
assert.equal(data.version.version, 767);
assert.equal(data.version.dataVersion, 3955);
assert.deepEqual(data.protocol, JSON.parse(sourceBytes.toString('utf8')));
const version = { minecraftVersion: '1.21.1', version: 767, dataVersion: 3955 };
const snapshot = Buffer.from(JSON.stringify({ version, protocol: data.protocol }) + '\n');
const notices = ['packages/minecraft-data@3.117.0/published/README.md','packages/minecraft-data@3.117.0/published/minecraft-data/README.md','sources/legal-code/MIT-permission-terms.txt'];
const retained = [];
for (const path of notices) {
  const bytes = await readFile(new URL('research/protocol/license-notices/' + path, root));
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  assert.ok(text.trim().length > 0);
  retained.push(Buffer.from('===== ' + path + ' =====\n'), bytes, Buffer.from('\n'));
}
const copying = Buffer.concat(retained);
const target = 'src/adapters/minecraft/data/protocol-1.21.1.json';
const copyingTarget = 'src/adapters/minecraft/data/COPYING-minecraft-data.txt';
const sourceManifest = {
  schemaVersion: 1, version, generator: 'research/protocol/export-runtime-protocol.mjs',
  publicEntry: "minecraft-data@3.117.0: minecraftData('1.21.1').protocol",
  source: { path: source, format: 'json', package: 'minecraft-data', version: '3.117.0', field: "minecraftData('1.21.1').protocol" },
  output: { path: target, format: 'json', fields: ['version','protocol'] },
  license: { declared: 'MIT', notices, retained: { path: copyingTarget, sections: notices } },
  scope: '固定协议描述符与项目自有字段读写；未采用Client、createClient、createSerializer或createDeserializer运行实现。'
};
const outputs = [
  [target, snapshot], [copyingTarget, copying],
  ['research/protocol/reference/runtime-protocol-java-1.21.1-sources.json', Buffer.from(JSON.stringify(sourceManifest, null, 2) + '\n')]
];
for (const [path, bytes] of outputs) {
  let existing;
  try { existing = await readFile(new URL(path, root)); }
  catch (error) { if (error.code !== 'ENOENT' || !write.length) throw error; }
  if (existing) assert.deepEqual(existing, bytes, '生成物变化须明确更新固定来源：' + path);
  else await writeFile(new URL(path, root), bytes, { flag: 'wx' });
}
const scopes = [];
for (const state of ['handshaking', 'status', 'login', 'configuration', 'play']) {
  for (const direction of ['toServer', 'toClient']) {
    const packet = data.protocol[state][direction].types.packet;
    const names = packet[1].find(field => field.name === 'name').type[1].mappings;
    scopes.push({ state, direction, packets: Object.keys(names).length });
  }
}
console.log(JSON.stringify({ ...sourceManifest.output, scopes, licenseSections: notices.length }));
