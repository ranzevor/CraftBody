import { DataRecordError, readDataRecord } from '../contracts/data-record.js';

/** @typedef {import('../contracts/kernel.js').SessionSnapshot} Session */
/** @typedef {import('../contracts/player-entity.js').PlayerEntitySnapshot} Player */
/** @typedef {import('../contracts/physics-context.js').PhysicsReadContext} Context */
/** @typedef {import('../contracts/player-motion.js').MotionPosition} Position */
/** @typedef {import('../contracts/player-motion.js').MotionPacket} MotionPacket */
/** @typedef {import('../contracts/player-motion.js').MotionEntityActionPacket} ActionPacket */
/** @typedef {import('../contracts/player-motion.js').BoatMotionStep} BoatMotionStep */
/** @typedef {import('../contracts/player-motion.js').HorseMotionStep} HorseMotionStep */
/** @typedef {import('../contracts/player-motion.js').VehicleMotionPacket} VehiclePacket */
/** @typedef {import('../contracts/player-motion.js').MotionStateInput} StateInput */
/** @typedef {import('../contracts/player-motion.js').MotionSubmission} Submission */
/** @typedef {{kind:'sprint'|'sneak',value:boolean,packet:ActionPacket}|{kind:'motion',packet:MotionPacket}|{kind:'vehicle',packet:VehiclePacket}} Step */
/** @typedef {{token:object,submission:Submission,controller:AbortController,passenger:object|null,binding:Player['scope'],executionGeneration:number,positionRevision:number,correction:Player['position']['lastCorrection'],position:Position,moved:boolean,turned:boolean,inputCurrent:()=>boolean,steps:readonly Step[],nextIndex:number}} Sample */

/** @param {Player['scope']} first @param {Player['scope']} second */
function sameEntity(first, second) {
  return first.sessionRef === second.sessionRef && first.epoch === second.epoch && first.configurationEpoch === second.configurationEpoch &&
    first.dimensionEpoch === second.dimensionEpoch && first.entityRevision === second.entityRevision;
}
/** @param {Player} player @param {boolean} onGround @returns {Position|null} */
function positionOf(player, onGround) {
  const position = player.position.position;
  if (Object.values(position).some(value => typeof value !== 'number' || !Number.isFinite(value)) ||
      Math.abs(position.x ?? Infinity) > 30000000 || Math.abs(position.z ?? Infinity) > 30000000 || Math.abs(position.y ?? Infinity) > 20000000) return null;
  return Object.freeze({ x: /** @type {number} */(position.x), y: /** @type {number} */(position.y), z: /** @type {number} */(position.z),
    yaw: /** @type {number} */(position.yaw), pitch: /** @type {number} */(position.pitch), onGround });
}

/** 船桨由上一刻输入推进。骑手本刻先发视角与新输入，最后发送本刻已完成的载具位移。
 * @param {BoatMotionStep|HorseMotionStep} step @param {Position} player @param {boolean} boat @param {number} entityId @returns {Step[]} */
