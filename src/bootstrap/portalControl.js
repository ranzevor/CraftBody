import { createActionResult, settleActionResult } from '../contracts/action-result.js';
import { otherDimension, portalArrivalMessage } from '../contracts/portal.js';
import { walkingPolicy } from './walkingControl.js';

/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').Position} Point */
/** @typedef {import('../contracts/portal.js').PortalRequest} Request */
/** @typedef {import('../contracts/portal.js').ReceiveArrival} Receive */
/** @typedef {import('../contracts/player-entity.js').PlayerEntitySnapshot} Player */
/** @typedef {ReturnType<typeof import('../adapters/minecraft/minecraftDomain.js').createMinecraftDomain>} Domain */
/** @typedef {Parameters<typeof import('./walkingControl.js').createWalkingControl>[0]} Walking */
/** @typedef {Readonly<Point & {stateId:number}>} Entrance */
/** @typedef {{domain:Domain,context:Context,source:Player,gate:Entrance,destination:import('../contracts/portal.js').PortalDimension,
 * changed:boolean,handed:boolean,touched:number|null,entered:import('../contracts/action-result.js').ActionResult|null,
 * lease:import('../contracts/kernel.js').ControlLease|null,receive:Receive,stop:()=>void}} Visit */

/** @type {WeakMap<object,Visit>} */const entries=new WeakMap();
/** 只让本次通行的步行检查穿过选中的两格。普通导航和预览均没有此资格。
 * @param {import('../contracts/kernel.js').WorldReadContext} context */
export function walkingPortal(context){
  const visit=entries.get(context);
  return visit&&!visit.changed&&!visit.handed&&!context.signal.aborted?visit.gate:undefined;
}

/** @param {Point} gate @param {{x:number|null,y:number|null,z:number|null}|null} point */
function inside(gate,point){
  return !!point&&point.x!==null&&point.y!==null&&point.z!==null&&
    Math.floor(point.x)===gate.x&&Math.floor(point.z)===gate.z&&Math.abs(point.y-gate.y)<0.001;
}

/** @param {Domain} domain @param {Context} context @param {Point} point @returns {Entrance|null} */
function entrance(domain,context,{x,y,z}){
  const foot=domain.worldPort.readBlock({x,y,z},context),head=domain.worldPort.readBlock({x,y:y+1,z},context);
  const row=foot.value;
  if(!row||row.rule?.name!=='minecraft:nether_portal'||head.value?.stateId!==row.stateId||
    foot.stateRevision!==head.stateRevision||foot.epoch!==context.epoch||foot.dimensionEpoch!==context.dimensionEpoch)return null;
  return Object.freeze({x,y,z,stateId:row.stateId});
}

/** @param {Domain} domain @param {Context} context @param {Player} player @param {Request} request */
function findEntrance(domain,context,player,request){
  const {x,y,z}=player.position.position;
  if(x===null||y===null||z===null)return null;
  if(request.target)return entrance(domain,context,request.target);
  const radius=request.fixedPosition?0:4;
  const points=[];
  for(let dx=-radius;dx<=radius;dx++)for(let dz=-radius;dz<=radius;dz++){
    if(Math.hypot(dx,dz)>radius)continue;
    points.push({x:Math.floor(x)+dx,y:Math.floor(y),z:Math.floor(z)+dz});
  }
  /** @param {Point} p */
  const distance=p=>Math.hypot(p.x+0.5-x,p.z+0.5-z);
  for(const point of points.sort((a,b)=>distance(a)-distance(b))){
    if(context.signal.aborted||context.clock.nowMonoMs()>=context.deadlineMonoMs)break;
    const gate=entrance(domain,context,point);
    if(gate)return gate;
  }
  return null;
}

/** @param {Pick<Walking,'controls'|'getSession'|'motion'|'validate'|'subscribe'|'own'|'disown'> &
 * {getDomain:()=>Domain|null,onReady:(wake:()=>void)=>()=>void,reach:ReturnType<typeof import('./walkingControl.js').createWalkingControl>['reach']}} ports */
