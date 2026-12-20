import {createActionResult,settleActionResult} from '../contracts/action-result.js';
import {defaultWalkingDistance} from '../contracts/walking.js';
import {formatBlockState} from '../contracts/block-work.js';
import {isFurnace} from '../rules/furnaceRules.js';
import {aimAtBlock,isChest,withinBlockReach} from '../world/blockInteractionRay.js';
import {createEntityPickTest} from '../world/entityPickRay.js';
import {pickBlockTarget} from './blockInteractionTransport.js';

/** @typedef {import('../contracts/kernel.js').Position} Point */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/action-result.js').ActionResult} Result */
/** @typedef {Parameters<typeof pickBlockTarget>[0]} Domain */
/** @typedef {import('../contracts/walking.js').WalkingStance} Stance */
/** @typedef {import('../world/blockInteractionRay.js').Trig} Trig */
/** @typedef {{domain:Domain,target:Point,stateId:number,reason:string|null}} Watch */
/** @typedef {import('./workstationAccess.js').VisitOptions} Visit */
/** @typedef {{getDomain:()=>Domain|null,trig:Trig,valid:(context:Context)=>boolean,
 * withControls?:import('./workstationAccess.js').WorkstationPorts['withControls'],
 * visible:(target:Point,signal:AbortSignal)=>import('../contracts/block-observation.js').BlockObservation,
 * reach:(target:Point,context:Context,stance:Stance)=>Promise<Result>,
 * open:(target:Point,context:Context,expected?:string,current?:()=>boolean)=>Promise<Result>}} Ports */

/** 只使用出发时已经可见的目标。候选眼位只用于搜索，不能作为实际交互凭据。
 * @param {Domain} domain @param {Point} target @param {Context} context @param {Trig} trig
 * @param {number} height @param {number} range @param {number} stateId @param {()=>boolean} current
 * @param {import('../contracts/block-work.js').Face} [face]
 * @returns {Stance|null} */
export function interactionStance(domain,target,context,trig,height,range,stateId,current,face){
  const entities=domain.entityPort,player=domain.playerPort.snapshot();
  const test=createEntityPickTest(entities.readSnapshot(context).value,entities.readClientSnapshot(context).value,
    player.identity.entityId,context,entities.readPlayerMode);
  if(!test)return null;
  // 距离中留出实际停稳半径。交互端仍按到达后的属性、碰撞和视角重新选面。
  const allowance=range-defaultWalkingDistance;
  /** @param {Point} position */
  const read=position=>domain.worldPort.readBlock(position,context).value;
  return {
    range:range+Math.SQRT1_2,current,
    accept(point){
      const eye={x:point.x,y:point.y+height,z:point.z};
      if(!withinBlockReach(target,eye,allowance)||!current())return false;
      const {hit}=aimAtBlock(target,eye,allowance,read,trig,test,face);
      return !!hit&&!hit.inside&&hit.stateId===stateId;
    }
  };
}

/** 同一操作先取得可交互站位，释放行走控制后再交给原窗口事务。
 * @param {Ports} ports */
