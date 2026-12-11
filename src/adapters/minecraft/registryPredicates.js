import { parseComponentSnbt } from './componentSnbt.js';
import { minecraftBlockRules } from './blockRulesData.js';
import { decodeItemNbtComponent } from './itemNbtComponent.js';

/** @typedef {ReturnType<typeof import('./registryCodecValues.js').createRegistryCodecValues>} Values */
/** @typedef {Readonly<{min:number|null,max:number|null}>} Bounds */
const anyBounds = Object.freeze({ min: null, max: null });
const gameModes = Object.freeze(['survival', 'creative', 'adventure', 'spectator']);
/** @type {Readonly<Record<string,readonly string[]>>} */
const variantNames = Object.freeze({
  'minecraft:axolotl': ['lucy', 'wild', 'gold', 'cyan', 'blue'],
  'minecraft:boat': ['oak', 'spruce', 'birch', 'jungle', 'acacia', 'cherry', 'dark_oak', 'mangrove', 'bamboo'],
  'minecraft:fox': ['red', 'snow'], 'minecraft:mooshroom': ['red', 'brown'],
  'minecraft:rabbit': ['brown', 'white', 'black', 'white_splotched', 'gold', 'salt', 'evil'],
  'minecraft:horse': ['white', 'creamy', 'chestnut', 'brown', 'black', 'gray', 'dark_brown'],
  'minecraft:llama': ['creamy', 'white', 'brown', 'gray'],
  'minecraft:parrot': ['red_blue', 'blue', 'green', 'yellow_blue', 'gray'],
  'minecraft:tropical_fish': ['kob', 'sunstreak', 'snooper', 'dasher', 'brinely', 'spotty', 'flopper', 'stripey', 'glitter', 'blockfish', 'betty', 'clayfish']
});
/** @type {Readonly<Record<string,string>>} */
const variantRegistries = Object.freeze({ 'minecraft:painting': 'minecraft:painting_variant',
  'minecraft:cat': 'minecraft:cat_variant', 'minecraft:frog': 'minecraft:frog_variant', 'minecraft:wolf': 'minecraft:wolf_variant' });
/** @type {Readonly<Record<string,string>>} */
const statRegistries = Object.freeze({ 'minecraft:mined': 'minecraft:block', 'minecraft:crafted': 'minecraft:item',
  'minecraft:used': 'minecraft:item', 'minecraft:broken': 'minecraft:item', 'minecraft:picked_up': 'minecraft:item',
  'minecraft:dropped': 'minecraft:item', 'minecraft:killed': 'minecraft:entity_type', 'minecraft:killed_by': 'minecraft:entity_type',
  'minecraft:custom': 'minecraft:custom_stat' });
const slotRanges = new Set(['contents', 'weapon', 'weapon.mainhand', 'weapon.offhand', 'weapon.*',
  'armor.head', 'armor.chest', 'armor.legs', 'armor.feet', 'armor.body', 'armor.*', 'horse.saddle', 'horse.chest', 'player.cursor']);
for (const [prefix, count] of /** @type {[string,number][]} */ ([['container', 54], ['hotbar', 9], ['inventory', 27], ['enderchest', 27], ['villager', 8], ['horse', 15], ['player.crafting', 4]])) {
  for (let index = 0; index < count; index++) slotRanges.add(prefix + '.' + index);
  slotRanges.add(prefix + '.*');
}

/** @param {Values} value @param {unknown} input @param {'int'|'double'} kind @returns {Bounds} */
export function decodeRegistryBounds(value, input, kind) {
  const read = kind === 'int' ? value.int : value.double;
  const tag = /** @type {import('../../contracts/nbt-data.js').NbtData} */ (input);
  if (tag && ['byte', 'short', 'int', 'long', 'float', 'double'].includes(tag.type)) {
    const number = read(input);
    return Object.freeze({ min: number, max: number });
  }
  return /** @type {Bounds} */ (value.record(input, { min: value.optional(read), max: value.optional(read) }));
}

