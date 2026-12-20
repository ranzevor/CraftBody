import { createActionResult } from '../contracts/action-result.js';
import { buildKey,buildResult } from '../contracts/build.js';
import { formatBlockState,matchesBlockState,parseBlockState } from '../contracts/block-work.js';
import { inventoryStackState } from '../inventory/inventoryItem.js';
import { pickupInventoryReady } from '../inventory/pickup.js';
import { chooseTreatmentItem } from '../inventory/treatmentItem.js';
import { surveyBuild,trackBuildSite } from '../rules/buildSite.js';
import { approachBuild,buildOrder } from './buildApproach.js';
import { gatherFeet } from './gatherTarget.js';
import { withTreatmentHand } from './treatmentHand.js';
import { walkingPolicy } from './walkingControl.js';

/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/build.js').BuildCell} Cell */
/** @typedef {import('../contracts/build.js').Point} Point */
/** @typedef {import('../contracts/build.js').BuildRequest} Request */
/** @typedef {import('../contracts/build.js').BuildReason} Reason */
/** @typedef {import('./blockInteractionTransport.js').Domain} Domain */
/** @typedef {import('../contracts/inventory-transaction.js').HandPreparationPorts &
 * Pick<import('./gatherControl.js').GatherPorts,'trig'|'valid'|'getDomain'|'reach'> & {
 * place:ReturnType<typeof import('./blockWorkControl.js').createBlockWorkControl>['place']}} BuildPorts */
/** @typedef {{domain:Domain,site:ReturnType<typeof trackBuildSite>}} Active */

/** 栅栏目标、扣料和相邻栅栏的连接更新可能分批到达。只等已放置的一格，不重复写出。
 * @param {Request} input @param {import('../rules/buildSite.js').Read} read @param {()=>boolean} current
 * @param {Context} context */
export async function waitForFenceLinks(input,read,current,{clock,signal,deadlineMonoMs}){
  let result=surveyBuild(input,read);
  while(input.kind==='fence'&&result.reason==='connection'&&current()&&!signal.aborted&&clock.nowMonoMs()<deadlineMonoMs){
    try{await clock.waitUntil(Math.min(deadlineMonoMs,clock.nowMonoMs()+walkingPolicy.frameMs),signal);}
    catch{break;}
    result=surveyBuild(input,read);
  }
  return result;
}

/** 每格只发一次放置。实际方块、原手减一及全包净减一均成立后，才把这一格计入本次施工。
 * @param {BuildPorts} ports */
