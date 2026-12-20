import { types as nativeTypes } from 'node:util';
import { Buffer } from 'node:buffer';
import { readDataRecord } from '../contracts/data-record.js';
import { EntityNetworkError } from '../contracts/entity-network.js';
import { decodeEntityDelta } from './entityDeltaCodec.js';
/** @typedef {import('../contracts/entity-network.js').EntityNetworkRecord} Entity */
const fields=Object.freeze({
  spawn:['kind','sequence','entityId','uuid','typeId','position','rotation','velocity','spawnData','experience'],
  move:['kind','sequence','entityId','delta','rotation','onGround'],teleport:['kind','sequence','entityId','position','rotation','onGround'],
  velocity:['kind','sequence','entityId','velocity'],head:['kind','sequence','entityId','headYaw'],remove:['kind','sequence','entityIds'],
  passengers:['kind','sequence','entityId','passengers'],metadata:['kind','sequence','entityId','metadata'],attributes:['kind','sequence','entityId','properties']
});
/** @param {string} code @param {string} message @returns {never} */
function invalid(code,message){throw new EntityNetworkError(code,message);}
/** @param {unknown} value @param {number} minimum @param {number} maximum */
function integer(value,minimum,maximum){if(typeof value!=='number'||!Number.isInteger(value)||value<minimum||value>maximum)invalid('invalidEntityInteger','实体字段超出整数范围。');return value===0?0:value;}
/** @param {unknown} raw */
function position(raw){
  const data=readDataRecord(raw,['x','y','z']);if(Object.values(data).some(v=>typeof v!=='number'||!Number.isFinite(v)))invalid('invalidEntityPosition','实体位置需要有限三维坐标。');
  return Object.freeze({x:/** @type {number} */(data.x)||0,y:/** @type {number} */(data.y)||0,z:/** @type {number} */(data.z)||0});
}
/** @param {unknown} raw @param {number} maximum @returns {unknown[]} */
function array(raw,maximum){
  if(!Array.isArray(raw)||nativeTypes.isProxy(raw)||Object.getPrototypeOf(raw)!==Array.prototype||raw.length>maximum)invalid('invalidEntityArray','实体输入需要有界普通数组。');
  const keys=Reflect.ownKeys(raw);if(keys.length!==raw.length+1||keys.some((key,index)=>key!==(index<raw.length?String(index):'length')))invalid('invalidEntityArray','实体数组不能包含空缺或额外字段。');
  return Array.from({length:raw.length},(_,i)=>{const descriptor=Object.getOwnPropertyDescriptor(raw,String(i));if(!descriptor||!Object.hasOwn(descriptor,'value'))invalid('invalidEntityArray','实体数组不能包含访问器。');return descriptor.value;});
}
/** @param {unknown} raw */
function velocity(raw){const data=readDataRecord(raw,['x','y','z']);return Object.freeze({x:integer(data.x,-32768,32767)/8000,y:integer(data.y,-32768,32767)/8000,z:integer(data.z,-32768,32767)/8000});}
/** @param {unknown} raw */
function rotation(raw){const data=readDataRecord(raw,['yaw','pitch']);return Object.freeze({yaw:integer(data.yaw,-128,127)*360/256,pitch:integer(data.pitch,-128,127)*360/256});}

/** 网络镜像持有服务器目标和原始输入；客户端插值及动态身体由物理端口另行建立。
 * @param {import('../contracts/entity-network.js').EntityNetworkOptions} options @returns {import('../contracts/entity-network.js').EntityNetworkPort} */
