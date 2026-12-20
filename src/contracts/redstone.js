/** @typedef {import('./block-work.js').Face} Face */
/** @typedef {import('./kernel.js').Position} Position */
/** @typedef {typeof redstoneOperations[number]} RedstoneOperation */
/** @typedef {boolean|number|'compare'|'subtract'} RedstoneValue */
/** @typedef {Readonly<Position & {operation:RedstoneOperation,state?:boolean,delay?:number,mode?:'compare'|'subtract',
 * count?:number,durationMs?:number,intervalMs?:number,hand?:'main'|'off',face?:Face}>} RedstoneRequest */
/** @typedef {Readonly<{position:Position,block:string|null,operation:RedstoneOperation,hand:'main'|'off'|null,face:Face|null,
 * before:RedstoneValue|null,after:RedstoneValue|null,sentToServer:boolean|null,confirmedInteractions:number,
 * completedPulses:number,restored:boolean|null,handStatus:'unchanged'|'restored'|'changed'|'unknown',reason:string|null}>} RedstoneData */

export const redstoneOperations=Object.freeze(/** @type {const} */(['set_state','toggle','set_delay','set_mode','pulse']));
const faces=['down','up','north','south','west','east'];
const modes=['compare','subtract'];
const duration={type:'integer',minimum:50,maximum:120000};
export const redstoneReasons=Object.freeze([
  'invalidOperation','unsupportedTarget','survivalRequired','windowInUse','handUnsupported','handOccupied','handChanged',
  'secondaryUse','targetChanged','columnChanged','viewUnavailable','playerUnavailable','playerModeUnavailable',
  'rangeUnavailable','outOfReach','faceUnavailable','entityCoverageUnavailable','entityOccluded','unsupportedOutline',
  'borderUnavailable','outsideBorder','unavailableBlock','occluded','noOutline','notReady','notSent','sequenceExhausted',
  'buttonDurationFixed','buttonActive','pulseRequiresLow','restoreUnavailable','expired','cancelled','stale','unconfirmed'
]);
export const redstoneParameters=Object.freeze({
  operation:{type:'string',minLength:5,maxLength:9,enum:redstoneOperations},
  hand:{type:'string',minLength:3,maxLength:4,enum:['main','off']},
  face:{type:'string',minLength:2,maxLength:5,enum:faces},
  state:{type:'boolean'},delay:{type:'integer',minimum:1,maximum:4},
  mode:{type:'string',minLength:7,maxLength:8,enum:modes},
  count:{type:'integer',minimum:1,maximum:64},durationMs:duration,intervalMs:duration
});
const requiredFields=Object.freeze({set_state:'state',set_delay:'delay',set_mode:'mode'});
export const redstoneConditions=Object.freeze([
  ...Object.entries(requiredFields).map(([operation,field])=>({
    if:{properties:{operation:{const:operation}}},then:{properties:{[field]:{}},required:[field]},else:{properties:{[field]:false}}
  })),
  {if:{properties:{operation:{const:'pulse'}}},
    then:{if:{properties:{intervalMs:{}},required:['intervalMs']},then:{required:['count'],properties:{count:{type:'integer',minimum:2}}}},
    else:{properties:{count:false,durationMs:false,intervalMs:false}}}
]);

/** 只有脉冲之间才存在间隔。按钮与拉杆的时长约束由目标方块决定。
 * @param {Record<string,any>} value */
export function validateRedstoneParameters(value){
  if(!redstoneOperations.includes(value.operation))return false;
  for(const [name,schema] of Object.entries(redstoneParameters)){
    if(!Object.hasOwn(value,name))continue;
    const field=value[name];
    if('enum' in schema){if(!/** @type {readonly string[]} */(schema.enum).includes(field))return false;}
    else if('minimum' in schema){if(!Number.isInteger(field)||field<schema.minimum||field>schema.maximum)return false;}
    else if(typeof field!=='boolean')return false;
  }
  for(const [operation,field] of Object.entries(requiredFields)){
    if((value.operation===operation)!==Object.hasOwn(value,field))return false;
  }
  if(value.operation!=='pulse')return !['count','durationMs','intervalMs'].some(key=>Object.hasOwn(value,key));
  return value.intervalMs===undefined||value.count>=2;
}

