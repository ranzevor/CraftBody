import { createActionResult } from './action-result.js';

/** @typedef {Readonly<import('./kernel.js').Position>} Point */
/** @typedef {Readonly<{target:Point,distance:number,minHealth:number,hand?:'main'|'off',from?:number}>} PearlRequest */
/** @typedef {(point:Point,restored:boolean)=>boolean} ReceivePearl */
/** @typedef {{arrived:boolean,position:Point|null,sentToServer:boolean,message:string|null}} Travel */

export const pearlDistance=1.75;
export const pearlCost=5;

/** @param {Point} a @param {Point} b */
export const pearlError=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);

/** @param {PearlRequest} request @param {Point} point @param {boolean} restored */
export function pearlArrival(request,point,restored){
  const error=pearlError(request.target,point);
  const arrived=error<=request.distance;
  const message='已消耗 1 颗末影珍珠，实际落点距目标 '+error.toFixed(2)+' 格'+
    (arrived?'。':'，超出指定范围，请查看脚位。')+(restored?'':'未确认原手装备恢复。');
  return createActionResult(arrived&&restored?'achieved':'partial',{arrived,position:point,sentToServer:true,message});
}

const messages=Object.freeze({
  range:'请指定距角色 2 至 50 格的目标脚位。',health:'生命值未同步或不足以支付传送消耗并保留指定生命值。',
  cooling:'末影珍珠仍在冷却，请稍后再用。',stance:'请在生存模式平稳站立，关闭容器并结束手上的动作。',
  stale:'角色、世界或窗口已变化，请先检查脚位和背包。',unloaded:'沿途区块或实体尚未同步，请靠近后再查看。',
  invalid:'当前无法确认到达指定脚位的路线。',landing:'落点周围缺少可安全站立的地面或空间。',
  blocked:'通行方向有障碍，请选择净空充足的位置。',border:'预计经过或落在世界边界之外。',
  entity:'通行范围内有其他实体，请等待空间清空。',itemNotFound:'背包和手里没有符合条件的末影珍珠。',
  unsupportedItem:'需要不带额外使用行为的普通末影珍珠。',equipment:'无法确认原手和物品，请核对装备与背包。',
  restore:'未确认临时换装已恢复，请查看装备与背包。',busy:'当前视角、手或移动控制被占用。',notSent:'使用请求未发出。',
  pending:'尚未确认传送落点，请查询原操作与当前脚位。',expired:'传送已到期，请检查实际脚位与库存。',
  cancelled:'传送已中断，请检查实际脚位与库存。'
});
/** @param {string} reason @param {boolean} [sent] @param {0|1|null} [spent] @param {boolean} [unknown] */
export function pearlStopped(reason,sent=false,spent=0,unknown=false){
  const detail=Object.hasOwn(messages,reason)?messages[/** @type {keyof typeof messages} */(reason)]:messages.stale;
  const message=(spent===null?'末影珍珠消耗未确认。':spent?'已消耗 1 颗末影珍珠。':'未消耗末影珍珠。')+detail;
  return createActionResult(unknown||spent===null?'unknown':sent?'partial':'unmet',
    {arrived:false,position:null,sentToServer:sent,message});
}
