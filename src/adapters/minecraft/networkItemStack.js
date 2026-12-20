import { Buffer } from 'node:buffer';
import { types } from 'node:util';
import { requireComponentDecodeBudget } from './componentDecodeBudget.js';
import { requireNetworkItemSources } from './networkItemSources.js';
import { createComponentDomainOps } from './componentDomainOps.js';
import { decodeComponentDomain, requireCompleteComponentDomain, inheritComponentDomainStyle } from './componentDomain.js';
import { parseComponentJson } from './componentJson.js';
import { decodeComponentStyle } from './componentStyle.js';
import { minecraftBuiltInRegistryCatalog } from './builtInRegistryData.js';
import { resourceLocation } from '../../contracts/resource-location.js';
import { decodeItemNbtComponent } from './itemNbtComponent.js';
import { withComponentItemContext } from './componentItemContext.js';
import { createRegistryCodecValues, UnsupportedRegistryCodecError } from './registryCodecValues.js';
import { materializeItemDefaultComponent } from './itemDefaultComponents.js';

/** @typedef {import('./componentDecodeBudget.js').ComponentDecodeBudget} Budget */
/** @typedef {import('../../contracts/item-rules.js').BuiltinItemDefaultsPort} Defaults */
/** @typedef {Readonly<{entriesByRegistry:(registryRef:string)=>readonly string[]|null}>} RegistryEntries */
/** @typedef {import('../../contracts/player-inventory.js').ItemComponent} Component */
/** @typedef {import('../../contracts/player-inventory.js').ItemComponentPatch} Patch */
/** @typedef {import('../../contracts/player-inventory.js').SyncedItemStack} NetworkItemStack */

const itemIds = minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:item');
const componentTypes = new Set(minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:data_component_type'));
const scalarTypes = new Set(['max_stack_size', 'max_damage', 'damage', 'repair_cost', 'custom_model_data', 'map_id',
  'ominous_bottle_amplifier', 'map_color', 'unbreakable', 'enchantment_glint_override',
  'hide_additional_tooltip', 'hide_tooltip', 'fire_resistant', 'note_block_sound', 'rarity', 'base_color', 'map_post_processing', 'creative_slot_lock']);
/** @type {Readonly<Record<string,readonly string[]>>} */
const enumValues = Object.freeze({rarity: Object.freeze(['common', 'uncommon', 'rare', 'epic']),
  base_color: Object.freeze(['white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray',
    'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black']), map_post_processing: Object.freeze(['lock', 'scale'])});
const enchantmentTypes = new Set(['enchantments', 'stored_enchantments']);
const compoundTypes = new Set(['custom_data', 'entity_data', 'bucket_entity_data', 'block_entity_data']);
const itemCollectionTypes = new Set(['charged_projectiles', 'bundle_contents', 'container']);
const persistentNbtTypes = new Set(['intangible_projectile', 'map_decorations', 'debug_stick_state', 'recipes', 'lock', 'container_loot']);
const extendedTypes = new Set(['can_place_on', 'can_break', 'trim', 'instrument', 'jukebox_playable', 'firework_explosion', 'fireworks', 'banner_patterns', 'pot_decorations', 'bees']);
const modifierOperations = Object.freeze(['add_value', 'add_multiplied_base', 'add_multiplied_total']);
const modifierSlots = Object.freeze(['any', 'mainhand', 'offhand', 'hand', 'feet', 'legs', 'chest', 'head', 'armor', 'body']);
const fireworkShapes = Object.freeze(['small_ball','large_ball','star','creeper','burst']);
const slotFields = ['itemCount', 'itemId', 'addedComponentCount', 'removedComponentCount', 'components', 'removeComponents'];
const slotFieldBytes = slotFields.reduce((sum, key) => sum + Buffer.byteLength(key, 'utf8'), 0);
const typeDataFields = ['type', 'data'];
const typeDataFieldBytes = typeDataFields.reduce((sum, key) => sum + Buffer.byteLength(key, 'utf8'), 0);
const typeOnlyFields = ['type'];
const typeOnlyFieldBytes = Buffer.byteLength('type', 'utf8');
/** @type {readonly Patch[]} */ const emptyPatch = Object.freeze([]);
/** @type {WeakMap<Defaults, Map<number, {prototype:object,components:readonly Component[],steps:number,nodes:number,textBytes:number}>>} */
const defaultBaselineCache = new WeakMap();
/** @type {WeakMap<object,{raw:object,budget:Budget,sources:ReturnType<typeof requireNetworkItemSources>,token:object,defaults:Defaults,registryEntries:RegistryEntries|undefined,encoding:object|null}>} */
const issued = new WeakMap();

/** @param {any} value @param {readonly string[]} fields @param {Budget} budget */
function exactRecord(value, fields, budget) {
  budget.step();
  if (!value || typeof value !== 'object' || types.isProxy(value) || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw new TypeError('网络物品需要普通数据记录。');
  const keyBytes = fields === slotFields ? slotFieldBytes : fields === typeDataFields ? typeDataFieldBytes :
    fields === typeOnlyFields ? typeOnlyFieldBytes : fields.reduce((sum, key) => sum + Buffer.byteLength(key, 'utf8'), 0);
  budget.reserve(fields.length + 1, keyBytes);
  const keys = Reflect.ownKeys(value);
  if (keys.length !== fields.length || keys.some(key => typeof key !== 'string' || !fields.includes(key))) {
    throw new TypeError('网络物品字段集合不匹配。');
  }
  for (const key of fields) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) throw new TypeError('网络物品字段不能包含访问器。');
  }
}

