/** @typedef {import('../contracts/inventory-window.js').WindowLayout} Layout */
const menuSlots=Object.freeze({
  generic_9x1:9,generic_9x2:18,generic_9x3:27,generic_9x4:36,generic_9x5:45,generic_9x6:54,
  generic_3x3:9,crafter_3x3:9,anvil:3,beacon:1,blast_furnace:3,brewing_stand:5,crafting:10,
  enchantment:2,furnace:3,grindstone:3,hopper:5,lectern:1,loom:4,merchant:3,shulker_box:27,
  smithing:4,smoker:3,cartography_table:3,stonecutter:2
});
/** @type {Layout} */
export const playerWindowLayout=Object.freeze({kind:'player',type:'minecraft:inventory',slotCount:46,containerSlots:9,playerSlotOffset:9});

/** @param {string} type @returns {Layout} */
export function menuWindowLayout(type) {
  if(typeof type!=='string'||!type.startsWith('minecraft:'))throw new TypeError('菜单需要完整注册名称。');
  const name=type.slice(10);
  if(!Object.hasOwn(menuSlots,name))throw new TypeError('菜单类型未注册。');
  const count=menuSlots[/** @type {keyof typeof menuSlots} */(name)],hasPlayer=name!=='lectern';
  return Object.freeze({kind:'menu',type,slotCount:count+(hasPlayer?36:0),containerSlots:count,playerSlotOffset:hasPlayer?count:null});
}

/** 原生马匹包携带inventoryColumns，前两槽为鞍与身体装备，其后每列三槽。
 * @param {number} columns @returns {Layout} */
export function horseWindowLayout(columns) {
  if(!Number.isInteger(columns)||columns<0||columns>10909)throw new TypeError('马匹库存列数超出signed16槽位范围。');
  const count=2+columns*3;
  return Object.freeze({kind:'horse',type:'minecraft:horse',slotCount:count+36,containerSlots:count,playerSlotOffset:count});
}

/** 窗口内背包与快捷栏按原生末尾36槽映射到玩家9至44槽。
 * @param {Layout} layout @param {number} slot @returns {number|null} */
export function windowPlayerSlot(layout,slot) {
  if(!Number.isInteger(slot)||slot<0||slot>=layout.slotCount)throw new TypeError('窗口槽位超出范围。');
  if(layout.playerSlotOffset===null||slot<layout.playerSlotOffset||slot>=layout.playerSlotOffset+36)return null;
  return 9+slot-layout.playerSlotOffset;
}
