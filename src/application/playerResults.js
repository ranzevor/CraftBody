import { Ajv2020 } from 'ajv/dist/2020.js';
import { playerCatalog, findPlayerIntent } from '../contracts/player-catalog.js';
import { playerOutputSchema, playerIntentOutputSchema, copyAcceptedOperation } from '../contracts/player-results.js';
import { matchesTreatment } from '../contracts/treatment.js';
import { matchesRest } from '../contracts/rest.js';
import { matchesBuild } from '../contracts/build.js';
import { matchesIllumination } from '../contracts/illumination.js';
import { matchesBook } from '../contracts/book-writing.js';
import { matchesFood } from '../contracts/food-supply.js';
import { matchesGather } from '../contracts/gather.js';
import { matchesPickup } from '../contracts/pickup.js';
import { fishingRod, matchesFishing, matchesRod } from '../contracts/fishing.js';
import { matchesMerchant } from '../contracts/merchant.js';
import { matchesEntity } from '../contracts/entity-care.js';
import { matchesMelee } from '../contracts/combat.js';
import { isRangedIntent, matchesRanged } from '../contracts/ranged.js';
import { matchesSustain } from '../contracts/sustain.js';
import { matchesMount } from '../contracts/mount.js';
import { matchesDismount } from '../contracts/dismount.js';
import { matchesWake } from '../contracts/wake.js';
import { matchesChat } from '../contracts/chat.js';
import { matchesDanger } from '../perception/danger.js';
import { matchesPlacementPage } from '../contracts/build-preview.js';
import { matchesLighting } from '../contracts/lighting-preview.js';
import { matchesRegion } from '../contracts/region.js';
import { matchesResolution } from '../contracts/target-resolution.js';
import { consistentDocument } from '../contracts/player-content.js';
import { matchesDrop } from '../contracts/drop.js';
import { matchesStationObservation } from '../contracts/workstation-observation.js';
import { snapshotBoundedJson } from '../contracts/bounded-json.js';
import { eatingComponentsSchema, eatingCountsMatch } from '../contracts/eating.js';
// 大型动作联合复用编译结果。只省去生成代码的优化遍历，保留严格模式及完整的分支检查。
const ajv = new Ajv2020({ strict: true, code:{optimize:0} });
const matchesEatingComponents = ajv.compile(eatingComponentsSchema);

/** @param {any} operation */
function consistentAction(operation){
  const data=operation?.data;
  if(!data)return true;
  if(Object.hasOwn(data,'conditionStatus'))return (data.conditionStatus==='met')===(operation.outcome==='achieved');
  if(Object.hasOwn(data,'attackCount'))return data.released===null&&data.started===null&&data.item===null?
    matchesMelee(data,operation.outcome):matchesRanged(data,operation.outcome);
  if(Object.hasOwn(data,'durabilityUsed')&&Object.hasOwn(data,'entityRef'))return data.message?.startsWith('商人')?
    matchesMerchant(data,operation.outcome):matchesEntity(data,operation.outcome);
  if(Object.hasOwn(data,'durabilityUsed'))return matchesTreatment(data,operation.outcome);
  if(Object.hasOwn(data,'spawnSet'))return matchesRest(data,operation.outcome);
  if(data.unit==='food'||data.unit==='reserve'||data.unit==='hunger')return matchesFood(data,operation.outcome);
  if(data.unit==='stock'||data.unit==='gain')return matchesGather(data,operation.outcome);
  if(data.unit==='fish')return matchesFishing(data,operation.outcome);
  if(Object.hasOwn(data,'unit'))return matchesPickup(data,operation.outcome);
  if(Object.hasOwn(data,'started'))return data.item===fishingRod?matchesRod(data,operation.outcome):matchesSustain(data,operation.outcome);
  if(Object.hasOwn(data,'mounted'))return matchesMount(data,operation.outcome);
  if(Object.hasOwn(data,'wasRiding'))return matchesDismount(operation);
  if(Object.hasOwn(data,'wasSleeping'))return matchesWake(operation);
  if(Object.hasOwn(data,'echo'))return matchesChat(operation,data.echo==='observed'||data.echo==='unconfirmed');
  if(Object.hasOwn(data,'placedCount'))return Object.hasOwn(data,'darkCount')?
    matchesIllumination(data,operation.outcome):matchesBuild(data,operation.outcome);
  if(Object.hasOwn(data,'statsConfirmed'))return matchesDrop(data,operation.outcome);
  if(Object.hasOwn(data,'fromSlot')&&Object.hasOwn(data,'confirmedCount'))return matchesBook(data,operation.outcome);
  if(Object.hasOwn(data,'foodConfirmed')&&!eatingCountsMatch(data,operation.outcome))return false;
  if(Object.hasOwn(data,'bowlCount'))return data.bowlCount===(data.consumedCount??data.confirmedCount);
  return true;
}