/** @param {any} values @param {unknown} count @param {Budget} budget */
function exactArray(values, count, budget) {
  budget.step();
  if (!Number.isSafeInteger(count) || /** @type {number} */ (count) < 0 || /** @type {number} */ (count) > 2147483647 ||
      types.isProxy(values) || !Array.isArray(values) || Object.getPrototypeOf(values) !== Array.prototype || values.length !== count) {
    throw new TypeError('网络物品组件数量无效。');
  }
  budget.reserve(values.length + 1, 0);
  const keys = Reflect.ownKeys(values);
  if (keys.length !== values.length + 1 || keys[values.length] !== 'length') throw new TypeError('网络物品组件数组含额外字段。');
  for (let index = 0; index < values.length; index++) {
    budget.step();
    const descriptor = Object.getOwnPropertyDescriptor(values, String(index));
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) throw new TypeError('网络物品组件数组含空缺或访问器。');
  }
}

/** @param {string} type @param {unknown} value @param {Budget} budget @returns {Component} */
function component(type, value, budget) {
  budget.reserve(3, Buffer.byteLength(type, 'utf8') + 9);
  return Object.freeze({ type, value });
}

/** @param {ReturnType<typeof import('./networkItemSources.js').createNetworkItemSources>} sources
 * @param {object} token @param {Readonly<Record<string,unknown>>} raw @param {number} index @param {Budget} budget
 * @param {RegistryEntries|undefined} registryEntries */
function enchantments(sources, token, raw, index, budget, registryEntries) {
  const encoded = sources.readEnchantmentComponent(token, raw, index, budget);
  const registry = registryEntries?.entriesByRegistry('minecraft:enchantment');
  if (encoded.levels.length && !registry) return null;
  /** @type {Map<string,number>} */ const byId = new Map();
  budget.reserve(1, 0);
  for (const entry of encoded.levels) {
    budget.step();
    const id = registry?.[entry.id];
    if (typeof id !== 'string') return null;
    budget.reserve(1, Buffer.byteLength(id, 'utf8'));
    byId.set(id, entry.level);
  }
  budget.reserve(3 + byId.size * 4, 19 + byId.size * 7);
  return Object.freeze({ levels: Object.freeze([...byId].map(([id, level]) => Object.freeze({ id, level }))),
    showInTooltip: encoded.showInTooltip });
}

/** @param {ReturnType<typeof import('./networkItemSources.js').createNetworkItemSources>} sources
 * @param {object} token @param {Readonly<Record<string,unknown>>} raw @param {number} index @param {Budget} budget
 * @param {RegistryEntries|undefined} registryEntries */
function attributes(sources, token, raw, index, budget, registryEntries) {
  const encoded = sources.readAttributeComponent(token, raw, index, budget);
  const registry = registryEntries?.entriesByRegistry('minecraft:attribute');
  if (encoded.modifiers.length && !registry) return null;
  budget.reserve(3 + encoded.modifiers.length * 7, 25 + encoded.modifiers.length * 25);
  const modifiers = [];
  for (const modifier of encoded.modifiers) {
    budget.step();
    const type = registry?.[modifier.typeId];
    if (typeof type !== 'string') return null;
    budget.reserve(2, Buffer.byteLength(type, 'utf8') + Buffer.byteLength(modifier.id, 'utf8') + 10);
    const id = resourceLocation(modifier.id);
    const operation = modifierOperations[modifier.operation] ?? modifierOperations[0];
    const slot = modifierSlots[modifier.slot] ?? modifierSlots[0];
    modifiers.push(Object.freeze({ type, id, amount: modifier.amount, operation, slot }));
  }
  return Object.freeze({ modifiers: Object.freeze(modifiers), showInTooltip: encoded.showInTooltip });
}

/** @param {ReturnType<typeof import('./networkItemSources.js').createNetworkItemSources>} sources
 * @param {object} token @param {Readonly<Record<string,unknown>>} raw @param {number} index @param {Budget} budget
 * @param {RegistryEntries|undefined} registryEntries */
