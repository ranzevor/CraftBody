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
/** @typedef {{name: string, raw: string, cursor: number}} InputRow */
/** @typedef {{class: string, kind: 'world' | 'local'}} Compiled */
/** @typedef {{name: string, raw: string, initialCursor: number, status: string, cursor: number, remaining: string, compiled?: Compiled}} ResultRow */
/** @typedef {{coreClasses: {resource: string, major: number, bytes: number, sha256: string}[], [key: string]: unknown}} RuntimeIdentity */
/** @typedef {{caseCount: number, statuses: Record<string, number>, compiledKinds: Record<string, number>, nonzeroInitialCursors: number, successWithRemaining: number, legalInitialCursorsOnly: boolean, rawStringsOnly: boolean, fullConsumption: boolean, trim: boolean, coordinateEvaluation: boolean, blockLoadingChecks: boolean, worldBoundsChecks: boolean, serverStarted: boolean}} Scope */
/** @typedef {{minecraftVersion: string, brigadierVersion: string, runtime: RuntimeIdentity, client: Digest, mappings: Digest, libraries: LibraryIdentity[], notices: FileIdentity[], artifacts: FileIdentity[], scope: Scope}} Sources */

const fixedArtifacts = Object.freeze([
  {
    "path": "research/protocol/probes/BlockCoordinatesProbe.java",
    "bytes": 6551,
    "sha256": "a38522fc02f42156adda42f51757b6067842d8dabb773b85b203404821a832c1"
  },
  {
    "path": "research/protocol/reference/block-coordinates-java-1.21.1-inputs.json",
    "bytes": 14222,
    "sha256": "f01e761242daf9d7ddde257e69cabaef4439df2872c8a7423c1580e13939d2d2"
  },
  {
    "path": "research/protocol/reference/block-coordinates-java-1.21.1-results.jsonl",
    "bytes": 50267,
    "sha256": "f9302bc61c7bba6bdef1110fe4968c0366d0832a61a4a7f6443348d3f2bebed0"
  },
  {
    "path": "research/protocol/reference/block-coordinates-java-1.21.1-sources.json",
    "bytes": 17987,
    "sha256": "38208ab34dbcf4ac26ebd97bab05985035efbbceaeb42ad45a25dfa2d2a26882"
  }
]);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const reference = path.join(root, 'research/protocol/reference');
const stem = 'block-coordinates-java-1.21.1';
for (const artifact of fixedArtifacts) verify(path.join(root, artifact.path), artifact);
const sources = /** @type {Sources} */ (JSON.parse(fs.readFileSync(path.join(reference, stem + '-sources.json'), 'utf8')));
assert.equal(sources.minecraftVersion, '1.21.1');
assert.equal(sources.brigadierVersion, '1.3.10');
assert.equal(sources.scope.caseCount, 136);
assert.equal(sources.runtime.coreClasses.length, 18);
assert.ok(sources.runtime.coreClasses.every(entry => entry.major === 65));
assert.equal(sources.notices.length, 5);
assert.equal(sources.scope.legalInitialCursorsOnly, true);
assert.equal(sources.scope.rawStringsOnly, true);
for (const key of ['fullConsumption', 'trim', 'coordinateEvaluation', 'blockLoadingChecks', 'worldBoundsChecks', 'serverStarted']) {
  assert.equal(/** @type {Record<string, unknown>} */ (sources.scope)[key], false);
}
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
assert.equal(rows.length, 136);
assert.equal(expected.length, rows.length);
assert.equal(new Set(rows.map(row => row.name)).size, rows.length);
assert.ok(rows.every((row, index) => row.name === expected[index].name && row.raw === expected[index].raw && row.cursor === expected[index].initialCursor));
assert.ok(rows.every(row => typeof row.raw === 'string' && Number.isInteger(row.cursor) && row.cursor >= 0 && row.cursor <= row.raw.length));
const cwd = path.join(tmpdir(), 'craftbody-reference/block-coordinates-java-1.21.1-replay');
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
run(option('--javac'), ['--release', '17', '-encoding', 'UTF-8', '-cp', classpath, '-d', classes, path.join(root, 'research/protocol/probes/BlockCoordinatesProbe.java')], undefined, 'compile.stderr.txt');
const identity = /** @type {RuntimeIdentity} */ (JSON.parse(run(option('--java'), ['-cp', classpath, 'craftbody.research.BlockCoordinatesProbe', '--identity'], undefined, 'identity.stderr.txt')));
assert.deepEqual(identity, sources.runtime);
const actualText = run(option('--java'), ['-cp', classpath, 'craftbody.research.BlockCoordinatesProbe'], rows.map(row => JSON.stringify(row)).join('\n') + '\n', 'probe.stderr.txt');
const actual = actualText.trimEnd().split('\n').map(line => /** @type {ResultRow} */ (JSON.parse(line)));
assert.equal(actual.length, rows.length);
for (let i = 0; i < actual.length; i++) assert.equal(JSON.stringify(actual[i]), JSON.stringify(expected[i]), '官方参考差异：' + rows[i].name);
assert.equal(actualText, expectedText, '官方参考序列化字节存在差异');
/** @type {Record<string, number>} */
const statuses = {};
/** @type {Record<string, number>} */
const compiledKinds = {};
for (const row of actual) {
  statuses[row.status] = (statuses[row.status] ?? 0) + 1;
  if (row.compiled) compiledKinds[row.compiled.kind] = (compiledKinds[row.compiled.kind] ?? 0) + 1;
}
const nonzeroInitialCursors = rows.filter(row => row.cursor !== 0).length;
const successWithRemaining = actual.filter(row => row.status === 'success' && row.remaining !== '').length;
assert.deepEqual(statuses, sources.scope.statuses);
assert.deepEqual(compiledKinds, sources.scope.compiledKinds);
assert.equal(nonzeroInitialCursors, sources.scope.nonzeroInitialCursors);
assert.equal(successWithRemaining, sources.scope.successWithRemaining);
const report = { minecraftVersion: sources.minecraftVersion, brigadierVersion: sources.brigadierVersion, caseCount: rows.length, matched: actual.length, coreClasses: identity.coreClasses.length, statuses, compiledKinds, nonzeroInitialCursors, successWithRemaining, serverStarted: false };
fs.writeFileSync(path.join(cwd, 'actual.jsonl'), actualText, 'utf8');
fs.writeFileSync(path.join(cwd, 'identity.json'), JSON.stringify(identity, null, 2) + '\n', 'utf8');
fs.writeFileSync(path.join(cwd, 'report.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
process.stdout.write(JSON.stringify(report, null, 2) + '\n');
