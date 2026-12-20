import { createLauncherTransport, hasDrawTime } from './launcherTransport.js';
import { chooseEntityTarget } from './chooseEntityTarget.js';
import { launcherAim } from './launcherAim.js';
import { defaultPlayerStack } from './defaultItemStack.js';
import { initialRanged, rangedResult } from '../contracts/ranged.js';
import { isMeleeMob } from '../contracts/combat.js';
import { arrow, bow, crossbow, trident, chooseLauncher, launcherAmmo, createLauncherHand } from '../inventory/rangedHand.js';
import { sameInventoryItem } from '../inventory/inventoryItem.js';
import { sameHotbarSelection } from '../inventory/playerInventory.js';
import { prepareHand, eatingStopReason } from '../inventory/eating.js';

/** @typedef {import('./blockInteractionTransport.js').Domain} Domain */
/** @typedef {import('./blockInteractionTransport.js').Game} Game */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').ControlLease} Lease */
/** @typedef {import('../contracts/ranged.js').RangedRequest} Request */
/** @typedef {import('../contracts/combat.js').CombatData} Data */
/** @typedef {import('../contracts/mount.js').MountTarget} Target */
/** @typedef {import('../contracts/mount.js').MountObservations} Observations */
/** @typedef {import('./launcherTransport.js').Draw} Draw */
/** @typedef {Extract<Awaited<ReturnType<typeof prepareHand>>,{ok:true}>} Prepared */
/** @typedef {{draw:Draw,owner:object,operationRef:string,expires:number,release:()=>void,cancelTimer:()=>void,
 * prepared:Prepared,changed:boolean}} Held */
/** @typedef {import('./launcherTransport.js').Ports & import('../inventory/eating.js').FoodPorts &
 * Pick<import('./treatmentControl.js').Ports,'reach'> & {
 * withControls:<T>(context:Context,run:(lease:Lease)=>Promise<T>)=>Promise<T>,
 * hold:(ref:string)=>()=>void,safeStop:(action:(context:Context)=>Promise<boolean>)=>Promise<boolean>,
 * available:(context:Context)=>boolean,isolate:()=>void}} Ports */

/** 自动出手优先使用已确认握在主手中的预装弩，指定来源和弹药槽不得被改写。
 * @param {Request} input @param {ReturnType<Ports['snapshot']>} before
 * @param {ReturnType<Ports['selection']>} selection @param {number} [remainingMs] */
export function selectLauncher(input,before,selection,remainingMs=Infinity){
  const ammo=defaultPlayerStack(arrow);
  if(input.intent==='projectile'&&!input.weapon&&input.from===undefined&&input.ammoSlot===undefined){
    const held=chooseLauncher({item:crossbow,currentHand:true,loaded:true},before,selection,defaultPlayerStack(crossbow),ammo);
    if(held.ok&&launcherAmmo(before,held.equipment,undefined,true).ok)return held;
  }
  let reason='itemNotFound';
  for(const item of input.weapon?[input.weapon]:[bow,crossbow]){
    const states=item!==crossbow?[undefined]:input.intent==='release'?[true]:input.ammoSlot!==undefined?[false]:[true,false];
    for(const loaded of states){
      const result=chooseLauncher({item,currentHand:input.currentHand,from:input.from,loaded},before,
        selection,defaultPlayerStack(item),ammo);
      if(!result.ok){if(reason==='itemNotFound')reason=result.reason;continue;}
      const ready=launcherAmmo(before,result.equipment,input.ammoSlot,true);
      if(!ready.ok){if(reason!=='expired')reason=ready.reason;continue;}
      if(result.equipment.loaded||hasDrawTime(item,remainingMs))return result;
      reason='expired';
    }
  }
  return {ok:/** @type {const} */(false),reason:input.intent==='release'&&reason==='unsupportedItem'?'notLoaded':reason};
}

