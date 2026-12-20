import { createActionResult } from '../contracts/action-result.js';

/** @typedef {import('../contracts/action-result.js').ActionResult} Action */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('./blockWorkControl.js').BlockWorkGuard} Guard */
/** @typedef {import('../contracts/kernel.js').Position} Position */
/** @typedef {Readonly<{position:Position,velocityY:number|null,gravity:number|null}>} JumpSample */
/** @typedef {Readonly<{ready:()=>boolean,feet:()=>Position|null,jump:(observe:(sample:JumpSample)=>void)=>Promise<Action>,
 * place:()=>Promise<Action>}>} Ports */

/** 只在本次向上跳跃的写出回执到达后交给正式放置路径，一次跳跃最多交接一次。
 * 预估眼位只用于选点。实际转向、命中与写前的手部和地形复核仍由单次放置完成。
 * @param {Context} context @param {Guard} guard @param {Ports} ports */
export async function placeDuringJump(context,guard,ports){
  const missed=()=>createActionResult('unmet',{sentToServer:false,placed:false,consumedCount:0});
  const start=ports.feet();
  const live=()=>!context.signal.aborted&&context.clock.nowMonoMs()<context.deadlineMonoMs&&guard.current();
  if(!start||!guard.jump||!context.authorizationScope.permissions.includes('motion')||!ports.ready()||!live())return missed();
  /** @type {{placement:Promise<{result:Action}|{error:unknown}>|null}} */const pending={placement:null};
  let ended=false,known=false;
  try{
    const flight=await ports.jump(({position,velocityY,gravity})=>{
      if(ended||pending.placement||position.x!==start.x||position.z!==start.z||position.y-start.y<1||
         gravity===null||!Number.isFinite(gravity)||gravity<=0||velocityY===null||!Number.isFinite(velocityY)||
         velocityY<0||velocityY>gravity)return;
      const actual=ports.feet();
      if(!actual||actual.x!==position.x||actual.y!==position.y||actual.z!==position.z||!live())return;
      pending.placement=ports.place().then(result=>({result}),error=>({error}));
    });
    const end=ports.feet();
    known=flight.outcome==='achieved'&&!!end&&end.x===start.x&&end.z===start.z&&end.y===start.y;
  }catch{
    known=false;
  }finally{
    ended=true;
    guard.jump(known);
  }
  if(!pending.placement)return missed();
  const receipt=await pending.placement;
  if('error' in receipt)throw receipt.error;
  return receipt.result;
}
