import { defaultWalkingDistance } from '../contracts/walking.js';
import { entityStance, pickEntity, meleeStance, pickMelee } from './vehicleTarget.js';

/** @typedef {import('../contracts/mount.js').MountTarget} Target */
/** @typedef {import('../contracts/mount.js').MountObservations} Observations */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {Readonly<{radius?:number,nearest?:string,entityRef?:string}>} Request */
/** @typedef {'stopped'|'incomplete'|'ambiguous'|'notFound'|'changed'|'unsupported'} Reason */

/** @param {Context} context */
const timely=context=>!context.signal.aborted&&context.clock.nowMonoMs()<context.deadlineMonoMs;

/** 实体页按脚位距离排序。可能同距的下一页也要核对，不能用实体编号替玩家消除歧义。
 * @param {Request} input @param {Context} context @param {Observations} observations
 * @param {import('../contracts/entity-observation.js').EntityCategory} category @param {(species:string)=>boolean} allowed
 * @returns {{target:Target}|{reason:Reason}} */
export function chooseEntityTarget(input,context,observations,category,allowed){
  const radius=input.radius??8,species=input.nearest?'minecraft:'+input.nearest:undefined;
  let ref=input.entityRef,selected=species;
  if(!ref){
    let cursor,nearest=Infinity;
    const visited=new Set();
    scan:do{
      if(!timely(context))return {reason:'stopped'};
      const page=observations.list({shape:'sphere',radius,limit:16,category,...(species?{species}:{}),...(cursor?{cursor}:{})},
        context.signal,'feet');
      const {center,coverage,nextCursor}=page;
      if(!center||!coverage.complete&&(!nextCursor||!coverage.truncated||coverage.reasons.some(r=>r!=='truncated')))
        return {reason:'incomplete'};
      for(const row of page.entities){
        const p=row.position,d=(p.x-center.x)**2+(p.y-center.y)**2+(p.z-center.z)**2;
        if(!Number.isFinite(d)||d>radius*radius)return {reason:'incomplete'};
        if(d>nearest)break scan;
        if(!allowed(row.species)||species&&species!==row.species)continue;
        if(d===nearest&&ref!==row.entityRef)return {reason:'ambiguous'};
        nearest=d;ref=row.entityRef;selected=row.species;
      }
      cursor=nextCursor;
      if(cursor&&visited.has(cursor))return {reason:'incomplete'};
      if(cursor)visited.add(cursor);
    }while(cursor);
    if(!ref)return {reason:'notFound'};
  }
  if(!timely(context))return {reason:'stopped'};
  const target=observations.resolve(ref,context.signal);
  if(!target||target.entityRef!==ref||selected&&selected!==target.species)return {reason:'changed'};
  return allowed(target.species)?{target:Object.freeze({...target})}:{reason:'unsupported'};
}

/** 只为选中的原实体寻找可达的交互位置。到达后仍需复核实体和实际眼位。
 * @template {{domain:import('./blockInteractionTransport.js').Domain,target:Target,context:Context,
 * data:{approach:import('../contracts/rest.js').Approach|null}}} Work
 * @param {Work} w @param {Pick<import('./treatmentControl.js').Ports,'trig'|'reach'>} ports
 * @param {(work:Work,walking?:boolean)=>string|null} status @param {(work:Work)=>boolean} visible
 * @param {{within:(point:import('../contracts/walking.js').Point)=>boolean}} [melee] */
export async function approachEntity(w,ports,status,visible,melee){
  const {domain,target,context}=w;
  const first=status(w);
  if(first||!visible(w))return first??'changed';
  const aim=(melee?pickMelee:pickEntity)(domain,target,context,ports.trig);
  if(aim.ok)return null;
  if(aim.reason!=='outOfReach'||!context.authorizationScope.permissions.includes('motion'))return aim.reason;
  const player=domain.playerPort.snapshot(),eye=player.body.eyePosition,y=player.position.position.y;
  const {position,range}=aim;
  if(!eye||y===null||!position||!range)return 'unavailable';
  const accepts=(melee?meleeStance:entityStance)(domain,target,context,ports.trig,defaultWalkingDistance);
  if(!accepts)return 'unavailable';
  const height=eye.y-y;
  const current=()=>{
    if(status(w,true))return false;
    const body=domain.entityPort.readClientSnapshot(context).value?.entities.find(b=>b.entityId===target.id);
    const p=body?.position;
    return !!p&&body?.incarnation===target.incarnation&&body.type===target.species&&!body.passengers.length&&
      p.x===position.x&&p.y===position.y&&p.z===position.z;
  };
  const move=await ports.reach({...position,y:Math.round(position.y*2)/2},context,{range:range+1,current,...(melee?{within:melee.within}:{}),
    accept:p=>accepts({x:p.x,y:p.y+height,z:p.z})});
  w.data.approach=/** @type {import('../contracts/rest.js').Approach} */(move.data);
  if(move.outcome!=='achieved'||!w.data.approach?.arrived)return move.outcome==='unknown'?'unconfirmed':'approachFailed';
  return current()&&visible(w)?null:'changed';
}
