import { itemUnit, noPickup, pickupAmount, pickupResult } from '../contracts/pickup.js';
import { inventoryStackState, sameInventoryItem } from '../inventory/inventoryItem.js';
import { createItemPickup, droppedItem, pickupCapacity, pickupInventoryReady } from '../inventory/pickup.js';
import { createExperiencePickup } from '../inventory/experiencePickup.js';
import { walkingPolicy } from './walkingControl.js';

/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').Position} Position */
/** @typedef {import('../contracts/pickup.js').PickupRequest} Request */
/** @typedef {import('../contracts/pickup.js').PickupObservations} Observations */
/** @typedef {import('../contracts/pickup.js').PickupEvent} Event */
/** @typedef {import('../contracts/pickup.js').PickupReason} Reason */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../contracts/entity-network.js').EntityNetworkRecord} Entity */
/** @typedef {import('./blockInteractionTransport.js').Domain} Domain */
/** @typedef {Readonly<{ref:string,id:number,incarnation:number,stack:Stack|null}>} Source */
/** @typedef {{getDomain:()=>Domain|null,valid:(context:Context)=>boolean,snapshot:()=>Snapshot,readyForNextLeg:()=>boolean,
 * reach:ReturnType<typeof import('./walkingControl.js').createWalkingControl>['reach']}} Ports */

/** @param {Position} a @param {Position} b */
const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);
/** @param {Position} a @param {Position} b */
const near=(a,b)=>Math.abs(a.y-b.y)<=0.75&&Math.hypot(a.x-b.x,a.z-b.z)<=0.8;

/** @param {Domain} domain */
function location(domain){
  const {x,y,z}=domain.playerPort.snapshot().position.position;
  return x===null||y===null||z===null||![x,y,z].every(Number.isFinite)?null:{x,y,z};
}

/** 选取范围固定在操作开始时的脚位。仅保留当次可见的原实例，后续不跟随同号重生实体。
 * @param {Request} input @param {Observations} observations @param {Context} context @param {Domain} domain
 * @param {Position} origin @param {Stack|null} example @returns {Map<number,Source>|Reason} */
function choose(input,observations,context,domain,origin,example){
  const {signal}=context,items=itemUnit(input.unit),category=items?'item':'experience';
  const refs=new Set();
  if(input.entityRef)refs.add(input.entityRef);
  else{
    let cursor;
    const visited=new Set();
    do{
      if(signal.aborted||context.clock.nowMonoMs()>=context.deadlineMonoMs)return 'stopped';
      const page=observations.list({shape:'sphere',radius:input.radius,category,limit:16,...cursor?{cursor}:{}},signal,'feet');
      if(!page.center||distance(page.center,origin)>0||!page.coverage.complete&&
         (!page.nextCursor||!page.coverage.truncated||page.coverage.reasons.some(r=>r!=='truncated')))return 'incomplete';
      for(const row of page.entities)if(row.category===category&&(!input.item||input.item===row.item))refs.add(row.entityRef);
      cursor=page.nextCursor;
      if(refs.size>64||cursor&&visited.has(cursor))return 'incomplete';
      if(cursor)visited.add(cursor);
    }while(cursor);
  }
  const network=domain.entityPort.readSnapshot(context).value;
  if(!network)return 'unavailable';
  const targets=new Map();
  for(const ref of refs){
    if(signal.aborted||context.clock.nowMonoMs()>=context.deadlineMonoMs)return 'stopped';
    const seen=observations.resolve(ref,signal);
    if(!seen||seen.entityRef!==ref)return 'changed';
    const row=network.entities.find(e=>e.entityId===seen.id&&e.incarnation===seen.incarnation&&e.type.name===seen.species);
    if(!row||distance(origin,row.targetPosition)>input.radius)return 'changed';
    const stack=items?droppedItem(row):null;
    if(items?(!stack||input.item&&input.item!==stack.id||example&&!sameInventoryItem(example,stack)):
      row.type.name!=='minecraft:experience_orb'||!row.experience||row.experience<1)continue;
    targets.set(row.entityId,Object.freeze({ref,id:row.entityId,incarnation:row.incarnation,stack}));
  }
  return targets.size?targets:items?'missing':'noOrbs';
}

