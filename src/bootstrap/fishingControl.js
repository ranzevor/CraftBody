import { fishingProgress, fishingResult, fishingRod, rodFacts, rodResult } from '../contracts/fishing.js';
import { sameInventoryItem } from '../inventory/inventoryItem.js';
import { sameHotbarSelection } from '../inventory/playerInventory.js';
import { chooseOrdinaryItem } from '../inventory/sustainedItem.js';
import { eatingStopReason, prepareHand, sameEatingEntity } from '../inventory/eating.js';
import { planCast } from './fishingSafety.js';
import { createFishingTransport } from './fishingTransport.js';

/** @typedef {import('../contracts/fishing.js').FishingRequest} Request */
/** @typedef {import('../contracts/fishing.js').FishingProgress} Progress */
/** @typedef {import('../contracts/fishing.js').RodData} Data */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('./fishingTransport.js').Ports} Ports */
/** @typedef {import('./fishingTransport.js').Trip} Trip */
/** @typedef {import('./fishingTransport.js').Line} Line */

/** @param {Line} line */
function changed(line){return line.prepared.needsRestore||line.choice.from!==line.choice.slot;}

/** @param {Data} data @param {Trip} w @param {boolean} reel */
function describeRod(data,w,reel){
  const phase=w.cast??w.reel;
  data.sentToServer=phase?.sent?true:phase?.attempted?null:false;
  data.started=reel||w.cast?.confirmed?true:w.cast?.attempted?null:false;
  data.released=w.reel?.confirmed?true:w.reel?.attempted||w.closing||data.started===null?null:false;
  if(w.startedAt!==null&&data.sentToServer!==false)
    data.waitedMs=Math.max(0,Math.min(120000,Math.floor(w.context.clock.nowMonoMs()-w.startedAt)));
}

/** @param {Progress} tally @param {Trip} w @param {Request} request */
function accumulate(tally,w,request){
  tally.sent||=!!w.cast?.sent||!!w.reel?.sent;
  if(w.cast?.confirmed)tally.casts++;
  if(w.bite)tally.bites++;
  if(w.reel?.confirmed)tally.reels++;
  const catchState=w.catch?.receipt(!!w.reel?.confirmed&&w.bite,w.broken||!!w.worn);
  if(w.cast?.attempted&&!w.cast.confirmed||w.reel?.attempted&&!w.reel.confirmed||
    w.closing||w.reason==='unconfirmed')tally.uncertain=true;
  if(!w.reel?.attempted&&!w.closing)return;
  if(catchState?.item&&catchState.storedCount){
    if(!request.item){
      if(tally.stored===0)tally.loot=catchState.item;
      else if(tally.loot!==catchState.item)tally.loot=null;
    }
    if(tally.stored!==null)tally.stored+=catchState.storedCount;
    if(!request.item||request.item===catchState.item)tally.matched+=catchState.storedCount;
    if(!catchState.complete){tally.stored=null;tally.uncertain=true;}
    return;
  }
  if(w.bite||!w.reel?.confirmed){tally.stored=null;tally.uncertain=true;}
}

