import { createHash,randomUUID } from 'node:crypto';
import { EntityObservationError,entityInRange,entityMatches,isEntitiesRequest } from '../contracts/entity-observation.js';
import { resourceLocation } from '../contracts/resource-location.js';
import { createEntitySightTest,displayState,excludedFromPick } from '../world/entityPickRay.js';
import { entityTarget,entityVisibility } from '../world/entityVisibility.js';

/** @typedef {import('../contracts/kernel.js').Position} Position */
/** @typedef {import('../contracts/kernel.js').WorldReadContext} Context */
/** @typedef {import('../contracts/kernel.js').SessionSnapshot} Session */
/** @typedef {import('../contracts/entity-observation.js').EntitiesRequest} Request */
/** @typedef {import('../contracts/entity-observation.js').ObservedEntity} Observed */
/** @typedef {import('../contracts/entity-observation.js').EntityScanReason} Reason */
/** @typedef {import('../contracts/entity-observation.js').EntitiesResult} Result */
/** @typedef {import('../contracts/entity-observation.js').EntityResult} Single */
/** @typedef {import('../world/entityVisibility.js').Target} Target */
/** @typedef {import('../contracts/entity-network.js').EntityNetworkRecord} NetworkRow */
/** @typedef {import('../contracts/entity-client.js').EntityClientRecord} Body */
/** @typedef {{row:NetworkRow,body:Body,mode:number|null,distance:number}} Candidate */
/** @typedef {ReturnType<typeof import('../adapters/minecraft/minecraftDomain.js').createMinecraftDomain>} Domain */
/** @typedef {{playerPort:Pick<Domain['playerPort'],'snapshot'>,worldPort:Pick<Domain['worldPort'],'readDimension'|'readBorder'|'readBlock'|'hasColumn'|'receiveSequence'>,
 * entityPort:Pick<Domain['entityPort'],'readSnapshot'|'readClientSnapshot'|'readPlayerMode'>}} ReadDomain */
/** @typedef {{getDomain:()=>ReadDomain|null,getSession:()=>Session,clock:import('../contracts/kernel.js').ClockPort}} Ports */
/** @typedef {{revision:number,cells:Map<string,{point:Position,state:number|null}>,overflow:boolean}} Lines */
/** @typedef {{filter:string,version:string,issued:number,index:number,found:boolean,reasons:Reason[],lines:Lines,cached?:Result}} Page */
/** @typedef {{ref:string,id:number,incarnation:number}} Reference */
/** @typedef {Readonly<{key:string,species:string,position:Position}>} WatchedMob */
/** @typedef {Readonly<{dimension:string|null,entities:readonly WatchedMob[],complete:boolean}>} MobSample */

const maxCursors=32,maxAge=120000,sliceMs=8,maxActors=32,maxCells=1024;
const mobRange=Object.freeze(/** @type {const} */({shape:'sphere',radius:8,limit:16,category:'mob'}));
class Changed extends Error {}

/** @param {Position} point @param {Position} center */
function distance(point,center){return (point.x-center.x)**2+(point.y-center.y)**2+(point.z-center.z)**2;}

/** @param {Request} input @param {Position|null} center @param {string|null} dimension
 * @param {Observed[]} entities @param {boolean} found @param {Set<Reason>} reasons @param {string|null} nextCursor @returns {Result} */
function page(input,center,dimension,entities,found,reasons,nextCursor){
  const {shape,radius,verticalRadius=radius}=input,truncated=nextCursor!==null;
  if(truncated)reasons.add('truncated');
  const coverage=Object.freeze({strategy:/** @type {const} */('direct_line_of_sight'),
    complete:!reasons.size,truncated,reasons:Object.freeze([...reasons])});
  return Object.freeze({dimension,center,shape,radius,verticalRadius,entities:Object.freeze(entities),
    status:found?'found':coverage.complete?'not_found':'inconclusive',nextCursor,coverage});
}

/** 只授予当前同步查询栈的读取资格。引用随实体实例保留，游标还要绑定视线经过的地形和观察范围。
 * @param {Ports} ports */
