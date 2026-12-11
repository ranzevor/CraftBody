import { types } from 'node:util';

/** @type {WeakMap<object,Readonly<{code:string,message:string}>>} */
const failures=new WeakMap();

export class ComponentNbtOpsError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code,message) {
    if(typeof code!=='string'||typeof message!=='string')throw new TypeError('NBT Ops 的失败代码与说明需要文本。');
    super(message);this.name='ComponentNbtOpsError';this.code=code;
    failures.set(this,Object.freeze({code,message}));}
}

/** 按签发时的失败分类转换类型不匹配，不读取外来错误或可改写的属性。
 * @param {unknown} error @returns {string|undefined} */
export function componentNbtMismatchMessage(error) {
  if(!error||typeof error!=='object'||types.isProxy(error))return undefined;
  const failure=failures.get(error);
  return failure?.code==='nbtTypeMismatch'?failure.message:undefined;
}
