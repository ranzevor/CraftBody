import { decodeBoundedItemStackTask,requireBoundedItemStack } from './itemStackDomain.js';
import { Buffer } from 'node:buffer';
import { types } from 'node:util';
import { requireComponentDomainOps,createComponentDomainOps } from './componentDomainOps.js';
import { requireComponentDecodeBudget } from './componentDecodeBudget.js';
import { ComponentCodecDataError,isComponentCodecDataError,isComponentCodecJavaNullError } from './componentCodecControl.js';
import { decodeComponentTask,requireComponentDomain } from './componentDomain.js';
import { requireComponentTextContext,expandComponentTextForDecode,isComponentTextProviderFailure } from './componentText.js';
import { decodeComponentDomainUuid,parseComponentLegacyUuid,ComponentUuidError } from './componentUuid.js';
import { parseComponentJson,componentJsonSyntaxDetails } from './componentJson.js';
import { componentJsonJavaExceptionKind } from './componentJsonOps.js';
import { parseComponentSnbt,componentSnbtSyntaxDetails } from './componentSnbt.js';
import { isComponentExpressionBoundsError } from './componentExpressionCursor.js';
import { componentSelectorEntityTypes } from './componentSelectorEntityTypes.js';
import { resourceLocationSeparator,ResourceLocationError } from '../../contracts/resource-location.js';
import { readComponentItemContext } from './componentItemContext.js';
import { decodeItemNbtStackTask,requireItemNbtStack } from './itemNbtComponent.js';

/** @typedef {import('./componentDecodeBudget.js').ComponentDecodeBudget} Budget */
/** @typedef {import('./componentDomainOps.js').ComponentDomainOps} Ops */
/** @typedef {import('./componentDomain.js').ComponentDomain} Component */
/** @typedef {Readonly<{type:string,id:string,name:Component|null}>} ComponentHoverEntity */
/** @typedef {Readonly<{action:'show_text',value:Component}>|Readonly<{action:'show_entity',value:ComponentHoverEntity}>|Readonly<{action:'show_item',value:import('./itemStackDomain.js').BoundedItemStack|import('./itemNbtComponent.js').ItemNbtStack}>} ComponentHoverEvent */
/** @type {WeakMap<object,Budget>} */const events=new WeakMap();
/** @type {WeakMap<object,Budget>} */const entities=new WeakMap();
const actions=Object.freeze(['show_text','show_entity','show_item']);

