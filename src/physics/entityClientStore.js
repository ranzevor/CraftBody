import { Buffer } from 'node:buffer';
import { readDataRecord } from '../contracts/data-record.js';
import { javaFloor } from '../contracts/java-numbers.js';
import { createEntityNetworkStore } from '../world/entityNetworkStore.js';
import { createAttributeSet } from '../world/playerAttributes.js';
import { playerPoseDimensions } from '../world/playerBody.js';
import { EntityClientError } from '../contracts/entity-client.js';
import { nextShulkerPeek,snapShulkerPosition,shulkerBounds,interpolateEntityStep } from './entityCollisionGeometry.js';
/** @typedef {import('../contracts/kernel.js').Position} Position */
/** @typedef {import('../contracts/block-rules.js').CollisionBox} Box */
/** @typedef {ReturnType<typeof createAttributeSet>} Attributes */
/** @typedef {{entityId:number,incarnation:number,type:string,kind:'boat'|'shulker'|'player'|'boundedLiving'|'other',position:Readonly<Position>|null,rotation:Readonly<{yaw:number,pitch:number}>|null,target:Readonly<Position>|null,targetRotation:Readonly<{yaw:number,pitch:number}>|null,bounds:Box|null,vehicleId:number|null,passengers:number[],lerpSteps:number,bodyReason:'ridingBodyUnavailable'|'localBodyUnavailable'|null,peek:number,rawPeek:number,attachFace:number,health:number,attributes:Attributes|null,dimensionScale:number,dimensionWidth:number,pose:number,width:number,height:number,ageTicks:number,attributeNodes:number,attributeText:number,armorStandFlags:number}} Client */
/** @param {string} code @param {string} message @returns {never} */
function invalid(code,message){throw new EntityClientError(code,message);}
// 这些 LivingEntity 沿三帧目标插值，幼体、盔甲架的小型/标记姿态都包含在成年注册尺寸内。
const boundedLiving=new Set(['armor_stand','zombie','husk','drowned','zombie_villager','zombified_piglin','skeleton','stray','bogged',
  'wither_skeleton','creeper','cow','mooshroom','pig','sheep','chicken'].map(name=>'minecraft:'+name));
const playerScale=Object.freeze([{key:'generic.scale',base:1}]);
const baseMetadata=['byte','int','optional_component','boolean','boolean','boolean','pose','int'];
const boatMetadata=[...baseMetadata,'int','int','float','int','boolean','boolean','int'];
const shulkerMetadata=[...baseMetadata,'byte','float','particles','boolean','int','int','optional_block_pos','byte','direction','byte','byte'];
/** @param {unknown} value @param {number} minimum @param {number} maximum */
function integer(value,minimum,maximum){if(typeof value!=='number'||!Number.isInteger(value)||value<minimum||value>maximum)invalid('invalidClientMetadata','客户端实体metadata整数无效。');return value===0?0:value;}

/** 玩家硬碰撞的客户端演进；网络归约准备成功后才同步发布。
 * @param {import('../contracts/entity-client.js').EntityClientOptions} options @returns {import('../contracts/entity-network.js').EntityNetworkPort} */
