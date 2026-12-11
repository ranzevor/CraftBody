import source from './player-tool-catalog.json' with { type: 'json' };
import { deepFreeze } from './immutable.js';

export const playerCatalog = deepFreeze(source);

/**
 * @param {string} name
 * @param {string} intent
 */
export function findPlayerIntent(name, intent) {
  const tool = playerCatalog.tools.find((entry) => entry.name === name);
  return tool?.intents.find((entry) => entry.intent === intent) ?? null;
}

/** 目录声明不代表对应游戏能力已经实现或验收。 */
export function describePlannedCapabilities() {
  return deepFreeze(playerCatalog.tools.map((tool) => ({
    name: tool.name,
    intents: tool.intents.map((entry) => ({ ...entry, availability: 'unverified' })),
  })));
}
