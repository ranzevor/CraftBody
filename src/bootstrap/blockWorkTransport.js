import { createWorkActivity } from '../safety/workActivity.js';
import { formatBlockState } from '../contracts/block-work.js';
import { inventoryTransactionSnapshot } from '../inventory/inventoryTransactionSnapshot.js';
import { inventoryStackState, sameInventoryItem, sameInventoryStackState, countMatchingInventory } from '../inventory/inventoryItem.js';
import { readOrderedWriteAttempt } from '../adapters/minecraft/orderedPacketSender.js';
import { pickBlockTarget } from './blockInteractionTransport.js';

/** @typedef {import('./blockInteractionTransport.js').Domain} Domain */
/** @typedef {import('./blockInteractionTransport.js').Game} Game */
/** @typedef {import('./blockWorkControl.js').BlockWorkSpec} Spec */
/** @typedef {import('../contracts/block-work.js').BlockWorkResult} Result */
/** @typedef {import('../contracts/kernel.js').Position} Position */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').ControlLease} Lease */
/** @typedef {import('../contracts/kernel.js').CleanupContext} Cleanup */
/** @typedef {import('../contracts/kernel.js').ContextValidationResult} Validity */
/** @typedef {import('../contracts/effects.js').EffectIntent} Intent */
/** @typedef {import('../contracts/effects.js').ConstructionClaim} Claim */
/** @typedef {import('../world/blockInteractionRay.js').Hit} Hit */
/** @typedef {import('../contracts/world-state.js').WorldBlockValue} Block */
/** @typedef {'start'|'finish'|'place'} Step */
/** @typedef {{kind:Step,work:Work,intent:Intent,sequence:number,claim:Claim|null,issuing:boolean,packet:Readonly<{name:string,params:Record<string,unknown>}>,
 * entered:boolean,sent:boolean,uncertain:boolean,ack:boolean,floor:number,materialCount?:number,materialScope?:object}} Frame */
/** @typedef {{spec:Spec,context:Context,lease:Lease,game:Game,domain:Domain,scope:object,windowGeneration:number,before:Block,revision:number,ref:string,
 * hit:Hit|null,candidate:Spec['candidates'][number]|null,step:Frame|null,start:Frame|null,final:Frame|null,instant:boolean,progress:number,ready:boolean,
 * actual:{txn:object,evidence:object,paused:boolean}|null,receipt:{block:Block,revision:number}|null,after:Block|null,consumed:number|null,lastMaterialSequence:number,
 * effect:object|null,confirmed:boolean,reason:string|null,wake:()=>void,recovery:object|null,abortSent:boolean,abortEntered:boolean}} Work */
/** @typedef {{clock:import('../contracts/kernel.js').ClockPort,getDomain:()=>Domain|null,getGame:()=>Game|null,
 * viewReady:(yaw:number,pitch:number)=>boolean,trig:import('../world/blockInteractionRay.js').Trig,nextSequence:(issuer:object)=>number|null,
 * validate:(context:Context,lease:Lease,kind:'dig'|'place')=>boolean,register:(intent:Intent,context:Context,uncertain:boolean)=>object,
 * confirm:(effect:object,ref:string,revision:number)=>boolean,reserve:(context:Context,lease:Lease)=>object,
 * validateRecovery:(reservation:object,cleanup:Cleanup)=>Validity,release:(reservation:object,settled:boolean)=>unknown,
 * sendAbort:(ref:string,claim:object,cleanup:Cleanup)=>Promise<void>}} Ports */

/** @param {Position} a @param {Position} b */
function sameCell(a,b){return a.x===b.x&&a.y===b.y&&a.z===b.z;}
/** @param {Hit} hit */
function cursor(hit){return {cursorX:Math.fround(hit.point.x-hit.position.x),cursorY:Math.fround(hit.point.y-hit.position.y),cursorZ:Math.fround(hit.point.z-hit.position.z)};}

