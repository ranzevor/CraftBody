import { types } from 'node:util';
import { descriptorArray } from './wireDescriptorData.js';
import {createMinecraftInventory} from './minecraftInventory.js';
import { readDataRecord } from '../../contracts/data-record.js';
import { snapshotNbtData } from '../../contracts/nbt-data.js';
import { createConfigurationRegistry } from './configurationRegistry.js';
import { createRegistryRules } from './registryRules.js';
import { createServerTagState } from './serverTags.js';
import { minecraftBuiltInRegistryCatalog } from './builtInRegistryData.js';
import { playerSpawnInput } from './playerSpawnInput.js';
import { playerPositionInput } from './playerPositionInput.js';
import { playerModeInput } from './playerModeInput.js';
import { createGameStatusInput } from './gameStatusInput.js';
import { createDropStatistics } from './dropStatistics.js';
import { createChatDelivery } from './chatDelivery.js';
import { requireProtocolPacketReceipt } from './protocolLifecycle.js';
import { createScreenText, screenPackets } from './screenText.js';
import { createMessageHistory, messagePacketNames } from './messageHistory.js';
import { createEntityMetadataInput } from './entityMetadataInput.js';
import { createChunkPacketInput } from './chunkPacketInput.js';
import { worldBorderPacketInput } from './worldBorderPacketInput.js';
import { damageEventInput, entityNetworkPacketInput,entityNetworkPacketNames } from './entityNetworkPacketInput.js';
import { captureGameView, projectGameViewBiomes } from './gameView.js';
import { createRecipeSync } from './recipeSync.js';
import { readMerchantOffers } from './merchantOffers.js';
import { windowPacketInput } from './windowPacketInput.js';

/** @typedef {import('./protocolLifecycle.js').IncomingPacket} Packet */
/** @typedef {import('./protocolLifecycle.js').PacketStamp} Stamp */
/** @typedef {import('../../contracts/player-identity.js').PlayerEntityScope} EntityScope */
/** @typedef {import('../../contracts/connection.js').ConnectionSessionScope} SessionScope */
/** @typedef {import('../../contracts/player-entity.js').PlayerEntityPort} Player */
/** @typedef {ReturnType<typeof createMinecraftInventory>} Inventory */
const sessionFields=Object.freeze(['sessionRef','epoch','dimensionEpoch','executionGeneration','state','gameVersion','dimensionRef','isolated','configurationEpoch']);
const loginFields=Object.freeze(['entityId','isHardcore','worldNames','maxPlayers','viewDistance','simulationDistance','reducedDebugInfo','enableRespawnScreen','doLimitedCrafting','worldState','enforcesSecureChat']);
const playerMetadataTypes=Object.freeze(['byte','int','optional_component','boolean','boolean','boolean','pose','int','byte','float','particles','boolean','int','int','optional_block_pos','float','int','byte','byte','compound_tag','compound_tag']);
const nbtRoots=Object.freeze(['end','byte','short','int','long','float','double','byteArray','string','list','compound','intArray','longArray']);

export class MinecraftDomainError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code,message){super(message);this.name='MinecraftDomainError';this.code=code;}
}
/** @param {string} code @param {string} message @returns {never} */
function reject(code,message){throw new MinecraftDomainError(code,message);}
/** @param {unknown} value */
function accepted(value) {
  if(value&&(typeof value==='object'||typeof value==='function')&&typeof /** @type {any} */(value).then==='function'){void Promise.resolve(value).catch(()=>{});return false;}
  return value===true;
}
/**
 * 连接内组装配置注册与已有玩家原语；覆盖只由实际来源计算。
 * @param {{context:import('../../contracts/kernel.js').LifecycleContext,sessionEpoch:number,sessionPort:import('../../contracts/connection.js').ConnectionSessionPort,clock:import('../../contracts/kernel.js').ClockPort,createPlayer:import('../../contracts/player-entity.js').PlayerEntityFactory,createInventory?:import('../../contracts/player-inventory.js').PlayerInventoryFactory,createWindowInventory?:import('../../contracts/inventory-window.js').WindowInventoryFactory,itemDefaults?:import('../../contracts/item-rules.js').BuiltinItemDefaultsPort,readItemName?:(id:string)=>string|null,onInventoryChange?:()=>void,onMerchantOffers?:(book:ReturnType<typeof readMerchantOffers>,sequence:number)=>void,onEatingChange?:()=>void,onPassengerChange?:()=>void,onSpawn?:(entityId:number,sequence:number)=>void,onEntityMetadata?:(entityId:number)=>void,onDamage?:(event:import('../../contracts/combat.js').DamageEvent)=>void,onEntityStatus?:(entityId:number,status:number,sequence:number)=>void,onRemoved?:(entityIds:readonly number[],sequence:number)=>void,onItemCooldown?:(itemId:number,ticks:number)=>void,onPickup?:(event?:import('../../contracts/pickup.js').PickupEvent)=>void,onItemUseEvent?:(completedUseSequence?:number)=>void,onBlockAck?:(sequence:number)=>void,onBlockChanges?:(changes:readonly import('../../contracts/world-state.js').WorldBlockChange[],sequence:number)=>void,onChangedBlocks?:import('../../contracts/world-state.js').WorldBlockChangeObserver,onBlockColumn?:(x:number,z:number)=>void,onBlockEvent?:(position:import('../../contracts/kernel.js').Position,blockId:number,event:number,data:number)=>void,createWorld?:import('../../contracts/world-state.js').ChunkWorldFactory,blockStateCount?:number,blockRules?:import('../../contracts/block-rules.js').BlockRulesPort,validateWorldRead?:(context:import('../../contracts/kernel.js').WorldReadContext)=>boolean,validateClientTick?:(context:import('../../contracts/kernel.js').WorldReadContext)=>boolean,createEntities?:import('../../contracts/entity-network.js').EntityNetworkFactory,entityTypes?:import('../../contracts/entity-network.js').EntityNetworkTypes,createEntityCollisions?:import('../../contracts/entity-collision.js').EntityCollisionFactory,createFluidEnvironment?:import('../../contracts/block-motion.js').FluidEnvironmentFactory,blockMotion?:import('../../contracts/block-motion.js').BlockMotionData,wireSources?:ReturnType<typeof import('./networkItemSources.js').createNetworkItemSources>}} options
 */
