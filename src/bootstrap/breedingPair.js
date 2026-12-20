/** @typedef {import('../contracts/mount.js').MountTarget} Target */
/** @typedef {import('../contracts/mount.js').MountObservations} Observations */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').Position} Point */
/** @typedef {import('../contracts/entity-network.js').EntityNetworkRecord} Entity */
/** @typedef {import('../contracts/entity-network.js').EntityNetworkSnapshot} Network */
/** @typedef {{entityPort:{readSnapshot:(context:Context)=>{value:Network|null}}}} Domain */
/** @typedef {Readonly<{entityRef?:string,mateRef?:string,nearest?:string,radius:number}>} Request */
/** @typedef {'changed'|'unsupported'|'ambiguous'|'notFound'|'incomplete'|'separated'|'stopped'} Reason */
/** @typedef {Readonly<{target:Target,distance:number}>} Candidate */
/** @typedef {Pick<Network,'binding'|'revision'|'lastSequence'>} Origin */

const species=new Set(['minecraft:cow','minecraft:sheep']);
/** @type {WeakMap<Target,Origin>} */const pairs=new WeakMap();
/** @param {Context} context */
const timely=context=>!context.signal.aborted&&context.clock.nowMonoMs()<context.deadlineMonoMs;
/** @param {Point} a @param {Point} b */
const distance=(a,b)=>(a.x-b.x)**2+(a.y-b.y)**2+(a.z-b.z)**2;
/** @param {Origin} origin @param {Network} network */
function currentWorld(origin,network){
  const a=origin.binding,b=network.binding;
  return a.sessionRef===b.sessionRef&&a.epoch===b.epoch&&a.configurationEpoch===b.configurationEpoch&&
    a.dimensionEpoch===b.dimensionEpoch&&a.worldRevision===b.worldRevision&&
    network.revision>=origin.revision&&network.lastSequence>=origin.lastSequence;
}

/** 原版未同步非默认年龄和生命值时按成年、存活处理。异常元数据不能当作已排除的幼体。
 * @param {Entity} row */
function adult(row){
  const age=row.metadata.find(entry=>entry.key===16),health=row.metadata.find(entry=>entry.key===9);
  if(age&&(age.type!=='boolean'||typeof age.value!=='boolean'||age.sequence>row.lastSequence)||
    health&&(health.type!=='float'||typeof health.value!=='number'||!Number.isFinite(health.value)||
      health.sequence>row.lastSequence))return null;
  return !age?.value&&(!health||Number(health.value)>0);
}

/** @param {Target} target @param {Entity|undefined} row */
function matches(target,row){
  return !!row&&row.entityId===target.id&&row.incarnation===target.incarnation&&target.species===row.type.name&&
    row.wireTypeId===row.type.typeId;
}

/** 不能仅检查可见列表。任一亲本周围八格内的同种活成体都可能成为另一亲本。
 * @param {Target} first @param {Target} second @param {Network} network @returns {Reason|null} */
function pairIssue(first,second,network){
  if(first.id===second.id||first.entityRef===second.entityRef)return 'ambiguous';
  if(!species.has(first.species)||second.species!==first.species)return 'unsupported';
  const a=network.entities.find(row=>row.entityId===first.id),b=network.entities.find(row=>row.entityId===second.id);
  if(!a||!b||!matches(first,a)||!matches(second,b))return 'changed';
  if(!adult(a)||!adult(b))return 'unsupported';
  const gap=distance(a.targetPosition,b.targetPosition);
  if(!Number.isFinite(gap))return 'incomplete';
  if(gap>6**2)return 'separated';
  for(const other of network.entities){
    if(other===a||other===b||other.type.name!==first.species)continue;
    const nearest=Math.min(distance(a.targetPosition,other.targetPosition),distance(b.targetPosition,other.targetPosition));
    if(!Number.isFinite(nearest))return 'incomplete';
    if(nearest>8**2)continue;
    const possible=adult(other);
    if(possible===null)return 'incomplete';
    if(possible)return 'ambiguous';
  }
  return null;
}

/** 仅接受同一次选出的原对象；切换连接、世界、实体代次或出现其他可能亲本均须停止。
 * @param {Target} first @param {Target} second @param {Network} network */
export function breedingPairCurrent(first,second,network){
  const origin=pairs.get(first);
  return !!origin&&pairs.get(second)===origin&&currentWorld(origin,network)&&!pairIssue(first,second,network);
}

/** 完整扫描后先比较本种第一只到脚位的距离，再比较第二只。同一对的两个排列只算一组。
 * @param {Request} input @param {Context} context @param {Observations} observations @param {Network} network
 * @returns {{first:Target,second:Target}|{reason:Reason}} */
