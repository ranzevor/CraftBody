import { randomUUID } from 'node:crypto';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { BlockScanError } from '../contracts/block-scan.js';
import { isPlainFullBlock } from '../contracts/block-work.js';
import { createLightingPreview } from '../perception/lightingPreview.js';
import { validRegionCenter } from '../contracts/region.js';
import { createRegionScan } from '../perception/region.js';

/** @typedef {import('../contracts/kernel.js').Position} Point */
/** @typedef {import('../contracts/region.js').RegionRequest} Request */
/** @typedef {import('../contracts/region.js').RegionPage} Page */
/** @typedef {import('../contracts/block-observation.js').BlockObservationReason} Reason */
/** @typedef {import('../perception/lightingPreview.js').LightingReader} Reader */
/** @typedef {import('../contracts/lighting-preview.js').LightingRequest} LightingRequest */
/** @typedef {import('../contracts/lighting-preview.js').LightingPage} LightingPage */
/** @typedef {ReturnType<typeof import('./blockObservation.js').createBlockObservation>['readSurface']} Surface */
/** @typedef {ReturnType<typeof import('./blockScan.js').createBlockScan>['version']} Version */
/** @typedef {{version:Version,readSurface:Surface,origin:()=>Point|null,rules:import('../contracts/block-rules.js').BlockRulesPort,
 * clock:import('../contracts/kernel.js').ClockPort}} Ports */
/** @typedef {(position:Point,signal:AbortSignal)=>boolean|null} Occupied */
/** @typedef {Readonly<{center:Point|null,dimension:string|null,radius:number,reason:Reason|null,
 * complete:boolean,nextCursor:string|null}>} Coverage */
/** @typedef {{done:boolean,column:{complete:boolean}|null}} Step */
const pageColumns=8,sliceMs=8,maxCursors=32,lifetimeMs=120000;

/** @param {import('../contracts/block-rules.js').BlockRulesPort} rules
 * @param {Point} position @param {import('../contracts/block-rules.js').BlockStateRule} rule */
export function surfaceMaterial(rules,position,rule){
  if(rule.isAir)return 'air';
  if(rule.name==='minecraft:water'&&rule.fluid?.kind==='water')return 'water';
  if(rule.fluid||rule.collisionFamily!=='static'||['minecraft:magma_block','minecraft:cactus'].includes(rule.name))return 'other';
  const boxes=rules.collisionAt(rule.stateId,position,null).boxes;
  const b=boxes?.length===1?boxes[0]:null;
  return b&&b.minX===0&&b.minY===0&&b.minZ===0&&b.maxX===1&&b.maxY===1&&b.maxZ===1?'solid':'other';
}

/** @param {Ports} ports @returns {import('../contracts/region.js').RegionPort} */
export function createRegionObservation(ports){
  return createColumnQuery(ports,regionPlan);
}

/** @param {Request} input */
function regionPlan(input){
  const {x,y,z,radius=12,mode='full'}=input;
  if(!validRegionCenter(input)||!Number.isInteger(radius)||radius<4||radius>24||
    !['full','topography','shelter_analysis'].includes(mode))throw new BlockScanError('invalidParameters');
  return {query:JSON.stringify([x,y,z,radius,mode]),radius,
    target:x!==undefined&&y!==undefined&&z!==undefined?{x,y,z}:null,
    /** @param {Point} center */
    start:center=>createRegionScan({center,radius,mode}),
    /** @param {Coverage} coverage @param {import('../perception/region.js').RegionStep[]} steps @returns {Page} */
    project(coverage,steps){
      return Object.freeze({...coverage,mode,columns:Object.freeze(steps.flatMap(row=>row.column?[row.column]:[])),
        candidates:Object.freeze(steps.flatMap(row=>row.candidates))});
    }};
}

/** @param {Ports&{occupied:Occupied}} ports @returns {import('../contracts/lighting-preview.js').LightingPort} */
export function createLightingObservation(ports){
  return createColumnQuery(ports,lightingPlan,ports.occupied);
}

/** @param {LightingRequest} input */
function lightingPlan(input){
  const {radius=8,minDistanceBetweenTorches=5}=input;
  if(!Number.isInteger(radius)||radius<3||radius>24||!Number.isSafeInteger(minDistanceBetweenTorches)||
    minDistanceBetweenTorches<1)throw new BlockScanError('invalidParameters');
  return {query:JSON.stringify([radius,minDistanceBetweenTorches]),radius,target:null,
    /** @param {Point} center */
    start:center=>createLightingPreview({center,radius,minDistanceBetweenTorches}),
    /** @param {Coverage} coverage @param {import('../perception/lightingPreview.js').LightingStep[]} steps @returns {LightingPage} */
    project(coverage,steps){
      return Object.freeze({...coverage,columns:Object.freeze(steps.flatMap(row=>row.column?[row.column]:[])),
        estimatedTorches:steps.at(-1)?.estimatedTorches??0});
    }};
}

/** 地形和照明各自保留独立的角色游标及累计结果，共用同一套逐格读取和过期判定。
 * @template {{cursor?:string}} Q
 * @template {Step} S
 * @template P
 * @param {Ports} ports
 * @param {(input:Q)=>{query:string,radius:number,target:Point|null,
 * start:(center:Point)=>{advance:(read:Reader,signal:AbortSignal)=>S},project:(coverage:Coverage,steps:S[])=>P}} plan
 * @param {Occupied} [occupied] */
