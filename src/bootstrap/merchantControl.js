import { readOrderedWriteAttempt } from '../adapters/minecraft/orderedPacketSender.js';
import { defaultPlayerStack } from './defaultItemStack.js';
import { initialMerchant, isMerchant, merchantResult, resolveTrade } from '../contracts/merchant.js';
import { eatingStopReason, sameEatingEntity } from '../inventory/eating.js';
import { sameHotbarSelection } from '../inventory/playerInventory.js';
import { inventoryStackState } from '../inventory/inventoryItem.js';
import { pendingMenuChoice } from './menuChoiceReceipt.js';
import { approachEntity, chooseEntityTarget } from './chooseEntityTarget.js';
import { pickEntity } from './vehicleTarget.js';
import { readWindowSnapshot } from './workstationAccess.js';

/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').ControlLease} Lease */
/** @typedef {import('../contracts/effects.js').EffectIntent} Intent */
/** @typedef {import('../contracts/merchant.js').MerchantRequest} Request */
/** @typedef {import('../contracts/merchant.js').ReceiveOffers} Receive */
/** @typedef {import('../contracts/merchant.js').Offer} Offer */
/** @typedef {import('../contracts/mount.js').MountTarget} Target */
/** @typedef {import('../contracts/mount.js').MountObservations} Observations */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('./blockInteractionTransport.js').Domain} Domain */
/** @typedef {import('./blockInteractionTransport.js').Game} Game */
/** @typedef {Omit<import('./treatmentControl.js').Ports,'withControls'|'nextSequence'|'visible'> & {
 * withControls:(context:Context,run:(lease:Lease)=>Promise<void>)=>Promise<void>,
 * trade:ReturnType<typeof import('../inventory/inventoryTransactions.js').createInventoryTransactions>['trade'],
 * progress:ReturnType<typeof import('../inventory/inventoryTransactions.js').createInventoryTransactions>['workstationProgress'],
 * recovered:ReturnType<typeof import('../inventory/inventoryTransactions.js').createInventoryTransactions>['workstationConfirmed'],
 * sendChoice:import('../contracts/inventory-transaction.js').SendMenuChoice,
 * confirmClick:(click:import('../contracts/inventory-transaction.js').InventoryClickResult)=>void,
 * windows:Pick<ReturnType<typeof import('./windowSession.js').createWindowSession>,'canOpen'|'expect'|'captureMerchant'|'permits'>,
 * cleanup:Pick<ReturnType<typeof import('./windowCleanup.js').createWindowCleanup>,'openedRef'|'closedByCleanup'>}} Ports */
/** @typedef {{domain:Domain,game:Game,context:Context,target:Target,observations:Observations,
 * before:Snapshot,windowScope:Snapshot['scope'],selection:ReturnType<Ports['selection']>,slot:number,data:import('../contracts/entity-care.js').EntityData,
 * reason:string|null,intent:Intent|null,lease:Lease|null,floor:number,attempted:boolean,sent:boolean,effect:object|null,
 * order?:import('../contracts/merchant.js').Trade,stillQuoted:()=>boolean,identity:string,confirmed:boolean,
 * ref:string|null,opened:number,offers:readonly (Offer|null)[]|null,revision:number}} Work */

const menu='minecraft:merchant';
const resources=Object.freeze(/** @type {import('../contracts/kernel.js').ControlResource[]} */(['hand','view','window']));

/** 使用原手，不在商人界面跨代次换装。排除会命名实体或触发特殊交互的物品。
 * @param {Snapshot} before @param {number} slot */
function usable(before,slot){
  try{
    const {stack}=inventoryStackState(before.slots[slot]);
    return !stack||!stack.patch?.length&&/^minecraft:(?:emerald|wheat|carrot|potato|bread|paper|book|stone|dirt|apple)$/.test(stack.id);
  }catch{return false;}
}

/** @param {Work} w */
function visible(w){
  const {entityRef,id,incarnation,species}=w.target;
  const row=w.observations.resolve(entityRef,w.context.signal);
  return row?.entityRef===entityRef&&row.id===id&&row.incarnation===incarnation&&row.species===species;
}

/** @param {Work} w */
function adult(w){
  const {id,incarnation,species}=w.target;
  const row=w.domain.entityPort.readSnapshot(w.context).value?.entities.find(e=>
    e.entityId===id&&e.incarnation===incarnation&&e.type.name===species);
  if(!row)return false;
  const baby=row.metadata.find(m=>m.key===16),health=row.metadata.find(m=>m.key===9);
  return (!baby||baby.type==='boolean'&&baby.value===false)&&(!health||health.type==='float'&&
    typeof health.value==='number'&&Number.isFinite(health.value)&&health.value>0);
}

