/** @typedef {Readonly<{item:string,from:number,count?:number,amountMode?:'all'}>} DropInput */
/** @typedef {Readonly<{item:string,fromSlot:number,requestedCount:number|null,confirmedCount:number,droppedCount:number|null,
 * sentToServer:boolean|null,inventoryConfirmed:boolean,statsConfirmed:boolean,reason:string|null}>} DropData */

const messages=/** @type {Readonly<Record<string,string>>} */(Object.freeze({
  invalidQuantity:'请指定一件或多件的数量，或明确选择该槽全部。',
  invalidSlot:'只能指定当前背包或快捷栏中的一个槽位。',
  inventoryUnavailable:'请等待背包同步后再操作。',
  externalWindowActive:'请先关闭当前容器窗口。',cursorOccupied:'请先清空光标。',
  itemStackUnavailable:'物品组件尚未完整同步，请先核对库存。',
  itemNotFound:'原槽没有指定物品。',insufficientItems:'原槽数量不足，不会从其他槽补足。',
  inventoryChanged:'原槽、光标或同组件的库存有变化，请核对背包。',
  windowChanged:'窗口已变化，请重新查询当前背包。',
  stale:'角色或连接已切换，请重新检查当前库存。',
  survivalRequired:'丢弃需要当前生存角色能使用手部。',
  inventoryBusy:'当前库存操作尚未结束，请先核对原操作。',
  statisticsUnavailable:'本次未能核对本人的丢弃统计，请先查看背包和原操作。',
  statisticsChanged:'丢弃统计与预期单件变化不符，请先查看背包和原操作。',
  statisticsLimit:'本人的累计丢弃统计已不足以区分这次操作。',
  cancelled:'操作已停止，请核对原槽和已确认件数。',
  expired:'操作已到期，请核对原槽和已确认件数。',
  notSent:'未发送本件丢弃操作，请检查背包和角色状态。',
  unconfirmed:'最后一件丢弃的效果未确认，请先查看背包和原操作。'
}));

/** @param {string|null} reason */
export function dropMessage(reason){
  return reason===null?null:Object.hasOwn(messages,reason)?messages[reason]:null;
}
/** @param {string} item */
export function dropItemId(item){return item.includes(':')?item:'minecraft:'+item;}

/** @param {DropData} facts @param {string} outcome @param {DropInput} [input] */
export function matchesDrop(facts,outcome,input){
  const {item,fromSlot,requestedCount:goal,confirmedCount:count,droppedCount:dropped,reason,
    sentToServer:sent,inventoryConfirmed:inventory,statsConfirmed:stats}=facts;
  if(input&&(item!==dropItemId(input.item)||fromSlot!==input.from||input.count!==undefined&&input.count!==goal))return false;
  if(reason!==null&&!dropMessage(reason)||goal!==null&&count>goal||count>0&&sent===false)return false;
  if(goal===null&&(sent!==false||count!==0||dropped!==0))return false;
  if(sent===false&&(inventory||stats||dropped!==0||count!==0))return false;
  if(dropped===null)return outcome==='unknown'&&goal!==null&&count<goal&&sent!==false&&reason!==null;
  if(dropped!==count||sent===null||count>0&&(!inventory||!stats)||count===0&&sent!==false)return false;
  // 外层收尾仍可能隔离角色，不能因此抹去已逐件确认的数量。
  if(count===goal)return count>0&&reason===null&&sent===true&&(outcome==='achieved'||outcome==='unknown');
  if(reason===null||reason==='unconfirmed')return false;
  return outcome==='unknown'||outcome===(count>0?'partial':'unmet');
}
