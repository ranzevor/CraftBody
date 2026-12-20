import { createActionResult, settleActionResult } from '../contracts/action-result.js';
import { arrangementMessage } from '../contracts/arrangement.js';
import { unavailableStock, validateStock } from '../contracts/stock.js';
import { inventoryStackState, sameInventoryStackState } from '../inventory/inventoryItem.js';
import { stockSlots } from '../inventory/stock.js';
import { hasEmptyBeaconPayment } from '../inventory/windowClosing.js';
import { readCrafterSettings } from '../inventory/crafter.js';
import { hasBeaconProperties,readBeaconSettings } from './beaconMenu.js';
import { readBookSlot } from '../adapters/minecraft/bookObservation.js';
import { containerBookSlot, containerContents } from '../inventory/containerContents.js';
import { isChest } from '../world/blockInteractionRay.js';

/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').ControlLease} Lease */
/** @typedef {import('../contracts/action-result.js').ActionResult} Result */
/** @typedef {import('../contracts/arrangement.js').ArrangeRequest|import('../contracts/stock.js').StockRequest} Request */
/** @typedef {import('../contracts/arrangement.js').ArrangeData|import('../contracts/stock.js').StockData|import('../contracts/container-contents.js').ContainerData} Data */
/** @typedef {import('../contracts/kernel.js').Position} Position */
/** @typedef {import('../contracts/container-contents.js').PageSelection} PageSelection */
/** @typedef {import('../contracts/crafter.js').CrafterRequest & {windowRef?:never}} Config */
/** @typedef {{receive:import('../contracts/workstation-settings.js').ReceiveSettings,type?:'beacon'|'crafter'}} Station */
/** @typedef {{readOnly:true,fixedPosition:boolean,windowRef?:never,page?:PageSelection,station?:Station}} Listing */
/** @typedef {import('../contracts/arrangement.js').ArrangeReason} Reason */
/** @typedef {import('../contracts/arrangement.js').ContainerAccess} Access */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('./workstationAccess.js').WorkstationPorts & {
 * crafter?:Pick<ReturnType<typeof import('./crafterControl.js').createCrafterControl>,'available'|'configure'>,
 * snapshot:()=>Snapshot,canAct:()=>boolean,filterText?:boolean,closedByCleanup?:(context:Context,ref:string)=>boolean,
 * prepare:ReturnType<typeof import('./arrangementControl.js').createArrangementControl>['prepareArrangement'],
 * close:(ref:string,context:Context,lease:Lease)=>Promise<ReturnType<typeof import('../inventory/windowClosing.js').windowCloseResult>>
 * }} Ports */

/** 按实际窗口布局把参与排列的玩家格映回开窗前背包。箱内物品只能从服务端新窗口读取。
 * @param {Request} input @param {Snapshot} player @param {Snapshot} menu @param {Snapshot} [received] */
export function checkContainerLayout(input,player,menu,received=menu){
  const offset=menu.layout.playerSlotOffset;
  if(menu.scope!==player.scope||menu.generation!==player.generation+1||
    !menu.windowRef||!['minecraft:generic_9x3','minecraft:generic_9x6'].includes(menu.layout.type)||
    offset!==menu.layout.containerSlots||offset!==27&&offset!==54)return 'windowChanged';
  let slots;
  if('layout' in input)slots=input.layout.map(entry=>entry.slot);
  else{
    const {playerSlots,containerSlots}=stockSlots(input,offset);
    if(playerSlots.some(slot=>slot<offset)||containerSlots.some(slot=>slot>=offset))return 'invalidSlots';
    slots=[...playerSlots,...containerSlots];
  }
  for(const slot of slots){
    if(slot>=offset+36)return 'invalidSlots';
    if(received.slots[slot]!==menu.slots[slot])return 'inventoryChanged';
    if(slot<offset)continue;
    const a=player.slots[slot-offset+9],b=menu.slots[slot];
    if(!a||!b||a.kind==='unresolved'||b.kind==='unresolved')return 'itemStackUnavailable';
    if(!sameInventoryStackState(inventoryStackState(a),inventoryStackState(b)))return 'inventoryChanged';
  }
  return null;
}

