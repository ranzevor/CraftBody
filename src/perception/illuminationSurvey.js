import { setImmediate as nextTurn } from 'node:timers/promises';
import { buildKey,buildSupport } from '../contracts/build.js';
import { lightingColumns } from '../contracts/lighting-preview.js';
import { torch } from '../contracts/illumination.js';
import { createSelection } from './lightingPreview.js';

/** @typedef {import('../contracts/build.js').Point} Point */
/** @typedef {import('../contracts/illumination.js').IlluminationRequest} Request */
/** @typedef {Readonly<{name:string,stateId:number,kind:'solid'|'air'|'water'|'other',blockLight:number|null}>} Cell */
/** @typedef {Readonly<{point:Point,stateId:number,supportId:number}>} Candidate */
/** @typedef {Readonly<{read:(point:Point)=>Cell|null,occupied:(point:Point)=>boolean|null,
 * permitted:(point:Point)=>boolean,current:()=>boolean,now:()=>number}>} SurveyPorts */
/** @typedef {Readonly<{readings:import('../contracts/illumination.js').LightReadings,selected:Candidate[]}>} Survey */
const installed=new Set([torch,'minecraft:wall_torch','minecraft:lantern','minecraft:soul_torch',
  'minecraft:soul_wall_torch','minecraft:soul_lantern']);

/** 每个待查脚格只归入一类。无支撑和无净空的已知位置不算表面，遮挡和光照未决单列。
 * @param {Request} input @param {Point} center @param {SurveyPorts} ports @returns {Promise<Survey|null>} */
export async function surveyIllumination(input,center,ports){
  const {radius,verticalRadius,minDistanceBetweenTorches,minLight}=input;
  const selection=createSelection(minDistanceBetweenTorches),locked=new Set(input.protect.map(buildKey));
  /** @type {Candidate[]} */const candidates=[];
  /** @type {Point|null} */let firstDark=null,firstUnknown=null;
  let unknownCount=0,darkCount=0,checkedCount=0,lowest=16,since=ports.now();
  /** @param {Point} point */
  function unknown(point){unknownCount++;firstUnknown??=point;}
  if(!ports.current())return null;
  for(const {x,z} of lightingColumns(center,radius)){
    /** @type {Map<number,Cell|null>} */const cells=new Map();
    /** @param {number} y */
    function at(y){
      if(!cells.has(y))cells.set(y,ports.read({x,y,z}));
      return cells.get(y);
    }
    for(let n=0;n<=2*verticalRadius;n++){
      const y=center.y+(n%2===0?n/2:-(n+1)/2),point={x,y,z};
      const feet=at(y);
      if(!feet){unknown(point);continue;}
      if(installed.has(feet.name))selection(point,true);
      if(feet.kind!=='air'&&feet.name!==torch)continue;
      const below=at(y-1);
      if(below&&below.kind!=='solid')continue;
      const above=at(y+1);
      if(above&&above.kind!=='air')continue;
      const light=feet.blockLight;
      if(!below||!above||light===null||!Number.isInteger(light)||light<0||light>15){unknown(point);continue;}
      checkedCount++;lowest=Math.min(lowest,light);
      if(light>=minLight)continue;
      darkCount++;firstDark??=point;
      if(feet.kind==='air'&&buildSupport(below.name)&&!locked.has(buildKey(point))&&ports.occupied(point)===false&&ports.permitted(point))
        candidates.push({point,stateId:feet.stateId,supportId:below.stateId});
    }
    if(ports.now()-since>=8){
      await nextTurn();
      if(!ports.current())return null;
      since=ports.now();
    }
  }
  if(!ports.current())return null;
  // 先登记整个范围内已见的光源，再按与中心的距离选点，防止后扫到的光源被遗漏。
  const selected=candidates.filter(row=>selection(row.point));
  return {selected,readings:{checkedCount,darkCount,unknownCount,confirmedCount:checkedCount-darkCount,
    blockLight:checkedCount?lowest:null,position:selected[0]?.point??firstDark??firstUnknown}};
}
