import source from './data/protocol-1.21.1.json' with { type: 'json' };
import { deepFreeze } from '../../contracts/immutable.js';
import { minecraftBuiltInRegistryCatalog } from './builtInRegistryData.js';

const data = structuredClone(source);
/** @type {any} */
const recipes = data.protocol.play.toClient.types.packet_declare_recipes;
/** @type {{name:string,type:any}[]} */
const recipeFields = recipes[1][0].type[1].type[1];
const serializer = recipeFields.find(field => field.name === 'type');
const names = minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:recipe_serializer');
if (!serializer || !names || names.length !== 23) {
  throw new TypeError('配方描述符需要Java 1.21.1的23项原生注册目录。');
}
// 原生注册表含23项；公开快照多出的banneraddpattern会使后续wire序号错位。
serializer.type[1].mappings = Object.fromEntries(names.map((name, id) => [String(id), name]));

const protocolTypes = /** @type {Record<string, any>} */ (data.protocol.types);
const recipeData = recipeFields.find(field => field.name === 'data')?.type[1].fields;
const ingredient = protocolTypes.ingredient;
if (!recipeData || ingredient?.[0] !== 'array' || ingredient[1].countType !== 'varint' || ingredient[1].type !== 'Slot') {
  throw new TypeError('配方原料列表与固定 1.21.1 描述符不符。');
}
// Ingredient.CONTENTS_STREAM_CODEC 的列表允许零项，但每个列举物品和配方产物都用 ItemStack.STREAM_CODEC。
const recipeItem = ['recipeItem', { type: 'Slot' }];
ingredient[1].type = recipeItem;
for (const format of [recipeData['minecraft:crafting_shaped'], recipeData['minecraft:crafting_shapeless'],
  protocolTypes.minecraft_smelting_format, recipeData['minecraft:stonecutting'], recipeData['minecraft:smithing_transform']]) {
  const result = format?.[0] === 'container' && format[1].find((/** @type {any} */ field) => field.name === 'result');
  if (result?.type !== 'Slot') throw new TypeError('配方产物与固定 1.21.1 描述符不符。');
  result.type = recipeItem;
}
const componentFields = protocolTypes.SlotComponent[1].find((/** @type {any} */ field) => field.name === 'data').type[1].fields;
const foodFields = componentFields.food[1];
const conversion = foodFields.find((/** @type {any} */ field) => field.name === 'usingConvertsTo');
const effects = foodFields.find((/** @type {any} */ field) => field.name === 'effects');
const effect = effects?.type[1].type[1].find((/** @type {any} */ field) => field.name === 'effect');
if (conversion?.type !== 'Slot' || effect?.type !== 'varint' || !protocolTypes.ItemPotionEffect || !protocolTypes.ItemEffectDetail) {
  throw new TypeError('食物描述符需要Java 1.21.1物品和状态效果结构。');
}
// FoodProperties使用Optional<ItemStack>；PossibleEffect包含完整MobEffectInstance及递归Details。
conversion.type = ['option', 'Slot'];
effect.type = 'ItemPotionEffect';
const potionFields = componentFields.potion_contents[1];
if (potionFields.length !== 4 || potionFields[3]?.name !== 'customName') {
  throw new TypeError('药水描述符需要Java 1.21.1的三个原生字段。');
}
// PotionContents的1.21.1流按药水、颜色和效果三个字段读写。
componentFields.potion_contents[1] = potionFields.slice(0, 3);
const instrumentFields = protocolTypes.InstrumentData[1];
const trimFields = protocolTypes.ArmorTrimMaterial[1];
const rangedFields = protocolTypes.ItemBlockProperty[1][2].type[1].fields.false[1];
const predicateNbt = protocolTypes.ItemBlockPredicate[1][2];
if (instrumentFields.map((/** @type {any} */ field) => field.name).join(',') !== 'soundEvent,useDuration,range,description' ||
    trimFields.map((/** @type {any} */ field) => field.name).join(',') !== 'assetName,ingredientId,overrideArmorAssets,description' ||
    rangedFields.map((/** @type {any} */ field) => field.name).join(',') !== 'minValue,maxValue' ||
    predicateNbt.name !== 'nbt' || predicateNbt.type !== 'anonOptionalNbt') {
  throw new TypeError('物品结构描述符需要固定1.21.1来源布局。');
}
// Instrument的使用时长按tick编码，TrimMaterial保留item_model_index和ArmorMaterial注册引用。
protocolTypes.InstrumentData[1] = [instrumentFields[0], { name: 'useDuration', type: 'varint' }, instrumentFields[2]];
protocolTypes.ArmorTrimMaterial[1] = [trimFields[0], trimFields[1], { name: 'itemModelIndex', type: 'f32' },
  { name: 'overrideArmorAssets', type: ['array', { countType: 'varint', type: ['container', [
    { name: 'key', type: 'varint' }, { name: 'value', type: 'string' }
  ]] }] }, trimFields[3]];
// StatePropertiesPredicate的范围上下界分别为Optional<String>。
for (const field of rangedFields) field.type = ['option', 'string'];
predicateNbt.type = ['option', 'anonymousNbt'];

/** 固定公开快照结合Java 1.21.1运行CODEC修正；所有实例取得冻结数据。 */
export const minecraftProtocolData = deepFreeze(data);
