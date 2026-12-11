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
/** @typedef {{name: string, input: string[]}} InputRow */
/** @typedef {{name: string, operation?: string, phase?: string, exception?: string, class?: string, viewSuccess?: boolean}} ResultRow */
/** @typedef {{coreClasses: {resource: string, major: number, bytes: number, sha256: string}[], [key: string]: unknown}} RuntimeIdentity */
/** @typedef {{minecraftVersion: string, dfuVersion: string, runtime: RuntimeIdentity, client: Digest, mappings: Digest, libraries: LibraryIdentity[], notices: FileIdentity[], artifacts: FileIdentity[], scope: {caseCount: number, groups: Record<string, number>, operationReturnedCount: number, fullyObservedCount: number, classCounts: Record<string, number>, hardExceptionPhases: Record<string, number>}}} Sources */

const fixedArtifacts = Object.freeze([
  {
    "path": "research/protocol/probes/NbtCreateListProbe.java",
    "bytes": 7439,
    "sha256": "05a12703f66c7ee9bd087d309dd8867ecde3b6f5478dae4cee6857fe268a3823"
  },
  {
    "path": "research/protocol/reference/nbt-create-list-java-1.21.1-inputs.json",
    "bytes": 1326,
    "sha256": "ba934d66cd5d4eb45f9b483354692ea5ab4b32950d33f1c45f9a9e105f858445"
  },
  {
    "path": "research/protocol/reference/nbt-create-list-java-1.21.1-results.jsonl",
    "bytes": 2746,
    "sha256": "3e4dee6eaade3c307c1c338580eefad99d59f72c35367433e80fd3b8fc803163"
  },
  {
    "path": "research/protocol/reference/nbt-create-list-java-1.21.1-sources.json",
    "bytes": 24503,
    "sha256": "cd8e9d4d1deb7600a30b5cebff354afb420015e709aa278d4deaa2d7570f98d4"
  }
]);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const reference = path.join(root, 'research/protocol/reference');
const stem = 'nbt-create-list-java-1.21.1';
for (const artifact of fixedArtifacts) verify(path.join(root, artifact.path), artifact);
const sources = /** @type {Sources} */ (JSON.parse(fs.readFileSync(path.join(reference, stem + '-sources.json'), 'utf8')));
assert.equal(sources.minecraftVersion, '1.21.1');
assert.equal(sources.dfuVersion, '8.0.16');
assert.equal(sources.scope.caseCount, 17);
assert.equal(sources.runtime.coreClasses.length, 49);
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
assert.equal(rows.length, 17);
assert.equal(expected.length, rows.length);
assert.equal(new Set(rows.map(row => row.name)).size, rows.length);
assert.ok(rows.every((row, index) => row.name === expected[index].name));
const cwd = path.join(tmpdir(), 'craftbody-reference/nbt-create-list-java-1.21.1-replay');
const classes = path.join(cwd, 'classes');
fs.mkdirSync(classes, { recursive: true });
const classpath = [classes, option('--client'), ...sources.libraries.map(library => path.join(option('--libraries'), library.name))].join(path.delimiter);
/** @param {string} command @param {string[]} args @param {string | undefined} input @param {string} stderrName */
function run(command, args, input, stderrName) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', input, maxBuffer: 16 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] });
  fs.writeFileSync(path.join(cwd, stderrName), result.stderr ?? '', 'utf8');
  if (result.error) throw result.error;
  assert.equal(result.status, 0, '参考进程失败：' + command + '\n' + result.stderr);
  const output = result.stdout ?? '';
  assert.ok(!output.includes('\r'), '参考输出必须使用 LF 换行');
  return output;
}
run(option('--javac'), ['--release', '17', '-encoding', 'UTF-8', '-cp', classpath, '-d', classes, path.join(root, 'research/protocol/probes/NbtCreateListProbe.java')], undefined, 'compile.stderr.txt');
const identity = /** @type {RuntimeIdentity} */ (JSON.parse(run(option('--java'), ['-cp', classpath, 'craftbody.research.NbtCreateListProbe', '--identity'], undefined, 'identity.stderr.txt')));
assert.deepEqual(identity, sources.runtime);
const actualText = run(option('--java'), ['-cp', classpath, 'craftbody.research.NbtCreateListProbe'], rows.map(row => JSON.stringify(row)).join('\n') + '\n', 'probe.stderr.txt');
const actual = actualText.trimEnd().split('\n').map(line => /** @type {ResultRow} */ (JSON.parse(line)));
assert.equal(actual.length, rows.length);
for (let i = 0; i < actual.length; i++) assert.equal(JSON.stringify(actual[i]), JSON.stringify(expected[i]), '官方参考差异：' + rows[i].name);
assert.equal(actualText, expectedText, '官方参考序列化字节存在差异');
/** @type {Record<string, number>} */
const groups = {};
/** @type {Record<string, number>} */
const classCounts = {};
/** @type {Record<string, number>} */
const hardExceptionPhases = {};
let operationReturnedCount = 0, fullyObservedCount = 0;
for (let i = 0; i < actual.length; i++) {
  const row = actual[i], group = rows[i].name.split('.')[0];
  groups[group] = (groups[group] ?? 0) + 1;
  if (row.operation === 'returned') operationReturnedCount++;
  if (row.viewSuccess === true && row.phase === undefined) fullyObservedCount++;
  if (row.class) classCounts[row.class] = (classCounts[row.class] ?? 0) + 1;
  if (row.exception) {
    assert.ok(row.phase, '官方硬异常缺少发生阶段：' + row.name);
    hardExceptionPhases[row.phase] = (hardExceptionPhases[row.phase] ?? 0) + 1;
  }
}
assert.deepEqual(groups, sources.scope.groups);
assert.equal(operationReturnedCount, sources.scope.operationReturnedCount);
assert.equal(fullyObservedCount, sources.scope.fullyObservedCount);
assert.deepEqual(classCounts, sources.scope.classCounts);
assert.deepEqual(hardExceptionPhases, sources.scope.hardExceptionPhases);
assert.ok(!/[\uD800-\uDFFF]/.test(actualText), 'JSON 输出不能包含未转义的代理单元');
const report = { minecraftVersion: sources.minecraftVersion, dfuVersion: sources.dfuVersion, caseCount: rows.length,
  matched: actual.length, lfBytesMatched: true, coreClasses: identity.coreClasses.length, groups, operationReturnedCount,
  fullyObservedCount, classCounts, hardExceptionPhases, serverStarted: false };
fs.writeFileSync(path.join(cwd, 'actual.jsonl'), actualText, 'utf8');
fs.writeFileSync(path.join(cwd, 'report.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
process.stdout.write(JSON.stringify(report, null, 2) + '\n');
