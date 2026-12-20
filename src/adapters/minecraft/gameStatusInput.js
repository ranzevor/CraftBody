import { readDataRecord } from '../../contracts/data-record.js';

/** @typedef {Readonly<{level:number,progress:number,totalReported:number}>} Experience */
/** @typedef {Readonly<{dayTick:number,daylightCycle:boolean}>} Time */
/** @typedef {Readonly<{raining:boolean|null,rainLevel:number|null,thunderLevel:number|null}>} Weather */

/** 只保留同一次玩家绑定收到的输入。时刻是服务器最后一次下发的读数，不按本机时钟外推。 */
export function createGameStatusInput(){
  /** @type {Experience|null} */let experience=null;
  /** @type {Time|null} */let time=null;
  /** @type {bigint|null} */let ageTicks=null;
  /** @type {Weather} */let weather=Object.freeze({raining:null,rainLevel:null,thunderLevel:null});
  /** @param {unknown} value */
  function applyExperience(value){
    const {experienceBar,level,totalExperience}=readDataRecord(value,['experienceBar','level','totalExperience']);
    if(typeof experienceBar!=='number'||!Object.is(experienceBar,Math.fround(experienceBar))||
       typeof level!=='number'||!Number.isInteger(level)||level< -2147483648||level>2147483647||
       typeof totalExperience!=='number'||!Number.isInteger(totalExperience)||totalExperience< -2147483648||totalExperience>2147483647)
      throw new TypeError('经验输入格式无效。');
    experience=level>=0&&totalExperience>=0&&experienceBar>=0&&experienceBar<=1?
      Object.freeze({level,progress:experienceBar,totalReported:totalExperience}):null;
  }
  /** @param {unknown} value */
  function applyTime(value){
    const {time:day,age}=readDataRecord(value,['age','time']);
    if(typeof day!=='bigint'||BigInt.asIntN(64,day)!==day||typeof age!=='bigint'||BigInt.asIntN(64,age)!==age)
      throw new TypeError('时间输入需要完整的有符号长整数。');
    ageTicks=age;
    time=Object.freeze({dayTick:Number((day<0n?-day:day)%24000n),daylightCycle:day>=0n});
  }
  /** @param {unknown} value */
  function applyWeather(value){
    const {reason,gameMode:raw}=readDataRecord(value,['reason','gameMode']);
    if(reason==='start_raining'||reason==='stop_raining'){
      weather=Object.freeze({...weather,raining:reason==='start_raining'});
    }else if(reason==='rain_level_change'||reason==='thunder_level_change'){
      if(typeof raw!=='number'||!Object.is(raw,Math.fround(raw)))throw new TypeError('天气输入需要完整的单精度数值。');
      const level=raw>=0&&raw<=1?raw:null;
      weather=Object.freeze(reason==='rain_level_change'?{...weather,rainLevel:level}:{...weather,thunderLevel:level});
    }
  }
  return Object.freeze({applyTime,applyExperience,applyWeather,worldAge:()=>ageTicks,snapshot:()=>Object.freeze({time,weather,experience})});
}
