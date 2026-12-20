import { createActionResult } from './action-result.js';

/** @typedef {import('./entity-care.js').EntityRequest} Request */
/** @typedef {import('./entity-care.js').EntityData} Data */

const messages=Object.freeze({
  unavailable:'亲本状态尚未同步，请重新观察。',changed:'原亲本或角色已改变，请重新观察。',windowChanged:'窗口已变化，请先查看背包。',
  unsupported:'请选择两只同种成年牛或羊。',ambiguous:'无法唯一确认亲本，请选择附近没有其他同种成体的一对。',
  separated:'两只亲本相距过远，请让它们靠近。',incomplete:'无法核对亲本周围的实体，请缩小范围。',
  notFound:'没有找到一对可见的亲本。',itemNotFound:'请在允许的来源中准备两份普通小麦。',
  outOfReach:'亲本超出交互距离，请靠近后再试。',occluded:'亲本被遮挡，请调整站位。',approachFailed:'未能接近原亲本。',
  equipment:'请核对手持物品、背包和小麦来源。',restoreFailed:'原手持状态尚未恢复，请核对背包。',stopped:'繁殖已停止，请核对原操作和亲本。',
  unconfirmed:'投喂效果尚未确认，请检查背包与亲本。',waiting:'尚未确认同种幼体出生。',
  cleanup:'收尾尚未确认，请检查原操作、亲本与背包。'
});
const newborn='已观察到这对亲本附近新生的同种幼体。';
/** @param {number} count */
const summary=count=>'已确认投喂 '+count+' 次。';

/** @param {Data} data @param {string|null} cause */
export function breedingResult(data,cause){
  const reason=cause===null?null:Object.hasOwn(messages,cause)?/** @type {keyof typeof messages} */(cause):'equipment';
  const first=summary(data.confirmedCount);
  const facts={...data,reason,message:first+(reason?messages[reason]:newborn)};
  const uncertain=data.changed===null||data.consumedCount===null||data.sentToServer===null||data.handStatus==='unknown'||
    reason==='unconfirmed'||reason==='cleanup';
  const outcome=uncertain?'unknown':!reason?'achieved':data.sentToServer||data.approach?.sentToServer||data.handStatus==='changed'?'partial':'unmet';
  const result=createActionResult(outcome,facts,cleanup=>{
    if(cleanup.status==='settled'&&!cleanup.unknownEffects?.length)return result;
    return createActionResult('unknown',{...facts,reason:'cleanup',message:first+messages.cleanup});
  });
  return result;
}

/** @param {Data} data @param {string} outcome @param {Request} [request] */
export function matchesBreeding(data,outcome,request){
  const {entityRef,item,hand,changed,consumedCount,confirmedCount,sentToServer,approach,handStatus,reason}=data;
  if(item!=='minecraft:wheat'||data.durabilityUsed!==0||confirmedCount>2||
     consumedCount!==null&&(consumedCount>2||consumedCount<confirmedCount||consumedCount>confirmedCount+1)||
     request&&(request.intent!=='breed'||request.entityRef&&request.entityRef!==entityRef||request.hand&&request.hand!==hand||
       request.currentHand&&handStatus==='restored'||request.fixedPosition&&approach))return false;
  if(!entityRef&&(approach||sentToServer!==false)||sentToServer!==false&&!hand||
     sentToServer===false&&(confirmedCount!==0||consumedCount!==0||changed!==false)||
     confirmedCount>0&&sentToServer!==true||changed===true&&(confirmedCount!==2||consumedCount!==2)||
     (confirmedCount===2||consumedCount===2)&&changed===false||reason!==null&&!Object.hasOwn(messages,reason))return false;
  if(outcome==='achieved'&&(changed!==true||reason!==null||handStatus==='unknown'||handStatus==='changed'))return false;
  if(outcome!=='achieved'&&reason===null)return false;
  const expected=breedingResult(data,reason);
  return outcome===expected.outcome&&data.message===/** @type {Data} */(expected.data).message;
}
