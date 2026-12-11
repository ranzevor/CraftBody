import { parseResourceLocation } from './resource-location.js';

/** @typedef {'down'|'up'|'north'|'south'|'west'|'east'} Face */
/** @typedef {import('./kernel.js').Position} Position */
/** @typedef {Readonly<Position & {expectedState?:string,face?:Face}>} DigRequest */
/** @typedef {Readonly<DigRequest & {item:string,desiredState?:string}>} PlaceRequest */
/** @typedef {Readonly<{name:string,properties:Readonly<Record<string,string>>}>} BlockStateFilter */
/** @typedef {Readonly<{outcome:'achieved'|'unmet'|'unknown',sentToServer:boolean,beforeBlock:string|null,
 * afterBlock:string|null,face:Face|null,hitPoint:Position|null,consumedCount:number|null,reason:string|null}>} BlockWorkResult */

const identifier = '(?:[a-z0-9_.-]+:)?[a-z0-9_./-]+';
const field = '[a-z0-9_]+';
const pair = field + '=' + field;
// 属性顺序不限；在列表中第二次出现相同键时拒绝整个表达式。
const distinct = '(?![^\\[]*\\[(?:' + pair + ',)*(' + field + ')=' + field + ',(?:' + pair + ',)*\\1=)';
export const blockStatePattern = '^' + distinct + identifier + '(?:\\[' + pair + '(?:,' + pair + ')*\\])?$(?![\\s\\S])';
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

/** Java 1.21.1 注册的无定向状态、完整一格轮廓普通 BlockItem。 */
const plainBlocks = new Set([
  'stone','granite','polished_granite','diorite','polished_diorite','andesite','polished_andesite','dirt','coarse_dirt',
  'cobblestone','glass','stone_bricks','bricks','obsidian','crafting_table','clay','smooth_stone','cobbled_deepslate',
  'mossy_cobblestone','iron_block','copper_block','bedrock',
  ...'oak spruce birch jungle acacia cherry dark_oak mangrove bamboo crimson warped'.split(' ').map(wood => wood + '_planks'),
  ...'white orange magenta light_blue yellow lime pink gray light_gray cyan purple blue brown green red black'.split(' ').map(dye => dye + '_wool')
].map(name => 'minecraft:' + name));
/** @param {string} name */
export function isPlainFullBlock(name) { return plainBlocks.has(name); }
