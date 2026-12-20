import { randomUUID } from 'node:crypto';
import { playerStateRecord, playerInteger, playerStateSequence, rejectPlayerState } from '../world/playerStateData.js';
import { menuWindowLayout, horseWindowLayout, menuStateAfterCursor } from './windowLayout.js';
import { types } from 'node:util';

/** @typedef {import('../contracts/inventory-window.js').WindowScope} Scope */
/** @typedef {import('../contracts/inventory-window.js').WindowSlot} Slot */
/** @typedef {import('../contracts/inventory-window.js').WindowState} State */
/** @typedef {import('../contracts/inventory-window.js').WindowSnapshot} Snapshot */

/** @param {unknown} value @param {number} sequence @param {number} windowId @param {number} index @param {'windowItems'|'setSlot'} kind @param {number} stateId @returns {Slot} */
function item(value,sequence,windowId,index,kind,stateId) {
  const fields=playerStateRecord(value,['kind','value','reason','source']);
  const source=playerStateRecord(fields.source,['sequence','kind','windowId','stateId','slot']);
  if(source.sequence!==sequence||source.kind!==kind||source.windowId!==windowId||source.slot!==index||source.stateId!==stateId||
    !Object.isFrozen(value)||!Object.isFrozen(fields.source))rejectPlayerState('invalidWindowItemSource','窗口物品需要对应槽位的本次更新来源。');
  if(fields.kind==='resolved') {
    if(!fields.value||typeof fields.value!=='object'||types.isProxy(fields.value)||!Object.isFrozen(fields.value)||fields.reason!==null)
      rejectPlayerState('invalidWindowItem','窗口物品需要完整不可变值。');
  }else if(fields.kind==='empty') {
    if(!fields.value||typeof fields.value!=='object'||types.isProxy(fields.value)||!Object.isFrozen(fields.value)||fields.reason!==null||
      playerStateRecord(fields.value,['kind']).kind!=='empty')rejectPlayerState('invalidWindowItem','空槽位状态无效。');
  }else if(fields.kind!=='unresolved'||fields.value!==null||fields.reason!=='itemStackUnavailable')
    rejectPlayerState('invalidWindowItem','窗口物品状态无效。');
  return /** @type {Slot} */(value);
}
/** @param {unknown} value @param {number} count */
function arrayItems(value,count) {
  if(!Array.isArray(value)||types.isProxy(value)||Object.getPrototypeOf(value)!==Array.prototype||value.length!==count)
    rejectPlayerState('invalidWindowItems','窗口槽位数量与菜单不一致。');
  const keys=Reflect.ownKeys(value);
  if(keys.length!==count+1||keys.some((key,index)=>key!==(index<count?String(index):'length')))
    rejectPlayerState('invalidWindowItems','窗口槽位数组不能有空缺或额外字段。');
  return Array.from({length:count},(_,index)=>{
    const field=Object.getOwnPropertyDescriptor(value,String(index));
    if(!field||!Object.hasOwn(field,'value'))rejectPlayerState('invalidWindowItems','窗口槽位不能读取访问器。');
    return field.value;
  });
}

/** 活动外部窗口归约。玩家装备与窗口0继续由PlayerInventory拥有。
 * @param {{scope:Scope,isCurrent:(scope:Scope)=>boolean,sequenceFloor?:number}} options
 * @returns {import('../contracts/inventory-window.js').WindowInventoryPort} */
