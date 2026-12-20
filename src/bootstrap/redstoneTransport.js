import { readOrderedWriteAttempt } from '../adapters/minecraft/orderedPacketSender.js';
import { createActionResult } from '../contracts/action-result.js';
import { redstoneReasons } from '../contracts/redstone.js';
import { mechanismValue, planRedstone, sameMechanism } from './redstoneControl.js';

/** @typedef {import('../contracts/kernel.js').Position} Position */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').CleanupContext} Cleanup */
/** @typedef {import('../contracts/kernel.js').WorldReadContext} Read */
/** @typedef {import('../contracts/kernel.js').ControlLease} Lease */
/** @typedef {import('../contracts/effects.js').EffectIntent} Intent */
/** @typedef {import('../contracts/block-rules.js').BlockStateRule} Rule */
/** @typedef {import('../contracts/redstone.js').RedstoneRequest} Request */
/** @typedef {import('../contracts/redstone.js').RedstoneValue} Value */
/** @typedef {import('../contracts/redstone.js').RedstoneData} Data */
/** @typedef {import('../world/blockInteractionRay.js').Hit} Hit */
/** @typedef {import('./blockInteractionTransport.js').Domain} Domain */
/** @typedef {import('./blockInteractionTransport.js').Game} Game */
/** @typedef {typeof import('./blockInteractionTransport.js').pickBlockTarget} Pick */
/** @typedef {{reserve:(context:Context,lease:Lease)=>object,release:(token:object,settled:boolean)=>unknown,
 * validate:(token:object,cleanup:Cleanup)=>boolean,send:(ref:string,token:object,cleanup:Cleanup)=>Promise<void>}} LeverRecovery */
/** @typedef {{before:Rule,goal:Value,hit:Hit,sequence:number,packet:Readonly<{name:string,params:Record<string,any>}>,
 * floor:number,entered:boolean,sent:boolean,uncertain:boolean,ack:boolean,effect:object|null,
 * receipt:{rule:Rule,revision:number}|null,confirmed:boolean,reset:boolean}} Click */
/** @typedef {{context:Context,lease:Lease,domain:Domain,game:Game,request:Request,target:Position,ref:string,permit?:(()=>boolean),
 * plan:import('./redstoneControl.js').Plan,rule:Rule,after:Value|null,scope:import('../contracts/inventory-window.js').WindowScope,
 * generation:number,mainSlot:number,hit:Hit|null,click:Click|null,sent:boolean|null,confirmed:number,pulses:number,
 * view?:{yaw:number,pitch:number,correction:ReturnType<Domain['playerPort']['snapshot']>['position']['lastCorrection']},
 * restored:boolean|null,reason:string|null,wake:()=>void,token:object|null,activation:Click|null,awaitingCleanup:boolean,
 * recovery:{cleanup:Cleanup,read:Read}|null,invalid:boolean}} Work */
const resources=Object.freeze(/** @type {import('../contracts/kernel.js').ControlResource[]} */(['hand','view','window']));

/** @param {Hit} hit */
function cursor(hit){
  return {cursorX:Math.fround(hit.point.x-hit.position.x),cursorY:Math.fround(hit.point.y-hit.position.y),
    cursorZ:Math.fround(hit.point.z-hit.position.z)};
}
/** @param {Hit} a @param {Hit} b */
function sameHit(a,b){
  const x=cursor(a),y=cursor(b);
  return a.direction===b.direction&&a.inside===b.inside&&x.cursorX===y.cursorX&&x.cursorY===y.cursorY&&x.cursorZ===y.cursorZ;
}
/** @param {Work} w */
function deadline(w){return w.recovery?.cleanup.cleanupDeadlineMonoMs??Math.min(w.context.deadlineMonoMs,w.lease.expiresAtMonoMs);}
/** @param {Work} w */
function read(w){return w.recovery?.read??w.context;}
/** @param {Work} w */
function interruption(w){
  if(read(w).signal.aborted)return read(w).signal.reason==='deadline'?'expired':'cancelled';
  return w.context.clock.nowMonoMs()>=deadline(w)?'expired':null;
}
/** @param {Work} w @param {string} reason */
function stop(w,reason){w.reason??=reason;w.invalid=true;w.wake();}
/** 下降沿在编码时就会替换当前点击，只有证实未写出时才能沿用原上升沿的确认与命中。
 * @param {Work} w */
