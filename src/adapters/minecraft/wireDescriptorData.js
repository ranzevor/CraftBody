import { types } from 'node:util';
import { DataRecordError, readDataRecord } from '../../contracts/data-record.js';
import { WireReadError } from './wireCursor.js';

/** @param {unknown} value @param {readonly string[]} names @param {string} code */
export function descriptorRecord(value,names,code) {
  try{return readDataRecord(value,names);}
  catch(error){if(error instanceof DataRecordError)throw new WireReadError(code,error.message);throw error;}
}
/** @param {unknown} value @param {number} size @param {string} code @returns {any[]} */
export function descriptorArray(value,size,code) {
  const reject=()=>{throw new WireReadError(code,'协议描述符需要固定长度的普通连续数据数组。');};
  if(types.isProxy(value)||!Array.isArray(value)||Object.getPrototypeOf(value)!==Array.prototype)reject();
  const list=/** @type {any[]} */(value);
  if(list.length!==size)reject();
  const keys=Reflect.ownKeys(list);
  if(keys.length!==size+1||keys.some((key,index)=>index<size?key!==String(index):key!=='length'))reject();
  return Array.from({length:size},(_,index)=>{
    const item=Object.getOwnPropertyDescriptor(list,String(index));
    if(!item||!Object.hasOwn(item,'value'))reject();
    return item?.value;
  });
}
