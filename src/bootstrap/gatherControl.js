import { defaultPlayerStack } from './defaultItemStack.js';
import { gatherResult } from '../contracts/gather.js';
import { trackGatherDrop } from '../inventory/gatherDrop.js';
import { inventoryStackState, sameInventoryItem, sameInventoryStackState } from '../inventory/inventoryItem.js';
import { pickupCapacity, pickupInventoryReady } from '../inventory/pickup.js';
import { ordinaryDrop } from '../rules/gathering.js';
import { knownSolidSupport } from '../rules/blockWorkRules.js';
import { digForGather } from './gatherDig.js';
import { approachGatherTarget, canRemove, chooseGatherTarget, gatherFeet, keyFor } from './gatherTarget.js';
import { walkingPolicy } from './walkingControl.js';

/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').Position} Point */
/** @typedef {import('../contracts/gather.js').GatherRequest} Request */
/** @typedef {import('../contracts/gather.js').GatherReason} Reason */
/** @typedef {import('../contracts/pickup.js').PickupObservations} Observations */
/** @typedef {import('../contracts/entity-network.js').EntityNetworkRecord} Entity */
/** @typedef {Pick<Context,'clock'|'signal'|'deadlineMonoMs'>} LandingContext */
/** @typedef {(point:Point)=>import('../contracts/block-rules.js').BlockStateRule|null} ReadSupport */
/** @typedef {{id:number,incarnation:number}} DropSource */
/** @typedef {import('../contracts/pickup.js').PickupEvent} Event */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('./blockInteractionTransport.js').Domain} Domain */
/** @typedef {Parameters<typeof digForGather>[0] & Parameters<typeof import('./pickupControl.js').createPickupControl>[0] & {
 * openBlocks:()=>import('../contracts/block-scan.js').BlockScanPort, trig:import('../world/blockInteractionRay.js').Trig,
 * pickup:ReturnType<typeof import('./pickupControl.js').createPickupControl>['prepare']}} GatherPorts */
/** @typedef {{domain:Domain,context:Context,target:Point,stateId:number,changed:boolean,
 * drop:ReturnType<typeof trackGatherDrop>|null,invalid:boolean,returningTool:readonly {slot:number,stack:Stack}[]}} Watch */

/** 不指定样本时，最终库存包括所有同名物品。实际新增始终按同一有效组件核对。
 * @param {Snapshot} state @param {string} id @param {Stack|null} sample */
export function gatherStock(state,id,sample){
  let total=0;
  for(let index=9;index<=45;index++){
    const stack=inventoryStackState(state.slots[index]).stack;
    if(stack?.id===id&&(!sample||sameInventoryItem(stack,sample)))total+=stack.count;
  }
  return total;
}

const pickupRadius=8;
const positionStep=1/4096;

/** 只把这次移除后新生成的、角色当前能看见的原实例交给拾取服务。
 * @param {Observations} observations @param {LandingContext} context @param {string} item
 * @param {DropSource} source */
function visibleDrop(observations,context,item,source){
  let cursor;
  const cursors=new Set();
  do{
    if(context.signal.aborted||context.clock.nowMonoMs()>=context.deadlineMonoMs)break;
    const page=observations.list({shape:'sphere',radius:pickupRadius,category:'item',limit:16,...cursor?{cursor}:{}},context.signal,'feet');
    for(const row of page.entities){
      if(row.category!=='item'||row.item!==item)continue;
      const resolved=observations.resolve(row.entityRef,context.signal);
      if(resolved?.id===source.id&&resolved.incarnation===source.incarnation&&resolved.entityRef===row.entityRef)return row.entityRef;
    }
    cursor=page.nextCursor;
    if(!cursor||cursors.has(cursor))break;
    cursors.add(cursor);
  }while(cursors.size<4);
  return null;
}

/** 物品可能仅有底面边缘搭在邻格。按实体宽度检查与底面重叠的已知支撑，允许相对移动包的量化误差。
 * @param {Entity} row @param {ReadSupport} read */
function supportedDrop(row,read){
  const point=row.targetPosition,half=row.type.width/2;
  const surface=Math.round(point.y*2)/2,y=Math.ceil(surface)-1;
  if(!(half>0&&half<=0.5)||Math.abs(point.y-surface)>positionStep)return false;
  const xs=new Set([Math.floor(point.x-half),Math.ceil(point.x+half)-1]);
  const zs=new Set([Math.floor(point.z-half),Math.ceil(point.z+half)-1]);
  for(const x of xs)for(const z of zs){
    const rule=read({x,y,z});
    if(!rule||rule.fluid||rule.collisionFamily!=='static'||!knownSolidSupport(rule)||
       rule.name==='minecraft:magma_block'||rule.name==='minecraft:chest'||rule.name==='minecraft:trapped_chest')continue;
    if(y+(rule.slabType==='bottom'?0.5:1)===surface)return true;
  }
  return false;
}