export function createBuildControl(ports){
  /** @type {Active|null} */let active=null;
  /** @param {Domain|null} domain @param {Parameters<Active['site']['observe']>[0]} changes @param {number} sequence */
  function observeBlocks(domain,changes,sequence){
    const job=active;
    if(!job||job.domain!==domain||job.site.changed())return;
    try{job.site.observe(changes,sequence);}catch{job.site.invalidate();}
  }
  /** @param {Domain|null} domain @param {number} x @param {number} z */
  function observeColumn(domain,x,z){if(active&&active.domain===domain)active.site.column(x,z);}

  /** @param {Request} input @param {()=>boolean} [needsLight] */
  function prepare(input,needsLight){
    const domain=ports.getDomain();
    /** @param {Context} context */
    return context=>run(input,context,domain,needsLight);
  }
  /** @param {Request} input @param {Context} context @param {Domain|null} domain @param {()=>boolean} [needsLight] */
  async function run(input,context,domain,needsLight){
    if(!domain||domain!==ports.getDomain()||active||!['observe','place'].every(p=>context.authorizationScope.permissions.includes(p)))
      return buildResult(input,'unavailable');
    if(input.cells.some(cell=>cell.item==='minecraft:torch')&&(!needsLight||input.cells.length!==1))
      return buildResult(input,'unavailable');
    const {clock,deadlineMonoMs,signal}=context;
    const stopped=()=>signal.aborted||clock.nowMonoMs()>=deadlineMonoMs;
    /** @type {boolean|null} */let sentToServer=false;
    let placedCount=0,placing=false,moving=false;
    /** @type {number|null} */let consumedCount=0;
    /** @type {Active|null} */let task=null;
    /** @type {import('../rules/buildSite.js').Survey|null} */let survey=null;
    /** @type {Cell|null} */let target=null;
    /** @param {Reason|null} reason @param {boolean} [unknown] */
    function finish(reason,unknown=false){
      const confirmedCount=survey?.confirmedCount??0;
      const next=target&&survey?.missing.includes(target)?target:survey?survey.next:input.cells[0];
      return buildResult(input,reason,{confirmedCount,placedCount,consumedCount,sentToServer,next,unknown});
    }
    try{
      const actor=domain.playerPort.snapshot(),start=gatherFeet(domain),before=ports.snapshot(),bound=domain;
      if(!start||!pickupInventoryReady(before)||actor.scope.sessionRef!==context.sessionRef||actor.scope.epoch!==context.epoch||
        actor.scope.dimensionEpoch!==context.dimensionEpoch)return finish('unavailable');
      const available=()=>{
        if(stopped()||ports.getDomain()!==bound||!ports.valid(context))return false;
        const player=bound.playerPort.snapshot();
        return player.scope===actor.scope&&player.coverage.player&&player.abilities.gamemode===0&&
          player.abilities.client.mayBuild&&!player.abilities.client.instabuild&&!player.deathObserved&&
          player.position.replyCompleted&&player.position.lastCorrection===actor.position.lastCorrection&&
          !player.metadataFlags.living.usingItemRequested&&bound.entityPort.passenger()?.ride===null&&
          pickupInventoryReady(ports.snapshot(),before);
      };
      if(!available())return finish(stopped()?'stopped':'unavailable');
      /** @param {Point} p */
      const read=p=>bound.worldPort.readBlock(p,context).value?.rule??null;
      const site=trackBuildSite(input,read);
      task={domain,site};active=task;
      const current=()=>!site.changed()&&available();
      const placed=new Set();
      for(;;){
        if(!available())return finish(stopped()?'stopped':'changed');
        survey=surveyBuild(input,read);target=null;
        if(survey.reason)return finish(survey.reason);
        if(!site.intact()||!current())return finish('changed');
        if(!survey.missing.length)return finish(null);
        if(placedCount>=input.maxBlocks)return finish('budget');
        const stacks=ports.snapshot().slots.slice(9,46).map(slot=>inventoryStackState(slot).stack);
        const candidates=buildOrder(input,survey.missing,start)
          .filter(c=>chooseTreatmentItem('place',stacks,c.item)!==null);
        if(!candidates.length)return finish('missing');
        target=candidates[0];moving=true;
        const route=await approachBuild(ports,domain,context,input,candidates,needsLight?()=>current()&&needsLight():current);
        moving=false;target=route.failed??target;
        if(route.reason==='unknown')return finish('unknown',true);
        if(!current()||!site.intact())return finish(stopped()?'stopped':'changed');
        if(needsLight&&!needsLight())return finish('changed');
        if(!route.choice)return finish(route.reason??'unreachable');
        const {cell,face,support,stateId:supportState,jump}=route.choice,{item,position}=cell,key=buildKey(position);
        target=cell;
        const source=read(position);
        if(!source?.isAir||placed.has(key)||!site.support(support,supportState))return finish('changed');
        const stateId=source.stateId;
        let landingKnown=true;
        const same=()=>current()&&read(position)?.stateId===stateId&&read(support)?.stateId===supportState;
        const hand=await withTreatmentHand({operation:'place',item,hand:'main'},context,{
          ...ports,available,
          async execute(held){
            const valid=()=>same()&&held.current()&&placedCount<input.maxBlocks&&(!needsLight||needsLight());
            if(!valid()||!site.intact())return createActionResult('unmet',{sentToServer:false,consumedCount:0});
            placing=true;
            const receipt=await ports.place({...position,item,face,expectedState:source.name,
              desiredState:/** @type {string} */(formatBlockState(cell.state))},context,{
              current:valid,begin:floor=>valid()&&site.begin(cell,floor),
              ...(jump?{jump:(/** @type {boolean} */ known)=>{landingKnown=known;}}:{})
            });
            const data=/** @type {import('../contracts/block-work.js').BlockWorkResult&{placed:boolean}} */(receipt.data);
            if(data.sentToServer)sentToServer=true;
            const after=parseBlockState(data.afterBlock);
            const actual=read(position);
            const complete=receipt.outcome==='achieved'&&data.sentToServer&&data.placed&&data.beforeBlock===source.name&&
              after&&matchesBlockState(cell.state,after)&&actual&&matchesBlockState(cell.state,actual)&&data.consumedCount===1;
            if(complete){
              placed.add(key);placedCount++;consumedCount=placedCount;
            }else if(data.sentToServer||receipt.outcome==='unknown'||data.placed||data.consumedCount!==0){
              if(!data.sentToServer&&!sentToServer)sentToServer=null;
              consumedCount=null;
            }
            placing=false;
            return createActionResult(complete?'achieved':consumedCount===null?'unknown':'unmet',{
              sentToServer:data.sentToServer,hand:'main',consumedCount:complete?1:consumedCount===null?null:0,
              durabilityUsed:null,broken:null
            });
          }
        });
        if(input.kind==='fence'&&hand.action?.outcome==='achieved'&&placed.has(key)&&current())
          survey=await waitForFenceLinks(input,read,()=>current()&&site.intact(),context);
        site.end();
        if(placing){if(!sentToServer)sentToServer=null;consumedCount=null;return finish('unknown',true);}
        if(available())survey=surveyBuild(input,read);
        if(hand.action?.outcome==='unknown'||consumedCount===null)return finish('unknown',true);
        if(!landingKnown)return finish('cleanup',true);
        if(hand.handStatus==='unknown'||hand.handStatus==='changed')return finish('equipment',hand.handStatus==='unknown');
        if(!current()||!site.intact())return finish(stopped()?'stopped':'changed');
        if(hand.action?.outcome!=='achieved'||!placed.has(key))
          return finish(hand.reason==='item_unavailable'?'missing':hand.reason?'equipment':'unreachable');
      }
    }catch{
      if(placing){consumedCount=null;if(!sentToServer)sentToServer=null;}
      return finish(placing||moving?'unknown':stopped()?'stopped':'changed',placing||moving);
    }finally{if(task===active)active=null;}
  }
  return Object.freeze({prepare,observeBlocks,observeColumn});
}
