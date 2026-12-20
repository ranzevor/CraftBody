import { maximumWebLoginBodyBytes } from '../contracts/web-authentication.js';
import { open, lstat, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createProcessDirectory } from './processDirectory.js';
import { parseSecretReference } from '../contracts/secret-reference.js';
import { createWebAuthorization } from '../management/webAuthorization.js';

const windowsPrivateFileDiagnosticCodes = ['notPrivateOwner', 'notPrivateAcl', 'notPrivateRead'];

export class SecretResolutionError extends Error {
  /** @param {string} code @param {string} principal */
  constructor(code, principal) {
    super('无法为主体' + principal + '加载私密凭据（' + code + '）。');
    this.name = 'SecretResolutionError'; this.code = code; this.principal = principal;
  }
}
/** @param {import('node:fs').Stats} stat @param {number} uid */
function privatePosix(stat, uid) { return stat.isFile() && stat.uid === uid && (stat.mode & 0o077) === 0 && stat.nlink === 1; }
/** @param {string} path */
async function readPosix(path) {
  if (typeof process.getuid !== 'function') throw Error('permissionCheckUnavailable');
  const canonical = await realpath(path), named = await lstat(path);
  if (canonical !== resolve(path) || !privatePosix(named, process.getuid())) throw Error('notPrivate');
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  const bytes = Buffer.alloc(4097);
  /** @type {Buffer|null} */ let result = null;
  try {
    const before = await file.stat();
    if (!privatePosix(before, process.getuid()) || before.ino !== named.ino || before.dev !== named.dev) throw Error('notPrivate');
    if (before.size < 32 || before.size > 4096) throw Error('invalidSize');
    let length = 0;
    while (length < bytes.length) { const part = await file.read(bytes, length, bytes.length - length, null); if (part.bytesRead === 0) break; length += part.bytesRead; }
    const after = await file.stat(), current = await lstat(path);
    if (length !== before.size || length > 4096 || !privatePosix(after, process.getuid()) ||
        after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs ||
        current.ino !== before.ino || current.dev !== before.dev || !privatePosix(current, process.getuid())) throw Error('changed');
    result = Buffer.from(bytes.subarray(0, length));
    return result;
  } finally {
    bytes.fill(0);
    try { await file.close(); } catch { result?.fill(0); throw Error('closeFailed'); }
  }
}
/** Windows 通过公开 stdio 文件描述符继承同一对象；辅助进程不按路径重开。
 * @param {string} path @param {Readonly<Record<string,string|undefined>>} environment */
async function readWindows(path, environment) {
  if (!/^[A-Za-z]:[\\/]/.test(path)) throw Error('localFileRequired');
  const canonical = await realpath(path), named = await lstat(path, { bigint: true });
  const privateName = (/** @type {import('node:fs').BigIntStats} */ stat) => stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1n;
  if (canonical.toLowerCase() !== resolve(path).toLowerCase() || !privateName(named)) throw Error('notPrivate');
  const file = await open(path, constants.O_RDONLY);
  /** @type {Buffer|null} */ let result = null;
  /** @type {Awaited<ReturnType<typeof createProcessDirectory>>|null} */let compiler=null;
  try {
    const before = await file.stat({ bigint: true });
    // Windows lstat 可能返回 dev=0；真正的内容句柄始终保留到辅助进程关闭后。
    const sameNamed = (/** @type {import('node:fs').BigIntStats} */ stat) =>
      privateName(stat) && stat.ino === before.ino && (stat.dev === 0n || stat.dev === before.dev) &&
      stat.size === before.size && stat.mtimeNs === before.mtimeNs && stat.ctimeNs === before.ctimeNs;
    if (!privateName(before) || !sameNamed(named)) throw Error('changed');
    const helper = fileURLToPath(new URL('./read-private-secret.ps1', import.meta.url));
    const root = environment.SystemRoot ?? environment.SYSTEMROOT ?? 'C:\\Windows';
    const binary = join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const temporary = await createProcessDirectory();
    compiler = temporary;
    const bytes = await new Promise(/** @param {(value:Buffer)=>void} resolve */ (resolve, reject) => {
      const child = spawn(binary, ['-NoProfile', '-NonInteractive', '-File', helper], {
        windowsHide: true, timeout: 60000, stdio: [file.fd, 'pipe', 'pipe'],
        env: { SystemRoot: root, WINDIR: root, ...temporary.environment }
      });
      /** @type {Buffer[]} */ const parts = [];
      let length = 0, failed = false, killRequested = false, closed = false;
      const fail = () => {
        failed = true;
        if (killRequested || closed) return;
        killRequested = true;
        try { child.kill(); } catch {}
      };
      // spawn/kill 失败可发出多次 error；任何分支都等 close 后释放父句柄。
      child.on('error', () => { failed = true; });
      child.once('close', code => {
        closed = true;
        try {
          if (failed || code !== 0) throw Error('permissionCheckUnavailable');
          resolve(Buffer.concat(parts));
        } catch (error) { reject(error); }
        finally { for (const part of parts) part.fill(0); }
      });
      const output = child.stdout, errors = child.stderr;
      if (!output || !errors) { fail(); return; }
      output.on('data', (/** @type {Buffer} */ part) => {
        length += part.length;
        if (length > 16384) { part.fill(0); fail(); return; }
        if (failed) { part.fill(0); return; }
        parts.push(part);
      });
      errors.on('data', (/** @type {Buffer} */ part) => { part.fill(0); fail(); });
      output.on('error', fail); errors.on('error', fail);
    });
    let value;
    try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
    finally { bytes.fill(0); }
    if (value?.ok !== true) {
      if (windowsPrivateFileDiagnosticCodes.includes(value?.code)) {
        const error = Error('notPrivate');
        Object.defineProperty(error, 'cause', { value: Error(value.code) });
        throw error;
      }
      throw Error(['notPrivate', 'invalidSize', 'changed', 'closeFailed'].includes(value?.code) ? value.code : 'fileUnavailable');
    }
    if (typeof value.base64 !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(value.base64) ||
        typeof value.identity !== 'string' || !/^[0-9a-f]{48}$/.test(value.identity)) throw Error('fileUnavailable');
    result = Buffer.from(value.base64, 'base64');
    if (result.length < 32 || result.length > 4096 || result.toString('base64') !== value.base64) throw Error('invalidSize');
    const after = await file.stat({ bigint: true }), current = await lstat(path, { bigint: true }), currentCanonical = await realpath(path);
    if (!privateName(after) || after.ino !== before.ino || after.dev !== before.dev || after.size !== before.size ||
        after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs || BigInt(result.length) !== before.size ||
        !sameNamed(current) || currentCanonical.toLowerCase() !== canonical.toLowerCase()) throw Error('changed');
    return result;
  } catch (error) { result?.fill(0); throw error; }
  finally {
    try { await file.close(); } catch { result?.fill(0); throw Error('closeFailed'); }
    finally {
      try { await compiler?.release(); } catch { result?.fill(0); throw Error('closeFailed'); }
    }
  }
}
/** @param {unknown} value */
function material(value) {
  if (typeof value !== 'string' && !(value instanceof Uint8Array)) throw Error('missing');
  const bytes = Buffer.from(value);
  try {
    if (bytes.length < 32 || bytes.length > 4096) throw Error('invalidSize');
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return bytes;
  } catch (error) { bytes.fill(0); throw error; }
}
/** 仅解析实际启用的Web bearer引用；临时材料在创建散列后立即清零，不传给worker。
 * @param {{configuration:any,environment:Readonly<Record<string,string|undefined>>,clock:import('../contracts/kernel.js').ClockPort}} options */
