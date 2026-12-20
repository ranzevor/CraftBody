import { createActionResult } from '../contracts/action-result.js';
import { inventoryStackState, sameInventoryStackState } from '../inventory/inventoryItem.js';
import { playerSource } from '../inventory/pickup.js';
import { treatmentCost } from '../inventory/treatmentItem.js';
import { ordinaryTool } from './gatherTarget.js';
import { withTreatmentHand } from './treatmentHand.js';
import { walkingPolicy } from './walkingControl.js';

/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/block-work.js').DigRequest} Dig */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../contracts/gather.js').GatherReason} Reason */
/** @typedef {import('./blockWorkControl.js').BlockWorkGuard} Guard */
/** @typedef {import('../contracts/inventory-transaction.js').HandPreparationPorts & {
 * dig:ReturnType<typeof import('./blockWorkControl.js').createBlockWorkControl>['dig']}} Ports */
/** @typedef {Readonly<{sent:boolean,removed:boolean,reason:Reason|null,unknown:boolean}>} Step */

/** 挖掘确认和工具归还独立。掉落的收集器在挖掘的实际写端启动，归还前保留本人拾取通知。
 * @param {Ports} ports @param {Context} context @param {Dig} target @param {Guard} guard
 * @param {import('./gatherTarget.js').MiningChoice} choice @param {Stack} keep @param {()=>boolean} available
 * @param {NonNullable<import('./treatmentHand.js').TreatmentHandPorts['credited']>} credited
 * @returns {Promise<Step>} */
export async function digForGather(ports,context,target,guard,choice,keep,available,credited){
  let sent=false,removed=false,unknown=false;
  const {stack,slot}=choice;
  /** @param {Reason|null} reason @param {boolean} [uncertain] */
  const result=(reason,uncertain=false)=>({sent,removed,reason,unknown:unknown||uncertain});
  /** @param {()=>boolean} current */
  async function dig(current){
    if(!available()||!guard.current()||!current())return null;
    unknown=true;
    const receipt=await ports.dig(target,context,{current:()=>current()&&guard.current(),begin:guard.begin});
    const data=/** @type {{dug:boolean,sentToServer:boolean,beforeBlock:string|null,afterBlock:string|null}} */(receipt.data);
    sent=data.sentToServer;
    removed=receipt.outcome==='achieved'&&sent&&data.dug&&data.beforeBlock===target.expectedState&&data.afterBlock==='minecraft:air';
    unknown=receipt.outcome==='unknown'||!removed&&(sent||data.dug||receipt.outcome==='achieved');
    return receipt;
  }
  try{
    if(!stack||!ordinaryTool(stack)){
      await dig(()=>ports.selection().selected===slot-36&&sameInventoryStackState(
        inventoryStackState(ports.snapshot().slots[slot]),{stack,count:stack?.count??0}));
      return result(removed?null:unknown?'unconfirmed':'changed');
    }
    const held=await withTreatmentHand({operation:'dig',item:stack.id,from:slot,hand:'main',keep},context,{
      ...ports,available,credited,async execute(hand){
        const before=ports.snapshot();
        const receipt=await dig(hand.current);
        if(!receipt||unknown||!removed)return createActionResult(unknown?'unknown':'unmet',
          {sentToServer:sent,consumedCount:0,durabilityUsed:0,broken:false});
        const end=Math.min(context.deadlineMonoMs,context.clock.nowMonoMs()+1000);
        while(available()){
          const after=ports.snapshot(),row=after.slots[hand.slot];
          const cost=treatmentCost(stack,inventoryStackState(row).stack,true);
          if(cost.consumedCount===null)break;
          if(cost.durabilityUsed===1&&row&&playerSource(after,hand.slot)&&row.source.sequence>before.lastSequence||
            cost.durabilityUsed===0&&stack.components.some(c=>c.type==='minecraft:unbreakable'))
            return createActionResult('achieved',{sentToServer:true,hand:'main',...cost});
          const now=context.clock.nowMonoMs();
          if(now>=end)break;
          await context.clock.waitUntil(Math.min(end,now+walkingPolicy.frameMs),context.signal);
        }
        return createActionResult('unknown',{sentToServer:true,consumedCount:null,durabilityUsed:null,broken:null});
      }
    });
    sent||=held.handStatus==='changed'||held.handStatus==='restored';
    if(held.handStatus==='unknown'||held.handStatus==='changed')return result('restore',true);
    return result(removed?null:unknown?'unconfirmed':held.reason?'equipment':'changed');
  }catch{return result('unconfirmed',true);}
}
