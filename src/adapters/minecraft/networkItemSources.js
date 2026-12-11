import {requireProtocolPacketReceipt} from './protocolLifecycle.js';
import {Buffer} from 'node:buffer';
import {types} from 'node:util';
import {createWireCursor} from './wireCursor.js';
import {requireCapturedWireSlots} from './wirePreflight.js';
import {readComponentWireNbt} from './wireNbt.js';
import {requireComponentDecodeBudget} from './componentDecodeBudget.js';
import {deepFreeze} from '../../contracts/immutable.js';
import {createRecipeDecodeBudget} from './recipeDecodeBudget.js';
import {createNetworkItemEncoding} from './networkItemEncoding.js';

/** @type {Readonly<Record<string,number>>} */
const scalarComponentIds=Object.freeze({max_stack_size:1,max_damage:2,damage:3,unbreakable:4,custom_model_data:13,
 hide_additional_tooltip:14,hide_tooltip:15,repair_cost:16,enchantment_glint_override:18,fire_resistant:21,
 rarity:8,creative_slot_lock:17,map_color:25,map_id:26,map_post_processing:28,ominous_bottle_amplifier:41,note_block_sound:48,base_color:50});
/** @type {Readonly<Record<string,number>>} */
const nbtComponentIds=Object.freeze({custom_data:0,custom_name:5,item_name:6,intangible_projectile:19,map_decorations:27,
 debug_stick_state:36,entity_data:37,bucket_entity_data:38,block_entity_data:39,recipes:43,lock:55,container_loot:56});
/** @type {Readonly<Record<string,number>>} */
const extendedComponentIds=Object.freeze({can_place_on:10,can_break:11,trim:35,instrument:40,jukebox_playable:42,
 firework_explosion:45,fireworks:46,banner_patterns:49,pot_decorations:51,bees:54});

/** @type {WeakSet<object>} */const instances=new WeakSet();
/** @type {WeakMap<object,()=>Readonly<{scope:InventoryScope,source:ItemSource}>>} */const inventorySlotSources=new WeakMap();
/** @param {unknown} value @returns {ReturnType<typeof createNetworkItemSources>} */
export function requireNetworkItemSources(value){if(!value||typeof value!=='object'||types.isProxy(value)||!instances.has(value))throw new TypeError('物品来源需要本连接签发的来源桥。');return /** @type {ReturnType<typeof createNetworkItemSources>} */(value);}
/** 已提交的真实库存槽，包括空光标，才可用于游戏发送。
 * @param {unknown} value */
export function requireInventorySlotSource(value){
 if(!value||typeof value!=='object'||types.isProxy(value))throw new TypeError('库存槽缺少已提交网络来源。');
 const read=inventorySlotSources.get(value);if(!read)throw new TypeError('库存槽缺少已提交网络来源。');return read();
}
/** @typedef {import('../../contracts/player-inventory.js').InventoryScope} InventoryScope */
/** @typedef {import('../../contracts/player-inventory.js').InventoryItemSource} ItemSource */
/** @typedef {Readonly<{amplifier:number,duration:number,ambient:boolean,showParticles:boolean,showIcon:boolean,hiddenEffect:EffectDetails|null}>} EffectDetails */
export class NetworkItemSourceError extends Error{
 /** @param {string} code @param {string} message */
 constructor(code,message){super(message);this.name='NetworkItemSourceError';this.code=code;}
}
/** @param {string} message @returns {never} */
function reject(message){throw new NetworkItemSourceError('invalidNetworkItemSource',message);}
/** @param {any} value @param {string} key */
function field(value,key){
 if(!value||typeof value!=='object'||types.isProxy(value))reject('网络来源需要内部数据对象。');
 const d=Object.getOwnPropertyDescriptor(value,key);
 if(!d||!Object.hasOwn(d,'value'))reject('网络来源字段缺失或包含访问器。');
 return d.value;
}
/** @param {any} value */
function scope(value){
 if(value===null)return null;
 const result={sessionRef:field(value,'sessionRef'),epoch:field(value,'epoch'),configurationEpoch:field(value,'configurationEpoch'),dimensionEpoch:field(value,'dimensionEpoch'),entityRevision:field(value,'entityRevision')};
 if(typeof result.sessionRef!=='string'||!result.sessionRef||![result.epoch,result.configurationEpoch,result.dimensionEpoch,result.entityRevision].every(n=>Number.isSafeInteger(n)&&n>=0))reject('网络来源的连接范围无效。');
 return Object.freeze(result);
}
/** @param {any} raw @param {any} expected */
function scopeMatches(raw,expected){
 if(raw===null)return false;
 const sessionRef=field(raw,'sessionRef'),epoch=field(raw,'epoch'),configEpoch=field(raw,'configurationEpoch'),dimEpoch=field(raw,'dimensionEpoch'),entityRevision=field(raw,'entityRevision');
 if(typeof sessionRef!=='string'||!sessionRef||!Number.isSafeInteger(epoch)||epoch<0||!Number.isSafeInteger(configEpoch)||configEpoch<0||!Number.isSafeInteger(dimEpoch)||dimEpoch<0||!Number.isSafeInteger(entityRevision)||entityRevision<0)reject('网络来源的连接范围无效。');
 return sessionRef===expected.sessionRef&&epoch===expected.epoch&&configEpoch===expected.configurationEpoch&&dimEpoch===expected.dimensionEpoch&&entityRevision===expected.entityRevision;
}
/** @param {readonly (string|number)[]} path @param {number} start @param {string} target */
function hasPathSegmentFrom(path,start,target){for(let index=start;index<path.length;index++)if(path[index]===target)return true;return false;}
/** @type {readonly any[]} */const emptyList=Object.freeze([]);
/** @type {ReadonlyMap<number,any>} */const emptyMap=new Map();
/** @param {readonly (string|number)[]} a @param {readonly (string|number)[]} b */
function pathEquals(a,b){return a.length===b.length&&a.every((x,i)=>x===b[i]);}
/** @param {number} window @param {number} raw */
function canonicalSlot(window,raw){return window===-2?(raw<=8?raw+36:raw<=35?raw:raw<=39?44-raw:45):raw;}
/** @param {any[]} metadata @param {readonly (string|number)[]} path */
function metadataItem(metadata,path){
 const entry=field(metadata,String(path[2])),type=field(entry,'type'),value=field(entry,'value');
 if(path.length===4&&type==='item_stack')return value;
 const particle=type==='particle'&&path.length===5?value:type==='particles'&&path.length===6?field(value,String(path[4])):null;
 if(!particle||field(particle,'type')!=='item')reject('metadata物品位置没有对应的物品或粒子类型。');
 return field(particle,'data');
}

/** 每连接一个实例；捕获、活动消费与已提交观测身份分离。
 * @param {{getScope:()=>any,maxCaptureBytes?:number,recipeLimits?:Parameters<typeof createRecipeDecodeBudget>[1]}} options */