export class ComponentHoverPortError extends Error {
  /** @param {'itemStack'|'textContext'} port */
  constructor(port) {
    super(port==='itemStack'?'HoverEvent 的 FULL/SIMPLE ItemStack 生产端口尚未装配。':'旧式 HoverEvent 需要已装配的文本上下文。');
    this.name='ComponentHoverPortError';this.code=port==='itemStack'?'hoverItemStackPortMissing':'hoverTextContextMissing';
  }
}
/** @param {unknown} value @param {unknown} sharedBudget @returns {ComponentHoverEvent} */
export function requireComponentHoverEvent(value,sharedBudget) {
  const budget=requireComponentDecodeBudget(sharedBudget);budget.step();
  if(!value||typeof value!=='object'||types.isProxy(value)||events.get(value)!==budget)throw new TypeError('HoverEvent 需要同预算签发的值。');
  return /** @type {ComponentHoverEvent} */(value);
}
/** @param {unknown} value @param {unknown} sharedBudget @returns {ComponentHoverEntity} */
export function requireComponentHoverEntity(value,sharedBudget) {
  const budget=requireComponentDecodeBudget(sharedBudget);budget.step();
  if(!value||typeof value!=='object'||types.isProxy(value)||entities.get(value)!==budget)throw new TypeError('实体悬浮信息需要同预算签发的值。');
  return /** @type {ComponentHoverEntity} */(value);
}
/** @param {Budget} budget @param {string} message @returns {never} */
function fail(budget,message) {
  budget.step(2);budget.reserve(1,Buffer.byteLength(message,'utf8'));throw new ComponentCodecDataError(message);
}
/** @param {Budget} budget @param {string} type @param {string} id @param {Component|null} name @returns {ComponentHoverEntity} */
function entity(budget,type,id,name) {
  if(name!==null)requireComponentDomain(name,budget);
  budget.step(8);budget.reserve(7,10);
  const value=Object.freeze({type,id,name});entities.set(value,budget);return value;
}
/** @param {Budget} budget @param {'show_text'|'show_entity'} action @param {Component|ComponentHoverEntity} value @returns {ComponentHoverEvent} */
function event(budget,action,value) {
  if(action==='show_text')requireComponentDomain(value,budget);else requireComponentHoverEntity(value,budget);
  budget.step(6);budget.reserve(5,11);const result=Object.freeze({action,value});events.set(result,budget);
  return /** @type {ComponentHoverEvent} */(result);
}
/** @param {Budget} budget @param {import('./itemStackDomain.js').BoundedItemStack|import('./itemNbtComponent.js').ItemNbtStack} value */
function itemEvent(budget,value) {
  budget.step(6);budget.reserve(5,11);
  const result=Object.freeze({action:/** @type {const} */('show_item'),value});events.set(result,budget);return result;
}
/** 现代注册表拒绝未知名称；旧式默认注册表查询返回pig。 @param {Budget} budget @param {string} raw @param {boolean} legacy */
function entityType(budget,raw,legacy) {
  budget.step(raw.length*3+3);let separator;
  try{separator=resourceLocationSeparator(raw);}catch(error){
    if(!(error instanceof ResourceLocationError))throw error;
    fail(budget,legacy?'旧式实体悬浮信息的类型名称无效。':'实体悬浮信息的类型名称无效。');
  }
  const namespaceLength=separator<1?9:separator,pathLength=separator<0?raw.length:raw.length-separator-1;
  budget.step(6);budget.reserve((separator>0?1:0)+(separator>=0?1:0)+1,
    (separator>0?namespaceLength:0)+(separator>=0?pathLength:0)+namespaceLength+1+pathLength);
  const namespace=separator<1?'minecraft':raw.slice(0,separator),path=separator<0?raw:raw.slice(separator+1);
  const key=namespace+':'+path;
  budget.step(componentSelectorEntityTypes.length*(key.length+32)+1);
  if(componentSelectorEntityTypes.includes(key))return key;
  if(legacy)return 'minecraft:pig';
  fail(budget,'实体悬浮信息的类型未注册。');
}
/** @param {Ops} ops @param {unknown} input @param {Readonly<object>|undefined} textContext */
function modernEntity(ops,input,textContext) {
  const budget=ops.budget,control=ops.control.program();ops.readMap(input);
  return control.record([
    ()=>control.required(ops.readField(input,'type'),value=>entityType(budget,ops.readString(value),false)),
    ()=>control.required(ops.readField(input,'id'),value=>decodeComponentDomainUuid(ops,value)),
    ()=>control.lenientOptional(ops.readField(input,'name'),value=>decodeComponentTask(ops,value,textContext)),
  ],(type,id,name)=>entity(budget,type,id,name??null));
}
/** Java异常只按私有来源分类；供应端口、预算和签发异常继续硬传播。 @param {Budget} budget @param {unknown} error @returns {never} */
function legacyException(budget,error) {
  if(isComponentTextProviderFailure(error))throw error;
  if(componentSnbtSyntaxDetails(error))fail(budget,'旧式实体悬浮信息的 SNBT 无效。');
  if(componentJsonSyntaxDetails(error))fail(budget,'旧式实体悬浮信息的名称 JSON 无效。');
  const kind=componentJsonJavaExceptionKind(error);
  if(kind==='number')fail(budget,'旧式实体悬浮信息的名称数值无法转换。');
  if(kind==='null'||isComponentCodecJavaNullError(error))fail(budget,'旧式实体悬浮信息的名称包含 Java null。');
  if(isComponentExpressionBoundsError(error))fail(budget,'旧式实体悬浮信息的名称表达式超出范围。');
  throw error;
}
/** 名称DataResult保留至类型和UUID读取完毕，随后才map成实体；名称硬异常立即中止。
 * @param {Ops} source @param {Component} component @param {Readonly<object>|undefined} textContext */
