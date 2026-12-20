import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { validNotice } from '../contracts/notification-rules.js';
import { snapshotBoundedJson } from '../contracts/bounded-json.js';

/** @typedef {Readonly<{subject:object,botNames:readonly string[]}>} EventScope */
/** @typedef {Readonly<{type:string,data:unknown,cursor:string}>} BusinessEvent */
/** @typedef {Readonly<{schemaVersion:1,streamRef:string,sequence:number,monoMs:number,botName:string,sessionRef:string,epoch:number,sourceRef:string,sourceSequence:number,type:string,data:unknown}>} InternalEvent */
/** @typedef {{push:(event:InternalEvent)=>void,close:(reason?:string)=>void}} Subscriber */
export class EventStreamError extends Error {
  /** @param {string} code @param {unknown} [recovery] */
  constructor(code, recovery) { super('事件订阅不可继续，请按恢复条件重新取得快照。'); this.name = 'EventStreamError'; this.code = code; this.recovery = recovery; }
}
/** @param {{sequence:number,issued:number}} position @param {{sequence:number,prunedThrough:number,now:number,retentionMs:number}} boundary */
export function eventCursorCondition(position, boundary) {
  if (!Number.isSafeInteger(position.sequence) || position.sequence < 0 || !Number.isFinite(position.issued) || position.issued < 0 ||
      position.sequence > boundary.sequence || position.issued > boundary.now) return 'invalidCursor';
  return position.sequence < boundary.prunedThrough || position.issued + boundary.retentionMs <= boundary.now ? 'cursorExpired' : null;
}

/** 同步发布、有界补发；公开数据由application投影，内部顺序只放在加密游标内。
 * @param {{clock:import('../contracts/kernel.js').ClockPort,botNames:readonly string[],snapshot:(botNames:readonly string[])=>unknown,maxRetained?:number,retentionMs?:number,maxSubscriptions?:number}} options */
