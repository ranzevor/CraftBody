import { readDataRecord, DataRecordError } from '../../contracts/data-record.js';
import { resourceLocation, ResourceLocationError } from '../../contracts/resource-location.js';

const modes=Object.freeze(['survival','creative','adventure','spectator']);
export class PlayerSpawnInputError extends TypeError {
  /** @param {string} message */
  constructor(message) {super(message);this.name='PlayerSpawnInputError';this.code='invalidSpawnInfoInput';}
}
/** @param {string} message @returns {never} */
function reject(message) {throw new PlayerSpawnInputError(message);}
/** @param {unknown} value @param {readonly string[]} names */
function record(value,names) {
  try{return readDataRecord(value,names);}
  catch(error) {if(error instanceof DataRecordError)reject(error.message);throw error;}
}
/** @param {unknown} value @param {number} min @param {number} max */
function integer(value,min,max) {
  if(typeof value!=='number'||!Number.isInteger(value)||value<min||value>max)reject('出生信息整数超出字段范围。');
  return value===0?0:value;
}
/** @param {unknown} value */
function resource(value) {
  try{resourceLocation(value);return /** @type {string} */(value);}
  catch(error) {if(error instanceof ResourceLocationError)reject(error.message);throw error;}
}
/** @param {unknown} value */
function boolean(value) {if(typeof value!=='boolean')reject('出生信息需要已解码布尔值。');return value;}
/** @param {unknown} value */
function currentMode(value) {
  if(typeof value==='string') {
    const id=modes.indexOf(value);if(id<0)reject('模式名称不属于固定1.21.1映射。');return id;
  }
  return integer(value,-128,127);
}
/** @param {unknown} value */
function death(value) {
  if(value===undefined)return null;
  const input=record(value,['dimensionName','location']),location=record(input.location,['x','y','z']);
  return Object.freeze({dimensionRef:resource(input.dimensionName),position:Object.freeze({
    x:integer(location.x,-33554432,33554431),y:integer(location.y,-2048,2047),z:integer(location.z,-33554432,33554431)})});
}

/** 将严格包体的固定SpawnInfo别名转为领域输入，不签发实体或同步资格。 @param {unknown} value */
export function playerSpawnInput(value) {
  const input=record(value,['dimension','name','hashedSeed','gamemode','previousGamemode','isDebug','isFlat','death','portalCooldown']);
  const hashedBiomeSeed=input.hashedSeed;
  if(typeof hashedBiomeSeed!=='bigint'||BigInt.asIntN(64,hashedBiomeSeed)!==hashedBiomeSeed)reject('出生信息混淆种子需要完整signed64整数。');
  return Object.freeze({dimensionTypeId:integer(input.dimension,0,2147483647),dimensionRef:resource(input.name),hashedBiomeSeed,
    rawGamemode:currentMode(input.gamemode),rawPreviousGamemode:integer(input.previousGamemode,-128,127),
    isDebug:boolean(input.isDebug),isFlat:boolean(input.isFlat),deathLocation:death(input.death),
    portalCooldown:integer(input.portalCooldown,-2147483648,2147483647)});
}