/** @param {Values} value @param {unknown} input */
function nbtPredicate(value, input) {
  const tag = /** @type {import('../../contracts/nbt-data.js').NbtData} */ (input);
  if (tag?.type === 'compound') {
    value.ops.readMap(input);
    return tag;
  }
  return parseComponentSnbt(value.string(input), value.ops.budget);
}

/** @param {Values} value @param {unknown} input */
export function decodeRegistryStateProperties(value, input) {
  const fields = value.ops.readMap(input);
  /** @type {Record<string,unknown>} */ const result = Object.create(null);
  for (const key of Object.keys(fields)) {
    const field = value.ops.readField(input, key);
    const tag = /** @type {import('../../contracts/nbt-data.js').NbtData} */ (field);
    result[key] = tag.type === 'string' ? value.string(field) : value.record(field, {
      min: value.optional(value.string), max: value.optional(value.string)
    });
    value.ops.budget.reserve(1, key.length);
  }
  return Object.freeze(result);
}

/** @param {Values} value @param {string} block @param {Readonly<Record<string,unknown>>|null} properties */
export function validateRegistryBlockProperties(value, block, properties) {
  if (properties === null) return;
  const names = minecraftBlockRules.propertiesByName?.(block);
  if (!names) return value.unsupported('minecraft:block_properties');
  if (Object.keys(properties).some(name => !Object.hasOwn(names, name))) value.fail('方块状态谓词包含该方块没有的属性。');
}

/** @param {Values} value @param {unknown} input */
function blockPredicate(value, input) {
  return value.record(input, { blocks: value.optional(value.holderSet('minecraft:block')),
    state: value.optional(field => decodeRegistryStateProperties(value, field)), nbt: value.optional(field => nbtPredicate(value, field)) });
}

/** @param {Values} value @param {unknown} input */
function fluidPredicate(value, input) {
  return value.record(input, { fluids: value.optional(value.holderSet('minecraft:fluid')),
    state: value.optional(field => decodeRegistryStateProperties(value, field)) });
}

/** @param {Values} value @param {unknown} input */
export function decodeRegistryLocationPredicate(value, input) {
  return value.record(input, {
    position: value.optional(field => value.record(field, {
      x: value.optional(bound => decodeRegistryBounds(value, bound, 'double'), anyBounds),
      y: value.optional(bound => decodeRegistryBounds(value, bound, 'double'), anyBounds),
      z: value.optional(bound => decodeRegistryBounds(value, bound, 'double'), anyBounds)
    })),
    biomes: value.optional(value.holderSet('minecraft:worldgen/biome')),
    structures: value.optional(value.holderSet('minecraft:worldgen/structure')),
    dimension: value.optional(value.resource), smokey: value.optional(value.boolean),
    light: value.optional(field => value.record(field, {
      light: value.optional(bound => decodeRegistryBounds(value, bound, 'int'), anyBounds)
    })),
    block: value.optional(field => blockPredicate(value, field)),
    fluid: value.optional(field => fluidPredicate(value, field)), can_see_sky: value.optional(value.boolean)
  });
}

/** @param {Values} value @param {unknown} input @param {readonly string[]} fields */
function boundsRecord(value, input, fields) {
  return value.record(input, Object.fromEntries(fields.map(name => [name,
    value.optional(field => decodeRegistryBounds(value, field, 'double'), anyBounds)])));
}

/** @param {Values} value @param {unknown} input */
function mobEffects(value, input) {
  const fields = value.ops.readMap(input);
  /** @type {Record<string,unknown>} */ const result = Object.create(null);
  for (const name of Object.keys(fields)) {
    const effect = value.referenceKey('minecraft:mob_effect', name);
    if (Object.hasOwn(result, effect)) value.fail('生物效果谓词包含重复的规范资源名称。');
    value.ops.budget.reserve(1, effect.length);
    result[effect] = value.record(value.ops.readField(input, name), {
      amplifier: value.optional(field => decodeRegistryBounds(value, field, 'int'), anyBounds),
      duration: value.optional(field => decodeRegistryBounds(value, field, 'int'), anyBounds),
      ambient: value.optional(value.boolean), visible: value.optional(value.boolean)
    });
  }
  return Object.freeze(result);
}