export function createEventStream({ clock, botNames, snapshot, maxRetained = 4096, retentionMs = 900000, maxSubscriptions = 64 }) {
  if (!Number.isInteger(maxRetained) || maxRetained < 128 || maxRetained > 1048576 || !Number.isInteger(retentionMs) || retentionMs < 60000 || retentionMs > 86400000 ||
      !Number.isInteger(maxSubscriptions) || maxSubscriptions < 1 || maxSubscriptions > 256 || !Array.isArray(botNames) || botNames.length > 64 ||
      new Set(botNames).size !== botNames.length || botNames.some(name => typeof name !== 'string' || !name || name.length > 64)) throw new TypeError('事件保留与范围配置无效。');
  const allowed = new Set(botNames), streamRef = randomUUID(), incarnation = randomBytes(16).toString('base64url'), key = randomBytes(32);
  /** @type {WeakMap<object,string>} */ const subjects = new WeakMap();
  /** @type {InternalEvent[]} */ const retained = [];
  /** @type {Set<Subscriber>} */ const subscribers = new Set();
  /** @type {Map<string,{botName:string,last:number,notices:boolean}>} */ const sources = new Map();
  /** @type {Set<string>} */const noticeBots=new Set();
  let sequence = 0, prunedThrough = 0, previousNow = -Infinity, closed = false;
  /** @type {()=>void} */ let cancelExpiry = () => {};
  function now() {
    let value;
    try { value = clock.nowMonoMs(); } catch { close('unavailable'); throw new EventStreamError('unavailable'); }
    if (!Number.isFinite(value) || value < 0 || value < previousNow) { close('unavailable'); throw new EventStreamError('unavailable'); }
    previousNow = value; return value;
  }
  function live() { if (closed) throw new EventStreamError('closed'); }
  /** @param {number} sampled */
  function prune(sampled) {
    while (retained.length && (retained.length > maxRetained || retained[0].monoMs + retentionMs <= sampled)) prunedThrough = /** @type {InternalEvent} */ (retained.shift()).sequence;
  }
  function arm() {
    cancelExpiry(); cancelExpiry = () => {};
    if (closed || !retained.length) return;
    const deadline = retained[0].monoMs + retentionMs;
    cancelExpiry = clock.scheduleAt(deadline, () => {
      cancelExpiry = () => {};
      try { const sampled = now(); if (sampled < deadline) throw new EventStreamError('unavailable'); prune(sampled); arm(); }
      catch { close('unavailable'); }
    });
  }
  /** @param {EventScope} scope */
  function scopeData(scope) {
    if (!scope || typeof scope.subject !== 'object' || scope.subject === null || !Array.isArray(scope.botNames) || scope.botNames.length > 64 ||
        new Set(scope.botNames).size !== scope.botNames.length || scope.botNames.some(name => !allowed.has(name))) throw new EventStreamError('forbidden');
    let subject = subjects.get(scope.subject);
    if (!subject) { subject = randomUUID(); subjects.set(scope.subject, subject); }
    const names = Object.freeze([...scope.botNames].sort());
    return { names, digest: createHash('sha256').update(JSON.stringify([subject, 'player', names])).digest('hex') };
  }
  /** @param {string} scope @param {number} position @param {number} sampled */
  function cursor(scope, position, sampled) {
    const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv);
    const bytes = Buffer.concat([cipher.update(JSON.stringify([streamRef, scope, position, sampled])), cipher.final()]);
    return incarnation + '.' + Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString('base64url');
  }
  /** @param {unknown} token @param {string} scope */
  function decode(token, scope) {
    if (typeof token !== 'string' || token.length > 512 || !/^[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+$/.test(token)) throw new EventStreamError('invalidCursor');
    const [owner, payload] = token.split('.');
    if (owner !== incarnation) return null;
    let value;
    try {
      const bytes = Buffer.from(payload, 'base64url');
      const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12)); decipher.setAuthTag(bytes.subarray(12, 28));
      value = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8'));
    } catch { throw new EventStreamError('invalidCursor'); }
    if (!Array.isArray(value) || value.length !== 4 || value[0] !== streamRef || value[1] !== scope) throw new EventStreamError('invalidCursor');
    return { sequence: value[2], issued: value[3] };
  }
  /** @param {ReturnType<typeof scopeData>} scope @param {string|null} reason */
  function recovery(scope, reason) {
    live(); const sampled = now(); prune(sampled); const boundary = sequence;
    const data = snapshot(scope.names);
    if (sequence !== boundary || closed) throw new EventStreamError('snapshotChanged');
    return Object.freeze({ status: reason === null ? 'snapshot' : 'recovery', reason, snapshot: data, cursor: cursor(scope.digest, boundary, sampled) });
  }
  /** @param {EventScope} scope */
  function readSnapshot(scope) { return recovery(scopeData(scope), null); }
  /** @param {EventScope} scope @param {{cursor?:string,signal?:AbortSignal,maxBuffered?:number}} [options] */
  function open(scope, { cursor: token, signal, maxBuffered = 128 } = {}) {
    live();
    if (!Number.isInteger(maxBuffered) || maxBuffered < 1 || maxBuffered > maxRetained || signal?.aborted) throw new EventStreamError(signal?.aborted ? 'cancelled' : 'invalidBuffer');
    const access = scopeData(scope), sampled = now(); prune(sampled);
    let position = sequence;
    if (token !== undefined) {
      const decoded = decode(token, access.digest);
      if (decoded === null) return { ...recovery(access, 'streamChanged'), subscription: null };
      const condition = eventCursorCondition(decoded, { sequence, prunedThrough, now: sampled, retentionMs });
      if (condition === 'invalidCursor') throw new EventStreamError(condition);
      if (condition) return { ...recovery(access, condition), subscription: null };
      position = decoded.sequence;
    }
    const replay = retained.filter(event => event.sequence > position && access.names.includes(event.botName));
    if (replay.length > maxBuffered) return { ...recovery(access, 'bufferOverflow'), subscription: null };
    if (subscribers.size >= maxSubscriptions) throw new EventStreamError('capacity');
    const initial = token === undefined ? recovery(access, null) : { status: 'resumed', reason: null, cursor: cursor(access.digest, position, sampled) };
    /** @type {InternalEvent[]} */ const buffer = [...replay];
    /** @type {((result:IteratorResult<BusinessEvent>)=>void)|null} */ let waiting = null;
    /** @type {((error:unknown)=>void)|null} */ let rejectWaiting = null;
    /** @type {string|null} */ let ended = null;
    /** @param {InternalEvent} event */
    function project(event) { return Object.freeze({ type: event.type, data: event.data, cursor: cursor(access.digest, event.sequence, event.monoMs) }); }
    /** @param {string} [reason] */
    function stop(reason = 'closed') {
      if (ended !== null) return;
      ended = reason; buffer.length = 0; subscribers.delete(subscriber); signal?.removeEventListener('abort', abort);
      const resolve = waiting, reject = rejectWaiting; waiting = null; rejectWaiting = null;
      if (reason === 'bufferOverflow') reject?.(new EventStreamError('recoveryRequired', recovery(access, reason)));
      else if (['closed', 'cancelled'].includes(reason)) resolve?.({ done: true, value: undefined });
      else reject?.(new EventStreamError(reason));
    }
    function abort() { stop('cancelled'); }
    const subscriber = { close: stop, push(/** @type {InternalEvent} */ event) {
      if (ended !== null || !access.names.includes(event.botName)) return;
      if (waiting) { const resolve = waiting; waiting = null; rejectWaiting = null; resolve({ done: false, value: project(event) }); }
      else if (buffer.length >= maxBuffered) stop('bufferOverflow');
      else buffer.push(event);
    } };
    const subscription = Object.freeze({
      /** @returns {Promise<IteratorResult<BusinessEvent>>} */
      next() {
        if (ended === 'bufferOverflow' || ended === 'cursorExpired') return Promise.reject(new EventStreamError('recoveryRequired', recovery(access, ended)));
        if (ended !== null) return ['closed', 'cancelled'].includes(ended) ? Promise.resolve({ done: true, value: undefined }) : Promise.reject(new EventStreamError(ended));
        if (waiting) return Promise.reject(new EventStreamError('concurrentRead'));
        const event = buffer.shift();
        if (event) {
          if (event.monoMs + retentionMs <= now()) { stop('cursorExpired'); return Promise.reject(new EventStreamError('recoveryRequired', recovery(access, 'cursorExpired'))); }
          return Promise.resolve({ done: false, value: project(event) });
        }
        return new Promise((resolve, reject) => { waiting = resolve; rejectWaiting = reject; });
      },
      close: stop,
      return() { stop(); return Promise.resolve({ done: /** @type {const} */ (true), value: undefined }); },
      [Symbol.asyncIterator]() { return subscription; }
    });
    subscribers.add(subscriber); signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) stop('cancelled');
    return Object.freeze({ ...initial, subscription });
  }
  /** 发布源在装配时固定；旧源序号和重复送达不生成第二条事件。
   * @param {string} sourceRef @param {string} botName @param {boolean} [notices] */
  function registerSource(sourceRef, botName, notices=false) {
    live(); if (!allowed.has(botName) || typeof sourceRef !== 'string' || !sourceRef || sourceRef.length > 200 || sources.has(sourceRef) ||
        typeof notices!=='boolean'||(notices?noticeBots.has(botName):sources.size-noticeBots.size>=allowed.size*2)) throw new TypeError('事件源无效。');
    if(notices)noticeBots.add(botName);
    sources.set(sourceRef, { botName, last: 0, notices });
  }
  /** @param {{sourceRef:string,sourceSequence:number,sessionRef:string,epoch:number,type:string,data:unknown}} input */
  function publish(input) {
    live(); const source = sources.get(input.sourceRef);
    if (!source || source.notices!==(input.type==='WORLD_NOTICE') || !Number.isSafeInteger(input.sourceSequence) || input.sourceSequence < 1 || !Number.isSafeInteger(input.epoch) || input.epoch < 0 ||
        typeof input.sessionRef !== 'string' || !input.sessionRef || input.sessionRef.length > 200 || !['ACTION_STARTED', 'ACTION_SETTLED', 'BOT_LIFECYCLE', 'WORLD_NOTICE'].includes(input.type)) throw new TypeError('事件元数据无效。');
    if (input.sourceSequence <= source.last) return Object.freeze({ streamRef, sequence, accepted: false });
    const data = snapshotBoundedJson(input.data), sampled = now(); prune(sampled);
    if(source.notices){
      const entry=/** @type {{role?:{name:string,roleRef:string},notice?:unknown}} */(data);
      if(!entry||!validNotice(entry.notice)||Object.keys(entry).length!==2||
        entry.role?.name!==source.botName||typeof entry.role.roleRef!=='string'||!entry.role.roleRef||
        Object.keys(entry.role).length!==2)throw new TypeError('游戏通知与事件来源不匹配。');
    }
    if (sequence === Number.MAX_SAFE_INTEGER) { close('streamExhausted'); throw new EventStreamError('unavailable'); }
    source.last = input.sourceSequence;
    const event = Object.freeze({ schemaVersion: /** @type {const} */ (1), streamRef, sequence: ++sequence, monoMs: sampled,
      botName: source.botName, sourceRef: input.sourceRef, sourceSequence: input.sourceSequence, sessionRef: input.sessionRef, epoch: input.epoch, type: input.type, data });
    retained.push(event); prune(sampled);
    try { arm(); } catch { close('unavailable'); throw new EventStreamError('unavailable'); }
    for (const subscription of [...subscribers]) { try { subscription.push(event); } catch { subscription.close('unavailable'); } }
    return Object.freeze({ streamRef, sequence, accepted: true });
  }
  /** @param {string} [reason] */
  function close(reason = 'closed') {
    if (closed) return; closed = true;
    try { cancelExpiry(); } catch {} cancelExpiry = () => {};
    for (const subscription of [...subscribers]) subscription.close(reason);
    retained.length = 0; sources.clear(); noticeBots.clear(); key.fill(0);
  }
  return Object.freeze({ registerSource, publish, open, snapshot: readSnapshot, close,
    inspect: () => Object.freeze({ schemaVersion: 1, streamRef, sequence, prunedThrough, retained: retained.length, subscriptions: subscribers.size, closed, maxRetained, retentionMs }) });
}
