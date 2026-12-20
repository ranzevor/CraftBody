import { parseBlockState } from '../contracts/block-work.js';
import { entityInRange, EntityObservationError } from '../contracts/entity-observation.js';

/** @typedef {Readonly<import('../contracts/kernel.js').Position>} Point */
/** @typedef {import('../contracts/entity-observation.js').ObservedEntity} Entity */
/** @typedef {import('../contracts/block-observation.js').BlockObservationReason} GroundError */
/** @typedef {import('../contracts/player-application.js').PlayerObservationPort} Observations */
/** @typedef {import('../contracts/player-application.js').DangerGround} DangerGround */
/** @typedef {Readonly<Pick<Observations,'survival'|'equipment'> & {
 * ground:()=>DangerGround|null,block:NonNullable<Observations['block']>,
 * list:import('../contracts/entity-observation.js').EntityObservationPort['list']}>} DangerPorts */
/** @typedef {Readonly<{level:'critical'|'high'|'medium'|'low'|null,health:number|null,food:number|null,
 * center:Point|null,radius:8,complete:boolean,feetBlock:string|null,supportBlock:string|null,
 * onGround:boolean|null,groundError:GroundError|null,threats:readonly Entity[]}>} Danger */

/** 以已同步的生命值分档。种类和脚位球距离只用于识别潜在威胁，不能说明生物正在攻击。 */
const limits=Object.freeze(/** @type {const} */({critical:5,high:10,creeper:4,nearby:5,ranged:8,threats:16,pages:4}));
const scope=Object.freeze(/** @type {const} */({shape:'sphere',radius:limits.ranged,category:'mob',limit:limits.threats}));
const distant=new Set('skeleton stray bogged pillager witch ghast blaze wither guardian elder_guardian breeze shulker'
  .split(' ').map(name=>'minecraft:'+name));
const nearby=new Set(('zombie zombie_villager spider slime magma_cube phantom drowned husk ravager vindicator evoker vex '+
  'warden cave_spider endermite silverfish wither_skeleton piglin_brute zoglin hoglin giant illusioner ender_dragon')
  .split(' ').map(name=>'minecraft:'+name));
const hazards=new Set('powder_snow lava fire soul_fire magma_block cactus wither_rose pointed_dripstone'
  .split(' ').map(name=>'minecraft:'+name));
const air=new Set(['minecraft:air','minecraft:cave_air','minecraft:void_air']);
const armor=['head','torso','legs','feet'];
const golden=new Set(['minecraft:golden_helmet','minecraft:golden_chestplate','minecraft:golden_leggings','minecraft:golden_boots']);

/** @param {Point|null} a @param {Point|null} b */
const same=(a,b)=>a===b||!!a&&!!b&&a.x===b.x&&a.y===b.y&&a.z===b.z;
/** @param {Point} p */
const copy=p=>Object.freeze({x:p.x,y:p.y,z:p.z});
/** @param {Point} p */
const cell=p=>Object.freeze({x:Math.floor(p.x),y:Math.floor(p.y),z:Math.floor(p.z)});

/** @param {Observations['survival']} read */
function vitals(read){
  const input=read();
  const value=/** @type {{healthObserved?:boolean,foodObserved?:boolean,health?:number,food?:number}|null} */(input.survival);
  const trusted=input.status==='observed'||input.status==='partial';
  const health=trusted&&value?.healthObserved===true&&typeof value.health==='number'&&Number.isFinite(value.health)?value.health:null;
  const food=trusted&&value?.foodObserved===true&&typeof value.food==='number'&&Number.isInteger(value.food)&&
    value.food>=-2147483648&&value.food<=2147483647?value.food:null;
  return {health,food};
}

/** @param {Observations['equipment']} read */
function wearsGold(read){
  const input=read();
  if(input.status!=='observed'&&input.status!=='partial')return null;
  const gear=/** @type {Record<string,{status:string,item:{id:string}|null}>|null} */(input.equipment);
  let known=true;
  for(const name of armor){
    const slot=gear?.[name];
    if(slot?.status==='empty')continue;
    if(slot?.status!=='resolved'||!slot.item){known=false;continue;}
    if(golden.has(slot.item.id))return true;
  }
  return known?false:null;
}

