import { savedBookText } from '../adapters/minecraft/bookObservation.js';
import { readOrderedWriteAttempt } from '../adapters/minecraft/orderedPacketSender.js';
import { signedBook } from '../contracts/book-writing.js';
import { bookIdentity,bookSource } from '../inventory/bookWriting.js';
import { countMatchingInventory,inventoryStackState,sameInventoryItem } from '../inventory/inventoryItem.js';
import { pickupInventoryReady,playerSource } from '../inventory/pickup.js';
import { defaultPlayerStack } from './defaultItemStack.js';

/** @typedef {import('./blockInteractionTransport.js').Domain} Domain */
/** @typedef {import('./blockInteractionTransport.js').Game} Game */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').ControlLease} Lease */
/** @typedef {import('../contracts/effects.js').EffectIntent} Intent */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../inventory/bookWriting.js').BookEdit} Edit */
/** @typedef {Readonly<{sent:boolean|null,saved:Stack|null}>} Saved */
/** @typedef {Pick<Parameters<typeof import('./eatingTransport.js').createEatingTransport>[0],
 * 'getDomain'|'getGame'|'validate'|'register'|'confirm'> & {username:string,snapshot:()=>Snapshot}} Ports */
/** @typedef {{domain:Domain,game:Game,context:Context,lease:Lease,intent:Intent,slot:number,edit:Edit,current:(observing?:boolean)=>boolean,
 * before:Snapshot,sourceSequence:number,defaultBook:Stack|null,entered:boolean,floor:number,sent:boolean|null,
 * effect:object|null,saved:Stack|null,closed:boolean,finish:()=>void}} Write */

/** 协议 hand 字段在编辑包中编码热栏下标或副手库存编号。
 * @param {number} slot */
function bookIndex(slot){
  if(slot===45)return 40;
  if(Number.isInteger(slot)&&slot>=36&&slot<=44)return slot-36;
  throw new TypeError('书与笔需要先取到手中。');
}

