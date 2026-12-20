import { redstoneMechanism, validateRedstoneParameters } from '../contracts/redstone.js';

/** @typedef {import('../contracts/block-rules.js').BlockStateRule} Rule */
/** @typedef {import('../contracts/redstone.js').RedstoneRequest} Request */
/** @typedef {import('../contracts/redstone.js').RedstoneValue} Value */
/** @typedef {NonNullable<ReturnType<typeof redstoneMechanism>>} Mechanism */

/** 只读取该操作指定的状态。重复器的供能变化不能确认档位，比较器同理。
 * @param {Rule} rule @param {Mechanism} kind @returns {Value|null} */
export function mechanismValue(rule,kind){
  const p=rule.properties;
  if(kind==='repeater')return /^[1-4]$/.test(p.delay)?Number(p.delay):null;
  if(kind==='comparator')return p.mode==='compare'||p.mode==='subtract'?p.mode:null;
  const state=kind==='lever'||kind==='button'?p.powered:p.open;
  return state==='true'?true:state==='false'?false:null;
}

/** @param {Rule} before @param {Rule} after @param {Mechanism} kind */
export function sameMechanism(before,after,kind){
  if(before.name!==after.name||before.blockId!==after.blockId)return false;
  const fields=kind==='repeater'?['delay','powered','locked']:kind==='comparator'?['mode','powered']:
    kind==='lever'||kind==='button'?['powered']:['open'];
  const prior=before.properties,current=after.properties;
  return Object.keys(prior).every(field=>{
    if(fields.includes(field)||prior[field]===current[field])return true;
    // 朝玩家相反方向开启的栅栏门可在原轴上反向。
    return kind==='gate'&&field==='facing'&&prior.open==='false'&&current.open==='true'&&
      ['north:south','south:north','west:east','east:west'].includes(prior.facing+':'+current.facing);
  });
}

/** @typedef {Readonly<{kind:Mechanism,initial:Value,goals:readonly Value[],pulses:number,holdMs:number,intervalMs:number}>} Plan */
/** @param {Request} input @param {Rule} rule @returns {{plan:Plan,reason:null}|{plan:null,reason:string}} */
export function planRedstone(input,rule){
  if(!validateRedstoneParameters(input))return {plan:null,reason:'invalidOperation'};
  const kind=redstoneMechanism(rule.name);
  if(!kind)return {plan:null,reason:'unsupportedTarget'};
  const initial=mechanismValue(rule,kind);
  if(initial===null)return {plan:null,reason:'unavailableBlock'};
  /** @type {Value[]} */const goals=[];
  let pulses=0,holdMs=0,intervalMs=0;
  if(input.operation==='set_delay'&&typeof initial==='number'&&input.delay!==undefined){
    const count=(input.delay-initial+4)%4;
    for(let i=0;i<count;i++)goals.push((initial+i)%4+1);
  }else if(input.operation==='set_mode'&&typeof initial==='string'&&input.mode!==undefined){
    if(initial!==input.mode)goals.push(input.mode);
  }else if(input.operation==='pulse'&&(kind==='lever'||kind==='button')){
    if(initial!==false)return {plan:null,reason:'pulseRequiresLow'};
    if(kind==='button'&&input.durationMs!==undefined)return {plan:null,reason:'buttonDurationFixed'};
    pulses=input.count??1;
    holdMs=kind==='lever'?input.durationMs??500:0;
    intervalMs=input.intervalMs??100;
  }else if((input.operation==='set_state'||input.operation==='toggle')&&typeof initial==='boolean'){
    if(input.operation==='toggle'||input.state!==initial){
      if(kind==='button'&&initial)return {plan:null,reason:'buttonActive'};
      goals.push(!initial);
    }
  }else return {plan:null,reason:'unsupportedTarget'};
  return {plan:{kind,initial,goals,pulses,holdMs,intervalMs},reason:null};
}