export function createMinecraftDomain({context,sessionEpoch,sessionPort,clock,createPlayer,createInventory,createWindowInventory,itemDefaults,readItemName,onInventoryChange,onMerchantOffers,onEatingChange,onPassengerChange,onSpawn,onEntityMetadata,onDamage,onEntityStatus,onRemoved,onItemCooldown,onPickup,onItemUseEvent,onBlockAck,onBlockChanges,onChangedBlocks,onBlockColumn,onBlockEvent,createWorld,blockStateCount,blockRules,validateWorldRead,validateClientTick,createEntities,entityTypes,createEntityCollisions,createFluidEnvironment,blockMotion,wireSources}) {
  if(!context||!(context.signal instanceof AbortSignal)||!Number.isSafeInteger(sessionEpoch)||sessionEpoch<1
    ||!clock||clock!==context.clock||typeof clock.nowMonoMs!=='function'||!sessionPort||typeof sessionPort.read!=='function'||typeof createPlayer!=='function')throw new TypeError('连接领域需要当前会话范围与时钟。');
  if(createInventory!==undefined&&typeof createInventory!=='function')throw new TypeError('库存装配需要已准入的领域工厂。');
  if(createWindowInventory!==undefined&&(typeof createWindowInventory!=='function'||!createInventory||!wireSources))throw new TypeError('窗口装配需要库存工厂与当前网络来源。');
  if((createWorld===undefined)!==(blockStateCount===undefined)||createWorld!==undefined&&typeof createWorld!=='function')throw new TypeError('世界装配需要配对的工厂与固定方块规则数量。');
  if((createEntities===undefined)!==(entityTypes===undefined)||createEntities!==undefined&&(typeof createEntities!=='function'||!createWorld))throw new TypeError('实体装配需要固定类型及当前世界工厂。');
  if(createEntityCollisions!==undefined&&(typeof createEntityCollisions!=='function'||!createEntities))throw new TypeError('实体碰撞装配需要实体来源及查询工厂。');
  if((createFluidEnvironment===undefined)!==(blockMotion===undefined)||createFluidEnvironment!==undefined&&(typeof createFluidEnvironment!=='function'||!createWorld))throw new TypeError('流体装配需要当前世界、运动数据与查询工厂。');
  const chunkInput=createWorld&&blockStateCount!==undefined?createChunkPacketInput({blockStateCount,blockRules}):null;
  let disposed=false,configurationEpoch=0,sequence=0,entityRevision=0,worldRevision=0,biomeCount=0;
  /** @type {string|null} */let loginPlayer=null;
  /** @type {Map<string,number|null>} */const playerModes=new Map();
  /** @type {ReturnType<typeof createRegistryRules>|null} */ let rules=null;
  /** @type {readonly import('../../contracts/viewer.js').ViewerBiome[]|null} */let viewerBiomes=null;
  /** @type {SessionScope|null} */let previousScopeInput=null;
  /** @type {SessionScope|null} */let previousScope=null;
  /** @type {import('../../contracts/world-state.js').ChunkWorldPort|null} */let world=null;
  /** @type {Player|null} */let player=null;
  /** @type {Inventory|null} */let inventory=null;
  /** @type {import('../../contracts/entity-network.js').EntityNetworkPort|null} */let entities=null;
  /** @type {Readonly<{state:string,reason:string|import('../../contracts/nbt-data.js').NbtData}>|null} */let disconnectInput=null;
  let gameStatus=createGameStatusInput(),sleepPositionActive=false,experienceSequence=-1,timeSequence=-1;
  /** @type {ReturnType<typeof playerPositionInput>|null} */let applyingCorrection=null;
  /** @type {import('../../contracts/entity-client.js').VehicleCorrection|null} */let vehicleCorrection=null;
  /** @type {Readonly<{before:import('../../contracts/player-entity.js').PlayerEntitySnapshot,destination:string,sequence:number}>|null} */
  let dimensionTransition=null;
  const messages=createMessageHistory(clock,id=>{
    const name=rules?.entriesByRegistry('minecraft:chat_type')?.[id];
    return name?rules?.read('minecraft:chat_type',name):null;
  });
  const screen=createScreenText(clock,messages.read);
  const dropStatistics=createDropStatistics({isCurrent:connectionCurrent,receiveSequence:()=>sequence});
  const chat=createChatDelivery({clock,isCurrent:connectionCurrent,receiveSequence:()=>sequence});
  const registry=createConfigurationRegistry({sessionEpoch,signal:context.signal,isCurrent:connectionCurrent});
  const registryEntries=Object.freeze({entriesByRegistry:/** @param {string} registryRef */ registryRef=>rules?.entriesByRegistry(registryRef)??null});
  const metadataInput=createEntityMetadataInput({wireSources,itemDefaults,registryEntries});
  const recipes=wireSources&&itemDefaults?createRecipeSync({sessionEpoch,signal:context.signal,isCurrent:connectionCurrent,wireSources,itemDefaults,registryEntries}):null;
  const tags=createServerTagState({sessionRef:context.sessionRef,sessionEpoch,signal:context.signal,clock,isCurrent:connectionCurrent,catalog:minecraftBuiltInRegistryCatalog,
    validateRead:action=>world!==null&&worldCurrent(world.binding)&&world.readPort.readDimension(action).value!==null});
  /** @param {string} name @param {unknown} params */
  function updatePlayerModes(name,params){
    const remove=name==='player_remove',data=readDataRecord(params,remove?['players']:['action','data']);
    const flags=remove?null:readDataRecord(data.action,['_value','add_player','initialize_chat','update_game_mode','update_listed','update_latency','update_display_name']);
    if(!remove&&!flags?.add_player&&!flags?.update_game_mode)return;
    const changes=remove?data.players:data.data;
    if(types.isProxy(changes)||!Array.isArray(changes)||changes.length>4096){playerModes.clear();return;}
    for(const entry of descriptorArray(changes,changes.length,'invalidPlayerInfoRows')){
      const row=remove?null:readDataRecord(entry,['uuid','player','chatSession','gamemode','listed','latency','displayName']);
      const id=remove?entry:row?.uuid;if(typeof id!=='string')continue;
      const uuid=id.toLowerCase();if(remove){playerModes.delete(uuid);continue;}
      if(flags?.add_player&&!playerModes.has(uuid)&&playerModes.size<4096)playerModes.set(uuid,null);
      if(flags?.update_game_mode&&playerModes.has(uuid)){
        const mode=row?.gamemode;playerModes.set(uuid,typeof mode==='number'&&Number.isInteger(mode)&&mode>=0&&mode<=3?mode:null);
      }
    }
  }
  /** @returns {SessionScope|null} */
  function readScope() {
    if(disposed||context.signal.aborted)return null;
    const raw=sessionPort.read();if(raw===null)return null;
    let scope=previousScopeInput===raw?previousScope:null;
    if(scope===null){
      scope=/** @type {SessionScope} */(/** @type {unknown} */(Object.freeze(readDataRecord(raw,sessionFields))));
      if(Object.isFrozen(raw)){previousScopeInput=raw;previousScope=scope;}
    }
    if(scope.sessionRef!==context.sessionRef||scope.epoch!==sessionEpoch||scope.isolated||['closing','isolated','disposed','idle'].includes(scope.state))return null;
    return !disposed&&!context.signal.aborted?scope:null;
  }
  function connectionCurrent(){return readScope()!==null;}
  function current(){const scope=readScope();if(!scope)reject('staleMinecraftDomain','当前连接领域已失效。');return scope;}
  /** @param {EntityScope} binding */
  function entityCurrent(binding) {
    const scope=readScope();
    return scope!==null&&player!==null&&player.binding.entityRevision===binding.entityRevision&&binding.sessionRef===scope.sessionRef&&binding.epoch===scope.epoch
      &&binding.configurationEpoch===configurationEpoch&&binding.configurationEpoch===scope.configurationEpoch
      &&binding.dimensionEpoch===scope.dimensionEpoch&&binding.entityRevision===entityRevision;
  }
  /** @param {Stamp} stamp @param {Packet['state']} [state] */
  function requireStamp(stamp,state) {
    current();const capturedEpoch=configurationEpoch;
    const source=readDataRecord(stamp,['revision','configurationEpoch','incomingState','outgoingState','isCurrent']);
    if(source.configurationEpoch!==capturedEpoch||state&&source.incomingState!==state||typeof source.isCurrent!=='function')reject('staleDomainPacket','包不属于当前连接及配置。');
    const validity=source.isCurrent();
    if(!accepted(validity))reject('staleDomainPacket','包不属于当前连接及配置。');
    current();if(configurationEpoch!==capturedEpoch)reject('staleDomainPacket','包归约期间配置范围已改变。');
  }
  /** @param {SessionScope} scope @param {number} revision @returns {EntityScope} */
  function bindEntity(scope,revision) {
    if(!Number.isSafeInteger(revision)||revision<1)reject('entityRevisionExhausted','玩家实体代次已耗尽。');
    return Object.freeze({sessionRef:scope.sessionRef,epoch:scope.epoch,configurationEpoch,dimensionEpoch:scope.dimensionEpoch,entityRevision:revision});
  }
  /** @param {SessionScope|null} result @param {EntityScope} expected */
  function verifyTransition(result,expected) {
    const scope=current();
    if(result===null||scope.sessionRef!==expected.sessionRef||scope.epoch!==expected.epoch||scope.configurationEpoch!==expected.configurationEpoch
      ||scope.dimensionEpoch!==expected.dimensionEpoch||result.epoch!==scope.epoch||result.configurationEpoch!==scope.configurationEpoch
      ||result.dimensionEpoch!==scope.dimensionEpoch)reject('stalePlayerTransition','玩家重建期间原连接范围已失效。');
  }
  /** @param {import('../../contracts/world-state.js').WorldBinding} binding */
  function worldCurrent(binding) {
    const scope=readScope();
    return !!scope&&world!==null&&world.binding.worldRevision===binding.worldRevision&&binding.sessionRef===scope.sessionRef&&binding.epoch===scope.epoch
      &&binding.configurationEpoch===configurationEpoch&&binding.configurationEpoch===scope.configurationEpoch&&binding.dimensionEpoch===scope.dimensionEpoch;
  }
  /** @param {SessionScope} scope @param {import('../../contracts/world-state.js').WorldDimension} dimension @param {Stamp} stamp @param {number} localEntityId */
  function worldCandidate(scope,dimension,stamp,localEntityId) {
    if(!createWorld||blockStateCount===undefined)return null;
    const table=registry.snapshot(stamp).tables.find(table=>table.id==='minecraft:worldgen/biome');
    if(!table?.entries.length)reject('missingWorldBiomes','当前配置没有可用于区块解码的生物群系目录。');
    const binding=Object.freeze({sessionRef:scope.sessionRef,epoch:scope.epoch,configurationEpoch,dimensionEpoch:scope.dimensionEpoch,worldRevision:worldRevision+1});
    /** @param {import('../../contracts/kernel.js').WorldReadContext} read */
    const validateRead=read=>{const before=readScope();if(!before||read.executionGeneration!==before.executionGeneration)return false;
        const valid=validateWorldRead?.(read)===true,after=readScope();return valid&&after!==null&&read.executionGeneration===after.executionGeneration&&read.dimensionEpoch===after.dimensionEpoch;};
    const port=createWorld({binding,dimension,biomeRefs:table.entries.map(entry=>entry.key),blockStateCount,blockRules,clock,isCurrent:worldCurrent,validateRead});
    try{const network=createEntities&&entityTypes?createEntities({binding,types:entityTypes,clock,isCurrent:worldCurrent,validateRead,localEntityId}):null;return {port,network,biomeCount:table.entries.length};}
    catch(error){port.dispose();throw error;}
  }
  /** @param {Packet} packet @param {Stamp} stamp */
  function worldPacket(packet,stamp) {
    const active=world,input=chunkInput;
    if(!active||!input||!worldCurrent(active.binding))reject('worldNotBound','世界包到达时没有当前区块状态。');
    const dimension=active.snapshot().dimension,{name,params}=packet.data;
    requireStamp(stamp,'play');
    if(name==='map_chunk'){
      const column=input.column(params,dimension,biomeCount);active.replaceColumn(column,sequence);
      requireStamp(stamp,'play');onBlockColumn?.(column.x,column.z);
    }
    else if(name==='chunk_biomes')active.updateBiomes(input.biomes(params,dimension,biomeCount),sequence);
    else if(name==='update_light'){const update=input.updateLight(params,dimension);active.updateLight(update.x,update.z,update.light,sequence);}
    else if(name==='block_change'||name==='multi_block_change'){
      const changes=name==='block_change'?input.blockChange(params):input.sectionChanges(params);
      /** @type {readonly import('../../contracts/world-state.js').WorldBlockChange[]} */let changed=[];
      const applied=active.changeBlocks(changes,sequence,onChangedBlocks?rows=>{changed=rows;}:undefined);
      requireStamp(stamp,'play');
      if(applied.appliedCount)onBlockChanges?.(changes,sequence);
      if(changed.length){requireStamp(stamp,'play');onChangedBlocks?.(changed);}
    }
    else if(name==='tile_entity_data')active.updateBlockEntity(input.blockEntity(params),sequence);
    else if(name==='unload_chunk'){const update=input.unload(params);active.unloadColumn(update.x,update.z,sequence);requireStamp(stamp,'play');onBlockColumn?.(update.x,update.z);}
    else active.applyBorder(worldBorderPacketInput(name,params),sequence);
    requireStamp(stamp,'play');
  }
  /** @param {unknown} params @param {Stamp} stamp */
  function login(params,stamp) {
    if(player)reject('duplicatePlayerLogin','当前配置已经绑定玩家实体。');
    const input=readDataRecord(params,loginFields),spawnInfo=playerSpawnInput(input.worldState);
    const resolvedDimension=registry.resolveDimensionGeometry(input.worldState,stamp),scope=current(),binding=bindEntity(scope,entityRevision+1);
    const next=createPlayer({identityInput:{scope:binding,sequence,entityId:input.entityId,spawnInfo,resolvedDimension},clock,isCurrent:entityCurrent,
      onPositionInvalidation:scope=>entityCurrent(scope)&&sessionPort.correctPosition()!==null,
      onSleepingPositionInvalidation:scope=>{
        if(!entityCurrent(scope)||sleepPositionActive)return false;
        sleepPositionActive=true;
        try{return sessionPort.invalidateClientPosition()!==null;}
        finally{sleepPositionActive=false;}
      },
      onDeath:scope=>entityCurrent(scope)&&sessionPort.awaitRespawn()!==null,metadataComplex:metadataInput.complex});
    /** @type {ReturnType<typeof worldCandidate>} */let nextWorld=null;
    /** @type {Inventory|null} */let nextInventory=null;
    try {
      nextWorld=worldCandidate(scope,resolvedDimension,stamp,/** @type {number} */(input.entityId));
      nextInventory=createInventory?createMinecraftInventory(createInventory,{scope:binding,isCurrent:entityCurrent,sequenceFloor:sequence,wireSources,itemDefaults,
        registryEntries,windowFactory:createWindowInventory}):null;
      requireStamp(stamp,'play');verifyTransition(sessionPort.bindWorld(resolvedDimension.dimensionRef),binding);requireStamp(stamp,'play');
      entityRevision=binding.entityRevision;player=next;inventory=nextInventory;
      gameStatus=createGameStatusInput();experienceSequence=-1;
      if(nextWorld){world=nextWorld.port;entities=nextWorld.network;worldRevision=nextWorld.port.binding.worldRevision;biomeCount=nextWorld.biomeCount;}
    }catch(error){next.dispose();nextInventory?.dispose();nextWorld?.network?.dispose();nextWorld?.port.dispose();throw error;}
  }
  /** @param {unknown} params @param {Stamp} stamp */
  function respawn(params,stamp) {
    const previous=player;if(!previous)reject('playerNotBound','重生前没有当前玩家实体。');
    const input=readDataRecord(params,['worldState','copyMetadata']),spawnInfo=playerSpawnInput(input.worldState);
    const resolvedDimension=registry.resolveDimensionGeometry(input.worldState,stamp),before=previous.snapshot(),scope=current();
    const binding=bindEntity({...scope,dimensionEpoch:scope.dimensionEpoch+1},entityRevision+1);
    const next=previous.respawn({scope:binding,sequence,spawnInfo,resolvedDimension,copyFlags:input.copyMetadata});
    /** @type {ReturnType<typeof worldCandidate>} */let nextWorld=null;
    /** @type {Inventory|null} */let nextInventory=null;
    const oldInventory=inventory,oldWorld=world,oldEntities=entities;
    let published=false;
    try {
      nextWorld=worldCandidate({...scope,dimensionEpoch:binding.dimensionEpoch},resolvedDimension,stamp,before.identity.entityId);
      nextInventory=createInventory?createMinecraftInventory(createInventory,{scope:binding,isCurrent:entityCurrent,sequenceFloor:sequence,wireSources,itemDefaults,
        registryEntries,windowFactory:createWindowInventory}):null;
      requireStamp(stamp,'play');
      const reason=before.identity.spawnInfo.dimensionRef===resolvedDimension.dimensionRef?'respawn':'dimensionChange';
      if(reason==='dimensionChange')dimensionTransition=Object.freeze({before,destination:resolvedDimension.dimensionRef,sequence});
      try{verifyTransition(sessionPort.rebuildWorld(resolvedDimension.dimensionRef,reason),binding);}
      finally{dimensionTransition=null;}
      requireStamp(stamp,'play');
      entityRevision=binding.entityRevision;player=next;inventory=nextInventory;
      gameStatus=createGameStatusInput();experienceSequence=-1;
      entities=nextWorld?.network??null;world=nextWorld?.port??null;biomeCount=nextWorld?.biomeCount??0;vehicleCorrection=null;
      if(nextWorld)worldRevision=nextWorld.port.binding.worldRevision;
      published=true;
      next.activateCopiedMetadata();
      previous.dispose();oldInventory?.dispose();oldEntities?.dispose();oldWorld?.dispose();
    }catch(error) {
      if(published){
        player=null;inventory=null;entities=null;world=null;biomeCount=0;entityRevision++;worldRevision++;
      }
      /** @type {unknown[]} */const failures=[];
      for(const resource of [next,nextInventory,nextWorld?.network,nextWorld?.port,...(published?[previous,oldInventory,oldEntities,oldWorld]:[])]){
        try{resource?.dispose();}catch(cause){failures.push(cause);}
      }
      if(failures.length)throw new AggregateError([error,...failures],'玩家重建失败及资源回收不完整。');
      throw error;
    }
  }
  /** @param {Packet} packet @param {Stamp} stamp */
  function metadata(packet,stamp) {
    const active=player;
    if(active)wireSources?.admit(packet,stamp,active.binding,sequence);
    const input=metadataInput.decode(packet.data.params,active?{scope:active.binding,isCurrent:entityCurrent,sequence}:undefined);
    if(!active||input.entityId!==active.snapshot().identity.entityId){
      if(entities){
        entities.apply(entityNetworkPacketInput('entity_metadata',input,sequence));
        if(typeof input.entityId==='number')onEntityMetadata?.(input.entityId);
      }
      return;
    }
    const values=input.metadata;
    for(let ordinal=0;ordinal<values.length;ordinal++) {
      requireStamp(stamp,'play');if(player!==active||!entityCurrent(active.binding))reject('stalePlayerMetadata','metadata的玩家实体范围已失效。');
      const value=readDataRecord(values[ordinal],['key','type','value']);
      if(typeof value.key!=='number'||!Number.isInteger(value.key)||value.key<0||value.key>=playerMetadataTypes.length)reject('invalidPlayerMetadataIndex','自身玩家metadata索引超出21项布局。');
      if(value.type!==playerMetadataTypes[value.key])reject('mismatchedPlayerMetadata','自身玩家metadata的serializer不匹配。');
      active.applyMetadataEntry({sequence,entryOrdinal:ordinal,...value});
      if(value.key===8)onEatingChange?.();
    }
  }
  /** @param {Packet} packet @param {import('../../contracts/connection.js').ConnectionTerminalInputScope} source */
  function reduceTerminal(packet,source) {
    const scope=readDataRecord(source,['sessionRef','sessionEpoch','configurationEpoch','state','isCurrent']);
    const terminal=packet.state==='play'?packet.data.name==='kick_disconnect':['login','configuration'].includes(packet.state)&&packet.data.name==='disconnect';
    if(packet.direction!=='toClient'||!terminal||scope.state!==packet.state||typeof scope.isCurrent!=='function')reject('invalidTerminalInput','终止输入与原协议阶段不匹配。');
    const guard=/** @type {()=>unknown} */(scope.isCurrent);
    const check=()=>{
      if(disposed||scope.sessionRef!==context.sessionRef||scope.sessionEpoch!==sessionEpoch||scope.configurationEpoch!==configurationEpoch)reject('staleTerminalInput','终止输入不属于原连接及配置。');
      if(!accepted(guard())||disposed||scope.configurationEpoch!==configurationEpoch)reject('staleTerminalInput','原连接的终止接收资格已失效。');
    };
    check();if(disconnectInput!==null)reject('duplicateDisconnectInput','原连接已经保存终止输入。');
    const input=readDataRecord(packet.data.params,['reason']);
    if(packet.state==='login'&&typeof input.reason!=='string')reject('invalidDisconnectInput','登录断开理由需要原文本。');
    const reason=packet.state==='login'?/** @type {string} */(input.reason):snapshotNbtData(input.reason,{rootTypes:nbtRoots}).value;
    check();if(sequence===Number.MAX_SAFE_INTEGER)reject('receiveSequenceExhausted','连接接收线序已耗尽。');
    sequence++;disconnectInput=Object.freeze({state:packet.state,reason});chat.dispose();
  }
  /** @param {{configurationEpoch:number,initial:boolean}} event */
  function beginConfiguration(event) {
    const scope=current(),input=readDataRecord(event,['configurationEpoch','initial']);
    if(input.configurationEpoch!==configurationEpoch+1||input.initial!==(configurationEpoch===0)||scope.configurationEpoch!==input.configurationEpoch)reject('invalidDomainConfiguration','领域配置代次与连接转换不一致。');
    registry.beginConfiguration(event);dropStatistics.beginConfiguration(event.configurationEpoch);chat.beginConfiguration(event.configurationEpoch);
    messages.clear();screen.clear();playerModes.clear();tags.beginConfiguration(event);recipes?.beginConfiguration(event);configurationEpoch=event.configurationEpoch;rules=null;viewerBiomes=null;
    if(player){player.dispose();player=null;entityRevision++;}
    inventory?.dispose();inventory=null;
    entities?.dispose();entities=null;world?.dispose();world=null;biomeCount=0;worldRevision++;vehicleCorrection=null;
    disconnectInput=null;return /** @type {true} */(true);
  }
  /** @param {Packet} packet @param {Stamp} stamp */
  function reduce(packet,stamp) {
    if(packet.direction!=='toClient')reject('invalidDomainDirection','连接领域只接收客户端方向的具名包。');
    const terminal=packet.state==='play'?packet.data.name==='kick_disconnect':['login','configuration'].includes(packet.state)&&packet.data.name==='disconnect';
    if(terminal)reject('terminalInputPortRequired','终止输入必须通过连接专属的只读接收资格。');
    requireStamp(stamp,packet.state);
    if(sequence===Number.MAX_SAFE_INTEGER)reject('receiveSequenceExhausted','连接接收线序已耗尽。');
    sequence++;
    const {name,params}=packet.data;
    if(packet.state==='login'&&name==='success'){
      chat.receive(packet,stamp);
      if(loginPlayer===null&&typeof params.uuid==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(params.uuid))
        loginPlayer=params.uuid.toLowerCase();
    }
    else if(packet.state==='configuration') {
      if(name==='registry_data')registry.acceptRegistry(params,stamp);
      else if(name==='tags')tags.acceptPacket(params,stamp);
      else if(name==='finish_configuration'){
        const snapshot=registry.finishConfiguration(stamp);
        tags.finishConfiguration(snapshot,stamp);
        rules=createRegistryRules(snapshot,minecraftBuiltInRegistryCatalog,itemDefaults);
        viewerBiomes=projectGameViewBiomes(rules);
      }
    }else if(packet.state==='play') {
      if(name==='statistics')dropStatistics.receive(packet,stamp);
      if(screenPackets.has(name))screen.receive(packet,stamp,sequence);
      if(name==='tags')tags.acceptPacket(params,stamp);
      else if(messagePacketNames.includes(name)){
        const visible=messages.receive(packet,stamp,sequence);
        if(name==='player_chat'||name==='hide_message'){
          const publicChat=visible&&rules?.entriesByRegistry('minecraft:chat_type')?.[params.type?.chatType]==='minecraft:chat';
          chat.receive(packet,stamp,publicChat);
        }
      }
      else if(name==='declare_recipes'&&recipes) {
        if(!player||!inventory)reject('inventoryNotBound','配方声明到达时没有当前实体库存。');
        recipes.accept(packet,stamp,{scope:player.binding,isCurrent:entityCurrent,sequence});
      }
      else if(createEntities&&(name==='player_info'||name==='player_remove'))updatePlayerModes(name,params);
      else if(name==='login'){login(params,stamp);chat.receive(packet,stamp);}
      else if(name==='respawn')respawn(params,stamp);
      else if(name==='vehicle_move'){
        // 包内没有实体编号，只能使用收到它时仍连续的驾驶资格，不能回填客户端插值位置。
        const driver=readDriver(),ride=readPassenger()?.ride;
        if(ride){
          const receipt=requireProtocolPacketReceipt(packet,stamp);
          const {x,y,z,yaw,pitch}=readDataRecord(params,['x','y','z','yaw','pitch']);
          if(typeof x!=='number'||typeof y!=='number'||typeof z!=='number'||typeof yaw!=='number'||typeof pitch!=='number'||
            ![x,y,z,yaw,pitch].every(Number.isFinite)||Math.fround(yaw)!==yaw||Math.fround(pitch)!==pitch)
            reject('invalidVehicleCorrection','载具校正需要有效坐标和单精度角度。');
          // 校正由当时的驾驶资格接收，坐标则属于本次乘坐。换速或同船换座不能恢复旧船位。
          if(receipt.sequence!==sequence||sequence<=ride.sequence||driver&&(sequence<=driver.sequence||
            driver.entityId!==ride.entityId||driver.incarnation!==ride.incarnation)||receipt.configurationEpoch!==configurationEpoch||
            receipt.incomingState!=='play'||readDriver()!==driver||readPassenger()?.ride!==ride)reject('staleVehicleCorrection','载具校正的驾驶资格已失效。');
          vehicleCorrection=driver?Object.freeze({ride,sequence,x,y,z,yaw,pitch}):Object.freeze({ride,sequence,unresolved:true});
        }
      }
      else if(name==='set_cooldown'&&onItemCooldown){
        const {itemID,cooldownTicks}=readDataRecord(params,['itemID','cooldownTicks']);
        if(typeof itemID==='number'&&Number.isSafeInteger(itemID)&&typeof cooldownTicks==='number'&&
          Number.isSafeInteger(cooldownTicks)&&cooldownTicks>=0)onItemCooldown(itemID,cooldownTicks);
      }
      else if(name==='acknowledge_player_digging'&&onBlockAck){
        const {sequenceId}=readDataRecord(params,['sequenceId']);if(typeof sequenceId==='number'&&Number.isInteger(sequenceId)&&sequenceId>=0)onBlockAck(sequenceId);
      }else if(name==='block_action'&&onBlockEvent){
        const event=readDataRecord(params,['location','blockId','byte1','byte2']),position=readDataRecord(event.location,['x','y','z']);
        if([position.x,position.y,position.z,event.blockId,event.byte1,event.byte2].every(Number.isSafeInteger)){
          onBlockEvent(/** @type {import('../../contracts/kernel.js').Position} */(position),/** @type {number} */(event.blockId),
            /** @type {number} */(event.byte1),/** @type {number} */(event.byte2));
        }
      }
      else if(chunkInput&&['map_chunk','chunk_biomes','update_light','block_change','multi_block_change','tile_entity_data','unload_chunk','initialize_world_border','world_border_center','world_border_lerp_size','world_border_size','world_border_warning_delay','world_border_warning_reach'].includes(name))worldPacket(packet,stamp);
      else if(name==='entity_metadata')metadata(packet,stamp);
      else if(name==='collect'&&player&&onPickup){
        const {collectedEntityId,collectorEntityId,pickupItemCount}=readDataRecord(params,
          ['collectedEntityId','collectorEntityId','pickupItemCount']);
        if(collectorEntityId===player.snapshot().identity.entityId&&typeof collectedEntityId==='number'&&
           Number.isInteger(collectedEntityId)&&typeof pickupItemCount==='number'&&Number.isInteger(pickupItemCount))
          onPickup(Object.freeze({sequence,entityId:collectedEntityId,count:pickupItemCount}));
      }
      else if(name==='damage_event'&&player&&onDamage){
        const event=damageEventInput(params,registryEntries.entriesByRegistry('minecraft:damage_type'),sequence);
        if(event)onDamage(event);
      }
      else if(name==='entity_status'&&player&&(onItemUseEvent||onEntityStatus)){
        const {entityId,entityStatus}=readDataRecord(params,['entityId','entityStatus']);
        if(entityId===player.snapshot().identity.entityId&&entityStatus===9)onItemUseEvent?.(sequence);
        else if(typeof entityId==='number'&&Number.isSafeInteger(entityId)&&(entityStatus===3||entityStatus===6||entityStatus===7||entityStatus===18||entityStatus===35))
          onEntityStatus?.(entityId,entityStatus,sequence);
      }
      else if(name==='entity_effect'||name==='remove_entity_effect'){
        const input=readDataRecord(params,name==='entity_effect'?['entityId','effectId','amplifier','duration','flags']:['entityId','effectId']);
        const registered=minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:mob_effect');
        const effect=typeof input.effectId==='number'&&Number.isInteger(input.effectId)?registered?.[input.effectId]:undefined;
        if(!effect)reject('unknownPlayerEffect','状态效果不属于当前版本注册目录。');
        if(player&&input.entityId===player.snapshot().identity.entityId){
          if(name==='entity_effect')player.applyEffect({sequence,effect,amplifier:input.amplifier,durationTicks:input.duration,flags:input.flags});
          else player.removeEffect({sequence,effect});
          onItemUseEvent?.();
        }
      }
      else if(createWindowInventory&&name==='trade_list'&&onMerchantOffers){
        if(!inventory||!itemDefaults)reject('inventoryNotBound','当前没有玩家库存状态。');
        onMerchantOffers(readMerchantOffers(params,itemDefaults),sequence);
      }
      else if(createWindowInventory&&['open_window','open_horse_window','craft_progress_bar','close_window'].includes(name)){
        if(!inventory)reject('inventoryNotBound','窗口事件到达时没有当前实体库存。');
        const event=windowPacketInput(packet,stamp,sequence,{itemDefaults,registryEntries});
        if(event.kind==='open'){
          inventory.windowPort.open(event.input);
          screen.opened(inventory.windowPort.snapshot()?.window??null);
        }
        else if(event.kind==='close')inventory.windowPort.close(event.input);
        else inventory.windowPort.applyProperty(event.input);
        onInventoryChange?.();
      }
      else if(createInventory&&['window_items','set_slot','held_item_slot'].includes(name)) {
        if(!inventory)reject('inventoryNotBound','玩家窗口数据到达时没有当前实体库存。');
        if(name==='window_items'||name==='set_slot')wireSources?.admit(packet,stamp,inventory.snapshot().scope,sequence);
        if(name==='window_items')inventory.applyWindowItems({sequence,...readDataRecord(params,['windowId','stateId','items','carriedItem'])});
        else if(name==='set_slot'){
          const input=readDataRecord(params,['windowId','stateId','slot','item']);
          const rawWindowId=input.windowId;
          // 兼容未归一的库存哨兵；真实包体入口已转换为signed byte。
          const windowId=rawWindowId===254?-2:rawWindowId===255?-1:rawWindowId;
          inventory.applySetSlot({sequence,...input,windowId});
        }
        else inventory.applyHeldItemSlot({sequence,...readDataRecord(params,['slot'])});
        onInventoryChange?.();
      }
      else if(name==='entity_velocity'&&player&&readDataRecord(params,['entityId','velocity']).entityId===player.snapshot().identity.entityId){
        const input=entityNetworkPacketInput(name,params,sequence),speed=readDataRecord(input.velocity,['x','y','z']);
        const axis=/** @param {unknown} value */value=>{if(typeof value!=='number'||!Number.isInteger(value)||value< -32768||value>32767)reject('invalidEntityVelocity','网络速度需要signed16向量。');return value/8000;};
        player.applyVelocity({sequence,velocity:{x:axis(speed.x),y:axis(speed.y),z:axis(speed.z)}});
      }
      else if(createEntities&&entityNetworkPacketNames.includes(name)&&name!=='entity_update_attributes'){
        if(!entities)reject('entitiesNotBound','实体包到达时尚未绑定当前世界来源。');
        const input=entityNetworkPacketInput(name,params,sequence);
        entities.apply(input);
        if(name==='spawn_entity'&&typeof input.entityId==='number')onSpawn?.(input.entityId,sequence);
        if(input.kind==='remove'&&Array.isArray(input.entityIds))onRemoved?.(input.entityIds,sequence);
        if(name==='set_passengers'||name==='entity_destroy'||name==='spawn_entity')onPassengerChange?.();
      }
      else if(name==='game_state_change'){
        const mode=playerModeInput(params,sequence);
        if(mode){
          if(!player)reject('playerNotBound','模式事件到达时尚未绑定当前玩家实体。');
          player.applyModeEvent(mode);onEatingChange?.();
        }else if(player)gameStatus.applyWeather(params);
      }
      else if(name==='update_time'||name==='experience'){
        if(!player)reject('playerNotBound','时间或经验到达时尚未绑定当前玩家实体。');
        if(name==='update_time'){gameStatus.applyTime(params);timeSequence=sequence;}
        else{
          gameStatus.applyExperience(params);experienceSequence=sequence;onPickup?.();
        }
      }
      else if(player) {
        if(name==='update_health'){const input=readDataRecord(params,['health','food','foodSaturation']);player.applyHealth({sequence,health:input.health,food:input.food,saturation:input.foodSaturation});onEatingChange?.();}
        else if(name==='abilities'){const input=readDataRecord(params,['flags','flyingSpeed','walkingSpeed']);player.applyAbilities({sequence,...input});}
        else if(name==='entity_update_attributes'){const input=readDataRecord(params,['entityId','properties']);if(input.entityId===player.snapshot().identity.entityId)player.applyAttributes({sequence,properties:input.properties});else entities?.apply(entityNetworkPacketInput(name,params,sequence));}
        else if(name==='position'){
          applyingCorrection=playerPositionInput(params,sequence);
          try{return player.applyPosition(applyingCorrection);}
          finally{applyingCorrection=null;}
        }
      }else if(['update_health','abilities','position'].includes(name))reject('playerNotBound','玩家包到达时尚未绑定当前实体。');
    }
    requireStamp(stamp,packet.state);
  }
  function fluidEnvironment(){current();if(!world||!createFluidEnvironment||!blockMotion)reject('fluidEnvironmentNotBound','当前没有流体环境来源。');return createFluidEnvironment({world:world.readPort,physics:blockMotion,clock});}
  function synchronization() {
    const scope=readScope();if(!scope||!player||!entityCurrent(player.binding))return null;
    const state=player.snapshot(),position=state.position.position;
    const worldCovered=world!==null&&worldCurrent(world.binding)&&position.x!==null&&position.y!==null&&position.z!==null
      &&world.readPort.hasColumn(Math.floor(position.x/16),Math.floor(position.z/16));
    const tagState=tags.inspect();
    return Object.freeze({configurationEpoch,sessionEpoch,dimensionEpoch:scope.dimensionEpoch,executionGeneration:scope.executionGeneration,
      dimensionRef:state.identity.spawnInfo.dimensionRef,synchronized:Object.freeze({rules:rules?.coverage.complete===true&&tagState.finalized&&tagState.received&&!tagState.failed&&recipes?.snapshot().complete===true,world:worldCovered,player:state.coverage.player&&scope.state!=='waitingRespawn',position:state.coverage.position,inventory:inventory!==null&&inventory.snapshot().complete})});
  }
  /** @param {number} deadlineMonoMs */
  function close(deadlineMonoMs) {
    if(!Number.isFinite(deadlineMonoMs)||deadlineMonoMs<0)throw new TypeError('领域关闭需要有效绝对期限。');
    vehicleCorrection=null;
    if(!disposed){disposed=true;loginPlayer=null;dropStatistics.dispose();chat.dispose();messages.clear();screen.clear();playerModes.clear();rules=null;viewerBiomes=null;previousScopeInput=null;previousScope=null;recipes?.dispose();player?.dispose();player=null;inventory?.dispose();inventory=null;entities?.dispose();entities=null;world?.dispose();world=null;tags.dispose();registry.dispose();wireSources?.dispose();}return /** @type {true} */(true);
  }
  function readPassenger(){
    if(!player||!entityCurrent(player.binding)||!entities?.clientPort||!worldCurrent(entities.binding))return null;
    return entities.clientPort.passenger();
  }
  function readBoatControl(){
    if(!player||!entityCurrent(player.binding)||!entities?.clientPort||!worldCurrent(entities.binding)||player.snapshot().deathObserved)return null;
    return entities.clientPort.boatControl();
  }
  function readHorseControl(){
    if(!player||!entityCurrent(player.binding)||!entities?.clientPort||!worldCurrent(entities.binding)||player.snapshot().deathObserved)return null;
    return entities.clientPort.horseControl();
  }
  function readDriver(){return readBoatControl()??readHorseControl();}
  /** 一帧内的每次实际写入只在乘客、校正、实体和世界均未变化时共用碰撞复核。
   * @param {import('../../contracts/kernel.js').WorldReadContext} action
   * @param {import('../../contracts/entity-client.js').Ride} control
   * @param {import('../../contracts/entity-client.js').VehicleCorrection|null} correction
   * @param {number} clientRevision @param {number} worldRevision @param {number} stateRevision */
  function vehicleFrameCurrent(action,control,correction,clientRevision,worldRevision,stateRevision){
    current();
    if(!world||!entities?.clientPort||entities.binding.worldRevision!==worldRevision||
      !entities.clientPort.isRevisionCurrent(clientRevision))return false;
    const view=world.readPort.readDimension(action);
    return !!view.value&&view.stateRevision===stateRevision&&view.epoch===action.epoch&&
      view.dimensionEpoch===action.dimensionEpoch&&readDriver()===control&&
      readVehicleCorrection()===correction&&
      entities.clientPort.isRevisionCurrent(clientRevision);
  }
  function readVehicleCorrection(){
    return vehicleCorrection&&readDriver()&&vehicleCorrection.ride===readPassenger()?.ride?vehicleCorrection:null;
  }
  function inspect(){
    const actor=player&&entityCurrent(player.binding)?player.snapshot():null;
    const items=actor&&inventory?inventory.snapshot():null;
    // 死亡到重建之间仍接收原实体的包，已失效的外部窗口及其背包映射不能作为当前窗口发布。
    return Object.freeze({disposed,configurationEpoch,sequence,entityRevision,entities:entities&&worldCurrent(entities.binding)?entities.snapshot():null,
      world:world&&worldCurrent(world.binding)?world.snapshot():null,registry:registry.inspect(),rules:rules?.coverage??null,tags:tags.inspect(),player:actor,
      inventory:actor?.deathObserved&&items?.externalWindowId!=null?null:items,
      window:inventory&&actor&&!actor.deathObserved?inventory.windowPort.snapshot():null,
      gameStatus:actor?gameStatus.snapshot():null,
      recipes:connectionCurrent()?recipes?.snapshot()??null:null,disconnectInput});
  }
  function captureView() {
    const scope=readScope(),activePlayer=player,activeWorld=world;
    if(scope?.state!=='ready'||!activePlayer||!activeWorld||!inventory||!entityCurrent(activePlayer.binding)||!worldCurrent(activeWorld.binding))return null;
    return captureGameView({player:activePlayer.snapshot(),world:activeWorld,inventory:inventory.snapshot(),entities:entities?.snapshot()??null,biomePalette:viewerBiomes,readItemName,
      isCurrent:()=>readScope()?.state==='ready'&&player===activePlayer&&world===activeWorld&&entityCurrent(activePlayer.binding)&&worldCurrent(activeWorld.binding)});
  }
  return Object.freeze({beginConfiguration,reduce,reduceTerminal,synchronization,close,inspect,
    readScreen:/** @param {import('../../contracts/player-content.js').ScreenRequest} request @param {string} username */
      (request,username)=>{current();return screen.read(request,username,inventory?.windowPort.snapshot()?.window??null);},
    readMessages:/** @param {import('../../contracts/player-content.js').ChatRequest} request */request=>{
      current();return messages.read(request);
    },
    applyingSleepPosition:()=>sleepPositionActive,
    applyingPositionCorrection:()=>applyingCorrection,
    applyingDimensionChange:()=>dimensionTransition,
    readRestTime:()=>{current();return gameStatus.snapshot();},
    readWorldAge:()=>{current();const age=gameStatus.worldAge();return age===null?null:{age,sequence:timeSequence};},
    readExperience:()=>{current();return {value:gameStatus.snapshot().experience,sequence:experienceSequence};},
    lastSpawnSetSequence:()=>{current();return messages.lastSpawnSetSequence();},
    reserveDropStatistics:dropStatistics.reserve,
    chatPort:chat.port,
    viewerPort:Object.freeze({capture:captureView}),
    recipePort:Object.freeze({snapshot:()=>{current();if(!recipes)reject('recipesNotBound','当前没有配方来源。');return recipes.snapshot();}}),
    worldPort:Object.freeze({receiveSequence:()=>{current();return sequence;},tickBorder:()=>{current();if(!world)reject('worldNotBound','当前没有区块世界状态。');return world.tickBorder();},readBorder:/** @param {import('../../contracts/kernel.js').WorldReadContext} action */action=>{current();if(!world)reject('worldNotBound','当前没有区块世界状态。');return world.readPort.readBorder(action);},readDimension:/** @param {import('../../contracts/kernel.js').WorldReadContext} action */action=>{current();if(!world)reject('worldNotBound','当前没有区块世界状态。');return world.readPort.readDimension(action);},
      blockColumnRevision:/** @param {number} x @param {number} z @param {import('../../contracts/kernel.js').WorldReadContext} action @param {boolean} [light] */
        (x,z,action,light=false)=>{current();return world?.readPort.readDimension(action).value?world.readPort.blockColumnRevision(x,z,light):null;},
      hasColumn:/** @param {number} x @param {number} z @param {import('../../contracts/kernel.js').WorldReadContext} action */(x,z,action)=>{current();if(!world)reject('worldNotBound','当前没有区块世界状态。');return world.readPort.readDimension(action).value!==null?world.readPort.hasColumn(x,z):null;},
      readDimensionProperties:/** @param {import('../../contracts/kernel.js').WorldReadContext} action */action=>{
        current();
        if(!world)reject('worldNotBound','当前没有区块世界状态。');
        const dim=world.readPort.readDimension(action);
        if(!dim.value)return Object.freeze({...dim,value:null});
        const entry=/** @type {Record<string,unknown>|null} */(rules?rules.read('minecraft:dimension_type',dim.value.dimensionTypeRef):null);
        const value=entry&&typeof entry.ultrawarm==='boolean'?Object.freeze({
          ultrawarm:entry.ultrawarm,
          bedWorks:typeof entry.bed_works==='boolean'?entry.bed_works:null,
          respawnAnchorWorks:typeof entry.respawn_anchor_works==='boolean'?entry.respawn_anchor_works:null
        }):null;
        return Object.freeze({...dim,value,reason:value?null:/** @type {import('../../contracts/kernel.js').ObservationReason} */('uninitialized')});
      },
      readBlock:/** @param {import('../../contracts/kernel.js').Position} position @param {import('../../contracts/kernel.js').WorldReadContext} action */(position,action)=>{current();if(!world)reject('worldNotBound','当前没有区块世界状态。');return world.readPort.readBlock(position,action);},
      readTag:/** @param {import('../../contracts/server-tags.js').TagQuery} query @param {import('../../contracts/kernel.js').WorldReadContext} action */(query,action)=>tags.read(query,action),
      readFluid:/** @param {import('../../contracts/kernel.js').Position} position @param {import('../../contracts/kernel.js').WorldReadContext} action */(position,action)=>fluidEnvironment().query(position,action),
      readFluidHeight:/** @param {import('../../contracts/kernel.js').Position} position @param {import('../../contracts/kernel.js').WorldReadContext} action */(position,action)=>fluidEnvironment().queryHeight(position,action),
      readFluidContact:/** @param {import('../../contracts/block-motion.js').FluidContactInput} input @param {import('../../contracts/kernel.js').WorldReadContext} action */(input,action)=>fluidEnvironment().queryContact(input,action)}),
    entityPort:Object.freeze({passenger:readPassenger,boatControl:readBoatControl,horseControl:readHorseControl,
      vehicleCorrection:readVehicleCorrection,vehicleFrameCurrent,
      ownedByPlayer:/** @param {unknown} owner */owner=>{
        current();
        return loginPlayer!==null&&!!player&&typeof owner==='string'&&owner.toLowerCase()===loginPlayer;
      },riding:()=>{
      const state=readPassenger();
      return state?state.ride!==null:null;
    },readPlayerMode:/** @param {string} uuid */uuid=>{current();return playerModes.get(uuid)??null;},
      readSnapshot:/** @param {import('../../contracts/kernel.js').WorldReadContext} action */action=>{current();if(!entities)reject('entitiesNotBound','当前没有实体网络来源。');return entities.readSnapshot(action);},
      readClientSnapshot:/** @param {import('../../contracts/kernel.js').WorldReadContext} action */action=>{current();if(!entities?.clientPort)reject('entityClientNotBound','当前没有客户端实体来源。');return entities.clientPort.readSnapshot(action);},
      tickClient:/** @param {import('../../contracts/kernel.js').WorldReadContext} read */read=>{
        current();if(!entities?.clientPort||!world)reject('entityClientNotBound','当前没有客户端实体来源。');
        if(world.readPort.readDimension(read).value===null||validateClientTick&&validateClientTick(read)!==true)reject('staleEntityTick','实体节拍读取资格已失效。');
        return entities.clientPort.tick();
      },
      readCollisions:/** @param {import('../../contracts/block-rules.js').CollisionBox} bounds @param {import('../../contracts/kernel.js').WorldReadContext} action */(bounds,action)=>{
        current();if(!world||!entities?.clientPort||!player||!createEntityCollisions)reject('entityClientNotBound','当前没有客户端实体碰撞来源。');
        return createEntityCollisions({binding:world.binding,world:world.readPort,entities:entities.clientPort,localEntityId:player.snapshot().identity.entityId,clock}).query(bounds,action);}}),
    inventoryPort:Object.freeze({
      repairWithXpEffects:/** @param {string} id */id=>{
        current();
        const entry=/** @type {{slots?:string[],effects?:Record<string,unknown>}|null} */(rules?.read('minecraft:enchantment',id)??null);
        if(!entry?.effects)return undefined;
        const repair=entry.effects['minecraft:repair_with_xp'];
        return repair===undefined?null:entry.slots?.includes('any')?repair:undefined;
      },
      itemDamageEffects:/** @param {string} id */id=>{
        current();
        const entry=/** @type {{effects?:Record<string,unknown>}|null} */(rules?.read('minecraft:enchantment',id)??null);
        return entry?.effects?.['minecraft:item_damage']??null;
      },
      preventsArmorChange:/** @param {string} id */id=>{current();
      const enchanted=/** @type {{effects?:Record<string,unknown>}|null} */(rules?.read('minecraft:enchantment',id)??null);
      return enchanted?.effects?Object.hasOwn(enchanted.effects,'minecraft:prevent_armor_change'):null;},get selection(){current();if(!inventory)reject('inventoryNotBound','当前没有玩家快捷栏。');return inventory.selection;},scope:()=>{current();if(!player||!inventory)reject('inventoryNotBound','当前没有玩家库存来源范围。');return player.binding;},snapshot:()=>{current();if(!inventory)reject('inventoryNotBound','当前没有玩家库存状态。');return inventory.snapshot();},
      window:()=>{current();if(!inventory)reject('inventoryNotBound','当前没有玩家库存状态。');return inventory.windowPort.snapshot();},
      closeWindow:/** @param {string} reference */reference=>{current();if(!inventory)reject('inventoryNotBound','当前没有玩家库存状态。');return inventory.windowPort.closeLocal(reference);},
      equipment:()=>{current();if(!inventory)reject('inventoryNotBound','当前没有玩家库存状态。');return inventory.equipment();}}),
    playerPort:Object.freeze({snapshot:()=>{current();if(!player)reject('playerNotBound','当前没有玩家实体。');return player.snapshot();},
      tickEffects:()=>{current();if(!player)reject('playerNotBound','当前没有玩家实体。');return player.tickEffects();},
      physicalPort:Object.freeze({update:/** @param {unknown} input */input=>{current();if(!player)reject('playerNotBound','当前没有玩家实体。');return player.physicalPort.update(input);},
        prepareBody:()=>{current();if(!player)reject('playerNotBound','当前没有玩家实体。');return player.physicalPort.prepareBody();},
        setPose:/** @param {number} pose */pose=>{current();if(!player)reject('playerNotBound','当前没有玩家实体。');return player.physicalPort.setPose(pose);},
        readMovementSpeed:/** @param {boolean} sprinting */sprinting=>{current();if(!player)reject('playerNotBound','当前没有玩家实体。');return player.physicalPort.readMovementSpeed(sprinting);}})})});
}