/** @param {any} value */
function consistentResult(value){
  if(!consistentAction(value))return false;
  const data=value?.data;
  if(data&&Object.hasOwn(data,'pageCount')&&Object.hasOwn(data,'book')&&!consistentDocument(data))return false;
  if(data&&Object.hasOwn(data,'replaceableRef')&&(!Array.isArray(data.operations)||
    data.operations.filter((/** @type {any} */ op)=>op.ref===data.replaceableRef&&op.state==='running').length!==1))return false;
  if(data&&Object.hasOwn(data,'threats')&&!matchesDanger(data))return false;
  if(data&&Object.hasOwn(data,'columns')&&
    !(Object.hasOwn(data,'estimatedTorches')?matchesLighting(data):matchesRegion(data)))return false;
  if(data&&Object.hasOwn(data,'candidates')&&!Object.hasOwn(data,'resolution')&&!Object.hasOwn(data,'columns')&&
    !matchesPlacementPage(data))return false;
  if(data&&Object.hasOwn(data,'resolution')&&!matchesResolution(data))return false;
  if(data?.observation&&Object.hasOwn(data,'workstation')&&!matchesStationObservation(data))return false;
  return !data||consistentAction(data.operation)&&consistentAction(data.targetOperation)&&consistentAction(data.interruptedOperation);
}

/** @param {unknown} input */
export function validateEatingComponents(input) {
  if (!matchesEatingComponents(input)) return false;
  const levels = /** @type {any} */ (input)['minecraft:enchantments']?.levels;
  return !levels || new Set(levels.map(/** @param {{id:string}} entry */ entry => entry.id)).size === levels.length;
}
const knownTools = new Set(playerCatalog.tools.map(tool => tool.name));
/** @type {Map<string,import('ajv').ValidateFunction>} */ const tools = new Map();
/** @type {Map<string,import('ajv').ValidateFunction>} */ const intents = new Map();
/** 同一进程内共用动作和操作回执的定义，各个入口仍按自己的根规则校验。首次连接前完成编译。 */
let prepared=false;
export function prepareOperationResults(){
  if(prepared)return;
  const id='urn:craftbody:operation-results';
  /** @type {Record<string,any>} */const definitions={};
  /** @type {Map<string,string>} */const roots=new Map(),entriesByKey=new Map();
  for(const [name,entries] of /** @type {const} */([
    ['inspect_operations',['status','list']],['collect_resources',['items','experience','gather','food','fish']],
    ['build',['blueprint','shelter','fence']],['write_content',['edit','sign']],
    ['navigate',['reach','follow','flee','patrol']],['wait_for',['duration']],
    ['observe_world',['route_preview']],['operate_block',['interact']],
    ['access_object',['open']],['operate_workstation',['craft','smelt','collect','process','configure']],
    ['control_operations',['cancel','interrupt','release_item','stop_behavior','stop_motion','clear_pending']]
  ])){
    for(const intent of entries){
      const key=name+'.'+intent;
      const {oneOf,$defs,type}=playerIntentOutputSchema(name,intent);
      Object.assign(definitions,$defs);
      const signature=JSON.stringify(oneOf);
      let root=roots.get(signature);
      if(!root){
        root='operation'+roots.size;
        definitions[root]={type,oneOf};
        roots.set(signature,root);
      }
      entriesByKey.set(key,root);
    }
  }
  const shared=new Ajv2020({strict:true,inlineRefs:false,code:{optimize:0}});
  shared.addSchema({$id:id,$defs:definitions});
  for(const [key,root] of entriesByKey){
    const validate=shared.getSchema(id+'#/$defs/'+root);
    if(!validate)throw new TypeError('操作结果校验器缺失。');
    intents.set(key,validate);
  }
  prepared=true;
}

