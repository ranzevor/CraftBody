import { readOrderedWriteAttempt } from '../adapters/minecraft/orderedPacketSender.js';
import { chooseEmptyHand, prepareEmptyHand, createEmptyHand } from '../inventory/emptyHand.js';
import { createBreedingControl } from './breedingControl.js';
import { feedingChange } from './feedingEvidence.js';
import { petChange } from './petEvidence.js';
import { entityResult, initialEntity, entitySpecies, tamingItems } from '../contracts/entity-care.js';
import { prepareHand, eatingStopReason, sameEatingEntity } from '../inventory/eating.js';
import { chooseEntityItem, createEntityHand } from '../inventory/entityHand.js';
import { sameInventoryItem } from '../inventory/inventoryItem.js';
import { sameHotbarSelection } from '../inventory/playerInventory.js';
import { defaultPlayerStack } from './defaultItemStack.js';
import { approachEntity, chooseEntityTarget } from './chooseEntityTarget.js';
import { pickEntity } from './vehicleTarget.js';
import { entityChange } from './entityCareEvidence.js';

/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').ControlLease} Lease */
/** @typedef {import('../contracts/effects.js').EffectIntent} Intent */
/** @typedef {import('../contracts/entity-care.js').EntityRequest} Request */
/** @typedef {import('../contracts/entity-care.js').EntityData} Data */
/** @typedef {import('../contracts/mount.js').MountTarget} Target */
/** @typedef {import('../contracts/mount.js').MountObservations} Observations */
/** @typedef {import('./blockInteractionTransport.js').Domain} Domain */
/** @typedef {import('./blockInteractionTransport.js').Game} Game */
/** @typedef {import('../inventory/entityHand.js').Choice|import('../inventory/emptyHand.js').EmptyChoice} Choice */
/** @typedef {Omit<import('./treatmentControl.js').Ports,'withControls'|'nextSequence'|'visible'> & {
 * withControls:(context:Context,run:(lease:Lease)=>Promise<void>,resources:readonly import('../contracts/kernel.js').ControlResource[])=>Promise<void>}} Ports */
/** @typedef {{intent:Intent,lease:Lease,selection:Choice['selection'],inventory:ReturnType<typeof createEntityHand>,
 * floor:number,attempted:boolean,sent:boolean,effect:object|null,confirmed:boolean}} Click */
/** @typedef {{domain:Domain,game:Game,context:Context,target:Target,observations:Observations,choice:Choice,
 * breeding:boolean,data:Data,entity:Extract<ReturnType<typeof entityChange|typeof petChange|typeof feedingChange>,{ok:true}>,click:Click|null,reason:string|null}} Work */

const resources=Object.freeze(/** @type {import('../contracts/kernel.js').ControlResource[]} */(['hand','view','window','equipment']));

/** @param {Domain} domain @param {Context} context @param {Target} target */
function read(domain,context,target){
  const rows=domain.entityPort.readSnapshot(context).value?.entities;
  return rows?.find(e=>e.entityId===target.id&&e.incarnation===target.incarnation&&e.type.name===target.species)??null;
}

