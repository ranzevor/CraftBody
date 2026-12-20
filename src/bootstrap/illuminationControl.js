import { buildKey } from '../contracts/build.js';
import { illuminationResult,inBuildBounds,torch,unmeasured } from '../contracts/illumination.js';
import { pickBlockTarget } from './blockInteractionTransport.js';
import { surveyBuild } from '../rules/buildSite.js';
import { surveyIllumination } from '../perception/illuminationSurvey.js';
import { pickupInventoryReady } from '../inventory/pickup.js';
import { craftTorches,hasTorches,madeTorches } from './torchSupply.js';
import { surfaceMaterial } from './regionObservation.js';
import { walkingPolicy } from './walkingControl.js';

/** @typedef {import('../contracts/build.js').Point} Point */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/illumination.js').IlluminationRequest} Request */
/** @typedef {import('../contracts/illumination.js').IlluminationReason} Reason */
/** @typedef {import('../contracts/illumination.js').LightWork} LightWork */
/** @typedef {import('./blockInteractionTransport.js').Domain} Domain */
/** @typedef {Parameters<typeof import('./regionObservation.js').createLightingObservation>[0]} Terrain */
/** @typedef {Pick<import('./foodSupply.js').Ports,'getDomain'|'snapshot'|'valid'|'workbench'> & {
 * terrain:Terrain,trig:import('../world/blockInteractionRay.js').Trig,build:ReturnType<typeof import('./buildControl.js').createBuildControl>['prepare']}} Ports */

/** @param {Domain} domain @param {Point} center @param {Request} input @param {Context} context */
function covers(domain,center,input,context){
  const dim=domain.worldPort.readDimension(context).value,border=domain.worldPort.readBorder(context).value?.bounds;
  const {radius,verticalRadius}=input;
  return dim&&border&&inBuildBounds(center,radius,verticalRadius)&&
    center.y-verticalRadius-1>=dim.minY&&center.y+verticalRadius+1<dim.minY+dim.worldHeight&&
    center.x-radius>=border.minX&&center.x+radius+1<=border.maxX&&
    center.z-radius>=border.minZ&&center.z+radius+1<=border.maxZ;
}

/** 朝向和站位在施工中可以变化。选定的范围仍按原区块、照明和地形修订复查。
 * @param {Domain} domain @param {Point} center @param {number} radius @param {Context} context */
function retainArea(domain,center,radius,context){
  /** @type {{x:number,z:number,version:number|null}[]} */const columns=[];
  for(let x=Math.floor((center.x-radius)/16);x<=Math.floor((center.x+radius)/16);x++)
    for(let z=Math.floor((center.z-radius)/16);z<=Math.floor((center.z+radius)/16);z++)
      columns.push({x,z,version:domain.worldPort.blockColumnRevision(x,z,context,true)});
  return ()=>columns.every(({x,z,version})=>version===domain.worldPort.blockColumnRevision(x,z,context,true));
}

/** @param {Point} point @param {Request} input @returns {import('../contracts/build.js').BuildRequest} */
function singleTorch(point,input){
  const cell={position:point,item:torch,state:{name:torch,properties:{}}};
  return {kind:'blueprint',cells:[cell],foundation:[{...point,y:point.y-1}],clear:[{...point,y:point.y+1}],
    protect:input.protect,maxBlocks:1,fixedPosition:input.fixedPosition};
}

