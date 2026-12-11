import { Buffer } from 'node:buffer';
import { types } from 'node:util';
import { requireComponentDomainOps } from './componentDomainOps.js';
import { requireComponentDecodeBudget } from './componentDecodeBudget.js';
import { ComponentCodecDataError } from './componentCodecControl.js';
import { requireComponentTextContext } from './componentText.js';
import { decodeComponentStyleTask,componentStyleEmpty,requireComponentStyle,isComponentStyleEmpty,applyComponentStyleTo } from './componentStyle.js';
import { compileComponentEntitySelector } from './componentEntitySelector.js';
import { compileComponentNbtPath } from './componentNbtPath.js';
import { compileComponentBlockCoordinates } from './componentBlockCoordinates.js';
import { parseComponentJson } from './componentJson.js';
import { resourceLocationSeparator,ResourceLocationError } from '../../contracts/resource-location.js';

/** @typedef {import('./componentDecodeBudget.js').ComponentDecodeBudget} Budget */
/** @typedef {import('./componentDomainOps.js').ComponentDomainOps} Ops */
/** @typedef {ReturnType<typeof compileComponentEntitySelector>['compiled']} Selector */
/** @typedef {ReturnType<typeof compileComponentNbtPath>['compiled']} NbtPath */
/** @typedef {ReturnType<typeof compileComponentBlockCoordinates>['compiled']} Coordinates */
/** @typedef {Readonly<{type:'string',value:string}>|Readonly<{type:'boolean',value:boolean}>|Readonly<{type:'byte'|'short'|'int'|'float'|'double',value:number}>|Readonly<{type:'long',value:bigint}>} Primitive */
/** @typedef {Readonly<{type:'entity',entity:string,compiledSelector:Selector}>|Readonly<{type:'block',block:string,compiledCoordinates:Coordinates}>|Readonly<{type:'storage',storage:string}>} DataSource */
/** @typedef {Readonly<{type:'text',text:string}>|Readonly<{type:'translatable',translate:string,fallback:string|null,with:readonly (Primitive|ComponentDomain)[]}>|Readonly<{type:'keybind',keybind:string}>|Readonly<{type:'score',name:string,objective:string,compiledSelector:Selector}>|Readonly<{type:'selector',selector:string,separator:ComponentDomain|null,compiledSelector:Selector}>|Readonly<{type:'nbt',nbt:string,interpret:boolean,separator:ComponentDomain|null,source:DataSource,compiledPath:NbtPath}>} Contents */
/** @typedef {Readonly<{contents:Contents,style:import('./componentStyle.js').ComponentStyle,siblings:readonly ComponentDomain[]}>} ComponentDomain */
/** @type {WeakMap<object,Budget>} */const components=new WeakMap();
/** @type {WeakSet<object>} */const completedDomains=new WeakSet();
/** @type {WeakMap<object,Budget>} */const contentsValues=new WeakMap();
/** @type {WeakMap<object,Budget>} */const dataSources=new WeakMap();
/** @type {WeakMap<Budget,readonly any[]>} */const emptyArrays=new WeakMap();
/** @type {WeakMap<Budget,Contents>} */const emptyLiterals=new WeakMap();
/** @type {WeakMap<Budget,ReturnType<typeof parseComponentJson>>} */const jsonEmpties=new WeakMap();
const contentNames=Object.freeze(['text','translatable','keybind','score','selector','nbt']);
const sourceNames=Object.freeze(['entity','block','storage']);
/** @type {WeakMap<Budget,ReturnType<Ops['control']['program']>>} */const programs=new WeakMap();
/** @param {Ops} ops */
function program(ops) {const cached=programs.get(ops.budget);if(cached)return cached;const value=ops.control.program();programs.set(ops.budget,value);return value;}

