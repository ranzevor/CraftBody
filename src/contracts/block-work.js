import { parseResourceLocation } from './resource-location.js';

/** @typedef {'down'|'up'|'north'|'south'|'west'|'east'} Face */
/** @typedef {import('./kernel.js').Position} Position */
/** @typedef {Readonly<Position & {expectedState?:string,face?:Face}>} DigRequest */
/** @typedef {Readonly<DigRequest & {item:string,desiredState?:string}>} PlaceRequest */
/** @typedef {Readonly<{name:string,properties:Readonly<Record<string,string>>}>} BlockStateFilter */
/** @typedef {Readonly<{outcome:'achieved'|'unmet'|'unknown',sentToServer:boolean,beforeBlock:string|null,
 * afterBlock:string|null,face:Face|null,hitPoint:Position|null,consumedCount:number|null,reason:string|null}>} BlockWorkResult */

const directions = /** @type {const} */([
  ['up',0,1,0],['north',0,0,-1],['south',0,0,1],['west',-1,0,0],['east',1,0,0],['down',0,-1,0]
]);
/** @param {Position} target @param {Face|undefined} face @param {boolean} merge */
export function placementCandidates(target, face, merge) {
  return directions.filter(([side]) => !face || side === face).map(([side,x,y,z]) =>
    ({position:merge ? target : {x:target.x-x,y:target.y-y,z:target.z-z},face:side}));
}

// “!”到“@”及“[”到“~”覆盖去掉大写字母的可见 ASCII，再按字段位置收窄标点。
// 因此单词字符只可能是小写字母、数字或下划线。等号前的单词边界正是属性键起点。
const distinct = String.raw`(?!.*([^!-@\[-~]|\b(\w+)=.*,\2=))`;
const identifier = String.raw`([\w.-]+:)?[\w./-]+`;
const pair = String.raw`\w+=\w+`;
export const blockStatePattern = '^' + distinct + identifier + '(\\[' + pair + '(,' + pair + ')*\\])?(?![\\s\\S])';
const syntax = new RegExp(blockStatePattern);

/** @param {unknown} text @returns {BlockStateFilter|null} */
export function parseBlockState(text) {
  if (typeof text !== 'string' || text.length > 200 || !syntax.test(text)) return null;
  const start = text.indexOf('[');
  const name = parseResourceLocation(start < 0 ? text : text.slice(0, start));
  const pairs = start < 0 ? [] : text.slice(start + 1, -1).split(',').map(entry => entry.split('='));
  return Object.freeze({name, properties: Object.freeze(Object.fromEntries(pairs))});
}

/** @param {BlockStateFilter|null|undefined} state @returns {string|null} */
export function formatBlockState(state) {
  if (!state) return null;
  const keys = Object.keys(state.properties).sort();
  if (!keys.length) return state.name;
  return state.name + '[' + keys.map(key => key + '=' + state.properties[key]).join(',') + ']';
}

/** @param {BlockStateFilter} filter @param {BlockStateFilter} state */
export function matchesBlockState(filter, state) {
  return filter.name === state.name && Object.entries(filter.properties)
    .every(([key, value]) => Object.hasOwn(state.properties, key) && state.properties[key] === value);
}

export const dyeColors=Object.freeze(/** @type {const} */(['white','orange','magenta','light_blue','yellow','lime','pink','gray',
  'light_gray','cyan','purple','blue','brown','green','red','black']));

/** Java 1.21.1 注册的无定向状态、完整一格轮廓普通 BlockItem。 */
const plainBlocks = new Set([
  'stone','granite','polished_granite','diorite','polished_diorite','andesite','polished_andesite','dirt','coarse_dirt',
  'cobblestone','glass','stone_bricks','bricks','obsidian','crafting_table','clay','smooth_stone','cobbled_deepslate',
  'mossy_cobblestone','iron_block','copper_block','bedrock',
  ...'oak spruce birch jungle acacia cherry dark_oak mangrove bamboo crimson warped'.split(' ').map(wood => wood + '_planks'),
  ...dyeColors.map(dye => dye + '_wool')
].map(name => 'minecraft:' + name));
/** @param {string} name */
export function isPlainFullBlock(name) { return plainBlocks.has(name); }

const naturalGround=new Set(['minecraft:grass_block','minecraft:rooted_dirt','minecraft:podzol','minecraft:mycelium']);
const plants=new Set(['minecraft:short_grass','minecraft:tall_grass','minecraft:fern','minecraft:large_fern']);
/** @param {string} name */
export function isGroundBlock(name){return isPlainFullBlock(name)||naturalGround.has(name);}
/** @param {string} name */
export function isPassablePlant(name){return plants.has(name);}

/** 仅作为完整参考面参与命中、支撑判定，不加入可放置物品集合。
 * @param {string} name */
export function isReferenceBlock(name) { return name==='minecraft:gold_block'||name==='minecraft:magma_block'; }
