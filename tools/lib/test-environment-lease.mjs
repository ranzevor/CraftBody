import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { types as runtimeTypes } from 'node:util';

/** @typedef {import('node:fs').BigIntStats} FileIdentity */
/** @typedef {Readonly<{status:'released'|'retained',reason:string|null}>} LeaseReleaseResult */
/** @typedef {{kind:'environment'|'account',reference:string,path:string,identity:FileIdentity|null,released:boolean}} LockRecord */
/** @typedef {Readonly<{ownerToken:string,environmentRef:string,usernames:readonly string[],release:()=>Promise<LeaseReleaseResult>,inspect:()=>Readonly<{complete:boolean,status:'held'|'retained'|'released',reason:string|null,lockRoot:string,locks:readonly Readonly<{kind:string,reference:string,path:string}>[]}>}>} TestEnvironmentLease */

const maxRecordBytes = 4096;
const noFollow = constants.O_NOFOLLOW ?? 0;

export class TestEnvironmentLeaseError extends Error {
  /** @param {string} code @param {string} message @param {unknown} [cause] @param {LeaseReleaseResult|null} [cleanup] @param {TestEnvironmentLease|null} [recoveryLease] */
  constructor(code, message, cause, cleanup = null, recoveryLease = null) {
    super(message, { cause });
    this.name = 'TestEnvironmentLeaseError';
    this.code = code;
    this.cleanup = cleanup;
    this.recoveryLease = recoveryLease;
  }
}

/** @param {string} code @param {string} message @param {unknown} [cause] @returns {never} */
function fail(code, message, cause) { throw new TestEnvironmentLeaseError(code, message, cause); }
/** @param {unknown} error */
function errorCode(error) { return /** @type {{code?:string}|null} */ (error)?.code; }
/** @param {FileIdentity} a @param {FileIdentity} b */
function sameFile(a, b) {
  // Windows 路径 lstat 的 dev 可为0，仍核对文件编号与创建时间。
  const sameDevice = a.dev === b.dev || process.platform === 'win32' && (a.dev === 0n || b.dev === 0n);
  return sameDevice && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs;
}
/** @param {string} value */
function pathKey(value) { return process.platform === 'win32' ? value.toLowerCase() : value; }

/** @param {string} target @returns {Promise<FileIdentity>} */
async function directory(target) {
  const base = parse(target).root;
  let current = base;
  let identity = await fs.lstat(current, { bigint:true });
  if (!identity.isDirectory() || identity.isSymbolicLink()) fail('unsafePath', '租约目录父链必须为实际目录。');
  for (const segment of relative(base, target).split(sep).filter(Boolean)) {
    current = join(current, segment);
    identity = await fs.lstat(current, { bigint:true });
    if (!identity.isDirectory() || identity.isSymbolicLink()) fail('unsafePath', '租约目录父链不能包含符号链接或目录跳转。');
  }
  const canonical = await fs.realpath(target);
  // Windows 的短文件名与实际路径可能不同；已逐段拒绝链接，额外以文件身份确认同一目录。
  if (pathKey(canonical) !== pathKey(target)
    && (process.platform !== 'win32' || !sameFile(identity, await fs.lstat(canonical, { bigint:true })))) {
    fail('unsafePath', '租约目录实际路径与指定路径不一致。');
  }
  return identity;
}

