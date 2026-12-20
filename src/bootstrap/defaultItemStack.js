import { createComponentDecodeBudget } from '../adapters/minecraft/componentDecodeBudget.js';
import { materializeItemDefaultComponent } from '../adapters/minecraft/itemDefaultComponents.js';
import { builtinItemDefaults, readBuiltinItemPrototype } from '../rules/itemRules.js';

/** @typedef {import('../contracts/inventory-transaction.js').InventoryStack} Stack */

/** @param {string} id @returns {Stack|null} */
export function defaultPlayerStack(id){
  const item=readBuiltinItemPrototype(id);
  if(!item)return null;
  const budget=createComponentDecodeBudget();
  const components=Object.entries(item.components).map(([type,raw])=>Object.freeze({
    type,value:materializeItemDefaultComponent(type,raw,budget,builtinItemDefaults)
  }));
  return Object.freeze({id,count:1,components:Object.freeze(components)});
}
