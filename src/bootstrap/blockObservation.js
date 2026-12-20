import { formatBlockState } from '../contracts/block-work.js';
import { traceBlockObservation, withinBlockReach } from '../world/blockInteractionRay.js';
import { createEntityPickTest, createEntitySightTest } from '../world/entityPickRay.js';
import { traceSignObservation } from '../world/signVisibility.js';
import { readSignLines } from '../adapters/minecraft/signObservation.js';

/** @typedef {import('../contracts/player-content.js').TextRequest} TextRequest */
/** @typedef {import('../contracts/player-content.js').TextResult} TextResult */
/** @typedef {{side:TextRequest['side'],surface?:Pick<TextResult,'side'|'lines'|'block'|'truncated'>,unavailable?:boolean}} TextRead */

/** @typedef {Readonly<Pick<import('../contracts/world-state.js').WorldBlockValue,'rule'|'blockLight'|'skyLight'>>} LightCell */
/** @typedef {{cell?:LightCell}} LightRead */
/** @typedef {import('../contracts/kernel.js').Position} Position */
/** @typedef {import('../contracts/kernel.js').WorldReadContext} Context */
/** @typedef {import('../contracts/kernel.js').SessionSnapshot} Session */
/** @typedef {import('../contracts/block-observation.js').BlockObservation} Result */
/** @typedef {import('../contracts/block-observation.js').BlockObservationReason} Reason */
/** @typedef {import('../world/blockInteractionRay.js').Cell} Cell */
/** @typedef {ReturnType<typeof import('../adapters/minecraft/minecraftDomain.js').createMinecraftDomain>} Domain */
/** @typedef {{worldPort:Pick<Domain['worldPort'],'readBlock'|'readDimension'|'readBorder'|'hasColumn'|'receiveSequence'>,
 * playerPort:Pick<Domain['playerPort'],'snapshot'>,entityPort:Pick<Domain['entityPort'],'readSnapshot'|'readClientSnapshot'|'readPlayerMode'>}} ReadDomain */
/** @typedef {{getDomain:()=>ReadDomain|null,getSession:()=>Session,clock:import('../contracts/kernel.js').ClockPort,
 * trig:import('../world/blockInteractionRay.js').Trig,filterText?:boolean}} Ports */

// 沿用单条方块射线的最大长度。查询不签发交互资格，执行动作仍按角色的实际触及距离核验。
const range=64;

/** @param {Position} position @param {string|null} dimension @param {Reason|null} reason
 * @param {string|null} [block] @param {Result['face']} [face] @returns {Result} */
function result(position,dimension,reason,block=null,face=null){
  const coverage=Object.freeze({strategy:/** @type {const} */('direct_line_of_sight'),complete:reason===null});
  return Object.freeze({position,dimension,block,face,reason,coverage});
}

/** @param {Session} session */
function ready(session){
  return session.state==='ready'&&!session.isolated&&session.gameVersion==='1.21.1'&&!!session.dimensionRef;
}

/** 读取资格只在单次同步查询栈内有效，既不能充当动作凭据，也不复用物理帧。
 * @param {Ports} ports */
