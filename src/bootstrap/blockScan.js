import { createHash, randomUUID } from 'node:crypto';
import { BlockScanError, blockScanContains, blockScanMatchesId, isBlockScanRequest, scanName } from '../contracts/block-scan.js';
import { displayState } from '../world/entityPickRay.js';
import { parseBlockState } from '../contracts/block-work.js';

/** @typedef {import('../contracts/block-scan.js').BlockScanRequest} Request */
/** @typedef {import('../contracts/block-scan.js').BlockScanResult} Result */
/** @typedef {import('../contracts/block-scan.js').ObservedBlock} Match */
/** @typedef {import('../contracts/block-scan.js').ScanReason} Reason */
/** @typedef {import('../contracts/kernel.js').WorldReadContext} Context */
/** @typedef {import('../contracts/kernel.js').Position} Position */
/** @typedef {import('../contracts/kernel.js').SessionSnapshot} Session */
/** @typedef {ReturnType<typeof import('../adapters/minecraft/minecraftDomain.js').createMinecraftDomain>} Domain */
/** @typedef {{playerPort:Pick<Domain['playerPort'],'snapshot'>,worldPort:Pick<Domain['worldPort'],'readDimension'|'readBorder'|'blockColumnRevision'>,
 * entityPort:Pick<Domain['entityPort'],'readSnapshot'|'readClientSnapshot'|'readPlayerMode'>}} ScanDomain */
/** @typedef {{read:(position:Position,signal:AbortSignal)=>import('../contracts/block-observation.js').BlockObservation,
 * getDomain:()=>ScanDomain|null,getSession:()=>Session,clock:import('../contracts/kernel.js').ClockPort}} Ports */
/** @typedef {{key:string,version:string,issued:number,positions:readonly Position[],index:number,
 * found:boolean,reasons:readonly Reason[],cached?:Result}} Page */

const sliceMs=8,maxCells=16,maxCursors=32,lifetimeMs=120000;

/** @param {Request} input */
function positions(input){
  const {x,y,z,radius,verticalRadius=radius}=input;
  const points=[];
  for(let dy=-verticalRadius;dy<=verticalRadius;dy++)for(let dz=-radius;dz<=radius;dz++)for(let dx=-radius;dx<=radius;dx++){
    const position={x:x+dx,y:y+dy,z:z+dz};
    if(blockScanContains(input,position))points.push({distance:dx*dx+dy*dy+dz*dz,position:Object.freeze(position)});
  }
  // 同距时保持 y、z、x 的固定顺序。续查只沿本次原始序列推进。
  return points.sort((a,b)=>a.distance-b.distance).map(row=>row.position);
}

