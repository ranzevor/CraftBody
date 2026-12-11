import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { snapshotBoundedJson } from '../contracts/bounded-json.js';

/** @typedef {'viewer'|'player'|'manager'|'developer'} Role */
/** @typedef {Readonly<{name:string,roles:readonly Role[],botNames:readonly string[],auth:Readonly<{mode:'localToken'|'bearer',secretRef?:string}>}>} Principal */
/** @typedef {{identity:object,key:string,principal:Principal,csrf:string,hardDeadline:number,idleDeadline:number,retired:boolean,timerRevision:number,cancelTimer:()=>void,listeners:Set<(reason:string)=>unknown>}} Session */

export class WebAuthorizationError extends Error {
  /** @param {'unauthorized'|'forbidden'|'capacity'|'unavailable'} code */
  constructor(code) {
    super(code === 'forbidden' ? '当前身份无权执行此操作。' : code === 'capacity' ? '登录会话已达上限。' :
      code === 'unavailable' ? '身份服务当前不可用。' : '请重新登录。');
    this.name = 'WebAuthorizationError'; this.code = code;
  }
}
/** @param {string|Uint8Array} value */
function digest(value) { return createHash('sha256').update(value).digest(); }
/** @param {unknown} value @returns {value is string} */
function sessionToken(value) { return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value); }
/** @param {unknown} value @returns {value is string} */
function validName(value) { return typeof value === 'string' && value.length > 0 && value.length <= 64 && !/[\u0000-\u001f\u007f]/.test(value); }

/** 内存身份服务。秘密解析与本机IPC由宿主负责；只有已解析的必要bearer材料进入本实例。
 * 本机令牌只由宿主端口签发，不能注册成HTTP管理操作。
 * @param {{principals:readonly Principal[],knownBotNames:readonly string[],mode:'localToken'|'bearer',localPrincipal:string|null,bearerCredentials?:readonly {principalName:string,secret:string|Uint8Array}[],clock:import('../contracts/kernel.js').ClockPort,sessionTtlMs:number,idleTimeoutMs:number,maxSessions?:number,maxSubscriptionsPerSession?:number}} options */
