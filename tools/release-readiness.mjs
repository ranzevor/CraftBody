import { readFile, access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { createPlayerApplication } from '../src/application/playerTools.js';
import { verifySourceArchive } from './lib/source-distribution.mjs';
import { verifySourceReleaseEvidence, sourceReleaseChecks } from './lib/source-release-checks.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
/** @param {string} path */
const json = async path => JSON.parse(await readFile(resolve(root, path), 'utf8'));

try {
  const args = process.argv.slice(2);
  /** @type {Record<string,string>} */ const options = {};
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index];
    if (!['--archive', '--evidence'].includes(key) || !args[index + 1] || options[key]) {
      throw new Error('用法：release-readiness.mjs --archive 源码归档 --evidence 验收记录。');
    }
    options[key] = args[index + 1];
  }
  const [pkg, project, requirements] = await Promise.all([json('package.json'), json('project.json'), json('docs/requirements.json')]);
  const scope = requirements.initialSourceRelease;
  if (pkg.version !== '0.1.0' || pkg.license !== 'Apache-2.0' || project.releaseKind !== 'initial-source' ||
      project.releaseScope !== 'docs/release-v0.1.0.md' || scope?.version !== pkg.version || scope.kind !== 'initial-source') {
    throw new Error('初始源码版的范围、版本或许可元数据不一致。');
  }
  await access(resolve(root, project.releaseScope));
  await access(resolve(root, 'LICENSE'));
  if (JSON.stringify([...scope.requiredChecks].sort()) !== JSON.stringify([...sourceReleaseChecks].sort())) {
    throw new Error('初始源码版必须保留完整的源码验收集合。');
  }
  const application = createPlayerApplication({ bots: [], allowedBotNames: [], defaultBotName: null });
  let capability;
  try {
    capability = await application.call('get_game_context', { intent: 'capabilities' }, {
      requestKey: 'release-capability-read', signal: new AbortController().signal
    });
  } finally { await application.dispose(); }
  const data = capability.kind === 'result' && capability.outcome === 'achieved' ? capability.data : null;
  if (!data || !Array.isArray(data.tools)) throw new Error('实际玩家能力目录读取失败。');
  const intents = data.tools.flatMap(tool => tool.intents.map((/** @type {any} */ intent) => ({ ...intent, name: tool.name + '.' + intent.intent })));
  const implemented = intents.filter(intent => intent.implementation === 'implemented').map(intent => intent.name).sort();
  if (JSON.stringify(implemented) !== JSON.stringify([...scope.implementedIntents].sort())) throw new Error('源码版声明的意图与实际处理器不一致。');
  /** @type {string[]} */ const blockers = [];
  let archive = null;
  /** @type {any[]} */ let checks = [];
  if (!options['--archive']) blockers.push('缺少当前源码归档。');
  else archive = await verifySourceArchive(resolve(options['--archive']), { sourceRoot: root });
  if (!options['--evidence']) blockers.push('缺少绑定当前源码的验收记录。');
  else if (archive) {
    const evidencePath = resolve(options['--evidence']);
    const evidence = JSON.parse(await readFile(evidencePath, 'utf8'));
    checks = await verifySourceReleaseEvidence(evidence, archive.manifest.sourceSha256, scope.requiredChecks, dirname(evidencePath), archive.archiveSha256);
  }
  const sourceReleaseReady = blockers.length === 0;
  process.stdout.write(JSON.stringify({
    project: project.name, version: pkg.version, kind: project.releaseKind,
    status: sourceReleaseReady ? 'ready-for-review' : 'blocked', sourceReleaseReady, published: false,
    sourceSha256: archive?.manifest.sourceSha256 ?? null, archiveSha256: archive?.archiveSha256 ?? null,
    checks: checks.map(check => ({ id: check.id, result: check.result, summary: check.summary })), blockers,
    product: { ready: false, tools: data.tools.length, intents: intents.length, implemented: implemented.length,
      gameVerified: intents.filter(intent => intent.gameVerification === 'verified').length,
      remainingIntents: intents.length - implemented.length, scope: 'docs/acceptance.md' }
  }, null, 2) + '\n');
  process.exitCode = sourceReleaseReady ? 0 : 1;
} catch (error) {
  process.stderr.write((error instanceof Error ? error.message : String(error)) + '\n');
  process.exitCode = 1;
}