/** @param {Budget} budget @param {string} message @returns {never} */
function fail(budget,message) {
  budget.step(2);budget.reserve(1,Buffer.byteLength(message,'utf8'));
  throw new ComponentCodecDataError(message);
}
/** @param {Budget} budget */
function emptyArray(budget) {
  budget.step();const cached=emptyArrays.get(budget);if(cached)return cached;
  budget.step(2);budget.reserve(1,0);
  /** @type {never[]} */const value=[];Object.freeze(value);emptyArrays.set(budget,value);return value;
}
/** @param {unknown} value @param {unknown} sharedBudget @returns {ComponentDomain} */
export function requireComponentDomain(value,sharedBudget) {
  const budget=requireComponentDecodeBudget(sharedBudget);budget.step();
  if(!value||typeof value!=='object'||types.isProxy(value)||components.get(value)!==budget) {
    throw new TypeError('Component 需要同预算签发的领域值。');
  }
  return /** @type {ComponentDomain} */(value);
}
/** @param {Contents} value @param {Budget} budget */
function requireContents(value,budget) {
  budget.step();if(contentsValues.get(value)!==budget)throw new TypeError('Component contents 需要同预算签发。');
}
/** @param {Budget} budget @param {string} text @returns {Contents} */
function literal(budget,text) {
  budget.step(2);if(text==='') {const cached=emptyLiterals.get(budget);if(cached)return cached;}
  budget.step(5);budget.reserve(5,8);
  const value=Object.freeze({type:/** @type {const} */('text'),text});
  contentsValues.set(value,budget);if(text==='')emptyLiterals.set(budget,value);return value;
}
/** @param {Budget} budget @param {Contents} contents @param {ComponentDomain['style']} style @param {readonly ComponentDomain[]} siblings */
function component(budget,contents,style,siblings) {
  requireContents(contents,budget);requireComponentStyle(style,budget);budget.step(siblings.length+1);
  for(const sibling of siblings)requireComponentDomain(sibling,budget);
  if(!Object.isFrozen(siblings))throw new TypeError('Component siblings 需要已冻结的列表。');
  budget.step(7);budget.reserve(7,21);
  const value=Object.freeze({contents,style,siblings});components.set(value,budget);return value;
}
/** @param {unknown} value @param {unknown} sharedBudget @returns {string|null} */
export function componentDomainCollapsedText(value,sharedBudget) {
  const budget=requireComponentDecodeBudget(sharedBudget),current=requireComponentDomain(value,budget);budget.step(4);
  return current.contents.type==='text'&&current.siblings.length===0&&isComponentStyleEmpty(current.style,budget)
    ?current.contents.text:null;
}
/** @param {Budget} budget @param {number} index */
function indexBytes(budget,index) {
  let digits=1;
  while(index>=10) {budget.step();digits++;index=Math.floor(index/10);}
  return digits;
}
/** 根List复制首项，保留它已有的siblings，随后追加其余项。 @param {Budget} budget @param {readonly ComponentDomain[]} values */
function fromList(budget,values) {
  const first=requireComponentDomain(values[0],budget),length=first.siblings.length+values.length-1;
  let keyBytes=0;for(let index=0;index<length;index++)keyBytes+=indexBytes(budget,index);
  budget.step(length+3);budget.reserve(length+1,keyBytes);
  const siblings=[...first.siblings];
  for(let index=1;index<values.length;index++)siblings.push(values[index]);
  Object.freeze(siblings);return component(budget,first.contents,first.style,siblings);
}
/** ListCodec的实际failed余项与partial Pair由共用control保留；非空验证在物化之后执行。
 * @template T @param {Ops} ops @param {unknown} input @param {(input:any)=>T} decode @returns {Readonly<object>} */
