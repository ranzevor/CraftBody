import { setImmediate as yieldTurn } from 'node:timers/promises';
import { formatBlockState } from '../contracts/block-work.js';
import { planRest } from '../rules/bedRules.js';
import { interactionStance } from './blockApproach.js';
import { pickBlockTarget } from './blockInteractionTransport.js';

/** @typedef {Readonly<import('../contracts/kernel.js').Position>} Point */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {Parameters<typeof pickBlockTarget>[0]} Domain */
/** @typedef {import('../rules/bedRules.js').RestAction} Action */
/** @typedef {Extract<import('../rules/bedRules.js').RestPlan,{ok:true}>} Plan */
/** @typedef {Pick<Parameters<typeof import('./blockApproach.js').createBlockApproach>[0],
 * 'getDomain'|'trig'|'visible'|'reach'|'valid'>} Ports */
/** @typedef {Readonly<{x?:number,y?:number,z?:number,radius?:number,fixedPosition?:boolean}>} RestApproachInput */
/** @typedef {Readonly<{arrived:boolean,position:Point|null,sentToServer:boolean,message:string|null}>} ReachData */
/** @typedef {import('../rules/bedRules.js').RestReason|'not_found'|'not_visible'|'out_of_reach'|
 * 'approach_failed'|'changed'|'stopped'|'invalid'} RestApproachReason */
/** @typedef {Readonly<{approach:ReachData|null,uncertain:boolean}&(
 * {ok:true,target:Point,plan:Plan,current:()=>boolean}|{ok:false,reason:RestApproachReason})>} RestApproachResult */
/** @typedef {{position:Point,stateId:number,block:string}} Observed */

const sliceMs=8,sliceCells=128;

/** 按距离平方、Y、Z、X 逐格产生球内位置，首个候选可用时无需枚举余下区域。
 * @param {Point} center @param {number} radius */
function* nearby(center,radius){
  for(let d=0;d<=radius*radius;d++){
    const height=Math.floor(Math.sqrt(d));
    for(let y=-height;y<=height;y++){
      const width=Math.floor(Math.sqrt(d-y*y));
      for(let z=-width;z<=width;z++){
        const x=Math.sqrt(d-y*y-z*z);
        if(!Number.isInteger(x))continue;
        yield {x:center.x-x,y:center.y+y,z:center.z+z};
        if(x)yield {x:center.x+x,y:center.y+y,z:center.z+z};
      }
    }
  }
}

/** @param {Point} p */
function point({x,y,z}){return Object.freeze({x,y,z});}

/** 选床时重新观察两半，内部地图只用来加速筛选和核对，不能代替可见性。
 * @param {Ports} ports @param {Domain} domain @param {Context} context @param {string} dimension
 * @param {Point} target @param {Action} action */
function inspect(ports,domain,context,dimension,target,action){
  /** @type {Observed[]} */const cells=[];
  /** @type {RestApproachReason|null} */let reason=null;
  const properties=domain.worldPort.readDimensionProperties(context).value;
  const plan=planRest(target,position=>{
    const seen=ports.visible(position,context.signal);
    if(seen.reason||!seen.block||!seen.coverage.complete||seen.coverage.strategy!=='direct_line_of_sight'){
      reason=seen.reason==='not_visible'?'not_visible':seen.reason==='out_of_range'?'out_of_reach':'unknown';
      return null;
    }
    const value=domain.worldPort.readBlock(position,context).value;
    if(seen.dimension!==dimension||position.x!==seen.position.x||position.y!==seen.position.y||position.z!==seen.position.z||
      !value?.rule||value.rule.stateId!==value.stateId||formatBlockState(value.rule)!==seen.block){
      reason='changed';return null;
    }
    cells.push({position,stateId:value.stateId,block:seen.block});
    return value.rule;
  },properties,action);
  return {plan,cells,reason};
}