export function createBlockObservation({getDomain,getSession,clock,trig,filterText=false}){
  /** @type {{context:Context,domain:ReadDomain,dimension:string}|null} */let active=null;
  /** @param {Context} context */
  function validate(context){
    if(!active||active.context!==context||context.signal.aborted||active.domain!==getDomain())return false;
    const session=getSession();
    return ready(session)&&session.sessionRef===context.sessionRef&&session.epoch===context.epoch&&
      session.dimensionEpoch===context.dimensionEpoch&&session.executionGeneration===context.executionGeneration&&
      session.dimensionRef===active.dimension&&!context.signal.aborted;
  }

  /** @param {Position} target @param {Context} context @param {ReadDomain} domain @param {string} dimension @param {TextRead} [text] @param {LightRead} [surface] */
  function sample(target,context,domain,dimension,text,surface){
    /** @param {Reason} reason */
    const missing=reason=>result(target,reason==='expired'?null:dimension,reason);
    const world=domain.worldPort,entities=domain.entityPort,player=domain.playerPort.snapshot();
    const scope=player.scope,eye=player.body.eyePosition,positionRevision=player.position.revision;
    if(scope.sessionRef!==context.sessionRef||scope.epoch!==context.epoch||scope.dimensionEpoch!==context.dimensionEpoch||
      player.identity.resolvedDimension.dimensionRef!==dimension)return missing('expired');
    if(!player.coverage.player||player.deathObserved||!player.position.replyCompleted||!eye||
      ![eye.x,eye.y,eye.z].every(Number.isFinite))return missing('not_synced');
    const current=world.readDimension(context),dim=current.value;
    if(!dim)return missing(current.reason==='stale'?'expired':'not_synced');
    if(dim.sessionEpoch!==scope.epoch||dim.configurationEpoch!==scope.configurationEpoch||dim.dimensionRef!==dimension)return missing('expired');
    if(target.y<dim.minY||target.y>=dim.minY+dim.worldHeight)return missing('out_of_bounds');
    const border=world.readBorder(context),bounds=border.value?.bounds;
    if(!bounds)return missing(border.reason==='stale'?'expired':'not_synced');
    if(border.stateRevision!==current.stateRevision)return missing('expired');
    if(target.x+1<=bounds.minX||target.x>=bounds.maxX||target.z+1<=bounds.minZ||target.z>=bounds.maxZ)return missing('out_of_bounds');
    if(!withinBlockReach(target,eye,range))return missing('out_of_range');
    const loaded=world.hasColumn(Math.floor(target.x/16),Math.floor(target.z/16),context);
    if(loaded!==true)return missing(loaded===false?'not_loaded':'expired');
    const network=entities.readSnapshot(context),client=entities.readClientSnapshot(context);
    if(network.reason==='stale'||client.reason==='stale')return missing('expired');
    if(!network.value||!client.value)return missing('not_synced');
    if(network.value.binding.configurationEpoch!==scope.configurationEpoch)return missing('expired');
    const sight=text?createEntitySightTest(network.value,client.value,player.identity.entityId,context,entities.readPlayerMode):null;
    const test=text?sight:createEntityPickTest(network.value,client.value,player.identity.entityId,context,entities.readPlayerMode);
    if(!test)return missing('not_synced');

    /** @type {Map<string,Cell|null>} */const cells=new Map();
    let stale=false,unloaded=false;
    /** 每格只读取一次，缓存中不保留方块实体或光照。 @param {Position} position */
    function readCell(position){
      if(stale)return null;
      const key=position.x+','+position.y+','+position.z;
      if(!cells.has(key)){
        const input=world.readBlock(position,context);
        if(input.reason==='stale'||input.stateRevision!==current.stateRevision||input.epoch!==context.epoch||
          input.dimensionEpoch!==context.dimensionEpoch){stale=true;return null;}
        if(input.reason==='unloaded')unloaded=true;
        const value=input.value;
        if(surface&&position.x===target.x&&position.y===target.y&&position.z===target.z&&value?.rule&&
          value.stateId===value.rule.stateId&&value.position.x===target.x&&value.position.y===target.y&&value.position.z===target.z)
          surface.cell={rule:value.rule,blockLight:value.blockLightStale?null:value.blockLight,skyLight:value.skyLight};
        cells.set(key,value?.rule&&value.stateId===value.rule.stateId?{rule:value.rule,stateId:value.stateId}:null);
      }
      return cells.get(key)??null;
    }
    const seen=text&&sight?traceSignObservation(target,eye,range,readCell,trig,sight,text.side):
      traceBlockObservation(target,eye,range,readCell,trig,test,!!surface);
    if(text&&'side' in seen&&seen.side&&seen.rule){
      const input=world.readBlock(target,context);
      if(input.reason==='stale'||input.stateRevision!==current.stateRevision||input.epoch!==context.epoch||
        input.dimensionEpoch!==context.dimensionEpoch||input.value?.stateId!==seen.rule.stateId||
        input.value.rule?.name!==seen.rule.name||input.value.position.x!==target.x||
        input.value.position.y!==target.y||input.value.position.z!==target.z)return missing('expired');
      const rows=readSignLines(input.value,seen.side,filterText);
      if(rows)text.surface={side:seen.side,block:seen.rule.name,...rows};
      else text.unavailable=true;
    }
    const latest=domain.playerPort.snapshot();
    const finalDimension=world.readDimension(context);
    if(stale||!finalDimension.value||finalDimension.stateRevision!==current.stateRevision||latest.scope!==scope||
      latest.position.revision!==positionRevision||latest.deathObserved)return missing('expired');
    if(surface&&seen.rule&&surface.cell?.rule?.stateId!==seen.rule.stateId)return missing('expired');
    if(seen.rule)return result(target,dimension,null,formatBlockState(seen.rule),'face' in seen?seen.face:null);
    if(text&&seen.reason==='outOfReach')return missing('out_of_range');
    if(seen.reason==='unavailableBlock')return missing(unloaded?'not_loaded':'not_synced');
    if(seen.reason==='entityCoverageUnavailable')return missing('not_synced');
    if(seen.reason==='unsupportedOutline')return missing('unsupported');
    return missing('not_visible');
  }

  /** @param {Position} input @param {AbortSignal} signal @param {TextRead} [text] @param {LightRead} [surface] @returns {Result} */
  function inspect(input,signal,text,surface){
    const position=Object.freeze({x:input.x,y:input.y,z:input.z});
    if(active||signal.aborted)return result(position,null,'expired');
    const session=getSession(),domain=getDomain();
    if(!domain||!ready(session)||!session.dimensionRef)return result(position,null,'not_synced');
    const {sessionRef,epoch,dimensionEpoch,executionGeneration,dimensionRef}=session;
    const context=Object.freeze({sessionRef,epoch,dimensionEpoch,executionGeneration,clock,signal,deadlineMonoMs:Number.MAX_SAFE_INTEGER});
    active={context,domain,dimension:dimensionRef};
    try{
      const sequence=domain.worldPort.receiveSequence();
      const value=sample(position,context,domain,dimensionRef,text,surface);
      return sequence===domain.worldPort.receiveSequence()&&validate(context)?value:result(position,null,'expired');
    }catch{
      return result(position,null,validate(context)?'not_synced':'expired');
    }finally{active=null;}
  }
  /** @param {Position} input @param {AbortSignal} signal */
  function read(input,signal){return inspect(input,signal);}

  /** @param {TextRequest} input @param {AbortSignal} signal @returns {TextResult} */
  function readText(input,signal){
    /** @type {TextRead} */const query={side:input.side};
    const {position,dimension,reason}=inspect(input,signal,query);
    if(!reason&&query.surface)return Object.freeze({position,dimension,status:'observed',...query.surface});
    return Object.freeze({position,dimension,status:reason??(query.unavailable?'unavailable':'not_sign'),
      block:null,side:null,lines:null,truncated:false});
  }
  /** 只有目标格本身的视线与修订均已通过，才能读取同一格的实测光照。
   * @param {Position} position @param {AbortSignal} signal */
  function readSurface(position,signal){
    /** @type {LightRead} */const sample={};
    const observation=inspect(position,signal,undefined,sample);
    return {observation,cell:observation.reason===null?sample.cell??null:null};
  }
  return Object.freeze({read,readText,readSurface,validate});
}
