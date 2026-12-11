import { createPlayerIdentity } from './playerIdentity.js';
import { createPlayerAttributes } from './playerAttributes.js';
import { createPlayerVitals } from './playerVitals.js';
import { createPlayerAbilities } from './playerAbilities.js';
import { createPlayerPosition } from './playerPosition.js';
import { createPlayerBody } from './playerBody.js';
import { createPlayerMetadataStore } from './playerMetadataStore.js';
import { playerMetadataFlags } from './playerMetadataFlags.js';
import { createPlayerEffects } from './playerEffects.js';
import { playerStateRecord, playerStateSequence, playerFloat32, playerGamemode, playerInteger, rejectPlayerState } from './playerStateData.js';

/** @typedef {import('../contracts/player-identity.js').PlayerEntityScope} Scope */
/** @typedef {import('../contracts/player-entity.js').PlayerEntityPorts} Ports */
/** @typedef {ReturnType<typeof createPlayerIdentity>} Identity */
/** @typedef {ReturnType<typeof createPlayerAttributes>} Attributes */
/** @typedef {ReturnType<typeof createPlayerVitals>} Vitals */
/** @typedef {ReturnType<typeof createPlayerAbilities>} Abilities */

/** @param {unknown} result @param {string} code @param {string} message */
function synchronous(result,code,message) {
  if(result===true)return;
  if(result&&(typeof result==='object'||typeof result==='function')&&typeof /** @type {any} */(result).then==='function')void Promise.resolve(result).catch(()=>{});
  rejectPlayerState(code,message);
}
/** @param {Identity} identity @param {Attributes} attributes @param {Vitals} vitals @param {Abilities} abilities @param {Ports} ports @param {{yaw:number,pitch:number}} initialRotation @param {Readonly<{scope:Scope,entries:readonly import('../contracts/player-metadata.js').PlayerMetadataEntry[]}>} [metadataCopy] @param {boolean} [resetMetadataHealth] @returns {import('../contracts/player-entity.js').PlayerEntityPort} */
function entity(identity,attributes,vitals,abilities,ports,initialRotation,metadataCopy,resetMetadataHealth=false) {
  const binding=identity.snapshot().scope;
  let disposed=false,busy=false,deathObserved=false,metadataFailed=false;
  let lastSequence=identity.snapshot().source.sequence,lastKind='identity';
  /** @type {import('../contracts/player-state.js').ServerModeEventInput|null} */let lastModeEvent=null;
  const metadata=createPlayerMetadataStore({scope:binding,isCurrent:available,maxHealth:attributes.read('generic.max_health').value,sequenceFloor:identity.snapshot().source.sequence,complex:ports.metadataComplex,copyFrom:metadataCopy,resetHealth:resetMetadataHealth});
  const effects=createPlayerEffects({scope:binding,isCurrent:available,sequenceFloor:identity.snapshot().source.sequence});
  const copiedFlagKeys=Object.freeze(metadataCopy?.entries.filter(entry=>entry.key===0||entry.key===8).map(entry=>entry.key)??[]);
  /** @type {'pending'|'complete'|'failed'} */let copyActivation=copiedFlagKeys.length?'pending':'complete';
  const positions=createPlayerPosition({scope:binding,clock:ports.clock,isCurrent:available,
    onInvalidate:()=>{current();const result=ports.onPositionInvalidation(binding);current();return result;},
    onSleepingInvalidation:()=>{current();const callback=ports.onSleepingPositionInvalidation??ports.onPositionInvalidation;const result=callback(binding);current();return result;},initialRotation});
  const body=createPlayerBody({scope:binding,isCurrent:available,readScale:()=>attributes.read('generic.scale').value,
    readPosition:()=>positions.snapshot().position,sequenceFloor:identity.snapshot().source.sequence});
  /** @param {Scope} [scope] */
  function available(scope=binding) {
    if(disposed)return false;
    const accepted=/** @type {unknown} */(ports.isCurrent(scope));
    if(accepted&&(typeof accepted==='object'||typeof accepted==='function')&&typeof /** @type {any} */(accepted).then==='function'){void Promise.resolve(accepted).catch(()=>{});return false;}
    return accepted===true&&!disposed;
  }
  function current(){if(!available())rejectPlayerState('stalePlayerEntity','当前玩家实体范围已失效。');}
  function reportDeath() {
    if(!(vitals.snapshot().client.health<=0)||deathObserved)return;
    deathObserved=true;
    synchronous(ports.onDeath(binding),'playerDeathTransitionFailed','死亡输入未同步撤销当前游戏资格。');current();
  }
  function snapshot() {
    current();
    const health=vitals.snapshot(),capabilities=abilities.snapshot(),position=positions.snapshot();
    const healthInput=health.lastHealthInput!==null,abilitiesInput=capabilities.lastAbilitiesInput!==null;
    const usableHealth=healthInput&&Number.isFinite(health.client.health)&&health.client.health>0
      &&Number.isInteger(health.client.food)&&health.client.food>=0&&health.client.food<=20
      &&Number.isFinite(health.client.saturation)&&health.client.saturation>=0;
    const usableAbilities=abilitiesInput&&Number.isFinite(capabilities.client.flyingSpeed)&&capabilities.client.flyingSpeed>=0
      &&Number.isFinite(capabilities.client.walkingSpeed)&&capabilities.client.walkingSpeed>=0;
    const metadataState=metadata.snapshot();
    const result=Object.freeze({scope:binding,identity:identity.snapshot(),attributes:attributes.snapshot(),vitals:health,abilities:capabilities,position,body:body.snapshot(),metadata:metadataState,metadataFlags:playerMetadataFlags(metadataState),effects:effects.snapshot(),lastModeEvent,deathObserved,
      coverage:Object.freeze({healthInput,abilitiesInput,player:usableHealth&&usableAbilities&&!deathObserved&&!metadataFailed&&copyActivation==='complete',position:position.replyCompleted})});
    current();return result;
  }
  /** 非默认共享标志在新实体绑定后调用一次；异常不能重复触发客户端副作用。 */
  function activateCopiedMetadata() {
    current();
    if(copyActivation==='complete')return true;
    if(copyActivation==='failed')rejectPlayerState('metadataCallbackFailed','重生后的metadata回调已失败。');
    if(busy)rejectPlayerState('concurrentPlayerUpdate','玩家实体归约不能重入。');
    busy=true;
    try {
      for(const key of copiedFlagKeys) {
        const entry=metadata.read(key);
        if(ports.onMetadataEntry!==undefined){
          if(typeof ports.onMetadataEntry!=='function')rejectPlayerState('metadataCallbackMissing','当前玩家metadata回调端口无效。');
          const previous=Object.freeze({...entry,value:0,lastInput:null,source:Object.freeze({kind:/** @type {const} */('default'),sequence:null,entryOrdinal:null}),nonDefault:false});
          synchronous(ports.onMetadataEntry(binding,Object.freeze({entry,previous})),'metadataCallbackFailed','重生后的metadata回调未同步完成。');current();
        }
      }
      current();copyActivation='complete';return true;
    }catch(error){metadataFailed=true;copyActivation='failed';throw error;}finally{busy=false;}
  }
  /** @template T @param {string} kind @param {unknown} rawSequence @param {()=>T} apply */
  function update(kind,rawSequence,apply) {
    if(busy)rejectPlayerState('concurrentPlayerUpdate','玩家实体归约不能重入。');
    if(copyActivation!=='complete')rejectPlayerState('metadataCopyPending','复制的metadata尚未完成当前实体回调。');
    busy=true;
    try {
      current();
      const continuation=kind==='metadata'&&lastKind===kind&&rawSequence===lastSequence;
      const sequence=continuation?lastSequence:playerStateSequence(rawSequence,lastSequence);
      const result=apply();current();lastSequence=sequence;lastKind=kind;return result;
    } finally {busy=false;}
  }
  /** @param {unknown} input */
  function applyHealth(input) {
    current();const record=playerStateRecord(input,['sequence','health','food','saturation']);
    return update('health',record.sequence,()=>{
      const result=vitals.applyHealth({...record,maxHealth:attributes.read('generic.max_health').value});
      metadata.setHealth({sequence:result.lastSequence,health:result.client.health});reportDeath();return result;
    });
  }
  /** @param {unknown} input */
  function applyMetadataHealth(input) {
    current();const record=playerStateRecord(input,['sequence','entryOrdinal','health']);
    applyMetadataEntry({sequence:record.sequence,entryOrdinal:record.entryOrdinal,key:9,type:'float',value:record.health});return vitals.snapshot();
  }
  /** @param {unknown} input */
  function applyMetadataEntry(input) {
    current();const record=playerStateRecord(input,['sequence','entryOrdinal','key','type','value']);
    return update('metadata',record.sequence,()=>{
      const receipt=metadata.applyEntry(record);
      // 赋值已生效即消费线序，回调失败仍保留包内前缀。
      lastSequence=/** @type {number} */(receipt.entry.source.sequence);lastKind='metadata';
      try {
        if(receipt.entry.key===9){vitals.applyMetadataEntry({sequence:record.sequence,entryOrdinal:record.entryOrdinal,health:receipt.entry.value});reportDeath();}
        else if(receipt.entry.key===6)body.applyMetadataPose({sequence:record.sequence,entryOrdinal:record.entryOrdinal,pose:receipt.entry.value});
        else if(receipt.entry.key===14)positions.applySleepingPosition({sequence:record.sequence,entryOrdinal:record.entryOrdinal,position:receipt.entry.value});
        if([0,6,8,14].includes(receipt.entry.key)&&ports.onMetadataEntry!==undefined){
          if(typeof ports.onMetadataEntry!=='function')rejectPlayerState('metadataCallbackMissing','当前玩家metadata回调端口无效。');
          synchronous(ports.onMetadataEntry(binding,receipt),'metadataCallbackFailed','玩家metadata回调未同步完成。');current();
        }
        return receipt;
      }catch(error){metadataFailed=true;throw error;}
    });
  }
  /** @param {unknown} input */
  function applyAbilities(input) {
    current();const record=playerStateRecord(input,['sequence','flags','flyingSpeed','walkingSpeed']);
    return update('abilities',record.sequence,()=>abilities.applyAbilities(record));
  }
  /** @param {unknown} input */
  function applyGamemode(input) {
    current();const record=playerStateRecord(input,['sequence','gamemode']);
    return update('gamemode',record.sequence,()=>{const result=abilities.applyGamemode(record);lastModeEvent=null;return result;});
  }
  /** @param {unknown} input */
  function applyModeEvent(input) {
    current();const record=playerStateRecord(input,['sequence','rawValue','roundedId','gamemode']);
    const rawValue=playerFloat32(record.rawValue,'模式事件参数'),roundedId=playerInteger(record.roundedId,'模式事件归一编号',-2147483648,2147483647),gamemode=playerGamemode(record.gamemode);
    if(gamemode!==(roundedId>=0&&roundedId<=3?roundedId:0))rejectPlayerState('inconsistentPlayerMode','模式事件与已解释编号不一致。');
    return update('modeEvent',record.sequence,()=>{const result=abilities.applyGamemode({sequence:record.sequence,gamemode});lastModeEvent=Object.freeze({sequence:result.lastSequence,rawValue,roundedId,gamemode});return result;});
  }
  /** @param {unknown} input */
  function applyAttributes(input) {
    current();const record=playerStateRecord(input,['sequence','properties']);
    return update('attributes',record.sequence,()=>attributes.apply(record));
  }
  /** @param {unknown} input */
  function applyPosition(input) {
    current();const record=playerStateRecord(input,['sequence','teleportId','flags','x','y','z','yaw','pitch']);
    return update('position',record.sequence,()=>positions.applyCorrection(record));
  }
  /** @param {unknown} input */
  function applyVelocity(input) {current();const record=playerStateRecord(input,['sequence','velocity']);return update('velocity',record.sequence,()=>positions.applyVelocity(record));}
  /** @param {unknown} input */
  function applyEffect(input) {
    current();const record=playerStateRecord(input,['sequence','effect','amplifier','durationTicks','flags']);
    return update('effect',record.sequence,()=>effects.apply(record));
  }
  /** @param {unknown} input */
  function removeEffect(input) {
    current();const record=playerStateRecord(input,['sequence','effect']);
    return update('effect',record.sequence,()=>effects.remove(record));
  }
  /** @param {unknown} input */
  function updatePhysical(input) {
    if(busy)rejectPlayerState('concurrentPlayerUpdate','玩家实体归约不能重入。');
    busy=true;
    try{current();const result=positions.physicalPort.update(input);body.physicalPort.refreshScale();current();return result;}finally{busy=false;}
  }
  function prepareBody() {
    if(busy)rejectPlayerState('concurrentPlayerUpdate','玩家实体归约不能重入。');busy=true;
    try{current();const result=body.physicalPort.refreshScale();current();return result;}finally{busy=false;}
  }
  /** @param {number} pose */
  function setPhysicalPose(pose) {
    if(busy)rejectPlayerState('concurrentPlayerUpdate','玩家实体归约不能重入。');busy=true;
    try{current();const result=body.physicalPort.setPose(pose);current();return result;}finally{busy=false;}
  }
  /** 新所有者先构造，连接装配方完成范围转换后才可使用。 @param {unknown} input */
  function respawn(input) {
    if(busy)rejectPlayerState('concurrentPlayerUpdate','玩家实体归约不能重入。');
    busy=true;
    /** @type {Identity|null} */let nextIdentity=null;
    /** @type {Attributes|null} */let nextAttributes=null;
    /** @type {Vitals|null} */let nextVitals=null;
    /** @type {Abilities|null} */let nextAbilities=null;
    try {
      current();const record=playerStateRecord(input,['scope','sequence','spawnInfo','resolvedDimension','copyFlags']);
      const sequence=playerStateSequence(record.sequence,lastSequence),copyFlags=playerInteger(record.copyFlags,'重生保留标记',0,255);
      const copied=copyFlags&2?metadata.nonDefaultEntries():[];
      if(copied.some(entry=>[6,14].includes(entry.key)))rejectPlayerState('metadataRespawnCallbackMissing','当前重生路径尚未接入姿态与睡眠位置的重置碰撞过程。');
      nextIdentity=identity.respawn({scope:record.scope,sequence,spawnInfo:record.spawnInfo,resolvedDimension:record.resolvedDimension});
      nextAttributes=attributes.respawn(Boolean(copyFlags&1));
      nextVitals=vitals.respawn(nextAttributes.read('generic.max_health').value);
      nextAbilities=abilities.respawn(nextIdentity.snapshot().spawnInfo.gamemode);
      current();return entity(nextIdentity,nextAttributes,nextVitals,nextAbilities,ports,{yaw:-180,pitch:0},copyFlags&2?{scope:binding,entries:copied}:undefined,true);
    }catch(error){nextIdentity?.dispose();nextAttributes?.dispose();nextVitals?.dispose();nextAbilities?.dispose();throw error;}
    finally{busy=false;}
  }
  function dispose() {
    if(disposed)return false;disposed=true;
    positions.dispose();body.dispose();metadata.dispose();effects.dispose();identity.dispose();attributes.dispose();vitals.dispose();abilities.dispose();return true;
  }
  return Object.freeze({binding,snapshot,applyHealth,applyMetadataHealth,applyMetadataEntry,applyAbilities,applyGamemode,applyModeEvent,applyAttributes,applyPosition,applyVelocity,
    applyEffect,removeEffect,tickEffects:effects.tick,
    physicalPort:Object.freeze({update:updatePhysical,prepareBody,setPose:setPhysicalPose,readMovementSpeed:/** @param {boolean} sprinting */sprinting=>{current();return attributes.readMovementSpeed(sprinting);}}),activateCopiedMetadata,respawn,dispose});
}

/** 当前实体独占已有玩家原语；服务器线序与物理演进分别持有。 @param {Ports & {identityInput:unknown}} options */
export function createPlayerEntity({identityInput,...ports}) {
  if(!ports.clock||typeof ports.clock.nowMonoMs!=='function'||typeof ports.isCurrent!=='function'
    ||typeof ports.onPositionInvalidation!=='function'||typeof ports.onDeath!=='function')throw new TypeError('玩家实体需要时钟、范围和同步撤销端口。');
  const identity=createPlayerIdentity(identityInput),attributes=createPlayerAttributes(),vitals=createPlayerVitals(),abilities=createPlayerAbilities(identity.snapshot().spawnInfo.gamemode);
  try{return entity(identity,attributes,vitals,abilities,ports,{yaw:0,pitch:0});}
  catch(error){identity.dispose();attributes.dispose();vitals.dispose();abilities.dispose();throw error;}
}