function tool(sources, token, raw, index, budget, registryEntries) {
  const encoded = sources.readToolComponent(token, raw, index, budget);
  const registry = registryEntries?.entriesByRegistry('minecraft:block');
  budget.reserve(4 + encoded.rules.length * 4, 41 + encoded.rules.length * 6);
  const rules = [];
  for (const rule of encoded.rules) {
    budget.step();
    let blocks;
    if ('tag' in rule.blocks) {
      budget.reserve(1, Buffer.byteLength(rule.blocks.tag, 'utf8') + 11);
      blocks = '#' + resourceLocation(rule.blocks.tag);
    } else {
      budget.reserve(1 + rule.blocks.ids.length, 0);
      const values = [];
      for (const id of rule.blocks.ids) {
        budget.step();
        const name = registry?.[id];
        if (typeof name !== 'string') return null;
        budget.reserve(0, Buffer.byteLength(name, 'utf8'));
        values.push(name);
      }
      blocks = Object.freeze(values);
    }
    const value = { blocks,
      ...(rule.speed === null ? {} : { speed: rule.speed }),
      ...(rule.correctForDrops === null ? {} : { correct_for_drops: rule.correctForDrops }) };
    rules.push(Object.freeze(value));
  }
  return Object.freeze({ rules: Object.freeze(rules), default_mining_speed: encoded.defaultMiningSpeed,
    damage_per_block: encoded.damagePerBlock });
}

/** @param {ReturnType<typeof import('./networkItemSources.js').createNetworkItemSources>} sources
 * @param {object} token @param {Readonly<Record<string,unknown>>} raw @param {number} index @param {Budget} budget
 * @param {Defaults} defaults @param {RegistryEntries|undefined} registryEntries @param {string} name */
function itemCollection(sources, token, raw, index, budget, defaults, registryEntries, name) {
  const encoded = sources.readItemCollectionComponent(token, raw, index, budget);
  budget.reserve(2 + encoded.items.length, 5);
  /** @type {(NetworkItemStack|null)[]} */ const items = [];
  for (const item of encoded.items) {
    budget.step();
    if (item.itemCount === 0) {
      if (name !== 'container') throw new TypeError('此物品集合要求非空子物品。');
      items.push(null);
      continue;
    }
    const value = decodeNetworkItemStack(item, budget, sources, token, defaults, registryEntries);
    if (value === null) return null;
    items.push(value);
  }
  return Object.freeze({ items: Object.freeze(items) });
}

/** @param {string} id @param {import('./networkItemSources.js').EffectDetails} encoded @param {Budget} budget */
function effectValue(id, encoded, budget) {
  /** @type {import('./networkItemSources.js').EffectDetails[]} */ const chain = [];
  for (let current = /** @type {import('./networkItemSources.js').EffectDetails|null} */ (encoded); current; current = current.hiddenEffect) {
    budget.step(); budget.reserve(10, 67);
    chain.push(current);
  }
  /** @type {any} */ let value = null;
  for (let index = chain.length - 1; index >= 0; index--) {
    const current = chain[index];
    value = Object.freeze({ id, amplifier: current.amplifier, duration: current.duration, ambient: current.ambient,
      show_particles: current.showParticles, show_icon: current.showIcon, hidden_effect: value });
  }
  return value;
}

/** @param {ReturnType<typeof import('./networkItemSources.js').createNetworkItemSources>} sources
 * @param {object} token @param {Readonly<Record<string,unknown>>} raw @param {number} index @param {Budget} budget
 * @param {Defaults} defaults @param {RegistryEntries|undefined} registryEntries */
function food(sources, token, raw, index, budget, defaults, registryEntries) {
  const encoded = sources.readFoodComponent(token, raw, index, budget);
  let usingConvertsTo = null;
  if (encoded.usingConvertsTo) {
    usingConvertsTo = decodeNetworkItemStack(encoded.usingConvertsTo, budget, sources, token, defaults, registryEntries);
    if (usingConvertsTo === null) return null;
  }
  const registry = registryEntries?.entriesByRegistry('minecraft:mob_effect');
  const effects = [];
  budget.reserve(9 + encoded.effects.length * 4, 90);
  for (const entry of encoded.effects) {
    budget.step();
    const id = registry?.[entry.id];
    if (typeof id !== 'string') return null;
    budget.reserve(1, Buffer.byteLength(id, 'utf8'));
    effects.push(Object.freeze({ effect: effectValue(id, entry.details, budget), probability: entry.probability }));
  }
  return Object.freeze({ nutrition: encoded.nutrition, saturation: encoded.saturation, can_always_eat: encoded.canAlwaysEat,
    eat_seconds: encoded.eatSeconds, using_converts_to: usingConvertsTo, effects: Object.freeze(effects) });
}

/** @param {ReturnType<typeof import('./networkItemSources.js').createNetworkItemSources>} sources
 * @param {object} token @param {Readonly<Record<string,unknown>>} raw @param {number} index @param {Budget} budget
 * @param {RegistryEntries|undefined} registryEntries */
