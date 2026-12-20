import { breedingResult } from '../contracts/breeding.js';
import { initialEntity } from '../contracts/entity-care.js';
import { eatingStopReason } from '../inventory/eating.js';
import { inventoryStackState } from '../inventory/inventoryItem.js';
import { chooseEntityItem } from '../inventory/entityHand.js';
import { defaultPlayerStack } from './defaultItemStack.js';
import { breedingPairCurrent, selectBreedingPair } from './breedingPair.js';

/** @typedef {import('../contracts/entity-care.js').EntityRequest} Request */
/** @typedef {import('../contracts/entity-care.js').EntityData} Data */
/** @typedef {import('../contracts/mount.js').MountTarget} Target */
/** @typedef {import('../contracts/mount.js').MountObservations} Observations */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/entity-network.js').EntityNetworkRecord} Entity */
/** @typedef {import('../contracts/entity-network.js').EntityNetworkSnapshot} Network */
/** @typedef {import('./blockInteractionTransport.js').Domain} Domain */
/** @typedef {(input:Request)=>Promise<import('../contracts/action-result.js').ActionResult>} Feed */
/** @typedef {{first:Target,second:Target,context:Context,domain:Domain,original:ReadonlySet<number>,step:number,
 * floor:number,fedAt:number,bredAt:number,candidate:Entity|null,invalid:boolean}} Pair */

/** @param {Entity} a @param {Entity} b */
function distance(a,b){
  const p=a.targetPosition,q=b.targetPosition;
  return Math.hypot(p.x-q.x,p.y-q.y,p.z-q.z);
}