export function createWindowInventory({scope:rawScope,isCurrent,sequenceFloor=0}) {
  const fields=playerStateRecord(rawScope,['sessionRef','epoch','configurationEpoch','dimensionEpoch','entityRevision']);
  if(typeof fields.sessionRef!=='string'||!fields.sessionRef||typeof isCurrent!=='function')throw new TypeError('窗口需要当前实体范围。');
  const scope=Object.freeze({sessionRef:fields.sessionRef,epoch:playerInteger(fields.epoch,'连接代次',1,Number.MAX_SAFE_INTEGER),
    configurationEpoch:playerInteger(fields.configurationEpoch,'配置代次',1,Number.MAX_SAFE_INTEGER),
    dimensionEpoch:playerInteger(fields.dimensionEpoch,'世界代次',0,Number.MAX_SAFE_INTEGER),
    entityRevision:playerInteger(fields.entityRevision,'实体代次',1,Number.MAX_SAFE_INTEGER)});
  let disposed=false,busy=false,generation=0;
  /** @type {WeakMap<object,{before:Snapshot,after:Snapshot}>} */const prepared=new WeakMap();
  /** @type {Snapshot} */let state=Object.freeze({scope,generation:0,revision:0,lastSequence:playerInteger(sequenceFloor,'窗口线序下界',0,Number.MAX_SAFE_INTEGER),window:null});
  function current() {
    if(disposed)rejectPlayerState('staleWindow','当前窗口所属实体已失效。');
    const accepted=/** @type {unknown} */(isCurrent(scope));
    if(accepted&&typeof accepted==='object'&&typeof /** @type {any} */(accepted).then==='function') {
      void Promise.resolve(accepted).catch(()=>{});rejectPlayerState('staleWindow','窗口范围需要同步确认。');
    }
    if(accepted!==true||disposed)rejectPlayerState('staleWindow','当前窗口所属实体已失效。');
  }
  /** @param {unknown} input @param {string[]} names @param {(data:Record<string,unknown>,sequence:number,before:State|null)=>State|null} reduce @param {boolean} [prepare] @returns {any} */
  function update(input,names,reduce,prepare=false) {
    if(busy)rejectPlayerState('concurrentWindowUpdate','窗口归约不能重入。');
    busy=true;
    try {
      current();const before=state,data=playerStateRecord(input,names),sequence=playerStateSequence(data.sequence,before.lastSequence);
      const window=reduce(data,sequence,before.window);
      current();if(state!==before)rejectPlayerState('staleWindow','窗口发布前已被替换。');
      const changedWindow=window?.generation!==before.window?.generation;
      const after=Object.freeze({scope,generation:before.generation+(changedWindow?1:0),revision:before.revision+1,lastSequence:sequence,window});
      if(prepare){const ticket=Object.freeze({});prepared.set(ticket,{before,after});return ticket;}
      state=after;return state;
    } finally {busy=false;}
  }
  /** @param {State} value @returns {State} */
  function project(value) {
    const complete=value.lastFullSequence!==null&&value.slots.every(slot=>slot?.kind==='empty'||slot?.kind==='resolved')&&
      (value.cursor?.kind==='empty'||value.cursor?.kind==='resolved');
    return Object.freeze({...value,complete});
  }
  /** @param {unknown} input */
  function open(input) {
    return update(input,['sequence','windowId','kind','menuType','columns','entityId','title'],data=>{
      const windowId=playerInteger(data.windowId,'窗口编号',1,255);
      const layout=data.kind==='menu'?menuWindowLayout(/** @type {string} */(data.menuType)):
        data.kind==='horse'?horseWindowLayout(playerInteger(data.columns,'马匹库存列数',0,10909)):null;
      if(!layout)rejectPlayerState('invalidWindowType','窗口类型无效。');
      const entityId=data.kind==='horse'?playerInteger(data.entityId,'马匹实体编号',0,2147483647):null;
      if(data.title!==null&&(typeof data.title!=='object'||types.isProxy(data.title)||!Object.isFrozen(data.title)))rejectPlayerState('invalidWindowTitle','窗口标题需要已解码的不可变文本。');
      return project({windowId,windowRef:randomUUID(),generation:++generation,layout,title:data.title,entityId,revision:0,stateId:null,lastFullSequence:null,
        slots:Object.freeze(Array(layout.slotCount).fill(null)),cursor:null,properties:Object.freeze([]),complete:false});
    });
  }
  /** @param {unknown} input @param {boolean} [prepare] */
  function applyItems(input,prepare=false) {
    return update(input,['sequence','windowId','stateId','items','cursor'],(data,sequence,before)=>{
      if(!before||data.windowId!==before.windowId&&data.windowId!==0)return before;
      const stateId=playerInteger(data.stateId,'窗口状态号',-2147483648,2147483647);
      if(data.windowId===0) {
        const values=arrayItems(data.items,46),slots=before.slots.slice(),offset=before.layout.playerSlotOffset;
        if(offset===null)return before;
        for(let index=0;index<36;index++)slots[offset+index]=item(values[index+9],sequence,0,index+9,'windowItems',stateId);
        return project({...before,revision:before.revision+1,slots:Object.freeze(slots)});
      }
      const slots=Object.freeze(arrayItems(data.items,before.layout.slotCount).map((value,index)=>item(value,sequence,before.windowId,index,'windowItems',stateId)));
      const cursor=item(data.cursor,sequence,before.windowId,-1,'windowItems',stateId);
      return project({...before,revision:before.revision+1,stateId,lastFullSequence:sequence,slots,cursor});
    },prepare);
  }
  /** @param {unknown} input @param {boolean} [prepare] */
  function applySlot(input,prepare=false) {
    return update(input,['sequence','windowId','stateId','slot','item'],(data,sequence,before)=>{
      if(!before)return before;
      const stateId=playerInteger(data.stateId,'窗口状态号',-2147483648,2147483647),cursor=data.windowId===-1;
      const player=(data.windowId===0||data.windowId===-2)&&before.layout.playerSlotOffset!==null;
      if(!cursor&&!player&&data.windowId!==before.windowId)return before;
      const index=playerInteger(data.slot,'窗口槽位',cursor?-1:0,cursor?-1:player?45:before.layout.slotCount-1);
      if(player&&(index<9||index>44))return before;
      const value=item(data.item,sequence,/** @type {number} */(data.windowId),index,'setSlot',stateId);
      if(cursor)return project({...before,revision:before.revision+1,cursor:value,
        stateId:menuStateAfterCursor(before,before.windowId,state.lastSequence,stateId)});
      const target=player?/** @type {number} */(before.layout.playerSlotOffset)+index-9:index;
      const slots=before.slots.slice();slots[target]=value;
      return project({...before,revision:before.revision+1,stateId:player?before.stateId:stateId,slots:Object.freeze(slots)});
    },prepare);
  }
  /** @param {unknown} input */
  function applyProperty(input) {
    return update(input,['sequence','windowId','property','value'],(data,_sequence,before)=>{
      if(!before||data.windowId!==before.windowId)return before;
      const property=playerInteger(data.property,'窗口属性',-32768,32767),value=playerInteger(data.value,'窗口属性值',-32768,32767);
      // 菜单读数或选项以本次首份完整槽位为界，不能沿用提前到达的同号属性。
      if((before.layout.type==='minecraft:beacon'||before.layout.type==='minecraft:stonecutter'||before.layout.type==='minecraft:crafter_3x3')&&before.lastFullSequence===null)return before;
      const properties=new Map(before.properties.map(entry=>[entry.property,entry.value]));properties.set(property,value);
      return project({...before,revision:before.revision+1,properties:Object.freeze([...properties].map(([property,value])=>Object.freeze({property,value})))});
    });
  }
  /** @param {unknown} input */
  function close(input) {return update(input,['sequence','windowId'],(data,_sequence,before)=>before?.windowId===data.windowId?null:before);}
  /** 仅在具名关闭包实际写入后发布本地关窗，不占用服务端包序号。 @param {string} reference */
  function closeLocal(reference) {
    current();
    const before = state;
    if (busy || !before.window || before.window.windowRef !== reference || before.window.cursor?.kind !== 'empty') return false;
    state = Object.freeze({ ...before, revision: before.revision + 1, generation: before.generation + 1, window: null });
    return true;
  }
  function snapshot() {current();return state;}
  /** @param {object} ticket */
  function validatePrepared(ticket) {current();const value=prepared.get(ticket);return !!value&&value.before===state;}
  /** 提交阶段只发布已验证快照，不执行外部回调。 @param {object} ticket */
  function commitPrepared(ticket) {
    const value=prepared.get(ticket);prepared.delete(ticket);
    if(disposed||!value||value.before!==state)return false;state=value.after;return true;
  }
  /** @param {object} ticket */
  function discardPrepared(ticket) {return prepared.delete(ticket);}
  function dispose() {if(disposed)return false;disposed=true;state=Object.freeze({...state,window:null});return true;}
  return Object.freeze({snapshot,open,applyItems,applySlot,applyProperty,close,closeLocal,
    prepareItems:input=>applyItems(input,true),prepareSlot:input=>applySlot(input,true),validatePrepared,commitPrepared,discardPrepared,dispose});
}