/** @param {Ports} ports */
export function createRestApproach(ports){
  /** @param {RestApproachInput} input @param {Action} action @param {Context} context @returns {Promise<RestApproachResult>} */
  async function approach(input,action,context){
    const {signal,clock,deadlineMonoMs,authorizationScope}=context;
    const {x,y,z,radius=8,fixedPosition=false}=input;
    const exact=x!==undefined||y!==undefined||z!==undefined;
    /** @type {ReachData|null} */let receipt=null;
    let walking=false;
    /** @param {RestApproachReason} reason @param {boolean} [uncertain] @returns {RestApproachResult} */
    function failed(reason,uncertain=false){
      return Object.freeze({ok:false,reason,approach:receipt,uncertain});
    }
    const live=()=>!signal.aborted&&clock.nowMonoMs()<deadlineMonoMs&&ports.valid(context)&&
      authorizationScope.permissions.includes('interact')&&authorizationScope.permissions.includes('view');
    try{
      if(!Number.isInteger(radius)||radius<1||radius>16||typeof fixedPosition!=='boolean'||
        exact&&(input.radius!==undefined||![x,y,z].every(Number.isInteger))||
        !['sleep','set','charge'].includes(action))return failed('invalid');
      const domain=ports.getDomain();
      if(!domain||!live())return failed('stopped');
      const actor=domain.playerPort.snapshot(),pos=actor.position.position;
      const dimension=actor.identity.resolvedDimension.dimensionRef;
      if(!dimension||pos.x===null||pos.y===null||pos.z===null||![pos.x,pos.y,pos.z].every(Number.isFinite)||
        !actor.coverage.player||actor.deathObserved||!actor.position.replyCompleted||actor.abilities.gamemode===3)return failed('unknown');
      const origin={x:Math.floor(pos.x),y:Math.floor(pos.y),z:Math.floor(pos.z)};
      const candidates=exact?[/** @type {Point} */({x,y,z})]:nearby(origin,radius);
      const samePlayer=()=>{
        if(!live()||ports.getDomain()!==domain)return false;
        const now=domain.playerPort.snapshot();
        return now.scope===actor.scope&&!now.deathObserved&&now.coverage.player&&now.position.replyCompleted&&
          now.position.lastCorrection===actor.position.lastCorrection&&now.abilities.gamemode===actor.abilities.gamemode&&
          now.identity.resolvedDimension.dimensionRef===dimension;
      };
      let started=clock.nowMonoMs(),checked=0,incomplete=false,tooFar=false;
      for(const candidate of candidates){
        if(checked>=sliceCells||clock.nowMonoMs()-started>=sliceMs){
          await yieldTurn(undefined,{signal});
          checked=0;started=clock.nowMonoMs();
        }
        if(!checked&&!samePlayer())return failed(live()?'changed':'stopped');
        if(signal.aborted||clock.nowMonoMs()>=deadlineMonoMs)return failed('stopped');
        checked++;
        if(!exact){
          const block=domain.worldPort.readBlock(candidate,context);
          const name=block.value?.rule?.name;
          if(!name){incomplete||=block.reason!=='outOfBounds';continue;}
          if(!(action!=='charge'&&name.endsWith('_bed')||action!=='sleep'&&name==='minecraft:respawn_anchor'))continue;
        }
        const target=point(candidate);
        const {plan,cells,reason}=inspect(ports,domain,context,dimension,target,action);
        if(!live())return failed('stopped');
        if(!plan.ok){
          if(exact)return failed(reason??plan.reason);
          incomplete||=(reason??plan.reason)==='unknown';
          continue;
        }
        let changed=false;
        const current=()=>{
          if(changed)return false;
          try{
            if(!samePlayer()){changed=true;return false;}
            const properties=domain.worldPort.readDimensionProperties(context).value;
            changed=(plan.kind==='bed'?properties?.bedWorks:properties?.respawnAnchorWorks)!==true||
              cells.some(row=>{
                const value=domain.worldPort.readBlock(row.position,context).value;
                return value?.stateId!==row.stateId||value.rule?.stateId!==row.stateId||formatBlockState(value.rule)!==row.block;
              });
          }catch{changed=true;}
          return !changed;
        };
        if(!current())return failed(live()?'changed':'stopped');
        const hit=()=>pickBlockTarget(domain,target,context,true,ports.trig,{requireVisible:true}).hit;
        const direct=hit();
        if(!direct||direct.inside||direct.stateId!==cells[0].stateId){
          if(fixedPosition||!authorizationScope.permissions.includes('motion')){
            if(exact)return failed('out_of_reach');
            tooFar=true;continue;
          }
          const player=domain.playerPort.snapshot(),eye=player.body.eyePosition,feet=player.position.position;
          const range=player.attributes.attributes.find(a=>a.key==='player.block_interaction_range')?.value;
          if(!eye||feet.y===null||!range||!Number.isFinite(range)||range<=0||range>64)return failed('unknown');
          const stance=interactionStance(domain,target,context,ports.trig,eye.y-feet.y,range,cells[0].stateId,current);
          if(!stance||!current())return failed(!live()?'stopped':stance?'changed':'unknown');
          walking=true;
          const walked=await ports.reach({x:target.x+0.5,y:target.y,z:target.z+0.5},context,stance);
          const data=/** @type {ReachData} */(walked.data);
          receipt=Object.freeze({arrived:data.arrived,position:data.position?point(data.position):null,
            sentToServer:data.sentToServer,message:data.message});
          walking=false;
          if(walked.outcome==='unknown')return failed('approach_failed',true);
          if(!current())return failed(live()?'changed':'stopped');
          if(walked.outcome!=='achieved'||!receipt.arrived||!receipt.position||!receipt.sentToServer)return failed('approach_failed');
          const fresh=inspect(ports,domain,context,dimension,target,action);
          if(!fresh.plan.ok)return failed(fresh.reason??fresh.plan.reason);
          const final=hit();
          if(!final||final.inside||final.stateId!==cells[0].stateId)return failed('out_of_reach');
        }
        if(!current())return failed(live()?'changed':'stopped');
        return Object.freeze({ok:true,target,plan,current,approach:receipt,uncertain:false});
      }
      return failed(!live()?'stopped':tooFar?'out_of_reach':incomplete?'unknown':'not_found');
    }catch{return failed(walking?'approach_failed':signal.aborted||clock.nowMonoMs()>=deadlineMonoMs?'stopped':'unknown',walking);}
  }
  return Object.freeze({approach});
}