/** @param {Pick<import('./entityCareControl.js').Ports,'getDomain'|'snapshot'|'selection'|'valid'>} ports */
export function createBreedingControl(ports){
  /** @type {Pair|null} */let active=null;
  /** @param {Pair} pair */
  function read(pair){
    if(active!==pair||ports.getDomain()!==pair.domain||pair.invalid||eatingStopReason(pair.context))return null;
    return pair.domain.entityPort.readSnapshot(pair.context).value;
  }
  /** @param {Pair} pair @param {Network} network */
  function parents(pair,network){
    const a=network.entities.find(row=>row.entityId===pair.first.id&&row.incarnation===pair.first.incarnation);
    const b=network.entities.find(row=>row.entityId===pair.second.id&&row.incarnation===pair.second.incarnation);
    return a&&b?{a,b}:null;
  }
  /** 只允许两次原目标写入。走近、选装或等待提交时出现另一只可繁殖成体也会中止。
   * @param {Context} context @param {Target} target */
  function allowed(context,target){
    const pair=active;
    if(!pair||context!==pair.context)return false;
    const expected=pair.step===0?pair.first:pair.second;
    const world=read(pair);
    if(!world||expected.id!==target.id||expected.incarnation!==target.incarnation||expected.entityRef!==target.entityRef||
      !breedingPairCurrent(pair.first,pair.second,world))pair.invalid=true;
    return !pair.invalid;
  }
  /** @param {Context} context @param {number} floor */
  function entered(context,floor){
    if(active?.context===context)active.floor=floor;
  }
  /** @param {Domain|null} domain @param {number} id @param {number} status @param {number} sequence */
  function event(domain,id,status,sequence){
    const pair=active;
    if(!pair||pair.domain!==domain||status!==18||pair.floor<0||sequence<=pair.floor||
       id!==pair.first.id&&id!==pair.second.id)return;
    if(pair.step<1)return;
    if(!pair.fedAt&&id===pair.second.id)pair.fedAt=sequence;
    else if(pair.fedAt&&sequence>pair.fedAt&&!pair.bredAt)pair.bredAt=sequence;
  }
  /** @param {Domain|null} domain @param {number} id @param {number} sequence */
  function spawn(domain,id,sequence){
    const pair=active;
    if(!pair||domain!==pair.domain||pair.invalid)return;
    try{
      const network=read(pair);
      const row=network?.entities.find(e=>e.entityId===id);
      if(!network||!row)return;
      if(row.type.name!==pair.first.species)return;
      const both=parents(pair,network);
      if(!both){pair.invalid=true;return;}
      const gap=Math.min(distance(both.a,row),distance(both.b,row));
      if(gap>8)return;
      if(!pair.fedAt||sequence<=pair.fedAt||row.lastSequence!==sequence||pair.original.has(id)||pair.candidate||
        distance(both.a,both.b)>3.5||gap>1){pair.invalid=true;return;}
      pair.candidate=row;
    }catch{pair.invalid=true;}
  }
  /** @param {Domain|null} domain @param {readonly number[]} ids */
  function remove(domain,ids){
    const pair=active;
    if(pair&&pair.domain===domain&&(ids.includes(pair.first.id)||ids.includes(pair.second.id)||
        pair.candidate&&ids.includes(pair.candidate.entityId)))pair.invalid=true;
  }
  /** @param {Pair} pair */
  function born(pair){
    const network=read(pair),candidate=pair.candidate;
    if(!network||!parents(pair,network))return false;
    if(!candidate||!pair.bredAt)return false;
    const child=network.entities.find(e=>e.entityId===candidate.entityId&&e.incarnation===candidate.incarnation);
    if(!child||child.type.name!==pair.first.species)return false;
    const young=child.metadata.find(e=>e.key===16);
    if(!young)return false;
    if(young.type!=='boolean'||young.value!==true||young.sequence<=candidate.lastSequence||
      !breedingPairCurrent(pair.first,pair.second,network)){pair.invalid=true;return false;}
    return true;
  }
  /** @param {Request} input */
  function supply(input){
    const state=ports.snapshot(),selection=ports.selection(),item='minecraft:wheat',prototype=defaultPlayerStack(item);
    if(input.currentHand||input.from!==undefined){
      const one=chooseEntityItem({...input,item},state,selection,prototype);
      return one.ok&&one.choice.stack.count>=2;
    }
    let count=0;
    for(let from=9;from<=45;from++){
      if(inventoryStackState(state.slots[from]).stack?.id!==item)continue;
      const next=chooseEntityItem({...input,item,from},state,selection,prototype);
      if(next.ok)count+=next.choice.stack.count;
      if(count>=2)return true;
    }
    return false;
  }
  /** @param {Data} total @param {Data} part */
  function add(total,part){
    if(part.approach)total.approach=part.approach;
    if(part.hand)total.hand=part.hand;
    if(part.handStatus!=='unchanged')total.handStatus=part.handStatus;
    if(!total.sentToServer)total.sentToServer=part.sentToServer;
    if(total.consumedCount!==null)total.consumedCount=part.consumedCount===null?null:total.consumedCount+part.consumedCount;
    total.confirmedCount+=part.confirmedCount;
  }
  /** @param {Request} input @param {Context} context @param {Observations} observations @param {Feed} feed */
  async function run(input,context,observations,feed){
    const data=initialEntity(input),domain=ports.getDomain();
    /** @param {string|null} cause */
    const finish=cause=>breedingResult(data,cause);
    if(!domain||active||!ports.valid(context))return finish('unavailable');
    try{
      const selected=selectBreedingPair(input,context,observations,domain);
      if(!selected.ok)return finish(selected.reason);
      const {first,second}=selected;
      data.entityRef=first.entityRef;
      if(!supply(input))return finish('itemNotFound');
      const network=domain.entityPort.readSnapshot(context).value;
      if(!network||!breedingPairCurrent(first,second,network))return finish('changed');
      /** @type {Pair} */
      const pair={context,domain,first,second,step:0,floor:-1,fedAt:0,bredAt:0,candidate:null,invalid:false,
        original:new Set(network.entities.map(e=>e.entityId))};
      active=pair;
      for(const parent of [first,second]){
        if(!allowed(context,parent))return finish(eatingStopReason(context)?'stopped':'changed');
        const result=await feed({...input,entityRef:parent.entityRef,nearest:undefined});
        const part=/** @type {Data} */(result.data);
        add(data,part);
        if(parent===second&&part.sentToServer!==false)data.changed=null;
        if(result.outcome!=='achieved'){
          if(data.confirmedCount===2&&born(pair))data.changed=true;
          if(result.outcome==='unknown')return finish(part.reason==='restoreFailed'?'restoreFailed':'unconfirmed');
          return finish(part.reason??'stopped');
        }
        pair.step++;
        if(pair.step===1)pair.floor=-1;
      }
      while(!pair.invalid&&!eatingStopReason(context)){
        if(born(pair)){data.changed=true;return finish(null);}
        await context.clock.waitUntil(Math.min(context.deadlineMonoMs,context.clock.nowMonoMs()+50),context.signal);
      }
      return finish('waiting');
    }catch{return finish(data.confirmedCount===2?'waiting':data.sentToServer?'unconfirmed':'unavailable');}
    finally{active=null;}
  }
  return Object.freeze({run,allowed,entered,event,spawn,remove});
}
