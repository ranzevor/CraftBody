import { randomUUID } from 'node:crypto';
import { BlockScanError } from '../contracts/block-scan.js';
import { parseBlockState, placementCandidates } from '../contracts/block-work.js';
import { previewSupport } from '../contracts/build-preview.js';
import { withinBlockReach } from '../world/blockInteractionRay.js';

/** @typedef {Readonly<import('../contracts/kernel.js').Position>} Position */
/** @typedef {import('../contracts/block-work.js').Face} Face */
/** @typedef {import('../contracts/block-observation.js').BlockObservation} Seen */
/** @typedef {import('../contracts/block-observation.js').BlockObservationReason} Reason */
/** @typedef {import('../contracts/interaction-observation.js').InteractionObservation} Hit */
/** @typedef {import('../contracts/build-preview.js').BuildPreviewRequest} BuildPreviewRequest */
/** @typedef {Required<Omit<BuildPreviewRequest,'cursor'>>} Options */
/** @typedef {import('../contracts/build-preview.js').Placement} BuildCandidate */
/** @typedef {import('../contracts/build-preview.js').PlacementPage} BuildPreviewResult */
/** @typedef {Readonly<{dimension:string,feet:Position,eye:Position,revision:string|number}>} BuildPreviewSnapshot */
/** @typedef {Readonly<{clock:Pick<import('../contracts/kernel.js').ClockPort,'nowMonoMs'>,
 * snapshot:(input:BuildPreviewRequest,signal:AbortSignal)=>BuildPreviewSnapshot|null,
 * block:(position:Position,signal:AbortSignal)=>Seen,
 * face:(target:import('../contracts/interaction-observation.js').InteractionTarget,signal:AbortSignal)=>Hit,
 * occupied:(position:Position,signal:AbortSignal)=>boolean|null}>} BuildPreviewPorts */
/** @typedef {Readonly<{read:(input:BuildPreviewRequest,signal:AbortSignal)=>BuildPreviewResult,dispose:()=>void}>} BuildPreviewPort */

const sliceMs=8,maxCells=16,maxReads=16,pageSize=8,maxCursors=32,lifetimeMs=120000,viewRange=64;
const air=new Set(['minecraft:air','minecraft:cave_air','minecraft:void_air']);
const danger=new Set(['minecraft:lava','minecraft:fire','minecraft:soul_fire']);

/** @param {BuildPreviewRequest} input @returns {Options} */
function options(input){
  const {radius=8,maxVerticalDiff=8,faceFilter='any',reachDistance=4.5,requireReach=true,requireVisibleReference=true,
    avoidHazards=true,avoidEntities=true,requireSafeSupport=true,maxResults=20,cursor}=input;
  const filters={radius,maxVerticalDiff,faceFilter,reachDistance,requireReach,requireVisibleReference,
    avoidHazards,avoidEntities,requireSafeSupport,maxResults};
  if(!Number.isInteger(radius)||radius<0||radius>128||!Number.isInteger(maxVerticalDiff)||maxVerticalDiff<0||
    !['any','up','down','horizontal'].includes(faceFilter)||maxVerticalDiff>16||
    !Number.isFinite(reachDistance)||reachDistance<0.5||reachDistance>32||
    ![requireReach,requireVisibleReference,avoidHazards,avoidEntities,requireSafeSupport].every(value=>typeof value==='boolean')||
    !Number.isInteger(maxResults)||maxResults<1||maxResults>100||
    cursor!==undefined&&(typeof cursor!=='string'||!cursor||cursor.length>64)||
    Object.keys(input).some(key=>key!=='cursor'&&!Object.hasOwn(filters,key)))throw new BlockScanError('invalidParameters');
  return Object.freeze(filters);
}

/** @param {Position} a @param {Position} b */
const same=(a,b)=>a.x===b.x&&a.y===b.y&&a.z===b.z;
/** @param {Position} p */
const key=p=>p.x+','+p.y+','+p.z;
/** @param {BuildPreviewSnapshot} view */
const stamp=({dimension,feet,eye,revision})=>JSON.stringify([dimension,key(feet),key(eye),revision]);

/** 分割尚未访问的长方体，只保留各自离眼位最近的格子作排序依据。每次弹出后最多新增六个不相交区域。
 * @param {Position} center @param {Position} eye @param {Options} filters */
