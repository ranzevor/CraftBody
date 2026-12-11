import { isPlainFullBlock } from '../contracts/block-work.js';

/** @typedef {import('../contracts/block-rules.js').BlockStateRule} Rule */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../contracts/kernel.js').Position} Position */
/** @typedef {import('../contracts/block-work.js').Face} Face */
/** @typedef {import('../contracts/block-work.js').BlockStateFilter} State */
/** @typedef {import('../contracts/player-entity.js').PlayerEntitySnapshot} Player */
/** @typedef {import('../contracts/server-tags.js').TagReadResult} Tag */
/** @typedef {'full'|'bottom'|'top'} Occupancy */

const f = Math.fround;
const falling = new Set(['minecraft:sand','minecraft:gravel']);
const workstations = new Set(['minecraft:chest','minecraft:trapped_chest','minecraft:furnace','minecraft:blast_furnace','minecraft:smoker','minecraft:crafting_table']);
const torches = new Set(['minecraft:torch','minecraft:wall_torch','minecraft:soul_torch','minecraft:soul_wall_torch']);

/** 固定注册的普通 BlockItem、SnowyDirtBlock、重力方块和实际 SlabBlock。
 * @param {Rule|null} rule */
export function placeable(rule) {
  return !!rule && (isPlainFullBlock(rule.name) || rule.name === 'minecraft:grass_block' || falling.has(rule.name) || !!rule.slabType);
}

/** @param {Rule} rule */
export function digReason(rule) {
  if (rule.isAir) return 'targetIsAir';
  if (!rule.diggable || rule.hardness < 0) return 'blockUnbreakable';
  return placeable(rule) || workstations.has(rule.name) || torches.has(rule.name) ? null : 'digRulesUnavailable';
}

/** @param {Rule} start @param {Rule|null} after */
export function matchesDugBlock(start, after) {
  if (!after) return false;
  if (!start.fluid) return after.name === 'minecraft:air';
  return after.name === 'minecraft:' + start.fluid.kind && after.properties.level === '0' && start.fluid.source;
}

/** Tool#getMiningSpeed 和 isCorrectForDrops 各自选取第一个含对应字段的匹配规则。
 * @param {Stack|null} stack @param {Rule} block @param {(name:string)=>Tag} readTag */
function toolValues(stack, block, readTag) {
  const component = stack?.components.find(entry => entry.type === 'minecraft:tool');
  const requiresTool = block.harvestTools.length > 0;
  if (!component) return {speed:1, correct:!requiresTool};
  const tool = /** @type {{rules:{blocks:string|readonly string[],speed?:number,correct_for_drops?:boolean}[],default_mining_speed:number}} */(component.value);
  let speed, correct = requiresTool ? undefined : true;
  for (const rule of tool.rules) {
    if (speed !== undefined && correct !== undefined) break;
    if ((speed !== undefined || rule.speed === undefined) && (correct !== undefined || rule.correct_for_drops === undefined)) continue;
    const blocks = rule.blocks;
    let match;
    if (typeof blocks === 'string' && blocks.startsWith('#')) {
      const tag = readTag(blocks.slice(1));
      if (!tag.value || !tag.isCurrent()) return null;
      match = tag.value.memberIds.includes(block.blockId);
    } else match = typeof blocks === 'string' ? blocks === block.name : blocks.includes(block.name);
    if (match) {
      speed ??= rule.speed;
      correct ??= rule.correct_for_drops;
    }
  }
  return {speed:speed ?? tool.default_mining_speed, correct:correct ?? false};
}

/** Java 1.21.1 Player#getDestroySpeed / BlockBehaviour#getDestroyProgress，每处 float 运算单独舍入。
 * @param {Rule} block @param {Stack|null} stack @param {Player} player @param {boolean|null} grounded
 * @param {boolean|null} submerged @param {(name:string)=>Tag} readTag */