function vehicleSteps(step,player,boat,entityId) {
  const shared=['x','y','z','yaw','pitch','forward'];
  let row;
  if(boat)row=readDataRecord(step,[...shared,'turn','leftPaddle','rightPaddle','nextForward','nextTurn']);
  else{
    try{row=readDataRecord(step,[...shared,'jumpPower']);}
    catch(error){if(!(error instanceof DataRecordError))throw error;row=readDataRecord(step,shared);}
  }
  const {x,y,z,yaw,pitch,forward}=row;
  if (typeof x !== 'number' || typeof y !== 'number' || typeof z !== 'number' || typeof yaw !== 'number' ||
      typeof pitch !== 'number' || ![x,y,z,pitch,Math.fround(yaw)].every(Number.isFinite) ||
      Math.abs(x) > 30000000 || Math.abs(z) > 30000000 || Math.abs(y) > 20000000 || Math.abs(pitch) > 90 ||
      forward !== 0 && forward !== 1 && forward !== -1)
    throw new TypeError('载具移动需要有效的位置、角度和前后输入。');
  /** @type {VehiclePacket[]} */const packets=[];
  const nudge=Math.fround(0.98);
  let input=forward,sideways=0;
  if(!boat&&Object.hasOwn(row,'jumpPower')){
    const power=row.jumpPower;
    if(typeof power!=='number'||!Number.isInteger(power)||power<1||power>100)
      throw new TypeError('马匹跳跃力度必须为1至100的整数。');
    packets.push(
      Object.freeze({name:'entity_action',params:Object.freeze({entityId,actionId:'start_riding_jump',jumpBoost:power})}),
      Object.freeze({name:'entity_action',params:Object.freeze({entityId,actionId:'stop_riding_jump',jumpBoost:0})}));
  }
  if(boat){
    const {leftPaddle,rightPaddle,turn,nextTurn,nextForward}=row;
    if(typeof leftPaddle!=='boolean'||typeof rightPaddle!=='boolean'||
      turn!==0&&(turn!==1&&turn!==-1||forward!==0)||leftPaddle!==(turn===1||forward===1)||
      rightPaddle!==(turn===-1||forward===1)||nextForward!==0&&nextForward!==1&&nextForward!==-1||
      nextTurn!==0&&(nextTurn!==1&&nextTurn!==-1||nextForward!==0))
      throw new TypeError('当前桨位和下一刻船体输入需要分别符合驾驶方向。');
    packets.push({name:'steer_boat',params:Object.freeze({leftPaddle,rightPaddle})});
    input=nextForward;
    sideways=nextTurn===1?-nudge:nextTurn===-1?nudge:0;
  }
  packets.push(
    {name:'look',params:Object.freeze({yaw:player.yaw,pitch:player.pitch,onGround:player.onGround})},
    {name:'steer_vehicle',params:Object.freeze({sideways,forward:input*nudge,jump:0})},
    {name:'vehicle_move',params:Object.freeze({x,y,z,yaw:Math.fround(yaw),pitch:Math.fround(pitch)})});
  return packets.map(packet=>({kind:'vehicle',packet:Object.freeze(packet)}));
}

/** 只为当前实体的物理预测签发移动包，发送收据与服务器校正分别持有。
 * @param {{clock:import('../contracts/kernel.js').ClockPort,getSession:()=>Session,getPlayer:()=>Player|null,getPassenger?:()=>object|null,
 * readWriteAttempt?:(value:unknown)=>boolean|null,
 * validateRead:(context:unknown)=>import('../contracts/kernel.js').ContextValidationResult}} options */
