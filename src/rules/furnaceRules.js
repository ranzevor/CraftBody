/** 炉子菜单由 1.21.1 的 AbstractFurnaceBlockEntity 及其两个子类提供。 */
const recipes = Object.freeze({
  'minecraft:furnace':'minecraft:smelting',
  'minecraft:blast_furnace':'minecraft:blasting',
  'minecraft:smoker':'minecraft:smoking'
});
/** @typedef {keyof typeof recipes} FurnaceType */
/** @param {string|null|undefined} block @returns {block is FurnaceType} */
export function isFurnace(block) { return typeof block === 'string' && Object.hasOwn(recipes,block); }
/** @param {FurnaceType} type */
export function furnaceRecipeType(type) { return recipes[type]; }

/** 固定 1.21.1 AbstractFurnaceBlockEntity#getFuel 的写入顺序。标签成员来自当前服务器。 */
const rows = [
  [20000,'lava_bucket'],[16000,'coal_block'],[2400,'blaze_rod'],[1600,'coal charcoal'],
  [300,'#logs #bamboo_blocks #planks bamboo_mosaic #wooden_stairs bamboo_mosaic_stairs'],
  [150,'#wooden_slabs bamboo_mosaic_slab'],
  [300,'#wooden_trapdoors #wooden_pressure_plates #wooden_fences #fence_gates note_block bookshelf chiseled_bookshelf lectern jukebox chest trapped_chest crafting_table daylight_detector #banners bow fishing_rod ladder'],
  [200,'#signs'],[800,'#hanging_signs'],[200,'wooden_shovel wooden_sword wooden_hoe wooden_axe wooden_pickaxe #wooden_doors'],
  [1200,'#boats'],[100,'#wool #wooden_buttons stick #saplings bowl'],[67,'#wool_carpets'],
  [4001,'dried_kelp_block'],[300,'crossbow'],[50,'bamboo'],[100,'dead_bush'],[50,'scaffolding'],
  [300,'loom barrel cartography_table fletching_table smithing_table composter'],[100,'azalea flowering_azalea'],[300,'mangrove_roots']
];
/** @param {(name:string)=>import('../contracts/server-tags.js').TagReadResult} readTag */
export function furnaceFuels(readTag) {
  const excluded=readTag('minecraft:non_flammable_wood');
  if(!excluded.value)return null;
  const forbidden=new Set(excluded.value.memberRefs);
  /** @type {Map<string,number>} */ const ticks=new Map();
  for(const [duration,words] of rows){
    for(const key of String(words).split(' ')){
      if(key.startsWith('#')){
        const tag=readTag('minecraft:'+key.slice(1));
        if(!tag.value || excluded.stateRevision!==tag.stateRevision || !excluded.isCurrent())return null;
        for(const id of tag.value.memberRefs)if(!forbidden.has(id))ticks.set(id,Number(duration));
      }else{
        const id='minecraft:'+key;
        if(!forbidden.has(id))ticks.set(id,Number(duration));
      }
    }
  }
  return Object.freeze({isCurrent:excluded.isCurrent,
    /** @param {string} item @param {FurnaceType} type */
    duration:(item,type)=>Math.floor((ticks.get(item)??0)/(type==='minecraft:furnace'?1:2))});
}