/** @param {Ports} ports */
export function createIlluminationControl(ports){
  const {terrain}=ports;
  /** @param {Request} input */
  function prepare(input){
    const domain=ports.getDomain(),center=input.center??terrain.origin();
    /** @param {Context} context */
    return context=>run(input,domain,center,context);
  }

  /** @param {Request} input @param {Domain|null} domain @param {Point|null} center @param {Context} context */
  async function run(input,domain,center,context){
    if(!domain||domain!==ports.getDomain()||!center||
       !['place','observe'].every(p=>context.authorizationScope.permissions.includes(p)))
      return illuminationResult(input,'unavailable');
    const bound=domain,world=bound.worldPort,area={...center,radius:input.radius};
    const {signal,clock,deadlineMonoMs}=context;
    const timely=()=>!signal.aborted&&clock.nowMonoMs()<deadlineMonoMs;
    /** @type {LightWork} */const work={placedCount:0,consumedCount:0,craftedCount:0,sentToServer:false};
    const deployed=new Map();
    let readings=unmeasured(input),placing=false,producing=false;
    /** @param {Reason|null} reason @param {boolean} [unknown] */
    const finish=(reason,unknown=false)=>illuminationResult(input,reason,readings,work,unknown);
    try{
      const first=bound.playerPort.snapshot(),before=ports.snapshot();
      if(!pickupInventoryReady(before)||first.scope.sessionRef!==context.sessionRef||first.scope.epoch!==context.epoch||
        first.scope.dimensionEpoch!==context.dimensionEpoch)return finish('unavailable');
      if(!covers(bound,center,input,context))return finish('bounds');
      let generation=before.generation;
      const samePlayer=()=>{
        if(!timely()||bound!==ports.getDomain())return false;
        const player=bound.playerPort.snapshot();
        return player.scope===first.scope&&player.coverage.player&&player.position.replyCompleted&&
          !player.deathObserved&&player.position.lastCorrection===first.position.lastCorrection&&player.abilities.gamemode===0&&
          player.abilities.client.mayBuild&&!player.abilities.client.instabuild&&bound.entityPort.passenger()?.ride===null;
      };
      const current=()=>{
        if(!samePlayer()||!ports.valid(context))return false;
        const state=ports.snapshot();
        return state.scope===before.scope&&state.generation===generation&&pickupInventoryReady(state);
      };
      const version=()=>terrain.version(area,signal,true,true)?.key;
      // 在选点和制作前使用与实际放置相同的保护格、地基和净空约束。
      /** @param {Point} point */
      const permitted=point=>{
        if(surveyBuild(singleTorch(point,input),p=>world.readBlock(p,context).value?.rule??null).reason!==null)return false;
        if(!input.fixedPosition&&context.authorizationScope.permissions.includes('motion'))return true;
        const {hit}=pickBlockTarget(bound,{...point,y:point.y-1},context,true,ports.trig,{face:'up'});
        return !!hit&&!hit.inside;
      };
      for(;;){
        if(!current())return finish(timely()?'changed':'stopped');
        if(!covers(bound,center,input,context))return finish('bounds');
        for(const point of deployed.values())if(world.readBlock(point,context).value?.rule?.name!==torch)return finish('changed');
        const revision=version();
        if(!revision)return finish('unavailable');
        const survey=await surveyIllumination(input,center,{
          now:()=>clock.nowMonoMs(),current:()=>current()&&version()===revision,
          occupied:p=>terrain.occupied(p,signal),permitted,
          read(p){
            const {cell}=terrain.readSurface(p,signal);
            if(!cell?.rule)return null;
            return {stateId:cell.rule.stateId,name:cell.rule.name,blockLight:cell.blockLight,
              kind:surfaceMaterial(terrain.rules,p,cell.rule)};
          }
        });
        if(!survey||!current()||version()!==revision)return finish(timely()?'changed':'stopped');
        readings=survey.readings;
        if(!readings.darkCount)return finish(readings.unknownCount?'coverage':readings.checkedCount?null:'surface');
        if(work.placedCount>=input.maxBlocks)return finish('budget');
        const candidate=survey.selected[0];
        if(!candidate)return finish('spacing');
        const {point,stateId,supportId}=candidate,key=buildKey(point);
        if(deployed.has(key))return finish('changed');
        const intact=retainArea(bound,center,input.radius,context);
        const needed=()=>{
          if(!samePlayer()||!intact()||!covers(bound,center,input,context)||!permitted(point))return false;
          const slot=world.readBlock(point,context).value;
          return !!slot?.rule?.isAir&&slot.stateId===stateId&&!slot.blockLightStale&&slot.blockLight!==null&&
            slot.blockLight<input.minLight&&world.readBlock({...point,y:point.y-1},context).value?.stateId===supportId&&
            world.readBlock({...point,y:point.y+1},context).value?.rule?.isAir===true&&terrain.occupied(point,signal)===false;
        };
        if(!needed())return finish('changed');
        if(!hasTorches(ports.snapshot())){
          if(!input.autoCraft)return finish('missing');
          const previous=work.craftedCount??0;
          if(previous>=input.maxBatches*4)return finish('batches');
          const receipt=await craftTorches(input,context,bound,ports,needed,()=>{producing=true;});
          producing=false;
          if(!receipt)return finish('recipe');
          const facts=/** @type {import('./foodSupply.js').Craft} */(receipt.data);
          readings=unmeasured(input);
          if(receipt.outcome==='unknown'){work.craftedCount=null;return finish('unknown',true);}
          if(!madeTorches(facts)){
            if(facts.craftedCount){work.craftedCount=null;return finish('unknown',true);}
            return finish('craft');
          }
          work.craftedCount=previous+4;
          const after=ports.snapshot();
          if(after.scope!==before.scope||!pickupInventoryReady(after)||!hasTorches(after))return finish('unknown',true);
          generation=after.generation;
          if(receipt.outcome!=='achieved')return finish('craft');
          continue;
        }
        placing=true;
        const action=await ports.build(singleTorch(point,input),needed)(context);
        const data=/** @type {import('../contracts/build.js').BuildData} */(action.data);
        if(data.sentToServer)work.sentToServer=true;
        else if(data.sentToServer===null&&!work.sentToServer)work.sentToServer=null;
        if(data.placedCount===1&&data.consumedCount===1&&data.sentToServer===true){
          work.placedCount++;work.consumedCount=work.placedCount;deployed.set(key,point);
        }else if(data.sentToServer!==false||data.consumedCount!==0)work.consumedCount=null;
        placing=false;
        if(data.sentToServer!==false||!current()||version()!==revision)readings=unmeasured(input);
        if(action.outcome==='unknown'||work.consumedCount===null)return finish('unknown',true);
        if(action.outcome!=='achieved'||!deployed.has(key))return finish(timely()?'blocked':'stopped');
        // 原版可能只回传方块变化。留出一个物理帧接收光照，再按实际读数复查，未刷新的区段仍属未知。
        const actual=world.readBlock(point,context).value;
        if(actual?.rule?.name!==torch)return finish('changed');
        if(actual.blockLightStale&&current())
          await clock.waitUntil(Math.min(deadlineMonoMs,clock.nowMonoMs()+walkingPolicy.frameMs),signal);
      }
    }catch{
      if(producing)work.craftedCount=null;
      if(placing){work.consumedCount=null;if(!work.sentToServer)work.sentToServer=null;}
      if(producing||placing){readings=unmeasured(input);return finish('unknown',true);}
      return finish(timely()?'changed':'stopped');
    }
  }
  return Object.freeze({prepare});
}
