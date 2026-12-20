import { readOrderedWriteAttempt } from '../adapters/minecraft/orderedPacketSender.js';
import { takeCrafterChange } from '../inventory/crafter.js';
import { takeCutChoice, takeTradeChoice } from '../inventory/inventoryTransactions.js';

/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').ControlLease} Lease */
/** @typedef {import('../contracts/effects.js').EffectIntent} Intent */
/** @typedef {NonNullable<ReturnType<typeof takeTradeChoice>|ReturnType<typeof takeCutChoice>|ReturnType<typeof takeCrafterChange>>} Choice */
/** @typedef {NonNullable<ReturnType<ReturnType<typeof import('../adapters/minecraft/minecraftConnectionDriver.js').createMinecraftConnectionDriver>['createConnection']>['gamePort']>} Game */
/** @typedef {{token:object,guard:ReturnType<typeof import('../sessions/sendGuard.js').createSendGuard>}} Guard */
/** @typedef {(intent:Intent,context:Context,uncertain:boolean)=>object} Register */
/** @typedef {{choice:Choice,context:Context,lease:Lease,issuer:Game['issuerPort'],token:object,writing:boolean,attempted:boolean|null,
 * submitted:boolean,uncertain:boolean,effectRef:object|null}} Binding */

/** 1.21.1 的交易报价、切石预览与自动合成器槽位启停都绑定当前菜单和一次操作。
 * @param {{game:()=>Game|null,guard:(game:Game)=>Guard|undefined,
 * valid:(context:Context,lease:Lease)=>boolean,register?:Register}} ports */
export function createWorkstationMenuTransport(ports){
  /** @type {WeakMap<Intent,Binding>} */const choices=new WeakMap();

  /** @param {Binding} row @param {Context} context @param {object} token */
  function current(row,context,token){
    const game=ports.game();
    return row.token===token&&row.context===context&&!row.writing&&!row.attempted&&!row.submitted&&!row.uncertain&&
      game?.issuerPort===row.issuer&&ports.guard(game)?.token===token&&ports.valid(row.context,row.lease)&&
      row.choice.current()&&!context.signal.aborted&&row.lease.state==='granted'&&
      context.clock.nowMonoMs()<Math.min(context.deadlineMonoMs,row.lease.expiresAtMonoMs);
  }
  /** @param {Intent} intent @param {Context} context @param {object} token */
  function valid(intent,context,token){
    const row=choices.get(intent);
    return !!row&&current(row,context,token);
  }
  /** @param {Intent} intent @param {Context} context */
  function encode(intent,context){
    const row=choices.get(intent);
    if(!row||!current(row,context,row.token))throw new Error('工作站窗口或原料已改变。');
    if('merchant' in row.choice)return Object.freeze({name:'select_trade',params:Object.freeze({slot:row.choice.index})});
    if('enabled' in row.choice)return Object.freeze({name:'set_slot_state',params:Object.freeze({
      slot_id:row.choice.index,window_id:row.choice.before.windowId,state:row.choice.enabled})});
    return Object.freeze({name:'enchant_item',params:Object.freeze({
      windowId:row.choice.before.windowId,enchantment:row.choice.index})});
  }
  /** @param {Intent} intent @param {object} token @param {(intent:Intent)=>unknown} writer */
  function write(intent,token,writer){
    const row=choices.get(intent);
    if(!row||!current(row,row.context,token))throw new Error('工作站选项的发送条件已改变。');
    if('begin' in row.choice)row.choice.begin();
    row.writing=true;row.attempted=null;
    try{
      const receipt=writer(intent);
      row.attempted=readOrderedWriteAttempt(receipt);
      if(!row.attempted)throw new Error('工作站菜单选择缺少写入收据。');
      return receipt;
    }catch(error){row.attempted=readOrderedWriteAttempt(error)??row.attempted;throw error;}
  }
  /** @param {Intent} intent @param {Context} context @param {boolean} uncertain */
  function submitted(intent,context,uncertain){
    const row=choices.get(intent);
    if(!row||row.context!==context||!ports.register)throw new Error('工作站选项不属于本次访问。');
    // 最终写入点明确拒绝时没有本次效果，外部同值属性也不能确认本次请求。
    if(row.attempted===false)return;
    row.uncertain||=uncertain;
    row.effectRef??=ports.register(intent,context,uncertain);
    row.submitted=!row.uncertain;
  }
  /** @type {import('../contracts/inventory-transaction.js').SendMenuChoice} */
  const send=async(proof,context,lease)=>{
    const game=ports.game(),bound=game&&ports.guard(game);
    if(!game||!bound||!ports.register||!ports.valid(context,lease))return {status:'notSent'};
    const choice=takeTradeChoice(proof,context,lease)??takeCutChoice(proof,context,lease)??takeCrafterChange(proof,context,lease);
    if(!choice||!choice.before.windowRef)return {status:'notSent'};
    const intent=bound.guard.issuerPort.issueIntent({kind:'window',targetRef:choice.before.windowRef,expectedRevision:null},context);
    /** @type {Binding} */
    const row={issuer:game.issuerPort,choice,context,lease,token:bound.token,writing:false,attempted:false,submitted:false,uncertain:false,effectRef:null};
    choices.set(intent,row);
    try{await game.send(intent,context,lease);}
    catch(error){row.attempted=readOrderedWriteAttempt(error)??row.attempted;}
    finally{choices.delete(intent);}
    return {status:row.submitted&&row.attempted&&!row.uncertain?'sent':row.attempted!==false||row.uncertain?'unknown':'notSent',
      effectRef:row.effectRef};
  };
  return Object.freeze({owns:(/** @type {Intent} */ intent)=>choices.has(intent),valid,encode,write,submitted,send});
}