function nearestPair(input,context,observations,network){
  const {radius}=input,filter=input.nearest?'minecraft:'+input.nearest:undefined;
  const rows=new Map(network.entities.map(row=>[row.entityId,row]));
  /** @type {Map<string,Candidate[]>} */const groups=new Map();
  const cursors=new Set(),ids=new Set();
  /** @type {Point|null} */let center=null;
  /** @type {string|null} */let cursor=null;
  do{
    if(!timely(context))return {reason:'stopped'};
    const page=observations.list({shape:'sphere',radius,category:'mob',limit:16,...filter?{species:filter}:{},
      ...cursor?{cursor}:{}},context.signal,'feet');
    const {coverage,nextCursor}=page;
    if(!page.center||center&&distance(center,page.center)!==0||
       !coverage.complete&&(!nextCursor||!coverage.truncated||coverage.reasons.some(r=>r!=='truncated')))
      return {reason:'incomplete'};
    center=page.center;
    for(const row of page.entities){
      if(!timely(context))return {reason:'stopped'};
      const d=distance(row.position,center);
      if(!Number.isFinite(d)||d>radius**2)return {reason:'incomplete'};
      if(row.category!=='mob'||!species.has(row.species)||filter&&row.species!==filter)continue;
      const target=observations.resolve(row.entityRef,context.signal);
      if(!target||target.entityRef!==row.entityRef||target.species!==row.species)return {reason:'changed'};
      const entity=rows.get(target.id);
      if(!entity||!matches(target,entity))return {reason:'changed'};
      if(ids.has(target.id))return {reason:'incomplete'};
      ids.add(target.id);
      const eligible=adult(entity);
      if(eligible===null)return {reason:'incomplete'};
      if(!eligible)continue;
      const group=groups.get(row.species)??[];
      group.push({target,distance:d});groups.set(row.species,group);
    }
    cursor=nextCursor;
    if(cursor&&cursors.has(cursor))return {reason:'incomplete'};
    if(cursor)cursors.add(cursor);
  }while(cursor);
  const options=[...groups.values()].filter(group=>group.length>=2);
  for(const group of options)group.sort((a,b)=>a.distance-b.distance);
  options.sort((a,b)=>a[0].distance-b[0].distance||a[1].distance-b[1].distance);
  const [best,other]=options;
  if(!best)return {reason:'notFound'};
  if(best[1].distance===best[2]?.distance||other&&best[0].distance===other[0].distance&&best[1].distance===other[1].distance)
    return {reason:'ambiguous'};
  return {first:best[0].target,second:best[1].target};
}

/** @param {Request} input @param {Context} context @param {Observations} observations @param {Domain} domain
 * @returns {{ok:true,first:Target,second:Target}|{ok:false,reason:Reason}} */
export function selectBreedingPair(input,context,observations,domain){
  /** @param {Reason} reason */
  const fail=reason=>({ok:/** @type {const} */(false),reason:timely(context)?reason:/** @type {const} */('stopped')});
  if(!timely(context))return fail('stopped');
  const {entityRef,mateRef,nearest}=input;
  if((entityRef===undefined)!==(mateRef===undefined)||nearest!==undefined&&!species.has('minecraft:'+nearest))
    return fail('unsupported');
  try{
    const network=domain.entityPort.readSnapshot(context).value;
    if(!network)return fail('incomplete');
    const {binding,revision,lastSequence}=network;
    if(binding.sessionRef!==context.sessionRef||binding.epoch!==context.epoch||binding.dimensionEpoch!==context.dimensionEpoch)
      return fail('changed');
    let a,b;
    if(entityRef!==undefined&&mateRef!==undefined){
      if(entityRef===mateRef)return fail('ambiguous');
      a=observations.resolve(entityRef,context.signal);
      if(!a||a.entityRef!==entityRef||!timely(context))return fail('changed');
      b=observations.resolve(mateRef,context.signal);
      if(!b||b.entityRef!==mateRef)return fail('changed');
      if(nearest&&a.species!=='minecraft:'+nearest)return fail('unsupported');
    }else{
      const found=nearestPair(input,context,observations,network);
      if('reason' in found)return fail(found.reason);
      a=found.first;b=found.second;
    }
    if(!timely(context))return fail('stopped');
    const latest=domain.entityPort.readSnapshot(context).value;
    if(!latest||!currentWorld(network,latest)||latest.revision!==revision||latest.lastSequence!==lastSequence)return fail('changed');
    const issue=pairIssue(a,b,latest);
    if(issue)return fail(issue);
    if(!timely(context))return fail('stopped');
    const first=Object.freeze({...a}),second=Object.freeze({...b}),origin={binding,revision,lastSequence};
    pairs.set(first,origin);pairs.set(second,origin);
    return {ok:true,first,second};
  }catch{return fail('incomplete');}
}