/** @param {Values} value @param {unknown} input */
function equipment(value, input) {
  return value.record(input, Object.fromEntries(['head', 'chest', 'legs', 'feet', 'body', 'mainhand', 'offhand'].map(name =>
    [name, value.optional(field => decodeRegistryItemPredicate(value, field))])));
}

/** @param {Values} value @param {unknown} input */
function slots(value, input) {
  const fields = value.ops.readMap(input);
  /** @type {Record<string,unknown>} */ const result = Object.create(null);
  for (const name of Object.keys(fields)) {
    if (!slotRanges.has(name)) value.fail('槽位谓词范围名称无效。');
    value.ops.budget.reserve(1, name.length);
    result[name] = decodeRegistryItemPredicate(value, value.ops.readField(input, name));
  }
  return Object.freeze(result);
}

/** @param {Values} value @param {unknown} input */
function entitySubtype(value, input) {
  const type = value.ops.control.required(value.ops.readField(input, 'type'), value.resource);
  if (Object.hasOwn(variantNames, type)) return Object.freeze({ type, ...value.record(input, {
    variant: value.enumeration(variantNames[type])
  }) });
  if (Object.hasOwn(variantRegistries, type)) return Object.freeze({ type, ...value.record(input, {
    variant: value.holderSet(variantRegistries[type])
  }) });
  switch (type) {
    case 'minecraft:villager': return Object.freeze({ type, ...value.record(input, { variant: value.reference('minecraft:villager_type') }) });
    case 'minecraft:player': return Object.freeze({ type, ...playerPredicate(value, input) });
    case 'minecraft:lightning': return Object.freeze({ type, ...value.record(input, {
      blocks_set_on_fire: value.optional(field => decodeRegistryBounds(value, field, 'int'), anyBounds),
      entity_struck: value.optional(field => decodeRegistryEntityPredicate(value, field))
    }) });
    case 'minecraft:fishing_hook': return Object.freeze({ type, ...value.record(input, { in_open_water: value.optional(value.boolean) }) });
    case 'minecraft:slime': return Object.freeze({ type, ...value.record(input, { size: value.optional(field => decodeRegistryBounds(value, field, 'int'), anyBounds) }) });
    case 'minecraft:raider': return Object.freeze({ type, ...value.record(input, {
      has_raid: value.optional(value.boolean, false), is_captain: value.optional(value.boolean, false)
    }) });
    default: return value.unsupported(type);
  }
}

/** @param {Values} value @param {unknown} input @param {(field:unknown,key:string)=>any} read */
function resourceMap(value, input, read) {
  const fields = value.ops.readMap(input);
  /** @type {Record<string,any>} */ const result = Object.create(null);
  for (const name of Object.keys(fields)) {
    const key = value.resourceKey(name);
    if (Object.hasOwn(result, key)) value.fail('谓词映射包含重复的规范资源名称。');
    result[key] = read(value.ops.readField(input, name), key);
  }
  return Object.freeze(result);
}

/** @param {Values} value @param {unknown} input */
function advancement(value, input) {
  const tag = /** @type {import('../../contracts/nbt-data.js').NbtData} */ (input);
  if (tag?.type !== 'compound') return value.boolean(input);
  const fields = value.ops.readMap(input);
  /** @type {Record<string,boolean>} */ const result = Object.create(null);
  for (const name of Object.keys(fields)) {
    value.ops.budget.reserve(1, name.length);
    result[name] = value.boolean(value.ops.readField(input, name));
  }
  return Object.freeze(result);
}

