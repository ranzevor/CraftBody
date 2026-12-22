import { createActionResult } from './action-result.js';

export const mountKinds=Object.freeze(/** @type {const} */([
  'boat','minecart','horse','donkey','mule','chest_boat','skeleton_horse','zombie_horse','camel'
]));
/** @typedef {typeof mountKinds[number]} Vehicle */
/** @typedef {Readonly<{entityRef?:string,nearest?:Vehicle,radius?:number,fixedPosition?:boolean}>} MountRequest */
/** @typedef {Readonly<{entityRef:string,id:number,incarnation:number,species:string}>} MountTarget */
/** @typedef {Readonly<{entityRef:string|null,mounted:boolean|null,sentToServer:boolean|null,
 * approach:import('./rest.js').Approach|null,message:string|null}>} MountData */
/** @typedef {keyof typeof messages} MountReason */
/** @typedef {Readonly<{list:import('./entity-observation.js').EntityObservationPort['list'],
 * resolve:(ref:string,signal:AbortSignal)=>MountTarget|null}>} MountObservations */

const messages=Object.freeze({
  unavailable:'角色或乘坐状态尚未同步，请重新查看。',
  windowChanged:'窗口已经改变，请关闭窗口后重新选择载具。',
  changed:'角色或原载具状态已改变，请重新观察。',
  already:'角色正在乘坐，请先确认当前乘坐状态。',
  notFound:'没有找到可见的普通船或普通矿车，请靠近或指定实体。',
  incomplete:'无法确认候选范围，请缩小范围或指定可见的实体。',
  ambiguous:'有多辆载具距离相同，请指定实体。',
  unsupported:'请选择普通船、运输船、普通矿车、已驯服且装鞍的成年马科坐骑，或已装鞍的成年骆驼。',
  chestNotFound:'没有找到可见的运输船，请靠近或指定实体。',
  chestUnavailable:'请等运输船的座位和水位同步，确认船顶已露出水面。',
  horseNotFound:'未找到可见的指定坐骑，请靠近或指定实体。',
  horseHand:'请先腾空主手再骑乘。',
  horseYoung:'请等待幼年坐骑长大后再骑乘。',
  horseUntamed:'请选择已经驯服的坐骑。',
  horseSaddle:'请先给坐骑装鞍。',
  horseHealth:'未确认坐骑仍然存活，请重新观察。',
  horsePose:'请等坐骑站稳并停止进食或扬蹄。',
  horseScale:'请等待坐骑体型同步，当前只支持标准体型的成年坐骑。',
  occupied:'原载具无空位或正在被其他实体搭载。',
  outOfReach:'原载具在交互范围外，请靠近后再试。',
  approachFailed:'未能到达可上车的位置，请检查路径和载具位置。',
  occluded:'无法确认原载具是视线中的第一目标，请调整位置。',
  busy:'角色正潜行、使用物品或控制权被占用，未发送上车动作。',
  stopped:'操作已停止，未发送上车动作。',
  notSent:'没有发送上车动作，请重新检查角色和载具。',
  unconfirmed:'上车结果未确认，请先查看角色乘坐状态。',
  writeUnconfirmed:'无法确认上车动作是否发出，请先查看角色乘坐状态。',
  cleanup:'已确认乘坐，收尾未确认，请重新查看角色状态。'
});
/** @type {ReadonlySet<string>} */const allowed=new Set(Object.values(messages));

/** @param {string|null} entityRef @param {MountReason|null} reason
 * @param {MountData['approach']} [approach] @param {boolean|null} [sentToServer] @param {boolean} [uncertain]
 * @returns {import('./action-result.js').ActionResult} */
export function mountResult(entityRef,reason,approach=null,sentToServer=false,uncertain=false){
  const done=reason===null&&sentToServer===true&&entityRef!==null&&!uncertain;
  const data={entityRef,approach,sentToServer,mounted:done?true:null,message:done?null:messages[reason??'unconfirmed']};
  const outcome=done?'achieved':sentToServer!==false||uncertain?'unknown':approach?.sentToServer?'partial':'unmet';
  const receipt=createActionResult(outcome,data,cleanup=>{
    if(cleanup.status==='settled'&&cleanup.unknownEffects?.length===0)return receipt;
    return createActionResult('unknown',{.../** @type {object} */(receipt.data),message:data.message??messages.cleanup});
  });
  return receipt;
}

/** @param {MountData} data @param {string} outcome @param {MountRequest} [request] */
export function matchesMount(data,outcome,request){
  if(!data)return false;
  const {entityRef,approach,mounted,sentToServer,message}=data;
  if(entityRef!==null&&(!entityRef||[...entityRef].length>64)||request?.entityRef&&entityRef!==request.entityRef||
    request?.fixedPosition&&approach||!entityRef&&(approach||sentToServer!==false))return false;
  if(approach&&(approach.arrived&&(!approach.position||!approach.sentToServer)||
    !approach.arrived&&sentToServer!==false||approach.sentToServer&&outcome==='unmet'))return false;
  if(outcome==='achieved')return mounted===true&&sentToServer===true&&message===null;
  if(!message||!allowed.has(message))return false;
  if(mounted!==null)return mounted===true&&sentToServer===true&&outcome==='unknown'&&message===messages.cleanup;
  if(sentToServer!==false)return outcome==='unknown'&&message===(sentToServer===null?messages.writeUnconfirmed:messages.unconfirmed);
  return message!==messages.cleanup&&message!==messages.writeUnconfirmed&&message!==messages.unconfirmed&&
    (outcome==='unknown'||outcome===(approach?.sentToServer?'partial':'unmet'));
}