/** @param {Ports} ports */
export function createBookTransport(ports){
  /** @type {Write|null} */let active=null;
  /** @type {WeakSet<Intent>} */const writes=new WeakSet();
  /** @param {Write} w */
  function live(w){
    const {context,lease,domain}=w;
    if(w.closed||active!==w||ports.getDomain()!==domain||ports.getGame()?.issuerPort!==w.game.issuerPort||
      lease.state!=='granted'||context.signal.aborted||context.clock.nowMonoMs()>=Math.min(context.deadlineMonoMs,lease.expiresAtMonoMs)||
      !ports.validate(context,lease))return false;
    const actor=domain.playerPort.snapshot();
    return actor.coverage.player&&!actor.deathObserved&&actor.abilities.gamemode===0&&!actor.metadataFlags.living.usingItemRequested;
  }
  /** @param {Intent} intent @param {Context} context */
  function valid(intent,context){
    const w=active;
    if(!w||w.intent!==intent||w.context!==context||w.entered||!live(w)||!w.current())return false;
    const state=ports.snapshot(),entry=state.slots[w.slot];
    return pickupInventoryReady(state,w.before)&&bookSource(state,w.slot)&&entry?.source.sequence===w.sourceSequence&&
      sameInventoryItem(inventoryStackState(entry).stack,w.edit.source)&&inventoryStackState(entry).count===1&&live(w);
  }
  /** @param {Intent} intent @param {Context} context */
  function encode(intent,context){
    const w=active;
    if(!w||!valid(intent,context))throw new Error('编辑对象或手持书籍已变化。');
    return {name:'edit_book',params:{hand:bookIndex(w.slot),pages:[...w.edit.pages],title:w.edit.title??undefined}};
  }
  /** @param {Intent} intent @param {(intent:Intent)=>unknown} writer */
  function write(intent,writer){
    const w=active;
    if(!w||!valid(intent,w.context))throw new Error('原书已失去写入资格。');
    const before=ports.snapshot(),floor=w.domain.worldPort.receiveSequence();
    if(!Number.isSafeInteger(floor)||floor<before.lastSequence||!valid(intent,w.context)||
      w.domain.worldPort.receiveSequence()!==floor)throw new Error('保存前库存已变化。');
    w.before=before;w.floor=floor;w.entered=true;w.sent=null;
    try{
      const receipt=writer(intent);
      w.sent=readOrderedWriteAttempt(receipt);
      if(w.sent!==true)throw new Error('没有取得书籍写入收据。');
      return receipt;
    }catch(error){
      if(readOrderedWriteAttempt(error)===false)w.sent=false;
      throw error;
    }
  }
  /** @param {Write} w */
  function stop(w){w.closed=true;w.finish();}

  /** 同一连接、窗口和原手必须收到写出后的新槽位回包，且没有复制、漏页或修改其他组件。
   * @param {Domain|null} domain */
  function observe(domain){
    const w=active;
    if(!w||domain!==w.domain||w.closed||!w.entered||w.sent!==true||!w.effect)return;
    try{
      const state=ports.snapshot(),slot=state.slots[w.slot];
      if(!live(w)||!w.current(true)||!pickupInventoryReady(state,w.before)||!slot)return stop(w);
      if(slot.source.sequence<=w.floor)return;
      if(!playerSource(state,w.slot))return stop(w);
      const {edit,slot:index}=w,now=inventoryStackState(slot).stack;
      const remaining=countMatchingInventory(state,edit.source),original=countMatchingInventory(w.before,edit.source);
      if(now?.count===1&&sameInventoryItem(now,edit.source)&&remaining===original)return;
      if(!now||!bookIdentity(edit,now,w.defaultBook)||!savedBookText(now,edit.pages,edit.title,ports.username)||
        remaining!==original-1||
        countMatchingInventory(state,now)!==countMatchingInventory(w.before,now)+1||
        !live(w)||ports.snapshot().slots[index]!==slot)return stop(w);
      if(ports.confirm(w.effect,/** @type {string} */(w.intent.targetRef),slot.source.sequence))w.saved=now;
      stop(w);
    }catch{stop(w);}
  }
  /** @param {Intent} intent @param {Context} context @param {boolean} uncertain */
  function submitted(intent,context,uncertain){
    const w=active;
    if(!w||w.intent!==intent||w.context!==context||!w.entered||w.sent===false)return;
    w.effect??=ports.register(intent,context,uncertain);
    if(!uncertain)observe(w.domain);
  }

  /** @param {Edit} edit @param {number} slot @param {Context} context @param {Lease} lease
   * @param {(observing?:boolean)=>boolean} current @returns {Promise<Saved>} */
  async function save(edit,slot,context,lease,current){
    const domain=ports.getDomain(),game=ports.getGame(),before=ports.snapshot(),entry=before.slots[slot];
    const denied={sent:false,saved:null};
    if(!domain||!game||active||!entry||!pickupInventoryReady(before)||!bookSource(before,slot)||!current())return denied;
    const defaultBook=edit.title===null?null:defaultPlayerStack(signedBook);
    if(edit.title!==null&&!defaultBook)return denied;
    const intent=game.issuerPort.issueIntent({kind:'itemUse',targetRef:'book:'+bookIndex(slot),expectedRevision:null},context);
    let finish=()=>{},cancel=()=>{};
    const done=new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{finish=resolve;});
    /** @type {Write} */const w={domain,game,context,lease,intent,slot,edit,current,sourceSequence:entry.source.sequence,
      defaultBook,before,entered:false,floor:0,sent:false,effect:null,saved:null,closed:false,finish};
    const abort=()=>stop(w);
    active=w;writes.add(intent);
    try{
      cancel=context.clock.scheduleAt(Math.min(context.deadlineMonoMs,lease.expiresAtMonoMs),abort);
      context.signal.addEventListener('abort',abort,{once:true});
      if(!valid(intent,context))return denied;
      const result=await game.send(intent,context,lease);
      if(w.sent&&(/** @type {import('../contracts/effects.js').SendReceipt} */(result.commitResult))?.status==='accepted'&&w.effect){
        observe(domain);await done;
      }
    }catch{
      if(w.entered&&w.sent!==false&&!w.effect)submitted(intent,context,true);
    }finally{
      cancel();context.signal.removeEventListener('abort',abort);active=null;
    }
    return {sent:w.sent,saved:w.saved};
  }

  return Object.freeze({save,observe,valid,encode,write,submitted,owns:(/** @type {Intent} */ intent)=>writes.has(intent)});
}