export function createNetworkItemSources({getScope,maxCaptureBytes=2097151,recipeLimits}){
 if(typeof getScope!=='function'||!Number.isSafeInteger(maxCaptureBytes)||maxCaptureBytes<0||maxCaptureBytes>2097151)throw new TypeError('网络物品来源桥配置无效。');
 /** @type {WeakSet<object>} */const captures=new WeakSet();
 /** @type {WeakMap<object,any>} */const packets=new WeakMap();
 /** @type {WeakMap<object,any>} */const packetObjects=new WeakMap();
 /** @type {WeakMap<object,any>} */const records=new WeakMap();
 /** @type {WeakMap<object,any>} */const observations=new WeakMap();
 /** @type {any} */let active=null;
 let disposed=false,serial=0,lastAdmitted=0;
 /** @param {any} expected */
 function current(expected){if(disposed||!scopeMatches(getScope(),expected))reject('网络物品来源的连接或维度已失效。');}
 const itemEncoding=createNetworkItemEncoding({isCurrent:binding=>{current(binding);return true;}});
 /** 捕获必须发生于预检后和候选回调前，额度在任何字节副本前核对。
  * @param {any} validated @param {Buffer} body @param {string} state @param {string} direction @param {string} name */
 function capture(validated,body,state,direction,name){
  if(state!=='play'||direction!=='toClient'||!['window_items','set_slot','entity_metadata','declare_recipes'].includes(name))return null;
  const binding=scope(getScope());if(binding===null)reject('库存包尚无当前连接范围。');current(binding);
  const spans=/** @type {any[]} */(requireCapturedWireSlots(validated,body));
  const cursor=createWireCursor(body);const packetId=cursor.readVarInt();
  const metadata=name==='entity_metadata',recipe=name==='declare_recipes';
  if(packetId!==(metadata?0x58:recipe?0x77:name==='window_items'?0x13:0x15))reject('物品包编号与固定版本来源不符。');
  const entityId=metadata?cursor.readVarInt():null;
  const recipeCount=recipe?cursor.count(cursor.readVarInt()):null;
  const rawWindow=metadata||recipe?null:cursor.readUInt8(),windowId=name==='set_slot'?(rawWindow===254?-2:rawWindow===255?-1:rawWindow):rawWindow,stateId=metadata||recipe?null:cursor.readVarInt();
  const rawSlot=name==='set_slot'?cursor.readInt16():null,count=name==='window_items'?cursor.count(cursor.readVarInt()):null;
  const selected=spans.filter(s=>recipe?s.path[0]==='params'&&s.path[1]==='recipes'&&Number.isInteger(s.path[2])&&s.path[3]==='data'&&!hasPathSegmentFrom(s.path,4,'components'):metadata?s.path[0]==='params'&&s.path[1]==='metadata'&&Number.isInteger(s.path[2])&&s.path[3]==='value'&&
   (s.path.length===4||s.path.length===5&&s.path[4]==='data'||s.path.length===6&&Number.isInteger(s.path[4])&&s.path[5]==='data'):
   name==='set_slot'?pathEquals(s.path,['params','item']):pathEquals(s.path,['params','carriedItem'])||s.path.length===3&&s.path[0]==='params'&&s.path[1]==='items'&&Number.isInteger(s.path[2]));
  if(!metadata&&!recipe&&selected.length!==(name==='window_items'?/** @type {number} */(count)+1:1))reject('库存Slot出现位置不完整。');
  let bytes=0,nodes=validated.nbts.length*13+1,work=spans.length+validated.nbts.length;
  for(const n of validated.nbts)work+=n.path.length;
  if(nodes>262144||work>1048576)throw new NetworkItemSourceError('networkItemCaptureLimit','库存来源捕获元数据超过固定预算。');
  for(const s of selected){
   if(!Number.isSafeInteger(s.offset)||!Number.isSafeInteger(s.size)||s.offset<0||s.size<1||s.offset>body.length-s.size)reject('库存Slot span越过真实包体。');
   bytes+=s.size;nodes+=s.path.length+(s.components.length+s.removals.length)*9+9;work+=s.path.length+s.components.length+s.removals.length+1;
   if(bytes>maxCaptureBytes||nodes>262144||work>1048576)throw new NetworkItemSourceError('networkItemCaptureLimit','库存包累计来源捕获超过固定上限。');
  }
  let nbtIndex=0,previousEnd=0;
  const totalNbts=validated.nbts.length;
  const entries=selected.map((s,entryIndex)=>{
   if(s.offset<previousEnd)reject('顶层库存Slot span不能重叠或倒序。');previousEnd=s.offset+s.size;
   const index=recipe?entryIndex:metadata?s.path[2]:name==='set_slot'?rawSlot:s.path[1]==='carriedItem'?-1:s.path[2];
   /** @type {readonly any[]} */let nbts=emptyList;
   /** @type {ReadonlyMap<number,any>} */let nbtByIndex=emptyMap;
   if(nbtIndex<totalNbts&&validated.nbts[nbtIndex].offset<s.offset+s.size){
    /** @type {Map<number,any>} */const componentIndex=new Map(s.components.map(/** @param {any} c */c=>[c.index,c]));
    /** @type {any[]} */const foundNbts=[];
    /** @type {Map<number,any>} */const foundByIndex=new Map();
    while(nbtIndex<totalNbts&&validated.nbts[nbtIndex].offset<s.offset+s.size){
     const n=validated.nbts[nbtIndex++];
     if(n.offset<s.offset||n.path.length!==s.path.length+3||!pathEquals(n.path.slice(0,s.path.length),s.path)||n.path[s.path.length]!=='components'||n.path.at(-1)!=='data')continue;
     const component=componentIndex.get(n.path[s.path.length+1]);
     if(!component||n.offset+n.size>s.offset+s.size)reject('组件NBT span没有对应真实discriminator。');
     const span=Object.freeze({index:component.index,typeId:component.typeId,name:component.name,offset:n.offset-s.offset,size:n.size});
     if(foundByIndex.has(component.index))reject('组件NBT span不能重复。');foundNbts.push(span);foundByIndex.set(component.index,span);
    }
    if(foundNbts.length){nbts=Object.freeze(foundNbts);nbtByIndex=foundByIndex;}
   }
   let slotBytes=null;
   if(!recipe||s.components.length>0||nbts.length>0){slotBytes=Buffer.allocUnsafe(s.size);slotBytes.set(body.subarray(s.offset,s.offset+s.size));}
   return {originRef:Object.freeze({}),path:s.path,offset:s.offset,count:s.count,itemId:s.itemId,components:s.components,removals:s.removals,nbts,nbtByIndex,bytes:slotBytes,
    rawSlot:index,slot:metadata||recipe?index:canonicalSlot(/** @type {number} */(windowId),index),projected:null};
  });
  if(serial===Number.MAX_SAFE_INTEGER)reject('库存包出现序号已耗尽。');
  const nbtSpans=Object.freeze(validated.nbts.map(/** @param {any} n */n=>Object.freeze({path:n.path,offset:n.offset,size:n.size})));
  const receipt={ordinal:++serial,admission:null,binding,name,windowId,rawWindow,stateId,count,entityId,recipeCount,entries,slotSpans:spans,nbtSpans,metadata:null,recipes:null,
   used:false,committed:false,items:null,carriedItem:null,item:null,bytes,nodes};
  captures.add(receipt);return receipt;
 }
 /** @param {any} receipt @param {any} params */
 function project(receipt,params){
  if(receipt===null)return;
  if(!captures.has(receipt)||receipt.used)reject('库存捕获未由当前来源桥签发。');current(receipt.binding);
  if(receipt.name==='declare_recipes'){
   receipt.recipes=field(params,'recipes');
   if(!Array.isArray(receipt.recipes)||receipt.recipes.length!==receipt.recipeCount)reject('配方数量与捕获来源不符。');
  }else if(receipt.name==='entity_metadata'){
   if(field(params,'entityId')!==receipt.entityId)reject('候选实体编号不匹配真实字节。');
   receipt.metadata=field(params,'metadata');
   if(!Array.isArray(receipt.metadata)||receipt.metadata.length>262144)reject('候选metadata列表不完整。');
   let count=0;
   for(let index=0;index<receipt.metadata.length;index++){
    const entry=field(receipt.metadata,String(index)),type=field(entry,'type');
    if(type==='item_stack')count++;
    else if(type==='particle'){if(field(field(entry,'value'),'type')==='item')count++;}
    else if(type==='particles'){
     const particles=field(entry,'value');if(!Array.isArray(particles)||particles.length>262144)reject('metadata粒子列表无效。');
     for(let item=0;item<particles.length;item++)if(field(field(particles,String(item)),'type')==='item')count++;
    }
   }
   if(count!==receipt.entries.length)reject('metadata物品出现位置不完整。');
  }else if(field(params,'windowId')!==(receipt.name==='set_slot'?receipt.windowId:receipt.rawWindow)||field(params,'stateId')!==receipt.stateId)reject('候选库存包头不匹配真实字节。');
  if(receipt.name==='window_items'){
   receipt.items=field(params,'items');receipt.carriedItem=field(params,'carriedItem');
   if(!Array.isArray(receipt.items)||receipt.items.length!==receipt.count)reject('候选库存槽数量不匹配真实字节。');
  }else if(receipt.name==='set_slot'){if(field(params,'slot')!==receipt.entries[0].rawSlot)reject('候选库存槽编号不匹配真实字节。');receipt.item=field(params,'item');}
  for(const entry of receipt.entries){
   let item;
   if(receipt.name==='declare_recipes'){item=params;for(let index=1;index<entry.path.length;index++)item=field(item,String(entry.path[index]));}
   else if(receipt.name==='entity_metadata')item=metadataItem(receipt.metadata,entry.path);
   else if(receipt.name==='set_slot')item=receipt.item;
   else item=entry.rawSlot===-1?receipt.carriedItem:field(receipt.items,String(entry.rawSlot));
   if(field(item,'itemCount')!==Math.max(0,entry.count))reject('候选Slot数量不匹配真实字节。');
   if(entry.count>0){
    if(field(item,'itemId')!==entry.itemId)reject('候选Slot物品ID不匹配真实字节。');
    if(field(item,'addedComponentCount')!==entry.components.length||field(item,'removedComponentCount')!==entry.removals.length)reject('候选Slot组件计数不匹配真实字节。');
    const removed=field(item,'removeComponents');if(!Array.isArray(removed)||removed.length!==entry.removals.length)reject('候选Slot删除数量不匹配真实字节。');
    for(const removal of entry.removals)if(field(field(removed,String(removal.index)),'type')!==removal.name)reject('候选删除类型不匹配真实discriminator。');
    const components=field(item,'components');
    if(!Array.isArray(components)||components.length!==entry.components.length)reject('候选Slot组件数量不匹配真实字节。');
    for(const component of entry.components){
     const addition=field(components,String(component.index));
     if(field(addition,'type')!==component.name)reject('候选组件类型不匹配真实discriminator。');
     if(component.typeId===1&&field(addition,'data')!==component.payload)reject('候选max_stack_size载荷不匹配真实signed VarInt。');
     Object.freeze(addition);
    }
    for(const removal of entry.removals)Object.freeze(field(removed,String(removal.index)));
    Object.freeze(components);Object.freeze(removed);
   }
   Object.freeze(item);entry.projected=item;
  }
  if(receipt.items)Object.freeze(receipt.items);
  if(receipt.recipes)deepFreeze(receipt.recipes);
  if(receipt.metadata){for(const value of receipt.metadata)Object.freeze(value);Object.freeze(receipt.metadata);}
  Object.freeze(params);receipt.params=params;
  packets.set(receipt.recipes??receipt.metadata??(receipt.name==='window_items'?receipt.items:receipt.item),receipt);current(receipt.binding);
 }
 /** @param {any} receipt @param {import('./protocolLifecycle.js').IncomingPacket} packet */
 function bindPacket(receipt,packet){
  if(receipt===null)return;
  if(!captures.has(receipt)||receipt.packet||packet.data.params!==receipt.params||packet.data.name!==receipt.name)reject('完整Packet没有对应本次捕获。');
  current(receipt.binding);receipt.packet=packet;packetObjects.set(packet,receipt);
 }
 /** @param {any} raw */
 function packetFor(raw){
  if(!raw||typeof raw!=='object'||types.isProxy(raw)||Array.isArray(raw)||![Object.prototype,null].includes(Object.getPrototypeOf(raw)))reject('库存来源需要非Proxy普通数据根。');
  const items=Object.getOwnPropertyDescriptor(raw,'items'),metadata=Object.getOwnPropertyDescriptor(raw,'metadata'),recipes=Object.getOwnPropertyDescriptor(raw,'recipes');
  const key=recipes&&Object.hasOwn(recipes,'value')?recipes.value:metadata&&Object.hasOwn(metadata,'value')?metadata.value:items&&Object.hasOwn(items,'value')?items.value:field(raw,'item');
  return key&&typeof key==='object'?packets.get(key):null;
 }
 /** 仅实际协议归约期间，把本连接包绑定到真实接收线序。
  * @param {import('./protocolLifecycle.js').IncomingPacket} packet @param {import('./protocolLifecycle.js').PacketStamp} stamp @param {InventoryScope} inventoryScope @param {number} sequence */
 function admit(packet,stamp,inventoryScope,sequence){
  const receipt=packetObjects.get(packet),input=requireProtocolPacketReceipt(packet,stamp);
  if(!receipt||receipt.packet!==packet||packet.data.params!==receipt.params||receipt.used||receipt.admission||receipt.ordinal<=lastAdmitted)reject('库存包已经消费或接收顺序已过期。');
  current(receipt.binding);
  if(!scopeMatches(getScope(),inventoryScope)||input.sequence!==sequence||input.configurationEpoch!==receipt.binding.configurationEpoch||input.incomingState!=='play')reject('库存包stamp、实体范围或真实接收线序不符。');
  receipt.admission={packet,stamp,sequence};lastAdmitted=receipt.ordinal;return true;
 }
 /** @param {unknown} raw @param {InventoryScope} inventoryScope @param {(scope:InventoryScope)=>boolean} isCurrent @param {unknown} sharedBudget */
 function beginUpdate(raw,inventoryScope,isCurrent,sharedBudget){
  if(active!==null)reject('库存来源消费不能重入。');
  const receipt=packetFor(raw),budget=requireComponentDecodeBudget(sharedBudget);
  if(!receipt||receipt.used||!receipt.admission)reject('库存更新缺少本连接活动接收包来源。');
  requireProtocolPacketReceipt(receipt.admission.packet,receipt.admission.stamp);
  current(receipt.binding);
  if(!scopeMatches(inventoryScope,receipt.binding)||isCurrent(inventoryScope)!==true)reject('库存包不属于当前玩家实体。');
  if(receipt.name==='declare_recipes'){
   if(field(raw,'recipes')!==receipt.recipes)reject('配方更新与真实包不符。');
  }else if(receipt.name==='entity_metadata'){
   if(field(raw,'entityId')!==receipt.entityId||field(raw,'metadata')!==receipt.metadata)reject('metadata更新与真实包不符。');
  }else{
   if(field(raw,'windowId')!==receipt.windowId||field(raw,'stateId')!==receipt.stateId)reject('库存更新包头与来源不符。');
   if(receipt.name==='window_items'?(field(raw,'items')!==receipt.items||field(raw,'carriedItem')!==receipt.carriedItem):field(raw,'slot')!==receipt.entries[0].rawSlot)reject('库存更新Slot与真实包不符。');
  }
  const sequence=field(raw,'sequence');if(sequence!==receipt.admission.sequence)reject('库存更新不能改写真实接收线序。');
  if(receipt.name==='entity_metadata'||receipt.name==='declare_recipes'){budget.step(receipt.entries.length);budget.reserve(receipt.entries.length*5,0);}
  receipt.used=true;const token=Object.freeze({});
  active={token,receipt,budget,inventoryScope,isCurrent,sequence,pending:[],nestedEntries:[],prepared:false,recipeIndex:-1,
   recipeBudget:receipt.name==='declare_recipes'?createRecipeDecodeBudget(budget,recipeLimits):null};
  if(receipt.name==='entity_metadata'||receipt.name==='declare_recipes')for(const entry of receipt.entries){
   records.set(entry.projected,{entry,update:active,record:entry.projected,slot:null,committed:false});
  }
  return token;
 }
 /** @param {object} token */
 function requireUpdate(token){
  const update=active;if(!update||update.token!==token)reject('库存来源活动更新已经结束。');
  current(update.receipt.binding);if(update.isCurrent(update.inventoryScope)!==true)reject('库存实体范围已经失效。');
  requireProtocolPacketReceipt(update.receipt.admission.packet,update.receipt.admission.stamp);
  if(disposed||active!==update)reject('库存来源验证期间已结束。');return update;
 }
 /** 原包内每项只签发一次子预算，不能重置同一配方或访问其他配方的Slot。
  * @param {object} token @param {number} index */
 function useRecipeBudget(token,index){
  const update=requireUpdate(token);
  if(update.receipt.name!=='declare_recipes'||update.prepared||index!==update.recipeIndex+1||index>=update.receipt.recipeCount)
   reject('配方子预算必须按原包顺序一次签发。');
  const budget=update.recipeBudget.next();update.budget=budget;update.recipeIndex=index;return budget;
 }
 /** @param {object} token */
 function recipeBudgetUsage(token){
  const update=requireUpdate(token);
  if(update.receipt.name!=='declare_recipes')reject('累计配方预算需要当前配方包。');
  return update.recipeBudget.usage();
 }
 /** @param {any} update @param {any} origin @param {ReturnType<typeof requireComponentDecodeBudget>} budget */
 function sameItemBudget(update,origin,budget){
  return origin&&origin.update===update&&update.budget===budget&&
   (update.receipt.name!=='declare_recipes'||origin.entry.path[2]===update.recipeIndex);
 }
 /** @param {object} token @param {object} input @param {Readonly<Record<string,unknown>>} record @param {ItemSource} source */
 function transfer(token,input,record,source){
  const update=requireUpdate(token),receipt=update.receipt;if(update.prepared)reject('库存来源已进入提交阶段。');
  const entry=receipt.entries.find(/** @param {any} e */e=>e.projected===input&&e.slot===source.slot);
  if(!entry||source.sequence!==update.sequence||source.windowId!==receipt.windowId||source.stateId!==receipt.stateId||source.kind!==(receipt.name==='window_items'?'windowItems':'setSlot'))reject('materialize不能转移其他Slot或包的来源。');
  if(records.has(record))reject('materialize副本已经绑定其他来源。');
  const origin={entry,update,record,slot:null,committed:false};
  records.set(record,origin);update.pending.push(origin);
 }
 /** @param {object} token @param {Readonly<Record<string,unknown>>} record @param {object} result */
 function bind(token,record,result){
  const update=requireUpdate(token),origin=records.get(record);if(!origin||origin.update!==update||origin.slot!==null)reject('库存结果缺少本次materialize来源。');
  origin.slot=result;observations.set(result,origin);
  if(['window_items','set_slot'].includes(update.receipt.name))inventorySlotSources.set(result,()=>{
   const proof=observation(result,update.inventoryScope);if(!proof)reject('库存槽尚未完成联合提交。');
   return Object.freeze({scope:proof.scope,source:/** @type {ItemSource} */(field(result,'source'))});
  });
 }
 /** @param {object} token */
 function prepareCommit(token){const update=requireUpdate(token);update.prepared=true;}
 /** 联合发布阶段不执行外部回调或可失败的资格读取。 @param {object} token */
 function commit(token){if(!active||active.token!==token||!active.prepared)return false;for(const origin of active.pending)origin.committed=true;active.receipt.committed=true;return true;}
 /** @param {object} token */
 function endUpdate(token){
  if(!active||active.token!==token)return false;
  for(const entry of active.receipt.entries)entry.bytes=null;
  for(const entry of active.nestedEntries)entry.bytes=null;
  active.receipt.slotSpans=null;active.receipt.nbtSpans=null;active=null;return true;
 }
 /** @param {object} token @param {object} record @param {unknown} sharedBudget */
 function requireRecord(token,record,sharedBudget){const update=requireUpdate(token),origin=records.get(record),budget=requireComponentDecodeBudget(sharedBudget);if(!sameItemBudget(update,origin,budget)||update.prepared)reject('物品副本没有同预算的当前活动来源。');return true;}
 /** 只有真实库存顶层Slot保留出站组件字节，配方、metadata和嵌套展示物品不取得写入引用。
  * @param {object} token @param {object} record @param {unknown} sharedBudget */
 function retainItemWriteSource(token,record,sharedBudget){
  const update=requireUpdate(token),origin=records.get(record),budget=requireComponentDecodeBudget(sharedBudget);
  if(!sameItemBudget(update,origin,budget)||update.prepared)reject('物品编码缺少当前活动来源。');
  if(!['window_items','set_slot'].includes(update.receipt.name)||!update.receipt.entries.includes(origin.entry))return null;
  return itemEncoding.capture(origin.entry.bytes,budget,update.inventoryScope);
 }
 /** 当前活动预算中的NBT始终由捕获字节读取。
  * @param {object} token @param {Readonly<Record<string,unknown>>} record @param {number} componentIndex @param {unknown} sharedBudget @param {string} name */
 function readNbtComponent(token,record,componentIndex,sharedBudget,name){
  const update=requireUpdate(token),origin=records.get(record),budget=requireComponentDecodeBudget(sharedBudget);
  if(!sameItemBudget(update,origin,budget)||update.prepared)reject('Component来源不属于当前materialize副本或活动预算。');
  const span=origin.entry.nbtByIndex.get(componentIndex);
  const typeId=nbtComponentIds[name];
  if(!Object.hasOwn(nbtComponentIds,name)||!span||span.typeId!==typeId||span.name!==name||!origin.entry.bytes)reject('数据组件没有真实NBT span和discriminator。');
  budget.step();budget.reserve(1,0);
  return readComponentWireNbt(origin.entry.bytes.subarray(span.offset,span.offset+span.size),budget);
 }
 /** @param {object} token @param {Readonly<Record<string,unknown>>} record @param {number} componentIndex @param {unknown} sharedBudget @param {'custom_name'|'item_name'} name */
 function readTextComponent(token,record,componentIndex,sharedBudget,name){return readNbtComponent(token,record,componentIndex,sharedBudget,name);}
 /** @param {object} token @param {Readonly<Record<string,unknown>>} record @param {number} componentIndex @param {unknown} sharedBudget */
 function readCustomName(token,record,componentIndex,sharedBudget){return readTextComponent(token,record,componentIndex,sharedBudget,'custom_name');}
 /** @param {object} token @param {Readonly<Record<string,unknown>>} record @param {number} componentIndex @param {unknown} sharedBudget */
 function componentInput(token,record,componentIndex,sharedBudget){
  const update=requireUpdate(token),origin=records.get(record),budget=requireComponentDecodeBudget(sharedBudget);
  if(!sameItemBudget(update,origin,budget)||update.prepared)reject('组件不属于当前物品来源和活动预算。');
  const entry=origin.entry;
  if(!Number.isSafeInteger(componentIndex)||componentIndex<0||componentIndex>=entry.components.length||!entry.bytes)reject('组件索引或字节来源无效。');
  const component=entry.components[componentIndex];
  const start=component.offset-entry.offset+component.size;
  const end=(entry.components[componentIndex+1]?.offset??entry.removals[0]?.offset??entry.offset+entry.bytes.length)-entry.offset;
  if(start<0||end<start||end>entry.bytes.length)reject('组件字段越过捕获的Slot边界。');
  budget.reserve(4,15);
  return {component,budget,cursor:createWireCursor(entry.bytes.subarray(start,end),{},budget)};
 }
 /** 子物品仅从父Slot内部已捕获的边界建立同预算来源。
  * @param {object} token @param {Readonly<Record<string,unknown>>} parent @param {number} offset @param {unknown} sharedBudget */
 function nestedItem(token,parent,offset,sharedBudget){
  const update=requireUpdate(token),origin=records.get(parent),budget=requireComponentDecodeBudget(sharedBudget);
  if(!sameItemBudget(update,origin,budget)||update.prepared||!origin.entry.bytes)reject('子物品缺少当前父物品来源。');
  const source=update.receipt.slotSpans.find(/** @param {any} s */s=>{
   budget.step();
   if(s.offset!==offset||s.path.length<=origin.entry.path.length)return false;
   budget.step(origin.entry.path.length);
   return origin.entry.path.every(/** @param {string|number} part @param {number} index */(part,index)=>s.path[index]===part);
  });
  if(!source||source.offset<origin.entry.offset||source.offset+source.size>origin.entry.offset+origin.entry.bytes.length)reject('子物品越过父Slot捕获边界。');
  budget.reserve(40+source.components.length*5+source.removals.length*3,130);
  /** @type {Map<number,any>} */const nbtByIndex=new Map();
  for(const n of update.receipt.nbtSpans){
   budget.step();
   if(n.offset<source.offset||n.offset>=source.offset+source.size)continue;
   if(n.path.length!==source.path.length+3||n.path[source.path.length]!=='components'||n.path.at(-1)!=='data')continue;
   budget.step(source.path.length);
   if(!source.path.every(/** @param {string|number} part @param {number} index */(part,index)=>n.path[index]===part))continue;
   const component=source.components.find(/** @param {any} c */c=>{budget.step();return c.index===n.path[source.path.length+1];});
   if(!component||n.offset+n.size>source.offset+source.size)reject('子物品NBT缺少对应组件边界。');
   budget.reserve(6,24);
   nbtByIndex.set(component.index,Object.freeze({index:component.index,typeId:component.typeId,name:component.name,offset:n.offset-source.offset,size:n.size}));
  }
  const entry={path:source.path,offset:source.offset,components:source.components,removals:source.removals,nbtByIndex,
   bytes:origin.entry.bytes.subarray(source.offset-origin.entry.offset,source.offset-origin.entry.offset+source.size)};
  const record=Object.freeze(source.count<=0?{itemCount:0}:{itemCount:source.count,itemId:source.itemId,
   addedComponentCount:source.components.length,removedComponentCount:source.removals.length,
   components:Object.freeze(source.components.map(/** @param {any} c */c=>Object.freeze({type:c.name,data:null}))),
   removeComponents:Object.freeze(source.removals.map(/** @param {any} c */c=>Object.freeze({type:c.name})))});
  records.set(record,{entry,update,record,slot:null,committed:false});update.nestedEntries.push(entry);
  return {record,size:source.size};
 }
 /** @param {object} token @param {Readonly<Record<string,unknown>>} record @param {number} componentIndex
  * @param {ReturnType<typeof createWireCursor>} cursor @param {ReturnType<typeof requireComponentDecodeBudget>} budget @param {(string|number)[]} tail */
 function componentFieldNbt(token,record,componentIndex,cursor,budget,tail){
  const update=requireUpdate(token),origin=records.get(record);
  if(!sameItemBudget(update,origin,budget)||update.prepared||!origin.entry.bytes)reject('NBT字段缺少当前物品来源。');
  const component=origin.entry.components[componentIndex];
  if(!component)reject('NBT字段缺少对应组件。');
  const offset=component.offset+component.size+cursor.position;
  budget.reserve(origin.entry.path.length+tail.length+5,14);
  const path=[...origin.entry.path,'components',componentIndex,'data',...tail];
  const span=update.receipt.nbtSpans.find(/** @param {any} n */n=>{budget.step();return n.offset===offset;});
  budget.step(path.length);
  if(!span||!pathEquals(span.path,path)||span.size>cursor.remaining)reject('NBT字段路径或边界与捕获来源不匹配。');
  const start=offset-origin.entry.offset;
  budget.reserve(1,0);
  const value=readComponentWireNbt(origin.entry.bytes.subarray(start,start+span.size),budget);
  cursor.skip(span.size);
  return value;
 }
 /** 标量组件使用实际discriminator和字段边界，候选解码值不能替代捕获字节。
  * @param {object} token @param {Readonly<Record<string,unknown>>} record @param {number} componentIndex @param {unknown} sharedBudget */
 function readScalarComponent(token,record,componentIndex,sharedBudget){
  const {component,cursor,budget}=componentInput(token,record,componentIndex,sharedBudget);
  if(!Object.hasOwn(scalarComponentIds,component.name)||scalarComponentIds[component.name]!==component.typeId)reject('标量组件类型与1.21.1注册序号不匹配。');
  /** @type {number|boolean|string|null} */let value;
  switch(component.name){
   case 'max_stack_size':case 'max_damage':case 'damage':case 'repair_cost':case 'custom_model_data':case 'map_id':case 'ominous_bottle_amplifier':
   case 'rarity':case 'base_color':case 'map_post_processing':value=cursor.readVarInt();break;
   case 'map_color':value=cursor.readInt32();break;
   case 'unbreakable':case 'enchantment_glint_override':value=cursor.readUInt8()!==0;break;
   case 'note_block_sound':value=componentString(cursor,budget,32767);break;
   case 'hide_additional_tooltip':case 'hide_tooltip':case 'fire_resistant':case 'creative_slot_lock':value=null;break;
   default:reject('该组件没有已装配的标量读取语义。');
  }
  if(cursor.remaining!==0)reject('标量组件包含未消费的字节。');
  requireUpdate(token);
  return value;
 }
 /** @param {object} token @param {Readonly<Record<string,unknown>>} record @param {number} componentIndex @param {unknown} sharedBudget */
 function readEnchantmentComponent(token,record,componentIndex,sharedBudget){
  const {component,cursor,budget}=componentInput(token,record,componentIndex,sharedBudget);
  if(!(component.typeId===9&&component.name==='enchantments'||component.typeId===23&&component.name==='stored_enchantments'))reject('附魔组件类型与1.21.1注册序号不匹配。');
  const count=cursor.count(cursor.readVarInt());
  budget.reserve(3+count*4,19+count*7);
  /** @type {{id:number,level:number}[]} */const levels=[];
  for(let index=0;index<count;index++){
   const id=cursor.readVarInt(),level=cursor.readVarInt();
   if(id<0||level<0||level>255)reject('附魔引用或等级超出1.21.1范围。');
   levels.push(Object.freeze({id,level}));
  }
  const showInTooltip=cursor.readUInt8()!==0;
  if(cursor.remaining!==0)reject('附魔组件包含未消费的字节。');
  requireUpdate(token);
  return Object.freeze({levels:Object.freeze(levels),showInTooltip});
 }
 /** @param {ReturnType<typeof createWireCursor>} cursor @param {ReturnType<typeof requireComponentDecodeBudget>} budget @param {number} maxLength */
 function componentString(cursor,budget,maxLength){
  const length=cursor.readVarInt();
  if(length<0||length>maxLength*3||length>cursor.remaining)reject('组件文本字节长度无效。');
  budget.reserve(1,length);
  const value=cursor.readBytes(length).toString('utf8');
  if(value.length>maxLength)reject('组件文本字符数量超过上限。');
  return value;
 }
 /** @param {object} token @param {Readonly<Record<string,unknown>>} record @param {number} componentIndex @param {unknown} sharedBudget */
 function readAttributeComponent(token,record,componentIndex,sharedBudget){
  const {component,cursor,budget}=componentInput(token,record,componentIndex,sharedBudget);
  if(component.typeId!==12||component.name!=='attribute_modifiers')reject('属性组件类型与1.21.1注册序号不匹配。');
  const count=cursor.count(cursor.readVarInt());
  budget.reserve(3+count*7,19+count*35);
  /** @type {{typeId:number,id:string,amount:number,operation:number,slot:number}[]} */const modifiers=[];
  for(let index=0;index<count;index++){
   const typeId=cursor.readVarInt(),id=componentString(cursor,budget,32767);
   modifiers.push(Object.freeze({typeId,id,amount:cursor.readFloat64(),operation:cursor.readVarInt(),slot:cursor.readVarInt()}));
  }
  const showInTooltip=cursor.readUInt8()!==0;
  if(cursor.remaining!==0)reject('属性组件包含未消费的字节。');
  requireUpdate(token);
  return Object.freeze({modifiers:Object.freeze(modifiers),showInTooltip});
 }
 /** @param {object} token @param {Readonly<Record<string,unknown>>} record @param {number} componentIndex @param {unknown} sharedBudget */
 function readWritableBookComponent(token,record,componentIndex,sharedBudget){
  const {component,cursor,budget}=componentInput(token,record,componentIndex,sharedBudget);
  if(component.typeId!==33||component.name!=='writable_book_content')reject('书页组件类型与1.21.1注册序号不匹配。');
  const count=cursor.count(cursor.readVarInt());
  if(count>100)reject('可编辑书页超过100页。');
  budget.reserve(3+count*4,5+count*11);
  /** @type {{raw:string,filtered:string|null}[]} */const pages=[];
  for(let index=0;index<count;index++){
   const raw=componentString(cursor,budget,1024);
   const filtered=cursor.readUInt8()!==0?componentString(cursor,budget,1024):null;
   pages.push(Object.freeze({raw,filtered}));
  }
  if(cursor.remaining!==0)reject('书页组件包含未消费的字节。');
  requireUpdate(token);
  return Object.freeze({pages:Object.freeze(pages)});
 }
 /** @param {object} token @param {Readonly<Record<string,unknown>>} record @param {number} componentIndex @param {unknown} sharedBudget */
 function readDyedColorComponent(token,record,componentIndex,sharedBudget){
  const {component,cursor,budget}=componentInput(token,record,componentIndex,sharedBudget);
  if(component.typeId!==24||component.name!=='dyed_color')reject('染色组件类型与1.21.1注册序号不匹配。');
  budget.reserve(3,16);
  const value=Object.freeze({rgb:cursor.readInt32(),showInTooltip:cursor.readUInt8()!==0});
  if(cursor.remaining!==0)reject('染色组件包含未消费的字节。');
  requireUpdate(token);
  return value;
 }
 /** @param {object} token @param {Readonly<Record<string,unknown>>} record @param {number} componentIndex @param {unknown} sharedBudget */
 function readToolComponent(token,record,componentIndex,sharedBudget){
  const {component,cursor,budget}=componentInput(token,record,componentIndex,sharedBudget);
  if(component.typeId!==22||component.name!=='tool')reject('工具组件类型与1.21.1注册序号不匹配。');
  const count=cursor.count(cursor.readVarInt());
  budget.reserve(4+count*5,36+count*25);
  /** @type {{blocks:Readonly<{tag:string}>|Readonly<{ids:readonly number[]}>,speed:number|null,correctForDrops:boolean|null}[]} */const rules=[];
  for(let index=0;index<count;index++){
   const header=cursor.readVarInt();
   if(header<0)reject('工具方块集合头无效。');
   let blocks;
   if(header===0){
    budget.reserve(2,3);
    blocks=Object.freeze({tag:componentString(cursor,budget,32767)});
   }else{
    const size=cursor.count(header-1);
    budget.reserve(2+size,3);
    /** @type {number[]} */const ids=[];
    for(let item=0;item<size;item++)ids.push(cursor.readVarInt());
    blocks=Object.freeze({ids:Object.freeze(ids)});
   }
   const speed=cursor.readUInt8()!==0?cursor.readFloat32():null;
   const correctForDrops=cursor.readUInt8()!==0?cursor.readUInt8()!==0:null;
   rules.push(Object.freeze({blocks,speed,correctForDrops}));
  }
  const defaultMiningSpeed=cursor.readFloat32(),damagePerBlock=cursor.readVarInt();
  if(cursor.remaining!==0)reject('工具组件包含未消费的字节。');
  requireUpdate(token);
  return Object.freeze({rules:Object.freeze(rules),defaultMiningSpeed,damagePerBlock});
 }
 /** @param {object} token @param {Readonly<Record<string,unknown>>} record @param {number} componentIndex @param {unknown} sharedBudget */
 function readItemCollectionComponent(token,record,componentIndex,sharedBudget){
  const {component,cursor,budget}=componentInput(token,record,componentIndex,sharedBudget);
  if(!(component.typeId===29&&component.name==='charged_projectiles'||component.typeId===30&&component.name==='bundle_contents'
   ||component.typeId===52&&component.name==='container'))reject('物品集合组件类型与1.21.1注册序号不匹配。');
  const count=cursor.count(cursor.readVarInt());
  if(component.name==='container'&&count>256)reject('容器组件超过256个槽位。');
  budget.reserve(2+count,5);
  /** @type {Readonly<Record<string,unknown>>[]} */const items=[];
  for(let index=0;index<count;index++){
   const child=nestedItem(token,record,component.offset+component.size+cursor.position,budget);
   cursor.skip(child.size);items.push(child.record);
  }
  if(cursor.remaining!==0)reject('物品集合组件包含未消费的字节。');
  requireUpdate(token);
  return Object.freeze({items:Object.freeze(items)});
 }
 /** @param {ReturnType<typeof createWireCursor>} cursor @param {ReturnType<typeof requireComponentDecodeBudget>} budget @returns {EffectDetails} */
 function effectDetails(cursor,budget){
  /** @type {(() => void)[]} */const exits=[];
  /** @type {Omit<EffectDetails,'hiddenEffect'>[]} */const values=[];
  try{
   let more=true;
   while(more){
    exits.push(budget.enter());budget.reserve(15,120);
    const amplifier=cursor.readVarInt(),duration=cursor.readVarInt();
    const ambient=cursor.readUInt8()!==0,showParticles=cursor.readUInt8()!==0,showIcon=cursor.readUInt8()!==0;
    values.push({amplifier:Math.max(0,Math.min(255,amplifier)),duration,ambient,showParticles,showIcon});
    more=cursor.readUInt8()!==0;
   }
   /** @type {EffectDetails|null} */let result=null;
   for(let index=values.length-1;index>=0;index--)result=Object.freeze({...values[index],hiddenEffect:result});
   return /** @type {EffectDetails} */(result);
  }finally{while(exits.length)exits.pop()?.();}
 }
 /** @param {object} token @param {Readonly<Record<string,unknown>>} record @param {number} componentIndex @param {unknown} sharedBudget */
 function readFoodComponent(token,record,componentIndex,sharedBudget){
  const {component,cursor,budget}=componentInput(token,record,componentIndex,sharedBudget);
  if(component.typeId!==20||component.name!=='food')reject('食物组件类型与1.21.1注册序号不匹配。');
  budget.reserve(8,73);
  const nutrition=cursor.readVarInt(),saturation=cursor.readFloat32(),canAlwaysEat=cursor.readUInt8()!==0,eatSeconds=cursor.readFloat32();
  /** @type {Readonly<Record<string,unknown>>|null} */let usingConvertsTo=null;
  if(cursor.readUInt8()!==0){
   const child=nestedItem(token,record,component.offset+component.size+cursor.position,budget);
   if(child.record.itemCount===0)reject('食物转换物品必须为非空ItemStack。');
   cursor.skip(child.size);usingConvertsTo=child.record;
  }
  const count=cursor.count(cursor.readVarInt());
  budget.reserve(1+count*4,count*20);
  /** @type {{id:number,details:EffectDetails,probability:number}[]} */const effects=[];
  for(let index=0;index<count;index++)effects.push(Object.freeze({id:cursor.readVarInt(),details:effectDetails(cursor,budget),probability:cursor.readFloat32()}));
  if(cursor.remaining!==0)reject('食物组件包含未消费的字节。');
  requireUpdate(token);
  return Object.freeze({nutrition,saturation,canAlwaysEat,eatSeconds,usingConvertsTo,effects:Object.freeze(effects)});
 }
 /** @param {object} token @param {Readonly<Record<string,unknown>>} record @param {number} componentIndex @param {unknown} sharedBudget */
 function readPotionComponent(token,record,componentIndex,sharedBudget){
  const {component,cursor,budget}=componentInput(token,record,componentIndex,sharedBudget);
  if(component.typeId!==31||component.name!=='potion_contents')reject('药水组件类型与1.21.1注册序号不匹配。');
  budget.reserve(4,33);
  const potionId=cursor.readUInt8()!==0?cursor.readVarInt():null;
  const customColor=cursor.readUInt8()!==0?cursor.readInt32():null;
  const count=cursor.count(cursor.readVarInt());
  budget.reserve(1+count*3,count*9);
  /** @type {{id:number,details:EffectDetails}[]} */const customEffects=[];
  for(let index=0;index<count;index++)customEffects.push(Object.freeze({id:cursor.readVarInt(),details:effectDetails(cursor,budget)}));
  if(cursor.remaining!==0)reject('药水组件包含未消费的字节。');
  requireUpdate(token);
  return Object.freeze({potionId,customColor,customEffects:Object.freeze(customEffects)});
 }
 /** @param {object} token @param {Readonly<Record<string,unknown>>} record @param {number} componentIndex @param {unknown} sharedBudget */
 function readStewComponent(token,record,componentIndex,sharedBudget){
  const {component,cursor,budget}=componentInput(token,record,componentIndex,sharedBudget);
  if(component.typeId!==32||component.name!=='suspicious_stew_effects')reject('迷之炖菜组件类型与1.21.1注册序号不匹配。');
  const count=cursor.count(cursor.readVarInt());
  budget.reserve(2+count*3,7+count*8);
  /** @type {{id:number,duration:number}[]} */const effects=[];
  for(let index=0;index<count;index++)effects.push(Object.freeze({id:cursor.readVarInt(),duration:cursor.readVarInt()}));
  if(cursor.remaining!==0)reject('迷之炖菜组件包含未消费的字节。');
  requireUpdate(token);
  return Object.freeze({effects:Object.freeze(effects)});
 }
 /** @param {object} token @param {Readonly<Record<string,unknown>>} record @param {number} componentIndex @param {unknown} sharedBudget */
 function readLoreComponent(token,record,componentIndex,sharedBudget){
  const {component,cursor,budget}=componentInput(token,record,componentIndex,sharedBudget);
  if(component.typeId!==7||component.name!=='lore')reject('Lore组件类型与1.21.1注册序号不匹配。');
  const count=cursor.count(cursor.readVarInt());
  if(count>256)reject('Lore超过256行。');
  budget.reserve(1+count,0);
  const lines=[];
  for(let index=0;index<count;index++)lines.push(componentFieldNbt(token,record,componentIndex,cursor,budget,[index]));
  if(cursor.remaining!==0)reject('Lore组件包含未消费的字节。');
  requireUpdate(token);
  return Object.freeze(lines);
 }
 /** @param {object} token @param {Readonly<Record<string,unknown>>} record @param {number} componentIndex @param {unknown} sharedBudget */
 function readWrittenBookComponent(token,record,componentIndex,sharedBudget){
  const {component,cursor,budget}=componentInput(token,record,componentIndex,sharedBudget);
  if(component.typeId!==34||component.name!=='written_book_content')reject('签名书组件类型与1.21.1注册序号不匹配。');
  budget.reserve(7,49);
  const rawTitle=componentString(cursor,budget,32);
  const filteredTitle=cursor.readUInt8()!==0?componentString(cursor,budget,32):null;
  const author=componentString(cursor,budget,32767),generation=cursor.readVarInt();
  const count=cursor.count(cursor.readVarInt());
  budget.reserve(1+count*3,count*11);
  const pages=[];
  for(let index=0;index<count;index++){
   const raw=componentFieldNbt(token,record,componentIndex,cursor,budget,['pages',index,'content']);
   const filtered=componentFieldNbt(token,record,componentIndex,cursor,budget,['pages',index,'filteredContent']);
   pages.push(Object.freeze({raw,filtered:filtered.type==='end'?null:filtered}));
  }
  const resolved=cursor.readUInt8()!==0;
  if(cursor.remaining!==0)reject('签名书组件包含未消费的字节。');
  requireUpdate(token);
  return Object.freeze({title:Object.freeze({raw:rawTitle,filtered:filteredTitle}),author,generation,pages:Object.freeze(pages),resolved});
 }
 /** @param {object} token @param {Readonly<Record<string,unknown>>} record @param {number} componentIndex @param {unknown} sharedBudget */
 function readBlockStateComponent(token,record,componentIndex,sharedBudget){
  const {component,cursor,budget}=componentInput(token,record,componentIndex,sharedBudget);
  if(component.typeId!==53||component.name!=='block_state')reject('方块状态组件类型与1.21.1注册序号不匹配。');
  const count=cursor.count(cursor.readVarInt());
  budget.reserve(1+count,0);
  /** @type {Record<string,string>} */const properties=Object.create(null);
  for(let index=0;index<count;index++){
   const key=componentString(cursor,budget,32767),value=componentString(cursor,budget,32767);
   properties[key]=value;
  }
  if(cursor.remaining!==0)reject('方块状态组件包含未消费的字节。');
  requireUpdate(token);
  return Object.freeze(properties);
 }
 /** @param {object} token @param {Readonly<Record<string,unknown>>} record @param {number} componentIndex @param {unknown} sharedBudget */
 function readLodestoneComponent(token,record,componentIndex,sharedBudget){
  const {component,cursor,budget}=componentInput(token,record,componentIndex,sharedBudget);
  if(component.typeId!==44||component.name!=='lodestone_tracker')reject('磁石组件类型与1.21.1注册序号不匹配。');
  budget.reserve(3,13);
  let target=null;
  if(cursor.readUInt8()!==0){
   const dimension=componentString(cursor,budget,32767),position=cursor.readBigInt64();
   budget.reserve(6,23);
   target=Object.freeze({dimension,position:Object.freeze({x:Number(BigInt.asIntN(26,position>>38n)),
    y:Number(BigInt.asIntN(12,position)),z:Number(BigInt.asIntN(26,position>>12n))})});
  }
  const tracked=cursor.readUInt8()!==0;
  if(cursor.remaining!==0)reject('磁石组件包含未消费的字节。');
  requireUpdate(token);
  return Object.freeze({target,tracked});
 }
 /** @param {object} token @param {Readonly<Record<string,unknown>>} record @param {number} componentIndex @param {unknown} sharedBudget */
 function readProfileComponent(token,record,componentIndex,sharedBudget){
  const {component,cursor,budget}=componentInput(token,record,componentIndex,sharedBudget);
  if(component.typeId!==47||component.name!=='profile')reject('玩家资料组件类型与1.21.1注册序号不匹配。');
  budget.reserve(4,16);
  const name=cursor.readUInt8()!==0?componentString(cursor,budget,16):null;
  let id=null;
  if(cursor.readUInt8()!==0){
   budget.reserve(7,104);
   const hex=cursor.readBytes(16).toString('hex');
   id=hex.slice(0,8)+'-'+hex.slice(8,12)+'-'+hex.slice(12,16)+'-'+hex.slice(16,20)+'-'+hex.slice(20);
  }
  const count=cursor.count(cursor.readVarInt());
  if(count>16)reject('玩家资料属性超过16项。');
  budget.reserve(1+count*4,count*18);
  const properties=[];
  for(let index=0;index<count;index++){
   const property=componentString(cursor,budget,64),value=componentString(cursor,budget,32767);
   const signature=cursor.readUInt8()!==0?componentString(cursor,budget,1024):null;
   properties.push(Object.freeze({name:property,value,signature}));
  }
  if(cursor.remaining!==0)reject('玩家资料组件包含未消费的字节。');
  requireUpdate(token);
  return Object.freeze({name,id,properties:Object.freeze(properties)});
 }
 /** @param {ReturnType<typeof createWireCursor>} cursor @param {ReturnType<typeof requireComponentDecodeBudget>} budget */
 function fireworkExplosion(cursor,budget){
  const shape=cursor.readVarInt(),colors=integerList(cursor,budget),fadeColors=integerList(cursor,budget);
  budget.reserve(6,41);
  return Object.freeze({shape,colors,fadeColors,hasTrail:cursor.readUInt8()!==0,hasTwinkle:cursor.readUInt8()!==0});
 }
 /** @param {ReturnType<typeof createWireCursor>} cursor @param {ReturnType<typeof requireComponentDecodeBudget>} budget */
 function integerList(cursor,budget){
  const count=cursor.count(cursor.readVarInt());budget.reserve(count+1,0);
  const result=[];
  for(let index=0;index<count;index++)result.push(cursor.readInt32());
  return Object.freeze(result);
 }
 /** @param {ReturnType<typeof createWireCursor>} cursor @param {ReturnType<typeof requireComponentDecodeBudget>} budget */
 function soundHolder(cursor,budget){
  const header=cursor.readVarInt();
  if(header<0)reject('声音引用序号无效。');
  budget.reserve(3,12);
  if(header>0)return Object.freeze({id:header-1});
  return Object.freeze({soundId:componentString(cursor,budget,32767),fixedRange:cursor.readUInt8()!==0?cursor.readFloat32():null});
 }
 /** @param {object} token @param {Readonly<Record<string,unknown>>} record @param {number} componentIndex @param {unknown} sharedBudget */
 function readExtendedComponent(token,record,componentIndex,sharedBudget){
  const {component,cursor,budget}=componentInput(token,record,componentIndex,sharedBudget);
  if(extendedComponentIds[component.name]!==component.typeId)reject('组件类型与1.21.1注册序号不匹配。');
  /** @param {(string|number)[]} path */const nbt=path=>componentFieldNbt(token,record,componentIndex,cursor,budget,path);
  function pattern(){
   const header=cursor.readVarInt();if(header<0)reject('图案引用序号无效。');
   budget.reserve(3,21);
   if(header>0)return Object.freeze({id:header-1});
   return Object.freeze({assetId:componentString(cursor,budget,32767),translationKey:componentString(cursor,budget,32767)});
  }
  /** @param {(string|number)[]} path */function trimPattern(path){
   const header=cursor.readVarInt();if(header<0)reject('纹饰图案引用序号无效。');
   budget.reserve(5,38);
   if(header>0)return Object.freeze({id:header-1});
   return Object.freeze({assetId:componentString(cursor,budget,32767),templateItemId:cursor.readVarInt(),
    description:nbt([...path,'data','description']),decal:cursor.readUInt8()!==0});
  }
  /** @param {(string|number)[]} path */function trimMaterial(path){
   const header=cursor.readVarInt();if(header<0)reject('纹饰材料引用序号无效。');
   budget.reserve(6,61);
   if(header>0)return Object.freeze({id:header-1});
   const assetName=componentString(cursor,budget,32767),ingredientId=cursor.readVarInt(),itemModelIndex=cursor.readFloat32();
   const count=cursor.count(cursor.readVarInt()),overrides=[];budget.reserve(1+count*3,count*8);
   for(let index=0;index<count;index++)overrides.push(Object.freeze({key:cursor.readVarInt(),value:componentString(cursor,budget,32767)}));
   return Object.freeze({assetName,ingredientId,itemModelIndex,overrides:Object.freeze(overrides),description:nbt([...path,'data','description'])});
  }
  function instrument(){
   const header=cursor.readVarInt();if(header<0)reject('乐器引用序号无效。');
   budget.reserve(4,27);
   if(header>0)return Object.freeze({id:header-1});
   return Object.freeze({soundEvent:soundHolder(cursor,budget),useDuration:cursor.readVarInt(),range:cursor.readFloat32()});
  }
  /** @param {(string|number)[]} path */function song(path){
   const header=cursor.readVarInt();if(header<0)reject('唱片引用序号无效。');
   budget.reserve(5,56);
   if(header>0)return Object.freeze({id:header-1});
   return Object.freeze({soundEvent:soundHolder(cursor,budget),description:nbt([...path,'data','description']),
    lengthInSeconds:cursor.readFloat32(),comparatorOutput:cursor.readVarInt()});
  }
  /** @type {any} */let result;
  switch(component.name){
   case 'firework_explosion':result=fireworkExplosion(cursor,budget);break;
   case 'fireworks':{
    const flightDuration=cursor.readVarInt(),count=cursor.count(cursor.readVarInt());
    if(count>256)reject('烟花效果超过256项。');
    budget.reserve(count+3,24);const explosions=[];
    for(let index=0;index<count;index++)explosions.push(fireworkExplosion(cursor,budget));
    result=Object.freeze({flightDuration,explosions:Object.freeze(explosions)});break;
   }
   case 'pot_decorations':{
    const count=cursor.count(cursor.readVarInt());if(count>4)reject('陶罐装饰超过四面。');
    budget.reserve(count+1,0);const items=[];
    for(let index=0;index<count;index++)items.push(cursor.readVarInt());
    result=Object.freeze(items);break;
   }
   case 'bees':{
    const count=cursor.count(cursor.readVarInt());budget.reserve(2+count*4,count*42);const bees=[];
    for(let index=0;index<count;index++)bees.push(Object.freeze({entityData:nbt(['bees',index,'nbtData']),
     ticksInHive:cursor.readVarInt(),minTicksInHive:cursor.readVarInt()}));
    result=Object.freeze(bees);break;
   }
   case 'trim':result=Object.freeze({material:trimMaterial(['material']),pattern:trimPattern(['pattern']),showInTooltip:cursor.readUInt8()!==0});break;
   case 'instrument':result=instrument();break;
   case 'jukebox_playable':{
    const hasHolder=cursor.readUInt8()!==0;
    result=Object.freeze({hasHolder,song:hasHolder?song(['song']):componentString(cursor,budget,32767),showInTooltip:cursor.readUInt8()!==0});break;
   }
   case 'banner_patterns':{
    const count=cursor.count(cursor.readVarInt());budget.reserve(1+count*3,count*12);const layers=[];
    for(let index=0;index<count;index++)layers.push(Object.freeze({pattern:pattern(),color:cursor.readVarInt()}));
    result=Object.freeze(layers);break;
   }
   case 'can_place_on':case 'can_break':{
    const count=cursor.count(cursor.readVarInt());budget.reserve(3+count*4,24);const predicates=[];
    for(let index=0;index<count;index++){
     let blocks=null,properties=null;
     if(cursor.readUInt8()!==0){
      const header=cursor.readVarInt();if(header<0)reject('方块集合序号无效。');
      if(header===0)blocks=Object.freeze({tag:componentString(cursor,budget,32767)});
      else{const size=cursor.count(header-1),ids=[];budget.reserve(size+2,0);for(let n=0;n<size;n++)ids.push(cursor.readVarInt());blocks=Object.freeze({ids:Object.freeze(ids)});}
     }
     if(cursor.readUInt8()!==0){
      const size=cursor.count(cursor.readVarInt()),values=[];budget.reserve(1+size*4,size*17);
      for(let n=0;n<size;n++){
       const name=componentString(cursor,budget,32767),exact=cursor.readUInt8()!==0;
       values.push(exact?Object.freeze({name,exact:componentString(cursor,budget,32767)}):Object.freeze({name,
        min:cursor.readUInt8()!==0?componentString(cursor,budget,32767):null,max:cursor.readUInt8()!==0?componentString(cursor,budget,32767):null}));
      }
      properties=Object.freeze(values);
     }
     const tag=cursor.readUInt8()!==0?nbt(['predicates',index,'nbt']):null;
     if(tag!==null&&tag.type!=='compound')reject('方块NBT谓词需要CompoundTag。');
     predicates.push(Object.freeze({blocks,properties,nbt:tag}));
    }
    result=Object.freeze({predicates:Object.freeze(predicates),showInTooltip:cursor.readUInt8()!==0});break;
   }
   default:reject('该组件没有已装配的读取语义。');
  }
  if(cursor.remaining!==0)reject('组件包含未消费的字节。');
  requireUpdate(token);return result;
 }
 /** 已提交身份仅用于观测关联，不能恢复活动消费权限。
  * @param {object} slot @param {InventoryScope} inventoryScope */
 function observation(slot,inventoryScope){
  const origin=observations.get(slot);if(!origin||!origin.committed)return null;
  current(origin.update.receipt.binding);
  if(!scopeMatches(inventoryScope,origin.update.receipt.binding)||origin.update.isCurrent(inventoryScope)!==true||disposed)reject('库存观测来源已失效。');
  return Object.freeze({originRef:origin.entry.originRef,scope:origin.update.inventoryScope,sequence:origin.update.sequence,slot:origin.entry.slot,rawSlot:origin.entry.rawSlot,
   path:origin.entry.path,capturedBytes:origin.update.receipt.bytes,componentTypes:origin.entry.components});
 }
 function dispose(){if(disposed)return false;disposed=true;if(active)endUpdate(active.token);return true;}
 const port=Object.freeze({capture,project,bindPacket,admit,beginUpdate,useRecipeBudget,recipeBudgetUsage,transfer,bind,prepareCommit,commit,endUpdate,requireRecord,
  retainItemWriteSource,itemWriteReference:itemEncoding.reference,itemWriter:itemEncoding.writer,
  readCustomName,readNbtComponent,readTextComponent,readScalarComponent,readEnchantmentComponent,readAttributeComponent,readWritableBookComponent,readDyedColorComponent,readToolComponent,readItemCollectionComponent,readFoodComponent,readPotionComponent,readStewComponent,readLoreComponent,readWrittenBookComponent,readBlockStateComponent,readLodestoneComponent,readProfileComponent,readExtendedComponent,observation,dispose});instances.add(port);return port;
}
