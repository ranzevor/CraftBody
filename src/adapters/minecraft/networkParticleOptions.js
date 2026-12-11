import { readDataRecord } from '../../contracts/data-record.js';
import { minecraftBuiltInRegistryCatalog } from './builtInRegistryData.js';
import { minecraftBlockRules } from './blockRulesData.js';
import { requireComponentDecodeBudget } from './componentDecodeBudget.js';

const types=new Set(minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:particle_type'));
const blocks=new Set(['minecraft:block','minecraft:block_marker','minecraft:falling_dust','minecraft:dust_pillar']);

/** @param {unknown} value */
function number(value) {
  if(typeof value!=='number')throw new TypeError('粒子数值字段需要已解码数值。');
  return value;
}
/** @param {unknown} value */
function int(value) {
  const result=number(value);
  if(!Number.isInteger(result)||result< -2147483648||result>2147483647)throw new TypeError('粒子整数字段需要signed32。');
  return result;
}
/** @param {unknown} value */
function position(value) {
  const result=readDataRecord(value,['x','y','z']);
  return Object.freeze({x:int(result.x),y:int(result.y),z:int(result.z)});
}

/** 固定版本ParticleOptions构造语义，ItemStack由当前包的来源闭包解码。
 * @param {unknown} raw @param {unknown} sharedBudget @param {(value:unknown)=>unknown} decodeItem */
export function decodeNetworkParticleOptions(raw,sharedBudget,decodeItem) {
  const budget=requireComponentDecodeBudget(sharedBudget),input=readDataRecord(raw,['type','data']);
  if(typeof input.type!=='string')throw new TypeError('粒子类型需要固定注册名称。');
  const type='minecraft:'+input.type;
  if(!types.has(type))throw new TypeError('粒子类型不在Java 1.21.1注册表中。');
  budget.step();budget.reserve(4,type.length+16);
  if(blocks.has(type)){
    const stateId=int(input.data);
    if(stateId<0||stateId>=minecraftBlockRules.stateCount)throw new TypeError('粒子方块状态不在固定目录中。');
    const state=minecraftBlockRules.stateById(stateId);
    budget.reserve(4,18);
    return Object.freeze({type,block_state:Object.freeze({name:state.name,properties:state.properties,stateId})});
  }
  switch(type){
    case 'minecraft:dust':{
      const value=readDataRecord(input.data,['red','green','blue','scale']);
      budget.reserve(4,21);
      return Object.freeze({type,color:Object.freeze([number(value.red),number(value.green),number(value.blue)]),
        scale:Math.min(Math.max(number(value.scale),Math.fround(0.01)),4)});
    }
    case 'minecraft:dust_color_transition':{
      const value=readDataRecord(input.data,['fromRed','fromGreen','fromBlue','toRed','toGreen','toBlue','scale']);
      budget.reserve(8,24);
      return Object.freeze({type,from_color:Object.freeze([number(value.fromRed),number(value.fromGreen),number(value.fromBlue)]),
        to_color:Object.freeze([number(value.toRed),number(value.toGreen),number(value.toBlue)]),
        scale:Math.min(Math.max(number(value.scale),Math.fround(0.01)),4)});
    }
    case 'minecraft:entity_effect':return Object.freeze({type,color:int(input.data)});
    case 'minecraft:sculk_charge':return Object.freeze({type,roll:number(input.data)});
    case 'minecraft:shriek':return Object.freeze({type,delay:int(input.data)});
    case 'minecraft:item':{
      const item=decodeItem(input.data);
      if(item===null)throw new TypeError('物品粒子需要非空物品。');
      return Object.freeze({type,item});
    }
    case 'minecraft:vibration':{
      const value=readDataRecord(input.data,['positionType','position','ticks']);
      let destination;
      if(value.positionType==='block'){
        budget.reserve(5,20);destination=Object.freeze({type:'minecraft:block',pos:position(value.position)});
      }else if(value.positionType==='entity'){
        const entity=readDataRecord(value.position,['entityId','entityEyeHeight']);
        budget.reserve(4,43);destination=Object.freeze({type:'minecraft:entity',entity_id:int(entity.entityId),eye_height:number(entity.entityEyeHeight)});
      }else throw new TypeError('振动粒子来源需要方块或实体。');
      return Object.freeze({type,destination,arrival_in_ticks:int(value.ticks)});
    }
    default:
      if(input.data!==undefined&&input.data!==null)throw new TypeError('单位粒子不能携带参数。');
      return Object.freeze({type});
  }
}