function* cells(center,eye,filters){
  const {x,y,z}=center,{radius:r,maxVerticalDiff:v}=filters;
  /** @typedef {{lo:Position,hi:Position,p:Position,d:number}} Box */
  /** @type {Box[]} */const queue=[];
  /** @param {Box} a @param {Box} b */
  const compare=(a,b)=>a.d-b.d||a.p.y-b.p.y||a.p.z-b.p.z||a.p.x-b.p.x;
  /** @param {Position} lo @param {Position} hi */
  function insert(lo,hi){
    const dx=Math.max(lo.x-x,x-hi.x,0),dz=Math.max(lo.z-z,z-hi.z,0);
    if(dx*dx+dz*dz>r*r)return;
    /** @param {'x'|'y'|'z'} axis */
    const nearest=axis=>Math.max(lo[axis],Math.min(hi[axis],Math.ceil(eye[axis])-1));
    const p={x:nearest('x'),y:nearest('y'),z:nearest('z')};
    const d=Math.sqrt((p.x+0.5-eye.x)**2+(p.z+0.5-eye.z)**2+(p.y+0.5-eye.y)**2);
    if(filters.requireReach&&d>filters.reachDistance)return;
    const box={lo,hi,p,d};
    let child=queue.length;
    while(child){
      const parent=(child-1)>>>1;
      if(compare(queue[parent],box)<=0)break;
      queue[child]=queue[parent];
      child=parent;
    }
    queue[child]=box;
  }
  // 最小堆只移动一条父子链，最大半径时也不对整条候选队列做线性插入。
  function take(){
    const nearest=queue[0],tail=/** @type {Box} */(queue.pop());
    if(queue.length){
      let parent=0;
      while(parent*2+1<queue.length){
        let child=parent*2+1;
        if(child+1<queue.length&&compare(queue[child+1],queue[child])<0)child++;
        if(compare(tail,queue[child])<=0)break;
        queue[parent]=queue[child];
        parent=child;
      }
      queue[parent]=tail;
    }
    return nearest;
  }
  insert({x:x-r,y:y-v,z:z-r},{x:x+r,y:y+v,z:z+r});
  while(queue.length){
    const {lo,hi,p,d}=take();
    if(d>viewRange+Math.sqrt(0.75)){yield null;return;}
    const min={...lo},max={...hi};
    for(const axis of /** @type {const} */(['y','z','x'])){
      if(p[axis]>min[axis])insert({...min},{...max,[axis]:p[axis]-1});
      if(p[axis]<max[axis])insert({...min,[axis]:p[axis]+1},{...max});
      min[axis]=max[axis]=p[axis];
    }
    if((p.x-x)**2+(p.z-z)**2<=r*r)yield {position:Object.freeze(p),distance:d};
  }
}

/** @typedef {Readonly<{position:Position,distance:number}>} Cell */
/** @typedef {{block:string,face:Face|null,state:import('../contracts/block-work.js').BlockStateFilter}} Fact */
/** @typedef {{block:(p:Position)=>Fact|null,occupied:(p:Position)=>boolean|null,
 * usable:(p:Position,face:Face,observed:Face)=>boolean,missing:(reason:Reason)=>void}} Probe */

/** 一个目标格只返回一个参考面。先选面再核对整个邻域，未知邻格不能充当已排除的危险。
 * @param {Cell} cell @param {Options} filters @param {Probe} probe @returns {BuildCandidate|null} */
function choose({position,distance},filters,probe){
  const target=probe.block(position);
  if(!target)return null;
  const id=target.state.name;
  if(!air.has(id)&&id!=='minecraft:water'&&!(id==='minecraft:lava'&&!filters.avoidHazards))return null;
  if(filters.avoidEntities){
    const taken=probe.occupied(position);
    if(taken===null)probe.missing('not_synced');
    if(taken!==false)return null;
  }
  const neighbors=placementCandidates(position,undefined,false);
  for(const {position:reference,face} of neighbors){
    const horizontal=face!=='up'&&face!=='down';
    if(filters.faceFilter!=='any'&&(filters.faceFilter==='horizontal'?!horizontal:face!==filters.faceFilter))continue;
    const seen=probe.block(reference);
    if(!seen?.face)continue;
    const {name}=seen.state;
    if(air.has(name)||danger.has(name)||name==='minecraft:water'||name==='minecraft:crafting_table'||
      name==='minecraft:powder_snow')continue;
    const support=previewSupport(seen.state);
    if(support==='unsafe'&&filters.requireSafeSupport)continue;
    if(!support){probe.missing('unsupported');continue;}
    if(!probe.usable(reference,face,seen.face))continue;
    if(filters.avoidHazards){
      for(const neighbor of neighbors){
        const value=probe.block(neighbor.position);
        if(!value||danger.has(value.state.name))return null;
      }
    }
    return Object.freeze({position,reference:Object.freeze({position:Object.freeze(reference),block:seen.block,face}),
      distance,score:1/(1+distance)});
  }
  return null;
}