function potion(sources, token, raw, index, budget, registryEntries) {
  const encoded = sources.readPotionComponent(token, raw, index, budget);
  const potions = encoded.potionId === null ? null : registryEntries?.entriesByRegistry('minecraft:potion');
  const id = encoded.potionId === null ? null : potions?.[encoded.potionId];
  if (encoded.potionId !== null && typeof id !== 'string') return null;
  const effectRegistry = registryEntries?.entriesByRegistry('minecraft:mob_effect');
  budget.reserve(5 + encoded.customEffects.length, 33);
  const effects = [];
  for (const entry of encoded.customEffects) {
    budget.step();
    const effect = effectRegistry?.[entry.id];
    if (typeof effect !== 'string') return null;
    effects.push(effectValue(effect, entry.details, budget));
  }
  return Object.freeze({ potion: id, custom_color: encoded.customColor, custom_effects: Object.freeze(effects) });
}

/** @param {ReturnType<typeof import('./networkItemSources.js').createNetworkItemSources>} sources
 * @param {object} token @param {Readonly<Record<string,unknown>>} raw @param {number} index @param {Budget} budget
 * @param {RegistryEntries|undefined} registryEntries */
function stew(sources, token, raw, index, budget, registryEntries) {
  const encoded = sources.readStewComponent(token, raw, index, budget);
  const registry = registryEntries?.entriesByRegistry('minecraft:mob_effect');
  budget.reserve(1 + encoded.effects.length * 3, encoded.effects.length * 10);
  const effects = [];
  for (const entry of encoded.effects) {
    budget.step();
    const id = registry?.[entry.id];
    if (typeof id !== 'string') return null;
    effects.push(Object.freeze({ id, duration: entry.duration }));
  }
  return Object.freeze(effects);
}

/** @param {unknown} tag @param {Budget} budget */
function textComponent(tag, budget) {
  const ops = createComponentDomainOps('nbt', tag, budget);
  return requireCompleteComponentDomain(decodeComponentDomain(ops, ops.root));
}

/** @param {ReturnType<typeof import('./networkItemSources.js').createNetworkItemSources>} sources
 * @param {object} token @param {Readonly<Record<string,unknown>>} raw @param {number} index @param {Budget} budget */
function lore(sources, token, raw, index, budget) {
  const encoded = sources.readLoreComponent(token, raw, index, budget);
  budget.reserve(3 + encoded.length * 2, 16);
  const lines = [], styledLines = [];
  if (encoded.length) {
    const source = parseComponentJson('{"color":"dark_purple","italic":true}', budget);
    const ops = createComponentDomainOps('json', source, budget);
    const style = decodeComponentStyle(ops, ops.root);
    for (const tag of encoded) {
      const line = textComponent(tag, budget);
      lines.push(line);
      styledLines.push(inheritComponentDomainStyle(line, style, budget));
    }
  }
  return Object.freeze({ lines: Object.freeze(lines), styledLines: Object.freeze(styledLines) });
}

/** @param {ReturnType<typeof import('./networkItemSources.js').createNetworkItemSources>} sources
 * @param {object} token @param {Readonly<Record<string,unknown>>} raw @param {number} index @param {Budget} budget */
function writtenBook(sources, token, raw, index, budget) {
  const encoded = sources.readWrittenBookComponent(token, raw, index, budget);
  budget.reserve(8 + encoded.pages.length * 3, 48 + encoded.pages.length * 11);
  const pages = encoded.pages.map(page => Object.freeze({ raw: textComponent(page.raw, budget),
    filtered: page.filtered === null ? null : textComponent(page.filtered, budget) }));
  return Object.freeze({ title: encoded.title, author: encoded.author, generation: encoded.generation,
    pages: Object.freeze(pages), resolved: encoded.resolved });
}

/** @param {string} type @param {unknown} input @param {Budget} budget @param {RegistryEntries|undefined} registryEntries */
function persistentNbt(type,input,budget,registryEntries) {
  const ops=createComponentDomainOps('nbt',input,budget);
  const values=createRegistryCodecValues(ops,(registryRef,entryRef)=>{
    const entries=registryEntries?.entriesByRegistry(registryRef)??minecraftBuiltInRegistryCatalog.entriesByRegistry(registryRef);
    if(entries===null)throw new UnsupportedRegistryCodecError(registryRef);
    return entries.includes(entryRef);
  });
  try{return decodeItemNbtComponent(values,type,ops.root);}
  catch(error){if(error instanceof UnsupportedRegistryCodecError)return null;throw error;}
}

