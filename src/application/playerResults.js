import { Ajv2020 } from 'ajv/dist/2020.js';
import { playerCatalog, findPlayerIntent } from '../contracts/player-catalog.js';
import { playerOutputSchema, playerIntentOutputSchema, copyAcceptedOperation } from '../contracts/player-results.js';
import { snapshotBoundedJson } from '../contracts/bounded-json.js';
const ajv = new Ajv2020({ strict: true });
const knownTools = new Set(playerCatalog.tools.map(tool => tool.name));
/** @type {Map<string,import('ajv').ValidateFunction>} */ const tools = new Map();
/** @type {Map<string,import('ajv').ValidateFunction>} */ const intents = new Map();
/** @param {string} name @param {unknown} value @param {string} [intent] */
export function validatePlayerResult(name, value, intent) {
  const projected = snapshotBoundedJson(value);
  let validate;
  if (intent !== undefined) {
    if (typeof name === 'string' && typeof intent === 'string' && findPlayerIntent(name, intent)) {
      const key = name + '.' + intent;
      validate = intents.get(key);
      if (!validate) { validate = ajv.compile(playerIntentOutputSchema(name, intent)); intents.set(key, validate); }
    }
  } else if (knownTools.has(name)) {
    validate = tools.get(name);
    if (!validate) { validate = ajv.compile(playerOutputSchema(name)); tools.set(name, validate); }
  }
  if (!validate || !validate(projected)) throw new TypeError('玩家结果不符合公开输出契约。');
  return projected;
}


/** 传输只从自己的应用实例读取已受理关联；失败时保留unknown而不猜测引用。
 * @param {import('../contracts/player-application.js').PlayerApplicationPort} application @param {string} requestKey */
export function readAcceptedOperation(application, requestKey) {
  try { return copyAcceptedOperation(application.getAcceptedOperation?.(requestKey)); }
  catch { return null; }
}
