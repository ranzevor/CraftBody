import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** @typedef {{bytes: number, sha256: string}} Digest */
/** @typedef {Digest & {path: string}} FileIdentity */
/** @typedef {Digest & {name: string}} LibraryIdentity */
/** @typedef {{name: string, kind: string}} InputRow */
/** @typedef {{name: string, status: string, phase?: string}} ResultRow */
/** @typedef {{coreClasses: {resource: string, major: number, bytes: number, sha256: string}[], [key: string]: unknown}} RuntimeIdentity */
/** @typedef {{minecraftVersion: string, dfuVersion: string, runtime: RuntimeIdentity, client: Digest, mappings: Digest, libraries: LibraryIdentity[], notices: FileIdentity[], artifacts: FileIdentity[], scope: {caseCount: number, kinds: Record<string, number>, statuses: Record<string, number>, hardExceptionPhases: Record<string, number>}}} Sources */

const fixedArtifacts = Object.freeze([
  {
    "path": "research/protocol/probes/CodecApplicativeProbe.java",
    "bytes": 8406,
    "sha256": "f82b0cc8d4c1f7c17a9c0644062de26d4bf062b6ffa0b485fbd748d9839baa27"
  },
  {
    "path": "research/protocol/reference/codec-applicative-java-1.21.1-inputs.json",
    "bytes": 4227,
    "sha256": "cd9ce37424e75ea050b76baeec56c53faac611ad10d588c9cfd70b080dd4c991"
  },
  {
    "path": "research/protocol/reference/codec-applicative-java-1.21.1-results.jsonl",
    "bytes": 6647,
    "sha256": "8d44ff1c843a8e1d3f4763496930370148187e4a89c0cd749955129912bca6e8"
  },
  {
    "path": "research/protocol/reference/codec-applicative-java-1.21.1-sources.json",
    "bytes": 17193,
    "sha256": "5fa63abd834d4c055258374bb1b668c9d7b079bd7d98817e7b2a9570fa59246e"
  }
]);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const reference = path.join(root, 'research/protocol/reference');
const stem = 'codec-applicative-java-1.21.1';
for (const artifact of fixedArtifacts) verify(path.join(root, artifact.path), artifact);
const sources = /** @type {Sources} */ (JSON.parse(fs.readFileSync(path.join(reference, stem + '-sources.json'), 'utf8')));
assert.equal(sources.minecraftVersion, '1.21.1');
assert.equal(sources.dfuVersion, '8.0.16');
assert.equal(sources.scope.caseCount, 31);
assert.equal(sources.runtime.coreClasses.length, 14);
assert.ok(sources.runtime.coreClasses.every(entry => entry.major === 65));
/** @type {Map<string, string>} */
const options = new Map();
for (let i = 2; i < process.argv.length; i += 2) {
  const key = process.argv[i], value = process.argv[i + 1];
  assert.ok(['--client', '--mappings', '--libraries', '--java', '--javac'].includes(key), '未知参考复跑参数：' + key);
  assert.ok(value && !options.has(key), '参考复跑参数缺失或重复：' + key);
  options.set(key, path.resolve(value));
}
for (const key of ['--client', '--mappings', '--libraries', '--java', '--javac']) assert.ok(options.has(key), '缺少参考复跑参数：' + key);
/** @param {string} file @param {Digest} expected */
function verify(file, expected) {
  const bytes = fs.readFileSync(file);
  assert.equal(bytes.length, expected.bytes, '来源字节数不一致：' + file);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), expected.sha256, '来源摘要不一致：' + file);
}
/** @param {string} key */
function option(key) {
  const value = options.get(key);
  assert.ok(value, '缺少参考复跑参数：' + key);
  return value;
}
verify(option('--client'), sources.client);
verify(option('--mappings'), sources.mappings);
for (const library of sources.libraries) verify(path.join(option('--libraries'), library.name), library);
for (const notice of sources.notices) verify(path.join(root, notice.path), notice);
for (const artifact of sources.artifacts) verify(path.join(root, artifact.path), artifact);
const rows = /** @type {InputRow[]} */ (JSON.parse(fs.readFileSync(path.join(reference, stem + '-inputs.json'), 'utf8')));
const expectedText = fs.readFileSync(path.join(reference, stem + '-results.jsonl'), 'utf8');
const expected = expectedText.trimEnd().split('\n').map(line => /** @type {ResultRow} */ (JSON.parse(line)));
assert.equal(rows.length, 31);
assert.equal(expected.length, rows.length);
assert.equal(new Set(rows.map(row => row.name)).size, rows.length);
assert.ok(rows.every((row, index) => row.name === expected[index].name));
const cwd = path.join(tmpdir(), 'craftbody-reference/codec-applicative-java-1.21.1-replay');
const classes = path.join(cwd, 'classes');
fs.mkdirSync(classes, { recursive: true });
const classpath = [classes, option('--client'), ...sources.libraries.map(library => path.join(option('--libraries'), library.name))].join(path.delimiter);
/** @param {string} command @param {string[]} args @param {string | undefined} input @param {string} stderrName */
function run(command, args, input, stderrName) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', input, maxBuffer: 16 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] });
  fs.writeFileSync(path.join(cwd, stderrName), result.stderr ?? '', 'utf8');
  if (result.error) throw result.error;
  assert.equal(result.status, 0, '参考进程失败：' + command + '\n' + result.stderr);
  return (result.stdout ?? '').replace(/\r\n/g, '\n');
}
run(option('--javac'), ['--release', '17', '-encoding', 'UTF-8', '-cp', classpath, '-d', classes, path.join(root, 'research/protocol/probes/CodecApplicativeProbe.java')], undefined, 'compile.stderr.txt');
const identity = /** @type {RuntimeIdentity} */ (JSON.parse(run(option('--java'), ['-cp', classpath, 'craftbody.research.CodecApplicativeProbe', '--identity'], undefined, 'identity.stderr.txt')));
assert.deepEqual(identity, sources.runtime);
const actualText = run(option('--java'), ['-cp', classpath, 'craftbody.research.CodecApplicativeProbe'], rows.map(row => JSON.stringify(row)).join('\n') + '\n', 'probe.stderr.txt');
const actual = actualText.trimEnd().split('\n').map(line => /** @type {ResultRow} */ (JSON.parse(line)));
assert.equal(actual.length, rows.length);
for (let i = 0; i < actual.length; i++) assert.equal(JSON.stringify(actual[i]), JSON.stringify(expected[i]), '官方参考差异：' + rows[i].name);
assert.equal(actualText, expectedText, '官方参考序列化字节存在差异');
/** @type {Record<string, number>} */
const kinds = {};
/** @type {Record<string, number>} */
const statuses = {};
/** @type {Record<string, number>} */
const hardExceptionPhases = {};
for (let i = 0; i < actual.length; i++) {
  kinds[rows[i].kind] = (kinds[rows[i].kind] ?? 0) + 1;
  statuses[actual[i].status] = (statuses[actual[i].status] ?? 0) + 1;
  const phase = actual[i].phase;
  if (phase) hardExceptionPhases[phase] = (hardExceptionPhases[phase] ?? 0) + 1;
}
assert.deepEqual(kinds, sources.scope.kinds);
assert.deepEqual(statuses, sources.scope.statuses);
assert.deepEqual(hardExceptionPhases, sources.scope.hardExceptionPhases);
const report = { minecraftVersion: sources.minecraftVersion, dfuVersion: sources.dfuVersion, caseCount: rows.length, matched: actual.length, coreClasses: identity.coreClasses.length, kinds, statuses, hardExceptionPhases, serverStarted: false };
fs.writeFileSync(path.join(cwd, 'actual.jsonl'), actualText, 'utf8');
fs.writeFileSync(path.join(cwd, 'report.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
process.stdout.write(JSON.stringify(report, null, 2) + '\n');
