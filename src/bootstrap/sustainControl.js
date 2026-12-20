import { createActionResult } from '../contracts/action-result.js';
import { initialSustain, sustainMessage } from '../contracts/sustain.js';
import { sameHotbarSelection } from '../inventory/playerInventory.js';
import { chooseSustainedItem } from '../inventory/sustainedItem.js';
import { eatingStopReason, prepareHand } from '../inventory/eating.js';
import { sameInventoryItem } from '../inventory/inventoryItem.js';

/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/sustain.js').SustainRequest} Request */
/** @typedef {import('../contracts/sustain.js').SustainData} Data */
/** @typedef {import('./blockInteractionTransport.js').Domain} Domain */
/** @typedef {import('../inventory/sustainedItem.js').SustainedChoice} Choice */
/** @typedef {Awaited<ReturnType<ReturnType<typeof import('./itemUseTransport.js').createItemUseTransport>['sustain']>>} Use */
/** @typedef {import('../inventory/eating.js').FoodPorts & {getDomain:()=>Domain|null,
 * cooling:(domain:Domain,item:string)=>boolean,use:(choice:Choice,context:Context,duration?:number)=>Promise<Use>}} Ports */

/** @param {Data} data @param {string|null} reason */
function finish(data,reason){
  const facts={...data,reason,message:sustainMessage(reason)};
  const unknown=data.started===null||data.released===null||data.sentToServer===null||data.handStatus==='unknown';
  const outcome=unknown?'unknown':!reason?'achieved':data.started||data.handStatus==='changed'?'partial':'unmet';
  return createActionResult(outcome,facts,cleanup=>{
    if(cleanup.status!=='settled'||cleanup.unknownEffects?.length){
      const cause=reason??'unconfirmed';
      return createActionResult('unknown',{...facts,handStatus:unknown?data.handStatus:'unknown',reason:cause,message:sustainMessage(cause)});
    }
    return createActionResult(outcome,facts);
  });
}

/** @param {Ports} ports */
export function createSustainControl(ports){
  /** @type {WeakMap<Context,Domain>} */const equipping=new WeakMap();
  /** @param {Context} context */
  function canEquip(context){
    const domain=equipping.get(context);
    if(!domain)return true;
    if(domain!==ports.getDomain())return false;
    const player=domain.playerPort.snapshot();
    return player.abilities.gamemode===0&&!player.deathObserved&&!player.metadataFlags.living.usingItemRequested;
  }
  /** 只锁定玩家明确指定的来源或手持。未指定时允许排队期间先取得物品。
   * @param {Request} input */
  function capture(input){
    const before=ports.snapshot();
    const pinned=input.currentHand||input.from!==undefined?chooseSustainedItem(input,before,ports.selection()):null;
    return {scope:before.scope,generation:before.generation,pinned};
  }
  /** @param {Request} input */
  function prepareSustain(input){
    /** @type {ReturnType<typeof capture>|null} */let binding=null;
    try{binding=capture(input);}catch{}
    /** @param {Context} context */
    return context=>run(input,context,binding);
  }
  /** @param {Request} input @param {Context} context @param {ReturnType<typeof capture>|null} binding */
  async function run(input,context,binding){
    const data=initialSustain(input),domain=ports.getDomain();
    if(!binding||!domain)return finish(data,'inventoryUnavailable');
    try{
      const before=ports.snapshot(),scope=before.scope;
      if(scope!==binding.scope||scope.sessionRef!==context.sessionRef||scope.epoch!==context.epoch||
        scope.dimensionEpoch!==context.dimensionEpoch||before.generation!==binding.generation)return finish(data,'stale');
      const player=domain.playerPort.snapshot();
      if(player.deathObserved||player.abilities.gamemode!==0)return finish(data,'survivalRequired');
      if(player.metadataFlags.living.usingItemRequested)return finish(data,'handBusy');
      if(ports.cooling(domain,input.item))return finish(data,'cooling');
      if(binding.pinned&&!binding.pinned.ok)return finish(data,binding.pinned.reason);
      const selection=ports.selection(),selected=chooseSustainedItem(input,before,selection);
      if(!selected.ok)return finish(data,selected.reason);
      const choice=selected.choice,previous=binding.pinned?.choice;
      if(previous&&(choice.from!==previous.from||!sameInventoryItem(choice.stack,previous.stack)||
        input.currentHand&&(choice.hand!==previous.hand||choice.hand==='main'&&!sameHotbarSelection(previous.selection,selection))))
        return finish(data,'equipmentChanged');
      data.hand=choice.hand;
      const stop=eatingStopReason(context);
      if(stop)return finish(data,stop);
      equipping.set(context,domain);
      const prepared=await prepareHand(choice,ports,context,()=>canEquip(context));
      if(!prepared.ok){
        data.handStatus=prepared.handStatus??(prepared.unknown||prepared.reason==='restoreFailed'?'unknown':'unchanged');
        return finish(data,prepared.reason);
      }
      equipping.delete(context);
      const changed=prepared.needsRestore||choice.from!==choice.slot;
      if(changed)data.handStatus='changed';
      /** @type {Choice['stack']|undefined} */let remaining;
      /** @type {string|null} */let reason;
      try{
        const {worn,...use}=await ports.use(choice,context,input.durationMs);
        remaining=worn;Object.assign(data,use);reason=use.reason;
      }catch{reason=eatingStopReason(context)??'notSent';}
      if(data.sentToServer!==false&&data.released!==true){
        if(changed)data.handStatus='unknown';
        return finish(data,reason??'unconfirmed');
      }
      if(changed){
        equipping.set(context,domain);
        const unable=await prepared.restore(0,remaining);
        data.handStatus=unable?'unknown':'restored';
        reason=eatingStopReason(context)??reason??unable;
      }
      return finish(data,eatingStopReason(context)??reason);
    }catch{
      if(data.handStatus==='changed')data.handStatus='unknown';
      return finish(data,eatingStopReason(context)??'stale');
    }finally{equipping.delete(context);}
  }
  return Object.freeze({prepareSustain,canEquip});
}