/** @param {Values} value @param {unknown} input */
function playerPredicate(value, input) {
  return value.record(input, {
    level: value.optional(field => decodeRegistryBounds(value, field, 'int'), anyBounds),
    gamemode: value.optional(value.list(value.enumeration(gameModes)), gameModes),
    stats: value.optional(value.list(field => {
      const type = value.ops.control.required(value.ops.readField(field, 'type'), value.reference('minecraft:stat_type'));
      const registry = statRegistries[type];
      if (!registry) return value.fail('玩家统计类别无效。');
      return Object.freeze({ type, ...value.record(field, { stat: value.reference(registry),
        value: value.optional(bound => decodeRegistryBounds(value, bound, 'int'), anyBounds) }) });
    }), Object.freeze([])),
    recipes: value.optional(field => resourceMap(value, field, value.boolean), Object.freeze({})),
    advancements: value.optional(field => resourceMap(value, field, item => advancement(value, item)), Object.freeze({})),
    looking_at: value.optional(field => decodeRegistryEntityPredicate(value, field))
  });
}

/** @param {Values} value @param {unknown} input @returns {Readonly<Record<string,any>>} */
export function decodeRegistryEntityPredicate(value, input) {
  const release = value.ops.budget.enter();
  try {
    return value.record(input, {
      type: value.optional(value.holderSet('minecraft:entity_type')),
      distance: value.optional(field => boundsRecord(value, field, ['x', 'y', 'z', 'horizontal', 'absolute'])),
      movement: value.optional(field => boundsRecord(value, field, ['x', 'y', 'z', 'speed', 'horizontal_speed', 'vertical_speed', 'fall_distance'])),
      location: value.optional(field => decodeRegistryLocationPredicate(value, field)),
      stepping_on: value.optional(field => decodeRegistryLocationPredicate(value, field)),
      movement_affected_by: value.optional(field => decodeRegistryLocationPredicate(value, field)),
      effects: value.optional(field => mobEffects(value, field)),
      nbt: value.optional(field => nbtPredicate(value, field)),
      flags: value.optional(field => value.record(field, Object.fromEntries([
        'is_on_ground', 'is_on_fire', 'is_sneaking', 'is_sprinting', 'is_swimming', 'is_flying', 'is_baby'
      ].map(name => [name, value.optional(value.boolean)])))),
      equipment: value.optional(field => equipment(value, field)),
      type_specific: value.optional(field => entitySubtype(value, field)),
      periodic_tick: value.optional(value.range(value.int, 1, 2147483647)),
      vehicle: value.optional(field => decodeRegistryEntityPredicate(value, field)),
      passenger: value.optional(field => decodeRegistryEntityPredicate(value, field)),
      targeted_entity: value.optional(field => decodeRegistryEntityPredicate(value, field)),
      team: value.optional(value.string), slots: value.optional(field => slots(value, field))
    });
  } finally { release(); }
}

/** @param {Values} value @param {unknown} input */
export function decodeRegistryDamagePredicate(value, input) {
  return value.record(input, {
    tags: value.optional(value.list(field => value.record(field, { id: value.resource, expected: value.boolean })), Object.freeze([])),
    direct_entity: value.optional(field => decodeRegistryEntityPredicate(value, field)),
    source_entity: value.optional(field => decodeRegistryEntityPredicate(value, field)), is_direct: value.optional(value.boolean)
  });
}

/** @param {Values} value @param {unknown} input */
function componentPredicate(value, input) {
  return resourceMap(value, input, (field, type) => {
    value.referenceKey('minecraft:data_component_type', type);
    return decodeItemNbtComponent(value, type, field, value.itemDefaults);
  });
}

/** @param {Values} value @param {unknown} input @param {(field:unknown)=>any} read */
function collectionPredicate(value, input, read) {
  return value.record(input, {
    contains: value.optional(value.list(read)),
    count: value.optional(value.list(field => value.record(field, {
      test: read, count: bound => decodeRegistryBounds(value, bound, 'int')
    }))),
    size: value.optional(field => decodeRegistryBounds(value, field, 'int'))
  });
}

