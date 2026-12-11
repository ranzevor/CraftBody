import { types } from 'node:util';

export class DataRecordError extends TypeError {
  /** @param {string} message */
  constructor(message) {super(message);this.name='DataRecordError';}
}

/** @param {unknown} value @param {readonly string[]} names @returns {Record<string,unknown>} */
export function readDataRecord(value,names) {
  if(!value||typeof value!=='object'||types.isProxy(value)||Array.isArray(value)
    ||![Object.prototype,null].includes(Object.getPrototypeOf(value))) {
    throw new DataRecordError('数据输入需要普通对象。');
  }
  const keys=Reflect.ownKeys(value);
  if(keys.length!==names.length||keys.some(key=>typeof key!=='string'||!names.includes(key))) {
    throw new DataRecordError('数据输入字段不匹配。');
  }
  /** @type {Record<string,unknown>} */const result={};
  for(const name of names) {
    const item=Object.getOwnPropertyDescriptor(value,name);
    if(!item||!Object.hasOwn(item,'value'))throw new DataRecordError('数据输入不能包含访问器。');
    if(name==='__proto__')Object.defineProperty(result,name,{value:item.value,enumerable:true,writable:true,configurable:true});
    else result[name]=item.value;
  }
  return result;
}