/** 生成包没有落地信息。等同一实例的移动或传送回包明确落地，且连续三帧位置仍稳定，再交给拾取。
 * @param {ReadSupport} read @param {Observations} observations @param {LandingContext} context @param {string} item */
export function createGatherLanding(read,observations,context,item){
  /** @type {{row:Entity,since:number}|null} */let stable=null;
  /** @param {DropSource} source @param {readonly Entity[]|undefined} entities @param {Point|null} feet */
  return (source,entities,feet)=>{
    const now=context.clock.nowMonoMs();
    const row=entities?.find(e=>e.entityId===source.id&&e.incarnation===source.incarnation);
    const p=row?.targetPosition;
    if(!row||!p||!feet||row.type.name!=='minecraft:item'||row.onGround!==true||
       !(Math.hypot(feet.x-p.x,feet.y-p.y,feet.z-p.z)<=pickupRadius)||!supportedDrop(row,read)){
      stable=null;return null;
    }
    const last=stable?.row.targetPosition;
    if(!stable||!last||stable.row.entityId!==source.id||stable.row.incarnation!==source.incarnation||
       Math.hypot(last.x-p.x,last.y-p.y,last.z-p.z)>positionStep){
      stable={row,since:now};return null;
    }
    return now-stable.since>=walkingPolicy.frameMs*3?visibleDrop(observations,context,item,source):null;
  };
}