export function createBlockApproach(ports){
  /** @type {Watch|null} */let active=null;

  /** @param {Domain|null} domain @param {readonly import('../contracts/world-state.js').WorldBlockChange[]} changes */
  function observeBlocks(domain,changes){
    const watch=active;
    if(!watch||watch.domain!==domain)return;
    const {x,y,z}=watch.target;
    for(const {position,stateId} of changes){
      if(x===position.x&&y===position.y&&z===position.z&&stateId!==watch.stateId)watch.reason??='targetChanged';
    }
  }
  /** @param {Domain|null} domain @param {number} x @param {number} z */
  function observeColumn(domain,x,z){
    const watch=active;
    if(watch&&watch.domain===domain&&Math.floor(watch.target.x/16)===x&&Math.floor(watch.target.z/16)===z)
      watch.reason??='targetChanged';
  }

  /** @param {Point} position @param {Context} context @param {boolean} [fixedPosition] @param {Visit} [station] */
  async function interact(position,context,fixedPosition=false,station){
    const target=Object.freeze({x:position.x,y:position.y,z:position.z});
    /** @type {Result|null} */let walk=null;
    /** @type {Watch|null} */let watch=null;
    /** @param {Result} action */
    function withApproach(action){
      if(!walk)return action;
      const approach=/** @type {{sentToServer:boolean}} */(walk.data);
      /** @param {Result} result */
      const project=result=>({
        outcome:result.outcome==='unmet'&&approach.sentToServer?/** @type {const} */('partial'):result.outcome,
        data:{.../** @type {object} */(result.data),approach}
      });
      const first=project(action);
      return createActionResult(first.outcome,first.data,cleanup=>{
        const settled=project(settleActionResult(action,cleanup));
        return createActionResult(settled.outcome,settled.data);
      });
    }
    /** @param {string} reason @param {boolean} [unknown] */
    function stopped(reason,unknown=false){
      if(station)return withApproach(station.reject(reason,unknown||walk?.outcome==='unknown'?'unknown':'unmet'));
      const approach=/** @type {{sentToServer:boolean}|undefined} */(walk?.data);
      return createActionResult(unknown||walk?.outcome==='unknown'?'unknown':approach?.sentToServer?'partial':'unmet',{
        position:target,block:null,face:null,hitPoint:null,hand:'main',sentToServer:false,windowRef:null,
        confirmation:null,reason,...(approach?{approach}:{})
      });
    }
    const domain=ports.getDomain();
    if(active||!domain||!ports.valid(context)||
      !['interact','window','view'].every(permission=>context.authorizationScope.permissions.includes(permission)))return stopped('notReady');
    if(!station&&fixedPosition)return ports.open(target,context);
    let walking=false,opening=false;
    try{
      const initial=domain.inventoryPort.window();
      if(!initial||initial.window)return stopped('windowInUse');
      if(station&&!station.current())return stopped('stale');
      const actor=domain.playerPort.snapshot(),eye=actor.body.eyePosition,y=actor.position.position.y;
      const range=actor.attributes.attributes.find(a=>a.key==='player.block_interaction_range')?.value;
      if(!eye||y===null||!actor.coverage.player||!actor.position.replyCompleted||actor.deathObserved||
        !range||!Number.isFinite(range)||range<=0||range>64)return stopped('playerUnavailable');
      let nearby=false;
      if(withinBlockReach(target,eye,range)){
        const choice=pickBlockTarget(domain,target,context,true,ports.trig,{menuOnly:true});
        nearby=choice.reason!=='outOfReach';
        if(!station&&nearby)return ports.open(target,context);
      }
      if(!nearby&&(fixedPosition||!context.authorizationScope.permissions.includes('motion')))
        return stopped('outOfReach');
      const seen=ports.visible(target,context.signal);
      if(!seen.coverage?.complete||seen.position?.x!==target.x||seen.position?.y!==target.y||seen.position?.z!==target.z||
        seen.reason||!seen.block)return stopped(seen.reason==='not_visible'?'occluded':seen.reason==='out_of_range'?'outOfReach':'unavailableBlock');
      const rule=domain.worldPort.readBlock(target,context).value?.rule;
      if(!rule||formatBlockState(rule)!==seen.block)return stopped('targetChanged');
      if(station&&!station.accepts(rule.name))return stopped('workstationMismatch');
      if(!isChest(rule.name)&&!isFurnace(rule.name)&&rule.name!=='minecraft:crafting_table'&&
        !(station&&(rule.name==='minecraft:beacon'||rule.name==='minecraft:stonecutter'||rule.name==='minecraft:crafter')))return stopped('unsupportedTarget');
      const stateId=rule.stateId;
      watch={target,domain,stateId,reason:null};
      active=watch;
      function current(){
        if(!watch||active!==watch||watch.reason||!domain||!initial)return false;
        if(!ports.valid(context)||station&&!station.current()||context.signal.aborted||context.clock.nowMonoMs()>=context.deadlineMonoMs||
          ports.getDomain()!==domain){watch.reason='stale';return false;}
        const player=domain.playerPort.snapshot(),window=domain.inventoryPort.window();
        if(player.scope!==actor.scope||player.deathObserved||player.abilities.gamemode!==actor.abilities.gamemode){
          watch.reason='stale';return false;
        }
        if(!window||window.scope!==initial.scope||window.generation!==initial.generation||window.window){
          watch.reason='windowChanged';return false;
        }
        if(domain.worldPort.readBlock(target,context).value?.stateId!==stateId){
          watch.reason='targetChanged';return false;
        }
        return true;
      }
      if(!current())return stopped(watch.reason??'stale');
      if(!nearby){
        const stance=interactionStance(domain,target,context,ports.trig,eye.y-y,range,stateId,current);
        if(!stance)return stopped('entityCoverageUnavailable');
        walking=true;
        walk=await ports.reach({x:target.x+0.5,y:target.y,z:target.z+0.5},context,stance);
        walking=false;
        if(walk.outcome!=='achieved')return stopped(watch.reason??'approachFailed');
        if(!current())return stopped(watch.reason??'stale');
      }
      if(station){
        if(!ports.withControls)return stopped('workstationUnavailable');
        const action=await ports.withControls(context,lease=>{
          opening=true;
          return station.run(lease,rule.name,current);
        });
        return withApproach(action);
      }
      opening=true;
      const action=await ports.open(target,context,rule.name,current);
      if(action.outcome==='unmet'&&watch.reason)return stopped(watch.reason);
      return withApproach(action);
    }catch{
      return stopped(opening?'interactionUnavailable':'unavailableBlock',walking||opening);
    }finally{if(active===watch)active=null;}
  }
  /** @param {Point} position @param {Context} context @param {Visit} options */
  function visit(position,context,options){return interact(position,context,options.fixedPosition,options);}
  return Object.freeze({interact,visit,observeBlocks,observeColumn});
}