export function destroyProgress(block, stack, player, grounded, submerged, readTag) {
  if (grounded === null || submerged === null || digReason(block) || stack?.id === 'minecraft:debug_stick') return null;
  const tool = toolValues(stack, block, readTag);
  if (!tool || !Number.isFinite(tool.speed) || tool.speed < 0) return null;
  /** @param {string} key */
  const attribute = key => player.attributes.attributes.find(value => value.key === key)?.value ?? NaN;
  /** @param {string} name */
  const amplifier = name => player.effects.effects.find(value => value.effect === 'minecraft:' + name)?.amplifier ?? -1;
  let speed = f(tool.speed);
  if (speed > 1) speed = f(speed + f(attribute('player.mining_efficiency')));
  const haste = Math.max(amplifier('haste'), amplifier('conduit_power'));
  if (haste >= 0) speed = f(speed * f(1 + f((1 + haste) * f(0.2))));
  const fatigue = amplifier('mining_fatigue');
  if (fatigue >= 0) speed = f(speed * f([0.3,0.09,0.0027,0.00081][Math.min(3, fatigue)]));
  speed = f(speed * f(attribute('player.block_break_speed')));
  if (submerged) speed = f(speed * f(attribute('player.submerged_mining_speed')));
  if (!grounded) speed = f(speed / 5);
  if (!Number.isFinite(speed) || speed <= 0) return null;
  return block.hardness === 0 ? 1 : Math.min(1, f(f(speed / block.hardness) / (tool.correct ? 30 : 100)));
}

const directions = /** @type {const} */([
  ['up',0,1,0],['north',0,0,-1],['south',0,0,1],['west',-1,0,0],['east',1,0,0],['down',0,-1,0]
]);
/** @param {Position} target @param {Face|undefined} face @param {boolean} merge */
export function placementCandidates(target, face, merge) {
  return directions.filter(([side]) => !face || side === face).map(([side,x,y,z]) =>
    ({position:merge ? target : {x:target.x-x,y:target.y-y,z:target.z-z},face:side}));
}

/** 原版 SlabBlock#canBeReplaced 对直接点击与相邻占位分开判定。
 * @param {Rule} support @param {string} item @param {Face} face @param {number} cursorY */
function mergesSlab(support, item, face, cursorY) {
  if (support.name !== item || !support.slabType || support.slabType === 'double') return false;
  return support.slabType === 'bottom' ? face === 'up' || face !== 'down' && cursorY > 0.5 :
    face === 'down' || face !== 'up' && cursorY <= 0.5;
}

/** @param {Rule} start @param {Rule} material */
export function targetAccepts(start, material) {
  return start.isAir || start.name === 'minecraft:water' || start.name === 'minecraft:lava' ||
    !!material.slabType && start.name === material.name && (start.slabType === 'top' || start.slabType === 'bottom');
}

/** @param {Rule} rule */
export function knownSolidSupport(rule) {
  return placeable(rule) || workstations.has(rule.name);
}

/** 用服务端收到的 float 光标求放置状态；BlockItem 在放置后应用有效的 block_state 属性。
 * @param {Rule} material @param {Rule} start @param {Rule} support @param {Face} face @param {number} cursorY
 * @param {boolean} direct @param {boolean|null} snowy @param {Stack} held
 * @returns {{state:State,occupancy:Occupancy,initialOccupancy:Occupancy}|null} */
export function placementState(material, start, support, face, cursorY, direct, snowy, held) {
  if (!placeable(material) || !targetAccepts(start, material)) return null;
  if (direct !== mergesSlab(support, held.id, face, cursorY)) return null;
  if (!direct && (!knownSolidSupport(support) || workstations.has(support.name))) return null;
  /** @type {Record<string,string>} */
  const properties = {...material.properties};
  const slab = !!material.slabType;
  if (slab) {
    properties.type = direct ? 'double' : face === 'down' || face !== 'up' && cursorY > 0.5 ? 'top' : 'bottom';
    properties.waterlogged = String(!direct && start.name === 'minecraft:water' && start.fluid?.source === true);
  } else if (material.name === 'minecraft:grass_block') {
    if (snowy === null) return null;
    properties.snowy = String(snowy);
  }
  /** @returns {Occupancy} */
  const occupancy = () => slab && (properties.type === 'top' || properties.type === 'bottom') ? properties.type : 'full';
  const initialOccupancy = occupancy();
  const override = /** @type {Readonly<Record<string,string>>|undefined} */(held.components.find(entry => entry.type === 'minecraft:block_state')?.value);
  if (override) for (const [key, value] of Object.entries(override)) {
    if (!Object.hasOwn(properties, key)) continue;
    if (key === 'type' && slab && ['bottom','top','double'].includes(value) ||
        (key === 'waterlogged' || key === 'snowy') && (value === 'true' || value === 'false')) properties[key] = value;
  }
  return {state:{name:material.name,properties},occupancy:occupancy(),initialOccupancy};
}

/** @param {string} name */
export function fallsWhenUnsupported(name) { return falling.has(name); }