/** @param {GatherPorts} ports */
export function createGatherControl(ports){
  /** @type {Watch|null} */let active=null;
  /** @param {Domain|null} domain @param {Event} [event] */
  function observe(domain,event){
    const w=active;
    if(!w?.drop||w.invalid||!domain||w.domain!==domain)return;
    try{
      if(event&&event.sequence!==domain.worldPort.receiveSequence()){w.invalid=true;return;}
      w.drop.observe(ports.snapshot(),domain.entityPort.readSnapshot(w.context).value,event,w.returningTool);
    }catch{w.invalid=true;}
  }
  /** @param {Domain|null} domain @param {number} id @param {number} sequence */
  function spawn(domain,id,sequence){
    const w=active;
    if(!w?.drop||w.invalid||!domain||w.domain!==domain)return;
    try{
      if(sequence!==domain.worldPort.receiveSequence()){w.invalid=true;return;}
      w.drop.spawn(id,sequence,domain.entityPort.readSnapshot(w.context).value);
    }catch{w.invalid=true;}
  }
  /** @param {Domain|null} domain @param {readonly import('../contracts/world-state.js').WorldBlockChange[]} changes */
  function observeBlocks(domain,changes){
    const w=active;
    if(!w||w.domain!==domain||w.drop)return;
    for(const {position,stateId} of changes)
      if(stateId!==w.stateId&&keyFor(position)===keyFor(w.target))w.changed=true;
  }
  /** @param {Domain|null} domain @param {number} x @param {number} z */
  function observeColumn(domain,x,z){
    const w=active;
    if(w&&w.domain===domain&&Math.floor(w.target.x/16)===x&&Math.floor(w.target.z/16)===z)w.changed=true;
  }

  /** @param {Request} input */
  function prepare(input){
    const domain=ports.getDomain();
    /** @type {Stack|null} */let sample=null;
    /** @type {Stack|null} */let tool=null;
    if(domain&&(input.likeSlot!==undefined||input.toolSlot!==undefined)){
      try{
        const state=ports.snapshot();
        if(pickupInventoryReady(state)){
          if(input.likeSlot!==undefined)sample=inventoryStackState(state.slots[input.likeSlot]).stack;
          if(input.toolSlot!==undefined)tool=inventoryStackState(state.slots[input.toolSlot]).stack;
        }
      }catch{sample=null;tool=null;}
    }
    /** @param {Context} context @param {Observations} observations */
    return (context,observations)=>run(input,context,observations,domain,sample,tool);
  }

  /** @param {Request} input @param {Context} context @param {Observations} observations
   * @param {Domain|null} original @param {Stack|null} sample @param {Stack|null} tool */
  async function run(input,context,observations,original,sample,tool){
    if(input.strictQuantity)return gatherResult(input,'strict');
    const {clock,signal,deadlineMonoMs,authorizationScope}=context;
    const domain=ports.getDomain();
    if(!domain||active||domain!==original||!['observe','dig'].every(p=>authorizationScope.permissions.includes(p)))
      return gatherResult(input,'unavailable');
    let confirmedCount=0,storedCount=0,sentToServer=false;
    /** @type {number|null} */let finalCount=null;
    /** @type {Watch|null} */let step=null;
    /** @type {()=>boolean} */let stockCurrent=()=>true;
    const timely=()=>!signal.aborted&&clock.nowMonoMs()<deadlineMonoMs;
    const pause=()=>clock.waitUntil(Math.min(deadlineMonoMs,clock.nowMonoMs()+walkingPolicy.frameMs),signal);
    /** @param {Reason|null} reason @param {boolean} [unknown] */
    const finish=(reason,unknown=false)=>{
      const receipt=step?.drop?.status();
      let measured=false;
      try{measured=stockCurrent();}catch{measured=false;}
      const doubtful=unknown||!measured||step?.invalid||step?.changed&&!!step.drop||receipt?.invalid||receipt?.pending;
      const issue=doubtful?reason==='restore'?'restore':'unconfirmed':reason;
      return gatherResult(input,issue,{confirmedCount,storedCount:doubtful?null:storedCount,
        finalCount:doubtful?null:finalCount,sentToServer},!!doubtful);
    };
    let moving=false,digging=false;
    try{
      const actor=domain.playerPort.snapshot(),feet=gatherFeet(domain),before=ports.snapshot(),bound=domain;
      if(!feet||!pickupInventoryReady(before)||actor.scope.sessionRef!==context.sessionRef||
        actor.scope.epoch!==context.epoch||actor.scope.dimensionEpoch!==context.dimensionEpoch)return finish('unavailable');
      const readStock=()=>gatherStock(ports.snapshot(),input.item,sample);
      const valid=()=>{
        if(!timely()||bound!==ports.getDomain()||!ports.valid(context))return false;
        const player=bound.playerPort.snapshot();
        return player.scope===actor.scope&&player.abilities.gamemode===0&&player.coverage.player&&!player.deathObserved&&
          !player.metadataFlags.living.usingItemRequested&&player.position.replyCompleted&&
          player.position.lastCorrection===actor.position.lastCorrection&&bound.entityPort.passenger()?.ride===null&&
          pickupInventoryReady(ports.snapshot(),before);
      };
      if(!valid())return finish(timely()?'unavailable':'stopped');
      const sampleValid=()=>input.likeSlot===undefined||sample?.id===input.item&&
        sameInventoryItem(sample,inventoryStackState(ports.snapshot().slots[input.likeSlot]).stack);
      if(!sampleValid())return finish('components');
      finalCount=readStock();
      stockCurrent=()=>ports.getDomain()===bound&&bound.playerPort.snapshot().scope===actor.scope&&
        pickupInventoryReady(ports.snapshot(),before)&&readStock()===finalCount;
      const achieved=()=>input.unit==='gain'?storedCount>=input.count:finalCount!==null&&finalCount>=input.count;
      if(achieved())return finish(null);
      const names=input.blocks.filter(name=>ordinaryDrop(name)===input.item);
      if(!names.length)return finish('source');
      const drop=defaultPlayerStack(input.item);
      if(!drop||sample&&!sameInventoryItem(drop,sample))return finish('components');
      const center=input.center??{x:Math.floor(feet.x),y:Math.floor(feet.y),z:Math.floor(feet.z)};
      const area={...center,radius:input.radius,shape:/** @type {const} */('sphere'),names,limit:16};
      const visited=new Set();
      while(valid()){
        if(confirmedCount>=input.maxBlocks)return finish('limit');
        if(!sampleValid())return finish('components');
        if(input.toolSlot!==undefined&&(!tool||!sameInventoryItem(tool,inventoryStackState(ports.snapshot().slots[input.toolSlot]).stack)))
          return finish('equipment');
        if(readStock()!==finalCount)return finish('unconfirmed',true);
        if(pickupCapacity(ports.snapshot(),drop)<1)return finish('space');
        const choice=chooseGatherTarget(ports,bound,input,context,area,visited,valid);
        if(typeof choice==='string')return finish(timely()?choice:'stopped');
        const {target,stateId,block}=choice;
        visited.add(keyFor(target));
        /** @type {Watch} */
        const watch={domain:bound,context,target,stateId,changed:false,drop:null,invalid:false,returningTool:[]};
        active=step=watch;
        const current=()=>valid()&&!watch.changed&&bound.worldPort.readBlock(target,context).value?.stateId===stateId&&
          canRemove(bound,target,context)&&readStock()===finalCount&&sampleValid()&&pickupCapacity(ports.snapshot(),drop)>0;
        const supplied=()=>{
          const {slot,stack}=choice.tool,selection=ports.selection();
          return current()&&selection.source!=='uncertain'&&sameInventoryStackState(
            inventoryStackState(ports.snapshot().slots[slot]),{stack,count:stack?.count??0});
        };
        if(!supplied())return finish('changed');
        moving=true;
        const walk=await approachGatherTarget(ports,bound,input,context,choice,supplied);
        moving=false;sentToServer||=walk.sent;
        if(walk.unknown)return finish('unconfirmed',true);
        if(!supplied())return finish(timely()?'changed':'stopped');
        if(!walk.arrived)return finish('unreachable');
        const guard={current,
          /** @param {number} floor */
          begin(floor){
            if(active!==watch||watch.drop||!current()||floor!==bound.worldPort.receiveSequence())return false;
            const network=bound.entityPort.readSnapshot(context).value;
            if(!network)return false;
            const main=ports.selection().selected;
            if(main===null)return false;
            watch.drop=trackGatherDrop(ports.snapshot(),floor,network,target,drop,36+main);
            return !watch.drop.status().invalid;
          }
        };
        digging=true;
        const worked=await digForGather({...ports,
          async changeEquipment(...args){
            if(watch.drop){
              const [,request]=args,selected=ports.selection().selected,state=ports.snapshot();
              const slots=[selected===null?null:36+selected,request.from,request.to,request.equipmentSlot==='off'?45:null];
              watch.returningTool=slots.flatMap(slot=>{
                const stack=slot==null?null:inventoryStackState(state.slots[slot]).stack;
                return stack&&slot!=null?[{slot,stack}]:[];
              });
            }
            try{return await ports.changeEquipment(...args);}
            finally{watch.returningTool=[];observe(bound);}
          }
        },context,{...target,expectedState:block},guard,choice.tool,drop,valid,
          (index,state)=>!watch.changed&&!watch.invalid&&!!watch.drop?.credited(index,state));
        digging=false;sentToServer||=worked.sent;
        if(worked.removed)confirmedCount++;
        if(worked.unknown||!worked.removed)return finish(worked.reason??'changed',worked.unknown);
        const ledger=watch.drop;
        if(!ledger)return finish('unconfirmed',true);
        if(input.toolSlot!==undefined)tool=inventoryStackState(ports.snapshot().slots[input.toolSlot]).stack;
        const end=Math.min(deadlineMonoMs,clock.nowMonoMs()+1500);
        let attempted=false;
        const landing=createGatherLanding(p=>bound.worldPort.readBlock(p,context).value?.rule??null,observations,context,input.item);
        while(valid()){
          observe(bound);
          const status=ledger.status();
          if(watch.changed||watch.invalid||status.invalid)return finish('unconfirmed',true);
          if(status.storedCount===1)break;
          if(!status.pending&&status.source&&!attempted){
            const entityRef=landing(status.source,bound.entityPort.readSnapshot(context).value?.entities,gatherFeet(bound));
            if(entityRef){
              const collect=ports.pickup({unit:'items',item:input.item,count:1,radius:pickupRadius,entityRef,fixedPosition:input.fixedPosition});
              attempted=moving=true;
              const picked=await collect(context,observations,()=>active===watch&&!watch.changed&&!watch.invalid&&
                !ledger.status().invalid&&(!input.fixedPosition||clock.nowMonoMs()<end));
              moving=false;
              const data=/** @type {import('../contracts/pickup.js').PickupData} */(picked.data);
              sentToServer||=data.sentToServer;
              if(picked.outcome==='unknown')return finish('unconfirmed',true);
              continue;
            }
          }
          if(clock.nowMonoMs()>=end)return finish(status.source?'uncollected':'missing');
          await pause();
        }
        const received=ledger.status();
        if(watch.changed||watch.invalid||received.invalid||received.pending)return finish('unconfirmed',true);
        if(received.storedCount!==1)return finish(timely()?'changed':'stopped');
        const after=readStock();
        if(after!==finalCount+1)return finish('unconfirmed',true);
        storedCount++;finalCount=after;
        active=step=null;
        if(achieved())return finish(null);
        if(walk.sent||attempted)while(valid()&&!ports.readyForNextLeg())await pause();
      }
      return finish(timely()?'changed':'stopped');
    }catch{
      return finish(timely()?'unavailable':'stopped',moving||digging||!!step?.drop);
    }finally{active=null;}
  }
  return Object.freeze({prepare,observe,spawn,observeBlocks,observeColumn});
}
