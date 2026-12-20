import { createActionResult } from '../contracts/action-result.js';
import { isFurnace } from '../rules/furnaceRules.js';
import { pickEntity } from './vehicleTarget.js';
import { pickBlockTarget } from './blockInteractionTransport.js';
import { readWindowSnapshot } from './workstationAccess.js';

/** @typedef {ReturnType<typeof import('../adapters/minecraft/minecraftDomain.js').createMinecraftDomain>} Domain */
/** @typedef {import('../contracts/kernel.js').Position} Position */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/inventory-window.js').WindowSnapshot} Snapshot */
/** @typedef {import('../contracts/block-rules.js').BlockStateRule} Rule */
/** @typedef {import('../contracts/action-result.js').ActionResult} Action */
/** @typedef {{domain:Domain,scope:Snapshot['scope'],generation:number,ref:string,mode:number,
 * changed:boolean,expires:number|null,cancel:(()=>void)|null,closing:boolean} &
 * ({position:Position,rule:Rule}|{target:import('../contracts/mount.js').MountTarget})} Source */
/** @typedef {{clock:import('../contracts/kernel.js').ClockPort,getDomain:()=>Domain|null,
 * rules:Pick<import('../contracts/block-rules.js').BlockRulesPort,'stateById'>,
 * trig:import('../world/blockInteractionRay.js').Trig,
 * close:(ref:string)=>Promise<unknown>,isolate:()=>void}} Ports */

/** @param {Rule} from @param {Rule} to */
function sameBlock(from,to){
  if(from.stateId===to.stateId)return true;
  // 炉工作时会自行点亮和熄灭。其他属性或方块发生改变后不能再沿用窗口来源。
  return isFurnace(from.name)&&from.name===to.name&&from.properties.facing===to.properties.facing;
}

/** 独立于队列操作的窗口来源和有界持有期。单次库存点击仍须取得手部和窗口控制。
 * @param {Ports} ports */
