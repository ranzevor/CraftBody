import { readFile } from 'node:fs/promises';
import { readJson } from './contracts.mjs';
import { assertMigrationMatrix, loadExpectedMigrationMatrix } from './migration-matrix.mjs';
import { assertOptimizationCatalog } from './optimization-checks.mjs';

export async function checkMigrationMatrices() {
  const [expected, actual, catalog, sourceText] = await Promise.all([
    loadExpectedMigrationMatrix(),
    readJson(new URL('../../docs/migration/player-capability-matrix.json', import.meta.url)),
    readJson(new URL('../../docs/migration/optimization-catalog.json', import.meta.url)),
    readFile(new URL('../../docs/migration/optimizations.md', import.meta.url), 'utf8'),
  ]);
  assertMigrationMatrix(actual, expected);
  return { branches: expected.branches.length, legacy: expected.legacy.length, ...assertOptimizationCatalog(catalog, sourceText) };
}
