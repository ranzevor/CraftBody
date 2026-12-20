import { parseBlockState } from '../contracts/block-work.js';
import { observedRedstoneKind, redstoneStateFields } from '../contracts/redstone-observation.js';

/** @typedef {import('../contracts/kernel.js').Position} Position */
/** @typedef {import('../contracts/block-observation.js').BlockObservation} Block */
/** @typedef {import('../contracts/redstone-observation.js').RedstoneKind} Kind */
/** @typedef {import('../contracts/redstone-observation.js').RedstoneObservation} Result */
/** @typedef {{powered:boolean|null,open:boolean|null,lit:boolean|null,locked:boolean|null,
 * delay:number|null,power:number|null,mode:'compare'|'subtract'|null}} State */
/** @type {Readonly<State>} */
const empty=Object.freeze({powered:null,open:null,lit:null,locked:null,delay:null,power:null,mode:null});

/** 仅投影本格实际状态。powered 和 lit 都不能代替数值强度，开合状态也不能说明供电来源。
 * @param {Kind} kind @param {Readonly<Record<string,string>>} properties */
function observeState(kind,properties){
  /** @type {State} */const state={...empty};
  for(const key of /** @type {(keyof State)[]} */(Object.keys(redstoneStateFields))){
    if(!redstoneStateFields[key].includes(kind))continue;
    const value=properties[key];
    if(key==='power'||key==='delay'){
      if(!/^(0|[1-9]|1[0-5])$/.test(value))return null;
      const n=Number(value);
      if(key==='delay'&&(n<1||n>4))return null;
      state[key]=n;
    }else if(key==='mode'){
      if(value!=='compare'&&value!=='subtract')return null;
      state.mode=value;
    }else{
      if(value!=='true'&&value!=='false')return null;
      state[key]=value==='true';
    }
  }
  return state;
}

/** @param {(position:Position,signal:AbortSignal)=>Block} readBlock */
export function createRedstoneObservation(readBlock){
  /** @param {Position} target @param {AbortSignal} signal @returns {Result} */
  return function observe(target,signal){
    const position=Object.freeze({x:target.x,y:target.y,z:target.z});
    /** @param {boolean} complete */
    const coverage=complete=>Object.freeze({strategy:/** @type {const} */('direct_line_of_sight'),complete});
    /** @param {NonNullable<Block['reason']>} reason @param {string|null} [dimension] @returns {Result} */
    function unknown(reason,dimension=null){
      return Object.freeze({position,dimension,block:null,face:null,coverage:coverage(false),reason,kind:null,...empty});
    }
    if(signal.aborted)return unknown('expired');
    const seen=readBlock(position,signal);
    if(signal.aborted||seen.position.x!==position.x||seen.position.y!==position.y||seen.position.z!==position.z)return unknown('expired');
    if(seen.reason)return unknown(seen.reason,seen.dimension);
    if(!seen.coverage.complete||seen.coverage.strategy!=='direct_line_of_sight'||!seen.dimension)return unknown('not_synced');
    const value=parseBlockState(seen.block);
    if(!value)return unknown('not_synced');
    const kind=observedRedstoneKind(value.name);
    const visible={position,dimension:seen.dimension,block:value.name,face:seen.face,coverage:coverage(true)};
    if(!kind)return Object.freeze({...visible,reason:/** @type {const} */('not_redstone'),kind:null,...empty});
    const state=observeState(kind,value.properties);
    if(!state||!seen.face)return unknown('not_synced',seen.dimension);
    return Object.freeze({...visible,kind,reason:null,...state});
  };
}