export function createEntityNetworkStore({binding:rawBinding,types,clock,isCurrent,validateRead,maxEntities=4096,maxMetadataNodes=131072,maxMetadataTextBytes=4194304,prepareInput}) {
  const data=readDataRecord(rawBinding,['sessionRef','epoch','configurationEpoch','dimensionEpoch','worldRevision']);
  if(typeof data.sessionRef!=='string'||!data.sessionRef)invalid('invalidEntityWorld','实体需要当前世界范围。');
  const binding=Object.freeze({sessionRef:data.sessionRef,epoch:integer(data.epoch,1,Number.MAX_SAFE_INTEGER),configurationEpoch:integer(data.configurationEpoch,1,Number.MAX_SAFE_INTEGER),
    dimensionEpoch:integer(data.dimensionEpoch,0,Number.MAX_SAFE_INTEGER),worldRevision:integer(data.worldRevision,1,Number.MAX_SAFE_INTEGER)});
  if(!types||types.gameVersion!=='1.21.1'||types.protocolVersion!==767||types.typeCount!==130||typeof types.typeById!=='function'
    ||!clock||typeof clock.nowMonoMs!=='function'||typeof isCurrent!=='function'||typeof validateRead!=='function')throw new TypeError('实体网络状态需要固定类型、世界资格和时钟。');
  if(prepareInput!==undefined&&typeof prepareInput!=='function')throw new TypeError('实体输入准备需要同步事务函数。');
  integer(types.defaultTypeId,0,types.typeCount-1);integer(maxEntities,1,4096);integer(maxMetadataNodes,1,131072);integer(maxMetadataTextBytes,1,4194304);
  /** @type {Map<number,Entity>} */const entities=new Map();
  /** @type {Map<number,{nodes:number,text:number}>} */const usage=new Map();
  /** @type {import('../contracts/entity-network.js').EntityNetworkSnapshot|null} */let cached=null;
  let disposed=false,busy=false,revision=0,lastSequence=0,incarnation=0,totalNodes=0,totalText=0;
  function available(){if(disposed)return false;const value=/** @type {unknown} */(isCurrent(binding));if(nativeTypes.isPromise(value)){void Promise.resolve(value).catch(()=>{});return false;}return value===true&&!disposed;}
  function current(){if(!available())invalid('staleEntityWorld','实体网络状态的世界范围已失效。');}
  function snapshot(){
    current();
    // 只复用当前修订的不可变实体数据。世界资格与观测时间仍逐次核对。
    const value=cached??=Object.freeze({binding,revision,lastSequence,entities:Object.freeze([...entities.values()])});
    current();return value;
  }
  /** @param {unknown} raw */
  function copy(raw,step=/** @param {number} _nodes @param {number} _text */(_nodes,_text)=>{}){
    let nodes=0,text=0;const active=new Set();
    /** @param {unknown} value @param {number} depth @returns {unknown} */
    function visit(value,depth){
      step(1,0);if(++nodes>maxMetadataNodes||depth>512)invalid('entityInputBudget','实体输入数据图超过预算。');
      if(typeof value==='string'){step(0,value.length);if(value.length>maxMetadataTextBytes)invalid('entityInputBudget','实体输入文本超过预算。');text+=Buffer.byteLength(value,'utf8');if(text>maxMetadataTextBytes)invalid('entityInputBudget','实体输入文本超过预算。');return value;}
      if(value===null||['undefined','number','bigint','boolean'].includes(typeof value))return value;
      if(typeof value!=='object'||nativeTypes.isProxy(value)||active.has(value))invalid('invalidEntityData','实体输入需要无循环数据图。');active.add(value);
      if(Array.isArray(value)){const result=Object.freeze(array(value,maxMetadataNodes).map(v=>visit(v,depth+1)));active.delete(value);return result;}
      if(![Object.prototype,null].includes(Object.getPrototypeOf(value)))invalid('invalidEntityData','实体输入不能含类实例。');
      /** @type {Record<string,unknown>} */const result={};
      for(const key of Reflect.ownKeys(value)){if(typeof key!=='string')invalid('invalidEntityData','实体字段需要字符串名称。');const item=Object.getOwnPropertyDescriptor(value,key);
        if(!item||!Object.hasOwn(item,'value'))invalid('invalidEntityData','实体输入不能包含访问器。');visit(key,depth+1);Object.defineProperty(result,key,{value:visit(item.value,depth+1),enumerable:true});}
      active.delete(value);return Object.freeze(result);
    }
    const value=visit(raw,0);return {value,nodes,text};
  }
  /** @param {unknown} raw */
  function apply(raw){
    if(busy)invalid('concurrentEntityUpdate','实体网络归约不能重入。');busy=true;
    try {
      current();if(!raw||typeof raw!=='object'||nativeTypes.isProxy(raw))invalid('invalidEntityInput','实体输入需要普通数据对象。');
      const descriptor=Object.getOwnPropertyDescriptor(raw,'kind'),kind=descriptor&&Object.hasOwn(descriptor,'value')?descriptor.value:null;
      if(typeof kind!=='string'||!Object.hasOwn(fields,kind))invalid('invalidEntityInput','实体输入类型无效。');
      const input=readDataRecord(raw,/** @type {Record<string,string[]>} */(fields)[kind]),sequence=integer(input.sequence,1,Number.MAX_SAFE_INTEGER);
      if(sequence<=lastSequence)invalid('staleEntitySequence','实体输入线序必须严格递增。');
      if(revision===Number.MAX_SAFE_INTEGER)invalid('entityRevisionExhausted','实体网络修订已耗尽。');
      let missingCount=0,changed=false,copyWork=0,copyText=0;
      /** @param {number} nodes @param {number} text */
      const spend=(nodes,text)=>{copyWork+=nodes;copyText+=text;if(copyWork>1048576||copyText>8388608)invalid('entityInputBudget','实体包处理工作超过预算。');};
      /** @type {Entity|null} */let next=null;
      /** @type {{nodes:number,text:number}|null} */let nextUsage=null;
      /** @type {number[]|null} */let removed=null;
      /** @type {import('../contracts/entity-network.js').EntityNetworkMetadata[]} */const metadataRows=[];
      const id=kind==='remove'?null:integer(input.entityId,-2147483648,2147483647),previous=id===null?null:entities.get(id)??null;
      const passengers=kind==='passengers'?Object.freeze(array(input.passengers,4096).map(v=>integer(v,-2147483648,2147483647))):null;
      if(kind==='spawn'){
        if(!previous&&entities.size===maxEntities)invalid('entityCapacityExceeded','实体网络容量已满。');
        if(incarnation===Number.MAX_SAFE_INTEGER)invalid('entityRevisionExhausted','实体实例代次已耗尽。');
        const wireTypeId=integer(input.typeId,-2147483648,2147483647),typeId=wireTypeId>=0&&wireTypeId<types.typeCount?wireTypeId:types.defaultTypeId,type=types.typeById(typeId),coords=position(input.position);
        if(type.typeId!==typeId)invalid('invalidEntityCatalog','类型端口返回的序号不匹配。');
        const uuid=input.uuid;if(uuid!==null&&(typeof uuid!=='string'||!/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(uuid)))invalid('invalidEntityUuid','实体UUID需要完整网络标识。');
        const turn=input.rotation===null?null:readDataRecord(input.rotation,['yaw','pitch','headYaw']);
        next=Object.freeze({entityId:/** @type {number} */(id),incarnation:incarnation+1,wireTypeId,uuid:typeof uuid==='string'?uuid.toLowerCase():null,type,
          positionSequence:sequence,rotationSequence:turn?sequence:null,targetPosition:coords,deltaBase:coords,rotation:turn?Object.freeze({...rotation({yaw:turn.yaw,pitch:turn.pitch}),headYaw:integer(turn.headYaw,-128,127)*360/256}):null,
          velocity:input.velocity===null?null:velocity(input.velocity),onGround:null,spawnData:input.spawnData===null?null:integer(input.spawnData,-2147483648,2147483647),
          experience:input.experience===null?null:integer(input.experience,-32768,32767),passengerInput:null,metadata:Object.freeze([]),attributeInput:null,lastSequence:sequence});
        nextUsage={nodes:0,text:0};changed=true;
      }else if(kind==='remove'){
        removed=array(input.entityIds,262144).map(v=>integer(v,-2147483648,2147483647));const unique=new Set(removed);missingCount=[...unique].filter(id=>!entities.has(id)).length;changed=unique.size>missingCount;
      }else if(!previous)missingCount=1;
      else {
        /** @type {Partial<Entity>} */let change={};
        if(kind==='move'||kind==='teleport'){
          if(typeof input.onGround!=='boolean')invalid('invalidEntityGround','实体落地输入需要布尔值。');
          const coords=kind==='teleport'?position(input.position):input.delta===null?previous.deltaBase:decodeEntityDelta(previous.deltaBase,/** @type {import('../contracts/kernel.js').Position} */(input.delta));
          const turn=input.rotation===null?null:rotation(input.rotation);
          // 速度、头部转向或乘客更新只推进包线序，不能覆盖较新的载具校正。
          const hasPosition=kind==='teleport'||input.delta!==null;
          change={positionSequence:hasPosition?sequence:previous.positionSequence,rotationSequence:turn?sequence:previous.rotationSequence,
            targetPosition:hasPosition?coords:previous.targetPosition,deltaBase:coords,onGround:input.onGround,
            rotation:turn?Object.freeze({...turn,headYaw:previous.rotation?.headYaw??null}):previous.rotation};
        }else if(kind==='head')change={rotation:Object.freeze({yaw:previous.rotation?.yaw??null,pitch:previous.rotation?.pitch??null,headYaw:integer(input.headYaw,-128,127)*360/256})};
        else if(kind==='velocity')change={velocity:velocity(input.velocity)};
        else if(kind==='passengers')change={passengerInput:passengers};
        else if(kind==='metadata'){
          const merged=new Map(previous.metadata.map(value=>[value.key,value]));
          const values=array(input.metadata,262144);
          for(let ordinal=0;ordinal<values.length;ordinal++){spend(4,0);const entry=readDataRecord(values[ordinal],['key','type','value']),key=integer(entry.key,0,254);
            if(typeof entry.type!=='string'||!entry.type||entry.type.length>128)invalid('invalidEntityMetadata','实体元数据需要serializer名称。');
            const value=copy(entry.value,spend).value,row=Object.freeze({key,type:entry.type,value,sequence,entryOrdinal:ordinal});metadataRows.push(row);merged.set(key,row);}
          change={metadata:Object.freeze([...merged.values()])};
        }else if(kind==='attributes')change={attributeInput:copy(input.properties,spend).value};
        next=Object.freeze({...previous,...change,lastSequence:sequence});
        if(kind==='metadata'||kind==='attributes'){const value=copy({metadata:next.metadata,attributes:next.attributeInput},spend);nextUsage={nodes:value.nodes,text:value.text};}
        changed=true;
      }
      const oldUsage=id===null?null:usage.get(id)??{nodes:0,text:0};
      if(nextUsage&&oldUsage&&(totalNodes-oldUsage.nodes+nextUsage.nodes>maxMetadataNodes||totalText-oldUsage.text+nextUsage.text>maxMetadataTextBytes))
        invalid('entityCapacityExceeded','实体网络持有量超过预算。');
      const publish=prepareInput?.(Object.freeze({kind,sequence,entityId:id,passengers,previous,next,removed:removed&&Object.freeze([...removed]),metadata:Object.freeze(metadataRows),hasDelta:kind==='move'&&input.delta!==null,hasRotation:(kind==='move'||kind==='teleport')&&input.rotation!==null}));
      if(publish!==undefined&&typeof publish!=='function')throw new TypeError('实体事务准备必须返回无异常发布函数。');
      current();
      if(removed)for(const value of new Set(removed)){const held=usage.get(value);if(held){totalNodes-=held.nodes;totalText-=held.text;usage.delete(value);}entities.delete(value);}
      if(next&&id!==null){entities.set(id,next);if(kind==='spawn')incarnation++;if(nextUsage){totalNodes+=nextUsage.nodes-(oldUsage?.nodes??0);totalText+=nextUsage.text-(oldUsage?.text??0);usage.set(id,nextUsage);}}
      lastSequence=sequence;revision++;cached=null;publish?.();
      return Object.freeze({sequence,changed,missingCount,revision});
    }finally{busy=false;}
  }
  /** @param {import('../contracts/kernel.js').WorldReadContext} context */
  function readSnapshot(context){
    const alive=()=>{const sampled=clock.nowMonoMs();return !disposed&&context&&context.clock===clock&&context.signal instanceof AbortSignal&&!context.signal.aborted&&sampled<context.deadlineMonoMs
      &&context.sessionRef===binding.sessionRef&&context.epoch===binding.epoch&&context.dimensionEpoch===binding.dimensionEpoch;};
    const read=()=>{if(!alive()||!available())return false;const result=/** @type {unknown} */(validateRead(context));if(nativeTypes.isPromise(result)){void Promise.resolve(result).catch(()=>{});return false;}return result===true&&alive()&&available()&&alive();};
    const selected=revision;let value=null,sampledMonoMs=clock.nowMonoMs();
    if(read()){const candidate=snapshot();sampledMonoMs=clock.nowMonoMs();if(read()&&revision===selected)value=candidate;}
    return Object.freeze({value,reason:value?null:/** @type {const} */('stale'),coverage:value?binding:null,stateRevision:revision,sampledMonoMs,epoch:binding.epoch,dimensionEpoch:binding.dimensionEpoch});
  }
  function dispose(){if(disposed)return false;disposed=true;cached=null;entities.clear();usage.clear();totalNodes=0;totalText=0;return true;}
  return Object.freeze({binding,apply,snapshot,readSnapshot,dispose});
}
