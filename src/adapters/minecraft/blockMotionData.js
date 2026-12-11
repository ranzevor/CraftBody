import data from './data/block-motion-1.21.1.json' with { type:'json' };
import { FluidEnvironmentError } from '../../contracts/block-motion.js';
/** @typedef {import('../../contracts/block-motion.js').BlockMotionRule} Rule */
if(data.gameVersion!=='1.21.1'||data.protocolVersion!==767||data.dataVersion!==3955||data.stateCount!==26684||data.states.length!==26684
  ||JSON.stringify(data.horizontalDirections)!=='[2,5,3,4]')throw new TypeError('方块运动数据与Java 1.21.1不匹配。');
/** @type {readonly Rule[]} */
const rules=Object.freeze(data.rules.map(raw=>{
  if([raw.friction,raw.speedFactor,raw.jumpFactor].some(value=>!Number.isFinite(value)||value<0||Math.fround(value)!==value)
    ||typeof raw.blocksMotion!=='boolean'||typeof raw.ice!=='boolean'||raw.sturdyFaces!==null&&(raw.sturdyFaces.length!==6||raw.sturdyFaces.some(value=>typeof value!=='boolean')))
    throw new TypeError('原生方块运动字段无效。');
  const fluid=raw.fluid;
  if(fluid!==null&&(!['water','lava'].includes(fluid.kind)||!Number.isInteger(fluid.amount)||fluid.amount<1||fluid.amount>8||typeof fluid.source!=='boolean'||typeof fluid.falling!=='boolean'
    ||fluid.ownHeight!==Math.fround(fluid.amount/9)||fluid.typeId!==(fluid.kind==='water'?(fluid.source?2:1):(fluid.source?4:3))))
    throw new TypeError('原生流体状态与注册序号不匹配。');
  return Object.freeze({...raw,fluid:fluid?Object.freeze(/** @type {import('../../contracts/block-motion.js').MotionFluid} */(fluid)):null,sturdyFaces:raw.sturdyFaces&&Object.freeze([...raw.sturdyFaces])});
}));
const states=Object.freeze([...data.states]);
if(states.some(index=>!Number.isInteger(index)||index<0||index>=rules.length))throw new TypeError('方块运动状态目录缺失。');
/** @type {import('../../contracts/block-motion.js').BlockMotionData} */
export const minecraftBlockMotion=Object.freeze({gameVersion:'1.21.1',protocolVersion:767,dataVersion:3955,stateCount:26684,
  stateById:stateId=>{if(!Number.isInteger(stateId)||stateId<0||stateId>=states.length)throw new FluidEnvironmentError('invalidMotionState','方块状态不属于固定运动目录。');return rules[states[stateId]];}});