/** @param {string} registry @param {number} id @param {Budget} budget @param {RegistryEntries|undefined} registryEntries */
function networkReference(registry,id,budget,registryEntries) {
  const values=registryEntries?.entriesByRegistry(registry)??minecraftBuiltInRegistryCatalog.entriesByRegistry(registry);
  const name=values?.[id];
  if(typeof name!=='string')return null;
  budget.reserve(1,Buffer.byteLength(name,'utf8'));return name;
}

/** @param {any} input @param {Budget} budget @param {RegistryEntries|undefined} registryEntries */
function sound(input,budget,registryEntries) {
  budget.reserve(3,15);
  if('id' in input){
    const id=networkReference('minecraft:sound_event',input.id,budget,registryEntries);
    return id===null?null:Object.freeze({kind:'reference',id});
  }
  return Object.freeze({kind:'inline',sound_id:resourceLocation(input.soundId),range:input.fixedRange});
}

/** @param {string} registry @param {any} input @param {(input:any)=>any} decode @param {Budget} budget @param {RegistryEntries|undefined} registryEntries */
function holder(registry,input,decode,budget,registryEntries) {
  budget.reserve(3,13);
  if('id' in input){
    const id=networkReference(registry,input.id,budget,registryEntries);
    return id===null?null:Object.freeze({kind:'reference',id});
  }
  const value=decode(input);
  return value===null?null:Object.freeze({kind:'inline',value});
}

/** @param {any} input @param {Budget} budget */
function explosion(input,budget) {
  budget.reserve(6,43);
  return Object.freeze({shape:fireworkShapes[input.shape]??fireworkShapes[0],colors:input.colors,fade_colors:input.fadeColors,
    has_trail:input.hasTrail,has_twinkle:input.hasTwinkle});
}

/** @param {string} name @param {any} encoded @param {Budget} budget @param {RegistryEntries|undefined} registryEntries */
function extendedComponent(name,encoded,budget,registryEntries) {
  switch(name) {
    case 'firework_explosion':return explosion(encoded,budget);
    case 'fireworks':
      budget.reserve(3+encoded.explosions.length,25);
      return Object.freeze({flight_duration:encoded.flightDuration,explosions:Object.freeze(encoded.explosions.map((/** @type {any} */ item)=>explosion(item,budget)))});
    case 'pot_decorations': {
      budget.reserve(1+encoded.length,0);const items=[];
      for(const item of encoded){const id=networkReference('minecraft:item',item,budget,registryEntries);if(id===null)return null;items.push(id);}
      return Object.freeze(items);
    }
    case 'bees':
      budget.reserve(1+encoded.length*4,encoded.length*44);
      return Object.freeze(encoded.map((/** @type {any} */ item)=>{
        if(item.entityData.type!=='compound')throw new TypeError('蜜蜂数据需要CompoundTag。');
        return Object.freeze({entity_data:item.entityData,ticks_in_hive:item.ticksInHive,min_ticks_in_hive:item.minTicksInHive});
      }));
    case 'instrument':return holder('minecraft:instrument',encoded,input=>{
      const event=sound(input.soundEvent,budget,registryEntries);if(event===null)return null;
      budget.reserve(4,30);return Object.freeze({sound_event:event,use_duration:input.useDuration,range:input.range});
    },budget,registryEntries);
    case 'trim': {
      const material=holder('minecraft:trim_material',encoded.material,input=>{
        const ingredient=networkReference('minecraft:item',input.ingredientId,budget,registryEntries);if(ingredient===null)return null;
        budget.reserve(7+input.overrides.length,83);/** @type {Record<string,string>} */const overrides=Object.create(null);
        for(const entry of input.overrides){
          const type=networkReference('minecraft:armor_material',entry.key,budget,registryEntries);if(type===null)return null;
          overrides[type]=entry.value;
        }
        return Object.freeze({asset_name:input.assetName,ingredient,item_model_index:input.itemModelIndex,
          override_armor_materials:Object.freeze(overrides),description:textComponent(input.description,budget)});
      },budget,registryEntries);
      const pattern=holder('minecraft:trim_pattern',encoded.pattern,input=>{
        const template=networkReference('minecraft:item',input.templateItemId,budget,registryEntries);if(template===null)return null;
        budget.reserve(5,38);return Object.freeze({asset_id:resourceLocation(input.assetId),template_item:template,
          description:textComponent(input.description,budget),decal:input.decal});
      },budget,registryEntries);
      if(material===null||pattern===null)return null;
      budget.reserve(4,28);return Object.freeze({material,pattern,showInTooltip:encoded.showInTooltip});
    }
    case 'jukebox_playable': {
      budget.reserve(3,17);
      const song=encoded.hasHolder?holder('minecraft:jukebox_song',encoded.song,input=>{
        const event=sound(input.soundEvent,budget,registryEntries);if(event===null)return null;
        budget.reserve(5,58);return Object.freeze({sound_event:event,description:textComponent(input.description,budget),
          length_in_seconds:input.lengthInSeconds,comparator_output:input.comparatorOutput});
      },budget,registryEntries):Object.freeze({kind:'key',id:resourceLocation(encoded.song)});
      return song===null?null:Object.freeze({song,showInTooltip:encoded.showInTooltip});
    }
    case 'banner_patterns': {
      budget.reserve(1+encoded.length*3,encoded.length*12);const layers=[];
      for(const layer of encoded) {
        const pattern=holder('minecraft:banner_pattern',layer.pattern,input=>{
          budget.reserve(3,23);return Object.freeze({asset_id:resourceLocation(input.assetId),translation_key:input.translationKey});
        },budget,registryEntries);
        if(pattern===null)return null;
        layers.push(Object.freeze({pattern,color:enumValues.base_color[layer.color]??enumValues.base_color[0]}));
      }
      return Object.freeze(layers);
    }
    case 'can_place_on':case 'can_break': {
      budget.reserve(3+encoded.predicates.length*4,23);const predicates=[];
      for(const predicate of encoded.predicates) {
        let blocks=null;
        if(predicate.blocks!==null){
          if('tag' in predicate.blocks){budget.reserve(3,21);blocks=Object.freeze({kind:'tag',tag:resourceLocation(predicate.blocks.tag)});}
          else{
            budget.reserve(3+predicate.blocks.ids.length,18);const entries=[];
            for(const id of predicate.blocks.ids){const block=networkReference('minecraft:block',id,budget,registryEntries);if(block===null)return null;entries.push(block);}
            blocks=Object.freeze({kind:'direct',entries:Object.freeze(entries)});
          }
        }
        predicates.push(Object.freeze({blocks,state:predicate.properties,nbt:predicate.nbt}));
      }
      return Object.freeze({predicates:Object.freeze(predicates),showInTooltip:encoded.showInTooltip});
    }
    default:throw new TypeError('网络组件分派没有对应实现。');
  }
}