const binary={type:['boolean','null']};
const delay={type:['integer','null'],minimum:1,maximum:4};
const mode={enum:[...modes,null]};
const zero={const:0};
/** @param {object} value */
const states=value=>({before:value,after:value});
const properties={
  position:{$ref:'#/$defs/BlockPosition'},block:{type:['string','null'],minLength:1,maxLength:200},
  operation:{enum:redstoneOperations},hand:{enum:['main','off',null]},face:{enum:[...faces,null]},
  before:{},after:{},sentToServer:binary,confirmedInteractions:{type:'integer',minimum:0,maximum:128},
  completedPulses:{type:'integer',minimum:0,maximum:64},restored:binary,
  handStatus:{enum:['unchanged','restored','changed','unknown']},reason:{enum:[...redstoneReasons,null]}
};
export const redstoneDataSchema=Object.freeze({
  type:'object',properties,additionalProperties:false,minProperties:Object.keys(properties).length,
  allOf:[
    {if:{properties:{operation:{const:'set_delay'}}},then:{properties:{...states(delay),confirmedInteractions:{enum:[0,1,2,3]}}},
      else:{if:{properties:{operation:{const:'set_mode'}}},then:{properties:states(mode)},else:{properties:states(binary)}}},
    {if:{properties:{operation:{const:'pulse'}}},else:{properties:{completedPulses:zero,restored:{type:'null'}}}},
    {if:{properties:{operation:{enum:['set_state','toggle','set_mode']}}},then:{properties:{confirmedInteractions:{enum:[0,1]}}}},
    {if:{properties:{sentToServer:{const:true}}},else:{properties:{confirmedInteractions:zero,completedPulses:zero}}}
  ]
});

const wood='(?:oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry|bamboo|crimson|warped)';
const buttons=new RegExp('^minecraft:(?:'+wood+'|stone|polished_blackstone)_button$');
const gates=new RegExp('^minecraft:'+wood+'_fence_gate$');
const doors=new RegExp('^minecraft:(?:'+wood+'|(?:waxed_)?(?:(?:exposed|weathered|oxidized)_)?copper)_(?:door|trapdoor)$');
/** @param {string} name */
export function redstoneMechanism(name) {
  if(name==='minecraft:lever')return 'lever';
  if(name==='minecraft:repeater')return 'repeater';
  if(name==='minecraft:comparator')return 'comparator';
  if(buttons.test(name))return 'button';
  if(gates.test(name))return 'gate';
  if(doors.test(name))return name.endsWith('_trapdoor')?'trapdoor':'door';
  return null;
}

/** 只对原操作和指定格确认效果。已满足的设置可零交互，切换或脉冲不能零交互达标。
 * @param {RedstoneRequest} request @param {RedstoneData} data @param {string} outcome */
export function redstoneResultMatches(request,data,outcome){
  const {position,operation,before,after,confirmedInteractions:clicks,completedPulses:pulses}=data;
  if(position.x!==request.x||position.y!==request.y||position.z!==request.z||operation!==request.operation||
     data.face!==null&&request.face!==undefined&&data.face!==request.face||
     data.hand!==null&&request.hand!==undefined&&data.hand!==request.hand||
     clicks>0&&(data.hand!=='main'||data.face===null)||pulses>(request.count??1))return false;
  const kind=data.block&&redstoneMechanism(data.block);
  if(pulses>0&&(kind!=='lever'&&kind!=='button'||clicks<pulses*(kind==='lever'?2:1)))return false;
  if(outcome!=='achieved')return true;
  if(!kind||data.reason!==null||request.hand==='off'||data.sentToServer!==(clicks>0)||before===null||after===null||
    !['unchanged','restored'].includes(data.handStatus))return false;
  switch(operation){
    case 'set_delay':
      return kind==='repeater'&&typeof before==='number'&&after===request.delay&&clicks===(after-before+4)%4;
    case 'set_mode':
      return kind==='comparator'&&after===request.mode&&clicks===Number(before!==after);
    case 'pulse':
      return (kind==='lever'||kind==='button'&&request.durationMs===undefined)&&before===false&&after===false&&
        pulses===(request.count??1)&&clicks===pulses*(kind==='lever'?2:1)&&data.restored===true;
    default:
      if(kind==='repeater'||kind==='comparator'||typeof before!=='boolean')return false;
      return after===(operation==='toggle'?!before:request.state)&&clicks===Number(before!==after)&&!(kind==='button'&&before&&!after);
  }
}