function legacyEntity(source,component,textContext) {
  const budget=source.budget,control=source.control.program();
  if(textContext===undefined)throw new ComponentHoverPortError('textContext');
  const text=expandComponentTextForDecode(component,textContext,budget),tag=parseComponentSnbt(text,budget);
  const nbt=createComponentDomainOps('nbt',tag,budget);
  const root=parseComponentJson(nbt.readCompoundString(nbt.root,'name'),budget),json=createComponentDomainOps('json',root,budget);
  /** @type {unknown} */let nameError;
  return control.flatMap(()=>control.recover(()=>decodeComponentTask(json,json.root,textContext),error=>{
    if(!isComponentCodecDataError(error)||componentJsonSyntaxDetails(error))throw error;
    nameError=error;return false;
  }),name=>{
    const type=entityType(budget,nbt.readCompoundString(nbt.root,'type'),true);let id;
    try{id=parseComponentLegacyUuid(nbt.readCompoundString(nbt.root,'id'),budget);}catch(error){
      if(!(error instanceof ComponentUuidError))throw error;fail(budget,'旧式实体悬浮信息的 UUID 无效。');
    }
    if(nameError!==undefined)return control.map(()=>{throw nameError;},partial=>entity(budget,type,id,partial));
    return entity(budget,type,id,name);
  });
}
/** @param {Ops} source @param {Component} component @param {Readonly<object>|undefined} textContext */
function legacyItem(source,component,textContext) {
  const context=readComponentItemContext(source),budget=source.budget;
  if(!context)throw new ComponentHoverPortError('itemStack');
  if(textContext===undefined)throw new ComponentHoverPortError('textContext');
  const text=expandComponentTextForDecode(component,textContext,budget);
  let tag;
  try {tag=parseComponentSnbt(text,budget);}
  catch(error) {
    if(componentSnbtSyntaxDetails(error))fail(budget,'旧式物品悬浮信息的 SNBT 无效。');
    throw error;
  }
  const nbt=createComponentDomainOps('nbt',tag,budget),values=context.values.rebind(nbt);
  return source.control.program().map(()=>decodeItemNbtStackTask(values,nbt.root,context.defaults,'full'),decoded=>
    itemEvent(budget,requireItemNbtStack(decoded,values,nbt.root,context.defaults,'full')));
}
/** 两个完整dispatch分支各自读取action；无效动作不会读取contents/value。
 * @param {Ops} ops @param {unknown} input @param {boolean} legacy @param {Readonly<object>|undefined} textContext */
function dispatch(ops,input,legacy,textContext) {
  const budget=ops.budget,control=ops.control.program();ops.readMap(input);
  return control.flatMap(()=>control.required(ops.readField(input,'action'),value=>{
    const action=ops.readString(value);budget.step(actions.length*(action.length+12)+1);
    if(!actions.includes(action))fail(budget,'悬浮动作不允许从组件输入。');return action;
  }),action=>control.required(ops.readField(input,legacy?'value':'contents'),value=>{
    if(action==='show_item'){
      if(legacy)return control.flatMap(()=>decodeComponentTask(ops,value,textContext),component=>legacyItem(ops,component,textContext));
      const context=readComponentItemContext(ops);
      const item=(/** @type {'full'|'simple'} */variant)=>control.map(()=>context
        ?decodeItemNbtStackTask(context.values,value,context.defaults,variant):decodeBoundedItemStackTask(ops,value,variant),decoded=>{
        const stack=context?requireItemNbtStack(decoded,context.values,value,context.defaults,variant):requireBoundedItemStack(decoded,ops,value,variant);
        return itemEvent(budget,stack);
      });
      return control.withAlternative(()=>item('full'),()=>item('simple'));
    }
    if(action==='show_text')return control.map(()=>decodeComponentTask(ops,value,textContext),component=>event(budget,'show_text',component));
    const payload=()=>legacy?control.flatMap(()=>decodeComponentTask(ops,value,textContext),component=>
      control.recover(()=>legacyEntity(ops,component,textContext),error=>legacyException(budget,error))):modernEntity(ops,value,textContext);
    return control.map(payload,entityValue=>event(budget,'show_entity',entityValue));
  }));
}
/** 组件、Style及Hover使用同预算的显式程序任务，不以回调替代递归解码。
 * @param {unknown} domainOps @param {unknown} input @param {unknown} [textContext] */
export function decodeComponentHoverTask(domainOps,input,textContext) {
  const ops=requireComponentDomainOps(domainOps);
  const context=textContext===undefined?undefined:requireComponentTextContext(textContext);
  return ops.control.program().withAlternative(()=>dispatch(ops,input,false,context),()=>dispatch(ops,input,true,context));
}
/** @param {unknown} domainOps @param {unknown} input @param {unknown} [textContext] */
export function decodeComponentHoverEvent(domainOps,input,textContext) {
  const ops=requireComponentDomainOps(domainOps);
  return requireComponentHoverEvent(ops.control.program().run(decodeComponentHoverTask(ops,input,textContext)),ops.budget);
}
