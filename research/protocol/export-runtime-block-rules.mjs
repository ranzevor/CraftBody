import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createMinecraftBlockRules } from '../../src/adapters/minecraft/blockRulesInput.js';

const root = new URL('../../', import.meta.url);
const args = process.argv.slice(2);
if (args.length > 1 || args.length === 1 && args[0] !== '--write') throw new Error('仅接受 --write；无参数时逐字节核对。');
const input = 'tests/fixtures/minecraft-block-rules-1.21.1.json';
const reference = 'research/protocol/reference/block-rules-java-1.21.1-sources.json';
const bytes = await readFile(new URL(input, root));
const referenceBytes = await readFile(new URL(reference, root));
const rules = createMinecraftBlockRules(JSON.parse(bytes.toString('utf8')));
assert.equal(rules.blockCount, 1060);
assert.equal(rules.stateCount, 26684);
const target = 'src/adapters/minecraft/data/block-rules-1.21.1.json';
const manifest = {
  schemaVersion: 1,
  version: { minecraftVersion: '1.21.1', version: 767, dataVersion: 3955 },
  generator: 'research/protocol/export-runtime-block-rules.mjs',
  input: { path: input, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') },
  reference: { path: reference, sha256: createHash('sha256').update(referenceBytes).digest('hex') },
  output: { path: target, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') },
  license: { declared: 'MIT', notice: 'src/adapters/minecraft/data/COPYING-minecraft-data.txt' },
  scope: '固定方块属性与碰撞输入；动态注册、服务器标签、实体及游戏就绪分别验证。'
};
const outputs = [
  [target, bytes],
  ['research/protocol/reference/runtime-block-rules-java-1.21.1-sources.json', Buffer.from(JSON.stringify(manifest, null, 2) + '\n')]
];
for (const [path, expected] of outputs) {
  let existing;
  try { existing = await readFile(new URL(path, root)); }
  catch (error) { if (error.code !== 'ENOENT' || args.length === 0) throw error; }
  if (existing) assert.deepEqual(existing, expected, '固定方块输入变化须核对来源与版本。');
  else await writeFile(new URL(path, root), expected, { flag: 'wx' });
}
process.stdout.write(JSON.stringify({ blocks: rules.blockCount, states: rules.stateCount, output: target }) + '\n');