export function createPlayerMotionSamples({ clock, getSession, getPlayer, getPassenger = () => null,
  readWriteAttempt = () => null, validateRead }) {
  if (!clock || typeof clock.nowMonoMs !== 'function' || [getSession, getPlayer, getPassenger, readWriteAttempt, validateRead].some(port => typeof port !== 'function'))
    throw new TypeError('移动样本需要时钟、实体和物理资格来源。');
  /** @type {WeakMap<object,Sample>} */const issued = new WeakMap();
  // 写端可在返回收据前同步触发取消。令牌失效后仍须区分只写前缀和实际尝试写出车马位置。
  /** @type {WeakSet<object>} */const vehiclePositionAttempts=new WeakSet();
  /** @type {WeakSet<object>} */const expiredBeforeWrite=new WeakSet();
  /** @type {{token:object,write:()=>unknown}|null} */let writingPosition=null;
  /** 写入函数内部还有最后一次资格检查。只有发送器明确确认未进入套接字时才排除实际尝试。
   * @param {()=>unknown} write */
  function attempted(write){
    try{return readWriteAttempt(write)!==false;}catch{return true;}
  }
  /** @type {Sample|null} */let active = null;
  /** @type {Player['scope']|null} */let binding = null;
  /** @type {Player['position']['lastCorrection']} */let correction = null;
  /** @type {Position|null} */let lastSent = null;
  /** @type {Position|null} */let lastServerCorrection = null;
  /** @type {Position|null} */let prediction = null;
  let lastSentSprinting = false, lastSentSneaking = false;
  let disposed = false, capturing = false, checking = false, committing = false, uncertain = false, reminder = 0, capturedRevision = -1, executionGeneration = -1;

  function invalidate() {
    const sample = active; active = null;
    if (sample) { issued.delete(sample.token); sample.controller.abort('motionInvalidated'); }
  }
  /** 只收回这一帧尚未写完的载具包。迟到的回执不能释放后继样本。
   * @param {object} token */
  function revokeVehicle(token) {
    expiredBeforeWrite.delete(token);
    if (active?.token === token && active.steps[active.nextIndex]?.kind === 'vehicle') invalidate();
    return vehiclePositionAttempts.has(token)||writingPosition?.token===token&&attempted(writingPosition.write);
  }
  /** 失效原因在读取原样本时锁定。收到回执时越过时限，不能据此把先前的换座或校正解释成到期。
   * @param {Sample} sample @param {number} now */
  function beforeDeadline(sample, now) {
    if (now < sample.submission.deadlineMonoMs) return true;
    if (Number.isFinite(now) && active === sample && !committing && sample.nextIndex === 0 &&
        sample.steps[0].kind === 'vehicle') expiredBeforeWrite.add(sample.token);
    return false;
  }
  /** 队列先到期时样本可能仍有效，必须确认首包尚未进入提交。曾进入写端的包不能从头再发。
   * @param {object} token @param {boolean} queueExpired */
  function discardExpiredVehicle(token, queueExpired) {
    if (disposed || uncertain || committing || checking) return false;
    if (expiredBeforeWrite.delete(token)) return true;
    if (!queueExpired || active?.token !== token || active.nextIndex !== 0 ||
        active.steps[0].kind !== 'vehicle' || !(clock.nowMonoMs() >= active.submission.deadlineMonoMs)) return false;
    invalidate();
    return true;
  }
  function current() {
    if (disposed) return null;
    const session = getSession(), player = getPlayer(), after = getSession(), now = clock.nowMonoMs();
    if (disposed || !player || session.state !== 'ready' || session.isolated || after.state !== 'ready' || after.isolated ||
        ['sessionRef', 'epoch', 'dimensionEpoch', 'executionGeneration'].some(key => Reflect.get(session, key) !== Reflect.get(after, key)) ||
        player.scope.sessionRef !== session.sessionRef || player.scope.epoch !== session.epoch || player.scope.dimensionEpoch !== session.dimensionEpoch ||
        !player.position.replyCompleted || !player.position.lastCorrection || !Number.isFinite(now) || now < 0) return null;
    return { session, player, now };
  }
  /** @param {unknown} context */
  function qualified(context) {
    const result = /** @type {unknown} */(validateRead(context));
    if (result && (typeof result === 'object' || typeof result === 'function') && typeof Reflect.get(result, 'then') === 'function') {
      void Promise.resolve(result).catch(() => {}); return false;
    }
    return result !== null && typeof result === 'object' && Reflect.get(result, 'valid') === true;
  }
  /** @param {Context} context */
  function readCurrent(context) {
    if (!qualified(context)) return null;
    const state = current();
    if (!state || !qualified(context) || context.sessionRef !== state.session.sessionRef || context.epoch !== state.session.epoch ||
        context.dimensionEpoch !== state.session.dimensionEpoch || context.executionGeneration !== state.session.executionGeneration ||
        context.configurationEpoch !== state.player.scope.configurationEpoch || context.entityRevision !== state.player.scope.entityRevision) return null;
    return state;
  }
  /** 校正回复已实际写出后，在本帧物理演进之前取得它的完整位置基准。 @param {Context} context */
  function observe(context) {
    const state = readCurrent(context);
    if (!state) return null;
    const entityChanged = !binding || !sameEntity(binding, state.player.scope);
    const replaced = entityChanged || correction !== state.player.position.lastCorrection;
    if (replaced) {
      if (state.player.position.source !== 'correction') return null;
      const position = positionOf(state.player, false);
      if (!position) return null;
      invalidate(); binding = state.player.scope; correction = state.player.position.lastCorrection;
      lastServerCorrection = position; lastSent = position; prediction = null;
      reminder = 0; capturedRevision = -1; uncertain = false;
      if (entityChanged) { lastSentSprinting = false; lastSentSneaking = false; }
    } else if (executionGeneration !== state.session.executionGeneration) invalidate();
    executionGeneration = state.session.executionGeneration;
    return lastSent && Object.freeze({ ...lastSent, sprinting: lastSentSprinting, sneaking: lastSentSneaking });
  }
  /** @param {Context} context @param {boolean} controlOnly */
  function captureState(context, controlOnly) {
    const state = readCurrent(context);
    if (!state || uncertain || !binding || !lastSent || !sameEntity(binding, state.player.scope) ||
        correction !== state.player.position.lastCorrection || executionGeneration !== state.session.executionGeneration ||
        state.player.position.revision < capturedRevision || !controlOnly && (state.player.position.source !== 'physics' ||
          state.player.position.revision === capturedRevision)) return null;
    return { ...state, binding, correction, executionGeneration, lastSent };
  }
  /** @param {Context} context @param {NonNullable<ReturnType<typeof captureState>>} state
   * @param {Pick<Sample,'position'|'moved'|'turned'|'inputCurrent'|'steps'> & {validUntilMonoMs?:number}} movement
   * @param {ActionPacket[]} [actions] @param {MotionPacket|null} [packet] */
  function issue(context, state, movement, actions = [], packet = null) {
    const packets = Object.freeze(movement.steps.map(step => step.packet));
    const token = Object.freeze({}), controller = new AbortController();
    const submission = Object.freeze({ packet, actions: Object.freeze(actions), packets, signal: controller.signal,
      deadlineMonoMs: Math.min(context.deadlineMonoMs, state.now + 50, movement.validUntilMonoMs ?? Infinity) });
    const sample = { token, submission, controller, passenger: getPassenger(), binding: state.binding, correction: state.correction,
      executionGeneration: state.executionGeneration, positionRevision: state.player.position.revision, ...movement, nextIndex: 0 };
    active = sample; issued.set(token, sample);
    if (!read(token)) { if (active === sample) invalidate(); return null; }
    return token;
  }
  /** @param {Context} context @param {boolean|null} onGround @param {StateInput|undefined} stateInput
   * @param {()=>boolean} inputCurrent @param {boolean} [controlOnly] */
  function capture(context, onGround, stateInput, inputCurrent, controlOnly = false) {
    if (capturing || checking || committing) throw new Error('移动样本签发不能重入。');
    if (typeof inputCurrent !== 'function') throw new TypeError('移动样本需要当前控制帧的资格来源。');
    if (onGround !== null && typeof onGround !== 'boolean') throw new TypeError('移动样本需要当前碰撞着地状态。');
    let nextSprinting = lastSentSprinting, nextSneaking = lastSentSneaking;
    if (stateInput !== undefined) {
      const fields = readDataRecord(stateInput, ['sprinting', 'sneaking']);
      if (typeof fields.sprinting !== 'boolean' || typeof fields.sneaking !== 'boolean') throw new TypeError('移动样本姿态输入需要明确的疾跑和潜行布尔值。');
      nextSprinting = fields.sprinting; nextSneaking = fields.sneaking;
    }
    capturing = true;
    try {
      const state = captureState(context, controlOnly);
      if (!state) return null;
      const { lastSent } = state;
      const position = positionOf(state.player, onGround ?? lastSent.onGround);
      if (!position || inputCurrent() !== true) return null;
      invalidate(); capturedRevision = state.player.position.revision;
      if (!controlOnly) { prediction = position; reminder++; }
      const entityId = state.player.identity.entityId;
      /** @type {ActionPacket[]} */ const actions = [];
      /** @type {Step[]} */ const steps = [];
      if (nextSprinting !== lastSentSprinting) {
        const packet = Object.freeze({ name: /** @type {const} */ ('entity_action'), params: Object.freeze({
          entityId, actionId: /** @type {'start_sprinting'|'stop_sprinting'} */ (nextSprinting ? 'start_sprinting' : 'stop_sprinting'), jumpBoost: /** @type {const} */ (0) }) });
        actions.push(packet); steps.push({ kind: 'sprint', value: nextSprinting, packet });
      }
      if (nextSneaking !== lastSentSneaking) {
        const packet = Object.freeze({ name: /** @type {const} */ ('entity_action'), params: Object.freeze({
          entityId, actionId: /** @type {'start_sneaking'|'stop_sneaking'} */ (nextSneaking ? 'start_sneaking' : 'stop_sneaking'), jumpBoost: /** @type {const} */ (0) }) });
        actions.push(packet); steps.push({ kind: 'sneak', value: nextSneaking, packet });
      }
      const dx = position.x - lastSent.x, dy = position.y - lastSent.y, dz = position.z - lastSent.z;
      const moved = !controlOnly && (dx * dx + dy * dy + dz * dz > 0.0002 ** 2 || reminder >= 20);
      const turned = position.yaw !== lastSent.yaw || position.pitch !== lastSent.pitch;
      /** @type {MotionPacket|null} */ let motionPacket = null;
      if (moved || turned || position.onGround !== lastSent.onGround) {
        const name = moved ? turned ? 'position_look' : 'position' : turned ? 'look' : 'flying';
        const params = Object.freeze({ ...(moved ? { x: position.x, y: position.y, z: position.z } : {}),
          ...(turned ? { yaw: position.yaw, pitch: position.pitch } : {}), onGround: position.onGround });
        motionPacket = Object.freeze({ name, params });
        steps.push({ kind: 'motion', packet: motionPacket });
      }
      if (!steps.length) return null;
      return issue(context, state, { position, moved, turned, inputCurrent, steps }, actions, motionPacket);
    } finally { capturing = false; }
  }
  /** 乘客位置修订限定一刻一次签发。载具包不推进玩家步行预测、坐标和静止提醒。
   * @param {Context} context @param {BoatMotionStep|HorseMotionStep} step @param {()=>boolean} inputCurrent @param {boolean} boat
   * @param {number} [validUntilMonoMs] */
  function captureVehicle(context, step, inputCurrent, boat, validUntilMonoMs = context.deadlineMonoMs) {
    if (capturing || checking || committing) throw new Error('移动样本签发不能重入。');
    if (typeof inputCurrent !== 'function') throw new TypeError('载具移动需要当前控制帧的资格来源。');
    capturing = true;
    try {
      const state = captureState(context, false);
      if (!state || !Number.isFinite(validUntilMonoMs) || validUntilMonoMs <= state.now ||
          !state.player.coverage.player || state.player.deathObserved || state.player.abilities.gamemode !== 0) return null;
      const position = positionOf(state.player, state.lastSent.onGround);
      if (!position || inputCurrent() !== true) return null;
      const steps=vehicleSteps(step,position,boat,state.player.identity.entityId);
      invalidate(); capturedRevision = state.player.position.revision;
      return issue(context, state, { position, moved: false, turned: false, inputCurrent, steps, validUntilMonoMs });
    } finally { capturing = false; }
  }
  /** @type {import('../contracts/player-motion.js').MotionSampleIssuer['captureBoat']} */
  const captureBoat=(context,step,inputCurrent,until)=>captureVehicle(context,step,inputCurrent,true,until);
  /** @type {import('../contracts/player-motion.js').MotionSampleIssuer['captureHorse']} */
  const captureHorse=(context,step,inputCurrent,until)=>captureVehicle(context,step,inputCurrent,false,until);
  /** 地形未就绪时，仅发送视角与已按下的按键释放。着地位沿用实际写入基准。
   * @param {Context} context @param {StateInput} release @param {()=>boolean} inputCurrent */
  function captureControls(context, release, inputCurrent) {
    return capture(context, null, { sprinting: lastSentSprinting && !release.sprinting,
      sneaking: lastSentSneaking && !release.sneaking }, inputCurrent, true);
  }
  /** @param {Sample} sample @param {boolean} vehicle */
  function matches(sample, vehicle) {
    const state = current();
    return !!state && sameEntity(state.player.scope, sample.binding) &&
      state.session.executionGeneration === sample.executionGeneration && state.player.position.revision === sample.positionRevision &&
      state.player.position.lastCorrection === sample.correction && (!vehicle || state.player.coverage.player &&
        !state.player.deathObserved && state.player.abilities.gamemode === 0 && state.player.position.source === 'physics') && beforeDeadline(sample, state.now);
  }
  /** @param {unknown} token @returns {Submission|null} */
  function read(token) {
    const sample = token && typeof token === 'object' ? issued.get(token) : null;
    if (checking || !sample || active !== sample || sample.controller.signal.aborted || disposed || uncertain || sample.nextIndex >= sample.steps.length) return null;
    const vehicle = sample.steps[sample.nextIndex].kind === 'vehicle';
    checking = true;
    let valid = false;
    try {
      // 乘客、船和租约的同步复核期间仍可能发生校正。失效后不能恢复先前的桨或船位提交。
      // 本人上下车会更换乘坐凭据。短时间内下车再上车也不能沿用旧位置或视角。
      valid = getPassenger() === sample.passenger && matches(sample, vehicle) && sample.inputCurrent() === true &&
        getPassenger() === sample.passenger && (!vehicle || matches(sample, true)) &&
        active === sample && !sample.controller.signal.aborted && !disposed && beforeDeadline(sample, clock.nowMonoMs());
      return valid ? sample.submission : null;
    } finally {
      if (!valid && active === sample && (vehicle || getPassenger() !== sample.passenger)) invalidate();
      checking = false;
    }
  }
  /** @param {unknown} token @param {()=>import('../contracts/player-motion.js').MotionWriteAcceptance} writeNow */
  function commit(token, writeNow) {
    if (committing || capturing || checking || typeof writeNow !== 'function') throw new Error('移动样本提交不能重入或缺少实际写端。');
    const submission = read(token);
    if (!submission) throw new Error('移动样本已经失效。');
    const sample = /** @type {Sample} */(active), step = sample.steps[sample.nextIndex];
    committing = true;
    try {
      if(step.kind==='vehicle'&&step.packet.name==='vehicle_move')writingPosition={token:sample.token,write:writeNow};
      const result = /** @type {unknown} */(writeNow());
      if (result && (typeof result === 'object' || typeof result === 'function') && typeof Reflect.get(result, 'then') === 'function') {
        void Promise.resolve(result).catch(() => {}); throw new Error('移动写入收据必须同步返回。');
      }
      if (!result || typeof result !== 'object' || Reflect.get(result, 'status') !== 'accepted' || typeof Reflect.get(result, 'backpressured') !== 'boolean')
        throw new Error('移动包未取得实际写入收据。');
      if (lastSent && binding === sample.binding && correction === sample.correction) {
        if (step.kind === 'sprint') lastSentSprinting = step.value;
        else if (step.kind === 'sneak') lastSentSneaking = step.value;
        else if (step.kind === 'vehicle' && step.packet.name === 'look') {
          const {yaw,pitch}=step.packet.params;
          if(lastSent.yaw!==yaw||lastSent.pitch!==pitch)lastSent=Object.freeze({...lastSent,yaw,pitch});
        }
        else if (step.kind === 'motion') {
          lastSent = Object.freeze({ ...lastSent, ...(sample.moved ? { x: sample.position.x, y: sample.position.y, z: sample.position.z } : {}),
            ...(sample.turned ? { yaw: sample.position.yaw, pitch: sample.position.pitch } : {}), onGround: sample.position.onGround });
          if (sample.moved) reminder = 0;
        }
      }
      if(writingPosition)vehiclePositionAttempts.add(sample.token);
      sample.nextIndex++;
      return /** @type {import('../contracts/player-motion.js').MotionWriteAcceptance} */(result);
    } catch (error) {
      if(attempted(writeNow)){
        uncertain=true;
        if(writingPosition)vehiclePositionAttempts.add(sample.token);
      }else{
        // 让发送端保留期限、连接或容量拒绝的原始原因。样本本身立即失效。
        issued.delete(sample.token);
        if(active===sample)active=null;
      }
      throw error;
    } finally {
      writingPosition=null;
      if (uncertain || sample.nextIndex >= sample.steps.length) {
        issued.delete(sample.token); if (active === sample) active = null;
      }
      committing = false;
    }
  }
  // 只有完全相同的着地位置重报可以在下一次静止采样中自然结清。
  function stationaryReminder(){
    const sample=active,last=lastSent;
    if(!sample||!last||!last.onGround||lastSentSneaking||lastSentSprinting||sample.steps.length!==1||
      sample.nextIndex!==0||sample.steps[0].packet.name!=='position'||sample.turned||!sample.position.onGround)return false;
    return last.x===sample.position.x&&last.y===sample.position.y&&last.z===sample.position.z;
  }
  function dispose() { if (disposed) return; disposed = true; invalidate(); }
  return Object.freeze({ issuerPort: Object.freeze({ observe, capture, captureControls, captureBoat, captureHorse }), readPort: Object.freeze({ read, commit }), invalidate, revokeVehicle, discardExpiredVehicle, dispose,
    inspect: () => Object.freeze({ prediction, lastSent, lastServerCorrection, lastSentSprinting, lastSentSneaking, positionReminder: reminder, pending: active !== null, stationaryReminder:stationaryReminder(), uncertain, disposed }) });
}
