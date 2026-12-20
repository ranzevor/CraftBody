import { readOrderedWriteAttempt } from '../adapters/minecraft/orderedPacketSender.js';
import { initialMelee, isMeleeMob, meleeGoal, meleeResult, meleeWeapons, unarmed, wearPerHit } from '../contracts/combat.js';
import { chooseEmptyHand, prepareEmptyHand, createEmptyHand } from '../inventory/emptyHand.js';
import { chooseMeleeItem, createEntityHand } from '../inventory/entityHand.js';
import { prepareHand, eatingStopReason, sameEatingEntity } from '../inventory/eating.js';
import { inventoryStackState, sameInventoryItem } from '../inventory/inventoryItem.js';
import { sameHotbarSelection } from '../inventory/playerInventory.js';
import { meleeInterval, singleSwordTarget } from '../world/meleeRules.js';
import { defaultPlayerStack } from './defaultItemStack.js';
import { approachEntity, chooseEntityTarget } from './chooseEntityTarget.js';
import { pickMelee } from './vehicleTarget.js';
import { createMeleeImpact, observedHealth } from './meleeImpact.js';

/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').ControlLease} Lease */
/** @typedef {import('../contracts/effects.js').EffectIntent} Intent */
/** @typedef {import('../contracts/combat.js').MeleeRequest} Request */
/** @typedef {import('../contracts/combat.js').MeleeData} Data */
/** @typedef {import('../contracts/combat.js').DamageEvent} Damage */
/** @typedef {import('../contracts/mount.js').MountTarget} Target */
/** @typedef {import('../contracts/mount.js').MountObservations} Observations */
/** @typedef {import('../contracts/walking.js').Point} Point */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('./blockInteractionTransport.js').Domain} Domain */
/** @typedef {import('./blockInteractionTransport.js').Game} Game */
/** @typedef {import('../inventory/sustainedItem.js').SustainedChoice|import('../inventory/emptyHand.js').EmptyChoice} Choice */
/** @typedef {Parameters<typeof import('./entityCareControl.js').createEntityCareControl>[0]} Ports */
/** @typedef {{intent:Intent,lease:Lease,hand:ReturnType<typeof createEntityHand>,impact:ReturnType<typeof createMeleeImpact>|null,
 * attempted:boolean,sent:boolean,effect:object|null,confirmed:boolean,collected:boolean,interval:number}} Strike */
/** @typedef {{input:Request,domain:Domain,game:Game,context:Context,target:Target,observations:Observations,data:Data,
 * within:(p:Point)=>boolean,choice:Choice,selection:Choice['selection']|null,weapon:Stack|null,
 * strike:Strike|null,broken:boolean,reason:string|null}} Work */

const resources=Object.freeze(/** @type {import('../contracts/kernel.js').ControlResource[]} */(['hand','view','window','equipment']));

/** @param {Work} w */
function readTarget(w){
  const {domain,target,context}=w;
  return domain.entityPort.readSnapshot(context).value?.entities.find(row=>row.entityId===target.id&&
    row.incarnation===target.incarnation&&row.type.name===target.species)??null;
}

/** @param {Work} w */
function visible(w){
  const current=w.observations.resolve(w.target.entityRef,w.context.signal);
  return current?.id===w.target.id&&current.incarnation===w.target.incarnation&&
    current.entityRef===w.target.entityRef&&current.species===w.target.species;
}

/** @param {Domain} domain @param {Context} context @param {Target} target */
function permitsSword(domain,context,target){
  const network=domain.entityPort.readSnapshot(context).value,client=domain.entityPort.readClientSnapshot(context).value;
  return !!network&&!!client&&singleSwordTarget(network,client,domain.playerPort.snapshot().identity.entityId,target.id);
}

/** @param {Stack} stack */
function wear(stack){
  const damage=stack.components.find(c=>c.type==='minecraft:damage')?.value;
  const max=stack.components.find(c=>c.type==='minecraft:max_damage')?.value;
  return typeof damage==='number'&&typeof max==='number'?Math.min(max-damage,wearPerHit(stack.id)):null;
}

