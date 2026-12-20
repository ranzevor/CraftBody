import { menuStateAfterCursor } from './windowLayout.js';
import { types } from 'node:util';
import { playerStateRecord,playerInteger,playerStateSequence,rejectPlayerState } from '../world/playerStateData.js';

/** @typedef {import('../contracts/player-identity.js').PlayerEntityScope} Scope */
/** @typedef {import('../contracts/player-inventory.js').InventorySlot} Slot */
/** @typedef {import('../contracts/player-inventory.js').PlayerInventorySnapshot} Snapshot */
/** @typedef {import('../contracts/player-inventory.js').ItemStackDecoder} Decoder */
// 外窗尾部的玩家槽保留原始网络来源。关窗后只允许已由对应布局映射的同一槽用于准备下一次操作。
/** @type {WeakMap<Slot,{scope:Scope,index:number}>} */
const projected=new WeakMap();
/** @typedef {import('../contracts/player-inventory.js').HotbarSelection} HotbarSelection */
/** @type {WeakMap<HotbarSelection,object>} */const selections=new WeakMap();

/** 同一槽连续收到服务端确认不改变手持。切槽再切回、写入不明或更换库存时不能沿用旧确认。
 * @param {HotbarSelection} before @param {HotbarSelection} current */
export function sameHotbarSelection(before,current){
 return before===current||current.source==='server'&&before.scope===current.scope&&before.selected===current.selected&&
   selections.has(before)&&selections.get(before)===selections.get(current);
}

/** @param {Slot} slot @param {Scope} scope @param {number} index */
export function projectedPlayerSlot(slot,scope,index){
 const origin=projected.get(slot);
 return origin?.scope===scope&&origin.index===index;
}

const emptyItem=Object.freeze({kind:/** @type {const} */('empty')});

/** @param {unknown} value @returns {Scope} */
function scopeRecord(value) {
  const data=playerStateRecord(value,['sessionRef','epoch','configurationEpoch','dimensionEpoch','entityRevision']);
  if(typeof data.sessionRef!=='string'||!data.sessionRef)rejectPlayerState('invalidInventoryScope','库存需要当前实体范围。');
  return Object.freeze({sessionRef:data.sessionRef,epoch:playerInteger(data.epoch,'连接代次',1,Number.MAX_SAFE_INTEGER),
    configurationEpoch:playerInteger(data.configurationEpoch,'配置代次',1,Number.MAX_SAFE_INTEGER),
    dimensionEpoch:playerInteger(data.dimensionEpoch,'世界代次',0,Number.MAX_SAFE_INTEGER),
    entityRevision:playerInteger(data.entityRevision,'实体代次',1,Number.MAX_SAFE_INTEGER)});
}
/** @param {unknown} value @param {number} [count] */
function slotArray(value,count=46) {
  if(types.isProxy(value)||!Array.isArray(value)||Object.getPrototypeOf(value)!==Array.prototype||value.length!==count)
    rejectPlayerState('invalidInventoryWindow','窗口需要完整且数量正确的物品槽。');
  const keys=Reflect.ownKeys(value);
  if(keys.length!==count+1||keys.some((key,i)=>key!==(i<count?String(i):'length')))
    rejectPlayerState('invalidInventoryWindow','玩家窗口不能包含空缺或额外属性。');
  /** @type {unknown[]} */const result=[];
  for(let i=0;i<count;i++){
    const field=Object.getOwnPropertyDescriptor(value,String(i));
    if(!field||!Object.hasOwn(field,'value'))rejectPlayerState('invalidInventoryWindow','玩家窗口不能读取访问器。');
    result.push(field.value);
  }
  return result;
}
/** @param {unknown} value @param {Readonly<{sequence:number,kind:'windowItems'|'setSlot',windowId:number,stateId:number,slot:number}>} source @param {Decoder|undefined} decode @param {import('../contracts/player-inventory.js').InventoryItemOrigins|undefined} origins */
function materialize(value,source,decode,origins) {
  if(!value||typeof value!=='object'||types.isProxy(value))rejectPlayerState('invalidInventoryItem','物品需要完整协议数据对象。');
  const keys=Reflect.ownKeys(value);
  if(!value||typeof value!=='object'||types.isProxy(value)||Array.isArray(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value))
    ||keys.some(key=>typeof key!=='string'))rejectPlayerState('invalidInventoryItem','物品需要完整协议数据对象。');
  const record=Object.freeze(playerStateRecord(value,/** @type {string[]} */(keys)));
  origins?.prepare(value,record,source);
  /** @param {Slot} result */const finish=result=>{origins?.bind(record,result);return result;};
  if(!Object.hasOwn(record,'itemCount'))rejectPlayerState('invalidInventoryItem','物品缺少合法数量。');
  const count=playerInteger(record.itemCount,'物品数量',0,2147483647);
  if(count===0) {
    if(keys.length!==1)rejectPlayerState('invalidInventoryItem','空物品不能附带其他字段。');
    return finish(Object.freeze({kind:/** @type {const} */('empty'),value:emptyItem,reason:null,source}));
  }
  if(!Object.hasOwn(record,'itemId'))rejectPlayerState('invalidInventoryItem','非空物品需要网络注册序号。');
  playerInteger(record.itemId,'物品注册序号',0,2147483647);
  if(decode) {
    const decoded=/** @type {unknown} */(decode(Object.freeze(record)));
    if(decoded&&(typeof decoded==='object'||typeof decoded==='function')&&typeof /** @type {any} */(decoded).then==='function'){
      void Promise.resolve(decoded).catch(()=>{});rejectPlayerState('asyncInventoryItem','物品解码必须同步完成。');
    }
    if(decoded!==null) {
      const response=playerStateRecord(decoded,['status','value']);
      if(response.status!=='complete'||!response.value||typeof response.value!=='object'||types.isProxy(response.value)
        ||!Object.isFrozen(response.value))rejectPlayerState('invalidInventoryItem','物品解码器未返回完整不可变物品。');
      return finish(Object.freeze({kind:/** @type {const} */('resolved'),value:response.value,reason:null,source}));
    }
  }
  return finish(Object.freeze({kind:/** @type {const} */('unresolved'),value:null,reason:/** @type {const} */('itemStackUnavailable'),source}));
}
/** @param {number} raw */
function rawInventorySlot(raw) {
  if(raw<=8)return raw+36;
  if(raw<=35)return raw;
  if(raw<=39)return 44-raw;
  return 45;
}