export function createEntityClientStore(options){
  const {localEntityId,math,shulkerSupplier,clock}=options;
  integer(localEntityId,-2147483648,2147483647);
  if(!math||typeof math.sin!=='function'||options.prepareInput!==undefined)throw new TypeError('客户端实体需要原生数学与独占输入事务。');
  /** @type {Map<number,Client>} */let states=new Map();
  /** @type {number[]} */let localPassengers=[];
  let localVehicleId=/** @type {number|null} */(null),revision=0,ticks=0,lastSequence=0,busy=false,disposed=false;
  /** @param {Client} row */
  function scale(row){const size=row.attributes?Math.fround(row.attributes.read('generic.scale').value):1;return row.kind==='shulker'?Math.min(size,3):size;}
  /** @param {Client} row @returns {Box|null} */
  function possiblePickBounds(row){
    if(row.kind!=='boundedLiving'||!row.position||row.vehicleId!==null||row.bodyReason!==null)return null;
    const from=row.position,to=row.lerpSteps>0&&row.target?row.target:from;
    const size=Math.max(row.dimensionScale,scale(row)),half=Math.max(0.2,Math.fround(row.width*size))/2,height=Math.max(0.2,Math.fround(row.height*size));
    return Object.freeze({minX:Math.min(from.x,to.x)-half,minY:Math.min(from.y,to.y),minZ:Math.min(from.z,to.z)-half,
      maxX:Math.max(from.x,to.x)+half,maxY:Math.max(from.y,to.y)+height,maxZ:Math.max(from.z,to.z)+half});
  }
  /** @param {Client} row */
  function refreshBounds(row){
    if(!row.position||row.bodyReason!==null||row.kind==='other'||row.kind==='boundedLiving'&&row.type!=='minecraft:armor_stand'){row.bounds=null;return;}
    const p=row.position;
    if(row.kind==='shulker')row.bounds=shulkerBounds(p,scale(row),row.attachFace,row.peek,math,row.dimensionWidth);
    else {
      let size = row.kind === 'player' ? playerPoseDimensions(row.pose,row.dimensionScale) : {width:row.width,height:row.height};
      if (row.type === 'minecraft:armor_stand') {
        // LivingEntity 的睡眠尺寸固定；ArmorStand 的小型尺寸先缩半，再乘当前通用缩放。
        const factor = row.armorStandFlags & 16 ? 0 : row.armorStandFlags & 1 ? 0.5 : 1;
        const scaled = (/** @type {number} */ n) => Math.fround(Math.fround(n * factor) * row.dimensionScale);
        size = row.pose === 2 ? {width:Math.fround(0.2),height:Math.fround(0.2)} : {width:scaled(row.width),height:scaled(row.height)};
      }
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
    const kind=row.type.name==='minecraft:boat'||row.type.name==='minecraft:chest_boat'?'boat':row.type.name==='minecraft:shulker'?'shulker':row.type.name==='minecraft:player'?'player':boundedLiving.has(row.type.name)?'boundedLiving':'other';
    const attributes=kind==='shulker'?createAttributeSet(shulkerSupplier):kind==='player'||kind==='boundedLiving'?createAttributeSet(playerScale):null;
    /** @type {Client} */const result={entityId:row.entityId,incarnation:row.incarnation,type:row.type.name,kind,
      position:kind==='other'?null:kind==='shulker'?snapShulkerPosition(row.targetPosition):row.targetPosition,
      rotation:row.rotation?.yaw!==null&&row.rotation?.pitch!==null&&row.rotation?Object.freeze({yaw:row.rotation.yaw,pitch:row.rotation.pitch}):null,
      target:kind==='other'?null:row.targetPosition,targetRotation:row.rotation?.yaw!==null&&row.rotation?.pitch!==null&&row.rotation?Object.freeze({yaw:row.rotation.yaw,pitch:row.rotation.pitch}):null,
      bounds:null,vehicleId:null,passengers:[],lerpSteps:0,bodyReason:null,peek:0,rawPeek:0,attachFace:0,
      health:attributes&&kind==='shulker'?Math.fround(attributes.read('generic.max_health').value):0,attributes,dimensionScale:1,dimensionWidth:row.type.width,pose:0,width:row.type.width,height:row.type.height,ageTicks:0,attributeNodes:0,attributeText:0,armorStandFlags:0};
    refreshBounds(result);return result;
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
    const layout=row.kind==='boat'?boatMetadata:shulkerMetadata;
    if(entry.key>=layout.length||layout[entry.key]!==entry.type)invalid('mismatchedClientMetadata','硬碰撞实体metadata布局或serializer不匹配。');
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
      if(event.kind==='metadata'&&row.kind!=='other')for(const entry of event.metadata)metadata(row,entry);
      else if(event.kind==='attributes'&&row.kind==='boat')invalid('nonLivingAttributes','船不能接收LivingEntity属性包。');
      else if(event.kind==='attributes'&&row.attributes){
        const attributes=row.attributes.fork();attributes.apply({sequence:event.sequence,properties:input.attributeInput});row.attributes=attributes;
        const entries=attributes.snapshot().attributes.filter(entry=>entry.instantiated);
        row.attributeNodes=entries.reduce((sum,entry)=>sum+4+entry.modifiers.length*4,0);
        row.attributeText=entries.reduce((sum,entry)=>sum+entry.modifiers.reduce((sum,modifier)=>sum+Buffer.byteLength(modifier.id,'utf8'),0),0);
      }else if((event.kind==='move'||event.kind==='teleport')&&row.kind!=='other'){
        const local=row.kind==='boat'&&row.passengers[0]===localEntityId;
        if(!local&&(event.kind==='teleport'||event.hasDelta||event.hasRotation)){
          row.target=input.targetPosition;
          if(input.rotation?.yaw!==null&&input.rotation?.pitch!==null&&input.rotation)row.targetRotation=Object.freeze({yaw:input.rotation.yaw,pitch:input.rotation.pitch});
          if(row.kind==='boat'||row.kind==='player'||row.kind==='boundedLiving')row.lerpSteps=row.kind==='boat'?10:3;
          else {
            setShulkerPosition(row,input.targetPosition);row.rotation=row.targetRotation;row.lerpSteps=0;
          }
        }
      }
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
          if(passenger.kind!=='other'){passenger.position=null;passenger.bounds=null;passenger.bodyReason='ridingBodyUnavailable';}}
        if(target)target.passengers.push(id);else ownPassengers.push(id);
      }
    }
    for(const row of next.values())if(row.kind==='boat'&&row.passengers[0]===localEntityId){row.position=null;row.bounds=null;row.lerpSteps=0;row.bodyReason='localBodyUnavailable';}
    let nodes=0,text=0;for(const row of next.values()){nodes+=row.attributeNodes;text+=row.attributeText;}
    if(nodes>131072||text>4194304)invalid('clientAttributeBudget','客户端累计属性超过持有预算。');
    return ()=>{states=next;localVehicleId=vehicle;localPassengers=ownPassengers;lastSequence=event.sequence;revision++;};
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
        if(row.kind==='player'||row.kind==='boundedLiving'){const size=scale(row);if(size!==row.dimensionScale){row.dimensionScale=size;refreshBounds(row);}}
        if((row.kind==='boat'||row.kind==='player'||row.kind==='boundedLiving')&&row.lerpSteps>0&&row.position&&row.rotation&&row.target&&row.targetRotation){
          const value=interpolateEntityStep(row.position,row.rotation,row.target,row.targetRotation,row.lerpSteps);row.position=value.position;row.rotation=value.rotation;row.lerpSteps--;refreshBounds(row);
        }else if(row.kind==='shulker'){
          const size=scale(row);if(size!==row.dimensionScale){row.dimensionScale=size;row.dimensionWidth=row.pose===2?Math.fround(0.2):Math.fround(row.width*size);refreshBounds(row);}
          const value=nextShulkerPeek(row.peek,row.rawPeek);row.peek=value.current;if(value.changed)refreshBounds(row);
        }
      }
      current();states=next;ticks++;revision++;return Object.freeze({revision,ticks});
    }finally{busy=false;}
  }
  function snapshot(){
    if(busy)invalid('concurrentClientRead','客户端实体归约期间不能读取身体。');current();
    const value=Object.freeze({binding:network.binding,revision,lastSequence,ticks,localVehicleId,entities:Object.freeze([...states.values()].map(row=>Object.freeze({
      entityId:row.entityId,incarnation:row.incarnation,type:row.type,position:row.position,rotation:row.rotation,bounds:row.bounds,possiblePickBounds:possiblePickBounds(row),vehicleId:row.vehicleId,
      passengers:Object.freeze([...row.passengers]),rootVehicleId:root(states,row.entityId,localVehicleId),locallyControlled:row.kind==='boat'&&row.passengers[0]===localEntityId,
      collisionEligible:row.kind==='boat'||row.kind==='shulker'&&!(row.health<=0),bodyReason:row.bodyReason,peek:row.kind==='shulker'&&row.bodyReason===null?row.peek:null,
      ...(row.type==='minecraft:armor_stand'?{armorStandMarker:(row.armorStandFlags&16)!==0}:{}),
      rawPeek:row.kind==='shulker'&&row.bodyReason===null?row.rawPeek:null,attachFace:row.kind==='shulker'?row.attachFace:null,scale:row.kind==='shulker'?scale(row):null,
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
  function dispose(){if(disposed)return false;disposed=true;for(const row of states.values())row.attributes?.dispose();states.clear();network.dispose();return true;}
  return Object.freeze({...network,apply,dispose,clientPort:Object.freeze({tick,snapshot,readSnapshot,isRevisionCurrent:/** @param {number} selected */selected=>!disposed&&!busy&&revision===selected})});
}
