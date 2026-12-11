/** @typedef {ReturnType<typeof import('./registryCodecValues.js').createRegistryCodecValues>} Values */

/** @param {Values} value @param {unknown} input */
function armorOverrides(value, input) {
  const source = value.ops.kind === 'json' ? value.ops.readMapEntries(input) :
    Object.entries(value.ops.readMap(input)).map(([key,value]) => ({key,value}));
  /** @type {Record<string,string>} */ const result = Object.create(null);
  for (const {key:name,value:field} of source) {
    const key = value.referenceKey('minecraft:armor_material', name);
    if (Object.hasOwn(result, key)) value.fail('盔甲材质映射包含重复的规范资源名称。');
    result[key] = value.string(field);
  }
  return Object.freeze(result);
}

/** 物品和动态注册共同消费的注册值CODEC。
 * @param {Values} value @param {unknown} input @param {string} registryRef */
export function decodeItemRegistryEntry(value, input, registryRef) {
  switch (registryRef) {
    case 'minecraft:trim_pattern': return value.record(input, {
      asset_id: value.resource, template_item: value.reference('minecraft:item'),
      description: value.text, decal: value.fallback(value.boolean, false)
    });
    case 'minecraft:trim_material': return value.record(input, {
      asset_name: value.resourcePath, ingredient: value.reference('minecraft:item'), item_model_index: value.float,
      override_armor_materials: value.optional(field => armorOverrides(value, field), Object.freeze({})), description: value.text
    });
    case 'minecraft:banner_pattern': return value.record(input, { asset_id: value.resource, translation_key: value.string });
    case 'minecraft:jukebox_song': return value.record(input, {
      sound_event: value.sound, description: value.text, length_in_seconds: value.positiveFloat,
      comparator_output: value.range(value.int, 0, 15)
    });
    default: throw new TypeError('物品注册值类型无效。');
  }
}