/** @param {Point} center @param {Entity} row */
function potential(center,row){
  const {x,y,z}=row.position;
  const distance=Math.hypot(x-center.x,y-center.y,z-center.z);
  if(row.species==='minecraft:creeper')return distance<=limits.creeper;
  if(distant.has(row.species))return distance<=limits.ranged;
  return distance<=limits.nearby&&(nearby.has(row.species)||row.species==='minecraft:piglin');
}

/** @param {DangerPorts} ports @param {Point} center @param {string} dimension @param {AbortSignal} signal */
function visibleThreats(ports,center,dimension,signal){
  /** @type {Entity[]} */const threats=[];
  const refs=new Set(),cursors=new Set();
  const unknown={threats:[],complete:false,classified:false};
  let classified=true,covered=true;
  /** @type {boolean|null|undefined} */let gold;
  /** @type {string|null} */let cursor=null;
  for(let index=0;index<limits.pages;index++){
    if(signal.aborted)return unknown;
    let page;
    try{page=ports.list(cursor?{...scope,cursor}:scope,signal,'feet');}
    catch(error){if(error instanceof EntityObservationError)return unknown;throw error;}
    if(signal.aborted||page.dimension!==dimension||!same(page.center,center)||page.shape!==scope.shape||
      page.radius!==scope.radius||page.verticalRadius!==scope.radius||page.coverage.strategy!=='direct_line_of_sight'||
      page.entities.length>scope.limit)return unknown;
    // 一个时间片可能只检查了非生物目标。继续查下一页，并保留已出现的观察缺口。
    if(page.status==='inconclusive'&&(!page.nextCursor||page.coverage.complete||page.entities.length||
      !page.coverage.reasons.includes('truncated')))return unknown;
    if(page.coverage.reasons.some(reason=>reason!=='truncated'))covered=false;
    for(const row of page.entities){
      if(page.status!=='found'||row.category!=='mob'||row.item!==null||!row.entityRef||refs.has(row.entityRef)||
        !entityInRange(scope,center,row.position))return unknown;
      refs.add(row.entityRef);
      const {entityRef,species,position,name}=row;
      if(!potential(center,row))continue;
      if(species==='minecraft:piglin'){
        if(gold===undefined)gold=wearsGold(ports.equipment);
        if(gold===null)classified=false;
        if(gold!==false)continue;
      }
      if(threats.length===limits.threats)return {threats,complete:false,classified};
      threats.push(Object.freeze({entityRef,species,category:'mob',position:copy(position),name,item:null}));
    }
    cursor=page.nextCursor;
    if(!cursor){
      if(page.status==='found'&&!refs.size)return unknown;
      return {threats,classified,complete:covered&&page.coverage.complete&&!page.coverage.truncated&&!page.coverage.reasons.length};
    }
    if(!page.coverage.truncated||cursors.has(cursor))return unknown;
    cursors.add(cursor);
  }
  return {threats,classified,complete:false};
}

/** @param {string|null} block */
function hazardous(block){
  const state=parseBlockState(block);
  if(!state)return null;
  const {name,properties}=state;
  if(name==='minecraft:campfire'||name==='minecraft:soul_campfire')
    return properties.lit==='true'?true:properties.lit==='false'?false:null;
  if(name==='minecraft:sweet_berry_bush')return properties.age===undefined?null:Number(properties.age)>0;
  return hazards.has(name);
}