export function createEntityObservation({getDomain,getSession,clock}){
  /** @type {{context:Context,domain:ReadDomain,dimension:string}|null} */let active=null;
  /** @type {WeakMap<ReadDomain,string>} */const connections=new WeakMap();

  /** @param {Context} context */
  function validate(context){
    if(!active||active.context!==context||context.signal.aborted||getDomain()!==active.domain)return false;
    const session=getSession();
    return session.state==='ready'&&!session.isolated&&session.gameVersion==='1.21.1'&&session.sessionRef===context.sessionRef&&
      session.dimensionRef===active.dimension&&session.epoch===context.epoch&&session.dimensionEpoch===context.dimensionEpoch&&
      session.executionGeneration===context.executionGeneration&&!context.signal.aborted;
  }

  /** @param {AbortSignal} signal @param {Request} [input] @param {ReadonlySet<string>} [watchNames] @param {'eye'|'feet'} [origin] */
  function capture(signal,input,watchNames,origin='eye'){
    const domain=getDomain(),session=getSession();
    if(!domain||session.state!=='ready'||session.isolated||!session.dimensionRef)return null;
    const {sessionRef,dimensionRef:dimension,epoch,dimensionEpoch,executionGeneration}=session;
    const context=Object.freeze({sessionRef,epoch,dimensionEpoch,executionGeneration,clock,signal,deadlineMonoMs:Number.MAX_SAFE_INTEGER});
    active={domain,context,dimension};
    if(!validate(context))return null;
    const {playerPort,worldPort:world,entityPort:entities}=domain;
    const received=world.receiveSequence(),player=playerPort.snapshot(),eye=player.body.eyePosition,scope=player.scope;
    if(!eye||![eye.x,eye.y,eye.z].every(Number.isFinite)||!player.coverage.player||player.deathObserved||
      !player.position.replyCompleted||scope.sessionRef!==sessionRef||scope.epoch!==epoch||scope.dimensionEpoch!==dimensionEpoch||
      player.identity.resolvedDimension.dimensionRef!==dimension)return null;
    // 导航用脚位比较候选和到达距离。观察射线始终从眼位发出。
    const viewpoint=Object.freeze({x:eye.x,y:eye.y,z:eye.z});
    const point=origin==='feet'?player.position.position:viewpoint;
    if(!point||point.x===null||point.y===null||point.z===null||![point.x,point.y,point.z].every(Number.isFinite))return null;
    const center=Object.freeze({x:point.x,y:point.y,z:point.z}),own=player.identity.entityId;
    const geometry=world.readDimension(context),revision=geometry.stateRevision,dim=geometry.value;
    const border=world.readBorder(context),limits=border.value?.bounds;
    if(!dim||dim.dimensionRef!==dimension||dim.configurationEpoch!==scope.configurationEpoch||
      dim.sessionEpoch!==epoch||!limits||border.stateRevision!==revision)return null;
    const network=entities.readSnapshot(context).value,client=entities.readClientSnapshot(context).value;
    if(!network||!client||network.binding.configurationEpoch!==scope.configurationEpoch||
      network.entities.length>4096||network.entities.length!==client.entities.length)return null;
    /** @type {Map<string,number|null>} */const modes=new Map();
    /** @param {string} uuid */
    function playerMode(uuid){
      if(!modes.has(uuid))modes.set(uuid,entities.readPlayerMode(uuid));
      return modes.get(uuid)??null;
    }
    const positionRevision=player.position.revision,bodyRevision=player.body.revision,clientRevision=client.revision;
    const sight=createEntitySightTest(network,client,own,context,playerMode);
    if(!sight)return null;
    if(!connections.has(domain))connections.set(domain,randomUUID());
    const worldBinding=JSON.stringify([connections.get(domain),sessionRef,epoch,dimensionEpoch,dimension,
      scope.configurationEpoch,network.binding.worldRevision]);
    const binding=JSON.stringify([worldBinding,executionGeneration,scope.entityRevision,own]);
    const low=dim.minY,high=low+dim.worldHeight;
    /** @param {Position} p */
    const inside=p=>p.x>=limits.minX&&p.x<limits.maxX&&p.z>=limits.minZ&&p.z<limits.maxZ&&p.y>=low&&p.y<high;
    /** @type {Set<Reason>} */const reasons=new Set();
    const digest=createHash('sha256').update(binding);
    if(input){
      const r=input.radius,h=input.verticalRadius??r;
      const minX=center.x-r,maxX=center.x+r,minZ=center.z-r,maxZ=center.z+r;
      if(!inside({x:minX,y:center.y-h,z:minZ})||!inside({x:maxX,y:center.y+h,z:maxZ}))reasons.add('out_of_bounds');
      digest.update(JSON.stringify([center,viewpoint,low,high,client.localVehicleId,Math.max(minX,limits.minX),Math.min(maxX,limits.maxX),
        Math.max(minZ,limits.minZ),Math.min(maxZ,limits.maxZ),[...reasons]]));
      for(let x=Math.floor(minX/16);x<=Math.floor(maxX/16);x++)for(let z=Math.floor(minZ/16);z<=Math.floor(maxZ/16);z++){
        const dx=Math.max(16*x-center.x,center.x-16*(x+1),0),dz=Math.max(16*z-center.z,center.z-16*(z+1),0);
        if(input.shape!=='box'&&dx*dx+dz*dz>r*r)continue;
        const loaded=world.hasColumn(x,z,context);
        if(loaded===null)return null;
        if(!loaded)reasons.add('not_loaded');
        digest.update(loaded?'1':'0');
      }
    }

    const rows=new Map(network.entities.map(row=>[row.entityId,row]));
    // 范围只筛选实体位置。靠边的身体可能探出范围，射线到达其侧面前的遮挡也必须使缓存失效。
    const radius=input?.radius??0;
    let left=center.x-radius,right=center.x+radius,near=center.z-radius,far=center.z+radius;
    if(input&&!watchNames)for(const body of client.entities){
      const box=body.bounds??body.possiblePickBounds,p=body.position;
      if(!box||!p||!inside(p)||!entityInRange(input,center,p))continue;
      const row=rows.get(body.entityId);
      if(!row||body.armorStandMarker||displayState(row)==='hidden'||body.type==='minecraft:player'&&row.uuid&&playerMode(row.uuid)===3)continue;
      left=Math.min(left,box.minX);right=Math.max(right,box.maxX);
      near=Math.min(near,box.minZ);far=Math.max(far,box.maxZ);
    }
    /** @type {Map<number,Candidate>} */const targets=new Map();
    // 最多 4096 个实例。只对相关几何与展示字段做一次有界摘要，文本及物品留到真正检查这一页时再读取。
    const sizes=new Float64Array(input&&!watchNames?client.entities.length*20:0);
    let used=0,unbounded=false;
    for(const body of client.entities){
      const row=rows.get(body.entityId);
      if(!row||body.entityId===own||row.incarnation!==body.incarnation||row.type.name!==body.type)return null;
      const mode=body.type==='minecraft:player'&&row.uuid?playerMode(row.uuid):null,displayStateNow=displayState(row);
      if(body.armorStandMarker||body.type==='minecraft:marker'||mode===3||displayStateNow==='hidden')continue;
      const position=body.position??row.targetPosition;
      const relevant=inside(position)&&(!input||entityInRange(input,center,position));
      if(relevant&&(!watchNames||watchNames.has(body.type)))targets.set(row.entityId,{row,body,mode,distance:distance(position,center)});
      if(input&&!watchNames){
        // 以实际几何和可显示字段判断变化，普通客户端节拍、转头、属性包与光照包自身不使游标失效。
        const box=body.bounds??body.possiblePickBounds;
        const nearby=box&&box.maxX>=left&&box.minX<=right&&box.maxZ>=near&&box.minZ<=far;
        if(!box&&!excludedFromPick(body.type))unbounded=true;
        if(relevant||nearby){
          let display=0;
          if(relevant)for(const entry of row.metadata){
            if(entry.key===2||entry.key===3||entry.key===6||entry.key===8&&body.type==='minecraft:item')
              display=Math.max(display,entry.sequence);
          }
          const fields=[body.entityId,body.incarnation,row.wireTypeId,mode??-1,body.rootVehicleId,
            Number(displayStateNow==='unknown'),Number(body.vehicleId!==null),Number(body.bodyReason!==null),Number(body.position!==null),
            position.x,position.y,position.z,box?.minX??NaN,box?.minY??NaN,box?.minZ??NaN,
            box?.maxX??NaN,box?.maxY??NaN,box?.maxZ??NaN,Number(!!body.bounds),display];
          sizes.set(fields,used);used+=fields.length;
        }
      }
    }
    if(rows.size!==client.entities.length)return null;
    digest.update(unbounded?'1':'0').update(new Uint8Array(sizes.buffer,0,used*Float64Array.BYTES_PER_ELEMENT));
    /** @type {Map<string,import('../world/blockInteractionRay.js').Cell|null>} */const sampled=new Map();
    /** @param {Position} position */
    function readCell(position){
      if(!validate(context))throw new Changed();
      const key=position.x+','+position.y+','+position.z;
      if(sampled.has(key))return sampled.get(key)??null;
      const hit=world.readBlock(position,context);
      if(!validate(context)||hit.stateRevision!==revision||hit.reason==='stale'||hit.epoch!==epoch||hit.dimensionEpoch!==dimensionEpoch)throw new Changed();
      const cell=hit.value?.rule&&hit.value.stateId===hit.value.rule.stateId?{rule:hit.value.rule,stateId:hit.value.stateId}:null;
      sampled.set(key,cell);
      return cell;
    }
    /** 仅在世界修订改变时重读已用过的视线格。超过有界记录后，改为严格绑定原世界修订。
     * @param {Lines} lines */
    function verify(lines){
      if(revision===lines.revision)return;
      if(lines.overflow)throw new Changed();
      for(const {point,state} of lines.cells.values())if((readCell(point)?.stateId??null)!==state)throw new Changed();
      lines.revision=revision;
    }
    /** @param {Target} target @param {Lines} [lines] */
    function visible(target,lines){
      const p=target.position;
      if(world.hasColumn(Math.floor(p.x/16),Math.floor(p.z/16),context)!==true)return 'not_loaded';
      return entityVisibility(viewpoint,target,point=>{
        const cell=readCell(point);
        if(lines&&!lines.overflow){
          const key=point.x+','+point.y+','+point.z;
          if(lines.cells.size>=maxCells&&!lines.cells.has(key))lines.overflow=true;
          else lines.cells.set(key,{point,state:cell?.stateId??null});
        }
        return cell;
      },/** @type {NonNullable<typeof sight>} */(sight));
    }
    function current(){
      const latest=playerPort.snapshot(),fresh=world.readDimension(context);
      const result=validate(context)&&latest.scope===scope&&!latest.deathObserved&&latest.coverage.player&&
        latest.position.revision===positionRevision&&latest.body.revision===bodyRevision&&
        fresh.value!==null&&fresh.stateRevision===revision&&world.receiveSequence()===received;
      if(!result||entities.readClientSnapshot(context).value?.revision!==clientRevision||!validate(context))throw new Changed();
    }
    return {binding,worldBinding,dimension,center,ownBox:player.body.boundingBox,revision,rows,targets,visible,verify,current,reasons,
      version:digest.digest('hex')};
  }

  /** 关注只保留本世界内的轮转位置。不签发公开引用，也不把动作代次或观察者位置当作生物代次。 */
  function openMobWatch(){
    const unavailable=Object.freeze({dimension:null,entities:Object.freeze([]),complete:false});
    let disposed=false,scope='';
    /** @type {number|null} */let after=null;
    /** @param {ReadonlySet<string>} names @param {AbortSignal} signal @returns {MobSample} */
    function list(names,signal){
      if(disposed||signal.aborted||active)return unavailable;
      try{
        const view=capture(signal,mobRange,names);
        if(!view)return unavailable;
        const actors=[...view.targets.values()].sort((a,b)=>a.body.entityId-b.body.entityId);
        const previous=scope===view.worldBinding?after:null;
        const start=previous===null?0:Math.max(0,actors.findIndex(candidate=>candidate.body.entityId>previous));
        /** @type {WatchedMob[]} */const entities=[];
        const began=clock.nowMonoMs();
        let complete=!view.reasons.size,scanned=0,last=previous;
        while(scanned<actors.length&&scanned<maxActors&&entities.length<mobRange.limit){
          if(disposed||signal.aborted)return unavailable;
          if(scanned&&clock.nowMonoMs()-began>=sliceMs)break;
          const {row,body,mode}=actors[(start+scanned)%actors.length];
          scanned++;last=body.entityId;
          const target=entityTarget(row,body,mode);
          if(!target||target.facts&&target.facts.category!=='mob')continue;
          const reason=view.visible(target);
          if(reason!==null){if(reason!=='not_visible')complete=false;continue;}
          if(!target.facts){complete=false;continue;}
          const key=createHash('sha256').update(JSON.stringify([view.worldBinding,target.id,target.incarnation])).digest('hex');
          entities.push(Object.freeze({key,species:target.facts.species,position:target.position}));
        }
        view.current();
        if(disposed||signal.aborted)return unavailable;
        scope=view.worldBinding;after=last;
        return Object.freeze({dimension:view.dimension,entities:Object.freeze(entities),complete:complete&&scanned===actors.length});
      }catch{return unavailable;}
      finally{active=null;}
    }
    return Object.freeze({list,dispose(){disposed=true;scope='';after=null;}});
  }

  /** @returns {import('../contracts/entity-observation.js').EntityObservationPort} */
  function open(){
    /** @type {Map<string,Reference>} */const references=new Map();
    /** @type {Map<number,Reference>} */const published=new Map();
    /** @type {Map<string,Page>} */const pages=new Map();
    const expired=new Set();
    let disposed=false,scope='';
    /** @param {string} cursor */
    function retire(cursor){
      pages.delete(cursor);expired.add(cursor);
      if(expired.size>maxCursors)expired.delete(expired.keys().next().value);
    }
    /** @param {NonNullable<ReturnType<typeof capture>>} view */
    function reconcile(view){
      if(view.binding!==scope){
        scope=view.binding;references.clear();published.clear();
        for(const cursor of pages.keys())retire(cursor);
      }
      for(const [id,ref] of published)if(view.rows.get(id)?.incarnation!==ref.incarnation){
        references.delete(ref.ref);published.delete(id);
      }
    }
    /** @param {Target} target @returns {Observed} */
    function issue(target){
      const {id,incarnation,facts}=target;
      if(!facts)throw new Changed();
      let record=published.get(id);
      if(!record){
        record={ref:randomUUID(),id,incarnation};
        published.set(id,record);references.set(record.ref,record);
      }
      return Object.freeze({...facts,entityRef:record.ref});
    }

    /** @param {string} entityRef @param {AbortSignal} signal @returns {Single} */
    function read(entityRef,signal){
      if(typeof entityRef!=='string'||!entityRef||[...entityRef].length>64)throw new EntityObservationError('invalidParameters');
      if(signal.aborted||active)throw new EntityObservationError('cancelled');
      const gone=Object.freeze({status:/** @type {const} */('expired'),dimension:null,entity:null});
      if(disposed||!references.has(entityRef))return gone;
      try{
        const view=capture(signal);
        if(signal.aborted)throw new EntityObservationError('cancelled');
        if(!view)return {status:'inconclusive',dimension:null,entity:null};
        reconcile(view);
        const ref=references.get(entityRef);
        if(!ref)return gone;
        const candidate=view.targets.get(ref.id),dimension=view.dimension;
        const target=candidate?entityTarget(candidate.row,candidate.body,candidate.mode):null;
        const reason=target?view.visible(target):'not_visible';
        view.current();
        if(disposed)return gone;
        if(target&&reason===null)return Object.freeze({status:'observed',dimension,entity:issue(target)});
        return Object.freeze({status:reason==='not_visible'?'not_visible':'inconclusive',dimension,entity:null});
      }catch{
        if(signal.aborted)throw new EntityObservationError('cancelled');
        return {status:'inconclusive',dimension:null,entity:null};
      }finally{active=null;}
    }

    /** @param {Request} input @param {AbortSignal} signal @param {'eye'|'feet'} [origin] @returns {Result} */
    function list(input,signal,origin='eye'){
      if(!isEntitiesRequest(input))throw new EntityObservationError('invalidParameters');
      if(signal.aborted||active||disposed)throw new EntityObservationError('cancelled');
      const {shape,radius,verticalRadius=radius,limit=8,cursor,category,species,name}=input;
      const wanted=species===undefined?undefined:resourceLocation(species);
      const filter=JSON.stringify([shape,radius,verticalRadius,limit,category,species,name,origin]);
      const began=clock.nowMonoMs();
      for(const [token,item] of pages)if(began<item.issued||began-item.issued>=maxAge)retire(token);
      const previous=cursor?pages.get(cursor):undefined;
      if(cursor&&previous?.filter!==filter)throw new EntityObservationError(expired.has(cursor)?'cursorExpired':'invalidCursor');
      try{
        const view=capture(signal,input,undefined,origin);
        if(!view)throw new Error('实体观察尚未就绪。');
        reconcile(view);
        const {center,dimension,version,revision}=view;
        if(previous&&previous.version!==version)throw new Changed();
        const lines=previous?.lines??{revision,cells:new Map(),overflow:false};
        view.verify(lines);
        if(previous?.cached){
          view.current();
          if(disposed||signal.aborted)throw new EntityObservationError('cancelled');
          return previous.cached;
        }
        const actors=[...view.targets.values()].sort((a,b)=>a.distance-b.distance||a.body.entityId-b.body.entityId);
        /** @type {Target[]} */const matches=[];
        const reasons=new Set(previous?.reasons??view.reasons);
        const first=previous?.index??0,started=clock.nowMonoMs();
        let index=first;
        while(index<actors.length&&index-first<maxActors){
          if(signal.aborted)throw new EntityObservationError('cancelled');
          if(index>first&&clock.nowMonoMs()-started>=sliceMs)break;
          const {row,body,mode}=actors[index];
          // 已知不匹配的实体不影响查询结果的完整度。它仍在视线检测和续查快照中，网络回退类型不能排除。
          if(wanted!==undefined&&row.wireTypeId===row.type.typeId&&row.type.name!==wanted){index++;continue;}
          const target=entityTarget(row,body,mode);
          if(!target||category!==undefined&&target.facts&&target.facts.category!==category){index++;continue;}
          const reason=view.visible(target,lines);
          if(reason===null&&target.facts){
            if(input.name!==undefined&&target.nameUnknown&&entityMatches({...input,name:undefined},target.facts))
              reasons.add('unsupported');
            if(entityMatches(input,target.facts)){
              if(matches.length===limit)break;
              matches.push(target);
            }
          }else if(reason&&reason!=='not_visible')reasons.add(reason);
          index++;
        }
        view.current();
        if(disposed||signal.aborted)throw new EntityObservationError('cancelled');
        const found=!!previous?.found||matches.length>0;
        const entities=matches.map(issue);
        let nextCursor=null;
        if(index<actors.length){
          if(pages.size>=maxCursors)retire(/** @type {string} */(pages.keys().next().value));
          nextCursor=randomUUID();
          pages.set(nextCursor,{filter,version,index,found,issued:previous?.issued??began,reasons:[...reasons],lines});
        }
        const result=page(input,center,dimension,entities,found,reasons,nextCursor);
        if(previous)previous.cached=result;
        return result;
      }catch(error){
        if(signal.aborted||disposed)throw new EntityObservationError('cancelled');
        if(error instanceof EntityObservationError)throw error;
        if(cursor){
          // 同一轮续查共享已核验的视线。任一页过期后，已缓存的上页也不能再签发那一页。
          for(const [token,item] of pages)if(item.lines===previous?.lines)retire(token);
          throw new EntityObservationError('cursorExpired');
        }
        return page(input,null,null,[],false,new Set([error instanceof Changed?'expired':'not_synced']),null);
      }finally{active=null;}
    }
    /** 仅在原授权实例中还原可见实体。编号与代次只交给内部交互，公开读取保留不透明引用。
     * @param {string} entityRef @param {AbortSignal} signal */
    function resolveVisible(entityRef,signal){
      const seen=read(entityRef,signal),record=references.get(entityRef);
      if(!record||seen.status!=='observed'||seen.entity?.entityRef!==entityRef)return null;
      return Object.freeze({entityRef,id:record.id,incarnation:record.incarnation,species:seen.entity.species});
    }
    return Object.freeze({list,read,resolveVisible,dispose(){
      disposed=true;references.clear();published.clear();pages.clear();expired.clear();
    }});
  }
  /** 预览只核对当前角色及已看见的身体。不可见实体的位置和身份均不参与候选列表。
   * @param {Position} position @param {AbortSignal} signal @returns {boolean|null} */
  function occupied(position,signal){
    if(active||signal.aborted)return null;
    const {x,y,z}=position;
    /** @param {import('../contracts/player-body.js').PlayerBoundingBox} box */
    const intersects=box=>box.maxX>x&&box.minX<x+1&&box.maxY>y&&box.minY<y+1&&box.maxZ>z&&box.minZ<z+1;
    try{
      const view=capture(signal);
      if(!view?.ownBox)return null;
      let taken=intersects(view.ownBox),unknown=false,remaining=maxActors;
      if(!taken)for(const {row,body,mode} of view.targets.values()){
        const box=body.bounds??body.possiblePickBounds;
        if(box&&!intersects(box))continue;
        if(remaining--<=0){unknown=true;break;}
        const target=entityTarget(row,body,mode);
        if(!target)continue;
        const reason=view.visible(target);
        if(reason==='not_visible')continue;
        if(reason){unknown=true;continue;}
        if(target.exact&&target.box){taken=intersects(target.box);if(taken)break;continue;}
        // 尚未核实成年或幼体高度时，只能确认实际看见的脚位点占据哪一格。
        const p=target.position;
        if(p.x>=x&&p.x<x+1&&p.y+0.001>=y&&p.y+0.001<y+1&&p.z>=z&&p.z<z+1){
          taken=true;break;
        }
        unknown=true;
      }
      view.current();
      return taken?true:unknown?null:false;
    }catch{return null;}
    finally{active=null;}
  }
  return Object.freeze({open,openMobWatch,occupied,validate});
}