function createColumnQuery({version,readSurface,origin,rules,clock},plan,occupied){
  /** @typedef {{center:Point,query:string,revision:string,dimension:string,scan:ReturnType<ReturnType<typeof plan>['start']>,
   * reason:Reason|null,active:boolean,expired:boolean}} State */
  /** @typedef {{state:State,issued:number,cached:P|null}} Cursor */
  /** @type {Map<string,Cursor>} */const cursors=new Map();
  /** @type {Set<string>} */const expired=new Set();
  let disposed=false;
  /** @param {string} key */
  function retire(key){
    cursors.delete(key);
    if(expired.size>=maxCursors)expired.delete(/** @type {string} */(expired.values().next().value));
    expired.add(key);
  }
  /** @param {Q} input @param {AbortSignal} signal @returns {Promise<P>} */
  async function read(input,signal){
    if(disposed||signal.aborted)throw new BlockScanError('cancelled');
    const now=clock.nowMonoMs(),{cursor}=input;
    const {query,radius,target,start:begin,project}=plan(input);
    for(const [key,value] of cursors)if(now<value.issued||now-value.issued>=lifetimeMs)retire(key);
    const prior=cursor?cursors.get(cursor):null;
    if(cursor&&prior?.state.query!==query)throw new BlockScanError(expired.has(cursor)?'cursorExpired':'invalidCursor');
    if(prior?.state.expired)throw new BlockScanError('cursorExpired');
    const requested=prior?.state.center??target??origin();
    const center=requested?Object.freeze({...requested}):null;
    const start=center?version({...center,radius},signal,true,!!occupied):null;
    if(!start||!center){
      if(prior){prior.state.expired=true;throw new BlockScanError('cursorExpired');}
      return project({center,dimension:null,radius,reason:'not_synced',complete:false,nextCursor:null},[]);
    }
    /** @type {State} */
    const state=prior?.state??{center,query,revision:start.key,dimension:start.dimension,scan:begin(center),
      active:false,expired:false,reason:null};
    if(start.key!==state.revision){state.expired=true;throw new BlockScanError('cursorExpired');}
    if(prior?.cached)return prior.cached;
    if(state.active)throw new BlockScanError('invalidCursor');
    state.active=true;
    function check(){
      if(disposed||signal.aborted)throw new BlockScanError('cancelled');
      if(state.expired||cursor&&cursors.get(cursor)!==prior||
        version({...state.center,radius},signal,true,!!occupied)?.key!==state.revision)throw new BlockScanError('cursorExpired');
    }
    // 每列从低到高读取。只在脚格下方确为可支撑火把的可见方块时核对占位。
    /** @type {Point|null} */let support=null;
    /** @type {Reader} */
    const sample=position=>{
      const {observation,cell}=readSurface(position,signal);
      if(observation.reason==='expired'||observation.dimension!==null&&observation.dimension!==state.dimension)throw new BlockScanError('cursorExpired');
      if(observation.reason||!cell?.rule){
        support=null;
        state.reason??=observation.reason??'not_synced';
        return null;
      }
      const kind=surfaceMaterial(rules,position,cell.rule);
      const base=support;
      support=kind==='solid'&&(isPlainFullBlock(cell.rule.name)||
        ['minecraft:grass_block','minecraft:sand','minecraft:gravel','minecraft:gold_block'].includes(cell.rule.name))?position:null;
      const busy=occupied&&kind==='air'&&base&&base.x===position.x&&base.z===position.z&&base.y+1===position.y?
        occupied(position,signal):null;
      return {kind,blockLight:cell.blockLight,canPlace:busy===null?null:!busy};
    };
    try{
      /** @type {S[]} */const steps=[];
      let done=false,since=clock.nowMonoMs();
      while(!done&&steps.length<pageColumns){
        const next=state.scan.advance(sample,signal);
        done=next.done;
        if(next.column){
          steps.push(next);
          if(!next.column.complete)state.reason??='not_synced';
        }
        if(!done&&clock.nowMonoMs()-since>=sliceMs){
          await nextTurn();
          check();
          since=clock.nowMonoMs();
        }
      }
      check();
      const nextCursor=done?null:randomUUID();
      if(nextCursor){
        if(cursors.size>=maxCursors)retire(/** @type {string} */(cursors.keys().next().value));
        cursors.set(nextCursor,{state,issued:clock.nowMonoMs(),cached:null});
      }
      const result=project({center,dimension:state.dimension,radius,nextCursor,
        complete:done&&state.reason===null,reason:state.reason},steps);
      if(prior)prior.cached=result;
      return result;
    }catch(error){
      state.expired=true;
      if(disposed||signal.aborted)throw new BlockScanError('cancelled');
      if(!cursor&&error instanceof BlockScanError&&error.code==='cursorExpired')
        return project({center,dimension:null,radius,reason:'expired',complete:false,nextCursor:null},[]);
      throw error;
    }finally{state.active=false;}
  }
  return Object.freeze({read,dispose(){disposed=true;cursors.clear();expired.clear();}});
}