/** 工作使用当前角色的服务端世界镜像和一次性发送资格。 @param {Ports} ports */
export function createBlockWorkTransport(ports){
  /** @type {WeakMap<Intent,Frame>} */const frames=new WeakMap();
  /** @type {WeakMap<object,Work>} */const reservations=new WeakMap();
  /** @type {WeakMap<Context,Work>} */const abortOwners=new WeakMap();
  /** @type {WeakMap<Intent,{work:Work,cleanup:Cleanup}>} */const aborts=new WeakMap();
  /** @type {Work|null} */let pending=null;
  /** @type {{domain:Domain,scope:object,ground:boolean,correction:unknown,x:number|null,y:number|null,z:number|null}|null} */let ground=null;

  /** @param {Work} b */
  function sameOwner(b){
    return ports.getDomain()===b.domain&&ports.getGame()?.issuerPort===b.game.issuerPort&&b.domain.inventoryPort.window()?.scope===b.scope;
  }
  /** @param {Work} b */
  function live(b){
    const win=b.domain.inventoryPort.window();
    return pending===b&&sameOwner(b)&&win?.generation===b.windowGeneration&&win.window===null&&
      b.domain.playerPort.snapshot().abilities.gamemode===0&&!b.context.signal.aborted&&b.lease.state==='granted'&&
      ports.clock.nowMonoMs()<Math.min(b.context.deadlineMonoMs,b.lease.expiresAtMonoMs)&&ports.validate(b.context,b.lease,b.spec.kind);
  }
  /** @param {Work} b */
  function validHand(b){
    const win=b.domain.inventoryPort.window(),main=b.domain.inventoryPort.equipment().slots?.main;
    return win?.scope===b.scope&&win.generation===b.windowGeneration&&win.window===null&&main?.slot===b.spec.hand.slot&&
      sameInventoryStackState(inventoryStackState(main.item),b.spec.hand.before);
  }
  /** @param {Work} b @param {Hit} hit */
  function progress(b,hit){
    const sample=b.domain.playerPort.snapshot().position,pos=sample.position;
    const onGround=ground?.domain===b.domain&&ground.scope===b.scope&&ground.correction===sample.lastCorrection&&
      ground.x===pos.x&&ground.y===pos.y&&ground.z===pos.z?ground.ground:null;
    return b.spec.progress?.(b.domain,hit,onGround)??null;
  }
  /** @param {Work} b */
  function endActual(b){if(b.actual){activity.writePort.endActualWork(b.actual.txn);b.actual=null;}}
  /** @param {Work} work */
  function pauseActual(work){
    const actual=work.actual;
    if(actual&&!actual.paused){
      activity.writePort.pauseActualWork(actual.txn);
      actual.paused=true;
    }
  }
  /** @param {Work} b @param {string} reason */
  function stop(b,reason){b.reason??=reason;endActual(b);b.wake();}

  /** @param {Work} b @param {boolean} aim @param {Spec['candidates'][number]} candidate */
  function pick(b,aim,candidate){
    return pickBlockTarget(b.domain,candidate.position,b.context,aim,ports.trig,{face:candidate.face,
      ...(aim?{acceptHit:hit=>b.spec.preflight(b.domain,hit)}:{})});
  }
  /** @param {Work} b @param {Frame|null} frame */
  function refusal(b,frame){
    if(b.reason||!live(b))return b.reason??'stale';
    if(!validHand(b))return 'handChanged';
    const target=b.domain.worldPort.readBlock(b.spec.target,b.context).value;
    if(target?.stateId!==b.before.stateId||!b.candidate||!b.hit)return 'targetChanged';
    const ray=pick(b,false,b.candidate),hit=ray.hit;
    if(!hit||ray.mode!==0||hit.stateId!==b.hit.stateId||hit.direction!==b.hit.direction||hit.inside!==b.hit.inside)return ray.reason??'targetChanged';
    if(!ports.viewReady(ray.yaw,ray.pitch))return 'viewUnavailable';
    if(b.spec.kind==='place'){
      const point=cursor(hit),original=cursor(b.hit);
      if(point.cursorX!==original.cursorX||point.cursorY!==original.cursorY||point.cursorZ!==original.cursorZ)return 'targetChanged';
    }
    const rule=b.spec.preflight(b.domain,hit);if(rule)return rule;
    if(frame?.kind==='start'){
      const value=progress(b,hit);
      if(value===null||!(value>0))return 'digProgressUnavailable';
    }
    return live(b)&&validHand(b)?null:'stale';
  }
  /** @param {Claim} claim @param {Context} context */
  function validClaim(claim,context){
    const b=pending;if(!b||b.context!==context||!live(b)||b.reason||!b.step)return false;
    const f=b.step;
    if(f.claim===claim)return true;
    if(!f.issuing||f.claim!==null||claim.kind!==b.spec.kind||claim.targetRef!==b.ref||claim.expectedRevision!==b.revision||
      claim.planGeneration!==context.executionGeneration||claim.nodeRef!==f.intent.intentRef||claim.deadlineMonoMs!==Math.min(context.deadlineMonoMs,b.lease.expiresAtMonoMs))return false;
    f.claim=claim;return true;
  }
  /** @param {Intent} intent @param {Context} context */
  function valid(intent,context){
    try{
      const b=pending;
      if(intent.intentRef==='work')return !!b&&b.context===context&&intent.kind===b.spec.kind&&intent.targetRef===b.ref&&
        intent.expectedRevision===b.revision&&b.actual!==null&&refusal(b,null)===null;
      const f=frames.get(intent);
      if(!f||f.work!==b||b.step!==f||b.context!==context||f.entered)return false;
      const why=refusal(b,f);if(why){stop(b,why);return false;}return true;
    }catch{return false;}
  }
  /** @param {Intent} intent @param {Context} context */
  function encode(intent,context){
    const f=frames.get(intent);if(!f||!valid(intent,context))throw new Error('挖放请求缺少当前目标与主手资格。');
    return f.packet;
  }
  /** @param {Work} b @param {Cleanup} cleanup */
  function canAbort(b,cleanup){
    return !!b.recovery&&abortOwners.get(b.context)===b&&sameOwner(b)&&cleanup.operationRef===b.context.operationRef&&
      b.start?.sent===true&&!b.instant&&!b.final?.entered&&!b.abortEntered&&ports.validateRecovery(b.recovery,cleanup).valid;
  }
  /** @param {object} claim @param {Cleanup} cleanup @param {string|null} [target] */
  function validAbort(claim,cleanup,target){
    try{const b=reservations.get(claim);return !!b&&(target===undefined||target===b.ref)&&canAbort(b,cleanup);}catch{return false;}
  }
  /** @param {Intent} intent @param {object} claim @param {Cleanup} cleanup */
  function bindAbort(intent,claim,cleanup){
    const work=reservations.get(claim);
    if(!work||intent.kind!=='dig'||!validAbort(claim,cleanup,intent.targetRef))throw new Error('中止挖掘缺少原作业资格。');
    aborts.set(intent,{work,cleanup});
  }
  /** @param {Intent} intent @param {Cleanup} cleanup */
  function encodeAbort(intent,cleanup){
    const a=aborts.get(intent);if(!a||a.cleanup!==cleanup||!canAbort(a.work,cleanup))throw new Error('原挖掘清理已失效。');
    return {name:'block_dig',params:{status:1,location:a.work.spec.target,face:0,sequence:0}};
  }
  /** @param {Intent} intent @param {(intent:Intent)=>unknown} writer */
  function write(intent,writer){
    const a=aborts.get(intent);
    if(a){
      if(!canAbort(a.work,a.cleanup))throw new Error('原作业不能中止。');
      a.work.abortEntered=true;
      const receipt=writer(intent);a.work.abortSent=readOrderedWriteAttempt(receipt)===true;return receipt;
    }
    const f=frames.get(intent);
    const beforeSequence=f?.work.domain.worldPort.receiveSequence();
    if(!f||!valid(intent,f.work.context)||!f.claim)throw new Error('实际挖放写端拒绝过期目标。');
    const b=f.work;
    if(f.kind==='start'&&b.hit){
      const step=progress(b,b.hit);if(step===null||!(step>0))throw new Error('真实挖掘速度未取得。');
      b.instant=step>=1;if(b.instant)b.final=f;
    }
    if(f.kind==='place'&&(b.spec.crop||b.spec.guard)){
      const stack=b.spec.hand.before.stack,inventory=b.domain.inventoryPort.snapshot();
      const windows=b.domain.inventoryPort.window();
      if(!stack||!windows||windows.scope!==b.scope||inventory.lastFullSequence===null||inventoryStackState(inventory.cursor).count)
        throw new Error('放置前无法取得原手和背包数量。');
      // 库存和窗口分别保存实体范围，先核对五个身份字段，后续必须仍是同一份库存。
      f.materialScope=inventoryTransactionSnapshot(inventory,windows).scope;
      f.materialCount=countMatchingInventory(inventory,stack);
      if(f.materialCount<stack.count)throw new Error('原手与背包数量不符。');
    }
    // 最终包确定采集掉落或施工写出的起点，瞬挖以开始包为准。
    if(b.spec.guard&&b.final===f&&(beforeSequence===undefined||!b.spec.guard.begin(beforeSequence)))
      throw new Error('作业目标或原库存已经变化。');
    f.floor=b.domain.worldPort.receiveSequence();
    const before=b.domain.worldPort.readBlock(b.spec.target,b.context).value;
    if(before?.stateId!==b.before.stateId||f.floor!==beforeSequence||!live(b)||!validHand(b)||b.step!==f||f.entered||b.reason)throw new Error('发包前原作业或主手已经变化。');
    f.entered=true;
    try{
      const receipt=writer(intent);f.sent=readOrderedWriteAttempt(receipt)===true;
      if(!f.sent)throw new Error('缺少实际挖放写入收据。');
      return receipt;
    }catch(error){f.uncertain=readOrderedWriteAttempt(error)??true;throw error;}
  }
  /** @param {Intent} intent @param {Context} context @param {boolean} uncertain */
  function submitted(intent,context,uncertain){
    const f=frames.get(intent);if(!f||f.work.context!==context||(!f.sent&&!f.uncertain))return;
    const b=f.work;
    // 开始与完成包属于同一项地形操作。
    b.effect??=ports.register(intent,context,uncertain);check(b);
  }
  /** @param {Work} b */
  function observeMaterial(b){
    const f=b.final;
    if(b.spec.kind!=='place'||!f?.entered||b.consumed===1&&!b.spec.crop&&!b.spec.guard)return;
    const main=b.domain.inventoryPort.equipment().slots?.main;
    if(!main||main.slot!==b.spec.hand.slot){stop(b,'handChanged');return;}
    if(b.spec.crop||b.spec.guard){
      const inventory=b.domain.inventoryPort.snapshot(),stack=b.spec.hand.before.stack,held=inventoryStackState(main.item);
      const delta=stack?stack.count-held.count:-1;
      if(!stack||inventory.scope!==f.materialScope||inventoryStackState(inventory.cursor).count||f.materialCount===undefined||
        (delta!==0&&delta!==1)||b.consumed===1&&delta!==1||held.count>0&&!sameInventoryItem(held.stack,stack)||
        countMatchingInventory(inventory,stack)!==f.materialCount-delta){
        stop(b,'materialChanged');return;
      }
      if(b.consumed===1)return;
    }
    const source=main.item.source;
    if(source.slot!==main.slot||![0,-2].includes(source.windowId)||source.sequence<=Math.max(f.floor,b.lastMaterialSequence))return;
    b.lastMaterialSequence=source.sequence;
    const after=inventoryStackState(main.item),before=b.spec.hand.before;
    if(sameInventoryStackState(after,before))return;
    if(after.count===before.count-1&&(after.count===0||sameInventoryItem(after.stack,before.stack))){
      b.consumed=1;
      return;
    }
    stop(b,'materialChanged');
  }
  /** @param {Work} b */
  function check(b){
    try{
      const f=b.final;
      if(b.reason||b.confirmed)return;
      if(!live(b)){stop(b,'stale');return;}
      observeMaterial(b);
      if(b.reason||!f?.sent||!f.ack||!b.receipt||!b.effect||b.spec.kind==='place'&&b.consumed!==1)return;
      const latest=b.domain.worldPort.readBlock(b.spec.target,b.context).value;
      if(!latest||b.receipt.block.stateId!==latest.stateId||!b.spec.matchesBlock(latest)||!live(b))return;
      if(ports.confirm(b.effect,b.ref,b.receipt.revision)){b.confirmed=true;b.wake();}
    }catch{stop(b,'observationUnavailable');}
  }
  /** @param {Domain|null} domain @param {readonly import('../contracts/world-state.js').WorldBlockChange[]} changes @param {number} sequence */
  function observeBlocks(domain,changes,sequence){
    const b=pending;if(!b||domain!==b.domain||b.reason||b.confirmed)return;
    try{
      if(!live(b)){stop(b,'stale');return;}
      const f=b.final,hit=b.hit;
      for(const change of changes){
        if(!sameCell(change.position,b.spec.target)){
          if(hit&&sameCell(change.position,hit.position)&&change.stateId!==hit.stateId&&!f?.entered)stop(b,'targetChanged');
          continue;
        }
        const observed=domain.worldPort.readBlock(b.spec.target,b.context),block=observed.value;
        if(f?.entered&&sequence>f.floor){
          if(block?.stateId===change.stateId)b.after=block;
          if(change.stateId===b.before.stateId&&!b.receipt){
            // 原值纠正后出现的另一株作物或他人的挖收不能补作本次确认。
            if(b.spec.crop||b.spec.guard){stop(b,'targetChanged');return;}
            continue;
          }
          if(!block||block.stateId!==change.stateId||!b.spec.matchesBlock(block)){
            stop(b,'targetChanged');return;
          }
          b.receipt={block,revision:observed.stateRevision};
        }else if(change.stateId!==b.before.stateId){
          if(b.start?.entered&&sequence>b.start.floor&&block?.stateId===change.stateId)b.after=block;
          stop(b,'targetChanged');return;
        }
      }
      check(b);
    }catch{stop(b,'unavailableBlock');}
  }
  /** @param {Domain|null} domain @param {number} x @param {number} z */
  function observeColumn(domain,x,z){
    const b=pending;if(!b||domain!==b.domain)return;
    if([b.spec.target,b.hit?.position].some(p=>p&&Math.floor(p.x/16)===x&&Math.floor(p.z/16)===z))stop(b,'columnChanged');
  }
  /** @param {Domain|null} domain @param {number} sequence */
  function acknowledge(domain,sequence){
    const b=pending,f=b?.final;if(!b||domain!==b.domain||!f?.entered||f.sequence!==sequence)return;
    f.ack=true;check(b);
  }
  /** @param {Domain|null} domain */
  function observeInventory(domain){const b=pending;if(b&&domain===b.domain)check(b);}

  const activity=createWorkActivity({clock:ports.clock,
    describeTransaction:txn=>pending?.game.transactionPort.describeTransaction(txn)??null,
    validateTransaction:txn=>pending?.game.transactionPort.validateTransaction(txn)??{valid:false,reason:'stale'},
    verifyActualEvidence:(txn,evidence)=>pending?.actual?.txn===txn&&!pending.actual.paused&&pending.actual.evidence===evidence,
    getMovementRef:context=>pending?.context===context?context:null,
    checkMovement:ref=>pending?.context===ref&&pending.actual!==null&&live(pending)?{valid:true}:{valid:false,reason:'stale'}});
  /** 只有已应用的物理步才贡献一次破坏进度；同一动作继续等待其余观察。
   * @param {Domain} domain @param {boolean|null} onGround @param {boolean} [notDue] */
  function tick(domain,onGround,notDue=false){
    const b=pending;
    if(onGround===null){if(!notDue)ground=null;if(b&&b.domain===domain)pauseActual(b);return;}
    const win=domain.inventoryPort.window(),position=domain.playerPort.snapshot().position,pos=position.position;
    ground=win?{domain,scope:win.scope,ground:onGround,correction:position.lastCorrection,x:pos.x,y:pos.y,z:pos.z}:null;
    if(!b||b.domain!==domain||!b.hit)return;
    if(b.spec.kind==='dig'&&!b.start){b.wake();return;}
    if(!b.actual)return;
    try{
      if(!b.game.transactionPort.validateTransaction(b.actual.txn).valid){stop(b,'workChanged');return;}
      const step=progress(b,b.hit);
      if(step===null||!(step>0)){pauseActual(b);return;}
      if(b.actual.paused){
        b.actual.evidence=Object.freeze({});b.actual.paused=false;
        if(!activity.writePort.resumeActualWork(b.actual.txn,b.actual.evidence).accepted){stop(b,'workChanged');return;}
      }
      b.progress=Math.fround(b.progress+step);
      if(b.progress>=1){b.ready=true;endActual(b);b.wake();}
    }catch{stop(b,'workChanged');}
  }
  /** @param {Work} b @param {Step} kind */
  async function send(b,kind){
    if(!b.hit||!live(b)||b.reason)return null;
    const sequence=ports.nextSequence(b.game.issuerPort);
    if(sequence===null){stop(b,'sequenceExhausted');return null;}
    const intent=b.game.issuerPort.issueIntent({kind:b.spec.kind,targetRef:b.ref,expectedRevision:b.revision},b.context);
    const packet=kind==='place'?{name:'block_place',params:{hand:0,location:b.hit.position,direction:b.hit.direction,
      ...cursor(b.hit),insideBlock:b.hit.inside,sequence}}:{name:'block_dig',params:{status:kind==='start'?0:2,location:b.spec.target,face:b.hit.direction,sequence}};
    /** @type {Frame} */const f={kind,work:b,intent,sequence,packet,claim:null,issuing:true,entered:false,sent:false,uncertain:false,ack:false,floor:0};
    frames.set(intent,f);b.step=f;if(kind==='start')b.start=f;else b.final=f;
    try{
      const claim=b.game.issuerPort.claimConstruction({planGeneration:b.context.executionGeneration,nodeRef:intent.intentRef,
        kind:b.spec.kind,targetRef:b.ref,expectedRevision:b.revision,deadlineMonoMs:Math.min(b.lease.expiresAtMonoMs,b.context.deadlineMonoMs)},b.context);
      f.issuing=false;
      if(f.claim!==claim)throw new Error('施工领取不属于当前请求。');
      const sent=await b.game.send(intent,b.context,b.lease,claim);
      const receipt=/** @type {import('../contracts/effects.js').SendReceipt} */(sent.commitResult);
      return f.sent&&receipt?.status==='accepted'?receipt.transactionRef??null:null;
    }catch(error){
      f.uncertain||=readOrderedWriteAttempt(error)===true;
      if(f.uncertain)submitted(intent,b.context,true);
      stop(b,b.reason??(f.sent||f.uncertain?'unconfirmed':'notSent'));return null;
    }finally{f.issuing=false;}
  }
  /** @param {Work} b */
  function wait(b){return new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{b.wake=resolve;if(b.reason||b.confirmed)resolve();});}
  /** @param {Work|null} b @param {string|null} reason @returns {Result} */
  function result(b,reason){
    const sent=b?.start?.sent===true||b?.final?.sent===true,possible=sent||b?.start?.uncertain===true||b?.final?.uncertain===true;
    return Object.freeze({outcome:b?.confirmed?'achieved':possible?'unknown':'unmet',sentToServer:sent,
      beforeBlock:b?.hit?formatBlockState(b.before.rule):null,afterBlock:formatBlockState(b?.after?.rule),face:b?.hit?.face??null,hitPoint:b?.hit?.point??null,
      consumedCount:b?.confirmed?b.consumed:possible?null:0,reason:b?.confirmed?null:reason});
  }
  /** @param {Spec} spec @param {Context} context @param {Lease} lease @param {(yaw:number,pitch:number)=>Promise<boolean>} orient */
  async function execute(spec,context,lease,orient){
    /** @type {Work|null} */let b=null;
    let cancel=()=>{};const abort=()=>{if(b)stop(b,'cancelled');};
    try{
      const domain=ports.getDomain(),game=ports.getGame();
      if(!domain||!game||pending||!ports.validate(context,lease,spec.kind))return result(null,'notReady');
      const win=domain.inventoryPort.window(),observed=domain.worldPort.readBlock(spec.target,context);
      if(!observed.value?.rule)return result(null,'unavailableBlock');
      if(!win||win.window!==null)return result(null,'windowInUse');
      b={spec,context,lease,domain,game,scope:win.scope,windowGeneration:win.generation,before:observed.value,revision:observed.stateRevision,
        ref:'block:'+spec.target.x+','+spec.target.y+','+spec.target.z,hit:null,candidate:null,step:null,start:null,final:null,instant:false,progress:0,ready:false,
        actual:null,receipt:null,after:null,consumed:null,lastMaterialSequence:0,effect:null,confirmed:false,reason:null,wake:()=>{},recovery:null,abortSent:false,abortEntered:false};
      pending=b;
      cancel=ports.clock.scheduleAt(Math.min(context.deadlineMonoMs,lease.expiresAtMonoMs),()=>{if(b)stop(b,'timeout');});
      context.signal.addEventListener('abort',abort,{once:true});if(context.signal.aborted)abort();
      if(!live(b)||!validHand(b))return result(b,b.reason??'handChanged');
      let why='noSupport',yaw=0,pitch=0;
      for(const candidate of spec.candidates){
        const ray=pick(b,true,candidate);
        if(!ray.hit||ray.mode!==0){why=ray.reason??'survivalRequired';continue;}
        b.candidate=candidate;b.hit=ray.hit;yaw=ray.yaw;pitch=ray.pitch;break;
      }
      if(!b.hit||!b.candidate)return result(b,why);
      if(!await orient(yaw,pitch))return result(b,'viewUnavailable');
      const fresh=pick(b,false,b.candidate);
      if(!fresh.hit||fresh.mode!==0||fresh.hit.stateId!==b.hit.stateId||fresh.hit.face!==b.hit.face)return result(b,fresh.reason??'targetChanged');
      b.hit=fresh.hit;
      const blocked=refusal(b,null);if(blocked)return result(b,blocked);
      if(spec.kind==='dig'){
        while(!b.reason){
          const value=progress(b,b.hit);
          if(value!==null&&value>0)break;
          await wait(b);const stale=refusal(b,null);if(stale)stop(b,stale);
        }
        if(b.reason)return result(b,b.reason);
        b.recovery=ports.reserve(context,lease);reservations.set(b.recovery,b);
        const txn=await send(b,'start');
        if(!txn||b.reason)return result(b,b.reason??'unconfirmed');
        if(!b.instant){
          b.actual={txn,evidence:Object.freeze({}),paused:false};
          if(!activity.writePort.beginActualWork(txn,b.actual.evidence).accepted){stop(b,'workChanged');return result(b,b.reason);}
          if(!b.ready&&!b.reason)await wait(b);
          if(!b.ready||b.reason)return result(b,b.reason??'workChanged');
          if(!await send(b,'finish'))return result(b,b.reason??'unconfirmed');
        }
      }else if(!await send(b,'place'))return result(b,b.reason??'notSent');
      check(b);
      if(!b.confirmed&&!b.reason)await wait(b);
      return result(b,b.reason??'unconfirmed');
    }catch{return result(b,b?.reason??'unavailable');}
    finally{
      context.signal.removeEventListener('abort',abort);cancel();
      if(b){endActual(b);if(pending===b)pending=null;
        if(b.recovery){
          if(b.start?.sent&&!b.instant&&!b.final?.entered)abortOwners.set(context,b);
          else{ports.release(b.recovery,true);reservations.delete(b.recovery);}
        }
      }
    }
  }
  /** @param {Context} original @param {Cleanup} cleanup */
  async function cleanup(original,cleanup){
    const b=abortOwners.get(original);if(!b?.recovery)return;
    const token=b.recovery;let settled=true;
    try{
      if(sameOwner(b)&&canAbort(b,cleanup)){
        settled=false;await ports.sendAbort(b.ref,token,cleanup);settled=b.abortSent;
        if(!settled)throw new Error('原挖掘尚未中止。');
      }
    }finally{abortOwners.delete(original);reservations.delete(token);ports.release(token,settled);}
  }
  /** @param {string} reason */
  function invalidate(reason){ground=null;if(pending)stop(pending,reason);}
  return Object.freeze({execute,valid,validClaim,write,encode,submitted,tick,acknowledge,observeBlocks,observeInventory,observeColumn,
    validAbort,bindAbort,encodeAbort,cleanup,invalidate,actualWork:activity.readPort});
}