/** @param {Ports} ports */
export function createContainerArrangement(ports){
  /** @type {Set<()=>void>} */const listeners=new Set();
  function observe(){for(const check of [...listeners])check();}

  /** @param {()=>Snapshot|null} read @param {Context} context @param {Lease} lease @param {(menu:Snapshot)=>boolean} [ready] @returns {Promise<Snapshot|null>} */
  function waitForContents(read,context,lease,ready=()=>true){
    return new Promise(resolve=>{
      let cancel=()=>{},ended=false;
      /** @param {Snapshot|null} value */
      function finish(value){
        if(ended)return;
        ended=true;listeners.delete(check);
        context.signal.removeEventListener('abort',abort);cancel();resolve(value);
      }
      function abort(){finish(null);}
      function check(){
        try{
          if(context.signal.aborted||!ports.valid(context,lease))return abort();
          const menu=read();
          if(!menu)return abort();
          if(menu.lastFullSequence!==null&&menu.stateId!==null&&ready(menu))finish(menu);
        }catch{abort();}
      }
      cancel=context.clock.scheduleAt(context.deadlineMonoMs,abort);
      listeners.add(check);context.signal.addEventListener('abort',abort,{once:true});
      check();
    });
  }

  /** @param {Request} input */
  function prepare(input){
    return input.container?prepareVisit(input,input.container):ports.prepare(input);
  }

  /** @param {Position} target @param {boolean} fixedPosition @param {PageSelection} [page] */
  function prepareContainer(target,fixedPosition,page){
    return prepareVisit({readOnly:true,fixedPosition,page},Object.freeze({...target}));
  }

  /** @param {Position} target @param {boolean} fixedPosition @param {Station['receive']} receive @param {Station['type']} [type] */
  function prepareStation(target,fixedPosition,receive,type){
    return prepareVisit({readOnly:true,fixedPosition,station:{type,receive}},Object.freeze({...target}));
  }

  /** @param {Config} request */
  function prepareConfiguration(request){
    const {x,y,z}=request;
    return prepareVisit(request,Object.freeze({x,y,z}));
  }

  /** 仅读取已通过窗口代次、槽位来源和完整内容序列校验的容器前段。
   * @param {Snapshot} menu @param {Snapshot} received @param {PageSelection} selection
   * @returns {import('../contracts/container-contents.js').ContainerData['reason']} */
  function acquirePage(menu,received,selection){
    const {slot,page}=selection;
    const book=containerBookSlot(menu,received,slot);
    if(book.reason!==null)return book.reason;
    try{
      const value=readBookSlot(book.slot,{slot,page},ports.filterText===true);
      if(value.status==='empty_slot'||value.status==='not_book')return 'bookMissing';
      if(value.status==='empty'||value.status==='out_of_range')return 'bookPageMissing';
      return value.status==='observed'&&selection.receive(value,book.size)?null:'bookUnreadable';
    }catch{return 'bookUnreadable';}
  }

  /** @param {Request|Listing|Config} input @param {Position} target */
  function prepareVisit(input,target){
    const domain=ports.getDomain();
    /** @type {Snapshot|null} */let captured=null;
    try{captured=ports.snapshot();}catch{}
    /** @param {Context} context */
    return async context=>{
      /** @type {Pick<import('../contracts/container-contents.js').ContainerData,'block'|'face'|'hitPoint'|'confirmation'>} */
      let interaction={block:null,face:null,hitPoint:null,confirmation:null};
      const visit=()=>({position:target,...interaction,hand:/** @type {const} */('main'),windowRef:null});
      /** @param {Reason} reason @param {Access} [access] @param {boolean} [unknown] @param {boolean} [sent] */
      function reject(reason,access='not_sent',unknown=false,sent=access==='open'||access==='changed'){
        if('readOnly' in input)return createActionResult(unknown?'unknown':sent?'partial':'unmet',
          {...visit(),access,sentToServer:sent,reason});
        const data='stock' in input?{...unavailableStock(input,reason),access}:
          {requestedSlots:'slots' in input?input.grid?.length??Object.keys(input.slots).length:input.layout.length,matchedSlots:null,remainingSlots:null,changedSlots:[],
            sentToServer:false,access,reason,message:arrangementMessage(reason)};
        return createActionResult(unknown?'unknown':'unmet',data);
      }
      if(!captured)return reject('inventoryUnavailable');
      const initial=captured;
      /** @returns {Reason|null} */
      function stopped(){
        if(context.clock.nowMonoMs()>=context.deadlineMonoMs||context.signal.reason==='deadline')return 'expired';
        return context.signal.aborted?'cancelled':null;
      }
      function ready(){
        if(!domain||ports.getDomain()!==domain||stopped()||!ports.canAct())return false;
        try{
          const current=ports.snapshot();
          return current.scope===initial.scope&&current.generation===initial.generation&&current.windowId===0&&
            !current.windowRef&&current.cursor?.kind==='empty';
        }catch{return false;}
      }
      if(!ports.visit||!domain||initial.windowId!==0||initial.windowRef||input.windowRef||
        initial.scope.sessionRef!==context.sessionRef||initial.scope.epoch!==context.epoch||
        initial.scope.dimensionEpoch!==context.dimensionEpoch)return reject('windowChanged');
      if('stock' in input){
        if(!validateStock(input))return reject('invalidLayout');
      }else if('layout' in input&&input.layout.some(({slot})=>slot>=90))return reject('invalidSlots');
      if(initial.cursor?.kind!=='empty')return reject('cursorOccupied');
      if(!ports.canAct())return reject('modeUnsupported');
      const stop=stopped();
      if(stop)return reject(stop);
      if(!ready())return reject(stopped()??'windowChanged');
      const station='readOnly' in input?input.station:undefined;
      const configure='slots' in input;
      const accepts=configure?(/** @type {string} */ name)=>name==='minecraft:crafter':
        station?(/** @type {string} */ name)=>station.type?name==='minecraft:'+station.type:
          name==='minecraft:beacon'||name==='minecraft:crafter':isChest;
      return ports.visit(target,context,{
        accepts,current:ready,fixedPosition:input.fixedPosition===true,
        reject:(reason,outcome)=>reject(stopped()??(reason==='workstationMismatch'||reason==='unsupportedTarget'?(configure?'windowChanged':'invalidSlots'):
          ['windowChanged','windowInUse','targetChanged','stale'].includes(reason)?'windowChanged':'inventoryUnavailable'),
          reason==='occluded'?'occluded':reason==='outOfReach'?'out_of_reach':'not_sent',outcome==='unknown'),
        async run(lease,block,guard){
          if(!ready()||!guard()||!accepts(block))return reject(stopped()??'windowChanged');
          const beacon=station&&block==='minecraft:beacon';
          if(configure&&(!ports.crafter||ports.crafter.available(input,context)===null))return reject('invalidLayout');
          // 首次全量数据可先于方块事件和交互确认到达。保留原槽来源，不能把期间的换栈当成样本。
          /** @type {{state:Snapshot|null,failed:boolean}} */const first={state:null,failed:false};
          function capture(){
            if(first.state||first.failed)return;
            try{
              const view=ports.snapshot();
              if(view.scope===initial.scope&&view.generation===initial.generation+1&&view.windowRef&&
                view.lastFullSequence!==null&&view.stateId!==null)first.state=view;
            }catch{first.failed=true;}
          }
          listeners.add(capture);
          let action;
          try{action=await ports.open(target,context,lease,block,guard);}
          finally{listeners.delete(capture);}
          const opened=/** @type {typeof interaction & {windowRef:string|null,sentToServer:boolean}} */(action.data);
          if('readOnly' in input){
            const {block,face,hitPoint,confirmation}=opened;
            interaction={block,face,hitPoint,confirmation};
          }
          if(action.outcome!=='achieved'||!opened.windowRef){
            const unknown=action.outcome==='unknown'||opened.sentToServer;
            return reject('inventoryUnavailable',unknown?'unconfirmed':'not_sent',unknown,opened.sentToServer);
          }
          const ref=opened.windowRef;
          function read(){
            if(ports.getDomain()!==domain)return null;
            try{
              const view=ports.snapshot();
              return view.scope===initial.scope&&view.generation===initial.generation+1&&view.windowRef===ref?view:null;
            }catch{return null;}
          }
          const state=first.failed?null:first.state??await waitForContents(read,context,lease);
          let live=read();
          if(station&&state&&live&&live.layout.type===(beacon?'minecraft:beacon':'minecraft:crafter_3x3')){
            const complete=beacon?hasBeaconProperties:(/** @type {Snapshot} */ view)=>view.properties?.length===10;
            if(!complete(live)){
              await waitForContents(read,context,lease,complete);
              live=read();
            }
          }
          if(!live)return reject('windowChanged','changed');
          if(live.cursor?.kind!=='empty')return reject('cursorOccupied','open');
          /** @type {Result} */let result;
          const interrupted=stopped();
          if(!state||interrupted)result=reject(interrupted??'inventoryUnavailable','open');
          else if(state.windowRef!==ref||state.windowId!==live.windowId||!ports.valid(context,lease))
            result=reject('windowChanged','open');
          else if(!ports.canAct())result=reject('modeUnsupported','open');
          else if('slots' in input){
            result=ports.crafter?await ports.crafter.configure(input,context,lease,state,read):reject('controlUnavailable','open');
          }
          else if(station){
            const settings=beacon?readBeaconSettings(live,state):readCrafterSettings(live,state);
            const known=settings&&station.receive(settings);
            result=known?createActionResult('achieved',{...visit(),sentToServer:true,reason:null,access:'open'}):
              reject('inventoryUnavailable','open');
          }
          else if('readOnly' in input){
            const {contents,reason}=input.page?{contents:null,reason:acquirePage(live,state,input.page)}:
              containerContents(live,state);
            result=createActionResult(reason?'partial':'achieved',
              {...visit(),sentToServer:true,reason,access:'open',
                ...(contents?{contents}:{})});
          }else{
            const failed=checkContainerLayout(input,initial,live,state);
            if(failed)result=reject(failed,'open');
            else{
              const {container,fixedPosition,...request}=input;
              result=await ports.prepare({...request,windowRef:ref},lease)(context);
            }
          }
          /** @type {Access} */let access='open';
          let incomplete=false;
          const end=read();
          if(!end)access='changed';
          else if(beacon&&(end.layout.type!=='minecraft:beacon'||!hasEmptyBeaconPayment(end)))incomplete=true;
          else if(end.cursor?.kind==='empty'&&!context.signal.aborted&&context.clock.nowMonoMs()<context.deadlineMonoMs&&
            result.outcome!=='unknown'&&ports.valid(context,lease)){
            try{
              const close=await ports.close(ref,context,lease);
              if(close.data.closed)access='closed';
              else if(close.outcome==='unknown')access='unconfirmed';
              else{if(!read())access='changed';incomplete=true;}
            }catch{access='unconfirmed';}
          }
          /** @param {Result} value @param {boolean} [settled] */
          function project(value,settled=false){
            const closed=settled&&access==='open'&&ports.closedByCleanup?.(context,ref);
            const finalAccess=closed?'closed':access;
            const unfinished=!closed&&(incomplete||access==='changed'||(station||configure)&&access==='open');
            return createActionResult(finalAccess==='unconfirmed'?'unknown':
              unfinished&&value.outcome==='achieved'?'partial':value.outcome,
              {.../** @type {Data} */(value.data),access:finalAccess});
          }
          const draft=project(result);
          return createActionResult(draft.outcome,draft.data,cleanup=>project(settleActionResult(result,cleanup),true));
        }
      });
    };
  }
  return Object.freeze({prepare,prepareContainer,prepareStation,prepareConfiguration,observe});
}