function readList(ops,input,decode) {
  const budget=ops.budget,control=program(ops);
  return control.map(()=>control.list(()=>ops.readList(input),value=>control.map(()=>decode(value),decoded=>{
    budget.step(3);budget.reserve(3,5);return Object.freeze({value:decoded});
  }),failed=>ops.createList(failed)),pair=>pair.values);
}
/** @template T @param {Ops} ops @param {unknown} input @param {(input:any)=>T} decode */
function nonEmptyList(ops,input,decode) {
  return program(ops).flatMap(()=>readList(ops,input,decode),values=>{
    ops.budget.step();if(values.length===0)fail(ops.budget,'组件列表需要至少一项。');return values;
  });
}
/** @param {Ops} ops @param {unknown} input */
function resource(ops,input) {
  const raw=ops.readString(input),budget=ops.budget;budget.step(raw.length*3+3);
  let separator;
  try {separator=resourceLocationSeparator(raw);} catch(error) {
    if(error instanceof ResourceLocationError)fail(budget,'组件数据源的资源名称无效。');
    throw error;
  }
  const namespaceLength=separator<1?9:separator,pathLength=separator<0?raw.length:raw.length-separator-1;
  budget.step(6);budget.reserve((separator>0?1:0)+(separator>=0?1:0)+1,
    (separator>0?namespaceLength:0)+(separator>=0?pathLength:0)+namespaceLength+1+pathLength);
  const namespace=separator<1?'minecraft':raw.slice(0,separator),path=separator<0?raw:raw.slice(separator+1);
  return namespace+':'+path;
}
/** JAVA先完整转换再过滤；容器内部的Java null及数值构造硬错误不能回退。
 * @param {Ops} ops @param {unknown} input @returns {Primitive} */