export async function createConfiguredWebAuthorization({ configuration, environment, clock }) {
  if (!configuration.web.enabled) return null;
  /** @type {{principalName:string,secret:Buffer}[]} */ const credentials = [];
  try {
    if (configuration.web.auth.mode === 'bearer') for (const principal of configuration.authorization.principals) {
      if (principal.auth.mode !== 'bearer') continue;
      let raw = null;
      try {
        const ref = parseSecretReference(principal.auth.secretRef);
        if (ref.kind === 'environment') {
          const matches = process.platform === 'win32' ? Object.keys(environment).filter(key => key.toLowerCase() === ref.locator.toLowerCase()) : [ref.locator];
          if (matches.length !== 1) throw Error('missingOrAmbiguous');
          raw = material(environment[matches[0]]);
        } else {
          const bytes = process.platform === 'win32' ? await readWindows(ref.locator, environment) : await readPosix(ref.locator);
          try { raw = material(bytes); } finally { bytes.fill(0); }
        }
        const loginBytes = Buffer.byteLength(JSON.stringify({ mode: 'bearer', token: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw) }), 'utf8');
        if (loginBytes > Math.min(configuration.web.maxBodyBytes, maximumWebLoginBodyBytes)) throw Error('loginCapacity');
        credentials.push({ principalName: principal.name, secret: raw });
      } catch (error) {
        raw?.fill(0);
        const code = error instanceof Error && ['notPrivate', 'missingOrAmbiguous', 'invalidSize', 'missing', 'changed', 'localFileRequired', 'permissionCheckUnavailable', 'loginCapacity', 'closeFailed'].includes(error.message) ? error.message : 'credentialUnavailable';
        const failure = new SecretResolutionError(code, principal.name);
        const cause = error instanceof Error ? Object.getOwnPropertyDescriptor(error, 'cause')?.value : undefined;
        if (code === 'notPrivate' && cause instanceof Error && windowsPrivateFileDiagnosticCodes.includes(cause.message)) {
          Object.defineProperty(failure, 'cause', { value: cause });
        }
        throw failure;
      }
    }
    return createWebAuthorization({ principals: configuration.authorization.principals, knownBotNames: configuration.bots.map((/** @type {any} */ bot) => bot.name),
      mode: configuration.web.auth.mode, localPrincipal: configuration.web.auth.localPrincipal, bearerCredentials: credentials,
      clock, sessionTtlMs: configuration.web.auth.sessionTtlMs, idleTimeoutMs: configuration.web.auth.idleTimeoutMs });
  } finally { for (const entry of credentials) entry.secret.fill(0); }
}
