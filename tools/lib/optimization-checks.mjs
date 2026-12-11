import { deepStrictEqual, ok } from 'node:assert';
import { readDesignTable } from './migration-matrix.mjs';
import { optimizationIdentities, executionPolicyIdentities } from './migration-baselines.mjs';

const groups = [
  { id: 'planning', name: '规划与路径图' },
  { id: 'search-execution-handoff', name: '搜索与执行交接' },
  { id: 'physics-construction', name: '物理与施工' },
  { id: 'perception-composition', name: '感知与业务组合' },
  { id: 'viewer-synchronization', name: 'Viewer 与同步' },
];

const sourceDocument = 'docs/migration/optimizations.md';

/** @param {string} sourceText */
export function buildOptimizationCatalog(sourceText) {
  const rows = groups.flatMap((group) => readDesignTable(sourceText, group.name, '策略').map((row) => ({ row, group: group.id })));
  deepStrictEqual(rows.map(({ row }) => row.name), optimizationIdentities.map(([, name]) => name), '优化策略身份或顺序不匹配。');
  const policies = readDesignTable(sourceText, '运行策略与执行约束', '规则');
  deepStrictEqual(policies.map((row) => [row.name, row.cells[1]]), executionPolicyIdentities.map(([, name, requirement]) => [name, requirement]), '执行约束定义不匹配。');
  return {
    catalogVersion: 2,
    gameVersion: '1.21.1',
    sourceDocument,
    groups,
    policyRefs: policies.map((row, index) => ({ id: executionPolicyIdentities[index][0], name: row.name, sourceDocument, documentLine: row.line, requirement: row.cells[1] })),
    strategies: rows.map(({ row, group }, index) => ({ id: optimizationIdentities[index][0], name: row.name, group, documentLine: row.line, targetResponsibility: row.cells[1], behaviorAcceptance: row.cells[2] })),
  };
}

/**
 * @param {any} catalog
 * @param {string} sourceText
 */
export function assertOptimizationCatalog(catalog, sourceText) {
  const expected = buildOptimizationCatalog(sourceText);
  deepStrictEqual(Object.keys(catalog).sort(), Object.keys(expected).sort(), '优化清单字段不匹配。');
  deepStrictEqual(catalog.strategies.map(/** @param {any} strategy */ (strategy) => [strategy.id, strategy.name]), optimizationIdentities, '优化策略语义ID或身份改变。');
  const ids = catalog.strategies.map(/** @param {any} strategy */ (strategy) => strategy.id);
  ok(new Set(ids).size === ids.length && ids.every(/** @param {string} id */ (id) => /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(id)), '优化ID重复或无效。');
  deepStrictEqual(catalog, expected, '优化职责、执行约束或行为验收与定义不同。');
  return { strategies: expected.strategies.length };
}