/** 服务器窗口序列归约；暂存模型、快照和来源后联合发布。
 * @param {{scope:Scope,isCurrent:(scope:Scope)=>boolean,sequenceFloor?:number,decodeItem?:Decoder,itemOrigins?:import('../contracts/player-inventory.js').InventoryItemOrigins,windowLayout?:(windowId:number)=>import('../contracts/inventory-window.js').WindowLayout|null}} options
 * @returns {import('../contracts/player-inventory.js').PlayerInventoryPort} */
export function createPlayerInventory({scope:rawScope,isCurrent,sequenceFloor=0,decodeItem,itemOrigins,windowLayout}){
 const scope=scopeRecord(rawScope);
 if(typeof isCurrent!=='function'||decodeItem!==undefined&&typeof decodeItem!=='function')throw new TypeError('库存需要当前实体范围和有效物品解码端口。');
 if(windowLayout!==undefined&&typeof windowLayout!=='function')throw new TypeError('窗口布局需要同步读取端口。');
 let disposed=false,busy=false;
 /** @typedef {Readonly<Omit<Snapshot,'scope'|'complete'|'unresolvedSlots'|'cursorResolved'>>} State */
 /** @type {State} */let state=Object.freeze({lastSequence:playerInteger(sequenceFloor,'库存线序下界',0,Number.MAX_SAFE_INTEGER),revision:0,selected:0,
  lastFullSequence:null,stateId:null,externalWindowId:null,slots:Object.freeze(Array(46).fill(null)),cursor:null,lastSelectedInput:null});
 /** 只处理本实例已经构造的数据；提交区不再执行外部回调。 @param {State} value @returns {Snapshot} */
 function project(value){
  /** @type {number[]} */const unknown=[];
  for(let i=0;i<value.slots.length;i++)if(value.slots[i]?.kind!=='empty'&&value.slots[i]?.kind!=='resolved')unknown.push(i);
  const cursorResolved=value.cursor?.kind==='empty'||value.cursor?.kind==='resolved';
 const complete=value.lastFullSequence!==null&&(windowLayout!==undefined||value.externalWindowId===null)&&unknown.length===0&&cursorResolved;
  return Object.freeze({scope,...value,complete,unresolvedSlots:Object.freeze(unknown),cursorResolved});
 }
 let published=project(state);
 /** @type {import('../contracts/player-inventory.js').HotbarSelection} */let selection=Object.freeze({scope,selected:0,source:'initial',lastServerInput:null});
 /** @param {number} id */
 function layoutFor(id){
  const layout=windowLayout?.(id)??null;if(layout===null)return null;
  const value=playerStateRecord(layout,['kind','type','slotCount','containerSlots','playerSlotOffset']);
  const count=playerInteger(value.slotCount,'窗口槽位数量',1,32767);
  if(value.playerSlotOffset!==null)playerInteger(value.playerSlotOffset,'窗口玩家区域',0,count-36);
  return layout;
 }
 function current(){
  if(disposed)rejectPlayerState('stalePlayerInventory','当前玩家库存已失效。');
  const approved=/** @type {unknown} */(isCurrent(scope));
  if(approved&&(typeof approved==='object'||typeof approved==='function')&&typeof /** @type {any} */(approved).then==='function'){void Promise.resolve(approved).catch(()=>{});rejectPlayerState('stalePlayerInventory','库存范围必须同步确认。');}
  if(approved!==true||disposed)rejectPlayerState('stalePlayerInventory','当前玩家库存已失效。');
 }
 function snapshot(){current();return published;}
 /** @param {unknown} raw @param {readonly string[]} fields @param {(data:Record<string,unknown>,sequence:number,before:State)=>Partial<State>} work */
 function update(raw,fields,work){
  if(busy)rejectPlayerState('concurrentInventoryUpdate','库存归约不能重入。');busy=true;
  try{
   current();const before=state,data=playerStateRecord(raw,fields),sequence=playerStateSequence(data.sequence,before.lastSequence);
   const patch=work(data,sequence,before);
   const candidate=Object.freeze({...before,...patch,lastSequence:sequence,revision:before.revision+1});
   const candidateSnapshot=project(candidate);
   current();itemOrigins?.prepareCommit?.();
   if(disposed||state!==before)rejectPlayerState('stalePlayerInventory','库存提交前已经失效。');
   // 已构造的状态与来源同步发布；以下仅调用来源的无回调提交端口并赋值。
   itemOrigins?.commit?.();state=candidate;published=candidateSnapshot;return candidateSnapshot;
  }finally{busy=false;}
 }
 /** @returns {import('../contracts/player-inventory.js').EquipmentSnapshot} */
 function equipment(){
  const value=snapshot();
  if(value.lastFullSequence===null||windowLayout===undefined&&value.externalWindowId!==null)return Object.freeze({status:'unknown',reason:value.lastFullSequence===null?'inventoryUnavailable':'externalWindowActive',selected:value.selected,revision:value.revision,slots:null});
  /** @param {number} slot */
  function entry(slot){const item=value.slots[slot];if(!item)rejectPlayerState('invalidEquipmentSource','玩家装备槽尚未取得有效库存来源。');return Object.freeze({slot,item,resolved:item.kind!=='unresolved'});}
  const slots=Object.freeze({main:value.selected===null?null:entry(36+value.selected),off:entry(45),head:entry(5),torso:entry(6),legs:entry(7),feet:entry(8)});
  const complete=Object.values(slots).every(item=>item?.resolved===true);
  return Object.freeze({status:/** @type {'complete'|'partial'} */(complete?'complete':'partial'),reason:complete?null:value.selected===null?'selectionUnknown':'itemStackUnavailable',selected:value.selected,revision:value.revision,slots});
 }
 /** @param {unknown} raw */
 function applyWindowItems(raw){
  return update(raw,['sequence','windowId','stateId','items','carriedItem'],(data,sequence,before)=>{
   const windowId=playerInteger(data.windowId,'窗口编号',0,255),id=playerInteger(data.stateId,'窗口状态号',-2147483648,2147483647);
   if(windowId!==0){
    const layout=layoutFor(windowId);
    if(layout){
     const values=slotArray(data.items,layout.slotCount),slots=before.slots.slice();
     const normalized=values.map((value,index)=>materialize(value,Object.freeze({sequence,kind:'windowItems',windowId,stateId:id,slot:index}),decodeItem,itemOrigins));
     if(layout.playerSlotOffset!==null)for(let index=0;index<36;index++){
      const entry=normalized[layout.playerSlotOffset+index];
      projected.set(entry,{scope,index:index+9});slots[index+9]=entry;
     }
     const carried=materialize(data.carriedItem,Object.freeze({sequence,kind:'windowItems',windowId,stateId:id,slot:-1}),decodeItem,itemOrigins);
     return {slots:Object.freeze(slots),cursor:carried,externalWindowId:windowId};
    }
    // 已装配窗口模型时，迟到的其他容器全量包不能替当前窗口确认光标。
    if(windowLayout)return {};
    const carried=materialize(data.carriedItem,Object.freeze({sequence,kind:'windowItems',windowId,stateId:id,slot:-1}),decodeItem,itemOrigins);
    return {cursor:carried,externalWindowId:windowId};
   }
   const values=slotArray(data.items),normalized=Object.freeze(values.map((item,index)=>materialize(item,Object.freeze({sequence,kind:'windowItems',windowId,stateId:id,slot:index}),decodeItem,itemOrigins)));
   const carried=materialize(data.carriedItem,Object.freeze({sequence,kind:'windowItems',windowId,stateId:id,slot:-1}),decodeItem,itemOrigins);
   return {slots:normalized,cursor:carried,stateId:id,lastFullSequence:sequence,externalWindowId:null};
  });
 }
 /** @param {unknown} raw */
 function applySetSlot(raw){
  return update(raw,['sequence','windowId','stateId','slot','item'],(data,sequence,before)=>{
   const windowId=playerInteger(data.windowId,'窗口编号',-2,255),id=playerInteger(data.stateId,'窗口状态号',-2147483648,2147483647),slot=playerInteger(data.slot,'槽位编号',-32768,32767);
   if(windowId>0){
    const layout=layoutFor(windowId);
    if(!layout)return {externalWindowId:windowId};
    if(slot<0||slot>=layout.slotCount)rejectPlayerState('invalidInventorySlot','外部窗口槽位超出范围。');
    const normalized=materialize(data.item,Object.freeze({sequence,kind:'setSlot',windowId,stateId:id,slot}),decodeItem,itemOrigins);
    const target=layout.playerSlotOffset!==null&&slot>=layout.playerSlotOffset&&slot<layout.playerSlotOffset+36?slot-layout.playerSlotOffset+9:null;
    if(target===null)return {externalWindowId:windowId};
    projected.set(normalized,{scope,index:target});
    const slots=before.slots.slice();slots[target]=normalized;return {slots:Object.freeze(slots),externalWindowId:windowId};
   }
   let target=slot;
   if(windowId===-1){if(slot!==-1)rejectPlayerState('invalidCursorSlot','光标窗口只能更新光标。');}
   else if(windowId===-2){if(slot<0||slot>40)rejectPlayerState('invalidRawInventorySlot','原始库存槽位超出0至40。');target=rawInventorySlot(slot);}
   else if(slot<0||slot>=46)rejectPlayerState('invalidPlayerSlot','玩家窗口槽位超出0至45。');
   const normalized=materialize(data.item,Object.freeze({sequence,kind:'setSlot',windowId,stateId:id,slot:target}),decodeItem,itemOrigins);
   if(windowId===-1)return {cursor:normalized,stateId:before.externalWindowId===null?
     menuStateAfterCursor(before,0,before.lastSequence,id):before.stateId};
   const slots=[...before.slots];slots[target]=normalized;
   return {slots:Object.freeze(slots),...(windowId===0?{stateId:id}:{})};
  });
 }
 /** @param {unknown} raw */
 function applyHeldItemSlot(raw){
  const next=update(raw,['sequence','slot'],(data,sequence)=>{
   const rawSlot=playerInteger(data.slot,'选择槽位',-128,127),applied=rawSlot>=0&&rawSlot<=8;
   return {lastSelectedInput:Object.freeze({sequence,slot:rawSlot,applied}),...(applied?{selected:rawSlot}:{})};
  });
  if(next.lastSelectedInput?.applied){
   const previous=selection;
   selection=Object.freeze({scope,selected:next.selected,source:'server',lastServerInput:next.lastSelectedInput});
   selections.set(selection,previous.selected===selection.selected?selections.get(previous)??{}:{});
  }
  return next;
 }
 /** @param {import('../contracts/player-inventory.js').HotbarSelection} before @param {number} index @param {'sent'|'uncertain'} status */
 function recordSelection(before,index,status){
  current();
  if(busy||selection!==before)return null;
  playerInteger(index,'快捷栏索引',0,8);
  if(status!=='sent'&&status!=='uncertain')rejectPlayerState('invalidHotbarSource','选槽收据无效。');
  const selected=status==='sent'?index:null;
  const next=Object.freeze({...state,revision:state.revision+1,selected});
  const result=project(next);
  selection=Object.freeze({scope,selected,source:status,lastServerInput:before.lastServerInput});
  if(status==='sent')selections.set(selection,{});
  state=next;published=result;return selection;
 }
 function dispose(){if(disposed)return false;disposed=true;state=Object.freeze({...state,slots:Object.freeze([]),cursor:null});published=project(state);return true;}
 return Object.freeze({snapshot,equipment,selection:Object.freeze({read:()=>{current();return selection;},record:recordSelection}),applyWindowItems,applySetSlot,applyHeldItemSlot,dispose});
}
