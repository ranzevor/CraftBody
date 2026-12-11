import { writeFile, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { assertMigrationMatrix, loadExpectedMigrationMatrix } from './lib/migration-matrix.mjs';
import { assertArchivedRegistrations } from './lib/migration-source.mjs';
import { assertOptimizationCatalog, buildOptimizationCatalog } from './lib/optimization-checks.mjs';

try {
  const args = process.argv.slice(2);
  const write = args[0] === '--write';
  if (write) args.shift();
  if (args.length && (args.length !== 2 || args[0] !== '--source-root' || !args[1])) throw new Error('支持 --write 与 --source-root 来源目录；省略 --write 时核对已保存矩阵。');
  const expected = await loadExpectedMigrationMatrix();
  if (args.length) {
    const [singleBot, gateway] = await Promise.all(['src/index.js', 'src/multiBotIndex.js'].map(path => readFile(resolve(args[1], path), 'utf8')));
    const sources = assertArchivedRegistrations(singleBot, gateway);
    process.stdout.write(`归档入口核对通过：${sources.singleBot} 个单Bot工具、${sources.gateway} 个固定网关工具。\n`);
  }
  const target = new URL('../docs/migration/player-capability-matrix.json', import.meta.url);
  const optimizationText = await readFile(new URL('../docs/migration/optimizations.md', import.meta.url), 'utf8');
  const optimizationTarget = new URL('../docs/migration/optimization-catalog.json', import.meta.url);
  const optimizations = buildOptimizationCatalog(optimizationText);
  if (write) await writeFile(target, `${JSON.stringify(expected, null, 2)}\n`);
  else assertMigrationMatrix(JSON.parse(await readFile(target, 'utf8')), expected);
  if (write) await writeFile(optimizationTarget, `${JSON.stringify(optimizations, null, 2)}\n`);
  else assertOptimizationCatalog(JSON.parse(await readFile(optimizationTarget, 'utf8')), optimizationText);
  process.stdout.write(`迁移要求${write ? '已生成' : '核对通过'}：${expected.branches.length} 意图、${expected.legacy.length} 项玩家去向映射。\n`);
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