/** @param {Ports} ports */
export function createPickupControl(ports){
  /** @type {((domain:Domain|null,event?:Event)=>void)|null} */let watch=null;
  /** @param {Domain|null} domain @param {Event} [event] */
  function observe(domain,event){watch?.(domain,event);}

  /** 精确组件条件在接纳时绑定，排队期间不改用新样本。
   * @param {Request} input @param {Stack} [expected] */
  function prepare(input,expected){
    const slot=input.likeSlot;
    /** @type {Stack|null} */let sample=expected??null;
    if(slot!==undefined){
      try{
        const state=ports.snapshot();
        if(pickupInventoryReady(state))sample=inventoryStackState(state.slots[slot]).stack;
      }catch{sample=null;}
    }
    /** @param {Context} context @param {Observations} observations @param {()=>boolean} [allowed] */
    return (context,observations,allowed)=>pickup(input,context,observations,sample,allowed);
  }

  /** @param {Request} input @param {Context} context @param {Observations} observations @param {Stack|null} sample @param {()=>boolean} [allowed]
   * @returns {Promise<import('../contracts/action-result.js').ActionResult>} */
  async function pickup(input,context,observations,sample,allowed=()=>true){
    if(input.strictQuantity)return pickupResult(input,'strict');
    const domain=ports.getDomain();
    if(!domain||watch||!context.authorizationScope.permissions.includes('observe'))return pickupResult(input,'unavailable');
    const {clock,signal,deadlineMonoMs}=context,items=itemUnit(input.unit);
    const timely=()=>!signal.aborted&&clock.nowMonoMs()<deadlineMonoMs&&ports.valid(context)&&allowed();
    /** @type {import('../contracts/pickup.js').PickupFacts} */let facts=noPickup;
    let sent=false,moving=false,pending=false,conflict=false,changes=0,pendingSince=0;
    /** @param {Reason|null} reason @param {boolean} [uncertain] */
    const finish=(reason,uncertain=false)=>{
      // 最后一次确定的回包可能早于下一帧的取消。撤销不擦除已经达标的事实。
      const amount=pickupAmount(input.unit,facts);
      const result=conflict||pending?'unconfirmed':!uncertain&&amount!==null&&amount>=input.count?null:reason;
      return pickupResult(input,result,conflict?{...facts,storedCount:null}:facts,sent,uncertain||pending||conflict);
    };
    try{
      if(!timely())return finish('stopped');
      const actor=domain.playerPort.snapshot(),origin=location(domain),before=ports.snapshot();
      if(!origin||actor.scope.epoch!==context.epoch||actor.scope.sessionRef!==context.sessionRef||
        actor.scope.dimensionEpoch!==context.dimensionEpoch||actor.abilities.gamemode!==0||actor.deathObserved||
        !actor.coverage.player||!actor.position.replyCompleted)return finish('unavailable');
      if(!pickupInventoryReady(before)||domain.entityPort.passenger()?.ride)return finish('busy');
      const example=input.likeSlot===undefined?null:inventoryStackState(before.slots[input.likeSlot]).stack;
      if(input.likeSlot!==undefined&&(!example||!sameInventoryItem(example,sample)||input.item&&example.id!==input.item))return finish('components');
      const targets=choose(input,observations,context,domain,origin,example??sample);
      if(typeof targets==='string')return finish(targets);
      const floor=domain.worldPort.receiveSequence();
      if(!Number.isSafeInteger(floor)||floor<before.lastSequence)return finish('changed');
      const stacks=items?createItemPickup(before,floor,targets):null;
      const xp=items?null:createExperiencePickup(before,domain.readExperience().value,domain.inventoryPort.selection.read().selected,floor,input.unit,
        domain.inventoryPort.repairWithXpEffects);
      const bound=domain;
      /** @returns {boolean} */
      function current(){
        if(!timely()||ports.getDomain()!==bound)return false;
        const player=bound.playerPort.snapshot();
        return player.scope===actor.scope&&player.coverage.player&&!player.deathObserved&&
          player.abilities.gamemode===0&&player.position.replyCompleted&&
          player.position.lastCorrection===actor.position.lastCorrection&&bound.entityPort.passenger()?.ride===null;
      }
      /** @param {Domain|null} source @param {Event} [event] */
      const update=(source,event)=>{
        if(source!==bound||conflict)return;
        try{
          if(!current())return;
          if(event){
            if(event.sequence<=floor||event.sequence!==bound.worldPort.receiveSequence())return;
            const row=bound.entityPort.readSnapshot(context).value?.entities.find(e=>e.entityId===event.entityId);
            if(!row){conflict=true;return;}
            if(items?row.type.name!=='minecraft:item':row.type.name!=='minecraft:experience_orb')return;
            const candidate=targets.get(row.entityId);
            const selected=!!candidate&&row.incarnation===candidate.incarnation&&
              distance(row.targetPosition,origin)<=input.radius&&(!items||sameInventoryItem(candidate.stack,droppedItem(row)));
            if(stacks)stacks.collect(event,row,selected);
            else xp?.collect(event,row,selected);
            changes++;
          }
          const inventory=ports.snapshot();
          const experience=xp?bound.readExperience():null;
          const reading=stacks?stacks.read(inventory,bound.entityPort.readSnapshot(context).value):experience?
            xp?.read(inventory,experience.value,bound.inventoryPort.selection.read().selected,experience.sequence):null;
          if(!reading){conflict=true;return;}
          if(reading.pending&&!pending)pendingSince=clock.nowMonoMs();
          ({facts,pending,conflict}=reading);
        }catch{conflict=true;}
      };
      watch=update;
      let lastChange=-1,since=clock.nowMonoMs();
      const missed=new Set();
      const delay=()=>clock.waitUntil(Math.min(deadlineMonoMs,clock.nowMonoMs()+walkingPolicy.frameMs),signal);
      while(current()){
        update(bound);
        if(conflict)return finish('unconfirmed');
        if(changes!==lastChange){lastChange=changes;since=clock.nowMonoMs();}
        if(pending){
          if(clock.nowMonoMs()-pendingSince>=1000)return finish('unconfirmed');
          await delay();continue;
        }
        // 吸收与背包、经验同步分包到达。停下后再读一帧，计入同时拾取的额外所得。
        if(changes&&clock.nowMonoMs()-since<walkingPolicy.frameMs){await delay();continue;}
        const amount=pickupAmount(input.unit,facts);
        if(amount!==null&&amount>=input.count)return finish(null);
        const here=location(bound),network=bound.entityPort.readSnapshot(context).value;
        if(!here||!network)return finish('changed');
        const inventory=ports.snapshot();
        /** @type {{candidate:Source,point:Position,gap:number}|null} */let chosen=null;
        let noSpace=false;
        for(const candidate of targets.values()){
          if(missed.has(candidate.id))continue;
          const row=network.entities.find(e=>e.entityId===candidate.id&&e.incarnation===candidate.incarnation);
          if(!row||distance(origin,row.targetPosition)>input.radius)continue;
          if(candidate.stack){
            if(!sameInventoryItem(candidate.stack,droppedItem(row)))continue;
            if(pickupCapacity(inventory,candidate.stack)<1){noSpace=true;continue;}
          }
          const gap=distance(here,row.targetPosition);
          if(!chosen||gap<chosen.gap)chosen={candidate,point:row.targetPosition,gap};
        }
        if(!chosen)return finish(noSpace?'space':missed.size?'unreachable':facts.confirmedCount?'exhausted':'changed');
        const {candidate,point}=chosen,revision=changes;
        let invalidated=false;
        const visible=()=>{
          if(invalidated)return false;
          const seen=observations.read(candidate.ref,signal);
          const row=bound.entityPort.readSnapshot(context).value?.entities.find(e=>e.entityId===candidate.id);
          const state=ports.snapshot();
          invalidated=!row||row.incarnation!==candidate.incarnation||!pickupInventoryReady(state,before)||
            seen.status!=='observed'||seen.entity?.entityRef!==candidate.ref||
            distance(row.targetPosition,origin)>input.radius||distance(point,row.targetPosition)>=0.5||
            distance(seen.entity.position,row.targetPosition)>=0.5||
            (candidate.stack?!sameInventoryItem(candidate.stack,droppedItem(row))||pickupCapacity(state,candidate.stack)<1:
              row.type.name!=='minecraft:experience_orb');
          return !invalidated;
        };
        if(!visible()){missed.add(candidate.id);continue;}
        if(near(here,point)||input.fixedPosition){
          if(input.fixedPosition&&items&&Math.hypot(here.x-point.x,here.z-point.z)>1.5)return finish('unreachable');
          await delay();continue;
        }
        if(!context.authorizationScope.permissions.includes('motion'))return finish('unreachable');
        if(sent&&!ports.readyForNextLeg()){await delay();continue;}
        moving=true;
        const step=await ports.reach({...point,y:Math.round(point.y*2)/2},context,{
          range:1.5,accept:p=>near(p,point),
          current:()=>current()&&!pending&&!conflict&&changes===revision&&visible()
        });
        moving=false;
        const data=/** @type {import('../contracts/rest.js').Approach} */(step.data);
        sent||=data.sentToServer;
        if(step.outcome==='unknown')return finish('motion',true);
        if(pending)continue;
        if(changes===revision&&invalidated)return finish('changed');
        if(changes===revision&&step.outcome!=='achieved')missed.add(candidate.id);
        if(current())await delay();
      }
      return finish(timely()?'changed':'stopped');
    }catch{return finish(moving?'motion':signal.aborted?'stopped':'unavailable',moving);}
    finally{watch=null;}
  }
  return Object.freeze({prepare,observe});
}