/** @param {unknown} options */
function settings(options) {
  if (!options || typeof options !== 'object' || runtimeTypes.isProxy(options) || Object.getPrototypeOf(options) !== Object.prototype) fail('invalidOptions', '租约配置必须为普通对象。');
  const fields = Reflect.ownKeys(options);
  if (fields.length !== 3 || fields.some(key => typeof key !== 'string' || !['lockRoot','environmentRef','usernames'].includes(key))) fail('invalidOptions', '租约配置必须包含目录、环境引用和账号序列。');
  /** @param {string} key */
  function value(key) {
    const descriptor = Object.getOwnPropertyDescriptor(options, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) fail('invalidOptions', '租约配置不能包含存取器。');
    return descriptor.value;
  }
  const lockRoot = value('lockRoot');
  if (typeof lockRoot !== 'string' || lockRoot.includes('\0') || lockRoot.length > 4096 || !isAbsolute(lockRoot)) fail('invalidLockRoot', '租约目录必须为显式绝对路径。');
  const root = resolve(lockRoot);
  if (root === parse(root).root) fail('invalidLockRoot', '租约目录不能为文件系统根目录。');
  const environmentRef = value('environmentRef');
  if (typeof environmentRef !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(environmentRef)) fail('invalidIdentity', '环境引用格式无效。');
  const usernames = value('usernames');
  if (runtimeTypes.isProxy(usernames) || !Array.isArray(usernames) || Object.getPrototypeOf(usernames) !== Array.prototype || usernames.length < 1 || usernames.length > 64) fail('invalidIdentity', '租约需要一至64个普通账号名称。');
  const keys = Reflect.ownKeys(usernames);
  if (keys.length !== usernames.length + 1 || keys[usernames.length] !== 'length') fail('invalidIdentity', '账号序列必须连续且没有额外字段。');
  /** @type {string[]} */const names = [];
  for (let index = 0; index < usernames.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(usernames, String(index));
    const name = descriptor && Object.hasOwn(descriptor, 'value') ? descriptor.value : undefined;
    if (keys[index] !== String(index) || typeof name !== 'string' || !/^[A-Za-z0-9_]{3,16}$/.test(name)) fail('invalidIdentity', '账号名称格式无效或包含存取器。');
    names.push(name.toLowerCase());
  }
  if (new Set(names).size !== names.length) fail('invalidIdentity', '规范化账号名称不能重复。');
  return { root, environmentRef:environmentRef.toLowerCase(), usernames:Object.freeze(names.sort()) };
}

/**
 * 仅管理专用锁目录中的互斥文件；持有者状态不触发外来锁回收。
 * @param {{lockRoot:string,environmentRef:string,usernames:readonly string[]}} options
 * @returns {Promise<TestEnvironmentLease>}
 */