/** 固定默认组件和已实现网络差量合并；每次结果绑定本槽位的活动来源。
 * @param {Readonly<Record<string,unknown>>} raw @param {unknown} sharedBudget @param {unknown} sourcePort
 * @param {object} token @param {Defaults} defaults @param {RegistryEntries} [registryEntries] @returns {NetworkItemStack|null} */
export function decodeNetworkItemStack(raw, sharedBudget, sourcePort, token, defaults, registryEntries) {
  const budget = requireComponentDecodeBudget(sharedBudget), leave = budget.enter();
  try {
    const sources=requireNetworkItemSources(sourcePort);
    sources.requireRecord(token,raw,budget);
    if(raw.addedComponentCount===0)return decodeNetworkItemStackData(raw,budget,sources,token,defaults,registryEntries);
    const root=createComponentDomainOps('nbt',{type:'compound',value:{}},budget);
    const values=createRegistryCodecValues(root,(registryRef,entryRef)=>{
      const entries=registryEntries?.entriesByRegistry(registryRef)??minecraftBuiltInRegistryCatalog.entriesByRegistry(registryRef);
      if(entries===null)throw new UnsupportedRegistryCodecError(registryRef);
      return entries.includes(entryRef);
    },{hasRegistry:registryRef=>(registryEntries?.entriesByRegistry(registryRef)??minecraftBuiltInRegistryCatalog.entriesByRegistry(registryRef))!==null,
      itemDefaults:defaults});
    return withComponentItemContext(values,defaults,()=>decodeNetworkItemStackData(raw,budget,sources,token,defaults,registryEntries));
  }
  catch(error) {if(error instanceof UnsupportedRegistryCodecError)return null;throw error;}
  finally { leave(); }
}

/** @param {Readonly<Record<string,unknown>>} raw @param {Budget} sharedBudget @param {ReturnType<typeof requireNetworkItemSources>} sources
 * @param {object} token @param {Defaults} defaults @param {RegistryEntries|undefined} registryEntries @returns {NetworkItemStack|null} */
