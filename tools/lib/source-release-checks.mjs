import { createHash } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { resolve, relative, isAbsolute } from 'node:path';

export const sourceReleaseChecks = Object.freeze(['SRC-SCOPE', 'SRC-CONTENT', 'SRC-RIGHTS', 'SRC-QUALITY', 'SRC-BUILD', 'SRC-INSTALL', 'SRC-RECOVERY', 'SRC-REVIEW']);

/** @param {any} run @param {'generationRequired'|'verified'} state */
function installedRuntime(run, state) {
  return run?.bots === 2 && run.tools === 24 && run.intents === 122 && run.realHttp === true &&
    run.devPackagesAbsent === true && run.protocolResearchPackagesAbsent === true &&
    Array.isArray(run.isolatedWorkerPids) && run.isolatedWorkerPids.length === 2 && new Set(run.isolatedWorkerPids).size === 2 &&
    run.itemRules?.http === true && run.itemRules.localItems === state &&
    (state !== 'verified' || run.itemRules.items === 1333 && run.itemRules.componentTypes === 30) &&
    run.cli?.mcpRoundTrip === true && run.cli.roles === 2 && run.cli.exitCode === 0 && run.cli.stderrBytes === 0 &&
    run.cli.localItems === state && JSON.stringify(run.cli.itemRules) === '["item","items"]' &&
    run.close?.status === 'closed' && run.close.pendingResources === 0;
}
/** 直接读取安装检查的既有输出，完整模式须在同一干净源码的实际生成前后均走通正式入口。
 * @param {Buffer} content @param {string} sourceSha256 @param {string|undefined} archiveSha256 */
function candidateInstalled(content, sourceSha256, archiveSha256) {
  let report;
  try { report = JSON.parse(content.toString('utf8')); } catch { return false; }
  return report?.sourceSha256 === sourceSha256 && typeof report.archiveSha256 === 'string' &&
    /^[0-9a-f]{64}$/.test(report.archiveSha256) && (archiveSha256 === undefined || report.archiveSha256 === archiveSha256) &&
    report.generatedLocally === true && installedRuntime(report.beforeGeneration, 'generationRequired') && installedRuntime(report.result, 'verified');
}

/** 验收记录位于交付源码之外，绑定本次完整源码摘要与实际证据文件。
 * @param {unknown} input @param {string} sourceSha256 @param {string[]} requiredChecks @param {string} evidenceDirectory @param {string} [archiveSha256] */
export async function verifySourceReleaseEvidence(input, sourceSha256, requiredChecks, evidenceDirectory, archiveSha256) {
  const receipt = /** @type {any} */ (input);
  if (!receipt || receipt.schemaVersion !== 1 || receipt.sourceSha256 !== sourceSha256 ||
      !Array.isArray(receipt.checks) || receipt.checks.length !== requiredChecks.length ||
      JSON.stringify([...requiredChecks].sort()) !== JSON.stringify([...sourceReleaseChecks].sort())) throw new Error('源码验收记录与当前候选不匹配。');
  const seen = new Set();
  for (const check of receipt.checks) {
    if (!requiredChecks.includes(check.id) || seen.has(check.id) || check.result !== 'passed' ||
        typeof check.summary !== 'string' || !check.summary.trim() || check.summary.length > 2000 ||
        !Array.isArray(check.evidence) || check.evidence.length < 1 || check.evidence.length > 16) {
      throw new Error('源码验收缺少必要通过结果或对应证据。');
    }
    seen.add(check.id);
    let installationVerified = false;
    for (const evidence of check.evidence) {
      if (typeof evidence.path !== 'string' || /[\\:\0]/.test(evidence.path) ||
          evidence.path.split('/').some(/** @param {string} part */ part => !part || part === '.' || part === '..') ||
          typeof evidence.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(evidence.sha256)) throw new Error('源码验收证据路径或摘要无效。');
      const path = resolve(evidenceDirectory, evidence.path), inside = relative(resolve(evidenceDirectory), path);
      if (!inside || inside.startsWith('..') || isAbsolute(inside)) throw new Error('源码验收证据必须位于验收记录目录内。');
      const canonical = await realpath(path), metadata = await lstat(path);
      const samePath = process.platform === 'win32' ? canonical.toLowerCase() === path.toLowerCase() : canonical === path;
      if (!samePath || !metadata.isFile() || metadata.isSymbolicLink() || metadata.size > 16777216) throw new Error('源码验收证据必须是有界的真实文件。');
      const content = await readFile(path);
      if (createHash('sha256').update(content).digest('hex') !== evidence.sha256) throw new Error('源码验收证据文件发生变化。');
      if (check.id === 'SRC-INSTALL' && candidateInstalled(content, sourceSha256, archiveSha256)) installationVerified = true;
    }
    if (check.id === 'SRC-INSTALL' && !installationVerified) throw new Error('此候选缺少从干净源码、本地生成物品数据并复验已安装入口的完整安装结果。');
  }
  return requiredChecks.map(id => receipt.checks.find(/** @param {any} check */ check => check.id === id));
}
