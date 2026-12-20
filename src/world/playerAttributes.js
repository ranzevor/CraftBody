import { types } from 'node:util';
import { DataRecordError, readDataRecord } from '../contracts/data-record.js';
import { resourceLocation, ResourceLocationError } from '../contracts/resource-location.js';
import { minecraft1211Attributes } from '../contracts/player-attributes.js';

/** @typedef {import('../contracts/player-attributes.js').AttributeDefinition} Definition */
/** @typedef {import('../contracts/player-attributes.js').AttributeModifier} Modifier */
/** @typedef {import('../contracts/player-attributes.js').AttributeSource} Source */
/** @typedef {import('../contracts/player-attributes.js').AttributeSnapshot} Snapshot */

export const playerAttributeLimits=Object.freeze({maxNodes:262144,maxTextUnits:2097151,maxSteps:8388608});
const playerDefinitions=Object.freeze(minecraft1211Attributes.filter(item=>item.playerBase!==null));
/** @type {Modifier} */
const sprintingModifier=Object.freeze({id:'minecraft:sprinting',amount:Math.fround(0.3),operation:2});

export class PlayerAttributesError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code,message){super(message);this.name='PlayerAttributesError';this.code=code;}
}
/** @param {string} code @param {string} message @returns {never} */
function reject(code,message){throw new PlayerAttributesError(code,message);}
/** @param {unknown} value @param {string[]} names @returns {Record<string,any>} */
function fields(value,names) {
  try{return readDataRecord(value,names);}
  catch(error) {
    if(error instanceof DataRecordError)reject('invalidAttributes',error.message);
    throw error;
  }
}
/** @param {any} value */
function elements(value) {
  if(types.isProxy(value)||!Array.isArray(value)||Object.getPrototypeOf(value)!==Array.prototype||value.length>playerAttributeLimits.maxNodes)reject('invalidAttributes','属性序列必须为有界连续数组。');
  const keys=Reflect.ownKeys(value);
  if(keys.length!==value.length+1||keys[value.length]!=='length'||keys.some((key,index)=>index<value.length?key!==String(index):key!=='length'))reject('invalidAttributes','属性序列不能含空缺或额外字段。');
  /** @type {any[]} */const result=[];
  for(let index=0;index<value.length;index++) {
    const item=Object.getOwnPropertyDescriptor(value,String(index));
    if(!item||!Object.hasOwn(item,'value'))reject('invalidAttributes','属性序列不能包含访问器。');
    result.push(item.value);
  }
  return result;
}
/** @param {unknown} key */
function definition(key) {
  const id=typeof key==='string'?minecraft1211Attributes.findIndex(item=>item.key===key):key;
  if(typeof id!=='number'||!Number.isInteger(id)||id<0||id>=minecraft1211Attributes.length)reject('unknownAttribute','属性不属于固定1.21.1注册表。');
  return minecraft1211Attributes[id];
}
/** @param {unknown} value */
function resourceId(value) {
  try{return resourceLocation(value);}
  catch(error) {
    if(error instanceof ResourceLocationError)reject('invalidModifierId',error.message);
    throw error;
  }
}
function createBudget() {
  let used=0;
  /** @param {number} [amount] */
  function step(amount=1) {used+=amount;if(used>playerAttributeLimits.maxSteps)reject('attributeStepBudget','属性计算超过步骤预算。');}
  return {step};
}
/** @typedef {ReturnType<typeof createBudget>} Budget */
/** @param {string} value @param {Budget} budget */
function stringHash(value,budget) {let hash=0;for(let index=0;index<value.length;index++){budget.step();hash=(Math.imul(hash,31)+value.charCodeAt(index))|0;}return hash;}
/** @param {string} id @param {Budget} budget */
function mixedHash(id,budget) {
  const separator=id.indexOf(':'),hash=(Math.imul(31,stringHash(id.slice(0,separator),budget))+stringHash(id.slice(separator+1),budget))|0;
  const mixed=Math.imul(hash,-1640531527);return mixed^(mixed>>>16);
}
/** @param {number} expected */
function capacity(expected) {let result=32;while(result<Math.ceil(expected/0.75))result*=2;return result;}
/** @typedef {Readonly<{modifier:Modifier,hash:number}>} Cell */
/** @param {number} [expected] @param {{rows:(Cell|undefined)[],size:number}} [initial] */
function createGroup(expected=0,initial) {
  /** @type {(Cell|undefined)[]} */let rows=initial?initial.rows.slice():new Array(capacity(expected));
  let size=initial?.size??0;
  /** @param {Cell} cell @param {(Cell|undefined)[]} target @param {Budget} budget */
  function place(cell,target,budget) {let index=cell.hash&(target.length-1);while(target[index]){budget.step();index=(index+1)&(target.length-1);}budget.step();target[index]=cell;}
  /** @param {Cell} cell @param {Budget} budget */
  function addCell(cell,budget) {
    place(cell,rows,budget);
    const previous=size++;
    if(previous>=Math.min(rows.length-1,Math.ceil(rows.length*0.75))) {
      /** @type {(Cell|undefined)[]} */const next=new Array(capacity(size+1));
      for(let index=rows.length-1;index>=0;index--){budget.step();if(rows[index])place(/** @type {Cell} */(rows[index]),next,budget);}
      rows=next;
    }
  }
  /** @param {Modifier} modifier @param {Budget} budget */
  function add(modifier,budget) {addCell(Object.freeze({modifier,hash:mixedHash(modifier.id,budget)}),budget);}
  /** @param {Budget} budget */
  function* values(budget) {for(let index=rows.length-1;index>=0;index--){budget.step();if(rows[index])yield /** @type {Cell} */(rows[index]).modifier;}}
  /** @param {Budget} budget */
  function copy(budget) {const result=createGroup(size);for(let index=rows.length-1;index>=0;index--){budget.step();if(rows[index])result.addCell(/** @type {Cell} */(rows[index]),budget);}return result;}
  /** @param {Budget} budget */
  function clone(budget) {budget.step(rows.length);return createGroup(0,{rows,size});}
  /** @param {string} id @param {Budget} budget */
  function remove(id,budget) {
    const mask=rows.length-1;
    let position=mixedHash(id,budget)&mask;
    while(rows[position]?.modifier.id!==id){budget.step();if(!rows[position])return false;position=(position+1)&mask;}
    size--;
    // 与原生开放寻址表相同地移动探测簇，保留其余修饰符的浮点遍历顺序。
    while(true){
      const previous=position;
      position=(position+1)&mask;
      let cell=rows[position];
      while(cell){
        budget.step();const home=cell.hash&mask;
        if(previous<=position?previous>=home||home>position:previous>=home&&home>position)break;
        position=(position+1)&mask;cell=rows[position];
      }
      if(!cell){rows[previous]=undefined;break;}
      rows[previous]=cell;
    }
    if(rows.length>32&&size<Math.min(rows.length-1,Math.ceil(rows.length*0.75))/4){
      /** @type {(Cell|undefined)[]} */const next=new Array(rows.length/2);
      for(let index=rows.length-1;index>=0;index--){budget.step();if(rows[index])place(/** @type {Cell} */(rows[index]),next,budget);}
      rows=next;
    }
    return true;
  }
  return {add,addCell,values,copy,clone,remove};
}
/** @typedef {ReturnType<typeof createGroup>} Group */
/** @typedef {{definition:Definition,base:number,modifiers:readonly Modifier[],groups:Group[],value:number,source:Source}} Instance */
/** @param {number} value @param {Definition} entry */
function sanitize(value,entry) {return Number.isNaN(value)?entry.minimum:value<entry.minimum?entry.minimum:value>entry.maximum?entry.maximum:value;}
/** @param {number} base @param {Group[]} groups @param {Definition} entry @param {Budget} budget */
function calculate(base,groups,entry,budget) {
  let added=base;for(const modifier of groups[0].values(budget))added+=modifier.amount;
  let value=added;for(const modifier of groups[1].values(budget))value+=added*modifier.amount;
  for(const modifier of groups[2].values(budget))value*=1+modifier.amount;
  return sanitize(value,entry);
}
/** @param {Definition} entry @param {number} base @param {readonly Modifier[]} modifiers @param {Source} source @param {Budget} budget @param {Group[]} [groups] @returns {Instance} */
function instance(entry,base,modifiers,source,budget,groups) {
  if(!groups) {
    groups=[createGroup(),createGroup(),createGroup()];
    for(const modifier of modifiers)groups[modifier.operation].add(modifier,budget);
  }
  return {definition:entry,base,modifiers,groups,value:calculate(base,groups,entry,budget),source};
}
/** @param {Definition} entry @param {Instance|undefined} stored @param {number} initial @returns {Snapshot} */
function view(entry,stored,initial) {
  return Object.freeze({id:entry.id,key:entry.key,base:stored?stored.base:initial,
    value:stored?stored.value:sanitize(initial,entry),instantiated:Boolean(stored),
    source:stored?stored.source:Object.freeze({kind:'default',sequence:null,receivedBase:null}),modifiers:stored?stored.modifiers:Object.freeze([])});
}
/** @param {Map<number,Instance>} instances @param {number} latest @param {ReadonlyMap<number,number>} defaults @param {string} missingCode */
function state(instances,latest,defaults,missingCode) {
  const definitions=minecraft1211Attributes.filter(entry=>defaults.has(entry.id));
  let disposed=false;
  /** @type {Readonly<{lastSequence:number,attributes:readonly Snapshot[]}>|null} */let observed=null;
  function current() {if(disposed)reject('disposedAttributes','属性实例已关闭。');}
  /** @param {unknown} input */
  function apply(input) {
    current();
    const packet=fields(input,['properties','sequence']);
    if(!Number.isSafeInteger(packet.sequence)||packet.sequence<=latest)reject('staleAttributeSequence','属性输入线序必须严格递增。');
    const budget=createBudget(),properties=elements(packet.properties),next=new Map(instances);
    let nodes=properties.length*4+1,textUnits=0;
    if(nodes>playerAttributeLimits.maxNodes)reject('attributeBudget','属性输入超过节点预算。');
    for(const raw of properties) {
      budget.step();const property=fields(raw,['key','value','modifiers']),entry=definition(property.key),rows=elements(property.modifiers);
      if(typeof property.value!=='number')reject('invalidAttributeValue','属性base必须为f64数值。');
      nodes+=rows.length*4;
      if(nodes>playerAttributeLimits.maxNodes)reject('attributeBudget','属性修饰符总数超过节点预算。');
      const unique=new Set();
      /** @type {Modifier[]} */const modifiers=[];
      for(const rawModifier of rows) {
        budget.step();const modifier=fields(rawModifier,['uuid','amount','operation']),id=resourceId(modifier.uuid);
        if(typeof modifier.amount!=='number'||!Number.isInteger(modifier.operation)||modifier.operation<0||modifier.operation>2)reject('invalidAttributeModifier','属性修饰符需要f64数值及0至2操作。');
        textUnits+=id.length;
        if(textUnits>playerAttributeLimits.maxTextUnits)reject('attributeBudget','属性修饰符文本超过预算。');
        if(!defaults.has(entry.id))continue;
        if(unique.has(id))reject('duplicateAttributeModifier','同一属性包含重复资源ID修饰符。');
        unique.add(id);modifiers.push(Object.freeze({id,amount:modifier.amount,operation:modifier.operation}));
      }
      if(!defaults.has(entry.id))continue;
      const previous=next.get(entry.id),oldBase=previous?previous.base:/** @type {number} */(defaults.get(entry.id));
      const base=oldBase===property.value?oldBase:property.value;
      // 官方逐项删除旧修饰符后，各分组回到默认最小容量。
      next.set(entry.id,instance(entry,base,Object.freeze(modifiers),Object.freeze({kind:'server',sequence:packet.sequence,receivedBase:property.value}),budget));
    }
    let heldNodes=next.size*4+1,heldText=0;
    for(const stored of next.values()) {
      heldNodes+=stored.modifiers.length*4;
      for(const modifier of stored.modifiers){budget.step();heldText+=modifier.id.length;}
      if(heldNodes>playerAttributeLimits.maxNodes||heldText>playerAttributeLimits.maxTextUnits)reject('attributeBudget','累计属性状态超过持有预算。');
    }
    current();instances=next;latest=packet.sequence;observed=null;
    return snapshot();
  }
  /** @param {unknown} key */
  function read(key) {current();const entry=definition(key);if(!defaults.has(entry.id))reject(missingCode,'该属性不属于当前supplier。');return view(entry,instances.get(entry.id),/** @type {number} */(defaults.get(entry.id)));}
  /** @type {import('../contracts/player-attributes.js').MovementSpeedProjection} */
  function readMovementSpeed(sprinting) {
    current();
    if(typeof sprinting!=='boolean')reject('invalidSprintingState','本地冲刺状态需要明确布尔值。');
    const entry=definition('generic.movement_speed');
    if(!defaults.has(entry.id))reject(missingCode,'该属性不属于当前supplier。');
    const previous=instances.get(entry.id),budget=createBudget();
    const groups=previous?previous.groups.slice():[createGroup(),createGroup(),createGroup()];
    const replaced=previous?.modifiers.find(modifier=>modifier.id===sprintingModifier.id);
    if(replaced){
      groups[replaced.operation]=groups[replaced.operation].clone(budget);
      groups[replaced.operation].remove(sprintingModifier.id,budget);
    }
    if(sprinting){
      if(previous&&replaced?.operation!==2)groups[2]=groups[2].clone(budget);
      groups[2].add(sprintingModifier,budget);
    }
    return calculate(previous?previous.base:/** @type {number} */(defaults.get(entry.id)),groups,entry,budget);
  }
  // 同一属性包之间，物理步进、路径复核和写出检查都可读取本实例的冻结值。
  function snapshot() {
    current();
    if(!observed){
      const attributes=definitions.map(entry=>view(entry,instances.get(entry.id),/** @type {number} */(defaults.get(entry.id))));
      observed=Object.freeze({lastSequence:latest,attributes:Object.freeze(attributes)});
    }
    return observed;
  }
  /** @param {boolean} keepModifiers */
  function respawn(keepModifiers) {
    current();
    if(typeof keepModifiers!=='boolean')reject('invalidRespawnAttributes','重生属性复制需要明确modifier保留标记。');
    const budget=createBudget();
    /** @type {Map<number,Instance>} */const next=new Map();
    for(const [id,previous] of instances) {
      const entry=previous.definition,initial=/** @type {number} */(defaults.get(id));
      const base=keepModifiers?previous.base:initial===previous.base?initial:previous.base;
      const source=Object.freeze({kind:/** @type {const} */('previousEntity'),sequence:previous.source.sequence,receivedBase:previous.source.receivedBase});
      next.set(id,instance(entry,base,keepModifiers?previous.modifiers:Object.freeze([]),source,budget,keepModifiers?previous.groups.map(group=>group.copy(budget)):undefined));
    }
    return state(next,latest,defaults,missingCode);
  }
  function dispose() {if(disposed)return false;disposed=true;observed=null;instances.clear();return true;}
  function fork(){current();return state(new Map(instances),latest,defaults,missingCode);}
  return Object.freeze({apply,read,readMovementSpeed,snapshot,respawn,fork,dispose});
}

/** 属性原语由当前玩家领域实例持有；连接和实体资格由装配方在调用前核验。 */
export function createPlayerAttributes() {return state(new Map(),0,new Map(playerDefinitions.map(entry=>[entry.id,/** @type {number} */(entry.playerBase)])),'notPlayerAttribute');}

/** 与玩家共用属性计算，默认值由实体supplier明确提供。 @param {readonly Readonly<{key:string,base:number}>[]} supplier */
export function createAttributeSet(supplier) {
  const defaults=new Map();
  for(const raw of elements(supplier)){const input=fields(raw,['key','base']),entry=definition(input.key);
    if(typeof input.base!=='number'||!Number.isFinite(input.base)||defaults.has(entry.id))reject('invalidAttributeSupplier','属性supplier需要互异注册项及有限默认值。');
    defaults.set(entry.id,input.base);
  }
  return state(new Map(),0,defaults,'attributeNotInSupplier');
}