/** @typedef {{version:string,key:string,order:ReturnType<typeof cells>,current:IteratorResult<Cell|null,void>,
 * count:number,reason:Reason|null,blocks:Map<string,Seen>,hits:Map<string,Hit>,taken:Map<string,boolean|null>}} Scan */
/** @typedef {{scan:Scan,issued:number,cached?:BuildPreviewResult}} Page */
class Pause extends Error {}
class Changed extends Error {
  /** @param {'expired'|'not_synced'} [reason] */
  constructor(reason='expired'){super(reason);this.reason=reason;}
}

/** @param {BuildPreviewPorts} ports @param {Scan} scan @param {BuildPreviewSnapshot} view
 * @param {Options} filters @param {AbortSignal} signal @param {()=>void} guard @param {number} began @returns {Probe} */
function createProbe(ports,scan,view,filters,signal,guard,began){
  let reads=0;
  /** 预算到期时保留当前格已经核实的输入，续查不重复发起相同射线。
   * @template T @param {Map<string,T>} cache @param {string} id @param {()=>T} read @returns {T} */
  function inspect(cache,id,read){
    guard();
    if(cache.has(id)){
      const value=/** @type {T} */(cache.get(id));
      cache.delete(id);cache.set(id,value);
      return value;
    }
    if(reads>=maxReads||reads&&ports.clock.nowMonoMs()-began>=sliceMs)throw new Pause();
    reads++;
    const value=read();
    guard();
    if(cache.size>=64)cache.delete(/** @type {string} */(cache.keys().next().value));
    cache.set(id,value);
    return value;
  }
  /** @param {Reason} reason */
  function missing(reason){
    if(reason==='expired')throw new Changed();
    scan.reason??=reason;
    return null;
  }
  return {
    missing,
    occupied:p=>inspect(scan.taken,key(p),()=>ports.occupied(p,signal)),
    block(p){
      if(!withinBlockReach(p,view.eye,viewRange))return missing('out_of_range');
      const seen=inspect(scan.blocks,key(p),()=>ports.block(p,signal));
      if(!same(seen.position,p)||seen.dimension!==null&&seen.dimension!==view.dimension)throw new Changed();
      if(seen.reason)return missing(seen.reason);
      if(!seen.dimension||seen.coverage.strategy!=='direct_line_of_sight'||!seen.coverage.complete||!seen.block)return missing('not_synced');
      const state=parseBlockState(seen.block);
      if(!state||air.has(state.name)!==(seen.face===null))return missing('unsupported');
      return {block:seen.block,face:seen.face,state};
    },
    usable(p,face,observed){
      if(!filters.requireReach&&!filters.requireVisibleReference)return true;
      const hit=inspect(scan.hits,key(p)+face,()=>ports.face({...p,face},signal));
      if(!same(hit.position,p)||hit.dimension!==null&&hit.dimension!==view.dimension)throw new Changed();
      if(hit.reason&&hit.reason!=='out_of_reach'&&hit.reason!=='face_unreachable'){
        missing(hit.reason);return false;
      }
      if(!hit.dimension||hit.coverage.strategy!=='direct_line_of_sight'||!hit.coverage.complete||hit.withinReach===null){
        missing('not_synced');return false;
      }
      if(hit.reason==='out_of_reach')return !filters.requireReach&&observed===face;
      if(hit.reason==='face_unreachable')return !filters.requireReach&&observed===face||
        !filters.requireVisibleReference&&hit.withinReach;
      return hit.face===face&&hit.withinReach;
    }
  };
}

