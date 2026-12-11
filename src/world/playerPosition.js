import { playerStateRecord, playerStateSequence, playerFloat32, playerInteger, rejectPlayerState } from './playerStateData.js';

/** @typedef {import('../contracts/player-identity.js').PlayerEntityScope} Scope */
/** @typedef {import('../contracts/player-position.js').PlayerPositionSnapshot} Snapshot */
/** @typedef {import('../contracts/player-position.js').PositionCorrectionReply} Reply */
/** @param {unknown} value @param {string} label */
function finite(value,label) {
  if(typeof value!=='number'||!Number.isFinite(value))rejectPlayerState('invalidPlayerPosition',label+'需要有限数值。');
  return value;
}
/** @param {unknown} value @returns {Scope} */
function bindScope(value) {
  const data=playerStateRecord(value,['sessionRef','epoch','configurationEpoch','dimensionEpoch','entityRevision']);
  if(typeof data.sessionRef!=='string'||!data.sessionRef)rejectPlayerState('invalidPlayerScope','位置状态需要玩家实体范围。');
  return Object.freeze({sessionRef:data.sessionRef,epoch:playerInteger(data.epoch,'连接代次',1,Number.MAX_SAFE_INTEGER),
    configurationEpoch:playerInteger(data.configurationEpoch,'配置代次',1,Number.MAX_SAFE_INTEGER),
    dimensionEpoch:playerInteger(data.dimensionEpoch,'世界代次',0,Number.MAX_SAFE_INTEGER),
    entityRevision:playerInteger(data.entityRevision,'实体代次',1,Number.MAX_SAFE_INTEGER)});
}
/** @param {number|null} value @param {string} label */
function baseline(value,label) {
  if(value===null)rejectPlayerState('missingPositionBaseline',label+'缺少当前实体的有效基准。');
  return finite(value,label);
}