export async function acquireTestEnvironmentLease(options) {
  const input = settings(options);
  /** @type {FileIdentity} */let rootIdentity;
  /** @type {Map<string,FileIdentity>} */const directories = new Map();
  try {
    rootIdentity = await directory(input.root);
    for (const group of ['environments','accounts']) {
      if (!sameFile(rootIdentity, await directory(input.root))) fail('unsafePath', '租约根目录已被替换。');
      const target = join(input.root, group);
      try { await fs.mkdir(target, { mode:0o700 }); } catch (error) { if (errorCode(error) !== 'EEXIST') throw error; }
      directories.set(target, await directory(target));
    }
  } catch (error) { if (error instanceof TestEnvironmentLeaseError) throw error; fail('invalidLockRoot', '租约根目录或子目录不可用。', error); }
  const ownerToken = randomBytes(32).toString('hex');
  /** @type {LockRecord[]} */const acquired = [];
  let complete = false;
  /** @type {'held'|'retained'|'released'} */let status = 'held';
  /** @type {string|null} */let reason = null;
  /** @type {LeaseReleaseResult|null} */let releasedResult = null;
  /** @type {Promise<LeaseReleaseResult>|null} */let releasing = null;

  async function verifyDirectories() {
    if (!sameFile(rootIdentity, await directory(input.root))) fail('unsafePath', '租约根目录已被替换。');
    for (const [target, identity] of directories) if (!sameFile(identity, await directory(target))) fail('unsafePath', '租约子目录已被替换。');
  }
  /** @param {LockRecord} record @returns {Promise<FileIdentity>} */
  async function verifyLock(record) {
    await verifyDirectories();
    const pathIdentity = await fs.lstat(record.path, { bigint:true });
    if (pathIdentity.isSymbolicLink() || !pathIdentity.isFile()) fail('unsafePath', '租约文件不能为链接或其他对象。');
    if (!record.identity || !sameFile(record.identity, pathIdentity)) fail('lockChanged', '租约文件身份已改变。');
    const handle = await fs.open(record.path, constants.O_RDONLY | noFollow);
    try {
      const identity = await handle.stat({ bigint:true });
      if (!sameFile(pathIdentity, identity) || identity.size > BigInt(maxRecordBytes)) fail('lockChanged', '租约文件身份或长度已改变。');
      const bytes = Buffer.alloc(maxRecordBytes + 1);
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
      if (bytesRead > maxRecordBytes) fail('ownershipMismatch', '租约记录超过上限。');
      let data;
      try { data = JSON.parse(bytes.subarray(0, bytesRead).toString('utf8')); } catch (error) { fail('ownershipMismatch', '租约记录无法确认持有者。', error); }
      if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).length !== 4 || data.version !== 1 || data.ownerToken !== ownerToken || data.kind !== record.kind || data.reference !== record.reference) fail('ownershipMismatch', '租约记录不属于当前持有者。');
      const finalIdentity = await handle.stat({ bigint:true });
      if (!sameFile(identity, finalIdentity) || identity.mtimeNs !== finalIdentity.mtimeNs || identity.size !== finalIdentity.size) fail('lockChanged', '租约记录在核验期间改变。');
      return finalIdentity;
    } finally { await handle.close(); }
  }
  /** @returns {Promise<LeaseReleaseResult>} */
  async function performRelease() {
    try {
      const pending = acquired.filter(record => !record.released);
      for (const record of pending) await verifyLock(record);
      for (const record of pending.slice().reverse()) {
        const identity = await verifyLock(record);
        await verifyDirectories();
        const current = await fs.lstat(record.path, { bigint:true });
        if (current.isSymbolicLink() || !current.isFile() || !sameFile(identity, current) || identity.mtimeNs !== current.mtimeNs || identity.size !== current.size) fail('lockChanged', '释放前租约文件已改变。');
        await fs.unlink(record.path);
        record.released = true;
      }
      status = 'released'; reason = null;
      releasedResult = Object.freeze({ status:'released', reason:null });
      return releasedResult;
    } catch (error) {
      status = 'retained'; reason = error instanceof TestEnvironmentLeaseError ? error.code : 'releaseFailed';
      return Object.freeze({ status:'retained', reason });
    }
  }
  function release() {
    if (releasedResult) return Promise.resolve(releasedResult);
    if (releasing) return releasing;
    releasing = performRelease().finally(() => { releasing = null; });
    return releasing;
  }
  const lease = Object.freeze({ ownerToken, environmentRef:input.environmentRef, usernames:input.usernames, release, inspect:() => Object.freeze({ complete, status, reason, lockRoot:input.root, locks:Object.freeze(acquired.filter(record => !record.released).map(record => Object.freeze({ kind:record.kind, reference:record.reference, path:record.path }))) }) });
  /** @type {LockRecord[]} */const wanted = [
    { kind:'environment', reference:input.environmentRef, path:join(input.root, 'environments', 'lease-' + input.environmentRef + '.json'), identity:null, released:false },
    ...input.usernames.map(reference => ({ kind:/** @type {const} */('account'), reference, path:join(input.root, 'accounts', 'lease-' + reference + '.json'), identity:null, released:false })),
  ];
  try {
    for (const record of wanted) {
      await verifyDirectories();
      try {
        const existing = await fs.lstat(record.path, { bigint:true });
        if (existing.isSymbolicLink() || !existing.isFile()) fail('unsafePath', '租约目标不能为链接或其他对象。');
        fail('leaseOccupied', '环境或账号租约已被占用。');
      } catch (error) { if (errorCode(error) !== 'ENOENT') throw error; }
      let handle;
      try { handle = await fs.open(record.path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollow, 0o600); }
      catch (error) { if (errorCode(error) === 'EEXIST') fail('leaseOccupied', '环境或账号租约已被占用。', error); throw error; }
      acquired.push(record);
      try {
        record.identity = await handle.stat({ bigint:true });
        await handle.writeFile(JSON.stringify({ version:1, ownerToken, kind:record.kind, reference:record.reference }) + '\n', 'utf8');
        await handle.sync();
        await verifyDirectories();
        const current = await fs.lstat(record.path, { bigint:true });
        if (current.isSymbolicLink() || !current.isFile() || !sameFile(record.identity, current)) fail('lockChanged', '新租约文件在获取期间改变。');
      } finally { await handle.close(); }
    }
    for (const record of acquired) await verifyLock(record);
    complete = true;
    return lease;
  } catch (error) {
    const cleanup = await release();
    throw new TestEnvironmentLeaseError(error instanceof TestEnvironmentLeaseError ? error.code : 'acquisitionFailed', error instanceof TestEnvironmentLeaseError ? error.message : '租约获取失败。', error, cleanup, cleanup.status === 'retained' ? lease : null);
  }
}
