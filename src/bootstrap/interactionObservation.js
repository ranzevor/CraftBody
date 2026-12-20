import { createBlockObservation } from './blockObservation.js';
import { pickBlockTarget } from './blockInteractionTransport.js';

/** @typedef {import('../contracts/interaction-observation.js').InteractionObservation} Result */
/** @typedef {import('../contracts/interaction-observation.js').InteractionTarget} Target */
/** @typedef {import('../contracts/kernel.js').WorldReadContext} Context */
/** @typedef {Parameters<typeof pickBlockTarget>[0]} Domain */
/** @typedef {Omit<Parameters<typeof createBlockObservation>[0],'getDomain'> & {getDomain:()=>Domain|null}} Ports */

/** 可见性与交互距离分别复核。没有动作上下文、租约或写入端口参与查询。
 * @param {Ports} ports */
export function createInteractionObservation(ports){
  const {getSession,getDomain,clock,trig}=ports;
  const visible=createBlockObservation(ports);
  /** @type {{context:Context,domain:Domain,dimension:string}|null} */let active=null;
  /** @param {Context} context */
  function validate(context){
    if(visible.validate(context))return true;
    if(!active||context!==active.context||context.signal.aborted||getDomain()!==active.domain)return false;
    const session=getSession();
    return session.state==='ready'&&!session.isolated&&session.gameVersion==='1.21.1'&&
      session.sessionRef===context.sessionRef&&session.epoch===context.epoch&&
      session.dimensionEpoch===context.dimensionEpoch&&session.executionGeneration===context.executionGeneration&&
      session.dimensionRef===active.dimension&&!context.signal.aborted;
  }
  /** @param {Target} target @param {AbortSignal} signal @returns {Result} */
  function read(target,signal){
    const {x,y,z,face}=target,position=Object.freeze({x,y,z});
    const session=getSession(),domain=getDomain(),dimension=session.dimensionRef;
    /** @param {Result['reason']} reason @param {Result['face']} [hit] @param {boolean|null} [needsTurn] @returns {Result} */
    function result(reason,hit=null,needsTurn=null){
      const withinReach=reason==='out_of_reach'?false:reason===null||reason==='face_unreachable'?true:null;
      const coverage=Object.freeze({strategy:/** @type {const} */('direct_line_of_sight'),complete:withinReach!==null});
      return Object.freeze({position,dimension:reason==='expired'?null:dimension,face:hit,withinReach,needsTurn,reason,coverage});
    }
    if(active||signal.aborted)return result('expired');
    if(!domain||!dimension||session.state!=='ready'||session.isolated)return result('not_synced');
    const {epoch,dimensionEpoch,sessionRef,executionGeneration}=session;
    const context=Object.freeze({epoch,dimensionEpoch,sessionRef,executionGeneration,clock,signal,deadlineMonoMs:Number.MAX_SAFE_INTEGER});
    active={context,domain,dimension};
    try{
      const sequence=domain.worldPort.receiveSequence(),player=domain.playerPort.snapshot();
      const {scope,position:{revision},body:{revision:bodyRevision},attributes:{lastSequence},abilities:{gamemode}}=player;
      function current(){
        if(!domain||!validate(context)||sequence!==domain.worldPort.receiveSequence())return false;
        const latest=domain.playerPort.snapshot();
        return latest.scope===scope&&!latest.deathObserved&&latest.coverage.player&&latest.position.replyCompleted&&
          latest.position.revision===revision&&latest.body.revision===bodyRevision&&
          latest.attributes.lastSequence===lastSequence&&latest.abilities.gamemode===gamemode&&validate(context);
      }
      // 先确认能看见这一格。瞄准器只有在此之后才能读取目标轮廓。
      const seen=visible.read(position,signal);
      if(seen.reason)return result(seen.reason);
      if(!current()||seen.dimension!==dimension)return result('expired');
      if(!seen.face)return result('unsupported');
      const direct=pickBlockTarget(domain,position,context,false,trig);
      if(!current())return result('expired');
      if(direct.hit&&(!face||direct.hit.face===face))return result(null,direct.hit.face,false);
      if(direct.reason==='entityCoverageUnavailable')return result('not_synced');
      const aimed=pickBlockTarget(domain,position,context,true,trig,{face});
      if(!current())return result('expired');
      if(aimed.hit)return result(null,aimed.hit.face,true);
      if(aimed.reason==='entityCoverageUnavailable')return result('not_synced');
      // 单面尝试失败时仍须证实有其他可触及面，不能把超距误报成该面不可用。
      const any=face?(direct.hit?direct:pickBlockTarget(domain,position,context,true,trig)):aimed;
      if(!current())return result('expired');
      if(any.hit)return result('face_unreachable');
      switch(any.reason){
        case 'outOfReach':return result('out_of_reach');
        case 'occluded':case 'entityOccluded':return result('not_visible');
        case 'noOutline':case 'unsupportedOutline':return result('unsupported');
        case 'outsideBorder':return result('out_of_bounds');
        default:return result('not_synced');
      }
    }catch{
      return result(validate(context)?'not_synced':'expired');
    }finally{active=null;}
  }
  return Object.freeze({read,validate});
}
