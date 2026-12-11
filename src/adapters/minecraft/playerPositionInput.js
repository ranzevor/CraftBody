import { readDataRecord } from '../../contracts/data-record.js';

/** 严格包体的flags按固定1.21.1低五位解释；源字段由领域验证。 @param {unknown} params @param {number} sequence */
export function playerPositionInput(params,sequence) {
  const input=readDataRecord(params,['teleportId','flags','x','y','z','yaw','pitch']),flags=readDataRecord(input.flags,['_value','x','y','z','yaw','pitch']);
  if(typeof flags._value!=='number'||!Number.isInteger(flags._value)||flags._value<0||flags._value>255||['x','y','z','yaw','pitch'].some((key,index)=>flags[key]!==Boolean(/** @type {number} */(flags._value)&2**index)))throw new TypeError('相对校正字段与原mask不一致。');
  return Object.freeze({sequence,teleportId:input.teleportId,flags:flags._value,x:input.x,y:input.y,z:input.z,yaw:input.yaw,pitch:input.pitch});
}