/** @param {Ports} ports */
export function createEntityCareControl(ports){
  const breeding=createBreedingControl(ports);
  /** @type {Work|null} */let active=null;
  /** @param {Intent} intent */
  function owns(intent){return active?.click?.intent===intent;}
  /** @param {Work} w @param {boolean} [walking] */
  function status(w,walking=false){
    const {domain,game,context,choice}=w;
    if(active!==w||domain!==ports.getDomain()||game.issuerPort!==ports.getGame()?.issuerPort)return 'changed';
    if(w.reason)return w.reason;
    if(eatingStopReason(context)||!ports.valid(context))return 'stopped';
    const player=domain.playerPort.snapshot(),state=ports.snapshot();
    if(state.scope!==choice.before.scope||state.generation!==choice.before.generation||state.windowId!==0)return 'windowChanged';
    if(player.deathObserved||!sameEatingEntity(state.scope,player.scope)||!player.coverage.player||
      player.abilities.gamemode!==0||!player.position.replyCompleted||domain.entityPort.riding()!==false)return 'changed';
    if(player.metadataFlags.living.usingItemRequested||!walking&&(!ports.canUseHand?.()||player.metadataFlags.shared.crouching))return 'busy';
    if(w.breeding&&!w.click?.attempted&&!breeding.allowed(context,w.target))return 'changed';
    if(!w.entity.check(read(domain,context,w.target),w.click?.attempted?w.click.floor:null,choice.stack))return 'changed';
    return null;
  }
  /** @param {Work} w */
  function visible(w){
    const current=w.observations.resolve(w.target.entityRef,w.context.signal);
    return current?.entityRef===w.target.entityRef&&current.id===w.target.id&&current.incarnation===w.target.incarnation&&
      current.species===w.target.species;
  }
  /** @param {Work} w @param {Click} click */
  function handSelected(w,click){
    return w.choice.hand==='off'||click.selection.selected===w.choice.slot-36&&click.selection.source!=='uncertain'&&
      click.selection.source!=='initial'&&sameHotbarSelection(click.selection,ports.selection());
  }
  /** @param {Intent} intent @param {Context} context */
  function valid(intent,context){
    const w=active,click=w?.click;
    if(!w||!click||w.context!==context||click.intent!==intent||click.attempted)return false;
    try{
      if(!ports.validate(context,click.lease,resources)||status(w)||!visible(w)||!handSelected(w,click))return false;
      const {yaw,pitch}=w.domain.playerPort.snapshot().position.position;
      return yaw!==null&&pitch!==null&&ports.viewReady(yaw,pitch)&&
        pickEntity(w.domain,w.target,context,ports.trig,{yaw,pitch}).ok&&click.inventory.valid(ports.snapshot())&&!status(w);
    }catch{return false;}
  }
  /** @param {Intent} intent @param {Context} context */
  function encode(intent,context){
    if(!active||!valid(intent,context))throw new Error('实体或手持物品已改变。');
    return {name:'use_entity',params:{target:active.target.id,mouse:0,hand:active.choice.hand==='main'?0:1,sneaking:false}};
  }
  /** @param {Intent} intent @param {(intent:Intent)=>unknown} writer */
  function write(intent,writer){
    const w=active,click=w?.click;
    if(!w||!click||!valid(intent,w.context))throw new Error('原实体、视线或装备已失效。');
    click.floor=w.domain.worldPort.receiveSequence();
    if(w.breeding)breeding.entered(w.context,click.floor);
    try{
      const receipt=writer(intent);
      click.sent=click.attempted=readOrderedWriteAttempt(receipt)===true;
      if(!click.sent)throw new Error('实体交互缺少写入收据。');
      return receipt;
    }catch(error){click.attempted=readOrderedWriteAttempt(error)??true;throw error;}
  }
  /** @param {Intent} intent @param {Context} context @param {boolean} uncertain */
  function submitted(intent,context,uncertain){
    const w=active,click=w?.click;
    if(!w||!click?.attempted||click.intent!==intent||context!==w.context)return;
    click.effect??=ports.register(intent,context,uncertain);
    observe(w.domain);
  }
  /** @param {Domain|null} domain @param {number} [id] */
  function observe(domain,id){
    const w=active;
    if(!w||!domain||w.domain!==domain||id!==undefined&&id!==w.target.id||w.reason||w.click?.confirmed)return;
    try{
      const click=w.click;
      const reason=status(w,!click);
      if(reason){w.reason=reason;return;}
      if(!click)return;
      if(!handSelected(w,click)){w.reason='equipmentChanged';return;}
      if(!click.attempted){
        if(!click.inventory.valid(ports.snapshot()))w.reason='equipmentChanged';
        return;
      }
      click.inventory.observe(ports.snapshot());
      if(click.inventory.status().invalid)w.reason='equipmentChanged';
    }catch{w.reason='changed';}
  }

  /** @param {Domain|null} domain @param {number} id @param {number} status @param {number} sequence */
  function event(domain,id,status,sequence){
    breeding.event(domain,id,status,sequence);
    const w=active;
    if(!w||w.domain!==domain||id!==w.target.id||!w.click?.attempted||w.click.confirmed||w.reason||!('event' in w.entity))return;
    w.entity.event(status,sequence,w.click.floor);
    observe(domain,id);
  }

  /** @param {Work} w @param {Lease} lease */
  async function interact(w,lease){
    const {domain,context,game,target}=w;
    const first=status(w);
    if(first||!visible(w)){w.reason=first??'changed';return;}
    const aim=pickEntity(domain,target,context,ports.trig);
    if(!aim.ok){w.reason=aim.reason;return;}
    if(!await ports.orient(aim.yaw,aim.pitch,context,lease)){w.reason='notSent';return;}
    const intent=game.issuerPort.issueIntent({kind:'interact',targetRef:target.entityRef,expectedRevision:null},context);
    const inventory=w.choice.stack===null?createEmptyHand(w.choice,ports.snapshot()):createEntityHand(w.choice,ports.snapshot());
    /** @type {Click} */
    const click={intent,lease,inventory,selection:ports.selection(),floor:-1,attempted:false,sent:false,effect:null,confirmed:false};
    w.click=click;
    if(!valid(intent,context)){w.reason=status(w)??'notSent';return;}
    try{
      const receipt=await game.send(intent,context,lease);
      if(!click.sent||(/** @type {import('../contracts/effects.js').SendReceipt} */(receipt.commitResult))?.status!=='accepted'){
        w.reason??=click.attempted?'unconfirmed':'notSent';return;
      }
    }catch(error){
      if(click.floor>=0&&readOrderedWriteAttempt(error)===true)click.attempted=true;
      if(click.attempted&&!click.effect)submitted(intent,context,true);
      w.reason??=click.attempted?'unconfirmed':'notSent';return;
    }
    while(!w.reason){
      // 收包期间只累计事实。等本次归约完成后重读，防止同批后续槽位包推翻库存净减少。
      observe(domain);
      if(w.reason)break;
      if(click.sent&&click.effect&&w.entity.confirmed()&&inventory.status().confirmed){
        const sequence=domain.worldPort.receiveSequence();
        click.confirmed=sequence>click.floor&&ports.confirm(click.effect,w.target.entityRef,sequence);
        if(!click.confirmed)w.reason='unconfirmed';
        break;
      }
      try{await context.clock.waitUntil(Math.min(context.deadlineMonoMs,context.clock.nowMonoMs()+25),context.signal);}
      catch{w.reason='stopped';}
    }
  }

  /** @param {Request} input @param {string|null} item @param {Choice['before']} state @param {Choice['selection']} selection */
  function choose(input,item,state,selection){
    return item===null?chooseEmptyHand(input,state,selection):
      chooseEntityItem({...input,item},state,selection,defaultPlayerStack(item));
  }
  /** @param {Request} input */
  function capture(input){
    const before=ports.snapshot();
    /** @type {Map<string|null,ReturnType<typeof choose>>} */const pinned=new Map();
    if(input.from!==undefined||input.currentHand){
      const items=input.intent==='tame'&&input.item===null?tamingItems:[input.item];
      for(const item of items)pinned.set(item,choose(input,item,before,ports.selection()));
    }
    return {scope:before.scope,generation:before.generation,pinned};
  }
  /** @param {Request} input */
  function prepare(input){
    /** @type {ReturnType<typeof capture>|null} */let binding=null;
    try{binding=capture(input);}catch{}
    /** @param {Context} context @param {Observations} observations */
    return (context,observations)=>input.intent==='breed'?
      breeding.run(input,context,observations,one=>execute(one,context,observations,binding)):
      execute(input,context,observations,binding);
  }
  /** @param {Request} input @param {Context} context @param {Observations} observations @param {ReturnType<typeof capture>|null} binding */
  async function execute(input,context,observations,binding){
    const data=initialEntity(input);
    /** @param {string|null} reason */
    const finish=reason=>entityResult(data,reason,input.operation);
    const domain=ports.getDomain(),game=ports.getGame();
    if(!domain||!game||!binding||active)return finish('unavailable');
    if(eatingStopReason(context)||!ports.valid(context))return finish('stopped');
    const before=ports.snapshot(),selection=ports.selection();
    if(binding.scope!==before.scope||binding.generation!==before.generation||before.windowId!==0)return finish('windowChanged');
    const allowed=entitySpecies[input.intent];
    let found;
    try{
      found=chooseEntityTarget(input,context,observations,input.intent==='display'?'decoration':'mob',
        species=>allowed.some(name=>species==='minecraft:'+name)&&
          (input.intent!=='tame'||input.item===null||input.item===tamingItems[Number(species==='minecraft:parrot')]));
    }catch{return finish(input.entityRef?'changed':'incomplete');}
    if('reason' in found)return finish(found.reason);
    const {target}=found;data.entityRef=target.entityRef;
    const original=read(domain,context,target);
    if(!original)return finish('changed');
    if(input.intent==='tame')data.item=tamingItems[Number(target.species==='minecraft:parrot')];
    const entity=input.intent==='breed'?feedingChange(original):input.intent==='interact'||input.intent==='tame'?petChange(input,original,domain.entityPort.ownedByPlayer):
      entityChange(input.intent,original);
    if(!entity.ok)return finish(entity.reason);
    const pinned=binding.pinned.get(data.item);
    if(pinned&&!pinned.ok)return finish(pinned.reason);
    const selected=choose(input,data.item,before,selection);
    if(!selected.ok)return finish(selected.reason);
    const {choice}=selected,previous=pinned?.choice;
    if(previous&&(previous.from!==choice.from||!sameInventoryItem(previous.stack,choice.stack)||
      input.currentHand&&(choice.hand!==previous.hand||choice.hand==='main'&&!sameHotbarSelection(previous.selection,selection))))
      return finish('equipmentChanged');
    data.hand=choice.hand;
    /** @type {Work} */
    const w={domain,game,context,target,choice,observations,entity,data,breeding:input.intent==='breed',click:null,reason:null};
    active=w;
    try{
      const unable=input.fixedPosition?status(w):await approachEntity(w,ports,status,visible);
      if(unable)return finish(unable);
      const pick=pickEntity(domain,target,context,ports.trig);
      if(!pick.ok)return finish(pick.reason);
      const safe=()=>domain===ports.getDomain()&&game.issuerPort===ports.getGame()?.issuerPort&&
        !domain.playerPort.snapshot().metadataFlags.living.usingItemRequested&&!domain.playerPort.snapshot().deathObserved&&
        domain.playerPort.snapshot().abilities.gamemode===0;
      const prepared=choice.stack===null?await prepareEmptyHand(choice,ports,context,safe):await prepareHand(choice,ports,context,safe);
      if(!prepared.ok){
        data.handStatus=prepared.handStatus??(prepared.unknown||prepared.reason==='restoreFailed'?'unknown':'unchanged');
        return finish(eatingStopReason(context)?'stopped':prepared.reason);
      }
      const temporary=choice.from!==choice.slot||prepared.needsRestore;
      if(temporary)data.handStatus='changed';
      try{await ports.withControls(context,lease=>interact(w,lease),resources);}
      catch{w.reason??=w.click?.attempted?'unconfirmed':'notSent';}
      const click=w.click,hand=click?.inventory.status();
      if(click?.attempted){
        data.sentToServer=click.sent?true:null;
        data.changed=entity.rejected()?false:entity.changed()?true:null;
        data.consumedCount=hand?.consumed??null;
        data.durabilityUsed=hand?.confirmed?Number(!!hand.worn||hand.broken):null;
        if(click.confirmed)data.confirmedCount=Number(data.changed===true);
        else{
          if(temporary)data.handStatus='unknown';
          return finish('unconfirmed');
        }
      }
      active=null;
      if(temporary){
        const unable=await prepared.restore(data.consumedCount??0,hand?.worn??undefined);
        data.handStatus=unable?'unknown':'restored';
        if(unable)return finish(choice.stack===null?w.reason??(unable==='selectionUnknown'?'originalSelectionUnknown':'restoreFailed'):'restoreFailed');
      }
      if(click?.confirmed&&entity.rejected())return finish('untamed');
      return finish(click?.confirmed?null:w.reason??'notSent');
    }catch{
      if(data.handStatus==='changed')data.handStatus='unknown';
      if(w.click?.attempted){
        data.sentToServer=w.click.sent?true:null;data.changed=entity.rejected()?false:entity.changed()?true:null;
        if(!data.confirmedCount){data.durabilityUsed=null;data.consumedCount=null;}
        return finish('unconfirmed');
      }
      return finish(eatingStopReason(context)?'stopped':'changed');
    }finally{if(active===w)active=null;}
  }
  return Object.freeze({prepare,owns,valid,write,submitted,encode,observe,event,spawn:breeding.spawn,remove:breeding.remove});
}
