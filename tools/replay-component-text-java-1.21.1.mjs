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
/** @typedef {{name: string, mode?: string}} InputRow */
/** @typedef {{name: string, steps?: ResultRow[], expandStatus?: string, [key: string]: unknown}} ResultRow */
/** @typedef {{minecraftVersion: string, runtime: unknown, client: Digest, mappings: Digest, libraries: LibraryIdentity[], notices: FileIdentity[], artifacts: FileIdentity[], scope: {caseCount: number, statuses: Record<string, number>, expansionCalls: number, expansionErrors: number}}} Sources */

const fixedArtifacts = Object.freeze([
  {
    "path": "research/protocol/probes/ComponentTextProbe.java",
    "bytes": 17151,
    "sha256": "177c468e8e89322e06bdd03b09e32a0bcbb8b33b44d264e1fdde916ac8e19e1b"
  },
  {
    "path": "research/protocol/reference/component-text-java-1.21.1-inputs.json",
    "bytes": 168437,
    "sha256": "52ece84bfd5518196b6da374e0e9066bae4a3a5c6c988dc0f5a4057eff7527b0"
  },
  {
    "path": "research/protocol/reference/component-text-java-1.21.1-results.jsonl",
    "bytes": 1860226,
    "sha256": "3094306bacdd7bf48e0e6a18c408b1afb192673f1f159d2a26419576c2ef08c5"
  },
  {
    "path": "research/protocol/reference/component-text-java-1.21.1-sources.json",
    "bytes": 20947,
    "sha256": "a5607d93132d77d64faa2417e591ec22815dae9f1561a13e34f8d882bc8a1281"
  }
]);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const reference = path.join(root, 'research/protocol/reference');
const stem = 'component-text-java-1.21.1';
/** @param {Uint8Array} bytes */
function decode(bytes) {return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}
for (const artifact of fixedArtifacts) verify(path.join(root, artifact.path), artifact);
const sources = /** @type {Sources} */ (JSON.parse(decode(fs.readFileSync(path.join(reference, stem + '-sources.json')))));
assert.equal(sources.minecraftVersion, '1.21.1');
assert.equal(sources.scope.caseCount, 280);
/** @type {Map<string, string>} */
const options = new Map();
for (let i = 2; i < process.argv.length; i += 2) {
  const key = process.argv[i];
  const value = process.argv[i + 1];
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
const rows = /** @type {InputRow[]} */ (JSON.parse(decode(fs.readFileSync(path.join(reference, stem + '-inputs.json')))));
const expectedBytes = fs.readFileSync(path.join(reference, stem + '-results.jsonl')),expectedText=decode(expectedBytes);
assert.ok(expectedText.endsWith('\n')&&!expectedText.includes('\r'));
const expected = expectedText.trimEnd().split('\n').map(line => /** @type {ResultRow} */ (JSON.parse(line)));
assert.equal(rows.length, 280);
assert.equal(rows.length, sources.scope.caseCount);
assert.equal(expected.length, rows.length);
assert.equal(new Set(rows.map(row => row.name)).size, rows.length);
assert.ok(rows.every((row, i) => row.name === expected[i].name));
const cwd = path.join(tmpdir(), 'craftbody-reference/component-text-java-1.21.1-replay');
fs.mkdirSync(cwd, { recursive: true });
const classes=fs.mkdtempSync(path.join(cwd,'classes-'));
const env={...process.env};for(const key of Object.keys(env))if(['CLASSPATH','JAVA_TOOL_OPTIONS','JDK_JAVA_OPTIONS','_JAVA_OPTIONS'].includes(key.toUpperCase()))delete env[key];
const classpath = [classes, option('--client'), ...sources.libraries.map(library => path.join(option('--libraries'), library.name))].join(path.delimiter);
/** @param {string} command @param {string[]} args @param {string | undefined} input @param {string | undefined} stderrName */
function run(command, args, input, stderrName) {
  const result = spawnSync(command, args, { cwd, env, input, timeout:120000, maxBuffer: 64 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] });
  if (stderrName) fs.writeFileSync(path.join(cwd, stderrName), result.stderr ?? Buffer.alloc(0));
  if (result.error) throw result.error;
  assert.equal(result.status, 0, '参考进程失败：' + command + '\n' + result.stderr);
  assert.equal(result.signal,null);return result.stdout??Buffer.alloc(0);
}
run(option('--javac'), ['--release','17','-encoding', 'UTF-8', '-cp', classpath, '-d', classes, path.join(root, 'research/protocol/probes/ComponentTextProbe.java')], undefined, 'compile.stderr.txt');
assert.equal(fs.readFileSync(path.join(classes,'craftbody/research/ComponentTextProbe.class')).readUInt16BE(6),61);
const identity = JSON.parse(decode(run(option('--java'), ['-cp', classpath, 'craftbody.research.ComponentTextProbe', '--identity'], undefined, 'identity.stderr.txt')));
assert.deepEqual(identity, sources.runtime);
const actualBytes=Buffer.from(decode(run(option('--java'), ['-cp', classpath, 'craftbody.research.ComponentTextProbe'], rows.map(row => JSON.stringify(row)).join('\n') + '\n', 'probe.stderr.txt')).replace(/\r\n/g,'\n'));
const actualText=decode(actualBytes);assert.ok(actualText.endsWith('\n')&&!actualText.includes('\r'));
const actual = actualText.trimEnd().split('\n').map(line => /** @type {ResultRow} */ (JSON.parse(line)));
assert.equal(actual.length, rows.length);
for (let i = 0; i < actual.length; i++) assert.equal(JSON.stringify(actual[i]), JSON.stringify(expected[i]), '官方参考差异：' + rows[i].name);
assert.deepEqual(actualBytes,expectedBytes,'官方参考序列化字节存在差异');
/** @type {Record<string, number>} */
const statuses = {};
let expanded = 0, expansionErrors = 0;
for (const result of actual) {
  for (const phase of ['context', 'input', 'decode', 'construction', 'encode', 'expand']) {
    const status = result[phase + 'Status'];
    if (typeof status === 'string') statuses[phase + '.' + status] = (statuses[phase + '.' + status] ?? 0) + 1;
  }
  for (const step of result.steps ?? [result]) {
    if (step.expandStatus) expanded++;
    if (step.expandStatus === 'hardException') expansionErrors++;
  }
}
assert.deepEqual(statuses, sources.scope.statuses);
assert.equal(expanded, sources.scope.expansionCalls);
assert.equal(expansionErrors, sources.scope.expansionErrors);
const report = { minecraftVersion: sources.minecraftVersion, caseCount: rows.length, matched: actual.length, identity, statuses, expansionCalls: expanded, expansionErrors, serverStarted: false };
fs.writeFileSync(path.join(cwd, 'actual.jsonl'), actualText, 'utf8');
fs.writeFileSync(path.join(cwd, 'report.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
process.stdout.write(JSON.stringify(report, null, 2) + '\n');
