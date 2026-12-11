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
/** @typedef {{minecraftVersion: string, runtime: unknown, client: Digest, mappings: Digest, libraries: LibraryIdentity[], notices: FileIdentity[], artifacts: FileIdentity[], scope: {caseCount: number, statuses: Record<string, number>, partialCount: number, factoryCalls: number, supplierCalls: number}}} Sources */

const fixedArtifacts = Object.freeze([
  {
    "path": "research/protocol/probes/ComponentHoverProbe.java",
    "bytes": 15611,
    "sha256": "d1f3600ff13a5e956fad84447c74ee15fc544b818d4b7c9903ff530c0c7e3fe6"
  },
  {
    "path": "research/protocol/probes/StyleEventsProbe.java",
    "bytes": 17415,
    "sha256": "71178dd0dcf60f6a2102e583aec70fc1e7b313bf1e7f1d816800d6947187ece4"
  },
  {
    "path": "research/protocol/probes/ComponentTextProbe.java",
    "bytes": 17151,
    "sha256": "177c468e8e89322e06bdd03b09e32a0bcbb8b33b44d264e1fdde916ac8e19e1b"
  },
  {
    "path": "research/protocol/probes/ComponentDomainProbe.java",
    "bytes": 10055,
    "sha256": "2f41dfc5cbd538e5a10c00d753e738269b76758df3d72b8457094fbebf2c2500"
  },
  {
    "path": "research/protocol/reference/component-hover-java-1.21.1-inputs.json",
    "bytes": 147619,
    "sha256": "08cba473719688617351bf0daa5151fdb5b68ce4abca1adc53c06ad5225b5c47"
  },
  {
    "path": "research/protocol/reference/component-hover-java-1.21.1-results.jsonl",
    "bytes": 366357,
    "sha256": "45e3acf384c08c22c3fbfd8a5c070859dbbea863507c2fcd93f7bb1b64baaea4"
  },
  {
    "path": "research/protocol/reference/component-hover-java-1.21.1-sources.json",
    "bytes": 24903,
    "sha256": "8808cd566e8616e4b14aa0d634b3e73f71c9806410960bae6eb0bd6fbabc83c6"
  }
]);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const reference = path.join(root, 'research/protocol/reference');
const stem = 'component-hover-java-1.21.1';
/** @param {Uint8Array} bytes */
function decode(bytes) {return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}
for (const artifact of fixedArtifacts) verify(path.join(root, artifact.path), artifact);
const sources = /** @type {Sources} */ (JSON.parse(decode(fs.readFileSync(path.join(reference, stem + '-sources.json')))));
assert.equal(sources.minecraftVersion, '1.21.1');
assert.equal(sources.scope.caseCount, 584);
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
assert.equal(rows.length, 584);
assert.equal(rows.length, sources.scope.caseCount);
assert.equal(expected.length, rows.length);
assert.equal(new Set(rows.map(row => row.name)).size, rows.length);
assert.ok(rows.every((row, i) => row.name === expected[i].name));
const cwd = path.join(tmpdir(), 'craftbody-reference/component-hover-java-1.21.1-replay');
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
run(option('--javac'), ['--release','17','-encoding', 'UTF-8', '-cp', classpath, '-d', classes, ...['ComponentHoverProbe','ComponentTextProbe','StyleEventsProbe'].map(name=>path.join(root,'research/protocol/probes/'+name+'.java'))], undefined, 'compile.stderr.txt');
assert.equal(fs.readFileSync(path.join(classes,'craftbody/research/ComponentHoverProbe.class')).readUInt16BE(6),61);
const identity = JSON.parse(decode(run(option('--java'), ['-cp', classpath, 'craftbody.research.ComponentHoverProbe', '--identity'], undefined, 'identity.stderr.txt')));
assert.deepEqual(identity, sources.runtime);
const actualBytes=Buffer.from(decode(run(option('--java'), ['-cp', classpath, 'craftbody.research.ComponentHoverProbe'], rows.map(row => JSON.stringify(row)).join('\n') + '\n', 'probe.stderr.txt')).replace(/\r\n/g,'\n'));
const actualText=decode(actualBytes);assert.ok(actualText.endsWith('\n')&&!actualText.includes('\r'));
const actual = actualText.trimEnd().split('\n').map(line => /** @type {ResultRow} */ (JSON.parse(line)));
assert.equal(actual.length, rows.length);
for (let i = 0; i < actual.length; i++) assert.equal(JSON.stringify(actual[i]), JSON.stringify(expected[i]), '官方参考差异：' + rows[i].name);
assert.deepEqual(actualBytes,expectedBytes,'官方参考序列化字节存在差异');
/** @type {Record<string, number>} */
const statuses = {};
let partialCount=0,factoryCalls=0,supplierCalls=0;
for(const result of actual){
  for(const phase of ['context','input','decode','snapshot']){
    const status=result[phase+'Status'];
    if(typeof status==='string')statuses[phase+'.'+status]=(statuses[phase+'.'+status]??0)+1;
  }
  assert.equal(result.inputStatus,'success');assert.equal(result.snapshotStatus,undefined);
  if(result.hasPartial)partialCount++;
  assert.equal(typeof result.factoryCalls,'number');assert.equal(typeof result.supplierCalls,'number');
  factoryCalls+=/** @type {number} */(result.factoryCalls);supplierCalls+=/** @type {number} */(result.supplierCalls);
}
assert.deepEqual(statuses,sources.scope.statuses);
assert.equal(partialCount,52);assert.equal(partialCount,sources.scope.partialCount);
assert.equal(factoryCalls,2);assert.equal(factoryCalls,sources.scope.factoryCalls);
assert.equal(supplierCalls,2);assert.equal(supplierCalls,sources.scope.supplierCalls);
const report={minecraftVersion:sources.minecraftVersion,caseCount:rows.length,matched:actual.length,statuses,partialCount,factoryCalls,supplierCalls,jsonlBytes:'match'};
fs.writeFileSync(path.join(cwd,'actual.jsonl'),actualBytes);
fs.writeFileSync(path.join(cwd,'report.json'),JSON.stringify(report,null,2)+'\n');
process.stdout.write(JSON.stringify(report)+'\n');