export function createWebAuthorization({
  principals, knownBotNames, mode, localPrincipal, bearerCredentials = [], clock, sessionTtlMs, idleTimeoutMs,
  maxSessions = 128, maxSubscriptionsPerSession = 64
}) {
  if (!['localToken', 'bearer'].includes(mode) || ![sessionTtlMs, idleTimeoutMs].every(value => Number.isInteger(value) && value >= 60000 && value <= 86400000) ||
      idleTimeoutMs > sessionTtlMs || !Number.isInteger(maxSessions) || maxSessions < 1 || maxSessions > 1024 ||
      !Number.isInteger(maxSubscriptionsPerSession) || maxSubscriptionsPerSession < 1 || maxSubscriptionsPerSession > 256 ||
      !Array.isArray(principals) || principals.length > 256 || !Array.isArray(knownBotNames) || knownBotNames.length > 64 ||
      knownBotNames.some(name => !validName(name)) || new Set(knownBotNames).size !== knownBotNames.length) throw new TypeError('Web身份配置无效。');
  /** @type {Map<string,Principal>} */ const configured = new Map();
  for (const input of principals) {
    const principal = /** @type {Principal} */ (snapshotBoundedJson(input));
    if (!validName(principal.name) || configured.has(principal.name) || !principal.auth || !['localToken', 'bearer'].includes(principal.auth.mode) ||
        !Array.isArray(principal.roles) || principal.roles.length > 4 || new Set(principal.roles).size !== principal.roles.length ||
        principal.roles.some(role => !['viewer', 'player', 'manager', 'developer'].includes(role)) ||
        !Array.isArray(principal.botNames) || principal.botNames.length > 64 || new Set(principal.botNames).size !== principal.botNames.length ||
        principal.botNames.some(name => !knownBotNames.includes(name))) throw new TypeError('Web主体或Bot范围无效。');
    configured.set(principal.name, principal);
  }
  if (mode === 'localToken' ? localPrincipal === null || configured.get(localPrincipal)?.auth.mode !== 'localToken' :
      localPrincipal !== null || ![...configured.values()].some(principal => principal.auth.mode === 'bearer')) throw new TypeError('Web登录方式与主体不一致。');
  /** @type {Map<string,Buffer>} */ const credentials = new Map();
  if (mode === 'localToken' && bearerCredentials.length !== 0) throw new TypeError('本机登录不接收bearer秘密。');
  for (const entry of bearerCredentials) {
    if (configured.get(entry.principalName)?.auth.mode !== 'bearer' || credentials.has(entry.principalName)) throw new TypeError('bearer材料归属无效。');
    const bytes = typeof entry.secret === 'string' ? Buffer.from(entry.secret, 'utf8') : Buffer.from(entry.secret);
    try {
      if (bytes.length < 32 || bytes.length > 4096) throw new TypeError('bearer秘密必须为32至4096字节。');
      const hash = digest(bytes);
      if ([...credentials.values()].some(value => timingSafeEqual(value, hash))) throw new TypeError('不同主体不能共用bearer秘密。');
      credentials.set(entry.principalName, hash);
    } finally { bytes.fill(0); }
  }
  if (mode === 'bearer' && [...configured.values()].some(principal => principal.auth.mode === 'bearer' && !credentials.has(principal.name))) throw new TypeError('缺少已配置主体的bearer材料。');
  /** @type {Map<string,Session>} */ const sessions = new Map();
  /** @type {WeakMap<object,Session>} */ const issued = new WeakMap();
  const revoked = new Set();
  let closed = false, faulted = false, previousNow = -Infinity, localIssuanceRevision = 0;
  /** @type {{hash:Buffer,deadline:number,cancel:()=>void,claimed:boolean}|null} */ let pendingLocal = null;

  /** @param {Session} entry @param {string} reason */
  function retire(entry, reason) {
    if (entry.retired) return;
    entry.retired = true; entry.timerRevision++; sessions.delete(entry.key);
    const release = entry.cancelTimer; entry.cancelTimer = () => {};
    try { release(); } catch { fault(); }
    for (const listener of [...entry.listeners]) {
      try { Promise.resolve(listener(reason)).catch(() => {}); } catch {}
    }
    entry.listeners.clear();
  }
  function clearLocal() {
    const pending = pendingLocal; pendingLocal = null;
    if (pending) { pending.hash.fill(0); try { pending.cancel(); } catch { fault(); } }
  }
  function fault() {
    if (faulted) return;
    faulted = true; closed = true;
    clearLocal();
    for (const entry of [...sessions.values()]) retire(entry, 'unavailable');
    for (const hash of credentials.values()) hash.fill(0);
    credentials.clear();
  }
  function now() {
    let value;
    try { value = clock.nowMonoMs(); } catch { fault(); throw new WebAuthorizationError('unavailable'); }
    if (!Number.isFinite(value) || value < 0 || value < previousNow) { fault(); throw new WebAuthorizationError('unavailable'); }
    previousNow = value; return value;
  }
  function live() { if (closed) throw new WebAuthorizationError('unavailable'); }
  /** @param {Session} entry */
  function arm(entry) {
    const revision = ++entry.timerRevision;
    const release = entry.cancelTimer; entry.cancelTimer = () => {};
    try { release(); } catch { fault(); throw new WebAuthorizationError('unavailable'); }
    if (entry.timerRevision !== revision || entry.retired || closed) { live(); return; }
    const deadline = Math.min(entry.hardDeadline, entry.idleDeadline);
    try {
      const cancel = clock.scheduleAt(deadline, () => {
        if (entry.timerRevision !== revision || entry.retired || closed) return;
        try {
          const current = now();
          if (entry.timerRevision !== revision || entry.retired || closed) return;
          if (current < deadline) { fault(); return; }
          retire(entry, 'expired');
        } catch { fault(); }
      });
      if (entry.timerRevision !== revision || entry.retired || closed) {
        try { cancel(); } catch { fault(); }
        live(); return;
      }
      entry.cancelTimer = cancel;
    } catch { fault(); throw new WebAuthorizationError('unavailable'); }
  }
  /** @param {Session} entry */
  function current(entry) {
    live();
    if (entry.retired || !sessions.has(entry.key) || revoked.has(entry.principal.name)) throw new WebAuthorizationError('unauthorized');
    const sampled = now();
    live();
    if (entry.retired || sessions.get(entry.key) !== entry || revoked.has(entry.principal.name)) throw new WebAuthorizationError('unauthorized');
    if (sampled >= entry.hardDeadline || sampled >= entry.idleDeadline) { retire(entry, 'expired'); throw new WebAuthorizationError('unauthorized'); }
    return sampled;
  }
  /** @param {object} identity */
  function session(identity) {
    const entry = issued.get(identity);
    if (!entry) throw new WebAuthorizationError('unauthorized');
    current(entry); return entry;
  }
  /** @param {Session} entry */
  function projection(entry) {
    const sampled = current(entry);
    return Object.freeze({ principal: entry.principal.name, roles: entry.principal.roles, botNames: entry.principal.botNames,
      csrfToken: entry.csrf, expiresInMs: Math.max(0, Math.min(entry.hardDeadline, entry.idleDeadline) - sampled) });
  }
  /** @param {Principal} principal */
  function newSession(principal) {
    live(); let sampled = now();
    if (revoked.has(principal.name)) throw new WebAuthorizationError('unauthorized');
    for (const entry of [...sessions.values()]) if (sampled >= entry.hardDeadline || sampled >= entry.idleDeadline) retire(entry, 'expired');
    sampled = now(); live();
    if (revoked.has(principal.name)) throw new WebAuthorizationError('unauthorized');
    if (sessions.size >= maxSessions) throw new WebAuthorizationError('capacity');
    const token = randomBytes(32).toString('base64url'), key = digest(token).toString('hex'), identity = Object.freeze({});
    /** @type {Session} */ const entry = { identity, key, principal, csrf: randomBytes(32).toString('base64url'),
      hardDeadline: sampled + sessionTtlMs, idleDeadline: sampled + idleTimeoutMs, retired: false, timerRevision: 0, cancelTimer: () => {}, listeners: new Set() };
    if (![entry.hardDeadline, entry.idleDeadline].every(value => Number.isFinite(value) && value > sampled)) { fault(); throw new WebAuthorizationError('unavailable'); }
    sessions.set(key, entry); issued.set(identity, entry);
    try { arm(entry); return Object.freeze({ token, identity, ...projection(entry) }); }
    catch (error) { retire(entry, 'loginFailed'); throw error; }
  }
  /** @param {unknown} token */
  function exchangeLocalToken(token) {
    live();
    const sampled = now(), pending = pendingLocal;
    if (!pending || pending.claimed || sampled >= pending.deadline || !sessionToken(token) || !timingSafeEqual(digest(token), pending.hash)) {
      if (pending && sampled >= pending.deadline) clearLocal();
      throw new WebAuthorizationError('unauthorized');
    }
    const principal = localPrincipal === null ? null : configured.get(localPrincipal);
    if (mode !== 'localToken' || !principal) throw new WebAuthorizationError('unauthorized');
    pending.claimed = true;
    /** @type {ReturnType<typeof newSession>|null} */ let result = null;
    try {
      result = newSession(principal);
      const sampledAfterCreation = now(); live();
      if (pendingLocal !== pending || sampledAfterCreation >= pending.deadline) throw new WebAuthorizationError('unauthorized');
      const entry = issued.get(result.identity);
      if (!entry) throw new WebAuthorizationError('unauthorized');
      current(entry);
      if (pendingLocal !== pending) throw new WebAuthorizationError('unauthorized');
      clearLocal(); return Object.freeze({ token: result.token, identity: result.identity, ...projection(entry) });
    } catch (error) {
      if (result) { const entry = issued.get(result.identity); if (entry) retire(entry, 'loginFailed'); }
      if (pendingLocal === pending) pending.claimed = false;
      throw error;
    }
  }
  /** @param {unknown} token */
  function exchangeBearer(token) {
    live(); now();
    if (mode !== 'bearer' || typeof token !== 'string' || token.length < 1 || token.length > 4096 || Buffer.byteLength(token, 'utf8') < 32 || Buffer.byteLength(token, 'utf8') > 4096) throw new WebAuthorizationError('unauthorized');
    const hash = digest(token);
    /** @type {Principal|undefined} */ let match;
    for (const [name, expected] of credentials) if (timingSafeEqual(hash, expected)) match = configured.get(name);
    hash.fill(0);
    if (!match) throw new WebAuthorizationError('unauthorized');
    return newSession(match);
  }
  function issueLocalToken() {
    live();
    if (mode !== 'localToken' || localPrincipal === null || revoked.has(localPrincipal)) throw new WebAuthorizationError('forbidden');
    const revision = ++localIssuanceRevision;
    clearLocal(); live();
    if (localIssuanceRevision !== revision) throw new WebAuthorizationError('unauthorized');
    const sampled = now();
    live();
    if (localIssuanceRevision !== revision || revoked.has(localPrincipal)) throw new WebAuthorizationError('unauthorized');
    const token = randomBytes(32).toString('base64url'), hash = digest(token), deadline = sampled + 60000;
    if (!Number.isFinite(deadline) || deadline <= sampled) { hash.fill(0); fault(); throw new WebAuthorizationError('unavailable'); }
    const pending = { hash, deadline, cancel: () => {}, claimed: false }; pendingLocal = pending;
    try {
      const cancel = clock.scheduleAt(deadline, () => {
        if (pendingLocal !== pending) return;
        try {
          const current = now();
          if (pendingLocal !== pending || closed) return;
          if (current < deadline) { fault(); return; }
          clearLocal();
        } catch { fault(); }
      });
      if (pendingLocal !== pending || closed) {
        try { cancel(); } catch { fault(); }
        live(); throw new WebAuthorizationError('unauthorized');
      }
      pending.cancel = cancel;
    } catch { fault(); throw new WebAuthorizationError('unavailable'); }
    const current = now(); live();
    if (pendingLocal !== pending || revoked.has(localPrincipal)) throw new WebAuthorizationError('unauthorized');
    if (current >= deadline) { clearLocal(); throw new WebAuthorizationError('unauthorized'); }
    return Object.freeze({ token, expiresInMs: deadline - current });
  }
  /** @param {unknown} token */
  function authenticate(token) {
    live();
    if (!sessionToken(token)) throw new WebAuthorizationError('unauthorized');
    const entry = sessions.get(digest(token).toString('hex'));
    if (!entry) throw new WebAuthorizationError('unauthorized');
    const sampled = current(entry);
    entry.idleDeadline = Math.min(entry.hardDeadline, sampled + idleTimeoutMs);
    arm(entry); current(entry); return entry.identity;
  }
  /** 主机提交边界：一次有效会话采样后同步提交，回调不接收凭据。
   * @template T @param {object} identity @param {(sampledMonoMs:number)=>T} commit */
  function withCurrentSession(identity, commit) {
    const entry = issued.get(identity);
    if (!entry) throw new WebAuthorizationError('unauthorized');
    const sampled = current(entry);
    return commit(sampled);
  }
  /** @param {object} identity @param {Role} role @param {string|null} [botName] */
  function requireRole(identity, role, botName = null) {
    const entry = session(identity);
    if (!entry.principal.roles.includes(role) || botName !== null && !entry.principal.botNames.includes(botName)) throw new WebAuthorizationError('forbidden');
    return true;
  }
  /** @param {object} identity @param {unknown} token */
  function requireCsrf(identity, token) {
    const entry = session(identity);
    if (!sessionToken(token) || !timingSafeEqual(digest(token), digest(entry.csrf))) throw new WebAuthorizationError('forbidden');
    return true;
  }
  /** @param {object} identity @param {(reason:string)=>unknown} listener */
  function subscribe(identity, listener) {
    const entry = session(identity);
    if (typeof listener !== 'function' || entry.listeners.size >= maxSubscriptionsPerSession) throw new WebAuthorizationError('capacity');
    entry.listeners.add(listener);
    return () => { entry.listeners.delete(listener); };
  }
  /** @param {object} identity */
  function logout(identity) { const entry = session(identity); retire(entry, 'logout'); return true; }
  /** @param {string} name */
  function revokePrincipal(name) {
    live();
    if (!configured.has(name)) throw new WebAuthorizationError('forbidden');
    revoked.add(name); if (name === localPrincipal) clearLocal();
    for (const entry of [...sessions.values()]) if (entry.principal.name === name) retire(entry, 'revoked');
  }
  /** @type {Promise<Readonly<{status:string,activeSessions:number}>>|null} */ let disposal = null;
  function dispose() {
    if (disposal) return disposal;
    /** @type {(result:Readonly<{status:string,activeSessions:number}>)=>void} */ let finish = () => {};
    disposal = new Promise(/** @param {(result:Readonly<{status:string,activeSessions:number}>)=>void} resolve */ resolve => { finish = resolve; });
    closed = true; clearLocal(); for (const entry of [...sessions.values()]) retire(entry, faulted ? 'unavailable' : 'closed');
    for (const hash of credentials.values()) hash.fill(0); credentials.clear();
    finish(Object.freeze({ status: faulted ? 'failed' : 'closed', activeSessions: sessions.size }));
    return disposal;
  }
  return Object.freeze({ issueLocalToken, exchangeLocalToken, exchangeBearer, authenticate, withCurrentSession, requireRole, requireCsrf, subscribe, logout, revokePrincipal, dispose,
    /** @param {object} identity */ describe: identity => projection(session(identity)),
    inspect: () => Object.freeze({ closed, faulted, activeSessions: sessions.size, pendingLocalToken: pendingLocal !== null }) });
}