/** 校正只建立瞬时状态；物理更新由同实体的实际物理端口提供。 @param {{scope:Scope,clock:import('../contracts/kernel.js').ClockPort,isCurrent:(scope:Scope)=>boolean,onInvalidate:()=>boolean,onSleepingInvalidation?:()=>boolean,initialRotation?:Readonly<{yaw:number,pitch:number}>}} options */
export function createPlayerPosition({scope:rawScope,clock,isCurrent,onInvalidate,onSleepingInvalidation=onInvalidate,initialRotation}) {
  const scope=bindScope(rawScope);
  if(!clock||typeof clock.nowMonoMs!=='function'||typeof isCurrent!=='function'||typeof onInvalidate!=='function'||typeof onSleepingInvalidation!=='function')throw new TypeError('玩家位置需要当前实体、时钟和同步失效端口。');
  let disposed=false,busy=false,revision=0,sequence=0,replyCompleted=false,lastKind='none';
  /** @type {number|null} */let lastSleepingOrdinal=null;
  /** @type {Snapshot['lastSleepingMove']} */let lastSleepingMove=null;
  /** @type {number|null} */let sampledMonoMs=null;
  /** @type {Snapshot['source']} */let source='uninitialized';
  /** @type {Snapshot['position']} */let position=Object.freeze({x:null,y:null,z:null,yaw:null,pitch:null});
  /** @type {Snapshot['velocity']} */let velocity=Object.freeze({x:null,y:null,z:null});
  /** @type {Snapshot['lastCorrection']} */let lastCorrection=null;
  /** @type {Snapshot['lastVelocityInput']} */let lastVelocityInput=null;
  /** @type {object|null} */let pending=null;
  if(initialRotation!==undefined) {
    const rotation=playerStateRecord(initialRotation,['yaw','pitch']);
    position=Object.freeze({...position,yaw:finite(playerFloat32(rotation.yaw,'构造yaw'),'构造yaw'),pitch:finite(playerFloat32(rotation.pitch,'构造pitch'),'构造pitch')});
    source='construction';
  }
  function available() {
    if(disposed)return false;
    const accepted=/** @type {unknown} */(isCurrent(scope));
    if(accepted&&(typeof accepted==='object'||typeof accepted==='function')&&typeof /** @type {any} */(accepted).then==='function'){void Promise.resolve(accepted).catch(()=>{});return false;}
    return accepted===true&&!disposed;
  }
  function current() {if(!available())rejectPlayerState('stalePlayerPosition','玩家位置实例或实体范围已失效。');}
  function now() {
    const value=clock.nowMonoMs();current();
    if(!Number.isFinite(value)||value<0||sampledMonoMs!==null&&value<sampledMonoMs||lastVelocityInput!==null&&value<lastVelocityInput.receivedMonoMs)rejectPlayerState('invalidPositionClock','位置时刻需要有效且不倒退的单调时间。');
    return value;
  }
  /** @returns {Snapshot} */
  function snapshot() {current();return Object.freeze({scope,revision,sampledMonoMs,source,position,velocity,lastCorrection,lastVelocityInput,lastSleepingMove,replyCompleted});}
  /** @param {unknown} input @returns {Reply} */
  function applyCorrection(input) {
    current();if(busy)rejectPlayerState('concurrentPositionUpdate','位置归约不能重入。');
    busy=true;
    try {
      const record=playerStateRecord(input,['sequence','teleportId','flags','x','y','z','yaw','pitch']);
      const nextSequence=playerStateSequence(record.sequence,sequence),
        teleportId=playerInteger(record.teleportId,'位置确认编号',-2147483648,2147483647),
        flags=playerInteger(record.flags,'相对校正标记',0,255);
      const requested=Object.freeze({sequence:nextSequence,teleportId,flags,x:finite(record.x,'校正x'),y:finite(record.y,'校正y'),z:finite(record.z,'校正z'),
        yaw:playerFloat32(record.yaw,'校正yaw'),pitch:playerFloat32(record.pitch,'校正pitch')});
      const previousRevision=revision;
      /** @type {Record<'x'|'y'|'z',number>} */const xyz={x:0,y:0,z:0},nextVelocity={x:0,y:0,z:0};
      for(const [axis,mask] of /** @type {readonly [keyof typeof xyz,number][]} */([['x',1],['y',2],['z',4]])) {
        xyz[axis]=finite(flags&mask?baseline(position[axis],axis)+requested[axis]:requested[axis],axis);
        nextVelocity[axis]=flags&mask?baseline(velocity[axis],axis+'速度'):0;
      }
      /** @param {'yaw'|'pitch'} axis @param {number} mask */
      function angle(axis,mask) {
        const value=flags&mask?Math.fround(baseline(position[axis],axis)+requested[axis]):requested[axis];
        // Entity的角度setter忽略非有限结果，不归一化或夹取有限角度。
        return Number.isFinite(value)?value:baseline(position[axis],axis);
      }
      const applied=Object.freeze({...xyz,yaw:angle('yaw',8),pitch:angle('pitch',16),onGround:/** @type {false} */(false)});
      current();
      const invalidated=/** @type {unknown} */(onInvalidate());
      if(invalidated!==true) {
        if(invalidated&&(typeof invalidated==='object'||typeof invalidated==='function')&&typeof /** @type {any} */(invalidated).then==='function')void Promise.resolve(invalidated).catch(()=>{});
        rejectPlayerState('positionInvalidationFailed','位置校正未同步撤销旧执行与连续性。');
      }
      current();const sampled=now();current();
      if(revision!==previousRevision)rejectPlayerState('stalePositionUpdate','位置基准在校正归约期间发生变化。');
      const token=Object.freeze({});
      position=Object.freeze({...xyz,yaw:applied.yaw,pitch:applied.pitch});velocity=Object.freeze(nextVelocity);
      sampledMonoMs=sampled;source='correction';lastCorrection=requested;sequence=nextSequence;lastKind='correction';lastSleepingOrdinal=null;revision++;replyCompleted=false;pending=token;
      return Object.freeze({teleportId,position:applied,isCurrent:()=>pending===token&&available()&&pending===token,
        complete:()=>{current();if(pending!==token)rejectPlayerState('stalePositionReply','本条校正回复资格已失效。');pending=null;replyCompleted=true;return /** @type {true} */(true);}});
    } finally {busy=false;}
  }
  /** 网络速度独立更新，不移动坐标或消费校正回复。 @param {unknown} input */
  function applyVelocity(input) {
    current();if(busy)rejectPlayerState('concurrentPositionUpdate','位置归约不能重入。');busy=true;
    try{const data=playerStateRecord(input,['sequence','velocity']),nextSequence=playerStateSequence(data.sequence,sequence),speeds=playerStateRecord(data.velocity,['x','y','z']);
      const nextVelocity=Object.freeze({x:finite(speeds.x,'网络x速度'),y:finite(speeds.y,'网络y速度'),z:finite(speeds.z,'网络z速度')});
      const receivedMonoMs=now();current();velocity=nextVelocity;lastVelocityInput=Object.freeze({sequence:nextSequence,velocity:nextVelocity,receivedMonoMs});sequence=nextSequence;lastKind='velocity';lastSleepingOrdinal=null;revision++;return snapshot();
    }finally{busy=false;}
  }
  /** @param {unknown} input */
  function updatePhysical(input) {
    current();if(busy)rejectPlayerState('concurrentPositionUpdate','位置归约不能重入。');
    if(!lastCorrection||!replyCompleted)rejectPlayerState('positionReplyPending','位置校正回复完成前不能发布物理演进。');
    busy=true;
    try {
      const record=playerStateRecord(input,['position','velocity']),coords=playerStateRecord(record.position,['x','y','z','yaw','pitch']),speeds=playerStateRecord(record.velocity,['x','y','z']);
      const nextPosition=Object.freeze({x:finite(coords.x,'物理x'),y:finite(coords.y,'物理y'),z:finite(coords.z,'物理z'),
        yaw:finite(playerFloat32(coords.yaw,'物理yaw'),'物理yaw'),pitch:finite(playerFloat32(coords.pitch,'物理pitch'),'物理pitch')});
      const nextVelocity=Object.freeze({x:finite(speeds.x,'物理x速度'),y:finite(speeds.y,'物理y速度'),z:finite(speeds.z,'物理z速度')});
      const sampled=now();current();
      position=nextPosition;velocity=nextVelocity;sampledMonoMs=sampled;source='physics';revision++;
      return snapshot();
    }finally{busy=false;}
  }
  /** 客户端睡眠位置只移动坐标；不生成传送回复，也不改变速度或视角。 @param {unknown} input */
  function applySleepingPosition(input) {
    current();if(busy)rejectPlayerState('concurrentPositionUpdate','位置归约不能重入。');busy=true;
    try {
      const data=playerStateRecord(input,['sequence','entryOrdinal','position']),ordinal=playerInteger(data.entryOrdinal,'睡眠条目位置',0,Number.MAX_SAFE_INTEGER);
      const continuation=lastKind==='sleeping'&&data.sequence===sequence&&lastSleepingOrdinal!==null&&ordinal>lastSleepingOrdinal;
      const nextSequence=continuation?sequence:playerStateSequence(data.sequence,sequence);
      if(data.position!==null) {
        const raw=playerStateRecord(data.position,['x','y','z']);
        const blockPosition=Object.freeze({x:playerInteger(raw.x,'睡眠位置x',-33554432,33554431),y:playerInteger(raw.y,'睡眠位置y',-2048,2047),z:playerInteger(raw.z,'睡眠位置z',-33554432,33554431)});
        const previousRevision=revision,invalidated=/** @type {unknown} */(onSleepingInvalidation());
        if(invalidated!==true){if(invalidated&&(typeof invalidated==='object'||typeof invalidated==='function')&&typeof /** @type {any} */(invalidated).then==='function')void Promise.resolve(invalidated).catch(()=>{});rejectPlayerState('positionInvalidationFailed','睡眠位置未同步撤销旧执行与连续性。');}
        current();const sampled=now();current();
        if(revision!==previousRevision)rejectPlayerState('stalePositionUpdate','睡眠位置归约期间位置基准已改变。');
        position=Object.freeze({...position,x:blockPosition.x+0.5,y:blockPosition.y+0.6875,z:blockPosition.z+0.5});
        source='metadata';sampledMonoMs=sampled;lastSleepingMove=Object.freeze({sequence:nextSequence,entryOrdinal:ordinal,blockPosition});revision++;
      }
      current();sequence=nextSequence;lastKind='sleeping';lastSleepingOrdinal=ordinal;return snapshot();
    }finally{busy=false;}
  }
  function dispose(){if(disposed)return false;disposed=true;pending=null;return true;}
  return Object.freeze({snapshot,applyCorrection,applySleepingPosition,applyVelocity,physicalPort:Object.freeze({update:updatePhysical}),dispose});
}
