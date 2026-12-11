import { createComponentDecodeBudget, componentDecodeLimits } from './componentDecodeBudget.js';
import { isComponentCodecDataError } from './componentCodecControl.js';
import { decodeRegistryEntry, supportedRegistryCodecs, UnsupportedRegistryCodecError } from './registryEntryCodec.js';
import { synchronizedRegistryIds, configurationRegistryLimits } from './configurationRegistry.js';

/** 配置封存后构造同一代次的索引和已验证规则，索引存在与语义完成分别表达。
 * @param {import('./configurationRegistry.js').RegistrySnapshot} source
 * @param {import('../../contracts/server-tags.js').BuiltInRegistryCatalog} catalog
 * @param {import('../../contracts/item-rules.js').BuiltinItemDefaultsPort} [itemDefaults] */
export function createRegistryRules(source, catalog, itemDefaults) {
  /** @type {Map<string,readonly string[]>} */ const references = new Map();
  /** @type {Map<string,ReadonlySet<string>>} */ const referenceSets = new Map();
  for (const registryRef of catalog.registryRefs) {
    const entries = catalog.entriesByRegistry(registryRef);
    if (entries !== null) references.set(registryRef, entries);
  }
  for (const table of source.tables) references.set(table.id, Object.freeze(table.entries.map(entry => entry.key)));
  for (const [registryRef, entries] of references) referenceSets.set(registryRef, new Set(entries));
  /** @type {Map<string,ReadonlyMap<string,unknown>>} */ const rules = new Map();
  /** @type {Readonly<{registryRef:string,entries:number,validated:number,invalid:number,unsupported:number}>[]} */ const tables = [];
  let totalNodes = 0, totalTextBytes = 0, totalSteps = 0;
  for (const table of source.tables) {
    /** @type {Map<string,unknown>} */ const values = new Map();
    let invalid = 0, unsupported = 0;
    if (!supportedRegistryCodecs.includes(table.id)) unsupported = table.entries.length;
    else for (const entry of table.entries) {
      const budget = createComponentDecodeBudget({
        maxNodes: Math.min(componentDecodeLimits.maxNodes, configurationRegistryLimits.maxNodes - totalNodes),
        maxTextBytes: Math.min(componentDecodeLimits.maxTextBytes, configurationRegistryLimits.maxTextBytes - totalTextBytes),
        maxSteps: componentDecodeLimits.maxSteps - totalSteps
      });
      try {
        values.set(entry.key, decodeRegistryEntry(table.id, entry.value,
          (registryRef, entryRef) => referenceSets.get(registryRef)?.has(entryRef) === true, budget,
          {hasRegistry: registryRef => referenceSets.has(registryRef), itemDefaults}));
      } catch (error) {
        if (error instanceof UnsupportedRegistryCodecError) unsupported++;
        else if (isComponentCodecDataError(error)) invalid++;
        else throw error;
      }
      const usage = budget.usage();
      totalNodes += usage.nodes;
      totalTextBytes += usage.textBytes;
      totalSteps += usage.steps;
    }
    rules.set(table.id, values);
    tables.push(Object.freeze({ registryRef: table.id, entries: table.entries.length, validated: values.size, invalid, unsupported }));
  }
  const complete = synchronizedRegistryIds.every(id => {
    const table = tables.find(table => table.registryRef === id);
    return table !== undefined && supportedRegistryCodecs.includes(id) && table.invalid === 0 && table.unsupported === 0;
  });
  const coverage = Object.freeze({ configurationEpoch: source.configurationEpoch, complete,
    entries: tables.reduce((sum, table) => sum + table.entries, 0),
    validated: tables.reduce((sum, table) => sum + table.validated, 0),
    invalid: tables.reduce((sum, table) => sum + table.invalid, 0),
    unsupported: tables.reduce((sum, table) => sum + table.unsupported, 0), tables: Object.freeze(tables) });
  return Object.freeze({ coverage,
    entriesByRegistry: /** @param {string} registryRef */ registryRef => references.get(registryRef) ?? null,
    read: /** @param {string} registryRef @param {string} entryRef */ (registryRef, entryRef) => rules.get(registryRef)?.get(entryRef) ?? null
  });
}