export function createWindowSession(ports){
  const {clock}=ports;
  /** @type {Source|null} */let source=null;
  /** @type {{domain:Domain,scope:Snapshot['scope'],generation:number,menuType:string}|null} */let pending=null;

  /** 服务器可先发菜单再回确认，也可能在中断后才送达菜单。保留待核窗口的代次，不保留原操作。
   * @param {Domain} domain @param {Snapshot['scope']} scope @param {number} generation @param {string} menuType */
  function expect(domain,scope,generation,menuType){
    if(domain!==ports.getDomain())return;
    observe();
    if(!pending)pending={domain,scope,generation,menuType};
  }

  // 同一个候选窗口代次只能有一次开窗发送。菜单本身不带使用方块时的序号。
  function canOpen(){
    observe();
    return !pending&&!source;
  }

  function reset(){
    const owned=source;
    source=null;pending=null;
    owned?.cancel?.();
  }
  function observe(){
    if(!source&&!pending)return null;
    const snapshot=readWindowSnapshot(ports.getDomain());
    if(pending&&(ports.getDomain()!==pending.domain||snapshot?.scope!==pending.scope||
      snapshot.generation>pending.generation))pending=null;
    if(!source)return null;
    if(ports.getDomain()!==source.domain||snapshot?.scope!==source.scope||snapshot.generation!==source.generation||
      snapshot.window?.windowRef!==source.ref)reset();
    return source;
  }
  /** 菜单确认与来源记录在同一接收回调内完成，避免等待调用方取回结果时丢失方块替换。
   * @param {Domain} domain @param {Snapshot} snapshot @param {Position} position @param {number} stateId @param {number} mode */
  function capture(domain,snapshot,position,stateId,mode){
    if(domain!==ports.getDomain()||!snapshot.window)return;
    reset();
    source={domain,scope:snapshot.scope,generation:snapshot.generation,ref:snapshot.window.windowRef,mode,
      position:Object.freeze({x:position.x,y:position.y,z:position.z}),rule:ports.rules.stateById(stateId),
      changed:false,expires:null,cancel:null,closing:false};
  }

  /** @param {Domain} domain @param {Snapshot} snapshot @param {import('../contracts/mount.js').MountTarget} target */
  function captureMerchant(domain,snapshot,target){
    if(domain!==ports.getDomain()||!pending||pending.domain!==domain||pending.scope!==snapshot.scope||
      pending.generation!==snapshot.generation||pending.menuType!=='minecraft:merchant'||
      snapshot.window?.layout.type!==pending.menuType)return false;
    reset();
    source={domain,scope:snapshot.scope,generation:snapshot.generation,ref:snapshot.window.windowRef,mode:0,
      target:Object.freeze({...target}),changed:false,expires:null,cancel:null,closing:false};
    return true;
  }

  /** @param {Source} owned */
  function expired(owned){return owned.expires!==null&&(owned.changed||clock.nowMonoMs()>=owned.expires);}
  /** @param {Source} owned */
  function revoke(owned){
    if(source!==owned||owned.closing)return;
    owned.cancel?.();
    owned.cancel=null;
    // 在本次领域更新结束后复核同一个窗口。旧租约不能通过迟到的回调关闭新窗口。
    void Promise.resolve().then(async()=>{
      if(observe()!==owned||owned.closing)return;
      try{await ports.close(owned.ref);}
      catch{if(observe()===owned)ports.isolate();return;}
      if(observe()===owned&&!owned.closing)ports.isolate();
    });
  }
  /** @param {Source} owned */
  function changed(owned){
    if(owned.changed)return;
    owned.changed=true;
    if(owned.expires!==null)revoke(owned);
  }
  /** @param {Domain|null} domain @param {readonly {position:Position,stateId:number}[]} changes */
  function observeBlocks(domain,changes){
    if(!source||!('position' in source)||source.domain!==domain||source.changed)return;
    const {x,y,z}=source.position;
    for(const row of changes){
      if(x===row.position.x&&y===row.position.y&&z===row.position.z&&
        !sameBlock(source.rule,ports.rules.stateById(row.stateId)))return changed(source);
    }
  }
  /** @param {Domain|null} domain @param {number} x @param {number} z */
  function observeColumn(domain,x,z){
    if(source?.domain===domain&&'position' in source&&Math.floor(source.position.x/16)===x&&Math.floor(source.position.z/16)===z)changed(source);
  }
  /** @param {Context} context */
  function permits(context){
    const owned=observe();
    if(!owned){
      if(!pending)return true;
      const live=readWindowSnapshot(pending.domain);
      return !!live&&(live.generation!==pending.generation||live.window?.layout.type!==pending.menuType);
    }
    if(owned.closing||owned.changed||expired(owned))return false;
    const {domain,mode}=owned;
    const player=domain.playerPort.snapshot();
    if(player.deathObserved||player.abilities.gamemode!==mode)return false;
    if('target' in owned)return pickEntity(domain,owned.target,context,ports.trig).ok&&observe()===owned&&
      !owned.changed&&!owned.closing&&!context.signal.aborted&&clock.nowMonoMs()<context.deadlineMonoMs;
    const {position,rule}=owned;
    const {hit}=pickBlockTarget(domain,position,context,true,ports.trig,{menuOnly:true});
    return !!hit&&!hit.inside&&sameBlock(rule,ports.rules.stateById(hit.stateId))&&observe()===owned&&
      !owned.changed&&!owned.closing&&!expired(owned)&&!context.signal.aborted&&clock.nowMonoMs()<context.deadlineMonoMs;
  }

  /** @param {string} ref */
  function closing(ref){
    const owned=observe();
    if(owned?.ref!==ref)return ()=>{};
    owned.closing=true;
    return ()=>{
      if(observe()!==owned)return;
      owned.closing=false;
      if(expired(owned))ports.isolate();
    };
  }
  /** @param {Source} owned @param {number} leaseMs */
  function hold(owned,leaseMs){
    owned.expires=clock.nowMonoMs()+leaseMs;
    owned.cancel=clock.scheduleAt(owned.expires,()=>revoke(owned));
  }
  /** @param {Context} context @param {number} leaseMs @param {()=>Promise<Action>} interact */
  async function open(context,leaseMs,interact){
    const action=await interact();
    if(action.outcome!=='achieved')return action;
    const data=/** @type {{windowRef:string|null}} */(action.data),owned=observe();
    if(!owned||owned.ref!==data.windowRef||owned.expires!==null||owned.closing||owned.changed||
      context.signal.aborted||clock.nowMonoMs()>=context.deadlineMonoMs){
      if(owned&&owned.ref===data.windowRef&&owned.expires===null)revoke(owned);
      return createActionResult('unknown',{...data,windowRef:null,reason:'windowChanged'});
    }
    try{hold(owned,leaseMs);}
    catch{
      revoke(owned);
      return createActionResult('unknown',{...data,windowRef:null,reason:'windowChanged'});
    }
    return action;
  }
  /** @param {string} reason */
  function invalidate(reason){
    if(reason==='positionCorrection')return;
    if(reason==='executionReplaced'){if(source)changed(source);return;}
    reset();
  }
  return Object.freeze({canOpen,expect,capture,captureMerchant,observe,observeBlocks,observeColumn,permits,closing,open,invalidate,reset});
}