/** @param {Ports} ports */
export function createBlockScan({read:readBlock,getDomain,getSession,clock}){
  /** @type {{context:Context,domain:ScanDomain,dimension:string}|null} */let active=null;
  /** @type {WeakMap<ScanDomain,number>} */const connections=new WeakMap();
  let sequence=0;
  let scanning=false;
  /** @param {Context} context */
  function validate(context){
    if(!active||context!==active.context||context.signal.aborted||getDomain()!==active.domain)return false;
    const current=getSession();
    return current.state==='ready'&&!current.isolated&&current.sessionRef===context.sessionRef&&
      current.epoch===context.epoch&&current.dimensionEpoch===context.dimensionEpoch&&
      current.executionGeneration===context.executionGeneration&&current.dimensionRef===active.dimension;
  }

  /** 只读取眼位到整个候选范围之间各列的方块修订，边缘多留一格给邻格形状。
   * 不在可观察距离内或尚有缺列时，保守地使用整个世界修订。
   * @param {ScanDomain['worldPort']} world @param {Context} context @param {Position} eye
   * @param {Pick<Request,'x'|'z'|'radius'>} input @param {number} fallback @param {boolean} light */
  function blockVersions(world,context,eye,{x,z,radius},fallback,light){
    const left=Math.floor((Math.min(eye.x,x-radius)-1)/16),right=Math.floor((Math.max(eye.x,x+radius+1)+1)/16);
    const near=Math.floor((Math.min(eye.z,z-radius)-1)/16),far=Math.floor((Math.max(eye.z,z+radius+1)+1)/16);
    if(!Number.isFinite(left+right+near+far)||right-left>6||far-near>6)return fallback;
    const versions=[];
    for(let i=left;i<=right;i++)for(let j=near;j<=far;j++){
      const version=world.blockColumnRevision(i,j,context,light);
      if(version===null)return fallback;
      versions.push(version);
    }
    return versions;
  }

  /** 只在采样版本时签发短期读资格。版本取相关区块与遮挡几何，不使用常规节拍、收包序号或静止位置采样序号。
   * @param {Pick<Request,'x'|'z'|'radius'>} input @param {AbortSignal} signal @param {boolean} [light] @param {boolean} [occupancy] */
  function version(input,signal,light=false,occupancy=false){
    const domain=getDomain(),session=getSession();
    if(!domain||session.state!=='ready'||session.isolated||!session.dimensionRef)return null;
    const {sessionRef,epoch,dimensionEpoch,executionGeneration,dimensionRef}=session;
    const context=Object.freeze({sessionRef,epoch,dimensionEpoch,executionGeneration,clock,signal,deadlineMonoMs:Number.MAX_SAFE_INTEGER});
    active={context,domain,dimension:dimensionRef};
    try{
      const player=domain.playerPort.snapshot(),eye=player.body.eyePosition,scope=player.scope;
      if(scope.sessionRef!==sessionRef||scope.epoch!==epoch||scope.dimensionEpoch!==dimensionEpoch||
        !eye||!player.coverage.player||player.deathObserved||!player.position.replyCompleted)return null;
      const world=domain.worldPort.readDimension(context),border=domain.worldPort.readBorder(context),entities=domain.entityPort;
      const bounds=border.value?.bounds;
      if(!bounds||border.stateRevision!==world.stateRevision)return null;
      // 边界插值期间世界修订可能不变。只将与本次范围相交的整格区间计入版本。
      const {x,z,radius}=input;
      /** @param {number} center @param {number} n */
      const clip=(center,n)=>Math.max(center-radius,Math.min(center+radius+1,n));
      const visibleBounds=[clip(x,Math.floor(bounds.minX)),clip(x,Math.ceil(bounds.maxX)),
        clip(z,Math.floor(bounds.minZ)),clip(z,Math.ceil(bounds.maxZ))];
      const network=entities.readSnapshot(context).value,client=entities.readClientSnapshot(context).value;
      if(!world.value||world.value.dimensionRef!==dimensionRef||world.value.configurationEpoch!==scope.configurationEpoch||
        !network||!client||network.lastSequence!==client.lastSequence||network.entities.length!==client.entities.length||
        network.binding.sessionRef!==sessionRef||network.binding.epoch!==epoch||network.binding.dimensionEpoch!==dimensionEpoch||
        network.binding.configurationEpoch!==scope.configurationEpoch||network.binding.worldRevision!==client.binding.worldRevision)return null;
      if(!connections.has(domain))connections.set(domain,++sequence);
      const digest=createHash('sha256');
      digest.update(JSON.stringify([connections.get(domain),sessionRef,epoch,dimensionEpoch,executionGeneration,dimensionRef,
        scope.configurationEpoch,scope.entityRevision,visibleBounds,
        blockVersions(domain.worldPort,context,eye,input,world.stateRevision,light),network.binding.worldRevision,eye.x,eye.y,eye.z,player.position.position.yaw,player.position.position.pitch,
        player.identity.entityId,client.localVehicleId,occupancy?player.body.boundingBox:null]));
      for(const row of client.entities){
        digest.update(JSON.stringify([row.entityId,row.incarnation,row.type,row.rootVehicleId,row.armorStandMarker,row.bounds,row.possiblePickBounds]));
      }
      for(const row of network.entities){
        const mode=row.type.name==='minecraft:player'&&row.uuid?entities.readPlayerMode(row.uuid):null;
        if(occupancy||mode!==null)digest.update(JSON.stringify([row.entityId,mode,occupancy?displayState(row):null]));
      }
      return validate(context)?{key:digest.digest('hex'),dimension:dimensionRef}:null;
    }catch{return null;}
    finally{active=null;}
  }

  /** 每个调用应用与角色各有一份独立的游标空间。
   * @returns {import('../contracts/block-scan.js').BlockScanPort} */
  function open(){
    /** @type {Map<string,Page>} */const pages=new Map();
    const expired=new Set();
    let disposed=false;
    /** @param {string} token */
    function retire(token){
      pages.delete(token);expired.add(token);
      if(expired.size>maxCursors)expired.delete(expired.keys().next().value);
    }
    /** @param {Request} input @param {AbortSignal} signal @returns {Result} */
    function read(input,signal){
      if(!isBlockScanRequest(input))throw new BlockScanError('invalidParameters');
      if(signal.aborted)throw new BlockScanError('cancelled');
      if(scanning||disposed)throw new BlockScanError('cursorExpired');
      scanning=true;
      try{
        const {x,y,z,shape,radius,verticalRadius=radius,limit=8,cursor,keyword}=input;
        const center=Object.freeze({x,y,z});
        const names=input.names?.map(scanName).sort();
        const key=JSON.stringify([x,y,z,shape,radius,verticalRadius,limit,names,keyword]);
        const began=clock.nowMonoMs();
        for(const [token,page] of pages)if(began<page.issued||began-page.issued>=lifetimeMs)retire(token);
        const previous=cursor?pages.get(cursor):undefined;
        if(cursor&&previous?.key!==key)throw new BlockScanError(expired.has(cursor)?'cursorExpired':'invalidCursor');
        const stamp=version(input,signal);
        /** @type {Match[]} */const blocks=[];
        /** @type {Set<Reason>} */const reasons=new Set(previous?.reasons);
        let found=previous?.found??false;
        /** @param {string|null} dimension @param {string|null} nextCursor @returns {Result} */
        function finish(dimension,nextCursor){
          const truncated=nextCursor!==null;
          if(truncated)reasons.add('truncated');
          const complete=reasons.size===0;
          const coverage=Object.freeze({strategy:/** @type {const} */('direct_line_of_sight'),complete,truncated,reasons:Object.freeze([...reasons])});
          return Object.freeze({center,shape,radius,verticalRadius,dimension,blocks:Object.freeze(blocks),coverage,nextCursor,
            status:found?'found':complete?'not_found':'inconclusive'});
        }
        /** @param {'expired'|'not_synced'} reason */
        function lost(reason){
          if(signal.aborted)throw new BlockScanError('cancelled');
          if(cursor){retire(cursor);throw new BlockScanError('cursorExpired');}
          found=false;blocks.length=0;reasons.clear();reasons.add(reason);
          return finish(null,null);
        }
        if(!stamp)return lost('not_synced');
        if(previous&&previous.version!==stamp.key)return lost('expired');
        if(previous?.cached)return previous.cached;
        const list=previous?.positions??positions(input);
        const start=previous?.index??0;
        let index=start;
        while(index<list.length&&index-start<maxCells&&blocks.length<limit){
          if(signal.aborted)throw new BlockScanError('cancelled');
          if(index>start&&clock.nowMonoMs()-began>=sliceMs)break;
          const position=list[index++],seen=readBlock(position,signal);
          if(disposed||seen.reason==='expired'||seen.position.x!==position.x||seen.position.y!==position.y||
            seen.position.z!==position.z||seen.dimension!==null&&seen.dimension!==stamp.dimension)return lost('expired');
          if(seen.reason){reasons.add(seen.reason);continue;}
          if(!seen.dimension||!seen.coverage.complete||seen.coverage.strategy!=='direct_line_of_sight'||!seen.block)return lost('not_synced');
          const value=parseBlockState(seen.block);
          if(!value)return lost('not_synced');
          if(!blockScanMatchesId(input,value.name))continue;
          blocks.push(Object.freeze({position,block:seen.block,face:seen.face}));found=true;
        }
        if(version(input,signal)?.key!==stamp.key||disposed)return lost('expired');
        if(signal.aborted)throw new BlockScanError('cancelled');
        let nextCursor=null;
        if(index<list.length){
          if(pages.size>=maxCursors)retire(/** @type {string} */(pages.keys().next().value));
          nextCursor=randomUUID();
          pages.set(nextCursor,{key,version:stamp.key,issued:previous?.issued??began,positions:list,index,found,reasons:[...reasons]});
        }
        const result=finish(stamp.dimension,nextCursor);
        if(previous)previous.cached=result;
        return result;
      }finally{scanning=false;}
    }
    return Object.freeze({read,dispose(){disposed=true;pages.clear();expired.clear();}});
  }
  return Object.freeze({open,validate,version});
}
