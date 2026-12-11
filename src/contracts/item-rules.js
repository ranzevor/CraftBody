/** 仅描述Java 1.21.1原型的官方持久化编码，不授予物品差量CODEC或实际服务器状态资格。 */
const resource = { type: 'string', minLength: 1, maxLength: 200 };
/** @typedef {Readonly<{id:string,networkId:number,maxStackSize:number,descriptionId:string,craftingRemainder:string|null,components:Readonly<Record<string,any>>}>} BuiltinItemPrototype */
/** @typedef {Readonly<{read:(networkId:number)=>BuiltinItemPrototype|null}>} BuiltinItemDefaultsPort */
const integer = (/** @type {number} */ min, /** @type {number} */ max) => ({ type: 'integer', minimum: min, maximum: max });
const number = { type: 'number' }, boolean = { type: 'boolean' };
/** @param {Record<string,any>} properties @param {string[]} [required] */
const object = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: false });
const emptyObject = { const: {} }, emptyArray = { const: [] };
const effect = object({ id: resource, duration: integer(-1, 2147483647), amplifier: integer(0, 255),
  ambient: boolean, show_particles: boolean, show_icon: boolean }, ['id', 'duration']);
const food = object({ nutrition: integer(0, 2147483647), saturation: number, can_always_eat: boolean, eat_seconds: number,
  using_converts_to: object({ id: resource }),
  effects: { type: 'array', maxItems: 16, items: object({ effect, probability: { type: 'number', minimum: 0, maximum: 1 } }, ['effect']) }
}, ['nutrition', 'saturation']);
const modifier = object({ type: resource, id: resource, amount: number,
  operation: { enum: ['add_value', 'add_multiplied_base', 'add_multiplied_total'] },
  slot: { enum: ['any', 'mainhand', 'offhand', 'hand', 'head', 'chest', 'legs', 'feet', 'armor', 'body'] }
}, ['type', 'id', 'amount', 'operation']);
const toolRule = object({ blocks: { oneOf: [resource, { type: 'array', maxItems: 4096, items: resource }] },
  speed: number, correct_for_drops: boolean }, ['blocks']);
const properties = {
  'minecraft:attribute_modifiers': object({ modifiers: { type: 'array', maxItems: 64, items: modifier } }),
  'minecraft:banner_patterns': emptyArray, 'minecraft:bees': emptyArray, 'minecraft:bucket_entity_data': emptyObject,
  'minecraft:bundle_contents': emptyArray, 'minecraft:charged_projectiles': emptyArray, 'minecraft:container': emptyArray,
  'minecraft:damage': { const: 0 }, 'minecraft:debug_stick_state': emptyObject,
  'minecraft:enchantment_glint_override': { const: true }, 'minecraft:enchantments': { const: { levels: {} } },
  'minecraft:fire_resistant': emptyObject, 'minecraft:fireworks': object({ flight_duration: integer(-128, 127) }),
  'minecraft:food': food, 'minecraft:jukebox_playable': object({ song: resource }), 'minecraft:lore': emptyArray,
  'minecraft:map_color': integer(-2147483648, 2147483647), 'minecraft:map_decorations': emptyObject,
  'minecraft:max_damage': integer(1, 2147483647), 'minecraft:max_stack_size': { enum: [1, 16, 64] },
  'minecraft:ominous_bottle_amplifier': { const: 0 },
  'minecraft:pot_decorations': { type: 'array', minItems: 4, maxItems: 4, items: resource },
  'minecraft:potion_contents': emptyObject, 'minecraft:rarity': { enum: ['common', 'uncommon', 'rare', 'epic'] },
  'minecraft:recipes': emptyArray, 'minecraft:repair_cost': { const: 0 },
  'minecraft:stored_enchantments': { const: { levels: {} } }, 'minecraft:suspicious_stew_effects': emptyArray,
  'minecraft:tool': object({ rules: { type: 'array', maxItems: 64, items: toolRule }, damage_per_block: integer(0, 2147483647) }, ['rules']),
  'minecraft:writable_book_content': emptyObject
};
export const builtinDefaultComponentTypes = Object.freeze(Object.keys(properties).sort());
export const builtinDefaultComponentsSchema = object(properties, ['minecraft:attribute_modifiers', 'minecraft:enchantments',
  'minecraft:lore', 'minecraft:max_stack_size', 'minecraft:rarity', 'minecraft:repair_cost']);
export const itemRulesSetupHint = '请使用自备的 Minecraft Java 1.21.1 文件运行 npm run rules:generate -- --client <客户端JAR> --chinese <中文语言资源>。';
export class ItemRulesError extends Error {
  /** @param {'invalidParameters'|'cursorExpired'|'invalidRequest'|'observationUnavailable'} code @param {string} message */
  constructor(code, message) { super(message); this.name = 'ItemRulesError'; this.code = code; }
}
