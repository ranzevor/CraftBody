import { readDataRecord } from '../contracts/data-record.js';
import { EntityNetworkError } from '../contracts/entity-network.js';
/** @param {number} value */
export function encodeEntityCoordinate(value) {
  if(typeof value!=='number'||!Number.isFinite(value))throw new EntityNetworkError('invalidEntityPosition','实体基线需要有限坐标。');
  const scaled=value*4096;
  if(scaled>=2**63)return 9223372036854775807n;
  if(scaled<=-(2**63))return -9223372036854775808n;
  const lower=Math.floor(scaled);
  return BigInt(Math.abs(scaled)>=2**52?scaled:lower+(scaled-lower>=0.5?1:0));
}
/** VecDeltaCodec保留零增量轴，并按signed64加法和double转换解释其他轴。
 * @param {Readonly<import('../contracts/kernel.js').Position>} base @param {Readonly<import('../contracts/kernel.js').Position>} delta */
export function decodeEntityDelta(base,delta) {
  const position=readDataRecord(base,['x','y','z']),difference=readDataRecord(delta,['x','y','z']);
  /** @type {import('../contracts/kernel.js').Position} */const result={x:0,y:0,z:0};
  for(const key of /** @type {const} */(['x','y','z'])){
    const initial=position[key],change=difference[key];
    if(typeof initial!=='number'||!Number.isFinite(initial)||typeof change!=='number'||!Number.isInteger(change)||change< -32768||change>32767)
      throw new EntityNetworkError('invalidEntityDelta','实体相对位移需要有限基线和signed16增量。');
    const value=change===0?initial:Number(BigInt.asIntN(64,encodeEntityCoordinate(initial)+BigInt(change)))/4096;
    result[key]=value===0?0:value;
  }
  return Object.freeze(result);
}
