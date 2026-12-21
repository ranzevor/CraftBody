import { Buffer } from 'node:buffer';
import { readDataRecord } from '../contracts/data-record.js';
import { javaFloor } from '../contracts/java-numbers.js';
import { railMaxWidth } from '../contracts/walking.js';
import { createEntityNetworkStore } from '../world/entityNetworkStore.js';
import { isCareMob, isItemFrame, frameGeometry } from '../world/interactionBounds.js';
import { createAttributeSet } from '../world/playerAttributes.js';
import { ridingAttributes, ridingSpecies, horseState } from '../world/horseState.js';
import { playerPoseDimensions } from '../world/playerBody.js';
import { EntityClientError, isMinecartType, vehicleUpdateLimit } from '../contracts/entity-client.js';
import { isMeleeMob } from '../contracts/combat.js';
import { nextShulkerPeek,snapShulkerPosition,shulkerBounds,interpolateEntityStep } from './entityCollisionGeometry.js';
/** @typedef {import('../contracts/kernel.js').Position} Position */
/** @typedef {import('../contracts/block-rules.js').CollisionBox} Box */
/** @typedef {ReturnType<typeof createAttributeSet>} Attributes */
/** @typedef {{entityId:number,incarnation:number,type:string,kind:'boat'|'minecart'|'shulker'|'player'|'boundedLiving'|'other',position:Readonly<Position>|null,rotation:Readonly<{yaw:number,pitch:number}>|null,target:Readonly<Position>|null,targetRotation:Readonly<{yaw:number,pitch:number}>|null,bounds:Box|null,vehicleId:number|null,passengers:number[],lerpSteps:number,bodyReason:'ridingBodyUnavailable'|'localBodyUnavailable'|null,peek:number,rawPeek:number,attachFace:number,health:number,attributes:Attributes|null,dimensionScale:number,dimensionWidth:number,sizeFactor:number|null,pose:number,width:number,height:number,ageTicks:number,attributeNodes:number,attributeText:number,armorStandFlags:number,
 * shulkerCoverage?:Box|null,horseInput?:import('../contracts/entity-network.js').EntityNetworkRecord,horse?:import('../contracts/entity-client.js').HorseState}} Client */
/** @param {string} code @param {string} message @returns {never} */
function invalid(code,message){throw new EntityClientError(code,message);}
// 远端使用 LivingEntity 三帧插值。幼体、山羊跳跃、骆驼坐姿、嗅探兽挖掘及河豚各阶段
// 都不会超出成年注册尺寸。该范围只用于排除遮挡，不据此确认精确身体或硬碰撞。
const variableLiving=new Set(['minecraft:slime','minecraft:magma_cube','minecraft:phantom','minecraft:polar_bear','minecraft:warden']);
const boundedLiving=new Set([
  'allay','armadillo','armor_stand','axolotl','bee','blaze','bogged','breeze','camel','cat','cave_spider','chicken','cod',
  'cow','creeper','dolphin','donkey','drowned','elder_guardian','enderman','endermite','evoker','fox','frog','ghast','giant',
  'goat','guardian','hoglin','horse','husk','illusioner','iron_golem','llama','mooshroom','mule','ocelot','panda','parrot',
  'pig','piglin','piglin_brute','pillager','pufferfish','rabbit','ravager','salmon','sheep','silverfish','skeleton',
  'skeleton_horse','sniffer','snow_golem','spider','stray','strider','tadpole','trader_llama','tropical_fish','turtle',
  'vex','villager','vindicator','wandering_trader','witch','wither','wither_skeleton','wolf','zoglin','zombie','zombie_horse',
  'zombie_villager','zombified_piglin'
].map(name=>'minecraft:'+name));
for(const type of variableLiving)boundedLiving.add(type);
const mounts=new Set(['camel','donkey','horse','llama','mule','pig','skeleton_horse','strider','trader_llama','zombie_horse']
  .map(name=>'minecraft:'+name));
const sleepingSize=Math.fround(0.2);
const playerScale=Object.freeze([{key:'generic.scale',base:1}]);
const baseMetadata=['byte','int','optional_component','boolean','boolean','boolean','pose','int'];
const boatMetadata=[...baseMetadata,'int','int','float','int','boolean','boolean','int'];
const minecartMetadata=[...baseMetadata,'int','int','float','int','int','boolean'];
const cartFields=new Map([
  ['minecraft:furnace_minecart',[...minecartMetadata,'boolean']],
  ['minecraft:command_block_minecart',[...minecartMetadata,'string','component']]
]);
const shulkerMetadata=[...baseMetadata,'byte','float','particles','boolean','int','int','optional_block_pos','byte','direction','byte','byte'];
/** @param {unknown} value @param {number} minimum @param {number} maximum */
function integer(value,minimum,maximum){if(typeof value!=='number'||!Number.isInteger(value)||value<minimum||value>maximum)invalid('invalidClientMetadata','客户端实体metadata整数无效。');return value===0?0:value;}