function primitiveArgument(ops,input) {
  const budget=ops.budget;let source=input;
  if(input===null&&ops.kind==='json') {
    const existing=jsonEmpties.get(budget);
    if(existing===undefined) {const empty=parseComponentJson('null',budget);jsonEmpties.set(budget,empty);source=empty;}
    else source=existing;
  }
  const value=ops.convertToJava(source);budget.step(10);
  if(!['string','boolean','byte','short','int','long','float','double'].includes(value.type)) {
    fail(budget,'翻译参数需要字符串、布尔值、数值或组件。');
  }
  return /** @type {Primitive} */(value);
}
/** @param {Ops} ops @param {unknown} input @param {unknown} [textContext] @returns {Readonly<object>} */
function argument(ops,input,textContext) {
  return program(ops).withAlternative(()=>primitiveArgument(ops,input),()=>program(ops).map(
    ()=>decodeComponentTask(ops,input,textContext),value=>{
      const text=componentDomainCollapsedText(value,ops.budget);
      if(text===null)return value;
      ops.budget.step(5);ops.budget.reserve(5,9);
      return Object.freeze({type:/** @type {const} */('string'),value:text});
    }));
}
/** @param {Ops} ops @param {unknown} input @param {string} name @returns {Readonly<object>} */
function sourceByName(ops,input,name) {
  const budget=ops.budget,control=program(ops);
  return control.map(()=>control.required(ops.readField(input,name),value=>name==='storage'?resource(ops,value):ops.readString(value)),raw=>{
    /** @type {DataSource} */let result;
    if(name==='entity') {
      const compiledSelector=compileComponentEntitySelector(raw,budget).compiled;
      budget.step(7);budget.reserve(7,26);
      result=Object.freeze({type:/** @type {const} */('entity'),entity:raw,compiledSelector});
    } else if(name==='block') {
      const compiledCoordinates=compileComponentBlockCoordinates(raw,budget).compiled;
      budget.step(7);budget.reserve(7,28);
      result=Object.freeze({type:/** @type {const} */('block'),block:raw,compiledCoordinates});
    } else {
      budget.step(5);budget.reserve(5,11);
      result=Object.freeze({type:/** @type {const} */('storage'),storage:raw});
    }
    dataSources.set(result,budget);return result;
  });
}
/** @param {Ops} ops @param {unknown} input */
function dataSource(ops,input) {
  return program(ops).typedOrFuzzy(ops.readField(input,'source'),type=>{
    const name=ops.readString(type);ops.budget.step(4);
    if(!sourceNames.includes(name))fail(ops.budget,'组件 NBT 数据源类型无效。');
    return sourceByName(ops,input,name);
  },()=>program(ops).fuzzy(sourceNames.map(name=>()=>sourceByName(ops,input,name))));
}
/** @param {Ops} ops @param {unknown} input @param {string} name @param {unknown} [textContext] @returns {Readonly<object>} */
function contentByName(ops,input,name,textContext) {
  const budget=ops.budget,control=program(ops);
  /** @param {string} field */
  function stringField(field) {return control.required(ops.readField(input,field),value=>ops.readString(value));}
  /** @param {Contents} value */
  function signed(value) {contentsValues.set(value,budget);return value;}
  if(name==='text')return control.map(()=>stringField('text'),value=>literal(budget,value));
  if(name==='keybind')return control.map(()=>stringField('keybind'),keybind=>{
    budget.step(5);budget.reserve(5,11);return signed(Object.freeze({type:'keybind',keybind}));
  });
  if(name==='score')return control.required(ops.readField(input,'score'),score=>{
    ops.readMap(score);
    return control.record([
      ()=>control.required(ops.readField(score,'name'),value=>ops.readString(value)),
      ()=>control.required(ops.readField(score,'objective'),value=>ops.readString(value)),
    ],(scoreName,objective)=>{
      const compiledSelector=compileComponentEntitySelector(scoreName,budget).compiled;
      budget.step(9);budget.reserve(9,33);
      return signed(Object.freeze({type:'score',name:scoreName,objective,compiledSelector}));
    });
  });
  if(name==='translatable')return control.record([
    ()=>stringField('translate'),
    ()=>control.lenientOptional(ops.readField(input,'fallback'),value=>ops.readString(value)),
    ()=>control.map(()=>control.strictOptional(ops.readField(input,'with'),value=>readList(ops,value,item=>argument(ops,item,textContext))),
      token=>control.unwrapOptional(token)??emptyArray(budget)),
  ],(translate,fallback,parameters)=>{
    budget.step(9);budget.reserve(9,25);
    return signed(Object.freeze({type:'translatable',translate,fallback:fallback??null,with:parameters}));
  });
  if(name==='selector')return control.record([
    ()=>stringField('selector'),
    ()=>control.strictOptional(ops.readField(input,'separator'),value=>decodeComponentTask(ops,value,textContext)),
  ],(selector,separator)=>{
    const compiledSelector=compileComponentEntitySelector(selector,budget).compiled;
    const child=control.unwrapOptional(separator)??null;
    if(child!==null)requireComponentDomain(child,budget);
    budget.step(9);budget.reserve(9,37);
    return signed(Object.freeze({type:'selector',selector,separator:child,compiledSelector}));
  });
  return control.record([
    ()=>stringField('nbt'),
    ()=>control.lenientOptional(ops.readField(input,'interpret'),value=>ops.readBoolean(value),false),
    ()=>control.lenientOptional(ops.readField(input,'separator'),value=>decodeComponentTask(ops,value,textContext)),
    ()=>dataSource(ops,input),
  ],(nbt,interpret,separator,source)=>{
    budget.step();if(dataSources.get(source)!==budget)throw new TypeError('NBT数据源需要同预算签发。');
    const compiledPath=compileComponentNbtPath(nbt,budget).compiled,child=separator??null;
    if(child!==null)requireComponentDomain(child,budget);
    budget.step(13);budget.reserve(13,43);
    return signed(Object.freeze({type:'nbt',nbt,interpret,separator:child,source,compiledPath}));
  });
}
/** 内容族选择独立于extra及Style；typed失败不尝试其他内容族。
 * @param {Ops} ops @param {unknown} input @param {unknown} [textContext] */
function contents(ops,input,textContext) {
  return program(ops).typedOrFuzzy(ops.readField(input,'type'),type=>{
    const name=ops.readString(type);ops.budget.step(7);
    if(!contentNames.includes(name))fail(ops.budget,'组件内容类型无效。');
    return contentByName(ops,input,name,textContext);
  },()=>program(ops).fuzzy(contentNames.map(name=>()=>contentByName(ops,input,name,textContext))));
}
/** 子Component与Style、Hover共享显式程序及可选签发文本上下文。
 * @param {unknown} domainOps @param {unknown} input @param {unknown} [textContext] @returns {Readonly<object>} */