function decodeNetworkItemStackData(raw, sharedBudget, sources, token, defaults, registryEntries) {
  const budget = requireComponentDecodeBudget(sharedBudget);
  exactRecord(raw, slotFields, budget);
  const count = raw.itemCount, networkId = raw.itemId;
  if (!Number.isSafeInteger(count) || /** @type {number} */ (count) < 1 || /** @type {number} */ (count) > 2147483647 ||
      !Number.isSafeInteger(networkId) || /** @type {number} */ (networkId) < 0 || /** @type {number} */ (networkId) > 2147483647) {
    throw new TypeError('网络物品数量或注册序号无效。');
  }
  const additions = /** @type {any[]} */ (raw.components), removals = /** @type {any[]} */ (raw.removeComponents);
  exactArray(additions, raw.addedComponentCount, budget);
  exactArray(removals, raw.removedComponentCount, budget);
  let supported = true;
  for (const addition of additions) {
    exactRecord(addition, typeDataFields, budget);
    if (!scalarTypes.has(addition.type) && !enchantmentTypes.has(addition.type) && !compoundTypes.has(addition.type) && !itemCollectionTypes.has(addition.type) && !persistentNbtTypes.has(addition.type) && !extendedTypes.has(addition.type) &&
        !['custom_name', 'item_name', 'attribute_modifiers', 'writable_book_content', 'written_book_content', 'lore', 'dyed_color', 'tool', 'food',
          'potion_contents', 'suspicious_stew_effects', 'block_state', 'lodestone_tracker', 'profile'].includes(addition.type)) supported = false;
  }
  for (const removal of removals) {
    exactRecord(removal, typeOnlyFields, budget);
    if (typeof removal.type !== 'string' || !componentTypes.has('minecraft:' + removal.type)) supported = false;
  }
  if (!supported || networkId === 0 || !itemIds?.[/** @type {number} */ (networkId)]) return null;
  const prototype = defaults.read(/** @type {number} */ (networkId));
  if (!prototype) return null;
  if (prototype.id !== itemIds[/** @type {number} */ (networkId)] || prototype.networkId !== networkId) {
    throw new TypeError('内置物品原型与网络注册序号不一致。');
  }
  if (additions.length === 0 && removals.length === 0) {
    let byId = defaultBaselineCache.get(defaults);
    if (!byId) { byId = new Map(); defaultBaselineCache.set(defaults, byId); }
    const cached = byId.get(/** @type {number} */ (networkId));
    if (cached && cached.prototype === prototype) {
      budget.step(cached.steps);
      budget.reserve(cached.nodes, cached.textBytes);
      const result = Object.freeze({ id: prototype.id, count: /** @type {number} */ (count),
        components: cached.components, patch: emptyPatch });
      const encoding = sources.retainItemWriteSource(token, raw, budget);
      issued.set(result, { raw, budget, sources, token, defaults, registryEntries, encoding });
      return result;
    }
  }
  const startRemaining = additions.length === 0 && removals.length === 0 ? budget.remaining() : null;
  sources.requireRecord(token, raw, budget);
  /** @type {Map<string,Component>} */ const effective = new Map();
  /** @type {Map<string,Patch>} */ const patch = new Map();
  budget.reserve(2, 0);
  for (const [type, value] of Object.entries(prototype.components)) {
    budget.step();
    budget.reserve(1, 0);
    effective.set(type, component(type, materializeItemDefaultComponent(type, value, budget, defaults), budget));
  }
  budget.reserve(effective.size + 1, 0);
  const baseline = new Map(effective);
  for (let index = 0; index < additions.length; index++) {
    const name = additions[index].type, type = 'minecraft:' + name;
    let value;
    if (extendedTypes.has(name)) {
      value=extendedComponent(name,sources.readExtendedComponent(token,raw,index,budget),budget,registryEntries);
      if(value===null)return null;
    } else if (persistentNbtTypes.has(name)) {
      value=persistentNbt(type,sources.readNbtComponent(token,raw,index,budget,name),budget,registryEntries);
      if(value===null)return null;
    } else if (name === 'block_state') {
      value = sources.readBlockStateComponent(token, raw, index, budget);
    } else if (name === 'profile') {
      value = sources.readProfileComponent(token, raw, index, budget);
    } else if (name === 'lodestone_tracker') {
      const encoded = sources.readLodestoneComponent(token, raw, index, budget);
      if (encoded.target === null) value = encoded;
      else {
        budget.reserve(6,23);
        value = Object.freeze({target:Object.freeze({dimension:resourceLocation(encoded.target.dimension),position:encoded.target.position}),tracked:encoded.tracked});
      }
    } else if (name === 'lore') {
      value = lore(sources, token, raw, index, budget);
    } else if (name === 'written_book_content') {
      value = writtenBook(sources, token, raw, index, budget);
    } else if (name === 'potion_contents') {
      value = potion(sources, token, raw, index, budget, registryEntries);
      if (value === null) return null;
    } else if (name === 'suspicious_stew_effects') {
      value = stew(sources, token, raw, index, budget, registryEntries);
      if (value === null) return null;
    } else if (name === 'food') {
      value = food(sources, token, raw, index, budget, defaults, registryEntries);
      if (value === null) return null;
    } else if (itemCollectionTypes.has(name)) {
      value = itemCollection(sources, token, raw, index, budget, defaults, registryEntries, name);
      if (value === null) return null;
    } else if (name === 'tool') {
      value = tool(sources, token, raw, index, budget, registryEntries);
      if (value === null) return null;
    } else if (name === 'dyed_color') {
      value = sources.readDyedColorComponent(token, raw, index, budget);
    } else if (compoundTypes.has(name)) {
      value = sources.readNbtComponent(token, raw, index, budget, name);
      if (value.type !== 'compound') throw new TypeError('自定义数据组件需要完整CompoundTag。');
    } else if (name === 'writable_book_content') {
      value = sources.readWritableBookComponent(token, raw, index, budget);
    } else if (name === 'attribute_modifiers') {
      value = attributes(sources, token, raw, index, budget, registryEntries);
      if (value === null) return null;
    } else if (enchantmentTypes.has(name)) {
      value = enchantments(sources, token, raw, index, budget, registryEntries);
      if (value === null) return null;
    } else if (name === 'custom_name' || name === 'item_name') {
      const tag = sources.readTextComponent(token, raw, index, budget, name);
      value = textComponent(tag, budget);
    } else {
      value = sources.readScalarComponent(token, raw, index, budget);
      if (Object.hasOwn(enumValues,name)) {
        value = enumValues[name][/** @type {number} */ (value)] ?? enumValues[name][0];
      } else if (name === 'note_block_sound') {
        budget.reserve(1, 10);
        value = resourceLocation(value);
      } else if (name === 'unbreakable') {
        budget.reserve(2, 13);
        value = Object.freeze({ showInTooltip: value });
      } else if (value === null) {
        budget.reserve(1, 0);
        value = Object.freeze({});
      }
    }
    if (!effective.has(type)) budget.reserve(1, 0);
    effective.set(type, component(type, value, budget));
  }
  for (const removal of removals) {
    const type = 'minecraft:' + removal.type;
    effective.delete(type);
  }
  for (const [type] of baseline) {
    budget.step();
    if (!effective.has(type)) {
      budget.reserve(5, Buffer.byteLength(type, 'utf8') + 16);
      patch.set(type, Object.freeze({ type, removed: true, value: null }));
    }
  }
  for (const [type, entry] of effective) {
    budget.step();
    const original = baseline.get(type)?.value;
    const emptyUnit = original && entry.value && typeof original === 'object' && typeof entry.value === 'object' &&
      Object.keys(original).length === 0 && Object.keys(entry.value).length === 0;
    if (baseline.has(type) && (Object.is(original, entry.value) || emptyUnit)) continue;
    budget.reserve(5, 16);
    patch.set(type, Object.freeze({ type, removed: false, value: entry.value }));
  }
  budget.step(effective.size + patch.size + 1);
  budget.reserve(effective.size + patch.size + 11, 37);
  const components = Object.freeze([...effective.values()]);
  const patches = patch.size === 0 ? emptyPatch : Object.freeze([...patch.values()]);
  if (startRemaining !== null && patches.length === 0) {
    const endRemaining = budget.remaining();
    let byId = defaultBaselineCache.get(defaults);
    if (!byId) { byId = new Map(); defaultBaselineCache.set(defaults, byId); }
    byId.set(/** @type {number} */ (networkId), Object.freeze({
      prototype, components,
      steps: startRemaining.maxSteps - endRemaining.maxSteps,
      nodes: startRemaining.maxNodes - endRemaining.maxNodes,
      textBytes: startRemaining.maxTextBytes - endRemaining.maxTextBytes
    }));
  }
  const result = Object.freeze({ id: prototype.id, count: /** @type {number} */ (count),
    components, patch: patches });
  const encoding=sources.retainItemWriteSource(token,raw,budget);
  issued.set(result, { raw, budget, sources, token, defaults, registryEntries,encoding });
  return result;
}