export function createPortalControl(ports){
  /** @type {Visit|null} */let active=null;
  function changed(){if(active){active.changed=true;active.stop();}}
  /** @param {Domain|null} domain @param {readonly import('../contracts/world-state.js').WorldBlockChange[]} rows */
  function observeBlocks(domain,rows){
    if(!active||domain!==active.domain||active.handed)return;
    const {x,y,z,stateId}=active.gate;
    if(rows.some(({position:p,stateId:id})=>p.x===x&&p.z===z&&(p.y===y||p.y===y+1)&&id!==stateId))changed();
  }
  /** @param {Domain|null} domain @param {number} x @param {number} z */
  function observeColumn(domain,x,z){
    if(active&&domain===active.domain&&!active.handed&&Math.floor(active.gate.x/16)===x&&Math.floor(active.gate.z/16)===z)changed();
  }

  /** 维度重建时旧角色仍在作用域中。先核实门内脚位，随后只观察新实体的绝对校正和同步完成。
   * @param {Context} context @returns {import('../scheduler/actionQueue.js').PortalObservation|null} */
  function observeTransition(context){
    const visit=active;
    if(!visit||visit.context!==context||visit.changed||visit.handed||!visit.entered||visit.touched===null||
       !visit.lease||visit.lease.state!=='granted'||visit.lease.ownerOperationRef!==context.operationRef||
       visit.domain!==ports.getDomain()||context.signal.aborted)return null;
    const now=context.clock.nowMonoMs(),session=ports.getSession(),transition=visit.domain.applyingDimensionChange();
    if(!transition||transition.destination!==visit.destination||session.state!=='synchronizing'||session.isolated||
      session.epoch!==context.epoch||session.sessionRef!==context.sessionRef||session.dimensionEpoch!==context.dimensionEpoch+1||
      session.executionGeneration!==context.executionGeneration+1||now<visit.touched||now-visit.touched>walkingPolicy.sampleLifetimeMs||
      now>=Math.min(context.deadlineMonoMs,visit.lease.expiresAtMonoMs))return null;
    const {source,domain,destination,gate,entered,receive}=visit,{before,sequence}=transition;
    const {sessionRef,epoch,dimensionEpoch,executionGeneration}=session;
    if(before.scope!==source.scope||before.identity.entityId!==source.identity.entityId||before.deathObserved||
       before.position.lastCorrection!==source.position.lastCorrection||before.abilities.gamemode!==0||
       !inside(gate,before.position.position)||!before.position.replyCompleted)return null;
    visit.handed=true;
    /** @type {ReturnType<Domain['applyingPositionCorrection']>} */let exit=null;
    function current(){
      const s=ports.getSession();
      return domain===ports.getDomain()&&s.sessionRef===sessionRef&&s.epoch===epoch&&
        s.dimensionEpoch===dimensionEpoch&&s.executionGeneration===executionGeneration+1&&!s.isolated;
    }
    function arrival(){
      const event=domain.applyingPositionCorrection();
      if(exit||!event||event.flags&7||event.sequence<=sequence||!current()||
          ports.getSession().state!=='synchronizing')return false;
      exit=event;
      return true;
    }
    /** @type {import('../contracts/action-result.js').ActionResult|null} */let candidate=null;
    let committed=false;
    function poll(){
      if(!exit||committed)return null;
      const state=ports.getSession();
      if(!current())throw new Error('传送门所属连接已变化。');
      if(state.state==='synchronizing')return null;
      const player=domain.playerPort.snapshot(),position=player.position,correction=position.lastCorrection;
      if(state.state!=='ready'||state.dimensionRef!==destination||player.scope.epoch!==context.epoch||
        player.scope.sessionRef!==context.sessionRef||player.scope.dimensionEpoch!==state.dimensionEpoch||
        player.scope.configurationEpoch!==source.scope.configurationEpoch||player.scope.entityRevision!==source.scope.entityRevision+1||
        player.identity.entityId!==source.identity.entityId||player.identity.resolvedDimension.dimensionRef!==destination||
        player.deathObserved||player.abilities.gamemode!==0||correction?.sequence!==exit.sequence||
        correction.teleportId!==exit.teleportId||correction.x!==exit.x||correction.y!==exit.y||correction.z!==exit.z)
        throw new Error('传送门出口来源不匹配。');
      if(!position.replyCompleted||!player.coverage.player)return null;
      const point={x:correction.x,y:correction.y,z:correction.z};
      if(context.clock.nowMonoMs()>=context.deadlineMonoMs)throw new Error('传送门出口未确认。');
      candidate=createActionResult('achieved',{.../** @type {object} */(entered.data),
        arrived:true,position:point,message:portalArrivalMessage(destination)});
      return candidate;
    }
    /** @param {import('../contracts/action-result.js').ActionResult} result */
    function commit(result){
      if(!candidate||candidate!==result||committed||!current()||context.clock.nowMonoMs()>=context.deadlineMonoMs)return false;
      committed=true;
      return receive(destination,/** @type {{position:Point}} */(candidate.data).position);
    }
    return Object.freeze({context,entered,arrival,poll,listen:ports.onReady,commit});
  }

  /** @param {Request} request @param {Context} context @param {Receive} receive */
  async function traverse(request,context,receive){
    let sent=false;
    /** @param {string} message @param {boolean} [unknown] */
    const stop=(message,unknown=false)=>createActionResult(unknown?'unknown':sent?'partial':'unmet',
      {arrived:false,position:null,sentToServer:sent,message});
    const domain=ports.getDomain(),session=ports.getSession(),destination=otherDimension(session.dimensionRef);
    if(active||!domain||session.state!=='ready'||!ports.validate(context).valid)return stop('请等待角色与世界同步。');
    if(!destination||request.dimension&&request.dimension!==destination)return stop('下界传送门只连通主世界与下界，请核对当前和目标维度。');
    const source=domain.playerPort.snapshot();
    if(!source.coverage.player||source.deathObserved||source.abilities.gamemode!==0||!source.position.replyCompleted||
      source.identity.resolvedDimension.dimensionRef!==session.dimensionRef||domain.entityPort.passenger()?.ride||
      domain.inventoryPort.window()?.window!==null)return stop('请在生存模式下下车、关窗并等待脚位同步。');
    let gate;
    try{gate=findEntrance(domain,context,source,request);}catch{gate=null;}
    if(!gate)return stop('未找到可用的下界传送门，请靠近后指定门内底格坐标。');
    /** @type {Visit} */
    const visit={domain,source,destination,gate,context,changed:false,handed:false,touched:null,entered:null,lease:null,receive,stop:()=>{}};
    active=visit;entries.set(context,visit);
    const live=()=>!visit.changed&&domain===ports.getDomain()&&ports.validate(context).valid&&
      domain.inventoryPort.window()?.window===null&&!domain.entityPort.passenger()?.ride&&
      entrance(domain,context,visit.gate)?.stateId===visit.gate.stateId;
    let owned=false;
    try{
      if(!inside(gate,source.position.position)){
        if(request.fixedPosition)return stop('指定原地通行时，角色须已站在目标传送门内。');
        const walked=await ports.reach({x:gate.x+0.5,y:gate.y,z:gate.z+0.5},context);
        sent=/** @type {{sentToServer:boolean}} */(walked.data).sentToServer;
        if(walked.outcome!=='achieved'){
          const output=stop('未能走入目标传送门，请检查脚位和路线。',walked.outcome==='unknown');
          return createActionResult(output.outcome,output.data,cleanup=>settleActionResult(walked,cleanup).outcome==='unknown'?
            stop('走入传送门的移动结果未确认。',true):output);
        }
      }
      if(!live())return stop('传送门或所在世界已经变化，请重新查看。');
      const acquired=ports.controls.acquire(['motion'],context);
      if(acquired.status!=='granted')return stop('移动控制正被占用，请在门外重新查看。');
      visit.lease=acquired.lease;
      const entered=createActionResult('partial',{arrived:false,position:null,sentToServer:sent,message:'已进入传送门，等待确认出口。'});
      return await new Promise(/** @param {(value:typeof entered)=>void} resolve */resolve=>{
        let done=false,unsubscribe=()=>{},cancel=()=>{};
        function finish(){
          if(done)return;
          done=true;cancel();unsubscribe();context.signal.removeEventListener('abort',finish);
          resolve(visit.handed?entered:stop('未确认跨维度抵达，请检查角色的当前维度和脚位。',visit.touched!==null));
        }
        function check(){
          try{
            const player=visit.domain.playerPort.snapshot(),motion=ports.motion();
            if(!live()||player.scope!==source.scope||player.deathObserved||player.abilities.gamemode!==0||
               player.position.lastCorrection!==source.position.lastCorrection||!player.position.replyCompleted||
               !inside(visit.gate,player.position.position)||!inside(visit.gate,motion.lastSent)||motion.uncertain||
               acquired.status!=='granted'||acquired.lease.state!=='granted'||
               context.clock.nowMonoMs()>=acquired.lease.expiresAtMonoMs)return finish();
            visit.entered=entered;visit.touched=context.clock.nowMonoMs();
          }catch{finish();}
        }
        visit.stop=finish;
        try{
          ports.own(context,finish);owned=true;
          context.signal.addEventListener('abort',finish,{once:true});
          cancel=context.clock.scheduleAt(context.deadlineMonoMs,finish);
          unsubscribe=ports.subscribe(check);check();
        }catch{finish();}
      });
    }catch{return stop('无法完成传送，请重新查看传送门和脚位。',sent||visit.touched!==null);}
    finally{
      entries.delete(context);active=null;
      if(owned)ports.disown(context);
      if(visit.lease)ports.controls.release(visit.lease,context);
    }
  }
  return Object.freeze({traverse,observeBlocks,observeColumn,observeTransition});
}