export function decodeComponentTask(domainOps,input,textContext) {
  const ops=requireComponentDomainOps(domainOps),budget=ops.budget,control=program(ops);
  const context=textContext===undefined?undefined:requireComponentTextContext(textContext);
  return control.nested(()=>control.withAlternative(
    ()=>control.withAlternative(
      ()=>control.map(()=>ops.readString(input),text=>component(budget,literal(budget,text),componentStyleEmpty(budget),emptyArray(budget))),
      ()=>control.map(()=>nonEmptyList(ops,input,value=>decodeComponentTask(ops,value,textContext)),values=>fromList(budget,values))),
    ()=>{
      ops.readMap(input);
      return control.record([
        ()=>contents(ops,input,context),
        ()=>control.map(()=>control.strictOptional(ops.readField(input,'extra'),value=>nonEmptyList(ops,value,item=>decodeComponentTask(ops,item,context))),
          token=>control.unwrapOptional(token)??emptyArray(budget)),
        ()=>decodeComponentStyleTask(ops,input,context),
      ],(content,extra,style)=>component(budget,content,style,extra));
    }));
}

/** 根程序使用显式执行栈；子组件共用父预算及程序实例。
 * @param {unknown} domainOps @param {unknown} input @param {unknown} [textContext] @returns {ComponentDomain} */
export function decodeComponentDomain(domainOps,input,textContext) {
  const ops=requireComponentDomainOps(domainOps);
  const value=requireComponentDomain(program(ops).run(decodeComponentTask(ops,input,textContext)),ops.budget);
  ops.budget.step();completedDomains.add(value);return value;
}

/** 独立组件字段沿父程序解码，只有完整成功的字段获得独立展开资格。
 * @param {unknown} domainOps @param {unknown} input @param {unknown} [textContext] @returns {Readonly<object>} */
export function decodeCompleteComponentTask(domainOps,input,textContext) {
  const ops=requireComponentDomainOps(domainOps),control=program(ops);
  return control.attempt(()=>{
    let failed=false;
    return control.map(()=>control.recover(()=>decodeComponentTask(ops,input,textContext),error=>{
      failed=true;throw error;
    }),decoded=>{
      const value=requireComponentDomain(decoded,ops.budget);
      if(!failed){ops.budget.step();completedDomains.add(value);}
      return value;
    });
  });
}

/** 只读取私有签发来源，预算和完整状态不从公开字段推断。 @param {unknown} value */
export function componentDomainSourceBudget(value) {
  if(!value||typeof value!=='object'||types.isProxy(value))throw new TypeError('文本需要已签发的组件来源。');
  const budget=components.get(value);if(!budget)throw new TypeError('文本需要已签发的组件来源。');return budget;
}
/** @param {unknown} value @returns {ComponentDomain} */
export function requireCompleteComponentDomain(value) {
  componentDomainSourceBudget(value);
  if(!completedDomains.has(/** @type {object} */(value)))throw new TypeError('独立文本展开需要完整成功的组件。');
  return /** @type {ComponentDomain} */(value);
}
/** 同预算的完整Component继承未指定样式，保留内容和兄弟节点。
 * @param {unknown} value @param {unknown} parentStyle @param {unknown} sharedBudget */
export function inheritComponentDomainStyle(value,parentStyle,sharedBudget) {
  const budget=requireComponentDecodeBudget(sharedBudget);
  const original=requireComponentDomain(requireCompleteComponentDomain(value),budget);
  const inherited=applyComponentStyleTo(original.style,parentStyle,budget);
  const result=component(budget,original.contents,inherited,original.siblings);
  completedDomains.add(result);
  return result;
}
/** 默认按键供应者及工程组合的真实literal构造。 @param {unknown} text @param {unknown} sharedBudget */
export function createComponentLiteralDomain(text,sharedBudget) {
  const budget=requireComponentDecodeBudget(sharedBudget);
  if(typeof text!=='string')throw new TypeError('literal内容需要原始字符串。');
  budget.step(text.length+2);budget.reserve(1,Buffer.byteLength(text,'utf8'));
  const value=component(budget,literal(budget,text),componentStyleEmpty(budget),emptyArray(budget));
  budget.step();completedDomains.add(value);return value;
}