/** 读取本实体合并后的元数据。缺省使用原生初值，异常值须等同一字段重新同步。
 * @param {import('../contracts/entity-network.js').EntityNetworkRecord} input @returns {number|null} */
function sizeFactor({type,metadata}){
  if(type.name==='minecraft:polar_bear'){
    return metadata.every(m=>m.key!==16&&m.key!==17||m.type==='boolean'&&typeof m.value==='boolean')?1:null;
  }
  const field=metadata.find(m=>m.key===16);
  if(!field)return 1;
  const size=field.value;
  if(field.type!=='int'||typeof size!=='number'||!Number.isInteger(size))return null;
  // 监守者的第 16 项是怒气，钻地和出土只会缩短身体。
  if(type.name==='minecraft:warden')return size>=-2147483648&&size<=2147483647?1:null;
  if(type.name==='minecraft:phantom')return size>=0&&size<=64?Math.fround(1+Math.fround(Math.fround(0.15)*size)):null;
  return size>=1&&size<=127?size:null;
}

/** 玩家硬碰撞的客户端演进；网络归约准备成功后才同步发布。
 * @param {import('../contracts/entity-client.js').EntityClientOptions} options @returns {import('../contracts/entity-network.js').EntityNetworkPort} */
export function createEntityClientStore(options){
  const {localEntityId,math,shulkerSupplier,clock}=options;
  integer(localEntityId,-2147483648,2147483647);
  if(!math||typeof math.sin!=='function'||options.prepareInput!==undefined)throw new TypeError('客户端实体需要原生数学与独占输入事务。');
  /** @type {Map<number,Client>} */let states=new Map();
  /** @type {import('../contracts/entity-client.js').EntityClientSnapshot|null} */let cached=null;
  /** @type {number[]} */let localPassengers=[];
  /** @type {import('../contracts/entity-client.js').PassengerState} */
  let passengerState=Object.freeze({ride:null,departed:null,sequence:0});
  /** @type {import('../contracts/entity-client.js').Ride|null} */let driver=null;
  /** @type {import('../contracts/entity-client.js').Ride|null} */let rider=null;
  /** @type {import('../contracts/entity-client.js').VehicleUpdates|undefined} */let vehicleUpdates;
  /** 本车的实位和轨道投影都在本格内。只保留在收到这个位置时可能扫过本格的邻车几何。
   * @param {number} own @param {Position} p */
  function nearbyCarts(own,p){
    const x=javaFloor(p.x),z=javaFloor(p.z);
    /** @type {import('../contracts/entity-client.js').NearbyCart[]} */const nearby=[];
    for(const cart of states.values()){
      if(cart.entityId===own||cart.kind!=='minecart')continue;
      const {position,target,width,height}=cart,margin=(width+railMaxWidth)/2;
      if(position&&target&&(Math.max(position.x,target.x)<x-margin||Math.min(position.x,target.x)>x+1+margin||
        Math.max(position.z,target.z)<z-margin||Math.min(position.z,target.z)>z+1+margin))continue;
      nearby.push(Object.freeze({position,target,width,height}));
    }
    return Object.freeze(nearby);
  }
  /** 只保存当前独占驾驶的船、坐骑或本人乘坐的普通矿车输入。逐次读取时若有未读输入已被挤出，行程不能再沿用旧位置。
   * @param {import('../contracts/entity-client.js').Ride|null} control
   * @param {import('../contracts/entity-network.js').EntityNetworkEvent} [event]
   * @returns {import('../contracts/entity-client.js').VehicleUpdates|undefined} */
  function nextVehicleUpdates(control,event){
    if(!control)return undefined;
    const old=vehicleUpdates?.control===control?vehicleUpdates:
      Object.freeze({control,discardedThrough:0,updates:Object.freeze([])});
    if(!event)return old;
    const {next,sequence}=event;
    if(next?.entityId!==control.entityId||next.incarnation!==control.incarnation)return old;
    const position=next.positionSequence===sequence?next.targetPosition:null;
    const rotation=next.rotationSequence===sequence?next.rotation:null;
    const velocity=event.kind==='velocity'?next.velocity:null;
    if(!position&&!rotation&&!velocity)return old;
    const nearby=position&&next.type.name==='minecraft:minecart'?nearbyCarts(control.entityId,position):undefined;
    const updates=[...old.updates,Object.freeze({sequence,position,rotation,velocity,
      ...(nearby?{nearbyCarts:nearby}:{}),...(position&&event.kind==='move'?{relative:true}:{})})];
    const discardedThrough=updates.length>vehicleUpdateLimit?updates.shift()?.sequence:undefined;
    return Object.freeze({control,discardedThrough:discardedThrough??old.discardedThrough,updates:Object.freeze(updates)});
  }
  let localVehicleId=/** @type {number|null} */(null),revision=0,ticks=0,lastSequence=0,busy=false,disposed=false;
  /** @param {Client} row */
  function scale(row){const size=row.attributes?Math.fround(row.attributes.read('generic.scale').value):1;return row.kind==='shulker'?Math.min(size,3):size;}
  /** @param {Client} row */
  function refreshHorse(row){
    if(!row.horseInput||!row.attributes)return;
    const size=scale(row);
    row.horse=horseState(row.horseInput,row.attributes,size===row.dimensionScale?size:null);
  }
  /** 乘坐关系只能由完整的乘客输入建立。换座、卸鞍或失去资格后再次满足条件时不能复用旧凭据。
   * @param {Map<number,Client>} selected @param {import('../contracts/entity-client.js').PassengerState} state */
  function horseRider(selected,state){
    const ride=state.ride;
    if(!ride)return null;
    const row=selected.get(ride.entityId),horse=row?.horse,passengers=row?.horseInput?.passengerInput;
    if(!row||!horse?.rideEligible||row.incarnation!==ride.incarnation||row.vehicleId!==null||
      row.passengers.length!==1||row.passengers[0]!==localEntityId||
      passengers?.length!==1||passengers[0]!==localEntityId)return null;
    const previous=states.get(ride.entityId)?.horse;
    if(rider&&passengerState.ride===ride&&previous?.speed===horse.speed&&
      previous.gravity===horse.gravity&&previous.stepHeight===horse.stepHeight)return rider;
    return Object.freeze({...ride});
  }
  /** 姿态决定基础尺寸。睡眠尺寸固定，盔甲架先取小型或标记尺寸，再乘属性缩放。
   * @param {Client} row @param {number} size */
  function dimensions(row,size){
    if(row.kind==='player')return playerPoseDimensions(row.pose,size);
    if(row.type!=='minecraft:armor_stand')return {width:row.width,height:row.height};
    if(row.pose===2)return {width:sleepingSize,height:sleepingSize};
    const factor=row.armorStandFlags&16?0:row.armorStandFlags&1?0.5:1;
    /** @param {number} value */
    const scaled=value=>Math.fround(Math.fround(value*factor)*size);
    return {width:scaled(row.width),height:scaled(row.height)};
  }
  /** 潜影贝向附着面的反向展开。仅在归约和步进期间调用角度端口，快照直接读取同一版本的范围。
   * @param {Client} row @returns {Box|null} */
  function shulkerCoverage(row){
    const current=row.bounds;
    if(!current||!row.position)return null;
    const size=scale(row),peek=nextShulkerPeek(row.peek,row.rawPeek);
    if(size===row.dimensionScale&&!peek.changed)return current;
    const width=size===row.dimensionScale?row.dimensionWidth:row.pose===2?sleepingSize:Math.fround(row.width*size);
    const next=shulkerBounds(row.position,size,row.attachFace,peek.current,math,width);
    return Object.freeze({minX:Math.min(current.minX,next.minX),minY:Math.min(current.minY,next.minY),minZ:Math.min(current.minZ,next.minZ),
      maxX:Math.max(current.maxX,next.maxX),maxY:Math.max(current.maxY,next.maxY),maxZ:Math.max(current.maxZ,next.maxZ)});
  }
  /** 保守范围只用于排除占道和选取遮挡，不能替代此刻实际碰撞盒。
   * @param {Client} row @returns {Box|null} */
  function possiblePickBounds(row){
    if(!row.position||row.vehicleId!==null||row.bodyReason!==null||row.sizeFactor===null||
      row.kind==='other'||row.armorStandFlags&16)return null;
    if(row.kind==='shulker')return row.shulkerCoverage??null;
    const from=row.position,to=row.lerpSteps>0&&row.target?row.target:from;
    // 缩放包与刷新身体可能分属两帧，睡眠尺寸则不随通用缩放缩小。
    const size=Math.max(row.dimensionScale,scale(row));
    let half,height;
    if(row.bounds){
      if(from===to&&size===row.dimensionScale)return row.bounds;
      const body=dimensions(row,size);
      half=body.width/2;height=body.height;
    }else{
      // 物种尺寸和属性缩放分别按 float 舍入。北极熊的起立和回落各有六帧，布尔值不能直接确定当前高度。
      const width=Math.fround(row.width*row.sizeFactor),tall=Math.fround(row.height*(row.type==='minecraft:polar_bear'?2:row.sizeFactor));
      half=Math.max(sleepingSize,Math.fround(width*size))/2;height=Math.max(sleepingSize,Math.fround(tall*size));
    }
    return Object.freeze({minX:Math.min(from.x,to.x)-half,minY:Math.min(from.y,to.y),minZ:Math.min(from.z,to.z)-half,
      maxX:Math.max(from.x,to.x)+half,maxY:Math.max(from.y,to.y)+height,maxZ:Math.max(from.z,to.z)+half});
  }
  /** @param {Client} row */
  function refreshBounds(row){
    if(!row.position||row.bodyReason!==null||row.kind==='other'||row.kind==='boundedLiving'&&row.type!=='minecraft:armor_stand'){row.bounds=null;return;}
    const p=row.position;
    if(row.kind==='shulker')row.bounds=shulkerBounds(p,scale(row),row.attachFace,row.peek,math,row.dimensionWidth);
    else {
      const size=dimensions(row,row.dimensionScale);
      const half=size.width/2;
      row.bounds=Object.freeze({minX:p.x-half,minY:p.y,minZ:p.z-half,maxX:p.x+half,maxY:p.y+size.height,maxZ:p.z+half});
    }
  }
  /** @param {Client} row @param {Position} input */
  function setShulkerPosition(row,input){
    const p=row.vehicleId===null?snapShulkerPosition(input):Object.freeze({...input});
    if(row.ageTicks>0&&row.position&&(javaFloor(row.position.x)!==javaFloor(p.x)||javaFloor(row.position.y)!==javaFloor(p.y)||javaFloor(row.position.z)!==javaFloor(p.z)))row.rawPeek=0;
    row.position=p;refreshBounds(row);
  }
  /** @param {import('../contracts/entity-network.js').EntityNetworkRecord} row @returns {Client} */
  function spawned(row){
    if(row.entityId===localEntityId)invalid('duplicateLocalEntity','实体生成编号与当前玩家重复。');
    // 未知线序类型在注册表中回退为猪，不能据此排除它对射线的遮挡。
    const kind=row.wireTypeId!==row.type.typeId?'other':
      row.type.name==='minecraft:boat'||row.type.name==='minecraft:chest_boat'?'boat':row.type.name==='minecraft:shulker'?'shulker':
        isMinecartType(row.type.name)?'minecart':
        row.type.name==='minecraft:player'?'player':boundedLiving.has(row.type.name)?'boundedLiving':'other';
    const attributes=kind==='shulker'?createAttributeSet(shulkerSupplier):
      kind==='player'||kind==='boundedLiving'?createAttributeSet(ridingSpecies(row.type.name)?ridingAttributes(row.type.name):playerScale):null;
    /** @type {Client} */const result={entityId:row.entityId,incarnation:row.incarnation,type:row.type.name,kind,
      position:kind==='other'?null:kind==='shulker'?snapShulkerPosition(row.targetPosition):row.targetPosition,
      rotation:row.rotation?.yaw!==null&&row.rotation?.pitch!==null&&row.rotation?Object.freeze({yaw:row.rotation.yaw,pitch:row.rotation.pitch}):null,
      target:kind==='other'?null:row.targetPosition,targetRotation:row.rotation?.yaw!==null&&row.rotation?.pitch!==null&&row.rotation?Object.freeze({yaw:row.rotation.yaw,pitch:row.rotation.pitch}):null,
      bounds:null,vehicleId:null,passengers:[],lerpSteps:0,bodyReason:null,peek:0,rawPeek:0,attachFace:0,sizeFactor:1,
      health:attributes&&kind==='shulker'?Math.fround(attributes.read('generic.max_health').value):0,attributes,dimensionScale:1,dimensionWidth:row.type.width,pose:0,width:row.type.width,height:row.type.height,ageTicks:0,attributeNodes:0,attributeText:0,armorStandFlags:0};
    if(isItemFrame(row.type.name)){
      const frame=frameGeometry(row);
      result.position=frame?.position??null;result.bounds=frame?.box??null;
    }else refreshBounds(result);
    return result;
  }
  /** @param {Map<number,Client>} selected @param {number} entityId @param {number|null} localVehicle */
  function root(selected,entityId,localVehicle){
    let current=entityId===localEntityId?localVehicle: selected.get(entityId)?.vehicleId??null,rootId=entityId,count=0;
    while(current!==null){if(++count>selected.size+1)invalid('entityRidingCycle','客户端骑乘关系出现循环。');rootId=current;current=current===localEntityId?localVehicle:selected.get(current)?.vehicleId??null;}
    return rootId;
  }
  /** @param {Client} row @param {import('../contracts/entity-network.js').EntityNetworkMetadata} entry */
  function metadata(row,entry){
    if(row.kind==='player'||row.kind==='boundedLiving'){
      if(row.type==='minecraft:armor_stand'&&entry.key===15){
        if(entry.type!=='byte')invalid('mismatchedClientMetadata','盔甲架标志需要 byte serializer。');
        row.armorStandFlags=integer(entry.value,-128,127);row.dimensionScale=scale(row);refreshBounds(row);
      }else if(entry.key===6&&entry.type==='pose'){
        const pose=integer(entry.value,-2147483648,2147483647);row.pose=pose>=0&&pose<18?pose:0;row.dimensionScale=scale(row);refreshBounds(row);
      }else if(entry.key===14&&entry.type==='optional_block_pos'&&entry.value!==null){
        const p=readDataRecord(entry.value,['x','y','z']);row.position=Object.freeze({x:integer(p.x,-2147483648,2147483647)+0.5,
          y:integer(p.y,-2147483648,2147483647)+0.6875,z:integer(p.z,-2147483648,2147483647)+0.5});refreshBounds(row);
      }
      return;
    }
    const layout=row.kind==='boat'?boatMetadata:row.kind==='minecart'?(cartFields.get(row.type)??minecartMetadata):shulkerMetadata;
    if(entry.key>=layout.length||layout[entry.key]!==entry.type)invalid('mismatchedClientMetadata','实体metadata布局或serializer不匹配。');
    if(entry.key===9&&row.kind==='shulker'){
      if(typeof entry.value!=='number')invalid('invalidClientMetadata','实体健康值需要f32数值。');row.health=Math.fround(entry.value);
    }else if(entry.key===6&&row.kind==='shulker'){
      const pose=integer(entry.value,-2147483648,2147483647);row.pose=pose>=0&&pose<18?pose:0;row.dimensionWidth=row.pose===2?Math.fround(0.2):Math.fround(row.width*scale(row));refreshBounds(row);
    }else if(entry.key===14&&row.kind==='shulker'&&entry.value!==null){
      const p=readDataRecord(entry.value,['x','y','z']);setShulkerPosition(row,{x:integer(p.x,-2147483648,2147483647)+0.5,y:integer(p.y,-2147483648,2147483647)+0.6875,z:integer(p.z,-2147483648,2147483647)+0.5});
    }else if(entry.key===16&&row.kind==='shulker'){
      const value=integer(entry.value,-2147483648,2147483647);row.attachFace=((value%6)+6)%6;refreshBounds(row);
    }else if(entry.key===17&&row.kind==='shulker')row.rawPeek=integer(entry.value,-128,127);
    else if(entry.type==='byte')integer(entry.value,-128,127);
    else if(entry.type==='int')integer(entry.value,-2147483648,2147483647);
    else if(entry.type==='boolean'&&typeof entry.value!=='boolean')invalid('invalidClientMetadata','实体metadata布尔值无效。');
    else if(entry.type==='float'&&typeof entry.value!=='number')invalid('invalidClientMetadata','实体metadata需要f32数值。');
  }
  /** @param {import('../contracts/entity-network.js').EntityNetworkEvent} event */
  function prepare(event){
    if(revision===Number.MAX_SAFE_INTEGER)invalid('clientRevisionExhausted','客户端实体修订已耗尽。');
    const next=new Map([...states].map(([id,row])=>[id,{...row,passengers:[...row.passengers]}]));
    let vehicle=localVehicleId,ownPassengers=[...localPassengers];
    /** @param {number} id */
    function detach(id){
      if(id===localEntityId){const previous=vehicle;vehicle=null;if(previous!==null){const mount=next.get(previous);if(mount)mount.passengers=mount.passengers.filter(value=>value!==id);}return;}
      const row=next.get(id);if(!row)return;const previous=row.vehicleId;row.vehicleId=null;
      if(previous!==null){if(previous===localEntityId)ownPassengers=ownPassengers.filter(value=>value!==id);else {const mount=next.get(previous);if(mount)mount.passengers=mount.passengers.filter(value=>value!==id);}}
    }
    /** @param {number} id */
    function remove(id){
      detach(id);const row=next.get(id);if(!row)return;
      for(const rider of [...row.passengers])detach(rider);next.delete(id);
    }
    if(event.kind==='remove')for(const id of new Set(event.removed)){if(id===localEntityId)invalid('removedLocalEntity','当前玩家被实体移除包移除。');remove(id);}
    const input=event.next;
    if(event.kind==='spawn'&&input){remove(input.entityId);next.set(input.entityId,spawned(input));}
    else if(input){
      const row=next.get(input.entityId);if(!row)invalid('missingClientEntity','客户端实体实例与网络镜像不一致。');
      if(isItemFrame(row.type)&&(event.kind==='teleport'||event.kind==='move'&&event.hasDelta)){
        // 原版生成后可收到三轴均为零的相对移动。只在同一实例仍处于原锚点时保留薄盒。
        const before=event.previous?.targetPosition,after=input.targetPosition;
        if(!before||before.x!==after.x||before.y!==after.y||before.z!==after.z){
          row.position=null;row.bounds=null;
        }
      }else if(event.kind==='metadata'&&row.kind!=='other'){
        for(const entry of event.metadata)metadata(row,entry);
        if(variableLiving.has(row.type)&&event.metadata.some(entry=>entry.key===16||entry.key===17)){
          row.sizeFactor=sizeFactor(input);
          row.dimensionScale=Math.max(row.dimensionScale,scale(row));
        }
      }
      else if(event.kind==='attributes'&&(row.kind==='boat'||row.kind==='minecart'))invalid('nonLivingAttributes','载具不能接收LivingEntity属性包。');
      else if(event.kind==='attributes'&&row.attributes){
        const attributes=row.attributes.fork();attributes.apply({sequence:event.sequence,properties:input.attributeInput});row.attributes=attributes;
        const entries=attributes.snapshot().attributes.filter(entry=>entry.instantiated);
        row.attributeNodes=entries.reduce((sum,entry)=>sum+4+entry.modifiers.length*4,0);
        row.attributeText=entries.reduce((sum,entry)=>sum+entry.modifiers.reduce((sum,modifier)=>sum+Buffer.byteLength(modifier.id,'utf8'),0),0);
      }else if((event.kind==='move'||event.kind==='teleport')&&row.kind!=='other'){
        const local=row.kind==='boat'&&row.passengers[0]===localEntityId;
        // 骑乘时不沿用远端插值。脱离后须先收到新的绝对位置，方向或相对位移不能恢复旧身体。
        const recover=row.bodyReason!==null&&row.kind!=='shulker';
        const allowed=!recover||row.vehicleId===null&&(event.kind==='teleport'||row.lerpSteps>0);
        if(!local&&allowed&&(event.kind==='teleport'||event.hasDelta||event.hasRotation)){
          row.target=input.targetPosition;
          if(input.rotation?.yaw!==null&&input.rotation?.pitch!==null&&input.rotation)row.targetRotation=Object.freeze({yaw:input.rotation.yaw,pitch:input.rotation.pitch});
          // 普通矿车在网络三步插值上增加两步。它有可选身体，不参与玩家硬碰撞。
          if(row.kind==='boat')row.lerpSteps=10;
          else if(row.kind==='minecart')row.lerpSteps=5;
          else if(row.kind==='player'||row.kind==='boundedLiving')row.lerpSteps=3;
          else {
            setShulkerPosition(row,input.targetPosition);row.rotation=row.targetRotation;row.lerpSteps=0;
          }
        }
      }
    }
    if(input&&ridingSpecies(input.type.name)&&input.type.typeId===input.wireTypeId){
      const row=next.get(input.entityId);
      if(row){row.horseInput=input;refreshHorse(row);}
    }
    if(event.kind==='passengers'&&(input||event.entityId===localEntityId)){
      const targetId=/** @type {number} */(event.entityId),target=next.get(targetId);
      for(const id of [...(target?.passengers??ownPassengers)])detach(id);
      for(const id of event.passengers??[]){
        const passenger=id===localEntityId?null:next.get(id);if(id!==localEntityId&&!passenger)continue;
        if(passenger?.kind==='shulker'){passenger.attachFace=0;refreshBounds(passenger);}
        let ancestor=/** @type {number|null} */(targetId),cycle=false;
        for(let count=0;ancestor!==null&&count<=next.size+1;count++){if(ancestor===id){cycle=true;break;}ancestor=ancestor===localEntityId?vehicle:next.get(ancestor)?.vehicleId??null;}
        if(cycle||(id===localEntityId?vehicle:passenger?.vehicleId)===targetId)continue;
        detach(id);if(id===localEntityId)vehicle=targetId;else if(passenger){passenger.vehicleId=targetId;
          if(passenger.kind!=='other'||isItemFrame(passenger.type)){passenger.position=null;passenger.bounds=null;passenger.lerpSteps=0;passenger.bodyReason='ridingBodyUnavailable';}}
        if(target)target.passengers.push(id);else ownPassengers.push(id);
      }
    }
    // 本地玩家可能接管坐骑，网络插值不再代表客户端脚位，下骑也不能恢复旧坐标。
    for(const row of next.values())if(row.passengers[0]===localEntityId&&
      (row.kind==='boat'||row.kind==='boundedLiving'&&mounts.has(row.type))){
      row.position=null;row.bounds=null;row.lerpSteps=0;row.bodyReason='localBodyUnavailable';
    }
    let nodes=0,text=0;
    for(const row of next.values()){
      nodes+=row.attributeNodes;text+=row.attributeText;
      if(row.kind==='shulker'&&(row.entityId===input?.entityId||row.bounds!==states.get(row.entityId)?.bounds)){
        row.shulkerCoverage=shulkerCoverage(row);
      }
    }
    if(nodes>131072||text>4194304)invalid('clientAttributeBudget','客户端累计属性超过持有预算。');
    // 只在本人的乘坐关系改变时更换凭据。同一载具更新其他乘客不会形成一次新的上车。
    let passenger=passengerState;
    if(vehicle!==localVehicleId){
      const mount=vehicle===null?null:next.get(vehicle);
      // 同一物理刻内也可能先下车再上车。即使尚未计算过坐高，前次离车前的校正也已失效。
      const afterDeparture=localVehicleId===null?passengerState.sequence:event.sequence;
      const ride=mount?Object.freeze({entityId:mount.entityId,incarnation:mount.incarnation,sequence:event.sequence,
        ...(afterDeparture?{afterDeparture}:{})}):null;
      // 实体移除和编号复用都会清空关系，只有原载具明确移出本人才能作为下车回执。
      const departed=vehicle===null&&event.kind==='passengers'&&event.entityId===localVehicleId&&
        !event.passengers?.includes(localEntityId)?passengerState.ride:null;
      passenger=Object.freeze({ride,departed,sequence:event.sequence});
    }
    // 同船换座不算重新上船。只有完整乘客包确认本人独占普通船或运输船，才能取得新一代驾驶资格。
    const boat=vehicle===null?null:next.get(vehicle);
    let control=driver;
    if(!boat||boat.kind!=='boat'||boat.vehicleId!==null||
      boat.passengers.length!==1||boat.passengers[0]!==localEntityId)control=null;
    else{
      if(control&&(control.entityId!==boat.entityId||control.incarnation!==boat.incarnation))control=null;
      if(event.kind==='passengers'&&event.entityId===boat.entityId){
        // 未加载的其他乘客会被客户端身体列表滤掉，不能据此认定船上只有本人。
        if(event.passengers?.length!==1||event.passengers[0]!==localEntityId)control=null;
        else control??=Object.freeze({entityId:boat.entityId,incarnation:boat.incarnation,sequence:event.sequence});
      }
    }
    const horse=horseRider(next,passenger);
    const cart=boat?.type==='minecraft:minecart'?passenger.ride:null;
    const updates=nextVehicleUpdates(control??horse??cart,event);
    return ()=>{
      vehicleUpdates=updates;
      states=next;localVehicleId=vehicle;localPassengers=ownPassengers;passengerState=passenger;driver=control;rider=horse;
      lastSequence=event.sequence;revision++;cached=null;
    };
  }
  const network=createEntityNetworkStore({...options,prepareInput:prepare});
  function current(){if(disposed)invalid('disposedEntityClient','客户端实体实例已关闭。');network.snapshot();}
  /** @param {unknown} input */
  function apply(input){
    if(busy)invalid('concurrentClientUpdate','客户端实体输入不能重入。');busy=true;
    try{return network.apply(input);}finally{busy=false;}
  }
  function tick(){
    if(busy)invalid('concurrentClientUpdate','客户端帧演进不能重入。');busy=true;
    try{
      current();if(revision===Number.MAX_SAFE_INTEGER||ticks===Number.MAX_SAFE_INTEGER)invalid('clientRevisionExhausted','客户端实体帧修订已耗尽。');
      const next=new Map([...states].map(([id,row])=>[id,{...row,passengers:[...row.passengers]}]));
      for(const row of next.values()){
        row.ageTicks++;if(row.vehicleId!==null){row.position=null;row.bounds=null;}
        if(row.kind==='player'||row.kind==='boundedLiving'){const size=scale(row);if(size!==row.dimensionScale){row.dimensionScale=size;refreshBounds(row);refreshHorse(row);}}
        if(row.bodyReason!==null&&row.kind!=='shulker'&&row.vehicleId===null&&row.lerpSteps>0&&row.target&&row.targetRotation){
          // 缺少可靠起点时不猜测中间坐标，等到该类实体的完整插值窗口结束。
          if(--row.lerpSteps===0){
            row.position=row.target;row.rotation=row.targetRotation;row.bodyReason=null;refreshBounds(row);
          }
        }else if((row.kind==='boat'||row.kind==='minecart'||row.kind==='player'||row.kind==='boundedLiving')&&row.lerpSteps>0&&row.position&&row.rotation&&row.target&&row.targetRotation){
          const value=interpolateEntityStep(row.position,row.rotation,row.target,row.targetRotation,row.lerpSteps);row.position=value.position;row.rotation=value.rotation;row.lerpSteps--;refreshBounds(row);
        }else if(row.kind==='shulker'){
          const size=scale(row);if(size!==row.dimensionScale){row.dimensionScale=size;row.dimensionWidth=row.pose===2?Math.fround(0.2):Math.fround(row.width*size);refreshBounds(row);}
          const value=nextShulkerPeek(row.peek,row.rawPeek);row.peek=value.current;if(value.changed)refreshBounds(row);
          row.shulkerCoverage=shulkerCoverage(row);
        }
      }
      // 属性与碰撞尺寸可能隔一刻才一致。恢复驾驶资格的同一刻也要切换到新的输入窗口。
      current();
      const horse=horseRider(next,passengerState);
      const cart=localVehicleId!==null&&next.get(localVehicleId)?.type==='minecraft:minecart'?passengerState.ride:null;
      vehicleUpdates=nextVehicleUpdates(driver??horse??cart);
      rider=horse;states=next;ticks++;revision++;cached=null;return Object.freeze({revision,ticks});
    }finally{busy=false;}
  }
  function passenger(){
    if(busy)invalid('concurrentClientRead','客户端实体归约期间不能读取乘坐状态。');
    current();return passengerState;
  }
  function boatControl(){
    if(busy)invalid('concurrentClientRead','客户端实体归约期间不能读取驾驶资格。');
    current();return driver;
  }
  function horseControl(){
    if(busy)invalid('concurrentClientRead','客户端实体归约期间不能读取骑马资格。');
    current();return rider;
  }
  function snapshot(){
    if(busy)invalid('concurrentClientRead','客户端实体归约期间不能读取身体。');current();
    const value=cached??=Object.freeze({binding:network.binding,revision,lastSequence,ticks,localVehicleId,
      ...(vehicleUpdates?{vehicleUpdates}:{}),entities:Object.freeze([...states.values()].map(row=>Object.freeze({
      entityId:row.entityId,incarnation:row.incarnation,type:row.type,position:row.position,rotation:row.rotation,bounds:row.bounds,possiblePickBounds:possiblePickBounds(row),vehicleId:row.vehicleId,
      passengers:Object.freeze([...row.passengers]),rootVehicleId:root(states,row.entityId,localVehicleId),
      locallyControlled:row.kind==='boat'&&row.passengers[0]===localEntityId||rider?.entityId===row.entityId,
      ...(row.horse?{horse:row.horse}:{}),
      collisionEligible:row.kind==='boat'||row.kind==='shulker'&&!(row.health<=0),bodyReason:row.bodyReason,peek:row.kind==='shulker'&&row.bodyReason===null?row.peek:null,
      ...(row.type==='minecraft:armor_stand'?{armorStandMarker:(row.armorStandFlags&16)!==0}:{}),
      rawPeek:row.kind==='shulker'&&row.bodyReason===null?row.rawPeek:null,attachFace:row.kind==='shulker'?row.attachFace:null,
      scale:row.kind==='shulker'?scale(row):
        row.kind==='boundedLiving'&&(isCareMob(row.type)||isMeleeMob(row.type))&&row.dimensionScale===scale(row)?row.dimensionScale:null,
      health:row.kind==='shulker'?row.health:null,lerpSteps:row.lerpSteps})))});
    current();return value;
  }
  /** @param {import('../contracts/kernel.js').WorldReadContext} context */
  function readSnapshot(context){
    const selected=revision;let value=null,sampledMonoMs=clock.nowMonoMs();
    const source=network.readSnapshot(context);
    if(source.value&&!busy&&!disposed&&selected===revision){const candidate=snapshot();sampledMonoMs=clock.nowMonoMs();
      const final=network.readSnapshot(context);if(final.value&&!busy&&!disposed&&selected===revision&&source.stateRevision===final.stateRevision)value=candidate;}
    return Object.freeze({value,reason:value?null:/** @type {const} */('stale'),coverage:value?network.binding:null,stateRevision:revision,sampledMonoMs,epoch:network.binding.epoch,dimensionEpoch:network.binding.dimensionEpoch});
  }
  function dispose(){if(disposed)return false;disposed=true;cached=null;vehicleUpdates=undefined;for(const row of states.values())row.attributes?.dispose();states.clear();network.dispose();return true;}
  return Object.freeze({...network,apply,dispose,clientPort:Object.freeze({tick,passenger,boatControl,horseControl,snapshot,readSnapshot,isRevisionCurrent:/** @param {number} selected */selected=>!disposed&&!busy&&revision===selected})});
}