/** @param {Ports} ports */
export function createMerchantControl(ports){
  /** @type {Work|null} */let active=null;
  /** @type {Work|null} */let awaiting=null;
  /** @type {Set<()=>void>} */const changes=new Set();
  /** @type {WeakMap<Context,ReturnType<typeof pendingMenuChoice>>} */const lateSelections=new WeakMap();
  /** @param {Intent} intent */
  function owns(intent){return active?.intent===intent;}

  /** @param {Work} w @param {boolean} [walking] */
  function status(w,walking=false){
    const {domain,context,before,slot}=w;
    if(w.reason)return w.reason;
    if(!w.stillQuoted())return 'priceChanged';
    if(active!==w||domain!==ports.getDomain()||w.game.issuerPort!==ports.getGame()?.issuerPort)return 'changed';
    if(eatingStopReason(context)||!ports.valid(context))return 'stopped';
    const player=domain.playerPort.snapshot(),state=ports.snapshot();
    if(state.scope!==before.scope)return 'changed';
    if(player.deathObserved||!sameEatingEntity(state.scope,player.scope)||!player.coverage.player||
      player.abilities.gamemode!==0||!player.position.replyCompleted||domain.entityPort.riding()!==false)return 'changed';
    if(player.metadataFlags.living.usingItemRequested||!walking&&(!ports.canUseHand?.()||player.metadataFlags.shared.crouching))return 'busy';
    if(!adult(w))return 'unsupported';
    if(!w.attempted){
      if(!ports.windows.canOpen()||state.generation!==before.generation||state.windowId!==0)return 'windowChanged';
      if(state.cursor?.kind!=='empty'||state.slots[slot]!==before.slots[slot]||
        slot!==45&&!sameHotbarSelection(w.selection,ports.selection()))return 'busy';
    }else if(w.ref&&(state.windowRef!==w.ref||state.generation!==before.generation+1||
      state.layout.type!==menu||!ports.windows.permits(context)))return 'windowChanged';
    return null;
  }

  /** @param {Intent} intent @param {Context} context */
  function valid(intent,context){
    const w=active;
    if(!w||w.context!==context||w.intent!==intent||w.floor!==-1||!w.lease)return false;
    try{
      if(!ports.validate(context,w.lease,resources)||status(w)||!visible(w))return false;
      const {yaw,pitch}=w.domain.playerPort.snapshot().position.position;
      return yaw!==null&&pitch!==null&&ports.viewReady(yaw,pitch)&&
        pickEntity(w.domain,w.target,context,ports.trig,{yaw,pitch}).ok&&!status(w);
    }catch{return false;}
  }
  /** @param {Intent} intent @param {Context} context */
  function encode(intent,context){
    if(!active||!valid(intent,context))throw new Error('原商人或手持状态已改变。');
    return {name:'use_entity',params:{target:active.target.id,mouse:0,hand:active.slot===45?1:0,sneaking:false}};
  }
  /** @param {Intent} intent @param {(intent:Intent)=>unknown} writer */
  function write(intent,writer){
    const w=active;
    if(!w||!valid(intent,w.context))throw new Error('无法复核原商人和交互位置。');
    w.floor=w.domain.worldPort.receiveSequence();
    try{
      const receipt=writer(intent);
      w.sent=w.attempted=readOrderedWriteAttempt(receipt)===true;
      if(!w.sent)throw new Error('开窗请求缺少写入收据。');
      return receipt;
    }catch(error){w.attempted=readOrderedWriteAttempt(error)??true;throw error;}
    finally{
      if(w.attempted){
        awaiting=w;
        ports.windows.expect(w.domain,w.windowScope,w.before.generation+1,menu);
      }
    }
  }
  /** @param {Intent} intent @param {Context} context @param {boolean} uncertain */
  function submitted(intent,context,uncertain){
    const w=active;
    if(w?.attempted&&w.intent===intent&&context===w.context){
      w.effect??=ports.register(intent,context,uncertain);
      confirmOpen(w);
    }
  }

  /** 原版商人的窗口标题携带 show_entity。核对来源实体，不向玩家输出底层标识。
   * @param {Work} w @param {unknown} title */
  function belongs(w,title){
    const style=/** @type {import('../adapters/minecraft/componentDomain.js').ComponentDomain|null} */(title)?.style;
    const event=style?.hoverEvent;
    if(event?.action!=='show_entity'||event.value.type!==w.target.species)return false;
    return w.identity===event.value.id&&(style?.insertion==null||style.insertion===w.identity);
  }

  /** 确认开窗只使用同一商人的新菜单和完整空支付格。报价条款另行核实。
   * @param {Work} w */
  function opened(w){
    const snapshot=readWindowSnapshot(w.domain),win=snapshot?.window;
    if(!w.ref||!win||w.domain!==ports.getDomain()||snapshot.scope!==w.windowScope||win.windowRef!==w.ref||
      snapshot.generation!==w.before.generation+1||!win.complete||win.lastFullSequence===null||win.lastFullSequence<=w.opened||
      win.cursor?.kind!=='empty'||win.slots.slice(0,3).some(slot=>slot?.kind!=='empty'))return null;
    return win.lastFullSequence;
  }
  /** @param {Work} w */
  function confirmOpen(w){
    if(w!==awaiting||!w.effect||w.confirmed)return;
    if(changes.size){for(const check of [...changes])check();return;}
    const revision=opened(w);
    if(revision!==null&&ports.confirm(w.effect,w.target.entityRef,revision)){
      w.confirmed=true;
      awaiting=null;
    }
  }
  /** 操作停止后只接收原窗口的迟到凭据，不再取得报价或发送交易。
   * @param {Context} context @param {import('../contracts/kernel.js').CleanupContext} cleanup
   * @param {(value:import('../contracts/kernel.js').CleanupContext)=>boolean} valid */
  async function settle(context,cleanup,valid){
    const selection=lateSelections.get(context);
    if(selection){
      lateSelections.delete(context);
      await selection.settle(cleanup,valid);
    }
    const w=awaiting;
    if(!w||w.context!==context)return;
    const receipt=pendingMenuChoice(context,changes,()=>opened(w),revision=>
      !!w.effect&&ports.confirm(w.effect,w.target.entityRef,revision));
    try{await receipt.settle(cleanup,valid);w.confirmed=receipt.confirmed();}
    finally{if(awaiting===w)awaiting=null;}
  }

  /** 只认实际写出后第一个新窗口。报价包没有实体标识，不能给排队前的窗口补记来源。
   * @param {Domain|null} domain */
  function observe(domain){
    if(!awaiting&&domain===ports.getDomain())for(const check of [...changes])check();
    const w=active??awaiting;
    if(!domain||!w?.attempted||domain!==w.domain||w.reason==='windowChanged')return;
    const current=readWindowSnapshot(domain);
    if(!current||current.scope!==w.windowScope){w.reason='windowChanged';return;}
    if(current.generation===w.before.generation&&!w.ref)return;
    const win=current.window;
    if(current.generation!==w.before.generation+1||win?.layout.type!==menu||win.layout.slotCount!==39||
      current.lastSequence<=w.floor||w.ref&&win.windowRef!==w.ref){w.reason='windowChanged';return;}
    if(w.ref){confirmOpen(w);return;}
    if(!belongs(w,win.title)||!ports.windows.captureMerchant(domain,current,w.target)){w.reason='windowChanged';return;}
    w.ref=win.windowRef;
    w.opened=current.lastSequence;
    ports.cleanup.openedRef(w.context,w.ref);
  }
  /** @param {Domain|null} domain @param {{windowId:number,offers:readonly (Offer|null)[]}|null} book @param {number} sequence */
  function received(domain,book,sequence){
    const w=active;
    if(!domain||!w?.attempted||w.domain!==domain||w.reason||sequence<=w.floor)return;
    const win=readWindowSnapshot(domain)?.window;
    if(!w.ref||!win||sequence<=w.opened||book&&book.windowId!==win.windowId)return;
    if(!book||win.windowRef!==w.ref||w.offers){w.reason='priceChanged';return;}
    w.revision=sequence;
    w.offers=book.offers;
  }

  /** @param {Work} w @param {Lease} lease @param {Request} input @param {Receive} [receive] */
  async function open(w,lease,input,receive){
    const {context,domain,game,target,data}=w;
    const aim=pickEntity(domain,target,context,ports.trig);
    if(!aim.ok)return aim.reason;
    if(!await ports.orient(aim.yaw,aim.pitch,context,lease))return 'notSent';
    w.lease=lease;
    const intent=w.intent=game.issuerPort.issueIntent({kind:'interact',targetRef:target.entityRef,expectedRevision:null},context);
    if(!valid(intent,context))return status(w)??'notSent';
    try{
      const receipt=await game.send(intent,context,lease);
      if(!w.sent||(/** @type {import('../contracts/effects.js').SendReceipt} */(receipt.commitResult))?.status!=='accepted')
        return w.attempted?'unconfirmed':'notSent';
    }catch(error){
      if(w.floor>=0&&readOrderedWriteAttempt(error)===true)w.attempted=true;
      return w.attempted?'unconfirmed':'notSent';
    }finally{
      if(w.attempted&&input.intent==='offers'){
        data.sentToServer=w.sent?true:null;
        data.changed=null;
        data.hand=w.slot===45?'off':'main';
      }
    }
    while(!status(w)&&ports.validate(context,lease,resources)&&visible(w)){
      if(w.confirmed&&w.offers&&opened(w)!==null){
        if(input.intent==='execute'){
          const selected=resolveTrade(input,target,w.offers);
          if('reason' in selected)return selected.reason;
          w.order=selected.trade;
          const revision=w.revision;
          const current=()=>!status(w)&&w.revision===revision&&ports.validate(context,lease,resources)&&visible(w);
          return await ports.trade(selected.trade,data,context,lease,{standard:defaultPlayerStack,current,sendChoice:ports.sendChoice,
            deferChoice:(effect,read,claim)=>{
              lateSelections.set(context,pendingMenuChoice(context,changes,read,sequence=>{
                if(!ports.confirm(effect,'inventory',sequence))return false;
                claim();return true;
              }));
            },
            confirm:ports.confirmClick,confirmChoice:(effect,sequence)=>ports.confirm(effect,'inventory',sequence)});
        }
        data.changed=true;
        const count=w.offers.filter(Boolean).length;
        if(!count)return 'noOffers';
        if(!receive?.(target,w.offers))return 'unconfirmed';
        data.confirmedCount=count;
        return null;
      }
      try{await context.clock.waitUntil(Math.min(context.deadlineMonoMs,context.clock.nowMonoMs()+25),context.signal);}
      catch{break;}
    }
    if(input.intent==='execute'&&!w.stillQuoted())return 'priceChanged';
    return 'unconfirmed';
  }

  /** @param {Request} input @param {Receive} [receive] @param {()=>boolean} [stillQuoted] */
  function prepare(input,receive,stillQuoted=()=>true){
    /** @type {Snapshot|null} */let binding=null;
    try{binding=ports.snapshot();}catch{}
    /** @param {Context} context @param {Observations} observations */
    return async(context,observations)=>{
      const data=initialMerchant(input);
      /** @param {string|null} reason */
      const finish=reason=>merchantResult(data,reason);
      const domain=ports.getDomain(),game=ports.getGame();
      if(!domain||!game||!binding||active||awaiting)return finish('unavailable');
      if(eatingStopReason(context)||!ports.valid(context))return finish('stopped');
      const before=ports.snapshot(),selection=ports.selection(),window=readWindowSnapshot(domain);
      if(!window||!sameEatingEntity(window.scope,before.scope)||window.generation!==before.generation||window.window||
        binding.scope!==before.scope||binding.generation!==before.generation||before.windowId!==0||
        !ports.windows.canOpen())return finish('windowChanged');
      const slot=selection.selected!==null&&selection.source!=='uncertain'&&selection.source!=='initial'&&
        usable(before,36+selection.selected)?36+selection.selected:45;
      if(!usable(before,slot)||before.cursor?.kind!=='empty')return finish('busy');
      let found;
      try{found=chooseEntityTarget(input,context,observations,'mob',isMerchant);}
      catch{return finish('unavailable');}
      if('reason' in found)return finish(found.reason);
      const {target}=found;
      if(input.intent==='execute'){
        if('quote' in input){
          const {target:original,offer}=input.quote;
          if(original.entityRef!==target.entityRef||original.id!==target.id||original.incarnation!==target.incarnation||
            original.species!==target.species)return finish('changed');
          if(offer.disabled||offer.remaining<input.tradeExecutions)return finish('stock');
        }
        const terms='quote' in input?input.quote.offer:input.terms;
        if((terms.first.count+(terms.second?.count??0))*input.tradeExecutions>input.maxInputCount)return finish('budget');
      }
      const identity=domain.entityPort.readSnapshot(context).value?.entities.find(row=>
        row.entityId===target.id&&row.incarnation===target.incarnation&&row.type.name===target.species)?.uuid;
      if(!identity)return finish('changed');
      data.entityRef=target.entityRef;
      /** @type {Work} */
      const w={context,domain,game,target,observations,identity,stillQuoted,confirmed:false,before,windowScope:window.scope,selection,slot,data,reason:null,intent:null,lease:null,
        floor:-1,attempted:false,sent:false,effect:null,ref:null,opened:-1,offers:null,revision:-1};
      active=w;
      try{
        const unable=input.fixedPosition?status(w):await approachEntity(w,ports,status,visible);
        if(unable)return finish(unable);
        let failure=/** @type {string|null} */('notSent');
        await ports.withControls(context,async lease=>{failure=await open(w,lease,input,receive);});
        const ref=w.ref;
        const closed=w.attempted?()=>!!w.ref&&ports.cleanup.closedByCleanup(context,w.ref):undefined;
        if(!ref||!w.order)return merchantResult(data,failure,closed);
        return merchantResult(data,failure,closed,w.order,cleanup=>{
          if(!ports.recovered(context,ref,cleanup))return null;
          return ports.progress(context,ref);
        });
      }catch{return finish(w.attempted?'unconfirmed':'unavailable');}
      finally{if(active===w)active=null;}
    };
  }
  return Object.freeze({owns,valid,encode,write,submitted,observe,received,prepare,settle});
}
