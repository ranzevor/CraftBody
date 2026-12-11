import { Buffer } from 'node:buffer';
import { requireComponentDomainOps,createComponentDomainOps } from './componentDomainOps.js';
import { parseComponentJson } from './componentJson.js';
import { decodeComponentDomain,decodeComponentTask,decodeCompleteComponentTask } from './componentDomain.js';
import { ComponentCodecDataError } from './componentCodecControl.js';

/** @param {number} maxLength */
function requireLength(maxLength){if(!Number.isInteger(maxLength)||maxLength<0||maxLength>2147483647)throw new TypeError('FLAT长度上限需要零至signed32最大值的整数。');}
/** @param {import('./componentDomainOps.js').ComponentDomainOps} ops @param {unknown} input @param {number} maxLength */
function readFlatSource(ops,input,maxLength){
  const budget=ops.budget,text=ops.readString(input);budget.step(text.length+2);
  if(text.length>maxLength){const message='FLAT组件文本超过长度上限。';budget.reserve(1,Buffer.byteLength(message,'utf8'));throw new ComponentCodecDataError(message);}
  return createComponentDomainOps('json',parseComponentJson(text,budget),budget);
}
/** plain Ops子任务；内部永远JsonOps，不启动独立根执行或签完成标记。
 * @param {unknown} domainOps @param {unknown} input @param {number} [maxLength] @param {unknown} [textContext] @returns {Readonly<object>} */
export function decodeFlatComponentTask(domainOps,input,maxLength=2147483647,textContext){
 const ops=requireComponentDomainOps(domainOps);requireLength(maxLength);
 return ops.control.program().nested(()=>{const json=readFlatSource(ops,input,maxLength);return decodeComponentTask(json,json.root,textContext);});
}

/** 独立FLAT字段与父程序共享执行栈，完整成功后保留独立展开语义。
 * @param {unknown} domainOps @param {unknown} input @param {number} [maxLength] @param {unknown} [textContext] @returns {Readonly<object>} */
export function decodeCompleteFlatComponentTask(domainOps,input,maxLength=2147483647,textContext) {
 const ops=requireComponentDomainOps(domainOps);requireLength(maxLength);
 return ops.control.program().nested(()=>{const json=readFlatSource(ops,input,maxLength);return decodeCompleteComponentTask(json,json.root,textContext);});
}

/** plain Ops的FLAT入口；JSON/NBT转换使用原累计预算。完整RegistryOps在领域上下文装配后接入。
 * @param {unknown} domainOps @param {unknown} input @param {number} [maxLength] @param {unknown} [textContext] */
export function decodeFlatComponentDomain(domainOps,input,maxLength=2147483647,textContext) {
  const ops=requireComponentDomainOps(domainOps);requireLength(maxLength);
  const json=readFlatSource(ops,input,maxLength);
  return decodeComponentDomain(json,json.root,textContext);
}