/** 角色启动时先准备逐意图校验，stdio 再准备工具级校验。仅作协议握手的连接无需编译动作回执。
 * @param {{whenReady?:boolean}} [options] */
export function prepareStdioOperationResults({whenReady=false}={}){
  if(whenReady&&!prepared)return false;
  for(const name of ['control_operations','inspect_operations','collect_resources','use_item']){
    if(!tools.has(name))tools.set(name,ajv.compile(playerOutputSchema(name)));
  }
  return true;
}

/** @param {string} name @param {unknown} value @param {string} [intent] */
export function validatePlayerResult(name, value, intent) {
  const projected = snapshotBoundedJson(value);
  let validate;
  if (intent !== undefined) {
    if (typeof name === 'string' && typeof intent === 'string' && findPlayerIntent(name, intent)) {
      const key = name + '.' + intent;
      validate = intents.get(key);
      if (!validate) { validate = ajv.compile(playerIntentOutputSchema(name, intent)); intents.set(key, validate); }
    }
  } else if (knownTools.has(name)) {
    validate = tools.get(name);
    if (!validate) { validate = ajv.compile(playerOutputSchema(name)); tools.set(name, validate); }
  }
  if (!validate || !validate(projected) || !consistentResult(projected)) throw new TypeError('玩家结果不符合公开输出契约。');
  if(projected?.kind==='result'&&projected.data&&Object.hasOwn(projected.data,'durabilityUsed')&&Object.hasOwn(projected.data,'entityRef')){
    const merchant=projected.data.message?.startsWith('商人');
    if(name==='interact_entity'&&merchant||name==='access_object'&&!projected.data.message?.startsWith('商人报价')||
      name==='trade'&&!projected.data.message?.startsWith('商人交易'))
      throw new TypeError('商人访问和实体交互回执必须对应原操作。');
  }
  if(name==='combat'&&intent&&projected?.kind==='result'&&projected.data&&
    !(isRangedIntent(intent)?matchesRanged(projected.data,projected.outcome,undefined,intent):
      matchesMelee(projected.data,projected.outcome)))
    throw new TypeError('武器阶段与本次请求不符。');
  if(name==='interact_entity'&&(intent==='breed'||intent==='display')&&projected?.kind==='result'&&projected.data&&
    (intent==='breed')!==!!projected.data.message?.startsWith('已确认投喂 '))throw new TypeError('展示与繁殖回执必须对应原操作。');
  if(name==='use_item'&&(intent==='cast'||intent==='reel')&&projected?.outcome==='achieved'&&
    projected.data?.released!==(intent==='reel'))throw new TypeError('鱼竿回执与操作不符。');
  return projected;
}


/** 传输只从自己的应用实例读取已受理关联；失败时保留unknown而不猜测引用。
 * @param {import('../contracts/player-application.js').PlayerApplicationPort} application @param {string} requestKey */
export function readAcceptedOperation(application, requestKey) {
  try { return copyAcceptedOperation(application.getAcceptedOperation?.(requestKey)); }
  catch { return null; }
}