/** @param {unknown} value @param {object} raw @param {unknown} sharedBudget @param {unknown} sourcePort
 * @param {object} token @param {Defaults} defaults @param {RegistryEntries} [registryEntries] @returns {NetworkItemStack} */
export function requireNetworkItemStack(value, raw, sharedBudget, sourcePort, token, defaults, registryEntries) {
  const budget = requireComponentDecodeBudget(sharedBudget), sources = requireNetworkItemSources(sourcePort);
  sources.requireRecord(token, raw, budget);
  if (!value || typeof value !== 'object' || types.isProxy(value)) throw new TypeError('网络物品需要本次解码生成的值。');
  const origin = issued.get(value);
  if (!origin || origin.raw !== raw || origin.budget !== budget || origin.sources !== sources || origin.token !== token || origin.defaults !== defaults || origin.registryEntries !== registryEntries) {
    throw new TypeError('网络物品来源、预算或默认规则端口不匹配。');
  }
  return /** @type {NetworkItemStack} */ (value);
}

/** 仅当前连接已解码的真实库存Slot可生成count-only出站引用。
 * @param {unknown} value @param {number} [count] */
export function networkItemWriteReference(value,count) {
  if(!value||typeof value!=='object'||types.isProxy(value))throw new TypeError('物品编码需要已解码的库存Slot。');
  const origin=issued.get(value);
  if(!origin?.encoding)throw new TypeError('该物品没有真实库存出站来源。');
  return origin.sources.itemWriteReference(origin.encoding,count??/** @type {NetworkItemStack} */(value).count);
}