/** @param {DangerPorts} ports @param {DangerGround} ground @param {Point} center @param {AbortSignal} signal */
function footing(ports,ground,center,signal){
  /** @param {Point} position @returns {{block:string|null,error:GroundError|null}} */
  function observe(position){
    if(signal.aborted)return {block:null,error:'expired'};
    const value=ports.block(position,signal);
    if(value.reason)return {block:null,error:value.reason};
    if(value.dimension!==ground.dimension||!same(value.position,position))return {block:null,error:'expired'};
    if(!value.coverage.complete||value.coverage.strategy!=='direct_line_of_sight'||!value.block)return {block:null,error:'not_synced'};
    if(!parseBlockState(value.block))return {block:null,error:'unsupported'};
    return {block:value.block,error:null};
  }
  const feet=cell(center),foot=observe(feet),support=ground.supportingBlockPos;
  const base=ground.onGround===true&&support&&[support.x,support.y,support.z].every(Number.isInteger)?
    (same(feet,support)?foot:observe(support)):null;
  const supportBlock=base?.block&&!air.has(base.block)?base.block:null;
  /** @type {GroundError|null} */
  const groundError=foot.error??base?.error??(ground.onGround===null||ground.onGround&&!supportBlock?'not_synced':null);
  return {feetBlock:foot.block,supportBlock,onGround:ground.onGround,groundError};
}

/** @param {Pick<Danger,'health'|'food'|'complete'|'onGround'|'groundError'|'feetBlock'|'supportBlock'|'threats'>} facts
 * @param {boolean} classified @returns {Danger['level']} */
function dangerLevel(facts,classified){
  const {health,food,complete,onGround,groundError,feetBlock,supportBlock,threats}=facts;
  if(health===null)return null;
  if(health<=limits.critical)return 'critical';
  if(health<=limits.high)return 'high';
  const feet=hazardous(feetBlock),support=hazardous(supportBlock);
  if(threats.length||feet||support)return 'medium';
  return complete&&classified&&food!==null&&food>=0&&food<=20&&onGround===true&&
    !groundError&&feet===false&&support===false?'low':null;
}

/** 核验跨进程回执时没有额外的装备事实。无法排除普通猪灵时可以保留未知。
 * @param {Danger} facts */
export function matchesDanger(facts){
  const {center,complete,threats,feetBlock,supportBlock,onGround,groundError,level}=facts;
  if(!center&&(complete||threats.length||feetBlock||supportBlock||onGround!==null||!groundError))return false;
  if(supportBlock&&(onGround!==true||air.has(supportBlock)))return false;
  if(!groundError&&(!feetBlock||onGround===null||onGround&&!supportBlock))return false;
  const refs=new Set();
  for(const row of threats){
    if(!center||row.category!=='mob'||row.item!==null||refs.has(row.entityRef)||!potential(center,row))return false;
    refs.add(row.entityRef);
  }
  const expected=dangerLevel(facts,true);
  return level===expected||level===null&&expected==='low';
}

/** @param {DangerPorts} ports @param {AbortSignal} signal @returns {Danger} */
export function readDanger(ports,signal){
  const unavailable=Object.freeze(/** @type {const} */({center:null,radius:scope.radius,complete:false,feetBlock:null,
    supportBlock:null,onGround:null,groundError:'expired',threats:Object.freeze([]),health:null,food:null,level:null}));
  if(signal.aborted)return unavailable;
  const ground=ports.ground();
  if(signal.aborted)return unavailable;
  const {health,food}=vitals(ports.survival);
  if(signal.aborted)return unavailable;

  if(!ground?.dimension||!ground.feet||![ground.feet.x,ground.feet.y,ground.feet.z].every(Number.isFinite))
    return Object.freeze({...unavailable,health,food,level:dangerLevel({...unavailable,health,food},false),groundError:'not_synced'});
  const center=copy(ground.feet),standing=footing(ports,ground,center,signal);
  const {threats,complete,classified}=visibleThreats(ports,center,ground.dimension,signal);
  if(signal.aborted)return unavailable;
  const current=ports.ground();
  if(signal.aborted||!current||current.dimension!==ground.dimension||!same(current.feet,center)||
    current.onGround!==ground.onGround||!same(current.supportingBlockPos,ground.supportingBlockPos))return unavailable;
  const facts={health,food,center,radius:scope.radius,complete,...standing,threats:Object.freeze(threats)};
  return Object.freeze({...facts,level:dangerLevel(facts,classified)});
}