/** @param {BuildPreviewPorts} ports @returns {BuildPreviewPort} */
export function createBuildPreview(ports){
  /** @type {Map<string,Page>} */const pages=new Map();
  const expired=new Set();
  let active=false,disposed=false;
  /** @param {string} cursor */
  function retire(cursor){
    pages.delete(cursor);expired.add(cursor);
    if(expired.size>maxCursors)expired.delete(expired.keys().next().value);
  }
  /** @param {BuildPreviewRequest} input @param {AbortSignal} signal @returns {BuildPreviewResult} */
  function read(input,signal){
    if(!input||typeof input!=='object'||Array.isArray(input))throw new BlockScanError('invalidParameters');
    const filters=options(input),identity=JSON.stringify(filters),cursor=input.cursor;
    if(signal.aborted)throw new BlockScanError('cancelled');
    if(active||disposed)throw new BlockScanError('cursorExpired');
    const began=ports.clock.nowMonoMs();
    for(const [id,page] of pages)if(began<page.issued||began-page.issued>=lifetimeMs)retire(id);
    const previous=cursor?pages.get(cursor):undefined;
    if(cursor&&previous?.scan.key!==identity)throw new BlockScanError(expired.has(cursor)?'cursorExpired':'invalidCursor');
    function guard(){
      if(signal.aborted)throw new BlockScanError('cancelled');
      if(disposed)throw new Changed();
    }
    active=true;
    try{
      const view=ports.snapshot(filters,signal);
      guard();
      if(!view||!view.dimension||![view.feet.x,view.feet.y,view.feet.z,view.eye.x,view.eye.y,view.eye.z].every(Number.isFinite))
        throw new Changed('not_synced');
      const version=stamp(view);
      if(previous&&previous.scan.version!==version)throw new Changed();
      if(previous?.cached)return previous.cached;
      const center=Object.freeze({x:Math.floor(view.feet.x),y:Math.floor(view.feet.y),z:Math.floor(view.feet.z)});
      /** @returns {Scan} */
      function begin(){
        const order=cells(center,/** @type {BuildPreviewSnapshot} */(view).eye,filters);
        return {order,current:order.next(),version,key:identity,count:0,reason:null,
          blocks:new Map(),hits:new Map(),taken:new Map()};
      }
      const scan=previous?.scan??begin(),probe=createProbe(ports,scan,view,filters,signal,guard,began);
      /** @type {BuildCandidate[]} */const candidates=[];
      for(let i=0;i<maxCells&&!scan.current.done&&candidates.length<pageSize&&scan.count<filters.maxResults;i++){
        guard();
        if(i&&ports.clock.nowMonoMs()-began>=sliceMs)break;
        const cell=scan.current.value;
        if(!cell){probe.missing('out_of_range');scan.current=scan.order.next();break;}
        try{
          const candidate=choose(cell,filters,probe);
          if(candidate){candidates.push(candidate);scan.count++;}
          scan.current=scan.order.next();
        }catch(error){
          if(error instanceof Pause)break;
          throw error;
        }
      }
      guard();
      const latest=ports.snapshot(filters,signal);
      guard();
      if(!latest||stamp(latest)!==version)throw new Changed();
      let nextCursor=null;
      if(!scan.current.done&&scan.count<filters.maxResults){
        if(pages.size>=maxCursors)retire(/** @type {string} */(pages.keys().next().value));
        nextCursor=randomUUID();
        pages.set(nextCursor,{scan,issued:ports.clock.nowMonoMs()});
      }
      const result=Object.freeze({center,dimension:view.dimension,candidates:Object.freeze(candidates),nextCursor,
        complete:scan.current.done===true&&scan.reason===null,reason:scan.reason});
      if(previous)previous.cached=result;
      return result;
    }catch(error){
      if(previous)for(const [id,page] of pages)if(page.scan===previous.scan)retire(id);
      if(signal.aborted)throw new BlockScanError('cancelled');
      if(!(error instanceof Changed))throw error;
      if(cursor)throw new BlockScanError('cursorExpired');
      return Object.freeze({center:null,dimension:null,candidates:Object.freeze([]),nextCursor:null,complete:false,
        reason:error.reason});
    }finally{active=false;}
  }
  return Object.freeze({read,dispose(){disposed=true;pages.clear();expired.clear();}});
}