/** @param {Values} value @param {unknown} input */
function fireworkPredicate(value, input) {
  return value.record(input, {
    shape: value.optional(value.enumeration(['small_ball', 'large_ball', 'star', 'creeper', 'burst'])),
    has_twinkle: value.optional(value.boolean), has_trail: value.optional(value.boolean)
  });
}

/** @param {Values} value @param {unknown} input @param {string} type */
function itemSubPredicate(value, input, type) {
  switch (type) {
    case 'minecraft:damage': return value.record(input, {
      durability: value.optional(field => decodeRegistryBounds(value, field, 'int'), anyBounds),
      damage: value.optional(field => decodeRegistryBounds(value, field, 'int'), anyBounds)
    });
    case 'minecraft:enchantments':
    case 'minecraft:stored_enchantments': return value.list(field => value.record(field, {
      enchantments: value.optional(value.holderSet('minecraft:enchantment')),
      levels: value.optional(bound => decodeRegistryBounds(value, bound, 'int'), anyBounds)
    }))(input);
    case 'minecraft:potion_contents': return value.holderSet('minecraft:potion')(input);
    case 'minecraft:custom_data': return nbtPredicate(value, input);
    case 'minecraft:container':
    case 'minecraft:bundle_contents': return value.record(input, {
      items: value.optional(field => collectionPredicate(value, field, item => decodeRegistryItemPredicate(value, item)))
    });
    case 'minecraft:firework_explosion': return fireworkPredicate(value, input);
    case 'minecraft:fireworks': return value.record(input, {
      explosions: value.optional(field => collectionPredicate(value, field, item => fireworkPredicate(value, item))),
      flight_duration: value.optional(field => decodeRegistryBounds(value, field, 'int'), anyBounds)
    });
    case 'minecraft:writable_book_content': return value.record(input, {
      pages: value.optional(field => collectionPredicate(value, field, value.string))
    });
    case 'minecraft:written_book_content': return value.record(input, {
      pages: value.optional(field => collectionPredicate(value, field, value.text)), author: value.optional(value.string),
      title: value.optional(value.string), generation: value.optional(field => decodeRegistryBounds(value, field, 'int'), anyBounds),
      resolved: value.optional(value.boolean)
    });
    case 'minecraft:attribute_modifiers': return value.record(input, {
      modifiers: value.optional(field => collectionPredicate(value, field, item => value.record(item, {
        attribute: value.optional(value.holderSet('minecraft:attribute')), id: value.optional(value.resource),
        amount: value.optional(bound => decodeRegistryBounds(value, bound, 'double'), anyBounds),
        operation: value.optional(value.enumeration(['add_value', 'add_multiplied_base', 'add_multiplied_total'])),
        slot: value.optional(value.enumeration(['any', 'mainhand', 'offhand', 'hand', 'feet', 'legs', 'chest', 'head', 'armor', 'body']))
      })))
    });
    case 'minecraft:trim': return value.record(input, {
      material: value.optional(value.holderSet('minecraft:trim_material')), pattern: value.optional(value.holderSet('minecraft:trim_pattern'))
    });
    case 'minecraft:jukebox_playable': return value.record(input, { song: value.optional(value.holderSet('minecraft:jukebox_song')) });
    default: return value.fail('物品子谓词类型无效。');
  }
}

/** @param {Values} value @param {unknown} input */
export function decodeRegistryItemPredicate(value, input) {
  const release = value.ops.budget.enter();
  try {
    return value.record(input, {
      items: value.optional(value.holderSet('minecraft:item')),
      count: value.optional(field => decodeRegistryBounds(value, field, 'int'), anyBounds),
      components: value.optional(field => componentPredicate(value, field), Object.freeze({})),
      predicates: value.optional(field => resourceMap(value, field, (item, type) => itemSubPredicate(value, item, type)), Object.freeze({}))
    });
  } finally { release(); }
}