function resetSource(w){
  const source=w.activation,last=w.click;
  if(!source?.confirmed||source.goal!==true||source.receipt?.rule.stateId!==w.rule.stateId||w.after!==true||!last)return null;
  if(last!==source&&(last.goal!==false||last.sent||last.uncertain))return null;
  return source;
}
/** @param {Work} w @param {()=>boolean} ready @param {number} [end] */
async function wait(w,ready,end=deadline(w)){
  const {clock,signal}=read(w);
  if(ready()||w.invalid||interruption(w))return;
  let wake=()=>{};
  const pending=new Promise(/** @param {(value?:void)=>void} done */done=>{wake=done;});
  const cancel=clock.scheduleAt(Math.min(end,deadline(w)),wake);
  w.wake=()=>{if(w.invalid||ready())wake();};
  signal.addEventListener('abort',wake,{once:true});
  try{if(!signal.aborted&&!ready()&&!w.invalid)await pending;}
  finally{signal.removeEventListener('abort',wake);w.wake=()=>{};cancel();}
}

/** @param {import('./blockInteractionTransport.js').BlockInteractionPorts} ports @param {Pick} pick
 * @param {(issuer:object)=>number|null} nextSequence @param {()=>boolean} menuBusy */
export function createRedstoneTransport(ports,pick,nextSequence,menuBusy){
  /** @type {Work|null} */let active=null;
  /** @type {WeakMap<Intent,{work:Work,click:Click}>} */const bindings=new WeakMap();

  /** @param {Work} w */
  function current(w){
    if(active!==w||w.invalid||w.domain!==ports.getDomain()||w.game.issuerPort!==ports.getGame()?.issuerPort||interruption(w))return false;
    if(!w.recovery)return w.lease.state==='granted'&&ports.validate(w.context,w.lease,resources);
    const {cleanup}=w.recovery;
    return !!w.token&&cleanup.operationRef===w.context.operationRef&&cleanup.sessionRef===w.context.sessionRef&&
      cleanup.epoch===w.context.epoch&&cleanup.dimensionEpoch===w.context.dimensionEpoch&&cleanup.clock===w.context.clock&&
      ports.leverRecovery?.validate(w.token,cleanup)===true;
  }
  /** @param {Read} context */
  function validResetRead(context){
    const w=active;
    return !!w?.recovery&&w.recovery.read===context&&current(w);
  }
  /** @param {Work} w */
  function handRefusal(w){
    const window=w.domain.inventoryPort.window(),player=w.domain.playerPort.snapshot();
    if(!window||window.scope!==w.scope||window.generation!==w.generation||window.window!==null)return 'windowInUse';
    if(player.deathObserved||player.abilities.gamemode!==0)return 'survivalRequired';
    const pos=player.position.position;
    if(w.view&&(w.view.correction!==player.position.lastCorrection||w.view.yaw!==pos.yaw||w.view.pitch!==pos.pitch))return 'viewUnavailable';
    if(player.metadataFlags.living.usingItemRequested||ports.canUseHand?.()===false)return 'secondaryUse';
    const main=w.domain.inventoryPort.equipment().slots?.main;
    if(!main||main.slot!==w.mainSlot||main.item.kind!=='empty')return 'handChanged';
    return null;
  }
  /** @param {Work} w @param {boolean} aim */
  function ray(w,aim){
    return pick(w.domain,w.target,read(w),aim,ports.trig,{face:w.request.face,canUseHand:ports.canUseHand,requireVisible:true});
  }
  /** @param {Work} w @param {Click} click */
  function qualified(w,click){
    if(w.permit&&!w.permit())return false;
    if(w.click!==click||click.entered||!current(w)||handRefusal(w)||click.reset!==!!w.recovery)return false;
    if(w.plan.holdMs&&click.goal===true&&w.context.clock.nowMonoMs()+w.plan.holdMs>=deadline(w)){
      w.reason='expired';return false;
    }
    const aimed=ray(w,false);
    return aimed.mode===0&&!!aimed.hit&&aimed.hit.stateId===click.before.stateId&&sameHit(aimed.hit,click.hit)&&
      ports.viewReady(aimed.yaw,aimed.pitch)&&current(w)&&!handRefusal(w)&&w.click===click&&!click.entered;
  }
  /** @param {Intent} intent @param {Context} context */
  function valid(intent,context){
    const b=bindings.get(intent);
    try{return !!b&&!b.click.reset&&b.work.context===context&&qualified(b.work,b.click);}catch{return false;}
  }
  /** @param {Intent} intent @param {Context} context */
  function encode(intent,context){
    const b=bindings.get(intent);
    if(!b||!valid(intent,context))throw new Error('机关或命中条件已变化。');
    return b.click.packet;
  }
  /** @param {Intent} intent @param {(intent:Intent)=>unknown} writer */
  function write(intent,writer){
    const b=bindings.get(intent);
    if(!b)throw new Error('机关操作缺少命中资格。');
    const {work:w,click:c}=b;
    const floor=w.domain.worldPort.receiveSequence();
    if(!qualified(w,c)||w.domain.worldPort.receiveSequence()!==floor||!current(w))throw new Error('机关操作写出前目标已变化。');
    c.floor=floor;c.entered=true;
    try{
      const receipt=writer(intent);
      c.sent=readOrderedWriteAttempt(receipt)===true;
      if(!c.sent)throw new Error('缺少机关交互的实际写入收据。');
      w.sent=true;
      return receipt;
    }catch(error){
      c.uncertain=readOrderedWriteAttempt(error)??true;
      if(c.uncertain&&!w.sent)w.sent=null;
      throw error;
    }
  }
  /** @param {Work} w */
  function confirm(w){
    const c=w.click;
    if(!c||c.confirmed||!c.sent||!c.effect||!c.ack||!c.receipt||!current(w))return;
    const snapshot=w.domain.worldPort.readBlock(w.target,read(w)).value;
    if(!snapshot||snapshot.stateId!==w.rule.stateId||!current(w))return;
    if(!ports.confirm(c.effect,w.ref,c.receipt.revision))return;
    c.confirmed=true;w.confirmed++;
    if(w.plan.pulses){
      w.restored=w.after===false;
      w.activation=w.plan.kind==='lever'&&c.goal===true?c:null;
    }
    w.wake();
  }
  /** @param {Intent} intent @param {Context|Cleanup} context @param {boolean} uncertain */
  function submitted(intent,context,uncertain){
    const b=bindings.get(intent);
    if(!b||b.work.click!==b.click||context!==(b.work.recovery?.cleanup??b.work.context))return;
    const {work:w,click:c}=b;
    if(!c.effect&&(c.sent||c.uncertain))c.effect=ports.register(intent,w.context,uncertain);
    confirm(w);
  }
  /** @param {Domain|null} domain @param {number} sequence */
  function acknowledge(domain,sequence){
    const w=active,c=w?.click;
    if(!w||domain!==w.domain||!c?.entered||c.sequence!==sequence)return;
    try{c.ack=true;confirm(w);}catch{stop(w,'unavailableBlock');}
  }
  /** @param {Domain|null} domain @param {readonly import('../contracts/world-state.js').WorldBlockChange[]} changes @param {number} sequence */
  function observeBlocks(domain,changes,sequence){
    const w=active;if(!w||w.domain!==domain)return;
    try{
      for(const {position:p,stateId} of changes){
        if(p.x!==w.target.x||p.y!==w.target.y||p.z!==w.target.z||stateId===w.rule.stateId)continue;
        // 外部接管后不再认领变化，也不能把冲突发生时的样本冒充最终状态。
        if(w.invalid){w.after=null;return;}
        if(!current(w)){w.after=null;stop(w,'stale');return;}
        const sample=w.domain.worldPort.readBlock(w.target,read(w)),rule=sample.value?.rule,c=w.click;
        if(!rule||rule.stateId!==stateId||!sameMechanism(w.rule,rule,w.plan.kind)){
          w.after=null;stop(w,'targetChanged');return;
        }
        const next=mechanismValue(rule,w.plan.kind),prior=w.after;
        w.rule=rule;w.after=next;
        if(next===prior)continue;
        if(c?.entered&&!c.receipt&&sequence>c.floor&&next===c.goal){
          c.receipt={rule,revision:sample.stateRevision};
        }else if(w.plan.kind==='button'&&w.plan.pulses&&prior===true&&next===false&&c?.receipt){
          w.restored=c.confirmed?true:null;
        }else{stop(w,'targetChanged');return;}
      }
      confirm(w);w.wake();
    }catch{stop(w,'unavailableBlock');}
  }
  /** @param {Domain|null} domain @param {number} x @param {number} z */
  function observeColumn(domain,x,z){
    const w=active;
    if(w&&w.domain===domain&&Math.floor(w.target.x/16)===x&&Math.floor(w.target.z/16)===z){
      w.after=null;stop(w,'columnChanged');
    }
  }
  /** @param {Domain|null} domain */
  function observeWindow(domain){
    const w=active;if(!w||domain!==w.domain)return;
    try{const reason=handRefusal(w);if(reason)stop(w,reason);}catch{stop(w,'handChanged');}
  }

  /** @param {Work} w @param {Value} goal @param {Hit} hit @param {boolean} reset @returns {Click|null} */
  function newClick(w,goal,hit,reset){
    const sequence=nextSequence(w.game.issuerPort);if(sequence===null)return null;
    const packet=Object.freeze({name:'block_place',params:Object.freeze({hand:0,location:w.target,direction:hit.direction,
      ...cursor(hit),insideBlock:hit.inside,sequence})});
    return {goal,hit,sequence,packet,reset,before:w.rule,floor:0,entered:false,sent:false,uncertain:false,
      ack:false,effect:null,receipt:null,confirmed:false};
  }
  /** @param {Work} w @param {Value} goal */
  async function click(w,goal){
    if(!current(w))return false;
    const refusal=handRefusal(w);if(refusal){stop(w,refusal);return false;}
    const aimed=ray(w,false),hit=aimed.hit;
    if(!hit||aimed.mode!==0||hit.stateId!==w.rule.stateId||!ports.viewReady(aimed.yaw,aimed.pitch)||
      w.hit&&w.plan.kind==='lever'&&!sameHit(w.hit,hit)){stop(w,aimed.reason??'targetChanged');return false;}
    if(w.plan.holdMs&&goal===true&&w.context.clock.nowMonoMs()+w.plan.holdMs>=deadline(w)){
      w.reason='expired';return false;
    }
    if(w.plan.kind==='lever'&&w.plan.pulses&&!w.view){
      w.view={yaw:aimed.yaw,pitch:aimed.pitch,correction:w.domain.playerPort.snapshot().position.lastCorrection};
    }
    w.hit=hit;
    const c=newClick(w,goal,hit,false);
    if(!c){stop(w,'sequenceExhausted');return false;}
    w.click=c;
    const intent=w.game.issuerPort.issueIntent({kind:'interact',targetRef:w.ref,expectedRevision:null},w.context);
    bindings.set(intent,{work:w,click:c});
    try{await w.game.send(intent,w.context,w.lease);}
    catch(error){
      c.uncertain||=readOrderedWriteAttempt(error)===true;
      if(c.uncertain&&!w.sent)w.sent=null;
      submitted(intent,w.context,true);
    }
    if(c.sent)await wait(w,()=>c.confirmed);
    return c.confirmed;
  }
  /** @param {Work} w @param {number} ms */
  async function hold(w,ms){
    const end=w.context.clock.nowMonoMs()+ms;
    await wait(w,()=>false,end);
    return current(w)&&w.context.clock.nowMonoMs()>=end;
  }
  /** @param {Work} w */
  async function execute(w){
    for(const goal of w.plan.goals)if(!await click(w,goal))return false;
    for(let index=0;index<w.plan.pulses;index++){
      if(index&&!await hold(w,w.plan.intervalMs))return false;
      if(!await click(w,true))return false;
      if(w.plan.kind==='lever'){
        if(!await hold(w,w.plan.holdMs)||!await click(w,false))return false;
      }else{
        await wait(w,()=>w.restored===true);
        if(!w.restored)return false;
      }
      w.pulses++;
    }
    return !w.invalid;
  }

  /** @param {Work} w @param {boolean} done @param {boolean} [uncertain] */
  function result(w,done,uncertain=false){
    const c=w.click;
    const unknown=uncertain||!!c&&(c.sent||c.uncertain)&&!c.confirmed;
    const reason=unknown?'unconfirmed':w.reason??(done?null:interruption(w)??'notSent');
    /** @type {Data} */const data={position:w.target,operation:w.request.operation,block:w.rule.name,
      hand:w.hit?'main':null,face:w.hit?.face??null,before:w.plan.initial,after:unknown&&!c?.receipt?null:w.after,
      sentToServer:w.sent,confirmedInteractions:w.confirmed,completedPulses:w.pulses,handStatus:'unchanged',
      restored:w.plan.pulses&&(unknown||w.after===null)?null:w.restored,reason:reason===null||redstoneReasons.includes(reason)?reason:'notReady'};
    return createActionResult(unknown?'unknown':!reason?'achieved':w.confirmed?'partial':'unmet',data);
  }

  /** 先确认可见的真实首命中，再读取目标状态。只读预检不使用手，也不改变视角。
   * @param {Domain} domain @param {Request} request @param {Position} target @param {Context} context */
  function preview(domain,request,target,context){
    const aim=pick(domain,target,context,true,ports.trig,{face:request.face,requireVisible:true});
    if(!aim.hit||aim.mode!==0)return {reason:aim.reason??'targetChanged',rule:null,plan:null,aim};
    const rule=domain.worldPort.readBlock(target,context).value?.rule;
    if(!rule||rule.stateId!==aim.hit.stateId)return {reason:'targetChanged',rule:null,plan:null,aim};
    return {...planRedstone(request,rule),rule,aim};
  }
  /** @param {Request} request @param {Context} context @returns {number|null} */
  function redstoneNeedsHand(request,context){
    const domain=ports.getDomain(),win=domain?.inventoryPort.window();
    if(!domain||!win||win.window||request.hand==='off'||active||menuBusy()||context.signal.aborted||
      context.clock.nowMonoMs()>=context.deadlineMonoMs)return null;
    const player=domain.playerPort.snapshot();
    if(player.deathObserved||player.abilities.gamemode!==0||player.metadataFlags.living.usingItemRequested)return null;
    const {x,y,z}=request;
    const {plan,rule}=preview(domain,request,{x,y,z},context);
    return plan&&rule&&(plan.goals.length||plan.pulses)&&context.clock.nowMonoMs()+plan.holdMs<context.deadlineMonoMs?rule.stateId:null;
  }
  /** @param {Request} request @param {Context} context @param {Lease} lease @param {(yaw:number,pitch:number)=>Promise<boolean>} orient
   * @param {()=>boolean} [permit] */
  async function redstone(request,context,lease,orient,permit){
    const target=Object.freeze({x:request.x,y:request.y,z:request.z});
    /** @param {string} reason @param {string|null} [block] */
    function reject(reason,block=null){
      /** @type {Data} */const data={position:target,block,operation:request.operation,hand:null,face:null,before:null,after:null,
        sentToServer:false,confirmedInteractions:0,completedPulses:0,restored:null,handStatus:'unchanged',reason};
      return createActionResult('unmet',data);
    }
    const domain=ports.getDomain(),game=ports.getGame();
    if(!domain||!game||active||menuBusy()||!ports.validate(context,lease,resources))return reject('notReady');
    const win=domain.inventoryPort.window();
    if(!win||win.window)return reject('windowInUse');
    const player=domain.playerPort.snapshot();
    if(player.deathObserved||player.abilities.gamemode!==0)return reject('survivalRequired');
    const {plan,reason,rule,aim}=preview(domain,request,target,context);
    if(!plan||!rule)return reject(reason&&redstoneReasons.includes(reason)?reason:'unavailableBlock',rule?.name);
    const main=domain.inventoryPort.equipment().slots?.main;
    /** @type {Work} */const w={context,lease,domain,game,request,target,permit,ref:'block:'+target.x+','+target.y+','+target.z,
      plan,rule,after:plan.initial,scope:win.scope,generation:win.generation,mainSlot:main?.slot??-1,hit:null,click:null,
      sent:false,confirmed:0,pulses:0,restored:null,reason:null,wake:()=>{},token:null,activation:null,
      awaitingCleanup:false,recovery:null,invalid:false};
    // 1.21.1 的默认方块交互仅由主手触发。
    if(request.hand==='off')return reject('handUnsupported',rule.name);
    if(!plan.goals.length&&!plan.pulses)return result(w,true);
    if(context.clock.nowMonoMs()+plan.holdMs>=deadline(w))return reject('expired',rule.name);
    if(!main||main.item.kind!=='empty')return reject('handOccupied',rule.name);
    active=w;
    let done=false;
    try{
      const refusal=handRefusal(w);
      if(refusal)stop(w,refusal);
      else if(!await orient(aim.yaw,aim.pitch))stop(w,interruption(w)??'viewUnavailable');
      else if(current(w)){
        if(plan.pulses&&plan.kind==='lever'){
          if(!ports.leverRecovery)stop(w,'restoreUnavailable');
          else w.token=ports.leverRecovery.reserve(context,lease);
        }
        if(!w.invalid)done=await execute(w);
      }
    }catch{w.reason??=interruption(w)??'notReady';}
    w.reason??=done?null:interruption(w)??'notSent';
    if(w.token&&resetSource(w)&&!w.invalid){
      w.awaitingCleanup=true;
      const draft=result(w,false);
      return createActionResult(draft.outcome,draft.data,summary=>result(w,false,!!summary.unknownEffects?.length));
    }
    active=null;
    if(w.token)ports.leverRecovery?.release(w.token,true);
    return result(w,done);
  }

  /** 复位仅针对本次已确认从低到高、仍未发出下降沿的拉杆。 */
  /** @param {object} token @param {Cleanup} cleanup @param {string|null} [target] */
  function validReset(token,cleanup,target){
    const w=active;
    try{
      return !!w&&w.token===token&&w.recovery?.cleanup===cleanup&&w.plan.kind==='lever'&&w.plan.initial===false&&
        !!resetSource(w)&&!!w.click?.reset&&!w.click.entered&&(target===undefined||target===w.ref)&&
        qualified(w,w.click);
    }catch{return false;}
  }
  /** @param {Intent} intent @param {object} token @param {Cleanup} cleanup */
  function bindReset(intent,token,cleanup){
    const w=active;
    if(!w?.click||intent.kind!=='interact'||!validReset(token,cleanup,intent.targetRef))throw new Error('复位缺少本次拉杆的确认。');
    bindings.set(intent,{work:w,click:w.click});
  }
  /** @param {Intent} intent @param {Cleanup} cleanup */
  function encodeReset(intent,cleanup){
    const b=bindings.get(intent);
    if(!b?.work.token||b.click!==b.work.click||!validReset(b.work.token,cleanup,intent.targetRef))throw new Error('拉杆复位资格已失效。');
    return b.click.packet;
  }
  /** @param {Context} context @param {Cleanup} cleanup */
  async function cleanup(context,cleanup){
    const w=active,port=ports.leverRecovery;
    if(!w||w.context!==context||!w.token||!port||!w.awaitingCleanup||!context.signal.aborted||
      cleanup.operationRef!==context.operationRef||cleanup.clock!==context.clock||cleanup.sessionRef!==context.sessionRef||
      cleanup.epoch!==context.epoch||cleanup.dimensionEpoch!==context.dimensionEpoch)return;
    w.awaitingCleanup=false;
    try{
      const source=resetSource(w);
      if(w.invalid||!source)return;
      const read=Object.freeze({sessionRef:context.sessionRef,epoch:context.epoch,dimensionEpoch:context.dimensionEpoch,
        executionGeneration:context.executionGeneration,clock:cleanup.clock,signal:cleanup.signal,deadlineMonoMs:cleanup.cleanupDeadlineMonoMs});
      w.recovery={cleanup,read};
      if(!current(w)||handRefusal(w))return;
      const c=newClick(w,false,source.hit,true);
      if(!c)return;
      w.click=c;
      if(!validReset(w.token,cleanup,w.ref))return;
      await port.send(w.ref,w.token,cleanup);
      if(c.sent)await wait(w,()=>c.confirmed);
    }catch{w.reason??='restoreUnavailable';}
    finally{
      w.recovery=null;
      active=null;
      port.release(w.token,true);
    }
  }
  return Object.freeze({redstone,redstoneNeedsHand,busy:()=>active!==null,owns:(/** @type {Intent} */intent)=>bindings.has(intent),
    valid,encode,write,submitted,acknowledge,observeBlocks,observeColumn,observeWindow,
    validResetRead,validReset,bindReset,encodeReset,cleanup});
}