/** @param {Ports} ports */
export function createLauncherControl(ports){
  const transport=createLauncherTransport(ports);
  /** @type {Held|null} */let held=null;
  /** @type {Draw|null} */let returning=null;
  /** @param {Held} value */
  function unhold(value){
    if(held!==value)return false;
    held=null;value.cancelTimer();value.release();return true;
  }
  /** @param {Draw} draw @param {Prepared} prepared @param {Context} context */
  async function restore(draw,prepared,context,corrected=false){
    if(!prepared.restoreLauncher||!draw.hand.observe(ports.snapshot()))return 'restoreFailed';
    const proof=draw.hand.receipt(ports.selection());
    if(!proof)return 'restoreFailed';
    const reason=await prepared.restoreLauncher(context,proof,corrected);
    return reason==='selectionUnknown'?'originalSelectionUnknown':reason?'restoreFailed':null;
  }
  /** 保留的蓄力以切槽收回。先等真实使用位清零，方可切回原武器和归还换装。
   * @param {Held} value */
  async function cancelHeld(value,corrected=false){
    if(!unhold(value))return false;
    returning=value.draw;
    try{
      const {draw,prepared}=value;
      const safe=await ports.safeStop(async context=>{
        if(draw.domain!==ports.getDomain())return true;
        const {domain}=draw;
        if(!domain.playerPort.snapshot().metadataFlags.living.usingItemRequested){
          if(!transport.stopped(draw))return false;
          if(!value.changed||!transport.original(draw))return true;
          return await restore(draw,prepared,context,corrected)!=='restoreFailed';
        }
        if(draw.ended)return transport.stopped(draw);
        const stopped=await transport.retract(draw,context);
        if(stopped!=='restored')return stopped==='changed';
        return !value.changed||await restore(draw,prepared,context,corrected)!=='restoreFailed';
      });
      if(!safe&&!value.changed&&transport.stopped(draw))return true;
      if(!safe&&draw.domain===ports.getDomain())ports.isolate();
      return safe;
    }catch{
      if(!value.changed&&transport.stopped(value.draw))return true;
      if(value.draw.domain===ports.getDomain())ports.isolate();
      return false;
    }finally{returning=null;}
  }
  /** @param {Draw} draw @param {Prepared} prepared @param {boolean} changed @param {Context} context
   * @param {object} owner @param {number|undefined} leaseMs */
  function retain(draw,prepared,changed,context,owner,leaseMs){
    const expires=Math.min(context.deadlineMonoMs,ports.clock.nowMonoMs()+(leaseMs??15000));
    /** @type {Held} */
    const value={draw,prepared,changed,owner,operationRef:context.operationRef,expires,release:ports.hold(context.operationRef),cancelTimer:()=>{}};
    held=value;
    try{
      value.cancelTimer=ports.clock.scheduleAt(expires,()=>{void cancelHeld(value);});
      if(ports.clock.nowMonoMs()>=expires||eatingStopReason(context)||!transport.original(draw)||!transport.using(draw))
        throw new Error('蓄力已失效。');
      return true;
    }catch{void cancelHeld(value);return false;}
  }
  /** @param {Domain|null} domain */
  function observe(domain){
    transport.observe(domain,returning);
    const value=held;
    if(!value||value.draw.domain!==domain)return;
    try{
      if(transport.using(value.draw)&&transport.original(value.draw)&&ports.clock.nowMonoMs()<value.expires)return;
    }catch{}
    void Promise.resolve().then(()=>cancelHeld(value));
  }
  /** @param {object} owner @param {string} [hand] */
  async function stop(owner,hand){
    const value=held;
    return !!value&&owner===value.owner&&(!hand||hand==='main')&&await cancelHeld(value);
  }
  /** @param {string} reason */
  function invalidate(reason){
    const value=held;
    if(value){
      if(reason==='positionCorrection')void Promise.resolve().then(()=>cancelHeld(value,true));
      else unhold(value);
    }
    transport.invalidate();
  }

  /** @param {Domain} domain @param {Request} input @param {Context} context
   * @param {Target|null} target @param {string} item @param {Data} data */
  async function approach(domain,input,context,target,item,data){
    if(!target&&!input.point)return null;
    const position=domain.playerPort.snapshot().position.position,{x,y,z}=position;
    if(x===null||y===null||z===null)return 'stance';
    const locate=()=>domain.entityPort.readSnapshot(context).value?.entities.find(row=>row.entityId===target?.id&&
      row.incarnation===target.incarnation&&row.type.name===target.species)?.targetPosition;
    const destination=target?locate():input.point;
    if(!destination)return 'changed';
    /** @param {import('../contracts/walking.js').Point} p */
    const within=p=>Math.hypot(p.x-x,p.y-y,p.z-z)<=input.radius;
    if(!within(destination))return 'outOfReach';
    const first=launcherAim(domain,input,context,target,item,ports.ground());
    if(first.ok)return null;
    if(!target||input.fixedPosition||!context.authorizationScope.permissions.includes('motion')||
      !['unsafe','outOfReach'].includes(first.reason))return first.reason;
    const current=()=>{
      const p=locate();
      return ports.available(context)&&domain===ports.getDomain()&&!!p&&p.x===destination.x&&p.y===destination.y&&p.z===destination.z;
    };
    const ground=ports.ground();
    const result=await ports.reach({...destination,y:Math.round(destination.y*2)/2},context,{within,current,
      range:16,accept:p=>launcherAim(domain,input,context,target,item,ground,p).ok});
    data.approach=/** @type {import('../contracts/rest.js').Approach} */(result.data);
    if(result.outcome!=='achieved'||!data.approach?.arrived)return result.outcome==='unknown'?'unconfirmed':'approachFailed';
    return current()?null:'changed';
  }

  /** @param {Request} input */
  function capture(input){
    const state=ports.snapshot();
    return {scope:state.scope,generation:state.generation,held:input.operationRef?held:null,
      selected:input.from!==undefined||input.currentHand?selectLauncher(input,state,ports.selection()):null};
  }

  /** @param {Request} input @param {object} owner */
  function prepare(input,owner){
    /** @type {ReturnType<typeof capture>|null} */let binding=null;
    try{binding=capture(input);}catch{}
    /** @param {Context} context @param {Observations} observations */
    return async(context,observations)=>{
      const data=initialRanged(input),domain=ports.getDomain(),game=ports.getGame();
      /** @param {string|null} reason */
      const finish=reason=>rangedResult(data,reason);
      if(!domain||!game||!binding||!ports.available(context))return finish('unavailable');
      if(input.from!==undefined&&input.from===input.ammoSlot)return finish('ammoMismatch');
      const state=ports.snapshot(),player=domain.playerPort.snapshot(),prior=input.operationRef?binding.held??held:null;
      if(state.scope!==binding.scope||state.generation!==binding.generation||state.windowId!==0)return finish('windowChanged');
      if(returning||held&&!input.operationRef)return finish('busy');
      if(input.operationRef){
        if(!prior||prior!==held||prior.owner!==owner||prior.expires<=ports.clock.nowMonoMs()||
          input.weapon&&input.weapon!==prior.draw.equipment.choice.stack.id||!transport.original(prior.draw)||
          !transport.using(prior.draw))return finish('staleCharge');
      }else if(player.metadataFlags.living.usingItemRequested)return finish('busy');
      if(!player.coverage.player||player.deathObserved||player.abilities.gamemode!==0||
        !player.position.replyCompleted||domain.entityPort.riding()!==false)return finish('stance');
      /** @type {Target|null} */let target=null;
      if(input.entityRef||input.nearest){
        try{
          const found=chooseEntityTarget(input,context,observations,'mob',isMeleeMob);
          if('reason' in found)return finish(found.reason);
          target=found.target;data.entityRef=target.entityRef;
        }catch{return finish('target');}
      }
      if(binding.selected&&!binding.selected.ok)return finish(binding.selected.reason);
      const selected=prior?{ok:/** @type {const} */(true),equipment:prior.draw.equipment}:
        selectLauncher(input,state,ports.selection(),context.deadlineMonoMs-ports.clock.nowMonoMs());
      if(!selected.ok)return finish(selected.reason);
      const {equipment}=selected,{choice}=equipment,weapon=choice.stack.id;
      data.weapon=weapon;data.item=weapon===trident?trident:arrow;
      const pinned=binding.selected?.equipment.choice;
      if(pinned&&(pinned.from!==choice.from||!sameInventoryItem(pinned.stack,choice.stack)||
        input.currentHand&&!sameHotbarSelection(pinned.selection,choice.selection)))return finish('equipmentChanged');
      if(input.intent==='load'&&equipment.loaded){
        data.charged=data.loaded=true;
        return finish(null);
      }
      if(weapon===crossbow)data.loaded=equipment.loaded;
      const {x,y,z}=player.position.position;
      if(x===null||y===null||z===null)return finish('stance');
      const origin={x,y,z};
      const blocked=await approach(domain,input,context,target,weapon,data);
      if(blocked)return finish(blocked);
      const safe=()=>ports.getDomain()===domain&&ports.getGame()?.issuerPort===game.issuerPort&&
        !domain.playerPort.snapshot().deathObserved&&domain.playerPort.snapshot().abilities.gamemode===0&&
        !domain.playerPort.snapshot().metadataFlags.living.usingItemRequested;
      const prepared=prior?.prepared??await prepareHand(choice,ports,context,safe);
      if(!prepared.ok){
        data.handStatus=prepared.handStatus??(prepared.unknown||prepared.reason==='restoreFailed'?'unknown':'unchanged');
        return finish(prepared.reason);
      }
      const changed=prepared.needsRestore||choice.from!==choice.slot;
      if(changed)data.handStatus='changed';
      let owned=false;
      try{
        const hand=prior?.draw.hand??createLauncherHand(equipment,ports.snapshot(),input.ammoSlot);
        if(!hand.ok){
          if(changed)data.handStatus=await prepared.restore(0)?'unknown':'restored';
          return finish(hand.reason);
        }
        const draw=prior?.draw??{domain,issuer:game.issuerPort,hand,equipment,selection:ports.selection(),
          began:null,ticks:null,activated:0,ready:false,ended:false};
        if(prior){
          if(prior!==held||!transport.original(draw)||!transport.using(draw)||prior.expires<=ports.clock.nowMonoMs()||
            !unhold(prior))return finish('staleCharge');
          owned=true;
        }
        const status=await ports.withControls(context,lease=>transport.run({context,game,lease,draw,input,data,observations,
          target,origin,heldUntil:prior?.expires??context.deadlineMonoMs}));
        owned=false;
        if(status.keep){
          if(!retain(draw,prepared,changed,context,owner,input.leaseMs))return finish('unconfirmed');
          return finish(null);
        }
        if(status.closing){
          data.handStatus='unknown';return finish(status.reason??'stopped');
        }
        if(changed){
          const problem=await restore(draw,prepared,context);
          data.handStatus=problem?'unknown':'restored';
          if(problem)return finish(status.reason??problem);
        }
        return finish(status.reason);
      }catch{
        if(owned&&domain===ports.getDomain())ports.isolate();
        if(changed)data.handStatus='unknown';
        return finish(data.sentToServer===false?'notSent':'unconfirmed');
      }
    };
  }
  /** @param {object} owner */
  function holds(owner){return held?.owner===owner&&ports.clock.nowMonoMs()<held.expires;}
  return Object.freeze({...transport,prepare,holds,stop,observe,invalidate});
}