/** @param {Ports} ports */
export function createMeleeControl(ports){
  /** @type {Work|null} */let active=null;
  /** @param {Intent} intent */
  function owns(intent){return active?.strike?.intent===intent;}

  /** 只在同一角色背包中选择。明确指定的来源、主手或武器不会自动换成另一件。
   * @param {Request} input @param {boolean} [sword] */
  function choose(input,sword=true){
    const before=ports.snapshot(),selection=ports.selection(),hand=/** @type {const} */('main');
    let reason='itemNotFound';
    if(input.weapon!==unarmed){
      const wanted=input.weapon?[input.weapon]:meleeWeapons;
      for(const item of wanted){
        const selected=chooseMeleeItem({item,hand,from:input.from,currentHand:input.currentHand},before,selection,defaultPlayerStack(item));
        if(selected.ok){
          if(!sword&&item.endsWith('_sword')){reason='sweep';continue;}
          return selected;
        }
        if(selected.reason!=='itemNotFound')reason=selected.reason;
      }
      if(input.weapon||input.from!==undefined||input.currentHand&&reason!=='itemNotFound')
        return {ok:/** @type {const} */(false),reason};
    }
    return chooseEmptyHand({hand,currentHand:input.currentHand},before,selection);
  }

  /** @param {Work} w */
  function live(w){
    const {domain,game,context,choice}=w;
    if(active!==w||domain!==ports.getDomain()||game.issuerPort!==ports.getGame()?.issuerPort)return 'changed';
    if(eatingStopReason(context)||!ports.valid(context))return 'stopped';
    const player=domain.playerPort.snapshot(),state=ports.snapshot();
    if(state.scope!==choice.before.scope||state.generation!==choice.before.generation||state.windowId!==0)return 'windowChanged';
    if(player.deathObserved||!sameEatingEntity(state.scope,player.scope)||!player.coverage.player||
      player.abilities.gamemode!==0||!player.position.replyCompleted||domain.entityPort.riding()!==false)return 'changed';
    return null;
  }
  /** @param {Work} w @param {boolean} [moving] */
  function status(w,moving=false){
    const cause=w.reason??live(w);
    if(cause)return cause;
    const actor=w.domain.playerPort.snapshot(),target=readTarget(w);
    if(!target)return 'changed';
    if(observedHealth(target)?.value===0){
      w.data.dead=true;w.data.defeated=false;return 'ended';
    }
    const {x,y,z}=actor.position.position;
    if(x===null||y===null||z===null)return 'unavailable';
    if(!w.within({x,y,z})||!w.within(target.targetPosition))return 'outside';
    if(actor.metadataFlags.living.usingItemRequested||!moving&&(!ports.canUseHand?.()||
      actor.metadataFlags.shared.crouching||actor.metadataFlags.shared.sprinting))return 'busy';
    if(w.selection&&!equipped(w))return 'equipmentChanged';
    return null;
  }
  /** @param {Work} w */
  function equipped(w){
    if(!w.selection||!sameHotbarSelection(w.selection,ports.selection())||w.selection.source==='initial'||
      w.selection.source==='uncertain'||w.selection.selected!==w.choice.slot-36)return false;
    const stack=inventoryStackState(ports.snapshot().slots[w.choice.slot]).stack;
    return sameInventoryItem(w.weapon,stack)&&(!stack||stack.count===1);
  }

  /** @param {Work} w */
  async function wait(w){
    const {clock,deadlineMonoMs,signal}=w.context;
    try{await clock.waitUntil(Math.min(deadlineMonoMs,clock.nowMonoMs()+25),signal);}
    catch{w.reason='stopped';}
  }

  /** 按实际同步的攻速和本角色物理刻留出冷却。抵达相同客户端时间不等同于服务端确认命中。
   * @param {Work} w */
  async function ready(w){
    const {domain,context}=w,{clock}=context;
    let first=-1,began=0,interval=0;
    while(true){
      const reason=status(w);
      if(reason){w.reason=reason;return null;}
      const ticks=domain.entityPort.readClientSnapshot(context).value?.ticks;
      if(ticks===undefined){w.reason='unavailable';return null;}
      const required=meleeInterval(domain.playerPort.snapshot(),w.weapon);
      if(required===null||required!==interval||first<0){
        interval=required??0;first=ticks;began=clock.nowMonoMs();
      }
      if(!required||began+interval*50>=context.deadlineMonoMs){
        if(!required&&clock.nowMonoMs()+50<context.deadlineMonoMs){await wait(w);continue;}
        w.reason='cooldown';return null;
      }
      if(ticks-first>=interval&&clock.nowMonoMs()-began>=interval*50)return interval;
      await wait(w);
    }
  }

  /** @param {Intent} intent @param {Context} context */
  function valid(intent,context){
    const w=active,hit=w?.strike;
    if(!w||!hit||hit.intent!==intent||context!==w.context||hit.impact||hit.attempted)return false;
    try{
      if(!ports.validate(context,hit.lease,resources)||status(w)||!visible(w)||!hit.hand.valid(ports.snapshot()))return false;
      const player=w.domain.playerPort.snapshot(),{yaw,pitch}=player.position.position;
      if(w.weapon?.id.endsWith('_sword')&&!permitsSword(w.domain,context,w.target)){w.reason='sweep';return false;}
      return yaw!==null&&pitch!==null&&ports.viewReady(yaw,pitch)&&meleeInterval(player,w.weapon)===hit.interval&&
        pickMelee(w.domain,w.target,context,ports.trig,{yaw,pitch}).ok&&!status(w);
    }catch{return false;}
  }
  /** @param {Intent} intent @param {Context} context */
  function encode(intent,context){
    if(!active||!valid(intent,context))throw new Error('原目标、瞄准位置或主手已改变。');
    return {name:'use_entity',params:{target:active.target.id,mouse:1,sneaking:false}};
  }
  /** @param {Intent} intent @param {(intent:Intent)=>unknown} writer */
  function write(intent,writer){
    const w=active,hit=w?.strike;
    if(!w||!hit||!valid(intent,w.context))throw new Error('本次近战已不能出手。');
    const row=readTarget(w);
    if(!row||w.input.targetDamage!==undefined&&!observedHealth(row))throw new Error('缺少原目标生命值。');
    const id=w.domain.playerPort.snapshot().identity.entityId;
    hit.impact=createMeleeImpact(row,id,w.domain.worldPort.receiveSequence());
    try{
      const receipt=writer(intent);
      hit.sent=hit.attempted=readOrderedWriteAttempt(receipt)===true;
      if(!hit.sent)throw new Error('近战攻击缺少写入收据。');
      return receipt;
    }catch(error){hit.attempted=readOrderedWriteAttempt(error)??true;throw error;}
  }
  /** @param {Intent} intent @param {Context} context @param {boolean} uncertain */
  function submitted(intent,context,uncertain){
    const w=active,hit=w?.strike;
    if(!w||!hit?.attempted||hit.intent!==intent||context!==w.context)return;
    hit.effect??=ports.register(intent,context,uncertain);
    observe(w.domain);
  }
  /** @param {Domain|null} domain @param {number} [id] */
  function observe(domain,id){
    const w=active;
    if(!w||!domain||w.domain!==domain||id!==undefined&&w.target.id!==id)return;
    try{
      const hit=w.strike,row=readTarget(w);
      if(hit?.impact){
        hit.impact.observe(row);
        if(w.selection&&!sameHotbarSelection(w.selection,ports.selection()))w.reason??='equipmentChanged';
        hit.hand.observe(ports.snapshot());
        if(hit.hand.status().invalid)w.reason??='equipmentChanged';
      }else{
        if(!row)lost(w);
        else if(observedHealth(row)?.value===0)ended(w);
        if(w.selection&&!equipped(w))w.reason??='equipmentChanged';
      }
    }catch{w.reason='changed';}
  }
  /** @param {Work} w */
  function lost(w){
    if(!w.data.dead){w.data.dead=null;w.data.defeated=null;}
    w.reason??='lost';
  }
  /** @param {Work} w */
  function ended(w){
    w.data.dead=true;w.data.defeated=false;
    w.reason??='ended';
  }
  /** @param {Domain|null} domain @param {Damage} event */
  function damage(domain,event){
    const w=active;
    if(!w||w.domain!==domain||event.entityId!==w.target.id)return;
    observe(domain,event.entityId);
    if(!w.strike?.impact){
      if(!w.data.dead){w.data.dead=null;w.data.defeated=null;}
      w.reason??='changed';return;
    }
    w.strike.impact.damage(event);
  }
  /** @param {Domain|null} domain @param {number} id @param {number} value @param {number} sequence */
  function statusEvent(domain,id,value,sequence){
    const w=active;
    if(!w||w.domain!==domain||id!==w.target.id)return;
    // 状态包只含数字编号。同号实体已经换代时，先使上一击的观察失效。
    observe(domain,id);
    if(!w.strike?.impact){
      if(value===3&&readTarget(w))ended(w);
      else w.reason??='changed';
      return;
    }
    w.strike.impact.status(value,sequence);
  }
  /** @param {Domain|null} domain @param {readonly number[]} ids */
  function removed(domain,ids){
    const w=active;
    if(!w||w.domain!==domain||!ids.includes(w.target.id))return;
    if(w.strike?.impact)w.strike.impact.observe(null);
    else lost(w);
  }

  /** 每一击单独绑定主手、目标、实际写出前的生命值和线序。
   * @param {Work} w @param {Lease} lease @param {number} interval */
  async function strike(w,lease,interval){
    const {game,domain,context,target}=w;
    const before=status(w);
    if(before||!visible(w)){w.reason=before??'changed';return;}
    const aim=pickMelee(domain,target,context,ports.trig);
    if(!aim.ok){w.reason=aim.reason;return;}
    if(!await ports.orient(aim.yaw,aim.pitch,context,lease)){w.reason='notSent';return;}
    const intent=game.issuerPort.issueIntent({kind:'interact',targetRef:target.entityRef,expectedRevision:null},context);
    let choice=w.choice;
    if(w.weapon&&w.data.attackCount){
      const next=chooseMeleeItem({item:w.weapon.id,currentHand:true,hand:'main'},
        ports.snapshot(),ports.selection(),defaultPlayerStack(w.weapon.id));
      if(!next.ok||next.choice.slot!==choice.slot||!sameInventoryItem(next.choice.stack,w.weapon)){
        w.reason??='equipmentChanged';return;
      }
      choice=next.choice;
    }
    const hand=choice.stack===null?createEmptyHand(choice,ports.snapshot()):createEntityHand(choice,ports.snapshot());
    /** @type {Strike} */
    const hit={intent,lease,hand,impact:null,attempted:false,sent:false,effect:null,confirmed:false,collected:false,interval};
    w.strike=hit;
    if(!valid(intent,context)){w.reason??=status(w)??'notSent';return;}
    try{
      const receipt=await game.send(intent,context,lease);
      if(!hit.sent||(/** @type {import('../contracts/effects.js').SendReceipt} */(receipt.commitResult))?.status!=='accepted'){
        w.reason??=hit.attempted?'unconfirmed':'notSent';return;
      }
    }catch(error){
      if(hit.impact&&readOrderedWriteAttempt(error)===true)hit.attempted=true;
      if(hit.attempted&&!hit.effect)submitted(intent,context,true);
      w.reason??=hit.attempted?'unconfirmed':'notSent';return;
    }
    let observedAt=null;
    while(!w.reason){
      observe(domain);
      const impact=hit.impact?.facts(),items=hand.status(),reason=live(w);
      if(reason||w.reason||!impact){w.reason??=reason??'unconfirmed';return;}
      // 完全吸收时原版不会再同步生命值。本人伤害事件及原武器回包可以确认命中次数。
      const direct=impact.hit&&!impact.other&&!impact.gone;
      if(direct)observedAt??=context.clock.nowMonoMs();
      const hitOnly=direct&&observedAt!==null&&context.clock.nowMonoMs()-observedAt>=100;
      if((impact.resolved||hitOnly)&&items.confirmed&&hit.effect){
        hit.confirmed=ports.confirm(hit.effect,target.entityRef,impact.revision);
        if(!hit.confirmed)w.reason='unconfirmed';
        return;
      }
      if(impact.gone&&!impact.resolved){w.reason='lost';return;}
      if(impact.other&&!impact.hit){w.reason='competing';return;}
      await wait(w);
    }
  }

  /** @param {Work} w */
  function collect(w){
    const {data,strike:hit,weapon}=w;
    if(!hit?.attempted){w.reason??='notSent';return;}
    if(hit.collected)return;
    hit.collected=true;
    if(hit.sent){data.sentToServer=true;data.attackCount++;}
    else if(!data.attackCount)data.sentToServer=null;
    const impact=hit.impact?.facts(),hand=hit.hand.status();
    if(impact?.hit&&hit.sent)data.hitCount++;
    data.damage=impact?.loss!=null&&hit.sent&&data.damage!==null?data.damage+impact.loss:null;
    data.dead=impact?.dead??null;data.defeated=hit.sent?impact?.defeated??null:null;
    if(weapon){
      const cost=hand.confirmed&&hit.sent?wear(weapon):null;
      data.durabilityUsed=cost!==null&&data.durabilityUsed!==null?data.durabilityUsed+cost:null;
      if(hand.confirmed){w.weapon=hand.worn;w.broken=hand.broken;}
    }
    if(!hit.confirmed){
      // 即使命中事件已到，仍可能缺少原目标的后续生命值或武器损耗。
      if(impact?.hit||w.reason!=='lost'&&w.reason!=='competing')w.reason='unconfirmed';
      return;
    }
    if(impact?.other)w.reason='competing';
    else if(!meleeGoal(w.input,data)){
      if(impact?.dead)w.reason='ended';
      else if(impact?.gone)w.reason='lost';
      else if(data.dead===null||w.input.targetDamage!==undefined&&data.damage===null)w.reason='unconfirmed';
      else if(w.broken)w.reason='broken';
    }
  }

  /** @param {Work} w */
  async function approach(w){
    if(w.input.fixedPosition)return status(w);
    const previous=w.data.approach;
    const cause=await approachEntity(w,ports,status,visible,{within:w.within});
    // 持续战斗可以走近多次。发送事实取并集，脚位与到达状态只取最后一次。
    const last=w.data.approach;
    if(previous?.sentToServer&&!last?.sentToServer)
      w.data.approach={arrived:last?.arrived??false,position:last?.position??null,sentToServer:true,message:last?.message??null};
    return cause;
  }

  /** @param {Request} input */
  function capture(input){
    const before=ports.snapshot();
    return {scope:before.scope,generation:before.generation,pinned:input.currentHand||input.from!==undefined?choose(input):null};
  }
  /** @param {Request} input */
  function prepare(input){
    /** @type {ReturnType<typeof capture>|null} */let binding=null;
    try{binding=capture(input);}catch{}
    /** @param {Context} context @param {Observations} observations */
    return async (context,observations)=>{
      const data=initialMelee(input),domain=ports.getDomain(),game=ports.getGame();
      /** @param {string|null} reason */
      const finish=reason=>meleeResult(data,reason);
      if(!binding||active||!domain||!game)return finish('unavailable');
      if(!ports.valid(context)||eatingStopReason(context))return finish('stopped');
      const state=ports.snapshot();
      if(binding.generation!==state.generation||binding.scope!==state.scope||state.windowId!==0)return finish('windowChanged');
      const {x,y,z}=domain.playerPort.snapshot().position.position;
      if(x===null||y===null||z===null)return finish('unavailable');
      /** @param {Point} p */
      const within=p=>Math.hypot(p.x-x,p.y-y,p.z-z)<=input.radius;
      let found;
      try{found=chooseEntityTarget(input,context,observations,'mob',isMeleeMob);}
      catch{return finish(input.entityRef?'changed':'incomplete');}
      if('reason' in found)return finish(found.reason);
      const {target}=found;data.entityRef=target.entityRef;
      if(binding.pinned&&!binding.pinned.ok)return finish(binding.pinned.reason);
      const auto=!input.weapon&&!input.currentHand&&input.from===undefined;
      const selected=choose(input,!auto||permitsSword(domain,context,target));
      if(!selected.ok)return finish(selected.reason);
      const {choice}=selected;
      const pinned=binding.pinned?.choice;
      if(pinned&&(choice.from!==pinned.from||!sameInventoryItem(choice.stack,pinned.stack)||
        input.currentHand&&!sameHotbarSelection(pinned.selection,choice.selection)))return finish('equipmentChanged');
      data.weapon=choice.stack?.id??unarmed;
      /** @type {Work} */
      const w={input,domain,game,context,target,observations,data,within,choice,weapon:choice.stack,
        selection:null,strike:null,broken:false,reason:null};
      active=w;
      try{
        const reason=await approach(w);
        if(reason)return finish(reason);
        const aim=pickMelee(domain,target,context,ports.trig);
        if(!aim.ok)return finish(aim.reason);
        if(data.weapon.endsWith('_sword')&&!permitsSword(domain,context,target))return finish('sweep');
        const safe=()=>domain===ports.getDomain()&&game.issuerPort===ports.getGame()?.issuerPort&&
          !domain.playerPort.snapshot().metadataFlags.living.usingItemRequested&&!domain.playerPort.snapshot().deathObserved&&
          domain.playerPort.snapshot().abilities.gamemode===0;
        const prepared=choice.stack===null?await prepareEmptyHand(choice,ports,context,safe):await prepareHand(choice,ports,context,safe);
        if(!prepared.ok){
          data.handStatus=prepared.handStatus??(prepared.unknown||prepared.reason==='restoreFailed'?'unknown':'unchanged');
          return finish(prepared.reason);
        }
        const temporary=prepared.needsRestore||choice.from!==choice.slot;
        if(temporary)data.handStatus=choice.stack===null&&choice.selection.source==='initial'?'unknown':'changed';
        w.selection=ports.selection();
        while(!w.reason&&!meleeGoal(input,data)){
          const interval=await ready(w);
          if(!interval)break;
          const cause=await approach(w);
          if(cause){w.reason=cause;break;}
          try{await ports.withControls(context,lease=>strike(w,lease,interval),resources);}
          catch{w.reason??=w.strike?.attempted?'unconfirmed':'notSent';}
          collect(w);
          if(w.strike?.attempted&&!w.strike.confirmed){
            if(temporary)data.handStatus='unknown';
            return finish(w.reason??'unconfirmed');
          }
          w.strike=null;
        }
        const stop=live(w);
        active=null;
        if(temporary){
          if(stop)return finish(w.reason??stop);
          const worn=w.weapon&&data.hitCount?w.weapon:undefined;
          const failed=await prepared.restore(w.broken?1:0,worn,undefined,worn?data.hitCount:undefined);
          data.handStatus=failed?'unknown':'restored';
          if(failed)return finish(choice.stack===null?w.reason??(failed==='selectionUnknown'?'originalSelectionUnknown':'restoreFailed'):'restoreFailed');
        }
        return finish(w.reason??(meleeGoal(input,data)?null:stop??'notSent'));
      }catch{
        if(data.handStatus==='changed')data.handStatus='unknown';
        if(w.strike?.attempted){collect(w);return finish('unconfirmed');}
        return finish(eatingStopReason(context)?'stopped':'changed');
      }finally{if(active===w)active=null;}
    };
  }
  return Object.freeze({prepare,owns,valid,write,encode,submitted,observe,damage,status:statusEvent,removed});
}