/** @param {Ports} ports */
export function createFishingControl(ports){
  const transport=createFishingTransport(ports);
  /** @param {Request} request */
  function capture(request){
    const state=ports.snapshot();
    const pinned=request.from!==undefined||request.currentHand?
      chooseOrdinaryItem({...request,item:fishingRod},state,ports.selection(),1):null;
    return {scope:state.scope,generation:state.generation,pinned,line:transport.current()};
  }
  /** @param {Request} request */
  function prepare(request){
    /** @type {ReturnType<typeof capture>|null} */let binding=null;
    try{binding=capture(request);}catch{}
    /** @param {Context} context */
    return context=>execute(request,context,binding);
  }

  /** @param {Request} request @param {Context} context @param {ReturnType<typeof capture>|null} binding */
  async function execute(request,context,binding){
    const data=rodFacts(request),tally=fishingProgress(),fish=request.intent==='fish',reel=request.intent==='reel';
    /** @param {string|null} reason */
    const finish=reason=>fish?fishingResult(request,reason,tally):rodResult(data,reason);
    const domain=ports.getDomain(),game=ports.getGame();
    if(!binding||!domain||!game)return finish('inventoryUnavailable');
    const pinned=binding.pinned;
    if(pinned&&!pinned.ok)return finish(pinned.reason);
    let expected=pinned?.choice.stack;
    /** @type {Trip|null} */let last=null;
    try{
      const safe=()=>domain===ports.getDomain()&&game.issuerPort===ports.getGame()?.issuerPort&&
        !domain.playerPort.snapshot().deathObserved&&domain.playerPort.snapshot().abilities.gamemode===0&&
        !domain.playerPort.snapshot().metadataFlags.living.usingItemRequested;
      for(let attempt=0;attempt<request.maxCasts;attempt++){
        const interrupted=eatingStopReason(context);
        if(interrupted)return finish(interrupted);
        const state=ports.snapshot(),scope=state.scope;
        if(scope!==binding.scope||state.generation!==binding.generation||scope.sessionRef!==context.sessionRef||
          scope.epoch!==context.epoch||scope.dimensionEpoch!==context.dimensionEpoch||
          !sameEatingEntity(domain.playerPort.snapshot().scope,scope)||!safe())return finish('stale');
        if(state.windowId!==0)return finish('externalWindowActive');
        const previous=transport.current();
        /** @type {Line} */let line;
        /** @type {{yaw:number,pitch:number}|null} */let aim=null;
        if(reel){
          if(!previous||binding.line!==previous||previous.invalid||previous.reeling||
            request.hand&&previous.choice.hand!==request.hand)return finish('noLine');
          line=previous;data.hand=line.choice.hand;
        }else{
          const world=domain.entityPort.readSnapshot(context).value;
          if(!world)return finish('stale');
          const owner=domain.playerPort.snapshot().identity.entityId;
          if(previous||world.entities.some(e=>e.type.name==='minecraft:fishing_bobber'&&e.spawnData===owner))return finish('active');
          const selection=ports.selection();
          const selected=chooseOrdinaryItem({...request,item:fishingRod},state,selection,1);
          if(!selected.ok)return finish(selected.reason);
          const {choice}=selected;
          if(pinned&&(choice.from!==pinned.choice.from||!sameInventoryItem(choice.stack,expected??null)||
            request.currentHand&&(choice.hand!==pinned.choice.hand||
              choice.hand==='main'&&!sameHotbarSelection(pinned.choice.selection,selection))))return finish('equipmentChanged');
          data.hand=choice.hand;
          if(fish&&!state.slots.slice(9,45).some(slot=>slot?.kind==='empty'))return finish('noRoom');
          const plan=planCast(domain,context,ports.ground(),request.target);
          if(!plan.ok)return finish(plan.reason);
          aim=plan;
          const prepared=await prepareHand(choice,ports,context,safe);
          if(!prepared.ok){
            data.handStatus=prepared.handStatus??(prepared.unknown||prepared.reason==='restoreFailed'?'unknown':'unchanged');
            tally.uncertain=data.handStatus==='unknown';
            return finish(prepared.reason);
          }
          line=transport.castLine(domain,game,choice,plan.point,prepared);
        }
        if(changed(line))data.handStatus='changed';
        /** @type {{value:Trip|null}} */const work={value:null};
        try{
          await ports.withControls(context,async lease=>{
            const visit=transport.trip(context,lease,game,line,fish);
            work.value=visit;await transport.run(visit,aim);
          });
        }catch{
          if(work.value)work.value.reason??=eatingStopReason(context)??'notSent';
        }
        last=work.value;
        if(last){
          describeRod(data,last,reel);
          if(fish)accumulate(tally,last,request);
        }
        let reason=eatingStopReason(context)??(last?.closing&&last.reason==='notSent'?'unconfirmed':last?last.reason:'notSent');
        const closed=last?.reel?.confirmed===true;
        if(!reel&&!last?.cast?.attempted||closed){
          if(changed(line)){
            const consumed=last?.broken?1:0,worn=last?.worn??undefined;
            const problem=reel?await line.prepared.restoreAfterCast?.(context,consumed,worn):
              await line.prepared.restore(consumed,worn,last?.catch?.credited);
            if(problem!==null){data.handStatus='unknown';tally.uncertain=true;reason??='restoreFailed';}
            else data.handStatus='restored';
          }
        }else if(changed(line)&&(last?.closing||data.started===null||data.released===null))data.handStatus='unknown';
        if(reason||!fish)return finish(reason);
        if(tally.uncertain||!last?.reel?.confirmed||!last.catch?.receipt(last.bite,last.broken||!!last.worn).complete)return finish('missed');
        if(tally.matched>=request.count)return finish(null);
        if(last.broken&&(pinned||request.currentHand))return finish('broken');
        if(last.worn)expected=last.worn;
        last=null;
      }
      return finish('limit');
    }catch{
      if(data.handStatus==='changed')data.handStatus='unknown';
      if(last?.cast?.attempted||last?.reel?.attempted||data.handStatus==='unknown')tally.uncertain=true;
      return finish(eatingStopReason(context)??'stale');
    }
  }
  return Object.freeze({...transport,prepare});
}
